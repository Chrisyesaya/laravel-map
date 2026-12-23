// Tables from the migrations, models with their relations, and routes.
import { args, chain, isString, plural, singular, snake, strings, studly, text, walk } from "./project.ts";
import type { File, Klass, Node, Project } from "./project.ts";

export interface Column { name: string; type: string; nullable: boolean; references: Reference | null }
export interface Reference { table: string; column: string; onDelete: "cascade" | "null" | null }
export interface Table { name: string; columns: Map<string, Column>; file: string; line: number;
  /** Not in the migrations: the columns are those that the code uses. */
  inferred?: boolean; place?: string }
export interface Relation { name: string; kind: string; model: string; pivot: string | null; keys: string[]; many: boolean }
export interface Model { klass: Klass; hidden: string[]; table: string; key: string; fillable: string[]; guarded: string[] | null; softDeletes: boolean; relations: Map<string, Relation>; observers: string[] }
export interface Route { method: string; uri: string; middleware: string[]; name: string | null; file: File; line: number;
  handler: { kind: "method"; klass: string; method: string } | { kind: "closure"; node: Node } | { kind: "unknown"; text: string } }
export interface Problem { text: string; file: string; line: number }

// -- migrations --------------------------------------------------------------------

const TYPES: Record<string, string> = { id: "bigint", bigIncrements: "bigint", increments: "integer", foreignId: "bigint", unsignedBigInteger: "bigint",
  foreignUuid: "uuid", foreignUlid: "ulid", unsignedInteger: "integer", unsignedTinyInteger: "tinyint", unsignedSmallInteger: "smallint", dateTime: "datetime", longText: "text", mediumText: "text", jsonb: "json" };
/** Methods of Blueprint that do not add a column named by their first argument. */
const OTHER = new Set(["index", "unique", "primary", "fullText", "spatialIndex", "foreign", "dropForeign", "dropIndex", "dropUnique", "dropPrimary", "dropConstrainedForeignId",
  "engine", "charset", "collation", "comment", "temporary", "renameIndex", "rawIndex", "after"]);

