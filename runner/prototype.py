"""One isolated Node process per prototype transition. No repository checkout."""
import hashlib
import json
import os
import re
import subprocess
import threading
from uuid import UUID, uuid4

_slots = threading.BoundedSemaphore(2)


def transition(request):
    feature = str(UUID(request["feature"]))
    source = request["source"]
    if not isinstance(source, str) or len(source.encode()) > 196608:
        raise ValueError("Invalid prototype source")
    revision = hashlib.sha256(source.encode()).hexdigest()
    if revision != request["revision"]:
        raise ValueError("Prototype source changed")
    data = json.dumps(request["input"], allow_nan=False)
    if len(data) > 131072:
        raise ValueError("Prototype state too large")
    # Generated code is only ever compiled inside the offline container.
    script = '"use strict";\n' + source + '\nprocess.stdout.write(JSON.stringify(transition(JSON.parse(' + json.dumps(data) + '))));'
    if not _slots.acquire(timeout=2):
        raise ValueError("Preview capacity unavailable")
    name = "autopm-preview-" + uuid4().hex
    try:
        image = subprocess.check_output([
            "docker", "image", "inspect", "--format", "{{.Id}}",
            os.getenv("AUTO_PM_PROTOTYPE_IMAGE", "node:hybrid-local")
        ], timeout=5).decode().strip()
        if not re.fullmatch("sha256:[a-f0-9]{64}", image):
            raise ValueError("Missing preview image")
        command = [
            "docker", "run", "--rm", "--name", name, "--pull=never",
            "--network=none", "--read-only", "--cap-drop=ALL",
            "--security-opt=no-new-privileges", "--user=65534:65534",
            "--cpus=0.5", "--memory=128m", "--memory-swap=128m",
            "--pids-limit=32", "--log-driver=none",
            "--label", "auto-pm.feature=" + feature,
            "--label", "auto-pm.prototype=" + revision,
            "--entrypoint=node", "-i", image, "--permission", "--max-old-space-size=64", "-"
        ]
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL) as proc:
            timer = threading.Timer(15, proc.kill)
            timer.start()
            try:
                proc.stdin.write(script.encode())
                proc.stdin.close()
                raw = proc.stdout.read(131073)
                if len(raw) > 131072 or proc.wait(timeout=2):
                    raise ValueError("Preview execution failed")
            finally:
                timer.cancel()
                if proc.poll() != 0:
                    proc.kill()
                    subprocess.run(["docker", "rm", "-f", name], timeout=5,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return {"image": image, "revision": revision, "output": json.loads(raw)}
    finally:
        _slots.release()
