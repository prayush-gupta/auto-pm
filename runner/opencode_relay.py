"""One network-disabled loopback listener per managed OpenCode process.

Only the trusted Runner holds Workspace credentials. The sidecar exchanges
bounded chat payloads on stdio. No Docker socket, repository or host network.
"""
import json
import subprocess
import threading
from urllib.request import Request, build_opener, ProxyHandler

from .execution_profiles import PYTHON
from .iam import NoRedirect
from .sandbox import remove_container
from .store import Fault
from .timeout_policy import seconds

SERVER = r'''
import http.server,json
class Relay(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_POST(self):
        size=int(self.headers.get('Content-Length','0'))
        if self.path!='/v1/chat/completions' or not 0<size<=1048576:
            return self.send_error(400)
        body=json.loads(self.rfile.read(size))
        print(json.dumps(body),flush=True)
        result=json.loads(input())
        if not result:
            return self.send_error(503)
        self.send_response(200)
        stream=body.get('stream') is True
        self.send_header('Content-Type','text/event-stream' if stream else 'application/json')
        self.end_headers()
        if stream:
            choice=result['choices'][0]
            message=choice.pop('message')
            finish=choice.pop('finish_reason')
            result['object']='chat.completion.chunk'
            usage=result.pop('usage',None)
            for delta,reason in [(message,None),({},finish)]:
                choice.update(delta=delta,finish_reason=reason)
                if reason and usage: result['usage']=usage
                self.wfile.write(('data: '+json.dumps(result)+'\n\n').encode())
            self.wfile.write(b'data: [DONE]\n\n')
        else:
            self.wfile.write(json.dumps(result).encode())
server=http.server.HTTPServer(('127.0.0.1',11434),Relay)
print('ready',flush=True)
server.serve_forever()
'''


def client(origin, token, body):
    # Called only after workspace_check has validated this origin.
    payload = {k: body.get(k) for k in ('scope', 'operation', 'connectionId', 'requestKey', 'job', 'executor')}
    opener = build_opener(ProxyHandler({}), NoRedirect)

    def infer(data):
        req = Request(origin.rstrip('/') + '/api/internal/opencode-inference',
                      data=json.dumps({**payload, 'completion': data}).encode(),
                      headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
        with opener.open(req, timeout=min(300, seconds("opencode.inference") or 120)) as response:
            return json.loads(response.read(2**21))
    return infer


class Relay:
    def __init__(self, name, infer):
        self.name = name + '-broker'
        self.infer = infer
        self.process = None

    def start(self, args):
        if not callable(self.infer):
            raise Fault(409, 'opencode_broker_required')
        self.process = subprocess.Popen([
            'docker', 'run', '-i', '--rm', '--pull=never', '--name', self.name,
            '--network=none', '--read-only', '--log-driver=none', '--cap-drop=ALL',
            '--security-opt=no-new-privileges', '--memory=128m', '--pids-limit=16',
            PYTHON.image, 'python', '-I', '-B', '-u', '-c', SERVER],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        ready = threading.Event()
        threading.Thread(target=self.serve, args=(ready,), daemon=True).start()
        if not ready.wait(8):
            raise Fault(409, 'opencode_broker_unavailable')
        args[args.index('--network') + 1] = 'container:' + self.name

    def serve(self, ready):
        proc = self.process
        if proc.stdout.readline(16).strip() != b'ready':
            return
        ready.set()
        while line := proc.stdout.readline(2**21):
            try:
                value = self.infer(json.loads(line))
                if not value:
                    break
                proc.stdin.write(json.dumps(value).encode() + b'\n')
                proc.stdin.flush()
            except Exception:
                # Never forward upstream diagnostics or retry an uncertain request.
                proc.kill()
                return

    def close(self):
        if self.process:
            remove_container(self.name, 4)
            if self.process.poll() is None:
                self.process.kill()
            self.process.wait()
            self.process.stdin.close()
            self.process.stdout.close()
