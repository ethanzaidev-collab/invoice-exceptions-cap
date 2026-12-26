/**
 * The user interface: an SAP Fiori elements list report with an object page, described by annotations only.
 * The app in webapp/ holds no controller code.
 */
using ExceptionService from '../../srv/exception-service';

/** Lets the client show 400 PC and 12.5 KG, instead of three decimal places everywhere. */
annotate ExceptionService with @(CodeList.UnitsOfMeasure: {
  Url           : './$metadata',
  CollectionPath: 'UnitsOfMeasure'
});

annotate ExceptionService.UnitsOfMeasure with {
  UnitOfMeasure @Common: { Text: UnitOfMeasureName, UnitSpecificScale: DecimalPlaces };
};

annotate ExceptionService.Exceptions with {
  ID                            @UI.Hidden;
  Invoice                       @title: '{i18n>Invoice}';
  CompanyCode                   @title: '{i18n>CompanyCode}';
  InvoicingParty                @title: '{i18n>InvoicingParty}'      @Common: { Text: SupplierName, TextArrangement: #TextLast };
  SupplierName                  @title: '{i18n>SupplierName}';
  SupplierInvoiceIDByInvcgParty @title: '{i18n>SupplierReference}';
  DocumentDate                  @title: '{i18n>DocumentDate}';
  DocumentCurrency              @title: '{i18n>DocumentCurrency}';
  InvoiceGrossAmount            @title: '{i18n>InvoiceGrossAmount}'  @Measures.ISOCurrency: DocumentCurrency;
  status                        @title: '{i18n>Status}'              @Common: { Text: status.name, TextArrangement: #TextOnly, ValueListWithFixedValues };
  Summary                       @title: '{i18n>Summary}';
  DifferenceAmount              @title: '{i18n>DifferenceAmount}'    @Measures.ISOCurrency: DocumentCurrency;
  proposedAction                @title: '{i18n>ProposedAction}'      @Common: { Text: proposedAction.name, TextArrangement: #TextOnly, ValueListWithFixedValues };
  AmountToPost                  @title: '{i18n>AmountToPost}'        @Measures.ISOCurrency: DocumentCurrency;
  AmountToClaim                 @title: '{i18n>AmountToClaim}'       @Measures.ISOCurrency: DocumentCurrency;
  ReleaseRole                   @title: '{i18n>ReleaseRole}'         @Common: { Text: neededRole.name, TextArrangement: #TextOnly };
  ReleaseReason                 @title: '{i18n>ReleaseReason}'       @UI.MultiLineText;
  Rationale                     @title: '{i18n>Rationale}'           @UI.MultiLineText;
  DraftMessage                  @title: '{i18n>DraftMessage}'        @UI.MultiLineText;
  LetterCategory                @title: '{i18n>LetterCategory}'      @Common: { Text: letter.name, TextArrangement: #TextOnly };
  LetterReadBy                  @title: '{i18n>LetterReadBy}';
  Warning                       @title: '{i18n>Warning}'             @UI.MultiLineText;
  ProposedBy                    @title: '{i18n>ProposedBy}';
  OrderCreators                 @title: '{i18n>OrderCreators}';
  FailedAttempts                @title: '{i18n>FailedAttempts}';
  ErpDocument                   @title: '{i18n>ErpDocument}';
  ErpFiscalYear                 @title: '{i18n>ErpFiscalYear}';
  ErpCreditMemo                 @title: '{i18n>ErpCreditMemo}';
  closedAt                      @title: '{i18n>ClosedAt}';
  createdAt                     @title: '{i18n>CreatedAt}';
  version                       @UI.Hidden;
  StatusCriticality             @UI.Hidden;
  WarningCriticality            @UI.Hidden;
  hasNoWarning                  @UI.Hidden;
  isNotPosted                   @UI.Hidden;
  hasNotFailed                  @UI.Hidden;
  hasNoOptions                  @UI.Hidden;
  canAnalyse                    @UI.Hidden;
  canApprove                    @UI.Hidden;
  canSendBack                   @UI.Hidden;
};

annotate ExceptionService.Exceptions with @(
  Common.SemanticKey: [Invoice],
  Capabilities: {
    InsertRestrictions.Insertable: false,
    UpdateRestrictions.Updatable : false,
    DeleteRestrictions.Deletable : false
  },
  UI: {
    HeaderInfo: {
      TypeName      : '{i18n>Exception}',
      TypeNamePlural: '{i18n>Exceptions}',
      Title         : { Value: SupplierName },
      Description   : { Value: SupplierInvoiceIDByInvcgParty }
    },
    SelectionFields: [ status_code, CompanyCode, InvoicingParty, proposedAction_code ],
    PresentationVariant: {
      SortOrder     : [{ Property: Invoice, Descending: false }],
      Visualizations: ['@UI.LineItem']
    },
    SelectionPresentationVariant #decision: {
      Text               : '{i18n>ViewDecision}',
      SelectionVariant   : { SelectOptions: [{ PropertyName: status_code, Ranges: [
        { Sign: #I, Option: #EQ, Low: 'DECISION' }, { Sign: #I, Option: #EQ, Low: 'SENT_BACK' }, { Sign: #I, Option: #EQ, Low: 'NEW' },
        { Sign: #I, Option: #EQ, Low: 'WORKING' }, { Sign: #I, Option: #EQ, Low: 'RELEASED' }
      ]}]},
      PresentationVariant: ![@UI.PresentationVariant]
    },
    SelectionPresentationVariant #parked: {
      Text               : '{i18n>ViewParked}',
      SelectionVariant   : { SelectOptions: [{ PropertyName: status_code, Ranges: [
        { Sign: #I, Option: #EQ, Low: 'WAITING_GR' }, { Sign: #I, Option: #EQ, Low: 'PURCHASING' }
      ]}]},
      PresentationVariant: ![@UI.PresentationVariant]
    },
    SelectionPresentationVariant #closed: {
      Text               : '{i18n>ViewClosed}',
      SelectionVariant   : { SelectOptions: [{ PropertyName: status_code, Ranges: [
        { Sign: #I, Option: #EQ, Low: 'POSTED' }, { Sign: #I, Option: #EQ, Low: 'RETURNED' }, { Sign: #I, Option: #EQ, Low: 'DUPLICATE' }
      ]}]},
      PresentationVariant: ![@UI.PresentationVariant]
    },
    LineItem: [
      { $Type: 'UI.DataFieldForAction', Action: 'ExceptionService.EntityContainer/checkIncomingInvoices', Label: '{i18n>CheckIncomingInvoices}' },
      { Value: Invoice,             ![@HTML5.CssDefaults]: { width: '7rem' }, ![@UI.Importance]: #High },
      { Value: SupplierName,        ![@HTML5.CssDefaults]: { width: '11.5rem' }, ![@UI.Importance]: #High },
      { Value: Summary,             ![@HTML5.CssDefaults]: { width: '15rem' }, ![@UI.Importance]: #High, Criticality: WarningCriticality, CriticalityRepresentation: #WithIcon },
      { Value: InvoiceGrossAmount,  ![@HTML5.CssDefaults]: { width: '9rem' }, ![@UI.Importance]: #High },
      { Value: DifferenceAmount,    ![@HTML5.CssDefaults]: { width: '8.5rem' }, ![@UI.Importance]: #High },
      { Value: proposedAction_code, ![@HTML5.CssDefaults]: { width: '12rem' }, ![@UI.Importance]: #High },
      { Value: AmountToPost,        ![@HTML5.CssDefaults]: { width: '9rem' }, ![@UI.Importance]: #High },
      { Value: status_code,         ![@HTML5.CssDefaults]: { width: '11rem' }, ![@UI.Importance]: #High, Criticality: StatusCriticality }
    ],
    Identification: [
      { $Type: 'UI.DataFieldForAction', Action: 'ExceptionService.approve',  Label: '{i18n>Approve}',  ![@UI.Importance]: #High, Criticality: #Positive },
      { $Type: 'UI.DataFieldForAction', Action: 'ExceptionService.sendBack', Label: '{i18n>SendBack}', ![@UI.Importance]: #High },
      { $Type: 'UI.DataFieldForAction', Action: 'ExceptionService.analyse',  Label: '{i18n>Analyse}',  ![@UI.Importance]: #High }
    ],
    DataPoint #status    : { Value: status_code,        Title: '{i18n>Status}', Criticality: StatusCriticality },
    DataPoint #invoiced  : { Value: InvoiceGrossAmount, Title: '{i18n>InvoiceGrossAmount}' },
    DataPoint #difference: { Value: DifferenceAmount,   Title: '{i18n>DifferenceAmount}' },
    DataPoint #post      : { Value: AmountToPost,       Title: '{i18n>AmountToPost}' },
    HeaderFacets: [
      { $Type: 'UI.ReferenceFacet', Target: '@UI.DataPoint#status' },
      { $Type: 'UI.ReferenceFacet', Target: '@UI.DataPoint#invoiced' },
      { $Type: 'UI.ReferenceFacet', Target: '@UI.DataPoint#difference' },
      { $Type: 'UI.ReferenceFacet', Target: '@UI.DataPoint#post' },
      { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#invoice' },
      { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#erp', ![@UI.Hidden]: isNotPosted }
    ],
    FieldGroup #invoice : { Data: [ { Value: Invoice }, { Value: CompanyCode }, { Value: DocumentDate } ] },
    FieldGroup #proposal: { Data: [
      { Value: proposedAction_code },
      { Value: Rationale },
      { Value: AmountToPost },
      { Value: AmountToClaim }
    ]},
    FieldGroup #release : { Data: [
      { Value: ReleaseRole },
      { Value: ReleaseReason },
      { Value: ProposedBy },
      { Value: OrderCreators },
      { Value: Warning, Criticality: WarningCriticality, ![@UI.Hidden]: hasNoWarning },
      { Value: FailedAttempts, ![@UI.Hidden]: hasNotFailed }
    ]},
    FieldGroup #draft   : { Data: [ { Value: DraftMessage } ] },
    FieldGroup #reading : { Data: [ { Value: LetterCategory }, { Value: LetterReadBy } ] },
    FieldGroup #erp     : { Data: [ { Value: ErpDocument }, { Value: ErpCreditMemo }, { Value: closedAt } ] },
    Facets: [
      { $Type: 'UI.ReferenceFacet', ID: 'Findings', Label: '{i18n>SectionFindings}', Target: 'findings/@UI.PresentationVariant' },
      { $Type: 'UI.CollectionFacet', ID: 'Proposal', Label: '{i18n>SectionProposal}', Facets: [
        { $Type: 'UI.ReferenceFacet', ID: 'Details', Label: '{i18n>SectionProposalDetails}', Target: '@UI.FieldGroup#proposal' },
        { $Type: 'UI.ReferenceFacet', ID: 'Release', Label: '{i18n>SectionRelease}',         Target: '@UI.FieldGroup#release' }
      ]},
      { $Type: 'UI.ReferenceFacet', ID: 'Options',  Label: '{i18n>SectionOptions}', Target: 'options/@UI.PresentationVariant', ![@UI.Hidden]: hasNoOptions },
      { $Type: 'UI.ReferenceFacet', ID: 'Match',    Label: '{i18n>SectionMatch}',   Target: 'lines/@UI.PresentationVariant' },
      { $Type: 'UI.CollectionFacet', ID: 'Message', Label: '{i18n>SectionMessage}', Facets: [
        { $Type: 'UI.ReferenceFacet', ID: 'MessageText', Target: 'messages/@UI.PresentationVariant' },
        { $Type: 'UI.ReferenceFacet', ID: 'Reading',     Label: '{i18n>SectionMessageReading}', Target: '@UI.FieldGroup#reading' }
      ]},
      { $Type: 'UI.ReferenceFacet', ID: 'Draft',     Label: '{i18n>SectionDraft}',     Target: '@UI.FieldGroup#draft' },
      { $Type: 'UI.ReferenceFacet', ID: 'Decisions', Label: '{i18n>SectionDecisions}', Target: 'decisions/@UI.PresentationVariant' }
    ]
  }
);

// The check opens exceptions, so the list has to be read again
annotate ExceptionService.checkIncomingInvoices with @(
  Common.SideEffects: { TargetEntities: ['/ExceptionService.EntityContainer/Exceptions'] }
);

annotate ExceptionService.Exceptions with actions {
  analyse  @(
    Core.OperationAvailable              : _it.canAnalyse,
    cds.odata.bindingparameter.name      : '_it',
    Common.SideEffects                   : { TargetProperties: ['_it/*'], TargetEntities: ['_it/findings', '_it/options', '_it/lines', '_it/decisions'] }
  );
  approve  @(
    Core.OperationAvailable              : _it.canApprove,
    cds.odata.bindingparameter.name      : '_it',
    Common.SideEffects                   : { TargetProperties: ['_it/*'], TargetEntities: ['_it/findings', '_it/options', '_it/lines', '_it/decisions'] }
  );
  sendBack @(
    Core.OperationAvailable              : _it.canSendBack,
    cds.odata.bindingparameter.name      : '_it',
    Common.SideEffects                   : { TargetProperties: ['_it/*'], TargetEntities: ['_it/options', '_it/decisions'] }
  );
};

annotate ExceptionService.Findings with {
  ID                  @UI.Hidden;
  type                @title: '{i18n>Finding}'  @Common: { Text: type.name, TextArrangement: #TextOnly };
  SupplierInvoiceItem @title: '{i18n>SupplierInvoiceItem}';
  PurchaseOrder       @title: '{i18n>PurchaseOrder}';
  PurchaseOrderItem   @title: '{i18n>PurchaseOrderItem}';
  Expected            @title: '{i18n>Expected}';
  Actual              @title: '{i18n>Actual}';
  DifferenceAmount    @title: '{i18n>DifferenceAmount}' @Measures.ISOCurrency: DocumentCurrency;
  ToleranceKey        @title: '{i18n>ToleranceKey}';
  Explanation         @title: '{i18n>Explanation}';
};

annotate ExceptionService.Findings with @UI: {
  HeaderInfo         : { TypeName: '{i18n>Finding}', TypeNamePlural: '{i18n>SectionFindings}' },
  PresentationVariant: { SortOrder: [{ Property: position }], Visualizations: ['@UI.LineItem'] },
  LineItem           : [
    { Value: type_code,        ![@HTML5.CssDefaults]: { width: '9rem' }, ![@UI.Importance]: #High, Criticality: #Negative, CriticalityRepresentation: #WithoutIcon },
    { Value: Explanation,      ![@HTML5.CssDefaults]: { width: '40rem' }, ![@UI.Importance]: #High },
    { Value: Expected,         ![@HTML5.CssDefaults]: { width: '10rem' }, ![@UI.Importance]: #High },
    { Value: Actual,           ![@HTML5.CssDefaults]: { width: '10rem' }, ![@UI.Importance]: #High },
    { Value: DifferenceAmount, ![@HTML5.CssDefaults]: { width: '9rem' }, ![@UI.Importance]: #High }
  ]
};

annotate ExceptionService.MatchLines with {
  ID                  @UI.Hidden;
  QuantityCriticality @UI.Hidden;
  AmountCriticality   @UI.Hidden;
  SupplierInvoiceItem @title: '{i18n>SupplierInvoiceItem}';
  PurchaseOrder       @title: '{i18n>PurchaseOrder}';
  PurchaseOrderItem   @title: '{i18n>PurchaseOrderItem}';
  ItemText            @title: '{i18n>ItemText}';
  Unit                @title: '{i18n>Unit}';
  OrderedQuantity     @title: '{i18n>OrderedQuantity}'  @Measures.Unit: Unit;
  ReceivedQuantity    @title: '{i18n>ReceivedQuantity}' @Measures.Unit: Unit;
  InvoicedBefore      @title: '{i18n>InvoicedBefore}'   @Measures.Unit: Unit;
  InvoicedQuantity    @title: '{i18n>InvoicedQuantity}' @Measures.Unit: Unit;
  AcceptedQuantity    @title: '{i18n>AcceptedQuantity}' @Measures.Unit: Unit;
  OrderAmount         @title: '{i18n>OrderAmount}'      @Measures.ISOCurrency: DocumentCurrency;
  InvoicedAmount      @title: '{i18n>InvoicedAmount}'   @Measures.ISOCurrency: DocumentCurrency;
  AcceptedAmount      @title: '{i18n>AcceptedAmount}'   @Measures.ISOCurrency: DocumentCurrency;
};

annotate ExceptionService.MatchLines with @UI: {
  HeaderInfo         : { TypeName: '{i18n>SupplierInvoiceItem}', TypeNamePlural: '{i18n>SectionMatch}' },
  PresentationVariant: { SortOrder: [{ Property: SupplierInvoiceItem }], Visualizations: ['@UI.LineItem'] },
  LineItem           : [
    { Value: PurchaseOrder,     ![@HTML5.CssDefaults]: { width: '7.5rem' }, ![@UI.Importance]: #High },
    { Value: PurchaseOrderItem, ![@HTML5.CssDefaults]: { width: '4rem' }, ![@UI.Importance]: #High },
    { Value: ItemText,          ![@HTML5.CssDefaults]: { width: '13rem' }, ![@UI.Importance]: #High },
    { Value: OrderedQuantity,   ![@HTML5.CssDefaults]: { width: '7rem' }, ![@UI.Importance]: #High },
    { Value: ReceivedQuantity,  ![@HTML5.CssDefaults]: { width: '7rem' }, ![@UI.Importance]: #High },
    { Value: InvoicedBefore,    ![@HTML5.CssDefaults]: { width: '7.5rem' }, ![@UI.Importance]: #High },
    { Value: InvoicedQuantity,  ![@HTML5.CssDefaults]: { width: '7.5rem' }, ![@UI.Importance]: #High, Criticality: QuantityCriticality, CriticalityRepresentation: #WithoutIcon },
    { Value: OrderAmount,       ![@HTML5.CssDefaults]: { width: '9rem' }, ![@UI.Importance]: #High },
    { Value: InvoicedAmount,    ![@HTML5.CssDefaults]: { width: '8.5rem' }, ![@UI.Importance]: #High, Criticality: AmountCriticality, CriticalityRepresentation: #WithoutIcon },
    { Value: AcceptedAmount,    ![@HTML5.CssDefaults]: { width: '9.5rem' }, ![@UI.Importance]: #High }
  ]
};

annotate ExceptionService.ResolutionOptions with {
  ID            @UI.Hidden;
  version       @UI.Hidden;
  canChoose     @UI.Hidden;
  action        @title: '{i18n>Action}'        @Common: { Text: action.name, TextArrangement: #TextOnly };
  isProposed    @title: '{i18n>IsProposed}';
  AmountToPost  @title: '{i18n>AmountToPost}'  @Measures.ISOCurrency: DocumentCurrency;
  AmountToClaim @title: '{i18n>AmountToClaim}' @Measures.ISOCurrency: DocumentCurrency;
  ReleaseRole   @title: '{i18n>ReleaseRole}'   @Common: { Text: neededRole.name, TextArrangement: #TextOnly };
};

annotate ExceptionService.ResolutionOptions with @UI: {
  HeaderInfo         : { TypeName: '{i18n>Action}', TypeNamePlural: '{i18n>SectionOptions}' },
  PresentationVariant: { SortOrder: [{ Property: position }], Visualizations: ['@UI.LineItem'] },
  LineItem           : [
    { Value: action_code,   ![@HTML5.CssDefaults]: { width: '12rem' }, ![@UI.Importance]: #High },
    { Value: action.descr,  ![@HTML5.CssDefaults]: { width: '27rem' }, ![@UI.Importance]: #High, Label: '{i18n>Explanation}' },
    { Value: AmountToPost,  ![@HTML5.CssDefaults]: { width: '9rem' }, ![@UI.Importance]: #High },
    { Value: AmountToClaim, ![@HTML5.CssDefaults]: { width: '9rem' }, ![@UI.Importance]: #High },
    { Value: ReleaseRole,   ![@HTML5.CssDefaults]: { width: '11rem' }, ![@UI.Importance]: #High },
    { Value: isProposed,    ![@HTML5.CssDefaults]: { width: '5.5rem' }, ![@UI.Importance]: #High },
    { $Type: 'UI.DataFieldForAction', Action: 'ExceptionService.choose', Label: '{i18n>Choose}', Inline: true, ![@UI.Importance]: #High }
  ]
};

annotate ExceptionService.ResolutionOptions with actions {
  choose @(
    Core.OperationAvailable              : _it.canChoose,
    cds.odata.bindingparameter.name      : '_it',
    Common.SideEffects.TargetEntities    : ['_it/exception', '_it/exception/options', '_it/exception/findings', '_it/exception/lines', '_it/exception/decisions']
  );
};

annotate ExceptionService.Decisions with {
  ID        @UI.Hidden;
  sequence  @title: '{i18n>DecisionSequence}';
  kind      @title: '{i18n>DecisionKind}' @Common: { Text: kindOf.name, TextArrangement: #TextOnly };
  action    @title: '{i18n>Action}'       @Common: { Text: action.name, TextArrangement: #TextOnly };
  Note      @title: '{i18n>Note}'         @UI.MultiLineText;
  decidedBy @title: '{i18n>DecidedBy}';
  DecidedAs @title: '{i18n>DecidedAs}'    @Common: { Text: role.name, TextArrangement: #TextOnly };
  decidedAt @title: '{i18n>DecidedAt}';
};

annotate ExceptionService.Decisions with @UI: {
  HeaderInfo         : { TypeName: '{i18n>DecisionKind}', TypeNamePlural: '{i18n>SectionDecisions}' },
  PresentationVariant: { SortOrder: [{ Property: sequence }], Visualizations: ['@UI.LineItem'] },
  LineItem           : [
    { Value: sequence,    ![@HTML5.CssDefaults]: { width: '4.5rem' }, ![@UI.Importance]: #High },
    { Value: kind,        ![@HTML5.CssDefaults]: { width: '10rem' }, ![@UI.Importance]: #High },
    { Value: action_code, ![@HTML5.CssDefaults]: { width: '12rem' }, ![@UI.Importance]: #High },
    { Value: Note,        ![@HTML5.CssDefaults]: { width: '22rem' }, ![@UI.Importance]: #High },
    { Value: decidedBy,   ![@HTML5.CssDefaults]: { width: '8rem' }, ![@UI.Importance]: #High },
    { Value: DecidedAs,   ![@HTML5.CssDefaults]: { width: '12rem' }, ![@UI.Importance]: #High },
    { Value: decidedAt,   ![@HTML5.CssDefaults]: { width: '13rem' }, ![@UI.Importance]: #High }
  ]
};

annotate ExceptionService.SupplierMessages with {
  ID         @UI.Hidden;
  ReceivedAt @title: '{i18n>ReceivedAt}';
  Sender     @title: '{i18n>Sender}';
  Subject    @title: '{i18n>Subject}';
  Body       @title: '{i18n>Body}';
};

annotate ExceptionService.SupplierMessages with @UI: {
  HeaderInfo         : { TypeName: '{i18n>Body}', TypeNamePlural: '{i18n>SectionMessage}' },
  PresentationVariant: { SortOrder: [{ Property: ReceivedAt }], Visualizations: ['@UI.LineItem'] },
  LineItem           : [
    { Value: Sender,     ![@HTML5.CssDefaults]: { width: '13rem' }, ![@UI.Importance]: #High },
    { Value: Subject,    ![@HTML5.CssDefaults]: { width: '14rem' }, ![@UI.Importance]: #High },
    { Value: Body,       ![@HTML5.CssDefaults]: { width: '36rem' }, ![@UI.Importance]: #High },
    { Value: ReceivedAt, ![@HTML5.CssDefaults]: { width: '12rem' }, ![@UI.Importance]: #High }
  ]
};
