import assert from 'node:assert/strict';
import test from 'node:test';
import { WRITE_ERRORS, type WriteErrorCode } from '../../../integration/health/write-guard.ts';
import { confirmRefusal, draftRefusal, LEAVE, nextStep, refusedField, renewed } from './choice-messages.ts';

const CODES = Object.keys(WRITE_ERRORS) as WriteErrorCode[];
const NOT_KNOWN = 'No se sabe si todo quedó guardado. Míralo después en Perfil.';

test('that nothing changed is only said when it is certain', () => {
  for (const error of CODES) {
    if (error !== 'VERSION_CONFLICT') {
      assert.match(draftRefusal({ error }, false).text, /No se cambió nada\./, error);
      assert.match(confirmRefusal({ error }, false).text, /No se cambió nada\./, error);
    }
    assert.doesNotMatch(draftRefusal({ error }, true).text, /No se cambió/, error);
  }
  for (const error of ['VERSION_CONFLICT', 'DRAFT_EXPIRED'] as const) assert.match(renewed(error, false).text, /^No se cambió nada\. /);
});

test('after a yes that may have saved something only that is said, whatever answers, and before leaving too', () => {
  for (const error of CODES) {
    assert.equal(confirmRefusal({ error }, true).text, NOT_KNOWN, error);
    assert.equal(renewed(error, true).text, NOT_KNOWN, error);
  }
  assert.equal(LEAVE.UNKNOWN.text, NOT_KNOWN);
  // The way on is still there.
  assert.equal(confirmRefusal({ error: 'SESSION_INVALID' }, true).action, 'SIGN_IN');
  assert.equal(confirmRefusal({ error: 'ACCESS_DENIED' }, true).action, 'BACK');
});

test('the same yes again is only offered where it can end well', () => {
  const again = CODES.filter((error) => nextStep(error) === 'AGAIN');
  assert.deepEqual(again, ['SESSION_INVALID', 'NOT_FOUND', 'VERSION_CONFLICT', 'DRAFT_EXPIRED', 'SERVICE_UNAVAILABLE']);
});

test('no permission, an ended session and a service that is down each say what to do', () => {
  assert.deepEqual(draftRefusal({ error: 'ACCESS_DENIED' }, false), { text: 'No puedes cambiar el perfil de esta persona. No se cambió nada.', action: 'BACK' });
  assert.equal(draftRefusal({ error: 'SESSION_INVALID' }, false).action, 'SIGN_IN');
  // Both are asked for a review and for a yes, so neither is blamed alone.
  const down = 'Nutrición o Salud no responden. No se cambió nada. Inténtalo de nuevo.';
  assert.equal(draftRefusal({ error: 'SERVICE_UNAVAILABLE' }, false).text, down);
  assert.equal(confirmRefusal({ error: 'SERVICE_UNAVAILABLE' }, false).text, down);
  assert.match(confirmRefusal({ error: 'INVALID_FIELD', field: 'nutrition' }, false).text, /^Nutrición no acepta este perfil/);
});

test('a refused field of the form is said beside it, and any other is not', () => {
  assert.equal(refusedField({ error: 'INVALID_FIELD', field: 'profile.label', reason: 'TOO_LONG' })?.field, 'label');
  assert.equal(refusedField({ error: 'INVALID_FIELD', field: 'timezone' })?.field, 'timezone');
  for (const answer of [{ error: 'INVALID_FIELD' }, { error: 'INVALID_FIELD', field: 'toString' }, { error: 'ACCESS_DENIED', field: 'timezone' }] as const) {
    assert.equal(refusedField(answer), null);
  }
});
