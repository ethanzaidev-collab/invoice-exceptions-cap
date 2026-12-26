# Connecting an S/4HANA system

There is no adapter for a real system in this repository. This page says where one goes and what it has to do. It is
design work: none of it has been tried against SAP software.

## Where

`srv/erp/port.ts` is the interface, five methods. `srv/erp/stand-in.ts` is the local implementation. An adapter is a
class with the same methods, named in the configuration:

```json
"cds": { "requires": { "[production]": { "erp": { "impl": "srv/erp/s4hana", "credentials": { "destination": "..." } } } } }
```

Until one is named there, a server with the production profile refuses to start. That is on purpose: nobody should post
to the stand-in by accident.

## What it reads

The element names in `db/erp-documents.cds` are those of three OData services, taken from the type definitions that SAP
publishes for them on npm (`@sap/cloud-sdk-vdm-purchase-order-service`, `-material-document-service` and
`-supplier-invoice-process-service`, version 2.1.0). Which services and versions are current for a given release has to
be looked up in the SAP Business Accelerator Hub.

| Method | Service in those packages | Entities |
|---|---|---|
| `readOrderItems` | `API_PURCHASEORDER_PROCESS_SRV` | `A_PurchaseOrder`, `A_PurchaseOrderItem` |
| received quantity | `API_MATERIAL_DOCUMENT_SRV` | `A_MaterialDocumentItem`, movement types 101, 102, 122, 123 |
| invoiced quantity, `readPostedInvoices` | `API_SUPPLIERINVOICE_PROCESS_SRV` | `A_SupplierInvoice`, `A_SuplrInvcItemPurOrdRef` |
| `postInvoice` | `API_SUPPLIERINVOICE_PROCESS_SRV` | `A_SupplierInvoice` with its items and tax |

`readSupplierName` needs the business partner, or nothing at all: without a name the supplier's number is shown.

## What it has to promise

1. **One document for one posting key.** `postInvoice` can be called again with the same request, after a crash or a
   timeout. It has to return the first document and not make a second one. The key therefore has to be kept in the
   posted invoice, in an element that can be searched, and `findPosting` has to look there. `postInvoice` starts with
   the same search.
2. **Invoice and credit memo together.** A reduction makes two documents. If the second one fails, the adapter has to
   finish it on the next call, not start over. Logistics Invoice Verification can post both in one step as an invoice
   reduction; whether the interface in use offers that has to be checked first.
3. **Nothing is posted on old facts.** `basis` holds the invoiced quantities the approval was given for. If they have
   changed, throw `ErpConflict`; the agent then matches again and asks again.
4. **Quantities in the order unit.** Receipts and invoices in another unit have to be converted with the factors of
   the order item, or refused. The stand-in refuses.
5. **Decimals as strings,** from end to end. `Dec.of()` refuses numbers.
6. **Errors that pass.** Anything but `ErpConflict` is taken for a temporary failure: the decision stays open and is
   tried again after 5 seconds, 30 seconds, 2 minutes, 10 minutes, and then every hour.

The ERP runs its own checks when it posts, tolerances and duplicates among them, and may block the invoice for payment.
The workbench does not replace that. It decides what is asked for, and who asked.

## Who posts

The service calls the ERP as a technical user. The name of the person who approved is in `ap.Decisions` and in the
audit log. If it has to be in the ERP as well, the adapter has to put it into the document.
