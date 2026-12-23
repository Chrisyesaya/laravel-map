// Follows the code behind a route and notes what it does, above all with which tables and columns.
//
// It walks through the statements with a rough idea of what each variable holds: a model, a query,
// a request. Nothing is executed. Where that idea ends, a step is marked as unsure instead of guessed.
import { args, isString, plural, snake, strings, studly, text, walk } from "./project.ts";
import type { File, Klass, Node, Project } from "./project.ts";
import { HOLE, readSql } from "./sql.ts";
import type { Ref } from "./sql.ts";
import type { Model, Relation, Route, Table } from "./schema.ts";

/** "sent" means that the answer of the API contains the column. */
export type Mode = "read" | "write" | "sent";
export interface Step {
  kind: "validate" | "auth" | "read" | "create" | "update" | "delete" | "if" | "else" | "loop" | "transaction" | "call" | "job" | "event" | "observer" | "mail" | "external" | "stop" | "respond" | "leave" | "unsure";
  text: string;
  table?: string;
  reads?: string[];
  writes?: string[];
  /** More tables of the same query. */
  also?: { table: string; reads: string[]; writes: string[] }[];
  sql?: string;
  file: string;
  line: number;
  steps?: Step[];
}
export interface Usage { read: Set<string>; write: Set<string>; sent: Set<string>; actions: Set<string> }
export interface Flow { steps: Step[]; tables: Map<string, Usage>; /** Tables that only the middleware uses. */ middleware: Map<string, Usage> }

/** Relations that are already loaded, with the columns when only some were asked for. */
type Loaded = Map<string, { only: string[] | null; loaded: Loaded }>;

/** What a variable holds, as far as it is known. */
type Value =
  | { is: "model"; model: Model; pending: Set<string>; loaded: Loaded; only: string[] | null; bound?: string }
  | { is: "models"; model: Model; loaded: Loaded; only: string[] | null }
  | { is: "row"; table: string; many: boolean; only: string[] | null; /** Every column of the result. */ fields?: Map<string, Ref[]>; /** Names that are not simply a column of the table. */ named?: Map<string, Ref[]> }
  | { is: "field"; refs: Ref[] }
  | { is: "connection"; name: string }
  | { is: "function"; node: Node; scope: Scope }
  | { is: "query"; table: string | null; model: Model | null; reads: Set<string>; notes: string[]; extra: Map<string, Set<string>>; with: string[]; names?: Map<string, string>; /** What was written, until all joins are known. */ later?: { part: "column" | "select" | "raw" | "rawSelect"; text: string }[]; named?: Map<string, Ref[]>; place?: string; only?: string[]; relation?: Relation; pivotOf?: Model; line: number }
  | { is: "object"; klass: string; props: Map<string, Value> }
  | { is: "request"; klass: string | null; rules: string[] | null }
  | { is: "array"; keys: string[] | null; items: Map<string, Value>; each?: Value; /** Has more keys, chosen while running. */ open?: boolean }
  | { is: "class"; klass: string }
  | { is: "text"; value: string }
  | { is: "resource"; klass: string; inner: Value }
  | { is: "query-builder-raw" }
  | { is: "other" };

const OTHER: Value = { is: "other" };
const one = (model: Model, loaded: Loaded = new Map(), only: string[] | null = null): Value & { is: "model" } => ({ is: "model", model, pending: new Set(), loaded, only });
const FILTERS = new Set(["where", "orWhere", "whereIn", "whereNotIn", "whereNull", "whereNotNull", "orWhereNull", "whereBetween", "whereDate", "whereMonth", "whereYear", "whereNot", "firstWhere",
  "orderBy", "orderByDesc", "groupBy", "having", "whereLike", "orWhereIn", "whereKeyNot", "whereJsonContains", "reorder", "whereTime", "whereDay", "orWhereNotNull", "distinct"]);
const READS = new Set(["get", "all", "first", "firstOrFail", "find", "findOrFail", "findMany", "paginate", "simplePaginate", "cursorPaginate", "cursor", "count", "exists", "doesntExist", "sum", "avg", "average", "max", "min",
  "pluck", "value", "chunk", "chunkById", "each", "eachById", "lazy", "lazyById", "sole", "firstWhere", "findOr", "firstOr", "implode"]);
const NUMBER = new Set(["sum", "avg", "average", "max", "min", "pluck", "value"]);
const ONE = new Set(["first", "firstOrFail", "find", "findOrFail", "sole", "firstWhere", "findOr", "firstOr"]);
const WRITES = new Set(["create", "insert", "insertGetId", "insertOrIgnore", "forceCreate", "createQuietly", "update", "updateQuietly", "upsert", "updateOrCreate", "updateOrInsert", "firstOrCreate", "delete", "forceDelete", "destroy", "increment", "decrement", "truncate",
  "save", "saveQuietly", "push", "restore", "touch", "sync", "attach", "detach", "syncWithoutDetaching", "toggle", "updateExistingPivot", "saveMany", "createMany", "saveOrFail", "updateOrFail", "deleteOrFail", "createOrFirst"]);
const RAW = new Set(["whereRaw", "orWhereRaw", "selectRaw", "orderByRaw", "havingRaw", "groupByRaw", "fromRaw", "fromSub", "joinSub", "union", "unionAll"]);
/** Methods that hand back what they were called on. */
const SAME = new Set(["fresh", "refresh", "tap", "makeHidden", "makeVisible", "append", "withoutRelations", "unique", "values", "filter", "sortBy", "sortByDesc", "reverse", "take", "reject", "loadMissing", "all", "toArray", "sort", "slice", "keyBy", "groupBy", "concat", "merge", "collect", "onQueue", "onConnection", "delay", "afterCommit"]);
const EVENTS: Record<string, string[]> = { create: ["saving", "creating", "created", "saved"], update: ["saving", "updating", "updated", "saved"], delete: ["deleting", "deleted"] };
const DEPTH = 10;

class Scope {
  vars = new Map<string, Value>();
  self: Value | null;
  klass: Klass | null;
  file: File;
  returned: Value = OTHER;
  /** The method that answers the request, so that its return is an answer. */
  top = false;
  /** Inside a condition or loop, where a return ends more than itself. */
  depth = 0;
  constructor(file: File, klass: Klass | null, self: Value | null) { this.file = file; this.klass = klass; this.self = self; }
  copy(): Scope { const next = new Scope(this.file, this.klass, this.self); next.vars = new Map(this.vars); next.depth = 0; return next; }
}

export class Tracer {
  project: Project;
  tables: Map<string, Table>;
  models: Map<string, Model>;
  bindings = new Map<string, string>();
  listeners = new Map<string, string[]>();
  /** Short names of middleware, and what runs before every route of a group. */
  private aliases = new Map<string, string>();
  /** The names that a query of a model gives to its results. */
  private named = new WeakMap<Loaded, Map<string, Ref[]>>();
  private groups = new Map<string, { first: string[]; last: string[] }>();
  private steps: Step[] = [];
  private usage = new Map<string, Usage>();
  private stack: string[] = [];
  /** While a resource shapes the answer, what it reads is also sent. */
  private sending = false;

  constructor(project: Project, tables: Map<string, Table>, models: Map<string, Model>) {
    this.project = project;
    this.tables = tables;
    this.models = models;
    this.readProviders();
    this.readMiddleware();
  }

  /** Interfaces bound to classes, and listeners of events. */
  private readProviders(): void {
    for (const file of this.project.files) {
      for (const node of walk(file.tree)) {
        if (node.kind === "call" && ["bind", "singleton", "scoped", "bindIf"].includes(text(node.what.offset))) {
          const [a, b] = args(node);
          if (a?.kind === "staticlookup" && b?.kind === "staticlookup") this.bindings.set(this.project.resolve(file, a.what), this.project.resolve(file, b.what));
        }
        if (node.kind === "property" && text(node.name) === "listen" && node.value?.kind === "array") {
          for (const { key, value } of node.value.items) {
            if (key?.kind !== "staticlookup") continue;
            const list = [...walk(value)].filter((n) => n.kind === "staticlookup").map((n) => this.project.resolve(file, n.what));
            this.listeners.set(this.project.resolve(file, key.what), list);
          }
        }
      }
    }
    for (const klass of this.project.classes.values()) { // Laravel finds these by the type of handle()
      if (!/\\Listeners\\/.test(klass.name)) continue;
      const type = this.project.method(klass.name, "handle")?.node.arguments[0]?.type;
      if (type?.kind !== "name") continue;
      const event = this.project.resolve(klass.file, type), known = this.listeners.get(event) ?? [];
      if (!known.includes(klass.name)) this.listeners.set(event, [...known, klass.name]);
    }
  }

  /** Middleware of Laravel 11 and later stands in bootstrap/app.php, before that in app/Http/Kernel.php. */
  private readMiddleware(): void {
    const group = (name: string) => { const g = this.groups.get(name) ?? { first: [], last: [] }; this.groups.set(name, g); return g; };
    const names = (file: File, node: Node) => [...walk(node)].filter((n) => n.kind === "staticlookup" && text(n.offset) === "class").map((n) => this.project.resolve(file, n.what));
    const pairs = (file: File, node: Node) => { for (const item of node?.items ?? []) if (isString(item?.key) && item.value.kind === "staticlookup") this.aliases.set(item.key.value, this.project.resolve(file, item.value.what)); };
    for (const file of this.project.files.filter((f) => f.path === "bootstrap/app.php" || f.path.endsWith("Http/Kernel.php"))) {
      for (const node of walk(file.tree)) {
        if (node.kind === "property" && ["routeMiddleware", "middlewareAliases"].includes(text(node.name))) pairs(file, node.value);
        if (node.kind === "property" && text(node.name) === "middlewareGroups") for (const item of node.value.items) if (isString(item.key)) group(item.key.value).last.push(...names(file, item.value));
        if (node.kind === "property" && text(node.name) === "middleware" && file.path.endsWith("Kernel.php")) for (const g of ["api", "web"]) group(g).first.unshift(...names(file, node.value));
        if (node.kind !== "call" || node.what.kind !== "propertylookup") continue;
        const method = text(node.what.offset), given = node.arguments as Node[];
        if (method === "alias") pairs(file, given[0]);
        if (method === "api" || method === "web") for (const a of given) if (a.kind === "namedargument" && ["append", "prepend"].includes(a.name)) group(method)[a.name === "append" ? "last" : "first"].push(...names(file, a.value));
        if (method === "append" || method === "prepend") for (const g of ["api", "web"]) group(g)[method === "append" ? "last" : "first"].push(...names(file, given));
        if ((method === "appendToGroup" || method === "prependToGroup") && isString(given[0])) group(given[0].value)[method === "appendToGroup" ? "last" : "first"].push(...names(file, given.slice(1)));
      }
    }
  }

