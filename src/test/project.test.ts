import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { MIN_SAFE_VERSION } from '../hound';

const root = path.join(__dirname, '..', '..');
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8');
const pkg = JSON.parse(read('package.json'));
const settings = pkg.contributes.configuration.properties;

test('versions match', () => {
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.match(read('CHANGELOG.md'), new RegExp(`^## \\[${pkg.version.replaceAll('.', '\\.')}\\]`, 'm'));
  assert.equal(pkg.devDependencies['context-hound'], MIN_SAFE_VERSION);
});

test('the Marketplace identity has not changed', () => {
  assert.equal(`${pkg.publisher}.${pkg.name}`, 'ContextHound.contexthound');
});

test('a repository cannot choose the program that runs', () => {
  assert.equal(settings['contexthound.executablePath'].scope, 'machine');
  assert.equal(pkg.capabilities.untrustedWorkspaces.supported, false);
});

test('the README documents exactly the settings that exist', () => {
  const documented = [...read('README.md').matchAll(/^\| `(contexthound\.\w+)`/gm)].map(m => m[1]);
  assert.deepEqual(documented.sort(), Object.keys(settings).sort());
});
