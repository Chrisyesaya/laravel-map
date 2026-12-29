// Which tables and columns does a piece of SQL touch? Works for the dialects of SQL Server, PostgreSQL
// and MySQL. Parts that PHP fills in while running are marked with HOLE and skipped.
export const HOLE = "\u0001";

export interface Ref { table: string; column: string }
export interface SqlTable { /** Its name, or "place:name" when two databases have one. Columns refer to this. */ id: string; name: string; place: string; reads: Set<string>; writes: Set<string>; action: "read" | "create" | "update" | "delete" }
export interface Sql {
  tables: SqlTable[];
  /** Columns of the result, with where each one comes from. */
  fields: Map<string, Ref[]>;
  /** Tables whose columns are all in the result, because of "*". */
  everything: string[];
  joins: [Ref, Ref][];
  verb: "read" | "create" | "update" | "delete" | "other";
  /** Something in it is put together while running. */
  holes: boolean;
  /** A table is one of them. */
  missing: boolean;
}

interface Token { kind: "word" | "name" | "symbol" | "text" | "hole" | "group"; text: string; inner?: Token[] }

const RESERVED = new Set(`select from where and or not in is null like ilike between exists case when then else end as on join inner left right full outer cross apply lateral
group by order having limit offset fetch next rows row only top distinct all any union except intersect with recursive insert replace into values update set delete returning
asc desc nulls first last over partition true false cast convert try_convert try_cast interval date time timestamp varchar nvarchar char int integer bigint numeric decimal text float real boolean bit datetime datetime2 uuid json jsonb
nolock force conflict do nothing using escape collate within percent ties materialized default output inserted deleted merge matched ignore duplicate key if begin commit max for update share
day month year hour minute second dayofyear quarter week weekday current_date current_timestamp preceding following unbounded current range at zone array`.split(/\s+/));
/** Types and units, which are also common names of columns. */
const SOFT = new Set("date time timestamp text json uuid char year month day hour minute second week quarter key first last next rows range only percent share zone output default filter".split(" "));

export function tokenize(sql: string): Token[] {
  const pattern = /\s+|--[^\n]*|\/\*[\s\S]*?\*\/|(N?'(?:[^']|'')*')|\[([^\]]+)\]|"((?:[^"]|"")+)"|`([^`]+)`|(\u0001)|([\p{L}_#@][\p{L}\p{N}_$#@]*)|(\d+(?:\.\d+)?)|(::\s*\w+(?:\s*\(\d+(?:,\s*\d+)?\))?(?:\[\])?)|(.)/gsu;
  const root: Token[] = [], stack = [root];
  for (const m of sql.matchAll(pattern)) {
    const top = stack.at(-1)!;
    if (m[1] !== undefined) top.push({ kind: "text", text: m[1] });
    else if (m[2] ?? m[3] ?? m[4]) top.push({ kind: "name", text: (m[2] ?? m[3] ?? m[4]).replaceAll('""', '"') });
    else if (m[5]) top.push({ kind: "hole", text: HOLE });
    else if (m[6]) top.push(/^from$/i.test(m[6]) && is(top.at(-1), "distinct") ? { kind: "symbol", text: "=" } : { kind: "word", text: m[6] }); // a IS DISTINCT FROM b
    else if (m[7]) top.push({ kind: "text", text: m[7] });
    else if (m[9] === "(") { const inner: Token[] = []; top.push({ kind: "group", text: "(", inner }); stack.push(inner); }
    else if (m[9] === ")") { if (stack.length > 1) stack.pop(); }
    else if (m[9]) top.push({ kind: "symbol", text: m[9] });
  }
  return root;
}

