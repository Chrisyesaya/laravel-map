// The points that a person would check by hand on the map, checked for every API of the clinic against what Laravel
// really did: each SQL statement and each answer in clinic/laravel.txt. The SQL is taken apart here in its own, simple
// way, because the reader of the tool cannot be what judges the tool.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { joinsOf } from "../page/layout.js";
import { analyze, type Api } from "../src/analyze.ts";
import type { Step } from "../src/flow.ts";

const at = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const map = analyze(at("clinic"), "clinic"), columns = new Map(map.tables.map((t) => [t.name, new Set(t.columns.map((c) => c.name))]));
const flat = (steps: Step[]): Step[] => steps.flatMap((s) => [s, ...flat(s.steps ?? [])]);

interface Request { title: string; api: Api; sql: string[]; answer: string }
const requests: Request[] = readFileSync(at("clinic/laravel.txt"), "utf8").replaceAll("\r", "").split(/^## /m).slice(1).map((block) => {
  const [title, ...lines] = block.trimEnd().split("\n"), [, method, path] = /^(\w+) ([^? ]+)/.exec(title)!;
  // The address without a parameter comes first, as in Laravel: /pets/search before /pets/{pet}
  const fits = map.apis.filter((a) => { const [verb, address] = a.id.split(" "); return verb === method && new RegExp(`^${address.replace(/\{\w+\}/g, "[^/]+")}$`).test(path); }).sort((a, b) => a.id.split("{").length - b.id.split("{").length);
  assert.ok(fits.length, `${title} is on the map`);
  return { title, api: fits[0], sql: lines.filter((l) => /^ {2,}(?!->)\S/.test(l)).reduce<string[]>((all, l) => (/^ {2}\S/.test(l) ? [...all, l.trim()] : [...all.slice(0, -1), `${all.at(-1)} ${l.trim()}`]), []), answer: lines.find((l) => l.startsWith("  -> "))?.slice(5) ?? "" };
});

/** The tables of a statement, by the name that it gives to each. */
function tablesIn(sql: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, , name, as] of sql.matchAll(/\b(from|join|into|update)\s+"?(\w+)"?(?:\s+(?:as\s+)?"?(?!(?:where|set|on|inner|left|order|group|limit|join|cross|union|values|having|select)\b)(\w+)"?)?/gi)) if (columns.has(name)) { found.set(name, name); if (as) found.set(as, name); }
  return found;
}
const has = (api: Api, table: string, mode: "read" | "write" | "sent", column: string) => api.tables.some((t) => t.name === table && t[mode].includes(column));
/** Every complaint at once, so that a failure shows all of what is wrong. */
const none = (complaints: string[]) => assert.deepEqual([...new Set(complaints)], []);

test("the record covers every API of the project", () => {
  const seen = new Set(requests.map((r) => r.api.id));
  none(map.apis.map((a) => a.id).filter((id) => !seen.has(id)));
  assert.ok(requests.flatMap((r) => r.sql).length > 100);
});

test("1. every table that Laravel used is there", () => none(requests.flatMap(({ title, api, sql }) => sql.flatMap((q) => [...new Set(tablesIn(q).values())].filter((t) => !api.tables.some((x) => x.name === t)).map((t) => `${title}: ${t}`)))));

test("2. no table is there that Laravel did not use", () => {
  const used = new Map<string, Set<string>>();
  for (const { api, sql } of requests) for (const q of sql) for (const t of tablesIn(q).values()) used.set(api.id, (used.get(api.id) ?? new Set()).add(t));
  // What the database does by itself is not among the statements of Laravel: it deletes or empties rows that point to a deleted one.
  const itself = (api: Api, table: string) => flat(api.steps).some((s) => s.table === table && /^The database /.test(s.text));
  none(map.apis.flatMap((a) => a.tables.filter((t) => !used.get(a.id)?.has(t.name) && !itself(a, t.name)).map((t) => `${a.id}: ${t.name}`)));
});

test("3. columns behind WHERE, ON, ORDER BY and GROUP BY are read", () => {
  const complaints: string[] = [];
  for (const { title, api, sql } of requests) for (const q of sql) {
    const tables = tablesIn(q), all = [...new Set(tables.values())];
    for (const [, as, column] of q.replace(/^.*? from /i, " from ").matchAll(/"?\b(\w+)"?\."?(\w+)"?/g)) { // "pets"."owner_id"
      const table = tables.get(as);
      if (table && columns.get(table)!.has(column) && !has(api, table, "read", column) && !has(api, table, "sent", column)) complaints.push(`${title}: ${table}.${column}`);
    }
    if (all.length === 1) for (const [, column] of q.replace(/^.*?\bwhere\b/i, "where").matchAll(/(?:where|and|or|by)\s+\(?"(\w+)"(?!\.)/gi)) if (/\bwhere\b/i.test(q) && columns.get(all[0])!.has(column) && !has(api, all[0], "read", column)) complaints.push(`${title}: ${all[0]}.${column}`);
  }
  none(complaints);
});

test("4. columns that are saved are written", () => {
  const complaints: string[] = [];
  let count = 0;
  for (const { title, api, sql } of requests) for (const q of sql) {
    const [, table] = /^(?:insert(?: or ignore)? into|update) "(\w+)"/i.exec(q) ?? [];
    if (!table) continue;
    const set = /^insert/i.test(q) ? /\(([^)]*)\)/.exec(q)![1] : / set (.*?)(?: where |$)/i.exec(q)![1];
    for (const [, column] of /^insert/i.test(q) ? set.matchAll(/"(\w+)"/g) : set.matchAll(/"(\w+)" = /g)) {
      if (["created_at", "updated_at"].includes(column)) continue; // Eloquent does that everywhere, and the README says that it is left out
      count++;
      // $request->pets can hold any column that may be filled: then the map says so, with their names
      const said = flat(api.steps).some((s) => s.kind === "unsure" && new RegExp(`chosen while running; at most .*\\b${column}\\b`).test(s.text));
      if (!has(api, table, "write", column) && !said) complaints.push(`${title}: ${table}.${column}`);
    }
  }
  assert.ok(count > 40, `${count}`);
  none(complaints);
});

