// Follows the code behind a route and notes what it does, above all with which tables and columns.
//
// It walks through the statements with a rough idea of what each variable holds: a model, a query,
// a request. Nothing is executed. Where that idea ends, a step is marked as unsure instead of guessed.
import { createHash } from "node:crypto";
import { args, chain, isString, plural, snake, strings, studly, text, walk } from "./project.ts";
import type { File, Klass, Node, Project } from "./project.ts";
import { rounds } from "./hooks.ts";
import { HOLE, readSql } from "./sql.ts";
import type { Ref, Sql } from "./sql.ts";
import { calledIn, readBody, type Change, type Stored } from "./stored.ts";
import { Tables } from "./schema.ts";
import type { Model, Relation, Route, Table } from "./schema.ts";

/** "sent" means that the answer of the API contains the column. */
export type Mode = "read" | "write" | "sent";
export interface Step {
  kind: "validate" | "auth" | "read" | "create" | "update" | "delete" | "if" | "else" | "loop" | "transaction" | "call" | "job" | "event" | "observer" | "mail" | "external" | "stop" | "respond" | "leave" | "unsure" | /** Worth knowing, but no table can be missing because of it. */ "note";
  text: string;
  table?: string;
  reads?: string[];
  writes?: string[];
  /** More tables of the same query. */
  also?: { table: string; reads: string[]; writes: string[] }[];
  sql?: string;
  /** Parts of the SQL that are only there in some cases, and those that always are, in order. */
  sqlParts?: { text: string; sometimes?: true }[];
  /** The PHP that asks the database, as it is written. */
  code?: string;
  /** The same query when it is put together in several places, in the order of the code. "when" says what a part depends on. */
  built?: { code: string; when?: string[]; file: string; line: number }[];
  /** Columns that a JOIN of this query puts next to each other: [table, column, table, column]. */
  joins?: [string, string, string, string][];
  file: string;
  line: number;
  steps?: Step[];
}
export interface Usage { read: Set<string>; write: Set<string>; sent: Set<string>; actions: Set<string> }
export interface Flow { steps: Step[]; /** It makes more calls than are followed. */ cut: boolean; /** How many of the first steps run before the method: middleware, and the constructor of the controller. */ guards: number; tables: Map<string, Usage>; /** What the middleware uses. */ middleware: Map<string, Usage> }

/** Relations that are already loaded, with the columns when only some were asked for. */
interface Entry { only: string[] | null; loaded: Loaded }
/** The relations that are loaded on a row, each with what is loaded on it in turn. In a large project this becomes a large tree, that is compared for every call. */
class Loaded {
  private inner: Map<string, Entry> | null = null; // most have nothing in them
  private parent: Loaded | null = null;
  private written: string | null = null;
  private names: Map<string, Ref[]> | null = null;
  private more: Map<string, Ref[]> | null = null;
  private behind: (Value & { is: "model" }) | null = null;
  /** The table in between through which the row was found, for $tag->pivot. */
  readonly between: Relation | null;
  constructor(relation?: Relation | null) { this.between = relation?.pivot && /ToMany$|edByMany$/.test(relation.kind) ? relation : null; }

  get size(): number { return this.inner?.size ?? 0; }
  get(name: string): Entry | undefined { return this.inner?.get(name); }
  [Symbol.iterator](): Iterator<[string, Entry]> { return (this.inner ?? NONE)[Symbol.iterator](); }
  /** The relation, which is added when it was not loaded yet. */
  add(name: string, only: string[] | null, relation?: Relation): Entry {
    const known = this.get(name);
    if (known) return known;
    const entry = { only, loaded: new Loaded(relation) };
    entry.loaded.parent = this;
    (this.inner ??= new Map()).set(name, entry);
    this.changed();
    return entry;
  }

  /** The names that a query of a model gives to its results. */
  get named(): Map<string, Ref[]> | null { return this.names; }
  set named(names: Map<string, Ref[]> | null) { this.names = names; this.changed(); }
  /** What the code itself puts on the row, such as $post->author = $user->name. */
  get extra(): Map<string, Ref[]> | null { return this.more; }
  set extra(names: Map<string, Ref[]> | null) { this.more = names; this.changed(); }

  /** The one row behind this relation, the same each time, so that $post->user->name = ... is kept until save(). */
  row(model: Model, only: string[] | null): Value & { is: "model" } { return (this.behind ??= { ...one(model, this, only), pending: new Pending(this) }); }

  /** Called for everything that text() shows. When a text is not known, neither are those above it. */
  changed(): void { for (let at: Loaded | null = this; at && at.written !== null; at = at.parent) at.written = null; }

  /** The same text for trees that act the same. */
  text(): string {
    if (this.written !== null) return this.written;
    let s = "";
    if (this.inner) for (const [k, v] of this.inner) s += `${s && ","}${k}(${v.only}|${v.loaded.text()})`;
    s += namedText(this.names ?? undefined) + (this.more ? `+${namedText(this.more)}` : "") + (this.between?.pivot ?? "") + (this.behind?.pending.size ? `!${[...this.behind.pending]}` : "");
    return (this.written = digest(s));
  }

  /** The same tree for another reader, who may change it. */
  copy(): Loaded {
    const next = new Loaded(this.between);
    next.names = this.names;
    next.more = this.more;
    if (this.behind) next.behind = { ...this.behind, pending: new Pending(next, this.behind.pending), loaded: next };
    if (this.inner) {
      next.inner = new Map();
      for (const [k, v] of this.inner) { const loaded = v.loaded.copy(); loaded.parent = next; next.inner.set(k, { only: v.only, loaded }); }
    }
    next.written = this.written;
    return next;
  }
}
/** The columns that were set on the row behind a relation and are not saved yet. */
class Pending extends Set<string> {
  private readonly of?: Loaded;
  constructor(of: Loaded, columns: Iterable<string> = []) { super(columns); this.of = of; }
  override add(column: string): this { this.of?.changed(); return super.add(column); }
  override delete(column: string): boolean { this.of?.changed(); return super.delete(column); }
  override clear(): void { this.of?.changed(); super.clear(); }
}
const NONE = new Map<string, Entry>();

/** A statement that adds to a query: its calls from the first to the last. */
type Piece = { file: File; calls: Node[]; /** Conditions around it. */ when: string[]; /** It goes on after a scope of the model, whose own parts stand between. */ after?: Node };
type Query = { is: "query"; pieces?: Piece[]; /** How many of these belong to scopes that every query of the model has. */ always?: number; joins?: [Ref, Ref][]; table: string | null; model: Model | null; reads: Set<string>; notes: string[]; extra: Map<string, Set<string>>; with: string[]; names?: Map<string, string>; /** What was written, until all joins are known. */ later?: ({ part: "join"; text: string; to: string } | { part: "column" | "select" | "raw" | "rawSelect"; text: string })[]; named?: Map<string, Ref[]>; /** Results of the queries inside this one, by the name they got. */ results?: Map<string, Map<string, Ref[]>>; only?: string[]; relation?: Relation; pivotOf?: Model;
  connection: string; /** The row whose relation this is. */ of?: Value & { is: "model" };
  /** It ran. */ done?: boolean; /** withCount() and the like ask for every column, so that get(["id"]) after it changes nothing. */ whole?: boolean; /** What the query in its FROM gives. Its own select() chooses from that. */ base?: Map<string, Ref[]>; chosen?: boolean; /** Queries that are put under this one. */ under?: Query[]; /** How many of the "later" the model itself asks for, in its scopes. */ start?: number; /** Tables that only a query inside this one uses. */ inner: Set<string>;
  /** Rule::exists(...) and Rule::unique(...), which ask when something is validated. */ rule?: { kind: string; column: string | null };
  /** with(["items" => fn ($q) => ...]) */ shaped: Map<string, Value & { is: "function" }> };

/** What a variable holds, as far as it is known. */
type Value =
  | { is: "model"; model: Model; pending: Set<string>; loaded: Loaded; only: string[] | null; bound?: string; /** Just added, and not touched since: it holds only what it was given. */ made?: string[] }
  | { is: "models"; model: Model; loaded: Loaded; only: string[] | null }
  | { is: "row"; table: string; many: boolean; only: string[] | null; /** Every column of the result. */ fields?: Map<string, Ref[]>; /** Names that are not simply a column of the table. */ named?: Map<string, Ref[]> }
  | { is: "field"; refs: Ref[] }
  | { is: "connection"; name: string }
  | { is: "function"; node: Node; scope: Scope }
  | Query
  | { is: "either"; /** One of these, depending on a condition. */ options: Value[] }
  | { is: "method"; /** [$this, "name"] or $this->name(...) */ found: { owner: Klass; node: Node }; self: Value }
  | { is: "object"; klass: string; props: Map<string, Value> }
  | { is: "request"; klass: string | null; rules: string[] | null; /** What a rule such as "in:title,views" leaves to choose from. */ choices?: Map<string, Value> }
  | { is: "array"; keys: string[] | null; items: Map<string, Value>; /** Values without a key, in order. */ list?: Value[]; each?: Value; /** Has more keys, chosen while running. */ open?: boolean; /** Its keys are the values of these columns, as after groupBy("status"). */ labels?: Ref[]; /** This is what a page of Blade gets: the names that the page can have. */ page?: string[] }
  | { is: "class"; klass: string }
  | { is: "text"; value: string; /** The columns that are part of it, as in "$post->title (new)". */ refs?: Ref[] }
  | { is: "number"; /** In a list that is written out, since names are made from it: "price_{$size}". */ value: string }
  | { is: "resource"; klass: string; inner: Value }
  | { is: "other"; /** Known to be null, which is not the same as unknown. */ nothing?: boolean; /** Can be anything, also something that uses a table. Without this it is a date, a text, a file and so on. */ unknown?: boolean; /** Where the code asks is_array($value), and nothing shows that a list is ever given. */ unlikely?: boolean };

/** What a pipeline gives to each of its parts, to hand on what it got. */
const NEXT: Value = { is: "class", klass: "" };
const OTHER: Value = { is: "other" }, NOTHING: Value = { is: "other", nothing: true }, UNKNOWN: Value = { is: "other", unknown: true };
const one = (model: Model, loaded: Loaded = new Loaded(), only: string[] | null = null): Value & { is: "model" } => ({ is: "model", model, pending: new Set(), loaded, only });
const fresh = (table: string | null, model: Model | null = null, connection = model?.connection ?? ""): Query => ({ is: "query", table, model, reads: new Set(), notes: [], extra: new Map(), with: [], connection, inner: new Set(), shaped: new Map() });
const FILTERS = /^(or)?[wW]here(Not|Any|All|None|In|NotIn|Null|NotNull|Between|NotBetween|BetweenColumns|NotBetweenColumns|Column|Exists|NotExists|Date|Month|Day|Year|Time|JsonContains|JsonDoesntContain|JsonContainsKey|JsonDoesntContainKey|JsonLength|JsonOverlaps|Like|NotLike|FullText|IntegerInRaw|IntegerNotInRaw|KeyNot|Past|Future|Today|NowOrPast|NowOrFuture|BeforeToday|AfterToday)?$|^(or)?[hH]aving(Between|Null|NotNull)?$|^(orderBy|orderByDesc|groupBy|reorder|distinct|on|orOn)$/;
/** Both sides of these are columns. */
const PAIRS = /^(on|orOn|(or)?[wW]here(Column|(Not)?BetweenColumns))$/;
/** Part of a query that names no column. */
const PLAIN = new Set(["query", "newQuery", "newModelQuery", "limit", "take", "skip", "offset", "forPage", "sharedLock", "inRandomOrder", "toBase", "withCasts", "clone", "onlyTrashed", "without", "withoutGlobalScope", "withoutGlobalScopes", "withoutEagerLoads", "withoutTrashed", "useWritePdo", "beforeQuery", "afterQuery",
  "timeout", "useIndex", "forceIndex", "ignoreIndex", "lock", "groupLimit", "getQuery", "withoutTimestamps", "reorderDesc", "as", "using", "withTimestamps", "newInstance"]);
const READS = new Set(["get", "all", "first", "firstOrFail", "find", "findOrFail", "findMany", "paginate", "simplePaginate", "cursorPaginate", "cursor", "count", "exists", "doesntExist", "sum", "avg", "average", "max", "min",
  "pluck", "value", "chunk", "chunkById", "each", "eachById", "lazy", "lazyById", "sole", "firstWhere", "findOr", "firstOr", "implode", "firstOrNew", "findOrNew", "findSole", "soleValue", "valueOrFail", "chunkMap", "chunkByIdDesc", "lazyByIdDesc", "rawValue", "numericAggregate", "getModels", "existsOr", "doesntExistOr", "getCountForPagination"]);
const NUMBER = new Set(["sum", "avg", "average", "max", "min", "pluck", "value", "soleValue", "valueOrFail"]);
const ONE = new Set(["first", "firstOrFail", "find", "findOrFail", "sole", "firstWhere", "findOr", "firstOr", "firstOrNew", "findOrNew", "findSole"]);
const WRITES = new Set(["create", "insert", "insertGetId", "insertOrIgnore", "forceCreate", "createQuietly", "update", "updateQuietly", "upsert", "updateOrCreate", "updateOrInsert", "firstOrCreate", "delete", "forceDelete", "destroy", "increment", "decrement", "truncate",
  "save", "saveQuietly", "push", "restore", "touch", "sync", "attach", "detach", "syncWithoutDetaching", "toggle", "updateExistingPivot", "saveMany", "createMany", "saveOrFail", "insertUsing", "insertOrIgnoreUsing", "fillAndInsert", "fillAndInsertOrIgnore", "fillAndInsertGetId", "incrementEach", "decrementEach", "updateFrom", "createManyQuietly", "saveManyQuietly", "createOrRestore", "firstOrCreateQuietly", "syncWithPivotValues", "forceDestroy", "updateOrFail", "deleteOrFail", "createOrFirst"]);
const RAW = new Set(["whereRaw", "orWhereRaw", "selectRaw", "orderByRaw", "havingRaw", "groupByRaw", "fromRaw"]);
/** $rows->each->delete() */
/** Methods of a collection that a class of the project hardly has by the same name. */
const LISTS = new Set(["map", "mapWithKeys", "flatMap", "each", "filter", "reject", "values", "keyBy", "groupBy", "pluck", "sortBy", "sortByDesc", "isEmpty", "isNotEmpty", "contains", "reduce", "implode", "unique"]);
const HIGHER = new Set(["average", "avg", "contains", "each", "every", "filter", "first", "flatMap", "groupBy", "keyBy", "map", "max", "min", "partition", "reject", "some", "sortBy", "sortByDesc", "sum", "unique"]);
/** Methods that hand back what they were called on. */
const SAME = new Set(["fresh", "refresh", "tap", "makeHidden", "makeVisible", "append", "attributesToArray", "withoutRelations", "unique", "values", "filter", "sortBy", "sortByDesc", "reverse", "take", "reject", "loadMissing", "all", "toArray", "sort", "slice", "keyBy", "groupBy", "concat", "merge", "collect", "onQueue", "onConnection", "delay", "afterCommit"]);
/** What Eloquent offers on a row without using a table. Any other method that has no code in the project comes from a package. */
const HARMLESS = /^(get|set|is|was|has|merge|sync|unset|offset|to|make|broadcast|qualify|without|discard|initialize|fire|uses|resolve|route|encode|from|as|add)[A-Z]|^(is|only|except|trashed|relationLoaded|newInstance|newCollection|tap|jsonSerialize|cachedValue|enableLogging|preventsLazyLoading|incrementing|refresh|when|unless|dd|dump|currentAccessToken|tokenCan|tokenCant|withAccessToken|can|cannot|cant|canAny|markEmailAsVerified|sendEmailVerificationNotification|sendPasswordResetNotification|preferredLocale)$/;
/** Methods of Laravel's own model among those names. On a model with a trait of a package, any other may be of the package: $user->hasRole(), $post->getFirstMedia(). */
const LARAVEL = /^(get(Attributes?|AttributeValue|RawOriginal|Original|Changes|Dirty|Previous|Key(Name|Type)?|Qualified\w+|Table|Connection(Name|Resolver)?|Route(Key|KeyName)|QueueableId|Queueable\w+|Hidden|Visible|Fillable|Guarded|Casts|Dates|DateFormat|Appends|PerPage|Relations?|RelationValue|MorphClass|ForeignKey|ObservableEvents|TouchedRelations|(Created|Updated|Deleted)AtColumn|Incrementing|GlobalScopes?|Auth\w+|Remember\w+|Email\w+|MutatedAttributes|ArrayableItems)|set(Attribute|RawAttributes|Relations?|Connection|Hidden|Visible|Appends|KeyName|KeyType|Incrementing|PerPage|DateFormat|(Created|Updated)At|RememberToken|Touch\w*|UniqueIds)|has(Attribute|Cast|Getter|GetMutator|SetMutator|AttributeMutator|Appended|GlobalScope|NamedScope|AnyGlobalScopes|VerifiedEmail)|is(Dirty|Clean|Not|Fillable|Guarded|Unguarded|Relation|Ignoring\w*|ForceDeleting|SoftDeletable|ClassCastable|RelationLoaded|Broadcast\w*)|was(Changed|RecentlyCreated)|merge(Casts|Fillable|Guarded|Appends|Hidden|Visible|AttributesFrom\w+)|sync(Original(Attributes?)?|Changes)|unset(Relations?|EventDispatcher)|offset\w+|to(Array|Json|PrettyJson|Resource\w*|Base|Sql|RawSql)|make(Hidden|Visible)(If)?|broadcast\w+|qualify\w+|without\w+|discardChanges|initialize\w+|fire\w+|uses(Timestamps|UniqueIds)|resolve\w+|route\w+|encode\w+|from(Json|DateTime|Float|Encrypted\w+)|as(Date\w*|Json|Timestamp|Decimal)|add(ObservableEvents|GlobalScopes?|Hidden|Visible))$/;
/** What a resource does by itself. Anything else that is called on it, it hands on to its row. */
/** Code that does not look into a row that it gets, or only to write it out. */
const TRUSTED = /^(Illuminate|Symfony|Carbon|Psr|Monolog|Ramsey|GuzzleHttp|Inertia|Doctrine|League\\Fractal|PhpParser|Webmozart|Prettus\\Repository\\Events)\\/;
const RESOURCE = /^(response|resolve|toResponse|withResponse|jsonSerialize|toJson|preserveQuery|withQuery|jsonOptions|when|unless|whenHas|whenNotNull|whenNull|whenCounted|whenExistsLoaded|whenAppended|whenAggregated|whenPivotLoaded|whenPivotLoadedAs|transform|merge|mergeWhen|mergeUnless|attributes)$/;
/** Helpers of Laravel whose result has nothing to do with a table. */
const HELPERS = new Set("now today str response redirect back logger info report view url route asset cookie fake validator bcrypt encrypt decrypt trans __ literal storage_path public_path base_path app_path config request http process context uri broadcast precognitive to_route".split(" "));
/** Results of a list that are not rows of it. */
const COUNTS = /^(count|sum|avg|average|max|min|median|mode|isEmpty|isNotEmpty|implode|join|contains|containsStrict|doesntContain|some|has|hasAny|every|toJson|modelKeys|search|keys|pluck|countBy|total|perPage|currentPage|lastPage|hasPages|hasMorePages|links|nextPageUrl|previousPageUrl|url|percentage|flip|dump|dd|put|push|add|prepend)$/;
/** Calls that only a database offers, whatever they are called on. */
const SURELY = /^(newQuery|insertGetId|insertOrIgnore|upsert|saveQuietly|save|paginate|simplePaginate|cursorPaginate)$|OrFail$|OrCreate$|OrNew$|OrInsert$|^chunkById/;
const EVENTS: Record<string, string[]> = { create: ["saving", "creating", "created", "saved"], update: ["saving", "updating", "updated", "saved"], delete: ["deleting", "trashed", "deleted"], force: ["forceDeleting", "deleting", "deleted", "forceDeleted"], restore: ["restoring", "saving", "updating", "updated", "saved", "restored"] };
/** What is set on the row in these is saved with it. */
const EARLY = new Set(["saving", "creating", "updating", "restoring"]);
/** Calls inside calls that are followed. Where they go deeper, a step says so. */
const DEPTH = 40;
/** Classes behind one interface that are all followed. With more, a step says that it is not certain. */
const KINDS = 8;
/** Calls that are followed for one API. Few need a third of this. After it, a method that this API has already used
 * counts as doing the same again, whatever it is given, so that every method is still followed once. */
/** What a call has done, to do it again without following it. */
type Known = { /** Only the same for an API with these models in its address. */ address?: string; steps: Step[]; usage: Map<string, Usage>; result: Value; waiting: Map<Node, { file: File; line: number }>; ran: Set<Node>; /** It returned $this. */ itself?: boolean; /** What it wrote into its own object. */ after?: Map<string, Value>; /** The static properties it set. */ wrote?: Map<string, Value> };
/** Variables that every page has, or that a component gets from its content. */
const ALWAYS = new Set(["errors", "slot", "attributes", "loop", "message", "component", "app", "__env", "__data", "__path", "_instance", "this"]);
/** Classes that make a text, a number or a date from what they get. */
const HELPS = /^(Str|Carbon|Number|Js|(Illuminate\\Support\\(Str|Number|Carbon|Js|Facades\\Date))|Carbon\\Carbon(Immutable)?)$/;
/** What leaves a row as it is. */
const UNTOUCHED = /^(load|loadMissing|loadCount|only|makeHidden|setHidden|toArray|toJson|jsonSerialize|relationLoaded|getKey|getRouteKey|is|isNot|exists)$/;
const LOGIN = /^(login|logout|logoutCurrentDevice|logoutOtherDevices|attempt|attemptWhen|validate|once|loginUsingId|onceUsingId|sendResetLink|reset)$/;
const CALLS = 5000;
const CUT = `This API makes more than ${CALLS} calls. After those, a method that was already followed counts as doing the same again, also when it is given something else`;

class Scope {
  vars = new Map<string, Value>();
  self: Value | null;
  klass: Klass | null;
  file: File;
  results: Value[] = [];
  get returned(): Value { return either(this.results); }
  /** The method that answers the request, so that its return is an answer. */
  top = false;
  /** Parameters that cannot be null, with what was given for them. */
  sure = new Map<string, Value>();
  /** The code of a page of Blade. What it writes is in the answer. */
  page = false;
  /** Inside a condition or loop, where a return ends more than itself. */
  depth = 0;
  constructor(file: File, klass: Klass | null, self: Value | null) { this.file = file; this.klass = klass; this.self = self; }
  copy(): Scope { const next = new Scope(this.file, this.klass, this.self); next.vars = new Map(this.vars); next.depth = 0; next.page = this.page; return next; }
}

export class Tracer {
  project: Project;
  tables: Tables;
  models: Map<string, Model>;
  /** For one class only: "class|interface". */
  private contextual = new Map<string, string>();
  bindings = new Map<string, string>();
  listeners = new Map<string, string[]>();
  /** Functions that providers give to Event::listen and Gate::define, and the policies that they name. */
  private heard = new Map<string, Value[]>();
  /** Listeners of names with "*" in them. */
  private wild: { pattern: string; fits: RegExp; run: string | Value }[] = [];
  /** Places that listen to an event whose name cannot be known. */
  private loose: { file: string; line: number; /** The events, when those are known. */ names: string[] | null }[] = [];
  private gates = new Map<string, Value>();
  /** What Gate::before() and Gate::after() run at every check. */
  private always: Value[] = [];
  private policies = new Map<string, string>();
  /** Functions that were made and may use a table, but did not run yet. */
  private waiting = new Map<Node, { file: File; line: number }>();
  private ran = new Set<Node>();
  /** Every call and every "new" that was looked at for some API. */
  private seen = new WeakSet<object>();
  /** Static properties, by "class::name". */
  /** Static properties. What a call does depends on them, so they are part of what it is remembered by. */
  private statics = new Map<string, Value>();
  private state = "";
  private wrote = new Map<string, Value>();
  private setStatic(key: string, value: Value): void {
    this.statics.set(key, value);
    this.wrote.set(key, value);
    const print = fingerprint(value);
    if (print === null) this.cut = -1; // such as a query: not remembered, so that it happens each time
    this.state = [...this.statics].filter(([, v]) => !plain(v)).map(([k, v]) => `${k}=${fingerprint(v) ?? `!${this.calls}`}`).sort().join("\u0003");
  }
  /** Methods that providers add to queries and collections. */
  /** What a provider gave a name: a rule, a limit of requests, or a way to log in, as in "RateLimiter api". */
  private provided = new Map<string, Value>();
  private macros = new Map<string, { file: File; node: Node; /** The class that got it. */ on: string }>();
  /** Route::bind("post", fn ($value) => ...) */
  private binders = new Map<string, { file: File; node: Node }>();
  /** Short names of middleware, and what runs before every route of a group. */
  private aliases = new Map<string, string>();
  private groups = new Map<string, { first: string[]; last: string[] }>();
  private steps: Step[] = [];
  private usage = new Map<string, Usage>();
  private stack: string[] = [];
  /** What a method did when it was called with the same values before. Many APIs share the same helpers. */
  private memory = new Map<string, Known>();
  /** What each middleware does. */
  private guarded = new Map<string, Known>();
  private remember: boolean;
  /** Calls followed for this API, and what each method did when it was last followed. */
  private calls = 0;
  private latest = new Map<Node, Known>();
  private short = false;
  /** Counts the places where a method was not followed because it is already running. */
  /** The outermost call that something was left out for. What lies inside that call depends on where it was made, and
   * is not remembered. The call itself is: a method that calls itself always ends the same way. */
  private cut = Infinity;
  /** While a resource shapes the answer, what it reads is also sent. */
  private sending = false;
  /** What is left of ??, which may be missing. */
  private perhaps = new WeakSet<Node>();

  constructor(project: Project, tables: Tables, models: Map<string, Model>, remember = true) {
    this.remember = remember;
    this.project = project;
    this.tables = tables;
    this.models = models;
    for (const model of models.values()) {
      model.table = tables.key(model.table, model.connection);
      for (const relation of model.relations.values()) if (relation.pivot) relation.pivot = tables.key(relation.pivot, model.connection);
      for (const relation of model.relations.values()) if (relation.through) relation.through = { ...relation.through, table: tables.key(relation.through.table, model.connection) };
    }
    this.readProviders();
    this.readMiddleware();
  }

  /** Interfaces bound to classes, and listeners of events. */
  private readProviders(): void {
    for (const file of this.project.files) {
      const seen = new Set<Node>();
      let ways: ReturnType<typeof rounds> | undefined;
      const loops = () => (ways ??= rounds(this.project, file, [...this.project.classes.values()].find((k) => k.file === file)?.name ?? null, file.tree));
      for (const node of walk(file.tree)) {
        if (node.kind === "foreach" && node.source.kind === "propertylookup" && node.source.what.name === "this" && text(node.source.offset) === "listen") { // $listen is read below
          for (const call of walk(node.body)) if (call.kind === "call" && text(call.what.offset) === "listen") seen.add(call);
        }
        if (node.kind === "call" && ["bind", "singleton", "scoped", "bindIf"].includes(text(node.what.offset))) {
          const [a, b] = args(node);
          const target = this.madeBy(file, b);
          if (a?.kind === "staticlookup" && target) this.bindings.set(this.project.resolve(file, a.what), target);
          if (isString(a) && target) this.bindings.set(a.value, target);
          if ([a, b].some((n) => n?.kind === "variable")) for (const vars of loops().get(node) ?? []) { // foreach ($this->repositories as $contract => $class) $this->app->bind($contract, $class)
            const [contract, made] = [a, b].map((n) => this.project.literal(file, n, vars));
            if (contract && made && this.project.classes.has(made)) this.bindings.set(contract, made);
          }
        }
        if (node.kind === "call" && ["composer", "creator", "share"].includes(text(node.what.offset)) && (short(text(node.what.what)) === "View" || /view/i.test(node.what.what.loc?.source ?? ""))) this.readComposer(file, node);
        if (node.kind === "call" && !seen.has(node)) {
          for (const vars of (/^(listen|define)$/.test(text(node.what.offset)) ? loops().get(node) : null) ?? [new Map<string, Node>()]) this.readListener(file, node, vars);
        }
        if (node.kind === "property" && text(node.name) === "policies" && node.value?.kind === "array") {
          for (const item of node.value.items) if (item?.key?.kind === "staticlookup" && item.value.kind === "staticlookup") this.policies.set(this.project.resolve(file, item.key.what), this.project.resolve(file, item.value.what));
        }
        if (node.kind === "call" && text(node.what.offset) === "give") { // when(A::class)->needs(B::class)->give(C::class)
          const { calls } = chain(node), [when, needs, give] = ["when", "needs", "give"].map((n) => calls.find((c) => c.name === n)?.args[0]);
          const wanted = this.project.literal(file, needs), target = this.madeBy(file, give);
          for (const one of when?.kind === "array" ? when.items.map((i: Node) => i.value) : [when]) { const klass = this.project.literal(file, one); if (klass && wanted && target) this.contextual.set(`${klass}|${wanted}`, target); }
        }
        if (node.kind === "property" && ["bindings", "singletons"].includes(text(node.name)) && node.value?.kind === "array") {
          for (const item of node.value.items) if (item?.value?.kind === "staticlookup" && (isString(item.key) || item.key?.kind === "staticlookup")) this.bindings.set(isString(item.key) ? item.key.value : this.project.resolve(file, item.key.what), this.project.resolve(file, item.value.what));
        }
        if (node.kind === "property" && text(node.name) === "listen" && node.value?.kind === "array") {
          for (const { key, value } of node.value.items) {
            const event = key && this.project.literal(file, key);
            if (!event) continue;
            for (const one of value.kind === "array" ? value.items.map((i: Node) => i?.value) : [value]) {
              const [klass, method] = one?.kind === "array" ? one.items.map((i: Node) => this.project.literal(file, i?.value)) : [this.project.literal(file, one)];
              if (klass) this.listen(event, method && method !== "handle" ? `${klass}@${method}` : klass);
            }
          }
        }
      }
    }
    for (const klass of this.project.classes.values()) { // Laravel finds these by the type of handle()
      const subscribe = this.project.method(klass.name, "subscribe"); // returns [Event::class => "method"]
      for (const node of subscribe ? walk(subscribe.node.body) : []) {
        if (node.kind !== "return" || node.expr?.kind !== "array") continue;
        for (const item of node.expr.items) {
          const event = item?.key && this.project.literal(klass.file, item.key);
          for (const n of event ? walk(item.value) : []) if (isString(n)) this.listen(event, `${klass.name}@${n.value}`);
        }
      }
      if (!/\\Listeners\\/.test(klass.name)) continue;
      for (const method of klass.node.body.filter((n: Node) => n.kind === "method" && /^handle|^__invoke$/.test(text(n.name)))) {
        const type = method.arguments[0]?.type;
        for (const one of type?.kind === "uniontype" ? type.types : [type]) if (one?.kind === "name") this.listen(this.project.resolve(klass.file, one), text(method.name) === "handle" ? klass.name : `${klass.name}@${text(method.name)}`);
      }
    }
  }

  /** View::composer("layouts.*", MenuComposer::class) and View::share("menu", $menu) */
  private readComposer(file: File, node: Node): void {
    const [a, b] = args(node), home = [...this.project.classes.values()].find((k) => k.file === file) ?? null;
    if (text(node.what.offset) === "share") {
      if (!home || !this.project.is(home.name, "ServiceProvider")) return; // it is followed where it runs
      for (const [key, value] of a?.kind === "array" ? a.items.map((i: Node) => [i?.key, i?.value]) : [[a, b]]) { const name = this.project.literal(file, key); if (name && value) this.everywhere.set(name, { file, node: value }); }
      return;
    }
    const names = (a?.kind === "array" ? a.items.map((i: Node) => i?.value) : [a]).map((n: Node) => this.project.literal(file, n)).filter(Boolean) as string[];
    const run = b?.kind === "closure" || b?.kind === "arrowfunc" ? { is: "function", node: b, scope: new Scope(file, home, home && { is: "class", klass: home.name }) } as Value : this.project.literal(file, b);
    if (run) for (const name of names) this.composers.push({ fits: new RegExp(`^${name.replaceAll("/", ".").split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`), run });
  }

  private listen(event: string, listener: string): void {
    if (event.includes("*")) { this.wildly(event, listener); return; }
    const known = this.listeners.get(event) ?? [];
    if (!known.includes(listener)) this.listeners.set(event, [...known, listener]);
  }

  private wildly(pattern: string, run: string | Value): void {
    this.wild.push({ pattern, fits: new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "s"), run });
  }

  /** Event::listen(A::class, B::class), Gate::define("name", fn () => ...) and Gate::policy(A::class, B::class). */
  private readListener(file: File, node: Node, vars = new Map<string, Node>()): void {
    const name = text(node.what.offset), [a, last] = args(node), on = node.what.kind === "staticlookup" ? short(text(node.what.what)) : text(node.what.what);
    if (!["listen", "macro", "mixin", "bind", "policy", "before", "after", "define", "for", "viaRequest"].includes(name) && !/^extend/.test(name)) return;
    const written = last?.kind === "variable" && !vars.has(last.name) ? [...walk(file.tree)].findLast((n) => n.kind === "assign" && n.left.kind === "variable" && n.left.name === last.name && ["closure", "arrowfunc"].includes(n.right.kind) && n.loc.start.line <= node.loc.start.line)?.right : null; // $forget = fn () => ...
    const b = written ?? last, home = [...this.project.classes.values()].find((k) => k.file === file) ?? null;
    const held = (n: Node): Value | null => (n?.kind === "closure" || n?.kind === "arrowfunc" ? { is: "function", node: n, scope: new Scope(file, home, home && { is: "class", klass: home.name }) } : null);
    const { what } = node.what, events = on === "Event" || /^(events|dispatcher)$/i.test(on) || (what?.kind === "offsetlookup" && isString(what.offset) && what.offset.value === "events") || (what?.kind === "call" && isString(args(what)[0]) && args(what)[0].value === "events");
    if (name === "listen" && events) {
      const run = b ?? a, made = held(run) ?? (run?.kind === "call" ? held(args(run)[0]) : null), type = !b && made?.is === "function" ? made.node.arguments[0]?.type : null; // also queueable(function ...)
      const literal = (n: Node) => this.project.literal(file, n, vars);
      const names: (string | null)[] = type ? (type.kind === "uniontype" ? type.types : [type]).map((t: Node) => (t.kind === "name" ? this.project.resolve(file, t) : null)) : a?.kind === "array" ? a.items.map((i: Node) => literal(i?.value)) : [literal(a)];
      // [$this, "saved"], $this->saved(...) and self::saved(...) in a class that subscribes
      const own = (n: Node): string | null => n?.kind === "staticlookup" && text(n.offset) === "class" ? own(n.what) : (n?.kind === "variable" && n.name === "this") || /^(self|static)reference$/.test(n?.kind ?? "") || (n?.kind === "name" && /^(self|static)$/.test(text(n))) ? [...this.project.classes.values()].find((k) => k.file === file)?.name ?? null : null;
      const [klass, method] = b?.kind === "array" ? b.items.map((i: Node) => own(i?.value) ?? literal(i?.value)) : b?.kind === "call" && b.arguments[0]?.kind === "variadicplaceholder" ? [own(b.what.what), text(b.what.offset)] : [literal(b)];
      if (!klass && !made) this.loose.push({ file: file.path, line: node.loc.start.line, names: names.includes(null) ? null : names as string[] });
      else for (const event of names) {
        if (!event) { this.loose.push({ file: file.path, line: node.loc.start.line, names: null }); continue; }
        if (made && event.includes("*")) this.wildly(event, made);
        else if (made) this.heard.set(event, [...(this.heard.get(event) ?? []), made]);
        else if (klass) this.listen(event, method && method !== "handle" ? `${klass}@${method}` : klass);
      }
    }
    if (name === "macro" && isString(a) && held(b)) this.macros.set(a.value, { file, node: b, on });
    if (name === "mixin" && a?.kind === "new" && a.what.kind === "name") { // each method gives a function
      const klass = this.project.classes.get(this.project.resolve(file, a.what));
      for (const n of klass?.node.body ?? []) {
        const given = n.kind === "method" && n.body ? [...walk(n.body)].find((x) => x.kind === "return")?.expr : null;
        if (given?.kind === "closure" || given?.kind === "arrowfunc") this.macros.set(text(n.name), { file: klass!.file, node: given, on });
      }
    }
    if ((on === "Validator" && /^extend(Implicit|Dependent)?$/.test(name)) || (on === "RateLimiter" && name === "for") || (on === "Auth" && name === "viaRequest")) {
      const [klass, method] = (this.project.literal(file, b) ?? "").split("@"), found = klass ? this.project.method(klass, method ?? "__invoke") ?? this.project.method(klass, "validate") : null, key = this.project.literal(file, a);
      const run = held(b) ?? (found && { is: "method", found, self: { is: "class", klass } } as Value);
      if (key && run) this.provided.set(`${on} ${key}`, run);
    }
    if (name === "extend" && what && a?.kind === "staticlookup") { // $app->extend(A::class, fn ($a) => new B($a))
      const wrapped = this.project.resolve(file, a.what), outer = this.madeBy(file, b);
      if (outer && outer !== wrapped) { this.contextual.set(`${outer}|${wrapped}`, this.bindings.get(wrapped) ?? wrapped); this.bindings.set(wrapped, outer); }
    }
    if (on === "Route" && name === "bind" && isString(a) && held(b)) this.binders.set(a.value, { file, node: b });
    if (on !== "Gate") return;
    if (name === "policy") { const [model, policy] = [a, b].map((n) => this.project.literal(file, n)); if (model && policy) this.policies.set(model, policy); }
    if ((name === "before" || name === "after") && a) {
      const [klass, method] = a.kind === "array" ? a.items.map((i: Node) => this.project.literal(file, i?.value)) : [this.project.literal(file, a), "__invoke"];
      const found = klass && method ? this.project.method(klass, method) : null, value = held(a) ?? (found && { is: "method", found, self: { is: "class", klass } } as Value);
      if (value) this.always.push(value);
    }
    const ability = name === "define" ? this.project.literal(file, a, vars) : null;
    if (ability) {
      const [klass, method] = b?.kind === "array" ? b.items.map((i: Node) => this.project.literal(file, i?.value, vars)) : (this.project.literal(file, b, vars) ?? "").split("@");
      const found = klass ? this.project.method(klass, method || "__invoke") : null, value = held(b) ?? (found && { is: "method", found, self: { is: "class", klass } } as Value);
      if (value) this.gates.set(ability, value);
    }
  }

  /** The class that a binding makes: B::class, or a function that returns new B or $app->make(B::class). */
  private madeBy(file: File, node: Node): string | null {
    if (node?.kind === "staticlookup") return this.project.resolve(file, node.what);
    if (node?.kind !== "closure" && node?.kind !== "arrowfunc") return null;
    const result = node.kind === "arrowfunc" ? node.body : [...walk(node.body)].filter((n) => n.kind === "return").at(-1)?.expr;
    if (result?.kind === "new" && result.what.kind === "name") return this.project.resolve(file, result.what);
    const first = result?.kind === "call" ? args(result)[0] : null;
    return first?.kind === "staticlookup" && text(first.offset) === "class" ? this.project.resolve(file, first.what) : null;
  }

  /** Middleware of Laravel 11 and later stands in bootstrap/app.php, before that in app/Http/Kernel.php. */
  private readMiddleware(): void {
    const group = (name: string) => { const g = this.groups.get(name) ?? { first: [], last: [] }; this.groups.set(name, g); return g; };
    const names = (file: File, node: Node) => [...walk(node)].filter((n) => isString(n) || (n.kind === "staticlookup" && text(n.offset) === "class")).map((n) => (isString(n) ? n.value as string : this.project.resolve(file, n.what)));
    const pairs = (file: File, node: Node) => { for (const item of node?.items ?? []) if (isString(item?.key) && item.value.kind === "staticlookup") this.aliases.set(item.key.value, this.project.resolve(file, item.value.what)); };
    for (const file of this.project.files.filter((f) => f.path === "bootstrap/app.php" || f.path.endsWith("Http/Kernel.php"))) {
      for (const node of walk(file.tree)) {
        if (node.kind === "property" && ["routeMiddleware", "middlewareAliases"].includes(text(node.name))) pairs(file, node.value);
        if (node.kind === "property" && text(node.name) === "middlewareGroups") for (const item of node.value.items) if (isString(item.key)) group(item.key.value).last.push(...names(file, item.value));
        if (node.kind === "property" && text(node.name) === "middleware" && file.path.endsWith("Kernel.php")) for (const g of ["api", "web"]) group(g).first.unshift(...names(file, node.value));
        if (node.kind !== "call" || node.what.kind !== "propertylookup") continue;
        const method = text(node.what.offset), given = node.arguments as Node[];
        if (method === "group" && isString(given[0]) && given[1]) group(given[0].value).last.push(...names(file, given[1]));
        if (method === "alias") pairs(file, given[0]);
        if (method === "api" || method === "web") for (const a of given) if (a.kind === "namedargument" && ["append", "prepend"].includes(a.name)) group(method)[a.name === "append" ? "last" : "first"].push(...names(file, a.value));
        if (method === "append" || method === "prepend") for (const g of ["api", "web"]) group(g)[method === "append" ? "last" : "first"].push(...names(file, given));
        if ((method === "appendToGroup" || method === "prependToGroup") && isString(given[0])) group(given[0].value)[method === "appendToGroup" ? "last" : "first"].push(...names(file, given.slice(1)));
      }
    }
  }

  /** What a controller asks for itself, in its constructor or in middleware(). */
  private ofController(route: Route): string[] {
    const { handler } = route, result: string[] = [];
    if (handler.kind !== "method") return result;
    const add = (file: File, named: Node, rest: (name: string) => Node | undefined) => {
      const list = (n: Node): Node[] => (n?.kind === "array" ? n.items.map((i: Node) => i.value) : n ? [n] : []);
      const methods = (name: string) => list(rest(name)).map((n) => this.project.literal(file, n));
      const only = methods("only"), except = methods("except");
      if ((only.length && !only.includes(handler.method)) || except.includes(handler.method)) return;
      for (const n of list(named)) { const name = this.project.literal(file, n); if (name) result.push(name); }
    };
    const made = this.project.method(handler.klass, "__construct"), own = this.project.method(handler.klass, "middleware");
    for (const node of made ? walk(made.node.body) : []) {
      if (node.kind !== "expressionstatement") continue;
      const { root, calls } = chain(node.expression);
      if (root?.name === "this" && calls[0]?.name === "middleware") add(made!.owner.file, calls[0].args[0], (name) => { const c = calls.find((x) => x.name === name); return c && c.args.length > 1 ? { kind: "array", items: c.args.map((value) => ({ value })) } : c?.args[0]; });
    }
    for (const node of own?.node.isStatic ? walk(own.node.body) : []) {
      if (node.kind !== "return" || node.expr?.kind !== "array") continue;
      for (const { value } of node.expr.items) {
        if (value.kind !== "new") add(own!.owner.file, value, () => undefined);
        else add(own!.owner.file, value.arguments[0]?.kind === "namedargument" ? value.arguments[0].value : value.arguments[0], (name) => value.arguments.find((x: Node) => x.kind === "namedargument" && x.name === name)?.value ?? [value.arguments[1], value.arguments[2]].filter((x) => x?.kind !== "namedargument")[name === "only" ? 0 : 1]);
      }
    }
    return result;
  }

  private middleware(route: Route): void {
    const list: { klass: string; label: string }[] = [], without = new Set(route.without.map((w) => this.aliases.get(w) ?? w));
    const include = (written: string, open: string[] = []): void => {
      const name = written.split(":")[0], group = this.groups.get(name), klass = this.aliases.get(name) ?? name;
      if (without.has(written) || without.has(name) || without.has(klass) || open.includes(name)) return;
      if (group && !this.project.classes.has(klass)) { for (const one of [...group.first, ...group.last]) include(one, [...open, name]); if (["api", "web"].includes(name)) return; }
      const label = klass === name && name.includes("\\") ? short(name) + written.slice(name.length) : written;
      if (!list.some((l) => l.klass === klass && l.label === label)) list.push({ klass, label });
    };
    if (route.stack && !route.middleware.includes(route.stack)) for (const one of [...(this.groups.get(route.stack)?.first ?? []), ...(this.groups.get(route.stack)?.last ?? [])]) include(one);
    for (const written of [...route.middleware, ...this.ofController(route)]) include(written);
    const named = list.map((l) => /^auth(?:enticate)?:([\w-]+)/i.exec(l.label)?.[1]).find((g) => g && (this.guards ??= this.readGuards()).get(g));
    this.acting = named && this.guards!.get(named) !== this.guards!.get("") ? named : ""; // the usual one needs no name
    const plain: string[] = [];
    for (const { klass, label } of list) {
      let found = this.project.method(klass, "handle"), runs = klass;
      if (!found) { // the tokens that a package asks for
        const guard = /^auth(?:enticate)?(?::([\w-]+))?(?=,|$)/i.exec(label);
        this.guards ??= this.readGuards();
        const tokens = guard && { sanctum: "Laravel\\Sanctum\\Guard", passport: "Laravel\\Passport\\Guard" }[this.drivers.get(guard[1] ?? "") ?? guard[1] ?? ""];
        if (tokens) { found = this.project.method(tokens, "handle"); runs = tokens; }
        const own = this.provided.get(guard ? `Auth ${this.drivers.get(guard[1] ?? "")}` : `RateLimiter ${/^throttle:([\w-]+)$/.exec(label)?.[1]}`);
        if (own) {
          const steps = this.inside(() => this.invoke(own, [OTHER], new Scope(route.file, null, null), { loc: { start: { line: route.line } } } as Node)).filter((s) => s.kind !== "respond");
          if (steps.length) { this.step({ kind: "auth", text: label, steps }, route.file, route.line); continue; }
        }
      }
      if (!found && /^can:/.test(label)) {
        const [ability, ...on] = label.slice(4).split(","), { handler } = route, owner = handler.kind === "method" ? this.project.method(handler.klass, handler.method) : null;
        const given = on.map((name): Value => {
          if (this.models.has(name)) return { is: "class", klass: name };
          const p = (owner?.node ?? (handler.kind === "closure" ? handler.node : null))?.arguments.find((x: Node) => text(x.name) === name || snake(text(x.name)) === name);
          return (p && this.typed(owner?.owner.file ?? route.file, p.type)) ?? OTHER;
        });
        this.ask(ability, given[0] ?? NOTHING, new Scope(route.file, null, null), { loc: { start: { line: route.line } } } as Node);
        continue;
      }
      if (!found) { plain.push(label); continue; }
      const { steps, usage, waiting, ran } = this.guard(runs, found);
      add(this.usage, usage);
      for (const n of ran) this.ran.add(n);
      for (const [n, at] of waiting) this.waiting.set(n, at);
      if (steps.length) this.step({ kind: "auth", text: label, steps }, found.owner.file, found.node.loc.start.line);
    }
    if (plain.length) this.step({ kind: "auth", text: plain.join(", ") }, route.file, route.line);
  }

  /** What a middleware does. That is the same for every API, so it is followed once, and has its own number of calls. */
  private guard(klass: string, found: { owner: Klass; node: Node }): Known {
    const id = `${this.acting}|${klass}`, here = `${id}|${this.address}`, known = this.guarded.get(id) ?? this.guarded.get(here);
    if (known) return known;
    this.heeded = false;
    const { usage, waiting, ran, statics, state, wrote } = this;
    Object.assign(this, { usage: new Map(), waiting: new Map(), ran: new Set(), statics: new Map(), state: "", wrote: new Map(), calls: 0, latest: new Map(), short: false, cut: Infinity });
    const steps = this.inside(() => {
      const self = this.make(klass, []), scope = new Scope(found.owner.file, found.owner, self);
      scope.top = true;
      this.parameters(found.node, scope, [OTHER, { is: "class", klass: "$next" }]);
      this.body(found.node, scope);
      const after = this.project.method(klass, "terminate");
      if (after) this.run(after, self, []);
      if (this.short) this.step({ kind: "unsure", text: CUT }, found.owner.file, found.node.loc.start.line);
    }).filter((s) => s.kind !== "respond"); // the last answer is that of the API
    const result: Known = { steps, usage: this.usage, result: OTHER, waiting: this.waiting, ran: this.ran };
    this.guarded.set(this.heeded ? here : id, result); // one that asks for a model in the address is followed for each
    Object.assign(this, { usage, waiting, ran, statics, state, wrote, calls: 0, latest: new Map(), short: false, cut: Infinity });
    return result;
  }

  trace(route: Route): Flow {
    this.acting = "";
    this.steps = [];
    this.usage = new Map();
    this.stack = [];
    this.waiting = new Map();
    this.ran = new Set();
    this.statics = new Map();
    this.state = "";
    this.wrote = new Map();
    this.calls = 0;
    this.latest = new Map();
    this.short = false;
    this.addressed = this.inAddress(route);
    this.address = [...this.addressed].map(([n, v]) => `${n}:${fingerprint(v)}`).join();
    this.heeded = false;
    this.middleware(route);
    const before = this.usage;
    this.usage = new Map();
    const { handler } = route;
    let guards = this.steps.length;
    if (handler.kind === "closure") {
      const scope = new Scope(route.file, null, null);
      this.parameters(handler.node, scope, [], route);
      scope.top = true;
      this.body(handler.node, scope);
      if (handler.node.kind === "arrowfunc") { this.shaped(scope.returned, scope, handler.node); this.step({ kind: "respond", text: this.answer(handler.node.body) }, route.file, route.line); this.respond(scope.returned); }
    } else if (handler.kind === "method") {
      const found = this.project.method(handler.klass, handler.method), magic = found ? null : this.project.method(handler.klass, "__call");
      const klass = this.project.classes.get(handler.klass);
      if (!found && handler.method === "__invoke" && this.project.wired(handler.klass)) {
        const scope = new Scope(route.file, null, null), node = { loc: { start: { line: route.line } } } as Node;
        this.livewire(handler.klass, new Map(), scope, node, route);
        const named = klass?.node.attrGroups?.flatMap((g: Node) => g.attrs).find((a: Node) => short(text(a.name)) === "Layout")?.args?.[0], layout = [isString(named) ? named.value : null, "components.layouts.app", "layouts.app"].find((n) => n && this.project.template(n));
        if (layout) this.showOne(layout, new Map(), scope, node);
        this.step({ kind: "respond", text: "Answer with a page" }, route.file, route.line);
      } else if (magic) {
        const self = this.make(handler.klass, []);
        guards = this.steps.length;
        this.run(magic, self, [{ is: "text", value: handler.method }, { is: "array", keys: null, items: new Map() }], route);
      } else if (!found && klass && !this.foreign(klass)) this.step({ kind: "note", text: `${klass.short} has no method ${handler.method}(), so this API can only answer with an error` }, route.file, route.line);
      else if (!found) this.step({ kind: "unsure", text: `${short(handler.klass)}::${handler.method}() was not found in the project` }, route.file, route.line);
      else {
        const self = this.make(handler.klass, []);
        guards = this.steps.length; // what a controller does when it is made belongs to every API of it
        this.run(found, self, [], route);
      }
    } else this.step({ kind: "unsure", text: `The handler is not written out: ${handler.text}` }, route.file, route.line);
    if (this.short) this.step({ kind: "unsure", text: CUT }, route.file, route.line);
    for (const [, { file, line }] of this.waiting) this.step({ kind: "unsure", text: "This function is handed on, and may use a table. What runs it is not in the project" }, file, line);
    return { steps: this.steps, cut: this.short, guards, tables: this.usage, middleware: before };
  }

  // -- noting ----------------------------------------------------------------
  private step(step: Omit<Step, "file" | "line">, file: File, line: number): Step {
    const full: Step = { ...step, text: this.masked(step.text), file: file.path, line };
    if (full.sql) full.sql = this.masked(full.sql);
    this.steps.push(full);
    return full;
  }
  /** The same few texts come by again and again. */
  private masked(code: string): string {
    let known = this.masks.get(code);
    if (known === undefined) this.masks.set(code, known = mask(code));
    return known;
  }
  private masks = new Map<string, string>();
  private at(step: Omit<Step, "file" | "line">, scope: Scope, node: Node): Step {
    // What a package does is shown where the project calls it.
    if (scope.file.described && this.entry) return this.step(step, this.entry.file, this.entry.line);
    const code = step.table && !step.sql ? asked(node) : "";
    return this.step(code ? { ...step, code: this.masked(code) } : step, scope.file, node.loc?.start.line ?? 0);
  }
  /** Where the code of the project went into a package that is described in packages.ts. */
  private entry: { file: File; line: number } | null = null;
  private unsure(message: string, scope: Scope, node: Node): void { this.at({ kind: "unsure", text: message }, scope, node); }
  private remark(message: string, scope: Scope, node: Node): void { this.at({ kind: "note", text: message }, scope, node); }

  /** Names of methods and functions of the project that lead to a table, whatever class they belong to. */
  private leading: Set<string> | null = null;
  private leads(): Set<string> {
    if (this.leading) return this.leading;
    const result = new Set<string>(), calls = new Map<string, Set<string>>();
    const look = (file: File, node: Node) => {
      const name = text(node.name).toLowerCase();
      if (this.touches(file, node.body)) result.add(name);
      const called = calls.get(name) ?? new Set<string>();
      calls.set(name, called);
      for (const n of walk(node.body)) if (n.kind === "call") { const c = text(n.what.kind === "name" ? n.what : n.what.offset); if (c && !READS.has(c) && !SAME.has(c)) called.add(c.toLowerCase()); }
    };
    for (const klass of this.project.classes.values()) for (const n of klass.node.body) if (n.kind === "method" && n.body) look(klass.file, n);
    for (const { file, node } of this.project.functions.values()) look(file, node);
    for (let size = -1; size !== result.size;) { size = result.size; for (const [name, called] of calls) if (!result.has(name) && [...called].some((c) => result.has(c))) result.add(name); }
    return (this.leading = result);
  }

  /** Whether this piece of code itself names a table, a model or a call that only a database has. */
  private touches(file: File, body: Node): boolean {
    let known = this.touchy.get(body);
    if (known === undefined) this.touchy.set(body, known = this.touching(file, body).length > 0);
    return known;
  }
  private touchy = new WeakMap<object, boolean>();
  private risky = new Map<Klass, boolean>();

  private touching(file: File, body: Node): Node[] {
    const names = (n: Node): boolean => {
      if (n.kind === "new") return n.what.kind === "name" && this.models.has(this.project.resolve(file, n.what));
      if (n.kind !== "call") return false;
      if (n.what.kind === "staticlookup" && n.what.what.kind === "name") {
        const klass = short(text(n.what.what)), called = text(n.what.offset);
        if (klass === "DB") return called !== "raw";
        if (this.models.has(this.project.resolve(file, n.what.what))) return !["observe", "addGlobalScope", ...Object.values(EVENTS).flat()].includes(called);
      }
      return n.what.kind !== "name" && SURELY.test(text(n.what.offset));
    };
    return [...walk(body)].filter(names);
  }

  /** Code that uses a table and that no API reached: commands, scheduled work, dead code, or something that is
   * called in a way this tool does not know. Together with the maps, this accounts for every such place. */
  unreached(): { name: string; file: string; line: number }[] {
    const result: { name: string; file: string; line: number }[] = [];
    const look = (file: File, body: Node, name: string) => {
      const left = this.touching(file, body).find((n) => !this.seen.has(n));
      if (left) result.push({ name, file: file.path, line: left.loc?.start.line ?? 0 });
    };
    for (const klass of this.project.classes.values()) {
      if (klass.file.path.startsWith("database/") || klass.file.described) continue;
      for (const n of klass.node.body) if (n.kind === "method" && n.body) look(klass.file, n.body, `${klass.short}::${text(n.name)}()`);
    }
    for (const { file, node } of this.project.functions.values()) look(file, node.body, `${text(node.name)}()`);
    for (const file of this.project.files) if (file.path.startsWith("routes/")) look(file, file.tree, file.path);
    return result.sort((x, y) => x.file.localeCompare(y.file) || x.line - y.line);
  }

  /** Whether a call of this name on something unknown can use a table. */
  private suspicious(name: string): boolean { return READS.has(name) || WRITES.has(name) || RAW.has(name) || /^(or)?[wW]here/.test(name) || this.leads().has(name.toLowerCase()); }

  /** Whether a method that a class gets from outside the project can use a table. Laravel's own code never calls a
   * method of the project by its name, so there only the names that a database has count. */
  private outside(klass: Klass, name: string): boolean { return this.foreign(klass) ? this.suspicious(name) : READS.has(name) || WRITES.has(name) || RAW.has(name) || /^(or)?[wW]here/.test(name); }

  /** Whether a class builds on a controller, service or repository of a package, which has code of its own for tables. */
  private vendored(klass: Klass): boolean {
    return this.project.ancestry(klass.name).some((k) => k.parent && !k.file.described && !this.project.classes.has(k.parent) && /(Controller|Service|Repository)$/.test(k.parent) && !/^(Illuminate|Laravel|Symfony)\\/.test(k.parent));
  }

  /** Whether all code of a class is in the project, so that a method that is not found does not exist. */
  private whole(klass: Klass): boolean {
    return this.project.ancestry(klass.name).every((k) => (!k.parent || this.project.classes.has(k.parent)) && [k, ...this.project.traits(k)].every((t) => !t.file.described && t.traits.every((name) => this.project.classes.has(name))));
  }

  /** Other tables with a column of this name. When there is one, it may have been joined in a way that was not seen. */
  private having(column: string, but: string): string[] { return [...this.tables.values()].filter((t) => t.name !== but && t.columns.has(column)).map((t) => t.name); }

  /** The tables that every query of a model brings along, because a scope joins them, and what it reads there. */
  private brings(model: Model): Map<string, Set<string>> {
    let known = this.brought.get(model);
    if (!known) {
      this.brought.set(model, new Map()); // for a scope that comes back to its own model
      this.inside(() => { const query = this.begin(model); this.settle(query); known = query.extra; });
      this.brought.set(model, known!);
    }
    return known!;
  }
  private brought = new Map<Model, Map<string, Set<string>>>();

  /** Whether the project itself gives this name to a result or a row: "count(*) as total", or $post->total = 1. */
  private named(name: string): boolean {
    let known = this.given.get(name);
    if (known === undefined) { const way = new RegExp(`\\bas\\s+[\`"']?${name}\\b|->${name}\\s*=[^=>]`, "i"); this.given.set(name, known = this.project.files.some((f) => way.test(f.source))); }
    return known;
  }
  private given = new Map<string, boolean>();

  /** Whether a class gets code from a package. What Laravel itself gives to every model and controller does not count,
   * but the ready-made login and password methods do. */
  private foreign(klass: Klass): boolean {
    const known = (name: string) => this.project.classes.has(name) || (/^Illuminate\\/.test(name) && !/^Illuminate\\Foundation\\Auth\\(?!User$|Access\\)/.test(name));
    return this.project.ancestry(klass.name).some((k) => (k.parent && !known(k.parent)) || [k, ...this.project.traits(k)].some((t) => t.file.described || t.traits.some((name) => !known(name))));
  }

  /** The methods whose name fits one of these texts and that lead to a table. Null when nothing is known about the name. */
  private matching(klass: string, names: string[]): { owner: Klass; node: Node }[] | null {
    const parts = names.filter((n) => n.replaceAll(HOLE, "").length > 2), info = this.project.classes.get(klass);
    if (!parts.length || parts.length !== names.length || !info || !this.whole(info) || this.project.method(klass, "__call")) return null;
    const like = new RegExp(`^(${parts.map((n) => n.split(HOLE).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")).join("|")})$`, "i"), abstract = info.node.kind === "interface" || info.node.isAbstract;
    const found = new Map<Node, { owner: Klass; node: Node }>();
    for (const one of [info, ...(abstract ? this.kinds(info) : [])]) for (const k of this.project.ancestry(one.name).flatMap((a) => [a, ...this.project.traits(a)])) {
      for (const n of k.node.body) if (n.kind === "method" && n.body && like.test(text(n.name)) && (this.touches(k.file, n.body) || this.leadsOn(n.body))) found.set(n, { owner: k, node: n });
    }
    return [...found.values()];
  }

  /** Code outside the project got something of the project, and may run it. */
  private handed(value: Value, to: string, scope: Scope, node: Node): void {
    if (/^(set|scoped|singleton|bind|(scoped|singleton|bind)If|instance|bound|resolved|forgetInstance|setCollection|setRelation|setAttribute)\(\)$/.test(to)) return; // only kept there. What it does is followed where it is asked for
    if (value === scope.self) return;
    if (value.is === "query" && value.table && !value.done && !/^(DB|Rule|Log|Cache)::/.test(to)) { this.unsure(`A query on ${value.table} is handed to ${to}, which may run it`, scope, node); return; }
    if (value.is === "either") value.options.forEach((o) => this.handed(o, to, scope, node));
    if (value.is === "array") [...(value.list ?? []), ...value.items.values()].forEach((v) => this.handed(v, to, scope, node));
    if (value.is !== "object" && value.is !== "class") return;
    const klass = this.project.classes.get(value.klass), names = this.leads();
    if (!klass || this.models.has(klass.name)) return;
    const uses = this.risky.get(klass) ?? [klass, ...this.project.traits(klass)].some((k) => k.node.body.some((n: Node) => n.kind === "method" && n.body && (this.touches(k.file, n.body) || n.arguments.some((p: Node) => p.type?.kind === "name" && this.models.has(this.project.resolve(k.file, p.type))) || [...walk(n.body)].some((c) => c.kind === "call" && c.what.kind !== "name" && names.has(text(c.what.offset).toLowerCase())))));
    this.risky.set(klass, uses);
    if (uses) this.unsure(`${klass.short} is handed to ${to}, which may run its code`, scope, node);
  }

  /** A row that the code of a package gets, which can load its relations, change it, or keep something about it. */
  private leaves(klass: string, value: Value, to: string, scope: Scope, node: Node): void {
    klass = klass.split("@").at(-1)!.replace(/^\\/, ""); // "web@..." is the guard web
    if (!klass.includes("\\") || this.project.classes.has(klass) || TRUSTED.test(klass)) return;
    const all = value.is === "either" ? value.options : [value], one = all.find((v) => v.is === "model" || v.is === "models");
    if (one && (one.is === "model" || one.is === "models")) this.unsure(`${one.model.klass.short} is handed to ${to}, which is code of a package`, scope, node);
  }

  /** Reflection only reads about a class, unless the file also makes objects or runs methods with it. */
  private looks(klass: string, scope: Scope): boolean {
    return /^Reflection(Class|Object|Enum|Property|NamedType|ClassConstant)$/.test(short(klass)) && !/newInstance|->(invoke|getValue|setValue|getClosure)/.test(scope.file.source);
  }

  /** A function that is made here. When nothing runs it in the end, the API says so. */
  private made(node: Node, scope: Scope): Value {
    if (!this.ran.has(node) && !this.waiting.has(node) && (this.touches(scope.file, node.body) || this.leadsOn(node.body))) this.waiting.set(node, { file: scope.file, line: node.loc?.start.line ?? 0 });
    return { is: "function", node, scope };
  }

  /** Whether a function calls a method of the project on $this or a class, that leads to a table. */
  private leadsOn(body: Node): boolean {
    let known = this.leaders.get(body);
    if (known === undefined) this.leaders.set(body, known = [...walk(body)].some((n) => n.kind === "call" && ((n.what.kind === "propertylookup" && n.what.what.name === "this") || (n.what.kind === "staticlookup" && /^(self|static|parent)reference$/.test(n.what.what.kind))) && this.leads().has(text(n.what.offset).toLowerCase())));
    return known;
  }
  private leaders = new WeakMap<object, boolean>();

  /** What is known about a value of this type when nothing else is. */
  private blank(file: File, type: Node): Value {
    if (!type) return UNKNOWN;
    if (type.kind === "uniontype") return type.types.some((t: Node) => this.blank(file, t) === UNKNOWN) ? UNKNOWN : OTHER;
    if (type.kind !== "name") return ["mixed", "object", "array", "iterable", "callable"].includes(text(type)) ? UNKNOWN : OTHER;
    return /\\Eloquent\\|\\Database\\|Collection$|^(Closure|Traversable|Iterator|Generator)$/.test(this.project.resolve(file, type)) || this.project.classes.has(this.project.resolve(file, type)) ? UNKNOWN : OTHER;
  }

  private inside(work: () => void): Step[] {
    const outer = this.steps;
    this.steps = [];
    try { work(); return this.steps; } finally { this.steps = outer; }
  }

  private use(table: string, mode: Mode, columns: Iterable<string>, action?: string): string[] {
    const usage = this.usage.get(table) ?? { read: new Set(), write: new Set(), sent: new Set(), actions: new Set() };
    this.usage.set(table, usage);
    const known = this.tables.at(table), kept: string[] = [];
    for (const column of columns) {
      if (!known.inferred && !known.columns.has(column)) continue;
      usage[mode].add(column);
      kept.push(column);
    }
    if (known.inferred) for (const name of kept) if (!known.columns.has(name)) known.columns.set(name, { name, type: "", nullable: false, references: null });
    if (action) usage.actions.add(action);
    return kept;
  }

  /** A step that touches a table, with the columns that the table really has. */
  private data(kind: "read" | "create" | "update" | "delete", table: string, message: string, reads: Iterable<string>, writes: Iterable<string>, scope: Scope, node: Node): void {
    const known = this.tables.at(table), plain = (c: string) => { const [column] = c.split("->"); return known.columns.has(column) || !column.startsWith(`${table}.`) ? column : column.slice(table.length + 1); }; // "options->theme" and "posts.title"
    const asked = [...new Set([...reads].map(plain))], written = [...new Set([...writes].map(plain))];
    this.at({ kind, text: message, table, reads: this.use(table, "read", asked, kind), writes: this.use(table, "write", written, kind) }, scope, node);
    this.behind(table, kind, scope, node);
    if (!known.inferred) {
      const strange = [...asked, ...written].filter((c) => !known.columns.has(c) && c !== "*" && c !== "pivot");
            const message = `${table} has no column ${[...new Set(strange)].join(", ")} according to the migrations`, others = [...new Set(strange.filter((c) => c !== "id").flatMap((c) => this.having(c, table)))];
      if (strange.length && others.length) this.unsure(`${message}${among(others)}`, scope, node); else if (strange.length) this.remark(message, scope, node);
    }
  }

  /** What the database does by itself: a view reads its tables, and a trigger runs after a change. */
  private behind(table: string, kind: "read" | Change, scope: Scope, node: Node): void {
    const { stored } = this.tables, view = stored.get(table.toLowerCase());
    if (kind === "read") { if (view?.kind === "view") this.keeps(view, [readSql(view.body)], `The view ${view.name} reads`, scope, node); return; }
    for (const one of stored.values()) if (one.kind === "trigger" && one.when!.includes(kind) && this.tables.key(one.on!) === table) this.runs(one, scope, node);
  }

  /** The trigger, procedure or function with this name, with everything that it calls. */
  private runs(one: Stored, scope: Scope, node: Node): Map<string, Ref[]> {
    const id = `{${one.kind}} ${one.name}`, fields = new Map<string, Ref[]>();
    if (this.stack.includes(id)) return fields;
    this.stack.push(id);
    const { statements, calls, dark } = readBody(one.body), what = `The ${one.kind} ${one.name}`;
    this.keeps(one, statements, `${what} uses`, scope, node);
    for (const s of statements) if (s.verb === "read") for (const [name, refs] of s.fields) fields.set(name, refs.map((r) => ({ table: this.tables.key(r.table), column: r.column }))); // the rows that it gives back
    for (const name of calls) for (const [as, refs] of this.procedure(name, scope, node)) fields.set(as, refs);
    if (dark || (!statements.length && !calls.length && /\b(select|insert|update|delete|merge)\b/i.test(one.body))) this.unsure(`${what} runs here, and not all of its SQL can be read`, scope, node);
    this.stack.pop();
    return fields;
  }

  /** One step for each table in the code of the database. Its variables look like columns, so only real columns count. */
  private keeps(one: Stored, statements: Sql[], message: string, scope: Scope, node: Node): void {
    const all = new Map<string, { kind: "read" | Change; reads: Set<string>; writes: Set<string> }>();
    for (const t of statements.flatMap((s) => s.tables)) {
      const table = this.tables.key(t.name, "", t.place), had = all.get(table) ?? { kind: t.action, reads: new Set<string>(), writes: new Set<string>() };
      if (table.toLowerCase() === one.name.toLowerCase() || /^(new|old|inserted|deleted|dual)$|^#/i.test(t.name)) continue;
      if (had.kind === "read") had.kind = t.action;
      const known = this.tables.get(table);
      for (const c of t.reads) if (!known || known.inferred || known.columns.has(c)) had.reads.add(c);
      for (const c of t.writes) had.writes.add(c);
      all.set(table, had);
    }
    for (const [table, { kind, reads, writes }] of all) this.data(kind, table, `${message} ${table}`, reads, writes, scope, node);
  }

  /** EXEC and CALL. The code of a procedure is known only when a migration makes it. */
  private procedure(name: string, scope: Scope, node: Node): Map<string, Ref[]> {
    const found = this.tables.stored.get(name.toLowerCase());
    if (found && found.kind !== "view") return this.runs(found, scope, node);
    this.unsure(`The procedure ${name} runs in the database, and its code is not in the migrations`, scope, node);
    return new Map();
  }

  /** The answer holds every column of a model that is not hidden, and the relations it has loaded. */
  private respond(value: Value): void {
    if (value.is === "array" && value.page) return; // a page sends what it writes
    if (value.is === "either") for (const one of value.options) this.respond(one);
    else if (value.is === "model" || value.is === "models") this.sent(value.model, value.loaded, value.only ?? (value.is === "model" && !value.pending.size ? value.made ?? null : null));
    else if (value.is === "field" || value.is === "text") for (const { table, column } of value.refs ?? []) this.use(table, "sent", [column]);
    else if (value.is === "row" && value.fields) for (const { table, column } of [...value.fields.values()].flat()) this.use(table, "sent", [column]);
    else if (value.is === "row" && value.named?.size) { this.respond({ is: "field", refs: [...value.named.values()].flat() }); if (!value.only) this.use(value.table, "sent", this.tables.get(value.table)?.columns.keys() ?? []); }
    else if (value.is === "row") this.use(value.table, "sent", value.only ?? this.tables.get(value.table)?.columns.keys() ?? []);
    else if (value.is === "array") { for (const item of [...value.items.values(), ...(value.list ?? [])]) this.respond(item); if (value.each) this.respond(value.each); if (value.labels) this.respond({ is: "field", refs: value.labels }); }
  }
  private sent(model: Model, loaded: Loaded, only: string[] | null): void {
    const all = only ?? [...(this.tables.get(model.table)?.columns.keys() ?? [])];
    for (const refs of loaded.extra?.values() ?? []) for (const { table, column } of refs) this.use(table, "sent", [column]);
    for (const [name, refs] of loaded.named ?? []) for (const { table, column } of refs) if (table !== model.table || (name !== column && !model.hidden.includes(name))) this.use(table, "sent", [column]); // select("pets.name as pet")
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

  // -- pages of Blade --------------------------------------------------------
  /** Nothing that is written now is part of the answer, as in the page of a mail. */
  private quiet = false;
  /** Code that gives something to pages by their names, and what all pages share. */
  private composers: { fits: RegExp; run: string | Value }[] = [];
  private everywhere = new Map<string, { file: File; node: Node }>();

  /** view("posts.show", ["post" => $post]): what the page gets. It is only followed when it is shown. */
  private page(given: Node[], scope: Scope): Value {
    const [name, ...rest] = given.map((a) => this.eval(a.kind === "namedargument" ? a.value : a, scope));
    const names = name.is === "array" ? (name.list ?? []).flatMap((v) => texts(v)) : texts(name, true), first = name.is === "array" ? names.find((n) => this.project.template(n)) ?? names[0] : null;
    const result: Value & { is: "array" } = { is: "array", keys: null, items: new Map(), open: name.is === "either" || name.is === "other", page: first ? [first] : names };
    for (const more of rest) this.add(result, more);
    return result;
  }
  /** View::share("post", $post), and view()->share([...]): every page after it knows it. */
  private share(given: Node[], scope: Scope): Value {
    const [first, second] = given.map((a) => this.eval(a, scope));
    if (first?.is === "array") for (const [k, v] of first.items) this.setStatic(`page ${k}`, v);
    else for (const k of texts(first ?? OTHER)) this.setStatic(`page ${k}`, second ?? OTHER);
    return second ?? OTHER;
  }
  private add(page: Value & { is: "array" }, more: Value): void {
    for (const one of more.is === "either" ? more.options : [more]) if (one.is === "array") for (const [k, v] of one.items) page.items.set(k, page.items.has(k) && more.is === "either" ? either([page.items.get(k)!, v]) : v);
  }
  private onPage(page: Value & { is: "array" }, name: string, given: Node[], scope: Scope, node: Node): Value {
    if (/^(render|toHtml|renderSections|__toString|output|download|stream|save|getContent)$/.test(name)) { this.show(page, scope, node); given.forEach((a) => this.eval(a, scope)); return OTHER; }
    if (name === "getData") return { ...page, page: undefined };
    const values = given.map((a) => this.callable(a, scope) ?? this.eval(a, scope));
    if (name === "with" && values.length > 1) for (const key of texts(values[0])) page.items.set(key, values[1]);
    else if (name === "with" || name === "loadView") values.forEach((v) => this.add(page, v));
    else if (/^with[A-Z]/.test(name) && values[0] && !/^with(Errors|Headers|Cookie|Exception)/.test(name)) page.items.set(camel(snake(name.slice(4))), values[0]);
    return page;
  }

  /** The page of a mail knows the public properties of its class. */
  private inMail(name: Value, data: Value, self: Value | null, scope: Scope, node: Node): void {
    if (name.is === "other") { if (name.nothing) return; }
    const page: Value & { is: "array" } = { is: "array", keys: null, items: self?.is === "object" ? this.seenIn(self.klass, self, scope, node) : new Map(), open: !texts(name).length, page: texts(name) };
    this.add(page, data);
    this.show(page, scope, node);
  }

  /** Whether something in here can lead to a table when other code looks into it. */
  private carries(values: Iterable<Value>, depth = 0): boolean {
    for (const v of values) {
      if (["model", "models", "query", "function", "resource"].includes(v.is)) return true;
      if (v.is === "object" && this.project.classes.has(v.klass)) return true;
      if (depth < 3 && ((v.is === "either" && this.carries(v.options, depth + 1)) || (v.is === "array" && this.carries([...v.items.values(), ...(v.list ?? []), ...(v.each ? [v.each] : [])], depth + 1)))) return true;
    }
    return false;
  }

  private show(page: Value & { is: "array" }, scope: Scope, node: Node): void {
    if (!page.page!.length || (page.open && this.carries(page.items.values()))) this.unsure("Which page is shown here is chosen while running", scope, node);
    for (const name of page.page!) {
      const all = name.includes(HOLE) ? this.project.pages(name.split(HOLE)) : [name]; // view("modals.{$type}")
      if (!all.length || all.length > KINDS) this.unsure(all.length ? `Which of ${all.length} pages is shown here is chosen while running` : "Which page is shown here is chosen while running", scope, node);
      else for (const one of all) this.showOne(one, page.items, scope, node);
    }
  }
  private showOne(name: string, vars: Map<string, Value>, scope: Scope, node: Node): void {
    if (/^(mail|notifications|pagination)::/.test(name) && !this.project.template(name)) return; // of Laravel
    const template = this.project.template(name);
    if (!template) { if (this.carries(vars.values())) this.unsure(`The page ${name} was not found in the project`, scope, node); return; }
    if ("reason" in template) { this.unsure(`The page ${name} could not be read: ${template.reason}`, scope, node); return; }
    const given: Value & { is: "array" } = { is: "array", keys: null, items: new Map(vars), page: [name] };
    for (const { fits, run } of this.composers) if (fits.test(name.replaceAll("/", "."))) {
      if (typeof run !== "string") { this.invoke(run, [given], scope, node); continue; }
      const [klass, method = "compose"] = run.split("@"), self = this.make(klass, []), found = this.project.method(klass, method);
      if (found) this.follow(found, self, [given], scope, node);
    }
    const wanted = this.mentions(name);
    for (const [k, v] of this.statics) if (k.startsWith("page ") && !given.items.has(k.slice(5)) && (!wanted || wanted.has(k.slice(5)))) given.items.set(k.slice(5), v);
    for (const [k, held] of this.everywhere) if (!given.items.has(k) && wanted?.has(k)) given.items.set(k, this.eval(held.node, new Scope(held.file, null, null)));
    const items = new Map([...given.items].filter(([k]) => !wanted || wanted.has(k)).sort(([a], [b]) => (a < b ? -1 : 1)));
    this.follow({ owner: { ...outside(template.file), name: `page ${name}` }, node: template.node }, null, [{ is: "array", keys: null, items }], scope, node);
  }

  /** The variables that a page asks for, with the pages in it. Null when that cannot be known. */
  private mentions(name: string, open = new Set<string>()): Set<string> | null {
    if (this.mentioned.has(name)) return this.mentioned.get(name)!;
    if (open.has(name)) return new Set();
    open.add(name);
    const template = this.project.template(name), result = new Set<string>();
    let whole = true;
    if (template && "node" in template) for (const n of walk(template.node.body)) {
      if (n.kind === "variable") { if (typeof n.name === "string") result.add(n.name); else whole = false; }
      if (n.kind !== "call" || n.what.kind !== "name") continue;
      const called = text(n.what);
      if (called === "get_defined_vars" || called === "compact") whole = false;
      if (!/^__(include|each)/.test(called)) continue;
      const given = args(n), first = called === "__includeWhen" ? given[1] : given[0];
      if (!isString(first)) { whole = false; continue; }
      const inner = this.mentions(first.value, open);
      if (inner) for (const v of inner) result.add(v); else whole = false;
    }
    open.delete(name);
    const found = whole ? result : null;
    if (!open.size) this.mentioned.set(name, found);
    return found;
  }
  private mentioned = new Map<string, Set<string> | null>();

  /** What blade.ts made of the directives and components of a page. */
  private inPage(name: string, given: Node[], scope: Scope, node: Node): Value | null {
    const value = (n: Node | undefined): Value => (n ? this.callable(n, scope) ?? this.eval(n, scope) : OTHER);
    const include = (names: string[], data: Value) => {
      const page: Value & { is: "array" } = { is: "array", keys: null, items: new Map(scope.vars), page: names };
      this.add(page, data);
      this.show(page, scope, node);
      return OTHER;
    };
    if (name === "__include") return include(texts(value(given[0]), true), value(given[1]));
    if (name === "__part") { // @component does not hand on the variables around it
      const page: Value & { is: "array" } = { is: "array", keys: null, items: new Map(), page: texts(value(given[0])) };
      this.add(page, value(given[1]));
      if (page.page!.length !== 1 || !/^(mail|notifications|pagination)::/.test(page.page![0])) this.show(page, scope, node);
      return OTHER;
    }
    if (name === "__includeWhen") { value(given[0]); return include(texts(value(given[1]), true), value(given[2])); }
    if (name === "__includeFirst") { const list = value(given[0]), names = (list.is === "array" ? list.list ?? [] : []).flatMap((v) => texts(v)), first = names.find((n) => this.project.template(n)) ?? names[0]; return include(first ? [first] : [], value(given[1])); }
    if (name === "__each") {
      const [names, rows, called] = given.map(value);
      return include(texts(names, true), { is: "array", keys: null, items: new Map(texts(called ?? OTHER).map((k) => [k, this.element(rows ?? OTHER)])) });
    }
    if (name === "__props") { const list = value(given[0]); if (list.is === "array") for (const [k, v] of list.items) if (!scope.vars.has(k)) scope.vars.set(k, v); return OTHER; }
    if (name === "__livewire") { 
      const data = value(given[1]), items = data.is === "array" ? data.items : new Map<string, Value>(), held = value(given[0]), names = [...texts(held), ...(held.is === "class" ? [held.klass] : [])];
      if (!names.length) this.unsure("Which Livewire component is shown here is chosen while running", scope, node);
      for (const one of names) {
        const path = one.replace(/^livewire:/, "").split(".").map((p) => studly(p.replaceAll("-", "_"))).join("\\");
        const klass = [one, this.project.components.get(`livewire:${one}`), `App\\Livewire\\${path}`, `App\\Http\\Livewire\\${path}`, `App\\Livewire\\${path}\\Index`, `App\\Http\\Livewire\\${path}\\Index`].find((k) => k && this.project.classes.has(k));
        if (klass) this.livewire(klass, items, scope, node); else this.unsure(`The Livewire component ${one} was not found in the project`, scope, node);
      }
      return OTHER;
    }
    if (name !== "__component") return null;
    const data = value(given[1]), items = data.is === "array" ? data.items : new Map<string, Value>(), names = texts(value(given[0]));
    if (!names.length && this.carries(items.values())) this.unsure("Which component is shown here is chosen while running", scope, node);
    for (const one of names) this.component(one, items, scope, node);
    return OTHER;
  }
  /** What a component of Livewire does when it is shown for the first time. Its actions are other requests. */
  private livewire(klass: string, items: Map<string, Value>, scope: Scope, node: Node, route?: Route): void {
    const self = this.make(klass, []);
    if (self.is !== "object") return;
    for (const [k, v] of items) self.props.set(k, v);
    for (const name of ["boot", "mount", "booted", "rendering"]) {
      const found = this.project.method(klass, name);
      if (!found) continue;
      const given = found.node.arguments.map((p: Node) => items.get(text(p.name)) ?? OTHER);
      if (route && name === "mount") { const was = this.steps.length; this.run(found, self, given, { ...route, method: "GET" }); const last = this.steps.at(-1); if (this.steps.length > was && last?.kind === "respond") this.steps.pop(); } else this.follow(found, self, given, scope, node);
    }
    const render = this.project.method(klass, "render"), shown = render ? this.follow(render, self, [], scope, node) : null;
    const vars = this.seenIn(klass, self, scope, node), usual = klass.replace(/^App\\(Http\\)?Livewire\\/, "").split("\\").map((p) => snake(p).replaceAll("_", "-")).join(".");
    vars.set("this", self);
    for (const page of shown?.is === "either" ? shown.options : [shown]) {
      if (page && !(page.is === "array" && page.page)) continue; // written in the class
      this.show(page?.is === "array" ? { ...page, items: new Map([...vars, ...page.items]) } : { is: "array", keys: null, items: vars, page: [`livewire.${usual}`] }, scope, node);
    }
  }
  /** The public properties of a component, which its page knows by their names. */
  private seenIn(klass: string, self: Value & { is: "object" }, scope: Scope, node: Node): Map<string, Value> {
    const vars = new Map(self.props);
    for (const owner of this.project.ancestry(klass)) for (const part of [owner, ...this.project.traits(owner)]) for (const n of part.node.body) {
      if (n.kind === "propertystatement" && !n.isStatic) for (const p of n.properties) { const name = text(p.name); if (/^(private|protected)$/.test(n.visibility)) vars.delete(name); else if (!vars.has(name)) vars.set(name, this.property(self, name, scope, node)); }
      if (n.kind === "method" && text(n.name) === "__construct") for (const p of n.arguments) if (p.flags > 1) vars.delete(text(p.name));
    }
    return vars;
  }

  private component(name: string, items: Map<string, Value>, scope: Scope, node: Node): void {
    const [prefix, rest] = name.includes("::") ? name.split("::") : ["", name], path = rest.split(".").map((p) => studly(p.replaceAll("-", "_"))).join("\\"), named = this.project.components.get(name);
    const tried = [named, prefix ? `${this.project.families.get(prefix) ?? ""}\\${path}` : null, ...(prefix ? [] : [`App\\View\\Components\\${path}`, `App\\View\\Components\\${path}\\${path.split("\\").at(-1)}`])];
    const klass = tried.find((k) => k && this.project.classes.has(k));
    if (klass) {
      const wanted = this.project.method(klass, "__construct")?.node.arguments.map((p: Node) => text(p.name)) as string[] | undefined;
      const self = this.make(klass, (wanted ?? []).map((n) => items.get(n) ?? OTHER)), render = this.project.method(klass, "render");
      const shown = render ? this.follow(render, self, [], scope, node) : null, props = self.is === "object" ? this.seenIn(klass, self, scope, node) : new Map<string, Value>();
      for (const page of shown?.is === "either" ? shown.options : [shown]) {
        if (page && !(page.is === "array" && page.page)) continue; // its content is written in the class
        const vars = new Map([...items, ...props]);
        for (const owner of this.project.ancestry(klass)) for (const n of owner.node.body) if (n.kind === "method" && n.body && n.visibility !== "private" && n.visibility !== "protected" && !/^(__|render$)/.test(text(n.name)) && !vars.has(text(n.name))) vars.set(text(n.name), { is: "method", found: { owner, node: n }, self });
        const target: Value & { is: "array" } = page?.is === "array" ? { ...page, items: new Map([...vars, ...page.items]) } : { is: "array", keys: null, items: vars, page: [`components.${name}`] };
        this.show(target, scope, node);
      }
      return;
    }
    const base = prefix ? `${prefix}::components.${rest}` : `components.${rest}`, own = [named, base, `${base}.index`, `${base}.${rest.split(".").at(-1)}`].find((n) => n && this.project.template(n));
    if (own) this.showOne(own, items, scope, node);
    else if (!/^(mail|notifications|pagination)$/.test(prefix) && this.carries(items.values())) this.unsure(`The component ${name} was not found in the project`, scope, node);
  }

  /** What a page writes is in the answer. */
  private written(value: Value): void {
    if (value.is === "field" || value.is === "text") for (const { table, column } of value.refs ?? []) this.use(table, "sent", [column]);
    else if (value.is === "either") value.options.forEach((o) => this.written(o));
    else if (value.is === "model" || value.is === "models") this.respond(value); // as JSON
  }

  // -- calling ---------------------------------------------------------------
  private make(klass: string, given: Value[], by = ""): Value {
    const model = this.models.get(klass);
    if (model) return { ...one(model), bound: "new" };
    const real = this.contextual.get(`${by}|${klass}`) ?? this.bindings.get(klass) ?? this.onlyImplementation(klass) ?? klass;
    const bound = this.models.get(real);
    if (bound) return { ...one(bound), bound: "new" };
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
        const steps = this.inside(() => this.body(constructor.node, scope));
        this.stack.pop();
        if (telling(steps)) this.step({ kind: "call", text: `new ${short(real)}()`, steps }, constructor.owner.file, constructor.node.loc.start.line);
      }
    }
    return self;
  }

  /** The value of a constant such as self::TABLE. */
  private constant(klass: string, name: string): Value {
    for (const owner of this.project.holders(klass)) {
      for (const statement of owner.node.body) {
        const found = statement.kind === "classconstant" && statement.constants.find((c: Node) => text(c.name) === name);
        if (found) return this.eval(found.value, new Scope(owner.file, owner, null));
        if (statement.kind === "enumcase" && text(statement.name) === name) return { is: "object", klass: owner.name, props: new Map(statement.value ? [["value", this.eval(statement.value, new Scope(owner.file, owner, null))]] : []) };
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

  private implementations = new Map<string, string | null>();
  private onlyImplementation(name: string): string | null {
    let known = this.implementations.get(name);
    if (known === undefined) { known = this.findOnly(name); this.implementations.set(name, known); }
    return known;
  }

  /** The classes that can stand for an interface or an abstract class. */
  private kinds(klass: Klass, open: string[] = []): Klass[] {
    const below = [...this.project.classes.values()].filter((k) => !open.includes(k.name) && (k.interfaces.includes(klass.name) || k.parent === klass.name));
    return [...new Set(below.flatMap((k) => (k.node.kind === "interface" || k.node.isAbstract ? this.kinds(k, [...open, klass.name]) : [k, ...this.kinds(k, [...open, klass.name])])))];
  }

  private findOnly(name: string): string | null {
    const klass = this.project.classes.get(name);
    if (!klass || (klass.node.kind !== "interface" && !klass.node.isAbstract)) return null;
    const found = [...this.project.classes.values()].filter((k) => k.interfaces.includes(name) || k.parent === name);
    return found.length === 1 ? found[0].name : null;
  }

  private run(found: { owner: Klass; node: Node }, self: Value | null, given: Value[], route?: Route): Value {
    const id = `${found.owner.name}::${text(found.node.name)}`;
    if (this.stack.includes(id)) { this.cut = Math.min(this.cut, this.stack.indexOf(id)); return OTHER; } // it calls itself
    if (this.stack.length >= DEPTH) { this.cut = -1; this.step({ kind: "unsure", text: `Calls go deeper than ${DEPTH} here, and are not followed further` }, found.owner.file, found.node.loc.start.line); return OTHER; }
    this.stack.push(id);
    const scope = new Scope(found.owner.file, found.owner, self), before = this.steps.length;
    scope.top = Boolean(route);
    if (found.node.page) { scope.page = true; if (given[0]?.is === "array") for (const [k, v] of given[0].items) scope.vars.set(k, v); }
    this.parameters(found.node, scope, given, route);
    this.body(found.node, scope);
    this.stack.pop();
    // Conditions that only leave a helper matter when something else happens in it.
    const idle = (steps: Step[]): boolean => steps.every((s) => s.kind === "leave" || (["if", "else", "loop"].includes(s.kind) && idle(s.steps ?? [])));
    if (!route && idle(this.steps.slice(before))) this.steps.length = before;
    const result = scope.returned;
    if (result.is === "either" && result.options.some((o) => o.is === "other" && o.unknown)) { // the rest is known by the type
      const type = this.typed(found.owner.file, found.node.type);
      return type ? either([...result.options.filter((o) => o.is !== "other"), type]) : result;
    }
    const type = found.node.type, held = type?.kind === "name" ? this.project.resolve(found.owner.file, type) : "";
    if (result.is === "query" && result.model && /(^Illuminate\\.*Collection|Paginator)$/.test(held)) { // the rows, whatever made them
      if (!result.done) this.finishQuery(result, "Read", found.node, scope);
      return { is: "models", model: result.model, loaded: new Loaded(), only: null };
    }
    return result.is === "other" ? this.typed(found.owner.file, type) ?? (result.unknown && type ? this.blank(found.owner.file, type) : result) : result;
  }

  private typed(file: File, type: Node, by = ""): Value | null {
    if (type?.kind === "uniontype") { const all = type.types.map((t: Node) => this.typed(file, t, by)).filter(Boolean); return all.length ? either(all) : null; }
    if (type?.kind !== "name") return null;
    const name = this.project.resolve(file, type), model = this.models.get(name);
    if (model) return one(model);
    if (/^Illuminate\\(Contracts\\Auth\\Authenticatable|Foundation\\Auth\\User)$/.test(name)) { const user = this.user(); return user.is === "other" ? null : user; } // who is logged in
    if (/^Illuminate\\Database\\(DatabaseManager|\w*Connection|Connection(Resolver)?Interface)$/.test(name)) return { is: "connection", name: "" }; // the same as DB
    if (/^Illuminate\\(Contracts\\)?Mail\\(Mailer|MailQueue|Factory|MailManager)$|\\AnonymousNotifiable$/.test(name)) return { is: "class", klass: "Illuminate\\Support\\Facades\\Mail" };
    if (/^Illuminate\\(Contracts\\)?(Foundation\\Application|Container\\Container|Events\\Dispatcher)$/.test(name)) return { is: "object", klass: name, props: new Map() }; // $app->make(...)
    if (name === "Illuminate\\Contracts\\View\\Factory" || name === "Illuminate\\View\\Factory") return { is: "class", klass: "Illuminate\\Support\\Facades\\View" };
    if (name === "Illuminate\\Http\\Request") return { is: "request", klass: null, rules: null };
    if (/^Illuminate\\.*Collection$/.test(name)) return { is: "array", keys: null, items: new Map(), each: UNKNOWN };
    if (this.project.is(name, "FormRequest")) return { is: "request", klass: name, rules: null };
    if (!this.project.classes.has(name)) return name.includes("\\") && !TRUSTED.test(name) && type.resolution !== "rn" ? { is: "class", klass: name } : null; // of a package
    if (this.project.is(name, "Builder")) { const of = [...this.models.values()].filter((m) => this.builderOf(m) === name); if (of.length === 1) return this.begin(of[0]); }
    return this.make(name, [], by);
  }

  private parameters(method: Node, scope: Scope, given: Value[], route?: Route): void {
    const bound = [...(route?.uri.matchAll(/\{(\w+)(?::(\w+))?\??\}/g) ?? [])];
    method.arguments.forEach((parameter: Node, i: number) => {
      const name = text(parameter.name);
      const known = given[i];
      let value = known && known.is !== "other" ? known : this.typed(scope.file, parameter.type, scope.klass?.name) ?? known ?? (parameter.value ? this.eval(parameter.value, scope) : route ? OTHER : this.blank(scope.file, parameter.type));
      if (parameter.variadic) value = { is: "array", keys: null, items: new Map(), list: given.slice(i), each: either(given.slice(i)) };
      if (route && value.is === "model") {
        const hit = bound.find(([, n]) => n === name || n === snake(name));
        const named: Value = hit?.[2] ? { is: "text", value: hit[2] } : NOTHING; // {post:slug} asks for that column
        const byHand = hit && this.binders.get(hit[1]), own = hit && this.project.method(value.model.klass.name, "resolveRouteBinding"), asked = hit && this.project.method(value.model.klass.name, "resolveRouteBindingQuery");
        if (byHand) this.invoke({ is: "function", node: byHand.node, scope: new Scope(byHand.file, null, null) }, [OTHER], scope, parameter);
        else if (own) this.follow(own, value, [OTHER, named], scope, parameter);
        else if (hit && asked) { const found = this.follow(asked, value, [this.begin(value.model), OTHER, named], scope, parameter); if (found.is === "query") this.finishQuery(found, `Find the ${name} from the address, or answer 404`, parameter, scope); }
        else if (hit) {
          const key = hit[2] ?? this.routeKey(value.model);
          const query = this.begin(value.model);
          this.settle(query);
          this.data("read", value.model.table, `Find the ${name} from the address, or answer 404`, [key, ...query.reads], [], scope, parameter);
          this.more(query, scope, parameter);
          value = { ...value, bound: key };
        }
      }
      if (route && value.is === "request" && value.klass) value = this.validate(value, scope, parameter);
      scope.vars.set(name, value);
      if (parameter.type?.kind === "name" && !parameter.nullable && parameter.value?.kind !== "nullkeyword" && !parameter.variadic) scope.sure.set(name, value);
    });
    this.believe(method, scope);
  }

  /** The models that the address of this API names, for $request->route("post") and $request->post. */
  private addressed = new Map<string, Value>();
  private address = "";
  /** The code that runs asked for one of them, so that what it does is not the same for another address. */
  private heeded = false;
  private inAddress(route: Route): Map<string, Value> {
    const { handler } = route, found = handler.kind === "method" ? this.project.method(handler.klass, handler.method) : null, method = handler.kind === "closure" ? handler.node : found?.node, result = new Map<string, Value>();
    for (const [, name] of route.uri.matchAll(/\{(\w+)(?::\w+)?\??\}/g)) {
      const parameter = method?.arguments.find((p: Node) => text(p.name) === name || snake(text(p.name)) === name), byHand = this.binders.get(name);
      let value = parameter ? this.typed(found?.owner.file ?? route.file, parameter.type, found?.owner.name) : null;
      if (value?.is !== "model" && byHand) this.inside(() => { value = this.invoke({ is: "function", node: byHand.node, scope: new Scope(byHand.file, null, null) }, [OTHER], new Scope(byHand.file, null, null), byHand.node); });
      if (value?.is === "model") result.set(name, value);
    }
    return result;
  }
  private fromAddress(name: string): Value | undefined {
    const known = this.addressed.get(name) ?? this.addressed.get(snake(name));
    this.heeded = true;
    return known;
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
    const hook = (name: string, given: Value[] = []): Value => { const found = this.project.method(request.klass!, name); return found ? this.run(found, request, given) : OTHER; };
    hook("prepareForValidation");
    if (allowed) this.run(allowed, request, []);
    const later = () => { hook("withValidator", [OTHER]); const more = hook("after"); if (more.is === "array") for (const one of more.list ?? []) this.invoke(one, [OTHER], scope, node); hook("passedValidation"); };
    for (const name of ["validationData", "messages", "attributes"]) hook(name);
    if (!rules) { later(); return request; }
    const [only] = rules.node.body.children, inner = new Scope(rules.owner.file, rules.owner, request), name = short(request.klass!);
    let checked: Checked | null;
    if (rules.node.body.children.length === 1 && only.kind === "return" && only.expr?.kind === "array") checked = this.rules(only.expr, inner, name);
    else { // put together in steps, or different for each method
      const made = this.run(rules, request, []), at = rules.node;
      checked = this.ruleSet(made, name, inner, at);
      if (!checked) this.unsure(`The rules of ${name} are put together while running`, scope, node);
    }
    later();
    return { ...request, rules: checked?.keys ?? null, choices: checked?.choices };
  }

  /** Rules that are written in place, or were put into a variable first. */
  private anyRules(node: Node, scope: Scope, at: Node): Checked | null {
    if (node?.kind === "array") return this.rules(node, scope, "");
    const checked = this.ruleSet(this.eval(node, scope), "", scope, at);
    if (!checked) this.unsure("The rules are put together while running", scope, at);
    return checked;
  }

  /** The rules in a value. Null when nothing is known about it. */
  private ruleSet(value: Value, name: string, scope: Scope, at: Node): Checked | null {
    const sets = (value.is === "either" ? value.options : [value]).filter((v) => !(v.is === "other" && v.nothing)), known = sets.filter((v) => v.is === "array" && (v.keys !== null || v.items.size > 0 || !v.open));
    if (!known.length) return null;
    const keys = new Set<string>(), choices = new Map<string, Value>();
    for (const one of known) if (one.is === "array") for (const [k, rule] of one.items) { const left = choice(rule); if (left && known.length === 1 && sets.length === 1) choices.set(k, left); }
    for (const one of known) if (one.is === "array") for (const k of [...(one.keys ?? []), ...one.items.keys()]) keys.add(k);
    this.at({ kind: "validate", text: `${name ? `${name}: ` : ""}${[...keys].filter((k) => !k.includes("*")).join(", ")}` }, scope, at);
    for (const one of known) if (one.is === "array") for (const [key, rule] of one.items) this.checks(rule, key.split(".").at(-1)!, scope, at);
    if (known.length < sets.length || known.some((v) => v.is === "array" && v.open)) this.unsure(`More rules${name ? ` of ${name}` : ""} are put together while running`, scope, at);
    return { keys: [...new Set([...keys].map((k) => k.split(".")[0]))], choices };
  }

  /** What the rules for one field ask the database, whatever form they have. */
  private checks(value: Value, field: string, scope: Scope, at: Node): void {
    if (value.is === "either") for (const one of value.options) this.checks(one, field, scope, at);
    else if (value.is === "array") for (const one of value.list?.length ? value.list : [...value.items.values()]) this.checks(one, field, scope, at);
    else if (value.is === "text") this.ruleText(value.value, field, scope, at);
    else if (value.is === "query" && value.rule) {
      if (!value.table) { this.unsure(`The table in the rule for ${field} is chosen while running`, scope, at); return; }
      this.settle(value);
      this.lookup(value.table, [value.rule.column ?? field, ...value.reads], value.rule.kind, field, scope, at);
    } else this.ruleCode(value, scope, at);
  }

  /** Rule::exists("posts", "title"), Rule::when($condition, [...]) and the others. */
  private rule(name: string, given: Node[], scope: Scope, node: Node): Value {
    if (name === "exists" || name === "unique") {
      const target = this.eval(given[0], scope), column = given[1] ? texts(this.eval(given[1], scope)) : [], [table] = [...this.classesOf(target), ...texts(target)], model = this.models.get(table ?? "");
      return { ...fresh(table ? model?.table ?? table : null, null, model?.connection), rule: { kind: name, column: column[0] ?? null } };
    }
    const held = given.map((a) => { const f = this.callable(a, scope); return f ? this.invoke(f, [OTHER, OTHER], scope, node) : this.eval(a, scope); });
    if (name === "when" || name === "unless") return either(held.slice(1));
    if (name === "in" && held[0]) { // Rule::in(["title", "views"]) is the same as "in:title,views"
      const all = held.length > 1 ? held : held[0].is === "array" ? held[0].list ?? [] : [], names = all.flatMap((v) => texts(v));
      if (names.length && all.every((v) => v.is === "text") && !(held[0].is === "array" && held[0].open)) return { is: "text", value: `in:${names.join(",")}` };
    }
    return name === "forEach" || name === "anyOf" ? held[0] ?? OTHER : OTHER;
  }

  private lookup(table: string, columns: string[], kind: string, field: string, scope: Scope, node: Node): void {
    const [name, connection] = table.split(":").at(-1)!.split(".").reverse(), owner = this.models.get(table)?.table ?? (this.tables.has(table) ? table : this.tables.known(name, connection).name);
    this.data("read", owner, `Check that ${field} ${kind === "unique" ? "is not taken yet" : "exists"}`, columns, [], scope, node);
  }

  /** "required|unique:posts,title,except,id,extra column,value" */
  private ruleText(written: string, field: string, scope: Scope, node: Node): void {
    for (const rule of written.split("|")) {
      const [, kind, rest] = /^(exists|unique):(.+)$/.exec(rule) ?? [], own = this.provided.get(`Validator ${rule.split(":")[0]}`);
      if (own) this.invoke(own, [OTHER, OTHER, OTHER, OTHER], scope, node);
      if (!kind) continue;
      const parts = rest.split(","), [table, column] = parts, more = parts.slice(kind === "unique" ? 4 : 2).filter((_, i) => i % 2 === 0);
      if (table.includes(HOLE)) this.unsure(`The table in the rule for ${field} is chosen while running`, scope, node);
      else this.lookup(table, [column && !column.includes(HOLE) ? column : field, ...(kind === "unique" && parts[3] ? [parts[3]] : []), ...more].filter((c) => !c.includes(HOLE)), kind, field, scope, node);
    }
  }

  /** A rule that is a function or a class of the project. */
  private ruleCode(value: Value, scope: Scope, node: Node): void {
    if (value.is === "function" || value.is === "method") this.invoke(value, [OTHER, OTHER, OTHER], scope, node);
    if (value.is === "object") for (const name of ["validate", "passes"]) { const found = this.project.method(value.klass, name); if (found) this.follow(found, value, [OTHER, OTHER, OTHER], scope, node); }
  }

  private rules(list: Node, scope: Scope, name: string): Checked {
    const choices = new Map<string, Value>();
    const keys = list.items.map((i: Node) => i?.key).filter(isString).map((k: Node) => k.value as string);
    this.at({ kind: "validate", text: `${name ? `${name}: ` : ""}${keys.filter((k: string) => !k.includes("*")).join(", ")}` }, scope, list);
    for (const item of list.items) {
      if (!item) continue;
      const rule = this.callable(item.value, scope) ?? this.eval(item.value, scope), left = isString(item.key) ? choice(rule) : null;
      if (left) choices.set(item.key.value, left);
      this.checks(rule, isString(item.key) ? item.key.value.split(".").at(-1) : "", scope, item);
    }
    return { keys: [...new Set(keys.map((k: string) => k.split(".")[0]))] as string[], choices };
  }

  // -- statements ------------------------------------------------------------
  private body(method: Node, scope: Scope): void {
    if (method.kind === "arrowfunc") scope.results.push(this.eval(method.body, scope));
    else this.statement(method.body, scope);
  }

  /** Types that comments give to variables, by the line of the code below them. */
  private readonly comments = new Map<File, Map<number, [name: string, type: string][]>>();
  private said(file: File, line: number): [name: string, type: string][] {
    let known = this.comments.get(file);
    if (!known) {
      this.comments.set(file, known = new Map());
      let at = 0, line1 = 1;
      for (const found of file.described || !/@(var|param)\s/.test(file.source) ? [] : file.source.matchAll(/\/\*\*((?:(?!\*\/)[^])*)\*\/\s*(?:#\[[^\n]*\]\s*)*/g)) {
        const said = [...found[1].matchAll(/@(?:var|param)\s+([^\s$][^$\n]*?)\s+\$(\w+)/g)].map((m): [string, string] => [m[2], m[1]]);
        while (at < found.index + found[0].length) if (file.source.charCodeAt(at++) === 10) line1++;
        if (said.length) known.set(line1, said);
      }
    }
    return known.get(line) ?? [];
  }

  /** Uses such a comment for a variable of which nothing else is known. */
  private believe(node: Node, scope: Scope): void {
    for (const [name, type] of node.loc ? this.said(scope.file, node.loc.start.line) : []) {
      const value = scope.vars.get(name), blank = (v: Value | undefined): boolean => !v || (v.is === "other" && !v.nothing) || (v.is === "array" && v.each === UNKNOWN && !v.list?.length && !v.items.size);
      if (value?.is === "either" ? !value.options.some(blank) : !blank(value)) continue;
      const told = this.commented(scope.file, type);
      if (told) scope.vars.set(name, value?.is === "either" ? either([...value.options.filter((o) => !blank(o)), told]) : told);
    }
  }
  private commented(file: File, written: string): Value | null {
    const list = /^(?:[\\\w]*(?:Collection|Paginator)|array|list|iterable)<(?:[^<>,]+,\s*)?([\\\w]+)>$|^([\\\w]+)\[\]$/, parts = written.replace(/^\?/, "").split("|").map((p) => p.trim()).filter((p) => p !== "null");
    const all = parts.map((part) => {
      const many = list.exec(part), name = many?.[1] ?? many?.[2] ?? part;
      if (!/^\\?[A-Z][\w\\]*$/.test(name)) return null;
      const one = this.typed(file, { kind: "name", name, resolution: name.startsWith("\\") ? "fqn" : name.includes("\\") ? "qn" : "uqn" } as Node);
      return !one || !many ? one : one.is === "model" ? { is: "models", model: one.model, loaded: new Loaded(), only: null } as Value : { is: "array", keys: null, items: new Map(), each: one } as Value;
    }).filter((v) => v !== null);
    return all.length ? either(all) : null;
  }

  private statement(node: Node, scope: Scope): void {
    if (!node) return;
    if (node.kind !== "foreach" && node.kind !== "block") this.believe(node, scope);
    this.follows(node, scope);
    if (node.kind === "expressionstatement" && node.expression.kind === "assign") this.believe(node, scope);
  }
  private follows(node: Node, scope: Scope): void {
    switch (node.kind) {
      case "block":
        for (const child of node.children) {
          this.over = false;
          this.statement(child, scope);
          if (child.kind === "if" && this.over) break;
        }
        this.over = false;
        return;
      case "expressionstatement": this.eval(node.expression, scope); return;
      case "echo": for (const e of node.expressions) { const value = this.asText(this.eval(e, scope), scope, node); if (!this.quiet) this.written(value); } return;
      case "return": {
        if (scope.top && node.expr?.kind === "call" && node.expr.what.kind === "variable" && node.expr.what.name === "next") { // middleware lets the request pass
          if (scope.depth) this.at({ kind: "leave", text: "Let the request pass" }, scope, node);
          return;
        }
        const value = node.expr ? this.eval(node.expr, scope) : OTHER;
        scope.results.push(value);
        if (scope.top) this.shaped(value, scope, node);
        if (scope.top) { this.at({ kind: "respond", text: node.expr ? this.answer(node.expr) : "Answer 200, empty" }, scope, node); this.respond(value); }
        else if (scope.depth) this.at({ kind: "leave", text: "Skip the rest of this part" }, scope, node);
        return;
      }
      case "if": this.branch(node, scope); return;
      case "switch": {
        this.eval(node.test, scope);
        const before = new Map(scope.vars), ways: Map<string, Value>[] = [], fixed = this.fixed(node.test, scope);
        const fits = (n: Node) => { const f = n.test ? this.fixed(n.test, scope) : null; return !fixed || !f || f.some((x) => fixed.includes(x)); };
        const list: Node[] = node.body.children, first = list.findIndex((c) => c.test && fits(c)), falls = (n: Node) => !n.body || !n.body.children.length;
        for (const one of list) {
          if (!fits(one) && !(first !== -1 && list.slice(first, list.indexOf(one)).every(falls) && list.indexOf(one) > first)) continue;
          if (!one.test && fixed?.length === 1 && first !== -1 && this.fixed(list[first].test, scope)) continue; // default
          scope.vars = new Map(before);
          scope.depth++;
          const steps = this.inside(() => one.body && this.within(one.test ? `if ${source(node.test)} is ${source(one.test)}` : "otherwise", () => this.statement(one.body, scope)));
          scope.depth--;
          if (!ends(one.body)) ways.push(scope.vars);
          if (steps.length) this.at({ kind: "if", text: one.test ? `${source(node.test)} is ${source(one.test)}` : "otherwise", steps }, scope, one);
        }
        if (node.body.children.every((c: Node) => c.test)) ways.push(before);
        scope.vars = joined(ways, before);
        return;
      }
      case "foreach": {
        const source1 = this.eval(node.source, scope), walked = source1.is === "object" ? this.project.method(source1.klass, "getIterator") ?? this.project.method(source1.klass, "current") : null;
        const list = walked ? this.follow(walked, source1, [], scope, node) : source1, item = this.element(list), before = new Map(scope.vars);
        const empty = list.is === "array" && !list.open && !list.keys?.length && !list.list?.length && !list.items.size && !list.each && !list.page;
        const names = list.is === "array" && list.keys && node.key ? list.keys.map((k): Value => ({ is: "text", value: k })) : [];
        const steps = this.inside(() => {
          if (node.key) this.into(node.key, list.is === "array" && !list.open && (names.length || list.list?.length) ? either([...names, ...(list.list?.length ? [{ is: "number", value: "0" } as Value] : [])]) : OTHER, scope);
          this.into(node.value, item, scope);
          this.believe(node, scope);
          scope.depth++;
          if (empty) this.idle++;
          this.within(`for each of ${source(node.source)}`, () => this.statement(node.body, scope));
          if (empty) this.idle--;
          scope.depth--;
        });
        scope.vars = joined([before, scope.vars], before);
        if (steps.length) this.at({ kind: "loop", text: `for each of ${source(node.source)}`, steps }, scope, node);
        return;
      }
      case "for": case "while": case "do": {
        const before = new Map(scope.vars);
        const steps = this.inside(() => { [node.init, node.test, node.increment].flat().filter(Boolean).forEach((e: Node) => this.eval(e, scope)); scope.depth++; this.within(`while ${source([node.test].flat()[0])}`, () => this.statement(node.body, scope)); scope.depth--; });
        scope.vars = joined([before, scope.vars], before);
        if (steps.length) this.at({ kind: "loop", text: `while ${source([node.test].flat()[0])}`, steps }, scope, node);
        return;
      }
      case "try": {
        const before = new Map(scope.vars);
        this.statement(node.body, scope);
        const ways = ends(node.body) ? [] : [scope.vars], after = joined([before, scope.vars], before);
        for (const handler of node.catches) {
          scope.vars = new Map(after);
          scope.depth++;
          if (handler.variable) scope.vars.set(text(handler.variable), either(handler.what.map((w: Node) => this.typed(scope.file, w) ?? OTHER)));
          const steps = this.inside(() => this.within("after an error", () => this.statement(handler.body, scope)));
          scope.depth--;
          if (!ends(handler.body)) ways.push(scope.vars);
          if (steps.length) this.at({ kind: "if", text: `${handler.what.map((w: Node) => short(text(w))).join(" or ")} is thrown`, steps }, scope, handler);
        }
        scope.vars = joined(ways, after);
        if (node.always) this.statement(node.always, scope);
        return;
      }
      case "throw": this.eval(node, scope); return;
      default: this.eval(node, scope);
    }
  }

  /** Every text that a plain expression can be, or null when that is not known. A job made with a fixed name, for
   * example, takes only one way through a match on that name. */
  private fixed(node: Node, scope: Scope): string[] | null {
    if (!["variable", "propertylookup", "string", "staticlookup"].includes(node?.kind)) return null;
    const value = this.eval(node, scope), all = texts(value);
    return all.length && (value.is === "text" || (value.is === "either" && all.length === value.options.length)) ? all : null;
  }

  /** Whether a condition such as $mode === "a" is always true or never. Null when it depends. */
  private verdict(test: Node, scope: Scope): boolean | null {
    if (test?.kind === "unary" && test.type === "!") { const held = this.verdict(test.what, scope); return held === null ? null : !held; }
    if (test?.kind === "bin" && test.type === "&&") return this.verdict(test.left, scope) === false ? false : null;
    if (test?.kind === "bin" && test.type === "instanceof") return this.family(test, scope);
    if (test?.kind !== "bin" || !["===", "==", "!==", "!="].includes(test.type)) return null;
    if (test.right?.kind === "nullkeyword" && this.absent(test.left, scope)) return test.type.startsWith("=");
    const a = this.fixed(test.left, scope), b = this.fixed(test.right, scope);
    if (!a || !b) return null;
    const equal = a.length === 1 && b.length === 1 && a[0] === b[0] ? true : a.some((x) => b.includes(x)) ? null : false;
    return equal === null ? null : equal === test.type.startsWith("=");
  }

  /** A trait of the project that many models use, so that not all columns it asks for are of this one. */
  private shared(model: Model, scope: Scope): boolean {
    return scope.klass?.node.kind === "trait" && !this.foreign(model.klass);
  }

  /** Whether $this->getAttribute("team_id") is always null here, in a trait for models with and without it. */
  private absent(node: Node, scope: Scope): boolean {
    const [column] = node?.kind === "call" && node.what.kind === "propertylookup" && node.what.what.name === "this" && text(node.what.offset) === "getAttribute" ? args(node) : [], self = scope.self;
    if (!isString(column) || self?.is !== "model" || !this.shared(self.model, scope)) return false;
    const { model } = self, name: string = column.value, table = this.tables.get(model.table);
    return !!table && !table.inferred && !table.columns.has(name) && !model.relations.has(name) && !this.project.method(model.klass.name, `get${studly(name)}Attribute`) && !this.project.method(model.klass.name, camel(name)) && !this.brings(model).size;
  }

  /** Whether $x instanceof Post holds: never when $x is of another family of classes, always only when $x cannot be null, as a row can be missing. */
  private family(test: Node, scope: Scope): boolean | null {
    if (!["variable", "propertylookup"].includes(test.left?.kind) || test.right?.kind !== "name") return null;
    const wanted = this.project.classes.get(this.project.resolve(scope.file, test.right));
    if (!wanted || wanted.node.kind !== "class") return null;
    const value = this.eval(test.left, scope), all = (value.is === "either" ? value.options : [value]).map((v) => (v.is === "model" ? v.model.klass : v.is === "object" ? this.project.classes.get(v.klass) : null));
    if (!all.every((own) => own?.node.kind === "class")) return null;
    if (wanted.file.described || all.some((own) => own!.file.described)) return null; // the project can set another class for it
    const { name } = test.left, set = test.left.kind === "variable" && (name === "this" || scope.sure.get(name) === value);
    if (set && all.every((own) => this.project.ancestry(own!.name).includes(wanted))) return true;
    return all.some((own) => this.project.ancestry(own!.name).includes(wanted) || this.project.ancestry(wanted.name).includes(own!)) ? null : false;
  }

  /** Whether the last condition was sure to leave: the code below it never runs. */
  private over = false;

  /** What a condition such as $x instanceof Post says about its variables, where it holds or where it does not. */
  private narrow(test: Node, holds: boolean, scope: Scope): void {
    if (test?.kind === "unary" && test.type === "!") this.narrow(test.what, !holds, scope);
    else if (test?.kind === "bin" && test.type === (holds ? "&&" : "||")) for (const side of [test.left, test.right]) this.narrow(side, holds, scope);
    const asks = test?.kind === "call" && test.what.kind === "name" ? /^is_(array|callable|string)$/.exec(text(test.what))?.[1] : undefined, about = asks && args(test)[0];
    if (asks && about?.kind === "variable" && typeof about.name === "string") { // is_array($value): only the lists get here
      const value = scope.vars.get(about.name), all = !value ? [] : value.is === "either" ? value.options : [value];
      const fits = (v: Value): boolean => asks === "array" ? v.is === "array" : asks === "string" ? v.is === "text" : v.is === "function" || v.is === "method" || (v.is === "array" && v.list?.length === 2) || (v.is === "object" && this.project.method(v.klass, "__invoke") !== null);
      const maybe = (v: Value): boolean => (v.is === "other" ? !holds : asks === "callable" ? !holds : !["array", "text", "number", "function", "method", "object", "class"].includes(v.is)); // a column can hold JSON
      const kept = all.filter((v) => fits(v) === holds || maybe(v));
      if (kept.length) { if (kept.length < all.length) scope.vars.set(about.name, either(kept)); } else if (holds && value && asks !== "string") scope.vars.set(about.name, { is: "other", unlikely: true, ...(all.some((v) => v.is === "other" && v.unknown) ? { unknown: true } : {}) });
      return;
    }
    if (test?.kind !== "bin" || test.type !== "instanceof" || test.left.kind !== "variable" || test.left.name === "this" || test.right?.kind !== "name") return;
    const value = scope.vars.get(test.left.name), name = this.project.resolve(scope.file, test.right), wanted = this.project.classes.get(name);
    const known = (v: Value) => v.is === "model" ? v.model.klass : v.is === "object" ? this.project.classes.get(v.klass) : null;
    const options = !value ? [] : value.is === "either" ? value.options : [value];
    if (!holds) {
      const left = options.filter((v) => { const own = known(v); return !(own && wanted && this.project.ancestry(own.name).includes(wanted)); });
      if (left.length && left.length < options.length) scope.vars.set(test.left.name, either(left));
      return;
    }
    if (!wanted || wanted.node.kind !== "class") return;
    const kept = options.filter((v) => { const own = known(v); return own && this.project.ancestry(own.name).includes(wanted); });
    if (kept.length) { if (kept.length < options.length) scope.vars.set(test.left.name, either(kept)); return; }
    const typed = this.typed(scope.file, test.right);
    if (typed && typed.is !== "other") scope.vars.set(test.left.name, typed);
  }

  /** The value of an expression that is only reached where a condition holds, or where it does not. */
  private where(test: Node, holds: boolean, node: Node, scope: Scope): Value {
    const before = new Map(scope.vars);
    this.narrow(test, holds, scope);
    const narrowed = [...scope.vars].filter(([name, value]) => before.get(name) !== value), value = this.eval(node, scope);
    for (const [name, held] of narrowed) if (scope.vars.get(name) === held) before.has(name) ? scope.vars.set(name, before.get(name)!) : scope.vars.delete(name);
    return value;
  }

  /** The conditions and loops around the code that is followed now, for the parts of a query that depend on them. */
  private under: string[] = [];
  private within<T>(condition: string, work: () => T): T { this.under.push(condition); try { return work(); } finally { this.under.pop(); } }

  /** Remembers a call on a query, or one that begins it. */
  private noted(query: Query, node: Node, scope: Scope): void {
    if (!node?.loc?.source || scope.file.described) return;
    const pieces = (query.pieces ??= []), owner = node.what?.what?.kind === "parenthesizedExpression" ? node.what.what.inner : node.what?.what;
    if (pieces.some((p) => p.calls.includes(node))) return;
    const before = owner && pieces.find((p) => p.calls.at(-1) === owner);
    if (before && before === pieces.at(-1)) { before.calls.push(node); return; }
    if (before) { pieces.push({ file: scope.file, calls: [node], when: [...this.under], after: owner }); return; }
    const [from, to] = [node.loc.start.offset, node.loc.end.offset];
    if (pieces.some((p) => p.file === scope.file && p.calls.some((c) => c.loc.start.offset <= from && c.loc.end.offset >= to))) return; // where(function ($q) { $q->... })
    const piece: Piece = { file: scope.file, calls: [node], when: [...this.under] };
    if (query.always && query.always === pieces.length) { pieces.unshift(piece); query.always = 0; } // Vet::query() stands before what Vet always asks for
    else if (pieces.length < 40) pieces.push(piece);
  }

  /** The query as it was put together, when that happened in several places or depends on something. */
  private built(query: Query, last: Node): Step["built"] {
    const now = this.under, result: NonNullable<Step["built"]> = [];
    for (const { file, calls, when, after } of query.pieces ?? []) {
      let same = 0;
      while (same < when.length && same < now.length && when[same] === now[same]) same++;
      const around = when.slice(same);
      let open: { code: string; when?: string[]; file: string; line: number } | null = null;
      for (const [i, call] of calls.entries()) {
        const name = text(call.what?.offset), owner = call.what?.what, whole = String(call.loc.source), start = i ? calls[i - 1] : owner;
        if (call !== last && (READS.has(name) || WRITES.has(name)) && call.what?.kind === "propertylookup") break;
        const code = i || after ? whole.slice(String(start.loc.source).length) : whole, [test] = /^(when|unless)$/.test(name) ? args(call) : [];
        const own = test && !["closure", "arrowfunc"].includes(test.kind) ? `${name === "when" ? "if" : "unless"} ${source(test)}` : null;
        if (own || !open) {
          // Pet::query()->when(...): what stands before it on the same line always holds
          let first = code;
          if (own && !i && !after && owner?.loc?.source && owner.kind === "call") { result.push({ code: tidy(String(owner.loc.source)), ...(around.length ? { when: around } : {}), file: file.path, line: owner.loc.start.line }); first = whole.slice(String(owner.loc.source).length); }
          const conditions = own ? [...around, own] : around;
          result.push(open = { code: first, ...(conditions.length ? { when: conditions } : {}), file: file.path, line: (i || after ? start.loc.end : call.loc.start).line });
          if (own) open = null;
        } else open.code += code;
      }
    }
    if (result.length < 2 && !result[0]?.when) return undefined;
    return result.slice(0, 24).map((p) => { // the same parts come by in many APIs
      const part = { ...p, code: this.masked(tidy(p.code.trim())), ...(p.when ? { when: p.when.map((w) => this.masked(w)) } : {}) }, key = JSON.stringify(part);
      return PARTS.get(key) ?? (PARTS.size > 20_000 && PARTS.clear(), PARTS.set(key, part), part);
    });
  }

  /** Gives the last step that uses a table what its query knows about itself. */
  private complete(query: Query, node: Node | null, from = 0): void {
    const at = this.steps.findIndex((s, i) => i >= from && s.table === query.table), step = this.steps[at === -1 ? this.steps.length - 1 : at];
    if (!step?.table) return;
    const built = node && this.built(query, node), joins = new Map((query.joins ?? []).map(([x, y]) => [`${x.table}.${x.column}=${y.table}.${y.column}`, [x.table, x.column, y.table, y.column] as [string, string, string, string]]));
    if (built) step.built = built;
    if (joins.size) step.joins = [...joins.values()];
  }

  private branch(node: Node, scope: Scope): void {
    const verdict = this.verdict(node.test, scope);
    if (verdict !== null) { this.statement(verdict ? node.body : node.alternate, scope); this.over = ends(verdict ? node.body : node.alternate); return; }
    this.eval(node.test, scope);
    scope.depth++;
    const before = scope.vars, ways: Map<string, Value>[] = [];
    scope.vars = new Map(before);
    this.narrow(node.test, true, scope);
    const yes = this.inside(() => this.within(`if ${source(node.test)}`, () => this.statement(node.body, scope)));
    if (!ends(node.body)) ways.push(scope.vars);
    scope.vars = new Map(before);
    this.narrow(node.test, false, scope);
    const no = node.alternate ? this.inside(() => this.within(`unless ${source(node.test)}`, () => this.statement(node.alternate, scope))) : [];
    if (!ends(node.alternate)) ways.push(scope.vars);
    scope.vars = joined(ways, before);
    if (skips(node.body)) this.narrow(node.test, false, scope);
    scope.depth--;
    this.over = false;
    if (yes.length || no.length) this.at({ kind: "if", text: source(node.test), steps: yes }, scope, node);
    if (no.length) {
      if (node.alternate.kind === "if") this.steps.push(...no); // elseif reads as its own condition
      else this.at({ kind: "else", text: "otherwise", steps: no }, scope, node.alternate);
    }
  }

  private element(list: Value): Value {
    if (list.is === "either") return either(list.options.map((o) => this.element(o)));
    if (list.is === "model") return OTHER;
    if (list.is === "other" && list.unknown) return UNKNOWN;
    if (list.is === "models") return one(list.model, list.loaded, list.only);
    if (list.is === "row") return { ...list, many: false };
    if (list.is === "array") return either([...(list.each ? [list.each] : []), ...(list.list ?? []), ...list.items.values()]);
    return OTHER;
  }

  // -- expressions -----------------------------------------------------------
  private eval(node: Node, scope: Scope): Value {
    if (!node || typeof node !== "object") return OTHER;
    switch (node.kind) {
      case "string": case "nowdoc": return { is: "text", value: node.value };
      case "encapsed": return written(node.value.map((part: Node) => this.asText(this.eval(part.expression ?? part, scope), scope, node)));
      case "nullkeyword": return NOTHING;
      case "name": { const held = this.project.named(scope.file, node); return held ? this.eval(held.node, new Scope(held.file, null, null)) : OTHER; }
      case "yield": scope.results.push({ is: "array", keys: null, items: new Map(), each: this.eval(node.value, scope) }); return OTHER;
      case "yieldfrom": scope.results.push(this.eval(node.value, scope)); return OTHER;
      case "clone": if (node.properties) this.eval(node.properties, scope); return this.eval(node.what, scope);
      case "silent": return this.eval(node.expr, scope);
      case "encapsedpart": return this.eval(node.expression, scope);
      case "pre": case "post": { // $post->views++
        const held = this.eval(node.what, scope);
        if (node.what.kind === "propertylookup" || node.what.kind === "staticlookup") this.into(node.what, node.what.kind === "staticlookup" ? held : OTHER, scope);
        return held;
      }
      case "cast": { const held = this.eval(node.expr, scope); return node.type === "string" ? this.asText(held, scope, node) : node.type === "object" && held.is === "array" ? { is: "object", klass: "stdClass", props: new Map(held.items) } : held; }
      case "include": this.eval(node.target, scope); this.unsure(`The code of ${source(node.target)} is not followed`, scope, node); return UNKNOWN;
      case "variable": return node.name === "this" ? scope.self ?? (scope.page ? scope.vars.get("this") : null) ?? OTHER : scope.vars.get(node.name) ?? (scope.page && ALWAYS.has(node.name) ? OTHER : UNKNOWN);
      case "assign": return this.assign(node, scope);
      case "call": return this.call(node, scope);
      case "propertylookup": case "nullsafepropertylookup": {
        if (text(node.offset) === "app" && node.what.name === "this" && /ServiceProvider$/.test(scope.klass?.parent ?? "")) return { is: "class", klass: "App" };
        const owner = this.eval(node.what, scope);
        if (node.offset?.kind === "identifier") return this.property(owner, text(node.offset), scope, node);
        const held = this.eval(node.offset?.kind === "encapsedpart" ? node.offset.expression : node.offset, scope);
        const open = held.is === "either" ? held.options.some((o) => o.is !== "text") : held.is !== "text"; // anything at all
        return this.each(owner, (one) => {
          const names = texts(held, true).flatMap((t) => (t.includes(HOLE) ? this.fitting(one, t) ?? [t] : [t])), known = names.filter((n) => !n.includes(HOLE));
          if (open || known.length < names.length) this.unnamed(one, scope, node);
          return known.length ? either(known.map((n) => this.property(one, n, scope, node))) : UNKNOWN;
        });
      }
      case "offsetlookup": {
        const from = node.what.kind === "call" && !node.what.arguments.length && /^get(Attributes|Original|RawOriginal|Changes|Dirty|Previous)$/.test(text(node.what.what.offset)) ? node.what.what.what : null;
        if (from?.kind === "variable" && isString(node.offset)) { const row = this.eval(from, scope); if (row.is === "model") return this.property(row, node.offset.value, scope, node); } // $post->getChanges()["title"]
        const list = this.eval(node.what, scope);
        const at = node.offset ? this.eval(node.offset, scope) : OTHER, keys = texts(at);
        return this.each(list, (one) => {
          if (one.is === "array") {
            if (keys.length) return either(keys.map((k) => one.items.get(k) ?? (one.open ? one.each : undefined) ?? OTHER)); // $rows[$row->name] = $row can have made any key
            return (node.offset?.kind === "number" ? one.list?.[Number(node.offset.value)] : undefined) ?? this.element(one);
          }
          if (one.is === "models" || (one.is === "row" && one.many)) return this.element(one);
          const own = one.is === "object" ? this.project.method(one.klass, "offsetGet") : null;
          if (own) return this.follow(own, one, [at], scope, node);
          return keys.length && (one.is === "model" || one.is === "row") ? this.property(one, keys[0], scope, node) : one.is === "other" ? one : OTHER; // $row['title']
        });
      }
      case "staticlookup": {
        if (text(node.offset) === "class") return either(this.classes(node.what, scope).map((klass): Value => ({ is: "class", klass })));
        if (!["name", "selfreference", "staticreference", "parentreference"].includes(node.what.kind)) { // $class::TABLE
          const names = this.classes(node.what, scope);
          return names.length ? either(names.map((name) => (node.offset.kind === "variable" ? this.statics.get(this.staticKey(name, text(node.offset))) ?? this.initial(name, text(node.offset)) : this.constant(name, text(node.offset))))) : UNKNOWN;
        }
        const klass = this.className(node.what, scope);
        if (node.offset.kind === "variable") { const held = this.statics.get(this.staticKey(klass, text(node.offset))); if (held) return held; }
        return node.offset.kind === "variable" ? this.initial(klass, text(node.offset)) : this.constant(klass, text(node.offset));
      }
      case "new": {
        this.seen.add(node);
        const given = args(node).flatMap((a) => (a?.kind === "variadic" ? this.spread(a, scope, 8).list : [this.eval(a, scope)]));
        if (node.what.kind === "class") return this.make(this.project.unnamed(scope.file, node.what), given);
        const wanted = this.classes(node.what, scope);
        if (!wanted.length) return UNKNOWN;
        return either(wanted.map((klass): Value => {
          if (klass === "stdClass") return { is: "object", klass, props: new Map() };
          const model = this.models.get(klass), [first] = given;
          if (model) return { ...one(model), pending: new Set(first?.is === "array" ? first.keys ?? [] : []), bound: "new" };
          if (this.project.is(klass, "JsonResource") || this.project.is(klass, "ResourceCollection")) return this.resource(klass, first ?? OTHER, scope, node);
          if (/^League\\Fractal\\Resource\\(Collection|Item|Primitive)$/.test(klass)) return this.fractal(klass, given, scope, node);
          if (/\\Mailables\\Content$/.test(klass)) { // new Content(markdown: "mail.order", with: ["order" => $this->order])
            const named: Node[] = node.arguments, at = (names: string[], place: number) => named.map((a, i) => ({ a, i })).filter(({ a, i }) => (a?.kind === "namedargument" ? names.includes(a.name) : i === place)).map(({ i }) => given[i]);
            for (const name of [...at(["view"], 0), ...at(["html"], 1), ...at(["text"], 2), ...at(["markdown"], 3)]) this.inMail(name, at(["with"], 4)[0] ?? OTHER, scope.self, scope, node);
            return { is: "class", klass };
          }
          if (/^Symfony\\.*\\StreamedResponse$|^Illuminate\\.*\\StreamedEvent$/.test(klass)) { given.forEach((v) => { if (v.is === "function" || v.is === "method") this.invoke(v, [], scope, node); }); return { is: "class", klass }; } // it runs while the answer is sent
          return this.project.classes.has(klass) ? this.make(klass, node.arguments.some((a: Node) => a?.kind === "namedargument") ? this.placed(klass, node, given) : given) : (this.looks(klass, scope) || given.forEach((v) => { this.handed(v, short(klass), scope, node); this.leaves(klass, v, short(klass), scope, node); }), { is: "class", klass });
        }));
      }
      case "array": {
        const items = new Map<string, Value>(), keys: string[] = [], list: Value[] = [];
        const labels: Ref[] = [], any: Value[] = []; // compared once at the end, because some lists have thousands of texts
        let complete = true;
        for (const item of node.items) {
          if (!item) continue;
          const value: Value = item.value?.kind === "number" ? { is: "number", value: String(item.value.value) } : this.eval(item.value, scope);
          const key = item.key ? this.eval(item.key, scope) : OTHER, named = texts(key);
          labels.push(...refsOf(key)); // [$post->title => $post->views]
          if (item.unpack || item.value?.kind === "variadic") { // [...$request->validated(), "user_id" => 1]
            if (value.is === "models" || (value.is === "row" && value.many)) any.push(this.element(value));
            else if (value.is === "array") { if (value.keys) keys.push(...value.keys); if (!value.keys || value.open) complete = false; for (const [k, v] of value.items) items.set(k, v); list.push(...(value.list ?? [])); if (value.each) any.push(value.each); }
            else { complete = false; if (value.is === "model" || value.is === "either") any.push(value); } // ...parent::toArray()
          } else if (named.length) for (const k of named) { keys.push(k); items.set(k, value); }
          else if (item.key) { if (item.key.kind !== "number") complete = false; any.push(value); }
          else { list.push(value); any.push(value); }
        }
        return { is: "array", keys: complete || keys.length ? keys : null, items, list, each: any.length ? either(any) : undefined, open: !complete, ...(labels.length ? { labels: refsOf({ is: "field", refs: labels }) } : {}) };
      }
      case "variadic": return this.eval(node.what, scope);
      case "exit": { this.at({ kind: "stop", text: "Stop here" }, scope, node); return OTHER;
      }
      case "closure": case "arrowfunc": return this.made(node, scope); // runs only when something calls it
      case "retif": {
        const test = this.eval(node.test, scope), a = node.trueExpr ? this.within(`if ${source(node.test)}`, () => this.where(node.test, true, node.trueExpr, scope)) : test, b = this.within(`unless ${source(node.test)}`, () => this.where(node.test, false, node.falseExpr, scope));
        return either([a, b]);
      }
      case "bin": {
        if (node.type === "|>") return this.invoke(this.callable(node.right, scope) ?? this.eval(node.right, scope), [this.eval(node.left, scope)], scope, node);
        if (node.type === "??") for (let n = node.left; n; n = n.what) this.perhaps.add(n);
        const a = this.eval(node.left, scope), b = node.type === "&&" || node.type === "||" ? this.where(node.left, node.type === "&&", node.right, scope) : this.eval(node.right, scope);
        if (node.type === "??" || node.type === "?:") return either([a, b]);
        if (node.type === ".") for (const one of [a, b]) this.asText(one, scope, node);
        if (node.type === ".") return texts(a, true).length || texts(b, true).length ? written([a, b]) : merged([a, b]);
        if (node.type === "+" && a.is === "array" && b.is === "array") return both(a, b);
        return merged([a, b]);
      }
      case "match": {
        const results: Value[] = [];
        this.eval(node.cond, scope);
        const fixed = this.fixed(node.cond, scope), arms = node.arms.map((arm: Node) => ({ arm, says: arm.conds?.map((c: Node) => this.fixed(c, scope)) as (string[] | null)[] | undefined }));
        const sure = fixed?.length === 1 ? arms.find(({ says }: { says?: (string[] | null)[] }) => says?.some((s) => s?.length === 1 && s[0] === fixed[0]))?.arm : null;
        for (const { arm, says } of arms) {
          if (sure ? arm !== sure : fixed && says && says.every((s: string[] | null) => s && !s.some((x) => fixed.includes(x)))) continue;
          if (!fixed) for (const c of arm.conds ?? []) this.eval(c, scope);
          const steps = this.inside(() => results.push(this.within(!arm.conds ? "otherwise" : node.cond.kind === "boolean" ? `if ${arm.conds.map(source).join(" or ")}` : `if ${source(node.cond)} is ${arm.conds.map(source).join(" or ")}`, () => (node.cond.kind === "boolean" && node.cond.value && arm.conds?.length === 1 ? this.where(arm.conds[0], true, arm.body, scope) : this.eval(arm.body, scope)))));
          if (steps.length) this.at({ kind: "if", text: arm.conds ? `${source(node.cond)} is ${arm.conds.map(source).join(" or ")}` : "otherwise", steps }, scope, arm);
        }
        return either(results);
      }
      case "throw": {
        const thrown = this.eval(node.what, scope);
        if (thrown.is === "object") for (const m of ["report", "render"]) { const found = this.project.method(thrown.klass, m); if (found) this.follow(found, thrown, [OTHER], scope, node); }
        this.at({ kind: "stop", text: `Throw ${node.what.kind === "new" ? short(text(node.what.what)) : source(node.what)}` }, scope, node); return OTHER; }
      default: {
        for (const [key, value] of Object.entries(node)) {
          if (key === "loc") continue;
          for (const child of [value].flat()) if ((child as Node)?.kind) this.eval(child, scope);
        }
        return OTHER;
      }
    }
  }

  /** An object that is used as a text runs its __toString(). */
  private asText(value: Value, scope: Scope, node: Node): Value {
    const found = value.is === "object" ? this.project.method(value.klass, "__toString") : null;
    return found ? this.follow(found, value, [], scope, node) : value;
  }

  /** What an object does when it becomes the answer, and what a model adds to it by itself. */
  private shaped(value: Value, scope: Scope, node: Node, depth = 0): void {
    if (value.is === "array" && value.page) { this.show(value, scope, node); return; }
    if (depth > 4) return;
    if (value.is === "either") value.options.forEach((o) => this.shaped(o, scope, node, depth + 1));
    if (value.is === "array") [...value.items.values(), ...(value.list ?? []), ...(value.each ? [value.each] : [])].forEach((v) => this.shaped(v, scope, node, depth + 1));
    if (value.is === "object") {
      const found = ["toResponse", "jsonSerialize", "toArray", "__toString"].map((m) => this.project.method(value.klass, m)).find(Boolean);
      if (found) { const made = this.follow(found, value, [OTHER], scope, node); if (made !== value) this.respond(made); }
      else if (value.klass === "stdClass" || !this.foreign(this.project.classes.get(value.klass) ?? outside(scope.file))) for (const [name, held] of value.props) if (this.visible(value.klass, name)) { this.shaped(held, scope, node, depth + 1); this.respond(held); }
    }
    if (value.is === "model" || value.is === "models") {
      const names = this.project.property(value.model.klass.name, "appends"), row = value.is === "model" ? value : one(value.model, value.loaded, value.only);
      for (const item of names?.kind === "array" ? names.items : []) if (isString(item?.value)) this.property(row, item.value.value, scope, node);
    }
  }

  /** Whether a property is public, so that JSON has it. */
  private visible(klass: string, name: string): boolean {
    for (const k of this.project.ancestry(klass)) for (const t of [k, ...this.project.traits(k)]) for (const n of t.node.body) {
      if (n.kind === "propertystatement" && n.properties.some((p: Node) => text(p.name) === name)) return !/^(private|protected)$/.test(n.visibility);
      if (n.kind === "method" && text(n.name) === "__construct") { const own = n.arguments.find((p: Node) => p.flags && text(p.name) === name); if (own) return own.flags === 1; }
    }
    return !this.project.classes.has(klass);
  }

  /** A class of the project that turns a column into something else, from $casts or casts(). */
  private casts = new Map<Model, Map<string, string>>();
  private cast(model: Model, column: string, way: "get" | "set", scope: Scope, node: Node): void {
    let known = this.casts.get(model);
    if (!known) {
      this.casts.set(model, known = new Map());
      const method = this.project.method(model.klass.name, "casts"), lists = [this.project.property(model.klass.name, "casts"), ...(method ? [...walk(method.node.body)].filter((n) => n.kind === "return").map((n) => n.expr) : [])];
      for (const list of lists) for (const item of list?.kind === "array" ? list.items : []) {
        const klass = isString(item?.key) ? this.project.literal(model.klass.file, item.value)?.split(":")[0] : null;
        if (klass && this.project.method(klass, "get")) known.set(item.key.value, klass);
      }
    }
    const klass = known.get(column), found = klass ? this.project.method(klass, way) : null;
    if (found) this.follow(found, this.make(klass!, []), [one(model), { is: "text", value: column }, OTHER, OTHER], scope, node);
  }

  /** What a method such as title(): Attribute does when the value is read and set. */
  private attribute(model: Model, name: string): { get?: Node; set?: Node; scope: (row: Value) => Scope } | null {
    let known = this.attributes.get(model);
    if (!known) this.attributes.set(model, known = new Map());
    const before = known.get(name);
    if (before !== undefined) return before;
    const found = model.relations.has(name) ? null : this.project.method(model.klass.name, camel(name));
    const maker = found && [...walk(found.node.body)].find((n) => (n.kind === "new" && n.what.kind === "name" && short(text(n.what)) === "Attribute") || (n.kind === "call" && n.what.kind === "staticlookup" && short(text(n.what.what)) === "Attribute"));
    let result: ReturnType<Tracer["attribute"]> = null;
    if (found && maker) {
      const way = maker.kind === "call" ? text(maker.what.offset) : "make", given: Node[] = maker.arguments;
      const at = (part: string, i: number): Node | undefined => (way === "make" ? given.find((a) => a.kind === "namedargument" && a.name === part)?.value ?? (given[i]?.kind === "namedargument" ? undefined : given[i]) : way === part ? given[0]?.kind === "namedargument" ? given[0].value : given[0] : undefined);
      const usable = (n?: Node) => (n && n.kind !== "nullkeyword" ? n : undefined);
      result = { get: usable(at("get", 0)), set: usable(at("set", 1)), scope: (row) => new Scope(found.owner.file, found.owner, row) };
    }
    known.set(name, result);
    return result;
  }
  private attributes = new Map<Model, Map<string, { get?: Node; set?: Node; scope: (row: Value) => Scope } | null>>();

  /** Whether a name that is no column can still be set on this model. */
  private settable(model: Model, name: string): boolean {
    return Boolean(this.project.method(model.klass.name, `set${studly(name)}Attribute`) || this.attribute(model, name)?.set);
  }

  /** setTitleAttribute(), title(): Attribute and casts run when these columns are given a value. Returns the other columns that they set. */
  private changed(model: Model, columns: Iterable<string>, scope: Scope, node: Node): string[] {
    const all = new Set(columns), more = new Set<string>();
    for (const c of all) {
      const row = one(model), found = this.project.method(model.klass.name, `set${studly(c)}Attribute`), made = this.attribute(model, c);
      if (found) this.follow(found, row, [OTHER], scope, node);
      if (made?.set) {
        const inner = made.scope(row), result = this.invoke(this.callable(made.set, inner) ?? this.eval(made.set, inner), [OTHER, row], scope, node);
        for (const one of result.is === "either" ? result.options : [result]) if (one.is === "array") one.keys?.forEach((k) => more.add(k));
      }
      row.pending.forEach((k) => more.add(k));
      this.cast(model, c, "set", scope, node);
    }
    return [...more].filter((c) => !all.has(c));
  }

  /** A method that a provider added with macro(). */
  private macro(owner: Value, name: string, given: Node[], scope: Scope, node: Node): Value | null {
    const found = this.macros.get(name);
    if (!found || this.stack.includes(`macro ${name}`)) return null;
    this.stack.push(`macro ${name}`);
    const result = this.invoke({ is: "function", node: found.node, scope: new Scope(found.file, null, owner) }, given.map((a) => this.callable(a, scope) ?? this.eval(a, scope)), scope, node);
    this.stack.pop();
    return result;
  }

  private className(node: Node, scope: Scope): string {
    const written = text(node), { self } = scope;
    if (node.kind === "staticreference" || written === "static") return (self?.is === "object" || self?.is === "class" ? self.klass : self?.is === "model" ? self.model.klass.name : null) ?? scope.klass?.name ?? "";
    if (node.kind === "selfreference" || written === "self") return scope.klass?.name ?? "";
    if (node.kind === "parentreference") return scope.klass?.parent ?? "";
    return this.project.resolve(scope.file, node);
  }

  /** The classes that A, $class or $this->model can stand for in A::x() and new A. */
  private classes(node: Node, scope: Scope): string[] {
    if (node.kind === "name" || /reference$/.test(node.kind)) return [this.className(node, scope)];
    return this.classesOf(this.eval(node, scope));
  }
  private classesOf(value: Value): string[] {
    if (value.is === "either") return value.options.flatMap((o) => this.classesOf(o));
    if (value.is === "class" || value.is === "object") return [value.klass];
    if (value.is === "model") return [value.model.klass.name];
    return value.is === "text" && /^\\?[\w\\]+$/.test(value.value) && this.project.classes.has(value.value.replace(/^\\/, "")) ? [value.value.replace(/^\\/, "")] : [];
  }

  private each(value: Value, work: (one: Value) => Value): Value { return value.is === "either" ? either(value.options.map(work)) : work(value); }

  private assign(node: Node, scope: Scope): Value {
    const value = this.eval(node.right, scope), { left } = node;
    if (node.operator === ".=") this.into(left, written([this.eval(left, scope), value]), scope);
    else if (node.operator === "??=") this.into(left, either([this.eval(left, scope), value]), scope);
    else if (node.operator === "=") this.into(left, value, scope);
    else if (node.operator === "+=" && value.is === "array") { const held = this.eval(left, scope); this.into(left, held.is === "array" ? both(held, value) : { ...value, open: true }, scope); }
    else { const held = this.eval(left, scope), sum = merged([held, value]); if (left.kind === "propertylookup") this.into(left, OTHER, scope); else if (left.kind === "variable" && sum.is === "field") this.into(left, sum, scope); } // $total += $post->views
    return value;
  }

  /** Classes share the static property of the one that declares it. */
  private staticKey(klass: string, name: string): string {
    const owner = this.project.ancestry(klass).find((k) => [k, ...this.project.traits(k)].some((t) => t.node.body.some((n: Node) => n.kind === "propertystatement" && n.properties.some((p: Node) => text(p.name) === name))));
    return `${owner?.name ?? klass}::${name}`;
  }

  /** The columns that "price_{$size}" can stand for, or null when the table is not known or has none like it. */
  private fitting(owner: Value, written: string): string[] | null {
    const table = this.tables.get(owner.is === "model" ? owner.model.table : owner.is === "row" ? owner.table : "");
    if (!table || table.inferred || !written.replaceAll(HOLE, "")) return null;
    const like = new RegExp(`^${written.split(HOLE).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`), found = [...table.columns.keys()].filter((c) => like.test(c));
    return found.length ? found : null;
  }

  /** $post->{$name}, where the name is chosen while running. */
  private unnamed(owner: Value, scope: Scope, node: Node): void {
    if (owner.is === "model") this.unsure(`A column or relation of ${owner.model.klass.short} is chosen while running: ${source(node)}`, scope, node);
    else if (owner.is === "row" && !owner.many) this.unsure(`A column of ${owner.table} is chosen while running: ${source(node)}`, scope, node);
    else if (owner.is === "object" && node.offset?.name?.kind === "call") this.unsure(`The name of the method is chosen while running: ${source(node)}`, scope, node);
  }

  /** Arr::set($data, "title", 1): the first part of the name is the key. */
  private put([list, key, value]: Node[], scope: Scope): void {
    if (!list || !key) return;
    const held = value ? this.eval(value, scope) : OTHER, keys = texts(this.eval(key, scope)).map((k) => k.split(".")[0]);
    const nested = texts(this.eval(key, scope)).some((k) => k.includes("."));
    this.into({ kind: "offsetlookup", what: list, offset: keys.length === 1 ? { kind: "string", value: keys[0], loc: key.loc } : key, loc: list.loc }, nested ? OTHER : held, scope);
  }

  private several(node: Node, scope: Scope): string[] { return isString(node) ? [node.value] : [...new Set(texts(this.eval(node, scope)))]; }

  /** $post->author = $user->name, which is no column of posts: the answer has it when the post is in it. */
  private besides(owner: Value & { is: "model" }, name: string, value: Value): void {
    const refs = refsOf(value), { model, loaded } = owner;
    if (refs.length && !this.tables.get(model.table)?.columns.has(name) && !model.relations.has(name)) loaded.extra = new Map([...(loaded.extra ?? []), [name, refs]]);
  }

  /** Puts a value where the left side of an assignment, or a loop, says. */
  private into(left: Node, value: Value, scope: Scope): void {
    if (left.kind === "variable" && typeof left.name === "string") scope.vars.set(left.name, value);
    else if (left.kind === "propertylookup") {
      const owners = this.eval(left.what, scope), names = left.offset?.kind === "identifier" ? [text(left.offset)] : texts(this.eval(left.offset?.kind === "encapsedpart" ? left.offset.expression : left.offset, scope));
      for (const owner of owners.is === "either" ? owners.options : [owners]) for (const name of names.length ? names : [null]) {
        if (!name) { if (owner.is === "model") this.unnamed(owner, scope, left); continue; }
        if (owner.is === "model") { owner.pending.add(name); owner.made = undefined; this.besides(owner, name, value); }
        else if (owner.is === "row") (owner.named ??= new Map()).set(name, merged([value]).is === "field" ? (merged([value]) as { refs: Ref[] }).refs : []);
        else if (owner.is === "object") owner.props.set(name, value);
      }
    } else if (left.kind === "staticlookup" && left.offset.kind === "variable") {
      this.setStatic(this.staticKey(this.className(left.what, scope), text(left.offset)), value);
    } else if (left.kind === "variable") {
      this.unsure("The name of a variable is chosen while running", scope, left);
    } else if (left.kind === "offsetlookup" && left.what.kind === "offsetlookup" && left.what.offset && this.several(left.what.offset, scope).length > 1) { // $rows[$late ? "a" : "b"][] = $row
      for (const key of this.several(left.what.offset, scope)) this.into({ ...left, what: { ...left.what, offset: { kind: "string", value: key, loc: left.loc } } }, value, scope);
    } else if (left.kind === "offsetlookup") { // $lines[] = [...], $data['x'] = ... or $this->data['x']['y'] = ...
      const list = this.eval(left.what, scope), keys = left.offset ? texts(this.eval(left.offset, scope)) : [];
      if (list.is === "other") {
        const more = left.what.kind === "variable" && scope.vars.has(left.what.name) && !list.nothing; // $row = legacy(); $row["title"] = 1: it had something in it before
        this.into(left.what, { is: "array", keys: keys.length ? keys : null, items: new Map(keys.map((k) => [k, value])), each: keys.length ? undefined : value, open: more || (Boolean(left.offset) && !keys.length) }, scope);
        return;
      }
      if (list.is === "model") { for (const k of keys) { list.pending.add(k); this.besides(list, k, value); } list.made = undefined; return; }
      if (list.is !== "array") return;
      if (left.what.kind === "offsetlookup" && left.what.offset && !texts(this.eval(left.what.offset, scope)).length) { // $rows[$row->day][] = $row: any of the lists in it
        this.into(left.what, { is: "array", keys: keys.length ? keys : null, items: new Map(keys.map((k) => [k, value])), each: keys.length ? undefined : value, open: Boolean(left.offset) && !keys.length }, scope);
        return;
      }
      const from = left.offset && !keys.length ? refsOf(this.eval(left.offset, scope)) : [];
      if (from.length) list.labels = refsOf({ is: "field", refs: [...(list.labels ?? []), ...from] });
      if (keys.length) for (const k of keys) { (list.keys ??= []).push(k); list.items.set(k, list.items.has(k) ? either([list.items.get(k)!, value]) : value); }
      else { if (left.offset) list.open = true; else list.list?.push(value); list.each = either([...(list.each ? [list.each] : []), value]); }
    } else if (left.kind === "list" || left.kind === "array") {
      left.items.forEach((item: Node, i: number) => {
        if (!item?.value) return;
        const part = (from: Value): Value => (from.is === "array" ? (isString(item.key) ? from.items.get(item.key.value) : from.list?.[i]) : isString(item.key) && (from.is === "row" || from.is === "model") ? this.property(from, item.key.value, scope, item) : undefined)
          ?? (from.is === "other" && from.unlikely ? from : from.is === "field" ? { is: "other", unlikely: true } : OTHER);
        const parts = (value.is === "either" ? value.options : [value]).map(part), likely = parts.filter((v) => v.is !== "other" || !v.unlikely);
        this.into(item.value, likely.length ? either(likely) : parts[0], scope);
      });
    }
  }

  /** The name after "->", also when it stands in a variable. */
  private member(offset: Node, scope: Scope): string | null {
    if (offset?.kind === "identifier") return text(offset);
    return texts(this.eval(offset?.kind === "encapsedpart" ? offset.expression : offset, scope))[0] ?? null;
  }

  /** Names of relations that are no column of any table. */
  private onlyRelations(): Set<string> {
    if (!this.relationNames) {
      this.relationNames = new Set([...this.models.values()].flatMap((m) => [...m.relations.keys()]));
      for (const table of this.tables.values()) for (const c of table.columns.keys()) this.relationNames.delete(c);
    }
    return this.relationNames;
  }
  private relationNames: Set<string> | null = null;

  private property(owner: Value, name: string, scope: Scope, node: Node): Value {
    if (owner.is === "either") return either(owner.options.map((o) => this.property(o, name, scope, node)));
    if ((owner.is === "models" || owner.is === "array" || (owner.is === "row" && owner.many)) && HIGHER.has(name)) return this.element(owner);
    if (owner.is === "request") return name === "validator" && owner.klass ? owner : /^(headers|attributes|query|request|cookies|files|server|session|json)$/.test(name) ? OTHER : owner.choices?.get(name) ?? this.fromAddress(name) ?? UNKNOWN;
    if (owner.is === "other" && !owner.nothing) { // $ticket->questions of something from the session runs a query, when that is a row
      if (this.onlyRelations().has(name) && node.what?.kind !== "call") this.unsure(`${source(node)} may load a relation, but it is not clear what ${source(node.what)} is`, scope, node);
      return owner.unknown ? UNKNOWN : OTHER;
    }
    if (owner.is === "resource" && (name === "collection" || name === "resource")) return owner.inner;
    if (owner.is === "resource") { // $this->post, where the constructor of the resource got it as Post $post
      const maker = this.project.method(owner.klass, "__construct"), at = maker?.node.arguments.findIndex((p: Node) => p.flags && text(p.name) === name) ?? -1;
      if (maker && at === 0) return owner.inner;
      if (maker && at > 0) return this.typed(maker.owner.file, maker.node.arguments[at].type) ?? UNKNOWN;
      return this.property(owner.inner, name, scope, node);
    }
    if (owner.is === "object") {
      const magic = !owner.props.has(name) && !this.project.property(owner.klass, name) ? this.project.method(owner.klass, "__get") : null;
      if (magic && !this.declared(owner.klass, name)) return this.follow(magic, owner, [{ is: "text", value: name }], scope, node);
      if (!owner.props.has(name)) { const first = this.declared(owner.klass, name); if (first) owner.props.set(name, first); } // the same list each time, so that $this->data["x"] = ... is kept
      if (name === "job" && !owner.props.has(name) && this.project.ancestry(owner.klass).some((k) => k.node.body.some((n: Node) => n.kind === "traituse" && n.traits.some((t: Node) => /^(InteractsWithQueue|Queueable)$/.test(short(text(t))))))) return { is: "object", klass: "Illuminate\\Contracts\\Queue\\Job", props: new Map() }; // delete() takes it off the queue
      if (!owner.props.has(name) && this.project.wired(owner.klass)) { // #[Computed] posts() and getPostsProperty() are $this->posts
        const found = this.project.method(owner.klass, name) ?? this.project.method(owner.klass, `get${studly(name)}Property`);
        if (found) { const value = this.follow(found, owner, [], scope, node); owner.props.set(name, value); return value; }
      }
      return owner.props.get(name) ?? UNKNOWN;
    }
    const touch = (table: string) => { this.use(table, "read", [name]); if (this.sending) this.use(table, "sent", [name]); };
    if (owner.is === "row") {
      const named = owner.named?.get(name);
      if (named) { if (this.sending) for (const { table, column } of named) this.use(table, "sent", [column]); return named.length ? { is: "field", refs: named } : OTHER; }
      if (owner.fields) return owner.fields.has(name) ? { is: "field", refs: owner.fields.get(name)! } : OTHER;
      if (owner.only) return OTHER; // it was not asked for, so the code adds it
      touch(owner.table);
      return { is: "field", refs: [{ table: owner.table, column: name }] };
    }
    if (owner.is === "query" && owner.model) { // $this->user inside a builder of the project
      const klass = this.builderOf(owner.model);
      return name === "model" ? one(owner.model) : (klass && this.declared(klass, name)) || OTHER;
    }
    if (owner.is !== "model") return OTHER;
    const { model } = owner, relation = model.relations.get(name);
    if (name === "attributes") return owner; // $this->attributes["title"] inside the model
    if (relation) {
      const target = this.led(relation);
      if (!target) { if (relation.kind === "morphTo") this.use(model.table, "read", relation.keys); this.unsure(`The relation ${name} can lead to several tables`, scope, node); return OTHER; }
      if (!owner.loaded.get(name)) { // the first use runs a query, later ones do not
        this.relationRead(model, relation, target, `Load ${name}`, scope, node);
      }
      const { loaded, only } = owner.loaded.add(name, null, relation);
      if (relation.many) return { is: "models", model: target, loaded, only };
      return loaded.row(target, only);
    }
    const middle = owner.loaded.between;
    if (name === "pivot" && middle) return this.middle(middle, owner);
    const given = owner.loaded.named?.get(name);
    if (given) { if (this.sending) for (const { table, column } of given) this.use(table, "sent", [column]); return given.length ? { is: "field", refs: given } : OTHER; }
    const made = this.attribute(model, name);
    if (made?.get) {
      const result = this.invoke(this.callable(made.get, made.scope(owner)) ?? this.eval(made.get, made.scope(owner)), [OTHER, owner], scope, node);
      if (["model", "models", "row", "query"].includes(result.is)) return result;
      if (this.tables.get(model.table)?.columns.has(name) === false) return OTHER;
      touch(model.table);
      return { is: "field", refs: [{ table: model.table, column: name }] };
    }
    const accessor = this.project.method(model.klass.name, `get${studly(name)}Attribute`) ?? (this.tables.get(model.table)?.columns.has(name) ? null : this.project.method(model.klass.name, camel(name)));
    if (accessor) { const result = this.run(accessor, owner, []); return ["model", "models", "row", "query"].includes(result.is) ? result : OTHER; }
    if (this.project.declares(model.klass.name, name)) return this.declared(model.klass.name, name) ?? UNKNOWN;
    this.cast(model, name, "get", scope, node);
    const table = this.tables.get(model.table);
    if (!table || table.inferred || table.columns.has(name)) { touch(model.table); return { is: "field", refs: [{ table: model.table, column: name }] }; }
    else if (!["pivot", "exists", "wasRecentlyCreated"].includes(name) && !/_(count|sum|exists|avg)/.test(name)) {
      const translated = model.relations.get("translations"), theirs = translated && strings(this.project.property(model.klass.name, "translatedAttributes")).includes(name) ? this.led(translated) : undefined;
      if (theirs) { // $product->name, which the package Translatable takes from the row for this language
        this.property(owner, "translations", scope, node);
        this.use(theirs.table, "read", ["locale"]);
        touch(theirs.table);
        return { is: "field", refs: [{ table: theirs.table, column: name }] };
      }
      const message = `$${name} is not a column of ${model.table}, a relation or an accessor`, named = this.named(name), others = named ? [] : this.having(name, model.table);
      const beside = [...this.brings(model).keys()].filter((t) => this.tables.get(t)?.columns.has(name)); // a scope of the model joins it
      if (beside.length) { beside.forEach(touch); return { is: "field", refs: beside.map((table) => ({ table, column: name })) }; }
      const added = owner.loaded.extra?.get(name);
      if (added) { if (this.sending) for (const { table, column } of added) this.use(table, "sent", [column]); return { is: "field", refs: added }; }
      if (others.length && this.perhaps.has(node) && this.shared(model, scope)) return NOTHING; // $this->team_id ?? null in a trait asks whether this model has one
      if (others.length) this.unsure(`${message}${among(others)}`, scope, node);
      else if ((this.foreign(model.klass) && !named) || /notifications$/i.test(name)) this.unsure(`${message}. A package may add it`, scope, node); else this.remark(message, scope, node);
    }
    return OTHER;
  }

  /** The row of the table in between, which can be read and saved like a model. */
  private middle(relation: Relation, owner: Value & { is: "model" }): Value {
    const table = relation.pivot!;
    let model = [...this.models.values()].find((m) => m.table === table) ?? this.pivots.get(table);
    if (!model) this.pivots.set(table, model = { klass: { name: "Illuminate\\Database\\Eloquent\\Relations\\Pivot", short: "Pivot", file: owner.model.klass.file, node: { kind: "class", body: [] } as unknown as Node, parent: null, interfaces: [], traits: [] },
      hidden: [], table, key: relation.keys[0], fillable: [], guarded: [], softDeletes: false, relations: new Map(), observers: [], connection: owner.model.connection, hooks: [], events: new Map(), scopes: [] });
    const held = this.middles.get(owner.loaded) ?? one(model); // the same row each time, so that $tag->pivot->rank = 1 is kept
    this.middles.set(owner.loaded, held);
    return held;
  }
  private pivots = new Map<string, Model>();
  private middles = new WeakMap<Loaded, Value & { is: "model" }>();

  /** The class of the project that a model puts its rows in. */
  private listOf(model: Model): string | null {
    const known = this.listed.get(model);
    if (known !== undefined) return known;
    const method = this.project.method(model.klass.name, "newCollection"), made = method && [...walk(method.node.body)].find((n) => n.kind === "new" && n.what.kind === "name");
    const named = this.project.ancestry(model.klass.name).flatMap((k) => (k.node.attrGroups ?? []).flatMap((g: Node) => g.attrs).filter((a: Node) => short(text(a)) === "CollectedBy").map((a: Node) => ({ k, a })))[0], set = this.project.property(model.klass.name, "collectionClass");
    const found = made ? this.project.resolve(method.owner.file, made.what) : named ? this.project.literal(named.k.file, named.a.args[0]?.value ?? named.a.args[0]) : set ? this.project.literal(model.klass.file, set) : null;
    const result = found && this.project.classes.has(found) ? found : null;
    this.listed.set(model, result);
    return result;
  }
  private listed = new Map<Model, string | null>();

  /** What "user.name" or "comments.*.body" leads to. */
  private path(from: Value, path: string, scope: Scope, node: Node): Value {
    let held = from;
    for (const part of path.split(".")) {
      if (held.is === "models" || held.is === "array" || (held.is === "row" && held.many)) { if (held.is === "array" && held.items.has(part)) { held = held.items.get(part)!; continue; } held = this.element(held); if (part === "*" || /^\d+$/.test(part)) continue; }
      if (held.is !== "model" && held.is !== "row" && held.is !== "object") return UNKNOWN;
      held = this.property(held, part, scope, node);
    }
    return held;
  }

  /** What a static property holds before something of this API sets it. */
  private initial(klass: string, name: string): Value {
    return this.project.property(klass, name)?.kind === "nullkeyword" ? NOTHING : this.declared(klass, name) ?? UNKNOWN;
  }

  private declared(klass: string, name: string): Value | null {
    for (const owner of this.project.ancestry(klass).flatMap((k) => [k, ...this.project.traits(k)])) {
      for (const statement of owner.node.body) {
        if (statement.kind !== "propertystatement") continue;
        const found = statement.properties.find((p: Node) => text(p.name) === name);
        if (!found) continue;
        const first = found.value ? this.eval(found.value, new Scope(owner.file, owner, { is: "class", klass })) : NOTHING;
        return first.is === "other" ? this.typed(owner.file, found.type, klass) ?? this.blank(owner.file, found.type) : first;
      }
    }
    return null;
  }

  /** The columns that a relation asks for by itself, as in $this->hasMany(Comment::class)->where("live", 1). */
  private conditions(model: Model, relation: Relation, target: Model): Query | null {
    const name = [...model.relations].find(([, r]) => r === relation)?.[0], found = name ? this.project.method(model.klass.name, name) : null;
    const id = `relation ${model.klass.name}::${name}`;
    if (!found || this.stack.includes(id)) return null;
    const { node } = found, key = `${this.acting}|${this.sending}|${id}`, known = this.ofRelations.get(key);
    if (known) { if (known.usage) add(this.usage, known.usage); return known.query; }
    const last = [...walk(node.body)].filter((n) => n.kind === "return").at(-1)?.expr;
    if (last?.kind !== "call" || last.what.kind !== "propertylookup" || last.what.what.kind !== "call") { this.ofRelations.set(key, { query: null }); return null; } // nothing after hasMany()
    const query = fresh(target.table, target), { defining, usage, waiting } = this, waited = waiting.size;
    query.pivotOf = model;
    query.relation = relation;
    this.stack.push(id);
    this.defining = query;
    this.usage = new Map();
    let made: Value | undefined;
    this.inside(() => { const scope = new Scope(found.owner.file, found.owner, one(model)); this.body(node, scope); made = scope.results.at(-1); });
    const mine = this.usage;
    this.defining = defining;
    this.usage = usage;
    add(usage, mine);
    this.stack.pop();
    const asked = made?.is === "query" ? made : query; // another one when it builds on another relation
    this.settle(asked);
    if (!this.short && waiting === this.waiting && waiting.size === waited) this.ofRelations.set(key, { query: asked, usage: mine });
    return asked;
  }
  /** What a relation asks for by itself is the same each time. */
  private ofRelations = new Map<string, { query: Query | null; usage?: Map<string, Usage> }>();
  private defining: Query | null = null;

  /** Columns without a table that only the table in between has, as in belongsToMany(...)->orderBy("role"). */
  private beside(pivot: string, table: string, columns: string[]): string[] {
    const between = this.tables.get(pivot), own = this.tables.get(table);
    return between && own && !own.inferred ? columns.filter((c) => !own.columns.has(c) && between.columns.has(c)) : [];
  }

  /** Reading a relation uses the key on one side, and for many to many the table in between. */
  private relationRead(model: Model, relation: Relation, target: Model, message: string, scope: Scope, node: Node, more: string[] = []): void {
    const own = this.conditions(model, relation, target), reads = [...more, ...(own?.reads ?? [])];
    if (relation.kind === "belongsTo") {
      this.use(model.table, "read", relation.keys);
      this.data("read", target.table, message, [relation.other ?? target.key, ...reads], [], scope, node);
    } else if (relation.through) {
      this.data("read", relation.through.table, `${message}: through this table`, relation.through.keys, [], scope, node);
      this.data("read", target.table, message, [...relation.keys, ...reads], [], scope, node);
    } else if (relation.pivot) {
      const beside = this.beside(relation.pivot, target.table, reads);
      this.data("read", relation.pivot, `${message}: which ones belong together`, [...relation.keys, ...beside, ...(own?.extra.get(relation.pivot) ?? [])], [], scope, node);
      this.data("read", target.table, message, [target.key, ...reads.filter((c) => !beside.includes(c))], [], scope, node);
    } else {
      if (relation.other) this.use(model.table, "read", [relation.other]);
      this.data("read", target.table, message, [...relation.keys, ...reads], [], scope, node);
    }
    for (const [table, columns] of own?.extra ?? []) if (table !== relation.pivot) this.data("read", table, own!.inner.has(table) ? "Looked up inside this query" : `Joined to ${target.table}`, columns, [], scope, node);
    if (own?.with.length && message.startsWith("Load")) this.eager(target, own.with, new Loaded(), scope, node, own.shaped);
    for (const [table, columns] of this.brings(target)) this.data("read", table, `A scope of ${target.klass.short} joins it`, [...columns], [], scope, node);
  }

  // -- calls -----------------------------------------------------------------
  private call(node: Node, scope: Scope): Value {
    this.seen.add(node);
    const { what } = node, whole = node.arguments[0]?.kind === "variadicplaceholder"; // $this->name(...) without calling it
    if (whole) return this.callable(node, scope) ?? UNKNOWN;
    if (what.kind === "name") return this.fn(what.name.replace(/^\\/, ""), node, scope);
    if (what.kind === "staticlookup") return this.static(node, scope);
    if (what.kind !== "propertylookup" && what.kind !== "nullsafepropertylookup") {
      const target = this.eval(what, scope), run = target.is === "function" ? target.node : target.is === "object" ? this.project.method(target.klass, "__invoke")?.node : null;
      return this.invoke(target, this.handing(run, node, scope), scope, node);
    }
    const owner = this.eval(what.what, scope), name = this.member(what.offset, scope);
    if (!name) {
      const given = args(node).map((a) => this.eval(a, scope));
      if (owner.is === "object") { // "set" . $name can only be a method that starts with "set"
        const found = this.matching(owner.klass, texts(this.eval(what.offset?.kind === "encapsedpart" ? what.offset.expression : what.offset, scope), true));
        if (found && found.length <= KINDS) { found.forEach((f) => this.follow(f, owner, given, scope, node)); return OTHER; }
      }
      if (owner.is === "model" || owner.is === "query" || owner.is === "object") this.unsure(`The name of the method is chosen while running: ${source(what)}()`, scope, node);
      return OTHER;
    }
    if ((name === "view" || name === "loadView") && (owner.is === "class" || (what.what.kind === "call" && text(what.what.what) === "response")) && args(node).length) return this.page(args(node), scope);
    // response()->json($order) sends the order
    if (name === "json" && what.what.kind === "call" && text(what.what.what) === "response") return args(node).map((a) => this.eval(a, scope))[0] ?? OTHER;
    return this.each(owner, (one) => this.on(one, name, node, scope));
  }

  /** A function that the code hands over instead of calling it: a closure, [$this, "name"] or $this->name(...). */
  private callable(node: Node, scope: Scope): Value | null {
    if (node?.kind === "closure" || node?.kind === "arrowfunc") return this.made(node, scope);
    if (isString(node) && /^[\w\\]+::\w+$/.test(node.value)) { // "self::name"
      const [name, method] = node.value.split("::"), klass = ["self", "static"].includes(name) ? scope.klass?.name : name.replace(/^\\/, ""), found = klass ? this.project.method(klass, method) : null;
      if (found) return { is: "method", found, self: { is: "class", klass: klass! } };
    }
    if (node?.kind === "variable" || (node?.kind === "propertylookup" && node.what.kind === "variable" && node.what.name === "this" && scope.self?.is === "object")) { // $filter, or $this->filter, that holds one
      const held = this.eval(node, scope);
      return held.is === "function" || held.is === "method" ? held : null;
    }
    const list = node?.kind === "array" && node.items.length === 2 && isString(node.items[1]?.value) && !node.items[0].key;
    if (list || (node?.kind === "call" && node.arguments[0]?.kind === "variadicplaceholder")) {
      const target = list ? node.items[0].value : node.what.what, name = list ? node.items[1].value.value : text(node.what.offset);
      if (!list && node.what.kind === "name") { const own = this.project.functions.get(this.project.resolve(scope.file, node.what).toLowerCase()) ?? this.project.functions.get(text(node.what).toLowerCase()); return own ? { is: "method", found: { owner: outside(own.file), node: own.node }, self: NOTHING } : null; }
      const self = !list && node.what.kind === "staticlookup" ? either(this.classes(target, scope).map((klass): Value => ({ is: "class", klass }))) : this.eval(target, scope);
      const [klass] = this.classesOf(self), found = klass ? this.project.method(klass, name) : null;
      if (found) return { is: "method", found, self };
      if (list || node.what.kind === "name") return null;
      const given = { kind: "variable", name: "given", loc: node.loc };
      return { is: "function", scope, node: { kind: "arrowfunc", loc: node.loc, arguments: [{ kind: "parameter", name: { kind: "identifier", name: "given" }, type: null, value: null }], body: { ...node, arguments: [given] } } as unknown as Node };
    }
    return null;
  }

  /** Runs what callable() found, or a variable that holds something of the kind. */
  private invoke(value: Value, given: Value[], scope: Scope, node: Node): Value {
    return this.each(value, (one) => {
      if (one === NEXT) return given[0] ?? OTHER;
      if (one.is === "text") { // "App\\Stats::total", "App\\Stats@total", a class with __invoke, or a function
        const [, klass, method = "__invoke"] = /^\\?([\w\\]+?)(?:(?:::|@)(\w+))?$/.exec(one.value) ?? [], own = this.project.functions.get((klass ?? "").toLowerCase());
        const found = klass && this.project.classes.has(klass) ? this.project.method(klass, method) : own ? { owner: outside(own.file), node: own.node } : null;
        return found ? this.follow(found, klass && this.project.classes.has(klass) ? this.make(klass, []) : NOTHING, given, scope, node) : OTHER;
      }
      if (one.is === "array" && one.list?.length === 2) { const [method] = texts(one.list[1]); if (method) { const [klass] = this.classesOf(one.list[0]), found = klass ? this.project.method(klass, method) : null; if (found) return this.follow(found, one.list[0], given, scope, node); } else if (["object", "class", "model"].includes(one.list[0].is) && one.list[1].is !== "text") { this.unsure(`The name of the method is chosen while running: ${source(node)}`, scope, node); return OTHER; } }
      if (one.is === "other" && one.unknown) { this.unsure("The function that runs here is chosen while running", scope, node); return OTHER; }
      if (one.is === "function") return this.call1(one, given);
      if (one.is === "method") return this.follow(one.found, one.self, given, scope, node);
      const found = one.is === "object" ? this.project.method(one.klass, "__invoke") : null;
      if (!found && (one.is === "object" || one.is === "class")) given.forEach((v) => this.leaves(one.klass, v, short(one.klass), scope, node));
      return found ? this.follow(found, one, given, scope, node) : OTHER;
    });
  }

  private call1(value: Value & { is: "function" }, given: Value[]): Value {
    const { start } = value.node.loc, id = `{closure} ${value.scope.file.path}:${start.line}:${start.column}`;
    if (this.stack.includes(id)) { this.cut = Math.min(this.cut, this.stack.indexOf(id)); return OTHER; } // it calls itself
    this.stack.push(id);
    this.ran.add(value.node);
    this.waiting.delete(value.node);
    const inner = value.scope.copy();
    inner.top = false;
    value.node.arguments.forEach((p: Node, i: number) => inner.vars.set(text(p.name), given[i] && given[i].is !== "other" ? given[i] : this.typed(value.scope.file, p.type) ?? given[i] ?? this.blank(value.scope.file, p.type)));
    this.body(value.node, inner);
    // function () use (&$total) changes the variable outside
    for (const used of value.node.uses ?? []) if (used.byref && inner.vars.has(text(used.name))) value.scope.vars.set(text(used.name), either([value.scope.vars.get(text(used.name)) ?? NOTHING, inner.vars.get(text(used.name))!]));
    this.stack.pop();
    return inner.returned;
  }

  private settings = new Map<string, ReturnType<Project["value"]>>();
  /** config("app.table"), when the file in config/ has it written out. What comes from env() is not known. */
  private setting(name: Node, usual: Value | undefined, scope: Scope): Value {
    if (!isString(name)) return OTHER;
    let found = this.settings.get(name.value);
    if (found === undefined) this.settings.set(name.value, found = this.project.value(scope.file, { kind: "call", what: { kind: "name", name: "config", resolution: "uqn" }, arguments: [name] }, new Map(), null));
    if (!found) return OTHER;
    if (found.node.kind === "nullkeyword") return usual ?? OTHER;
    if (/\benv\(\s*["'][^"']*["']\s*,\s*$/.test(found.file.source.slice(0, found.node.loc?.start.offset ?? 0).slice(-120))) return OTHER; // only used when .env says nothing, and this tool does not read that
    return isString(found.node) || (found.node.kind === "array" && found.node.items.length <= 20 && (found.node.loc?.source ?? "").length < 600) ? this.eval(found.node, new Scope(found.file, null, null)) : OTHER;
  }

  private closure(node: Node, scope: Scope, given: Value[]): Value {
    if (!node) return OTHER;
    return this.invoke(this.callable(node, scope) ?? this.eval(node, scope), given, scope, node);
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
    if (name === "event" || name === "broadcast") { this.event(given[0], scope, node, given[1]); return OTHER; }
    if (name === "dispatch" || name === "dispatch_sync") { this.job(this.eval(given[0], scope), scope, node); return OTHER; }
    if (name === "app" || name === "resolve") return given.length ? this.resolved(this.eval(given[0], scope)) : { is: "class", klass: "App" };
    const own = this.project.functions.get(this.project.resolve(scope.file, node.what).toLowerCase()) ?? this.project.functions.get(name.toLowerCase());
    if (own) return this.inline({ owner: outside(own.file), node: own.node }, null, given, scope, node);
    if (scope.page && name.startsWith("__")) { const done = this.inPage(name, given, scope, node); if (done) return done; }
    if (name === "view") return given.length ? this.page(given, scope) : { is: "class", klass: "Illuminate\\Support\\Facades\\View" };
    if (name === "response" && given.length) { const [held] = given.map((a) => this.eval(a, scope)); if (held.is === "array" && held.page) return held; return OTHER; }
    if (name === "call_user_func" || name === "call_user_func_array") return this.closure(given[0], scope, given.slice(1).map((a) => this.eval(a, scope)));
    if (/^settings?$/.test(name) && given.length && !scope.file.described) { given.forEach((a) => this.eval(a, scope)); this.unsure(`${name}() belongs to a package, and may use a table of it`, scope, node); return OTHER; } // the usual helper of packages that keep settings in a table
    if (name === "config" || name === "env") { const usual = given.map((a) => this.eval(a, scope))[1]; return name === "config" ? this.setting(given[0], usual, scope) : OTHER; }
    if (name === "request" && !given.length) return { is: "request", klass: null, rules: null };
    if (name === "tap") { const value = this.eval(given[0], scope); if (given[1]) this.closure(given[1], scope, [value]); return value; }
    if (["with", "optional", "transform"].includes(name) && given.length > 1 && this.callable(given[1], scope)) return this.closure(given[1], scope, [this.eval(given[0], scope)]);
    if (["with", "optional", "value", "iterator_to_array", "array_values", "array_filter", "array_unique", "array_reverse"].includes(name) && given.length === 1) { const f = this.callable(given[0], scope); return f ? this.invoke(f, [], scope, node) : this.eval(given[0], scope); }
    if (name === "data_set" || name === "data_fill") { this.put(given, scope); return OTHER; }
    if (name === "array_keys" && given.length === 1) {
      const from = this.eval(given[0], scope);
      if (from.is === "array" && from.keys?.length) { const list = [...new Set(from.keys)].map((k): Value => ({ is: "text", value: k })); return { is: "array", keys: null, items: new Map(), list, each: either(from.open ? [...list, OTHER] : list), open: from.open }; }
      return { is: "array", keys: null, items: new Map(), open: true };
    }
    if (name === "array_column" && given[1]) {
      const rows = this.eval(given[0], scope), row = rows.is === "models" || rows.is === "row" || rows.is === "array" ? this.element(rows) : OTHER;
      if (row.is === "model" || row.is === "row") return { is: "array", keys: null, items: new Map(), each: either(given.slice(1).flatMap((a) => this.words(a, scope)).map((c) => this.path(row, c, scope, node))) };
    }
    if (name === "data_get" && given[1]) {
      const from = this.eval(given[0], scope), [path] = texts(this.eval(given[1], scope));
      if (path !== undefined && !path.includes(HOLE) && from.is !== "other" && from.is !== "field") { const other = given[2] && this.eval(given[2], scope), held = this.path(from, path, scope, node); return other ? either([held, other]) : held; }
    }
    if (name === "collect" && !given.length) return { is: "array", keys: null, items: new Map() };
    if ((name === "array_push" || name === "array_unshift") && given.length > 1) {
      const list = this.eval(given[0], scope), more = given.slice(1).flatMap((a): Value[] => (a.kind === "variadic" ? [this.element(this.eval(a.what, scope))] : [this.eval(a, scope)]));
      if (list.is === "array") { list.each = either([...(list.each ? [list.each] : []), ...more]); if (name === "array_push" && given.every((a) => a.kind !== "variadic")) list.list?.push(...more); }
      return OTHER;
    }
    if (name === "collect") { const held = this.eval(given[0], scope); return this.each(held, (one) => (one.is === "other" ? { is: "array", keys: null, items: new Map(), each: one } : one)); }
    if (name === "auth") return this.guardOf(given[0], scope);
    if (name === "array_merge" || name === "compact") {
      if (name === "compact") return { is: "array", keys: given.flatMap(strings), items: new Map(given.flatMap(strings).flatMap((k) => { const held = scope.vars.get(k); return held ? [[k, held] as const] : []; })) };
      const lists = given.map((a) => this.eval(a, scope)).map((v): Value => (v.is === "model" ? { is: "array", keys: null, items: new Map(), each: v, open: true } : v.is === "models" ? { is: "array", keys: null, items: new Map(), each: this.element(v), open: true } : v)); // parent::toArray()
      return lists.reduce((a, b) => (a.is === "array" && b.is === "array" ? both(a, b) : a.is === "array" ? { ...a, open: true } : b.is === "array" ? { ...b, open: true } : a));
    }
    if ((name === "array_fill_keys" || name === "array_flip") && given.length) { // ["title", "body"] become the keys
      const from = this.eval(given[0], scope), names = this.words(given[0], scope), all = from.is === "array" ? (from.list?.length ? from.list.flatMap((v) => texts(v)) : names) : names;
      if (given[1]) this.eval(given[1], scope);
      return { is: "array", keys: all.length ? all : null, items: new Map(), open: !all.length };
    }
    if (name === "array_intersect_key" && given.length === 2) {
      const [a, b] = given.map((g) => this.eval(g, scope));
      if (a.is === "array" && b.is === "array" && b.keys) { const keep = b.keys; return { ...a, keys: a.keys && !a.open ? a.keys.filter((k) => keep.includes(k)) : keep, open: Boolean(b.open), list: undefined, items: new Map([...a.items].filter(([k]) => keep.includes(k))) }; }
      return a;
    }
    if (/^(is_\w+|gettype|get_debug_type|method_exists|property_exists)$/.test(name)) { given.forEach((a) => this.eval(a, scope)); return OTHER; } // these look at a function and do not run it
    // array_map(fn ($row) => ..., $rows) and the like: the function meets the elements of the list
    const values = given.map((a) => this.callable(a, scope) ?? this.eval(a, scope)), list = values.find((v) => v.is === "array" || (v.is === "row" && v.many) || v.is === "models");
    let made: Value = OTHER;
    for (const v of values) if (v.is === "function" || v.is === "method") made = this.invoke(v, list ? [this.element(list)] : [], scope, node);
    if (name === "array_map") return { is: "array", keys: null, items: new Map(), each: made };
    if (list && /^array_|^iterator_to_array$/.test(name)) return list;
    if ((name === "count" || name === "sizeof") && values[0]?.is === "object") { const own = this.project.method(values[0].klass, "count"); if (own) this.follow(own, values[0], [], scope, node); }
    if (name === "inertia") for (const v of values) if (v.is === "array") for (const one of new Set([...(v.list ?? []), ...v.items.values()])) if (one.is === "function") this.invoke(one, [], scope, node);
    if (name === "json_encode" && values[0]) { this.shaped(values[0], scope, node); if (!holding(values[0])) return values[0]; } // the same as before, as a text
    if (name === "fopen" && isString(given[0]) && /^php:\/\/(output|stdout)$/i.test(given[0].value)) return { is: "object", klass: "php://output", props: new Map() };
    if (/^(fputcsv|fwrite|fputs)$/.test(name) && values[0]?.is === "object" && values[0].klass === "php://output") { if (values[1] && !this.quiet) this.respond(values[1]); return OTHER; }
    if (["max", "min", "count", "in_array", "is_array", "isset", "empty", "is_null"].includes(name)) return OTHER;
    if (["trim", "strtoupper", "strtolower"].includes(name) && texts(values[0]).length) return values[0];
    if (name === "sprintf" && values[0]?.is === "text") { let n = 0; const parts = values[0].value.split(/%(?:\d+\$)?[sdfu]/), all: Value[] = []; parts.forEach((p, i) => { if (i) all.push(values[++n] ?? OTHER); all.push({ is: "text", value: p }); }); return written(all); }
    if (["session", "cache"].includes(name)) return given.length ? UNKNOWN : { is: "class", klass: "Cache" };
    if (["end", "reset", "current", "next", "prev"].includes(name) && list) return this.element(list);
    if (name === "implode" && given.length === 2 && values[1].is === "array") { const list = (values[1].list ?? []).flatMap((v, i) => (i && values[0].is === "text" ? [values[0], v] : [v])); if (list.length) return written(values[1].open ? [...list, OTHER] : list); }
    const result = merged(values);
    return result.is === "other" && !HELPERS.has(name) ? UNKNOWN : result;
  }

  private resolved(value: Value): Value {
    if (texts(value).length === 1 && texts(value)[0] === "db" && !this.bindings.has("db")) return { is: "connection", name: "" };
    if (texts(value).length === 1 && texts(value)[0] === "events" && !this.bindings.has("events")) return { is: "object", klass: "Illuminate\\Contracts\\Events\\Dispatcher", props: new Map() };
    const named = texts(value).filter((t) => this.bindings.has(t)), made = [...this.classesOf(value), ...named].map((klass) => this.make(klass, []));
    return made.length ? either(made) : UNKNOWN;
  }

  private static(node: Node, scope: Scope): Value {
    const classes = this.classes(node.what.what, scope);
    if (classes.length) return either(classes.map((klass) => this.staticOn(klass, node, scope)));
    const name = text(node.what.offset);
    for (const a of args(node)) if (this.callable(a, scope)) this.closure(a, scope, []); else this.eval(a, scope);
    if (this.suspicious(name) || FILTERS.test(name) || name === "query") this.unsure(`The class before ::${name}() is chosen while running`, scope, node);
    return OTHER;
  }

  /** parent::save() where the parent is a class of Laravel, so that its code is not in the project. */
  private above(name: string, node: Node, scope: Scope): Value {
    const { self } = scope, model = self?.is === "class" ? this.models.get(self.klass) : undefined;
    if (self?.is === "resource" && name === "toArray") return self.inner;
    if (self?.is === "query") return this.query(self, name, node, scope);
    const asks = READS.has(name) || WRITES.has(name) || RAW.has(name) || PLAIN.has(name) || FILTERS.test(name);
    if (self?.is === "model" && (asks || SAME.has(name) || /^(newEloquentBuilder|resolveRouteBinding(Query)?)$/.test(name))) return name === "newEloquentBuilder" ? this.begin(self.model) : this.onModel(self, name, node, scope, true);
    if (model && asks) return this.query(this.begin(model), name, node, scope);
    args(node).forEach((a) => { if (this.callable(a, scope)) this.closure(a, scope, []); else this.eval(a, scope); });
    return OTHER;
  }

  /** Whether this asks a class that is not in the project for rows, such as Role::where(...) of a package. */
  private guest(klass: string, name: string): boolean {
    if (/^(Illuminate|Carbon|Symfony|Psr|PHPUnit|Stripe)\\/.test(klass) || !klass.includes("\\") || /\\Facades?\\/.test(klass)) return false;
    // Names that only Eloquent has, or any name of a query on something that calls itself a model.
    return /^(where[A-Z]\w*|where|query|newQuery|findOrFail|findMany|findOrNew|firstOrFail|firstOrCreate|firstOrNew|firstWhere|updateOrCreate|with|withCount|has|whereHas|latest|oldest)$/.test(name)
      || ((/\\(Models?|Entities)\\/.test(klass) || [...this.project.classes].some(([k, c]) => !c.file.described && k.startsWith(`${klass.split("\\")[0]}\\`))) && (READS.has(name) || WRITES.has(name)));
  }

  private staticOn(klass: string, node: Node, scope: Scope): Value {
    const { offset } = node.what, chosen = offset.kind === "variable" ? offset : offset.kind === "encapsedpart" ? offset.expression : offset.kind === "literal" ? offset.value : null; // Post::$name() and Post::{$name}()
    if (chosen) {
      const names = texts(this.eval(chosen, scope));
      if (names.length) return either(names.map((n) => this.staticOn(klass, { ...node, what: { ...node.what, offset: { ...offset, kind: "identifier", name: n } } }, scope)));
      if (this.models.has(klass)) { this.unsure(`The method of ${short(klass)} is chosen while running`, scope, node); return OTHER; }
    }
    const name = text(node.what.offset), last = short(klass), given = args(node);
    const model = this.models.get(klass);
    if (this.macros.get(name)?.on === last && !this.project.classes.has(klass)) { const added = this.macro({ is: "class", klass }, name, given, scope, node); if (added) return added; } // Str::shorten() of a provider
    if (["parentreference"].includes(node.what.what.kind)) {
      const found = scope.klass?.parent ? this.project.method(scope.klass.parent, name) : null;
      if (found) return this.entering(found, scope, node, () => this.run(found, scope.self, given.map((a) => this.eval(a, scope))));
      return this.above(name, node, scope);
    }
    if (model) {
      const own = this.project.method(klass, name);
      const asked = scope.self?.is === "class" && /reference$/.test(node.what.what.kind) && this.project.ancestry(scope.self.klass).some((k) => k.name === klass) ? scope.self.klass : klass;
      if (own?.node.isStatic || (own && scope.self?.is === "model" && scope.self.model === model)) return this.inline(own, own.node.isStatic ? { is: "class", klass: asked } : scope.self, given, scope, node);
      if (name === "observe") return OTHER;
      if (name === "modelClass" && !own) return { is: "class", klass }; // of a proxy of Concord
      if (/^(withoutEvents|unguarded|withoutTouching|withoutTimestamps|withoutBroadcasting)$/.test(name)) return this.closure(given[0], scope, []);
      return this.query(this.begin(model), name, node, scope);
    }
    if (!this.project.classes.has(klass) && last === "View" && name === "share" && given.length) return this.share(given, scope);
    if (!this.project.classes.has(klass) && given.length && ((last === "View" && /^(make|first|file)$/.test(name)) || (last === "Response" && name === "view") || name === "loadView")) return this.page(given, scope);
    if (this.project.classes.has(klass)) {
      if (name === "withChain" && !this.project.method(klass, name)) { // Work::withChain([new Other])->dispatch($post)
        this.job(this.eval(given[0], scope), scope, node);
        return { is: "class", klass };
      }
      if ((/^dispatch/.test(name) || name === "broadcast") && !this.project.is(klass, "Facade") && !this.project.method(klass, name)) {
        if (/(If|Unless)$/.test(name)) this.eval(given[0], scope);
        const from = /(If|Unless)$/.test(name) ? 1 : 0, made = this.make(klass, this.placed(klass, { arguments: node.arguments.slice(from) }, given.slice(from).map((a) => this.eval(a, scope))));
        if (this.project.method(klass, "handle") || this.project.method(klass, "__invoke")) this.job(made, scope, node); else this.fire(klass, made, scope, node);
        return OTHER;
      }
      if ((this.project.is(klass, "JsonResource") || this.project.is(klass, "ResourceCollection")) && (name === "collection" || name === "make")) {
        const inner = this.eval(given[0], scope);
        return this.resource(klass, name === "collection" ? this.element(inner) : inner, scope, node);
      }
      const found = this.project.method(klass, name);
      // self::make() and static::make() keep the class that was asked first, so that "new static" in it makes that one.
      const { self: asked } = scope, keeps = asked?.is === "object" || (asked?.is === "class" && /reference$/.test(node.what.what.kind));
      const self: Value = keeps && this.project.ancestry(asked.klass).some((k) => k.name === klass) ? asked : { is: "class", klass };
      if (found) return this.inline(found, self, given, scope, node);
      const magic = this.project.method(klass, "__callStatic"), accessor = this.project.is(klass, "Facade") ? this.project.method(klass, "getFacadeAccessor") : null;
      if (accessor) {
        const made = this.resolved(this.run(accessor, { is: "class", klass }, []));
        if (made.is !== "other") return this.each(made, (one) => this.on(one, name, node, scope));
        if (/^dispatch/.test(name) && given[0]) this.job(this.eval(given[0], scope), scope, node); // whatever it leads to, the job runs
      }
      const values = given.map((a) => this.eval(a, scope)), info = this.project.classes.get(klass)!;
      if (magic) return this.follow(magic, self, [{ is: "text", value: name }, { is: "array", keys: null, items: new Map(), list: values }], scope, node);
      if (["enum", "trait"].includes(info.node.kind) && ["cases", "from", "tryFrom"].includes(name)) return name === "cases" ? OTHER : { is: "object", klass, props: new Map() };
      if (accessor ? this.suspicious(name) || /^dispatch/.test(name) : this.whole(info)) this.unsure(`${info.short}::${name}() ${accessor ? "leads to something that is not known" : "does not exist in the project"}`, scope, node);
      else if (!this.whole(info) && this.outside(info, name)) this.unsure(`${info.short}::${name}() is code outside the project`, scope, node);
      return OTHER;
    }
    if (last === "App" && ["make", "makeWith", "get"].includes(name)) return this.resolved(this.eval(given[0], scope));
    if (last === "Rule") return this.rule(name, given, scope, node);
    if (last === "Validator" && name === "make") {
      this.eval(given[0], scope);
      if (given[1]) { const checked = this.anyRules(given[1], scope, node); return { is: "request", klass: null, rules: checked?.keys ?? null, choices: checked?.choices }; }
    }
    if (last === "DB") return this.db(name, given, node, scope);
    if (last === "Http") return this.http({ is: "class", klass: "Http" }, name, given, scope, node);
    if ((last === "Auth" || last === "Password") && LOGIN.test(name)) return this.login(name, given, scope, node);
    if (last === "Password" && name === "broker") return { is: "class", klass: "Password" };
    if (last === "Auth" && name === "user") return this.user();
    if (last === "Auth" && name === "guard") return this.guardOf(given[0], scope);
    if (last === "Pipeline") return this.pipeline({ is: "object", klass, props: new Map() }, name, given, scope, node);
    if (last === "Arr" && (name === "set" || name === "add")) { this.put(given, scope); return given[0] ? this.eval(given[0], scope) : OTHER; }
    if (last === "Inertia" && /^(lazy|optional|defer|always|merge|deepMerge|once|scroll)$/.test(name) && given[0]) return this.callable(given[0], scope) ? this.closure(given[0], scope, []) : this.eval(given[0], scope);
    if (last === "Arr" && (name === "only" || name === "except") && given.length === 2) {
      const from = this.eval(given[0], scope), names = this.words(given[1], scope);
      if (from.is === "array" && names.length) return name === "only" ? { is: "array", keys: names, items: new Map([...from.items].filter(([k]) => names.includes(k))) } : { ...from, keys: from.keys?.filter((k) => !names.includes(k)) ?? null, items: new Map([...from.items].filter(([k]) => !names.includes(k))) };
    }
    if (last === "QueryBuilder" && name === "for" && given[0]) { // of Spatie
      const held = this.eval(given[0], scope);
      if (held.is === "query") return held;
      const [of] = this.classesOf(held).map((k) => this.models.get(k)).filter((m) => m !== undefined);
      if (of) return this.begin(of);
    }
    if (/^data_?tables?$/i.test(last) && given[0]) { // of Yajra: it runs the query, and the functions get each row
      const held = this.eval(given[0], scope);
      if (held.is === "query") { this.finishQuery(held, "Read a page of rows", node, scope); return held.model ? { is: "models", model: held.model, loaded: new Loaded(), only: null } : { is: "row", table: held.table ?? "", many: true, only: null }; }
      if (held.is === "models") return held;
    }
    if (last === "Storage" && /^(disk|drive|cloud|build|fake)$/.test(name)) { given.forEach((a) => this.eval(a, scope)); return { is: "object", klass: "Illuminate\\Filesystem\\FilesystemAdapter", props: new Map() }; }
    if (last === "Mail" && /^(to|cc|bcc|mailer|locale)$/.test(name)) { given.forEach((a) => this.eval(a, scope)); return { is: "class", klass }; }
    if (last === "Notification" && /^routes?$/.test(name)) { given.forEach((x) => this.eval(x, scope)); return { is: "class", klass: "Illuminate\\Support\\Facades\\Mail" }; } // for somebody without a row
    if (last === "Mail" || last === "Notification") return this.mail(node, scope, given);
    if (last === "Event" && /^(dispatch|until)$/.test(name)) { this.event(given[0], scope, node, given[1]); return OTHER; }
    if ((last === "Bus" || last === "Queue") && ["dispatch", "push", "dispatchSync"].includes(name)) { this.job(this.eval(given[0], scope), scope, node); return OTHER; }
    if (last === "Bus" && ["chain", "batch"].includes(name)) { const jobs = this.eval(given[0], scope); for (const one of jobs.is === "array" ? jobs.list ?? [] : [jobs]) this.job(one, scope, node); return OTHER; }
    if (last === "Gate" && ["authorize", "allows", "denies", "check"].includes(name)) { this.authorize(given, scope, node); return OTHER; }
    if (last === "Cache" && /^(remember|rememberForever|flexible)$/.test(name)) {
      let value: Value = OTHER;
      const steps = this.inside(() => { value = this.closure(given.at(-1), scope, []); });
      if (steps.length) this.at({ kind: "if", text: `${source(given[0])} is not in the cache`, steps }, scope, node);
      return value;
    }
    if (last === "Artisan" && /^(call|queue|callSilent)$/.test(name)) {
      const wanted = this.eval(given[0], scope), [asked] = texts(wanted), command = this.command(wanted.is === "class" ? wanted.klass : asked?.split(" ")[0] ?? ""), handle = command && (this.project.method(command, "handle") ?? this.project.method(command, "__invoke"));
      given.slice(1).forEach((a) => this.eval(a, scope));
      if (handle) { this.follow(handle, this.make(command, []), [], scope, node); return OTHER; }
      this.unsure(`The command ${source(given[0])} is run, and its code is not followed`, scope, node); return OTHER;
    }
    let result: Value = OTHER;
    const worked: Value[] = [];
    for (const a of given) if (this.callable(a, scope)) result = this.closure(a, scope, []); else {
      const held = this.eval(a, scope);
      worked.push(held);
      if (last !== "Arr" && !(last === "Cache" && /^(put|forever|add|set|putMany)$/.test(name))) { this.handed(held, `${last}::${name}()`, scope, node); this.leaves(klass, held, `${last}::${name}()`, scope, node); }
      if (held.is === "array" && last !== "Route") for (const one of new Set([...(held.list ?? []), ...held.items.values()])) if (one.is === "function") this.invoke(one, [], scope, node); // Inertia::render("Home", ["posts" => fn () => ...]) and Concurrency::run([fn () => ...])
    }
    if (this.guest(klass, name)) {
      const own = klass.split("\\")[0], here = [...this.project.classes].some(([k, c]) => !c.file.described && k.startsWith(`${own}\\`));
      this.unsure(here ? `${klass} was not found in the project, and ${name}() may use a table` : `${last} belongs to a package, and ${name}() may use a table of it`, scope, node);
      return { is: "object", klass, props: new Map() };
    }
    if (last === "Schema" && !/^(has|get|connection)/.test(name)) this.unsure(`Schema::${name}() changes the database itself`, scope, node);
    if ((last === "Cache" || last === "Session") && /^(get|pull|many)$/.test(name)) return UNKNOWN;
    if (HELPS.test(klass)) { const from = merged(worked); if (from.is === "field") return from; } // Str::limit($post->body)
    return result;
  }

  /** A query of a model starts with the conditions that the model adds to all of them. */
  private begin(model: Model, without: string[] | "all" = []): Query {
    const query = fresh(model.table, model), always = this.project.property(model.klass.name, "with");
    for (const item of always?.kind === "array" ? always.items : []) if (isString(item?.value)) query.with.push(item.value.value);
    if (model.softDeletes && without !== "all" && !without.some((n) => short(n) === "SoftDeletingScope")) query.reads.add("deleted_at");
    for (const { file, klass, node } of model.scopes) {
      if (without === "all" || without.includes(klass.name)) continue;
      const id = `${klass.name}::scope ${node.loc.start.line}`;
      if (this.stack.includes(id)) continue;
      this.stack.push(id);
      const scope = new Scope(file, klass, { is: "class", klass: klass.name });
      this.parameters(node, scope, [query, one(model)]);
      this.inside(() => this.body(node, scope));
      this.stack.pop();
    }
    const own = this.builderOf(model), constructor = own ? this.project.method(own, "__construct") : null; // it can add scopes
    if (constructor && !this.stack.includes(`${own}::__construct`)) {
      this.stack.push(`${own}::__construct`);
      const scope = new Scope(constructor.owner.file, constructor.owner, query);
      this.parameters(constructor.node, scope, []);
      this.inside(() => this.body(constructor.node, scope));
      this.stack.pop();
    }
    query.start = query.later?.length ?? 0;
    query.always = query.pieces?.length;
    return query;
  }

  /** The class of the project that a model uses for its queries. */
  private builderOf(model: Model): string | null {
    const method = this.project.method(model.klass.name, "newEloquentBuilder"), set = this.project.property(model.klass.name, "builder");
    const made = method && [...walk(method.node.body)].find((n) => n.kind === "new" && n.what.kind === "name");
    if (made) return this.project.resolve(method.owner.file, made.what);
    if (set) return this.project.literal(model.klass.file, set);
    const named = (model.klass.node.attrGroups ?? []).flatMap((g: Node) => g.attrs).find((a: Node) => short(text(a)) === "UseEloquentBuilder")?.args?.[0];
    return named ? this.project.literal(model.klass.file, named.value ?? named) : null;
  }

  /** A call into another class of the project becomes a step of its own when something happens there. */
  private inline(found: { owner: Klass; node: Node }, self: Value | null, given: Node[], scope: Scope, node: Node): Value {
    const written: Node[] = node.kind === "call" ? node.arguments : [], same = written.length === given.length && given.every((g, i) => g === written[i] || g === written[i].value); // args() leaves out the names
    return this.follow(found, self, this.ordered(found.node, same ? written : given, scope), scope, node);
  }
  /** Values that were given by name, as in new Report(post: $post), in the order of the constructor. */
  private placed(klass: string, node: Node, given: Value[]): Value[] {
    const wanted: string[] | undefined = this.project.method(klass, "__construct")?.node.arguments.map((p: Node) => text(p.name)), result: Value[] = [];
    if (!wanted || given.length !== node.arguments.length) return given;
    node.arguments.forEach((a: Node, i: number) => { const at = a?.kind === "namedargument" ? wanted.indexOf(a.name) : i; result[at === -1 ? Math.max(result.length, wanted.length) : at] = given[i]; });
    return Array.from(result, (v) => v ?? OTHER);
  }
  /** The values for what a class, a function or an object is given, in the order of its parameters. */
  private handing(method: Node | null | undefined, node: Node, scope: Scope): Value[] {
    if (method && node.arguments.some((a: Node) => a?.kind === "namedargument")) return this.ordered(method, node.arguments, scope);
    return args(node).flatMap((a) => (a?.kind === "variadic" ? this.spread(a, scope, 8).list : [this.eval(a, scope)]));
  }

  /** What ...$values puts in the place of parameters. When the list is not known, each place that is left can hold any of it. */
  private spread(node: Node, scope: Scope, left: number): { list: Value[]; named: Map<string, Value> } {
    const held = this.eval(node.what, scope);
    if (held.is === "array" && held.list?.length) return { list: held.list.map((v, i) => held.items.get(String(i)) ?? v), named: new Map() };
    if (held.is === "array" && held.items.size) return { list: [], named: new Map([...held.items].filter(([k]) => !/^\d+$/.test(k))) };
    return { list: Array.from({ length: Math.max(0, left) }, () => (held.is === "array" && held.each) || (held.is === "array" && !held.open && !held.keys?.length ? OTHER : this.element(held))), named: new Map() };
  }

  /** The values for the parameters of a method, also when they are given by name. */
  private ordered(method: Node, given: Node[], scope: Scope): Value[] {
    const result: Value[] = [];
    const named = (name: string, value: Value) => { const at = method.arguments.findIndex((p: Node) => text(p.name) === name); result[at === -1 ? result.length : at] = value; };
    for (const a of given) {
      if (a?.kind === "namedargument") named(a.name, this.eval(a.value, scope));
      else if (a?.kind === "variadic") { const spread = this.spread(a, scope, method.arguments.length - result.length); result.push(...spread.list); for (const [k, v] of spread.named) named(k, v); }
      else result.push(this.callable(a, scope) ?? this.eval(a, scope));
    }
    return Array.from(result, (v) => v ?? OTHER);
  }

  /** Steps that say the same are kept once. A large project has millions of them, and few different ones. */
  private same(step: Step): Step {
    if (this.kept.has(step)) return step;
    if (step.steps) step.steps = step.steps.map((s) => this.same(s));
    const list = (names: string[] | undefined) => (names ? `[${names.join("\u0001")}]` : "");
    let key = `${step.kind}\u0002${step.text}\u0002${step.table}\u0002${list(step.reads)}\u0002${list(step.writes)}\u0002${step.also ? JSON.stringify(step.also) : ""}\u0002${step.sql ?? ""}\u0002${step.file}:${step.line}\u0002${step.steps ? "+" : ""}`;
    for (const s of step.steps ?? []) key += `${this.kept.get(s)},`;
    const known = this.alike.get(key = digest(key));
    if (known) return known;
    this.alike.set(key, step);
    this.kept.set(step, this.alike.size);
    return step;
  }
  private alike = new Map<string, Step>();
  private kept = new WeakMap<Step, number>();

  /** What __call() hands every call on to, as in return $this->model->{$method}(...$arguments). The call is then read as if
   * it was written there, so that join("a", "a.id", "=", "b.id") keeps its places. */
  private handsOn(magic: Node): Node | null {
    const [name, list] = magic.arguments.map((p: Node) => text(p.name)), body = magic.body.children, call = body.length === 1 && body[0].kind === "return" ? body[0].expr : null;
    const is = (n: Node, wanted: string): boolean => (n?.kind === "encapsedpart" ? is(n.expression, wanted) : n?.kind === "variable" && n.name === wanted);
    if (call?.kind !== "call") return null;
    const given = call.arguments;
    if (call.what.kind === "propertylookup" && is(call.what.offset, name) && given.length === 1 && given[0].kind === "variadic" && is(given[0].what, list)) return call.what.what;
    if (call.what.kind === "name" && text(call.what) === "call_user_func_array" && given[0]?.kind === "array" && given[0].items.length === 2 && is(given[0].items[1].value, name) && is(given[1], list)) return given[0].items[0].value;
    return null;
  }

  /** Whether a method says nothing about the object it is called on, so that it does the same for every one. */
  private alone(node: Node): boolean {
    let known = this.lonely.get(node);
    if (known === undefined) this.lonely.set(node, known = ![...walk(node.body)].some((n) => (n.kind === "variable" && (n.name === "this" || typeof n.name !== "string")) || /^(self|static|parent)reference$/.test(n.kind) || (n.kind === "name" && /^(self|static|parent)$/i.test(n.name))));
    return known;
  }
  private lonely = new WeakMap<object, boolean>();

  private follow(found: { owner: Klass; node: Node }, self: Value | null, values: Value[], scope: Scope, node: Node): Value {
    return this.entering(found, scope, node, () => this.followed(found, self, values, scope, node));
  }
  private entering(found: { owner: Klass }, scope: Scope, node: Node, work: () => Value): Value {
    if (!found.owner.file.described || scope.file.described) return work();
    const { entry } = this;
    this.entry = { file: scope.file, line: node.loc?.start.line ?? 0 };
    try { return work(); } finally { this.entry = entry; }
  }
  private followed(found: { owner: Klass; node: Node }, self: Value | null, values: Value[], scope: Scope, node: Node): Value {
    let result: Value = OTHER, steps: Step[];
    const alone = self !== null && self.is !== "query" && this.alone(found.node), print = () => [alone ? `of ${"klass" in self ? self.klass : self.is === "model" ? self.model.klass.name : self.is}` : fingerprint(self ?? NOTHING), ...values.map((v) => fingerprint(v))], before = this.remember ? print() : [null];
    const key = before.includes(null) ? null : digest(`${found.owner.name || found.owner.file.path}::${text(found.node.name)}:${found.node.loc.start.line} ${found.owner.file.described && this.entry ? `${this.entry.file.path}:${this.entry.line}` : ""} ${this.sending} ${this.quiet} ${this.idle > 0} ${this.acting} ${this.state} ${before.join("\u0002")}`), again = this.calls >= CALLS ? this.latest.get(found.node) : undefined;
    const stored = key === null ? undefined : this.memory.get(key), known = (stored?.address === undefined || stored.address === this.address ? stored : undefined) ?? again;
    if (known?.address !== undefined) this.heeded = true;
    if (known && known === again) { this.short = true; this.cut = -1; }
    if (known) {
      steps = known.steps;
      result = known.itself && self ? self : copy(known.result) ?? OTHER;
      if (known.after && self?.is === "object") for (const [k, v] of known.after) self.props.set(k, copy(v)!);
      for (const [k, v] of known.wrote ?? []) this.setStatic(k, copy(v) ?? v);
      add(this.usage, known.usage);
      for (const n of known.ran) { this.ran.add(n); this.waiting.delete(n); }
      for (const [n, at] of known.waiting) if (!this.ran.has(n)) this.waiting.set(n, at);
    } else {
      this.calls++;
      const heeded = this.heeded;
      this.heeded = false;
      const outer = this.usage, wrote = this.wrote, cut = this.cut, depth = this.stack.length, waiting = this.waiting, ran = this.ran;
      this.usage = new Map();
      this.waiting = new Map();
      this.ran = new Set();
      this.cut = Infinity;
      this.wrote = new Map();
      const old = key !== null && self?.is === "object" ? new Map(self.props) : new Map<string, Value>();
      steps = this.inside(() => { result = this.run(found, self, values); }).map((s) => this.same(s));
      const whole = this.cut >= depth;
      this.cut = whole ? cut : Math.min(cut, this.cut);
      const itself = self !== null && result === self, kept = copy(result); // return $this
      // Only when it left the given values as they were, and did not leave something out because of what runs around it.
      // What it wrote into its own object is kept as well, and written again the next time.
      const now = key !== null && kept && whole ? print() : null, after = now && self?.is === "object" && now[0] !== before[0] ? changes(old, self.props) : undefined;
      if (now && now.slice(1).join("\u0002") === before.slice(1).join("\u0002") && (now[0] === before[0] || after)) this.memory.set(key!, { ...(this.heeded ? { address: this.address } : {}), steps, usage: this.usage, result: kept!, waiting: this.waiting, ran: this.ran, itself, after, wrote: new Map([...this.wrote].map(([k, v]) => [k, copy(v) ?? v])) });
      this.latest.set(found.node, { steps, usage: this.usage, result: kept ?? OTHER, waiting: this.waiting, ran: this.ran });
      this.heeded ||= heeded;
      for (const n of this.ran) { ran.add(n); waiting.delete(n); }
      for (const [n, at] of this.waiting) if (!ran.has(n)) waiting.set(n, at);
      for (const [k, v] of this.wrote) wrote.set(k, v);
      this.wrote = wrote;
      this.waiting = waiting;
      this.ran = ran;
      add(outer, this.usage);
      this.usage = outer;
    }
    const name = found.node.page ? `the page ${found.node.page}` : (self !== null && self === scope.self && self.is !== "class") || !found.owner.name ? `${text(found.node.name)}()` : `${found.owner.short}::${text(found.node.name)}()`;
    if (steps.length) this.at({ kind: "call", text: name, steps }, scope, node);
    return result;
  }

  /** Auth, or one guard of it, which is written "contact@\\Auth". */
  private guardOf(name: Node | undefined, scope: Scope): Value {
    const [guard] = name ? texts(this.eval(name, scope)) : [];
    return { is: "class", klass: guard ? `${guard}@\\Auth` : "Auth" };
  }

  /** The class of a command of the project, by its name or its class. */
  private command(name: string): string | null {
    if (this.project.classes.has(name)) return name;
    if (!this.commands) {
      this.commands = new Map();
      for (const klass of this.project.classes.values()) {
        if (klass.node.kind !== "class" || !this.project.is(klass.name, "Command")) continue;
        const written = ["signature", "name"].map((p) => this.project.property(klass.name, p)).find(isString), as = (klass.node.attrGroups ?? []).flatMap((g: Node) => g.attrs).find((a: Node) => /AsCommand$|Signature$/.test(a.name));
        const said = written?.value ?? strings({ kind: "array", items: (as?.args ?? []).map((value: Node) => ({ value: value?.kind === "namedargument" ? value.value : value })) } as Node)[0];
        if (said) this.commands.set(said.trim().split(/\s/)[0], klass.name);
      }
    }
    return this.commands.get(name) ?? null;
  }
  private commands: Map<string, string> | null = null;

  /** What Laravel does itself when somebody logs in or asks for a new password. */
  private login(name: string, given: Node[], scope: Scope, node: Node, guard?: string): Value {
    const values = given.map((a) => (this.callable(a, scope) ? OTHER : this.eval(a, scope))), user = this.user(guard), [first] = values;
    if (user.is !== "model") { this.unsure(`${name}() looks for a user, and there is no model User`, scope, node); return OTHER; }
    const { model } = user, columns = this.tables.get(model.table)?.columns, keys = first?.is === "array" && first.keys?.length ? first.keys.filter((k) => k !== "password" && k !== "password_confirmation" && k !== "token") : ["email"];
    if (name.startsWith("logout")) {
      const column = name === "logoutOtherDevices" ? "password" : "remember_token"; // a new token, so that the cookie of this user no longer works
      if (name !== "logoutCurrentDevice" && columns?.has(column)) this.data("update", model.table, name === "logout" ? "Forget the user who is remembered" : "Save the password again, which ends the other sessions", [model.key, column], [column], scope, node);
      if (name === "logout") this.fire("Illuminate\\Auth\\Events\\Logout", { is: "object", klass: "Illuminate\\Auth\\Events\\Logout", props: new Map([["user", user]]) }, scope, node);
      return OTHER;
    }
    const remember = given[name === "attemptWhen" ? 2 : 1], stays = /^(login|loginUsingId|attempt|attemptWhen)$/.test(name) && remember && !(remember.kind === "boolean" && !remember.value) && !this.callable(remember, scope) && columns?.has("remember_token");
    const keep = () => { if (stays) this.data("update", model.table, "Remember the user on this device, with a token when there is none", [model.key, "remember_token"], ["remember_token"], scope, node); };
    const tell = (event: string) => this.fire(`Illuminate\\Auth\\Events\\${event}`, { is: "object", klass: `Illuminate\\Auth\\Events\\${event}`, props: new Map([["user", first?.is === "model" ? first : user]]) }, scope, node); // what listens to it often keeps the time
    if (name === "login") { keep(); tell("Login"); return OTHER; }
    if (/UsingId$/.test(name)) { this.data("read", model.table, "Find the user, and log in", [model.key], [], scope, node); if (name === "loginUsingId") { keep(); tell("Login"); } return user; }
    const known = keys.filter((k) => !columns || columns.has(k));
    this.data("read", model.table, "Find the user", [...known, ...(name === "sendResetLink" || name === "reset" ? [] : ["password"])], [], scope, node);
    if (/^attempt/.test(name)) { keep(); tell("Attempting"); tell("Login"); tell("Failed"); }
    if (name === "sendResetLink" || name === "reset") {
      const tokens = ["password_reset_tokens", "password_resets"].find((t) => this.tables.has(t)) ?? "password_reset_tokens";
      if (name === "reset") this.data("delete", tokens, "Check and remove the token for a new password", ["email", "token", "created_at"], [], scope, node);
      else this.data("create", tokens, "Keep a token for a new password", ["email", "created_at"], ["email", "token", "created_at"], scope, node);
    }
    if (name === "reset") for (const a of given) if (this.callable(a, scope)) this.closure(a, scope, [user, OTHER]);
    return OTHER;
  }

  /** The guard that a middleware such as auth:contact chose, for this API. */
  private acting = "";
  /** The model of each guard, as config/auth.php says it. */
  private guards: Map<string, Model | undefined> | null = null;
  /** What each guard is made of, such as "session" or "sanctum". */
  private readonly drivers = new Map<string, string>();
  private readGuards(): Map<string, Model | undefined> {
    const result = new Map<string, Model | undefined>(), file = this.project.files.find((f) => f.path === "config/auth.php"), all = file ? [...walk(file.tree)] : [];
    const part = (list: Node, key: string): Node => (list?.kind === "array" ? list.items.find((i: Node) => i?.key?.value === key)?.value : undefined);
    const top = all.find((n) => n.kind === "return")?.expr, name = (n: Node): string => [...walk(n)].filter((x) => isString(x)).at(-1)?.value ?? ""; // env("AUTH_GUARD", "web")
    for (const guard of part(top, "guards")?.items ?? []) {
      const model = part(part(part(top, "providers"), name(part(guard?.value, "provider") ?? {})), "model"), found = model && [...walk(model)].find((n) => n.kind === "staticlookup");
      if (isString(guard?.key)) this.drivers.set(guard.key.value, name(part(guard.value, "driver") ?? {}));
      if (isString(guard?.key)) result.set(guard.key.value, this.models.get(found ? this.project.resolve(file!, found.what) : name(model ?? {})));
    }
    const usual = name(part(part(top, "defaults"), "guard") ?? {});
    result.set("", result.get(usual));
    this.drivers.set("", this.drivers.get(usual) ?? "");
    return result;
  }

  /** The model that a relation leads to. The description of a package names no other user than that of Laravel. */
  private led(relation: { model: string }): Model | undefined {
    if (relation.model !== "Illuminate\\Foundation\\Auth\\User") return this.models.get(relation.model);
    const user = this.user("");
    return user.is === "model" ? user.model : undefined;
  }

  /** Who is logged in: the model of the guard that is named, or of the one that this API uses. */
  private user(guard = this.acting): Value {
    this.guards ??= this.readGuards();
    const model = this.guards.get(guard) ?? this.guards.get("") ?? [...this.models.values()].find((m) => m.klass.short === "User");
    return model ? one(model) : OTHER;
  }

  private on(owner: Value, name: string, node: Node, scope: Scope): Value {
    const given = args(node);
    if (owner.is === "query") return this.query(owner, name, node, scope);
    if (this.macros.has(name) && !(owner.is === "object" && this.project.method(owner.klass, name)) && owner.is !== "model") { const added = this.macro(owner, name, given, scope, node); if (added) return added; }
    if (owner.is === "function" && /^(call|bindTo|bind)$/.test(name) && given[0]) {
      const inner = owner.scope.copy(), bound: Value = { is: "function", node: owner.node, scope: inner };
      inner.self = this.eval(given[0], scope);
      return name === "call" ? this.invoke(bound, given.slice(1).map((a) => this.eval(a, scope)), scope, node) : bound;
    }
    if (owner.is === "class" && short(owner.klass) === "App" && name === "call") return this.closure(given[0], scope, []);
    if (owner.is === "class" && short(owner.klass) === "App" && ["make", "makeWith", "get"].includes(name)) return this.resolved(this.eval(given[0], scope));
    if ((owner.is === "function" || owner.is === "method" || owner.is === "object") && name === "__invoke") return this.invoke(owner, given.map((a) => this.eval(a, scope)), scope, node);
    if (this.quiet && /^(view|markdown|text)$/.test(name) && given.length && owner.is !== "array" && !(owner.is === "object" && this.project.method(owner.klass, name))) { // $this->view("mail.order") of a Mailable, and new MailMessage()->markdown(...)
      const [page, data] = given.map((a) => this.eval(a?.kind === "namedargument" ? a.value : a, scope));
      if (owner.is === "object" && texts(page).length) { // what with() gives comes later, so it is shown when the mail is ready
        const later: Value & { is: "array" } = { is: "array", keys: null, items: new Map(), page: texts(page) };
        this.add(later, data ?? OTHER);
        owner.props.set("@page", later);
        return owner;
      }
      if (texts(page).length) { this.inMail(page, data ?? OTHER, null, scope, node); return owner; }
    }
    if (name === "with" && owner.is === "object" && given.length && !this.project.method(owner.klass, name)) {
      const later = owner.props.get("@page");
      if (later?.is === "array") { this.onPage(later, name, given, scope, node); return owner; }
    }
    if (owner.is === "array" && owner.page) return this.onPage(owner, name, given, scope, node);
    if (owner.is === "class" && short(owner.klass) === "View" && name === "share" && given.length) return this.share(given, scope);
    if (owner.is === "class" && short(owner.klass) === "View" && /^(make|first|file)$/.test(name) && given.length) return this.page(given, scope);
    if (owner.is === "connection") return this.db(name, given, node, scope, owner.name);
    if (owner.is === "class" && short(owner.klass) === "Http") return this.http(owner, name, given, scope, node);
    if (owner.is === "class" && /^(Auth|Password)$/.test(short(owner.klass)) && LOGIN.test(name)) return this.login(name, given, scope, node, owner.klass.includes("@") ? owner.klass.split("@")[0] : undefined);
    if (owner.is === "class" && short(owner.klass) === "Auth" && name === "user") return this.user(owner.klass.includes("@") ? owner.klass.split("@")[0] : undefined);
    if (owner.is === "class" && short(owner.klass) === "Auth" && name === "guard") return this.guardOf(given[0], scope);
    if (owner.is === "class" && short(owner.klass) === "Mail") {
      if (/^(send|sendNow|queue|later|notify|notifyNow)$/.test(name)) return this.mail(node, scope, given);
      given.forEach((a) => this.eval(a, scope));
      return owner;
    }
    if (owner.is === "object" && short(owner.klass) === "Pipeline") return this.pipeline(owner, name, given, scope, node);
    if ((name === "toResource" || name === "toResourceCollection") && !given[0]) {
      const row = owner.is === "model" || owner.is === "models" ? owner.model.klass : null, found = row && [`${row.short}Resource`, row.short].map((n) => [...this.project.classes.values()].find((k) => k.short === n && /\\Resources\\/.test(k.name) && this.project.is(k.name, "JsonResource"))).find(Boolean);
      if (found) return this.resource(found.name, this.element(owner).is === "other" ? owner : this.element(owner), scope, node);
    }
    if ((name === "toResource" || name === "toResourceCollection") && given[0]) return either(this.classesOf(this.eval(given[0], scope)).map((klass) => this.resource(klass, this.element(owner).is === "other" ? owner : this.element(owner), scope, node)));
    if (owner.is === "array" && ["only", "except", "merge"].includes(name)) {
      const held = this.eval(given[0], scope), names = given.flatMap((a) => this.words(a, scope));
      const other: Value = held.is === "models" || (held.is === "row" && held.many) ? { is: "array", keys: null, items: new Map(), each: this.element(held) } : held;
      if (name === "merge") return other.is === "array" ? both(owner, other) : { ...owner, open: true };
      if (name === "only") return { is: "array", keys: names, items: new Map([...owner.items].filter(([k]) => names.includes(k))) };
      return { ...owner, keys: owner.keys?.filter((k) => !names.includes(k)) ?? null, items: new Map([...owner.items].filter(([k]) => !names.includes(k))) };
    }
    if (owner.is === "request") {
      if (name === "route") return given.length ? either(texts(this.eval(given[0], scope)).map((n) => this.fromAddress(n) ?? UNKNOWN)) : { is: "object", klass: "Illuminate\\Routing\\Route", props: new Map() };
      const own = owner.klass ? this.project.method(owner.klass, name) : null;
      if (own) return this.inline(own, owner, node.arguments, scope, node);
      if (name === "user") return this.user(given[0] ? texts(this.eval(given[0], scope))[0] : undefined);
      if (/^validate(WithBag)?$/.test(name) && given.length) {
        const checked = this.anyRules(given[name === "validate" ? 0 : 1], scope, node);
        if (checked?.choices.size) owner.choices = new Map([...(owner.choices ?? []), ...checked.choices]); // from here on $request->sort is one of them
        return { is: "array", keys: checked?.keys ?? null, items: new Map(checked?.choices) };
      }
      if (/^(input|get|query|string|str|validated|safe)$/.test(name) && isString(given[0]) && owner.choices?.has(given[0].value)) { const left = owner.choices.get(given[0].value)!; return given[1] ? either([left, this.eval(given[1], scope)]) : left; }
      if (name === "validated" || name === "safe") return { is: "array", keys: owner.rules, items: new Map(owner.choices) };
      if (name === "only") { const names = given.flatMap(strings); return { is: "array", keys: names, items: new Map([...(owner.choices ?? [])].filter(([k]) => names.includes(k))) }; }
      if (name === "all" || name === "input" || name === "except") { given.forEach((a) => (this.callable(a, scope) ? this.closure(a, scope, []) : this.eval(a, scope))); return given.length && name !== "except" ? OTHER : { is: "array", keys: null, items: new Map() }; }
      for (const a of given) if (this.callable(a, scope)) this.closure(a, scope, [OTHER]);
    }
    if (owner.is === "resource") {
      if (name === "whenLoaded") { // not loaded: the answer leaves it out, and no query runs
        const relation = this.words(given[0], scope)[0], [some, none] = given.slice(1).map((a) => this.callable(a, scope) ?? this.eval(a, scope));
        const run = (value: Value | undefined, handed: Value[]): Value => (value === undefined ? OTHER : value.is === "function" || value.is === "method" ? this.invoke(value, handed, scope, node) : value);
        for (const f of [some, none]) if (f?.is === "function") { this.ran.add(f.node); this.waiting.delete(f.node); } // the one that does not run is known not to
        return this.each(owner.inner, (inner) => {
          const row = this.element(inner).is === "other" ? inner : this.element(inner);
          if (row.is === "other" && row.unknown) { this.unsure(`Whether ${relation ?? "a relation"} is loaded is not clear`, scope, node); return OTHER; }
          if (!relation || row.is !== "model" || !row.loaded.get(relation)) return run(none, []);
          const held = this.property(row, relation, scope, node);
          return some === undefined ? held : run(some, [held]);
        });
      }
      if (name === "additional") return owner;
      const own = this.project.method(owner.klass, name);
      if (own) return this.inline(own, owner, node.arguments, scope, node);
      if (/^when(Has|Appended)$/.test(name) && isString(given[0])) this.each(owner.inner, (inner) => this.property(inner, given[0].value, scope, node));
      if (RESOURCE.test(name)) {
        const from = /^(merge|transform|whenNotNull|whenNull)$/.test(name) ? 0 : name === "whenAggregated" ? 3 : 1, first = given[0] && !this.callable(given[0], scope) ? this.eval(given[0], scope) : OTHER;
        const results = given.map((a, i) => (this.callable(a, scope) ? this.closure(a, scope, [i ? first : OTHER]) : i ? this.eval(a, scope) : first));
        return /^(when|unless|transform|merge)/.test(name) ? either(results.slice(from)) : owner;
      }
      if (/^(setStatusCode|status|header|headers|withHeaders|cookie|withCookie|withoutCookie|setEncodingOptions|setCache|setEtag|setMaxAge|setPublic|setPrivate|setLastModified)$/.test(name)) { given.forEach((a) => this.eval(a, scope)); return owner; } // of the answer that response() made
      return this.each(owner.inner, (inner) => this.on(inner, name, node, scope));
    }
    if (owner.is === "object" && owner.klass === "Illuminate\\Routing\\Route") {
      const values = given.map((a) => this.eval(a, scope));
      return /^(parameter|originalParameter)$/.test(name) && values[0] ? either(texts(values[0]).map((n) => this.fromAddress(n) ?? UNKNOWN)) : OTHER;
    }
    if (owner.is === "object") {
      if (name === "authorize") { this.authorize(given, scope, node); return OTHER; }
      if (name === "validate" && given[1] && !this.project.method(owner.klass, name)) { const checked = this.anyRules(given[1], scope, node); return { is: "array", keys: checked?.keys ?? null, items: new Map(checked?.choices) }; }
      if (/\\Events\\Dispatcher$/.test(owner.klass) && /^(dispatch|until)$/.test(name)) { this.event(given[0], scope, node, given[1]); return OTHER; }
      if ((name === "dispatch" || name === "dispatchSync") && !this.project.method(owner.klass, name)) { this.job(this.eval(given[0], scope), scope, node); return OTHER; }
      const found = this.project.method(owner.klass, name);
      if (found) return this.inline(found, owner, node.arguments, scope, node);
      if (name === "make" && given.length === 1 && /App|Container/i.test(short(owner.klass))) return this.resolved(this.eval(given[0], scope));
      const held = owner.props.get(name);
      if (held) return this.invoke(held, given.map((a) => this.eval(a, scope)), scope, node);
      if (/^(when|unless|tap|pipe)$/.test(name) && given.length) {
        let result: Value = OTHER;
        for (const a of given) if (this.callable(a, scope)) result = this.closure(a, scope, [owner]); else this.eval(a, scope);
        return name === "pipe" ? result : owner;
      }
      const klass = this.project.classes.get(owner.klass), magic = this.project.method(owner.klass, "__call");
      const on = magic && this.handsOn(magic.node);
      if (on) { const inner = new Scope(magic.owner.file, magic.owner, owner); return this.each(this.eval(on, inner), (one) => this.on(one, name, node, scope)); }
      if (magic) return this.follow(magic, owner, [{ is: "text", value: name }, { is: "array", keys: null, items: new Map(), list: given.map((a) => this.callable(a, scope) ?? this.eval(a, scope)) }], scope, node);
      given.forEach((a) => {
        if (this.callable(a, scope)) { this.closure(a, scope, []); return; }
        const held = this.eval(a, scope);
        this.handed(held, `${name}()`, scope, node);
        this.leaves(owner.klass, held, `${short(owner.klass)}->${name}()`, scope, node);
      });
      const abstract = klass && (klass.node.kind === "interface" || klass.node.isAbstract), declared = abstract && this.declares(klass, name);
      if (declared || (abstract && this.kinds(klass).some((k) => this.project.method(k.name, name)))) {
        const several = declared ? this.kinds(klass) : this.kinds(klass).filter((k) => this.project.method(k.name, name)), runs = several.map((k) => [k, this.project.method(k.name, name)] as const);
        if (!several.length || several.length > KINDS || runs.some(([, found]) => !found)) this.unsure(`${klass.short}::${name}() ${several.length ? `can be that of ${several.slice(0, 5).map((k) => k.short).join(", ")}${several.length > 5 ? ` and ${several.length - 5} more` : ""}` : "has no code in this project"}`, scope, node);
        if (several.length > KINDS) return OTHER;
        const values = given.map((a) => this.callable(a, scope) ?? this.eval(a, scope)), results: Value[] = [];
        for (const [k, found] of runs) { // like the branches of a condition: the tables of all of them
          if (!found) continue;
          const made = this.make(k.name, []), steps = this.inside(() => { results.push(made.is === "model" ? this.onModel({ ...made, bound: undefined }, name, node, scope) : this.follow(found, made, values, scope, node)); });
          if (steps.length) this.at({ kind: "if", text: `The ${klass.short} is a ${k.short}`, steps }, scope, node);
        }
        return results.length ? either(results) : OTHER;
      } else if (klass && klass.node.kind !== "enum" && !SAME.has(name)) {
        const queued = this.project.method(owner.klass, "handle") && /^(delete|release|fail)$/.test(name);
        if (this.whole(klass) && LISTS.has(name)) return this.on({ is: "array", keys: null, items: new Map(), each: owner }, name, node, scope); // several of them, such as one group out of groupBy()
        if (this.whole(klass)) this.unsure(`${klass.short}::${name}() does not exist in the project`, scope, node);
        else if (!queued && (this.outside(klass, name) || this.vendored(klass))) this.unsure(`${klass.short}::${name}() is code outside the project`, scope, node);
      }
      return SAME.has(name) || (this.quiet && this.project.is(owner.klass, "Mailable")) ? owner : OTHER; // $this->subject("...")
    }
    if (owner.is === "model") return this.onModel(owner, name, node, scope);
    if (owner.is === "models" || (owner.is === "row" && owner.many) || owner.is === "array") {
      const item = this.element(owner);
      if (item.is === "other" && item.unknown && (/^(load|loadMissing|loadCount|loadMorph|loadExists|loadSum|toQuery|fresh)$/.test(name) || (this.leads().has(name.toLowerCase()) && !this.macros.has(name) && !COUNTS.test(name) && !SAME.has(name) && !/^(map|each|flatMap|filter|get|first|last|where|find|pull|shift|pop)/.test(name)))) this.unsure(`${name}() may use a table, but it is not clear what ${source(node.what.what)} holds`, scope, node);
      const listed = (each: Value | undefined): Value => ({ is: "array", keys: null, items: new Map(), ...(each ? { each } : {}) });
      if (name === "pluck" && given[0] && (item.is === "model" || item.is === "row" || item.is === "array" || item.is === "either")) {
        const [column, key] = given.map((a) => this.words(a, scope));
        const labels: Ref[] = [];
        if (column.length && column.every((c) => /^[\w.*]+$/.test(c))) {
          const found = this.each(item, (one) => (one.is === "other" ? one : either(column.map((c) => { const at = this.path(one, c, scope, node); return at.is === "models" && c.includes("*") ? this.element(at) : at; }))));
          for (const k of key ?? []) if (/^[\w.]+$/.test(k)) this.each(item, (one) => { if (one.is === "other") return one; const at = this.path(one, k, scope, node); if (at.is === "field") labels.push(...at.refs); return at; });
          return labels.length ? { is: "array", keys: null, items: new Map(), each: found, labels } : listed(found);
        }
      }
      if ((name === "flatten" || name === "collapse") && owner.is === "array") {
        const flat = (value: Value, deep: number): Value => this.each(value, (one) => (deep && (one.is === "models" || one.is === "array" || (one.is === "row" && one.many)) ? flat(this.element(one), deep - 1) : one));
        return listed(flat(item, name === "flatten" ? 5 : 1));
      }
      if (/^(merge|concat|union|push|prepend|add|put|unshift|mergeRecursive|replace)$/.test(name) && given.length) {
        const values = given.map((a) => (this.callable(a, scope) ?? this.eval(a, scope))), whole = /^(merge|concat|union|mergeRecursive|replace)$/.test(name), more = whole ? values.map((v) => this.each(v, (one) => (one.is === "other" ? one : this.element(one)))) : [values.at(name === "prepend" ? 0 : -1)!];
        const known = more.filter((v) => v.is !== "other" || v.unknown);
        if (owner.is === "array" && !(owner.keys?.length && whole)) {
          if (known.length && !whole) owner.each = either([...(owner.each && !(owner.each.is === "other" && !owner.each.unknown) ? [owner.each] : []), ...known]); // the list itself grows
          if (!whole || !known.length) return owner;
          return { ...owner, each: either([...(owner.each && !(owner.each.is === "other" && !owner.each.unknown) ? [owner.each] : []), ...known]) };
        }
        if (owner.is !== "array") return known.length && !known.every((v) => v.is === "model" && item.is === "model" && v.model === item.model) ? listed(either([item, ...known])) : owner;
      }
      if (name === "crossJoin") return listed({ is: "array", keys: null, items: new Map(), list: [item, ...given.map((a) => this.element(this.eval(a, scope)))] });
      let labels = owner.is === "array" ? owner.labels : undefined;
      const got: Value[] = [];
      if (name === "countBy" && item.is !== "model" && item.is !== "row") labels = undefined;
      if (item.is === "model" || item.is === "row") { // $posts->sortBy("views"), ->where("status", 1), ->pluck("user.name")
        const by = NUMBER.has(name) || (name === "implode" && isString(given[0])) || /^(where\w*|firstWhere|sortBy|sortByDesc|groupBy|keyBy|unique|countBy|select|partition|every|sole|duplicates|median|mode)$/.test(name) || (/^(contains(Strict|OneItem)?|doesntContain(Strict)?|some)$/.test(name) && given.length > 1) ? isString(given[0]) || !NUMBER.has(name) ? given.slice(0, name === "pluck" ? 2 : 1).flatMap((a) => (this.callable(a, scope) ? [] : this.words(a, scope))) : [] : [];
        for (const one of by) if (/^[\w.*]+$/.test(one)) { const at = this.path(item, one, scope, node); got.push(at); if (/^(groupBy|countBy)$/.test(name) && at.is === "field") labels = [...(labels ?? []), ...at.refs]; }
      }
      if (name === "loadMorph" && owner.is === "models") {
        const [relation] = this.words(given[0], scope), found = owner.model.relations.get(relation ?? ""), kinds = given[1]?.kind === "array" ? given[1].items : [];
        for (const k of found?.keys ?? []) this.use(owner.model.table, "read", [k]);
        for (const one of kinds) {
          const target = this.classesOf(this.eval(one?.key ?? one?.value, scope)).map((c) => this.models.get(c)).find(Boolean);
          if (target) { this.data("read", target.table, `Load ${relation}`, [target.key], [], scope, node); if (one.key) this.eager(target, this.names(one.value, scope), new Loaded(), scope, node, this.shapes([one.value], scope)); }
        }
        if (!kinds.length) this.unsure(`The relation ${relation ?? ""} can lead to several tables`, scope, node);
        return owner;
      }
      const lists = owner.is === "models" ? this.listOf(owner.model) : null, own = lists ? this.project.method(lists, name) : null; // a collection of the project
      if (own) return this.inline(own, owner, node.arguments, scope, node);
      if (name === "mapInto") { const made = this.classesOf(this.eval(given[0], scope)).map((k) => (this.project.is(k, "JsonResource") ? this.resource(k, item, scope, node) : this.project.classes.has(k) ? this.make(k, [item]) : OTHER)); if (made.length) return { is: "array", keys: null, items: new Map(), each: either(made) }; }
      if (/^load(Count|Sum|Avg|Max|Min|Exists|Aggregate)$/.test(name) && owner.is === "models") { this.query(this.begin(owner.model), name.replace("load", "with"), node, scope); return owner; }
      if (name === "toQuery" && owner.is === "models") { const query = this.begin(owner.model); query.reads.add(owner.model.key); return query; }
      if ((name === "load" || name === "loadMissing") && owner.is === "models") { this.eager(owner.model, given.flatMap((a) => this.names(a, scope)), owner.loaded, scope, node, this.shapes(given, scope)); return owner; }
      if (name === "zip") return { is: "array", keys: null, items: new Map(), each: { is: "array", keys: null, items: new Map(), list: [item, ...given.map((a) => this.element(this.eval(a, scope)))] } };
      let mapped: Value = OTHER;
      const steps = this.inside(() => { for (const a of given) { const held = this.callable(a, scope) ?? this.eval(a, scope); if (["function", "method", "object"].includes(held.is)) mapped = this.invoke(held, name === "reduce" ? [given[1] ? this.eval(given[1], scope) : OTHER, item] : name === "pipe" || name === "tap" || name === "when" ? [owner] : [item], scope, node); } });
      if (steps.length) this.at({ kind: "loop", text: `for each of ${source(node.what.what)}`, steps }, scope, node);
      if (name === "reduce") return given[1] ? either([mapped, this.eval(given[1], scope)]) : mapped;
      if (/^mapTo(Groups|Dictionary)$/.test(name)) return listed(listed(this.element(mapped)));
      if (ONE.has(name) || ["last", "random", "pop", "shift"].includes(name)) return item;
      if ((name === "get" || name === "pull") && given.length) { // one row, by its key
        const held = owner.is === "array" && isString(given[0]) ? owner.items.get(given[0].value) : undefined;
        return held ?? (given[1] ? either([item, this.callable(given[1], scope) ?? this.eval(given[1], scope)]) : item);
      }
      if (name === "partition") return { is: "array", keys: null, items: new Map(), list: [owner, owner] }; // [$paid, $open] = ...
      if (/^(chunk|split|splitIn|sliding|chunkWhile|groupBy)$/.test(name) && (owner.is !== "array" || ((owner.each ?? owner.list?.[0])?.is === "object" && !owner.items.size))) return { is: "array", keys: null, items: new Map(), each: owner, labels }; // lists of lists
      if (name === "flatMap") mapped = this.each(mapped, (one) => (one.is === "models" || one.is === "array" || (one.is === "row" && one.many) ? this.element(one) : one)); // the lists become one list
      if (name === "map" || name === "transform" || name === "flatMap" || name === "mapWithKeys" || name === "mapInto" || name === "through") return { is: "array", keys: null, items: new Map(), each: mapped, labels: name === "map" || name === "transform" ? labels : undefined };
      if (/^(sum|avg|average|max|min|median|implode|join)$/.test(name)) { const from = merged([...got, mapped, ...(item.is === "field" ? [item] : [])]); if (from.is === "field") return from; } // $lines->sum("price")
      if (name === "countBy" && labels) return { is: "array", keys: null, items: new Map(), labels };
      return SAME.has(name) || /^(each|where.*|chunk|split|splitIn|partition|skip|slice|take|takeWhile|takeUntil|skipWhile|skipUntil|ensure|select|shuffle|nth|forPage|diff|intersect|duplicates|only|except|sliding|zip|pad|dedupe|getCollection|setCollection|items|withQueryString|onEachSide|fragment|withPath|setPath|appends|through|tap|pipe|when|unless|getIterator|lazy|remember|eager|values|collapse|flatten|sole|toBase|find|get|pull)$/.test(name) ? owner : item.is === "model" && !COUNTS.test(name) ? UNKNOWN : OTHER;
    }
    const before = this.steps.length;
    for (const a of given) if (this.callable(a, scope)) this.closure(a, scope, []); else {
      const held = this.eval(a, scope);
      this.handed(held, `${name}()`, scope, node);
      if (owner.is === "class") this.leaves(owner.klass, held, `${short(owner.klass)}->${name}()`, scope, node);
    }
    // save() or update() on something unknown may well change a table. Say so rather than stay silent.
    const root = node.what.what;
    if (name === "chain" || name === "withChain") { const jobs = this.eval(given[0], scope); if (jobs.is === "array") for (const one of jobs.list ?? []) this.job(one, scope, node); }
    if (this.steps.length === before && WRITES.has(name) && !["push", "create", "insert"].includes(name) && root.kind === "variable") {
      this.unsure(`$${root.name}->${name}() may change a table, but it is not clear what $${root.name} is`, scope, node);
      return OTHER;
    }
    if (name === "get" && /propertylookup$/.test(root.kind) && text(root.offset) === "attributes") return UNKNOWN; // middleware can put a model there
    if (owner.is === "field" || (owner.is === "text" && owner.refs)) return owner; // $post->created_at->format("Y")
    if (owner.is !== "other" || !owner.unknown) return OTHER;
    if (!this.suspicious(name)) return UNKNOWN;
    this.unsure(`${name}() may use a table, but it is not clear what ${source(root)} is`, scope, node);
    return OTHER;
  }

  /** app(Pipeline::class)->send($query)->through([A::class])->thenReturn() */
  private pipeline(self: Value & { is: "object" }, name: string, given: Node[], scope: Scope, node: Node): Value {
    const values = given.map((a) => this.callable(a, scope) ?? this.eval(a, scope));
    if (name === "send") self.props.set("passable", values[0] ?? OTHER);
    else if (name === "via") self.props.set("via", values[0] ?? OTHER);
    else if (name === "through" || name === "pipe") {
      const before = self.props.get("pipes"), next = values[0]?.is === "array" ? values[0].list ?? [] : values;
      self.props.set("pipes", { is: "array", keys: null, items: new Map(), list: [...(before?.is === "array" ? before.list ?? [] : []), ...next], open: values[0]?.is === "other" });
    } else if (name === "then" || name === "thenReturn") {
      const pipes = self.props.get("pipes"), [via] = texts(self.props.get("via") ?? NOTHING);
      let passed = self.props.get("passable") ?? OTHER;
      if (pipes?.is === "array" && pipes.open) this.unsure("The parts of the pipeline are chosen while running", scope, node);
      for (const pipe of pipes?.is === "array" ? pipes.list ?? [] : []) {
        const made = pipe.is === "class" || pipe.is === "text" ? this.resolved(pipe) : pipe, found = made.is === "object" ? this.project.method(made.klass, via ?? "handle") : null;
        const result = found ? this.follow(found, made, [passed, NEXT], scope, node) : this.invoke(made, [passed, NEXT], scope, node);
        if (result.is !== "other") passed = result;
      }
      return name === "then" ? this.invoke(values[0] ?? NOTHING, [passed], scope, node) : passed;
    }
    return self;
  }

  private declares(klass: Klass, method: string): boolean {
    return [klass, ...klass.interfaces.map((i) => this.project.classes.get(i)).filter((k) => k !== undefined), ...this.project.ancestry(klass.name)].some((k) => k.node.body.some((n: Node) => n.kind === "method" && text(n.name) === method));
  }

  private onModel(owner: Value & { is: "model" }, name: string, node: Node, scope: Scope, /** Not the method that the model has itself. */ above = false): Value {
    if (this.defining && /^(has(One|Many)(Through)?|belongsTo(Many)?|morph(One|Many|To|ToMany|edByMany))$/.test(name)) return this.defining;
    const { model } = owner, given = args(node), relation = model.relations.get(name);
    if (!relation && !UNTOUCHED.test(name)) owner.made = undefined;
    const named = snake(model.klass.short).replaceAll("_", " ");
    if (relation) {
      const target = this.led(relation);
      if (!target) { if (relation.kind === "morphTo") { this.use(model.table, "read", relation.keys); if (/^(associate|dissociate)$/.test(name)) for (const k of relation.keys) owner.pending.add(k); } this.unsure(`The relation ${name}() can lead to several tables`, scope, node); return OTHER; }
      const query = this.begin(target);
      const asked = this.conditions(model, relation, target);
      for (const c of asked?.reads ?? []) query.reads.add(c);
      for (const k of relation.kind === "belongsTo" ? [relation.other ?? target.key] : relation.pivot ? [target.key] : relation.keys) query.reads.add(k);
      if (relation.pivot) query.extra.set(relation.pivot, new Set(relation.keys));
      if (relation.through) query.extra.set(relation.through.table, new Set(relation.through.keys));
      for (const [table, columns] of asked?.extra ?? []) query.extra.set(table, new Set([...(query.extra.get(table) ?? []), ...columns]));
      for (const table of asked?.inner ?? []) query.inner.add(table);
      query.with.push(...(asked?.with ?? []));
      this.noted(query, node, scope);
      return Object.assign(query, { relation, pivotOf: model, of: owner });
    }
    const own = this.project.method(model.klass.name, name);
    if (!own) { // use Authorizable { can as canned; } with a trait of Laravel
      const renamed = this.project.ancestry(model.klass.name).flatMap((k) => k.node.body).filter((n: Node) => n.kind === "traituse").flatMap((n: Node) => n.adaptations ?? []).find((a: Node) => a.kind === "traitalias" && a.as && text(a.as) === name && text(a.method) !== name);
      if (renamed) return this.onModel(owner, text(renamed.method), node, scope, true);
    }
    if (own && !above && !this.scoped(model, name)) return this.inline(own, owner, node.arguments, scope, node);
    // Everything else that a query knows, a model hands on to a new query.
    const asks = !["update", "updateQuietly", "delete", "forceDelete", "increment", "decrement", "save", "saveQuietly", "saveOrFail", "push", "restore", "touch", "updateOrFail", "deleteOrFail", "append", "each", "value"].includes(name)
      && (READS.has(name) || WRITES.has(name) || RAW.has(name) || FILTERS.test(name) || ["query", "newQuery", "newModelQuery", "toBase", "with", "when", "unless", "select", "addSelect", "latest", "oldest", "withCount", "has", "doesntHave", "withTrashed", "onlyTrashed", "limit", "take", "skip", "withoutGlobalScopes", "withoutGlobalScope", "lockForUpdate"].includes(name)
        || /^(or)?[wW]here(Has|DoesntHave|Relation|BelongsTo|AttachedTo)$|[jJ]oin(Sub)?$/.test(name) || this.scoped(model, name));
    if (asks) return this.query(this.begin(model), name, node, scope);
    const values = given.map((a) => this.eval(a, scope));
    const keys = (value: Value | undefined): string[] | null => (value?.is === "array" ? value.keys : null);
    const pending = [...owner.pending];
    switch (name) {
      case "can": case "cannot": case "cant": this.authorize(given, scope, node); return OTHER;
      case "canAny": for (const one of given[0]?.kind === "array" ? given[0].items : []) this.authorize([one.value, given[1]], scope, node); return OTHER;
      case "loadCount": case "loadSum": case "loadAvg": case "loadMax": case "loadMin": case "loadExists": case "loadAggregate":
        this.query(this.begin(model), name.replace("load", "with"), node, scope);
        return owner;
      case "load": case "loadMissing":
        this.eager(model, given.flatMap((a) => this.names(a, scope)), owner.loaded, scope, node, this.shapes(given, scope));
        return owner;
      case "fill": case "forceFill": case "setAttribute":
        if (name === "setAttribute" && isString(given[0])) owner.pending.add(given[0].value); else for (const k of keys(values[0]) ?? []) owner.pending.add(k);
        return owner;
      case "save": case "saveQuietly": case "saveOrFail": case "push": {
        const fresh = owner.bound === "new";
        pending.push(...this.changed(model, pending, scope, node));
        for (const c of [...pending]) if (this.tables.get(model.table)?.columns.has(c) === false && this.settable(model, c)) pending.splice(pending.indexOf(c), 1); // it only sets others
        this.data(fresh ? "create" : "update", model.table, fresh ? `Add ${a(named)}` : `Save the ${named}`, fresh ? [] : [model.key], fresh ? [...pending, ...this.born(model)] : pending, scope, node);
        owner.pending.clear();
        if (name === "push" && owner.loaded.size) this.unsure("push() also saves the relations that are loaded, and what changed in them is not followed", scope, node);
        if (name !== "saveQuietly") this.observe(owner, fresh ? "create" : "update", scope, node);
        return owner;
      }
      case "update": case "updateQuietly": case "updateOrFail": {
        const raw = this.begin(model);
        raw.reads.clear();
        this.rawInside(given, scope, node, raw);
        this.settle(raw);
        this.write("update", model, `Change the ${named}`, [model.key, ...raw.reads], [...pending, ...(keys(values[0]) ?? [])], keys(values[0]) === null || (values[0]?.is === "array" && Boolean(values[0].open)), scope, node);
        if (name !== "updateQuietly") this.observe(owner, "update", scope, node);
        return owner;
      }
      case "increment": case "decrement": {
        const column = this.words(given[0], scope);
        this.chosen(model.table, given.slice(0, 1), scope, node);
        this.data("update", model.table, `${name === "increment" ? "Raise" : "Lower"} ${column[0] ?? "a number"} of the ${named}`, [model.key, ...column], [...column, ...(keys(values[2]) ?? [])], scope, node);
        this.observe(owner, "update", scope, node);
        return OTHER;
      }
      case "delete": case "deleteOrFail": case "forceDelete": case "deleteQuietly":
        if (model.softDeletes && name !== "forceDelete") this.data("delete", model.table, `Mark the ${named} as deleted`, [model.key], ["deleted_at"], scope, node);
        else { this.data("delete", model.table, `Delete the ${named}`, [model.key], [], scope, node); this.cascade(model.table, scope, node); }
        if (name !== "deleteQuietly") this.observe(owner, name === "forceDelete" ? "force" : "delete", scope, node);
        return OTHER;
      case "restore": this.data("update", model.table, `Restore the ${named}`, [model.key], ["deleted_at"], scope, node); this.observe(owner, "restore", scope, node); return owner;
      case "touch": this.data("update", model.table, `Set the time of the last change`, [model.key], ["updated_at"], scope, node); return owner;
      case "refresh": case "fresh":
        this.data("read", model.table, `Read the ${named} again`, [model.key], [], scope, node);
        if (given.length) this.eager(model, given.flatMap((a) => this.names(a, scope)), owner.loaded, scope, node, this.shapes(given, scope));
        return owner;
      case "unsetRelation": case "unsetRelations": case "setRelations": case "setHidden": case "setVisible": case "setAppends": case "mergeAppends": case "setConnection": case "syncOriginal": case "syncChanges":
      case "makeHiddenIf": case "makeVisibleIf": case "mergeCasts": case "mergeFillable": case "mergeGuarded": case "withoutRelation": case "discardChanges": case "withoutTouching": case "setTouchedRelations": case "setPerPage":
        return owner; // the row itself
      case "setRelation": { // it is in the answer from here on
        const [relation] = this.words(given[0], scope), held = values[1];
        if (relation && model.relations.has(relation) && (held?.is === "model" || held?.is === "models")) for (const [inner, one] of [[owner.loaded.add(relation, held.only), held] as const]) for (const [k, v] of one.loaded) inner.loaded.add(k, v.only);
        return owner;
      }
      case "getConnection": return { is: "connection", name: model.connection };
      case "hasVerifiedEmail": this.property(owner, "email_verified_at", scope, node); return OTHER;
      case "markEmailAsVerified": case "markEmailAsUnverified": this.write("update", model, `Save whether the address of the ${named} is confirmed`, [model.key], ["email_verified_at"], false, scope, node); this.observe(owner, "update", scope, node); return OTHER;
      case "resolveRouteBindingQuery": case "resolveRouteBinding": { // the key is null when the address names no column
        const query = values[0]?.is === "query" ? values[0] : this.begin(model), column = texts(values[name === "resolveRouteBinding" ? 1 : 2] ?? NOTHING);
        for (const c of column.length ? column : [this.routeKey(model)]) query.reads.add(c);
        if (name === "resolveRouteBindingQuery") return query;
        this.finishQuery(query, `Find ${a(named)} from the address`, node, scope);
        return one(model);
      }
      case "createToken": { // of Sanctum, unless the project also has the tables of Passport
        const table = "personal_access_tokens", known = this.tables.has("oauth_access_tokens") ? undefined : this.tables.get(table);
        if (known) this.data("create", table, "Create an API token", [], ["tokenable_type", "tokenable_id", "name", "token", "abilities", "expires_at"].filter((c) => known.columns.has(c)), scope, node);
        else this.at({ kind: "create", text: "Create an API token (table of Laravel Sanctum or Passport)" }, scope, node);
        return OTHER;
      }
      case "notify": this.mailStep(given[0], scope, node, false, owner); return OTHER;
      case "setTable": this.unsure("The table of a model is changed while running", scope, node); return owner;
      case "getTable": return { is: "text", value: model.table };
      case "qualifyColumn": return written([{ is: "text", value: `${model.table}.` }, values[0] ?? OTHER]);
      case "getKeyName": return { is: "text", value: model.key };
      case "getRouteKeyName": return { is: "text", value: this.routeKey(model) };
      case "getQualifiedKeyName": return { is: "text", value: `${model.table}.${model.key}` };
      case "getMorphClass": return { is: "text", value: snake(model.klass.short) }; // stands for the name, which often becomes part of an alias
      case "getRelationValue": return either(this.words(given[0], scope).map((k) => this.property(owner, k, scope, node)));
      case "trashed": if (model.softDeletes) this.use(model.table, "read", ["deleted_at"]); return OTHER;
      case "isDirty": case "isClean": case "wasChanged": { // they name columns, but give no value of them
        for (const column of given.flatMap((a) => this.words(a, scope))) if (this.tables.get(model.table)?.columns.has(column)) this.use(model.table, "read", [column]);
        return OTHER;
      }
      case "getAttribute": case "getAttributeValue": case "getOriginal": case "getRawOriginal": case "offsetGet": case "only": { const refs = given.flatMap((a) => this.words(a, scope)).map((k) => this.property(owner, k, scope, node)); return merged(refs); }
      case "newInstance": { const first = given[0] && this.eval(given[0], scope); return { ...one(model), pending: new Set(first?.is === "array" ? first.keys ?? [] : []), bound: "new" }; }
      case "replicate": return { ...owner, bound: "new", pending: new Set([...(this.tables.get(model.table)?.columns.keys() ?? [])].filter((c) => c !== model.key)) };
      default:
        if (SAME.has(name)) return owner;
        given.forEach((a) => { if (this.callable(a, scope)) this.closure(a, scope, [owner]); });
        if (/^(shouldCache|withoutObjectCaching)$/.test(name)) return owner; // of an accessor
        if (!HARMLESS.test(name) && !this.foreign(model.klass) && this.elsewhere(model.klass, name)) this.remark(`${model.klass.short} has no method ${name}(). Another class of the project has`, scope, node);
        else if (!HARMLESS.test(name) || (/^(get|set|is|was|has|merge|sync|unset|to|make|add|as|from)[A-Z]/.test(name) && !LARAVEL.test(name) && this.foreign(model.klass))) this.unsure(`${name}() of ${model.klass.short} has no code in this project, and may use a table`, scope, node);
        return OTHER;
    }
  }

  /** Columns that every new row of a model gets: those in $attributes, and a key that Laravel makes up itself. */
  private born(model: Model): string[] {
    const given = this.project.property(model.klass.name, "attributes"), first = given?.kind === "array" ? given.items.flatMap((i: Node) => (isString(i?.key) ? [i.key.value as string] : [])) : [];
    const made = this.project.ancestry(model.klass.name).some((k) => k.node.body.some((n: Node) => n.kind === "traituse" && n.traits.some((t: Node) => /^Has(Version4|Version7)?(Uuids|Ulids)$/.test(short(text(t))))));
    const own = made ? this.project.method(model.klass.name, "uniqueIds") : null, listed = own ? [...walk(own.node.body)].filter((n) => n.kind === "return" && n.expr?.kind === "array").flatMap((n) => strings(n.expr)) : [];
    return [...first, ...(made ? (listed.length ? listed : [model.key]) : [])].filter((c) => this.tables.get(model.table)?.columns.has(c) !== false);
  }

  private write(kind: "create" | "update", model: Model, message: string, reads: string[], columns: string[], open: boolean, scope: Scope, node: Node): void {
    // Mass assignment drops what is not fillable, so only those columns are really written.
    const fit = columns.filter((c) => (model.fillable.length ? model.fillable.includes(c) : !model.guarded?.includes(c))), real = (c: string) => this.tables.get(model.table)?.columns.has(c) !== false;
    const allowed = fit.filter(real);
    allowed.push(...this.changed(model, fit.filter((c) => real(c) || this.settable(model, c)), scope, node).filter((c) => real(c) && !allowed.includes(c)));
    this.data(kind, model.table, message, reads, kind === "create" ? [...allowed, ...this.born(model)] : allowed, scope, node);
    if (open) this.unsure(`${allowed.length ? "More columns" : "The columns"} are chosen while running${model.fillable.length ? `; at most ${model.fillable.join(", ")}` : ""}`, scope, node);
  }

  private names(node: Node, scope: Scope): string[] {
    if (isString(node)) return [node.value];
    if (node?.kind === "array") return node.items.flatMap((i: Node) => (isString(i?.key) ? [i.key.value] : i?.value ? this.names(i.value.kind === "variadic" ? i.value.what : i.value, scope) : []));
    if (!node || this.callable(node, scope)) return [];
    let held: Value = OTHER;
    this.inside(() => { held = this.eval(node, scope); }); // what it does itself is noted where it is read as a value
    const found = (value: Value): string[] => {
      if (value.is === "either") return value.options.flatMap(found);
      if (value.is === "array") { if (value.open || (value.each && !value.list?.length && !value.keys?.length)) open = true; return [...(value.keys ?? []), ...(value.list ?? []).flatMap(found)]; }
      if (value.is !== "text" && !(value.is === "other" && value.nothing) || (value.is === "text" && value.value.includes(HOLE))) open = true;
      return value.is === "text" && !value.value.includes(HOLE) ? [value.value] : [];
    };
    let open = false;
    const names = found(held);
    if (open) this.unsure(`${names.length ? "More relations" : "The relations"} are chosen while running, in ${source(node)}`, scope, node);
    return names;
  }

  private shapes(given: Node[], scope: Scope): Query["shaped"] {
    const result: Query["shaped"] = new Map();
    for (const item of given.flatMap((a) => (a?.kind === "array" ? a.items : []))) if (isString(item?.key) && ["closure", "arrowfunc"].includes(item.value.kind)) result.set(item.key.value, { is: "function", node: item.value, scope });
    if (isString(given[0]) && ["closure", "arrowfunc"].includes(given[1]?.kind)) result.set(given[0].value, { is: "function", node: given[1], scope });
    for (const a of given) if (a?.kind === "variable") { const held = this.eval(a, scope); if (held.is === "array") for (const [k, v] of held.items) if (v.is === "function") result.set(k, v); }
    return result;
  }

  /** The names in an argument: texts, lists of texts, and constants with a text. */
  private words(node: Node, scope: Scope): string[] {
    if (node?.kind === "array") return node.items.flatMap((i: Node) => (i?.value && !isString(i.key) ? this.words(i.value, scope) : []));
    if (!node || ["closure", "arrowfunc", "number", "boolean"].includes(node.kind)) return [];
    if (node.kind === "call") { let made: Value = OTHER; this.inside(() => { made = this.eval(node, scope); }); return texts(made).filter((t) => /^[\w.]+$/.test(t)); } // orderBy($this->column()), whose own steps are noted where it is read as a value
    const value = this.eval(node, scope);
    return value.is === "array" ? (value.list ?? []).flatMap((v) => texts(v)) : texts(value);
  }

  /** Whether an argument with the name of a column can hold one that is only known while running. */
  private open(node: Node, scope: Scope): boolean {
    if (!node || node.kind === "variadic" || this.isRaw(node) || ["closure", "arrowfunc", "number", "boolean", "string", "nowdoc", "nullkeyword"].includes(node.kind)) return node?.kind === "variadic" && this.open(node.what, scope);
    if (node.kind === "array") return node.items.some((i: Node) => i?.value && !isString(i.key) && this.open(i.value, scope));
    let held: Value = OTHER;
    this.inside(() => { held = this.callable(node, scope) ?? this.eval(node, scope); }); // its own steps are noted where it is read as a value
    const unknown = (v: Value): boolean => v.is === "either" ? v.options.some(unknown) : v.is === "text" ? v.value.includes(HOLE) && !v.value.endsWith(".*") : v.is === "other" ? !v.nothing && !v.unlikely : v.is === "array" ? (v.list?.some(unknown) ?? false) || (v.keys === null && !v.list?.length && !v.items.size && v.open !== false && (!v.each || unknown(v.each))) : v.is === "field";
    return unknown(held);
  }

  /** More than zero inside a loop over a list that is empty here, such as the usual value of a parameter. */
  private idle = 0;
  /** orderBy($request->sort): the column is not known, and that is said instead of leaving it out in silence. */
  private chosen(table: string | null, given: Node[], scope: Scope, node: Node): void {
    if (/^((or)?[wW]hereKey(Not)?|ignore\w*|except)$/.test(text(node.what?.offset))) return; // whereKey($user->id) takes a value
    for (const one of this.idle ? [] : given) if (this.open(one, scope)) this.unsure(`A column of ${table ?? "a table"} is chosen while running: ${source(one)}`, scope, node);
  }

  private scopeNames = new Map<string, string>();
  private scoped(model: Model, name: string): { owner: Klass; node: Node } | null {
    let scope = this.scopeNames.get(name);
    if (!scope) this.scopeNames.set(name, scope = `scope${studly(name)}`);
    const found = this.project.method(model.klass.name, scope);
    if (found) return found;
    const own = this.project.method(model.klass.name, name); // #[Scope]
    return own?.node.attrGroups?.some((g: Node) => g.attrs.some((a: Node) => a.name.split("\\").at(-1) === "Scope")) ? own : null;
  }

  /** with(['items.product:id,name']) reads one table for each part. */
  private eager(model: Model, names: string[], loaded: Loaded, scope: Scope, node: Node, shaped: Query["shaped"] = new Map()): void {
    const done = new Set<string>();
    for (const path of names) {
      let owner: Model | undefined = model, prefix = "", place = loaded;
      const [route, columns] = path.split(":");
      const parts = route.split(".");
      for (const [i, part] of parts.entries()) {
        const relation: Relation | undefined = owner?.relations.get(part.split(" ")[0]);
        if (!owner || !relation) { this.unsure(`${path} is not a relation of ${owner?.klass.short ?? "the model"}`, scope, node); break; }
        const target = this.led(relation);
        if (!target) { this.unsure(`The relation ${part} can lead to several tables`, scope, node); break; }
        prefix += `${part}.`;
        const shape = i === parts.length - 1 ? shaped.get(path) : undefined, inner = this.begin(target);
        if (shape && relation.pivot) Object.assign(inner, { relation, pivotOf: owner }); // the function can ask for columns of the table in between
        if (shape && !done.has(prefix)) this.call1(shape, [inner]);
        this.settle(inner); // also what the model itself asks for in its scopes
        const last = i === parts.length - 1 && columns ? columns.split(",") : inner.only ?? null;
        if (!done.has(prefix)) {
          this.relationRead(owner, relation, target, `Load ${prefix.slice(0, -1)} with it`, scope, node, [...(i === parts.length - 1 && columns ? columns.split(",") : []), ...inner.reads]);
          this.complete(inner, null);
          for (const [table, more] of inner.extra) this.data("read", table, `Joined to ${target.table}`, more, [], scope, node);
        }
        done.add(prefix);
        const entry = place.add(part, last, relation);
        if (inner.with.length) this.eager(target, inner.with, entry.loaded, scope, node, inner.shaped);
        place = entry.loaded;
        owner = target;
      }
    }
  }

  // -- queries ---------------------------------------------------------------
  /** join("pets", "pets.id", "=", "visits.pet_id") and on("pets.id", "visits.pet_id"). */
  private together(query: Query, given: Node[], scope: Scope): void {
    if (given.length < 2 || this.callable(given[0], scope)) return;
    const [left] = this.words(given[0], scope), how = given.length > 2 ? this.words(given[1], scope)[0] : "=", [right] = this.words(given[given.length > 2 ? 2 : 1], scope);
    if (left && right && how === "=" && left.includes(".") && right.includes(".")) (query.later ??= []).push({ part: "join", text: left, to: right });
  }
  private column(query: Query, written: string): void { (query.later ??= []).push({ part: "column", text: written }); }

  private settle(query: Query): void {
    const later = query.later ?? [], named = (query.named ??= new Map());
    query.later = [];
    query.start = undefined;
    if (!query.table) return;
    const short = new Map([...(query.names ?? [])].map(([k, v]) => [v, k]));
    const from = [query.table, ...[...query.extra.keys()].filter((t) => !query.inner.has(t))].map((t) => `[${t}] ${short.has(t) ? `[${short.get(t)}]` : ""}`).join(", ");
    const other: string[] = [];
    const behind = (written: string): Ref | null => { // "done.vet_id", where "done" is a query
      const cut = written.lastIndexOf("."), refs = query.results?.get(written.slice(0, cut))?.get(written.slice(cut + 1)) ?? (query.names?.get(written.slice(0, cut)) === query.table ? query.base?.get(written.slice(cut + 1)) : undefined);
      return refs ? (refs.length === 1 ? refs[0] : null) : this.place(query, written);
    };
    for (const one of later) {
      const { part, text: sql } = one;
      if (part === "join") {
        const x = behind(sql), y = behind(one.to);
        if (x && y) (query.joins ??= []).push([x, y]);
        continue;
      }
      if (part === "column") { other.push(sql); continue; }
      if (part === "select") {
        const [column, as] = sql.split(/\s+as\s+/i), ref = this.place(query, column), cut = column.lastIndexOf("."), before = cut > 0 ? query.names?.get(column.slice(0, cut)) : query.table;
        if (query.base) {
          if (!query.chosen) { named.clear(); query.chosen = true; }
          const held = before === query.table ? query.base.get(column.slice(cut + 1).trim()) : undefined;
          if (held) { named.set((as ?? column.slice(cut + 1)).trim(), held); continue; }
        }
        this.note(query, column);
        if (ref) named.set((as ?? ref.column).trim(), [ref]);
        continue;
      }
      const found = readSql(part === "raw" ? `SELECT 1 FROM ${from} WHERE ${sql}` : `SELECT ${sql} FROM ${from}`);
      if (part === "rawSelect") for (const [name, refs] of found.fields) if (!name.startsWith("*")) named.set(name, refs);
      for (const t of found.tables) {
        const table: string = t.name === query.table || query.extra.has(t.name) ? t.name : this.tables.known(t.name, query.connection, t.place).name;
        if (table !== query.table && !query.extra.has(table)) { query.extra.set(table, new Set()); query.inner.add(table); } // SQL with a query of its own
        for (const c of t.reads) if (table !== query.table) query.extra.get(table)!.add(c); else if (!named.has(c) || named.get(c)!.some((x: Ref) => x.column === c)) query.reads.add(c);
      }
      // With several tables, a column without a table is known only from the migrations.
      const known = this.tables.get(query.table);
      if (query.extra.size > query.inner.size && known && !known.inferred) for (const [word] of sql.replace(/'[^']*'|\w+\.\w+|\bas\s+\w+/gi, "").matchAll(/[a-z_]\w*(?!\s*[(\w])/gi)) if (known.columns.has(word)) query.reads.add(word);
    }
    for (const column of other) {
      const own = named.get(column.trim()) ?? query.base?.get(column.trim().split(".").at(-1)!); // the name of a result, such as in orderBy('total')
      if (own) { for (const ref of own) this.note(query, `${ref.table}.${ref.column}`); continue; }
      this.note(query, column);
    }
  }

  private place(query: Query, written: string): Ref | null {
    const clean = written.trim().replace(/->.*$/, ""), cut = clean.lastIndexOf("."), column = clean.slice(cut + 1);
    if (!/[\p{L}_]/u.test(column) || /[()'"*]/.test(clean)) return null;
    const table = cut > 0 ? this.owner(query, clean.slice(0, cut)) : query.table!;
    return table === query.table || query.extra.has(table) || this.tables.has(table) ? { table, column } : null;
  }

  /** The table that stands before the dot of a column: a short name, a table, or "schema.table". */
  private owner(query: Query, written: string): string {
    const known = query.names?.get(written);
    if (known) return known;
    if (written === query.table || query.extra.has(written)) return written;
    const name = last(written);
    return query.names?.get(name) ?? (query.table === name || query.extra.has(name) || !this.tables.has(name) ? name : this.tables.key(name, query.connection));
  }

  /** "schema.table as t" becomes the table, and the query remembers its other names. */
  private table(query: Query, written: string): string {
    const [full, short] = written.split(/\s+as\s+/i), name = last(full), { name: key } = this.tables.known(name, query.connection, full.replace(/\s+with\s*\(.*$/i, "").replace(/[[\]"`]/g, "").split(".").slice(0, -1).join("."));
    query.names ??= new Map();
    if (short) query.names.set(short.trim(), key);
    if (key !== name) query.names.set(name, key);
    return key;
  }

  /** A query inside another one: its tables belong to the outer one as well. */
  /** What stands behind FROM or JOIN as SQL: "posts p" as a name, and "(select ...) t" or "posts p, users u" as a query of its own. */
  private rawTable(text: string, connection: string): string | Query | null {
    const plain = /^\s*([\w.$[\]"`]+)(?:\s+(?:as\s+)?(?!(?:use|force|ignore|with)\b)([\w"`]+))?(?:\s+(?:(?:use|force|ignore)\s+(?:index|key)|with\s*\().*)?\s*$/i.exec(text);
    if (plain) return plain[2] ? `${plain[1]} as ${plain[2].replace(/["`]/g, "")}` : plain[1];
    const found = readSql(`select * from ${text}`), names = new Map(found.tables.map((t) => [t.id, this.tables.known(t.name, connection, t.place).name]));
    if (!found.tables.length || found.missing) return null;
    const [first, ...rest] = found.tables, result = fresh(names.get(first.id)!, null, connection);
    for (const c of first.reads) result.reads.add(c);
    for (const t of rest) result.extra.set(names.get(t.id)!, new Set(t.reads));
    result.named = new Map([...found.fields].map(([k, refs]) => [k, refs.map((ref) => ({ table: names.get(ref.table) ?? ref.table, column: ref.column }))]));
    return result;
  }
  /** FROM or JOIN with a table that is written as SQL. */
  private rawSource(query: Query, sql: Node, scope: Scope, node: Node): void {
    const parts = (text: string): string[] => (text.includes("(") ? [text] : text.split(",")); // FROM posts p, users u
    for (const text of texts(this.eval(sql, scope), true).flatMap(parts)) {
      const made = this.rawTable(text, query.connection), label = /\)\s*(?:as\s+)?["`[]?(\w+)["`\]]?\s*$/i.exec(text)?.[1];
      if (made === null) { this.unsure("The table in this SQL is chosen while running", scope, node); continue; }
      if (typeof made === "string") { const table = this.table(query, made); if (!query.table) query.table = table; else if (table !== query.table) { if (!query.extra.has(table)) query.extra.set(table, new Set()); query.inner.delete(table); } continue; }
      if (query.table) { this.absorb(query, made, scope, node); if (label) (query.results ??= new Map()).set(label, new Map(made.named)); continue; }
      Object.assign(query, { table: made.table, names: new Map([...(query.names ?? []), ...(label ? [[label, made.table!] as const] : [])]), named: new Map(made.named) });
      for (const c of made.reads) query.reads.add(c);
      for (const [k, v] of made.extra) query.extra.set(k, v);
    }
    if (!texts(this.eval(sql, scope), true).length) this.unsure("The name of the table is chosen while running", scope, node);
  }

  private absorb(query: Query, held: Value, scope: Scope, node: Node): Query[] {
    if (held.is === "either") return held.options.flatMap((o) => this.absorb(query, o, scope, node));
    let inner: Query;
    if (held.is === "function" || held.is === "method") {
      inner = fresh(null, null, query.connection);
      inner.names = new Map(query.names);
      if (query.table) inner.names.set(query.table, query.table);
      const made = this.invoke(held, [inner], scope, node);
      if (!inner.table && made.is === "query") inner = made;
    } else if (held.is === "query") inner = held; else return [];
    this.settle(inner);
    if (!inner.table) { if (inner.reads.size || inner.extra.size) this.unsure("The table of a query inside this one is chosen while running", scope, node); return []; }
    for (const [table, columns] of [[inner.table, inner.reads] as const, ...inner.extra]) {
      if (table === query.table) { for (const c of columns) query.reads.add(c); continue; }
      if (!query.extra.has(table)) { query.extra.set(table, new Set()); query.inner.add(table); }
      for (const c of columns) query.extra.get(table)!.add(c);
    }
    if (inner.joins) query.joins = [...(query.joins ?? []), ...inner.joins];
    return [inner];
  }

  private note(query: Query, written: string): void {
    const clean = written.split(/\s+as\s+/i)[0].trim().replace(/->.*$/, "");
    if (!/[\p{L}_]/u.test(clean) || /[()'"]/.test(clean)) return;
    const cut = clean.lastIndexOf("."), [table, name] = cut > 0 ? [this.owner(query, clean.slice(0, cut)), clean.slice(cut + 1)] : [null, clean];
    if (name === "*") return;
    if (!table || table === query.table) { query.reads.add(name); return; }
    if (!query.extra.has(table) && !this.tables.has(table)) return; // the name of a subquery
    const target = query.extra.get(table) ?? new Set();
    target.add(name);
    query.extra.set(table, target);
  }

  private query(query: Query, name: string, node: Node, scope: Scope): Value {
    const given = args(node), { model } = query;
    this.noted(query, node, scope);
    if (query.rule) {
      if (name === "ignore" || name === "ignoreModel") { given.slice(0, 1).forEach((a) => this.eval(a, scope)); if (isString(given[1])) query.reads.add(given[1].value); return query; }
      if (name === "using") { this.closure(given[0], scope, [query]); return query; }
      if (name === "withoutTrashed" || name === "onlyTrashed") { query.reads.add(isString(given[0]) ? given[0].value : "deleted_at"); return query; }
    }
    const scoped = model && this.scoped(model, name);
    if (scoped) { // a scope can also end the query: return $query->paginate($limit)
      const made = this.run(scoped, one(model), [query, ...given.map((a) => this.eval(a, scope))]), ends = (made.is === "either" ? made.options : [made]).filter((o) => o.is !== "other");
      return ends.length ? either(ends) : query;
    }
    if (name === "scopes" && model) { // scopes("visible"), scopes(["visible", "by" => [$user]])
      const held = this.eval(given[0], scope), wanted: [string, Value[]][] = held.is === "array" ? [...(held.list ?? []).flatMap((v) => texts(v)).map((n): [string, Value[]] => [n, []]), ...[...held.items].map(([k, v]): [string, Value[]] => [k, v.is === "array" ? v.list ?? [] : [v]])] : texts(held).map((n) => [n, []]);
      if (!wanted.length || (held.is === "array" && held.open)) this.unsure("The scopes of a query are chosen while running", scope, node);
      for (const [one1, values] of wanted) { const found = this.scoped(model, one1); if (found) this.run(found, one(model), [query, ...values]); else this.unsure(`${one1} is not a scope of ${model.klass.short}`, scope, node); }
      return query;
    }
    if (name === "withPivot" && query.relation?.pivot) return query; // these count when $tag->pivot is used
    if (query.relation?.pivot && /^((or)?wherePivot(In|NotIn|Between|NotBetween|Null|NotNull)?|orderByPivot(Desc)?|withPivotValue)$/.test(name)) {
      const pivot = query.extra.get(query.relation.pivot) ?? new Set<string>();
      query.extra.set(query.relation.pivot, pivot);
      for (const c of this.words(given[0], scope)) pivot.add(c.split(".").at(-1)!);
      given.slice(1).forEach((a) => this.eval(a, scope));
      return query;
    }
    if (model && /^(or)?[wW]here(Has|DoesntHave)Morph$/.test(name)) {
      const relation = model.relations.get(this.words(given[0], scope)[0] ?? ""), kinds = this.eval(given[1], scope), list = kinds.is === "array" ? kinds.list ?? [] : [kinds];
      const targets = list.map((k) => (k.is === "class" ? this.models.get(k.klass) : undefined));
      for (const k of relation?.keys ?? []) query.reads.add(k);
      if (!relation || !targets.length || targets.includes(undefined) || (kinds.is === "array" && kinds.open)) this.unsure(`${source(given[0])} can lead to several tables`, scope, node);
      for (const target of targets) {
        if (!target) continue;
        const inner = this.begin(target);
        inner.reads.add(target.key);
        const work = given.find((a, i) => i > 1 && this.callable(a, scope));
        if (work) this.closure(work, scope, [inner, { is: "text", value: target.klass.name }]);
        this.absorb(query, inner, scope, node);
      }
      return query;
    }
    if (/^withoutGlobalScopes?$/.test(name) && model && query.start !== undefined && !query.relation) {
      const listed = given[0]?.kind === "array" ? given[0].items.map((i: Node) => i?.value) : given.slice(0, 1), names = listed.map((n: Node) => this.project.literal(scope.file, n)).filter((n: string | null) => n !== null);
      if (given.length ? names.length === listed.length : name === "withoutGlobalScopes") {
        const all = this.begin(model), bare = this.begin(model, given.length ? names : "all");
        for (const c of all.reads) if (!bare.reads.has(c)) query.reads.delete(c);
        if (query.extra.size === all.extra.size) for (const [t] of all.extra) if (!bare.extra.has(t)) query.extra.delete(t); // it may be asked for again, after a join
        query.later = [...(bare.later ?? []), ...(query.later ?? []).slice(query.start)];
        query.start = bare.start;
      }
      return query;
    }
    if (PLAIN.has(name)) { given.forEach((a) => { if (!this.callable(a, scope)) this.eval(a, scope); }); return query; }
    if (name === "on" && model && !query.later?.length && !query.extra.size) { // Post::on("archive")
      const [connection] = this.words(given[0], scope);
      if (connection === undefined) { this.unsure("The connection is chosen while running", scope, node); return query; }
      query.connection = connection;
      const { path } = this.tables.at(query.table!);
      query.table = this.tables.known(last(query.table!.split(":").at(-1)!), connection, path).name;
      return query;
    }
    if (name === "associate" || name === "dissociate") { given.forEach((a) => this.eval(a, scope)); for (const k of query.relation?.keys ?? []) query.of?.pending.add(k); return query.of ?? OTHER; }
    if (name === "tap" || name === "pipe") { const result = this.closure(given[0], scope, [query]); return name === "pipe" && result.is !== "other" ? result : query; }
    if (name === "withTrashed") { query.reads.delete("deleted_at"); return query; }
    if (name === "lockForUpdate") { query.notes.push("and lock the rows"); return query; }
    if (name === "latest" || name === "oldest") { if (given[0]) { this.words(given[0], scope).forEach((c) => this.column(query, c)); this.chosen(query.table, [given[0]], scope, node); } else query.reads.add("created_at"); return query; }
    if (name === "select" || name === "addSelect") {
      const names = given.flatMap((a) => this.words(a, scope));
      this.chosen(query.table, given, scope, node);
      for (const a of given) { // select(["newest" => Post::select(...)])
        for (const { key, value } of a?.kind === "array" ? a.items.filter(Boolean) : []) if (isString(key)) {
          const held = this.callable(value, scope) ?? this.eval(value, scope);
          this.absorb(query, held, scope, node);
          (query.named ??= new Map()).set(key.value, this.fieldOf(held));
          query.only ??= name === "select" ? [] : undefined;
          if (!query.only) query.whole = true;
        }
        if (a?.kind === "variable" && this.eval(a, scope).is === "other") this.unsure(`The columns in ${source(a)} are chosen while running`, scope, node);
      }
      names.forEach((c) => (query.later ??= []).push({ part: "select", text: c }));
      if (names.length && !names.some((c) => c.endsWith("*"))) query.only = [...(query.only ?? []), ...names.map((c) => c.split(/\s+as\s+/i)[0].trim()).filter((c) => !c.includes(".") || !query.table || this.owner(query, c.slice(0, c.lastIndexOf("."))) === query.table).map((c) => c.split(".").at(-1)!)];
      if (name === "select") query.whole = false;
      this.rawInside(given, scope, node, query, true);
      return query;
    }
    if (name === "whereKey") { query.reads.add(model?.key ?? "id"); return query; }
    if (name === "with" || name === "withOnly") { query.with.push(...given.flatMap((a) => this.names(a, scope))); for (const [k, v] of this.shapes(given, scope)) query.shaped.set(k, v); return query; }
    if (["withCount", "withSum", "withExists", "withAvg", "withMax", "withMin", "withAggregate"].includes(name)) {
      const shapes = this.shapes(given, scope);
      for (const n of (name === "withCount" ? given : given.slice(0, 1)).flatMap((a) => this.names(a, scope))) {
        const r = model?.relations.get(n.split(" ")[0]), t = r && this.led(r), shape = shapes.get(n);
        if (!r || !t) { this.unsure(`${n} is not a relation that can be followed`, scope, node); continue; }
        const inner = this.begin(t);
        if (shape) this.call1(shape, [inner]);
        this.settle(inner);
        this.relationRead(model!, r, t, `Count ${n}`, scope, node, [...inner.reads, ...(isString(given[1]) ? [given[1].value] : [])]);
        this.complete(inner, null);
        this.more(inner, scope, node);
        if (isString(given[1]) && given[1].value !== "*") { // the sum itself is in each row
          const column = given[1].value, as = n.split(/\s+as\s+/i)[1] ?? snake(`${n.split(" ")[0]} ${name === "withAggregate" ? text(given[2]?.value) : name.slice(4).toLowerCase()} ${column}`);
          (query.named ??= new Map()).set(as.trim(), [{ table: t.table, column: column.split(".").at(-1)! }]);
        }
      }
      if (!query.only) query.whole = true;
      return query;
    }
    if (/^(or)?[wW]here(Has|DoesntHave)$|^(or)?([hH]as|[dD]oesntHave)$|^(or)?[wW]hereRelation$|^withWhereHas$/.test(name)) {
      for (const route of this.names(given[0], scope)) {
        let owner = model ?? undefined;
        const parts = route.split(".");
        for (const [at, part] of parts.entries()) {
          const relation = owner?.relations.get(part), target = relation && this.led(relation);
          if (!owner || !relation || !target) { this.unsure(`${part} is not a relation that can be followed`, scope, node); break; }
          const inner = this.begin(target), end = at === parts.length - 1;
          if (end && this.callable(given.at(-1), scope)) this.closure(given.at(-1), scope, [inner]);
          else if (end && /Relation$/.test(name)) { this.words(given[1], scope).forEach((c) => this.column(inner, c)); given.slice(2).forEach((a) => this.eval(a, scope)); }
          this.settle(inner);
          this.relationRead(owner, relation, target, `Only those with matching ${part}`, scope, node, [...inner.reads]);
          this.complete(inner, null);
          this.more(inner, scope, node);
          owner = target;
        }
      }
      if (name === "withWhereHas") { query.with.push(...this.names(given[0], scope)); for (const [k, v] of this.shapes(given, scope)) query.shaped.set(k, v); }
      return query;
    }
    if (/^(or)?[wW]here(Not)?MorphedTo$/.test(name)) {
      const [relation] = this.words(given[0], scope), found = relation && model?.relations.get(relation);
      this.eval(given[1], scope);
      if (found) found.keys.forEach((k) => query.reads.add(k)); else this.unsure(`${source(given[0])} is a relation that is not known`, scope, node);
      return query;
    }
    if (model && /^(make|makeMany|newModelInstance)$/.test(name)) { // not saved yet
      const held = given[0] ? this.eval(given[0], scope) : null, keys = held?.is !== "array" ? null : name === "makeMany" ? beneath(held) : held.keys;
      if (held && (!keys || (held.is === "array" && held.open))) this.unsure("The columns are chosen while running", scope, node);
      const made: Value = { ...one(model), loaded: new Loaded(query.relation), bound: "new", pending: new Set([...(keys ?? []), ...ownKeys(query.relation)]) };
      return name === "makeMany" ? { is: "array", keys: null, items: new Map(), each: made } : made;
    }
    if (/^(latest|oldest)?ofMany$/i.test(name)) {
      const by = given[0]?.kind === "array" ? given[0].items.map((i: Node) => i?.key ?? i?.value) : given.slice(0, 1), names = by.flatMap((n: Node) => this.words(n, scope));
      for (const c of new Set([...names, model?.key ?? "id"])) this.column(query, c); // of equal ones, the one with the highest key
      const only = given.find((a) => this.callable(a, scope));
      if (only) this.closure(only, scope, [query]);
      return query;
    }
    if (name === "withSavepointIfNeeded") return this.callable(given[0], scope) ? this.closure(given[0], scope, []) : OTHER;
    if (/^(or)?[wW]hereAttachedTo$/.test(name)) {
      const held = this.eval(given[0], scope), item = held.is === "models" ? this.element(held) : held, target = item.is === "model" ? item.model : null;
      const [named] = given[1] ? this.words(given[1], scope) : target ? [camel(plural(snake(target.klass.short)))] : [], relation = model?.relations.get(named ?? "");
      if (!relation || !target) this.unsure(`${named ?? source(given[0])} is not a relation that can be followed`, scope, node);
      else this.relationRead(model!, relation, target, `Only those with matching ${named}`, scope, node);
      return query;
    }
    if ((name === "is" || name === "isNot") && query.relation && query.pivotOf) { // $post->user()->is($user) compares keys
      given.forEach((a) => this.eval(a, scope));
      this.use(query.relation.kind === "belongsTo" ? query.pivotOf.table : query.table!, "read", query.relation.keys);
      return OTHER;
    }
    if (/^(or)?[wW]hereBelongsTo$/.test(name)) {
      const held = this.eval(given[0], scope), target = held.is === "model" || held.is === "models" ? held.model : null;
      const found = [...(model?.relations.values() ?? [])].find((x) => x.kind === "belongsTo" && (isString(given[1]) ? x.name === given[1].value : x.model === target?.klass.name));
      if (found) found.keys.forEach((k) => query.reads.add(k)); else this.unsure(`${source(given[0])} belongs to a relation that is not known`, scope, node);
      return query;
    }
    if (/^(left|right|cross)?[jJ]oin$/.test(name)) {
      const names = this.isRaw(given[0]) ? [] : this.words(given[0], scope);
      if (this.isRaw(given[0])) this.rawSource(query, given[0], scope, node);
      for (const written of names) { const table = this.table(query, written); if (!query.extra.has(table)) query.extra.set(table, new Set()); query.inner.delete(table); }
      if (!names.length && !this.isRaw(given[0])) this.unsure("A join uses a table that is not written out", scope, node);
      for (const a of given.slice(1)) if (this.callable(a, scope)) this.closure(a, scope, [query]); else this.words(a, scope).filter((c) => /\w/.test(c) && !/^(inner|left|right|cross)$/.test(c)).forEach((c) => this.column(query, c));
      this.together(query, given.slice(1), scope);
      return query;
    }
    if (name === "fromRaw" || (name === "from" && this.isRaw(given[0]))) { query.table = null; this.rawSource(query, given[0], scope, node); return query; }
    if (/^(left|right|cross)?[jJ]oin(Sub|Lateral)$|^leftJoinLateral$/.test(name) || name === "fromSub" || (name === "from" && !this.words(given[0], scope).length)) {
      const held = this.callable(given[0], scope) ?? this.eval(given[0], scope), [label] = given[1] ? this.words(given[1], scope) : [], from = /^from/.test(name);
      for (const one of held.is === "either" ? held.options : [held]) {
        if (from && !query.table) { // FROM (SELECT ...): this query reads what that one reads
          let sub: Value = one;
          if (one.is === "function" || one.is === "method") { sub = fresh(null, null, query.connection); const made = this.invoke(one, [sub], scope, node); if (made.is === "query" && made.table) sub = made; }
          if (sub.is === "query" && sub.table) {
            this.settle(sub);
            Object.assign(query, { table: sub.table, connection: sub.connection, names: new Map([...(sub.names ?? []), ...(query.names ?? []), ...(label ? [[label, sub.table] as const] : [])]), named: new Map(sub.named), base: new Map(sub.named), inner: new Set([...query.inner, ...sub.inner]) });
            for (const c of sub.reads) query.reads.add(c);
            if (sub.joins) query.joins = [...(query.joins ?? []), ...sub.joins];
            for (const [k, v] of sub.extra) query.extra.set(k, new Set([...(query.extra.get(k) ?? []), ...v]));
            continue;
          }
        }
        if (!["query", "function", "method"].includes(one.is)) { this.unsure("A query inside this one is put together while running", scope, node); continue; }
        const sub = fresh(null, null, query.connection), made: Value = one.is === "query" ? one : this.invoke(one, [sub], scope, node), found = made.is === "query" && made.table ? made : sub;
        this.absorb(query, found, scope, node);
        if (label && found.table) (query.results ??= new Map()).set(label, new Map(found.named));
      }
      for (const a of given.slice(2)) if (this.callable(a, scope)) this.closure(a, scope, [query]); else this.words(a, scope).filter((c) => /\w/.test(c)).forEach((c) => this.column(query, c));
      if (/^\w*join/i.test(name)) this.together(query, given.slice(2), scope);
      return query;
    }
    if (name === "union" || name === "unionAll") { (query.under ??= []).push(...this.absorb(query, this.callable(given[0], scope) ?? this.eval(given[0], scope), scope, node)); return query; }
    if (name === "getConnection") return { is: "connection", name: query.connection };
    if (name === "getGrammar") return OTHER;
    if (name === "qualifyColumn") return written([{ is: "text", value: `${(query.table ?? "").split(":").at(-1)}.` }, this.eval(given[0], scope)]);
    if (name === "from") { const [written] = this.words(given[0], scope); query.table = this.table(query, isString(given[1]) ? `${written} as ${given[1].value}` : written); return query; }
    if (name === "when" || name === "unless") {
      const test = this.callable(given[0], scope) ? this.closure(given[0], scope, [query]) : this.eval(given[0], scope);
      for (const a of given.slice(1)) this.closure(a, scope, [query, test]);
      return query;
    }
    if (RAW.has(name)) { this.raw(given[0], query, scope, node, name === "selectRaw"); if (name === "selectRaw") { const all = texts(this.eval(given[0], scope)); if (all.length && !all.some((v) => /(^|,|\.)\s*\*/.test(v))) query.only ??= []; } return query; }
    if (name === "on" || name === "orOn") this.together(query, given, scope);
    if (FILTERS.test(name)) { this.filter(query, name, given, scope, node); return query; }
    if (READS.has(name)) return this.finishRead(query, name, given, node, scope);
    if (WRITES.has(name)) { const from = this.steps.length, made = this.finishWrite(query, name, given, node, scope); if (this.steps.length > from) this.complete(query, node, from); return made; }
    if (/^(or)?[wW]here[A-Z]/.test(name) && !/Morph|Attached|Relation|Belongs/.test(name)) { // whereEmail("a@b.c")
      const columns = name.replace(/^(or)?[wW]here/, "").split(/And(?=[A-Z])|Or(?=[A-Z])/).map(snake), known = query.table ? this.tables.at(query.table) : null;
      given.forEach((a) => this.eval(a, scope));
      if (known && (known.inferred || columns.every((c) => known.columns.has(c)))) { columns.forEach((c) => this.column(query, c)); return query; }
    }
    given.forEach((a) => { if (this.callable(a, scope)) this.closure(a, scope, [query]); else this.eval(a, scope); });
    if (["toSql", "toRawSql", "dd", "dump", "ddRawSql", "dumpRawSql", "getModel", "getBindings", "getTable", "getKeyName", "getRelated", "explain"].includes(name)) return !model ? OTHER : name === "getModel" ? one(model) : name === "getKeyName" ? { is: "text", value: model.key } : OTHER;
    const added = this.macro(query, name, given, scope, node), builder = added || !model ? null : this.builderOf(model), own = builder ? this.project.method(builder, name) : null;
    if (added) return added.is === "other" ? query : added;
    if (own) { const result = this.inline(own, query, given, scope, node); return result.is === "other" ? query : result; }
    if (name === "withGlobalScope" && given[1]) {
      const held = this.eval(given[1], scope), apply = held.is === "object" ? this.project.method(held.klass, "apply") : null;
      if (apply) { this.run(apply, held, [query]); return query; }
    }
    this.unsure(`${name}() on a query of ${query.table ?? "an unknown table"} is not known to this tool`, scope, node);
    return query;
  }

  /** where($this->condition), a function that was kept before it is used. */
  private asked(held: Value, query: Query, scope: Scope, node: Node): boolean {
    const all = (held.is === "either" ? held.options : [held]).filter((v) => v.is === "function" || v.is === "method");
    for (const one of all) this.invoke(one, [query], scope, node);
    return all.length > 0;
  }

  private filter(query: Query, name: string, given: Node[], scope: Scope, node: Node): void {
    const [first] = given;
    if (/Exists$/.test(name)) { this.absorb(query, this.callable(first, scope) ?? this.eval(first, scope), scope, node); return; }
    if (this.callable(first, scope)) this.closure(first, scope, [query]);
    else if (first?.kind === "call") {
      this.rawInside([first], scope, first, query);
      if (!this.isRaw(first)) { 
        const held = this.eval(first, scope), names = texts(held);
        if (held.is === "query") this.absorb(query, held, scope, node);
        else if (this.asked(held, query, scope, node)) return;
        else { names.forEach((c) => this.column(query, c)); if (!names.length) query.notes.push(`by a column chosen in ${source(first)}`); this.chosen(query.table, [first], scope, node); }
      }
    } else if (first?.kind === "array") {
      for (const item of first.items) { // ["status" => 1, ["views", ">", 2], "title"]
        const inner = item?.value;
        if (isString(item?.key)) this.column(query, item.key.value);
        else if (inner?.kind === "array") this.filter(query, name, inner.items.map((i: Node) => i.value), scope, node);
        else this.words(inner, scope).forEach((c) => this.column(query, c));
      }
    } else if (first) {
      const held = this.eval(first, scope);
      if (this.asked(held, query, scope, node) && held.is !== "either") return;
      // [["views", ">", 3], ["title", "x"]] in a variable: the first text of each part is a column
      const inner = (v: Value): string[] => (v.is === "either" ? v.options.flatMap(inner) : v.is === "array" ? [...(v.keys ?? []), ...(v.list?.[0] ? inner(v.list[0]) : v.items.get("0") ? inner(v.items.get("0")!) : [])] : texts(v));
      const names = held.is === "array" ? [...new Set([...(held.keys ?? []), ...[...(held.list ?? []), ...(held.each ? [held.each] : [])].flatMap(inner)])] : held.is === "either" ? held.options.flatMap((o) => (o.is === "array" ? [...(o.keys ?? []), ...(o.list ?? []).flatMap(inner)] : texts(o))) : texts(held);
      names.forEach((c) => this.column(query, c));
      if (!names.length || (held.is === "either" && held.options.some((o) => o.is === "other" || (o.is === "text" && o.value.includes(HOLE))))) query.notes.push(`by a column chosen in ${source(first)}`);
      this.chosen(query.table, [first], scope, node);
    }
    for (const a of given.slice(1)) {
      if (PAIRS.test(name)) this.words(a, scope).filter((c) => /\w/.test(c) && !/^(and|or|like)$/i.test(c)).forEach((c) => this.column(query, c));
      else if (/^(groupBy|distinct)$/.test(name)) { this.words(a, scope).forEach((c) => this.column(query, c)); this.chosen(query.table, [a], scope, node); }
      const held = this.callable(a, scope) ?? this.eval(a, scope); // whereIn("id", fn ($q) => ...) or a query
      if (["function", "method", "query", "either"].includes(held.is)) this.absorb(query, held, scope, node);
      if (a?.kind === "call") this.rawInside([a], scope, a, query);
    }
  }

  private isRaw(node: Node): boolean { return node?.kind === "call" && text(node.what?.offset) === "raw"; }

  /** The columns that the only result of a query comes from. */
  private fieldOf(held: Value): Ref[] { return held.is === "query" ? [...(held.named?.values() ?? [])].flat() : held.is === "either" ? held.options.flatMap((o) => this.fieldOf(o)) : []; }

  /** Further tables of a query whose first table has a step of its own. */
  private more(query: Query, scope: Scope, node: Node): void {
    for (const [table, columns] of query.extra) this.data("read", table, query.inner.has(table) ? "Looked up inside this query" : `Joined to ${query.table}`, columns, [], scope, node);
  }

  private raw(sql: Node, query: Query, scope: Scope, node: Node, select = false): void {
    const held = this.eval(sql, scope), all = texts(held, true).filter((v) => /\w/.test(v.replaceAll(HOLE, "")));
    for (const text of all) (query.later ??= []).push({ part: select ? "rawSelect" : "raw", text });
    if (!all.length && (held.is !== "text" || held.value.includes(HOLE)) && sql?.kind !== "number") this.unsure("A piece of SQL is put together while running", scope, node);
  }

  private rawInside(given: Node[], scope: Scope, node: Node, query: Query, select = false): void {
    for (const n of walk(given)) if (this.isRaw(n)) this.raw(args(n)[0], query, scope, node, select);
  }

  private finishQuery(query: Query, message: string, node: Node, scope: Scope): Loaded {
    this.settle(query);
    query.done = true;
    for (const inner of query.under ?? []) { // the rows of a union have the names of the first query, and the values of all
      const names = [...query.named!.keys()], columns = inner.named?.size ? [...inner.named.values()] : [...(this.tables.get(inner.table!)?.columns.keys() ?? [])].map((column) => [{ table: inner.table!, column }]);
      columns.forEach((refs, i) => { const as = names[i] ?? refs[0]?.column; if (as) query.named!.set(as, [...(query.named!.get(as) ?? []), ...refs]); });
    }
    query.under = undefined;
    if (query.relation?.kind === "belongsTo") this.use(query.pivotOf!.table, "read", query.relation.keys);
    if (!query.table) { this.unsure("The name of the table is chosen while running", scope, node); return new Loaded(); }
    const mine = this.tables.get(query.table);
    if (mine && !mine.inferred) for (const c of [...query.reads]) { // a column without its table, of a table that is joined
      const from = mine.columns.has(c) ? undefined : [...query.extra.keys()].find((t) => !query.inner.has(t) && t !== query.relation?.pivot && this.tables.get(t)?.columns.has(c) && !this.tables.get(t)!.inferred);
      if (from) { query.reads.delete(c); query.extra.get(from)!.add(c); }
      for (const refs of from ? query.named!.values() : []) for (const [i, ref] of refs.entries()) if (ref.column === c && ref.table === query.table) refs[i] = { table: from!, column: c };
    }
    if (query.relation?.pivot) {
      const beside = this.beside(query.relation.pivot, query.table, [...query.reads]); // $post->tags()->pluck("tag_id")
      for (const c of beside) query.reads.delete(c);
      this.data("read", query.relation.pivot, "See which ones belong together", [...query.relation.keys, ...beside, ...(query.extra.get(query.relation.pivot) ?? [])], [], scope, node);
    }
    const from = this.steps.length;
    this.data("read", query.table, said(message, query.notes), query.reads, [], scope, node);
    this.complete(query, node, from);
    for (const [table, columns] of query.extra) if (table !== query.relation?.pivot) this.data("read", table, query.inner.has(table) ? "Looked up inside this query" : `Joined to ${query.table}`, columns, [], scope, node);
    const loaded = new Loaded(query.relation);
    if (query.model) this.eager(query.model, query.with, loaded, scope, node, query.shaped);
    return loaded;
  }

  private finishRead(query: Query, name: string, given: Node[], node: Node, scope: Scope): Value {
    if (/^find/.test(name)) query.reads.add(query.model?.key ?? "id");
    if (name === "firstWhere") this.filter(query, "where", given, scope, node);
    if (NUMBER.has(name) || name === "implode" || name === "count") given.forEach((a) => { if (this.isRaw(a)) this.rawInside([a], scope, node, query); else { this.words(a, scope).forEach((c) => this.column(query, c)); this.chosen(query.table, [a], scope, node); } });
    else {
      const wanted: Node[] = /^(get|all|first|firstOrFail|sole|cursorPaginate|(simpleP|p)aginate|find|findOrFail|findMany)$/.test(name) ? (/^(get|all|first|firstOrFail|sole)$/.test(name) ? given : node.arguments?.some((a: Node) => a.kind === "namedargument") ? node.arguments.filter((a: Node) => a.kind === "namedargument" && a.name === "columns").map((a: Node) => a.value) : given.slice(1, 2)) : []; // paginate(perPage: 20, page: $page)
      const columns = query.whole ? [] : wanted.flatMap((a) => this.words(a, scope));
      if (wanted.length && !query.whole && !query.only && (columns.length || wanted.some((w) => [...walk([w])].some((n) => this.isRaw(n))))) this.query(query, "select", wanted === given ? node : { ...node, arguments: wanted }, scope); // paginate(20, ["id", DB::raw("...")])
      else { columns.forEach((c) => this.column(query, c)); if (!query.whole) this.chosen(query.table, wanted, scope, node); }
    }
    const values = given.map((a) => this.callable(a, scope) ?? this.eval(a, scope)), found = name === "firstOrNew" ? values.slice(0, 2).flatMap((v) => (v.is === "array" ? v.keys ?? [] : [])) : [];
    if (values[0]?.is === "array") for (const c of name === "firstOrNew" ? values[0].keys ?? [] : []) query.reads.add(c);
    const thing = query.model ? snake(query.model.klass.short).replaceAll("_", " ") : "row";
    const words: Record<string, string> = { count: `Count the ${plural(thing)}`, exists: `See whether there is ${a(thing)}`, doesntExist: `See whether there is no ${thing}`, sum: "Add up", avg: "Average", max: "Largest", min: "Smallest" };
    const value = isString(given[0]) ? ` ${given[0].value}` : "";
    const fails = name.endsWith("OrFail") ? ", or answer 404" : "";
    const message = words[name] ? words[name] + (NUMBER.has(name) ? value : "") : ONE.has(name) ? `Find ${a(thing)}${fails}` : NUMBER.has(name) ? `List${value} of ${plural(thing)}` : `List ${plural(thing)}${/aginate/.test(name) ? ", page by page" : ""}`;
    const beside = query.with;
    if (/^(count|sum|avg|average|max|min|exists|doesntExist|pluck|implode)$/.test(name)) query.with = []; // these ask for no rows, so nothing is loaded with them
    const loaded = this.finishQuery(query, message, node, scope);
    query.with = beside;
    const only = query.only ?? null;
    if (query.named?.size) loaded.named = new Map(query.named);
    const result: Value = !query.table ? OTHER : query.model ? (ONE.has(name) ? one(query.model, loaded, only) : { is: "models", model: query.model, loaded, only }) : { is: "row", table: query.table, many: !ONE.has(name), only, named: new Map(query.named) };
    if (query.model && (name === "firstOrNew" || name === "findOrNew")) return either([one(query.model, loaded, only), { ...one(query.model), bound: "new", pending: new Set([...found, ...ownKeys(query.relation)]) }]);
    if (/^(findOr|firstOr|existsOr|doesntExistOr)$/.test(name)) return either([result, ...values.filter((v) => v.is === "function" || v.is === "method").map((v) => this.invoke(v, [], scope, node))]);
    if (/^(chunk|each|lazy)/.test(name)) {
      const body = given.find((a) => this.callable(a, scope) || a.kind === "variable");
      const steps = this.inside(() => { if (body) this.closure(body, scope, [/^chunk/.test(name) && name !== "chunkMap" ? result : this.element(result)]); });
      if (steps.length) this.at({ kind: "loop", text: `for each of the ${plural(thing)}`, steps }, scope, node);
    }
    const [asked] = (/^(pluck|value|soleValue|valueOrFail)$/.test(name) || (NUMBER.has(name) && isString(given[0]))) && given[0] ? this.words(given[0], scope) : [];
    if (asked && query.table) {
      const refs = query.named?.get(asked) ?? [this.place(query, asked)].filter((x: Ref | null): x is Ref => x !== null);
      const [by] = name === "pluck" && given[1] ? this.words(given[1], scope) : [], labels = by ? query.named?.get(by) ?? [this.place(query, by)].filter((x: Ref | null): x is Ref => x !== null) : [];
      if (labels.length) return { is: "array", keys: null, items: new Map(), each: refs.length ? { is: "field", refs } : OTHER, labels };
      return refs.length ? { is: "field", refs } : OTHER;
    }
    return NUMBER.has(name) || ["count", "exists", "doesntExist"].includes(name) ? OTHER : result;
  }

  private finishWrite(query: Query, name: string, given: Node[], node: Node, scope: Scope): Value {
    const values = given.map((a) => this.eval(a, scope)), { model, table } = query;
    this.rawInside(given, scope, node, query); // ["views" => DB::raw("views + 1")]
    this.settle(query);
    if (query.relation?.kind === "belongsTo") this.use(query.pivotOf!.table, "read", query.relation.keys);
    if (!table) { this.unsure(`${name}() on a table whose name is chosen while running`, scope, node); return OTHER; }
    const open = values.some((v) => v.is === "array" && v.open);
    if (open && !model) this.unsure("More columns are chosen while running", scope, node);
    const keysOf = (value?: Value): string[] | null => (value?.is === "array" ? (value.keys?.length ? value.keys : value.each?.is === "array" ? value.each.keys : value.keys) : null);
    const thing = model ? snake(model.klass.short).replaceAll("_", " ") : "row", { relation } = query;
    const own = relation && !relation.pivot && relation.kind !== "belongsTo" ? relation.keys : [];
    if (relation?.pivot && ["sync", "attach", "detach", "syncWithoutDetaching", "syncWithPivotValues", "toggle", "updateExistingPivot"].includes(name)) {
      const kind = name === "detach" ? "delete" : name === "updateExistingPivot" ? "update" : "create", extra = name === "detach" ? [] : [...(keysOf(values[1]) ?? []), ...(/^(sync|attach|syncWithoutDetaching|toggle)$/.test(name) ? beneath(values[0]) : [])];
      this.data(kind, relation.pivot, `${{ sync: "Replace", detach: "Remove", toggle: "Switch" }[name] ?? "Add"} the ${relation.name} of the ${snake(query.pivotOf!.klass.short).replaceAll("_", " ")}`, name === "attach" ? [] : relation.keys, kind === "delete" ? [] : [...relation.keys, ...extra], scope, node);
      if (["sync", "toggle", "syncWithPivotValues"].includes(name)) this.use(relation.pivot, "read", [], "delete");
      return OTHER;
    }
    const put = (kind: "create" | "update", message: string, reads: string[], columns: string[] | null, extra: string[] = []) => {
      if (model && !["insert", "insertGetId", "insertOrIgnore", "upsert", "forceCreate", "forceCreateQuietly", "save", "saveMany"].includes(name)) this.write(kind, { ...model, fillable: model.fillable.length ? [...model.fillable, ...extra] : [] }, message, reads, [...(columns ?? []), ...extra], columns === null || open, scope, node);
      else {
        const born = model && /^(forceCreate|save)/.test(name) ? this.born(model) : [];
        if (model && /^(forceCreate|save)/.test(name)) columns = [...(columns ?? []), ...this.changed(model, columns ?? [], scope, node)];
        this.data(kind, table, message, reads, [...(columns ?? []), ...extra, ...born], scope, node); if (!columns) this.unsure("The columns are not written out", scope, node); }
    };
    const made: Value = model ? { ...one(model), loaded: new Loaded(relation) } : OTHER;
    const join = (given: string[]) => { if (relation?.pivot && /ToMany$|edByMany$/.test(relation.kind)) this.data("create", relation.pivot, `Add the ${relation.name} of the ${snake(query.pivotOf!.klass.short).replaceAll("_", " ")}`, [], [...relation.keys, ...given], scope, node); };
    if (/Using$/.test(name)) { // INSERT INTO ... SELECT
      const held = this.callable(given[1], scope) ?? values[1], sub = held?.is === "query" ? held : fresh(null, null, query.connection);
      if (held?.is === "function") this.call1(held, [sub]);
      this.finishQuery(sub, "Look up what to add", node, scope);
      this.data("create", table, `Add ${plural(thing)} that another query finds`, [], this.words(given[0], scope), scope, node);
      return OTHER;
    }
    if (/^(create(?!OrFirst)|insert|forceCreate|fillAndInsert)/.test(name)) {
      put("create", `Add ${/Many|^insert$/.test(name) ? plural(thing) : a(thing)}`, [], given.length || name !== "create" ? keysOf(values[0]) : [], own); // create() alone leaves all to the defaults
      if (made.is === "model" && !open && keysOf(values[0])) made.made = [...(this.steps.findLast((s) => s.table === table && s.kind === "create")?.writes ?? []), model!.key, "created_at", "updated_at"];
      if (model && /^(create|forceCreate)/.test(name) && !name.endsWith("Quietly")) this.observe(made, "create", scope, node);
      if (model && !/^insert/.test(name)) join(/Many/.test(name) ? beneath(values[1]) : keysOf(values[1]) ?? []);
      return /Many/.test(name) && model ? { is: "models", model, loaded: new Loaded(), only: null } : made;
    }
    if (["updateOrCreate", "firstOrCreate", "updateOrInsert", "createOrFirst"].includes(name)) {
      const find = keysOf(values[0]) ?? [], rest = keysOf(values[1]);
      put("create", `Find ${a(thing)}, or add it${/^update/.test(name) ? "; change it when it exists" : ""}`, [...query.reads, ...find], given[1] && rest === null ? null : [...find, ...(rest ?? [])], own);
      if (name !== "updateOrInsert") this.observe(made, "create", scope, node);
      if (name === "updateOrCreate") this.observe(made, "update", scope, node);
      if (name !== "updateOrInsert") join(keysOf(values[2]) ?? []);
      return made;
    }
    if (name === "upsert") { put("create", `Add ${plural(thing)}, or change those that exist`, strings(given[1]), keysOf(values[0])); return OTHER; }
    if (name === "save" || name === "saveMany") {
      const [value] = values;
      const rows = (value?.is === "array" ? [value.each ?? OTHER] : [value ?? OTHER]).flatMap((v) => (v.is === "either" ? v.options : [v]));
      put("create", `Add ${name === "save" ? a(thing) : plural(thing)}`, [], rows.flatMap((v) => (v.is === "model" ? [...v.pending] : [])), own);
      this.observe(made, "create", scope, node);
      join(name === "saveMany" ? beneath(values[1]) : keysOf(values[1]) ?? []);
      return made;
    }
    if (name === "incrementEach" || name === "decrementEach") { const c = keysOf(values[0]) ?? []; this.data("update", table, `Raise or lower numbers of ${plural(thing)}`, [...query.reads, ...c], [...c, ...(keysOf(values[1]) ?? [])], scope, node); return OTHER; }
    if (name === "touch") { this.data("update", table, "Set the time of the last change", query.reads, ["updated_at"], scope, node); return OTHER; }
    if (name === "increment" || name === "decrement") { const c = this.words(given[0], scope); this.data("update", table, `${name === "increment" ? "Raise" : "Lower"} ${c[0] ?? "a number"} of ${plural(thing)}`, [...query.reads, ...c], [...c, ...(keysOf(values[2]) ?? [])], scope, node); if (!c.length) this.unsure("The column is chosen while running", scope, node); return OTHER; }
    if (name === "destroy" || name === "forceDestroy") query.reads.add(model?.key ?? "id");
    for (const [other, columns] of query.extra) if (other !== relation?.pivot) this.data("read", other, query.inner.has(other) ? "Looked up inside this query" : `Joined to ${table}`, columns, [], scope, node);
    if (/^(delete|forceDelete|destroy|truncate)/.test(name)) {
      const soft = model?.softDeletes && !/^force/.test(name);
      this.data("delete", table, soft ? `Mark ${plural(thing)} as deleted` : `Delete ${plural(thing)}`, query.reads, soft ? ["deleted_at"] : [], scope, node);
      if (!soft) this.cascade(table, scope, node);
      if (model && /^(d|forceD)estroy$/.test(name)) this.observe(one(model), name === "destroy" ? "delete" : "force", scope, node); // each row is deleted by itself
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
    if (name === "connection") { const chosen = this.eval(given[0], scope); const [first] = texts(chosen); if (given[0] && first === undefined) this.unsure("The connection is chosen while running", scope, node); return { is: "connection", name: first ?? connection }; }
    if (name === "raw") return this.eval(given[0], scope);
    if (/^get(Raw|Read)?Pdo$/.test(name)) { this.unsure("The database is used without Laravel here, and this SQL is not read", scope, node); return OTHER; }
    if (name === "transaction") {
      let value: Value = OTHER;
      const steps = this.inside(() => { value = this.closure(given[0], scope, [{ is: "connection", name: connection }]); });
      this.at({ kind: "transaction", text: "All or nothing", steps }, scope, node);
      return value;
    }
    if (name === "table") {
      const held = this.callable(given[0], scope) ?? this.eval(given[0], scope), names = texts(held);
      if (this.isRaw(given[0])) { const query = fresh(null, null, connection); this.rawSource(query, given[0], scope, node); return query; }
      if (["function", "method", "query"].includes(held.is)) { const query = fresh(null, null, connection); this.query(query, "from", node, scope); return query; }
      const all: Value[] = names.map((written) => { const query = fresh(null, null, connection); query.table = this.table(query, isString(given[1]) ? `${written} as ${given[1].value}` : written); this.noted(query, node, scope); return query; });
      if (!names.length || (held.is === "either" && held.options.some((o) => o.is === "other" || (o.is === "text" && o.value.includes(HOLE))))) all.push(fresh(null, null, connection));
      return either(all);
    }
    if (name === "query") { const query = fresh(null, null, connection); this.noted(query, node, scope); return query; }
    if (["select", "selectOne", "insert", "update", "delete", "statement", "scalar", "unprepared", "cursor"].includes(name)) {
      const sql = this.eval(given[0], scope);
      given.slice(1).forEach((a) => this.eval(a, scope));
      const all = texts(sql, true).filter((v) => /\w/.test(v.replaceAll(HOLE, "")));
      if (!all.length) { this.unsure("This SQL is put together while running", scope, node); return OTHER; }
      return this.sql(all, name, connection, scope, node);
    }
    given.forEach((a) => { const v = this.callable(a, scope) ?? this.eval(a, scope); if (v.is === "function" || v.is === "method") this.invoke(v, [], scope, node); });
    return OTHER;
  }

  /** Plain SQL: one step for the statement, with every table in it. */
  private sql(all: string[], method: string, connection: string, scope: Scope, node: Node): Value {
    // The same SQL with and without a filter is one statement. The first text is the longest.
    const usage = new Map<string, { table: string; reads: Set<string>; writes: Set<string>; action: "read" | "create" | "update" | "delete" }>(), fields = new Map<string, Ref[]>(), everything = new Set<string>(), joins: [Ref, Ref][] = [];
    let holes = false;
    for (const sql of all) {
      const found = readSql(sql), keys = new Map(found.tables.map((t) => [t.id, this.tables.known(t.name, connection, t.place).name])), refs = (list: Ref[]) => list.map((r) => ({ table: keys.get(r.table) ?? r.table, column: r.column }));
      holes ||= found.holes;
      for (const t of found.tables) {
        const table = keys.get(t.id)!, one = usage.get(table) ?? { table, reads: new Set(), writes: new Set(), action: t.action };
        if (one.action === "read") one.action = t.action;
        for (const c of t.reads) one.reads.add(c);
        for (const c of t.writes) one.writes.add(c);
        usage.set(table, one);
      }
      for (const [k, v] of found.fields) fields.set(k, [...(fields.get(k) ?? []), ...refs(v)]);
      for (const t of found.everything) everything.add(keys.get(t) ?? t);
      for (const [x, y] of found.joins) joins.push([refs([x])[0], refs([y])[0]]);
      if (found.missing) this.unsure("The table in this SQL is chosen while running", scope, node);
    }
    const calls = [...new Set(all.flatMap((text) => [...calledIn(text), ...[...text.matchAll(/(\w+)\s*\(/g)].map((m) => m[1]).filter((n) => /^(function|procedure)$/.test(this.tables.stored.get(n.toLowerCase())?.kind ?? "") && !calledIn(text).includes(n))]))];
    if (calls.length) {
      this.at({ kind: "call", text: `Run ${calls.join(", ")} in the database`, sql: shownSql(all[0]) }, scope, node);
      for (const name of calls) for (const [as, refs] of this.procedure(name, scope, node)) fields.set(as, refs);
      if (!usage.size) return fields.size ? { is: "row", table: [...fields.values()][0][0]?.table ?? "", many: method !== "selectOne", only: null, fields } : OTHER;
    }
    if (!usage.size) { if (!/^\s*((set|begin|commit|rollback|pragma|use|grant|revoke|flush|show|kill|(create|alter|drop)\s+(user|role|database|schema))\b|select\s+(1|version\(\)|now\(\)|pg_(try_)?advisory\w+\((?!.*\bfrom\b).*|(get|release)_lock\([^()]*\)|last_insert_id\(\))(\s+as\s+\w+)?\s*;?\s*$)/i.test(all[0])) this.unsure(holes ? "The table in this SQL is chosen while running" : "SQL without a table that can be recognized", scope, node); return OTHER; }
    const tables = [...usage.values()], parts = tables.map((t) => ({ table: t.table, reads: this.use(t.table, "read", t.reads, t.action), writes: this.use(t.table, "write", t.writes, t.action) }));
    const main = Math.max(0, tables.findIndex((t) => t.action !== "read")), [first] = parts.splice(main, 1);
    const kind = tables[main].action, others = parts.length;
    const verbs = { read: "Look up", create: "Add to", update: "Change", delete: "Delete from" };
    this.at({ kind, text: `${verbs[kind]} ${first.table}${others ? `, together with ${others} more ${others === 1 ? "table" : "tables"}` : ""}`, ...first, also: parts, sql: shownSql(all[0]) }, scope, node);
    const step = this.steps.at(-1)!;
    for (const t of tables) this.behind(t.table, t.action, scope, node);
    const ways = joins.filter(([x, y]) => x.column && y.column);
    if (all.length > 1) { const marked = sometimes(step.sql!, this.masked(shownSql(all.reduce((x, y) => (y.length < x.length ? y : x))))); if (marked) step.sqlParts = marked; }
    if (ways.length) step.joins = [...new Map(ways.map(([x, y]) => [`${x.table}.${x.column}=${y.table}.${y.column}`, [x.table, x.column, y.table, y.column] as [string, string, string, string]])).values()];
    for (const [x, y] of ways) this.join(x, y);
    for (const table of everything) for (const column of this.tables.get(table)?.columns.keys() ?? []) fields.set(column, [{ table, column }]);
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
  /** What a resource says that it stands for, in "@mixin Post" above it. */
  private mixin(klass: string): Value | null {
    const { file, node } = this.project.classes.get(klass) ?? {}, start = node?.loc?.start.offset;
    const written = file && start !== undefined ? /@mixin\s+(\\?[\w\\]+)[^@]*\*\/\s*(?:#\[[^\n]*\][^\S\n]*(?:\n\s*|(?=[far]|$)))*(?:(?:final|readonly|abstract)\s+)*$/.exec(file.source.slice(Math.max(0, start - 2000), start))?.[1] : null;
    return written ? this.typed(file!, { kind: "name", name: written }) : null;
  }

  private resource(klass: string, inner: Value, scope: Scope, node: Node): Value {
    if (inner.is === "other" && inner.unknown) inner = this.mixin(klass) ?? inner;
    const self: Value = { is: "resource", klass, inner }, found = this.project.method(klass, "toArray"), beside = ["with", "withResponse"].map((m) => this.project.method(klass, m)).filter((m) => m !== null);
    if (found) {
      const outer = this.sending;
      this.sending = true;
      const steps = this.inside(() => { const made = this.run(found, self, []); if (!this.project.is(klass, "ResourceCollection") || !this.collected(klass)) this.respond(made); }); // return parent::toArray(), or ["user" => $this->user]
      this.sending = outer;
      if (steps.length) this.at({ kind: "call", text: `${short(klass)} shapes the answer`, steps }, scope, node);
    }
    // A collection of resources without a shape of its own, or one that uses $this->collection: each row gets the shape of the resource below it.
    if (this.project.is(klass, "ResourceCollection") && (!found || [...walk(found.node.body)].some((n) => (n.kind === "propertylookup" && text(n.offset) === "collection") || n.kind === "parentreference"))) {
      const below = this.collected(klass), row = this.element(inner);
      if (below) this.resource(below, row.is === "other" && !row.unknown ? inner : row, scope, node); else if (!found) this.send(inner);
    } else if (!found) this.send(inner);
    for (const one of beside) this.follow(one, self, [], scope, node);
    return self;
  }

  private send(value: Value): void { const outer = this.sending; this.sending = true; this.respond(value); this.sending = outer; }

  /** The resource for each row: $collects, or TagCollection for Tag or TagResource. */
  private collected(klass: string): string | null {
    const named = this.project.property(klass, "collects"), file = this.project.classes.get(klass)?.file;
    if (named && file) return this.project.literal(file, named, new Map(), klass);
    const base = klass.replace(/Collection$/, "");
    return base === klass ? null : [base, `${base}Resource`].find((k) => this.project.is(k, "JsonResource")) ?? null;
  }

  /** new Collection($rows, $transformer) of League Fractal: the transformer makes the answer from each row. */
  private fractal(klass: string, [data = OTHER, by = OTHER]: Value[], scope: Scope, node: Node): Value {
    const row = klass.endsWith("Collection") ? this.element(data) : data;
    if (by.is === "either") { by.options.forEach((o) => this.fractal(klass, [data, o], scope, node)); return OTHER; }
    if (by.is !== "object") { if (["function", "method"].includes(by.is)) this.invoke(by, [row], scope, node); else if (by.is === "other" && by.unknown) this.unsure("What makes the answer from the rows is chosen while running", scope, node); return OTHER; }
    const outer = this.sending, more = this.project.classes.get(by.klass)?.node.body.filter((n: Node) => n.kind === "method" && /^include[A-Z]/.test(text(n.name))).map((n: Node) => text(n.name)) ?? [];
    this.sending = true;
    for (const name of ["transform", ...more]) { const found = this.project.method(by.klass, name); if (found) this.follow(found, by, [row], scope, node); }
    this.sending = outer;
    return OTHER;
  }

  private job(job: Value, scope: Scope, node: Node): void {
    if (job.is === "either") { job.options.forEach((o) => this.job(o, scope, node)); return; }
    if (job.is === "function" || job.is === "method") { const inner = this.inside(() => this.invoke(job, [], scope, node)); this.at({ kind: "job", text: "A function, later in the queue", steps: inner }, scope, node); return; }
    if (job.is === "array") { this.job(this.element(job), scope, node); return; }
    if (job.is === "other" && job.unknown) this.unsure("The job is chosen while running", scope, node);
    if (job.is !== "object") return;
    const found = this.project.method(job.klass, "handle") ?? this.project.method(job.klass, "__invoke");
    const queued = this.project.classes.get(job.klass)?.interfaces.some((i) => i.endsWith("ShouldQueue"));
    const beside = ["uniqueId", "middleware", "failed"].map((m) => this.project.method(job.klass, m)).filter((m) => m !== null);
    const steps = this.inside(() => { if (found) this.run(found, queued ? separate(job) : job, []); for (const one of found ? beside : []) {
      const made = this.follow(one, separate(job), [], scope, node);
      if (text(one.node.name) === "middleware" && made.is === "array") for (const v of made.list ?? []) { const handle = v.is === "object" ? this.project.method(v.klass, "handle") : null; if (handle) this.follow(handle, v, [job, OTHER], scope, node); }
    } });
    this.at({ kind: "job", text: `${short(job.klass)}${queued ? ", later in the queue" : ""}`, steps }, scope, node);
  }

  /** What starts when an event is sent. One that is a text gets its values apart: event("post.saved", [$post]). */
  private event(node: Node, scope: Scope, at: Node, more?: Node): void {
    const value = this.eval(node, scope), sent = more ? this.eval(more, scope) : null, values = sent?.is === "array" ? sent.list ?? [] : sent ? [sent] : [];
    for (const one of value.is === "either" ? value.options : [value]) {
      if (one.is === "object" || one.is === "class") this.fire(one.klass, one, scope, at);
      else if (one.is === "text") {
        const like = one.value.includes(HOLE) ? new RegExp(`^${one.value.split(HOLE).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "s") : null;
        for (const name of like ? [...new Set([...this.listeners.keys(), ...this.heard.keys()])].filter((n) => like.test(n)) : [one.value]) this.fire(name, OTHER, scope, at, values);
      } else if (one.is === "other" && one.unknown) this.unsure("The event is chosen while running", scope, at);
    }
  }

  /** Runs one listener, given as "Class@method" or as a function. */
  private react(listener: string | Value, given: Value[], scope: Scope, node: Node): void {
    if (typeof listener !== "string") { this.invoke(listener, given, scope, node); return; }
    const [klass, method = "handle"] = listener.split("@"), found = this.project.method(klass, method) ?? this.project.method(klass, "__invoke");
    if (!found) { if (this.project.classes.has(klass)) this.step({ kind: "unsure", text: `${short(klass)}::${method}() was not found in the project` }, scope.file, node.loc?.start.line ?? 0); return; }
    const queued = found.owner.interfaces.some((i) => i.endsWith("ShouldQueue"));
    const inner = this.inside(() => this.run(found, this.make(klass, []), queued ? given.map(separate) : given));
    this.step({ kind: "call", text: `${short(klass)} reacts${queued ? ", later in the queue" : ""}`, steps: inner }, found.owner.file, found.node.loc.start.line);
  }
  /** What listens to a name with "*" in it. Of Laravel's own events only those that name them are meant: "*" hears every query. */
  private loosely(name: string, values: Value[], scope: Scope, node: Node): void {
    for (const { fits, run } of this.wild) if (fits.test(name)) this.react(run, [{ is: "text", value: name }, { is: "array", keys: null, items: new Map(), list: values }], scope, node);
  }

  private fire(klass: string, event: Value, scope: Scope, node: Node, values: Value[] = [event]): void {
    const steps = this.inside(() => {
      for (const listener of [...(this.listeners.get(klass) ?? []), ...(this.heard.get(klass) ?? [])]) this.react(listener, values, scope, node);
      this.loosely(klass, values, scope, node);
      for (const { file, line, names } of this.loose) if (!names || names.some((n) => n === klass || n.includes("*"))) this.unsure(`${file.split("/").at(-1)}:${line} listens to events in a way that is not known, and may react`, scope, node);
      if (event.is === "object" && this.project.ancestry(klass).some((k) => k.interfaces.some((i) => /ShouldBroadcast(Now)?$/.test(i)))) for (const part of ["broadcastWhen", "broadcastOn", "broadcastWith"]) {
        const found = this.project.method(klass, part);
        if (found) this.follow(found, event, [], scope, node);
      }
    });
    if (steps.length || this.project.classes.has(klass)) this.at({ kind: "event", text: short(klass), steps }, scope, node);
  }

  private observe(value: Value, action: "create" | "update" | "delete" | "force" | "restore", scope: Scope, node: Node): void {
    if (value.is !== "model") return;
    const { model } = value, held = new Set(value.pending), at = this.steps.findLastIndex((s) => s.table === model.table && ["create", "update"].includes(s.kind));
    const set = (event: string) => { // $post->slug = ... in creating()
      const late = [...value.pending].filter((c) => !held.has(c));
      if (!EARLY.has(event) || !late.length) return;
      late.forEach((c) => value.pending.delete(c));
      late.push(...this.changed(model, late, scope, node));
      const step = this.steps[at], kept = this.use(model.table, "write", late);
      if (step) this.steps[at] = { ...step, writes: [...new Set([...(step.writes ?? []), ...kept])] };
    };
    for (const hook of value.model.hooks.filter((h) => EVENTS[action].includes(h.event))) {
      const { node: run } = hook, owner = hook.on ?? hook.klass?.name ?? hook.file.path;
      if (!run) { this.step({ kind: "unsure", text: `What runs at ${hook.event} of ${value.model.klass.short} is only known while running` }, hook.file, hook.line); continue; }
      const id = `${owner}::${hook.event} ${run.loc.start.line}`;
      if (this.stack.includes(id)) continue;
      this.stack.push(id);
      const inner = new Scope(hook.file, hook.klass, hook.on && !run.isStatic ? this.make(hook.on, []) : { is: "class", klass: hook.on ?? (hook.klass && this.project.ancestry(value.model.klass.name).some((k) => k === hook.klass || this.project.traits(k).includes(hook.klass!)) ? value.model.klass.name : hook.klass?.name ?? value.model.klass.name) });
      const steps = this.inside(() => {
        for (const [name, made] of hook.outer ?? []) inner.vars.set(name, this.eval(made, new Scope(hook.file, hook.klass, inner.self)));
        this.parameters(run, inner, [value]);
        this.body(run, inner);
      });
      this.stack.pop();
      set(hook.event);
      if (steps.length) this.at({ kind: "observer", text: `${short(owner)} reacts to ${hook.event}`, steps }, scope, node);
    }
    const touched = this.project.property(value.model.klass.name, "touches");
    for (const item of touched?.kind === "array" ? touched.items : []) {
      const relation = isString(item?.value) ? value.model.relations.get(item.value.value) : undefined, target = relation && this.led(relation);
      if (!relation || !target) continue;
      if (relation.kind === "belongsTo") this.use(value.model.table, "read", relation.keys);
      this.data("update", target.table, `Set the time of the last change, since this belongs to it`, relation.kind === "belongsTo" ? [target.key] : relation.keys, ["updated_at"], scope, node);
    }
    for (const event of EVENTS[action]) { // Event::listen("eloquent.saved: *", ...)
      const name = `eloquent.${event}: ${value.model.klass.name}`, id = `listens to ${name}`, own = [...(this.listeners.get(name) ?? []), ...(this.heard.get(name) ?? [])], wild = this.wild.filter((w) => w.pattern.startsWith("eloquent.") && w.fits.test(name));
      if ((!own.length && !wild.length) || this.stack.includes(id)) continue;
      this.stack.push(id);
      const steps = this.inside(() => {
        for (const one of own) this.react(one, [value], scope, node);
        for (const { run } of wild) this.react(run, [{ is: "text", value: name }, { is: "array", keys: null, items: new Map(), list: [value] }], scope, node);
      });
      this.at({ kind: "event", text: `${event} of ${value.model.klass.short}`, steps }, scope, node);
      this.stack.pop();
    }
    for (const event of EVENTS[action]) {
      const klass = value.model.events.get(event), id = `${value.model.klass.name} dispatches ${event}`;
      if (!klass || this.stack.includes(id)) continue;
      this.stack.push(id);
      this.fire(klass, this.project.classes.has(klass) ? this.make(klass, [value]) : { is: "object", klass, props: new Map() }, scope, node);
      this.stack.pop();
    }
    for (const observer of new Set(value.model.observers)) {
      if (!this.project.classes.has(observer)) { this.at({ kind: "unsure", text: observer ? `The observer ${short(observer)} of ${value.model.klass.short} is not in the project` : `An observer of ${value.model.klass.short} is only known while running` }, scope, node); continue; }
      for (const event of EVENTS[action]) {
        const found = this.project.method(observer, event);
        if (!found) continue;
        const steps = this.inside(() => this.run(found, this.make(observer, []), [value]));
        set(event);
        this.at({ kind: "observer", text: `${short(observer)} reacts to ${event}`, steps }, scope, node);
      }
    }
  }

  private authorize(given: Node[], scope: Scope, node: Node): void {
    const held = this.eval(given[1], scope), value = held.is === "array" ? held.list?.[0] ?? held : held, names = texts(this.eval(given[0], scope));
    for (const ability of names.length ? names : [source(given[0])]) this.ask(ability, value, scope, node);
  }

  /** Whether a class that is not below this one has the method, so that the value cannot be of this class here. */
  private elsewhere(klass: Klass, name: string): boolean {
    const having = [...this.project.classes.values()].filter((k) => k.node.body.some((n: Node) => n.kind === "method" && text(n.name).toLowerCase() === name.toLowerCase()));
    return having.length > 0 && !having.some((k) => this.project.ancestry(k.name).some((a) => a.name === klass.name)) && !this.kinds(klass).some((k) => this.project.method(k.name, name));
  }

  /** What a policy or Gate::define() does to answer. */
  private ask(ability: string, value: Value, scope: Scope, node: Node): void {
    if (value.is === "either") { value.options.forEach((o) => this.ask(ability, o, scope, node)); return; }
    const model = value.is === "model" ? value.model : value.is === "class" ? this.models.get(value.klass) : undefined;
    const named = model && this.policies.get(model.klass.name), policy = model && (this.project.classes.get(named ?? "") ?? [...this.project.classes.values()].find((k) => k.short === `${model.klass.short}Policy`));
    const found = policy && this.project.method(policy.name, camel(ability)), gate = this.gates.get(ability), first = policy && this.project.method(policy.name, "before");
    const user = this.user(), own = user.is === "model" ? this.project.method(user.model.klass.name, "checkPermissionTo") : null; // Spatie asks it at every check
    const decides = own?.owner.file.described || this.always.some((v) => v.is === "function" ? v.node.arguments.length > 1 : v.is === "method" && v.found.node.arguments.length > 1);
    const steps = this.inside(() => {
      if (own?.owner.file.described) this.run(own, user, [{ is: "text", value: ability }]);
      for (const one of this.always) this.invoke(one, [user, { is: "text", value: ability }], scope, node);
      if (first) this.run(first, this.make(policy.name, []), [this.user(), { is: "text", value: ability }]);
      if (found) this.run(found, this.make(policy.name, []), [this.user(), value]);
      else if (gate) this.invoke(gate, [this.user(), value], scope, node);
      else if (!decides) this.unsure(ability ? `What decides about ${ability} is not in the project` : "What decides here is not in the project", scope, node);
    });
    this.at({ kind: "auth", text: `May the user ${ability}?${found ? ` ${policy.short}` : ""}`, steps }, scope, node);
  }

  private mail(node: Node, scope: Scope, given: Node[]): Value {
    const first = given.length > 1 ? this.eval(given[0], scope) : OTHER, to = first.is === "model" ? first : first.is === "models" ? one(first.model) : this.user(); // Notification::send($users, new Reminder)
    if (given[1] && texts(first).length) { // Mail::send("mail.order", ["order" => $order], fn ($message) => ...)
      const { quiet } = this;
      this.quiet = true;
      const steps = this.inside(() => { this.inMail(first, this.eval(given[1], scope), null, scope, node); });
      this.quiet = quiet;
      this.steps.push(...steps);
      given.slice(2).forEach((a) => (this.callable(a, scope) ? this.closure(a, scope, []) : this.eval(a, scope)));
    } else for (const a of given) if (a?.kind === "closure" || a?.kind === "arrowfunc") this.closure(a, scope, []); else this.mailStep(a, scope, node, true, to);
    this.at({ kind: "mail", text: "Send a message" }, scope, node);
    return OTHER;
  }
  private mailStep(content: Node, scope: Scope, node: Node, quiet = false, to = this.user()): void {
    const value = this.eval(content, scope);
    const parts = value.is === "object" ? ["toMail", "toArray", "toDatabase", "content", "build"].map((m) => this.project.method(value.klass, m)).filter((m) => m !== null) : [];
    const via = value.is === "object" ? this.project.method(value.klass, "via") : null, channels = via ? [...walk(via.node.body)].filter((n) => n.kind === "staticlookup" && text(n.offset) === "class").map((n) => this.project.resolve(via.owner.file, n.what)) : [], stored = via && [...walk(via.node.body)].some((n) => isString(n) && n.value === "database");
    const { quiet: before } = this;
    this.quiet = true;
    const steps = this.inside(() => {
      for (const m of parts) {
        this.run(m, value, [to]);
        const later = value.is === "object" ? value.props.get("@page") : undefined;
        if (value.is !== "object" || later?.is !== "array") continue;
        value.props.delete("@page");
        this.show({ ...later, items: new Map([...this.seenIn(value.klass, value, scope, node), ...later.items]) }, new Scope(m.owner.file, m.owner, value), m.node);
      }
      for (const klass of channels) { const send = this.project.method(klass, "send"); if (send) this.follow(send, this.make(klass, []), [to, value], scope, node); }
      if (via && to.is === "model") for (const k of this.project.ancestry(to.model.klass.name).flatMap((o) => [o, ...this.project.traits(o)])) for (const n of k.node.body) if (n.kind === "method" && n.body && /^routeNotificationFor[A-Z]/.test(text(n.name))) this.follow({ owner: k, node: n }, to, [value], scope, node);
      if (stored) this.data("create", this.tables.known("notifications").name, "Store the notification", [], ["id", "type", "notifiable_id", "notifiable_type", "data"], scope, node);
    });
    this.quiet = before;
    if (!quiet || steps.length) this.at({ kind: "mail", text: value.is === "object" ? short(value.klass) : "Send a message", steps }, scope, node);
  }
}

/** What a queue hands to a job: the same rows, read again, without the relations loaded so far. */
function separate(value: Value): Value {
  if (value.is === "model") return { ...value, pending: new Set(), loaded: new Loaded() };
  if (value.is === "object") return { ...value, props: new Map([...value.props].map(([k, v]) => [k, v === value ? v : separate(v)])) };
  return value;
}

function add(to: Map<string, Usage>, from: Map<string, Usage>): void {
  for (const [table, u] of from) {
    const known = to.get(table);
    if (!known) { to.set(table, { read: new Set(u.read), write: new Set(u.write), sent: new Set(u.sent), actions: new Set(u.actions) }); continue; }
    for (const part of ["read", "write", "sent", "actions"] as const) for (const one of u[part]) known[part].add(one);
  }
}

/** Columns, loaded relations and named parts as text. These run millions of times in a large project, so that they add to
 * one text instead of making lists on the way. */
function refsText(list: Ref[]): string {
  let s = "";
  for (const r of list) s += `${s && ","}${r.table}.${r.column}`;
  return s;
}
function namedText(named: Iterable<[string, Ref[]]> | undefined): string {
  let s = "";
  if (named) for (const [k, r] of named) s += `${s && ","}${k}${refsText(r)}`;
  return s;
}
/** The texts of values with their names, or null when one of them has none. */
function partsText(parts: Iterable<[string, Value]>, depth: number): string | null {
  let s = "";
  for (const [k, v] of parts) { const f = fingerprint(v, depth + 1); if (f === null) return null; s += `${k}=${f};`; }
  return s;
}

/** What the rules for a request say: the fields, and the choices that some of them have. */
interface Checked { keys: string[]; choices: Map<string, Value> }

/** The texts that a rule such as "required|in:title,views" leaves. Null when it does not say. */
function choice(rule: Value): Value | null {
  const all = rule.is === "array" ? rule.list?.length ? rule.list : [...rule.items.values()] : [rule];
  for (const one of all) for (const part of one.is === "text" ? one.value.split("|") : []) {
    const names = /^in:(.+)$/s.exec(part)?.[1].split(",").map((n) => n.trim().replace(/^"(.*)"$/s, "$1"));
    if (names && !part.includes(HOLE)) return either(names.map((value): Value => ({ is: "text", value })));
  }
  return null;
}

/** A text that is the same for values that act the same. Null for those that can change, such as a query. */
function fingerprint(value: Value, depth = 0): string | null {
  if (depth > 6) return null;
  switch (value.is) {
    case "other": return (value.nothing ? "0" : value.unknown ? "??" : "?") + (value.unlikely ? "!" : "");
    case "text": return JSON.stringify(value.value) + (value.refs ? `<${refsText(value.refs)}>` : "");
    case "number": return `n:${value.value}`;
    case "class": return `c:${value.klass}`;
    case "connection": return `db:${value.name}`;
    case "field": return `f:${refsText(value.refs)}`;
    case "request": return `r:${value.klass}:${value.rules}:${value.choices ? partsText(value.choices, depth) : ""}`;
    case "model": return `m:${value.model.klass.name}:${value.bound}:${value.only}:${value.made ?? ""}:${value.pending.size ? [...value.pending] : ""}:${value.loaded.text()}`;
    case "models": return `ms:${value.model.klass.name}:${value.only}:${value.loaded.text()}`;
    case "row": return `w:${value.table}:${value.many}:${value.only}:${namedText(value.fields)}:${namedText(value.named)}`;
    case "object": { const inner = partsText(value.props, depth); return inner === null ? null : `o:${value.klass}{${inner}}`; }
    case "resource": { const inner = fingerprint(value.inner, depth + 1); return inner === null ? null : `res:${value.klass}{${inner}}`; }
    case "either": { let s = ""; for (const o of value.options) { const f = fingerprint(o, depth + 1); if (f === null) return null; s += `${f};`; } return `e{${s}}`; }
    case "array": {
      const items = partsText(value.items, depth), each = items === null || !value.each ? "" : fingerprint(value.each, depth + 1);
      if (items === null || each === null) return null;
      let list = "";
      for (const v of value.list ?? []) { const f = fingerprint(v, depth + 1); if (f === null) return null; list += `${f};`; }
      return `a:${value.keys}:${value.open}${value.page ? `:page ${value.page}` : ""}${value.labels ? `:by ${refsText(value.labels)}` : ""}{${items}#${list}*${each}}`;
    }
    default: return null; // a query, or a function with the variables around it
  }
}

/** A long text in few letters. In a large project the texts that calls are remembered by would fill the memory. */
const digest = (key: string): string => (key.length < 200 ? key : createHash("sha256").update(key).digest("base64"));

/** Whether a value says nothing about tables, whoever reads it: a number, a yes or no, or a list of those. */
function plain(value: Value): boolean {
  if (value.is === "array") return !value.labels && [...value.items.values(), ...(value.list ?? []), ...(value.each ? [value.each] : [])].every(plain);
  return value.is === "number" || (value.is === "other" && !value.unknown);
}

/** The properties that a method has set, or undefined when it changed something inside an object that others may hold. */
function changes(old: Map<string, Value>, now: Map<string, Value>): Map<string, Value> | undefined {
  const set = new Map<string, Value>();
  for (const [k, v] of now) {
    const before = old.get(k);
    if (before === v && !["object", "array", "either", "model", "models", "resource"].includes(v.is)) continue;
    if (before === v && v.is !== "array") { if (v.is === "object" || v.is === "either" || v.is === "resource") return undefined; continue; }
    const kept = copy(v);
    if (!kept) return undefined;
    set.set(k, kept);
  }
  return [...old.keys()].every((k) => now.has(k)) ? set : undefined;
}

/** The same value for another reader, who may change it. Null when that cannot be done. */
/** The keys of the lists inside this list, as in [1 => ["rank" => 2], 5 => ["rank" => 3]]. */
const ownKeys = (relation?: Relation): string[] => (relation && !relation.pivot && relation.kind !== "belongsTo" ? relation.keys : []);
function beneath(value: Value | undefined): string[] {
  if (value?.is === "either") return value.options.flatMap((o) => beneath(o));
  if (value?.is !== "array") return [];
  const inside = [value.each, ...(value.list ?? []), ...value.items.values()].flatMap((v) => (v?.is === "either" ? v.options : [v]));
  return [...new Set(inside.flatMap((v) => (v?.is !== "array" ? [] : v.keys?.length ? v.keys : beneath(v))))];
}

function copy(value: Value, depth = 0): Value | null {
  if (depth > 6) return null;
  const each = (parts: Iterable<[string, Value]>): Map<string, Value> | null => { const m = new Map<string, Value>(); for (const [k, v] of parts) { const c = copy(v, depth + 1); if (!c) return null; m.set(k, c); } return m; };
  switch (value.is) {
    case "query": case "function": case "method": return null;
    case "model": return { ...value, pending: new Set(value.pending), loaded: value.loaded.copy() };
    case "models": return { ...value, loaded: value.loaded.copy() };
    case "row": return { ...value, named: new Map(value.named) };
    case "object": { const props = each(value.props); return props && { ...value, props }; }
    case "resource": { const inner = copy(value.inner, depth + 1); return inner && { ...value, inner }; }
    case "either": { const options = value.options.map((o) => copy(o, depth + 1)); return options.includes(null) ? null : { is: "either", options: options as Value[] }; }
    case "array": {
      const items = each(value.items), list = (value.list ?? []).map((v) => copy(v, depth + 1)), one = value.each ? copy(value.each, depth + 1) : undefined;
      return !items || list.includes(null) || one === null ? null : { ...value, keys: value.keys && [...value.keys], items, list: list as Value[], each: one };
    }
    default: return value;
  }
}

/** A place for functions that belong to no class. */
const outside = (file: File): Klass => ({ name: "", short: "", file, node: { body: [] }, parent: null, interfaces: [], traits: [] });

/** Statements that always leave the function, so that what they set is not seen after them. */
function ends(node: Node): boolean {
  if (!node) return false;
  if (node.kind === "block") return node.children.some(ends);
  if (node.kind === "expressionstatement") return node.expression.kind === "throw" || node.expression.kind === "exit" || (node.expression.kind === "call" && text(node.expression.what) === "abort");
  if (node.kind === "if") return ends(node.body) && ends(node.alternate);
  return node.kind === "return" || node.kind === "throw";
}

/** Whether a part of a loop goes on with the next round, or ends the loop. */
function skips(node: Node): boolean {
  return node?.kind === "block" ? skips(node.children.at(-1)) : node?.kind === "continue" || node?.kind === "break";
}

/** What the variables hold after several ways through the code. */
function joined(ways: Map<string, Value>[], before: Map<string, Value>): Map<string, Value> {
  if (!ways.length) return before;
  if (ways.length === 1) return ways[0];
  const result = new Map<string, Value>();
  for (const name of new Set(ways.flatMap((w) => [...w.keys()]))) result.set(name, either(ways.map((w) => w.get(name) ?? NOTHING)));
  return result;
}

/** One of several values. What is alike is kept once. A text that may also be unknown stays partly unknown. */
function either(values: Value[]): Value {
  if (values.length === 1 && values[0].is !== "either") return values[0].is === "other" && !values[0].nothing && !values[0].unknown && !values[0].unlikely ? OTHER : values[0];
  const kept: Value[] = [];
  let said: Set<string> | undefined; // long lists of texts are common, and comparing each with each takes minutes
  let unknown = false, anything = false;
  for (const value of values.flatMap((v) => (v.is === "either" ? v.options : [v]))) {
    if (value.is === "other") { unknown ||= !value.nothing; anything ||= Boolean(value.unknown); continue; }
    if (value.is === "text" || value.is === "number") { const key = `${value.is}:${value.value}${value.is === "text" && value.refs ? refsText(value.refs) : ""}`; said ??= new Set(); if (!said.has(key)) { said.add(key); kept.push(value); } continue; }
    const at = kept.findIndex((k) => k === value || alike(k, value));
    if (at === -1) kept.push(value); else if (kept[at] !== value) kept[at] = blend(kept[at], value);
  }
  if (!kept.length) return anything ? UNKNOWN : unknown || !values.length ? OTHER : NOTHING;
  // $data["rows"] ?? []: nothing, or a list that is not known
  if (unknown) for (const [i, k] of kept.entries()) if (k.is === "array" && k.keys && !k.keys.length && !k.list?.length && !k.each && !k.open && !k.page) kept[i] = { ...k, open: true };
  if (anything) kept.push(UNKNOWN); else if (unknown && kept.some((k) => k.is === "text")) kept.push(OTHER);
  return kept.length === 1 ? kept[0] : { is: "either", options: kept };
}

function alike(a: Value, b: Value): boolean {
  if (a.is !== b.is) return false;
  if (a.is === "text" || a.is === "number") return a.value === (b as typeof a).value;
  if (a.is === "class" || a.is === "object" || a.is === "request" || a.is === "resource") return a.klass === (b as typeof a).klass;
  if (a.is === "model") return a.model.klass === (b as typeof a).model.klass && a.bound === (b as typeof a).bound;
  if (a.is === "models") return a.model.klass === (b as typeof a).model.klass;
  if (a.is === "row") return a.table === (b as typeof a).table && a.many === (b as typeof a).many;
  if (a.is === "function") return a.node === (b as typeof a).node;
  if (a.is === "method") return a.found.node === (b as typeof a).found.node;
  if (a.is === "connection") return a.name === (b as typeof a).name;
  return a.is === "field" || a.is === "array";
}

const wider = (a: string[] | null, b: string[] | null): string[] | null => (a && b ? [...new Set([...a, ...b])] : null);
const FEW = 8;
/** What an object can hold as one of several. Objects in objects are left out, as they can hold each other. */
const single = (value: Value): boolean => ["query", "model", "models", "row", "class", "text"].includes(value.is) || (value.is === "either" && value.options.length < FEW && value.options.every(single));
function blend(a: Value, b: Value): Value {
  if (a.is === "object" && b.is === "object") { // new Report(Post::query()) or new Report(User::query()): one object that holds either
    let props: Map<string, Value> | undefined;
    for (const [name, value] of b.props) {
      const held = a.props.get(name);
      if (held === value || !single(value) || (held && held.is !== "other" && !single(held)) || (held && value.is === "text" && alike(held, value))) continue;
      const next = !held || held.is === "other" ? value : either([held, value]);
      if (next !== held) (props ??= new Map(a.props)).set(name, next);
    }
    return props ? { ...a, props } : a;
  }
  if (a.is === "field" && b.is === "field") return merged([a, b]);
  if (a.is === "array" && b.is === "array") return both(a, b);
  if (a.is === "models" && b.is === "models") return { ...a, only: wider(a.only, b.only) };
  if (a.is === "model" && b.is === "model") { for (const p of b.pending) a.pending.add(p); a.made = a.made && b.made ? [...new Set([...a.made, ...b.made])] : undefined; return a.only === b.only ? a : { ...a, only: wider(a.only, b.only) }; }
  if (a.is === "row" && b.is === "row") return { ...a, only: wider(a.only, b.only), fields: a.fields && b.fields ? new Map([...a.fields, ...b.fields]) : a.fields ?? b.fields, named: new Map([...(a.named ?? []), ...(b.named ?? [])]) };
  return a;
}

/** Two lists at once: one or the other, or both added together. */
function both(a: Value & { is: "array" }, b: Value & { is: "array" }): Value {
  const items = new Map(a.items), list = Array.from({ length: Math.max(a.list?.length ?? 0, b.list?.length ?? 0) }, (_, i) => either([a.list?.[i], b.list?.[i]].filter((v) => v !== undefined)));
  for (const [k, v] of b.items) items.set(k, items.has(k) ? either([items.get(k)!, v]) : v);
  const each = [a.each, b.each].filter((v) => v !== undefined);
  return { is: "array", keys: a.keys || b.keys ? [...new Set([...(a.keys ?? []), ...(b.keys ?? [])])] : null, items, list, each: each.length ? either(each) : undefined, open: Boolean(a.open || b.open || ((!a.keys || !b.keys) && !(a.page && b.page))), ...(a.labels || b.labels ? { labels: refsOf({ is: "field", refs: [...(a.labels ?? []), ...(b.labels ?? [])] }) } : {}), ...(a.page || b.page ? { page: [...new Set([...(a.page ?? []), ...(b.page ?? [])])] } : {}) };
}

/** The texts that a value can be. Those with a part that is not known count only when asked for. */
function texts(value: Value, partly = false): string[] {
  if (value.is === "either") return value.options.flatMap((o) => texts(o, partly));
  return value.is === "text" && (partly || !value.value.includes(HOLE)) ? [value.value] : [];
}

/** Texts one after the other. When parts have several forms, each form appears in one of the results, the longest ones first. */
function written(given: Value[]): Value {
  const said = (v: Value): Value => (v.is === "number" ? { is: "text", value: v.value } : v.is === "either" ? { is: "either", options: v.options.map(said) } : v), parts = given.map(said);
  const forms = parts.map((p) => { const list = texts(p, true), open = p.is !== "either" ? !list.length && p.is !== "text" : p.options.some((o) => o.is !== "text"); return [...new Set(list.length ? (open ? [...list, HOLE] : list) : [HOLE])]; });
  const count = Math.min(24, Math.max(1, ...forms.map((f) => f.length)));
  const all = [forms.map((f) => f.reduce((x, y) => (y.length > x.length ? y : x)))];
  if (count > 1) for (let i = 0; i < count; i++) all.push(forms.map((f) => f[i % f.length]));
  const from = merged(given), refs = from.is === "field" ? from.refs : undefined;
  return either([...new Set(all.map((p) => p.join("")))].map((value): Value => (refs ? { is: "text", value, refs } : { is: "text", value })));
}
/** The table in "database.schema.table", without quotes. */
const last = (name: string): string => name.replace(/\s+with\s*\(.*$/i, "").replace(/[[\]"`]/g, "").trim().split(".").at(-1)!;
/** What is made from columns still comes from these columns. Each is kept once: a sum that is added to itself in a
 * loop would otherwise double the list every time, until the memory is full. */
/** Whether there is an object in a value. As JSON it has no methods left that anything could run. */
const holding = (value: Value, depth = 0): boolean => value.is === "object" || value.is === "class" || value.is === "function" || value.is === "resource" || value.is === "other" || depth > 6 || (value.is === "either" ? value.options.some((v) => v.is !== "other" && holding(v, depth + 1)) : value.is === "array" && [...value.items.values(), ...(value.list ?? []), ...(value.each ? [value.each] : [])].some((v) => v.is !== "other" && holding(v, depth + 1)));
const refsOf = (value: Value): Ref[] => { const held = merged([value]); return held.is === "field" ? held.refs : []; };
function merged(values: Value[]): Value {
  const refs = new Map<string, Ref>();
  for (const v of values.flatMap((v) => (v.is === "either" ? v.options : [v]))) if (v.is === "field" || (v.is === "text" && v.refs)) for (const r of v.refs!) refs.set(`${r.table}\u0001${r.column}`, r);
  return refs.size ? { is: "field", refs: [...refs.values()] } : OTHER;
}

/** Whether steps use a table, or say that they may. */
const telling = (steps: Step[]): boolean => steps.some((s) => Boolean(s.table) || s.kind === "unsure" || telling(s.steps ?? []));
/** ", but of A, B and 3 more" */
/** "Find a post by a column chosen in $field and lock the rows", each thing once. */
const said = (message: string, notes: string[]): string => {
  const once = [...new Set(notes)], by = once.filter((n) => n.startsWith("by ")), rest = once.filter((n) => !n.startsWith("by "));
  return [message, by.join(", "), ...rest].filter(Boolean).join(" ");
};
const among = (names: string[]): string => `, but of ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;
const a = (thing: string): string => `${/^[aeio]/.test(thing) ? "an" : "a"} ${thing}`;
const short = (name: string): string => name.slice(name.lastIndexOf("\\") + 1);
const camel = (name: string): string => { const s = studly(name); return s.charAt(0).toLowerCase() + s.slice(1); };

/** Steps show parts of the code, and code sometimes has a key or a password in it. Those are left out, because a map
 * is made to be shown to others. */
export function mask(code: string): string {
  return code
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/'"@]+@/gi, "$1•••@") // https://user:password@host
    .replace(/([?&](?:api_?key|key|token|secret|password|signature|access_token)=)[^&\s'"]+/gi, "$1•••")
    .replace(/((?:password|passwd|secret|token|api_?key|credential|signature)\w*['"\])]*\s*(?:=>|[=!]==?|=|,|<>|LIKE)\s*)(['"])[^'"]{4,}\2/gi, "$1$2•••$2")
    .replace(/(['"])((?:sk|pk|rk|ghp|gho|ghs|glpat|xox[abp]|AKIA|AIza|eyJ|SG\.|base64:)[\w.+/=-]{8,}|(?=[^'"]*\d)(?=[^'"]*[a-z])[A-Za-z0-9+/=_-]{32,})\1/g, "$1•••$1");
}

/** The code as it is written, on one line and not too long. */
const SOURCES = new WeakMap<object, string>();
/** The code of a query with its line breaks, without the space that all lines after the first begin with. */
function asked(node: Node): string {
  let known = ASKED.get(node);
  if (known === undefined) ASKED.set(node, known = tidy(String(node.loc?.source ?? "")));
  return known;
}
/** SQL for the reader: without the space that the PHP around it gave to every line after the first. */
function shownSql(sql: string): string {
  const [first, ...rest] = sql.replaceAll(HOLE, "…").replace(/^\n+|\s+$/g, "").split(/\r?\n/), space = Math.min(...rest.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length), 99);
  return [first, ...rest.map((l) => l.slice(space))].join("\n");
}
/** The words of the long SQL that the short one does not have, which are there only in some cases. */
function sometimes(long: string, short: string): Step["sqlParts"] | null {
  const a = long.match(/\s+|[^\s]+/g) ?? [], b = short.match(/\s+|[^\s]+/g) ?? [];
  if (long === short || a.length > 900 || b.length > 900) return null;
  const width = b.length + 1, best = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i * width + j] = a[i] === b[j] ? best[(i + 1) * width + j + 1] + 1 : Math.max(best[(i + 1) * width + j], best[i * width + j + 1]);
  const parts: NonNullable<Step["sqlParts"]> = [], add = (text: string, extra: boolean) => { const last = parts.at(-1); if (last && Boolean(last.sometimes) === extra) last.text += text; else parts.push(extra ? { text, sometimes: true } : { text }); };
  for (let i = 0, j = 0; i < a.length; i++) if (j < b.length && a[i] === b[j] && best[i * width + j] === best[(i + 1) * width + j + 1] + 1) { add(a[i], false); j++; } else add(a[i], true);
  return parts.some((p) => p.sometimes && p.text.trim()) ? parts : null;
}
function tidy(code: string): string {
  const lines = code.trim().replace(/;$/, "").split(/\r?\n/), rest = lines.slice(1).filter((l) => l.trim());
  const space = Math.min(...rest.map((l) => /^\s*/.exec(l)![0].length), 99);
  let known = [lines[0], ...lines.slice(1).map((l) => (rest.length ? `${rest[0].trim().startsWith("->") ? "    " : ""}${l.slice(space)}` : l))].slice(0, 16).join("\n");
  if (lines.length > 16) known += "\n…";
  if (known.length > 1200) known = `${known.slice(0, 1200)}…`;
  return known;
}
const ASKED = new WeakMap<Node, string>();
const PARTS = new Map<string, NonNullable<Step["built"]>[number]>();
function source(node: Node): string {
  if (!node) return "";
  let known = SOURCES.get(node);
  if (known === undefined) SOURCES.set(node, known = excerpt(node));
  return known;
}
function excerpt(node: Node): string {
  const code = String(node?.loc?.source ?? "").replace(/\s+/g, " ").trim();
  return code.length > 90 ? `${code.slice(0, 89)}…` : code;
}
