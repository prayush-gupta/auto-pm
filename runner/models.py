"""Accepted local pilot profile. Deployments may narrow limits further."""
import re
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .store import Fault

SHA = re.compile(r"(?:[0-9a-f]{40}|[0-9a-f]{64})\Z")


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class StatusMap(Strict):
    started: str = Field(min_length=1, max_length=250)
    ready: str = Field(min_length=1, max_length=250)
    clarification: str = Field(min_length=1, max_length=250)
    failed: str | None = Field(default=None, min_length=1, max_length=250)

    @model_validator(mode="after")
    def distinct_names(self):
        names = [self.started, self.ready, self.clarification]
        if self.failed:
            names.append(self.failed)
        if any(not n.strip() or n != n.strip() for n in names) or len({n.casefold() for n in names}) != len(names):
            raise ValueError("Use distinct status names without surrounding whitespace")
        return self


class Criterion(Strict):
    id: str = Field(min_length=1, max_length=120)
    text: str = Field(min_length=1, max_length=8192)


class ImplementationTask(Strict):
    id: str = Field(pattern=r"^[1-9][0-9]*$")
    key: str = Field(pattern=r"^T[0-9]{2}$")
    title: str = Field(min_length=1, max_length=1024)
    description: str = Field(min_length=1, max_length=40000)
    lock_version: int = Field(ge=0)
    depends_on: list[str] = Field(default_factory=list, max_length=8)


class WorkPackage(Strict):
    id: str = Field(pattern=r"^(?:[1-9][0-9]*|im-[0-9a-f]{64})$")
    project_id: str = Field(pattern=r"^(?:[1-9][0-9]*|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$")
    title: str = Field(min_length=1, max_length=1024)
    description: str = Field(max_length=65536)
    acceptance_criteria: list[Criterion] = Field(default_factory=list, max_length=100)
    implementation_tasks: list[ImplementationTask] = Field(default_factory=list, max_length=8)
    task_plan_hash: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")

    @model_validator(mode="after")
    def ordered_tasks(self):
        known=set()
        for task in self.implementation_tasks:
            if task.id in known or len(set(task.depends_on)) != len(task.depends_on) or any(dep not in known for dep in task.depends_on):
                raise ValueError("Implementation tasks need unique IDs and ordered prerequisites")
            known.add(task.id)
        return self


class Repo(Strict):
    repository_id: str = Field(pattern=r"^[A-Za-z0-9_-]+$")
    base_branch: str = Field(min_length=1, max_length=200)
    base_sha: str = Field(pattern=r"^([0-9a-f]{40}|[0-9a-f]{64})$")


class Policy(Strict):
    allowed_providers: list[Literal["ollama", "openai_compatible"]] = Field(min_length=1, max_length=1)
    cloud_authorized: bool
    max_attempts: int = Field(ge=1, le=3)
    max_duration_seconds: int = Field(ge=1, le=3600)
    max_cost_usd: Literal[0]


class ClosedModelBinding(Strict):
    provider: Literal["openai_compatible"]
    model: str = Field(min_length=1, max_length=512)
    key_id: str = Field(pattern=r"^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$")
    base_url: str = Field(min_length=1, max_length=2048)
    configuration_revision: str = Field(pattern=r"^[1-9][0-9]*$")


class DesignReference(Strict):
    bundleHash: str = Field(pattern=r"^[0-9a-f]{64}$")
    manifestReference: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$")


