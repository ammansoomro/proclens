// Small, dependency-free SQL highlighter (T-SQL / PL-SQL / PostgreSQL flavoured).

const KW = new Set(`ADD ALL ALTER AND ANY APPLY AS ASC AUTHORIZATION BACKUP BEGIN BETWEEN BREAK BY CASCADE CASE CATCH
CHECK CLOSE CLUSTERED COALESCE COLLATE COLUMN COMMIT CONSTRAINT CONTINUE CONVERT CREATE CROSS CURSOR DEALLOCATE
DECLARE DEFAULT DELETE DENY DESC DISTINCT DROP ELSE END ESCAPE EXCEPT EXEC EXECUTE EXISTS FETCH FOR FOREIGN FROM
FULL FUNCTION GO GOTO GRANT GROUP HAVING IDENTITY IF IN INDEX INNER INSERT INTERSECT INTO IS JOIN KEY LEFT LIKE
MERGE NEXT NOCOUNT NOLOCK NONCLUSTERED NOT NULL OF OFF OFFSET ON ONLY OPEN OR ORDER OUT OUTER OUTPUT OVER PARTITION
PRIMARY PRINT PROC PROCEDURE RAISERROR READONLY RECOMPILE REFERENCES REPLACE RETURN RETURNS REVOKE RIGHT ROLLBACK
ROWS SAVE SCHEMA SELECT SET TABLE THEN THROW TOP TRAN TRANSACTION TRIGGER TRUNCATE TRY UNION UNIQUE UPDATE USING
VALUES VIEW WHEN WHERE WHILE WITH XACT_ABORT MATCHED TARGET SOURCE INSTEAD AFTER BEFORE EACH ROW LANGUAGE LOOP
PACKAGE BODY IS ELSIF ELSEIF RAISE NOTICE EXCEPTION PERFORM RETURNING LIMIT ILIKE CONCURRENTLY TEMP TEMPORARY
ISNULL CAST TRY_CAST TRY_CONVERT NULLIF IIF ROW_NUMBER RANK DENSE_RANK COUNT SUM MIN MAX AVG GETDATE SYSDATETIME
SCOPE_IDENTITY OBJECT_ID DATEADD DATEDIFF ERROR_MESSAGE ERROR_NUMBER LEN LTRIM RTRIM TRIM UPPER LOWER SUBSTRING
STRING_AGG STRING_SPLIT FORMAT CONCAT ABS ROUND FLOOR CEILING NEWID`.split(/\s+/));

const TYPES = new Set(`INT BIGINT SMALLINT TINYINT BIT DECIMAL NUMERIC MONEY SMALLMONEY FLOAT REAL DATE DATETIME
DATETIME2 SMALLDATETIME DATETIMEOFFSET TIME CHAR VARCHAR NCHAR NVARCHAR TEXT NTEXT BINARY VARBINARY IMAGE XML
UNIQUEIDENTIFIER SYSNAME SQL_VARIANT ROWVERSION TIMESTAMP HIERARCHYID GEOGRAPHY GEOMETRY MAX BOOLEAN BOOL INTEGER
SERIAL BIGSERIAL JSON JSONB UUID VARCHAR2 NVARCHAR2 NUMBER CLOB BLOB RECORD SETOF VOID TIMESTAMPTZ INTERVAL`.split(/\s+/));

export function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

const span = (cls, s) => `<span class="h${cls}">${escapeHtml(s)}</span>`;

/** Highlight one line. `st` carries multi-line state { block, str } between calls. */
export function highlightLine(line, st) {
  let out = '';
  let i = 0;
  const n = line.length;
  while (i < n) {
    if (st.block) {
      const j = line.indexOf('*/', i);
      const end = j < 0 ? n : j + 2;
      out += span('c', line.slice(i, end));
      if (j >= 0) st.block = false;
      i = end; continue;
    }
    if (st.str) {
      let j = i;
      while (j < n) {
        if (line[j] === "'") { if (line[j + 1] === "'") { j += 2; continue; } j++; st.str = false; break; }
        j++;
      }
      out += span('s', line.slice(i, j));
      i = j; continue;
    }
    const c = line[i];
    const two = line.substr(i, 2);
    if (two === '--') { out += span('c', line.slice(i)); break; }
    if (two === '/*') { st.block = true; out += span('c', '/*'); i += 2; continue; }
    if (c === "'" || ((c === 'N' || c === 'n') && line[i + 1] === "'" && !/\w/.test(line[i - 1] || ''))) {
      const startQ = c === "'" ? i : i + 1;
      out += c === "'" ? '' : span('s', c);
      st.str = true;
      out += span('s', "'");
      i = startQ + 1; continue;
    }
    if (c === '[') {
      const j = line.indexOf(']', i);
      const end = j < 0 ? n : j + 1;
      out += span('i', line.slice(i, end)); i = end; continue;
    }
    if (c === '"') {
      const j = line.indexOf('"', i + 1);
      const end = j < 0 ? n : j + 1;
      out += span('i', line.slice(i, end)); i = end; continue;
    }
    if (c === '@' || c === '#') {
      const m = /^[@#]{1,2}[\w$#]*/.exec(line.slice(i));
      if (m && m[0].length > 1) { out += span('v', m[0]); i += m[0].length; continue; }
    }
    if (/[0-9]/.test(c) && !/\w/.test(line[i - 1] || '')) {
      const m = /^\d+(?:\.\d+)?/.exec(line.slice(i));
      out += span('n', m[0]); i += m[0].length; continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][\w$]*/.exec(line.slice(i));
      const w = m[0];
      const up = w.toUpperCase();
      if (KW.has(up)) out += span('k', w);
      else if (TYPES.has(up)) out += span('t', w);
      else out += escapeHtml(w);
      i += w.length; continue;
    }
    out += escapeHtml(c);
    i++;
  }
  return out;
}

/**
 * Highlight display rows. Context+added rows share the "new file" state, context+deleted rows the
 * "old file" state, so a comment opened in a deleted line does not swallow the new code.
 */
export function highlightRows(rows, enabled = true) {
  const html = new Array(rows.length);
  if (!enabled) {
    for (let i = 0; i < rows.length; i++) html[i] = escapeHtml(rows[i].s);
    return html;
  }
  const newSt = { block: false, str: false };
  const oldSt = { block: false, str: false };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.k === 'add') html[i] = highlightLine(r.s, newSt);
    else if (r.k === 'del') html[i] = highlightLine(r.s, oldSt);
    else if (r.k === 'gap') { html[i] = ''; newSt.block = oldSt.block = newSt.str = oldSt.str = false; }
    else {
      html[i] = highlightLine(r.s, newSt);
      oldSt.block = newSt.block; oldSt.str = newSt.str;
    }
  }
  return html;
}
