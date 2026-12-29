// Tables from the migrations, models with their relations, and routes.
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join as path, posix, relative } from "node:path";
import { args, chain, isString, plural, singular, snake, strings, studly, text, walk } from "./project.ts";
import { hang, hangAll, scopeClass } from "./hooks.ts";
import { readDdl, readSql } from "./sql.ts";
import { readStored, type Stored } from "./stored.ts";
import type { File, Klass, Node, Project } from "./project.ts";

export interface Column { name: string; type: string; nullable: boolean; references: Reference | null }
export interface Reference { table: string; column: string; onDelete: "cascade" | "null" | null }
export interface Table { name: string; columns: Map<string, Column>; file: string; line: number;
  /** Not in the migrations: the columns are those that the code uses. */
  inferred?: boolean;
  /** The connection when it is not the usual one, and the database or schema when the code names it. */
  connection: string; path: string }
export interface Relation { name: string; kind: string; model: string; pivot: string | null; keys: string[]; many: boolean; /** The column on the other side, when it is not the key of the table. */ other?: string;
  /** hasManyThrough: the table between the two, with its keys. */
  through?: { table: string; keys: string[] } }
export interface Model { klass: Klass; hidden: string[]; table: string; key: string; fillable: string[]; guarded: string[] | null; softDeletes: boolean; relations: Map<string, Relation>; observers: string[]; connection: string;
  /** Functions in booted(): after which event, and what they do. */
  hooks: { event: string; file: File; klass: Klass | null; /** Null when it is not known what runs. */ node: Node | null; line: number; /** The class whose method this is, when it is not a function. */ on?: string; /** Variables around the function that it uses. */ outer?: [string, Node][] }[]; events: Map<string, string>;
  /** Conditions that Laravel adds to every query. */
  scopes: { file: File; klass: Klass; node: Node }[] }
export interface Route { method: string; uri: string; middleware: string[]; /** Middleware that the route leaves out. */ without: string[]; /** The group that Laravel puts around the whole file. */ stack: string; name: string | null; file: File; line: number;
  handler: { kind: "method"; klass: string; method: string } | { kind: "closure"; node: Node } | { kind: "unknown"; text: string } }
export interface Problem { text: string; file: string; line: number }

// -- migrations --------------------------------------------------------------------

const TYPES: Record<string, string> = { id: "bigint", bigIncrements: "bigint", increments: "integer", foreignId: "bigint", unsignedBigInteger: "bigint",
  foreignUuid: "uuid", foreignUlid: "ulid", unsignedInteger: "integer", unsignedTinyInteger: "tinyint", unsignedSmallInteger: "smallint", dateTime: "datetime", longText: "text", mediumText: "text", jsonb: "json" };
/** Methods of Blueprint that do not add a column named by their first argument. */
const OTHER = new Set(["index", "unique", "primary", "fullText", "spatialIndex", "foreign", "dropForeign", "dropIndex", "dropUnique", "dropPrimary", "dropConstrainedForeignId",
  "engine", "charset", "collation", "comment", "temporary", "renameIndex", "rawIndex", "after"]);

/** Finds a table by the name and place that the code uses, or adds it. Two connections, or two databases, can
 * each have a table with the same name: then the second one is listed as "place:name". */
export class Tables extends Map<string, Table> {
  /** The connection that is used when the code names none. Null when the project does not say. */
  usual: string | null = null;
  /** Views, triggers, procedures and functions of the migrations, by their name in small letters. */
  stored = new Map<string, Stored>();
  private others = new Map<string, string[]>();

  key(name: string, connection = "", place = ""): string {
    if (this.has(name) && name.includes(":")) return name;
    if (connection === this.usual) connection = "";
    for (const key of [name, ...(this.others.get(name) ?? [])]) {
      const found = this.get(key);
      if (!found) continue;
      const near = found.connection === connection || (this.usual === null && (!found.connection || !connection));
      const [a, b] = [found.path, place].map((p) => p.toLowerCase().split(".").filter(Boolean).reverse());
      if (!near || !a.every((part, i) => !b[i] || b[i] === part)) continue;
      if (b.length > a.length) found.path = place;
      if (connection) found.connection = connection;
      return key;
    }
    const first = this.get(name);
    if (!first) return name;
    const key = `${first.connection !== connection ? connection || "usual" : place}:${name}`, list = this.others.get(name) ?? [];
    if (!list.includes(key)) this.others.set(name, [...list, key]);
    return key;
  }

  /** The table with this key, which is not looked for by connection again. */
  at(key: string): Table { return this.get(key) ?? this.known(key); }

  /** The table, which is added when the code uses one that no migration makes. */
  known(name: string, connection = "", place = ""): Table {
    const key = this.key(name, connection, place), found = this.get(key);
    if (found) return found;
    const made: Table = { name: key, columns: new Map(), file: "", line: 0, inferred: true, connection: connection === this.usual ? "" : connection, path: place };
    this.set(key, made);
    return made;
  }
}

/** The usual connection, from .env.example or config/database.php. The file .env is never read: it holds passwords. */
function usualConnection(project: Project): string | null {
  const read = (name: string) => { const file = path(project.root, name); return existsSync(file) ? project.read(file) : ""; };
  const name = /^\s*DB_CONNECTION\s*=\s*["']?([\w-]+)/m.exec(read(".env.example"))?.[1] ?? /['"]default['"]\s*=>\s*(?:env\(\s*['"]\w+['"]\s*,\s*)?['"]([\w-]+)['"]/.exec(read("config/database.php"))?.[1] ?? null;
  return name === "sqlite" ? null : name; // what a new project says, and what nobody changes in .env.example
}

/** Whether a migration takes this way, when the condition asks for the kind of database, as in
 * DB::getDriverName() === "sqlite", or for a setting. Null when it asks for something else. */
