// What a change does to the tables behind each API: two folders of the same project, before and after.
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { analyze } from "./analyze.ts";
import type { Api, Gone, Result } from "./analyze.ts";
import { Project } from "./project.ts";
import { readSchema } from "./schema.ts";
import type { Step } from "./flow.ts";

export interface Change { /** "now writes" */ does: string; /** "orders.status" */ names: string[]; kind: "read" | "write" | "delete" | "less"; apis: string[] }
export interface Comparison {
  project: string;
  added: string[]; removed: string[];
  changes: Change[];
  /** APIs whose steps are in a file that differs, whether or not their tables do. */ touched: string[];
  gone: Gone[];
  /** Columns with another type, or that may be empty now or no longer. */ altered: { table: string; column: string; from: string; to: string; apis: string[] }[];
  /** APIs that became less certain. */ doubts: { api: string; state: Api["state"]; unsure: number; was: number }[];
  /** All APIs that have a part that is not certain, whether changed or not. */ uncertain: number; total: number;
}

export function compare(before: string, after: string, progress?: (done: number, all: number) => void): Comparison {
  const tables = [...readSchema(new Project(before)).tables.values()];
  const old = analyze(before, basename(before), true, progress), now = analyze(after, basename(after), true, progress, tables);
  return difference(old, now, differing(before, after, now));
}

/** The files with steps of an API that are not the same in both folders. */
function differing(before: string, after: string, now: Result): Set<string> {
  const read = (folder: string, file: string) => (existsSync(join(folder, file)) ? readFileSync(join(folder, file), "utf8").replaceAll("\r\n", "\n") : null);
  return new Set([...new Set(now.apis.flatMap((a) => [...filesOf(a)]))].filter((f) => read(before, f) !== read(after, f)));
}
function filesOf(api: Api): Set<string> {
  const files = new Set(api.target ? [api.target.file] : []), seen = new Set<Step>();
  const visit = (steps: Step[]): void => { for (const s of steps) if (!seen.has(s)) { seen.add(s); files.add(s.file); visit(s.steps ?? []); } };
  visit(api.steps);
  return files;
}

export function difference(old: Result, now: Result, files = new Set<string>()): Comparison {
  const was = new Map(old.apis.map((a) => [a.id, a])), is = new Map(now.apis.map((a) => [a.id, a])), changes = new Map<string, Change>();
  const gone = new Set((now.gone ?? []).map((g) => `${g.table}.${g.column ?? ""}`)); // these are listed apart, since the code may still name them
  const note = (kind: Change["kind"], does: string, names: string[], api: string) => { const key = `${does} ${names.join()}`, one = changes.get(key) ?? { kind, does, names, apis: [] }; one.apis.push(api); changes.set(key, one); };
  const list = (table: string, columns: string[]) => (columns.length ? columns.map((c) => `${table}.${c}`) : [table]);
  for (const [id, api] of is) {
    const before = was.get(id);
    if (!before) continue;
    const mine = new Map(api.tables.map((t) => [t.name, t])), theirs = new Map(before.tables.map((t) => [t.name, t]));
    for (const [name, t] of mine) {
      const b = theirs.get(name), more = (part: "read" | "write") => t[part].filter((c) => !b?.[part].includes(c));
      if (more("write").length) note("write", "now writes", list(name, more("write")), id);
      if (t.actions.includes("create") && !b?.actions.includes("create")) note("write", "now adds rows to", [name], id);
      if (t.actions.includes("delete") && !b?.actions.includes("delete")) note("delete", "now deletes from", [name], id);
      if (!b || more("read").length) note("read", "now reads", list(name, more("read")), id);
      if (b) {
        const less = (part: "read" | "write") => b[part].filter((c) => !t[part].includes(c) && !gone.has(`${name}.${c}`));
        if (less("write").length) note("less", "no longer writes", list(name, less("write")), id);
        if (less("read").length) note("less", "no longer reads", list(name, less("read")), id);
        if (b.actions.includes("delete") && !t.actions.includes("delete")) note("less", "no longer deletes from", [name], id);
      }
    }
    for (const name of theirs.keys()) if (!mine.has(name) && !gone.has(`${name}.`)) note("less", "no longer uses", [name], id);
  }
  const altered: Comparison["altered"] = [], tables = new Map(old.tables.map((t) => [t.name, t]));
  for (const table of now.tables) for (const column of table.columns) {
    const before = tables.get(table.name)?.columns.find((c) => c.name === column.name), say = (c: typeof column) => `${c.type || "unknown"}${c.nullable ? ", may be empty" : ""}`;
    if (!before || say(before) === say(column)) continue;
    altered.push({ table: table.name, column: column.name, from: say(before), to: say(column), apis: now.apis.filter((a) => a.tables.some((t) => t.name === table.name && [t.read, t.write, t.sent].some((p) => p.includes(column.name)))).map((a) => a.id) });
  }
  const order = ["delete", "write", "read", "less"];
  return {
    project: now.project, added: [...is.keys()].filter((k) => !was.has(k)), removed: [...was.keys()].filter((k) => !is.has(k)),
    changes: [...changes.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.apis.length - a.apis.length || a.names.join().localeCompare(b.names.join())),
    touched: now.apis.filter((a) => was.has(a.id) && files.size && [...filesOf(a)].some((f) => files.has(f))).map((a) => a.id),
    gone: now.gone ?? [], altered,
    doubts: now.apis.filter((a) => a.unsure > (was.get(a.id)?.unsure ?? 0)).map((a) => ({ api: a.id, state: a.state, unsure: a.unsure, was: was.get(a.id)?.unsure ?? 0 })),
    uncertain: now.apis.filter((a) => a.state !== "complete").length, total: now.apis.length,
  };
}