  private middleware(route: Route): void {
    const g = this.groups.get(/api[^/]*\.php$/.test(route.file.path) ? "api" : "web") ?? { first: [], last: [] };
    const list = [...g.first, ...g.last].map((klass) => ({ klass, label: short(klass) }));
    for (const written of route.middleware) list.push({ klass: this.aliases.get(written.split(":")[0]) ?? written, label: written });
    const plain: string[] = [];
    for (const { klass, label } of list) {
      const found = this.project.method(klass, "handle");
      if (!found) { plain.push(label); continue; }
      const self = this.make(klass, []), scope = new Scope(found.owner.file, found.owner, self);
      scope.top = true;
      const steps = this.inside(() => { this.parameters(found.node, scope, []); this.body(found.node, scope); }).filter((s) => s.kind !== "respond"); // the last answer is that of the API
      if (steps.length) this.step({ kind: "auth", text: label, steps }, found.owner.file, found.node.loc.start.line);
    }
    if (plain.length) this.step({ kind: "auth", text: plain.join(", ") }, route.file, route.line);
  }

  trace(route: Route): Flow {
    this.steps = [];
    this.usage = new Map();
    this.stack = [];
    this.middleware(route);
    const before = this.usage;
    this.usage = new Map();
    const { handler } = route;
    if (handler.kind === "closure") {
      const scope = new Scope(route.file, null, null);
      this.parameters(handler.node, scope, [], route);
      scope.top = true;
      this.body(handler.node, scope);
      if (handler.node.kind === "arrowfunc") this.respond(scope.returned);
    } else if (handler.kind === "method") {
      const found = this.project.method(handler.klass, handler.method);
      if (!found) this.step({ kind: "unsure", text: `${short(handler.klass)}::${handler.method}() was not found in the project` }, route.file, route.line);
      else {
        const self = this.make(handler.klass, []);
        this.run(found, self, [], route);
      }
    } else this.step({ kind: "unsure", text: `The handler is not written out: ${handler.text}` }, route.file, route.line);
    return { steps: this.steps, tables: this.usage, middleware: new Map([...before].filter(([name]) => !this.usage.has(name))) };
  }

  // -- noting ----------------------------------------------------------------
  private step(step: Omit<Step, "file" | "line">, file: File, line: number): Step {
    const full = { ...step, file: file.path, line };
    this.steps.push(full);
    return full;
  }
  private at(step: Omit<Step, "file" | "line">, scope: Scope, node: Node): Step { return this.step(step, scope.file, node.loc?.start.line ?? 0); }
  private unsure(message: string, scope: Scope, node: Node): void { this.at({ kind: "unsure", text: message }, scope, node); }

  private inside(work: () => void): Step[] {
    const outer = this.steps;
    this.steps = [];
    try { work(); return this.steps; } finally { this.steps = outer; }
  }

  private use(table: string, mode: Mode, columns: Iterable<string>, action?: string): string[] {
    const usage = this.usage.get(table) ?? { read: new Set(), write: new Set(), sent: new Set(), actions: new Set() };
    this.usage.set(table, usage);
    const known = this.tables.get(table), kept: string[] = [];
    for (const column of columns) {
      if (known && !known.inferred && !known.columns.has(column)) continue;
      usage[mode].add(column);
      kept.push(column);
    }
    if (known?.inferred) for (const name of kept) if (!known.columns.has(name)) known.columns.set(name, { name, type: "", nullable: false, references: null });
    if (action) usage.actions.add(action);
    return kept;
  }

  /** A step that touches a table, with the columns that the table really has. */
  private data(kind: "read" | "create" | "update" | "delete", table: string, message: string, reads: Iterable<string>, writes: Iterable<string>, scope: Scope, node: Node): void {
    const asked = [...new Set(reads)], written = [...new Set(writes)];
    const known = this.known(table);
    this.at({ kind, text: message, table, reads: this.use(table, "read", asked, kind), writes: this.use(table, "write", written, kind) }, scope, node);
    if (!known.inferred) {
      const strange = [...asked, ...written].filter((c) => !known.columns.has(c) && c !== "*" && c !== "pivot");
      if (strange.length) this.unsure(`${table} has no column ${[...new Set(strange)].join(", ")} according to the migrations`, scope, node);
    }
  }

  /** The answer holds every column of a model that is not hidden, and the relations it has loaded. */
  /** A table that no migration makes is still a table. Its columns are the ones that the code names. */
  private known(name: string, place = ""): Table {
    const found = this.tables.get(name);
    if (found) { if (place && !found.place) found.place = place; return found; }
    const made: Table = { name, columns: new Map(), file: "", line: 0, inferred: true, place };
    this.tables.set(name, made);
    return made;
  }

  private respond(value: Value): void {
    if (value.is === "model" || value.is === "models") this.sent(value.model, value.loaded, value.only);
    else if (value.is === "field") for (const { table, column } of value.refs) this.use(table, "sent", [column]);
    else if (value.is === "row" && value.fields) for (const { table, column } of [...value.fields.values()].flat()) this.use(table, "sent", [column]);
    else if (value.is === "row" && value.named?.size) { this.respond({ is: "field", refs: [...value.named.values()].flat() }); if (!value.only) this.use(value.table, "sent", this.tables.get(value.table)?.columns.keys() ?? []); }
    else if (value.is === "row") this.use(value.table, "sent", value.only ?? this.tables.get(value.table)?.columns.keys() ?? []);
    else if (value.is === "array") { for (const item of value.items.values()) this.respond(item); if (value.each) this.respond(value.each); }
  }
  private sent(model: Model, loaded: Loaded, only: string[] | null): void {
    const all = only ?? [...(this.tables.get(model.table)?.columns.keys() ?? [])];
    this.use(model.table, "sent", all.filter((c) => !model.hidden.includes(c)));
    for (const [name, entry] of loaded) {
      const target = this.models.get(model.relations.get(name)?.model ?? "");
      if (target) this.sent(target, entry.loaded, entry.only);
    }
  }

  private answer(node: Node): string {
    const calls = [...walk(node)].filter((n) => n.kind === "call"), name = (n: Node) => text(n.what.offset ?? n.what);
    if (calls.some((c) => name(c) === "noContent")) return "Answer 204, without content";
    const json = calls.find((c) => name(c) === "json" || name(c) === "response"), code = json && args(json)[1];
    if (code) return `Answer ${source(code)}`;
    if (calls.some((c) => ["redirect", "back", "to_route"].includes(name(c)))) return "Redirect";
    if (calls.some((c) => name(c) === "view")) return "Answer with a page";
    // The code of the answer is known only where the answer is made.
    if (node.kind === "variable") return `Answer with $${node.name}`;
    if (!json && calls[0]) return `Answer from ${name(calls[0])}()`;
    return "Answer 200";
  }

  // -- calling ---------------------------------------------------------------
  private make(klass: string, given: Value[]): Value {
    const real = this.bindings.get(klass) ?? this.onlyImplementation(klass) ?? klass;
    const props = new Map<string, Value>(), self: Value = { is: "object", klass: real, props };
    const constructor = this.project.method(real, "__construct");
    if (constructor) {
      const scope = new Scope(constructor.owner.file, constructor.owner, self);
      this.parameters(constructor.node, scope, given);
      for (const parameter of constructor.node.arguments) {
        if (parameter.flags) props.set(text(parameter.name), scope.vars.get(text(parameter.name)) ?? OTHER);
      }
      if (this.stack.length < DEPTH && !this.stack.includes(`${real}::__construct`)) {
        this.stack.push(`${real}::__construct`);
        this.inside(() => this.body(constructor.node, scope));
        this.stack.pop();
      }
    }
    return self;
  }

  /** The value of a constant such as self::TABLE. */
  private constant(klass: string, name: string): Value {
    for (const owner of this.project.ancestry(klass)) {
      for (const statement of owner.node.body) {
        const found = statement.kind === "classconstant" && statement.constants.find((c: Node) => text(c.name) === name);
        if (found) return this.eval(found.value, new Scope(owner.file, owner, null));
      }
    }
    return OTHER;
  }

  private http(owner: Value, name: string, given: Node[], scope: Scope, node: Node): Value {
    if (!["get", "post", "put", "patch", "delete", "send"].includes(name)) { given.forEach((a) => this.eval(a, scope)); return owner; }
    const url = this.eval(given[0], scope);
    this.at({ kind: "external", text: `${name.toUpperCase()} ${url.is === "text" ? url.value.replaceAll(HOLE, "…") : source(given[0])}` }, scope, node);
    return OTHER;
  }

  private onlyImplementation(name: string): string | null {
    const klass = this.project.classes.get(name);
    if (!klass || (klass.node.kind !== "interface" && !klass.node.isAbstract)) return null;
    const found = [...this.project.classes.values()].filter((k) => k.interfaces.includes(name) || k.parent === name);
    return found.length === 1 ? found[0].name : null;
  }

  private run(found: { owner: Klass; node: Node }, self: Value | null, given: Value[], route?: Route): Value {
    const id = `${found.owner.name}::${text(found.node.name)}`;
    if (this.stack.includes(id) || this.stack.length >= DEPTH) return OTHER;
    this.stack.push(id);
    const scope = new Scope(found.owner.file, found.owner, self), before = this.steps.length;
    scope.top = Boolean(route);
    this.parameters(found.node, scope, given, route);
    this.body(found.node, scope);
    this.stack.pop();
    // Conditions that only leave a helper matter when something else happens in it.
    const idle = (steps: Step[]): boolean => steps.every((s) => s.kind === "leave" || (["if", "else", "loop"].includes(s.kind) && idle(s.steps ?? [])));
    if (!route && idle(this.steps.slice(before))) this.steps.length = before;
    return scope.returned.is === "other" ? this.typed(found.owner.file, found.node.type) ?? OTHER : scope.returned;
  }

  private typed(file: File, type: Node): Value | null {
    if (type?.kind !== "name") return null;
    const name = this.project.resolve(file, type), model = this.models.get(name);
    if (model) return one(model);
    if (name === "Illuminate\\Http\\Request") return { is: "request", klass: null, rules: null };
    if (this.project.is(name, "FormRequest")) return { is: "request", klass: name, rules: null };
    if (this.project.classes.has(name)) return this.make(name, []);
    return null;
  }

