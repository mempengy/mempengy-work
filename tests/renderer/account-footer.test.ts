import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountIdentity } from '@mempengy/shared/account-identity';
import { accountInitials, accountSubtitle } from '@mempengy/ui/components/sidebar/account-footer';

test('the account subtitle prefers email, username and then the stable ID', () => {
  assert.equal(accountSubtitle({ email: 'ada@example.com', username: 'ada', id: 'sso:123' }), 'ada@example.com');
  assert.equal(accountSubtitle({ email: '  ', username: 'ada', id: 'sso:123' }), 'ada');
  assert.equal(accountSubtitle({ id: 'sso:123' }), 'sso:123');
  assert.equal(accountSubtitle(undefined), undefined);
});

test('account text is bounded and rejects control characters', () => {
  assert.deepEqual(accountIdentity({ name: ' Ada Lovelace ', email: 'bad\naddress', username: 'x'.repeat(257), id: 'sso:123' }), {
    name: 'Ada Lovelace',
    email: undefined,
    username: undefined,
    id: 'sso:123'
  });
  assert.equal(accountIdentity({ email: '' }), undefined);
});

test('the avatar uses the first and last name initials', () => {
  assert.equal(accountInitials('Ada Lovelace'), 'AL');
  assert.equal(accountInitials(' Ada '), 'A');
  assert.equal(accountInitials(''), undefined);
});