function onDriver(test: Node, driver: string, vars: Map<string, Node>, set: (n: Node) => Node | undefined): boolean | null {
  if (test?.kind === "unary" && test.type === "!") { const held = onDriver(test.what, driver, vars, set); return held === null ? null : !held; }
  if (test?.kind === "bin" && (test.type === "||" || test.type === "&&")) {
    const sides = [test.left, test.right].map((side) => onDriver(side, driver, vars, set)), decides = test.type === "||";
    return sides.includes(decides) ? decides : sides.includes(null) ? null : !decides;
  }
  const asks = (n: Node, depth = 0): boolean => (n?.kind === "variable" ? depth < 9 && asks(vars.get(n.name), depth + 1) : n?.kind === "call" && text(n.what.offset) === "getDriverName");
  if (test?.kind === "bin" && /^[!=]==?$/.test(test.type)) {
    const [asked, name] = asks(test.left) ? [true, test.right] : [asks(test.right), test.left];
    if (asked) return isString(name) ? (name.value === driver) === test.type.startsWith("=") : null;
    const [a, b] = [set(test.left), set(test.right)]; // if ($name === "posts") in a loop over names
    return isString(a) && isString(b) ? (a.value === b.value) === test.type.startsWith("=") : null;
  }
  if (test?.kind === "call" && text(test.what) === "in_array" && asks(args(test)[0]) && args(test)[1]?.kind === "array") return strings(args(test)[1]).includes(driver);
  if (test?.kind === "variable" || (test?.kind === "call" && text(test.what) === "config")) { // if ($teams), with $teams = config("permission.teams")
    const held = set(test);
    return held?.kind === "boolean" ? held.value : held?.kind === "nullkeyword" ? false : null;
  }
  return null;
}

/** The part of a condition on the kind of database that is taken, and whether it leaves. Null for any other node. */
function wayOf(node: Node, driver: string, vars: Map<string, Node>, set: (n: Node) => Node | undefined): { body: Node; leaves: boolean } | null {
  const holds = node?.kind === "if" ? onDriver(node.test, driver, vars, set) : null;
  if (holds === null) return null;
  const body = holds ? node.body : node.alternate, last = body?.kind === "block" ? body.children.at(-1) : body;
  return { body, leaves: last?.kind === "return" };
}

export function readSchema(project: Project): { tables: Tables; problems: Problem[] } {
  const tables = new Tables(), problems: Problem[] = [];
  tables.usual = usualConnection(project);
  const driver = /^(mariadb|pgsql|sqlsrv)$/.exec(tables.usual ?? "")?.[0] ?? "mysql"; // SQLite is for tests in most projects, and makes the same tables in another way
  const plain = (sql: string, connection: string, file: string, line: number) => {
    for (const { drop, ...one } of readStored(sql)) if (drop) tables.stored.delete(one.name.toLowerCase()); else tables.stored.set(one.name.toLowerCase(), { ...one, file, line });
    for (const change of readDdl(sql)) {
      const key = tables.key(change.table, connection);
      if (change.drop) { tables.delete(key); continue; }
      if (change.create && !tables.has(key)) tables.set(key, { name: key, columns: new Map(), file, line, connection, path: "" });
      const table = tables.get(key);
      if (!table) continue;
      for (const c of change.add) table.columns.set(c.name, { name: c.name, type: c.type, nullable: c.nullable, references: c.references && { ...c.references, onDelete: null } });
      for (const name of change.remove) table.columns.delete(name);
      for (const [from, to] of change.rename) table.columns = renamed(table.columns, from, to);
      if (change.to) { tables.delete(key); table.name = change.to; tables.set(change.to, table); }
    }
  };
  // "php artisan schema:dump" replaces old migrations by a file with SQL
  const dumps = path(project.root, "database/schema");
  for (const name of existsSync(dumps) ? readdirSync(dumps).sort() : []) {
    if (/\.(sql|dump)$/.test(name)) plain(project.read(path(dumps, name)), "", `database/schema/${name}`, 1);
  }
  // Laravel runs them in the order of their names, whatever folder they are in.
  const migrations = project.files.filter((f) => f.path.startsWith("database/migrations/") || /\/[Mm]igrations\//.test(f.path)), called = (f: File) => posix.basename(f.path);
  for (const file of migrations.sort((a, b) => (called(a) < called(b) ? -1 : called(a) > called(b) ? 1 : 0))) {
    for (const klass of walk(file.tree)) {
      if (klass.kind !== "class") continue;
      const method = (name: string) => klass.body.find((n: Node) => n.kind === "method" && text(n.name) === name);
      const own = klass.body.filter((n: Node) => n.kind === "propertystatement").flatMap((n: Node) => n.properties).find((p: Node) => text(p.name) === "connection")?.value;
      const usual = isString(own) ? own.value : "", open = new Set<Node>();
      const self = klass.name ? [...project.classes.values()].find((k) => k.node === klass)?.name ?? null : project.unnamed(file, klass);
      const visit = (node: Node, vars: Map<string, Node>): void => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) { for (const child of node) { visit(child, vars); if (wayOf(child, driver, vars, (n) => project.value(file, n, vars, self)?.node)?.leaves) return; } return; }
        const way = wayOf(node, driver, vars, (n) => project.value(file, n, vars, self)?.node);
        if (way) { visit(way.body, vars); return; }
        const say = (n: Node) => project.literal(file, n, vars, self);
        if (node.kind === "assign" && node.left.kind === "variable") vars.set(node.left.name, node.right);
        if (node.kind === "foreach") { // also over $this->tables, or over what $this->tables() returns
          const { source } = node, asked = source.kind === "call", place = asked ? source.what : source, name = place.kind === "propertylookup" && place.what.name === "this" ? text(place.offset) : "";
          const list = !name ? null : asked ? [...walk(method(name)?.body ?? [])].find((n) => n.kind === "return")?.expr : klass.body.filter((n: Node) => n.kind === "propertystatement").flatMap((n: Node) => n.properties).find((p: Node) => text(p.name) === name)?.value;
          const fixed = self && source.kind === "staticlookup" && /^(self|static)(reference)?$/.test(text(source.what) || source.what.kind) ? project.constant(self, text(source.offset))?.value : null; // self::TABLES
          for (const inner of rounds(list || fixed ? { ...node, source: list ?? fixed } : node, vars, (n) => project.value(file, n, vars, self)?.node)) visit(node.body, inner);
          return;
        }
        if (node.kind === "call") {
          const { root, calls } = chain(node), facade = text(root).split("\\").at(-1), line = node.loc.start.line;
          const connection = calls[0]?.name === "connection" ? say(calls[0].args[0]) ?? usual : usual, call = calls[0]?.name === "connection" ? calls[1] : calls[0];
          if (root?.name === "this" && calls.length === 1) { // a method of the migration itself
            const helper = method(calls[0].name);
            if (helper?.body && !open.has(helper)) { open.add(helper); visit(helper.body, new Map(helper.arguments.map((p: Node, i: number) => [text(p.name), calls[0].args[i]?.kind === "variable" ? vars.get(calls[0].args[i].name) ?? calls[0].args[i] : calls[0].args[i] ?? p.value]))); open.delete(helper); return; }
          }
          if (facade === "DB" && call && ["statement", "unprepared"].includes(call.name)) { const sql = say(call.args[0]) ?? stored(project, call.args[0], say);
            if (sql) plain(sql, connection, file.path, line);
            return;
          }
          if (facade === "Schema" && call && ["create", "table", "drop", "dropIfExists", "rename", "dropColumns"].includes(call.name)) {
            const { name: verb, args: given } = call, written = say(given[0]);
            if (written === null) { problems.push({ text: `Schema::${verb} uses a table name that is not written out`, file: file.path, line }); return; }
            const [name, ...place] = written.split(".").reverse(), key = tables.key(name, connection, place.reverse().join("."));
            if (verb === "create") tables.set(key, { name: key, columns: new Map(), file: file.path, line, connection: connection === tables.usual ? "" : connection, path: place.join(".") });
            if (verb === "drop" || verb === "dropIfExists") tables.delete(key);
            const retitle = (next: string, table: Table, before: string) => { // foreign keys follow the table
              tables.delete(before);
              table.name = tables.key(next, connection);
              tables.set(table.name, table);
              for (const one of tables.values()) for (const c of one.columns.values()) if (c.references?.table === before) c.references = { ...c.references, table: table.name };
            };
            const table = tables.get(key), build = given.at(-1);
            if (verb === "rename") {
              const next = say(given[1]);
              if (next && table) retitle(next, table, key);
            }
            if (verb === "dropColumns") for (const n of given.slice(1).flatMap(strings)) table?.columns.delete(n);
            if ((verb === "create" || verb === "table") && (build?.kind === "closure" || build?.kind === "arrowfunc")) {
              if (table) { const next = blueprint(project, table, build, vars, problems, file, self, driver); if (next) retitle(next, table, key); }
              else problems.push({ text: `Schema::table changes ${name}, which no migration creates`, file: file.path, line });
            }
            return;
          }
        }
        for (const [key, value] of Object.entries(node)) if (key !== "loc" && value && typeof value === "object") visit(value, vars);
      };
      visit(method("up")?.body, new Map()); // down() undoes it
    }
  }
  for (const view of tables.stored.values()) { // a view is read like a table, with the columns that its SELECT names
    if (view.kind !== "view" || tables.has(view.name)) continue;
    const { fields, everything, holes } = readSql(view.body), columns = new Map<string, Column>();
    for (const table of everything) for (const c of tables.get(table)?.columns.values() ?? []) columns.set(c.name, { ...c, references: null });
    for (const [name, refs] of fields) columns.set(name, { name, type: tables.get(refs[0]?.table)?.columns.get(refs[0].column)?.type ?? "", nullable: true, references: null });
    const whole = columns.size > 0 && !holes && everything.every((t) => tables.get(t) && !tables.get(t)!.inferred);
    tables.set(view.name, { name: view.name, columns, file: view.file, line: view.line, connection: "", path: "", ...(whole ? {} : { inferred: true }) });
  }
  return { tables, problems };
}