  private parameters(method: Node, scope: Scope, given: Value[], route?: Route): void {
    const bound = [...(route?.uri.matchAll(/\{(\w+)(?::(\w+))?\??\}/g) ?? [])];
    method.arguments.forEach((parameter: Node, i: number) => {
      const name = text(parameter.name);
      const known = given[i];
      let value = known && known.is !== "other" ? known : this.typed(scope.file, parameter.type) ?? known ?? OTHER;
      if (route && value.is === "model") {
        const hit = bound.find(([, n]) => n === name || n === snake(name));
        if (hit) {
          const key = hit[2] ?? this.routeKey(value.model);
          this.data("read", value.model.table, `Find the ${name} from the address, or answer 404`, [key, ...(value.model.softDeletes ? ["deleted_at"] : [])], [], scope, parameter);
          value = { ...value, bound: key };
        }
      }
      if (route && value.is === "request" && value.klass) value = this.validate(value, scope, parameter);
      scope.vars.set(name, value);
    });
  }

  private routeKey(model: Model): string {
    const method = this.project.method(model.klass.name, "getRouteKeyName");
    const found = method && [...walk(method.node.body)].find((n) => n.kind === "return" && isString(n.expr));
    return found ? found.expr.value : model.key;
  }

  // -- requests --------------------------------------------------------------
  private validate(request: Value & { is: "request" }, scope: Scope, node: Node): Value {
    const rules = this.project.method(request.klass!, "rules");
    const allowed = this.project.method(request.klass!, "authorize");
    if (allowed) this.run(allowed, request, []);
    const found = rules && [...walk(rules.node.body)].find((n) => n.kind === "return" && n.expr?.kind === "array");
    if (!found) { if (rules) this.unsure(`The rules of ${short(request.klass!)} are put together while running`, scope, node); return request; }
    return { ...request, rules: this.rules(found.expr, new Scope(rules.owner.file, rules.owner, request), short(request.klass!)) };
  }

  private rules(list: Node, scope: Scope, name: string): string[] {
    const keys = list.items.map((i: Node) => i?.key).filter(isString).map((k: Node) => k.value as string);
    this.at({ kind: "validate", text: `${name ? `${name}: ` : ""}${keys.filter((k: string) => !k.includes("*")).join(", ")}` }, scope, list);
    for (const item of list.items) {
      const field = isString(item?.key) ? item.key.value.split(".").at(-1) : "";
      const lookup = (table: string, column: string | undefined, rule: string) => {
        const owner = this.models.get(table)?.table ?? table;
        this.data("read", owner, `Check that ${field} ${rule === "unique" ? "is not taken yet" : "exists"}`, [column || field], [], scope, item);
      };
      for (const node of walk(item.value)) {
        for (const rule of isString(node) ? node.value.split("|") : []) {
          const [, kind, rest] = /^(exists|unique):(.+)$/.exec(rule) ?? [];
          if (kind) { const [table, column] = rest.split(","); lookup(table, column, kind); }
        }
        if (node.kind === "call" && node.what.kind === "staticlookup" && text(node.what.what) === "Rule" && ["exists", "unique"].includes(text(node.what.offset))) {
          const [table, column] = args(node);
          const target = isString(table) ? table.value : table?.kind === "staticlookup" ? this.project.resolve(scope.file, table.what) : null;
          if (target) lookup(target, isString(column) ? column.value : undefined, text(node.what.offset));
        }
      }
    }
    return [...new Set(keys.map((k: string) => k.split(".")[0]))] as string[];
  }

  // -- statements ------------------------------------------------------------
  private body(method: Node, scope: Scope): void {
    if (method.kind === "arrowfunc") scope.returned = this.eval(method.body, scope);
    else this.statement(method.body, scope);
  }

  private statement(node: Node, scope: Scope): void {
    if (!node) return;
    switch (node.kind) {
      case "block": for (const child of node.children) this.statement(child, scope); return;
      case "expressionstatement": this.eval(node.expression, scope); return;
      case "echo": node.expressions.forEach((e: Node) => this.eval(e, scope)); return;
      case "return": {
        if (scope.top && node.expr?.kind === "call" && node.expr.what.kind === "variable" && node.expr.what.name === "next") { // middleware lets the request pass
          if (scope.depth) this.at({ kind: "leave", text: "Let the request pass" }, scope, node);
          return;
        }
        const value = node.expr ? this.eval(node.expr, scope) : OTHER;
        if (scope.returned.is === "other") scope.returned = value;
        if (scope.top) { this.at({ kind: "respond", text: node.expr ? this.answer(node.expr) : "Answer 200, empty" }, scope, node); this.respond(value); }
        else if (scope.depth) this.at({ kind: "leave", text: "Skip the rest of this part" }, scope, node);
        return;
      }
      case "if": this.branch(node, scope); return;
      case "switch": {
        this.eval(node.test, scope);
        for (const one of node.body.children) {
          const steps = this.inside(() => one.body && this.statement(one.body, scope));
          if (steps.length) this.at({ kind: "if", text: one.test ? `${source(node.test)} is ${source(one.test)}` : "otherwise", steps }, scope, one);
        }
        return;
      }
      case "foreach": {
        const list = this.eval(node.source, scope), item = this.element(list);
        const steps = this.inside(() => {
          if (node.value.kind === "variable") scope.vars.set(node.value.name, item);
          this.statement(node.body, scope);
        });
        if (steps.length) this.at({ kind: "loop", text: `for each of ${source(node.source)}`, steps }, scope, node);
        return;
      }
      case "for": case "while": case "do": {
        const steps = this.inside(() => { [node.init, node.test, node.increment].flat().filter(Boolean).forEach((e: Node) => this.eval(e, scope)); this.statement(node.body, scope); });
        if (steps.length) this.at({ kind: "loop", text: `while ${source([node.test].flat()[0])}`, steps }, scope, node);
        return;
      }
      case "try": {
        this.statement(node.body, scope);
        for (const handler of node.catches) {
          const steps = this.inside(() => this.statement(handler.body, scope));
          if (steps.length) this.at({ kind: "if", text: `${handler.what.map((w: Node) => short(text(w))).join(" or ")} is thrown`, steps }, scope, handler);
        }
        if (node.always) this.statement(node.always, scope);
        return;
      }
      case "throw": this.eval(node, scope); return;
      default: this.eval(node, scope);
    }
  }

  private branch(node: Node, scope: Scope): void {
    this.eval(node.test, scope);
    scope.depth++;
    const yes = this.inside(() => this.statement(node.body, scope));
    const no = node.alternate ? this.inside(() => this.statement(node.alternate, scope)) : [];
    scope.depth--;
    if (yes.length || no.length) this.at({ kind: "if", text: source(node.test), steps: yes }, scope, node);
    if (no.length) {
      if (node.alternate.kind === "if") this.steps.push(...no); // elseif reads as its own condition
      else this.at({ kind: "else", text: "otherwise", steps: no }, scope, node.alternate);
    }
  }

  private element(list: Value): Value {
    if (list.is === "models") return one(list.model, list.loaded, list.only);
    if (list.is === "row") return { ...list, many: false };
    if (list.is === "array") return list.each ?? [...list.items.values()][0] ?? OTHER;
    return OTHER;
  }

  // -- expressions -----------------------------------------------------------
  private eval(node: Node, scope: Scope): Value {
    if (!node || typeof node !== "object") return OTHER;
    switch (node.kind) {
      case "string": case "nowdoc": return { is: "text", value: node.value };
      case "encapsed": return { is: "text", value: node.value.map((part: Node) => { const v = this.eval(part.expression ?? part, scope); return v.is === "text" ? v.value : HOLE; }).join("") };
      case "encapsedpart": return this.eval(node.expression, scope);
      case "cast": return this.eval(node.expr, scope);
      case "variable": return node.name === "this" ? scope.self ?? OTHER : scope.vars.get(node.name) ?? OTHER;
      case "assign": return this.assign(node, scope);
      case "call": return this.call(node, scope);
      case "propertylookup": case "nullsafepropertylookup": {
        const owner = this.eval(node.what, scope), name = this.member(node.offset, scope);
        return name ? this.property(owner, name, scope, node) : OTHER;
      }
      case "offsetlookup": {
        const list = this.eval(node.what, scope);
        if (node.offset) this.eval(node.offset, scope);
        if (list.is === "array") return (isString(node.offset) ? list.items.get(node.offset.value) : undefined) ?? (isString(node.offset) ? OTHER : this.element(list));
        return list.is === "models" || (list.is === "row" && list.many) ? this.element(list) : OTHER;
      }
      case "staticlookup": return text(node.offset) === "class" ? { is: "class", klass: this.className(node.what, scope) } : this.constant(this.className(node.what, scope), text(node.offset));
      case "new": {
        const given = args(node).map((a) => this.eval(a, scope));
        if (node.what.kind === "class") return OTHER;
        const klass = this.className(node.what, scope), model = this.models.get(klass);
        if (model) { const fresh: Value = { is: "model", model, loaded: new Map(), only: null, pending: new Set(given[0]?.is === "array" ? given[0].keys ?? [] : []), bound: "new" }; return fresh; }
        if (this.project.is(klass, "JsonResource")) return this.resource(klass, given[0] ?? OTHER, scope, node);
        return this.project.classes.has(klass) ? this.make(klass, given) : OTHER;
      }
      case "array": {
        const items = new Map<string, Value>(), keys: string[] = [];
        let each: Value | undefined, complete = true;
        for (const item of node.items) {
          if (!item) continue;
          const value = this.eval(item.value, scope);
          if (item.key) this.eval(item.key, scope);
          if (item.unpack) { if (value.is === "array" && value.keys) keys.push(...value.keys); else complete = false; }
          else if (isString(item.key)) { keys.push(item.key.value); items.set(item.key.value, value); }
          else if (item.key) complete = false;
          else each ??= value;
        }
        return { is: "array", keys: complete || keys.length ? keys : null, items, each, open: !complete };
      }
      case "closure": case "arrowfunc": return { is: "function", node, scope }; // runs only when something calls it
      case "retif": {
        const test = this.eval(node.test, scope), a = node.trueExpr ? this.eval(node.trueExpr, scope) : test, b = this.eval(node.falseExpr, scope);
        return a.is === "other" || (a.is === "text" && b.is !== "text" && b.is !== "other") ? b : a.is === "text" && b.is === "text" && a.value !== b.value ? { is: "text", value: longer(a.value, b.value) } : a;
      }
      case "bin": {
        const a = this.eval(node.left, scope), b = this.eval(node.right, scope);
        if (node.type === "??" || node.type === "?:") return a.is === "other" || (a.is === "text" && b.is === "field") ? b : a;
        if (node.type === "." && (a.is === "text" || b.is === "text")) return { is: "text", value: [a, b].map((v) => (v.is === "text" ? v.value : HOLE)).join("") };
        if (node.type === "+" && a.is === "array" && b.is === "array") return { is: "array", keys: a.keys || b.keys ? [...(a.keys ?? []), ...(b.keys ?? [])] : null, open: a.open || b.open || !a.keys || !b.keys, items: new Map([...b.items, ...a.items]) };
        return merged([a, b]);
      }
      case "match": {
        this.eval(node.cond, scope);
        for (const arm of node.arms) {
          const steps = this.inside(() => this.eval(arm.body, scope));
          if (steps.length) this.at({ kind: "if", text: arm.conds ? `${source(node.cond)} is ${arm.conds.map(source).join(" or ")}` : "otherwise", steps }, scope, arm);
        }
        return OTHER;
      }
      case "throw": this.eval(node.what, scope); this.at({ kind: "stop", text: `Throw ${node.what.kind === "new" ? short(text(node.what.what)) : source(node.what)}` }, scope, node); return OTHER;
      default: {
        for (const [key, value] of Object.entries(node)) {
          if (key === "loc") continue;
          for (const child of [value].flat()) if ((child as Node)?.kind) this.eval(child, scope);
        }
        return OTHER;
      }
    }
  }

