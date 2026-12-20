"""Bound repository commands and stop their process group when ownership is lost."""
import os
import math
from contextlib import closing
from datetime import datetime, timezone
import signal
import sqlite3
import subprocess
import time

from .job_leases import current_ownership


class ProcessCancelled(RuntimeError):
    pass


def check_owner():
    scope = current_ownership()
    if scope is None:
        return
    with closing(sqlite3.connect(scope['store'].path.resolve().as_uri()+'?mode=ro', uri=True, timeout=0.2)) as db:
        row = db.execute('SELECT state,fence,lease_until,wp,request FROM jobs WHERE job_id=?', (scope['job'],)).fetchone()
        if row and row[3].startswith('local-'):
            import json
            from .store import Fault
            db.row_factory = sqlite3.Row
            try:
                scope['store'].check_authority(db, json.loads(row[4]))
            except Fault as error:
                raise ProcessCancelled('Local plan authority changed') from error
    expected = scope['fence']
    valid = row and (row[0]=='queued' if expected is None else row[0]=='running' and row[1]==expected)
    if valid and expected is not None:
        try:
            expiry = datetime.fromisoformat(row[2])
            valid = expiry.tzinfo is not None and expiry > datetime.now(timezone.utc)
        except (TypeError, ValueError):
            valid = False
    if not valid:
        raise ProcessCancelled('Runner job was cancelled or its ownership changed')


def stop_group(process, grace):
    if os.name == 'posix':
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    elif process.poll() is None:
        subprocess.run(['taskkill','/PID',str(process.pid),'/T','/F'], stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=grace, check=False)
    try:
        return process.communicate(timeout=grace)
    except subprocess.TimeoutExpired:
        process.kill()
    finally:
        if os.name == 'posix':
            # A parent can exit before its children. Fence the whole group even
            # when communicate already returned after the parent's termination.
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
    return process.communicate(timeout=grace)


def run(command, *, timeout=600, kill_grace=5, check=False, check_ownership=True, **options):
    if any(isinstance(value,bool) or not isinstance(value,(int,float)) or not math.isfinite(value) or value<=0 for value in (timeout,kill_grace)):
        raise ValueError('Repository process budgets must be finite and positive')
    capture = options.pop('capture_output', False)
    data = options.pop('input', None)
    if capture:
        options.update(stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if data is not None:
        options['stdin'] = subprocess.PIPE
    if check_ownership:
        check_owner()
    process = subprocess.Popen(command, start_new_session=os.name=='posix', **options)
    from .timeout_policy import seconds as platform_timeout
    configured = platform_timeout('runner.process.wall' if check_ownership else 'runner.process.cleanup')
    deadline = math.inf if configured is None else time.monotonic()+min(timeout,configured)
    try:
        while True:
            if check_ownership:
                check_owner()
            remaining = deadline-time.monotonic()
            if remaining <= 0:
                raise subprocess.TimeoutExpired(command, timeout)
            try:
                out, err = process.communicate(input=data, timeout=min(0.2, remaining))
                break
            except subprocess.TimeoutExpired:
                data = None
        if check_ownership:
            check_owner()
    except BaseException as error:
        out, err = stop_group(process, kill_grace)
        if isinstance(error,subprocess.TimeoutExpired):
            error.output, error.stderr = out, err
        raise
    result = subprocess.CompletedProcess(command, process.returncode, out, err)
    if check:
        result.check_returncode()
    return result


def check_output(command, **options):
    return run(command, stdout=subprocess.PIPE, check=True, **options).stdout
