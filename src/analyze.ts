// Everything about a project in one plain structure, for the page and for other tools.
import { Project } from "./project.ts";
import { readModels, readRoutes, readSchema } from "./schema.ts";
import type { Problem, Reference, Table } from "./schema.ts";
import { Tracer } from "./flow.ts";
import type { Step } from "./flow.ts";

export interface Api { id: string; method: string; uri: string; handler: string; file: string; line: number; /** The method that answers. */ target: { file: string; line: number } | null; middleware: string[]; steps: Step[];
  /** How many of the first steps run before its method: middleware, and the constructor of its controller. */ before: number;
  tables: { name: string; read: string[]; write: string[]; sent: string[]; actions: string[]; middleware: boolean;
    /** Only when the API itself uses the table: what the middleware before it does with other columns. */ before?: { read: string[]; write: string[] } }[];
  /** How far this API could be followed. "cut": it makes more calls than are followed. "failed": this tool broke off.
   * "missing": its method or controller does not exist. Everything else that is not known makes it "uncertain". */ state: "complete" | "uncertain" | "cut" | "failed" | "missing";
  /** Places in the code of this API that are not certain. */ unsure: number; /** The same for its middleware and the constructor of its controller, which many APIs share. */ unsureBefore: number }
/** A table, or one column of it, that is gone since the tables that were given. */
export interface Gone { table: string; column: string | null; /** APIs whose code still names it. */ named: string[]; /** APIs that only answer with whole rows, and so no longer send it. */ sent: string[]; /** APIs that use the table and have a part that is not certain. */ open: string[] }
export interface Result { project: string; apis: Api[]; problems: Problem[]; gone?: Gone[];
  /** Code that uses tables, but that no API leads to. */ unreached: { name: string; file: string; line: number }[];
  /** Places in middleware and constructors of controllers that are not certain, each once, with the number of APIs behind it. */ guards: { text: string; file: string; line: number; apis: number }[];
  tables: { name: string; model: string | null; inferred: boolean; place: string; columns: { name: string; type: string; nullable: boolean; references: Reference | null }[] }[] }

export function analyze(root: string, name: string, remember = true, /** Called before each API, with the number that is done. */ progress: (done: number, all: number) => void = () => {}, /** The tables before a change. What is gone since then is looked for in the code. */ before: Table[] = [],
  /** Called when everything is read and nothing is followed yet, which is most of the work. The text is the same as long as the map would be. Throw here to stop. */ prepared: (digest: string) => void = () => {}): Result {
  const project = new Project(root), schema = readSchema(project), models = readModels(project), routes = readRoutes(project);
  prepared(project.digest());
  // Code that still names a table or a column that is gone can only be seen when the tracer knows them. They are put back
  // for that, and taken out of the result.
  const missing = new Set<string>(), lost = (table: string, column = "") => missing.has(`${table}.`) || missing.has(`${table}.${column}`);
  for (const old of before) {
    const now = schema.tables.get(old.name);
    if (old.inferred) continue;
    if (!now || now.inferred) { missing.add(`${old.name}.`); schema.tables.set(old.name, { ...old, columns: new Map(old.columns) }); continue; }
    for (const [name, column] of old.columns) if (!now.columns.has(name)) { missing.add(`${old.name}.${name}`); now.columns.set(name, column); }
  }
  const tracer = new Tracer(project, schema.tables, models, remember);
  const guards: Result["guards"] = [], known = new Map<string, Result["guards"][number]>();
  /** Each place once, however often the code comes by. */
  const doubts = (steps: Step[], found = new Map<string, Step>(), seen = new Set<Step>()): Map<string, Step> => {
    for (const s of steps) {
      if (seen.has(s)) continue;
      seen.add(s);
      if (s.kind === "unsure") found.set(`${s.file}:${s.line} ${s.text}`, s);
      doubts(s.steps ?? [], found, seen);
    }
    return found;
  };
  const owner = new Map([...models.values()].map((m) => [m.table, m.klass.short]));
  const result: Result = {
    project: name,
    apis: routes.routes.map((route, i) => {
      progress(i, routes.routes.length);
      const { handler } = route;
      let flow, failed = false;
      try { flow = tracer.trace(route); } catch (error) { // one strange API must not hide the others
        failed = true;
        flow = { cut: false, guards: 0, tables: new Map(), middleware: new Map(), steps: [{ kind: "unsure" as const, text: `This API could not be followed: ${(error as Error).message}`, file: route.file.path, line: route.line }] };
      }
      const before = doubts(flow.steps.slice(0, flow.guards));
      for (const [key, { text, file, line }] of before) { const one = known.get(key); if (one) one.apis++; else { const made = { text, file, line, apis: 1 }; known.set(key, made); guards.push(made); } }
      const unsure = doubts(flow.steps.slice(flow.guards)).size;
      const method = handler.kind === "method" ? project.method(handler.klass, handler.method) ?? project.method(handler.klass, "__call") ?? (handler.method === "__invoke" && project.wired(handler.klass) ? project.method(handler.klass, "mount") ?? project.method(handler.klass, "render") ?? { owner: project.classes.get(handler.klass)!, node: project.classes.get(handler.klass)!.node } : null) : null;
      return { target: method ? { file: method.owner.file.path, line: method.node.loc.start.line } : null, id: `${route.method} ${route.uri}`, method: route.method, uri: route.uri, middleware: route.middleware, file: route.file.path, line: route.line,
        handler: handler.kind === "method" ? `${handler.klass.split("\\").at(-1)}@${handler.method}` : handler.kind === "closure" ? "closure" : handler.text,
        steps: flow.steps, state: failed ? "failed" : flow.cut ? "cut" : unsure ? "uncertain" : handler.kind === "method" && !method ? "missing" : "complete", unsure, unsureBefore: before.size, before: flow.guards,
        tables: [...[...flow.tables].map((t) => [...t, false] as const), ...[...flow.middleware].filter(([table]) => !flow.tables.has(table)).map((t) => [...t, true] as const)].map(([table, u, middleware]) => {
          const around = middleware ? undefined : flow.middleware.get(table), [read, write] = (["read", "write"] as const).map((part) => [...around?.[part] ?? []].filter((c) => !u[part].has(c)).sort());
          return { name: table, middleware, read: [...u.read].sort(), write: [...u.write].sort(), sent: [...u.sent].sort(), actions: [...u.actions], ...(read.length || write.length ? { before: { read, write } } : {}) };
        }) };
    }),
    tables: [...schema.tables.values()].map((t) => ({ name: t.name, model: owner.get(t.name) ?? null, inferred: Boolean(t.inferred), place: [t.connection, t.path].filter(Boolean).join(" · "), columns: [...t.columns.values()] })),
    unreached: [],
    guards,
    problems: [...schema.problems, ...routes.problems, ...project.broken.map((b) => ({ text: `Could not be read: ${b.reason}`, file: b.path, line: 0 }))],
  };
  result.unreached = tracer.unreached();
  if (missing.size) takeOut(result, missing, lost);
  settleNames(result, schema.tables);
  return result;
}