  private className(node: Node, scope: Scope): string {
    const written = text(node);
    if (node.kind === "selfreference" || node.kind === "staticreference" || written === "self" || written === "static") return scope.klass?.name ?? "";
    if (node.kind === "parentreference") return scope.klass?.parent ?? "";
    return this.project.resolve(scope.file, node);
  }

  private assign(node: Node, scope: Scope): Value {
    const value = this.eval(node.right, scope), { left } = node;
    if (left.kind === "variable") {
      if (node.operator === ".=") {
        const before = this.eval(left, scope);
        if (before.is === "text") scope.vars.set(left.name, { is: "text", value: before.value + (value.is === "text" ? value.value : HOLE) });
      } else if (node.operator === "=" || node.operator === "??=") scope.vars.set(left.name, value); else this.eval(left, scope);
    } else if (left.kind === "propertylookup") {
      const owner = this.eval(left.what, scope), name = this.member(left.offset, scope);
      if (!name) return value;
      if (owner.is === "model") owner.pending.add(name);
      else if (owner.is === "row") (owner.named ??= new Map()).set(name, value.is === "field" ? value.refs : []);
      else if (owner.is === "object") owner.props.set(name, value);
    } else if (left.kind === "offsetlookup" && left.what.kind === "variable") { // $lines[] = [...] or $data['x'] = ...
      const list = scope.vars.get(left.what.name);
      if (list?.is === "array") {
        if (left.offset && !isString(left.offset)) { this.eval(left.offset, scope); list.open = true; list.each ??= value; }
        else if (!left.offset) list.each = value;
        else if (isString(left.offset)) { list.keys?.push(left.offset.value); list.items.set(left.offset.value, value); }
      }
    } else if (left.kind === "list" || left.kind === "array") {
      for (const item of left.items) if (item?.value?.kind === "variable") scope.vars.set(item.value.name, value.is === "array" && isString(item.key) ? value.items.get(item.key.value) ?? OTHER : OTHER);
    }
    return value;
  }

  /** The name after "->", also when it stands in a variable. */
  private member(offset: Node, scope: Scope): string | null {
    if (offset?.kind === "identifier") return text(offset);
    const value = this.eval(offset?.kind === "encapsedpart" ? offset.expression : offset, scope);
    return value.is === "text" && !value.value.includes(HOLE) ? value.value : null;
  }

  private property(owner: Value, name: string, scope: Scope, node: Node): Value {
    if (owner.is === "resource") return this.property(owner.inner, name, scope, node);
    if (owner.is === "object") return owner.props.get(name) ?? this.declared(owner.klass, name) ?? OTHER;
    const touch = (table: string) => { this.use(table, "read", [name]); if (this.sending) this.use(table, "sent", [name]); };
    if (owner.is === "row") {
      const named = owner.named?.get(name);
      if (named) { if (this.sending) for (const { table, column } of named) this.use(table, "sent", [column]); return named.length ? { is: "field", refs: named } : OTHER; }
      if (owner.fields) return owner.fields.has(name) ? { is: "field", refs: owner.fields.get(name)! } : OTHER;
      if (owner.only) return OTHER; // it was not asked for, so the code adds it
      touch(owner.table);
      return { is: "field", refs: [{ table: owner.table, column: name }] };
    }
    if (owner.is !== "model") return OTHER;
    const { model } = owner, relation = model.relations.get(name);
    if (relation) {
      const target = this.models.get(relation.model);
      if (!target) { this.unsure(`The relation ${name} can lead to several tables`, scope, node); return OTHER; }
      if (!owner.loaded.has(name)) { // the first use runs a query, later ones do not
        this.relationRead(model, relation, target, `Load ${name}`, scope, node);
        owner.loaded.set(name, { only: null, loaded: new Map() });
      }
      const { loaded, only } = owner.loaded.get(name)!;
      return relation.many ? { is: "models", model: target, loaded, only } : one(target, loaded, only);
    }
    const given = this.named.get(owner.loaded)?.get(name);
    if (given) { if (this.sending) for (const { table, column } of given) this.use(table, "sent", [column]); return given.length ? { is: "field", refs: given } : OTHER; }
    const accessor = this.project.method(model.klass.name, `get${studly(name)}Attribute`) ?? (this.tables.get(model.table)?.columns.has(name) ? null : this.project.method(model.klass.name, camel(name)));
    if (accessor) { this.run(accessor, owner, []); return OTHER; }
    const table = this.tables.get(model.table);
    if (!table || table.inferred || table.columns.has(name)) { touch(model.table); return { is: "field", refs: [{ table: model.table, column: name }] }; }
    else if (!["pivot", "exists", "wasRecentlyCreated"].includes(name) && !/_(count|sum|exists|avg)/.test(name)) this.unsure(`$${name} is not a column of ${model.table}, a relation or an accessor`, scope, node);
    return OTHER;
  }

  private declared(klass: string, name: string): Value | null {
    for (const owner of this.project.ancestry(klass)) {
      for (const statement of owner.node.body) {
        if (statement.kind === "propertystatement" && statement.properties.some((p: Node) => text(p.name) === name)) return this.typed(owner.file, statement.properties[0].type);
      }
    }
    return null;
  }

  /** Reading a relation uses the key on one side, and for many to many the table in between. */
  private relationRead(model: Model, relation: Relation, target: Model, message: string, scope: Scope, node: Node, reads: string[] = []): void {
    if (relation.kind === "belongsTo") {
      this.use(model.table, "read", relation.keys);
      this.data("read", target.table, message, [target.key, ...reads], [], scope, node);
    } else if (relation.pivot) {
      this.data("read", relation.pivot, `${message}: which ones belong together`, relation.keys, [], scope, node);
      this.data("read", target.table, message, [target.key, ...reads], [], scope, node);
    } else this.data("read", target.table, message, [...relation.keys, ...reads], [], scope, node);
  }

  // -- calls -----------------------------------------------------------------
  private call(node: Node, scope: Scope): Value {
    const { what } = node;
    if (what.kind === "name") return this.fn(what.name.replace(/^\\/, ""), node, scope);
    if (what.kind === "staticlookup") return this.static(node, scope);
    if (what.kind !== "propertylookup" && what.kind !== "nullsafepropertylookup") {
      const held = this.eval(what, scope), given = args(node).map((a) => this.eval(a, scope));
      return held.is === "function" ? this.call1(held, given) : OTHER;
    }
    const owner = this.eval(what.what, scope), name = text(what.offset);
    // response()->json($order) sends the order
    if (name === "json" && what.what.kind === "call" && text(what.what.what) === "response") { const [body, ...rest] = args(node).map((a) => this.eval(a, scope)); return rest.length >= 0 ? body ?? OTHER : OTHER; }
    return this.on(owner, name, node, scope);
  }

  private call1(value: Value & { is: "function" }, given: Value[]): Value {
    if (this.stack.length >= DEPTH) return OTHER;
    this.stack.push("{closure}");
    const result = this.closure(value.node, value.scope, given);
    this.stack.pop();
    return result;
  }

  private closure(node: Node, scope: Scope, given: Value[]): Value {
    if (node?.kind === "variable") { const held = this.eval(node, scope); return held.is === "function" ? this.call1(held, given) : OTHER; }
    if (node?.kind !== "closure" && node?.kind !== "arrowfunc") return OTHER;
    const inner = scope.copy();
    inner.top = false;
    node.arguments.forEach((p: Node, i: number) => inner.vars.set(text(p.name), given[i] ?? this.typed(scope.file, p.type) ?? OTHER));
    this.body(node, inner);
    return inner.returned;
  }

  private fn(name: string, node: Node, scope: Scope): Value {
    const given = args(node);
    if (name === "abort" || name === "abort_if" || name === "abort_unless") {
      const [test, code] = name === "abort" ? [null, given[0]] : given;
      if (test) this.eval(test, scope);
      const stop: Omit<Step, "file" | "line"> = { kind: "stop", text: `Stop with ${source(code)}` };
      if (!test) this.at(stop, scope, node);
      else this.at({ kind: "if", text: name === "abort_if" ? source(test) : `not (${source(test)})`, steps: this.inside(() => this.at(stop, scope, node)) }, scope, node);
      return OTHER;
    }
    if (name === "event" || name === "broadcast") { this.event(given[0], scope, node); return OTHER; }
    if (name === "dispatch" || name === "dispatch_sync") { const job = this.eval(given[0], scope); if (job.is === "object") this.job(job, scope, node); return OTHER; }
    if ((name === "app" || name === "resolve") && given[0]?.kind === "staticlookup") return this.make(this.className(given[0].what, scope), []);
    if (name === "request" && !given.length) return { is: "request", klass: null, rules: null };
    if (name === "tap") { const value = this.eval(given[0], scope); this.closure(given[1], scope, [value]); return value; }
    if (name === "collect") return this.eval(given[0], scope);
    if (name === "auth" && !given.length) return { is: "class", klass: "Auth" };
    if (name === "array_merge" || name === "compact") {
      if (name === "compact") return { is: "array", keys: given.flatMap(strings), items: new Map() };
      const lists = given.map((a) => this.eval(a, scope));
      return { is: "array", keys: lists.every((l) => l.is === "array" && l.keys) ? lists.flatMap((l) => (l as { keys: string[] }).keys) : null, items: new Map(lists.flatMap((l) => (l.is === "array" ? [...l.items] : []))) };
    }
    // array_map(fn ($row) => ..., $rows) and the like: the function meets the elements of the list
    const values = given.map((a) => this.eval(a, scope)), list = values.find((v) => v.is === "array" || (v.is === "row" && v.many) || v.is === "models");
    let made: Value = OTHER;
    for (const v of values) if (v.is === "function") made = this.call1(v, list ? [this.element(list)] : []);
    if (name === "array_map") return { is: "array", keys: null, items: new Map(), each: made };
    if (list && /^array_|^iterator_to_array$/.test(name)) return list;
    if (["max", "min", "count", "in_array", "is_array", "isset", "empty", "is_null"].includes(name)) return OTHER;
    if (["trim", "strtoupper", "strtolower", "sprintf"].includes(name) && values[0]?.is === "text") return name === "sprintf" ? { is: "text", value: values[0].value.replace(/%\w/g, HOLE) } : values[0];
    return merged(values);
  }