/** The SQL in a file that a migration reads, as in DB::unprepared(file_get_contents(__DIR__ . "/schema.sql")). */
function stored(project: Project, node: Node, say: (n: Node) => string | null): string | null {
  if (node?.kind !== "call" || !["file_get_contents", "get"].includes(text(node.what.offset ?? node.what))) return null;
  const place = say(args(node)[0]), full = place && path(project.root, place.startsWith(project.root) ? place.slice(project.root.length) : place);
  if (!full || !/\.(sql|dump)$/.test(full) || !existsSync(full) || relative(realpathSync(project.root), realpathSync(full)).startsWith("..")) return null; // nor through a link
  return project.read(full);
}

/** The variables in each round of a loop over a list that is written out. */
function rounds(node: Node, vars: Map<string, Node>, held: (n: Node) => Node | undefined): Map<string, Node>[] {
  const list = node.source.kind === "array" ? node.source : held(node.source) ?? vars.get(node.source.name);
  if (list?.kind !== "array") return [new Map(vars)];
  return list.items.filter(Boolean).map((item: Node) => {
    const inner = new Map(vars);
    if (node.key?.kind === "variable" && item.key) inner.set(node.key.name, item.key);
    if (node.value.kind === "variable") inner.set(node.value.name, item.value);
    return inner;
  });
}

const renamed = (columns: Map<string, Column>, from: string, to: string): Map<string, Column> => new Map([...columns].map(([key, column]) => (key === from ? [to, { ...column, name: to }] : [key, column])));