/** What can make a check fail. */
export const RULES: Record<string, { says: string; broken: (c: Comparison) => boolean }> = {
  conflict: { says: "code of an API names a table or column that is gone", broken: (c) => c.gone.some((g) => g.named.length) },
  possible: { says: "an API that is not certain uses a table that lost a column", broken: (c) => c.gone.some((g) => g.open.length) },
  write: { says: "an API writes to or deletes from something new", broken: (c) => c.changes.some((x) => x.kind === "write" || x.kind === "delete") },
  uncertain: { says: "an API became less certain", broken: (c) => c.doubts.length > 0 },
};

/** For a terminal, a file, or a comment on a pull request. */
export function markdown(c: Comparison, most = 8): string {
  const code = (text: string) => `\`${text.replace(/[`\r\n|]/g, "")}\``; // names come from the code that is compared
  const some = (apis: string[]) => apis.slice(0, most).map(code).join(", ") + (apis.length > most ? ` and ${apis.length - most} more` : "");
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`, lines: string[] = [];
  const part = (title: string, items: string[], after = "") => { if (items.length) lines.push(`### ${title}`, "", ...items.slice(0, 40).map((i) => `- ${i}`), ...(items.length > 40 ? [`- and ${items.length - 40} more`] : []), "", ...(after ? [after, ""] : [])); };
  const name = (g: Gone) => code(g.column === null ? g.table : `${g.table}.${g.column}`);
  const conflicts = c.gone.filter((g) => g.named.length), possible = c.gone.filter((g) => g.open.length), quiet = c.gone.filter((g) => !g.named.length);
  lines.push(`## Laravel Map: ${conflicts.length ? count(conflicts.length, "conflict") : c.changes.length || c.gone.length || c.altered.length || c.added.length || c.removed.length ? "what changes in the database" : "no table is used in another way"}`, "");
  part("Gone, but still used", conflicts.map((g) => `${name(g)}: the code of ${some(g.named)} still names it`), "This breaks these APIs, unless something outside the code brings it back.");
  part("Gone, and perhaps still used", possible.map((g) => `${name(g)}: ${some(g.open)} ${g.open.length === 1 ? "uses" : "use"} the table, and ${g.open.length === 1 ? "has" : "have"} a part that is not certain`));
  part("Gone", quiet.map((g) => `${name(g)}${g.sent.length ? `: no longer in the answer of ${some(g.sent)}` : ": no API was seen to name it"}`));
  part("Columns that are different", c.altered.map((a) => `${code(`${a.table}.${a.column}`)}: from ${code(a.from)} to ${code(a.to)}${a.apis.length ? `, used by ${some(a.apis)}` : ""}`));
  part("What APIs do now", c.changes.filter((x) => x.kind !== "less").map((x) => `${some(x.apis)} ${x.does} ${x.names.map(code).join(", ")}`));
  part("What APIs no longer do", c.changes.filter((x) => x.kind === "less").map((x) => `${some(x.apis)} ${x.does} ${x.names.map(code).join(", ")}`));
  part("New APIs", c.added.length ? [some(c.added)] : []);
  part("APIs that are gone", c.removed.length ? [some(c.removed)] : []);
  part("Less certain than before", c.doubts.map((d) => `${code(d.api)}: ${count(d.unsure, "place")} that ${d.unsure === 1 ? "is" : "are"} not certain, before ${d.was}${d.state === "cut" ? ". It makes too many calls to follow all" : ""}`));
  if (c.touched.length) lines.push(`${count(c.touched.length, "API runs", "APIs run")} through a file that changed.`, "");
  lines.push(`${c.uncertain} of ${c.total} APIs have a part that is not certain. There, a change can be missing here.`);
  return lines.join("\n") + "\n";
}