/** Moves what is gone from the tables of each API to its own list. */
function takeOut(result: Result, missing: Set<string>, lost: (table: string, column?: string) => boolean): void {
  const gone = new Map([...missing].map((key) => { const [table, column] = key.split(/\.(?=[^.]*$)/); return [key, { table, column: column || null, named: [] as string[], sent: [] as string[], open: [] as string[] }]; }));
  for (const api of result.apis) {
    for (const table of api.tables) {
      for (const [key, one] of gone) {
        if (one.table !== table.name) continue;
        const named = one.column === null || table.read.includes(one.column) || table.write.includes(one.column);
        if (named) one.named.push(api.id); else if (table.sent.includes(one.column!)) one.sent.push(api.id); else if (api.state !== "complete") gone.get(key)!.open.push(api.id);
      }
      for (const part of ["read", "write", "sent"] as const) table[part] = table[part].filter((c) => !lost(table.name, c));
      if (table.before) table.before = { read: table.before.read.filter((c) => !lost(table.name, c)), write: table.before.write.filter((c) => !lost(table.name, c)) };
    }
    api.tables = api.tables.filter((t) => !lost(t.name));
  }
  result.tables = result.tables.filter((t) => !missing.has(`${t.name}.`)).map((t) => ({ ...t, columns: t.columns.filter((c) => !lost(t.name, c.name)) }));
  result.gone = [...gone.values()];
}

/** Tables with the same name get names that do not depend on which one was read first: the one on the usual
 * connection keeps the plain name, the others are "connection:name". */
function settleNames(result: Result, tables: Map<string, Table>): void {
  const names = new Map<string, string>();
  for (const base of new Set([...tables.keys()].filter((k) => k.includes(":")).map((k) => k.slice(k.lastIndexOf(":") + 1)))) {
    const same = [...tables.values()].filter((t) => t.name === base || t.name.endsWith(`:${base}`)), several = new Set(same.map((t) => t.connection)).size > 1;
    for (const t of same) {
      const place = several && same.filter((o) => o.connection === t.connection).length === 1 ? t.connection : [t.connection, t.path].filter(Boolean).join(".");
      names.set(t.name, place ? `${place}:${base}` : base);
    }
  }
  if (![...names].some(([a, b]) => a !== b)) return;
  const now = (key: string) => names.get(key) ?? key;
  const words = new RegExp(`(?<![\\w:.])(${[...names.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\w:])`, "g");
  const seen = new Set<Step>(); // APIs that call the same helper share its steps
  const visit = (steps: Step[]): void => {
    for (const s of steps) {
      if (seen.has(s)) continue;
      seen.add(s);
      if (s.table) { s.table = now(s.table); s.text = s.text.replace(words, now); }
      for (const t of s.also ?? []) t.table = now(t.table);
      visit(s.steps ?? []);
    }
  };
  for (const api of result.apis) { visit(api.steps); for (const t of api.tables) t.name = now(t.name); }
  for (const t of result.tables) { t.name = now(t.name); for (const c of t.columns) if (c.references) c.references = { ...c.references, table: now(c.references.table) }; }
}