function blueprint(project: Project, table: Table, closure: Node, vars: Map<string, Node>, problems: Problem[], file: File, self: string | null, driver: string, depth = 0): string | null {
  let next: string | null = null; // $table->rename("posts")
  const variable = text(closure.arguments[0]?.name);
  const names = (list: Node[], inner: Map<string, Node>) => list.flatMap((n) => (n?.kind === "array" ? n.items.map((i: Node) => i?.value) : [n])).map((n) => project.literal(file, n, inner, self)).filter((n) => n !== null);
  const add = (name: string, type: string, nullable = false) => table.columns.set(name, { name, type, nullable, references: null });
  const seen = new Set<Node>();
  const visit = function* (node: Node, inner: Map<string, Node>): Generator<[Node, Map<string, Node>]> {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const child of node) yield* visit(child, inner); return; }
    const way = wayOf(node, driver, inner, (n) => project.value(file, n, inner, self)?.node);
    if (way) { yield* visit(way.body, inner); return; }
    if (node.kind === "foreach") { for (const round of rounds(node, inner, (n) => project.value(file, n, inner, self)?.node)) { seen.clear(); yield* visit(node.body, round); } return; }
    if (node.kind) yield [node, inner];
    for (const [key, value] of Object.entries(node)) if (key !== "loc" && value && typeof value === "object") yield* visit(value, inner);
  };
  for (const [node, inner] of visit(closure.body, vars)) {
    if (node.kind !== "call" || seen.has(node)) continue;
    if (node.what.kind === "staticlookup" && /(^|\\)NestedSet$/.test(text(node.what.what)) && text(node.what.offset) === "columns") { for (const name of ["_lft", "_rgt", "parent_id"]) add(name, "integer", name === "parent_id"); continue; }
    const place = args(node).findIndex((a) => a?.kind === "variable" && a.name === variable), what = node.what;
    if (place !== -1 && depth < 9) { // $this->money($table), Columns::add($table) or $money($table)
      const name = text(what.offset), klass = what.kind === "propertylookup" && what.what.name === "this" ? self : what.kind === "staticlookup" ? (/reference$/.test(what.what.kind) ? self : project.resolve(file, what.what)) : null;
      const own = klass ? project.method(klass, name) : what.kind === "name" ? project.functions.get(project.resolve(file, what).toLowerCase()) ?? project.functions.get(text(what).toLowerCase()) : null;
      const held = what.kind === "variable" ? inner.get(what.name) : null, made = held?.kind === "closure" || held?.kind === "arrowfunc" ? held : own?.node;
      if (made?.body && made.arguments[place]) {
        const theirs = new Map<string, Node>(held ? inner : []);
        for (const [i, p] of made.arguments.entries()) { const given = args(node)[i]; if (i !== place && (given ?? p.value)) theirs.set(text(p.name), project.value(file, given ?? p.value, inner, self)?.node ?? given ?? p.value); }
        const at = own && "owner" in own ? own.owner.file : own?.file ?? file;
        next = blueprint(project, table, { ...made, arguments: [made.arguments[place]] }, theirs, problems, at, klass ?? self, driver, depth + 1) ?? next;
        continue;
      }
    }
    const { root, calls } = chain(node);
    for (const call of calls) seen.add(call.node);
    if (root?.kind !== "variable" || root.name !== variable || !calls.length) continue;
    const [{ name: verb, args: given }, ...rest] = calls;
    const has = (method: string) => rest.find((c) => c.name === method);
    const rule = has("onDelete")?.args[0], says = isString(rule) ? rule.value.toLowerCase() : "";
    const onDelete = has("cascadeOnDelete") || says === "cascade" ? "cascade" : has("nullOnDelete") || says === "set null" ? "null" : null;
    const first = verb === "foreignIdFor" ? null : project.literal(file, given[0], inner, self);
    const model = verb === "foreignIdFor" || verb === "dropForeignIdFor" ? project.literal(file, given[0], inner, self) : null;
    if (verb === "timestamps" || verb === "nullableTimestamps" || verb === "timestampsTz") { add("created_at", "timestamp", true); add("updated_at", "timestamp", true); }
    else if (verb === "softDeletes" || verb === "softDeletesTz") add(first ?? "deleted_at", "timestamp", true);
    else if (verb === "nestedSet") for (const name of ["_lft", "_rgt", "parent_id"]) add(name, "integer", name === "parent_id"); // of kalnoy/nestedset
    else if (verb === "rename" && first) next = first;
    else if (verb === "rememberToken") add("remember_token", "string", true);
    else if (/morphs$/i.test(verb) && !verb.startsWith("drop") && first) { add(`${first}_type`, "string", /nullable/.test(verb)); add(`${first}_id`, "bigint", /nullable/.test(verb)); }
    else if (verb === "renameColumn" && first && names([given[1]], inner).length) table.columns = renamed(table.columns, first, names([given[1]], inner)[0]);
    else if (verb === "dropMorphs" && first) { table.columns.delete(`${first}_type`); table.columns.delete(`${first}_id`); }
    else if (verb === "dropConstrainedForeignId" && first) table.columns.delete(first);
    else if (verb === "dropRememberToken") table.columns.delete("remember_token");
    else if (verb === "dropColumn") for (const name of names(given, inner)) table.columns.delete(name);
    else if (verb === "dropTimestamps") { table.columns.delete("created_at"); table.columns.delete("updated_at"); }
    else if (verb === "dropSoftDeletes") table.columns.delete("deleted_at");
    else if (verb === "foreign" && first) {
      const target = has("on")?.args[0], key = has("references")?.args[0], column = table.columns.get(first);
      const named = target && project.literal(file, target, inner, self);
      if (column && named) column.references = { table: named, column: isString(key) ? key.value : "id", onDelete };
    } else if (!OTHER.has(verb) && !verb.startsWith("drop")) {
      const name = verb === "addColumn" ? project.literal(file, given[1], inner, self) : model ? (isString(given[1]) ? given[1].value : `${snake(model.split("\\").at(-1)!)}_id`)
        : verb === "foreignIdFor" && isString(given[1]) ? given[1].value : first ?? { id: "id", uuid: "uuid", ulid: "ulid", ipAddress: "ip_address", macAddress: "mac_address" }[verb] ?? null;
      if (!name) { problems.push({ text: `A column of ${table.name} has a name that is not written out`, file: file.path, line: node.loc.start.line }); continue; }
      if (has("change") && table.columns.has(name)) { table.columns.get(name)!.nullable ||= Boolean(has("nullable")); continue; }
      add(name, verb === "addColumn" ? first ?? "" : model ? "bigint" : TYPES[verb] ?? verb, Boolean(has("nullable")));
      const on = has("on")?.args[0], key = has("references")?.args[0];
      if (isString(on)) table.columns.get(name)!.references = { table: on.value, column: isString(key) ? key.value : "id", onDelete };
      const constrained = has("constrained");
      if (constrained) {
        const target = isString(constrained.args[0]) ? constrained.args[0].value : model ? project.tableOf(model) : plural(name.replace(/_id$/, ""));
        table.columns.get(name)!.references = { table: target, column: isString(constrained.args[1]) ? constrained.args[1].value : "id", onDelete };
      }
    }
  }
  return next;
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
    models.set(klass.name, { klass, hidden: strings(project.property(klass.name, "hidden")), table: project.tableOf(klass.name), connection: literal("connection") ?? "", events: dispatched(project, klass), hooks: [], scopes: [], key: literal("primaryKey") ?? "id",
      fillable: strings(project.property(klass.name, "fillable")), guarded: guarded ? strings(guarded) : null,
      softDeletes: project.ancestry(klass.name).some((k) => [k, ...project.traits(k)].some((o) => o.traits.some((t) => t.endsWith("\\SoftDeletes")))), relations: new Map(), observers: observed(project, klass) });
  }
  for (const model of models.values()) {
    for (const klass of project.ancestry(model.klass.name).flatMap((k) => [k, ...project.traits(k)])) {
      for (const node of klass.node.body) {
        if (node.kind !== "method" || !node.body) continue;
        if (/^boot/.test(text(node.name))) { booted(project, model, klass, node); hang(project, models, klass.file, klass, model, node.body); }
        const found = relation(project, klass, text(node.name), node, models, model);
        if (found && !model.relations.has(found.name)) model.relations.set(found.name, found);
      }
      if (klass.name === "Astrotomic\\Translatable\\Translatable") {
        const named = (name: string) => { const node = project.property(model.klass.name, name); return node ? project.literal(model.klass.file, node, new Map(), model.klass.name) : null; };
        const own = named("translationModel") ?? [model.klass.name, ...project.ancestry(model.klass.name).map((k) => k.name)].map((n) => `${n}Translation`).find((n) => models.has(n));
        const keys = [named("translationForeignKey") ?? `${snake(model.klass.short)}_id`];
        if (own) for (const [name, many] of [["translations", true], ["translation", false]] as const) if (!model.relations.has(name)) model.relations.set(name, { name, kind: many ? "hasMany" : "hasOne", model: own, many, pivot: null, keys });
      }
    }
  }
  for (const model of models.values()) {
    for (const klass of [model.klass, ...project.traits(model.klass)]) for (const attribute of (klass.node.attrGroups ?? []).flatMap((g: Node) => g.attrs)) {
      if (attribute.name.split("\\").at(-1) === "ScopedBy") for (const n of walk(attribute.args)) if (n.kind === "staticlookup") scopeClass(project, model, project.resolve(klass.file, n.what));
    }
  }
  hangAll(project, models);
  return models;
}

