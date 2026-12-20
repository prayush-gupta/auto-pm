"""Stage 1 QA: author a bundle, execute it, then finish under the same fence."""
import json
from .job_leases import maintain_job_lease

from .author import draft, local_model
from .evidence import record_report
from .execution_profiles import select
from .processes import ProcessCancelled
from .qa_coverage import recorded_criteria
from .sandbox import EmptyDiscovery, ExecutionError, MissingImage, run_tests


def blocked(store, job_id, kind):
    start=store.transition(job_id,"start")
    if start["state"]!="running":
        return start
    return store.transition(job_id,"finish",start["fencing_token"],{
        "outcome":"unsupported","stage":kind,"deliverable":"blocked_pending_implementation"})


def criteria_from(wp, evidence_id, exit_code):
    # Retained callers without a stored case receipt cannot infer coverage.
    from .qa_coverage import criteria
    return criteria(wp,evidence_id,exit_code)


def qa_outcome(exit_code, rows):
    if exit_code!=0 or any(row['verdict']=='fail' for row in rows):
        return 'tests_failed'
    return 'success' if rows and all(row['verdict']=='pass' for row in rows) else 'coverage_unverified'


@maintain_job_lease
def stage_one(store, job_id, repo, repository_id, model, paths, generate=local_model,
              run=run_tests, image=None):
    try:
        with store.transaction() as db:
            visual_request=json.loads(store.job_row(db,job_id)['request'])
        if visual_request.get('design_reference'):
            import os
            if os.getenv('AUTO_PM_OPENCODE') or os.getenv('AUTO_PM_IAM_OPENCODE') == '1':
                raise ValueError('The selected OpenCode route cannot deliver approved design images')
            from .design_reference_loader import loader
            proposal=draft(store,job_id,repo,repository_id,model,paths,local_model,finalize=False,image=image,design_reference_loader=loader(store))
        else:
            proposal=draft(store,job_id,repo,repository_id,model,paths,generate,finalize=False,image=image)
    except ProcessCancelled:
        raise
    except Exception:
        with store.transaction() as db:
            return store.view(store.job_row(db,job_id))
    if proposal["state"]!="running":
        return proposal
    fence=proposal["fencing_token"]
    store.heartbeat(job_id,"qa",fence)
    with store.transaction() as db:
        row=store.job_row(db,job_id)
        req=json.loads(row["request"])
    profile, image = select(req, image)
    wp=req["work_package"]
    sha=req["inputs"]["commit_sha"]
    bundle=proposal["result"].get("test_bundle_hash")
    receipt={**(proposal["result"] or {}), "commit_sha":sha, "work_package_id":wp["id"],
             "test_context":req["inputs"].get("test_context")}
    if not image:
        return store.transition(job_id,"finish",fence,{
            **receipt,"outcome":"missing_image","deliverable":"unexecuted_test_bundle"})
    if not bundle:
        return store.transition(job_id,"finish",fence,{
            **receipt,"outcome":"empty_discovery","deliverable":"unexecuted_test_bundle"})
    try:
        tested=run(store,repo,wp["project_id"],wp["id"],sha,bundle,image)
    except MissingImage:
        return store.transition(job_id,"finish",fence,{
            **receipt,"outcome":"missing_image","deliverable":"unexecuted_test_bundle"})
    except EmptyDiscovery as error:
        return store.transition(job_id,"finish",fence,{
            **receipt,"outcome":"empty_discovery","error":str(error)[:200],
            "deliverable":"unexecuted_test_bundle"})
    except ExecutionError as error:
        return store.transition(job_id,"finish",fence,{
            **receipt,"outcome":"execution_error","error":str(error)[:200],
            "deliverable":"unexecuted_test_bundle"})
    except ProcessCancelled:
        raise
    except Exception as error:
        return store.transition(job_id,"finish",fence,{
            **receipt,"outcome":"execution_error","error":str(error)[:300],
            "deliverable":"unexecuted_test_bundle"})
    if tested.get("outcome") == "timeout":
        return store.transition(job_id,"finish",fence,{
            **receipt,**tested,"outcome":"timeout","deliverable":"stage_one_receipt"})
    payload={"test_output_id":tested["test_output_id"],
             "criteria":recorded_criteria(store,wp,tested["test_output_id"],tested["exit_code"])}
    from .test_quality import scenario_gaps
    mapping = {row['id']: row['test_ids'] for row in payload['criteria']}
    payload['scenario_gaps'] = receipt['scenario_gaps'] = scenario_gaps(wp['acceptance_criteria'], mapping)
    payload['quality'] = tested.get('quality', [])
    if tested.get('repository_tests'):
        from .sandbox import run_baseline
        try:
            regression = run_baseline(store, repo, wp['project_id'], wp['id'], sha, profile, image)
        except ProcessCancelled:
            raise
        except Exception:
            regression = {'status': 'infrastructure failure'}
        payload['regression'] = receipt['regression'] = regression
    if (receipt.get('regression', {}).get('status', 'passed') != 'passed' or
            any(issue['reason']=='constant assertions' and issue['requirements'] for issue in payload['quality'])):
        for row in payload['criteria']:
            if row['verdict']=='pass':
                row.update(verdict='not_verifiable', rationale='Review repository regression and ineffective test evidence.')
    passed=tested["exit_code"]==0
    if req.get('design_reference'):
        from .visual_sandbox import run_visual
        try:
            receipt['visual_evidence']=run_visual(store,repo,req)
        except ProcessCancelled:
            raise
        except Exception as error:
            receipt['visual_evidence']={'status':'failed','error':str(error)[:300]}
        payload['visual_evidence']=receipt['visual_evidence']
        if receipt['visual_evidence'].get('status')!='passed':
            payload['criteria']=[{**row,'verdict':row['verdict'] if row['verdict']=='fail' else 'not_verifiable','rationale':'Visual verification is incomplete; review the visual evidence.'} for row in payload['criteria']]
    report_id=record_report(store,wp["project_id"],wp["id"],sha,bundle,"stage_one",1,payload)
    if receipt.get('visual_evidence',{}).get('status') not in (None,'passed'):
        return store.transition(job_id,'finish',fence,{**receipt,**tested,'report_id':report_id,'criteria':payload['criteria'],'outcome':'visual_review_required','test_process_passed':passed,'deliverable':'stage_one_receipt'})
    return store.transition(job_id,"finish",fence,{
        **receipt,**tested,"report_id":report_id,"criteria":payload["criteria"],
        "outcome":qa_outcome(tested["exit_code"],payload["criteria"]),"test_process_passed":passed,
        "deliverable":"stage_one_receipt"})


