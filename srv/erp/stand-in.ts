/**
 * A stand-in for the ERP, on the tables in db/erp-documents.cds. It keeps the promises the port asks for:
 * a posting key is good for one posting, invoice and credit memo are posted together or not at all, and nothing
 * is posted if the invoiced quantities have moved. It is not SAP software and does not imitate its messages.
 */
import cds from '@sap/cds'
import { Dec } from '../domain/decimal.js'
import { digest } from '../domain/digest.js'
import type { OtherInvoice } from '../domain/match.js'
import { reading, transaction } from '../lib/transaction.js'
import {
  ErpConflict,
  type ErpPort,
  type OrderItem,
  type OrderReference,
  type PostedDocument,
  type PostingLine,
  type PostingRequest,
} from './port.js'

const { SELECT, INSERT, UPDATE } = cds.ql

/** Movement types that change the received quantity of an order item. */
const DIRECTION: Record<string, 1 | -1> = { '101': 1, '102': -1, '122': -1, '123': 1 }

interface Quantity {
  PurchaseOrder: string
  PurchaseOrderItem: string
}

export default class ErpStandIn extends cds.Service implements ErpPort {
  async readOrderItems(references: OrderReference[]): Promise<OrderItem[]> {
    return reading(async () => {
      const found: OrderItem[] = []
      const wanted = new Map(references.map((ref) => [`${ref.purchaseOrder}/${ref.purchaseOrderItem}`, ref]))
      for (const { purchaseOrder, purchaseOrderItem } of wanted.values()) {
        const key = { PurchaseOrder: purchaseOrder, PurchaseOrderItem: purchaseOrderItem }
        const order = await SELECT.one.from('ap.erp.PurchaseOrders').where({ PurchaseOrder: purchaseOrder })
        const item = await SELECT.one.from('ap.erp.PurchaseOrderItems').where(key)
        if (!order || !item) continue
        found.push({
          purchaseOrder,
          purchaseOrderItem,
          text: item.PurchaseOrderItemText ?? '',
          companyCode: order.CompanyCode,
          supplier: order.Supplier,
          currency: order.DocumentCurrency,
          createdByUser: order.CreatedByUser,
          orderedQuantity: item.OrderQuantity,
          unit: item.PurchaseOrderQuantityUnit,
          netPriceAmount: item.NetPriceAmount,
          netPriceQuantity: item.NetPriceQuantity,
          taxCode: item.TaxCode || null,
          goodsReceiptIsExpected: !!item.GoodsReceiptIsExpected,
          isDeleted: !!item.PurchasingDocumentDeletionCode,
          receivedQuantity: await receivedQuantity(key, item.PurchaseOrderQuantityUnit),
          invoicedQuantity: (await invoicedQuantity(key)).toString(),
        })
      }
      return found
    })
  }

  async readPostedInvoices(supplier: string): Promise<OtherInvoice[]> {
    return reading(async () => {
      const rows = await SELECT.from('ap.erp.SupplierInvoices').where({ InvoicingParty: supplier, IsReversed: false })
      return rows
        .filter((row: Record<string, unknown>) => !row.SupplierInvoiceIsCreditMemo)
        .map((row: Record<string, string>) => ({
          id: `${row.SupplierInvoice}/${row.FiscalYear}`,
          companyCode: row.CompanyCode!,
          supplier: row.InvoicingParty!,
          reference: row.SupplierInvoiceIDByInvcgParty ?? '',
          documentDate: row.DocumentDate ?? null,
          currency: row.DocumentCurrency!,
          grossAmount: row.InvoiceGrossAmount!,
        }))
        .sort((a: OtherInvoice, b: OtherInvoice) => (a.id < b.id ? -1 : 1))
    })
  }

  async readSupplierName(supplier: string): Promise<string | null> {
    return reading(async () => {
      const row = await SELECT.one.from('ap.erp.Suppliers').where({ Supplier: supplier })
      return row?.SupplierName ?? null
    })
  }

  async findPosting(postingKey: string): Promise<PostedDocument | null> {
    return reading(async () => documentOf(await readRequest(postingKey)))
  }

