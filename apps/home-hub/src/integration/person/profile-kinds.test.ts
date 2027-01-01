import assert from 'node:assert/strict';
import test from 'node:test';
import { nutritionMode, PROFILE_KINDS, profilesDisagree } from './profile-kinds.ts';

test('each kind of profile has its own mode in Nutrición', () => {
  assert.deepEqual(PROFILE_KINDS.map(nutritionMode), ['GENERAL', 'PREGNANCY', 'DOCTOR']);
});

test('the two disagree when the mode is not the one of the kind', () => {
  for (const kind of PROFILE_KINDS) {
    for (const mode of ['GENERAL', 'PREGNANCY', 'DOCTOR'] as const) {
      assert.equal(profilesDisagree({ kind, dueDate: null }, { mode, dueDate: null }), nutritionMode(kind) !== mode, `${kind} ${mode}`);
    }
  }
});

test('in a pregnancy the date counts too, also when only one of them has it', () => {
  const nutrition = { mode: 'PREGNANCY', dueDate: '2027-05-07' } as const;
  assert.equal(profilesDisagree({ kind: 'PREGNANCY', dueDate: '2027-05-07' }, nutrition), false);
  assert.equal(profilesDisagree({ kind: 'PREGNANCY', dueDate: '2027-05-08' }, nutrition), true);
  assert.equal(profilesDisagree({ kind: 'PREGNANCY', dueDate: null }, nutrition), true);
});
