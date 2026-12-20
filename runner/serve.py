"""Run the shared API and worker for all registered projects in one service.

No extra credentials, networks, queue, or repository mounts are introduced.
"""
from .timeout_policy import seconds as platform_timeout
import signal
import subprocess
import sys
import time


def main():
    api = subprocess.Popen([sys.executable, '-m', 'uvicorn', 'runner.api:from_env', '--factory', '--host', '0.0.0.0', '--port', '8000'])
    worker = None
    stopping = False

    def stop(_signum, _frame):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        while not stopping and api.poll() is None:
            if worker is None or worker.poll() is not None:
                worker = subprocess.Popen([sys.executable, '-m', 'runner.worker', '--watch'])
            time.sleep(2)
    finally:
        for child in (worker, api):
            if child and child.poll() is None:
                child.terminate()
        for child in (worker, api):
            if child:
                try:
                    child.wait(timeout=platform_timeout('runner.serve.io.1', 10))
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
    return api.returncode or 0


if __name__ == '__main__':
    sys.exit(main())