  private static(node: Node, scope: Scope): Value {
    const klass = this.className(node.what.what, scope), name = text(node.what.offset), last = short(klass), given = args(node);
    const model = this.models.get(klass);
    if (["parentreference"].includes(node.what.what.kind)) {
      const found = scope.klass?.parent ? this.project.method(scope.klass.parent, name) : null;
      return found ? this.run(found, scope.self, given.map((a) => this.eval(a, scope))) : OTHER;
    }
    if (model) {
      const own = this.project.method(klass, name);
      if (own?.node.isStatic) return this.inline(own, null, given, scope, node);
      if (name === "observe") return OTHER;
      return this.query({ is: "query", table: model.table, model, reads: new Set(model.softDeletes ? ["deleted_at"] : []), notes: [], extra: new Map(), with: [], line: 0 }, name, node, scope);
    }
    if (this.project.classes.has(klass)) {
      if (/^dispatch/.test(name)) {
        const made = this.make(klass, given.map((a) => this.eval(a, scope)));
        if (/\\Events\\/.test(klass)) this.fire(klass, made, scope, node); else this.job(made, scope, node);
        return OTHER;
      }
      if (this.project.is(klass, "JsonResource") && (name === "collection" || name === "make")) {
        const inner = this.eval(given[0], scope);
        return this.resource(klass, name === "collection" ? this.element(inner) : inner, scope, node);
      }
      const found = this.project.method(klass, name);
      return found ? this.inline(found, null, given, scope, node) : OTHER;
    }
    if (last === "Validator" && name === "make") {
      const rules = given[1]?.kind === "array" ? given[1] : null;
      this.eval(given[0], scope);
      if (rules) return { is: "request", klass: null, rules: this.rules(rules, scope, "") };
    }
    if (last === "DB") return this.db(name, given, node, scope);
    if (last === "Http") return this.http({ is: "class", klass: "Http" }, name, given, scope, node);
    if (last === "Auth" && name === "user") return this.user();
    if (last === "Mail" || last === "Notification") return this.mail(node, scope, given);
    if (last === "Event" && name === "dispatch") { this.event(given[0], scope, node); return OTHER; }
    if ((last === "Bus" || last === "Queue") && ["dispatch", "push", "dispatchSync"].includes(name)) { const job = this.eval(given[0], scope); if (job.is === "object") this.job(job, scope, node); return OTHER; }
    if (last === "Gate" && ["authorize", "allows", "denies", "check"].includes(name)) { this.authorize(given, scope, node); return OTHER; }
    if (last === "Cache" && /^(remember|rememberForever|flexible)$/.test(name)) {
      let value: Value = OTHER;
      const steps = this.inside(() => { const make = this.eval(given.at(-1), scope); if (make.is === "function") value = this.call1(make, []); });
      if (steps.length) this.at({ kind: "if", text: `${source(given[0])} is not in the cache`, steps }, scope, node);
      return value;
    }
    for (const a of given) if (a?.kind === "closure" || a?.kind === "arrowfunc") this.closure(a, scope, []); else this.eval(a, scope);
    return OTHER;
  }

  /** A call into another class of the project becomes a step of its own when something happens there. */
  private inline(found: { owner: Klass; node: Node }, self: Value | null, given: Node[], scope: Scope, node: Node): Value {
    const values = given.map((a) => this.eval(a, scope));
    let result: Value = OTHER;
    const steps = this.inside(() => { result = this.run(found, self, values); });
    const name = self !== null && self === scope.self ? `${text(found.node.name)}()` : `${found.owner.short}::${text(found.node.name)}()`;
    if (steps.length) this.at({ kind: "call", text: name, steps }, scope, node);
    return result;
  }

  private user(): Value {
    const model = [...this.models.values()].find((m) => m.klass.short === "User");
    return model ? one(model) : OTHER;
  }

  private on(owner: Value, name: string, node: Node, scope: Scope): Value {
    const given = args(node);
    if (owner.is === "query") return this.query(owner, name, node, scope);
    if (owner.is === "connection") return this.db(name, given, node, scope, owner.name);
    if (owner.is === "class" && short(owner.klass) === "Http") return this.http(owner, name, given, scope, node);
    if (owner.is === "class" && short(owner.klass) === "Auth" && name === "user") return this.user();
    if (owner.is === "request") {
      const own = owner.klass ? this.project.method(owner.klass, name) : null;
      if (own) return this.inline(own, owner, given, scope, node);
      if (name === "user") return this.user();
      if (name === "validate" && given[0]?.kind === "array") return { is: "array", keys: this.rules(given[0], scope, ""), items: new Map() };
      if (name === "validate") { // the rules were put into a variable first
        const held = this.eval(given[0], scope), list = held.is === "array" ? held.keys : null;
        if (list) this.at({ kind: "validate", text: list.filter((k) => !k.includes("*")).join(", ") }, scope, node);
        return { is: "array", keys: list && [...new Set(list.map((k) => k.split(".")[0]))], items: new Map() };
      }
      if (name === "validated" || name === "safe") return { is: "array", keys: owner.rules, items: new Map() };
      if (name === "only") return { is: "array", keys: given.flatMap(strings), items: new Map() };
      if (name === "all" || name === "input" || name === "except") { given.forEach((a) => this.eval(a, scope)); return given.length && name !== "except" ? OTHER : { is: "array", keys: null, items: new Map() }; }
    }
    if (owner.is === "resource") {
      if (name === "whenLoaded") return OTHER;
      if (name === "additional") return owner;
      const own = this.project.method(owner.klass, name);
      return own ? this.inline(own, owner, given, scope, node) : this.on(owner.inner, name, node, scope);
    }
    if (owner.is === "object") {
      if (name === "authorize") { this.authorize(given, scope, node); return OTHER; }
      if (name === "validate" && given[1]?.kind === "array") return { is: "array", keys: this.rules(given[1], scope, ""), items: new Map() };
      if (name === "dispatch" || name === "dispatchSync") { const job = this.eval(given[0], scope); if (job.is === "object") this.job(job, scope, node); return OTHER; }
      const found = this.project.method(owner.klass, name);
      if (found) return this.inline(found, owner, given, scope, node);
      given.forEach((a) => this.eval(a, scope));
      return SAME.has(name) ? owner : OTHER;
    }
    if (owner.is === "model") return this.onModel(owner, name, node, scope);
    if (owner.is === "models" || (owner.is === "row" && owner.many) || owner.is === "array") {
      const item = this.element(owner);
      if (NUMBER.has(name) && isString(given[0]) && item.is === "model") this.property(item, given[0].value, scope, node);
      if (name === "load" && owner.is === "models") { this.eager(owner.model, given.flatMap((a) => this.names(a)), owner.loaded, scope, node); return owner; }
      let mapped: Value = OTHER;
      const steps = this.inside(() => { for (const a of given) if (a?.kind === "closure" || a?.kind === "arrowfunc") mapped = this.closure(a, scope, [item]); else this.eval(a, scope); });
      if (steps.length) this.at({ kind: "loop", text: `for each of ${source(node.what.what)}`, steps }, scope, node);
      if (ONE.has(name) || name === "last") return item;
      if (name === "map" || name === "flatMap" || name === "mapWithKeys") return { is: "array", keys: null, items: new Map(), each: mapped };
      return SAME.has(name) || name === "each" || name === "where" || name === "whereIn" ? owner : OTHER;
    }
    const before = this.steps.length;
    for (const a of given) if (a?.kind === "closure" || a?.kind === "arrowfunc") this.closure(a, scope, []); else this.eval(a, scope);
    // save() or update() on something unknown may well change a table. Say so rather than stay silent.
    const root = node.what.what;
    if (this.steps.length === before && WRITES.has(name) && !["push", "create", "insert"].includes(name) && root.kind === "variable") {
      this.unsure(`$${root.name}->${name}() may change a table, but it is not clear what $${root.name} is`, scope, node);
    }
    return OTHER;
  }

  private onModel(owner: Value & { is: "model" }, name: string, node: Node, scope: Scope): Value {
    const { model } = owner, given = args(node), relation = model.relations.get(name);
    const named = snake(model.klass.short).replaceAll("_", " ");
    if (relation) {
      const target = this.models.get(relation.model);
      if (!target) { this.unsure(`The relation ${name}() can lead to several tables`, scope, node); return OTHER; }
      if (relation.kind === "belongsTo") this.use(model.table, "read", relation.keys);
      return { is: "query", table: target.table, model: target, reads: new Set(relation.kind === "belongsTo" ? [target.key] : relation.pivot ? [] : relation.keys), notes: [], extra: new Map(relation.pivot ? [[relation.pivot, new Set(relation.keys)]] : []), with: [], relation, pivotOf: model, line: 0 };
    }
    const own = this.project.method(model.klass.name, name);
    if (own) return this.inline(own, owner, given, scope, node);
    const values = given.map((a) => this.eval(a, scope));
    const keys = (value: Value | undefined): string[] | null => (value?.is === "array" ? value.keys : null);
    const pending = [...owner.pending];
    switch (name) {
      case "load": case "loadMissing": case "loadCount":
        this.eager(model, given.flatMap((a) => this.names(a)), owner.loaded, scope, node);
        return owner;
      case "fill": case "forceFill": case "setAttribute":
        if (name === "setAttribute" && isString(given[0])) owner.pending.add(given[0].value); else for (const k of keys(values[0]) ?? []) owner.pending.add(k);
        return owner;
      case "save": case "saveQuietly": case "saveOrFail": case "push": {
        const fresh = owner.bound === "new";
        this.data(fresh ? "create" : "update", model.table, fresh ? `Add ${a(named)}` : `Save the ${named}`, fresh ? [] : [model.key], pending, scope, node);
        owner.pending.clear();
        if (name !== "saveQuietly") this.observe(owner, fresh ? "create" : "update", scope, node);
        return owner;
      }
      case "update": case "updateQuietly": case "updateOrFail": {
        this.write("update", model, `Change the ${named}`, [model.key], [...pending, ...(keys(values[0]) ?? [])], keys(values[0]) === null || (values[0]?.is === "array" && Boolean(values[0].open)), scope, node);
        if (name !== "updateQuietly") this.observe(owner, "update", scope, node);
        return owner;
      }
      case "increment": case "decrement": {
        const column = isString(given[0]) ? [given[0].value] : [];
        this.data("update", model.table, `${name === "increment" ? "Raise" : "Lower"} ${column[0] ?? "a number"} of the ${named}`, [model.key, ...column], [...column, ...(keys(values[2]) ?? [])], scope, node);
        this.observe(owner, "update", scope, node);
        return OTHER;
      }
      case "delete": case "deleteOrFail": case "forceDelete": case "deleteQuietly":
        if (model.softDeletes && name !== "forceDelete") this.data("delete", model.table, `Mark the ${named} as deleted`, [model.key], ["deleted_at"], scope, node);
        else { this.data("delete", model.table, `Delete the ${named}`, [model.key], [], scope, node); this.cascade(model.table, scope, node); }
        if (name !== "deleteQuietly") this.observe(owner, "delete", scope, node);
        return OTHER;
      case "restore": this.data("update", model.table, `Restore the ${named}`, [model.key], ["deleted_at"], scope, node); return owner;
      case "touch": this.data("update", model.table, `Set the time of the last change`, [model.key], ["updated_at"], scope, node); return owner;
      case "refresh": case "fresh": this.data("read", model.table, `Read the ${named} again`, [model.key], [], scope, node); return owner;
      case "createToken": this.at({ kind: "create", text: "Create an API token (table of Laravel Sanctum)" }, scope, node); return OTHER;
      case "notify": this.mailStep(given[0], scope, node); return OTHER;
      default: return SAME.has(name) ? owner : OTHER;
    }
  }

