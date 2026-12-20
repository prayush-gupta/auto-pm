"""One internal reporting deployment, with runtime-provisioned isolated tenants.

The IAM-checked Workspace gateway is the authority for project access. Each
project receives a separate database, database roles and native Superset process;
project IDs never select images, deployments or admission allowlists.
"""
import hashlib
import hmac
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import threading
import time
import uuid

import psycopg2
from psycopg2 import sql

ROOT=Path('/app/pythonpath')
TOKEN=os.environ['REPORTING_SHARED_BRIDGE_TOKEN']
SEED=os.environ['REPORTING_TENANT_SECRET']
DATABASE=os.environ['REPORTING_DB_HOST']
ADMIN=os.environ['REPORTING_DB_ADMIN_PASSWORD']
tenants={}
guard=threading.Lock()


def identity(project):
    value=uuid.UUID(project).hex
    return 'report_'+value,'owner_'+value,'reader_'+value


def secret(project,purpose):
    return hmac.new(SEED.encode(),(project+':'+purpose).encode(),hashlib.sha256).hexdigest()


def connection(**options):
    return psycopg2.connect(host=DATABASE,connect_timeout=5,**options)


def provision(project):
    name,owner,reader=identity(project)
    admin=connection(dbname='postgres',user='postgres',password=ADMIN)
    try:
        admin.autocommit=True
        with admin.cursor() as cursor:
            for role,purpose in [(owner,'owner'),(reader,'reader')]:
                cursor.execute('SELECT 1 FROM pg_roles WHERE rolname=%s',(role,))
                if not cursor.fetchone():
                    cursor.execute(sql.SQL('CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %s').format(sql.Identifier(role)),(secret(project,purpose),))
            cursor.execute('SELECT 1 FROM pg_database WHERE datname=%s',(name,))
            if not cursor.fetchone():
                cursor.execute(sql.SQL('CREATE DATABASE {} OWNER {}').format(sql.Identifier(name),sql.Identifier(owner)))
            cursor.execute(sql.SQL('REVOKE CONNECT ON DATABASE {} FROM PUBLIC').format(sql.Identifier(name)))
            cursor.execute(sql.SQL('GRANT CONNECT ON DATABASE {} TO {},{}').format(sql.Identifier(name),sql.Identifier(owner),sql.Identifier(reader)))
    finally:admin.close()
    with connection(dbname=name,user=owner,password=secret(project,'owner')) as db:
        with db.cursor() as cursor:
            cursor.execute((ROOT/'init-data.sql').read_text())
            cursor.execute(sql.SQL('GRANT USAGE ON SCHEMA public TO {}').format(sql.Identifier(reader)))
            cursor.execute(sql.SQL('GRANT SELECT ON work_items,refresh_state,integration_activity TO {}').format(sql.Identifier(reader)))
    with connection(dbname='postgres',user='postgres',password=ADMIN) as admin:
        with admin.cursor() as cursor:
            cursor.execute(sql.SQL('ALTER ROLE {} SET default_transaction_read_only=on').format(sql.Identifier(reader)))
    return name,owner,reader


def environment(project):
    from urllib.parse import quote
    name,owner,reader=identity(project)
    private={'REPORTING_DB_ADMIN_PASSWORD','REPORTING_TENANT_SECRET'}
    env={key:value for key,value in os.environ.items() if key not in private}
    uri=lambda user,purpose:'postgresql+psycopg2://'+user+':'+quote(secret(project,purpose),safe='')+'@'+DATABASE+'/'+name
    env.update(REPORTING_PROJECT=project,REPORTING_PREFIX='/api/features/'+project+'/reports/engine',
               REPORTING_BRIDGE_TOKEN=TOKEN,SUPERSET_SECRET_KEY=secret(project,'superset'),
               SUPERSET_CONFIG_PATH=str(ROOT/'superset_config.py'),
               REPORTING_METADATA_URI=uri(owner,'owner'),REPORTING_WRITER_URI=uri(owner,'owner'),REPORTING_READER_URI=uri(reader,'reader'))
    return env


