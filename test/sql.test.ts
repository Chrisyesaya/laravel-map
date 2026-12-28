import assert from "node:assert/strict";
import { test } from "node:test";
import { HOLE, readDdl, readSql } from "../src/sql.ts";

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

test("changes that name their table by its short name", () => {
  assert.deepEqual(show("UPDATE p SET p.title = 'x' FROM posts p INNER JOIN comments c ON c.post_id = p.id"), { posts: "update r:id w:title", comments: "read r:post_id" });
  assert.deepEqual(show("DELETE c FROM comments AS c JOIN posts p ON p.id = c.post_id WHERE p.status = 0"), { comments: "delete r:post_id", posts: "read r:id,status" });
  assert.deepEqual(show("UPDATE posts p JOIN comments c ON c.post_id = p.id SET p.title = c.body"), { posts: "update r:id w:title", comments: "read r:body,post_id" });
  assert.deepEqual(show("UPDATE posts, comments SET posts.title = 1 WHERE posts.id = comments.post_id"), { posts: "update r:id w:title", comments: "read r:post_id" });
});

test("MERGE, REPLACE, TRUNCATE, INSERT ... SELECT and SELECT ... INTO", () => {
  assert.deepEqual(show("MERGE INTO posts AS t USING comments AS s ON t.id = s.post_id WHEN MATCHED THEN UPDATE SET t.title = s.body WHEN NOT MATCHED THEN INSERT (title, status) VALUES (s.body, 1);"), { posts: "update r:id w:status,title", comments: "read r:body,post_id" });
  assert.deepEqual(show("REPLACE INTO t (a) VALUES (1)"), { t: "create w:a" });
  assert.deepEqual(show("TRUNCATE TABLE dbo.logs"), { logs: "delete" });
  assert.deepEqual(show("INSERT INTO logs (message) SELECT title FROM posts WHERE views > 1"), { logs: "create w:message", posts: "read r:title,views" });
  assert.deepEqual(show("SELECT p.id INTO copy FROM posts p"), { copy: "create", posts: "read r:id" });
  assert.deepEqual(show("SELECT p.id INTO #tmp FROM posts p; SELECT x FROM #tmp"), { posts: "read r:id" }); // a temporary table is not one of the database
});

test("names that are not tables or columns", () => {
  assert.deepEqual(show("WITH RECURSIVE tree(id, parent) AS (SELECT id, parent_id FROM cat UNION ALL SELECT c.id, c.parent_id FROM cat c JOIN tree t ON t.id = c.parent_id) SELECT id FROM tree"), { cat: "read r:id,parent_id" });
  assert.deepEqual(show("SELECT SUM(views) total, user_id FROM posts GROUP BY user_id HAVING SUM(views) > 1 ORDER BY total"), { posts: "read r:user_id,views" });
  assert.deepEqual(show("SELECT u.name FROM users u, LATERAL jsonb_each(u.data) e WHERE e.value = 1"), { users: "read r:data,name" });
  assert.deepEqual(show("SELECT p.id FROM posts p FORCE INDEX (idx) WHERE p.title LIKE '%from x%' -- from y\n AND 1 = 1 /* from z */"), { posts: "read r:id,title" });
  assert.deepEqual(show("SELECT id FROM posts WHERE user_id IS NOT DISTINCT FROM editor_id AND a IS DISTINCT FROM b"), { posts: "read r:a,b,editor_id,id,user_id" });
  assert.deepEqual(show("SELECT TOP 5 body FROM comments"), { comments: "read r:body" });
});

test("words of the language that are also columns", () => {
  assert.deepEqual(show("SELECT date, year FROM events WHERE key = 1 AND DATEADD(day, 1, started) > MAX(date) AND x::date = CAST(y AS date)"), { events: "read r:date,key,started,x,y,year" });
  assert.deepEqual(show("SELECT EXTRACT(YEAR FROM created_at) FROM posts"), { posts: "read r:created_at" });
});

test("tables from SQL, as in migrations and schema dumps", () => {
  const [a, cache, , change, gone] = readDdl(`CREATE TABLE IF NOT EXISTS \`a\` (\`id\` bigint unsigned NOT NULL AUTO_INCREMENT, \`key\` varchar(255), b_id int REFERENCES b(id), PRIMARY KEY (\`id\`), KEY \`x\` (\`key\`)) ENGINE=InnoDB;
    CREATE TABLE public.cache (key character varying(255) NOT NULL, value text NOT NULL); ALTER TABLE ONLY public.cache ADD CONSTRAINT p PRIMARY KEY (key);
    ALTER TABLE a DROP COLUMN b_id, ADD c int, RENAME COLUMN c TO d; DROP TABLE IF EXISTS z; CREATE UNIQUE INDEX i ON a (b)`);
  assert.deepEqual([a.table, a.create, a.add.map((c) => [c.name, c.nullable, c.references?.table])], ["a", true, [["id", false, undefined], ["key", true, undefined], ["b_id", true, "b"]]]);
  assert.deepEqual([cache.table, cache.add.map((c) => c.name)], ["cache", ["key", "value"]]);
  assert.deepEqual([change.remove, change.add.map((c) => c.name), change.rename], [["b_id"], ["c"], [["c", "d"]]]);
  assert.deepEqual([gone.table, gone.drop], ["z", true]);
});