  private write(kind: "create" | "update", model: Model, message: string, reads: string[], columns: string[], open: boolean, scope: Scope, node: Node): void {
    // Mass assignment drops what is not fillable, so only those columns are really written.
    const allowed = columns.filter((c) => (model.fillable.length ? model.fillable.includes(c) : !model.guarded?.includes(c)) && this.tables.get(model.table)?.columns.has(c) !== false);
    this.data(kind, model.table, message, reads, allowed, scope, node);
    if (open) this.unsure(`${allowed.length ? "More columns" : "The columns"} are chosen while running${model.fillable.length ? `; at most ${model.fillable.join(", ")}` : ""}`, scope, node);
  }

  private names(node: Node): string[] {
    if (isString(node)) return [node.value];
    if (node?.kind !== "array") return [];
    return node.items.flatMap((i: Node) => (isString(i?.key) ? [i.key.value] : isString(i?.value) ? [i.value.value] : []));
  }

  /** with(['items.product:id,name']) reads one table for each part. */
  private eager(model: Model, names: string[], loaded: Loaded, scope: Scope, node: Node): void {
    const done = new Set<string>();
    for (const path of names) {
      let owner: Model | undefined = model, prefix = "", place = loaded;
      const [route, columns] = path.split(":");
      const parts = route.split(".");
      for (const [i, part] of parts.entries()) {
        const relation: Relation | undefined = owner?.relations.get(part.split(" ")[0]);
        if (!owner || !relation) { this.unsure(`${path} is not a relation of ${owner?.klass.short ?? "the model"}`, scope, node); break; }
        const target = this.models.get(relation.model);
        if (!target) { this.unsure(`The relation ${part} can lead to several tables`, scope, node); break; }
        prefix += `${part}.`;
        if (!done.has(prefix)) this.relationRead(owner, relation, target, `Load ${prefix.slice(0, -1)} with it`, scope, node, i === parts.length - 1 && columns ? columns.split(",") : []);
        done.add(prefix);
        const last = i === parts.length - 1 && columns ? columns.split(",") : null;
        const entry: { only: string[] | null; loaded: Loaded } = place.get(part) ?? { only: last, loaded: new Map() };
        place.set(part, entry);
        place = entry.loaded;
        owner = target;
      }
    }
  }

  // -- queries ---------------------------------------------------------------
  private column(query: Value & { is: "query" }, written: string): void { (query.later ??= []).push({ part: "column", text: written }); }

