// Lines of the diagram: a foreign key and a join of the same columns are one line, and joins do not spread the tables out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { arrange, joinsOf, WIDTH } from "../page/layout.js";

const key = (column: string, table: string, joined = false) => ({ columns: [column], table, ref_columns: ["id"], optional: false, one_to_one: false, joined });
const table = (name: string, columns: string[], ...foreign_keys: ReturnType<typeof key>[]) => ({ name, columns: ["id", ...columns].map((c) => ({ name: c })), foreign_keys });
const say = (all: ReturnType<typeof joinsOf>) => all.map(({ from, fk }) => `${from}.${fk.columns[0]}=${fk.table}.${fk.ref_columns[0]}`);

test("a join gets a line of its own only where no foreign key has one", () => {
  const tables = [table("users", ["email"]), table("orders", ["user_id", "email", "shop_id"], key("user_id", "users")), table("shops", [])];
  const inner = { joins: [["shops", "id", "orders", "shop_id"]] };
  const steps = [{ joins: [["users", "id", "orders", "user_id"], ["orders", "user_id", "users", "id"], ["orders", "email", "users", "email"]] }, { joins: [["users", "email", "orders", "email"]], steps: [inner] }, inner];
  assert.deepEqual(say(joinsOf(steps, tables)), ["orders.email=users.email", "orders.shop_id=shops.id"]); // each once, however it is written
  assert.deepEqual(joinsOf([{ joins: [["orders", "gone", "users", "id"], ["missing", "id", "users", "id"]] }], tables), []);
});

test("130 tables take the same room with and without joins between them", () => {
  const plain = Array.from({ length: 130 }, (_, i) => table(`t${i}`, ["a", "b"], ...(i > 9 ? [key("a", `t${i % 10}`)] : [])));
  const joined = plain.map((t, i) => (i % 3 ? t : { ...t, foreign_keys: [...t.foreign_keys, key("b", `t${(i * 7 + 20) % 130}`, true)] }));
  const wide = (tables: typeof plain) => { const all = [...arrange(tables, (t) => t.columns).positions.values()]; assert.equal(all.length, 130); return Math.max(...all.map((p) => p.x)); };
  assert.equal(wide(joined), wide(plain));
});

test("without foreign keys, tables stand next to those that they are joined to", () => {
  const tables = [table("a", []), table("b", ["x"], key("x", "a", true)), table("c", ["x"], key("x", "a", true)), table("d", ["x"], key("x", "c", true)), table("alone", [])];
  const { positions } = arrange(tables, (t) => t.columns), column = (name: string) => Math.round(positions.get(name)!.x / WIDTH);
  assert.equal(new Set([...positions.values()].map((p) => `${p.x} ${p.y}`)).size, 5);
  assert.ok(column("a") < column("b") && column("b") === column("c") && column("c") < column("d"), "each join leads to the next column");
});
