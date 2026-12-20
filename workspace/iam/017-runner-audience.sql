BEGIN;
ALTER TABLE iam.token_renewals DROP CONSTRAINT token_renewals_audience_check;
ALTER TABLE iam.token_renewals ADD CONSTRAINT token_renewals_audience_check
 CHECK(audience IN ('auto-pm:n8n','auto-pm:tool-gateway','auto-pm:callback','auto-pm:runner'));
COMMIT;
