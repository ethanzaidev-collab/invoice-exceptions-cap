/** Reads what the match needs: the invoice and the settings from here, orders and postings from the ERP. */
import cds from '@sap/cds'
import { Dec } from '../domain/decimal.js'
import { normaliseReference, type MatchSettings, type OtherInvoice, type ToleranceKey } from '../domain/match.js'
import type { ErpPort } from '../erp/port.js'
import { reading } from '../lib/transaction.js'
import type { Facts } from './proposal.js'

const { SELECT } = cds.ql

type Row = Record<string, string>

export async function loadFacts(erp: ErpPort, invoiceId: string): Promise<Facts> {
  const local = await reading(async () => {
    const invoice = (await SELECT.one.from('ap.IncomingInvoices').where({ ID: invoiceId })) as Row | null
    if (!invoice) throw new Error(`No incoming invoice ${invoiceId}`)
    const items = (await SELECT.from('ap.IncomingInvoiceItems')
      .where({ Invoice: invoiceId })
      .orderBy('SupplierInvoiceItem')) as Row[]
    const messages = (await SELECT.from('ap.SupplierMessages').where({ Invoice: invoiceId }).orderBy('ReceivedAt')) as Row[]
    const company = (await SELECT.one
      .from('ap.config.CompanyCodes')
      .where({ CompanyCode: invoice.CompanyCode })) as Row | null
    if (!company) throw new Error(`Company code ${invoice.CompanyCode} is not set up`)
    return { invoice, items, messages, company, settings: await readSettings(invoice.CompanyCode!), earlier: await earlierInvoices(invoice) }
  })
  const { invoice, items, messages, company, settings, earlier } = local

  const references = items.map((item) => ({ purchaseOrder: item.PurchaseOrder!, purchaseOrderItem: item.PurchaseOrderItem! }))
  const posted = await erp.readPostedInvoices(invoice.InvoicingParty!)
  const pending = await pendingQuantities(invoice, posted)
  const orderItems = (await erp.readOrderItems(references)).map((item) => ({
    ...item,
    pendingQuantity: (pending.get(`${item.purchaseOrder}/${item.purchaseOrderItem}`) ?? Dec.ZERO).toString(),
  }))

  return {
    invoice: {
      id: invoice.ID!,
      companyCode: invoice.CompanyCode!,
      supplier: invoice.InvoicingParty!,
      reference: invoice.SupplierInvoiceIDByInvcgParty!,
      documentDate: invoice.DocumentDate!,
      currency: invoice.DocumentCurrency!,
      grossAmount: invoice.InvoiceGrossAmount!,
      taxAmount: invoice.TaxAmount!,
      lines: items.map((item) => ({
        item: item.SupplierInvoiceItem!,
        purchaseOrder: item.PurchaseOrder!,
        purchaseOrderItem: item.PurchaseOrderItem!,
        quantity: item.QuantityInPurchaseOrderUnit!,
        unit: item.PurchaseOrderQuantityUnit!,
        netAmount: item.SupplierInvoiceItemAmount!,
        taxCode: item.TaxCode!,
      })),
    },
    supplierName: (await erp.readSupplierName(invoice.InvoicingParty!)) ?? invoice.InvoicingParty!,
    orderItems,
    otherInvoices: [...posted, ...earlier],
    settings,
    companyCurrency: company.Currency!,
    clerkLimit: company.ClerkReleaseLimit!,
    messages: messages.map(({ Subject, Body }) => ({ subject: Subject ?? '', body: Body ?? '' })),
  }
}

async function readSettings(companyCode: string): Promise<MatchSettings> {
  const limits = (await SELECT.from('ap.config.ToleranceLimits').where({ CompanyCode: companyCode })) as Row[]
  const taxCodes = (await SELECT.from('ap.config.TaxCodes')) as Row[]
  return {
    tolerances: Object.fromEntries(
      limits.map((row) => [
        row.ToleranceKey as ToleranceKey,
        { absolute: row.AbsoluteLimit ?? null, percent: row.PercentLimit ?? null },
      ])
    ),
    taxRates: Object.fromEntries(taxCodes.map((row) => [row.TaxCode!, row.TaxRatePercent!])),
  }
}

/** Invoices of the same supplier that came in here before this one, unless they were turned down or are posted. */
async function earlierInvoices(invoice: Row): Promise<OtherInvoice[]> {
  const rows = (await SELECT.from('ap.IncomingInvoices').where({ InvoicingParty: invoice.InvoicingParty })) as Row[]
  const settled = (await SELECT.from('ap.InvoiceExceptions')
    .columns('Invoice')
    .where({ InvoicingParty: invoice.InvoicingParty, status_code: { in: ['POSTED', 'RETURNED', 'DUPLICATE'] } })) as Row[]
  const ignored = new Set(settled.map((row) => row.Invoice))
  const isEarlier = (row: Row) =>
    row.ReceivedAt! < invoice.ReceivedAt! || (row.ReceivedAt === invoice.ReceivedAt && row.ID! < invoice.ID!)
  return rows
    .filter((row) => isEarlier(row) && !ignored.has(row.ID))
    .map((row) => ({
      id: row.ID!,
      companyCode: row.CompanyCode!,
      supplier: row.InvoicingParty!,
      reference: row.SupplierInvoiceIDByInvcgParty!,
      documentDate: row.DocumentDate ?? null,
      currency: row.DocumentCurrency!,
      grossAmount: row.InvoiceGrossAmount!,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
}

/**
 * Quantities on earlier invoices that matched here and that the ERP does not have yet. Without them, two invoices
 * that each fit the order could both pass although together they do not.
 */
async function pendingQuantities(invoice: Row, posted: OtherInvoice[]): Promise<Map<string, Dec>> {
  return reading(async () => {
    const matched = (await SELECT.from('ap.IncomingInvoices').where({
      InvoicingParty: invoice.InvoicingParty,
      MatchStatus: 'MATCHED',
    })) as Row[]
    const known = new Set(posted.map((other) => normaliseReference(other.reference)))
    const quantities = new Map<string, Dec>()
    for (const row of matched) {
      if (row.ID === invoice.ID || known.has(normaliseReference(row.SupplierInvoiceIDByInvcgParty!))) continue
      const items = (await SELECT.from('ap.IncomingInvoiceItems').where({ Invoice: row.ID })) as Row[]
      for (const item of items) {
        const key = `${item.PurchaseOrder}/${item.PurchaseOrderItem}`
        quantities.set(key, (quantities.get(key) ?? Dec.ZERO).plus(Dec.of(item.QuantityInPurchaseOrderUnit!)))
      }
    }
    return quantities
  })
}
