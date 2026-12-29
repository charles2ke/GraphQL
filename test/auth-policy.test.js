import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { findAccessViolation } from '../src/auth/policy.js';

describe('authorization policy scopes', () => {
  it('fails closed when granted scopes are not a list of non-empty strings', () => {
    for (const scopes of ['reports:*', 'users:read-extra', ['*', null], { includes: () => true }]) {
      assert.equal(findAccessViolation({ id: 'custom', scopes }, ['users:read'])?.code, 'FORBIDDEN');
      assert.equal(findAccessViolation({ id: 'custom', scopes }, [])?.code, 'FORBIDDEN');
    }
    assert.equal(findAccessViolation({ id: 'custom', scopes: ['*'] }, ['users:read']), null);
    assert.equal(findAccessViolation({ id: 'custom', scopes: ['users:read'] }, ['users:read']), null);
  });
});