@maintain_job_lease
def stage_two(store, job_id, repo, run=run_tests, image=None):
    """Replay the immutable bundle in a fresh sandbox; blind gets no prior reports."""
    with store.transaction() as db:
        row=store.job_row(db,job_id);req=json.loads(row['request'])
    _, image = select(req, image)
    start=store.transition(job_id,'start',row['fence'])
    if start['state']!='running':return start
    fence=start['fencing_token'];wp=req['work_package'];inputs=req['inputs']
    receipt={'commit_sha':inputs['commit_sha'],'test_bundle_hash':inputs['test_bundle_hash'],'qa_pass':inputs['qa_pass'],'cycle':inputs['cycle']}
    if not image:return store.transition(job_id,'finish',fence,{**receipt,'outcome':'missing_image','deliverable':'unexecuted_test_bundle'})
    try:
        # Only source and immutable tests enter the sandbox, never Stage 1 reports.
        tested=run(store,repo,wp['project_id'],wp['id'],inputs['commit_sha'],inputs['test_bundle_hash'],image)
        if tested.get('outcome')=='timeout':
            return store.transition(job_id,'finish',fence,{**receipt,**tested,'outcome':'timeout','deliverable':'stage_two_receipt'})
        payload={'test_output_id':tested['test_output_id'],'criteria':recorded_criteria(store,wp,tested['test_output_id'],tested['exit_code'])}
        if inputs['qa_pass']=='reconciliation':
            from .evidence import current, verified_pair
            with store.transaction() as db:
                bundle=current(db,wp['project_id'],wp['id'],inputs['commit_sha'],inputs['test_bundle_hash'])
                verified_pair(db,bundle,inputs['cycle'],inputs['blind_report_id'],inputs['stage_one_report_id'])
                previous=[json.loads(db.execute('SELECT payload FROM reports WHERE report_id=?',(rid,)).fetchone()[0]) for rid in (inputs['blind_report_id'],inputs['stage_one_report_id'])]
            for criterion in payload['criteria']:
                verdicts=[next((c['verdict'] for c in report['criteria'] if c['id']==criterion['id']),None) for report in previous]
                if verdicts!=['pass','pass']:
                    criterion['verdict']='fail' if 'fail' in verdicts else 'not_verifiable'
                    criterion['rationale']='Prior QA evidence does not agree on passing this criterion; explicit resolution remains required.'
            payload.update(blind_report_id=inputs['blind_report_id'],stage_one_report_id=inputs['stage_one_report_id'],resolution_history=inputs['resolution_history'])
        report=record_report(store,wp['project_id'],wp['id'],inputs['commit_sha'],inputs['test_bundle_hash'],inputs['qa_pass'],inputs['cycle'],payload)
        return store.transition(job_id,'finish',fence,{**receipt,**tested,'report_id':report,'criteria':payload['criteria'],'outcome':qa_outcome(tested['exit_code'],payload['criteria']),'test_process_passed':tested['exit_code']==0,'deliverable':'stage_two_receipt'})
    except MissingImage as error:outcome='missing_image'
    except EmptyDiscovery as error:outcome='empty_discovery'
    except ProcessCancelled:
        raise
    except Exception as error:
        return store.transition(job_id,'finish',fence,{**receipt,'outcome':'execution_error','error':str(error)[:300],'deliverable':'unexecuted_test_bundle'})
    return store.transition(job_id,'finish',fence,{**receipt,'outcome':outcome,'deliverable':'unexecuted_test_bundle'})
