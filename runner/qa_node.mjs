import {readdirSync} from 'node:fs';
import {basename, extname, join, relative} from 'node:path';
import {spawnSync} from 'node:child_process';
import {run} from 'node:test';

const [directory, source, mode] = process.argv.slice(2);
const extension = /\.(?:[cm]?js|[cm]?ts)$/;
const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
function files(root) {
  try {
    return readdirSync(root, {withFileTypes: true}).flatMap(entry => {
      const name = join(root, entry.name);
      if (entry.isDirectory()) return files(name);
      return entry.isFile() && extension.test(name) ? [name] : [];
    }).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
if (mode === 'baseline') {
  for (const file of files(join(source, 'src'))) {
    const check = spawnSync(process.execPath, ['--experimental-transform-types', '--check', file], {stdio: 'inherit'});
    if (check.status !== 0) process.exit(check.status ?? 1);
  }
}
const tests = files(directory).filter(path => basename(path).startsWith('test_'));
const cases = Object.create(null);
const duplicates = new Set();
let failures = 0;
let count = 0;
if (tests.length) {
  for await (const {type, data} of run({files: tests, concurrency: 1, execArgv: ['--experimental-transform-types']})) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (type === 'test:fail') {
      failures++;
      console.error(data.name, data.details?.error?.message ?? 'Test failed');
    }
    if (data.details?.type === 'suite' || !data.file) continue;
    const parts = relative(directory, data.file).split('/');
    parts[parts.length - 1] = basename(parts.at(-1), extname(parts.at(-1)));
    if (!parts.every(part => identifier.test(part)) || !identifier.test(data.name)) continue;
    count++;
    const id = [...parts, 'case', data.name].join('.');
    if (Object.hasOwn(cases, id)) duplicates.add(id);
    cases[id] = data.skip || data.todo ? 'skipped' : type === 'test:fail' ? 'failed' : 'passed';
  }
}
for (const id of duplicates) delete cases[id];
console.log(`Ran ${count} tests in Node.js`);
console.log('AUTOPM_QA_CASES_V1:' + JSON.stringify({testsRun: count, cases}));
process.exitCode = failures ? 1 : 0;
