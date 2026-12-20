"""Durable functional authoring output on the existing Runner SQLite store.
Structured authoring is explicitly completed-output-only; never streams JSON or model reasoning.
The existing SQLite relay delivers this sink independently of its diagnostic destination.
"""
from contextvars import ContextVar
from contextlib import contextmanager
from datetime import datetime, timezone
import json, logging, re
from uuid import uuid4

_current=ContextVar('live_desk_authoring',default=None)
LOG=logging.getLogger('autopm.live_desk')
def redact(text):
 text=str(text)
 if '</think>' in text:text=text.rsplit('</think>',1)[1]
 text=re.sub(r'<think\b[^>]*>[\s\S]*$','[non-final content withheld]',text,flags=re.I)
 text=re.sub(r'-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)','[redacted private key]',text)
 text=re.sub(r'\b(?:sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]+','[redacted]',text)
 text=re.sub(r'Bearer\s+[^\s\"\'<>]+','[redacted credential]',text,flags=re.I)
 return re.sub(r"\b(?:authorization|api[_ -]?key|access[_ -]?token|password|secret|token)[\"']?\s*[=:]\s*[^\n]*",'[redacted credential]',text,flags=re.I)
class Capture:
 def __init__(self,store,job,phase='proposal'):
  self.store=store;self.job=job;self.id=str(uuid4());self.index=0;self.model_started=False;self.metrics={};self.metadata=None
  try:
   with store.transaction() as db:
    row=store.job_row(db,job);request=json.loads(row['request']);wp=request['work_package']
    if wp['id'].startswith(('local-','im-')):
     self.metadata={'local_work_id':wp['id'],'job_id':job,'run_id':row['run_id'],'activity_id':job+':'+phase+':'+str(row['attempt'])}
     return
    self.metadata={'tracker_project_id':int(wp['project_id']),'work_package_id':int(wp['id']),'job_id':job,'run_id':row['run_id'],'activity_id':job+':'+phase+':'+str(row['attempt'])}
    db.execute('CREATE TABLE IF NOT EXISTS live_outbox(id TEXT PRIMARY KEY,envelope TEXT NOT NULL,created_at TEXT NOT NULL)')
  except Exception:LOG.warning('Functional authoring recording unavailable')
 def emit(self,kind,payload):
  if not self.metadata:return
  uid='runner-live:'+self.id+':'+str(self.index)
  safe={key:redact(value) if isinstance(value,str) else value for key,value in payload.items() if key in {'summary','text','content_kind','model_name','output_tokens','elapsed_ms','tokens_per_second','artifact_id','artifact_version'}}
  event={**self.metadata,'event_uid':uid,'type':kind,'occurred_at':datetime.now(timezone.utc).isoformat(),'invocation_id':self.id,'output_id':self.id,'chunk_index':self.index,'payload':safe};self.index+=1
  try:
   with self.store.transaction() as db:
    if 'local_work_id' in self.metadata:
     self.store.event(db,self.job,kind,safe)
    else:
     db.execute('INSERT OR IGNORE INTO live_outbox VALUES(?,?,?)',(uid,json.dumps(event),event['occurred_at']))
  except Exception:LOG.warning('Functional authoring recording degraded')
 def started(self,model):
  self.model_started=True;self.emit('model.output.started',{'model_name':model,'summary':'Preparing a structured file proposal. This integration shows validated file previews after completion; it does not stream live tokens.'})
 def preview(self,files):
  if not self.model_started:return
  remaining=65536
  for name,content in files.items():
   safe=redact('Proposed file: '+name+'\n'+content+'\n')[:remaining];remaining-=len(safe)
   for offset in range(0,len(safe),8192):self.emit('model.output.delta',{'text':safe[offset:offset+8192],'content_kind':'code'})
   if remaining<=0:break
  self.emit('model.output.completed',{'summary':'The validated proposal returned. It has not been applied to the repository.',**self.metrics})
 def saved(self,artifact):
  identity=artifact.get('test_bundle_artifact_id') or artifact.get('proposal_sha256')
  if identity:self.emit('artifact.version',{'artifact_id':identity,'artifact_version':artifact.get('test_bundle_version',1),'summary':'An unapplied code proposal or unexecuted test bundle was saved by the Runner.'})
 def failed(self):self.emit('model.output.failed' if self.model_started else 'agent.failed',{'summary':'The authoring attempt could not finish. Saved prior attempts remain available; review the affected work before retrying.'})
@contextmanager
def capture(store,job):
 observation=Capture(store,job);token=_current.set(observation)
 try:yield observation
 except BaseException:observation.failed();raise
 finally:_current.reset(token)
def started(model):
 observation=_current.get()
 if observation:observation.started(model)
def metrics(payload):
 observation=_current.get()
 if observation:
  observation.metrics={key:payload[source] for key,source in [('output_tokens','eval_count')] if isinstance(payload.get(source),int)}