class Tenant:
    def __init__(self,project,port):
        self.project,self.port=project,port
        self.lock=threading.Lock()
        self.process=None
        self.last_failure=0

    def ensure(self):
        with self.lock:
            if self.process and self.process.poll() is None:
                return
            if time.monotonic()-self.last_failure<30:
                raise RuntimeError('Tenant initialization is recovering')
            try:
                provision(self.project)
                env=environment(self.project)
                directory=Path('/tmp/autopm-reporting-tenants')/self.project
                directory.mkdir(parents=True,exist_ok=True,mode=0o700)
                with (directory/'service.log').open('ab') as log:
                    for command in [['superset','db','upgrade'],['superset','init'],['python',str(ROOT/'initialize.py')]]:
                        subprocess.run(command,env=env,stdout=log,stderr=log,check=True)
                    self.process=subprocess.Popen(['gunicorn','--bind','127.0.0.1:'+str(self.port),'--workers','1','--threads','4','--timeout','0','superset.app:create_app()'],env=env,stdout=log,stderr=log)
                for _ in range(120):
                    if self.process.poll() is not None:
                        raise RuntimeError('Native reporting process exited')
                    try:
                        probe=http.client.HTTPConnection('127.0.0.1',self.port,timeout=2)
                        probe.request('GET','/health',headers={'X-AutoPM-Bridge':TOKEN,'X-AutoPM-Project':self.project})
                        response=probe.getresponse();response.read();probe.close()
                        if response.status<500:return
                    except OSError:pass
                    time.sleep(.25)
                raise RuntimeError('Native reporting startup was not confirmed')
            except BaseException:
                self.last_failure=time.monotonic()
                if self.process and self.process.poll() is None:self.process.terminate()
                self.process=None
                raise


def tenant(project):
    with guard:
        if project not in tenants:tenants[project]=Tenant(project,12000+len(tenants))
        return tenants[project]


class Handler(BaseHTTPRequestHandler):
    protocol_version='HTTP/1.1'

    def log_message(self,*_args):pass

    def result(self,status,value):
        body=json.dumps(value).encode()
        self.send_response(status);self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(body)));self.send_header('Cache-Control','no-store');self.end_headers();self.wfile.write(body)

    def handle_request(self):
        if self.path=='/health':
            try:
                with connection(dbname='postgres',user='postgres',password=ADMIN):pass
                return self.result(200,{'ok':True,'service':'shared-reporting'})
            except Exception:return self.result(503,{'ok':False})
        match=re.match(r'^/api/features/([a-f0-9-]{36})/reports/engine(?:/|$)',self.path)
        if not match:return self.result(404,{'error':'Reporting route unavailable'})
        project=match[1]
        try:project=str(uuid.UUID(project))
        except ValueError:return self.result(400,{'error':'Invalid project'})
        if not hmac.compare_digest(self.headers.get('X-AutoPM-Bridge',''),TOKEN) or self.headers.get('X-AutoPM-Project')!=project:
            return self.result(403,{'error':'Project authorization required'})
        length=int(self.headers.get('Content-Length','0'))
        if not 0<=length<=32*1024*1024:return self.result(413,{'error':'Request too large'})
        body=self.rfile.read(length)
        try:
            selected=tenant(project);selected.ensure()
            upstream=http.client.HTTPConnection('127.0.0.1',selected.port,timeout=5)
            headers={key:value for key,value in self.headers.items() if key.lower() not in {'connection','host','transfer-encoding'}}
            upstream.connect();upstream.sock.settimeout(None)
            upstream.request(self.command,self.path,body=body,headers=headers)
            response=upstream.getresponse();data=response.read()
            self.send_response(response.status)
            for key,value in response.getheaders():
                if key.lower() not in {'connection','transfer-encoding','content-length'}:self.send_header(key,value)
            self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data);upstream.close()
        except Exception:
            self.result(503,{'error':'Reporting is initializing or recovering. Retry shortly.'})

    do_GET=handle_request
    do_POST=handle_request
    do_PUT=handle_request
    do_DELETE=handle_request
    do_HEAD=handle_request


def stop(_signal,_frame):
    for value in list(tenants.values()):
        if value.process and value.process.poll() is None:value.process.terminate()
    raise SystemExit(0)


if __name__=='__main__':
    signal.signal(signal.SIGTERM,stop)
    ThreadingHTTPServer(('0.0.0.0',8088),Handler).serve_forever()
