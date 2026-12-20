"""Capacity admission for the direct local Runner, which has no Workspace broker."""
import json
import math
import os
from pathlib import Path
import re

from .store import encode

POLICY = json.loads((Path(__file__).resolve().parents[1] / 'workspace/model-capacity-defaults.json').read_text())
ENDPOINT = 'http://127.0.0.1:11434'


def local_name(model):
    short = re.sub(r'^(?:registry\.ollama\.ai/(?:library/)?|library/)', '', model)
    return short if ':' in short.rsplit('/', 1)[-1] else short + ':latest'


def configured(model):
    rows = json.loads(os.getenv('AUTO_PM_MODEL_CAPACITIES', '[]'))
    if not isinstance(rows, list) or len(rows) > 200:
        raise ValueError('AUTO_PM_MODEL_CAPACITIES must contain at most 200 capacity records.')
    selected = []
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError('Invalid model capacity record.')
        if row.get('provider') != 'ollama' or str(row.get('endpoint', '')).rstrip('/') != ENDPOINT:
            continue
        if not isinstance(row.get('model'), str) or local_name(row['model']) != local_name(model):
            continue
        context, output = row.get('contextTokens'), row.get('outputTokens')
        if (type(context) is not int or type(output) is not int or not 512 <= context <= POLICY['maxContextTokens']
                or not 1 <= output <= min(context - POLICY['minimumMarginTokens'], POLICY['maxOutputTokens'])):
            raise ValueError('Configure valid contextTokens and outputTokens for the selected local model.')
        selected.append((context, output))
    if len(selected) > 1:
        raise ValueError('Duplicate capacity configuration for the selected local model.')
    return selected[0] if selected else None