  private settle(query: Value & { is: "query" }): void {
    const later = query.later ?? [], named = (query.named ??= new Map());
    query.later = [];
    if (!query.table) return;
    const short = new Map([...(query.names ?? [])].map(([k, v]) => [v, k]));
    const from = [query.table, ...query.extra.keys()].map((t) => `[${t}] ${short.has(t) ? `[${short.get(t)}]` : ""}`).join(", ");
    const other: string[] = [];
    for (const { part, text: sql } of later) {
      if (part === "column") { other.push(sql); continue; }
      if (part === "select") {
        const [column, as] = sql.split(/\s+as\s+/i), ref = this.place(query, column);
        this.note(query, column);
        if (ref) named.set((as ?? ref.column).trim(), [ref]);
        continue;
      }
      const found = readSql(part === "raw" ? `SELECT 1 FROM ${from} WHERE ${sql}` : `SELECT ${sql} FROM ${from}`);
      if (part === "rawSelect") for (const [name, refs] of found.fields) if (!name.startsWith("*")) named.set(name, refs);
      for (const t of found.tables) {
        if (t.name !== query.table && !query.extra.has(t.name)) query.extra.set(t.name, new Set());
        for (const c of t.reads) if (t.name !== query.table) query.extra.get(t.name)!.add(c); else if (!named.has(c) || named.get(c)!.some((x: Ref) => x.column === c)) query.reads.add(c);
      }
      // With several tables, a column without a table is known only from the migrations.
      const known = this.tables.get(query.table);
      if (query.extra.size && known && !known.inferred) for (const [word] of sql.replace(/'[^']*'|\w+\.\w+|\bas\s+\w+/gi, "").matchAll(/[a-z_]\w*(?!\s*[(\w])/gi)) if (known.columns.has(word)) query.reads.add(word);
    }
    for (const column of other) {
      const own = named.get(column.trim()); // the name of a result, such as in orderBy('total')
      if (own) { for (const ref of own) this.note(query, `${ref.table}.${ref.column}`); continue; }
      this.note(query, column);
    }
  }

  private place(query: Value & { is: "query" }, written: string): Ref | null {
    const clean = written.trim().replace(/->.*$/, ""), cut = clean.lastIndexOf("."), column = clean.slice(cut + 1);
    if (!/[\p{L}_]/u.test(column) || /[()'"*]/.test(clean)) return null;
    const table = cut > 0 ? query.names?.get(clean.slice(0, cut)) ?? last(clean.slice(0, cut)) : query.table!;
    return table === query.table || query.extra.has(table) || this.tables.has(table) ? { table, column } : null;
  }

  private note(query: Value & { is: "query" }, written: string): void {
    const clean = written.split(/\s+as\s+/i)[0].trim().replace(/->.*$/, "");
    if (!/[\p{L}_]/u.test(clean) || /[()'"]/.test(clean)) return;
    const cut = clean.lastIndexOf("."), [table, name] = cut > 0 ? [query.names?.get(clean.slice(0, cut)) ?? last(clean.slice(0, cut)), clean.slice(cut + 1)] : [null, clean];
    if (name === "*") return;
    if (!table || table === query.table) { query.reads.add(name); return; }
    if (!query.extra.has(table) && !this.tables.has(table)) return; // the name of a subquery
    const target = query.extra.get(table) ?? new Set();
    target.add(name);
    query.extra.set(table, target);
  }

  private query(query: Value & { is: "query" }, name: string, node: Node, scope: Scope): Value {
    const given = args(node), { model } = query;
    const scoped = model && this.project.method(model.klass.name, `scope${studly(name)}`);
    if (scoped) { this.run(scoped, null, [query, ...given.map((a) => this.eval(a, scope))]); return query; }
    if (["query", "newQuery", "newModelQuery", "limit", "take", "skip", "offset", "forPage", "sharedLock", "inRandomOrder", "toBase", "withCasts", "clone", "onlyTrashed"].includes(name)) return query;
    if (name === "withTrashed") { query.reads.delete("deleted_at"); return query; }
    if (name === "lockForUpdate") { query.notes.push("and lock the rows"); return query; }
    if (name === "latest" || name === "oldest") { query.reads.add(isString(given[0]) ? given[0].value : "created_at"); return query; }
    if (name === "select" || name === "addSelect") {
      const names = given.flatMap(strings);
      names.forEach((c) => (query.later ??= []).push({ part: "select", text: c }));
      if (!names.some((c) => c.endsWith("*"))) query.only = [...(query.only ?? []), ...names.map((c) => c.split(/\s+as\s+/i)[0].split(".").at(-1)!)];
      this.rawInside(given, scope, node, query, true);
      return query;
    }
    if (name === "whereKey") { query.reads.add(model?.key ?? "id"); return query; }
    if (name === "with") { query.with.push(...given.flatMap((a) => this.names(a))); return query; }
    if (["withCount", "withSum", "withExists", "withAvg", "withMax", "withMin"].includes(name)) {
      for (const n of this.names(given[0])) { const r = model?.relations.get(n.split(" ")[0]), t = r && this.models.get(r.model); if (r && t) this.relationRead(model!, r, t, `Count ${n}`, scope, node, isString(given[1]) ? [given[1].value] : []); }
      return query;
    }
    if (/^(or)?[wW]here(Has|DoesntHave)$|^(or)?([hH]as|[dD]oesntHave)$|^whereRelation$|^withWhereHas$/.test(name)) {
      let owner = model ?? undefined;
      for (const part of isString(given[0]) ? given[0].value.split(".") : []) {
        const relation = owner?.relations.get(part), target = relation && this.models.get(relation.model);
        if (!owner || !relation || !target) { this.unsure(`${part} is not a relation that can be followed`, scope, node); break; }
        const inner: Value & { is: "query" } = { is: "query", table: target.table, model: target, reads: new Set(), notes: [], extra: new Map(), with: [], line: 0 };
        this.closure(given[1], scope, [inner]);
        if (name === "whereRelation" && isString(given[1])) inner.reads.add(given[1].value);
        this.settle(inner);
        this.relationRead(owner, relation, target, `Only those with matching ${part}`, scope, node, [...inner.reads]);
        owner = target;
      }
      return query;
    }
    if (/^(left|right|cross)?[jJ]oin$/.test(name)) {
      const [written, short] = isString(given[0]) ? given[0].value.split(/\s+as\s+/i) : [null];
      const table = written ? last(written) : null;
      if (table) {
        if (short) (query.names ??= new Map()).set(short.trim(), table); if (!query.extra.has(table)) query.extra.set(table, new Set()); given.slice(1).filter(isString).forEach((a) => this.column(query, a.value)); }
      else this.unsure("A join uses a table that is not written out", scope, node);
      return query;
    }
    if (/^(left|right)?[jJ]oinSub$/.test(name) || name === "fromSub") {
      const inner = this.eval(given[0], scope);
      const sub: Value = inner.is === "function" ? (() => { const q: Value & { is: "query" } = { is: "query", table: null, model: null, reads: new Set(), notes: [], extra: new Map(), with: [], line: 0 }; this.call1(inner, [q]); return q; })() : inner;
      if (sub.is === "query" && sub.table) { this.finishQuery(sub, `Prepare ${isString(given[1]) ? given[1].value : "a subquery"}`, node, scope); if (isString(given[1])) (query.names ??= new Map()).set(given[1].value, sub.table); }
      return query;
    }
    if (name === "getGrammar" || name === "getConnection") return OTHER;
    if (name === "from" && isString(given[0])) { const [written, short] = given[0].value.split(/\s+as\s+/i); query.table = last(written); if (short) (query.names ??= new Map()).set(short.trim(), query.table); return query; }
    if (name === "when" || name === "unless") {
      this.eval(given[0], scope);
      for (const a of given.slice(1)) this.closure(a, scope, [query]);
      return query;
    }
    if (RAW.has(name)) { this.raw(given[0], query, scope, node, name === "selectRaw"); if (name === "selectRaw") { const v = this.eval(given[0], scope); if (v.is === "text" && !/(^|,|\.)\s*\*/.test(v.value)) query.only ??= []; } return query; }
    if (FILTERS.has(name) && !READS.has(name)) { this.filter(query, given, scope); return query; }
    if (READS.has(name)) return this.finishRead(query, name, given, node, scope);
    if (WRITES.has(name)) return this.finishWrite(query, name, given, node, scope);
    given.forEach((a) => this.eval(a, scope));
    if (["toSql", "dd", "dump", "getQuery", "getModel"].includes(name)) return OTHER;
    this.unsure(`${name}() on a query of ${query.table ?? "an unknown table"} is not known to this tool`, scope, node);
    return query;
  }

  private filter(query: Value & { is: "query" }, given: Node[], scope: Scope): void {
    const [first] = given;
    if (first?.kind === "closure" || first?.kind === "arrowfunc") { this.closure(first, scope, [query]); return; }
    if (isString(first)) this.column(query, first.value);
    else if (first?.kind === "call") this.rawInside([first], scope, first, query);
    else if (first?.kind === "array") for (const item of first.items) {
      if (isString(item?.key)) this.column(query, item.key.value);
      else if (item?.value?.kind === "array" && isString(item.value.items[0]?.value)) this.column(query, item.value.items[0].value.value);
      else if (isString(item?.value)) this.column(query, item.value.value);
    } else if (first && first.kind !== "call") query.notes.push(`by a column chosen in ${source(first)}`);
    given.slice(1).forEach((a) => this.eval(a, scope));
  }

  private raw(sql: Node, query: Value & { is: "query" }, scope: Scope, node: Node, select = false): void {
    const value = this.eval(sql, scope);
    if (value.is === "text" && /\w/.test(value.value.replaceAll(HOLE, ""))) (query.later ??= []).push({ part: select ? "rawSelect" : "raw", text: value.value });
    else this.unsure("A piece of SQL is put together while running", scope, node);
  }

  private rawInside(given: Node[], scope: Scope, node: Node, query: Value & { is: "query" }, select = false): void {
    for (const n of walk(given)) if (n.kind === "call" && text(n.what?.offset) === "raw") this.raw(args(n)[0], query, scope, node, select);
  }

  private finishQuery(query: Value & { is: "query" }, message: string, node: Node, scope: Scope): Loaded {
    this.settle(query);
    if (!query.table) { this.unsure("The name of the table is chosen while running", scope, node); return new Map(); }
    if (query.relation?.pivot) this.data("read", query.relation.pivot, "See which ones belong together", query.relation.keys, [], scope, node);
    this.data("read", query.table, [message, ...query.notes].join(" "), query.reads, [], scope, node);
    for (const [table, columns] of query.extra) if (table !== query.relation?.pivot) this.data("read", table, `Joined to ${query.table}`, columns, [], scope, node);
    const loaded: Loaded = new Map();
    if (query.model) this.eager(query.model, query.with, loaded, scope, node);
    return loaded;
  }

  private finishRead(query: Value & { is: "query" }, name: string, given: Node[], node: Node, scope: Scope): Value {
    if (/^find/.test(name)) query.reads.add(query.model?.key ?? "id");
    if (name === "firstWhere") this.filter(query, given, scope);
    if (NUMBER.has(name)) given.filter(isString).forEach((a) => this.column(query, a.value));
    else if (name === "get" || name === "all" || name === "first") {
      const columns = given.flatMap(strings);
      if (columns.length && !query.only) this.query(query, "select", node, scope); else columns.forEach((c) => this.column(query, c));
    }
    given.forEach((a) => { if (a.kind !== "closure" && a.kind !== "arrowfunc") this.eval(a, scope); });
    const thing = query.model ? snake(query.model.klass.short).replaceAll("_", " ") : "row";
    const words: Record<string, string> = { count: `Count the ${plural(thing)}`, exists: `See whether there is ${a(thing)}`, doesntExist: `See whether there is no ${thing}`, sum: "Add up", avg: "Average", max: "Largest", min: "Smallest" };
    const value = isString(given[0]) ? ` ${given[0].value}` : "";
    const fails = name.endsWith("OrFail") ? ", or answer 404" : "";
    const message = words[name] ? words[name] + (NUMBER.has(name) ? value : "") : ONE.has(name) ? `Find ${a(thing)}${fails}` : NUMBER.has(name) ? `List${value} of ${plural(thing)}` : `List ${plural(thing)}${/aginate/.test(name) ? ", page by page" : ""}`;
    const loaded = this.finishQuery(query, message, node, scope), only = query.only ?? null;
    if (query.named?.size) this.named.set(loaded, query.named);
    const result: Value = !query.table ? OTHER : query.model ? (ONE.has(name) ? one(query.model, loaded, only) : { is: "models", model: query.model, loaded, only }) : { is: "row", table: query.table, many: !ONE.has(name), only, named: new Map(query.named) };
    if (/^(chunk|each|lazy)/.test(name)) {
      const body = given.find((a) => a.kind === "closure" || a.kind === "arrowfunc");
      const steps = this.inside(() => this.closure(body, scope, [/^chunk/.test(name) ? result : this.element(result)]));
      if (steps.length) this.at({ kind: "loop", text: `for each of the ${plural(thing)}`, steps }, scope, node);
    }
    if ((name === "pluck" || name === "value") && isString(given[0]) && query.table) {
      const refs = query.named?.get(given[0].value) ?? [this.place(query, given[0].value)].filter((x: Ref | null): x is Ref => x !== null);
      return refs.length ? { is: "field", refs } : OTHER;
    }
    return NUMBER.has(name) || ["count", "exists", "doesntExist"].includes(name) ? OTHER : result;
  }

  private finishWrite(query: Value & { is: "query" }, name: string, given: Node[], node: Node, scope: Scope): Value {
    const values = given.map((a) => this.eval(a, scope)), { model, table } = query;
    this.settle(query);
    if (!table) { this.unsure(`${name}() on a table whose name is chosen while running`, scope, node); return OTHER; }
    const open = values.some((v) => v.is === "array" && v.open);
    if (open && !model) this.unsure("More columns are chosen while running", scope, node);
    const keysOf = (value?: Value): string[] | null => (value?.is === "array" ? (value.keys?.length ? value.keys : value.each?.is === "array" ? value.each.keys : value.keys) : null);
    const thing = model ? snake(model.klass.short).replaceAll("_", " ") : "row", { relation } = query;
    const own = relation && !relation.pivot && relation.kind !== "belongsTo" ? relation.keys : [];
    if (relation?.pivot && ["sync", "attach", "detach", "syncWithoutDetaching", "toggle", "updateExistingPivot"].includes(name)) {
      const kind = name === "detach" ? "delete" : name === "updateExistingPivot" ? "update" : "create";
      this.data(kind, relation.pivot, `${{ sync: "Replace", detach: "Remove", toggle: "Switch" }[name] ?? "Add"} the ${relation.name} of the ${snake(query.pivotOf!.klass.short).replaceAll("_", " ")}`, name === "attach" ? [] : relation.keys, kind === "delete" ? [] : relation.keys, scope, node);
      return OTHER;
    }
    const put = (kind: "create" | "update", message: string, reads: string[], columns: string[] | null, extra: string[] = []) => {
      if (model && !["insert", "insertGetId", "insertOrIgnore", "upsert", "forceCreate"].includes(name)) this.write(kind, { ...model, fillable: model.fillable.length ? [...model.fillable, ...extra] : [] }, message, reads, [...(columns ?? []), ...extra], columns === null || open, scope, node);
      else { this.data(kind, table, message, reads, [...(columns ?? []), ...extra], scope, node); if (!columns) this.unsure("The columns are not written out", scope, node); }
    };
    const made: Value = model ? one(model) : OTHER;
    if (/^(create|insert|forceCreate)/.test(name)) {
      put("create", `Add ${/Many|^insert$/.test(name) ? plural(thing) : a(thing)}`, [], keysOf(values[0]), own);
      if (model && /^(create|forceCreate)/.test(name) && name !== "createQuietly") this.observe(made, "create", scope, node);
      return /Many/.test(name) && model ? { is: "models", model, loaded: new Map(), only: null } : made;
    }
    if (["updateOrCreate", "firstOrCreate", "updateOrInsert", "createOrFirst"].includes(name)) {
      const find = keysOf(values[0]) ?? [], rest = keysOf(values[1]);
      put("create", `Find ${a(thing)}, or add it${/^update/.test(name) ? "; change it when it exists" : ""}`, [...query.reads, ...find], given[1] && rest === null ? null : [...find, ...(rest ?? [])], own);
      return made;
    }
    if (name === "upsert") { put("create", `Add ${plural(thing)}, or change those that exist`, strings(given[1]), keysOf(values[0])); return OTHER; }
    if (name === "save" || name === "saveMany") {
      const [value] = values;
      put("create", `Add ${name === "save" ? a(thing) : plural(thing)}`, [], value?.is === "model" ? [...value.pending] : [], own);
      return made;
    }
    if (name === "increment" || name === "decrement") { const c = given.slice(0, 1).filter(isString).map((a) => a.value); this.data("update", table, `${name === "increment" ? "Raise" : "Lower"} ${c[0] ?? "a number"} of ${plural(thing)}`, [...query.reads, ...c], c, scope, node); return OTHER; }
    if (name === "destroy") query.reads.add(model?.key ?? "id");
    if (/^(delete|forceDelete|destroy|truncate)/.test(name)) {
      const soft = model?.softDeletes && name !== "forceDelete";
      this.data("delete", table, soft ? `Mark ${plural(thing)} as deleted` : `Delete ${plural(thing)}`, query.reads, soft ? ["deleted_at"] : [], scope, node);
      if (!soft) this.cascade(table, scope, node);
      return OTHER;
    }
    if (name === "restore") { this.data("update", table, `Restore ${plural(thing)}`, query.reads, ["deleted_at"], scope, node); return OTHER; }
    // Eloquent does not check fillable when a query updates many rows.
    const columns = keysOf(values[0]);
    this.data("update", table, `Change ${plural(thing)}`, query.reads, columns ?? [], scope, node);
    if (!columns) this.unsure("The columns are not written out", scope, node);
    return OTHER;
  }

  /** Rows of other tables that the database deletes or empties by itself, as the migrations say. */
  private cascade(table: string, scope: Scope, node: Node, seen: string[] = [table]): void {
    for (const other of this.tables.values()) {
      for (const column of other.columns.values()) {
        if (column.references?.table !== table || !column.references.onDelete || seen.includes(other.name)) continue;
        if (column.references.onDelete === "cascade") {
          this.data("delete", other.name, `The database also deletes its ${other.name}`, [column.name], [], scope, node);
          this.cascade(other.name, scope, node, [...seen, other.name]);
        } else this.data("update", other.name, `The database empties ${column.name} of its ${other.name}`, [column.name], [column.name], scope, node);
      }
    }
  }

  // -- DB facade ---------------------------------------------------------------
  private db(name: string, given: Node[], node: Node, scope: Scope, connection = ""): Value {
    if (name === "connection") { const chosen = this.eval(given[0], scope); return { is: "connection", name: chosen.is === "text" ? chosen.value : "" }; }
    if (name === "raw") return this.eval(given[0], scope);
    if (name === "transaction") {
      let value: Value = OTHER;
      const steps = this.inside(() => { value = this.closure(given[0], scope, [{ is: "connection", name: connection }]); });
      this.at({ kind: "transaction", text: "All or nothing", steps }, scope, node);
      return value;
    }
    if (name === "table") {
      const value = this.eval(given[0], scope);
      const [written, short] = value.is === "text" && !value.value.includes(HOLE) ? value.value.split(/\s+as\s+/i) : [null];
      const table = written ? last(written) : null;
      if (table) this.known(table, [connection, written!.split(".").slice(0, -1).join(".")].filter(Boolean).join(" · "));
      return { is: "query", table, names: new Map(short ? [[short.trim(), table!]] : []), model: null, reads: new Set(), notes: [], extra: new Map(), with: [], line: 0 };
    }
    if (["select", "selectOne", "insert", "update", "delete", "statement", "scalar", "unprepared", "cursor"].includes(name)) {
      const sql = this.eval(given[0], scope);
      given.slice(1).forEach((a) => this.eval(a, scope));
      if (sql.is !== "text" || !/\w/.test(sql.value.replaceAll(HOLE, ""))) { this.unsure("This SQL is put together while running", scope, node); return OTHER; }
      return this.sql(sql.value, name, connection, scope, node);
    }
    given.forEach((a) => { const v = this.eval(a, scope); if (v.is === "function") this.call1(v, []); });
    return OTHER;
  }

  /** Plain SQL: one step for the statement, with every table in it. */
  private sql(sql: string, method: string, connection: string, scope: Scope, node: Node): Value {
    const found = readSql(sql);
    if (!found.tables.length) { this.unsure(found.holes ? "The table in this SQL is chosen while running" : "SQL without a table that can be recognized", scope, node); return OTHER; }
    for (const t of found.tables) this.known(t.name, [connection, t.place].filter(Boolean).join(" · "));
    const parts = found.tables.map((t) => ({ table: t.name, reads: this.use(t.name, "read", t.reads, t.action), writes: this.use(t.name, "write", t.writes, t.action) }));
    const main = Math.max(0, found.tables.findIndex((t) => t.action !== "read")), [first] = parts.splice(main, 1);
    const kind = found.tables[main].action, others = parts.length;
    const verbs = { read: "Look up", create: "Add to", update: "Change", delete: "Delete from" };
    this.at({ kind, text: `${verbs[kind]} ${first.table}${others ? `, together with ${others} more ${others === 1 ? "table" : "tables"}` : ""}`, ...first, also: parts, sql: sql.replaceAll(HOLE, "…").replace(/^\n+|\s+$/g, "") }, scope, node);
    for (const [x, y] of found.joins) this.join(x, y);
    const fields = new Map(found.fields);
    for (const table of found.everything) for (const column of this.tables.get(table)?.columns.keys() ?? []) fields.set(column, [{ table, column }]);
    return method === "select" || method === "selectOne" || method === "cursor" ? { is: "row", table: first.table, many: method !== "selectOne", only: null, fields } : method === "scalar" ? { is: "field", refs: [...fields.values()].flat() } : OTHER;
  }

  /** Tables that are joined belong together, even when no migration says so. */
  private join(x: Ref, y: Ref): void {
    const [child, parent] = x.column.toLowerCase() === "id" ? [y, x] : [x, y];
    const table = this.tables.get(child.table), column = table?.columns.get(child.column);
    if (!table?.inferred || !column || column.references || !this.tables.get(parent.table)?.columns.has(parent.column)) return;
    column.references = { table: parent.table, column: parent.column, onDelete: null };
  }

  // -- things that happen elsewhere --------------------------------------------
  private resource(klass: string, inner: Value, scope: Scope, node: Node): Value {
    const self: Value = { is: "resource", klass, inner }, found = this.project.method(klass, "toArray");
    if (found) {
      const outer = this.sending;
      this.sending = true;
      const steps = this.inside(() => this.run(found, self, []));
      this.sending = outer;
      if (steps.length) this.at({ kind: "call", text: `${short(klass)} shapes the answer`, steps }, scope, node);
    }
    return self;
  }

  private job(job: Value, scope: Scope, node: Node): void {
    if (job.is !== "object") return;
    const found = this.project.method(job.klass, "handle") ?? this.project.method(job.klass, "__invoke");
    const queued = this.project.classes.get(job.klass)?.interfaces.some((i) => i.endsWith("ShouldQueue"));
    const steps = found ? this.inside(() => this.run(found, queued ? separate(job) : job, [])) : [];
    this.at({ kind: "job", text: `${short(job.klass)}${queued ? ", later in the queue" : ""}`, steps }, scope, node);
  }

  private event(node: Node, scope: Scope, at: Node): void {
    const value = this.eval(node, scope);
    if (value.is === "object") this.fire(value.klass, value, scope, at);
  }

  private fire(klass: string, event: Value, scope: Scope, node: Node): void {
    const steps = this.inside(() => {
      for (const listener of this.listeners.get(klass) ?? []) {
        const found = this.project.method(listener, "handle");
        if (!found) continue;
        const queued = found.owner.interfaces.some((i) => i.endsWith("ShouldQueue"));
        const inner = this.inside(() => this.run(found, this.make(listener, []), [queued ? separate(event) : event]));
        this.step({ kind: "call", text: `${short(listener)} reacts${queued ? ", later in the queue" : ""}`, steps: inner }, found.owner.file, found.node.loc.start.line);
      }
    });
    this.at({ kind: "event", text: short(klass), steps }, scope, node);
  }

  private observe(value: Value, action: "create" | "update" | "delete", scope: Scope, node: Node): void {
    if (value.is !== "model") return;
    for (const observer of new Set(value.model.observers)) {
      for (const event of EVENTS[action]) {
        const found = this.project.method(observer, event);
        if (!found) continue;
        const steps = this.inside(() => this.run(found, this.make(observer, []), [value]));
        this.at({ kind: "observer", text: `${short(observer)} reacts to ${event}`, steps }, scope, node);
      }
    }
  }

  private authorize(given: Node[], scope: Scope, node: Node): void {
    const ability = isString(given[0]) ? given[0].value : source(given[0]), value = this.eval(given[1], scope);
    const model = value.is === "model" ? value.model : value.is === "class" ? this.models.get(value.klass) : undefined;
    const policy = model && [...this.project.classes.values()].find((k) => k.short === `${model.klass.short}Policy`);
    const found = policy && this.project.method(policy.name, camel(ability));
    const steps = found ? this.inside(() => this.run(found, this.make(policy.name, []), [this.user(), value])) : [];
    this.at({ kind: "auth", text: `May the user ${ability}?${found ? ` ${policy.short}` : ""}`, steps }, scope, node);
  }

  private mail(node: Node, scope: Scope, given: Node[]): Value {
    for (const a of given) if (a?.kind === "closure" || a?.kind === "arrowfunc") this.closure(a, scope, []); else this.mailStep(a, scope, node, true);
    this.at({ kind: "mail", text: "Send a message" }, scope, node);
    return OTHER;
  }
  private mailStep(content: Node, scope: Scope, node: Node, quiet = false): void {
    const value = this.eval(content, scope);
    const parts = value.is === "object" ? ["toMail", "toArray", "toDatabase", "content", "build"].map((m) => this.project.method(value.klass, m)).filter((m) => m !== null) : [];
    const steps = this.inside(() => parts.forEach((m) => this.run(m, value, [this.user()])));
    if (!quiet || steps.length) this.at({ kind: "mail", text: value.is === "object" ? short(value.klass) : "Send a message", steps }, scope, node);
  }
}

/** What a queue hands to a job: the same rows, read again, without the relations loaded so far. */
function separate(value: Value): Value {
  if (value.is === "model") return { ...value, pending: new Set(), loaded: new Map() };
  if (value.is === "object") return { ...value, props: new Map([...value.props].map(([k, v]) => [k, v === value ? v : separate(v)])) };
  return value;
}

/** Two texts for the same place, such as SQL with and without a filter: the longer one says more. */
const longer = (x: string, y: string): string => (x.length >= y.length ? x : y);
/** The table in "database.schema.table", without quotes. */
const last = (name: string): string => name.replace(/\s+with\s*\(.*$/i, "").replace(/[[\]"`]/g, "").trim().split(".").at(-1)!;
/** What is made from columns still comes from these columns. */
function merged(values: Value[]): Value {
  const refs = values.flatMap((v) => (v.is === "field" ? v.refs : []));
  return refs.length ? { is: "field", refs } : OTHER;
}

const a = (thing: string): string => `${/^[aeio]/.test(thing) ? "an" : "a"} ${thing}`;
const short = (name: string): string => name.split("\\").at(-1)!;
const camel = (name: string): string => { const s = studly(name); return s.charAt(0).toLowerCase() + s.slice(1); };

/** The code as it is written, on one line and not too long. */
function source(node: Node): string {
  const code = String(node?.loc?.source ?? "").replace(/\s+/g, " ").trim();
  return code.length > 90 ? `${code.slice(0, 89)}…` : code;
}
