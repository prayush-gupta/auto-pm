"""Shared development path policy; Markdown requires exact approved manifest paths."""
import json
import re

from .execution_profiles import PYTHON, source_path
RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}


def safe_reference_path(name):
    if not isinstance(name, str) or len(name) > 200:
        return False
    parts = name.split('/')
    return (len(parts) <= 8 and all(re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]*', part)
            and not part.endswith('.') and part.split('.')[0].upper() not in RESERVED
            and part.casefold() not in {'agents.md', 'skill.md'} for part in parts))


def safe_markdown(name):
    return safe_reference_path(name) and name.endswith('.md')


def approved_markdown(request):
    architecture = json.loads(request.get('correlation', {}).get('architecture_context', '{}'))
    if not architecture.get('required') or not architecture.get('artifactId') or not architecture.get('manifestHash'):
        return frozenset()
    files = architecture.get('context', {}).get('files', {})
    return frozenset(path for path in files.values() if safe_markdown(path)) if isinstance(files, dict) else frozenset()


def require_output(name, markdown=(), profile=PYTHON):
    if not safe_code_path(name) or not (source_path(name, profile, output=True) or (safe_markdown(name) and name in markdown)):
        raise ValueError('Development proposal outside approved execution-profile paths')


def require_source(name, markdown=(), profile=PYTHON):
    if not safe_code_path(name) or not (source_path(name, profile) or (safe_markdown(name) and name in markdown)):
        raise ValueError('Select approved source files by repository-relative path')


def safe_code_path(name):
    return isinstance(name, str) and all(
        part and not part.startswith('.') and not part.endswith('.')
        and part.split('.')[0].upper() not in RESERVED for part in name.split('/')
    )


def collect_context(snapshot, markdown, profile):
    paths = []
    for path in sorted((snapshot / 'src').rglob('*')):
        name = path.relative_to(snapshot).as_posix()
        if name.count('/') <= 6 and path.is_file() and safe_code_path(name) and source_path(name, profile):
            paths.append(name)
            if len(paths) == 12:
                return paths
    return (paths + [name for name in sorted(markdown) if (snapshot / name).is_file()])[:12]
