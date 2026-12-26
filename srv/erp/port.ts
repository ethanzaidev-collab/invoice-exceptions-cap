/**
 * Everything the workbench wants from the ERP. This is the place for an S/4HANA adapter; docs/erp-adapter.md
 * says what it has to do. The local implementation is stand-in.ts.
 */
import type { OrderItem as MatchedOrderItem, OtherInvoice } from '../domain/match.js'

/** An order item as the ERP knows it. What is still pending here is not its business. */
export type OrderItem = Omit<MatchedOrderItem, 'pendingQuantity'>

export interface OrderReference {
  purchaseOrder: string
  purchaseOrderItem: string
}

export interface PostingLine extends OrderReference {
  taxCode: string
  unit: string
  quantity: string
  netAmount: string
}

export interface PostingRequest {
  /** One key for each invoice, for all time. Whoever asks twice with it gets the first document back. */
  postingKey: string
  companyCode: string
  invoicingParty: string
  reference: string
  documentDate: string
  currency: string
  /** The invoice as the supplier wrote it */
  grossAmount: string
  lines: PostingLine[]
  /** What is claimed back with a credit memo in the same step; null if the invoice is taken as it is */
  reduction: { grossAmount: string; lines: PostingLine[] } | null
  /** Invoiced quantities the decision was based on. If they have changed, nothing is posted. */
  basis: (OrderReference & { invoicedQuantity: string })[]
}

export interface PostedDocument {
  supplierInvoice: string
  fiscalYear: string
  creditMemo: string | null
}

/** The ERP is no longer in the state the decision was made on. Not worth repeating; the match has to be redone. */
export class ErpConflict extends Error {
  override name = 'ErpConflict'
}

export interface ErpPort {
  /** The order items that exist, with received and invoiced quantities. Unknown references are left out. */
  readOrderItems(references: OrderReference[]): Promise<OrderItem[]>
  /** Posted invoices of a supplier, without credit memos and reversed documents. */
  readPostedInvoices(supplier: string): Promise<OtherInvoice[]>
  readSupplierName(supplier: string): Promise<string | null>
  /** The document posted under this key, if there is one. */
  findPosting(postingKey: string): Promise<PostedDocument | null>
  postInvoice(request: PostingRequest): Promise<PostedDocument>
}
