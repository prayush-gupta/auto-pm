"""Optional wait limits with finite shared ownership and cleanup defaults."""
import json
import math
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SAFETY_DEFAULTS = json.loads((ROOT / 'workspace/runtime-safety-defaults.json').read_text())

def values():
    file = Path(os.environ.get('AUTO_PM_TIMEOUT_POLICY_FILE', ROOT / '.state/timeout-policy/values.json'))
    try:
        data = json.loads(file.read_text(encoding='utf-8-sig')).get('values', {})
    except FileNotFoundError:
        return {}
    if not isinstance(data, dict):
        raise ValueError('Invalid platform timeout policy')
    return data

def seconds(key, _previous=None):
    value = values().get(key)
    if value is None or value == '':
        value = SAFETY_DEFAULTS.get(key)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
        raise ValueError('Invalid configured timeout: ' + key)
    return value / 1000

def deadline(key, _previous=None, now=0):
    value = seconds(key)
    return math.inf if value is None else now + value