const is = (token: Token | undefined, ...words: string[]): boolean => token?.kind === "word" && words.includes(token.text.toLowerCase());
const named = (token: Token | undefined): boolean => token?.kind === "name" || (token?.kind === "word" && !RESERVED.has(token.text.toLowerCase()) && !/^[@#]?@/.test(token.text));
/** Is this word a column here, such as "date" in "date > ?", or part of the language, as in DATEADD(day, 1, x)? */
function soft(list: Token[], at: number, inCall: boolean): boolean {
  const token = list[at], before = list[at - 1], after = list[at + 1];
  if (token.kind !== "word" || !SOFT.has(token.text.toLowerCase()) || after?.kind === "group" || after?.kind === "text" || before?.kind === "text" || is(before, "as", "at", "time", "nulls", "fetch", "interval", "primary", "over", "for", "top", "offset", "partition")) return false;
  if (inCall && at === 0 && (after?.text === "," || is(after, "from"))) return false;
  return !after || after.kind === "symbol" || is(after, "as", "from", "is", "in", "not", "like", "ilike", "between", "and", "or", "asc", "desc", "where", "group", "order", "then", "else", "end", "limit", "union", "having");
}
const dot = (token: Token | undefined): boolean => token?.kind === "symbol" && token.text === ".";

type Source = { real: string } | { fields: Map<string, Ref[]> };

/** The same statement is read once, however many APIs use it. */
const READ = new Map<string, Sql>();
export function readSql(sql: string): Sql {
  // Rights, users and settings of the database are not tables of the project.
  const known = READ.get(sql), result = known ?? parse(/^\s*(grant|revoke|flush|show|kill|(create|alter|drop)\s+(user|role|database|schema))\b/i.test(sql) ? "" : sql);
  if (!known) { if (READ.size > 5000) READ.clear(); READ.set(sql, result); }
  return result;
}

function parse(sql: string): Sql {
  const result: Sql = { tables: [], fields: new Map(), everything: [], joins: [], verb: "other", holes: sql.includes(HOLE), missing: false };
  const byName = new Map<string, SqlTable>();
  const table = (parts: string[], action: SqlTable["action"]): string => {
    const name = parts.at(-1)!, place = parts.slice(0, -1).filter(Boolean).join(".");
    const far = (t: SqlTable) => { const [a, b] = [t.place, place].map((p) => p.toLowerCase().split(".").filter(Boolean).reverse()); return a.some((part, i) => b[i] && b[i] !== part); };
    const found = result.tables.find((t) => t.name === name && !far(t));
    if (found) { if (found.action === "read") found.action = action; return found.id; }
    const made: SqlTable = { id: byName.has(name) ? `${place}:${name}` : name, name, place, reads: new Set(), writes: new Set(), action };
    byName.set(made.id, made);
    result.tables.push(made);
    return made.id;
  };

  /** One SELECT, UPDATE, INSERT or DELETE with the names it can see. Returns the columns of its result. */
  const query = (tokens: Token[], outer: Map<string, Source>, top: boolean): Map<string, Ref[]> => {
    const sources = new Map(outer), own: Source[] = [], done = new Set<Token>();
    let i = 0;
    if (is(tokens[0], "with")) { // WITH a AS (...), b AS (...)
      i = is(tokens[1], "recursive") ? 2 : 1;
      while (i < tokens.length) {
        const name = tokens[i].text;
        while (i < tokens.length && !is(tokens[i], "as")) i++;
        while (i < tokens.length && tokens[i].kind !== "group") i++;
        if (!tokens[i]) break;
        const key = name.toLowerCase();
        sources.set(key, { fields: new Map() }); // WITH RECURSIVE reads itself
        const names = tokens[i - 2]?.kind === "group" ? tokens[i - 2].inner!.filter(named).map((t) => t.text) : null, made = query(tokens[i].inner!, sources, false);
        // t(a, b) AS (SELECT ...) names the columns in front
        sources.set(key, { fields: names ? new Map([...made.values()].map((refs, n) => [names[n] ?? "", refs])) : made });
        i++;
        if (tokens[i]?.text !== ",") break;
        i++;
      }
    }
    const body = tokens.slice(i), pieces = split(body, ["union", "except", "intersect"]);
    if (pieces.length > 1) {
      const all = pieces.map((p) => query(is(p[0], "all") ? p.slice(1) : p, sources, top));
      return all.reduce((a, b) => { for (const [k, v] of b) a.set(k, [...(a.get(k) ?? []), ...v]); return a; });
    }
    if (is(body[0], "truncate")) {
      const from = is(body[1], "table") ? 2 : 1, parts = body.slice(is(body[from], "only") ? from + 1 : from).filter(named).map((t) => t.text);
      if (parts.length) table(parts, "delete");
      return new Map();
    }
    const verb = is(body[0], "insert", "replace") ? "create" : is(body[0], "update") ? "update" : is(body[0], "delete") ? "delete" : is(body[0], "merge") ? "update" : "read";
    if (top && result.verb === "other" && (verb !== "read" || is(body[0], "select"))) result.verb = verb;

    // -- tables and their short names
    // UPDATE p SET ... FROM posts p, and DELETE p FROM posts p: the short name stands before the table
    const first = verb === "update" || verb === "delete" ? body[1] : undefined, clause = body.findIndex((t, n) => n > 1 && is(t, "from"));
    let short: string | null = null;
    if (first && named(first) && !dot(body[2]) && clause > 0 && !is(body[0], "merge")) {
      for (let at = clause + 1; at < body.length && !is(body[at], "where"); at++) {
        if (body[at].text.toLowerCase() === first.text.toLowerCase() && named(body[at - 1]?.text.toLowerCase() === "as" ? body[at - 2] : body[at - 1])) short = first.text.toLowerCase();
      }
      if (short) done.add(first);
    }
    let expects = false, target = verb !== "read" && !short, into = false;
    for (let at = 0; at < body.length; at++) {
      const token = body[at];
      if (is(token, "from", "join", "into", "apply", "using") || (at === 0 && is(token, "update", "merge") && !short)) { expects = true; into = verb === "read" && is(token, "into"); continue; }
      if (is(token, "where", "set", "on", "group", "order", "having", "values", "limit", "select")) { expects = false; continue; }
      if (token.text === "," && expects === false && ["from", "update"].includes(lastClause(body, at))) { expects = true; continue; }
      if (!expects) continue;
      if (token.kind === "hole" && dot(body[at + 1])) { at++; continue; } // {$schema}.users
      if (token.kind === "hole") { result.missing = true; expects = false; continue; }
      if (is(token, "lateral", "only", "top", "as") || token.kind === "text") continue;
      let source: Source | null = null, label = "";
      if (token.kind === "group") {
        const first = token.inner![0];
        if (is(first, "select", "with")) { source = { fields: query(token.inner!, sources, false) }; done.add(token); }
        else if (first?.kind === "group" || named(first)) { body.splice(at, 1, ...token.inner!); at--; continue; } // FROM (a JOIN b)
      } else if (named(token)) {
        const parts = [token.text], from = at;
        while (dot(body[at + 1])) { at++; if (dot(body[at + 1])) { parts.push(""); continue; } at++; if (body[at]) parts.push(body[at].text); }
        label = parts.at(-1)!;
        if (body[at + 1]?.kind === "group" && !(target && verb === "create")) { // a function that returns rows
          expects = false;
          for (const t of body.slice(from, at + 1)) done.add(t);
          const as = body[at + 2 + (is(body[at + 2], "as") ? 1 : 0)];
          if (named(as)) { done.add(as); sources.set(as.text.toLowerCase(), { fields: new Map() }); }
          continue;
        }
        for (const t of body.slice(from, at + 1)) done.add(t);
        const known = parts.length === 1 ? sources.get(label.toLowerCase()) : undefined;
        source = known && !("real" in known) ? known : label.startsWith("#") || label.startsWith("@") ? { fields: new Map() } : { real: table(parts, target ? verb : into ? "create" : "read") };
      }
      expects = false;
      if (!source) { target = false; continue; }
      if (is(body[at + 1], "as")) at++;
      if (named(body[at + 1])) { at++; label = body[at].text; done.add(body[at]); }
      if (is(body[at + 1], "with") && body[at + 2]?.kind === "group") at += 2; // WITH (NOLOCK)
      sources.set(label.toLowerCase(), source);
      if (short === label.toLowerCase() && "real" in source) byName.get(source.real)!.action = verb;
      if (is(body[at + 1], "force", "use", "ignore") && is(body[at + 2], "index", "key")) { done.add(body[at + 2]); if (body[at + 3]) done.add(body[at + 3]); at += 3; }
      if ("real" in source) sources.set(source.real.toLowerCase(), source);
      own.push(source);
      target = false;
    }

    // -- columns
    const from = own.filter((s) => !("real" in s) || byName.get(s.real)!.action !== "create"); // INSERT INTO a SELECT x FROM b: x is of b
    const single = from.length === 1 ? from[0] : own.length === 1 ? own[0] : null;
    const lookup = (owner: string | null | undefined, column: string | undefined): Ref[] => {
      if (owner === undefined || !column) return []; // SQL that is not finished
      const source = owner === null ? single : sources.get(owner.toLowerCase());
      if (!source) return [];
      if ("real" in source) return [{ table: source.real, column }];
      return source.fields.get(column) ?? [...source.fields].find(([k]) => k.toLowerCase() === column.toLowerCase())?.[1] ?? [];
    };
    /** Columns used in these tokens. Names after AS and names of functions are not columns. */
    const used = (list: Token[], deep = true, inCall = false): Ref[] => {
      const refs: Ref[] = [];
      for (let at = 0; at < list.length; at++) {
        const token = list[at];
        if (token.kind === "group") {
          if (done.has(token)) continue;
          if (is(token.inner![0], "select", "with")) { done.add(token); if (deep) refs.push(...[...query(token.inner!, sources, false).values()].flat()); }
          else refs.push(...used(token.inner!, deep, at > 0 && list[at - 1].kind === "word" && !is(list[at - 1], "in", "and", "or", "not", "on", "where", "by", "then", "else", "when")));
          continue;
        }
        if (is(token, "as")) { at++; continue; }
        if ((!named(token) && !(soft(list, at, inCall) && !dot(list[at + 1]))) || done.has(token)) continue;
        if (dot(list[at + 1])) {
          const parts = [token.text];
          while (dot(list[at + 1]) && list[at + 2]) { at += 2; parts.push(list[at].text); }
          if (list[at + 1]?.kind === "group") continue; // schema.function(...)
          if (parts.at(-1) !== "*") refs.push(...lookup(parts.at(-2)!, parts.at(-1)!));
          continue;
        }
        if (list[at + 1]?.kind === "group") continue;
        if (list[at + 1]?.text === "=" && list[at + 2]?.text === ">") continue; // make_interval(mins => 5)
        refs.push(...lookup(null, token.text));
      }
      return refs;
    };
    const read = (refs: Ref[]) => { for (const r of refs) byName.get(r.table)?.reads.add(r.column); };

    // the list of SELECT
    const fields = new Map<string, Ref[]>(), begin = body.findIndex((t) => is(t, "select"));
    let end = body.findIndex((t, n) => n > begin && is(t, "from"));
    if (end === -1) end = body.length;
    if (begin !== -1) {
      for (const item of commas(body.slice(begin + 1, end))) {
        while (is(item[0], "distinct", "all") || (is(item[0], "top") && item.splice(0, 1))) item.splice(0, 1); // SELECT TOP 5 a
        const cut = item.findIndex((t) => is(t, "as")), words = item.filter((t) => !is(t, "distinct", "all"));
        if (words.at(-1)?.text === "*") {
          const owner = words.length >= 3 ? words.at(-3)!.text : null;
          for (const source of owner ? [sources.get(owner.toLowerCase())] : own) {
            if (!source) continue;
            if ("real" in source) { if (top) result.everything.push(source.real); fields.set(`*${source.real}`, []); }
            else for (const [k, v] of source.fields) fields.set(k, v);
          }
          continue;
        }
        const last = item.at(-1), before = item.at(-2);
        // MAX(id) newest, without AS
        const label = cut === -1 && item.length > 1 && last && named(last) && before && !dot(before) && (before.kind !== "symbol") && !(before.kind === "word" && !named(before) && !is(before, "end", "null", "true", "false"));
        const refs = used(cut !== -1 ? item.slice(0, cut) : label ? item.slice(0, -1) : item);
        read(refs);
        if (last && (named(last) || last.kind === "text" || (last.kind === "word" && cut === item.length - 2) || SOFT.has(last.text.toLowerCase()))) fields.set(last.text.replace(/^'|'$/g, ""), refs);
      }
    }
    // SET a = ..., b = ...
    const set = body.findIndex((t) => is(t, "set"));
    const written = own.find((s) => "real" in s && byName.get(s.real)?.action === verb) as { real: string } | undefined;
    if (set !== -1) {
      let stop = body.findIndex((t, n) => n > set && is(t, "where", "from", "returning", "output"));
      if (stop === -1) stop = body.length;
      if (verb === "update" && !is(body[0], "merge")) read(used(body.slice(1, set))); // UPDATE a JOIN b ON ... SET
      for (const item of commas(body.slice(set + 1, stop))) {
        const equals = item.findIndex((t) => t.text === "="), column = item[equals - 1];
        if (equals > 0 && column && written) byName.get(written.real)!.writes.add(column.text);
        if (equals > 0) read(used(item.slice(equals + 1)));
      }
      read(used(body.slice(stop)));
    }
    if (verb === "create" && written) { // INSERT INTO t (a, b)
      const list = body.slice(0, begin === -1 ? undefined : begin).find((t, n, all) => t.kind === "group" && !is(t.inner![0], "select") && !all.slice(0, n).some((x) => is(x, "values")));
      for (const token of list?.inner ?? []) if (token.kind === "name" || named(token)) byName.get(written.real)!.writes.add(token.text);
      if (list) done.add(list);
    }
    if (is(body[0], "merge")) {
      const insert = body.findIndex((t, n) => n > 0 && is(t, "insert")), group = insert > 0 ? body[insert + 1] : undefined;
      if (written && group?.kind === "group") for (const token of group.inner!) if (named(token)) byName.get(written.real)!.writes.add(token.text);
      read(used(body.slice(0, body.findIndex((t) => is(t, "when")))));
    }
    if (verb === "read" || verb === "delete" || (verb === "create" && begin !== -1)) {
      // ORDER BY total: a name from the list of SELECT, not a column
      const rest = body.slice(begin === -1 ? 0 : end), names = new Set([...fields].filter(([k, refs]) => !refs.some((r) => r.column === k)).map(([k]) => k));
      const order = rest.findIndex((t) => is(t, "order", "group", "having"));
      read(used(order === -1 ? rest : rest.slice(0, order)));
      if (order !== -1) read(used(rest.slice(order).filter((t, n, all) => !(named(t) && names.has(t.text) && !dot(all[n - 1]) && !dot(all[n + 1])))));
    }

    // a.x = b.y tells how two tables belong together
    for (let at = 0; at + 6 < body.length; at++) {
      const [a, , x, equals, b, , y] = body.slice(at, at + 7);
      if (!named(a) || !dot(body[at + 1]) || equals?.text !== "=" || !named(b) || !dot(body[at + 5])) continue;
      const left = lookup(a.text, x.text), right = lookup(b.text, y.text);
      if (left.length === 1 && right.length === 1 && left[0].table !== right[0].table) result.joins.push([left[0], right[0]]);
    }
    return fields;
  };

  for (const statement of split(tokenize(sql), [";"])) {
    const fields = query(statement, new Map(), true);
    if (fields.size) result.fields = new Map([...fields].filter(([k]) => !k.startsWith("*")));
  }
  result.tables = result.tables.filter((t) => t.name.toLowerCase() !== "dual"); // SELECT 1 FROM dual
  return result;
}

function split(tokens: Token[], at: string[]): Token[][] {
  const result: Token[][] = [[]];
  for (const token of tokens) if (is(token, ...at) || (token.kind === "symbol" && at.includes(token.text))) result.push([]); else result.at(-1)!.push(token);
  return result.filter((r) => r.length);
}
const commas = (tokens: Token[]): Token[][] => split(tokens, [","]);

/** The clause that a comma belongs to. Only commas after FROM separate tables. */
function lastClause(tokens: Token[], at: number): string {
  for (let i = at - 1; i >= 0; i--) if (is(tokens[i], "update", "from", "select", "where", "on", "set", "group", "order", "values", "into", "having")) return tokens[i].text.toLowerCase();
  return "";
}

export interface Ddl { table: string; create?: boolean; drop?: boolean; to?: string; add: { name: string; type: string; nullable: boolean; references: Ref | null }[]; remove: string[]; rename: [string, string][] }

/** CREATE TABLE, ALTER TABLE and DROP TABLE, as they stand in migrations and in schema dumps. */
export function readDdl(sql: string): Ddl[] {
  const result: Ddl[] = [];
  for (const statement of split(tokenize(sql), [";"])) {
    const word = (at: number, ...w: string[]) => is(statement[at], ...w), table = statement.findIndex((t) => is(t, "table"));
    if (table < 1 || table > 3 || !word(0, "create", "alter", "drop")) continue;
    let at = table + 1;
    while (word(at, "if", "not", "exists", "only")) at++;
    const name = () => { let last = statement[at++]?.text ?? ""; while (dot(statement[at])) { last = statement[at + 1]?.text ?? ""; at += 2; } return last; };
    const change: Ddl = { table: name(), add: [], remove: [], rename: [] };
    if (!change.table) continue;
    result.push(change);
    if (word(0, "drop")) { change.drop = true; continue; }
    const column = (item: Token[]) => {
      const column = is(item[0], "key", "index") && item[2]?.kind !== "group"; // PostgreSQL does not quote a column that is named "key"
      if (!item[0] || item[0].kind === "group" || (!column && is(item[0], "constraint", "primary", "unique", "foreign", "index", "key", "check", "fulltext", "spatial", "exclude", "like", "period"))) return;
      const to = item.findIndex((t) => is(t, "references")), target = to > 0 ? item.slice(to + 1).filter((t) => t.kind !== "symbol") : [], group = target.findIndex((t) => t.kind === "group");
      change.add.push({ name: item[0].text, type: item[1]?.text.toLowerCase() ?? "", nullable: !item.some((t, i) => is(t, "not") && is(item[i + 1], "null")) && !item.some((t) => is(t, "primary")),
        references: group > 0 ? { table: target[group - 1].text, column: target[group].inner![0]?.text ?? "id" } : null });
    };
    if (word(0, "create")) { change.create = true; for (const item of commas(statement.slice(at).find((t) => t.kind === "group")?.inner ?? [])) column(item); continue; }
    for (const item of commas(statement.slice(at))) {
      const rest = item.slice(1).filter((t, i) => !(i === 0 && is(t, "column"))).filter((t) => !is(t, "if", "exists") && !(is(t, "not") && is(item[item.indexOf(t) + 1], "exists")));
      if (is(item[0], "add")) { if (rest[0]?.kind === "group") commas(rest[0].inner!).forEach(column); else column(rest); }
      if (is(item[0], "drop") && rest[0] && !is(rest[0], "constraint", "primary", "foreign", "index", "key")) change.remove.push(rest[0].text);
      if (is(item[0], "rename")) { if (is(rest[0], "to") && rest[1]) change.to = rest[1].text; else if (is(rest[1], "to") && rest[2]) change.rename.push([rest[0].text, rest[2].text]); }
    }
  }
  return result;
}
