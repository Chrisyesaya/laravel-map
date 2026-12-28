// What each API of the example project does was worked out by reading its code, not by copying output.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { analyze } from "../src/analyze.ts";
import type { Step } from "../src/flow.ts";

const result = analyze(fileURLToPath(new URL("shop", import.meta.url)), "shop");
const api = (id: string) => { const found = result.apis.find((a) => a.id === id); assert.ok(found, id); return found; };
const flat = (steps: Step[]): Step[] => steps.flatMap((s) => [s, ...flat(s.steps ?? [])]);
const writes = (id: string) => Object.fromEntries(api(id).tables.filter((t) => t.write.length).map((t) => [t.name, t.write.join(" ")]));
const reads = (id: string) => Object.fromEntries(api(id).tables.filter((t) => t.read.length && !t.middleware).map((t) => [t.name, t.read.join(" ")]));
const sent = (id: string) => Object.fromEntries(api(id).tables.filter((t) => t.sent.length).map((t) => [t.name, t.sent.join(" ")]));
const columns = (name: string) => result.tables.find((t) => t.name === name)!.columns;

test("migrations: later files change earlier tables", () => {
  assert.deepEqual(columns("orders").map((c) => c.name), ["id", "user_id", "status", "total", "created_at", "updated_at", "coupon_id", "paid_at"]);
  assert.deepEqual(columns("order_items").find((c) => c.name === "order_id")!.references, { table: "orders", column: "id", onDelete: "cascade" });
  assert.deepEqual(columns("activity").map((c) => c.name), ["id", "subject_type", "subject_id", "action", "created_at"]);
});

test("every route is found with its full address and handler", () => {
  assert.deepEqual(result.apis.map((a) => `${a.id} ${a.handler}`), [
    "POST /api/login AuthController@login", "GET /api/products ProductController@index", "POST /api/products ProductController@store",
    "GET /api/products/{product} ProductController@show", "PUT /api/products/{product} ProductController@update",
    "GET /api/orders OrderController@index", "POST /api/orders OrderController@store", "GET /api/orders/{order} OrderController@show",
    "PATCH /api/orders/{order}/pay OrderController@pay", "DELETE /api/orders/{order} OrderController@destroy",
    "DELETE /api/products/{product:slug} ProductController@destroy", "GET /api/summary SalesSummary@__invoke",
    "GET /api/reports/top ReportController@top", "GET /api/reports/{table} ReportController@any", "GET /api/health closure",
    "GET /api/legacy LegacyController@index", "PATCH /api/legacy/{id} LegacyController@update", "GET /api/legacy/totals LegacyController@totals",
  ]);
});

test("placing an order: service, transaction, job, event and listener", () => {
  const id = "POST /api/orders";
  assert.deepEqual(writes(id), { products: "stock", coupons: "used", orders: "coupon_id status total user_id", order_items: "order_id price product_id quantity", users: "points" });
  const steps = flat(api(id).steps), order = (kind: string, table: string) => steps.findIndex((s) => s.kind === kind && s.table === table);
  assert.ok(order("update", "products") < order("create", "orders"), "stock is lowered before the order is added");
  assert.ok(order("create", "orders") < order("create", "order_items"));
  const inside = steps.find((s) => s.kind === "transaction")!;
  assert.ok(flat(inside.steps!).some((s) => s.table === "order_items"));
  assert.ok(!flat(inside.steps!).some((s) => s.kind === "job"), "the job starts after the transaction");
  assert.ok(steps.some((s) => s.kind === "stop" && s.text === "Throw OutOfStock"));
  assert.match(reads(id).users, /\bemail\b/); // the queued job needs it
});

test("paying: a check that answers early, then changes in two tables", () => {
  const id = "PATCH /api/orders/{order}/pay";
  assert.deepEqual(writes(id), { orders: "paid_at status", users: "points" });
  const [, , check] = api(id).steps;
  assert.deepEqual([check.kind, check.text, check.steps![0].text], ["if", "$order->status !== 'pending'", "Answer 409"]);
  assert.ok(sent(id).orders.includes("total"));
});

