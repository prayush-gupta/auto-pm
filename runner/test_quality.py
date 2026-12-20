"""Conservative diagnostics for generated Python tests. Never infer success from syntax."""
import ast
import re


def inspect_suite(root, mapping):
    issues = []
    for path in sorted(root.rglob('test_*.py')):
        try:
            tree = ast.parse(path.read_bytes())
        except (SyntaxError, ValueError, RecursionError):
            continue  # harness reports compilation failures
        for method in ast.walk(tree):
            if not isinstance(method, (ast.FunctionDef, ast.AsyncFunctionDef)) or not method.name.startswith('test'):
                continue
            nodes = list(ast.walk(method))
            checks = [node for node in nodes if isinstance(node, ast.Assert) or
                      isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                      and node.func.attr.startswith('assert')]
            def constant(check):
                values = [check.test] if isinstance(check, ast.Assert) else check.args
                return bool(values) and all(isinstance(value, ast.Constant) for value in values)
            reason = 'constant assertions' if checks else 'no direct assertion'
            if checks and not all(map(constant, checks)):
                def tautology(check):
                    if isinstance(check, ast.Assert):
                        expr = check.test
                        return (isinstance(expr, ast.Compare) and len(expr.ops) == 1
                                and isinstance(expr.ops[0], (ast.Eq, ast.Is))
                                and ast.dump(expr.left) == ast.dump(expr.comparators[0]))
                    return (check.func.attr in ('assertEqual','assertIs') and len(check.args) >= 2
                            and ast.dump(check.args[0]) == ast.dump(check.args[1]))
                if all(constant(c) or tautology(c) for c in checks):
                    reason = 'self comparison'
                elif any(isinstance(n, ast.ExceptHandler) and all(isinstance(s, (ast.Pass, ast.Return)) for s in n.body)
                         for n in nodes):
                    reason = 'ignored exception'
                else:
                    continue
            cases = [key for key, names in mapping.items() if any(
                name.split('.')[0] == path.stem and name.endswith('.'+method.name) for name in names)]
            issues.append(dict(file=path.relative_to(root).as_posix(), line=method.lineno,
                               requirements=cases, test=method.name,
                               reason=reason))
    return issues[:100]


def scenario_gaps(criteria, mapping):
    categories = {'boundary': r'limit|maximum|minimum|at least|at most',
                  'permission': r'permission|access|unauthorized|isolation',
                  'recovery': r'retry|recover|restart|timeout',
                  'negative': r'invalid|reject|error|denied'}
    return [{'requirement': row['id'], 'scenario': kind}
            for row in criteria for kind, pattern in categories.items()
            if re.search(pattern, row['text'], re.I) and len(mapping.get(row['id'], [])) < 2]