/** protected $dispatchesEvents = ['saved' => UserSaved::class] */
function dispatched(project: Project, klass: Klass): Map<string, string> {
  const list = project.property(klass.name, "dispatchesEvents");
  return new Map((list?.kind === "array" ? list.items : []).filter((i: Node) => isString(i?.key) && i.value.kind === "staticlookup").map((i: Node) => [i.key.value, project.resolve(klass.file, i.value.what)]));
}

/** static::addGlobalScope(...) */
function booted(project: Project, model: Model, klass: Klass, method: Node): void {
  for (const node of walk(method.body)) {
    if (node.kind !== "call" || node.what.kind !== "staticlookup" || !["staticreference", "selfreference"].includes(node.what.what.kind)) continue;
    const name = text(node.what.offset), given = args(node);
    const last = given.at(-1);
    if (name !== "addGlobalScope") continue;
    if (last?.kind === "closure" || last?.kind === "arrowfunc") model.scopes.push({ file: klass.file, klass, node: last });
    if (last?.kind === "new" && last.what.kind === "name") scopeClass(project, model, project.resolve(klass.file, last.what));
  }
}

function observed(project: Project, klass: Klass): string[] {
  return (klass.node.attrGroups ?? []).flatMap((g: Node) => g.attrs).filter((a: Node) => a.name.split("\\").at(-1) === "ObservedBy")
    .flatMap((a: Node) => [...walk(a.args)]).filter((n: Node) => n.kind === "staticlookup").map((n: Node) => project.resolve(klass.file, n.what));
}

/** What runs a query, so that a method with it at the end gives rows or numbers and no relation. */
const RUNS = /^(get|all|first|find|sole|value|pluck|count|sum|avg|average|max|min|exists|doesntExist|isEmpty|isNotEmpty|contains|paginate|simplePaginate|cursorPaginate|cursor|lazy|each|chunk|create|save|insert|update|delete|forceDelete|restore|sync|attach|detach|toggle|touch|associate|dissociate|increment|decrement|is|isNot|map|filter|to[A-Z])/;

function relation(project: Project, klass: Klass, name: string, method: Node, models: Map<string, Model>, own: Model, open: Node[] = []): Relation | null {
  const last = [...walk(method.body)].filter((n) => n.kind === "return").at(-1)?.expr, base = last?.kind === "call" ? chain(last) : null;
  if (base?.root?.kind === "variable" && base.root.name === "this" && base.calls[0] && !RELATIONS.has(base.calls[0].name) && !open.includes(method) && !RUNS.test(base.calls.at(-1)!.name)) { // return $this->comments()->where("live", 1)
    const other = project.method(own.klass.name, base.calls[0].name), found = other && relation(project, other.owner, base.calls[0].name, other.node, models, own, [...open, method]);
    if (found) return { ...found, name };
  }
  for (const node of walk(method.body)) {
    if (node.kind !== "call") continue;
    const { root, calls } = chain(node), first = calls[0];
    if (root?.kind !== "variable" || root.name !== "this" || !first || !RELATIONS.has(first.name)) continue;
    const given = ordered(first.node, first.name), known = (n: Node) => project.literal(klass.file, n, new Map(), klass.node.kind === "trait" ? own.klass.name : klass.name);
    const target = known(given[0]) ?? "", other = models.get(target);
    const written = given.map((a) => { const value = known(a); return value === null ? "" : models.get(value)?.table ?? value; }); // a pivot can be given as a class
    const mine = `${snake(own.klass.short)}_id`, theirs = other ? `${snake(other.klass.short)}_id` : "";
    const base = { name, kind: first.name, model: target, many: /Many/.test(first.name), pivot: null };
    if (first.name === "belongsToMany") {
      return { ...base, keys: [written[2] || mine, written[3] || theirs], pivot: other ? written[1] || [snake(own.klass.short), snake(other.klass.short)].sort().join("_") : null };
    }
    if (first.name === "morphToMany" || first.name === "morphedByMany") {
      const [, morph, table, one, two] = written, inverse = first.name === "morphedByMany";
      return { ...base, pivot: table || plural(morph), keys: [`${morph}_type`, one || (inverse ? mine : `${morph}_id`), two || (inverse ? `${morph}_id` : theirs)] };
    }
    if (first.name === "hasManyThrough" || first.name === "hasOneThrough") {
      const between = models.get(known(given[1]) ?? "");
      return { ...base, keys: [written[3] || (between ? `${snake(between.klass.short)}_id` : "")].filter(Boolean), through: between && { table: between.table, keys: [written[2] || mine, written[5] || between.key] } };
    }
    if (first.name === "morphTo") { const morph = written[0] || snake(name); return { ...base, keys: [written[1] || `${morph}_type`, written[2] || `${morph}_id`] }; }
    if (first.name.startsWith("morph")) return { ...base, keys: [written[2] || `${written[1]}_type`, written[3] || `${written[1]}_id`] };
    return { ...base, ...(written[2] ? { other: written[2] } : {}), keys: [written[1] || (first.name === "belongsTo" ? `${snake(name)}_id` : mine)] };
  }
  return null;
}

/** The arguments of a relation in their usual order, also when they are named. */
const ORDER: Record<string, string[]> = { belongsToMany: ["related", "table", "foreignPivotKey", "relatedPivotKey"], morphToMany: ["related", "name", "table", "foreignPivotKey", "relatedPivotKey"], morphedByMany: ["related", "name", "table", "foreignPivotKey", "relatedPivotKey"],
  hasManyThrough: ["related", "through", "firstKey", "secondKey", "localKey", "secondLocalKey"], hasOneThrough: ["related", "through", "firstKey", "secondKey", "localKey", "secondLocalKey"], morphTo: ["name", "type", "id"], morphOne: ["related", "name", "type", "id"], morphMany: ["related", "name", "type", "id"] };