test("hidden work: observers, soft deletes, validation queries, cascades", () => {
  assert.deepEqual(writes("DELETE /api/products/{product:slug}"), { products: "deleted_at", activity: "action subject_id subject_type" });
  assert.deepEqual(reads("DELETE /api/products/{product:slug}").products, "deleted_at id slug");
  assert.deepEqual(writes("POST /api/products"), { products: "category_id name price slug", product_tag: "product_id tag_id", activity: "action subject_id subject_type" });
  assert.match(reads("POST /api/products").categories, /\bid\b/); // exists:categories,id
  const cancel = api("DELETE /api/orders/{order}").tables.find((t) => t.name === "order_items")!;
  assert.ok(cancel.actions.includes("delete"), "cascadeOnDelete");
});

test("queries: scopes, conditions in closures, relations and joins", () => {
  assert.equal(reads("GET /api/products").products, "category_id created_at deleted_at id name price slug stock");
  assert.deepEqual(reads("GET /api/summary"), { orders: "created_at status total user_id", users: "email" });
  assert.deepEqual(reads("GET /api/reports/top"), { order_items: "product_id quantity", products: "id name" });
  assert.deepEqual(writes("PUT /api/products/{product}"), { products: "name price" });
});

test("answers: a resource sends only what it names, a model everything that is not hidden", () => {
  assert.deepEqual(sent("GET /api/products"), { products: "id name price stock", categories: "name", tags: "id label" });
  assert.equal(sent("GET /api/orders").orders, "coupon_id created_at id paid_at status total updated_at user_id");
  assert.deepEqual(sent("GET /api/orders/{order}").users, "id name");
  assert.ok(!Object.values(result.apis).some((a) => a.tables.some((t) => t.sent.includes("password"))));
});

test("what cannot be known is said, and only there", () => {
  assert.deepEqual(result.apis.filter((a) => a.unsure).map((a) => a.id), ["GET /api/reports/{table}", "PATCH /api/legacy/{id}"]);
  assert.deepEqual(api("GET /api/reports/{table}").tables, []);
  assert.deepEqual(result.problems, []);
});

test("columns that are chosen while running are announced, next to those that are known", () => {
  const id = "PATCH /api/legacy/{id}";
  assert.deepEqual(writes(id), { old_unit: "changed_at" });
  assert.ok(flat(api(id).steps).some((s) => s.kind === "unsure" && /More columns/.test(s.text)));
});

test("plain SQL on a named connection, with constants, helpers and tables without a migration", () => {
  const id = "GET /api/legacy";
  assert.deepEqual(reads(id), { old_unit: "Serial No active site_id", old_site: "id name" });
  assert.deepEqual(sent(id), { old_unit: "Serial No", old_site: "name" });
  const table = result.tables.find((t) => t.name === "old_unit")!;
  assert.deepEqual([table.inferred, table.place], [true, "legacy · erp.dbo"]);
  assert.deepEqual(table.columns.find((c) => c.name === "site_id")!.references, { table: "old_site", column: "id", onDelete: null });
});

test("names that a query gives to its results are not taken for columns", () => {
  const id = "GET /api/legacy/totals", sorted = (all: Record<string, string>) => Object.fromEntries(Object.entries(all).map(([t, c]) => [t, c.split(" ").sort().join(" ")]));
  assert.deepEqual(sorted(reads(id)), { old_unit: "brand site_id sold_at", old_site: "id name" });
  assert.deepEqual(sorted(sent(id)), { old_unit: "brand sold_at", old_site: "name" });
});

test("middleware of the project is followed, apart from what the API does", () => {
  const session = api("GET /api/legacy").tables.find((t) => t.name === "sessions")!;
  assert.deepEqual([session.middleware, session.read.join(" ")], [true, "token"]);
});

test("every step leads to a line of the project", () => {
  for (const one of result.apis) for (const step of flat(one.steps)) assert.ok(step.line > 0 && step.file.endsWith(".php"), `${one.id}: ${step.text}`);
});

test("remembering what a helper did changes nothing in the result", () => {
  const root = new URL("./shop", import.meta.url);
  assert.deepEqual(analyze(fileURLToPath(root), "shop"), analyze(fileURLToPath(root), "shop", false));
});
