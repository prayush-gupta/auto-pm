"""Trusted unittest result recorder staged separately from the immutable test bundle."""
from pathlib import Path
import json
import sys
import unittest


class Results(unittest.TextTestResult):
    def __init__(self, *args):
        super().__init__(*args)
        self.cases = {}

    def addSuccess(self, test):
        super().addSuccess(test)
        self.cases[test.id()] = 'passed'

    def addFailure(self, test, error):
        super().addFailure(test, error)
        self.cases[test.id()] = 'failed'

    def addError(self, test, error):
        super().addError(test, error)
        self.cases[test.id()] = 'error'

    def addSkip(self, test, reason):
        super().addSkip(test, reason)
        self.cases[test.id()] = 'skipped'

    def addExpectedFailure(self, test, error):
        super().addExpectedFailure(test, error)
        self.cases[test.id()] = 'expected_failure'

    def addUnexpectedSuccess(self, test):
        super().addUnexpectedSuccess(test)
        self.cases[test.id()] = 'unexpected_success'

    def addSubTest(self, test, subtest, error):
        super().addSubTest(test, subtest, error)
        if error is not None:
            self.cases[test.id()] = 'failed'


def main(directory='/suite/tests/qa', source='/src', mode='qa'):
    if mode == 'baseline':
        for file in sorted((Path(source) / 'src').rglob('*.py')):
            compile(file.read_bytes(), str(file), 'exec')
        if not Path(directory).is_dir():
            return 0
    sys.path.insert(0, source)
    suite = unittest.defaultTestLoader.discover(directory, pattern='test*.py' if mode == 'baseline' else 'test_*.py')
    result = unittest.TextTestRunner(verbosity=2, resultclass=Results).run(suite)
    print('AUTOPM_QA_CASES_V1:'+json.dumps({'testsRun':result.testsRun,'cases':result.cases},sort_keys=True), flush=True)
    return 0 if result.wasSuccessful() else 1


if __name__ == '__main__':
    raise SystemExit(main(*sys.argv[1:]))