function ordered(call: Node, name: string): Node[] {
  const result: Node[] = [], order = ORDER[name] ?? ["related", "foreignKey", name === "belongsTo" ? "ownerKey" : "localKey"];
  call.arguments.forEach((a: Node, i: number) => { if (a.kind !== "namedargument") result[i] = a; else if (order.includes(a.name)) result[order.indexOf(a.name)] = a.value; });
  return Array.from(result);
}

// -- routes ----------------------------------------------------------------------------

interface Group { /** Where a namespace stands that is not known. */ vague?: { file: string; line: number }; prefix: string; middleware: string[]; without: string[]; name: string; controller: string | null; namespace: string | null; stack: string; vars: Map<string, Node> }
/** Methods of Route that only set something, and make no route by themselves. */
const SETTINGS = /^(prefix|name|as|middleware|withoutMiddleware|controller|namespace|domain|where\w*|scopeBindings|withoutScopedBindings|can|missing|macro|mixin|bind|model|pattern|patterns|substituteBindingsUsing|substituteImplicitBindings\w*|current\w*|is|has|input|getRoutes|getCurrentRoute|resourceVerbs|resourceParameters|singularResourceParameters|matched|aliasMiddleware|middlewareGroup|pushMiddlewareToGroup|prependMiddlewareToGroup|removeMiddlewareFromGroup|hasMacro|metadata|setRoutes|getLastGroupPrefix)$/;
const VERBS = new Set(["get", "post", "put", "patch", "delete", "options", "any", "match"]);
const RESOURCE = [["GET", "", "index"], ["GET", "/create", "create"], ["POST", "", "store"], ["GET", "/{*}", "show"], ["GET", "/{*}/edit", "edit"], ["PUT", "/{*}", "update"], ["DELETE", "/{*}", "destroy"]];
const SINGLE = [["GET", "", "show"], ["GET", "/edit", "edit"], ["PUT", "", "update"]];

