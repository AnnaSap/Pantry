import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, matchScore, pickCheapest, queriesFor, isProduce, nameTier, inCategory } from '../lib/match.js';

const c = (name, price, extra = {}) => ({ productId: name, name, price, inStock: true, soldBy: 'unit', meta: {}, ...extra });

test('tokenize keeps 3% and 1.5 whole and drops punctuation', () => {
  assert.deepEqual(tokenize('חלב טרי 3% 1.5 ל\' רמי-לוי, בד"צ'), ['חלב', 'טרי', '3%', '1.5', 'ל', 'רמי', 'לוי', 'בד', 'צ']);
});

test('matchScore matches whole words only', () => {
  assert.equal(matchScore('חלב טרי 3% 1 ליטר', 'חלב 3%'), 1);
  assert.equal(matchScore('חלב תנובה 1% 1 ליטר', 'חלב 3%'), 0.5);
  assert.equal(matchScore('חלבה וניל', 'חלב'), 0, 'halva is not milk');
  assert.equal(matchScore('אבקת חלבון', 'חלב'), 0);
  assert.equal(matchScore('תחליף חלב שלב 3', 'חלב 3%'), 0.5, '"3" is not "3%"');
  assert.equal(matchScore('חלב 1.5ל בקרטון', 'חלב 1.5'), 1, 'a number may start a word');
  assert.equal(matchScore('anything', ''), 0);
});

test('pickCheapest: the cheapest among the best-fitting, in-stock, priced candidates', () => {
  const list = [
    c('חלב תנובה 3% שומן 1 ל\' קרטון', 7.2), c('חלב טרי 3% 1 ליטר רמי לוי', 7.1), c('חלב בבקבוק 3% מועשר 1 ליטר', 8.5),
    c('חלב תנובה 1% 1 לי', 6.8), c('משקה חלב בטעם בננה', 12.2), c('גפרורים 3*100', 7.3),
    c('חלב 3% הכי זול אבל אזל', 5, { inStock: false }), c('חלב 3% בלי מחיר', null),
  ];
  const r = pickCheapest(list, 'חלב 3%');
  assert.equal(r.product.name, 'חלב טרי 3% 1 ליטר רמי לוי');
  assert.deepEqual([r.considered, r.score], [3, 1]);
  assert.equal(pickCheapest(list, 'חלב').product.name, 'חלב תנובה 1% 1 לי', 'a vague name gets the cheapest milk');
  assert.equal(pickCheapest(list, 'קפה'), null);
  assert.equal(pickCheapest([], 'חלב'), null);
  assert.equal(pickCheapest([c('חלב', 0)], 'חלב'), null, 'a zero price is not a price');
});

test('nameTier: the query itself, a name starting with it, or merely containing it', () => {
  assert.equal(nameTier('עגבניות', 'עגבניות'), 2);
  assert.equal(nameTier('לחם 500גר', 'לחם'), 1);
  assert.equal(nameTier('חלב 3% בבקבוק', 'חלב 3%'), 1);
  assert.equal(nameTier('פרורי לחם מוזהבים', 'לחם'), 0);
  assert.equal(nameTier('לחמניות', 'לחם'), 0);
});

test('pickCheapest prefers a name that is or starts with the query over one that contains it', () => {
  const list = [c('פרורי לחם מוזהבים 200 גרם', 3.9), c('לחם אחיד פרוס 750 גרם', 8.9), c('לחם קל 500 גרם', 12.5), c('לחמניות', 1)];
  const r = pickCheapest(list, 'לחם');
  assert.deepEqual([r.product.name, r.considered], ['לחם אחיד פרוס 750 גרם', 2]);
  const eggs = [c('אטריות ביצים רחבות', 7.3, { meta: { department: 'אפייה' } }), c('ביצים L 12 יח', 13.9, { meta: { department: 'חלב ביצים וסלטים' } })];
  assert.equal(pickCheapest(eggs, 'ביצים', { category: 'dairy' }).product.name, 'ביצים L 12 יח');
  assert.equal(pickCheapest(eggs, 'ביצים').product.name, 'ביצים L 12 יח', 'the tier alone already prefers real eggs');
  const oil = [c('פאם - שמן זית', 16.9), c('ברוסקטה שמן זית שום', 12.4), c('שמן זית כתית מעולה 750 מל', 34.9), c('שמן זית כתית 1 ליטר', 39.9)];
  assert.equal(pickCheapest(oil, 'שמן זית').product.name, 'שמן זית כתית מעולה 750 מל');
});

test('a category hint narrows same-tier candidates to the chain\'s matching department', () => {
  const list = [c('עגבניות מיובשות בשמן', 15, { meta: { categories: ['שימורים'] } }), c('עגבניות שרי', 12, { soldBy: 'weight', meta: { categories: ['ירקות ופירות', 'השוק שלנו'] } })];
  assert.equal(pickCheapest(list, 'עגבניות', { category: 'produce' }).product.name, 'עגבניות שרי');
  assert.equal(inCategory({ meta: { department: 'חלב ביצים וסלטים' } }, 'dairy'), true);
  assert.equal(inCategory({ meta: { department: 'חלב ביצים וסלטים' } }, 'meat'), false);
  assert.equal(inCategory({ meta: {} }, 'food'), false, 'food has no hint');
});

test('pickCheapest prefers fresh produce for a produce item', () => {
  const list = [
    c('מלפפונים במלח 10-12', 8.4, { meta: { department: 'שימורים בישול ואפיה' } }),
    c('מלפפונים', 8.9, { soldBy: 'weight', meta: { department: 'ירקות ופירות' } }),
    c('מלפפונים בחומץ', 7.2, { meta: { department: 'שימורים' } }),
  ];
  assert.equal(pickCheapest(list, 'מלפפונים', { category: 'produce' }).product.name, 'מלפפונים');
  assert.equal(pickCheapest(list, 'מלפפונים').product.name, 'מלפפונים', 'the exact name wins even without the hint');
  const pickles = list.filter(x => x.name !== 'מלפפונים');
  assert.equal(pickCheapest(pickles, 'מלפפונים').product.name, 'מלפפונים בחומץ', 'among equals, plainly the cheapest');
  assert.equal(isProduce({ meta: { family: 'עגבניות', categories: ['השוק שלנו'] } }), true);
  assert.equal(isProduce({ meta: {} }), false);
});

test('queriesFor tries the other spellings a produce name has', () => {
  assert.deepEqual(queriesFor('מלפפונים'), ['מלפפונים', 'מלפפון']);
  assert.deepEqual(queriesFor('חלב 3%'), ['חלב 3%']);
  assert.deepEqual(queriesFor('תפוחים'), ['תפוחים', 'תפוח', 'תפוח עץ', 'תפוחי עץ']);
});
