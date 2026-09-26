import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeName, tokenize, nameTier } from '../lib/names.js';

test('normalizeName collapses spaces and drops parentheticals and niqqud', () => {
  assert.equal(normalizeName(' תפוחי   עץ (ירוקים) '), 'תפוחי עץ');
  assert.equal(normalizeName('בָּצָל'), 'בצל');
});

test('tokenize keeps 3% and 1.5 whole and drops punctuation', () => {
  assert.deepEqual(tokenize('חלב טרי 3% 1.5 ל\' רמי-לוי, בד"צ'), ['חלב', 'טרי', '3%', '1.5', 'ל', 'רמי', 'לוי', 'בד', 'צ']);
});

test('nameTier: the query itself, a name starting with it, or merely containing it', () => {
  assert.equal(nameTier('עגבניות', 'עגבניות'), 2);
  assert.equal(nameTier('לחם 500גר', 'לחם'), 1);
  assert.equal(nameTier('חלב 3% בבקבוק', 'חלב 3%'), 1);
  assert.equal(nameTier('פרורי לחם מוזהבים', 'לחם'), 0);
  assert.equal(nameTier('לחמניות', 'לחם'), 0);
});
