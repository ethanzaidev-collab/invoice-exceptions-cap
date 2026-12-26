using {ap} from '../db';

/** The record, for auditors only. It lists refused attempts as well. Nothing in the application changes an entry. */
@path    : '/odata/v4/audit'
@requires: 'APAuditor'
service AuditService {
  @restrict: [{ grant: 'READ', to: 'APAuditor', where: (CompanyCode = $user.CompanyCode) }]
  entity AuditLog as projection on ap.AuditLog;
}