export function readSchema(project: Project): { tables: Map<string, Table>; problems: Problem[] } {
  const tables = new Map<string, Table>(), problems: Problem[] = [];
  for (const file of project.files.filter((f) => f.path.startsWith("database/migrations/") || /\/[Mm]igrations\//.test(f.path))) {
    for (const klass of walk(file.tree)) {
      if (klass.kind !== "class") continue;
      const up = klass.body.find((n: Node) => n.kind === "method" && text(n.name) === "up"); // down() undoes it
      for (const node of walk(up?.body)) {
        if (node.kind !== "call" || node.what.kind !== "staticlookup" || text(node.what.what).split("\\").at(-1) !== "Schema") continue;
        const verb = text(node.what.offset), given = args(node), line = node.loc.start.line;
        if (!isString(given[0])) { problems.push({ text: `Schema::${verb} uses a table name that is not written out`, file: file.path, line }); continue; }
        const name = given[0].value;
        if (verb === "create") tables.set(name, { name, columns: new Map(), file: file.path, line });
        if (verb === "drop" || verb === "dropIfExists") tables.delete(name);
        if (verb === "rename" && isString(given[1]) && tables.has(name)) {
          const table = tables.get(name)!;
          tables.delete(name);
          table.name = given[1].value;
          tables.set(table.name, table);
        }
        const table = tables.get(name), build = given.at(-1);
        if ((verb === "create" || verb === "table") && (build?.kind === "closure" || build?.kind === "arrowfunc")) {
          if (table) blueprint(table, build, problems, file);
          else problems.push({ text: `Schema::table changes ${name}, which no migration creates`, file: file.path, line });
        }
      }
    }
  }
  return { tables, problems };
}

function blueprint(table: Table, closure: Node, problems: Problem[], file: File): void {
  const variable = text(closure.arguments[0]?.name);
  const add = (name: string, type: string, nullable = false) => table.columns.set(name, { name, type, nullable, references: null });
  const seen = new Set<Node>();
  for (const node of walk(closure.body)) {
    if (node.kind !== "call" || seen.has(node)) continue;
    const { root, calls } = chain(node);
    for (const call of calls) seen.add(call.node);
    if (root?.kind !== "variable" || root.name !== variable || !calls.length) continue;
    const [{ name: verb, args: given }, ...rest] = calls;
    const has = (method: string) => rest.find((c) => c.name === method);
    const rule = has("onDelete")?.args[0], says = isString(rule) ? rule.value.toLowerCase() : "";
    const onDelete = has("cascadeOnDelete") || says === "cascade" ? "cascade" : has("nullOnDelete") || says === "set null" ? "null" : null;
    const first = isString(given[0]) ? given[0].value : null;
    if (verb === "timestamps" || verb === "nullableTimestamps" || verb === "timestampsTz") { add("created_at", "timestamp", true); add("updated_at", "timestamp", true); }
    else if (verb === "softDeletes" || verb === "softDeletesTz") add(first ?? "deleted_at", "timestamp", true);
    else if (verb === "rememberToken") add("remember_token", "string", true);
    else if (/morphs$/i.test(verb) && !verb.startsWith("drop") && first) { add(`${first}_type`, "string", /nullable/.test(verb)); add(`${first}_id`, "bigint", /nullable/.test(verb)); }
    else if (verb === "renameColumn" && first && isString(given[1])) {
      table.columns = new Map([...table.columns].map(([key, column]) => (key === first ? [given[1].value, { ...column, name: given[1].value }] : [key, column])));
    } else if (verb === "dropColumn") for (const name of given.flatMap(strings)) table.columns.delete(name);
    else if (verb === "dropTimestamps") { table.columns.delete("created_at"); table.columns.delete("updated_at"); }
    else if (verb === "dropSoftDeletes") table.columns.delete("deleted_at");
    else if (verb === "foreign" && first) {
      const target = has("on")?.args[0], key = has("references")?.args[0], column = table.columns.get(first);
      if (column && isString(target)) column.references = { table: target.value, column: isString(key) ? key.value : "id", onDelete };
    } else if (!OTHER.has(verb) && !verb.startsWith("drop")) {
      const name = first ?? (verb === "id" ? "id" : verb === "uuid" ? "uuid" : null);
      if (!name) { problems.push({ text: `A column of ${table.name} has a name that is not written out`, file: file.path, line: node.loc.start.line }); continue; }
      if (has("change") && table.columns.has(name)) { table.columns.get(name)!.nullable ||= Boolean(has("nullable")); continue; }
      add(name, TYPES[verb] ?? verb, Boolean(has("nullable")));
      const constrained = has("constrained");
      if (constrained) {
        const target = isString(constrained.args[0]) ? constrained.args[0].value : plural(name.replace(/_id$/, ""));
        table.columns.get(name)!.references = { table: target, column: isString(constrained.args[1]) ? constrained.args[1].value : "id", onDelete };
      }
    }
  }
}

// -- models --------------------------------------------------------------------------

/** Classes of Laravel, and of common packages, that make something a model. */
const BASES = /^Illuminate\\Foundation\\Auth\\User$|\\(Model|Pivot|MorphPivot|Authenticatable)$/;
const RELATIONS = new Set(["hasOne", "hasMany", "belongsTo", "belongsToMany", "hasOneThrough", "hasManyThrough", "morphOne", "morphMany", "morphToMany", "morphedByMany", "morphTo"]);

export function readModels(project: Project): Map<string, Model> {
  const models = new Map<string, Model>();
  for (const klass of project.classes.values()) {
    if (klass.node.kind !== "class" || klass.node.isAbstract || !project.ancestry(klass.name).some((k) => k.parent && BASES.test(k.parent))) continue;
    const literal = (name: string) => { const node = project.property(klass.name, name); return isString(node) ? node.value as string : null; };
    const guarded = project.property(klass.name, "guarded");
    models.set(klass.name, { klass, hidden: strings(project.property(klass.name, "hidden")), table: literal("table") ?? plural(snake(klass.short)), key: literal("primaryKey") ?? "id",
      fillable: strings(project.property(klass.name, "fillable")), guarded: guarded ? strings(guarded) : null,
      softDeletes: project.ancestry(klass.name).some((k) => k.traits.some((t) => t.endsWith("\\SoftDeletes"))), relations: new Map(), observers: observed(project, klass) });
  }
  for (const model of models.values()) {
    for (const klass of project.ancestry(model.klass.name)) {
      for (const node of klass.node.body) {
        if (node.kind !== "method" || !node.body) continue;
        const found = relation(project, klass, text(node.name), node, models, model);
        if (found && !model.relations.has(found.name)) model.relations.set(found.name, found);
      }
    }
  }
  // Product::observe(ProductObserver::class) in a service provider
  for (const file of project.files) {
    for (const node of walk(file.tree)) {
      if (node.kind !== "call" || node.what.kind !== "staticlookup" || text(node.what.offset) !== "observe") continue;
      const model = models.get(project.resolve(file, node.what.what));
      for (const item of args(node).flatMap((a) => (a.kind === "array" ? a.items.map((i: Node) => i.value) : [a]))) {
        if (model && item.kind === "staticlookup") model.observers.push(project.resolve(file, item.what));
      }
    }
  }
  return models;
}

function observed(project: Project, klass: Klass): string[] {
  return (klass.node.attrGroups ?? []).flatMap((g: Node) => g.attrs).filter((a: Node) => a.name.split("\\").at(-1) === "ObservedBy")
    .flatMap((a: Node) => [...walk(a.args)]).filter((n: Node) => n.kind === "staticlookup").map((n: Node) => project.resolve(klass.file, n.what));
}

function relation(project: Project, klass: Klass, name: string, method: Node, models: Map<string, Model>, own: Model): Relation | null {
  for (const node of walk(method.body)) {
    if (node.kind !== "call") continue;
    const { root, calls } = chain(node), first = calls[0];
    if (root?.kind !== "variable" || root.name !== "this" || !first || !RELATIONS.has(first.name)) continue;
    const target = first.args[0]?.kind === "staticlookup" ? project.resolve(klass.file, first.args[0].what) : "";
    const other = models.get(target), written = first.args.slice(1).map((a) => (isString(a) ? a.value as string : ""));
    const mine = `${snake(own.klass.short)}_id`, theirs = other ? `${snake(other.klass.short)}_id` : "";
    const through = first.name === "belongsToMany";
    const keys = through ? [written[1] || mine, written[2] || theirs]
      : first.name === "belongsTo" ? [written[0] || `${snake(name)}_id`]
        : first.name.startsWith("morph") ? [`${isString(first.args[1]) ? first.args[1].value : snake(name)}_type`, `${isString(first.args[1]) ? first.args[1].value : snake(name)}_id`] : [written[0] || mine];
    return { name, kind: first.name, model: target, keys, many: /Many/.test(first.name),
      pivot: through && other ? written[0] || [snake(own.klass.short), snake(other.klass.short)].sort().join("_") : null };
  }
  return null;
}

// -- routes ----------------------------------------------------------------------------

interface Group { prefix: string; middleware: string[]; name: string; controller: string | null; namespace: string | null }
const VERBS = new Set(["get", "post", "put", "patch", "delete", "options", "any", "match"]);
const RESOURCE = [["GET", "", "index"], ["GET", "/create", "create"], ["POST", "", "store"], ["GET", "/{*}", "show"], ["GET", "/{*}/edit", "edit"], ["PUT", "/{*}", "update"], ["DELETE", "/{*}", "destroy"]];

export function readRoutes(project: Project): { routes: Route[]; problems: Problem[] } {
  const routes: Route[] = [], problems: Problem[] = [];
  for (const file of project.files.filter((f) => /^routes\/|\/[Rr]outes\//.test(f.path) && !/console|channels/.test(f.path))) {
    const start: Group = { prefix: /api[^/]*\.php$/.test(file.path) ? "api" : "", middleware: [], name: "", controller: null, namespace: null };
    const statements = (nodes: Node[], group: Group) => {
      for (const node of nodes) {
        if (node.kind === "namespace") statements(node.children, group);
        else if (node.kind === "block") statements(node.children, group);
        else if (node.kind === "if") { statements([node.body], group); if (node.alternate) statements([node.alternate], group); }
        else if (node.kind === "expressionstatement") expression(node.expression, group);
      }
    };
    const expression = (node: Node, outer: Group) => {
      const { root, calls } = chain(node);
      if (!calls.length || text(root).split("\\").at(-1) !== "Route") return;
      const group: Group = { ...outer, middleware: [...outer.middleware] };
      const at = calls.findIndex((c) => VERBS.has(c.name) || /^(api)?[Rr]esources?$/.test(c.name) || c.name === "group" || ["view", "redirect", "fallback", "singleton"].includes(c.name));
      const action = calls[at];
      const attributes = (list: typeof calls) => {
        for (const call of list) {
          if (call.name === "prefix" && isString(call.args[0])) group.prefix = join(group.prefix, call.args[0].value);
          if (call.name === "middleware") group.middleware.push(...call.args.flatMap(strings));
          if ((call.name === "name" || call.name === "as") && isString(call.args[0])) group.name += call.args[0].value;
          if (call.name === "controller" && call.args[0]?.kind === "staticlookup") group.controller = project.resolve(file, call.args[0].what);
        }
      };
      attributes(calls.slice(0, at === -1 ? undefined : at));
      if (!action) return;
      const line = node.loc.start.line;
      if (action.name === "group") {
        const options = action.args.length > 1 && action.args[0].kind === "array" ? action.args[0] : null;
        for (const item of options?.items ?? []) {
          if (item.key?.value === "prefix" && isString(item.value)) group.prefix = join(group.prefix, item.value.value);
          if (item.key?.value === "middleware") group.middleware.push(...strings(item.value));
          if (item.key?.value === "namespace" && isString(item.value)) group.namespace = item.value.value;
        }
        const body = action.args.at(-1);
        if (body?.kind === "closure") statements(body.body.children, group);
        else problems.push({ text: "A route group is loaded from another place", file: file.path, line });
        return;
      }
      const after = calls.slice(at + 1);
      attributes(after);
      const push = (method: string, uri: string, handler: Route["handler"]) => routes.push({ method, uri: `/${join(group.prefix, uri)}`, middleware: group.middleware, name: group.name || null, file, line, handler });
      if (/resource/i.test(action.name)) {
        const list = action.args[0]?.kind === "array" ? action.args[0].items.map((i: Node) => [i.key, i.value]) : [[action.args[0], action.args[1]]];
        const only = strings(after.find((c) => c.name === "only")?.args[0]), except = strings(after.find((c) => c.name === "except")?.args[0]);
        for (const [name, target] of list) {
          if (!isString(name) || target?.kind !== "staticlookup") { problems.push({ text: "A resource route is not written out", file: file.path, line }); continue; }
          const parts = name.value.split("."), last = singular(parts.at(-1)).replaceAll("-", "_");
          const base = parts.map((p: string, i: number) => (i < parts.length - 1 ? `${p}/{${singular(p).replaceAll("-", "_")}}` : p)).join("/");
          for (const [method, uri, call] of RESOURCE) {
            if (/^api/.test(action.name) && ["create", "edit"].includes(call)) continue;
            if ((only.length && !only.includes(call)) || except.includes(call)) continue;
            push(method, base + uri.replace("*", last), { kind: "method", klass: project.resolve(file, target.what), method: call });
          }
        }
        return;
      }
      if (!VERBS.has(action.name)) return;
      const several = action.name === "match", [uri, target] = several ? action.args.slice(1) : action.args;
      if (!isString(uri)) { problems.push({ text: "A route has an address that is not written out", file: file.path, line }); return; }
      const methods = several ? strings(action.args[0]).map((m) => m.toUpperCase()) : [action.name.toUpperCase()];
      for (const method of methods) push(method, uri.value, handler(project, file, target, group));
    };
    statements(file.tree.children, start);
  }
  return { routes, problems };
}

const join = (a: string, b: string): string => [a, b].map((p) => p.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/");

function handler(project: Project, file: File, node: Node, group: Group): Route["handler"] {
  if (node?.kind === "closure" || node?.kind === "arrowfunc") return { kind: "closure", node };
  if (node?.kind === "staticlookup") return { kind: "method", klass: project.resolve(file, node.what), method: "__invoke" };
  if (node?.kind === "array" && node.items[0]?.value.kind === "staticlookup" && isString(node.items[1]?.value)) {
    return { kind: "method", klass: project.resolve(file, node.items[0].value.what), method: node.items[1].value.value };
  }
  if (isString(node)) {
    if (group.controller && !node.value.includes("@")) return { kind: "method", klass: group.controller, method: node.value };
    const [klass, method] = node.value.split("@"); // the style of Laravel 7 and older
    const base = `App\\Http\\Controllers${group.namespace ? `\\${group.namespace}` : ""}`;
    return { kind: "method", klass: klass.includes("App\\") ? klass : `${base}\\${klass}`, method: method ?? "__invoke" };
  }
  return { kind: "unknown", text: node?.loc?.source ?? "" };
}

export { studly };
