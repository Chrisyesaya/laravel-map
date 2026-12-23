import assert from "node:assert/strict";
import { test } from "node:test";
import { HOLE, readSql } from "../src/sql.ts";

const show = (sql: string) => Object.fromEntries(readSql(sql).tables.map((t) => [t.name, `${t.action}${t.reads.size ? ` r:${[...t.reads].sort()}` : ""}${t.writes.size ? ` w:${[...t.writes].sort()}` : ""}`]));

test("names of SQL Server, short names and joins", () => {
  const sql = `SELECT TOP 1 st.email, UPPER(LTRIM(d.[crew name])) AS crew_label
    FROM [shop].[dbo].[staff] AS st WITH (NOLOCK)
    LEFT JOIN shop..crew d ON d.id = st.crew_id
    WHERE LOWER(st.email) = LOWER(?) AND st.active = 'Y' -- st.not_this`;
  assert.deepEqual(show(sql), { staff: "read r:active,crew_id,email", crew: "read r:crew name,id" });
  const found = readSql(sql);
  assert.equal(found.tables[0].place, "shop.dbo");
  assert.deepEqual([...found.fields], [["email", [{ table: "staff", column: "email" }]], ["crew_label", [{ table: "crew", column: "crew name" }]]]);
  assert.deepEqual(found.joins, [[{ table: "crew", column: "id" }, { table: "staff", column: "crew_id" }]]);
});

test("subqueries, common table expressions and window functions", () => {
  assert.deepEqual(show(`WITH ranked AS (
      SELECT s.code_item, s.qty, ROW_NUMBER() OVER (PARTITION BY s.code_site ORDER BY s.period DESC) AS rn FROM stock s
    ) SELECT r.code_item, b.name FROM ranked r JOIN goods b ON b.code = r.code_item WHERE r.rn = 1 AND EXISTS (SELECT 1 FROM closed c WHERE c.code = b.code)`),
  { stock: "read r:code_item,code_site,period,qty", goods: "read r:code,name", closed: "read r:code" });
  assert.deepEqual(show("SELECT x.total FROM (SELECT SUM(amount) AS total, unit_id FROM payment GROUP BY unit_id) x"), { payment: "read r:amount,unit_id" });
});

test("a single table owns the columns without a prefix", () => {
  assert.deepEqual(show(`SELECT "Serial No", count(*) FROM "Sales_DB"."machine" WHERE deleted_at IS NULL GROUP BY "Serial No"`), { machine: "read r:Serial No,deleted_at" });
  assert.deepEqual(show("SELECT a, t.b FROM t JOIN u ON u.id = t.uid"), { t: "read r:b,uid", u: "read r:id" }); // "a" could belong to either
});

test("changes", () => {
  assert.deepEqual(show("INSERT INTO log (actor, action) VALUES (?, 'x') ON CONFLICT (actor) DO UPDATE SET action = EXCLUDED.action"), { log: "create w:action,actor" });
  assert.deepEqual(show("UPDATE unit SET sales = ?, changed = now() WHERE serial = ? AND sales <> ?"), { unit: "update r:sales,serial w:changed,sales" });
  assert.deepEqual(show("DELETE FROM unit WHERE serial = ?"), { unit: "delete r:serial" });
  assert.deepEqual(show("INSERT INTO copy (a) SELECT o.a FROM original o"), { copy: "create w:a", original: "read r:a" });
});

test("parts that are filled in while running do not hide the rest", () => {
  const found = readSql(`SELECT u.id FROM unit u ${HOLE} WHERE u.site IN (${HOLE}) ORDER BY ${HOLE}`);
  assert.equal(found.holes, true);
  assert.deepEqual([...found.tables[0].reads].sort(), ["id", "site"]);
  assert.deepEqual(readSql("SELECT u.*, d.name FROM unit u, site d WHERE d.id = u.site_id").everything, ["unit"]);
});
