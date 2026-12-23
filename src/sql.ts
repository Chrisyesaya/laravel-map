// Which tables and columns does a piece of SQL touch? Works for the dialects of SQL Server, PostgreSQL
// and MySQL. Parts that PHP fills in while running are marked with HOLE and skipped.
export const HOLE = "\u0001";

export interface Ref { table: string; column: string }
export interface SqlTable { name: string; place: string; reads: Set<string>; writes: Set<string>; action: "read" | "create" | "update" | "delete" }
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
}

interface Token { kind: "word" | "name" | "symbol" | "text" | "hole" | "group"; text: string; inner?: Token[] }

const RESERVED = new Set(`select from where and or not in is null like ilike between exists case when then else end as on join inner left right full outer cross apply lateral
group by order having limit offset fetch next rows row only top distinct all any union except intersect with recursive insert into values update set delete returning
asc desc nulls first last over partition true false cast convert try_convert try_cast interval date time timestamp varchar nvarchar char int integer bigint numeric decimal text float real boolean bit datetime datetime2 uuid json jsonb
nolock conflict do nothing using escape collate within percent ties materialized filter default output inserted deleted merge matched target source ignore duplicate key if begin commit max for update share
day month year hour minute second dayofyear quarter week weekday current_date current_timestamp preceding following unbounded current range at zone array`.split(/\s+/));

function tokenize(sql: string): Token[] {
  const pattern = /\s+|--[^\n]*|\/\*[\s\S]*?\*\/|(N?'(?:[^']|'')*')|\[([^\]]+)\]|"((?:[^"]|"")+)"|`([^`]+)`|(\u0001)|([\p{L}_#@][\p{L}\p{N}_$#@]*)|(\d+(?:\.\d+)?)|(::\s*\w+(?:\s*\(\d+(?:,\s*\d+)?\))?(?:\[\])?)|(.)/gsu;
  const root: Token[] = [], stack = [root];
  for (const m of sql.matchAll(pattern)) {
    const top = stack.at(-1)!;
    if (m[1] !== undefined) top.push({ kind: "text", text: m[1] });
    else if (m[2] ?? m[3] ?? m[4]) top.push({ kind: "name", text: (m[2] ?? m[3] ?? m[4]).replaceAll('""', '"') });
    else if (m[5]) top.push({ kind: "hole", text: HOLE });
    else if (m[6]) top.push({ kind: "word", text: m[6] });
    else if (m[7]) top.push({ kind: "text", text: m[7] });
    else if (m[9] === "(") { const inner: Token[] = []; top.push({ kind: "group", text: "(", inner }); stack.push(inner); }
    else if (m[9] === ")") { if (stack.length > 1) stack.pop(); }
    else if (m[9]) top.push({ kind: "symbol", text: m[9] });
  }
  return root;
}

