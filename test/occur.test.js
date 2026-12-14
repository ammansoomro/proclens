import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMatcher, cleanTerm, rowHits, matchSpans } from '../src/occur.js';

test('whole-word, case-insensitive matching of identifiers', () => {
  const re = buildMatcher('Id');
  assert.deepEqual(matchSpans('WHERE Id = @Id AND CustomerId = @id', re), [[6, 8], [12, 14], [33, 35]]);
  const v = buildMatcher('@CustomerID');
  assert.deepEqual(matchSpans('@CustomerID, @customerid, @CustomerIDs', v), [[0, 11], [13, 24]]);
  const cs = buildMatcher('Id', true);
  assert.equal(matchSpans('id Id ID', cs).length, 1);
});

test('brackets, dots and regex characters are literal', () => {
  const re = buildMatcher('[dbo].[Orders]');
  assert.equal(matchSpans('FROM [dbo].[Orders] o JOIN [dbo].[OrdersX] JOIN [DBO].[orders]', re).length, 2);
  assert.equal(matchSpans('a.b axb', buildMatcher('a.b')).length, 1);
});

test('rowHits counts per row across the whole file', () => {
  const rows = ['SELECT @x', 'SET @x = @x + 1', 'PRINT 1'].map((s) => ({ s }));
  assert.deepEqual(rowHits(rows, buildMatcher('@x')), [{ i: 0, n: 1 }, { i: 1, n: 2 }]);
});

test('cleanTerm rejects tiny, multi-line and huge selections', () => {
  assert.equal(cleanTerm(' a '), null);
  assert.equal(cleanTerm('a\nb'), null);
  assert.equal(cleanTerm('  @Id '), '@Id');
});
