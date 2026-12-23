import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Result } from "../src/analyze.ts";

const shop = fileURLToPath(new URL("shop", import.meta.url)), cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url)), temp = mkdtempSync(join(tmpdir(), "laravel map "));
after(() => rmSync(temp, { recursive: true, force: true }));
const run = (...given: string[]) => spawnSync(process.execPath, [cli, ...given], { encoding: "utf8", cwd: temp });
const data = (html: string) => JSON.parse(/<script type="application\/json" id="data">(.*?)<\/script>/s.exec(html)![1]);

test("writes a page that needs nothing else", () => {
  const { status, stdout } = run(shop, "--out", "my map.html", "--name", "A <b> shop");
  assert.equal(status, 0);
  assert.match(stdout, /^18 APIs, 12 tables\. /);
  const html = readFileSync(join(temp, "my map.html"), "utf8");
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /\b(src|href)="https?:|@import|\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon/);
  assert.doesNotMatch(html, /<b> shop/); // the name cannot bring in tags
  assert.equal(data(html).project, "A <b> shop");
});

test("the page holds the same steps as the JSON, each written once", () => {
  const whole: Result = JSON.parse(run(shop, "--json").stdout), page = data(readFileSync(join(temp, "my map.html"), "utf8"));
  const back = (numbers: number[]): unknown[] => numbers.map((n) => { const { steps, ...rest } = page.steps[n]; return steps ? { ...rest, steps: back(steps) } : rest; });
  assert.deepEqual(page.apis.map((a: { steps: number[] }) => back(a.steps)), whole.apis.map((a) => a.steps));
});

test("says what is wrong, without a stack trace", () => {
  for (const [given, status, says] of [[[], 2, /^Usage/], [["--bogus", shop], 2, /'--bogus'[^]*Usage/], [["nowhere"], 1, /nowhere is not a folder/], [[temp], 1, /is not a Laravel project/], [[shop, "--out", "no/such/folder/x.html"], 1, /ENOENT/]] as const) {
    const found = run(...given);
    assert.equal(found.status, status, given.join(" "));
    assert.match(found.stderr, says);
    assert.doesNotMatch(found.stderr, /\n\s+at /);
  }
  assert.equal(run("--help").status, 0);
});

test("changes nothing in the project", () => {
  const list = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(join(folder, e.name)) : [`${join(folder, e.name)} ${statSync(join(folder, e.name)).mtimeMs}`]));
  const before = list(shop);
  run(shop, "--json");
  assert.deepEqual(list(shop), before);
});
