import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUnifiedDiff, buildRows, rowsFromOps } from '../src/diffparse.js';
import { diffLines } from '../src/myers.js';
import { segmentRows } from '../src/sqlobjects.js';
import { highlightRows } from '../src/highlight.js';
import { decodeBytes, toLines } from '../src/github.js';

const OLD = `/* header */
IF OBJECT_ID('dbo.usp_A') IS NOT NULL DROP PROCEDURE dbo.usp_A
GO
CREATE PROCEDURE dbo.usp_A
  @Id INT
AS
BEGIN
  SET NOCOUNT ON;
  CREATE TABLE #tmp (x INT);
  SELECT * FROM dbo.T WHERE Id = @Id;
END
GO
CREATE PROCEDURE [dbo].[usp_B]
AS
BEGIN
  SELECT 1;
END
GO
CREATE PROCEDURE dbo.usp_Gone
AS
  SELECT 2;
GO`.split('\n');

const NEW = `/* header */
IF OBJECT_ID('dbo.usp_A') IS NOT NULL DROP PROCEDURE dbo.usp_A
GO
CREATE PROCEDURE dbo.usp_A
  @Id INT
AS
BEGIN
  SET NOCOUNT ON;
  CREATE TABLE #tmp (x INT);
  SELECT * FROM dbo.T WHERE Id = @Id;
END
GO
CREATE PROCEDURE [dbo].[usp_B]
AS
BEGIN
  SELECT 1;
  SELECT 'new line';
END
GO`.split('\n');

const DIFF = `diff --git a/db/procs.sql b/db/procs.sql
index 1111111..2222222 100644
--- a/db/procs.sql
+++ b/db/procs.sql
@@ -14,9 +14,6 @@ CREATE PROCEDURE [dbo].[usp_B]
 AS
 BEGIN
   SELECT 1;
+  SELECT 'new line';
 END
-GO
-CREATE PROCEDURE dbo.usp_Gone
-AS
-  SELECT 2;
 GO
\\ No newline at end of file
diff --git a/db/new file.sql b/db/new file.sql
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/db/new file.sql
@@ -0,0 +1,2 @@
+SELECT 1
+GO
diff --git a/db/old.sql b/db/old.sql
deleted file mode 100644
index 4444444..0000000
--- a/db/old.sql
+++ /dev/null
@@ -1,2 +0,0 @@
-SELECT 9
-GO
diff --git a/db/u16.sql b/db/u16.sql
index 5555555..6666666 100644
Binary files a/db/u16.sql and b/db/u16.sql differ
diff --git a/db/a.sql b/db/b.sql
similarity index 100%
rename from db/a.sql
rename to db/b.sql
`;

test('parses files, statuses, counts', () => {
  const files = parseUnifiedDiff(DIFF);
  assert.equal(files.length, 5);
  const [m, a, d, b, r] = files;
  assert.deepEqual([m.path, m.status, m.additions, m.deletions], ['db/procs.sql', 'modified', 1, 4]);
  assert.deepEqual([a.path, a.status, a.oldPath], ['db/new file.sql', 'added', null]);
  assert.deepEqual([d.path, d.status, d.newPath], ['db/old.sql', 'deleted', null]);
  assert.equal(b.binary, true);
  assert.deepEqual([r.status, r.oldPath, r.newPath, r.hunks.length], ['renamed', 'db/a.sql', 'db/b.sql', 0]);
});

test('buildRows merges full head file with hunks, line numbers line up', () => {
  const [m] = parseUnifiedDiff(DIFF);
  const { rows, mismatches } = buildRows(NEW, m);
  assert.equal(mismatches, 0);
  assert.equal(rows.filter((x) => x.k !== 'del').length, NEW.length);
  assert.equal(rows.filter((x) => x.k !== 'add').length, OLD.length);
  // every ctx row's old number points at the same text in OLD
  for (const row of rows) {
    if (row.k === 'ctx') assert.equal(OLD[row.o - 1], row.s);
    if (row.k === 'del') assert.equal(OLD[row.o - 1], row.s);
    if (row.k !== 'del') assert.equal(NEW[row.n - 1], row.s);
  }
});

