BEGIN;
CREATE FUNCTION iam.reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'IAM audit is append-only'; END $$;
REVOKE ALL ON FUNCTION iam.reject_audit_mutation() FROM PUBLIC;
CREATE TRIGGER iam_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON iam.audit_events
 FOR EACH STATEMENT EXECUTE FUNCTION iam.reject_audit_mutation();
REVOKE UPDATE,DELETE,TRUNCATE ON iam.audit_events FROM PUBLIC;
COMMIT;
