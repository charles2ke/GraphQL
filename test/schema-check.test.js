import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/schema-check.js', import.meta.url));
const snapshot = readFileSync(new URL('../schema.graphql', import.meta.url), 'utf8');
const check = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

describe('schema check', () => {
  it('keeps schema.graphql in sync with the code', () => {
    const { status, stderr } = check();
    assert.equal(status, 0, stderr);
  });

  it('fails on breaking changes unless they are explicitly allowed', () => {
    const directory = mkdtempSync(join(tmpdir(), 'schema-'));
    try {
      const same = join(directory, 'same.graphql');
      writeFileSync(same, snapshot);
      assert.equal(check('--base', same).status, 0);

      // The base has a field that the current schema no longer offers.
      const base = join(directory, 'base.graphql');
      writeFileSync(base, `${snapshot}\nextend type User { nickname: String }\n`);
      const breaking = check('--base', base);
      assert.equal(breaking.status, 1);
      assert.match(breaking.stderr, /BREAKING: FIELD_REMOVED: User\.nickname was removed/);
      assert.equal(check('--base', base, '--allow-breaking').status, 0);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});
