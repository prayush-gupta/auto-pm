"""Resolve declared coverage against recorded case results, never process exit alone."""
import json
import re

PREFIX = b'AUTOPM_QA_CASES_V1:'


def read_mapping(path):
    if not path.is_file():
        return {}
    try:
        value = json.loads(path.read_text())
        if not isinstance(value,dict) or len(value)>100:
            return {}
        for criterion, tests in value.items():
            if not isinstance(criterion,str) or not criterion or len(criterion)>120 or not isinstance(tests,list) or not 1<=len(tests)<=100:
                return {}
            if any(not isinstance(test,str) or len(test)>512 or not re.fullmatch(r'[A-Za-z_]\w*(?:\.[A-Za-z_]\w*){2,}',test) for test in tests):
                return {}
            if len(set(tests))!=len(tests):
                return {}
        return value
    except (OSError,ValueError,TypeError):
        return {}


def case_receipt(log):
    markers = [line[len(PREFIX):] for line in log.splitlines() if line.startswith(PREFIX)]
    if len(markers)!=1:
        return None
    try:
        value = json.loads(markers[0])
        cases = value['cases']
        if type(value['testsRun']) is not int or value['testsRun']<1 or not isinstance(cases,dict) or not cases or len(cases)>10000:
            return None
        allowed = {'passed','failed','error','skipped','expected_failure','unexpected_success'}
        if any(not isinstance(name,str) or len(name)>512 or state not in allowed for name,state in cases.items()):
            return None
        return value
    except (ValueError,TypeError,KeyError):
        return None


def criteria(wp, evidence, exit_code, details=None):
    details = details or {}
    mapping = details.get('mapping',{})
    cases = details.get('receipt',{}).get('cases',{}) if details.get('receipt') else {}
    rows = []
    for item in wp.get('acceptance_criteria') or []:
        tests = mapping.get(item['id'],[])
        states = [cases.get(test) for test in tests]
        if tests and any(state in ('failed','error','unexpected_success') for state in states):
            verdict, reason = 'fail','A test declared for this criterion failed; review the recorded test result.'
        elif tests and exit_code==0 and all(state=='passed' for state in states):
            verdict, reason = 'pass','Declared bundle mapping points to successful named tests; review test design before owner acceptance.'
        else:
            verdict, reason = 'not_verifiable','No complete successful criterion-to-test mapping is recorded. A suite exit code alone does not establish this criterion.'
        rows.append({'id':item['id'],'verdict':verdict,'rationale':reason,'evidence_id':evidence,
                     'test_ids':tests,'coverage_provenance':'declared_bundle_mapping'})
    return rows


def recorded_criteria(store, wp, evidence, exit_code):
    from .evidence import prepare
    with store.transaction() as db:
        prepare(db)
        row = db.execute('''SELECT c.details FROM test_case_results c JOIN test_runs r ON r.evidence_id=c.evidence_id
            JOIN bundles b ON b.artifact_id=r.artifact_id WHERE c.evidence_id=? AND c.bundle_hash=b.hash AND b.project=? AND b.wp=?''',
            (evidence,str(wp['project_id']),str(wp['id']))).fetchone()
    return criteria(wp,evidence,exit_code,json.loads(row[0]) if row else None)
