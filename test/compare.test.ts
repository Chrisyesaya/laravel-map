// What a change does to the tables behind each API.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { compare, markdown, RULES } from "../src/compare.ts";

const shop = fileURLToPath(new URL("shop", import.meta.url)), cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const made: string[] = [];
after(() => made.forEach((f) => rmSync(f, { recursive: true, force: true })));

/** The shop with other code. */
function changed(files: Record<string, string | ((old: string) => string)>): string {
  const folder = mkdtempSync(join(tmpdir(), "laravel-map-against-"));
  made.push(folder);
  cpSync(shop, folder, { recursive: true });
  for (const [path, code] of Object.entries(files)) writeFileSync(join(folder, path), typeof code === "string" ? code : code(readFileSync(join(folder, path), "utf8").replaceAll("\r\n", "\n")));
  return folder;
}
const migration = (code: string) => `<?php
use Illuminate\\Support\\Facades\\Schema;
return new class extends Illuminate\\Database\\Migrations\\Migration { public function up(): void { ${code} } };`;
const LATER = "database/migrations/2030_01_01_000000_change.php", LOGIN = "app/Http/Controllers/AuthController.php";

test("the same project has no differences", () => {
  const c = compare(shop, changed({}));
  assert.deepEqual([c.added, c.removed, c.changes, c.touched, c.gone, c.altered, c.doubts], [[], [], [], [], [], [], []]);
  assert.match(markdown(c), /no table is used in another way/);
  assert.ok(Object.values(RULES).every((r) => !r.broken(c)));
});

test("a column that is dropped while an API still names it is a conflict", () => {
  const c = compare(shop, changed({ [LATER]: migration("Schema::table('products', function ($t) { $t->dropColumn('stock'); });") }));
  assert.equal(c.gone.length, 1);
  assert.deepEqual([c.gone[0].table, c.gone[0].column], ["products", "stock"]);
  assert.deepEqual(c.gone[0].named, ["GET /api/products", "GET /api/products/{product}", "POST /api/orders", "DELETE /api/orders/{order}"]);
  assert.deepEqual(c.changes, [], "it is not said as well that the code no longer reads it");
  assert.ok(RULES.conflict.broken(c));
});

test("a table that is renamed while an API still uses the old name is a conflict", () => {
  const c = compare(shop, changed({ [LATER]: migration("Schema::rename('coupons', 'vouchers');") }));
  assert.deepEqual(c.gone.map((g) => [g.table, g.column, g.named]), [["coupons", null, ["POST /api/orders"]]]);
});

test("a column that is dropped together with its code is no conflict", () => {
  const code = (more: string) => (old: string) => old.replace("$data = $request->validate([", `${more} $data = $request->validate([`);
  const add = "Schema::table('users', function ($t) { $t->string('extra'); });";
  const before = changed({ [LATER]: migration(add), [LOGIN]: code("\\App\\Models\\User::where('extra', 1)->count();") });
  const now = changed({ [LATER]: migration(`${add} Schema::table('users', function ($t) { $t->dropColumn('extra'); });`) });
  const c = compare(before, now);
  assert.deepEqual(c.gone.map((g) => [g.table, g.column, g.named]), [["users", "extra", []]]);
  assert.ok(!RULES.conflict.broken(c));
  assert.deepEqual(c.touched, ["POST /api/login"]);
});

test("new and lost use of tables, new APIs, and columns with another type", () => {
  const now = changed({ [LOGIN]: (old) => old.replace("$data = $request->validate([", "\\App\\Models\\Order::where('user_id', 1)->update(['total' => 0]); \\App\\Models\\Product::where('id', 1)->delete(); $data = $request->validate(["),
    "routes/api.php": (old) => `${old}\nRoute::get('new', [App\\Http\\Controllers\\AuthController::class, 'login']);`, [LATER]: migration("Schema::table('orders', function ($t) { $t->text('status')->nullable(); });") });
  const c = compare(shop, now), login = c.changes.filter((x) => x.apis.includes("POST /api/login"));
  assert.ok(login.some((x) => x.kind === "write" && x.does === "now writes" && x.names.join() === "orders.total"));
  assert.ok(login.some((x) => x.kind === "delete" && x.names.join() === "products"));
  assert.equal(c.added.length, 1);
  assert.deepEqual(c.altered.map((a) => [a.table, a.column, a.from, a.to]), [["orders", "status", "string", "text, may be empty"]]);
  assert.ok(RULES.write.broken(c) && !RULES.conflict.broken(c));
  const back = compare(now, shop);
  assert.ok(back.changes.every((x) => x.kind === "less"));
  assert.equal(back.removed.length, 1);
});

test("an API that became less certain", () => {
  const c = compare(shop, changed({ [LOGIN]: (old) => old.replace("$data = $request->validate([", "app($request->name)->firstOrFail(); $data = $request->validate([") }));
  assert.deepEqual(c.doubts.map((d) => [d.api, d.unsure > d.was]), [["POST /api/login", true]]);
  assert.ok(RULES.uncertain.broken(c));
});

test("names from the code cannot break out of the report", () => {
  const c = compare(shop, shop);
  c.changes.push({ kind: "write", does: "now writes", names: ["a`<img src=x>\n@someone|b"], apis: ["GET /`x`"] });
  assert.match(markdown(c), /- `GET \/x` now writes `a<img src=x>@someoneb`/);
});

test("the command line: text, JSON, a file, and how it ends", () => {
  const now = changed({ [LATER]: migration("Schema::dropIfExists('coupons');") }), run = (...more: string[]) => spawnSync(process.execPath, [cli, now, "--against", shop, ...more], { encoding: "utf8" });
  assert.equal(run().status, 0);
  assert.match(run().stdout, /1 conflict/);
  assert.equal(JSON.parse(run("--json").stdout).gone[0].table, "coupons");
  const failed = run("--fail-on", "conflict", "--out", join(now, "report.md"));
  assert.equal(failed.status, 3);
  assert.equal(failed.stdout, "");
  assert.match(readFileSync(join(now, "report.md"), "utf8"), /coupons/);
  assert.equal(run("--fail-on", "nothing").status, 2);
  assert.equal(spawnSync(process.execPath, [cli, now, "--fail-on", "conflict"]).status, 2);
  assert.equal(spawnSync(process.execPath, [cli, now, "--against", join(now, "none")]).status, 1);
});