export function readRoutes(project: Project): { routes: Route[]; problems: Problem[] } {
  const routes: Route[] = [], problems: Problem[] = [];
  const own = project.files.filter((f) => /^routes\/|\/[Rr]outes\//.test(f.path) && !/console|channels/.test(f.path));
  const start = (stack: string, prefix = stack === "api" ? "api" : ""): Group => ({ prefix, middleware: [], without: [], name: "", controller: null, namespace: null, stack, vars: new Map() });
  const loaded = new Set<string>(), open: string[] = [];

  const running: Node[] = [];
  /** Route::macro("crud", function ($name) { ... }), wherever it is. */
  const macro = (name: string): { file: File; node: Node } | undefined => {
    if (!macros) {
      macros = new Map();
      for (const file of project.files) if (file.source.includes("::macro(")) for (const n of walk(file.tree)) {
        const [title, body] = n.kind === "call" && n.what.kind === "staticlookup" && text(n.what.offset) === "macro" && isRoute(project, file, n.what.what) ? args(n) : [];
        if (isString(title) && (body?.kind === "closure" || body?.kind === "arrowfunc")) macros.set(title.value, { file, node: body });
      }
    }
    return macros.get(name);
  };
  let macros: Map<string, { file: File; node: Node }> | null = null;

  /** Reads one file of routes, inside the group that loads it. */
  const load = (place: string, group: Group, from: File, line: number): void => {
    const path = posix.normalize(place).replace(/^\//, ""), file = project.files.find((f) => f.path === path);
    loaded.add(path);
    if (open.includes(path)) return;
    if (!file) { problems.push({ text: `The routes in ${path} could not be found or read`, file: from.path, line }); return; }
    open.push(path);
    statements(file, file.tree.children, group);
    open.pop();
  };

  /** require "more.php" without a folder means the one next to it. */
  const beside = (file: File, written: string | null): string | null => {
    const near = written && !written.startsWith("/") ? posix.join(posix.dirname(file.path), written) : null;
    return near && project.files.some((f) => f.path === near) ? near : written;
  };

  const statements = (file: File, nodes: Node[], group: Group): void => {
    for (const node of nodes) {
      if (!node) continue;
      if (node.kind === "namespace" || node.kind === "block") statements(file, node.children, group);
      else if (node.kind === "if") { statements(file, [node.body], group); if (node.alternate) statements(file, [node.alternate], group); }
      else if (node.kind === "foreach") for (const vars of rounds(node, group.vars, (n) => project.value(file, n, group.vars)?.node)) statements(file, [node.body], { ...group, vars });
      else if (node.kind === "expressionstatement" || node.kind === "return") expression(file, node.expression ?? node.expr, group);
    }
  };

  const unclear = ({ vague }: Group): void => {
    if (vague && !problems.some((p) => p.file === vague.file && p.line === vague.line)) problems.push({ text: "A route has a namespace that is not written out, so its controllers may be others", ...vague });
  };

  const expression = (file: File, node: Node, outer: Group): void => {
    const say = (n: Node) => project.literal(file, n, outer.vars), held = (n: Node): Node => (n?.kind === "variable" ? outer.vars.get(n.name) ?? n : n);
    const names = (n: Node): string[] => { const list = held(n); return (list?.kind === "array" ? list.items.map((i: Node) => i?.value) : [list]).map(say).filter((s: string | null) => s !== null); };
    if (node?.kind === "assign" && node.left.kind === "variable") { outer.vars.set(node.left.name, node.right); expression(file, node.right, outer); return; }
    if (node?.kind === "include") { const place = beside(file, say(node.target)); if (place) load(place, outer, file, node.loc.start.line); return; }
    /** A function or macro that makes routes, with what it is given. */
    const run = (made: { file: File; node: Node }, given: Node[], group: Group): void => {
      if (running.includes(made.node)) return;
      running.push(made.node);
      const vars = new Map<string, Node>(made.node.arguments.map((p: Node, i: number) => {
        const one = held(given.find((a) => a?.kind === "namedargument" && a.name === text(p.name))?.value ?? given[i] ?? p.value), value = one && one.kind !== "array" ? project.literal(file, one, outer.vars) : null;
        return [text(p.name), value === null ? one : { ...one, kind: "string", value }]; // a name as it is read here, not there
      }));
      if (made.node.kind === "arrowfunc") expression(made.file, made.node.body, { ...group, vars }); else statements(made.file, made.node.body.children, { ...group, vars });
      running.pop();
    };
    if (node?.kind === "call" && node.what.kind === "name") {
      const made = project.functions.get(project.resolve(file, node.what).toLowerCase()) ?? project.functions.get(text(node.what).toLowerCase());
      if (made && [...walk(made.node.body)].some((n) => n.kind === "staticlookup" && isRoute(project, made.file, n.what))) run(made, args(node), outer);
      return;
    }
    const { root, calls } = chain(node);
    if (!calls.length) return;
    if (!isRoute(project, file, root) && !isRouter(root, outer.vars)) {
      if (calls.some((c) => c.name === "group" || (VERBS.has(c.name) && c.args.length > 1 && say(c.args[0]) !== null))) problems.push({ text: "Routes are made with something that is not known to be the router, so they are not listed", file: file.path, line: node.loc.start.line });
      return;
    }
    const group: Group = { ...outer, middleware: [...outer.middleware], without: [...outer.without], vars: new Map(outer.vars) };
    const at = calls.findIndex((c) => VERBS.has(c.name) || /^(api)?([Rr]esource|[Ss]ingleton)s?$/.test(c.name) || ["group", "view", "redirect", "permanentRedirect", "fallback"].includes(c.name));
    const action = calls[at], line = node.loc.start.line;
    const attributes = (list: typeof calls) => {
      for (const { name, args: given } of list) {
        const first = say(given[0]);
        if (name === "prefix" && first !== null) group.prefix = join(group.prefix, first);
        if (name === "prefix" && first === null) problems.push({ text: "A route has a prefix that is not written out", file: file.path, line });
        if (name === "middleware") group.middleware.push(...given.flatMap(names));
        if (name === "withoutMiddleware") group.without.push(...given.flatMap(names));
        if (name === "can" && first) group.middleware.push(["can:" + first, ...given.slice(1).map(say).filter((s) => s !== null)].join(","));
        if ((name === "name" || name === "as") && first) group.name += first;
        if (name === "controller" && first) group.controller = first;
        if (name === "namespace" && first === null && given[0]?.kind !== "nullkeyword") group.vague = { file: file.path, line }; // it matters when a controller is named by text
        if (name === "namespace" && first) group.namespace = [group.namespace, first].filter(Boolean).join("\\");
      }
    };
    attributes(calls.slice(0, at === -1 ? undefined : at));
    if (!action) {
      const own = calls.find((c) => !SETTINGS.test(c.name)), made = own && macro(own.name);
      if (own && made) run(made, own.args, group);
      else if (own && root?.kind === "name") problems.push({ text: `Route::${own.name}() is not known here, so routes that it may make are not listed`, file: file.path, line });
      return;
    }
    const option = (list: Node, name: string): Node => (held(list)?.kind === "array" ? held(list).items.find((i: Node) => i?.key?.value === name)?.value : undefined);
    if (action.name === "group") {
      const options = action.args.length > 1 ? action.args[0] : null, body = action.args.at(-1);
      attributes(["prefix", "middleware", "as", "namespace", "controller"].filter((n) => option(options, n)).map((name) => ({ name, args: [option(options, name)], node })));
      const [given] = body?.arguments ?? [];
      if (given && /(^|\\)(Router|Registrar)$/.test(text(given.type))) group.vars.set(text(given.name), { kind: "router" });
      if (body?.kind === "closure") statements(file, body.body.children, group);
      else if (body?.kind === "arrowfunc") expression(file, body.body, group);
      else for (const one of held(body)?.kind === "array" ? held(body).items.map((i: Node) => i.value) : [body]) {
        const place = say(one);
        if (place) load(place, group, file, line); else problems.push({ text: "A route group is loaded from a place that is not written out", file: file.path, line });
      }
      return;
    }
    const after = calls.slice(at + 1);
    attributes(after);
    const push = (method: string, uri: string, handler: Route["handler"], prefix = group.prefix) => routes.push({ method, uri: `/${join(prefix, uri)}`, middleware: group.middleware, without: group.without, stack: group.stack, name: group.name || null, file, line, handler });
    if (/resource|singleton/i.test(action.name)) {
      const several = /s$/.test(action.name), single = /singleton/i.test(action.name), api = /^api/.test(action.name), options = action.args[several ? 1 : 2];
      const list = several ? (held(action.args[0])?.items ?? []).map((i: Node) => [i.key, i.value]) : [[action.args[0], action.args[1]]];
      const setting = (name: string): Node[] => [option(options, name), ...after.filter((c) => c.name === name).flatMap((c) => c.args)].filter(Boolean);
      const only = setting("only").flatMap(names), except = setting("except").flatMap(names), has = (name: string) => after.some((c) => c.name === name) || Boolean(option(options, name));
      const labels = new Map(setting("parameters").flatMap((n) => held(n)?.items ?? []).map((i: Node) => [say(i.key), say(i.value)]));
      const label = (part: string) => labels.get(part) ?? singular(part).replaceAll("-", "_");
      for (const [name, target] of list) {
        const written = say(name), klass = handler(project, file, target, group, "");
        if (isString(target)) unclear(group);
        if (written === null || klass.kind !== "method") { problems.push({ text: "A resource route is not written out", file: file.path, line }); continue; }
        const cut = written.lastIndexOf("/") + 1, before = written.slice(0, cut); // "admin/tokens" has {token}, not {admin/token}
        const parts = written.slice(cut).split("."), last = parts.at(-1)!;
        const base = before + parts.map((p, i) => (i < parts.length - 1 ? `${p}/{${label(p)}}` : p)).join("/");
        const all = single ? [...SINGLE, ...(has("creatable") ? [["GET", "/create", "create"], ["POST", "", "store"]] : []), ...(has("creatable") || has("destroyable") ? [["DELETE", "", "destroy"]] : [])] : RESOURCE;
        for (const [method, uri, call] of all) {
          if ((api && ["create", "edit"].includes(call)) || (only.length && !only.includes(call)) || except.includes(call)) continue;
          push(method, (has("shallow") && uri.includes("*") ? before + last : base) + uri.replaceAll("*", label(last)), { kind: "method", klass: klass.klass, method: call });
        }
      }
      return;
    }
    if (!VERBS.has(action.name)) return;
    const several = action.name === "match", [uri, given] = several ? action.args.slice(1) : action.args, written = say(uri);
    // ["uses" => "PostController@index", "as" => "posts", "middleware" => "auth"], or with the function as the item without a name
    const named = held(given)?.kind === "array" && held(given).items.some((i: Node) => isString(i?.key)) ? given : null;
    const target = named ? option(named, "uses") ?? held(named).items.find((i: Node) => i && !i.key)?.value : given;
    if (named) attributes(["prefix", "middleware", "as", "namespace", "controller"].filter((n) => option(named, n)).map((name) => ({ name, args: [option(named, name)], node })));
    if (written === null) { problems.push({ text: "A route has an address that is not written out", file: file.path, line }); return; }
    const methods = several ? names(action.args[0]).map((m) => m.toUpperCase()) : [action.name.toUpperCase()];
    if (isString(held(target))) unclear(group);
    for (const method of methods) push(method, written, handler(project, file, held(target), group));
  };

  // Files that another file of routes loads are read there, with its prefix and middleware.
  const inner = new Set<string>();
  for (const file of own) {
    for (const node of walk(file.tree)) {
      const place = node.kind === "include" ? node.target : node.kind === "call" && text(node.what.offset) === "group" ? args(node).at(-1) : null;
      const written = place && project.literal(file, place), found = node.kind === "include" ? beside(file, written) : written;
      if (found) inner.add(posix.normalize(found).replace(/^\//, ""));
    }
  }
  // Laravel 11 and later name them in bootstrap/app.php, before that a service provider did.
  const app = project.files.find((f) => f.path === "bootstrap/app.php");
  for (const node of app ? walk(app.tree) : []) {
    if (node.kind !== "call" || text(node.what.offset) !== "withRouting") continue;
    const given = new Map<string, Node>(node.arguments.filter((a: Node) => a.kind === "namedargument").map((a: Node) => [a.name, a.value])), line = node.loc.start.line;
    const files = (name: string) => { const value = given.get(name); return value?.kind === "array" ? value.items.map((i: Node) => i.value) : value ? [value] : []; };
    for (const stack of ["web", "api"]) for (const one of files(stack)) {
      const place = project.literal(app!, one);
      if (place) load(place, start(stack, stack === "api" ? project.literal(app!, given.get("apiPrefix")) ?? "api" : ""), app!, line);
    }
    for (const name of ["then", "using"]) { const more = given.get(name); if (more?.kind === "closure") statements(app!, more.body.children, start("")); else if (more?.kind === "arrowfunc") expression(app!, more.body, start("")); }
  }
  for (const file of project.files) {
    if (own.includes(file) || file === app || !/Provider/.test(file.path)) continue;
    const done = new Set<Node>();
    for (const node of walk(file.tree)) {
      if (node.kind !== "expressionstatement" || done.has(node)) continue;
      const { root, calls } = chain(node.expression), group = isRoute(project, file, root) && calls.some((c) => c.name === "group");
      if (group) { for (const n of walk(node)) done.add(n); expression(file, node.expression, start("")); }
      else if (calls.length === 1 && calls[0].name === "loadRoutesFrom") { const place = project.literal(file, calls[0].args[0]); if (place) load(place, start(""), file, node.loc.start.line); }
    }
  }
  for (const late of [false, true]) for (const file of own) {
    if (loaded.has(file.path) || (!late && inner.has(file.path))) continue;
    const api = /api[^/]*\.php$/.test(file.path), says = api && [...walk(file.tree)].some((n) => /^\/?api(\/|$)/.test((n.kind === "call" && text(n.what.offset) === "prefix" ? project.literal(file, args(n)[0]) : n.kind === "entry" && n.key?.value === "prefix" ? project.literal(file, n.value) : null) ?? ""));
    // A service provider that says where these stand, in a way that was not read
    const by = project.files.find((f) => /Provider/.test(f.path) && !f.described && f.source.includes(file.path) && walk(f.tree).some((n) => n.kind === "call" && ["group", "loadRoutesFrom"].includes(text(n.what.offset)) && walk(n.arguments).some((s) => isString(s) && s.value.endsWith(file.path))));
    if (by) problems.push({ text: `${by.path} loads ${file.path} in a way that is not known here, so the addresses and controllers of its routes may be others`, file: file.path, line: 1 });
    load(file.path, start(api ? "api" : "web", api && !says ? "api" : ""), file, 1); // a file that writes "api" itself is loaded without it
  }
  return { routes, problems };
}

/** The facade Route, also under another name: use Illuminate\\Support\\Facades\\Route as Router. */
const isRoute = (project: Project, file: File, node: Node): boolean => text(node).split("\\").at(-1) === "Route" || (node?.kind === "name" && file.uses.get(text(node)) === "Illuminate\\Support\\Facades\\Route");

/** $router, whatever way it was asked for: app("router"), a parameter, or a name with that type. */
function isRouter(node: Node, vars: Map<string, Node>): boolean {
  if (node?.kind === "variable") { const held = vars.get(node.name); return node.name === "router" || (held !== undefined && held !== node && (held.kind === "router" || isRouter(held, vars))); }
  if (node?.kind === "propertylookup") return text(node.offset) === "router";
  if (node?.kind !== "call") return false;
  const given = args(node)[0];
  return ["app", "resolve", "make", "get"].includes(text(node.what.offset ?? node.what)) && (isString(given) ? given.value === "router" : given?.kind === "staticlookup" && /(^|\\)(Router|Registrar)$/.test(text(given.what)));
}

const join = (a: string, b: string): string => [a, b].map((p) => p.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/");

function handler(project: Project, file: File, node: Node, group: Group, method = "__invoke"): Route["handler"] {
  if (node?.kind === "closure" || node?.kind === "arrowfunc") return { kind: "closure", node };
  if (node?.kind === "staticlookup") return { kind: "method", klass: project.resolve(file, node.what), method };
  if (node?.kind === "array" && node.items.length === 2) {
    const [klass, name] = node.items.map((i: Node) => project.literal(file, i?.value, group.vars));
    if (klass && name) return { kind: "method", klass, method: name };
  }
  if (isString(node)) {
    if (group.controller && !node.value.includes("@")) return { kind: "method", klass: group.controller, method: node.value };
    const [klass, called] = node.value.replace(/^\\/, "").split("@"); // the style of Laravel 7 and older
    // The namespace of a group can be a whole one, or stand below the one of the controllers.
    const inside = group.namespace ? `${group.namespace.replace(/^\\/, "")}\\${klass}` : klass, root = "App\\Http\\Controllers\\";
    const found = [inside, `${root}${inside}`, klass].find((k) => project.classes.has(k));
    return { kind: "method", klass: found ?? (klass.includes("App\\") ? klass : /(^|\\)Controllers(\\|$)/.test(group.namespace ?? "") ? inside : `${root}${inside}`), method: called ?? method };
  }
  return { kind: "unknown", text: node?.loc?.source ?? "" };
}

export { studly };