test('local Myers diff agrees with git hunks', () => {
  const ops = diffLines(OLD, NEW);
  const rows = rowsFromOps(ops);
  assert.equal(rows.filter((x) => x.k === 'add').length, 1);
  assert.equal(rows.filter((x) => x.k === 'del').length, 4);
  assert.deepEqual(rows.filter((x) => x.k !== 'add').map((x) => x.s), OLD);
  assert.deepEqual(rows.filter((x) => x.k !== 'del').map((x) => x.s), NEW);
});

test('Myers on random edits reconstructs both sides', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let t = 0; t < 50; t++) {
    const a = Array.from({ length: Math.floor(rnd() * 60) }, () => 'l' + Math.floor(rnd() * 8));
    const b = a.filter(() => rnd() > 0.2).flatMap((x) => (rnd() > 0.85 ? [x, 'n' + Math.floor(rnd() * 5)] : [x]));
    const ops = diffLines(a, b);
    assert.deepEqual(ops.filter((o) => o.k !== 'add').map((o) => o.s), a);
    assert.deepEqual(ops.filter((o) => o.k !== 'del').map((o) => o.s), b);
  }
});

test('segments: procs split at GO, temp table stays inside proc, removed proc detected', () => {
  const [m] = parseUnifiedDiff(DIFF);
  const { rows } = buildRows(NEW, m);
  const { segments, removed } = segmentRows(rows);
  const objs = segments.filter((s) => s.kind === 'object');
  assert.deepEqual(objs.map((o) => o.name), ['dbo.usp_A', '[dbo].[usp_B]']);
  const b = objs[1];
  assert.equal(b.adds, 1);
  assert.equal(objs[0].changed, false);
  assert.equal(rows[b.start].s, 'CREATE PROCEDURE [dbo].[usp_B]');
  assert.deepEqual(removed.map((x) => x.name), ['dbo.usp_Gone']);
  // segments cover every row exactly once
  let next = 0;
  for (const s of segments) { assert.equal(s.start, next); next = s.end + 1; }
  assert.equal(next, rows.length);
});

test('segments without GO (PostgreSQL style)', () => {
  const lines = [
    'CREATE OR REPLACE FUNCTION f1() RETURNS int AS $$',
    'BEGIN',
    '  CREATE TEMP TABLE t (x int);',
    '  RETURN 1;',
    'END;',
    '$$ LANGUAGE plpgsql;',
    '',
    'CREATE OR REPLACE FUNCTION public.f2() RETURNS int AS $$ SELECT 2 $$ LANGUAGE sql;',
  ];
  const rows = lines.map((s, i) => ({ k: 'ctx', o: i + 1, n: i + 1, s }));
  const { segments } = segmentRows(rows);
  assert.deepEqual(segments.filter((s) => s.kind === 'object').map((s) => s.name), ['f1', 'public.f2']);
});

test('highlighter escapes html and tracks block comments', () => {
  const rows = ['/* a <b>', 'still comment */ SELECT @x', "N'it''s'"].map((s) => ({ k: 'ctx', s }));
  const html = highlightRows(rows);
  assert.match(html[0], /&lt;b&gt;/);
  assert.match(html[1], /^<span class="hc">still comment \*\/<\/span>/);
  assert.match(html[1], /<span class="hv">@x<\/span>/);
  assert.ok(!html.join('').includes('<b>'));
});

test('decodes UTF-16LE with and without BOM, and CRLF', () => {
  const s = 'CREATE PROC x\r\nAS\r\nSELECT 1\r\n';
  const le = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) le[i * 2] = s.charCodeAt(i);
  const withBom = new Uint8Array([0xff, 0xfe, ...le]);
  assert.deepEqual(toLines(decodeBytes(withBom.buffer).text), ['CREATE PROC x', 'AS', 'SELECT 1']);
  const r = decodeBytes(le.buffer);
  assert.equal(r.encoding, 'utf-16le');
  assert.deepEqual(toLines(r.text), ['CREATE PROC x', 'AS', 'SELECT 1']);
});
