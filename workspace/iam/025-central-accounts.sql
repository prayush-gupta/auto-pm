BEGIN;
-- Reserve creation intent independently of native IDs; retries cannot give one
-- native email identity to two Auto-PM users. Existing/manual links are untouched.
CREATE UNIQUE INDEX IF NOT EXISTS central_native_email ON iam.managed_accounts(system,lower(desired->>'email')) WHERE origin='central-user';
COMMIT;
