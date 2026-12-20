"""Trusted local commands. Use the same private DB as the service."""
import argparse
import json
import os
from pathlib import Path

from .author import draft
from .evidence import record_report, register_bundle
from .sandbox import run_tests
from .store import Store
from .supervisor import develop, register_commit
from .worker import once as worker_once


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db",default=os.getenv("AUTO_PM_DB",".state/runner.db"))
    commands=parser.add_subparsers(dest="command",required=True)
    p=commands.add_parser("retry-claim",help="Authorize one new start after reconciling side effects and stopping the prior owner")
    p.add_argument("run_id")
    p.add_argument("expected_attempt",type=int)
    p.add_argument("reason")
    p=commands.add_parser("personal-project", help="Provision an isolated local project or renew its owner credential")
    p.add_argument("project_id", help="Local project UUID")
    p.add_argument("name")
    p.add_argument("owner")
    p.add_argument("profile", choices=["python-v1", "node-typescript-v1"])
    p.add_argument("--outline-origin")
    p.add_argument("--outline-collection")
    p.add_argument("--outline-token-env")
    p=commands.add_parser("execution-profile", help="Select a registered project's profile for future jobs")
    p.add_argument("project_id", type=int)
    p.add_argument("profile", choices=["python-v1", "node-typescript-v1"])
    p=commands.add_parser("claims")
    p.add_argument("--key")
    p=commands.add_parser("draft")
    for name in ("job_id","repository_id","repository_path","local_model"):
        p.add_argument(name)
    p.add_argument("source_files",nargs="*")
    p=commands.add_parser("develop")
    for name in ("job_id","repository_id","repository_path","local_model"):
        p.add_argument(name)
    p.add_argument("source_files",nargs="*")
    p=commands.add_parser("register-commit")
    p.add_argument("job_id")
    p.add_argument("repository_path")
    p.add_argument("sha")
    commands.add_parser("work-once",help="Execute one queued Runner job")
    p=commands.add_parser("proposal")
    p.add_argument("sha256")
    for cmd in ("bundle","test","report"):
        p=commands.add_parser(cmd)
        for name in ("project","wp","sha"):
            p.add_argument(name)
        if cmd=="bundle":
            p.add_argument("output_dir")
        else:
            p.add_argument("bundle_hash")
        if cmd=="test":
            p.add_argument("repo")
            p.add_argument("image")
        elif cmd=="report":
            p.add_argument("stage",choices=["stage_one","blind","reconciliation"])
            p.add_argument("cycle",type=int)
            p.add_argument("report_json")
    args=parser.parse_args()
    store=Store(args.db)
    if args.command=="retry-claim":
        if not args.reason.strip():
            parser.error("A reconciliation reason is required")
        store.authorize_retry(args.run_id,args.expected_attempt,args.reason)
        out={"state":"retry_authorized"}
    elif args.command=="personal-project":
        from .personal import configure_project
        from .personal_publication import configuration
        from .store import Fault
        outline = (args.outline_origin, args.outline_collection, args.outline_token_env)
        try:
            if any(outline) and not all(outline):
                raise ValueError('Supply all three Outline destination options')
            out = configure_project(store, public_id=args.project_id, name=args.name, actor=args.owner,
                                    profile=args.profile, outline=configuration(*outline) if all(outline) else None)
        except (ValueError, Fault) as error:
            parser.error(str(error))
    elif args.command=="execution-profile":
        from .execution_profiles import ProfileUnavailable, configure
        try:
            with store.transaction() as db:
                configure(db, args.project_id, args.profile)
        except ProfileUnavailable as error:
            parser.error(str(error))
        out = {"project_id": args.project_id, "execution_profile": args.profile}
    elif args.command=="claims":
        with store.transaction() as db:
            rows=db.execute("SELECT * FROM claims WHERE ? IS NULL OR request_key=? ORDER BY updated_at DESC LIMIT 100",
                            (args.key,args.key)).fetchall()
            out=[{**store.claim_view(r),"scope":r["scope"],"key":r["request_key"]} for r in rows]
    elif args.command=="draft":
        out=draft(store,args.job_id,args.repository_path,args.repository_id,args.local_model,args.source_files)
    elif args.command=="develop":
        out=develop(store,args.job_id,args.repository_path,args.repository_id,args.local_model,args.source_files)
    elif args.command=="register-commit":
        out=register_commit(store,args.job_id,args.repository_path,args.sha)
    elif args.command=="work-once":
        out=worker_once(store) or {"processed":False}
    elif args.command=="proposal":
        with store.transaction() as db:
            row=db.execute("SELECT content FROM proposals WHERE hash=?",(args.sha256,)).fetchone()
            if not row:
                parser.error("Unknown proposal digest")
            out=json.loads(row[0])
    elif args.command=="bundle":
        out=register_bundle(store,args.output_dir,args.project,args.wp,args.sha)
    elif args.command=="test":
        out=run_tests(store,args.repo,args.project,args.wp,args.sha,args.bundle_hash,args.image)
    else:
        out={"report_id":record_report(store,args.project,args.wp,args.sha,args.bundle_hash,args.stage,args.cycle,
                                       json.loads(Path(args.report_json).read_text(encoding="utf-8-sig")))}
    print(json.dumps(out,indent=2))


if __name__=="__main__":
    main()
