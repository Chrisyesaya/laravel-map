import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Result } from "../src/analyze.ts";
import { mask } from "../src/flow.ts";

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
  const back = (numbers: number[]): unknown[] => numbers.map((n) => { const { steps, built, ...rest } = page.steps[n], whole = built ? { ...rest, built: built.map((i: number) => page.parts[i]) } : rest; return steps ? { ...whole, steps: back(steps) } : whole; });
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

test("the page does not say where the project is, unless it is asked to", () => {
  const user = basename(homedir());
  for (const [extra, says] of [[[], false], [["--links"], true]] as const) {
    run(shop, "--out", "where.html", ...extra);
    const html = readFileSync(join(temp, "where.html"), "utf8");
    assert.equal(data(html).root !== null, says);
    assert.equal(html.includes(shop.replaceAll("\\", "/")), says);
    if (!says && user.length > 4) assert.ok(!html.includes(user));
  }
});

test("keys and passwords in the code are left out", () => {
  // Made up, and put together here so that no scanner takes them for real ones.
  const key = ["sk", "live", "abcdefgh12345678"].join("_"), hash = "a1b2".repeat(10);
  for (const [code, expected] of [[`$key === '${key}'`, "$key === '•••'"], ["$request->password == 'hunter22'", "$request->password == '•••'"], ["GET https://me:pw@host.test/x?token=abc&a=1", "GET https://•••@host.test/x?token=•••&a=1"],
    ["SELECT id FROM users WHERE api_token = 'abcdef'", "SELECT id FROM users WHERE api_token = '•••'"], [`if ($x === "${hash}")`, 'if ($x === "•••")'], ["$role === 'administrator_of_everything'", "$role === 'administrator_of_everything'"], ["$status === 'paid'", "$status === 'paid'"]]) assert.equal(mask(code), expected);
});

test("nothing in the tool can reach a network or run a program", () => {
  for (const folder of ["../src", "../vscode", "../page", "../node_modules/php-parser/src"]) for (const name of readdirSync(new URL(folder, import.meta.url), { recursive: true }).map(String).filter((n) => !/^(dist|test|film|page)[\\/]/.test(n)).filter((n) => /\.(ts|js)$/.test(n))) {
    const code = readFileSync(new URL(`${folder}/${name}`, import.meta.url), "utf8");
    assert.doesNotMatch(code, /["'](node:)?(https?|http2|net|tls|dgram|dns|child_process|cluster|vm|inspector)["']|(?<!\.)\bfetch\(|XMLHttpRequest|WebSocket|(?<![.\w]|private )eval\(|new Function/, `${folder}/${name}`);
  }
});

test("changes nothing in the project", () => {
  const list = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(join(folder, e.name)) : [`${join(folder, e.name)} ${statSync(join(folder, e.name)).mtimeMs}`]));
  const before = list(shop);
  run(shop, "--json");
  assert.deepEqual(list(shop), before);
});

test("the versions of the tool, the extension and the changelog fit together", () => {
  const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8"), { version } = JSON.parse(read("package.json"));
  assert.equal(JSON.parse(read("vscode/package.json")).version, version);
  assert.ok(read("CHANGELOG.md").includes(`\n## ${version}\n`));
});
