import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCards, changeBlocks, segmentStatus } from '../src/display.js';
import { segmentRows } from '../src/sqlobjects.js';
import { lineMarks, intraline, applyMarks } from '../src/worddiff.js';
import { highlightRows } from '../src/highlight.js';

function proc(name, body, changeAt = -1, kind = 'add') {
  const lines = [`CREATE PROCEDURE ${name}`, 'AS', 'BEGIN'];
  for (let i = 0; i < body; i++) lines.push(`  SELECT ${i};`);
  lines.push('END', 'GO');
  return lines.map((s, i) => ({ k: i === changeAt ? kind : 'ctx', s }));
}
const number = (rows) => { let o = 1, n = 1; for (const r of rows) { r.o = r.k === 'add' ? null : o++; r.n = r.k === 'del' ? null : n++; } return rows; };
const rowsIn = (card) => card.body.filter((b) => b.t === 'row').length;

test('changed-objects mode: changed proc is an open card in full, unchanged ones collapse', () => {
  const rows = number([...proc('dbo.p1', 50), ...proc('dbo.p2', 50, 30), ...proc('dbo.p3', 50), ...proc('dbo.p4', 5)]);
  const { segments } = segmentRows(rows);
  const items = buildCards(rows, segments, 'objects');
  assert.deepEqual(items.map((i) => i.t), ['card', 'card', 'group']);
  assert.equal(items[0].open, false);           // p1 alone -> collapsed card
  assert.equal(items[1].open, true);            // p2 changed
  assert.equal(rowsIn(items[1]), 55);
  assert.equal(items[2].segs.length, 2);        // p3 + p4 grouped
  const opened = buildCards(rows, segments, 'objects', { openGroups: new Set([items[2].key]), openSegs: new Set([0]) });
  assert.deepEqual(opened.map((i) => `${i.t}:${i.open}`), ['card:true', 'card:true', 'card:false', 'card:false']);
});

test('diff mode folds inside the card; whole mode shows every row', () => {
  const rows = number(proc('dbo.p', 100, 50));
  const { segments } = segmentRows(rows);
  const [card] = buildCards(rows, segments, 'diff').filter((i) => i.t === 'card');
  assert.equal(rowsIn(card), 7);
  assert.equal(card.body.filter((b) => b.t === 'fold').length, 2);
  const unfolded = buildCards(rows, segments, 'diff', { openFolds: new Set([card.body[0].key]) }).filter((i) => i.t === 'card')[0];
  assert.equal(unfolded.body.filter((b) => b.t === 'fold').length, 1);
  const whole = buildCards(rows, segments, 'whole');
  const total = whole.reduce((n, it) => n + (it.body ? it.body.filter((b) => b.t === 'row').length : 0), 0);
  assert.equal(total, rows.length);
  assert.deepEqual(changeBlocks(rows), [50]);
});

test('segment status: new vs modified', () => {
  const added = number(proc('dbo.n', 3).map((r) => ({ ...r, k: 'add' })));
  const { segments } = segmentRows(added);
  assert.equal(segmentStatus(added, segments[0]), 'new');
  const mod = number(proc('dbo.m', 3, 4));
  assert.equal(segmentStatus(mod, segmentRows(mod).segments[0]), 'modified');
});

test('word diff marks only the changed token', () => {
  const r = lineMarks('  WHERE Id = @Id AND Status = 1', '  WHERE Id = @Id AND Status = 2');
  assert.deepEqual(r, { a: [[30, 31]], b: [[30, 31]] });
  assert.equal(lineMarks('SELECT 1', 'completely different text here'), null);
  const rows = [{ k: 'del', s: 'SET @x = 1' }, { k: 'add', s: 'SET @x = 2' }];
  const marks = intraline(rows);
  const html = highlightRows(rows);
  assert.equal(applyMarks(html[1], marks.get(1)), '<span class="hk">SET</span> <span class="hv">@x</span> = <span class="hn"><mark>2</mark></span>');
});

test('applyMarks keeps entities whole', () => {
  assert.equal(applyMarks('a &lt; b', [[2, 3]]), 'a <mark>&lt;</mark> b');
});
