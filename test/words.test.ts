// The map in Indonesian: nothing that the analyser or the page says may be left in English.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { many, say, speak } from "../page/words.js";
import { analyze } from "../src/analyze.ts";
import type { Step } from "../src/flow.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
after(() => speak("en"));

/** The sentences that are the same in Indonesian. */
const left = (sentences: string[]): string[] => { speak("id"); return sentences.filter((s) => say(s) === s); };

test("English is as it was, also for a language that is not known", () => {
  for (const name of ["en", "fr", null, undefined]) {
    speak(name);
    assert.equal(say("Find a post, or answer 404"), "Find a post, or answer 404");
    assert.equal(many(1, "table"), "1 table");
    assert.equal(many(2, "table"), "2 tables");
  }
});

test("every kind of sentence of a project", () => {
  const { apis, problems } = analyze(fileURLToPath(new URL("shop", import.meta.url)), "shop");
  const texts = new Set<string>(problems.map((p) => p.text)), code = new Set(["if", "validate", "external", "event"]);
  const walk = (steps: Step[] = []): void => steps.forEach((s) => { if (!code.has(s.kind) && !(s.kind === "auth" && !s.text.startsWith("May ")) && !(s.kind === "call" && !s.text.includes(" "))) texts.add(s.text); walk(s.steps); });
  apis.forEach((a) => walk(a.steps));
  assert.ok(texts.size > 60);
  assert.deepEqual(left([...texts]), []);
});

test("every sentence that the page and the extension have themselves", () => {
  const found = new Set<string>();
  for (const file of ["../page/app.js", "../page/erd.js", "../vscode/extension.ts"]) for (const [, inside] of read(file).matchAll(/\bsay\(((?:[^()`]|\([^()]*\))*)\)/g)) for (const [, text] of inside.matchAll(/"([^"]*)"/g)) if (/[a-z]/i.test(text) && !["diagram", "apis", "write"].includes(text)) found.add(text);
  const app = read("../page/app.js");
  for (const table of ["NAMES", "MEANING"]) for (const [, text] of (app.match(new RegExp(`const ${table} = \\{([^}]*)\\}`))?.[1] ?? "").matchAll(/: "([^"]*)"/g)) found.add(text);
  assert.ok(found.size > 60, `${found.size}`);
  assert.deepEqual(left([...found]).filter((s) => !["Job", "Event", "Observer"].includes(s)), []);
});

test("names stay, and what is said about them is translated", () => {
  speak("id");
  for (const [english, indonesian] of [
    ["Find a post, or answer 404", "Cari post, atau jawab 404"],
    ["List posts by a column chosen in $sort and lock the rows", "Ambil daftar posts dan kunci barisnya, menurut kolom yang dipilih di $sort"],
    ["Add the roles of the user", "Tambah roles milik user"],
    ["Mark the company as deleted", "Tandai company sebagai terhapus"],
    ["users has no column nick according to the migrations, but of profiles, members and 3 more", "users tidak punya kolom nick menurut migration, tapi ada di profiles, members dan 3 lainnya"],
    ["The column is chosen while running; at most id, name", "Kolomnya dipilih saat berjalan; paling banyak id, name"],
    ["$price$1 is not a column of orders, a relation or an accessor", "$price$1 bukan kolom orders, bukan relasi, dan bukan accessor"],
    ["The view v_posts reads posts", "View v_posts membaca posts"],
    ["The trigger t uses logs", "Trigger t memakai logs"],
    ["The procedure p runs here, and not all of its SQL can be read", "Procedure p berjalan di sini, dan tidak semua SQL-nya bisa dibaca"],
    ["The procedure sp_x runs in the database, and its code is not in the migrations", "Procedure sp_x berjalan di database, dan kodenya tidak ada di migration"],
    ["Run sp_x in the database", "Jalankan sp_x di database"],
    ["A column of posts is chosen while running: $request->sort", "Sebuah kolom posts dipilih saat berjalan: $request->sort"],
    ["1 place is not certain", "1 bagian belum pasti"],
  ]) assert.equal(say(english), indonesian);
  assert.equal(say("SomethingNew() of a later version"), "SomethingNew() of a later version");
});