const is = (token: Token | undefined, ...words: string[]): boolean => token?.kind === "word" && words.includes(token.text.toLowerCase());
const named = (token: Token | undefined): boolean => token?.kind === "name" || (token?.kind === "word" && !RESERVED.has(token.text.toLowerCase()) && !/^[@#]?@/.test(token.text));
const dot = (token: Token | undefined): boolean => token?.kind === "symbol" && token.text === ".";

type Source = { real: string } | { fields: Map<string, Ref[]> };

export function readSql(sql: string): Sql {
  const result: Sql = { tables: [], fields: new Map(), everything: [], joins: [], verb: "other", holes: sql.includes(HOLE) };
  const byName = new Map<string, SqlTable>();
  const table = (parts: string[], action: SqlTable["action"]): string => {
    const name = parts.at(-1)!, found = byName.get(name);
    if (found) { if (found.action === "read") found.action = action; return name; }
    const made: SqlTable = { name, place: parts.slice(0, -1).filter(Boolean).join("."), reads: new Set(), writes: new Set(), action };
    byName.set(name, made);
    result.tables.push(made);
    return name;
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
        sources.set(name.toLowerCase(), { fields: query(tokens[i].inner!, sources, false) });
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
    const verb = is(body[0], "insert") ? "create" : is(body[0], "update") ? "update" : is(body[0], "delete") ? "delete" : is(body[0], "merge") ? "update" : "read";
    if (top && result.verb === "other" && (verb !== "read" || is(body[0], "select"))) result.verb = verb;

    // -- tables and their short names
    let expects = false, target = verb !== "read";
    for (let at = 0; at < body.length; at++) {
      const token = body[at];
      if (is(token, "from", "join", "into", "apply", "using") || (at === 0 && is(token, "update", "merge"))) { expects = true; continue; }
      if (is(token, "where", "set", "on", "group", "order", "having", "values", "limit", "select")) { expects = false; continue; }
      if (token.text === "," && expects === false && lastClause(body, at) === "from") { expects = true; continue; }
      if (!expects) continue;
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
        if (body[at + 1]?.kind === "group" && !(target && verb === "create")) { expects = false; continue; } // a function that returns rows
        for (const t of body.slice(from, at + 1)) done.add(t);
        const known = parts.length === 1 ? sources.get(label.toLowerCase()) : undefined;
        source = known && !("real" in known) ? known : { real: table(parts, target ? verb : "read") };
      }
      expects = false;
      if (!source) { target = false; continue; }
      if (is(body[at + 1], "as")) at++;
      if (named(body[at + 1])) { at++; label = body[at].text; done.add(body[at]); }
      if (is(body[at + 1], "with") && body[at + 2]?.kind === "group") at += 2; // WITH (NOLOCK)
      sources.set(label.toLowerCase(), source);
      if ("real" in source) sources.set(source.real.toLowerCase(), source);
      own.push(source);
      target = false;
    }

    // -- columns
    const single = own.length === 1 ? own[0] : null;
    const lookup = (owner: string | null, column: string): Ref[] => {
      const source = owner === null ? single : sources.get(owner.toLowerCase());
      if (!source) return [];
      if ("real" in source) return [{ table: source.real, column }];
      return source.fields.get(column) ?? [...source.fields].find(([k]) => k.toLowerCase() === column.toLowerCase())?.[1] ?? [];
    };
    /** Columns used in these tokens. Names after AS and names of functions are not columns. */
    const used = (list: Token[], deep = true): Ref[] => {
      const refs: Ref[] = [];
      for (let at = 0; at < list.length; at++) {
        const token = list[at];
        if (token.kind === "group") {
          if (done.has(token)) continue;
          if (is(token.inner![0], "select", "with")) { done.add(token); if (deep) refs.push(...[...query(token.inner!, sources, false).values()].flat()); }
          else refs.push(...used(token.inner!));
          continue;
        }
        if (is(token, "as")) { at++; continue; }
        if (!named(token) || done.has(token)) continue;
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
        const refs = used(cut === -1 ? item : item.slice(0, cut)), last = item.at(-1);
        read(refs);
        if (last && (named(last) || last.kind === "text")) fields.set(last.text.replace(/^'|'$/g, ""), refs);
      }
    }
    // SET a = ..., b = ...
    const set = body.findIndex((t) => is(t, "set"));
    const written = own.find((s) => "real" in s && byName.get(s.real)?.action === verb) as { real: string } | undefined;
    if (set !== -1) {
      let stop = body.findIndex((t, n) => n > set && is(t, "where", "from", "returning", "output"));
      if (stop === -1) stop = body.length;
      for (const item of commas(body.slice(set + 1, stop))) {
        const equals = item.findIndex((t) => t.text === "="), column = item[equals - 1];
        if (equals > 0 && column && written) byName.get(written.real)!.writes.add(column.text);
        if (equals > 0) read(used(item.slice(equals + 1)));
      }
      read(used(body.slice(stop)));
    }
    if (verb === "create" && written) { // INSERT INTO t (a, b)
      const list = body.slice(0, begin === -1 ? undefined : begin).find((t) => t.kind === "group" && !is(t.inner![0], "select"));
      for (const token of list?.inner ?? []) if (token.kind === "name" || named(token)) byName.get(written.real)!.writes.add(token.text);
      if (list) done.add(list);
    }
    if (verb === "read" || verb === "delete") read(used(body.slice(begin === -1 ? 0 : end)));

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
  for (let i = at - 1; i >= 0; i--) if (is(tokens[i], "from", "select", "where", "on", "set", "group", "order", "values", "into", "having")) return tokens[i].text.toLowerCase();
  return "";
}
