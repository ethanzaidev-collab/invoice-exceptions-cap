/** What the workbench itself keeps: invoices that came in, their exceptions, decisions, and the record of it all. */
namespace ap;

using {cuid, managed, sap.common.CodeList} from '@sap/cds/common';
using {ap.erp} from './erp-documents';

/** An invoice as it came in, before anything is posted. It gets its ERP number only when it is posted. */
entity IncomingInvoices {
  key ID                            : String(12);
      CompanyCode                   : String(4) not null;
      InvoicingParty                : String(10) not null;
      SupplierInvoiceIDByInvcgParty : String(16) not null;
      DocumentDate                  : Date not null;
      ReceivedAt                    : Timestamp not null;
      DocumentCurrency              : String(5) not null;
      InvoiceGrossAmount            : Decimal(14, 3) not null;
      TaxAmount                     : Decimal(14, 3) not null;
      /** RECEIVED, MATCHED (nothing to do here), EXCEPTION */
      MatchStatus                   : String(10) not null default 'RECEIVED';
      items                         : Composition of many IncomingInvoiceItems
                                        on items.Invoice = $self.ID;
      messages                      : Composition of many SupplierMessages
                                        on messages.Invoice = $self.ID;
}

entity IncomingInvoiceItems {
  key Invoice                     : String(12);
  key SupplierInvoiceItem         : String(6);
      PurchaseOrder               : String(10) not null;
      PurchaseOrderItem           : String(5) not null;
      TaxCode                     : String(2) not null;
      SupplierInvoiceItemAmount   : Decimal(14, 3) not null;
      QuantityInPurchaseOrderUnit : Decimal(13, 3) not null;
      PurchaseOrderQuantityUnit   : String(3) not null;
}

/** What the supplier wrote along with an invoice. Untrusted text. */
entity SupplierMessages {
  key ID         : UUID;
      Invoice    : String(12) not null;
      invoice    : Association to IncomingInvoices
                     on invoice.ID = Invoice;
      ReceivedAt : Timestamp not null;
      Sender     : String(255);
      Subject    : String(255);
      Body       : String(4000);
}

entity Statuses : CodeList {
  key code        : String(20);
      /** UI criticality: 0 neutral, 1 negative, 2 critical, 3 positive, 5 information */
      criticality : Integer not null default 0;
      /** Nothing more happens to an exception in this status */
      isClosed    : Boolean not null default false;
}

entity ResolutionActions : CodeList {
  key code  : String(30);
      /** Whether money is posted */
      posts : Boolean not null default false;
}

entity FindingTypes : CodeList {
  key code : String(30);
}

/** Names for the short codes that carry no logic of their own: roles, kinds of decisions, kinds of messages. */
entity Codes : CodeList {
  key code : String(30);
}

entity InvoiceExceptions : cuid, managed {
  Invoice                       : String(12) not null;
  invoice                       : Association to IncomingInvoices
                                    on invoice.ID = Invoice;
  CompanyCode                   : String(4) not null;
  InvoicingParty                : String(10) not null;
  SupplierName                  : String(80);
  SupplierInvoiceIDByInvcgParty : String(16) not null;
  DocumentDate                  : Date not null;
  DocumentCurrency              : String(5) not null;
  InvoiceGrossAmount            : Decimal(14, 3) not null;

  status                        : Association to Statuses not null;
  /** Counts every change of status or proposal. It is the ETag, and a decision names the version it was made on. */
  version                       : Integer not null default 1;
  /** Number of the last decision a person took on this exception */
  lastDecision                  : Integer not null default 0;

  /** One line for the list: what is wrong */
  Summary                       : String(255);
  /** Largest price or quantity difference valued in the document currency; empty where money is not the point */
  DifferenceAmount              : Decimal(14, 3);

  proposedAction                : Association to ResolutionActions;
  AmountToPost                  : Decimal(14, 3);
  AmountToClaim                 : Decimal(14, 3);
  /** APClerk or APApprover */
  ReleaseRole                   : String(20);
  neededRole                   : Association to Codes
                                    on neededRole.code = ReleaseRole;
  ReleaseReason                 : String(255);
  /** Digest of the proposal and of every fact it rests on */
  ProposalDigest                : String(64);
  Rationale                     : String(1000);
  DraftMessage                  : String(2000);
  LetterCategory                : String(30);
  letter                        : Association to Codes
                                    on letter.code = LetterCategory;
  LetterReadBy                  : String(60);
  Warning                       : String(500);
  ProposedBy                    : String(255);
  /** ERP users who created the orders on this invoice. None of them may decide. */
  OrderCreators                 : String(5000);

  ErpDocument                   : String(10);
  ErpFiscalYear                 : String(4);
  ErpCreditMemo                 : String(10);
  closedAt                      : Timestamp;

  findings                      : Composition of many Findings
                                    on findings.exception = $self;
  lines                         : Composition of many MatchLines
                                    on lines.exception = $self;
  options                       : Composition of many ResolutionOptions
                                    on options.exception = $self;
  decisions                     : Composition of many Decisions
                                    on decisions.exception = $self;
  messages                      : Association to many SupplierMessages
                                    on messages.Invoice = Invoice;
  run                           : Association to AgentRuns
                                    on run.exception = ID;
}