test("5. columns in the answer are marked", () => {
  const complaints: string[] = [];
  let count = 0;
  for (const { title, api, answer } of requests) for (const [, name] of answer.matchAll(/"(\w+)":/g)) {
    const from = api.tables.filter((t) => columns.get(t.name)?.has(name));
    if (!from.length) continue; // a name of the code itself, such as "data"
    count++;
    if (!from.some((t) => t.sent.includes(name))) complaints.push(`${title}: ${name}`);
  }
  assert.ok(count > 120, `${count}`);
  none(complaints);
});

test("6. statements that do not run every time say when", () => {
  // Two different requests to one API with different SQL (the same one twice only differs by the rows that are there): the difference stands under a condition, in the steps or in the query.
  const complaints: string[] = [];
  let count = 0;
  for (const api of map.apis) {
    const runs = requests.filter((r) => r.api === api);
    if (new Set(runs.map((r) => r.title)).size < 2 || new Set(runs.map((r) => r.sql.join("\n"))).size < 2) continue;
    count++;
    if (!flat(api.steps).some((s) => s.kind === "if" || s.sqlParts || s.built?.some((b) => b.when))) complaints.push(api.id);
  }
  assert.ok(count >= 4, `${count}`);
  none(complaints);
});

test("7. joins without a foreign key are lines of their own, and the others are not", () => {
  const keys = new Set(map.tables.flatMap((t) => t.columns.filter((c) => c.references).map((c) => `${t.name}.${c.name}=${c.references!.table}.${c.references!.column}`)));
  const drawn = map.tables.map((t) => ({ name: t.name, columns: t.columns.map((c) => ({ name: c.name })), foreign_keys: t.columns.filter((c) => c.references).map((c) => ({ columns: [c.name], table: c.references!.table, ref_columns: [c.references!.column], optional: false, one_to_one: false })) }));
  let count = 0;
  for (const { title, api, sql } of requests) for (const q of sql) for (const [, a, b, c, d] of q.matchAll(/\bon "?(\w+)"?\."?(\w+)"? = "?(\w+)"?\."?(\w+)"?/gi)) {
    const tables = tablesIn(q), [x, y] = [tables.get(a), tables.get(c)];
    if (!x || !y) continue;
    const both = [`${x}.${b}=${y}.${d}`, `${y}.${d}=${x}.${b}`], known = both.some((k) => keys.has(k)), lines = joinsOf(api.steps, drawn as never).map(({ from, fk }) => `${from}.${fk.columns[0]}=${fk.table}.${fk.ref_columns[0]}`);
    assert.equal(both.some((k) => lines.includes(k)), !known, `${title}: ${both[0]} ${known ? "has a foreign key" : "has none"}`);
    count++;
  }
  assert.ok(count >= 6, `${count}`);
});

test("8. queries in services, repositories and models are followed", () => {
  const files = new Set(map.apis.flatMap((a) => flat(a.steps).filter((s) => s.table).map((s) => s.file.split("/").slice(0, 2).join("/"))));
  for (const place of ["app/Services", "app/Repositories", "app/Models"]) assert.ok(files.has(place), `${place}, and not only ${[...files].join(", ")}`);
});

test("9. SQL that is written out is shown whole", () => {
  const steps = map.apis.flatMap((a) => flat(a.steps)).filter((s) => s.sql && s.table);
  assert.ok(steps.length >= 2, `${steps.length}`);
  for (const s of steps) for (const t of [s.table!, ...(s.also ?? []).map((o) => o.table)]) assert.match(s.sql!, new RegExp(`\\b${t}\\b`), `${s.file}:${s.line}`);
});

test("10. nothing that was left out goes without a mark", () => {
  // Points 1 to 5 leave nothing out in the clinic, so an API without a mark has all of it, and none could fail to be read.
  assert.deepEqual(map.problems, []);
  none(map.apis.filter((a) => a.state === "failed" || a.state === "cut" || a.state === "missing").map((a) => `${a.id}: ${a.state}`));
  for (const a of map.apis) assert.equal(a.state === "uncertain", flat(a.steps).some((s) => s.kind === "unsure"), a.id);
});
