-- Row triggers do not fire for TRUNCATE, so it needs its own.
CREATE TRIGGER financial_record_no_truncate BEFORE TRUNCATE ON "FinancialRecord" FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON "AuditLog" FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