class Submission(Strict):
    design_reference: DesignReference | None = None
    schema_version: Literal["1.0"]
    idempotency_key: str = Field(min_length=1, max_length=350)
    job_type: Literal["develop","remediate","qa_stage_one","qa_stage_two","research","documentation"]
    execution_mode: Literal["automated_development","qa","research","documentation"]
    model: str | None = Field(default=None, min_length=1, max_length=512)
    model_binding: ClosedModelBinding | None = None
    key_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$")
    sandbox_profile: Literal["local_only","research_web"]
    work_package: WorkPackage
    repository: Repo | None = None
    inputs: dict
    policy: Policy
    correlation: dict[str, str] = Field(default_factory=dict)

    @model_validator(mode="after")
    def check_context(self):
        job = self.job_type
        qualified = self.work_package.id.startswith('im-')
        if qualified == self.work_package.project_id.isdecimal() or (qualified and
                (job not in ('qa_stage_one','qa_stage_two') or not self.correlation.get('integration_work') or self.key_id)):
            raise ValueError('Qualified tracker identity requires an approved integration QA job')
        if self.model and (job not in ("develop", "remediate", "qa_stage_one") or any(ord(c) < 32 or ord(c) == 127 for c in self.model)):
            raise ValueError("Enter a model name without control characters")
        if self.key_id:
            if not self.model_binding or self.model_binding.key_id != self.key_id or self.model_binding.model != self.model:
                raise ValueError("Closed assignments require their frozen server binding")
            if not self.model or self.policy.allowed_providers != ["openai_compatible"] or not self.policy.cloud_authorized or self.policy.max_attempts != 1:
                raise ValueError("Closed assignments require an explicit broker policy and one attempt")
        elif self.model_binding is not None or self.policy.cloud_authorized or self.policy.allowed_providers != ["ollama"]:
            raise ValueError("A project key assignment is required for closed inference")
        fields = self.inputs
        mode = {"develop":"automated_development","remediate":"automated_development",
                "qa_stage_one":"qa","qa_stage_two":"qa"}.get(job, job)
        if self.execution_mode != mode or self.sandbox_profile != ("research_web" if job == "research" else "local_only"):
            raise ValueError("Incompatible execution mode or sandbox profile")
        if job != "research" and not self.repository:
            raise ValueError("Repository context required")
        criteria = self.work_package.acceptance_criteria
        if mode in ("qa", "automated_development") and (not criteria or len({c.id for c in criteria}) != len(criteria)):
            raise ValueError("Distinct acceptance criteria required")
        required = {
            "develop": set(), "remediate": {"commit_sha","parent_run_id","findings","prior_reports"},
            "qa_stage_one": {"commit_sha","test_context"},
            "qa_stage_two": {"commit_sha","qa_pass","test_bundle_hash","test_output_id","cycle"},
            "research": {"source_manifest_version","approved_sources"},
            "documentation": {"approved_brief_version","document_kind","output_branch"}
        }[job]
        if job == "documentation" and fields.get("document_kind") == "implementation":
            required |= {"target_sha","qa_report_id","integration_evidence_id"}
        if job == "qa_stage_two" and fields.get("qa_pass") == "reconciliation":
            required |= {"blind_report_id","stage_one_report_id","resolution_history"}
        gate_revision = None
        if job == "develop" and "gate1" in self.correlation and "story_revision" in fields:
            gate_revision = fields["story_revision"]
            branch = f"pm/{self.work_package.id}/{gate_revision}"
            if (not isinstance(gate_revision,str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,120}",gate_revision)
                    or fields.get("job_branch") != branch or self.correlation.get("gate1") != f"gate1:{self.work_package.id}:{gate_revision}"):
                raise ValueError("Invalid Gate 1 revision or branch")
            required = {"job_branch","story_revision"}
        if set(fields) != required:
            raise ValueError("Unexpected or missing job-specific inputs")
        for name in required:
            val = fields[name]
            if name in ("findings","prior_reports","approved_sources","resolution_history"):
                if not isinstance(val,list) or (not val and name != "resolution_history") or not all(isinstance(x,str) and x.strip() for x in val):
                    raise ValueError("Expected reference list for " + name)
            elif name == "cycle":
                if type(val) is not int or val < 1:
                    raise ValueError("Invalid QA cycle")
            elif not isinstance(val,str) or not val.strip() or len(val)>4096:
                raise ValueError("Invalid " + name)
        for name in ("commit_sha","target_sha"):
            if name in fields and not SHA.fullmatch(fields[name]):
                raise ValueError("Full commit SHA required")
        if job == "qa_stage_two" and (fields["qa_pass"] not in ("blind","reconciliation") or
                                      not re.fullmatch(r"[0-9a-f]{64}",fields["test_bundle_hash"])):
            raise ValueError("Invalid QA pass or bundle hash")
        if job == "documentation" and fields["document_kind"] not in ("brief","implementation"):
            raise ValueError("Unknown document kind")
        parts = self.idempotency_key.split(":")
        suffix = {"develop": [self.repository.base_sha] if self.repository else [],
                  "research":[fields.get("source_manifest_version")],
                  "documentation":[fields.get("approved_brief_version"),fields.get("target_sha","none")],
                  "qa_stage_two":[fields.get("commit_sha"),fields.get("qa_pass")]}.get(job,[fields.get("commit_sha")])
        if (parts[:2] != [self.work_package.id,job] or len(parts)<4 or
                (parts[2] != gate_revision if gate_revision else not re.fullmatch(r"[1-9][0-9]*",parts[2])) or parts[3:]!=suffix):
            raise ValueError("Key must match work package, job type, submission number and inputs")
        return self


class IdeaRevision(Strict):
    type: Literal["User Story", "Task"] = "User Story"
    work_package_id: int = Field(gt=0,strict=True)
    lock_version: int = Field(ge=0,strict=True)
    status: Literal["Idea", "Clarified"] = "Idea"


class IdeaScan(Strict):
    project_id: int = Field(gt=0,strict=True)
    ideas: list[IdeaRevision]


class Claim(Strict):
    scope: Literal["dispatch","groom"]
    key: str = Field(min_length=1,max_length=350)
    project_id: int = Field(gt=0,strict=True)
    work_package_id: int = Field(gt=0,strict=True)
    lock_version: int = Field(ge=0,strict=True)
    status: str = Field(min_length=1, max_length=250)
    type: str = Field(min_length=1, max_length=250)

    def identity(self):
        event = f"{self.work_package_id}:{self.lock_version}"
        allowed = {event} if self.scope == "dispatch" else {"ORCH-" + event, "ORCH-" + event + ":tracker"}
        if self.key not in allowed:
            raise Fault(400,"invalid_event_key")
        return self.model_dump()


class Completion(Strict):
    attempt_number: int = Field(ge=1)
    state: Literal["completed","failed"]
    result: dict


class Command(Strict):
    expected_fencing_token: int = Field(ge=0)
    expected_state: str
    reason: str = Field(min_length=1,max_length=500)
