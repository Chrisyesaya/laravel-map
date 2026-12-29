// Code that lives in the database itself: views, triggers, procedures and functions, as far as migrations and schema
// dumps make them. What only exists on a server is not known here, and the map says so where it is used.
import { readSql, type Sql } from "./sql.ts";

export type Change = "create" | "update" | "delete";
export interface Stored {
  kind: "view" | "trigger" | "procedure" | "function"; name: string; file: string; line: number;
  /** For a trigger: the table that it watches, and after which changes. */
  on?: string; when?: Change[];
  body: string;
}
/** The statements in a body, the procedures and functions that it calls, and whether some of it is put together while running. */
export interface Body { statements: Sql[]; calls: string[]; dark: boolean }

const NAME = "(?:[`\"\\[]?[\\w$]+[`\"\\]]?\\s*\\.\\s*)*[`\"\\[]?([\\w$#]+)[`\"\\]]?";
const HEAD = new RegExp(`\\b(create(?:\\s+or\\s+(?:replace|alter))?|alter|drop)\\s+(?:(?:definer\\s*=\\s*\\S+|sql\\s+security\\s+\\w+|algorithm\\s*=\\s*\\w+|temp(?:orary)?|recursive|constraint|materialized)\\s+)*(view|trigger|procedure|proc|function)\\s+(?:if\\s+(?:not\\s+)?exists\\s+)?${NAME}`, "gi");
const EVENT: Record<string, Change> = { insert: "create", update: "update", delete: "delete" };

/** The same SQL with its comments gone and its texts empty, so that a word in them is not taken for code. */
const bare = (sql: string): string => sql.replace(/--[^\n]*|\/\*(?!!)[\s\S]*?\*\/|'(?:[^']|'')*'/g, (m) => (m.startsWith("'") ? "''" : " "));

/** Each CREATE, ALTER and DROP of something that is kept in the database, in the order in which they stand. */
export function readStored(sql: string): (Omit<Stored, "file" | "line"> & { drop: boolean })[] {
  if (!/\b(view|trigger|proc|procedure|function)\b/i.test(sql)) return [];
  const code = sql.replace(/--[^\n]*|\/\*(?!!)[\s\S]*?\*\//g, " "), heads = [...code.matchAll(HEAD)];
  return heads.flatMap((head, i): (Omit<Stored, "file" | "line"> & { drop: boolean })[] => {
    const kind = head[2].toLowerCase().replace(/^proc$/, "procedure") as Stored["kind"], name = head[3], rest = code.slice(head.index + head[0].length, heads[i + 1]?.index);
    if (/^drop/i.test(head[1])) return [{ kind, name, body: "", drop: true }];
    const start = kind === "trigger" ? /\bfor\s+each\s+(?:row|statement)\b|\bas\b|\bbegin\b|\bexecute\s+(?:function|procedure)\b/i.exec(rest) : /\bas\b|\bbegin\b|\$\w*\$/i.exec(rest);
    if (!start) return kind === "trigger" || kind === "view" ? [] : [{ kind, name, body: rest, drop: false }];
    const body = rest.slice(start.index + (/^(as|for)/i.test(start[0]) ? start[0].length : 0)), before = rest.slice(0, start.index);
    if (/^alter/i.test(head[1]) && !body.trim()) return [];
    if (kind !== "trigger") return [{ kind, name, body, drop: false }];
    const on = new RegExp(`\\bon\\s+${NAME}`, "i").exec(before)?.[1], when = [...new Set([...before.replace(/\bof\b[^]*?(?=\bon\b)/i, " ").matchAll(/\b(insert|update|delete)\b/gi)].map((m) => EVENT[m[1].toLowerCase()]))];
    return on ? [{ kind, name, on, when, body, drop: false }] : [];
  });
}

/** The names behind EXEC, CALL and PERFORM. */
export function calledIn(sql: string): string[] {
  const code = bare(sql);
  return [...code.matchAll(new RegExp(`(?:^|[;{\\s])(?:exec|execute|call|perform)\\s+(?:(?:function|procedure)\\s+)?(?:@\\w+\\s*=\\s*)?(?!immediate\\b|as\\b|from\\b|where\\b|and\\b|on\\b|sp_executesql\\b)${NAME}`, "gi"))].map((m) => m[1]).filter((n) => !/^(sp_executesql|sp_getapplock|sp_releaseapplock|sp_set_session_context)$/i.test(n));
}

/** What the body of a trigger, procedure or function does. Statements that are cut off by "(" stay together. */
export function readBody(body: string): Body {
  const code = body.replace(/\$\w*\$/g, " ").replace(/\binto\s+[\w@, ]+?\s+(?=from\b)/gi, " "), parts: string[] = [];
  let depth = 0, from = 0;
  for (const m of code.matchAll(/'(?:[^']|'')*'|[();]|\n(?=\s*(?:select|insert|update|delete|merge|with)\b)/gi)) {
    if (m[0] === "(") depth++; else if (m[0] === ")") depth--;
    else if (!m[0].startsWith("'") && (depth <= 0 || m[0] === ";")) { parts.push(code.slice(from, m.index)); from = m.index + 1; depth = 0; }
  }
  parts.push(code.slice(from));
  const statements = parts.flatMap((part) => { const at = part.replace(/'(?:[^']|'')*'/g, (t) => "'".repeat(t.length)).search(/\b(select|insert|update|delete|merge|with|replace|truncate)\b/i); return at < 0 ? [] : [readSql(part.slice(at))]; });
  return { statements: statements.filter((s) => s.tables.length), calls: calledIn(body), dark: /\bsp_executesql\b|\bexecute\s+immediate\b|\bexec(ute)?\s*\(|\bprepare\s+\w+\s+from\b|\bexecute\s+(format\s*\(|')/i.test(body) };
}