  async postInvoice(request: PostingRequest): Promise<PostedDocument> {
    return transaction('ERP post invoice', async () => {
      // Two requests with one key: on SQLite the second waits here, on SAP HANA its INSERT fails and it starts over
      await UPDATE.entity('ap.erp.PostingRequests').set`Requests = Requests + 1`.where({ PostingKey: request.postingKey })
      const earlier = await readRequest(request.postingKey)
      if (earlier) {
        if (earlier.RequestHash !== digest(request))
          throw new Error(`Posting key ${request.postingKey} was already used for something else`)
        return documentOf(earlier)!
      }

      for (const { purchaseOrder, purchaseOrderItem, invoicedQuantity: expected } of request.basis) {
        const now = await invoicedQuantity({ PurchaseOrder: purchaseOrder, PurchaseOrderItem: purchaseOrderItem })
        if (!now.equals(Dec.of(expected)))
          throw new ErpConflict(`Order item ${purchaseOrder}/${purchaseOrderItem} was invoiced in the meantime`)
      }

      const postingDate = new Date().toISOString().slice(0, 10)
      const fiscalYear = postingDate.slice(0, 4)
      const supplierInvoice = await this.writeDocument(request, fiscalYear, postingDate, request, false)
      const creditMemo = request.reduction
        ? await this.writeDocument(request, fiscalYear, postingDate, request.reduction, true)
        : null
      await INSERT.into('ap.erp.PostingRequests').entries({
        PostingKey: request.postingKey,
        SupplierInvoice: supplierInvoice,
        FiscalYear: fiscalYear,
        CreditMemo: creditMemo,
        RequestHash: digest(request),
        Requests: 1,
      })
      return { supplierInvoice, fiscalYear, creditMemo }
    })
  }

  private async writeDocument(
    request: PostingRequest,
    fiscalYear: string,
    postingDate: string,
    part: { grossAmount: string; lines: PostingLine[] },
    isCreditMemo: boolean
  ): Promise<string> {
    const last = await SELECT.one
      .from('ap.erp.SupplierInvoices')
      .columns('SupplierInvoice')
      .where({ FiscalYear: fiscalYear })
      .orderBy('SupplierInvoice desc')
    const number = String(BigInt(last?.SupplierInvoice ?? '5105600000') + 1n)
    await INSERT.into('ap.erp.SupplierInvoices').entries({
      SupplierInvoice: number,
      FiscalYear: fiscalYear,
      CompanyCode: request.companyCode,
      InvoicingParty: request.invoicingParty,
      SupplierInvoiceIDByInvcgParty: request.reference,
      DocumentDate: request.documentDate,
      PostingDate: postingDate,
      DocumentCurrency: request.currency,
      InvoiceGrossAmount: part.grossAmount,
      SupplierInvoiceIsCreditMemo: isCreditMemo ? 'X' : null,
      items: part.lines.map((line, index) => ({
        SupplierInvoiceItem: String(index + 1).padStart(6, '0'),
        PurchaseOrder: line.purchaseOrder,
        PurchaseOrderItem: line.purchaseOrderItem,
        TaxCode: line.taxCode,
        SupplierInvoiceItemAmount: line.netAmount,
        QuantityInPurchaseOrderUnit: line.quantity,
        PurchaseOrderQuantityUnit: line.unit,
      })),
    })
    return number
  }
}

async function readRequest(postingKey: string) {
  return SELECT.one.from('ap.erp.PostingRequests').where({ PostingKey: postingKey })
}

function documentOf(row: Record<string, string> | null | undefined): PostedDocument | null {
  if (!row) return null
  return {
    supplierInvoice: row.SupplierInvoice!,
    fiscalYear: row.FiscalYear!,
    creditMemo: row.CreditMemo ?? null,
  }
}

async function receivedQuantity(key: Quantity, unit: string): Promise<string | null> {
  const rows = await SELECT.from('ap.erp.GoodsReceiptItems').where({ ...key })
  const counted = rows.filter((row: Record<string, string>) => DIRECTION[row.GoodsMovementType!])
  if (!counted.length) return null
  if (counted.some((row: Record<string, string>) => row.EntryUnit !== unit))
    throw new Error(`Receipts for ${key.PurchaseOrder}/${key.PurchaseOrderItem} are not in the order unit ${unit}`)
  return Dec.sum(
    counted.map((row: Record<string, string>) => {
      const quantity = Dec.of(row.QuantityInEntryUnit!)
      return DIRECTION[row.GoodsMovementType!] === 1 ? quantity : quantity.negated()
    })
  ).toString()
}

async function invoicedQuantity(key: Quantity): Promise<Dec> {
  const rows = await SELECT.from('ap.erp.SupplierInvoiceItems').where({ ...key })
  let total = Dec.ZERO
  for (const row of rows as Record<string, string>[]) {
    const header = await SELECT.one
      .from('ap.erp.SupplierInvoices')
      .where({ SupplierInvoice: row.SupplierInvoice, FiscalYear: row.FiscalYear })
    if (!header || header.IsReversed) continue
    const quantity = Dec.of(row.QuantityInPurchaseOrderUnit!)
    total = header.SupplierInvoiceIsCreditMemo ? total.minus(quantity) : total.plus(quantity)
  }
  return total
}
