-- Upgrade only, after draining/fencing owners and adopting finite source policy.
-- Enforce new writes without rewriting historical authority or ownership.
ALTER TABLE iam.execution_authorizations ADD CONSTRAINT runtime_finite_expires_at CHECK (revoked_at IS NOT NULL OR expires_at IS NULL OR isfinite(expires_at)) NOT VALID;
ALTER TABLE iam.independent_authorizations ADD CONSTRAINT runtime_finite_expires_at CHECK (consumed_at IS NOT NULL OR expires_at IS NULL OR isfinite(expires_at)) NOT VALID;
ALTER TABLE iam.login_requests ADD CONSTRAINT runtime_finite_expires_at CHECK (expires_at IS NULL OR isfinite(expires_at)) NOT VALID;
ALTER TABLE iam.recovery_sessions ADD CONSTRAINT runtime_finite_expires_at CHECK (expires_at IS NULL OR isfinite(expires_at)) NOT VALID;
ALTER TABLE iam.service_grants ADD CONSTRAINT runtime_finite_expires_at CHECK (revoked_at IS NOT NULL OR expires_at IS NULL OR isfinite(expires_at)) NOT VALID;
ALTER TABLE iam.sessions ADD CONSTRAINT runtime_finite_expires_at CHECK (revoked_at IS NOT NULL OR expires_at IS NULL OR isfinite(expires_at)) NOT VALID;
ALTER TABLE iam.signing_keys ADD CONSTRAINT runtime_finite_valid_until CHECK (revoked_at IS NOT NULL OR valid_until IS NULL OR isfinite(valid_until)) NOT VALID;
ALTER TABLE pm_live.commands ADD CONSTRAINT runtime_finite_lease_until CHECK (lease_until IS NULL OR isfinite(lease_until)) NOT VALID;
ALTER TABLE pm_planning.event_outbox ADD CONSTRAINT runtime_finite_lease_until CHECK (lease_until IS NULL OR isfinite(lease_until)) NOT VALID;
ALTER TABLE pm_planning.llm_calls ADD CONSTRAINT runtime_finite_dispatch_expires_at CHECK (dispatch_expires_at IS NULL OR isfinite(dispatch_expires_at)) NOT VALID;
ALTER TABLE pm_planning.model_lanes ADD CONSTRAINT runtime_finite_lease_until CHECK (lease_until IS NULL OR isfinite(lease_until)) NOT VALID;
ALTER TABLE pm_planning.operations ADD CONSTRAINT runtime_finite_lease_until CHECK (lease_until IS NULL OR isfinite(lease_until)) NOT VALID;
ALTER TABLE pm_planning.publications ADD CONSTRAINT runtime_finite_lease_until CHECK (lease_until IS NULL OR isfinite(lease_until)) NOT VALID;
ALTER TABLE pm_planning.write_intents ADD CONSTRAINT runtime_finite_lease_until CHECK (lease_until IS NULL OR isfinite(lease_until)) NOT VALID;
ALTER TABLE pm_proposal.runs ADD CONSTRAINT runtime_finite_lease_until CHECK (lease_until IS NULL OR isfinite(lease_until)) NOT VALID;
ALTER TABLE pm_reporting.operations ADD CONSTRAINT runtime_finite_lease_until CHECK (lease_until IS NULL OR isfinite(lease_until)) NOT VALID;
ALTER TABLE pm_reporting.publications ADD CONSTRAINT runtime_finite_lease_until CHECK (lease_until IS NULL OR isfinite(lease_until)) NOT VALID;
ALTER TABLE pm_workspace.lifecycle_operations ADD CONSTRAINT runtime_finite_lease_until CHECK (lease_until IS NULL OR isfinite(lease_until)) NOT VALID;
ALTER TABLE pm_workspace.sessions ADD CONSTRAINT runtime_finite_expires CHECK (expires IS NULL OR isfinite(expires)) NOT VALID;
