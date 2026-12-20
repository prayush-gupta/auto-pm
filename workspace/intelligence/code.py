"""Syntax-aware Python ranges; source arrives through stdin, never shell args."""
import ast
import json
import sys


def analyze(source):
    tree = ast.parse(source)
    symbols, ranges, imports = [], [], []
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            symbols.append(node.name)
            start = min([node.lineno] + [d.lineno for d in node.decorator_list])
            ranges.append({'symbol': node.name, 'startLine': start, 'endLine': node.end_lineno})
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            imports.append(ast.get_source_segment(source, node))
    return {'symbols': symbols, 'ranges': ranges, 'imports': imports, 'origin': 'python-ast'}


if __name__ == '__main__':
    source = sys.stdin.read(2_000_001)
    if len(source) > 2_000_000:
        raise ValueError('Code extraction budget exceeded')
    print(json.dumps(analyze(source)))