annotate InvoiceExceptions with @assert.unique: {onePerInvoice: [Invoice]};

entity Findings : cuid {
  exception           : Association to InvoiceExceptions not null;
  position            : Integer not null;
  type                : Association to FindingTypes not null;
  SupplierInvoiceItem : String(6);
  PurchaseOrder       : String(10);
  PurchaseOrderItem   : String(5);
  Expected            : String(60);
  Actual              : String(60);
  DifferenceAmount    : Decimal(14, 3);
  DocumentCurrency    : String(5);
  ToleranceKey        : String(2);
  Explanation         : String(500) not null;
}

/** The three-way match, line by line, as it stood when it was calculated. */
entity MatchLines : cuid {
  exception           : Association to InvoiceExceptions not null;
  SupplierInvoiceItem : String(6) not null;
  PurchaseOrder       : String(10) not null;
  PurchaseOrderItem   : String(5) not null;
  ItemText            : String(40);
  Unit                : String(3);
  OrderedQuantity     : Decimal(13, 3);
  ReceivedQuantity    : Decimal(13, 3);
  InvoicedBefore      : Decimal(13, 3);
  InvoicedQuantity    : Decimal(13, 3) not null;
  AcceptedQuantity    : Decimal(13, 3);
  OrderAmount         : Decimal(14, 3);
  InvoicedAmount      : Decimal(14, 3) not null;
  AcceptedAmount      : Decimal(14, 3);
  DocumentCurrency    : String(5) not null;
  QuantityCriticality : Integer not null default 0;
  AmountCriticality   : Integer not null default 0;
}

/** What may be done, decided by code. A person can pick another row; nobody can add one. */
entity ResolutionOptions : cuid {
  exception        : Association to InvoiceExceptions not null;
  position         : Integer not null;
  action           : Association to ResolutionActions not null;
  AmountToPost     : Decimal(14, 3) not null;
  AmountToClaim    : Decimal(14, 3) not null;
  DocumentCurrency : String(5) not null;
  ReleaseRole      : String(20) not null;
  neededRole       : Association to Codes
                       on neededRole.code = ReleaseRole;
  isProposed       : Boolean not null default false;
  /** The exception's version this list belongs to */
  version          : Integer not null;
}

/**
 * Every decision a person took, in order. The row is written in the same transaction as the change of status and
 * before the agent is told, so it doubles as the outbox: a row without processedAt is work that is still to be done.
 */
entity Decisions : cuid {
  exception      : Association to InvoiceExceptions not null;
  sequence       : Integer not null;
  /** ANALYSE, CHOOSE, APPROVE, SEND_BACK */
  kind           : String(10) not null;
  kindOf         : Association to Codes
                     on kindOf.code = kind;
  action         : Association to ResolutionActions;
  Note           : String(500);
  decidedBy      : String(255) not null;
  decidedAt      : Timestamp not null;
  /** Role that carried the decision: APClerk or APApprover */
  DecidedAs      : String(20) not null;
  role           : Association to Codes
                     on role.code = DecidedAs;
  ProposalDigest : String(64);
  processedAt    : Timestamp;
}

annotate Decisions with @assert.unique: {inOrder: [exception, sequence]};

/** Who works on which exception right now, and until when. One worker at a time. */
entity AgentRuns {
  key exception   : UUID;
      LeaseOwner  : String(36);
      LeaseUntil  : Timestamp;
      Attempts    : Integer not null default 0;
      NextAttempt : Timestamp;
      LastError   : String(1000);
}

/** The record for auditors: what happened, and who is answerable for it: a person, code, or the model. */
entity AuditLog {
  key ID          : UUID;
      at          : Timestamp not null;
      /** Order within one exception: number of the decision, then the step it led to */
      sequence    : Integer not null default 0;
      step        : Integer not null default 0;
      exception   : UUID;
      Invoice     : String(12);
      CompanyCode : String(4);
      event       : String(40) not null;
      actorKind   : String(10) not null;
      actor       : String(255) not null;
      detail      : String(2000);
}

/** LangGraph checkpoints, kept next to the business data so that both survive or neither does. */
entity AgentCheckpoints {
  key threadId           : String(100);
  key checkpointNs       : String(100);
  key checkpointId       : String(100);
      parentCheckpointId : String(100);
      type               : String(20) not null;
      checkpoint         : LargeString not null;
      metadataType       : String(20) not null;
      metadata           : LargeString not null;
}

entity AgentCheckpointWrites {
  key threadId     : String(100);
  key checkpointNs : String(100);
  key checkpointId : String(100);
  key taskId       : String(100);
  key idx          : Integer;
      taskPath     : String(500) not null default '';
      channel      : String(200) not null;
      type         : String(20) not null;
      value        : LargeString not null;
}
