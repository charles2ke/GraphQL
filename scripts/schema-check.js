/**
 * Guards the public schema.
 *
 *   node scripts/schema-check.js                    fail when schema.graphql is out of date
 *   node scripts/schema-check.js --update           rewrite schema.graphql
 *   node scripts/schema-check.js --base <file>      also fail on breaking changes since <file>
 *     --allow-breaking                              report breaking changes without failing
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { buildSchema, findBreakingChanges, findDangerousChanges, lexicographicSortSchema, printSchema } from 'graphql';

import { createSchema } from '../src/schema.js';

const SNAPSHOT = new URL('../schema.graphql', import.meta.url);

const { values: options } = parseArgs({
  options: {
    update: { type: 'boolean', default: false },
    base: { type: 'string' },
    'allow-breaking': { type: 'boolean', default: false },
  },
});

const schema = createSchema();
const printed = `${printSchema(lexicographicSortSchema(schema))}\n`;

function readSnapshot() {
  try {
    return readFileSync(SNAPSHOT, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

if (options.update) {
  writeFileSync(SNAPSHOT, printed);
  console.log('schema.graphql updated');
} else if (readSnapshot() !== printed) {
  console.error('schema.graphql is out of date: run "npm run schema:update" and commit the result.');
  process.exitCode = 1;
}

if (options.base) {
  const base = buildSchema(readFileSync(options.base, 'utf8'));
  for (const { type, description } of findDangerousChanges(base, schema)) console.warn(`dangerous: ${type}: ${description}`);

  const breaking = findBreakingChanges(base, schema);
  for (const { type, description } of breaking) console.error(`BREAKING: ${type}: ${description}`);
  if (breaking.length === 0) console.log('No breaking changes.');
  else if (options['allow-breaking']) console.warn('Breaking changes were explicitly allowed.');
  else process.exitCode = 1;
}