def limits(model, metadata, requested_context=16384, requested_output=4096):
    info = metadata.get('model_info') or {}
    arch = info.get('general.architecture')
    advertised = [info.get(arch + '.context_length')] if isinstance(arch, str) and arch else [
        value for key, value in info.items() if key.endswith('.context_length')
    ]
    verified = [value for value in advertised if type(value) is int and 512 <= value <= POLICY['maxContextTokens']]
    explicit = configured(model)
    if not verified and explicit is None:
        raise ValueError('Local model capacity is unknown. Restore Ollama model metadata or configure AUTO_PM_MODEL_CAPACITIES.')
    parameters = metadata.get('parameters')
    model_default = re.search(r'^num_ctx\s+(\d+)\s*$', parameters, re.MULTILINE) if isinstance(parameters, str) else None
    default_context = int(model_default[1]) if model_default else POLICY['localContextTokens']
    if not 512 <= default_context <= POLICY['maxContextTokens']:
        default_context = POLICY['localContextTokens']
    runtime = explicit[0] if explicit else default_context
    effective = min(min(verified, default=runtime), runtime)
    margin = max(POLICY['minimumMarginTokens'], min(POLICY['maximumMarginTokens'],
                                                     math.ceil(effective / POLICY['marginDivisor'])))
    output = explicit[1] if explicit else max(1, effective // POLICY['defaultOutputDivisor'])
    return min(requested_context, effective), min(requested_output, output, effective - margin - 1), margin


_DIGEST_FIELD = re.compile(r'(?:^|[_-])(?:hash(?:es)?|sha(?:-?\d+)?|digests?|checksums?|fingerprints?)$', re.I)
_LINK_FIELD = re.compile(r'^(?:source|document|outline|reference|evidence|citation|perma)?_?(?:url|uri|href|link)s?$', re.I)
_LINK = re.compile(r"""(?:https?://|ftp://|www\.|mailto:|/(?:doc|work_packages)/)[^\s<>"'`\]\)]+""", re.I)
_REFERENCES = {'sources', 'references', 'evidence', 'citations', 'documents', 'approvedViews', 'approvedDesigns', 'findings'}
_DIGEST = re.compile(r'(?:(?:sha-?(?:1|224|256|384|512)|hash|fingerprint|digest|checksum)\s*[:=]?\s*)?(?<![a-f0-9])[a-f0-9]{32,128}(?![a-f0-9])', re.I)


def _prompt_copy(value, depth=0):
    if isinstance(value, dict):
        # Source is a path-to-file map. Keep executable file contents intact.
        result = {}
        for key, item in value.items():
            if _DIGEST_FIELD.search(re.sub(r'([a-z0-9])([A-Z])', r'\1_\2', key)):
                continue
            if _LINK_FIELD.match(key) and (isinstance(item, str) or
                                           isinstance(item, list) and all(isinstance(s, str) for s in item)):
                continue
            if key == 'source' and 'architecture' in value and isinstance(item, dict):
                result[key] = item
                continue
            cleaned = _prompt_copy(item, depth)
            if key in _REFERENCES and isinstance(cleaned, list):
                if key in ('approvedViews', 'approvedDesigns'):
                    for row in cleaned:
                        if isinstance(row, dict) and isinstance(row.get('spec'), dict):
                            for field in ('css', 'wireframe', 'renderInstructions', 'assets'):
                                row['spec'].pop(field, None)
                cleaned = list({encode(row): row for row in cleaned}.values())
            result[key] = cleaned
        return result
    if isinstance(value, list):
        return [_prompt_copy(item, depth) for item in value]
    if isinstance(value, str):
        if depth < 6 and value.lstrip().startswith(('{', '[')):
            try:
                parsed = json.loads(value)
            except ValueError:
                pass
            else:
                cleaned = _prompt_copy(parsed, depth + 1)
                return value if cleaned == parsed else encode(cleaned)
        text = re.sub(r'!?\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)', r'\1', value)
        return _DIGEST.sub('', _LINK.sub('', text))
    return value


def admit(model, metadata, messages, output_format, *, retry=None):
    messages = [{**message, 'content': _prompt_copy(message['content'])} for message in messages]
    context, output, margin = limits(model, metadata, POLICY['maxContextTokens'] if retry=='model' else 16384)
    if retry=='ignore':
        return messages, {'num_ctx': context, 'num_predict': output}
    system, user = messages
    if retry=='edit' and not re.search(r'"(?:previous|prior|rejected)_?draft"\s*:',user['content'],re.I):
        if len(encode({'messages': messages, 'format': output_format}).encode()) + output + margin > context:
            raise ValueError('Edited input still exceeds the model context.')
        return messages, {'num_ctx': context, 'num_predict': output}
    data = json.loads(user['content'])
    required_paths = set((data.get('architecture', {}).get('context', {}).get('files') or {}).values())

    def with_source(source):
        return [system, {**user, 'content': encode({**data, 'source': source})}]

    def estimate(candidate):
        return len(encode({'messages': candidate, 'format': output_format}).encode())

    source = data.get('source') or {}
    room = context - output - margin
    plan = POLICY['orchestration']
    target = room - min(plan['maxBuffer'], math.ceil(context * plan['bufferFraction']), room // 10)
    if estimate(messages) > target and data.get('summarizeContext') is not False:
        def compress(obj):
            if isinstance(obj, list):
                for item in obj:
                    compress(item)
            if not isinstance(obj, dict) or obj.get('protected') or obj.get('locked'):
                return
            for key, value in obj.items():
                if re.search(r'instruction|review|correction|feedback|issue|requirement|decision|source|contract', key, re.I):
                    continue
                if re.fullmatch(r'(previous|prior|rejected)_?draft', key, re.I):
                    def abridge(item):
                        if isinstance(item, str) and len(item) > 160:
                            rules = [s for s in item.splitlines() if re.search(r'\b(correction|review|instruction|feedback|fix|revise)\b', s, re.I)]
                            return '\n'.join(rules + [item[:120] + ' [prior draft condensed]'])
                        if isinstance(item, dict) and not item.get('locked') and not item.get('protected'):
                            return {k: v if re.search(r'instruction|review|correction|feedback|issue|requirement|decision|fix|validation|error', k, re.I) else abridge(v) for k,v in item.items()}
                        if isinstance(item, list):
                            return [abridge(v) for v in item]
                        return item
                    short = abridge(value)
                    if len(encode(short)) < len(encode(value)):
                        obj[key] = short
                else:
                    compress(value)
        for _ in range(plan['maxFitPasses']):
            before = estimate(messages)
            compress(data)
            candidate = [system, {**user, 'content': encode(data)}]
            measured = estimate(candidate)
            if measured >= before:
                break
            messages = candidate
            if measured <= target:
                break
    if estimate(messages) > target:
        selected = {path: text for path, text in source.items() if path in required_paths}
        required = estimate(with_source(selected))
        if required + output + margin > context:
            failure = ValueError(f'Required Runner input estimates {required} tokens plus {output} for output and '
                             f'{margin} for margin, above the {context}-token effective context. '
                             'Narrow the approved task or choose a model with a larger verified context.')
            failure.prepared_input = with_source(selected)[1]['content']
            raise failure
        for path, text in source.items():
            candidate = {**selected, path: text}
            if estimate(with_source(candidate)) <= target:
                selected = candidate
        messages = with_source(selected)
    return messages, {'num_ctx': context, 'num_predict': output}
