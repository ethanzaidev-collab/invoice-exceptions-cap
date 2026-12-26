using {ap} from '../db';

/**
 * The workbench. Reading is open to the three roles, for the company codes assigned to the user. There is no way to
 * change data other than the four actions, and what an action may do depends on more than the role:
 * see srv/domain/authority.ts.
 */
@path    : '/odata/v4/exceptions'
@requires: ['APClerk', 'APApprover', 'APAuditor']
service ExceptionService {

  @restrict: [
    { grant: 'READ', to: ['APClerk', 'APApprover', 'APAuditor'], where: (CompanyCode = $user.CompanyCode) },
    { grant: 'analyse', to: 'APClerk', where: (CompanyCode = $user.CompanyCode) },
    { grant: 'approve', to: ['APClerk', 'APApprover'], where: (CompanyCode = $user.CompanyCode) },
    { grant: 'sendBack', to: 'APApprover', where: (CompanyCode = $user.CompanyCode) }
  ]
  entity Exceptions        as
    projection on ap.InvoiceExceptions {
      *,
      status.criticality      as StatusCriticality,
      case when Warning is null then 0 else 2 end as WarningCriticality : Integer,
      case when Warning is null then true else false end as hasNoWarning : Boolean,
      case when ErpDocument is null then true else false end as isNotPosted : Boolean,
      case when status.code in ('DECISION', 'SENT_BACK') then false else true end as hasNoOptions : Boolean,
      case when run.Attempts > 0 then false else true end as hasNotFailed : Boolean,
      run.Attempts            as FailedAttempts,
      /** What this user can do now. For the buttons only; every action checks again. */
      virtual null            as canAnalyse  : Boolean,
      virtual null            as canApprove  : Boolean,
      virtual null            as canSendBack : Boolean
    }
    excluding { ProposalDigest, lastDecision, invoice, run }
    // The actions return nothing on purpose. The agent starts after the commit, and an answer composed before it
    // would show a state that is out of date by the time it arrives. Clients read the exception again.
    actions {
      /** Reads orders, receipts and the supplier's message again and makes a new proposal. */
      action analyse();
      /** Releases the proposal of the version named in If-Match and has it carried out. */
      action approve(Note : String(500) @title: '{i18n>Note}');
      /** Hands the exception back to the clerk. */
      action sendBack(Note : String(500) @title: '{i18n>Reason}' @mandatory);
    };

  @restrict: [{ grant: 'READ', to: ['APClerk', 'APApprover', 'APAuditor'], where: (exception.CompanyCode = $user.CompanyCode) }]
  entity Findings          as projection on ap.Findings;

  @restrict: [{ grant: 'READ', to: ['APClerk', 'APApprover', 'APAuditor'], where: (exception.CompanyCode = $user.CompanyCode) }]
  entity MatchLines        as projection on ap.MatchLines;

  @restrict: [
    { grant: 'READ', to: ['APClerk', 'APApprover', 'APAuditor'], where: (exception.CompanyCode = $user.CompanyCode) },
    { grant: 'choose', to: 'APClerk', where: (exception.CompanyCode = $user.CompanyCode) }
  ]
  entity ResolutionOptions as projection on ap.ResolutionOptions {
      *,
      virtual null as canChoose : Boolean
    }
    actions {
      /** Makes this the proposal, instead of the one suggested. */
      action choose();
    };

  @restrict: [{ grant: 'READ', to: ['APClerk', 'APApprover', 'APAuditor'], where: (exception.CompanyCode = $user.CompanyCode) }]
  entity Decisions         as projection on ap.Decisions excluding { ProposalDigest };

  @restrict: [{ grant: 'READ', to: ['APClerk', 'APApprover', 'APAuditor'], where: (CompanyCode = $user.CompanyCode) }]
  entity SupplierMessages  as
    projection on ap.SupplierMessages {
      *,
      invoice.CompanyCode as CompanyCode
    }
    excluding { invoice };

  @readonly entity Statuses          as projection on ap.Statuses;
  @readonly entity ResolutionActions as projection on ap.ResolutionActions;
  @readonly entity FindingTypes      as projection on ap.FindingTypes;
  @readonly entity UnitsOfMeasure    as projection on ap.config.UnitsOfMeasure;
  @readonly entity Codes             as projection on ap.Codes;

  /** Matches the invoices that came in and opens an exception for each one that does not agree with its order. */
  @requires: 'APClerk'
  action checkIncomingInvoices() returns {
    checked    : Integer;
    matched    : Integer;
    exceptions : Integer;
    failed     : Integer;
  };
}

annotate ap.InvoiceExceptions with { version @odata.etag };
annotate ap.ResolutionOptions with { version @odata.etag };
