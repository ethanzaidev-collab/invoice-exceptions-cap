/**
 * Documents the ERP owns: orders, goods receipts and posted supplier invoices.
 *
 * Element names follow the entities of the S/4HANA business APIs API_PURCHASEORDER_PROCESS_SRV,
 * API_MATERIAL_DOCUMENT_SRV and API_SUPPLIERINVOICE_PROCESS_SRV, so that an adapter has little to translate.
 * Only the elements the match needs are here. In this repository the tables belong to the local stand-in
 * (srv/erp/stand-in.ts); the workbench reads them through the port in srv/erp/port.ts and nowhere else.
 */
namespace ap.erp;

entity Suppliers {
  key Supplier     : String(10);
      SupplierName : String(80);
      Country      : String(3);
}

entity PurchaseOrders {
  key PurchaseOrder     : String(10);
      CompanyCode       : String(4) not null;
      Supplier          : String(10) not null;
      DocumentCurrency  : String(5) not null;
      PurchaseOrderDate : Date;
      CreatedByUser     : String(12) not null;
      items             : Composition of many PurchaseOrderItems
                            on items.PurchaseOrder = $self.PurchaseOrder;
}

entity PurchaseOrderItems {
  key PurchaseOrder                  : String(10);
  key PurchaseOrderItem              : String(5);
      PurchaseOrderItemText          : String(40);
      OrderQuantity                  : Decimal(13, 3) not null;
      PurchaseOrderQuantityUnit      : String(3) not null;
      NetPriceAmount                 : Decimal(12, 3) not null;
      /** The price is per this many units: 1, 100, 1000 */
      NetPriceQuantity               : Decimal(5, 0) not null default 1;
      TaxCode                        : String(2);
      GoodsReceiptIsExpected         : Boolean not null default true;
      PurchasingDocumentDeletionCode : String(1);
}

/** One line of a material document. Movement types: 101 receipt, 102 its reversal, 122 return delivery, 123 its reversal. */
entity GoodsReceiptItems {
  key MaterialDocumentYear : String(4);
  key MaterialDocument     : String(10);
  key MaterialDocumentItem : String(4);
      PostingDate          : Date;
      GoodsMovementType    : String(3) not null;
      PurchaseOrder        : String(10) not null;
      PurchaseOrderItem    : String(5) not null;
      QuantityInEntryUnit  : Decimal(13, 3) not null;
      EntryUnit            : String(3) not null;
}

entity SupplierInvoices {
  key SupplierInvoice              : String(10);
  key FiscalYear                   : String(4);
      CompanyCode                  : String(4) not null;
      InvoicingParty               : String(10) not null;
      SupplierInvoiceIDByInvcgParty : String(16);
      DocumentDate                 : Date;
      PostingDate                  : Date;
      DocumentCurrency             : String(5) not null;
      InvoiceGrossAmount           : Decimal(14, 3) not null;
      /** 'X' for a credit memo; its quantities and amounts count against the invoices */
      SupplierInvoiceIsCreditMemo  : String(1);
      IsReversed                   : Boolean not null default false;
      items                        : Composition of many SupplierInvoiceItems
                                       on  items.SupplierInvoice = $self.SupplierInvoice
                                       and items.FiscalYear      = $self.FiscalYear;
}

entity SupplierInvoiceItems {
  key SupplierInvoice             : String(10);
  key FiscalYear                  : String(4);
  key SupplierInvoiceItem         : String(6);
      PurchaseOrder               : String(10) not null;
      PurchaseOrderItem           : String(5) not null;
      TaxCode                     : String(2);
      SupplierInvoiceItemAmount   : Decimal(14, 3) not null;
      QuantityInPurchaseOrderUnit : Decimal(13, 3) not null;
      PurchaseOrderQuantityUnit   : String(3) not null;
}

/**
 * The stand-in's own memory of posting requests. The posting key is unique here, inside the ERP's transaction:
 * asked twice, it answers with the document it already has. Requests are counted, so a test can tell
 * "asked twice, posted once" from "asked once".
 */
entity PostingRequests {
  key PostingKey      : String(100);
      SupplierInvoice : String(10) not null;
      FiscalYear      : String(4) not null;
      CreditMemo      : String(10);
      RequestHash     : String(64) not null;
      Requests        : Integer not null default 1;
}
