#!/usr/bin/env node

// src/cli.ts
import { statSync as statSync2, writeFileSync } from "node:fs";
import { basename as basename2, resolve as resolve2 } from "node:path";
import { parseArgs } from "node:util";

// src/project.ts
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, posix, relative, resolve } from "node:path";
import phpParser from "php-parser";
var parser = new phpParser.Engine({
  parser: { extractDoc: false, php8: true, version: "8.5", suppressErrors: false },
  ast: { withPositions: true, withSource: true }
});
var grammar = parser.parser;
var className = grammar.read_class_name_reference;
var item = grammar.read_expr_item;
grammar.read_class_name_reference = function(...given) {
  if (this.token !== "(") return className.apply(this, given);
  const name = this.next().read_expr();
  if (this.expect(")")) this.next();
  return name;
};
grammar.read_expr_item = function(...given) {
  if (this.token !== this.tok.T_CLONE) return item.apply(this, given);
  const node = this.node("clone");
  if (this.next().token !== "(") return node(this.handleDereferencable(this.read_variable(false, false)), null);
  const what = this.next().read_expr(), changed = this.token === "," && this.next().token !== ")" ? this.read_expr() : null;
  if (this.token === ",") this.next();
  if (this.expect(")")) this.next();
  return node(changed ? what : this.handleDereferencable(what), changed);
};
var SKIP = /* @__PURE__ */ new Set(["vendor", "node_modules", "storage", ".git", "public", "bootstrap/cache"]);
function text(name) {
  const found = typeof name === "string" ? name : name?.name;
  return typeof found === "string" ? found : "";
}
var Project = class {
  root;
  files = [];
  classes = /* @__PURE__ */ new Map();
  /** Functions outside classes, by their full name in lower case. */
  functions = /* @__PURE__ */ new Map();
  /** Files that could not be read, with the reason. They are reported, not ignored. */
  broken = [];
  constructor(root) {
    this.root = root;
    if (!existsSync(join(root, "routes")) || !existsSync(join(root, "composer.json"))) {
      throw new Error(`${root} is not a Laravel project: it needs composer.json and a routes folder.`);
    }
    for (const place of ["app", "routes", "database/migrations", "bootstrap", "src", "Modules", "modules", "config/auth.php", ...this.autoloaded()]) {
      const path2 = join(root, place);
      if (place.endsWith(".php")) {
        if (existsSync(path2)) this.open(path2, local(root, path2));
      } else this.walk(path2);
    }
  }
  /** Folders and files that composer.json loads, such as "domain/" or "helpers.php". */
  autoloaded() {
    let composer;
    try {
      composer = JSON.parse(readFileSync(join(this.root, "composer.json"), "utf8"));
    } catch (error) {
      this.broken.push({ path: "composer.json", reason: error.message });
      return [];
    }
    const { "psr-4": spaces, classmap, files } = composer?.autoload ?? {};
    return [Object.values(spaces ?? {}), classmap, files].flat(3).filter((p) => typeof p === "string" && !relative(this.root, resolve(this.root, p)).startsWith("..") && !/^(database|tests|vendor)\b/.test(p));
  }
  /** The text that a piece of code stands for: a literal, a constant, a class name or these joined. Null when it is only known while running. */
  literal(file, node, vars = /* @__PURE__ */ new Map(), klass = null) {
    if (isString(node)) return node.value;
    const deeper = (n, k = klass) => this.literal(file, n, vars, k);
    const all = (parts) => {
      const texts2 = parts.map((p) => deeper(p));
      return texts2.includes(null) ? null : texts2.join("");
    };
    switch (node?.kind) {
      case "number":
        return String(node.value);
      case "encapsed":
        return all(node.value);
      case "encapsedpart":
        return deeper(node.expression);
      case "bin":
        return node.type === "." ? all([node.left, node.right]) : null;
      case "variable": {
        const held = vars.get(node.name);
        return held && held !== node ? deeper(held) : null;
      }
      case "propertylookup": {
        const owner = klass ?? [...this.classes.values()].find((k) => k.file === file)?.name;
        const held = node.what.kind === "variable" && node.what.name === "this" && owner ? this.property(owner, text(node.offset)) : null;
        return held ? this.literal(file, held, /* @__PURE__ */ new Map(), owner) : null;
      }
      case "magic":
        return node.value === "__DIR__" ? posix.dirname(`/${file.path}`) : null;
      case "staticlookup": {
        const name = ["selfreference", "staticreference"].includes(node.what.kind) || ["self", "static"].includes(text(node.what)) ? klass : this.resolve(file, node.what);
        if (!name) return null;
        if (text(node.offset) === "class") return name;
        for (const owner of this.ancestry(name)) for (const statement of owner.node.body) {
          const found = statement.kind === "classconstant" && statement.constants.find((c) => text(c.name) === text(node.offset));
          if (found) return this.literal(owner.file, found.value, /* @__PURE__ */ new Map(), owner.name);
        }
        return null;
      }
      case "call": {
        const name = text(node.what), given = args(node);
        if (name === "base_path") return given[0] ? all(given)?.replace(/^\/?/, "/") ?? null : "/";
        if (name === "app_path") return given[0] ? all(given)?.replace(/^\/?/, "/app/") ?? null : "/app";
        if (name === "dirname") return given[1] ? null : posix.dirname(deeper(given[0]) ?? "/");
        const made = node.what.kind === "propertylookup" && text(node.what.offset) === "getTable" && node.what.what.kind === "new" ? node.what.what.what : null;
        return made?.kind === "name" ? this.tableOf(this.resolve(file, made)) : null;
      }
      default:
        return null;
    }
  }
  /** The table of a model: what it says itself, or else what Laravel makes of its name. */
  tableOf(klass) {
    const node = this.property(klass, "table"), owner = this.classes.get(klass);
    return (node && owner ? this.literal(owner.file, node, /* @__PURE__ */ new Map(), klass) : null) ?? plural(snake(klass.split("\\").at(-1)));
  }
  folders = /* @__PURE__ */ new Set();
  walk(folder) {
    if (!existsSync(folder)) return;
    const real = realpathSync(folder);
    if (this.folders.has(real)) return;
    this.folders.add(real);
    for (const name of readdirSync(folder).sort()) {
      const path2 = join(folder, name), place = local(this.root, path2);
      if (SKIP.has(name) || SKIP.has(place)) continue;
      let found;
      try {
        found = statSync(path2);
      } catch {
        this.broken.push({ path: place, reason: "it is a link to nowhere, or may not be read" });
        continue;
      }
      if (found.isDirectory()) this.walk(path2);
      else if (name.endsWith(".php") && !name.endsWith(".blade.php")) this.open(path2, place);
    }
  }
  seen = /* @__PURE__ */ new Set();
  open(path2, place) {
    if (this.seen.has(place)) return;
    this.seen.add(place);
    let source2, tree;
    try {
      source2 = readFileSync(path2, "utf8");
      tree = parser.parseCode(source2, place);
    } catch (error) {
      this.broken.push({ path: place, reason: error.code ?? error.message });
      return;
    }
    const file = { path: place, namespace: "", uses: /* @__PURE__ */ new Map(), tree, source: source2 };
    this.files.push(file);
    const scan = (nodes) => {
      for (const node of nodes) {
        if (node.kind === "namespace") {
          file.namespace = node.name;
          scan(node.children);
        }
        if (node.kind === "function") this.functions.set(`${file.namespace ? `${file.namespace}\\` : ""}${text(node.name)}`.toLowerCase(), { file, node });
        if (node.kind === "if" && node.body?.children) scan(node.body.children);
        if (node.kind === "usegroup" && (node.type === null || node.type === "function")) {
          for (const item2 of node.items) {
            const full = (node.name ? `${node.name}\\` : "") + item2.name;
            file.uses.set(text(item2.alias) || full.split("\\").at(-1), full.replace(/^\\/, ""));
          }
        }
        if (["class", "interface", "trait", "enum"].includes(node.kind)) this.addClass(file, node);
      }
    };
    scan(tree.children);
  }
  /** A class without a name, as in "new class { ... }", known by where it stands. */
  unnamed(file, node) {
    const { line, column } = node.loc.start, name = `class@${file.path}:${line}:${column}`;
    if (!this.classes.has(name)) this.classes.set(name, { ...this.asClass(file, node, name), short: "class" });
    return name;
  }
  addClass(file, node) {
    const short2 = text(node.name), name = file.namespace ? `${file.namespace}\\${short2}` : short2;
    this.classes.set(name, this.asClass(file, node, name));
  }
  asClass(file, node, name) {
    const list = (items) => (items ?? []).map((n) => this.resolve(file, n));
    return {
      name,
      short: name.split("\\").at(-1),
      file,
      node,
      parent: node.kind === "class" && node.extends ? this.resolve(file, node.extends) : null,
      interfaces: list(node.implements),
      traits: node.body.filter((n) => n.kind === "traituse").flatMap((n) => list(n.traits))
    };
  }
  /** The full name of a class as it is written in this file. */
  resolve(file, node) {
    const written2 = text(node);
    if (written2.startsWith("\\")) return written2.slice(1);
    const [first, ...rest] = written2.split("\\");
    const used = file.uses.get(first);
    if (used) return [used, ...rest].join("\\");
    return file.namespace ? `${file.namespace}\\${written2}` : written2;
  }
  /** A class and everything it extends, as far as the project contains it. */
  ancestry(name) {
    const result = [];
    for (let next = this.classes.get(name); next && !result.includes(next); next = next.parent ? this.classes.get(next.parent) : void 0) result.push(next);
    return result;
  }
  is(name, short2) {
    const line = this.ancestry(name);
    return line.some((k) => k.short === short2 || k.parent?.split("\\").at(-1) === short2);
  }
  /** The traits of a class, also those that its traits use. */
  traits(klass, seen = /* @__PURE__ */ new Set()) {
    for (const name of klass.traits) {
      const trait = this.classes.get(name);
      if (trait && !seen.has(trait)) {
        seen.add(trait);
        this.traits(trait, seen);
      }
    }
    return [...seen];
  }
  methods = /* @__PURE__ */ new Map();
  /** The method that runs, looked up in the class, its traits and its parents. */
  method(name, method) {
    const wanted = method.toLowerCase(), key = `${name}::${wanted}`;
    const known = this.methods.get(key);
    if (known !== void 0) return known;
    let found = null;
    search: for (const klass of this.ancestry(name)) {
      const other = klass.node.body.filter((n) => n.kind === "traituse").flatMap((n) => n.adaptations ?? []).find((a2) => a2.kind === "traitalias" && text(a2.as).toLowerCase() === wanted);
      for (const owner of [klass, ...this.traits(klass)]) {
        const asked = other && owner !== klass ? text(other.method).toLowerCase() : wanted;
        const node = owner.node.body.find((n) => n.kind === "method" && text(n.name).toLowerCase() === asked);
        if (node?.body) {
          found = { owner, node };
          break search;
        }
      }
    }
    this.methods.set(key, found);
    return found;
  }
  /** Whether a class says "public $name" itself. */
  declares(name, property) {
    return this.ancestry(name).flatMap((k) => [k, ...this.traits(k)]).some((klass) => klass.node.body.some((n) => n.kind === "propertystatement" && n.properties.some((p) => text(p.name) === property)));
  }
  /** The value of a property with a default, such as $table or $fillable. */
  property(name, property) {
    for (const klass of this.ancestry(name).flatMap((k) => [k, ...this.traits(k)])) {
      for (const statement of klass.node.body) {
        if (statement.kind !== "propertystatement") continue;
        const found = statement.properties.find((p) => text(p.name) === property);
        if (found) return found.value;
      }
    }
    return null;
  }
};
var local = (root, path2) => relative(root, path2).replaceAll("\\", "/");
function* walk(node) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item2 of node) yield* walk(item2);
    return;
  }
  if (node.kind) yield node;
  for (const [key, value] of Object.entries(node)) if (key !== "loc" && value && typeof value === "object") yield* walk(value);
}
var isString = (node) => node?.kind === "string" || node?.kind === "nowdoc";
var strings = (node) => (node?.kind === "array" ? node.items.map((i) => i?.value) : [node]).filter(isString).map((n) => n.value);
var args = (call) => (call.arguments ?? []).map((a2) => a2.kind === "namedargument" ? a2.value : a2);
function chain(node) {
  const calls = [];
  let at = node;
  while (at?.kind === "call" && ["propertylookup", "nullsafepropertylookup", "staticlookup"].includes(at.what.kind)) {
    calls.unshift({ name: text(at.what.offset), args: args(at), node: at });
    if (at.what.kind === "staticlookup") return { root: at.what.what, calls };
    at = at.what.what;
  }
  return { root: at, calls };
}
var IRREGULAR = { person: "people", child: "children", man: "men", woman: "women", mouse: "mice", datum: "data", index: "indices", matrix: "matrices" };
var UNCOUNTED = /* @__PURE__ */ new Set(["equipment", "information", "news", "series", "species", "feedback", "metadata", "sheep", "fish", "police"]);
function plural(word) {
  const [, head, last2] = /^(.*?)([^_]+)$/.exec(word) ?? ["", "", word];
  if (UNCOUNTED.has(last2)) return word;
  if (IRREGULAR[last2]) return head + IRREGULAR[last2];
  if (/[^aeiou]y$/.test(last2)) return `${head}${last2.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/.test(last2)) return `${head}${last2}es`;
  return `${head}${last2}s`;
}
function singular(word) {
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(ses|xes|zes|ches|shes)$/.test(word)) return word.slice(0, -2);
  return word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}
var snake = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").toLowerCase();
var studly = (name) => name.split(/[_-]/).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join("");

// src/schema.ts
import { existsSync as existsSync2, readdirSync as readdirSync2, readFileSync as readFileSync2 } from "node:fs";
import { join as path, posix as posix2 } from "node:path";

// src/sql.ts
var HOLE = "";
var RESERVED = new Set(`select from where and or not in is null like ilike between exists case when then else end as on join inner left right full outer cross apply lateral
group by order having limit offset fetch next rows row only top distinct all any union except intersect with recursive insert replace into values update set delete returning
asc desc nulls first last over partition true false cast convert try_convert try_cast interval date time timestamp varchar nvarchar char int integer bigint numeric decimal text float real boolean bit datetime datetime2 uuid json jsonb
nolock force conflict do nothing using escape collate within percent ties materialized default output inserted deleted merge matched ignore duplicate key if begin commit max for update share
day month year hour minute second dayofyear quarter week weekday current_date current_timestamp preceding following unbounded current range at zone array`.split(/\s+/));
var SOFT = new Set("date time timestamp text json uuid char year month day hour minute second week quarter key first last next rows range only percent share zone output default filter".split(" "));
function tokenize(sql) {
  const pattern = /\s+|--[^\n]*|\/\*[\s\S]*?\*\/|(N?'(?:[^']|'')*')|\[([^\]]+)\]|"((?:[^"]|"")+)"|`([^`]+)`|(\u0001)|([\p{L}_#@][\p{L}\p{N}_$#@]*)|(\d+(?:\.\d+)?)|(::\s*\w+(?:\s*\(\d+(?:,\s*\d+)?\))?(?:\[\])?)|(.)/gsu;
  const root = [], stack = [root];
  for (const m of sql.matchAll(pattern)) {
    const top = stack.at(-1);
    if (m[1] !== void 0) top.push({ kind: "text", text: m[1] });
    else if (m[2] ?? m[3] ?? m[4]) top.push({ kind: "name", text: (m[2] ?? m[3] ?? m[4]).replaceAll('""', '"') });
    else if (m[5]) top.push({ kind: "hole", text: HOLE });
    else if (m[6]) top.push({ kind: "word", text: m[6] });
    else if (m[7]) top.push({ kind: "text", text: m[7] });
    else if (m[9] === "(") {
      const inner = [];
      top.push({ kind: "group", text: "(", inner });
      stack.push(inner);
    } else if (m[9] === ")") {
      if (stack.length > 1) stack.pop();
    } else if (m[9]) top.push({ kind: "symbol", text: m[9] });
  }
  return root;
}
var is = (token, ...words) => token?.kind === "word" && words.includes(token.text.toLowerCase());
var named = (token) => token?.kind === "name" || token?.kind === "word" && !RESERVED.has(token.text.toLowerCase()) && !/^[@#]?@/.test(token.text);
function soft(list, at, inCall) {
  const token = list[at], before = list[at - 1], after = list[at + 1];
  if (token.kind !== "word" || !SOFT.has(token.text.toLowerCase()) || after?.kind === "group" || after?.kind === "text" || before?.kind === "text" || is(before, "as", "at", "time", "nulls", "fetch", "interval", "primary", "over", "for", "top", "offset", "partition")) return false;
  if (inCall && at === 0 && (after?.text === "," || is(after, "from"))) return false;
  return !after || after.kind === "symbol" || is(after, "as", "from", "is", "in", "not", "like", "ilike", "between", "and", "or", "asc", "desc", "where", "group", "order", "then", "else", "end", "limit", "union", "having");
}
var dot = (token) => token?.kind === "symbol" && token.text === ".";
var READ = /* @__PURE__ */ new Map();
function readSql(sql) {
  const known = READ.get(sql), result = known ?? parse(sql);
  if (!known) {
    if (READ.size > 5e3) READ.clear();
    READ.set(sql, result);
  }
  return result;
}
function parse(sql) {
  const result = { tables: [], fields: /* @__PURE__ */ new Map(), everything: [], joins: [], verb: "other", holes: sql.includes(HOLE), missing: false };
  const byName = /* @__PURE__ */ new Map();
  const table = (parts, action) => {
    const name = parts.at(-1), place = parts.slice(0, -1).filter(Boolean).join(".");
    const far = (t) => {
      const [a2, b] = [t.place, place].map((p) => p.toLowerCase().split(".").filter(Boolean).reverse());
      return a2.some((part, i) => b[i] && b[i] !== part);
    };
    const found = result.tables.find((t) => t.name === name && !far(t));
    if (found) {
      if (found.action === "read") found.action = action;
      return found.id;
    }
    const made = { id: byName.has(name) ? `${place}:${name}` : name, name, place, reads: /* @__PURE__ */ new Set(), writes: /* @__PURE__ */ new Set(), action };
    byName.set(made.id, made);
    result.tables.push(made);
    return made.id;
  };
  const query = (tokens, outer, top) => {
    const sources = new Map(outer), own = [], done = /* @__PURE__ */ new Set();
    let i = 0;
    if (is(tokens[0], "with")) {
      i = is(tokens[1], "recursive") ? 2 : 1;
      while (i < tokens.length) {
        const name = tokens[i].text;
        while (i < tokens.length && !is(tokens[i], "as")) i++;
        while (i < tokens.length && tokens[i].kind !== "group") i++;
        if (!tokens[i]) break;
        const key = name.toLowerCase();
        sources.set(key, { fields: /* @__PURE__ */ new Map() });
        const names = tokens[i - 2]?.kind === "group" ? tokens[i - 2].inner.filter(named).map((t) => t.text) : null, made = query(tokens[i].inner, sources, false);
        sources.set(key, { fields: names ? new Map([...made.values()].map((refs, n) => [names[n] ?? "", refs])) : made });
        i++;
        if (tokens[i]?.text !== ",") break;
        i++;
      }
    }
    const body = tokens.slice(i), pieces = split(body, ["union", "except", "intersect"]);
    if (pieces.length > 1) {
      const all = pieces.map((p) => query(is(p[0], "all") ? p.slice(1) : p, sources, top));
      return all.reduce((a2, b) => {
        for (const [k, v] of b) a2.set(k, [...a2.get(k) ?? [], ...v]);
        return a2;
      });
    }
    if (is(body[0], "truncate")) {
      const from2 = is(body[1], "table") ? 2 : 1, parts = body.slice(is(body[from2], "only") ? from2 + 1 : from2).filter(named).map((t) => t.text);
      if (parts.length) table(parts, "delete");
      return /* @__PURE__ */ new Map();
    }
    const verb = is(body[0], "insert", "replace") ? "create" : is(body[0], "update") ? "update" : is(body[0], "delete") ? "delete" : is(body[0], "merge") ? "update" : "read";
    if (top && result.verb === "other" && (verb !== "read" || is(body[0], "select"))) result.verb = verb;
    const first = verb === "update" || verb === "delete" ? body[1] : void 0, clause = body.findIndex((t, n) => n > 1 && is(t, "from"));
    let short2 = null;
    if (first && named(first) && !dot(body[2]) && clause > 0 && !is(body[0], "merge")) {
      for (let at = clause + 1; at < body.length && !is(body[at], "where"); at++) {
        if (body[at].text.toLowerCase() === first.text.toLowerCase() && named(body[at - 1]?.text.toLowerCase() === "as" ? body[at - 2] : body[at - 1])) short2 = first.text.toLowerCase();
      }
      if (short2) done.add(first);
    }
    let expects = false, target = verb !== "read" && !short2, into = false;
    for (let at = 0; at < body.length; at++) {
      const token = body[at];
      if (is(token, "from", "join", "into", "apply", "using") || at === 0 && is(token, "update", "merge") && !short2) {
        expects = true;
        into = verb === "read" && is(token, "into");
        continue;
      }
      if (is(token, "where", "set", "on", "group", "order", "having", "values", "limit", "select")) {
        expects = false;
        continue;
      }
      if (token.text === "," && expects === false && ["from", "update"].includes(lastClause(body, at))) {
        expects = true;
        continue;
      }
      if (!expects) continue;
      if (token.kind === "hole" && dot(body[at + 1])) {
        at++;
        continue;
      }
      if (token.kind === "hole") {
        result.missing = true;
        expects = false;
        continue;
      }
      if (is(token, "lateral", "only", "top", "as") || token.kind === "text") continue;
      let source2 = null, label = "";
      if (token.kind === "group") {
        const first2 = token.inner[0];
        if (is(first2, "select", "with")) {
          source2 = { fields: query(token.inner, sources, false) };
          done.add(token);
        } else if (first2?.kind === "group" || named(first2)) {
          body.splice(at, 1, ...token.inner);
          at--;
          continue;
        }
      } else if (named(token)) {
        const parts = [token.text], from2 = at;
        while (dot(body[at + 1])) {
          at++;
          if (dot(body[at + 1])) {
            parts.push("");
            continue;
          }
          at++;
          if (body[at]) parts.push(body[at].text);
        }
        label = parts.at(-1);
        if (body[at + 1]?.kind === "group" && !(target && verb === "create")) {
          expects = false;
          for (const t of body.slice(from2, at + 1)) done.add(t);
          const as = body[at + 2 + (is(body[at + 2], "as") ? 1 : 0)];
          if (named(as)) {
            done.add(as);
            sources.set(as.text.toLowerCase(), { fields: /* @__PURE__ */ new Map() });
          }
          continue;
        }
        for (const t of body.slice(from2, at + 1)) done.add(t);
        const known = parts.length === 1 ? sources.get(label.toLowerCase()) : void 0;
        source2 = known && !("real" in known) ? known : label.startsWith("#") || label.startsWith("@") ? { fields: /* @__PURE__ */ new Map() } : { real: table(parts, target ? verb : into ? "create" : "read") };
      }
      expects = false;
      if (!source2) {
        target = false;
        continue;
      }
      if (is(body[at + 1], "as")) at++;
      if (named(body[at + 1])) {
        at++;
        label = body[at].text;
        done.add(body[at]);
      }
      if (is(body[at + 1], "with") && body[at + 2]?.kind === "group") at += 2;
      sources.set(label.toLowerCase(), source2);
      if (short2 === label.toLowerCase() && "real" in source2) byName.get(source2.real).action = verb;
      if (is(body[at + 1], "force", "use", "ignore") && is(body[at + 2], "index", "key")) {
        done.add(body[at + 2]);
        if (body[at + 3]) done.add(body[at + 3]);
        at += 3;
      }
      if ("real" in source2) sources.set(source2.real.toLowerCase(), source2);
      own.push(source2);
      target = false;
    }
    const from = own.filter((s) => !("real" in s) || byName.get(s.real).action !== "create");
    const single = from.length === 1 ? from[0] : own.length === 1 ? own[0] : null;
    const lookup = (owner, column) => {
      if (owner === void 0 || !column) return [];
      const source2 = owner === null ? single : sources.get(owner.toLowerCase());
      if (!source2) return [];
      if ("real" in source2) return [{ table: source2.real, column }];
      return source2.fields.get(column) ?? [...source2.fields].find(([k]) => k.toLowerCase() === column.toLowerCase())?.[1] ?? [];
    };
    const used = (list, deep = true, inCall = false) => {
      const refs = [];
      for (let at = 0; at < list.length; at++) {
        const token = list[at];
        if (token.kind === "group") {
          if (done.has(token)) continue;
          if (is(token.inner[0], "select", "with")) {
            done.add(token);
            if (deep) refs.push(...[...query(token.inner, sources, false).values()].flat());
          } else refs.push(...used(token.inner, deep, at > 0 && list[at - 1].kind === "word" && !is(list[at - 1], "in", "and", "or", "not", "on", "where", "by", "then", "else", "when")));
          continue;
        }
        if (is(token, "as")) {
          at++;
          continue;
        }
        if (!named(token) && !(soft(list, at, inCall) && !dot(list[at + 1])) || done.has(token)) continue;
        if (dot(list[at + 1])) {
          const parts = [token.text];
          while (dot(list[at + 1]) && list[at + 2]) {
            at += 2;
            parts.push(list[at].text);
          }
          if (list[at + 1]?.kind === "group") continue;
          if (parts.at(-1) !== "*") refs.push(...lookup(parts.at(-2), parts.at(-1)));
          continue;
        }
        if (list[at + 1]?.kind === "group") continue;
        if (list[at + 1]?.text === "=" && list[at + 2]?.text === ">") continue;
        refs.push(...lookup(null, token.text));
      }
      return refs;
    };
    const read2 = (refs) => {
      for (const r of refs) byName.get(r.table)?.reads.add(r.column);
    };
    const fields = /* @__PURE__ */ new Map(), begin = body.findIndex((t) => is(t, "select"));
    let end = body.findIndex((t, n) => n > begin && is(t, "from"));
    if (end === -1) end = body.length;
    if (begin !== -1) {
      for (const item2 of commas(body.slice(begin + 1, end))) {
        while (is(item2[0], "distinct", "all") || is(item2[0], "top") && item2.splice(0, 1)) item2.splice(0, 1);
        const cut = item2.findIndex((t) => is(t, "as")), words = item2.filter((t) => !is(t, "distinct", "all"));
        if (words.at(-1)?.text === "*") {
          const owner = words.length >= 3 ? words.at(-3).text : null;
          for (const source2 of owner ? [sources.get(owner.toLowerCase())] : own) {
            if (!source2) continue;
            if ("real" in source2) {
              if (top) result.everything.push(source2.real);
              fields.set(`*${source2.real}`, []);
            } else for (const [k, v] of source2.fields) fields.set(k, v);
          }
          continue;
        }
        const last2 = item2.at(-1), before = item2.at(-2);
        const label = cut === -1 && item2.length > 1 && last2 && named(last2) && before && !dot(before) && before.kind !== "symbol" && !(before.kind === "word" && !named(before) && !is(before, "end", "null", "true", "false"));
        const refs = used(cut !== -1 ? item2.slice(0, cut) : label ? item2.slice(0, -1) : item2);
        read2(refs);
        if (last2 && (named(last2) || last2.kind === "text" || SOFT.has(last2.text.toLowerCase()))) fields.set(last2.text.replace(/^'|'$/g, ""), refs);
      }
    }
    const set = body.findIndex((t) => is(t, "set"));
    const written2 = own.find((s) => "real" in s && byName.get(s.real)?.action === verb);
    if (set !== -1) {
      let stop = body.findIndex((t, n) => n > set && is(t, "where", "from", "returning", "output"));
      if (stop === -1) stop = body.length;
      if (verb === "update" && !is(body[0], "merge")) read2(used(body.slice(1, set)));
      for (const item2 of commas(body.slice(set + 1, stop))) {
        const equals = item2.findIndex((t) => t.text === "="), column = item2[equals - 1];
        if (equals > 0 && column && written2) byName.get(written2.real).writes.add(column.text);
        if (equals > 0) read2(used(item2.slice(equals + 1)));
      }
      read2(used(body.slice(stop)));
    }
    if (verb === "create" && written2) {
      const list = body.slice(0, begin === -1 ? void 0 : begin).find((t, n, all) => t.kind === "group" && !is(t.inner[0], "select") && !all.slice(0, n).some((x) => is(x, "values")));
      for (const token of list?.inner ?? []) if (token.kind === "name" || named(token)) byName.get(written2.real).writes.add(token.text);
      if (list) done.add(list);
    }
    if (is(body[0], "merge")) {
      const insert = body.findIndex((t, n) => n > 0 && is(t, "insert")), group = insert > 0 ? body[insert + 1] : void 0;
      if (written2 && group?.kind === "group") {
        for (const token of group.inner) if (named(token)) byName.get(written2.real).writes.add(token.text);
      }
      read2(used(body.slice(0, body.findIndex((t) => is(t, "when")))));
    }
    if (verb === "read" || verb === "delete" || verb === "create" && begin !== -1) {
      const rest = body.slice(begin === -1 ? 0 : end), names = new Set([...fields].filter(([k, refs]) => !refs.some((r) => r.column === k)).map(([k]) => k));
      const order = rest.findIndex((t) => is(t, "order", "group", "having"));
      read2(used(order === -1 ? rest : rest.slice(0, order)));
      if (order !== -1) read2(used(rest.slice(order).filter((t, n, all) => !(named(t) && names.has(t.text) && !dot(all[n - 1]) && !dot(all[n + 1])))));
    }
    for (let at = 0; at + 6 < body.length; at++) {
      const [a2, , x, equals, b, , y] = body.slice(at, at + 7);
      if (!named(a2) || !dot(body[at + 1]) || equals?.text !== "=" || !named(b) || !dot(body[at + 5])) continue;
      const left = lookup(a2.text, x.text), right = lookup(b.text, y.text);
      if (left.length === 1 && right.length === 1 && left[0].table !== right[0].table) result.joins.push([left[0], right[0]]);
    }
    return fields;
  };
  for (const statement of split(tokenize(sql), [";"])) {
    const fields = query(statement, /* @__PURE__ */ new Map(), true);
    if (fields.size) result.fields = new Map([...fields].filter(([k]) => !k.startsWith("*")));
  }
  return result;
}
function split(tokens, at) {
  const result = [[]];
  for (const token of tokens) if (is(token, ...at) || token.kind === "symbol" && at.includes(token.text)) result.push([]);
  else result.at(-1).push(token);
  return result.filter((r) => r.length);
}
var commas = (tokens) => split(tokens, [","]);
function lastClause(tokens, at) {
  for (let i = at - 1; i >= 0; i--) if (is(tokens[i], "update", "from", "select", "where", "on", "set", "group", "order", "values", "into", "having")) return tokens[i].text.toLowerCase();
  return "";
}
function readDdl(sql) {
  const result = [];
  for (const statement of split(tokenize(sql), [";"])) {
    const word = (at2, ...w) => is(statement[at2], ...w), table = statement.findIndex((t) => is(t, "table"));
    if (table < 1 || table > 3 || !word(0, "create", "alter", "drop")) continue;
    let at = table + 1;
    while (word(at, "if", "not", "exists", "only")) at++;
    const name = () => {
      let last2 = statement[at++]?.text ?? "";
      while (dot(statement[at])) {
        last2 = statement[at + 1]?.text ?? "";
        at += 2;
      }
      return last2;
    };
    const change = { table: name(), add: [], remove: [], rename: [] };
    if (!change.table) continue;
    result.push(change);
    if (word(0, "drop")) {
      change.drop = true;
      continue;
    }
    const column = (item2) => {
      const column2 = is(item2[0], "key", "index") && item2[2]?.kind !== "group";
      if (!item2[0] || item2[0].kind === "group" || !column2 && is(item2[0], "constraint", "primary", "unique", "foreign", "index", "key", "check", "fulltext", "spatial", "exclude", "like", "period")) return;
      const to = item2.findIndex((t) => is(t, "references")), target = to > 0 ? item2.slice(to + 1).filter((t) => t.kind !== "symbol") : [], group = target.findIndex((t) => t.kind === "group");
      change.add.push({
        name: item2[0].text,
        type: item2[1]?.text.toLowerCase() ?? "",
        nullable: !item2.some((t, i) => is(t, "not") && is(item2[i + 1], "null")) && !item2.some((t) => is(t, "primary")),
        references: group > 0 ? { table: target[group - 1].text, column: target[group].inner[0]?.text ?? "id" } : null
      });
    };
    if (word(0, "create")) {
      change.create = true;
      for (const item2 of commas(statement.slice(at).find((t) => t.kind === "group")?.inner ?? [])) column(item2);
      continue;
    }
    for (const item2 of commas(statement.slice(at))) {
      const rest = item2.slice(1).filter((t, i) => !(i === 0 && is(t, "column"))).filter((t) => !is(t, "if", "exists") && !(is(t, "not") && is(item2[item2.indexOf(t) + 1], "exists")));
      if (is(item2[0], "add")) {
        if (rest[0]?.kind === "group") commas(rest[0].inner).forEach(column);
        else column(rest);
      }
      if (is(item2[0], "drop") && rest[0] && !is(rest[0], "constraint", "primary", "foreign", "index", "key")) change.remove.push(rest[0].text);
      if (is(item2[0], "rename")) {
        if (is(rest[0], "to") && rest[1]) change.to = rest[1].text;
        else if (is(rest[1], "to") && rest[2]) change.rename.push([rest[0].text, rest[2].text]);
      }
    }
  }
  return result;
}

// src/schema.ts
var TYPES = {
  id: "bigint",
  bigIncrements: "bigint",
  increments: "integer",
  foreignId: "bigint",
  unsignedBigInteger: "bigint",
  foreignUuid: "uuid",
  foreignUlid: "ulid",
  unsignedInteger: "integer",
  unsignedTinyInteger: "tinyint",
  unsignedSmallInteger: "smallint",
  dateTime: "datetime",
  longText: "text",
  mediumText: "text",
  jsonb: "json"
};
var OTHER = /* @__PURE__ */ new Set([
  "index",
  "unique",
  "primary",
  "fullText",
  "spatialIndex",
  "foreign",
  "dropForeign",
  "dropIndex",
  "dropUnique",
  "dropPrimary",
  "dropConstrainedForeignId",
  "engine",
  "charset",
  "collation",
  "comment",
  "temporary",
  "renameIndex",
  "rawIndex",
  "after"
]);
var Tables = class extends Map {
  /** The connection that is used when the code names none. Null when the project does not say. */
  usual = null;
  others = /* @__PURE__ */ new Map();
  key(name, connection = "", place = "") {
    if (this.has(name) && name.includes(":")) return name;
    if (connection === this.usual) connection = "";
    for (const key2 of [name, ...this.others.get(name) ?? []]) {
      const found = this.get(key2);
      if (!found) continue;
      const near = found.connection === connection || this.usual === null && (!found.connection || !connection);
      const [a2, b] = [found.path, place].map((p) => p.toLowerCase().split(".").filter(Boolean).reverse());
      if (!near || !a2.every((part, i) => !b[i] || b[i] === part)) continue;
      if (b.length > a2.length) found.path = place;
      if (connection) found.connection = connection;
      return key2;
    }
    const first = this.get(name);
    if (!first) return name;
    const key = `${first.connection !== connection ? connection || "usual" : place}:${name}`, list = this.others.get(name) ?? [];
    if (!list.includes(key)) this.others.set(name, [...list, key]);
    return key;
  }
  /** The table with this key, which is not looked for by connection again. */
  at(key) {
    return this.get(key) ?? this.known(key);
  }
  /** The table, which is added when the code uses one that no migration makes. */
  known(name, connection = "", place = "") {
    const key = this.key(name, connection, place), found = this.get(key);
    if (found) return found;
    const made = { name: key, columns: /* @__PURE__ */ new Map(), file: "", line: 0, inferred: true, connection: connection === this.usual ? "" : connection, path: place };
    this.set(key, made);
    return made;
  }
};
function usualConnection(root) {
  const read2 = (name2) => {
    const file = path(root, name2);
    return existsSync2(file) ? readFileSync2(file, "utf8") : "";
  };
  const name = /^\s*DB_CONNECTION\s*=\s*["']?([\w-]+)/m.exec(read2(".env.example"))?.[1] ?? /['"]default['"]\s*=>\s*(?:env\(\s*['"]\w+['"]\s*,\s*)?['"]([\w-]+)['"]/.exec(read2("config/database.php"))?.[1] ?? null;
  return name === "sqlite" ? null : name;
}
function readSchema(project) {
  const tables = new Tables(), problems = [];
  tables.usual = usualConnection(project.root);
  const plain3 = (sql, connection, file, line) => {
    for (const change of readDdl(sql)) {
      const key = tables.key(change.table, connection);
      if (change.drop) {
        tables.delete(key);
        continue;
      }
      if (change.create && !tables.has(key)) tables.set(key, { name: key, columns: /* @__PURE__ */ new Map(), file, line, connection, path: "" });
      const table = tables.get(key);
      if (!table) continue;
      for (const c of change.add) table.columns.set(c.name, { name: c.name, type: c.type, nullable: c.nullable, references: c.references && { ...c.references, onDelete: null } });
      for (const name of change.remove) table.columns.delete(name);
      for (const [from, to] of change.rename) table.columns = renamed(table.columns, from, to);
      if (change.to) {
        tables.delete(key);
        table.name = change.to;
        tables.set(change.to, table);
      }
    }
  };
  const dumps = path(project.root, "database/schema");
  for (const name of existsSync2(dumps) ? readdirSync2(dumps).sort() : []) {
    if (/\.(sql|dump)$/.test(name)) plain3(readFileSync2(path(dumps, name), "utf8"), "", `database/schema/${name}`, 1);
  }
  for (const file of project.files.filter((f) => f.path.startsWith("database/migrations/") || /\/[Mm]igrations\//.test(f.path))) {
    for (const klass of walk(file.tree)) {
      if (klass.kind !== "class") continue;
      const method = (name) => klass.body.find((n) => n.kind === "method" && text(n.name) === name);
      const own = klass.body.filter((n) => n.kind === "propertystatement").flatMap((n) => n.properties).find((p) => text(p.name) === "connection")?.value;
      const usual = isString(own) ? own.value : "", open = /* @__PURE__ */ new Set();
      const visit = (node, vars) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          for (const child of node) visit(child, vars);
          return;
        }
        const say = (n) => project.literal(file, n, vars);
        if (node.kind === "assign" && node.left.kind === "variable") vars.set(node.left.name, node.right);
        if (node.kind === "foreach") {
          const { source: source2 } = node, asked = source2.kind === "call", place = asked ? source2.what : source2, name = place.kind === "propertylookup" && place.what.name === "this" ? text(place.offset) : "";
          const list = !name ? null : asked ? [...walk(method(name)?.body ?? [])].find((n) => n.kind === "return")?.expr : klass.body.filter((n) => n.kind === "propertystatement").flatMap((n) => n.properties).find((p) => text(p.name) === name)?.value;
          for (const inner of rounds(list ? { ...node, source: list } : node, vars)) visit(node.body, inner);
          return;
        }
        if (node.kind === "call") {
          const { root, calls } = chain(node), facade = text(root).split("\\").at(-1), line = node.loc.start.line;
          const connection = calls[0]?.name === "connection" ? say(calls[0].args[0]) ?? usual : usual, call = calls[0]?.name === "connection" ? calls[1] : calls[0];
          if (root?.name === "this" && calls.length === 1) {
            const helper = method(calls[0].name);
            if (helper?.body && !open.has(helper)) {
              open.add(helper);
              visit(helper.body, new Map(helper.arguments.map((p, i) => [text(p.name), calls[0].args[i] ?? p.value])));
              open.delete(helper);
              return;
            }
          }
          if (facade === "DB" && call && ["statement", "unprepared"].includes(call.name)) {
            const sql = say(call.args[0]);
            if (sql) plain3(sql, connection, file.path, line);
            return;
          }
          if (facade === "Schema" && call && ["create", "table", "drop", "dropIfExists", "rename", "dropColumns"].includes(call.name)) {
            const { name: verb, args: given } = call, written2 = say(given[0]);
            if (written2 === null) {
              problems.push({ text: `Schema::${verb} uses a table name that is not written out`, file: file.path, line });
              return;
            }
            const [name, ...place] = written2.split(".").reverse(), key = tables.key(name, connection, place.reverse().join("."));
            if (verb === "create") tables.set(key, { name: key, columns: /* @__PURE__ */ new Map(), file: file.path, line, connection: connection === tables.usual ? "" : connection, path: place.join(".") });
            if (verb === "drop" || verb === "dropIfExists") tables.delete(key);
            const table = tables.get(key), build = given.at(-1);
            if (verb === "rename") {
              const next = say(given[1]);
              if (next && table) {
                tables.delete(key);
                table.name = tables.key(next, connection);
                tables.set(table.name, table);
              }
            }
            if (verb === "dropColumns") for (const n of given.slice(1).flatMap(strings)) table?.columns.delete(n);
            if ((verb === "create" || verb === "table") && (build?.kind === "closure" || build?.kind === "arrowfunc")) {
              if (table) blueprint(project, table, build, vars, problems, file);
              else problems.push({ text: `Schema::table changes ${name}, which no migration creates`, file: file.path, line });
            }
            return;
          }
        }
        for (const [key, value] of Object.entries(node)) if (key !== "loc" && value && typeof value === "object") visit(value, vars);
      };
      visit(method("up")?.body, /* @__PURE__ */ new Map());
    }
  }
  return { tables, problems };
}
function rounds(node, vars) {
  const list = node.source.kind === "variable" ? vars.get(node.source.name) : node.source;
  if (list?.kind !== "array") return [new Map(vars)];
  return list.items.filter(Boolean).map((item2) => {
    const inner = new Map(vars);
    if (node.key?.kind === "variable" && item2.key) inner.set(node.key.name, item2.key);
    if (node.value.kind === "variable") inner.set(node.value.name, item2.value);
    return inner;
  });
}
var renamed = (columns, from, to) => new Map([...columns].map(([key, column]) => key === from ? [to, { ...column, name: to }] : [key, column]));
function blueprint(project, table, closure, vars, problems, file) {
  const variable = text(closure.arguments[0]?.name);
  const add2 = (name, type, nullable = false) => table.columns.set(name, { name, type, nullable, references: null });
  const seen = /* @__PURE__ */ new Set();
  const visit = function* (node, inner) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) yield* visit(child, inner);
      return;
    }
    if (node.kind === "foreach") {
      for (const round of rounds(node, inner)) {
        seen.clear();
        yield* visit(node.body, round);
      }
      return;
    }
    if (node.kind) yield [node, inner];
    for (const [key, value] of Object.entries(node)) if (key !== "loc" && value && typeof value === "object") yield* visit(value, inner);
  };
  for (const [node, inner] of visit(closure.body, vars)) {
    if (node.kind !== "call" || seen.has(node)) continue;
    const { root, calls } = chain(node);
    for (const call of calls) seen.add(call.node);
    if (root?.kind !== "variable" || root.name !== variable || !calls.length) continue;
    const [{ name: verb, args: given }, ...rest] = calls;
    const has = (method) => rest.find((c) => c.name === method);
    const rule = has("onDelete")?.args[0], says = isString(rule) ? rule.value.toLowerCase() : "";
    const onDelete = has("cascadeOnDelete") || says === "cascade" ? "cascade" : has("nullOnDelete") || says === "set null" ? "null" : null;
    const first = verb === "foreignIdFor" ? null : project.literal(file, given[0], inner);
    const model = verb === "foreignIdFor" || verb === "dropForeignIdFor" ? project.literal(file, given[0], inner) : null;
    if (verb === "timestamps" || verb === "nullableTimestamps" || verb === "timestampsTz") {
      add2("created_at", "timestamp", true);
      add2("updated_at", "timestamp", true);
    } else if (verb === "softDeletes" || verb === "softDeletesTz") add2(first ?? "deleted_at", "timestamp", true);
    else if (verb === "rememberToken") add2("remember_token", "string", true);
    else if (/morphs$/i.test(verb) && !verb.startsWith("drop") && first) {
      add2(`${first}_type`, "string", /nullable/.test(verb));
      add2(`${first}_id`, "bigint", /nullable/.test(verb));
    } else if (verb === "renameColumn" && first && isString(given[1])) table.columns = renamed(table.columns, first, given[1].value);
    else if (verb === "dropMorphs" && first) {
      table.columns.delete(`${first}_type`);
      table.columns.delete(`${first}_id`);
    } else if (verb === "dropConstrainedForeignId" && first) table.columns.delete(first);
    else if (verb === "dropRememberToken") table.columns.delete("remember_token");
    else if (verb === "dropColumn") for (const name of given.flatMap(strings)) table.columns.delete(name);
    else if (verb === "dropTimestamps") {
      table.columns.delete("created_at");
      table.columns.delete("updated_at");
    } else if (verb === "dropSoftDeletes") table.columns.delete("deleted_at");
    else if (verb === "foreign" && first) {
      const target = has("on")?.args[0], key = has("references")?.args[0], column = table.columns.get(first);
      if (column && isString(target)) column.references = { table: target.value, column: isString(key) ? key.value : "id", onDelete };
    } else if (!OTHER.has(verb) && !verb.startsWith("drop")) {
      const name = verb === "addColumn" ? project.literal(file, given[1], inner) : model ? isString(given[1]) ? given[1].value : `${snake(model.split("\\").at(-1))}_id` : first ?? { id: "id", uuid: "uuid", ulid: "ulid", ipAddress: "ip_address", macAddress: "mac_address" }[verb] ?? null;
      if (!name) {
        problems.push({ text: `A column of ${table.name} has a name that is not written out`, file: file.path, line: node.loc.start.line });
        continue;
      }
      if (has("change") && table.columns.has(name)) {
        table.columns.get(name).nullable ||= Boolean(has("nullable"));
        continue;
      }
      add2(name, verb === "addColumn" ? first ?? "" : model ? "bigint" : TYPES[verb] ?? verb, Boolean(has("nullable")));
      const on = has("on")?.args[0], key = has("references")?.args[0];
      if (isString(on)) table.columns.get(name).references = { table: on.value, column: isString(key) ? key.value : "id", onDelete };
      const constrained = has("constrained");
      if (constrained) {
        const target = isString(constrained.args[0]) ? constrained.args[0].value : model ? project.tableOf(model) : plural(name.replace(/_id$/, ""));
        table.columns.get(name).references = { table: target, column: isString(constrained.args[1]) ? constrained.args[1].value : "id", onDelete };
      }
    }
  }
}
var BASES = /^Illuminate\\Foundation\\Auth\\User$|\\(Model|Pivot|MorphPivot|Authenticatable)$/;
var RELATIONS = /* @__PURE__ */ new Set(["hasOne", "hasMany", "belongsTo", "belongsToMany", "hasOneThrough", "hasManyThrough", "morphOne", "morphMany", "morphToMany", "morphedByMany", "morphTo"]);
function readModels(project) {
  const models = /* @__PURE__ */ new Map();
  for (const klass of project.classes.values()) {
    if (klass.node.kind !== "class" || klass.node.isAbstract || !project.ancestry(klass.name).some((k) => k.parent && BASES.test(k.parent))) continue;
    const literal = (name) => {
      const node = project.property(klass.name, name);
      return isString(node) ? node.value : null;
    };
    const guarded = project.property(klass.name, "guarded");
    models.set(klass.name, {
      klass,
      hidden: strings(project.property(klass.name, "hidden")),
      table: project.tableOf(klass.name),
      connection: literal("connection") ?? "",
      events: dispatched(project, klass),
      hooks: [],
      scopes: [],
      key: literal("primaryKey") ?? "id",
      fillable: strings(project.property(klass.name, "fillable")),
      guarded: guarded ? strings(guarded) : null,
      softDeletes: project.ancestry(klass.name).some((k) => [k, ...project.traits(k)].some((o) => o.traits.some((t) => t.endsWith("\\SoftDeletes")))),
      relations: /* @__PURE__ */ new Map(),
      observers: observed(project, klass)
    });
  }
  for (const model of models.values()) {
    for (const klass of project.ancestry(model.klass.name).flatMap((k) => [k, ...project.traits(k)])) {
      for (const node of klass.node.body) {
        if (node.kind !== "method" || !node.body) continue;
        if (/^boot/.test(text(node.name))) booted(project, model, klass, node);
        const found = relation(project, klass, text(node.name), node, models, model);
        if (found && !model.relations.has(found.name)) model.relations.set(found.name, found);
      }
    }
  }
  for (const model of models.values()) {
    for (const klass of [model.klass, ...project.traits(model.klass)]) for (const attribute of (klass.node.attrGroups ?? []).flatMap((g) => g.attrs)) {
      if (attribute.name.split("\\").at(-1) === "ScopedBy") {
        for (const n of walk(attribute.args)) if (n.kind === "staticlookup") scopeClass(project, model, project.resolve(klass.file, n.what));
      }
    }
  }
  for (const file of project.files) {
    for (const node of walk(file.tree)) {
      if (node.kind !== "call" || node.what.kind !== "staticlookup" || text(node.what.offset) !== "observe") continue;
      const model = models.get(project.resolve(file, node.what.what));
      for (const item2 of args(node).flatMap((a2) => a2.kind === "array" ? a2.items.map((i) => i.value) : [a2])) {
        if (model && item2.kind === "staticlookup") model.observers.push(project.resolve(file, item2.what));
      }
    }
  }
  return models;
}
function dispatched(project, klass) {
  const list = project.property(klass.name, "dispatchesEvents");
  return new Map((list?.kind === "array" ? list.items : []).filter((i) => isString(i?.key) && i.value.kind === "staticlookup").map((i) => [i.key.value, project.resolve(klass.file, i.value.what)]));
}
var HOOKS = /* @__PURE__ */ new Set(["retrieved", "creating", "created", "updating", "updated", "saving", "saved", "deleting", "deleted", "restoring", "restored", "forceDeleting", "forceDeleted"]);
function booted(project, model, klass, method) {
  for (const node of walk(method.body)) {
    if (node.kind !== "call" || node.what.kind !== "staticlookup" || !["staticreference", "selfreference"].includes(node.what.what.kind)) continue;
    const name = text(node.what.offset), given = args(node);
    const last2 = given.at(-1), inner = last2?.kind === "call" ? args(last2)[0] : last2;
    if (HOOKS.has(name) && (inner?.kind === "closure" || inner?.kind === "arrowfunc")) model.hooks.push({ event: name, file: klass.file, klass, node: inner });
    if (name === "observe") {
      for (const n of walk(given)) if (n.kind === "staticlookup") model.observers.push(project.resolve(klass.file, n.what));
    }
    if (name !== "addGlobalScope") continue;
    if (last2?.kind === "closure" || last2?.kind === "arrowfunc") model.scopes.push({ file: klass.file, klass, node: last2 });
    if (last2?.kind === "new" && last2.what.kind === "name") scopeClass(project, model, project.resolve(klass.file, last2.what));
  }
}
function scopeClass(project, model, name) {
  const found = project.method(name, "apply");
  if (found) model.scopes.push({ file: found.owner.file, klass: found.owner, node: found.node });
}
function observed(project, klass) {
  return (klass.node.attrGroups ?? []).flatMap((g) => g.attrs).filter((a2) => a2.name.split("\\").at(-1) === "ObservedBy").flatMap((a2) => [...walk(a2.args)]).filter((n) => n.kind === "staticlookup").map((n) => project.resolve(klass.file, n.what));
}
function relation(project, klass, name, method, models, own) {
  for (const node of walk(method.body)) {
    if (node.kind !== "call") continue;
    const { root, calls } = chain(node), first = calls[0];
    if (root?.kind !== "variable" || root.name !== "this" || !first || !RELATIONS.has(first.name)) continue;
    const given = ordered(first.node, first.name), known = (n) => project.literal(klass.file, n, /* @__PURE__ */ new Map(), klass.name);
    const target = known(given[0]) ?? "", other = models.get(target);
    const written2 = given.map((a2) => {
      const value = known(a2);
      return value === null ? "" : models.get(value)?.table ?? value;
    });
    const mine = `${snake(own.klass.short)}_id`, theirs = other ? `${snake(other.klass.short)}_id` : "";
    const base = { name, kind: first.name, model: target, many: /Many/.test(first.name), pivot: null };
    if (first.name === "belongsToMany") {
      return { ...base, keys: [written2[2] || mine, written2[3] || theirs], pivot: other ? written2[1] || [snake(own.klass.short), snake(other.klass.short)].sort().join("_") : null };
    }
    if (first.name === "morphToMany" || first.name === "morphedByMany") {
      const [, morph, table, one2, two] = written2, inverse = first.name === "morphedByMany";
      return { ...base, pivot: table || plural(morph), keys: [`${morph}_type`, one2 || (inverse ? mine : `${morph}_id`), two || (inverse ? `${morph}_id` : theirs)] };
    }
    if (first.name === "hasManyThrough" || first.name === "hasOneThrough") {
      const between = models.get(known(given[1]) ?? "");
      return { ...base, keys: [written2[3] || (between ? `${snake(between.klass.short)}_id` : "")].filter(Boolean), through: between && { table: between.table, keys: [written2[2] || mine, written2[5] || between.key] } };
    }
    if (first.name === "morphTo") {
      const morph = written2[0] || snake(name);
      return { ...base, keys: [written2[1] || `${morph}_type`, written2[2] || `${morph}_id`] };
    }
    if (first.name.startsWith("morph")) return { ...base, keys: [written2[2] || `${written2[1]}_type`, written2[3] || `${written2[1]}_id`] };
    return { ...base, keys: [written2[1] || (first.name === "belongsTo" ? `${snake(name)}_id` : mine)] };
  }
  return null;
}
var ORDER = {
  belongsToMany: ["related", "table", "foreignPivotKey", "relatedPivotKey"],
  morphToMany: ["related", "name", "table", "foreignPivotKey", "relatedPivotKey"],
  morphedByMany: ["related", "name", "table", "foreignPivotKey", "relatedPivotKey"],
  hasManyThrough: ["related", "through", "firstKey", "secondKey", "localKey", "secondLocalKey"],
  hasOneThrough: ["related", "through", "firstKey", "secondKey", "localKey", "secondLocalKey"],
  morphTo: ["name", "type", "id"],
  morphOne: ["related", "name", "type", "id"],
  morphMany: ["related", "name", "type", "id"]
};
function ordered(call, name) {
  const result = [], order = ORDER[name] ?? ["related", "foreignKey"];
  call.arguments.forEach((a2, i) => {
    if (a2.kind !== "namedargument") result[i] = a2;
    else if (order.includes(a2.name)) result[order.indexOf(a2.name)] = a2.value;
  });
  return Array.from(result);
}
var VERBS = /* @__PURE__ */ new Set(["get", "post", "put", "patch", "delete", "options", "any", "match"]);
var RESOURCE = [["GET", "", "index"], ["GET", "/create", "create"], ["POST", "", "store"], ["GET", "/{*}", "show"], ["GET", "/{*}/edit", "edit"], ["PUT", "/{*}", "update"], ["DELETE", "/{*}", "destroy"]];
var SINGLE = [["GET", "", "show"], ["GET", "/edit", "edit"], ["PUT", "", "update"]];
function readRoutes(project) {
  const routes = [], problems = [];
  const own = project.files.filter((f) => /^routes\/|\/[Rr]outes\//.test(f.path) && !/console|channels/.test(f.path));
  const start = (stack, prefix = stack === "api" ? "api" : "") => ({ prefix, middleware: [], without: [], name: "", controller: null, namespace: null, stack, vars: /* @__PURE__ */ new Map() });
  const loaded = /* @__PURE__ */ new Set(), open = [];
  const load = (place, group, from, line) => {
    const path2 = posix2.normalize(place).replace(/^\//, ""), file = project.files.find((f) => f.path === path2);
    loaded.add(path2);
    if (open.includes(path2)) return;
    if (!file) {
      problems.push({ text: `The routes in ${path2} could not be found or read`, file: from.path, line });
      return;
    }
    open.push(path2);
    statements(file, file.tree.children, group);
    open.pop();
  };
  const statements = (file, nodes, group) => {
    for (const node of nodes) {
      if (!node) continue;
      if (node.kind === "namespace" || node.kind === "block") statements(file, node.children, group);
      else if (node.kind === "if") {
        statements(file, [node.body], group);
        if (node.alternate) statements(file, [node.alternate], group);
      } else if (node.kind === "foreach") for (const vars of rounds(node, group.vars)) statements(file, [node.body], { ...group, vars });
      else if (node.kind === "expressionstatement" || node.kind === "return") expression(file, node.expression ?? node.expr, group);
    }
  };
  const expression = (file, node, outer) => {
    const say = (n) => project.literal(file, n, outer.vars), held = (n) => n?.kind === "variable" ? outer.vars.get(n.name) ?? n : n;
    const names = (n) => {
      const list = held(n);
      return (list?.kind === "array" ? list.items.map((i) => i?.value) : [list]).map(say).filter((s) => s !== null);
    };
    if (node?.kind === "assign" && node.left.kind === "variable") {
      outer.vars.set(node.left.name, node.right);
      expression(file, node.right, outer);
      return;
    }
    if (node?.kind === "include") {
      const place = say(node.target);
      if (place) load(place, outer, file, node.loc.start.line);
      return;
    }
    const { root, calls } = chain(node);
    if (!calls.length || text(root).split("\\").at(-1) !== "Route") return;
    const group = { ...outer, middleware: [...outer.middleware], without: [...outer.without], vars: new Map(outer.vars) };
    const at = calls.findIndex((c) => VERBS.has(c.name) || /^(api)?([Rr]esource|[Ss]ingleton)s?$/.test(c.name) || ["group", "view", "redirect", "permanentRedirect", "fallback"].includes(c.name));
    const action = calls[at], line = node.loc.start.line;
    const attributes = (list) => {
      for (const { name, args: given2 } of list) {
        const first = say(given2[0]);
        if (name === "prefix" && first !== null) group.prefix = join2(group.prefix, first);
        if (name === "prefix" && first === null) problems.push({ text: "A route has a prefix that is not written out", file: file.path, line });
        if (name === "middleware") group.middleware.push(...given2.flatMap(names));
        if (name === "withoutMiddleware") group.without.push(...given2.flatMap(names));
        if (name === "can" && first) group.middleware.push(["can:" + first, ...given2.slice(1).map(say).filter((s) => s !== null)].join(","));
        if ((name === "name" || name === "as") && first) group.name += first;
        if (name === "controller" && first) group.controller = first;
        if (name === "namespace" && first === null && given2[0]?.kind !== "nullkeyword") problems.push({ text: "A route has a namespace that is not written out, so its controllers may be others", file: file.path, line });
        if (name === "namespace" && first) group.namespace = [group.namespace, first].filter(Boolean).join("\\");
      }
    };
    attributes(calls.slice(0, at === -1 ? void 0 : at));
    if (!action) return;
    const option = (list, name) => held(list)?.kind === "array" ? held(list).items.find((i) => i?.key?.value === name)?.value : void 0;
    if (action.name === "group") {
      const options = action.args.length > 1 ? action.args[0] : null, body = action.args.at(-1);
      attributes(["prefix", "middleware", "as", "namespace", "controller"].filter((n) => option(options, n)).map((name) => ({ name, args: [option(options, name)], node })));
      if (body?.kind === "closure") statements(file, body.body.children, group);
      else if (body?.kind === "arrowfunc") expression(file, body.body, group);
      else for (const one2 of held(body)?.kind === "array" ? held(body).items.map((i) => i.value) : [body]) {
        const place = say(one2);
        if (place) load(place, group, file, line);
        else problems.push({ text: "A route group is loaded from a place that is not written out", file: file.path, line });
      }
      return;
    }
    const after = calls.slice(at + 1);
    attributes(after);
    const push = (method, uri2, handler2, prefix = group.prefix) => routes.push({ method, uri: `/${join2(prefix, uri2)}`, middleware: group.middleware, without: group.without, stack: group.stack, name: group.name || null, file, line, handler: handler2 });
    if (/resource|singleton/i.test(action.name)) {
      const several2 = /s$/.test(action.name), single = /singleton/i.test(action.name), api = /^api/.test(action.name), options = action.args[several2 ? 1 : 2];
      const list = several2 ? (held(action.args[0])?.items ?? []).map((i) => [i.key, i.value]) : [[action.args[0], action.args[1]]];
      const setting = (name) => [option(options, name), ...after.filter((c) => c.name === name).flatMap((c) => c.args)].filter(Boolean);
      const only = setting("only").flatMap(names), except = setting("except").flatMap(names), has = (name) => after.some((c) => c.name === name) || Boolean(option(options, name));
      const labels = new Map(setting("parameters").flatMap((n) => held(n)?.items ?? []).map((i) => [say(i.key), say(i.value)]));
      const label = (part) => labels.get(part) ?? singular(part).replaceAll("-", "_");
      for (const [name, target2] of list) {
        const written3 = say(name), klass = handler(project, file, target2, group, "");
        if (written3 === null || klass.kind !== "method") {
          problems.push({ text: "A resource route is not written out", file: file.path, line });
          continue;
        }
        const parts = written3.split("."), last2 = parts.at(-1);
        const base = parts.map((p, i) => i < parts.length - 1 ? `${p}/{${label(p)}}` : p).join("/");
        const all = single ? [...SINGLE, ...has("creatable") ? [["GET", "/create", "create"], ["POST", "", "store"]] : [], ...has("creatable") || has("destroyable") ? [["DELETE", "", "destroy"]] : []] : RESOURCE;
        for (const [method, uri2, call] of all) {
          if (api && ["create", "edit"].includes(call) || only.length && !only.includes(call) || except.includes(call)) continue;
          push(method, (has("shallow") && uri2.includes("*") ? last2 : base) + uri2.replace("*", label(last2)), { kind: "method", klass: klass.klass, method: call });
        }
      }
      return;
    }
    if (!VERBS.has(action.name)) return;
    const several = action.name === "match", [uri, given] = several ? action.args.slice(1) : action.args, written2 = say(uri);
    const named2 = held(given)?.kind === "array" && held(given).items.some((i) => isString(i?.key)) ? given : null;
    const target = named2 ? option(named2, "uses") ?? held(named2).items.find((i) => i && !i.key)?.value : given;
    if (named2) attributes(["prefix", "middleware", "as", "namespace", "controller"].filter((n) => option(named2, n)).map((name) => ({ name, args: [option(named2, name)], node })));
    if (written2 === null) {
      problems.push({ text: "A route has an address that is not written out", file: file.path, line });
      return;
    }
    const methods = several ? names(action.args[0]).map((m) => m.toUpperCase()) : [action.name.toUpperCase()];
    for (const method of methods) push(method, written2, handler(project, file, held(target), group));
  };
  const inner = /* @__PURE__ */ new Set();
  for (const file of own) {
    for (const node of walk(file.tree)) {
      const place = node.kind === "include" ? node.target : node.kind === "call" && text(node.what.offset) === "group" ? args(node).at(-1) : null;
      const found = place && project.literal(file, place);
      if (found) inner.add(posix2.normalize(found).replace(/^\//, ""));
    }
  }
  const app = project.files.find((f) => f.path === "bootstrap/app.php");
  for (const node of app ? walk(app.tree) : []) {
    if (node.kind !== "call" || text(node.what.offset) !== "withRouting") continue;
    const given = new Map(node.arguments.filter((a2) => a2.kind === "namedargument").map((a2) => [a2.name, a2.value])), line = node.loc.start.line;
    const files = (name) => {
      const value = given.get(name);
      return value?.kind === "array" ? value.items.map((i) => i.value) : value ? [value] : [];
    };
    for (const stack of ["web", "api"]) for (const one2 of files(stack)) {
      const place = project.literal(app, one2);
      if (place) load(place, start(stack, stack === "api" ? project.literal(app, given.get("apiPrefix")) ?? "api" : ""), app, line);
    }
    for (const name of ["then", "using"]) {
      const more = given.get(name);
      if (more?.kind === "closure") statements(app, more.body.children, start(""));
      else if (more?.kind === "arrowfunc") expression(app, more.body, start(""));
    }
  }
  for (const file of project.files) {
    if (own.includes(file) || file === app || !/Provider/.test(file.path)) continue;
    const done = /* @__PURE__ */ new Set();
    for (const node of walk(file.tree)) {
      if (node.kind !== "expressionstatement" || done.has(node)) continue;
      const { root, calls } = chain(node.expression), group = text(root).split("\\").at(-1) === "Route" && calls.some((c) => c.name === "group");
      if (group) {
        for (const n of walk(node)) done.add(n);
        expression(file, node.expression, start(""));
      } else if (calls.length === 1 && calls[0].name === "loadRoutesFrom") {
        const place = project.literal(file, calls[0].args[0]);
        if (place) load(place, start(""), file, node.loc.start.line);
      }
    }
  }
  for (const late of [false, true]) for (const file of own) {
    if (loaded.has(file.path) || !late && inner.has(file.path)) continue;
    const api = /api[^/]*\.php$/.test(file.path), says = api && [...walk(file.tree)].some((n) => /^\/?api(\/|$)/.test((n.kind === "call" && text(n.what.offset) === "prefix" ? project.literal(file, args(n)[0]) : n.kind === "entry" && n.key?.value === "prefix" ? project.literal(file, n.value) : null) ?? ""));
    load(file.path, start(api ? "api" : "web", api && !says ? "api" : ""), file, 1);
  }
  return { routes, problems };
}
var join2 = (a2, b) => [a2, b].map((p) => p.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/");
function handler(project, file, node, group, method = "__invoke") {
  if (node?.kind === "closure" || node?.kind === "arrowfunc") return { kind: "closure", node };
  if (node?.kind === "staticlookup") return { kind: "method", klass: project.resolve(file, node.what), method };
  if (node?.kind === "array" && node.items.length === 2) {
    const [klass, name] = node.items.map((i) => project.literal(file, i?.value, group.vars));
    if (klass && name) return { kind: "method", klass, method: name };
  }
  if (isString(node)) {
    if (group.controller && !node.value.includes("@")) return { kind: "method", klass: group.controller, method: node.value };
    const [klass, called] = node.value.replace(/^\\/, "").split("@");
    const inside = group.namespace ? `${group.namespace.replace(/^\\/, "")}\\${klass}` : klass, root = "App\\Http\\Controllers\\";
    const found = [inside, `${root}${inside}`, klass].find((k) => project.classes.has(k));
    return { kind: "method", klass: found ?? (klass.includes("App\\") ? klass : /(^|\\)Controllers(\\|$)/.test(group.namespace ?? "") ? inside : `${root}${inside}`), method: called ?? method };
  }
  return { kind: "unknown", text: node?.loc?.source ?? "" };
}

// src/flow.ts
import { createHash } from "node:crypto";
var NEXT = { is: "class", klass: "" };
var NAMED = /* @__PURE__ */ new WeakMap();
var OTHER2 = { is: "other" };
var NOTHING = { is: "other", nothing: true };
var UNKNOWN = { is: "other", unknown: true };
var one = (model, loaded = /* @__PURE__ */ new Map(), only = null) => ({ is: "model", model, pending: /* @__PURE__ */ new Set(), loaded, only });
var fresh = (table, model = null, connection = model?.connection ?? "") => ({ is: "query", table, model, reads: /* @__PURE__ */ new Set(), notes: [], extra: /* @__PURE__ */ new Map(), with: [], connection, inner: /* @__PURE__ */ new Set(), shaped: /* @__PURE__ */ new Map() });
var FILTERS = /^(or)?[wW]here(Not|Any|All|None|In|NotIn|Null|NotNull|Between|NotBetween|BetweenColumns|NotBetweenColumns|Column|Exists|NotExists|Date|Month|Day|Year|Time|JsonContains|JsonDoesntContain|JsonContainsKey|JsonDoesntContainKey|JsonLength|JsonOverlaps|Like|NotLike|FullText|IntegerInRaw|IntegerNotInRaw|KeyNot|Past|Future|Today|NowOrPast|NowOrFuture|BeforeToday|AfterToday)?$|^(or)?[hH]aving(Between|Null|NotNull)?$|^(orderBy|orderByDesc|groupBy|reorder|distinct|on|orOn)$/;
var PAIRS = /^(on|orOn|(or)?[wW]here(Column|(Not)?BetweenColumns))$/;
var PLAIN = /* @__PURE__ */ new Set([
  "query",
  "newQuery",
  "newModelQuery",
  "limit",
  "take",
  "skip",
  "offset",
  "forPage",
  "sharedLock",
  "inRandomOrder",
  "toBase",
  "withCasts",
  "clone",
  "onlyTrashed",
  "without",
  "withoutGlobalScope",
  "withoutGlobalScopes",
  "withoutEagerLoads",
  "withoutTrashed",
  "useWritePdo",
  "beforeQuery",
  "afterQuery",
  "timeout",
  "useIndex",
  "forceIndex",
  "ignoreIndex",
  "lock",
  "groupLimit",
  "getQuery",
  "withoutTimestamps",
  "reorderDesc",
  "as",
  "using",
  "withTimestamps",
  "newInstance"
]);
var READS = /* @__PURE__ */ new Set([
  "get",
  "all",
  "first",
  "firstOrFail",
  "find",
  "findOrFail",
  "findMany",
  "paginate",
  "simplePaginate",
  "cursorPaginate",
  "cursor",
  "count",
  "exists",
  "doesntExist",
  "sum",
  "avg",
  "average",
  "max",
  "min",
  "pluck",
  "value",
  "chunk",
  "chunkById",
  "each",
  "eachById",
  "lazy",
  "lazyById",
  "sole",
  "firstWhere",
  "findOr",
  "firstOr",
  "implode",
  "firstOrNew",
  "findOrNew",
  "findSole",
  "soleValue",
  "valueOrFail",
  "chunkMap",
  "chunkByIdDesc",
  "lazyByIdDesc",
  "rawValue",
  "numericAggregate",
  "getModels",
  "existsOr",
  "doesntExistOr",
  "getCountForPagination"
]);
var NUMBER = /* @__PURE__ */ new Set(["sum", "avg", "average", "max", "min", "pluck", "value", "soleValue", "valueOrFail"]);
var ONE = /* @__PURE__ */ new Set(["first", "firstOrFail", "find", "findOrFail", "sole", "firstWhere", "findOr", "firstOr", "firstOrNew", "findOrNew", "findSole"]);
var WRITES = /* @__PURE__ */ new Set([
  "create",
  "insert",
  "insertGetId",
  "insertOrIgnore",
  "forceCreate",
  "createQuietly",
  "update",
  "updateQuietly",
  "upsert",
  "updateOrCreate",
  "updateOrInsert",
  "firstOrCreate",
  "delete",
  "forceDelete",
  "destroy",
  "increment",
  "decrement",
  "truncate",
  "save",
  "saveQuietly",
  "push",
  "restore",
  "touch",
  "sync",
  "attach",
  "detach",
  "syncWithoutDetaching",
  "toggle",
  "updateExistingPivot",
  "saveMany",
  "createMany",
  "saveOrFail",
  "insertUsing",
  "insertOrIgnoreUsing",
  "incrementEach",
  "decrementEach",
  "updateFrom",
  "createManyQuietly",
  "saveManyQuietly",
  "createOrRestore",
  "firstOrCreateQuietly",
  "syncWithPivotValues",
  "forceDestroy",
  "updateOrFail",
  "deleteOrFail",
  "createOrFirst"
]);
var RAW = /* @__PURE__ */ new Set(["whereRaw", "orWhereRaw", "selectRaw", "orderByRaw", "havingRaw", "groupByRaw", "fromRaw"]);
var HIGHER = /* @__PURE__ */ new Set(["average", "avg", "contains", "each", "every", "filter", "first", "flatMap", "groupBy", "keyBy", "map", "max", "min", "partition", "reject", "some", "sortBy", "sortByDesc", "sum", "unique"]);
var SAME = /* @__PURE__ */ new Set(["fresh", "refresh", "tap", "makeHidden", "makeVisible", "append", "attributesToArray", "withoutRelations", "unique", "values", "filter", "sortBy", "sortByDesc", "reverse", "take", "reject", "loadMissing", "all", "toArray", "sort", "slice", "keyBy", "groupBy", "concat", "merge", "collect", "onQueue", "onConnection", "delay", "afterCommit"]);
var HARMLESS = /^(get|set|is|was|has|merge|sync|unset|offset|to|make|broadcast|qualify|without|discard|initialize|fire|uses|resolve|route|encode|from|as|add)[A-Z]|^(is|only|except|trashed|relationLoaded|newInstance|newCollection|tap|jsonSerialize|cachedValue|enableLogging|preventsLazyLoading|incrementing|refresh|when|unless|dd|dump|currentAccessToken|tokenCan|tokenCant|withAccessToken|can|cannot|cant|canAny|markEmailAsVerified|sendEmailVerificationNotification|sendPasswordResetNotification|preferredLocale)$/;
var LARAVEL = /^(get(Attributes?|AttributeValue|RawOriginal|Original|Changes|Dirty|Previous|Key(Name|Type)?|Qualified\w+|Table|Connection(Name|Resolver)?|Route(Key|KeyName)|QueueableId|Queueable\w+|Hidden|Visible|Fillable|Guarded|Casts|Dates|DateFormat|Appends|PerPage|Relations?|RelationValue|MorphClass|ForeignKey|ObservableEvents|TouchedRelations|(Created|Updated|Deleted)AtColumn|Incrementing|GlobalScopes?|Auth\w+|Remember\w+|Email\w+|MutatedAttributes|ArrayableItems)|set(Attribute|RawAttributes|Relations?|Connection|Hidden|Visible|Appends|KeyName|KeyType|Incrementing|PerPage|DateFormat|(Created|Updated)At|RememberToken|Touch\w*|UniqueIds)|has(Attribute|Cast|Getter|GetMutator|SetMutator|AttributeMutator|Appended|GlobalScope|NamedScope|AnyGlobalScopes|VerifiedEmail)|is(Dirty|Clean|Not|Fillable|Guarded|Unguarded|Relation|Ignoring\w*|ForceDeleting|SoftDeletable|ClassCastable|RelationLoaded|Broadcast\w*)|was(Changed|RecentlyCreated)|merge(Casts|Fillable|Guarded|Appends|Hidden|Visible|AttributesFrom\w+)|sync(Original(Attributes?)?|Changes)|unset(Relations?|EventDispatcher)|offset\w+|to(Array|Json|PrettyJson|Resource\w*|Base|Sql|RawSql)|make(Hidden|Visible)(If)?|broadcast\w+|qualify\w+|without\w+|discardChanges|initialize\w+|fire\w+|uses(Timestamps|UniqueIds)|resolve\w+|route\w+|encode\w+|from(Json|DateTime|Float|Encrypted\w+)|as(Date\w*|Json|Timestamp|Decimal)|add(ObservableEvents|GlobalScopes?|Hidden|Visible))$/;
var RESOURCE2 = /^(response|resolve|toResponse|withResponse|jsonSerialize|toJson|preserveQuery|withQuery|jsonOptions|when|unless|whenHas|whenNotNull|whenAppended|whenAggregated|whenPivotLoaded|whenPivotLoadedAs|transform|merge|mergeWhen|mergeUnless|attributes)$/;
var HELPERS = new Set("now today str response redirect back logger info report view url route asset cookie fake validator bcrypt encrypt decrypt trans __ literal storage_path public_path base_path app_path config request http process context uri broadcast precognitive to_route".split(" "));
var COUNTS = /^(count|sum|avg|average|max|min|median|mode|isEmpty|isNotEmpty|implode|join|contains|containsStrict|doesntContain|some|has|hasAny|every|toJson|modelKeys|search|keys|pluck|countBy|total|perPage|currentPage|lastPage|hasPages|hasMorePages|links|nextPageUrl|previousPageUrl|url|percentage|flip|dump|dd|put|push|add|prepend)$/;
var SURELY = /^(newQuery|insertGetId|insertOrIgnore|upsert|saveQuietly|save|paginate|simplePaginate|cursorPaginate)$|OrFail$|OrCreate$|OrNew$|OrInsert$|^chunkById/;
var EVENTS = { create: ["saving", "creating", "created", "saved"], update: ["saving", "updating", "updated", "saved"], delete: ["deleting", "deleted"] };
var DEPTH = 40;
var KINDS = 8;
var LOGIN = /^(attempt|attemptWhen|validate|once|loginUsingId|onceUsingId|sendResetLink|reset)$/;
var CALLS = 5e3;
var CUT = `This API makes more than ${CALLS} calls. After those, a method that was already followed counts as doing the same again, also when it is given something else`;
var Scope = class _Scope {
  vars = /* @__PURE__ */ new Map();
  self;
  klass;
  file;
  results = [];
  get returned() {
    return either(this.results);
  }
  /** The method that answers the request, so that its return is an answer. */
  top = false;
  /** Inside a condition or loop, where a return ends more than itself. */
  depth = 0;
  constructor(file, klass, self) {
    this.file = file;
    this.klass = klass;
    this.self = self;
  }
  copy() {
    const next = new _Scope(this.file, this.klass, this.self);
    next.vars = new Map(this.vars);
    next.depth = 0;
    return next;
  }
};
var Tracer = class {
  project;
  tables;
  models;
  /** For one class only: "class|interface". */
  contextual = /* @__PURE__ */ new Map();
  bindings = /* @__PURE__ */ new Map();
  listeners = /* @__PURE__ */ new Map();
  /** Functions that providers give to Event::listen and Gate::define, and the policies that they name. */
  heard = /* @__PURE__ */ new Map();
  gates = /* @__PURE__ */ new Map();
  policies = /* @__PURE__ */ new Map();
  /** Functions that were made and may use a table, but did not run yet. */
  waiting = /* @__PURE__ */ new Map();
  ran = /* @__PURE__ */ new Set();
  /** Every call and every "new" that was looked at for some API. */
  seen = /* @__PURE__ */ new WeakSet();
  /** Static properties, by "class::name". */
  /** Static properties. What a call does depends on them, so they are part of what it is remembered by. */
  statics = /* @__PURE__ */ new Map();
  state = "";
  wrote = /* @__PURE__ */ new Map();
  setStatic(key, value) {
    this.statics.set(key, value);
    this.wrote.set(key, value);
    const print = fingerprint(value);
    if (print === null) this.cut = -1;
    this.state = [...this.statics].filter(([, v]) => !plain(v)).map(([k, v]) => `${k}=${fingerprint(v) ?? `!${this.calls}`}`).sort().join("");
  }
  /** Methods that providers add to queries and collections. */
  macros = /* @__PURE__ */ new Map();
  /** Route::bind("post", fn ($value) => ...) */
  binders = /* @__PURE__ */ new Map();
  /** Short names of middleware, and what runs before every route of a group. */
  aliases = /* @__PURE__ */ new Map();
  groups = /* @__PURE__ */ new Map();
  steps = [];
  usage = /* @__PURE__ */ new Map();
  stack = [];
  /** What a method did when it was called with the same values before. Many APIs share the same helpers. */
  memory = /* @__PURE__ */ new Map();
  /** What each middleware does. */
  guarded = /* @__PURE__ */ new Map();
  remember;
  /** Calls followed for this API, and what each method did when it was last followed. */
  calls = 0;
  latest = /* @__PURE__ */ new Map();
  short = false;
  /** Counts the places where a method was not followed because it is already running. */
  /** The outermost call that something was left out for. What lies inside that call depends on where it was made, and
   * is not remembered. The call itself is: a method that calls itself always ends the same way. */
  cut = Infinity;
  /** While a resource shapes the answer, what it reads is also sent. */
  sending = false;
  constructor(project, tables, models, remember = true) {
    this.remember = remember;
    this.project = project;
    this.tables = tables;
    this.models = models;
    for (const model of models.values()) {
      model.table = tables.key(model.table, model.connection);
      for (const relation2 of model.relations.values()) if (relation2.pivot) relation2.pivot = tables.key(relation2.pivot, model.connection);
      for (const relation2 of model.relations.values()) if (relation2.through) relation2.through = { ...relation2.through, table: tables.key(relation2.through.table, model.connection) };
    }
    this.readProviders();
    this.readMiddleware();
  }
  /** Interfaces bound to classes, and listeners of events. */
  readProviders() {
    for (const file of this.project.files) {
      for (const node of walk(file.tree)) {
        if (node.kind === "call" && ["bind", "singleton", "scoped", "bindIf"].includes(text(node.what.offset))) {
          const [a2, b] = args(node);
          const target = this.madeBy(file, b);
          if (a2?.kind === "staticlookup" && target) this.bindings.set(this.project.resolve(file, a2.what), target);
          if (isString(a2) && target) this.bindings.set(a2.value, target);
        }
        if (node.kind === "call") this.readListener(file, node);
        if (node.kind === "property" && text(node.name) === "policies" && node.value?.kind === "array") {
          for (const item2 of node.value.items) if (item2?.key?.kind === "staticlookup" && item2.value.kind === "staticlookup") this.policies.set(this.project.resolve(file, item2.key.what), this.project.resolve(file, item2.value.what));
        }
        if (node.kind === "call" && text(node.what.offset) === "give") {
          const { calls } = chain(node), [when, needs, give] = ["when", "needs", "give"].map((n) => calls.find((c) => c.name === n)?.args[0]);
          const wanted = this.project.literal(file, needs), target = this.madeBy(file, give);
          for (const one2 of when?.kind === "array" ? when.items.map((i) => i.value) : [when]) {
            const klass = this.project.literal(file, one2);
            if (klass && wanted && target) this.contextual.set(`${klass}|${wanted}`, target);
          }
        }
        if (node.kind === "property" && ["bindings", "singletons"].includes(text(node.name)) && node.value?.kind === "array") {
          for (const item2 of node.value.items) if (item2?.value?.kind === "staticlookup" && (isString(item2.key) || item2.key?.kind === "staticlookup")) this.bindings.set(isString(item2.key) ? item2.key.value : this.project.resolve(file, item2.key.what), this.project.resolve(file, item2.value.what));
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
    for (const klass of this.project.classes.values()) {
      const subscribe = this.project.method(klass.name, "subscribe");
      for (const node of subscribe ? walk(subscribe.node.body) : []) {
        if (node.kind !== "return" || node.expr?.kind !== "array") continue;
        for (const item2 of node.expr.items) {
          const event = item2?.key && this.project.literal(klass.file, item2.key);
          for (const n of event ? walk(item2.value) : []) if (isString(n)) this.listen(event, `${klass.name}@${n.value}`);
        }
      }
      if (!/\\Listeners\\/.test(klass.name)) continue;
      for (const method of klass.node.body.filter((n) => n.kind === "method" && /^handle|^__invoke$/.test(text(n.name)))) {
        const type = method.arguments[0]?.type;
        for (const one2 of type?.kind === "uniontype" ? type.types : [type]) if (one2?.kind === "name") this.listen(this.project.resolve(klass.file, one2), text(method.name) === "handle" ? klass.name : `${klass.name}@${text(method.name)}`);
      }
    }
  }
  listen(event, listener) {
    const known = this.listeners.get(event) ?? [];
    if (!known.includes(listener)) this.listeners.set(event, [...known, listener]);
  }
  /** Event::listen(A::class, B::class), Gate::define("name", fn () => ...) and Gate::policy(A::class, B::class). */
  readListener(file, node) {
    const name = text(node.what.offset), [a2, b] = args(node), on = node.what.kind === "staticlookup" ? short(text(node.what.what)) : text(node.what.what);
    const held = (n) => n?.kind === "closure" || n?.kind === "arrowfunc" ? { is: "function", node: n, scope: new Scope(file, null, null) } : null;
    if (name === "listen" && (on === "Event" || on === "events")) {
      const type = !b && held(a2) ? a2.arguments[0]?.type : null, event = type?.kind === "name" ? this.project.resolve(file, type) : this.project.literal(file, a2), made = held(b ?? a2);
      if (!event) return;
      if (made) {
        this.heard.set(event, [...this.heard.get(event) ?? [], made]);
        return;
      }
      const [klass, method] = b?.kind === "array" ? b.items.map((i) => this.project.literal(file, i?.value)) : [this.project.literal(file, b)];
      if (klass) this.listen(event, method && method !== "handle" ? `${klass}@${method}` : klass);
    }
    if (name === "macro" && isString(a2) && held(b)) this.macros.set(a2.value, { file, node: b });
    if (on === "Route" && name === "bind" && isString(a2) && held(b)) this.binders.set(a2.value, { file, node: b });
    if (on !== "Gate") return;
    if (name === "policy") {
      const [model, policy] = [a2, b].map((n) => this.project.literal(file, n));
      if (model && policy) this.policies.set(model, policy);
    }
    if (name === "define" && isString(a2)) {
      const [klass, method] = b?.kind === "array" ? b.items.map((i) => this.project.literal(file, i?.value)) : (this.project.literal(file, b) ?? "").split("@");
      const found = klass ? this.project.method(klass, method || "__invoke") : null, value = held(b) ?? (found && { is: "method", found, self: { is: "class", klass } });
      if (value) this.gates.set(a2.value, value);
    }
  }
  /** The class that a binding makes: B::class, or a function that returns new B or $app->make(B::class). */
  madeBy(file, node) {
    if (node?.kind === "staticlookup") return this.project.resolve(file, node.what);
    if (node?.kind !== "closure" && node?.kind !== "arrowfunc") return null;
    const result = node.kind === "arrowfunc" ? node.body : [...walk(node.body)].filter((n) => n.kind === "return").at(-1)?.expr;
    if (result?.kind === "new" && result.what.kind === "name") return this.project.resolve(file, result.what);
    const first = result?.kind === "call" ? args(result)[0] : null;
    return first?.kind === "staticlookup" && text(first.offset) === "class" ? this.project.resolve(file, first.what) : null;
  }
  /** Middleware of Laravel 11 and later stands in bootstrap/app.php, before that in app/Http/Kernel.php. */
  readMiddleware() {
    const group = (name) => {
      const g = this.groups.get(name) ?? { first: [], last: [] };
      this.groups.set(name, g);
      return g;
    };
    const names = (file, node) => [...walk(node)].filter((n) => isString(n) || n.kind === "staticlookup" && text(n.offset) === "class").map((n) => isString(n) ? n.value : this.project.resolve(file, n.what));
    const pairs = (file, node) => {
      for (const item2 of node?.items ?? []) if (isString(item2?.key) && item2.value.kind === "staticlookup") this.aliases.set(item2.key.value, this.project.resolve(file, item2.value.what));
    };
    for (const file of this.project.files.filter((f) => f.path === "bootstrap/app.php" || f.path.endsWith("Http/Kernel.php"))) {
      for (const node of walk(file.tree)) {
        if (node.kind === "property" && ["routeMiddleware", "middlewareAliases"].includes(text(node.name))) pairs(file, node.value);
        if (node.kind === "property" && text(node.name) === "middlewareGroups") {
          for (const item2 of node.value.items) if (isString(item2.key)) group(item2.key.value).last.push(...names(file, item2.value));
        }
        if (node.kind === "property" && text(node.name) === "middleware" && file.path.endsWith("Kernel.php")) for (const g of ["api", "web"]) group(g).first.unshift(...names(file, node.value));
        if (node.kind !== "call" || node.what.kind !== "propertylookup") continue;
        const method = text(node.what.offset), given = node.arguments;
        if (method === "group" && isString(given[0]) && given[1]) group(given[0].value).last.push(...names(file, given[1]));
        if (method === "alias") pairs(file, given[0]);
        if (method === "api" || method === "web") {
          for (const a2 of given) if (a2.kind === "namedargument" && ["append", "prepend"].includes(a2.name)) group(method)[a2.name === "append" ? "last" : "first"].push(...names(file, a2.value));
        }
        if (method === "append" || method === "prepend") for (const g of ["api", "web"]) group(g)[method === "append" ? "last" : "first"].push(...names(file, given));
        if ((method === "appendToGroup" || method === "prependToGroup") && isString(given[0])) group(given[0].value)[method === "appendToGroup" ? "last" : "first"].push(...names(file, given.slice(1)));
      }
    }
  }
  /** What a controller asks for itself, in its constructor or in middleware(). */
  ofController(route) {
    const { handler: handler2 } = route, result = [];
    if (handler2.kind !== "method") return result;
    const add2 = (file, named2, rest) => {
      const list = (n) => n?.kind === "array" ? n.items.map((i) => i.value) : n ? [n] : [];
      const methods = (name) => list(rest(name)).map((n) => this.project.literal(file, n));
      const only = methods("only"), except = methods("except");
      if (only.length && !only.includes(handler2.method) || except.includes(handler2.method)) return;
      for (const n of list(named2)) {
        const name = this.project.literal(file, n);
        if (name) result.push(name);
      }
    };
    const made = this.project.method(handler2.klass, "__construct"), own = this.project.method(handler2.klass, "middleware");
    for (const node of made ? walk(made.node.body) : []) {
      if (node.kind !== "expressionstatement") continue;
      const { root, calls } = chain(node.expression);
      if (root?.name === "this" && calls[0]?.name === "middleware") add2(made.owner.file, calls[0].args[0], (name) => {
        const c = calls.find((x) => x.name === name);
        return c && c.args.length > 1 ? { kind: "array", items: c.args.map((value) => ({ value })) } : c?.args[0];
      });
    }
    for (const node of own?.node.isStatic ? walk(own.node.body) : []) {
      if (node.kind !== "return" || node.expr?.kind !== "array") continue;
      for (const { value } of node.expr.items) {
        if (value.kind !== "new") add2(own.owner.file, value, () => void 0);
        else add2(own.owner.file, value.arguments[0]?.kind === "namedargument" ? value.arguments[0].value : value.arguments[0], (name) => value.arguments.find((x) => x.kind === "namedargument" && x.name === name)?.value ?? [value.arguments[1], value.arguments[2]].filter((x) => x?.kind !== "namedargument")[name === "only" ? 0 : 1]);
      }
    }
    return result;
  }
  middleware(route) {
    const list = [], without = new Set(route.without.map((w) => this.aliases.get(w) ?? w));
    const include = (written2, open = []) => {
      const name = written2.split(":")[0], group = this.groups.get(name), klass = this.aliases.get(name) ?? name;
      if (without.has(written2) || without.has(name) || without.has(klass) || open.includes(name)) return;
      if (group && !this.project.classes.has(klass)) {
        for (const one2 of [...group.first, ...group.last]) include(one2, [...open, name]);
        if (["api", "web"].includes(name)) return;
      }
      const label = klass === name && name.includes("\\") ? short(name) + written2.slice(name.length) : written2;
      if (!list.some((l) => l.klass === klass && l.label === label)) list.push({ klass, label });
    };
    if (route.stack && !route.middleware.includes(route.stack)) for (const one2 of [...this.groups.get(route.stack)?.first ?? [], ...this.groups.get(route.stack)?.last ?? []]) include(one2);
    for (const written2 of [...route.middleware, ...this.ofController(route)]) include(written2);
    const named2 = list.map((l) => /^auth(?:enticate)?:([\w-]+)/i.exec(l.label)?.[1]).find((g) => g && (this.guards ??= this.readGuards()).get(g));
    this.acting = named2 && this.guards.get(named2) !== this.guards.get("") ? named2 : "";
    const plain3 = [];
    for (const { klass, label } of list) {
      const found = this.project.method(klass, "handle");
      if (!found && /^can:/.test(label)) {
        const [ability, ...on] = label.slice(4).split(","), { handler: handler2 } = route, owner = handler2.kind === "method" ? this.project.method(handler2.klass, handler2.method) : null;
        const given = on.map((name) => {
          if (this.models.has(name)) return { is: "class", klass: name };
          const p = (owner?.node ?? (handler2.kind === "closure" ? handler2.node : null))?.arguments.find((x) => text(x.name) === name || snake(text(x.name)) === name);
          return (p && this.typed(owner?.owner.file ?? route.file, p.type)) ?? OTHER2;
        });
        this.ask(ability, given[0] ?? NOTHING, new Scope(route.file, null, null), { loc: { start: { line: route.line } } });
        continue;
      }
      if (!found) {
        plain3.push(label);
        continue;
      }
      const { steps, usage, waiting, ran } = this.guard(klass, found);
      add(this.usage, usage);
      for (const n of ran) this.ran.add(n);
      for (const [n, at] of waiting) this.waiting.set(n, at);
      if (steps.length) this.step({ kind: "auth", text: label, steps }, found.owner.file, found.node.loc.start.line);
    }
    if (plain3.length) this.step({ kind: "auth", text: plain3.join(", ") }, route.file, route.line);
  }
  /** What a middleware does. That is the same for every API, so it is followed once, and has its own number of calls. */
  guard(klass, found) {
    const known = this.guarded.get(`${this.acting}|${klass}`);
    if (known) return known;
    const { usage, waiting, ran, statics, state, wrote } = this;
    Object.assign(this, { usage: /* @__PURE__ */ new Map(), waiting: /* @__PURE__ */ new Map(), ran: /* @__PURE__ */ new Set(), statics: /* @__PURE__ */ new Map(), state: "", wrote: /* @__PURE__ */ new Map(), calls: 0, latest: /* @__PURE__ */ new Map(), short: false, cut: Infinity });
    const steps = this.inside(() => {
      const self = this.make(klass, []), scope = new Scope(found.owner.file, found.owner, self);
      scope.top = true;
      this.parameters(found.node, scope, [OTHER2, { is: "class", klass: "$next" }]);
      this.body(found.node, scope);
      const after = this.project.method(klass, "terminate");
      if (after) this.run(after, self, []);
      if (this.short) this.step({ kind: "unsure", text: CUT }, found.owner.file, found.node.loc.start.line);
    }).filter((s) => s.kind !== "respond");
    const result = { steps, usage: this.usage, result: OTHER2, waiting: this.waiting, ran: this.ran };
    this.guarded.set(`${this.acting}|${klass}`, result);
    Object.assign(this, { usage, waiting, ran, statics, state, wrote, calls: 0, latest: /* @__PURE__ */ new Map(), short: false, cut: Infinity });
    return result;
  }
  trace(route) {
    this.acting = "";
    this.steps = [];
    this.usage = /* @__PURE__ */ new Map();
    this.stack = [];
    this.waiting = /* @__PURE__ */ new Map();
    this.ran = /* @__PURE__ */ new Set();
    this.statics = /* @__PURE__ */ new Map();
    this.state = "";
    this.wrote = /* @__PURE__ */ new Map();
    this.calls = 0;
    this.latest = /* @__PURE__ */ new Map();
    this.short = false;
    this.middleware(route);
    const before = this.usage;
    this.usage = /* @__PURE__ */ new Map();
    const { handler: handler2 } = route;
    let guards = this.steps.length;
    if (handler2.kind === "closure") {
      const scope = new Scope(route.file, null, null);
      this.parameters(handler2.node, scope, [], route);
      scope.top = true;
      this.body(handler2.node, scope);
      if (handler2.node.kind === "arrowfunc") {
        this.step({ kind: "respond", text: this.answer(handler2.node.body) }, route.file, route.line);
        this.respond(scope.returned);
      }
    } else if (handler2.kind === "method") {
      const found = this.project.method(handler2.klass, handler2.method);
      const klass = this.project.classes.get(handler2.klass);
      if (!found && klass && !this.foreign(klass)) this.step({ kind: "note", text: `${klass.short} has no method ${handler2.method}(), so this API can only answer with an error` }, route.file, route.line);
      else if (!found) this.step({ kind: "unsure", text: `${short(handler2.klass)}::${handler2.method}() was not found in the project` }, route.file, route.line);
      else {
        const self = this.make(handler2.klass, []);
        guards = this.steps.length;
        this.run(found, self, [], route);
      }
    } else this.step({ kind: "unsure", text: `The handler is not written out: ${handler2.text}` }, route.file, route.line);
    if (this.short) this.step({ kind: "unsure", text: CUT }, route.file, route.line);
    for (const [, { file, line }] of this.waiting) this.step({ kind: "unsure", text: "This function is handed on, and may use a table. What runs it is not in the project" }, file, line);
    return { steps: this.steps, cut: this.short, guards, tables: this.usage, middleware: new Map([...before].filter(([name]) => !this.usage.has(name))) };
  }
  // -- noting ----------------------------------------------------------------
  step(step, file, line) {
    const full = { ...step, text: mask(step.text), file: file.path, line };
    if (full.sql) full.sql = mask(full.sql);
    this.steps.push(full);
    return full;
  }
  at(step, scope, node) {
    return this.step(step, scope.file, node.loc?.start.line ?? 0);
  }
  unsure(message, scope, node) {
    this.at({ kind: "unsure", text: message }, scope, node);
  }
  remark(message, scope, node) {
    this.at({ kind: "note", text: message }, scope, node);
  }
  /** Names of methods and functions of the project that lead to a table, whatever class they belong to. */
  leading = null;
  leads() {
    if (this.leading) return this.leading;
    const result = /* @__PURE__ */ new Set(), calls = /* @__PURE__ */ new Map();
    const look = (file, node) => {
      const name = text(node.name).toLowerCase();
      if (this.touches(file, node.body)) result.add(name);
      const called = calls.get(name) ?? /* @__PURE__ */ new Set();
      calls.set(name, called);
      for (const n of walk(node.body)) if (n.kind === "call") {
        const c = text(n.what.kind === "name" ? n.what : n.what.offset);
        if (c && !READS.has(c) && !SAME.has(c)) called.add(c.toLowerCase());
      }
    };
    for (const klass of this.project.classes.values()) for (const n of klass.node.body) if (n.kind === "method" && n.body) look(klass.file, n);
    for (const { file, node } of this.project.functions.values()) look(file, node);
    for (let size = -1; size !== result.size; ) {
      size = result.size;
      for (const [name, called] of calls) if (!result.has(name) && [...called].some((c) => result.has(c))) result.add(name);
    }
    return this.leading = result;
  }
  /** Whether this piece of code itself names a table, a model or a call that only a database has. */
  touches(file, body) {
    let known = this.touchy.get(body);
    if (known === void 0) this.touchy.set(body, known = this.touching(file, body).length > 0);
    return known;
  }
  touchy = /* @__PURE__ */ new WeakMap();
  risky = /* @__PURE__ */ new Map();
  touching(file, body) {
    const names = (n) => {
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
  unreached() {
    const result = [];
    const look = (file, body, name) => {
      const left = this.touching(file, body).find((n) => !this.seen.has(n));
      if (left) result.push({ name, file: file.path, line: left.loc?.start.line ?? 0 });
    };
    for (const klass of this.project.classes.values()) {
      if (klass.file.path.startsWith("database/")) continue;
      for (const n of klass.node.body) if (n.kind === "method" && n.body) look(klass.file, n.body, `${klass.short}::${text(n.name)}()`);
    }
    for (const { file, node } of this.project.functions.values()) look(file, node.body, `${text(node.name)}()`);
    for (const file of this.project.files) if (file.path.startsWith("routes/")) look(file, file.tree, file.path);
    return result.sort((x, y) => x.file.localeCompare(y.file) || x.line - y.line);
  }
  /** Whether a call of this name on something unknown can use a table. */
  suspicious(name) {
    return READS.has(name) || WRITES.has(name) || RAW.has(name) || /^(or)?[wW]here/.test(name) || this.leads().has(name.toLowerCase());
  }
  /** Whether a method that a class gets from outside the project can use a table. Laravel's own code never calls a
   * method of the project by its name, so there only the names that a database has count. */
  outside(klass, name) {
    return this.foreign(klass) ? this.suspicious(name) : READS.has(name) || WRITES.has(name) || RAW.has(name) || /^(or)?[wW]here/.test(name);
  }
  /** Whether all code of a class is in the project, so that a method that is not found does not exist. */
  whole(klass) {
    return this.project.ancestry(klass.name).every((k) => (!k.parent || this.project.classes.has(k.parent)) && [k, ...this.project.traits(k)].every((t) => t.traits.every((name) => this.project.classes.has(name))));
  }
  /** Other tables with a column of this name. When there is one, it may have been joined in a way that was not seen. */
  having(column, but) {
    return [...this.tables.values()].filter((t) => t.name !== but && t.columns.has(column)).map((t) => t.name);
  }
  /** The tables that every query of a model brings along, because a scope joins them, and what it reads there. */
  brings(model) {
    let known = this.brought.get(model);
    if (!known) {
      this.brought.set(model, /* @__PURE__ */ new Map());
      this.inside(() => {
        const query = this.begin(model);
        this.settle(query);
        known = query.extra;
      });
      this.brought.set(model, known);
    }
    return known;
  }
  brought = /* @__PURE__ */ new Map();
  /** Whether the project itself gives this name to a result or a row: "count(*) as total", or $post->total = 1. */
  named(name) {
    let known = this.given.get(name);
    if (known === void 0) {
      const way = new RegExp(`\\bas\\s+[\`"']?${name}\\b|->${name}\\s*=[^=>]`, "i");
      this.given.set(name, known = this.project.files.some((f) => way.test(f.source)));
    }
    return known;
  }
  given = /* @__PURE__ */ new Map();
  /** Whether a class gets code from a package. What Laravel itself gives to every model and controller does not count,
   * but the ready-made login and password methods do. */
  foreign(klass) {
    const known = (name) => this.project.classes.has(name) || /^Illuminate\\/.test(name) && !/^Illuminate\\Foundation\\Auth\\(?!User$|Access\\)/.test(name);
    return this.project.ancestry(klass.name).some((k) => k.parent && !known(k.parent) || [k, ...this.project.traits(k)].some((t) => t.traits.some((name) => !known(name))));
  }
  /** Code outside the project got something of the project, and may run it. */
  handed(value, to, scope, node) {
    if (value === scope.self) return;
    if (value.is === "either") value.options.forEach((o) => this.handed(o, to, scope, node));
    if (value.is === "array") [...value.list ?? [], ...value.items.values()].forEach((v) => this.handed(v, to, scope, node));
    if (value.is !== "object" && value.is !== "class") return;
    const klass = this.project.classes.get(value.klass), names = this.leads();
    if (!klass || this.models.has(klass.name)) return;
    const uses = this.risky.get(klass) ?? [klass, ...this.project.traits(klass)].some((k) => k.node.body.some((n) => n.kind === "method" && n.body && (this.touches(k.file, n.body) || n.arguments.some((p) => p.type?.kind === "name" && this.models.has(this.project.resolve(k.file, p.type))) || [...walk(n.body)].some((c) => c.kind === "call" && c.what.kind !== "name" && names.has(text(c.what.offset).toLowerCase())))));
    this.risky.set(klass, uses);
    if (uses) this.unsure(`${klass.short} is handed to ${to}, which may run its code`, scope, node);
  }
  /** Reflection only reads about a class, unless the file also makes objects or runs methods with it. */
  looks(klass, scope) {
    return /^Reflection(Class|Object|Enum|Property|NamedType|ClassConstant)$/.test(short(klass)) && !/newInstance|->(invoke|getValue|setValue|getClosure)/.test(scope.file.source);
  }
  /** A function that is made here. When nothing runs it in the end, the API says so. */
  made(node, scope) {
    if (!this.ran.has(node) && !this.waiting.has(node) && (this.touches(scope.file, node.body) || this.leadsOn(node.body))) this.waiting.set(node, { file: scope.file, line: node.loc?.start.line ?? 0 });
    return { is: "function", node, scope };
  }
  /** Whether a function calls a method of the project on $this or a class, that leads to a table. */
  leadsOn(body) {
    let known = this.leaders.get(body);
    if (known === void 0) this.leaders.set(body, known = [...walk(body)].some((n) => n.kind === "call" && (n.what.kind === "propertylookup" && n.what.what.name === "this" || n.what.kind === "staticlookup" && /^(self|static|parent)reference$/.test(n.what.what.kind)) && this.leads().has(text(n.what.offset).toLowerCase())));
    return known;
  }
  leaders = /* @__PURE__ */ new WeakMap();
  /** What is known about a value of this type when nothing else is. */
  blank(file, type) {
    if (!type) return UNKNOWN;
    if (type.kind === "uniontype") return type.types.some((t) => this.blank(file, t) === UNKNOWN) ? UNKNOWN : OTHER2;
    if (type.kind !== "name") return ["mixed", "object", "array", "iterable", "callable"].includes(text(type)) ? UNKNOWN : OTHER2;
    return /\\Eloquent\\|\\Database\\|Collection$|^(Closure|Traversable|Iterator|Generator)$/.test(this.project.resolve(file, type)) || this.project.classes.has(this.project.resolve(file, type)) ? UNKNOWN : OTHER2;
  }
  inside(work) {
    const outer = this.steps;
    this.steps = [];
    try {
      work();
      return this.steps;
    } finally {
      this.steps = outer;
    }
  }
  use(table, mode, columns, action) {
    const usage = this.usage.get(table) ?? { read: /* @__PURE__ */ new Set(), write: /* @__PURE__ */ new Set(), sent: /* @__PURE__ */ new Set(), actions: /* @__PURE__ */ new Set() };
    this.usage.set(table, usage);
    const known = this.tables.at(table), kept = [];
    for (const column of columns) {
      if (!known.inferred && !known.columns.has(column)) continue;
      usage[mode].add(column);
      kept.push(column);
    }
    if (known.inferred) {
      for (const name of kept) if (!known.columns.has(name)) known.columns.set(name, { name, type: "", nullable: false, references: null });
    }
    if (action) usage.actions.add(action);
    return kept;
  }
  /** A step that touches a table, with the columns that the table really has. */
  data(kind, table, message, reads, writes, scope, node) {
    const asked = [...new Set(reads)], written2 = [...new Set(writes)];
    const known = this.tables.at(table);
    this.at({ kind, text: message, table, reads: this.use(table, "read", asked, kind), writes: this.use(table, "write", written2, kind) }, scope, node);
    if (!known.inferred) {
      const strange = [...asked, ...written2].filter((c) => !known.columns.has(c) && c !== "*" && c !== "pivot");
      const message2 = `${table} has no column ${[...new Set(strange)].join(", ")} according to the migrations`, others = [...new Set(strange.filter((c) => c !== "id").flatMap((c) => this.having(c, table)))];
      if (strange.length && others.length) this.unsure(`${message2}${among(others)}`, scope, node);
      else if (strange.length) this.remark(message2, scope, node);
    }
  }
  /** The answer holds every column of a model that is not hidden, and the relations it has loaded. */
  respond(value) {
    if (value.is === "either") for (const one2 of value.options) this.respond(one2);
    else if (value.is === "model" || value.is === "models") this.sent(value.model, value.loaded, value.only);
    else if (value.is === "field") for (const { table, column } of value.refs) this.use(table, "sent", [column]);
    else if (value.is === "row" && value.fields) for (const { table, column } of [...value.fields.values()].flat()) this.use(table, "sent", [column]);
    else if (value.is === "row" && value.named?.size) {
      this.respond({ is: "field", refs: [...value.named.values()].flat() });
      if (!value.only) this.use(value.table, "sent", this.tables.get(value.table)?.columns.keys() ?? []);
    } else if (value.is === "row") this.use(value.table, "sent", value.only ?? this.tables.get(value.table)?.columns.keys() ?? []);
    else if (value.is === "array") {
      for (const item2 of [...value.items.values(), ...value.list ?? []]) this.respond(item2);
      if (value.each) this.respond(value.each);
    }
  }
  sent(model, loaded, only) {
    const all = only ?? [...this.tables.get(model.table)?.columns.keys() ?? []];
    this.use(model.table, "sent", all.filter((c) => !model.hidden.includes(c)));
    for (const [name, entry] of loaded) {
      const target = this.models.get(model.relations.get(name)?.model ?? "");
      if (target) this.sent(target, entry.loaded, entry.only);
    }
  }
  answer(node) {
    const calls = [...walk(node)].filter((n) => n.kind === "call"), name = (n) => text(n.what.offset ?? n.what);
    if (calls.some((c) => name(c) === "noContent")) return "Answer 204, without content";
    const json = calls.find((c) => name(c) === "json" || name(c) === "response"), code = json && args(json)[1];
    if (code) return `Answer ${source(code)}`;
    if (calls.some((c) => ["redirect", "back", "to_route"].includes(name(c)))) return "Redirect";
    if (calls.some((c) => name(c) === "view")) return "Answer with a page";
    if (node.kind === "variable") return `Answer with $${node.name}`;
    if (!json && calls[0]) return `Answer from ${name(calls[0])}()`;
    return "Answer 200";
  }
  // -- calling ---------------------------------------------------------------
  make(klass, given, by = "") {
    const model = this.models.get(klass);
    if (model) return { ...one(model), bound: "new" };
    const real = this.contextual.get(`${by}|${klass}`) ?? this.bindings.get(klass) ?? this.onlyImplementation(klass) ?? klass;
    const props = /* @__PURE__ */ new Map(), self = { is: "object", klass: real, props };
    const constructor = this.project.method(real, "__construct");
    if (constructor) {
      const scope = new Scope(constructor.owner.file, constructor.owner, self);
      this.parameters(constructor.node, scope, given);
      for (const parameter of constructor.node.arguments) {
        if (parameter.flags) props.set(text(parameter.name), scope.vars.get(text(parameter.name)) ?? OTHER2);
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
  constant(klass, name) {
    for (const owner of this.project.ancestry(klass)) {
      for (const statement of owner.node.body) {
        const found = statement.kind === "classconstant" && statement.constants.find((c) => text(c.name) === name);
        if (found) return this.eval(found.value, new Scope(owner.file, owner, null));
        if (statement.kind === "enumcase" && text(statement.name) === name) return { is: "object", klass: owner.name, props: new Map(statement.value ? [["value", this.eval(statement.value, new Scope(owner.file, owner, null))]] : []) };
      }
    }
    return OTHER2;
  }
  http(owner, name, given, scope, node) {
    if (!["get", "post", "put", "patch", "delete", "send"].includes(name)) {
      given.forEach((a2) => this.eval(a2, scope));
      return owner;
    }
    const url = this.eval(given[0], scope);
    this.at({ kind: "external", text: `${name.toUpperCase()} ${url.is === "text" ? url.value.replaceAll(HOLE, "\u2026") : source(given[0])}` }, scope, node);
    return OTHER2;
  }
  implementations = /* @__PURE__ */ new Map();
  onlyImplementation(name) {
    let known = this.implementations.get(name);
    if (known === void 0) {
      known = this.findOnly(name);
      this.implementations.set(name, known);
    }
    return known;
  }
  /** The classes that can stand for an interface or an abstract class. */
  kinds(klass, open = []) {
    const below = [...this.project.classes.values()].filter((k) => !open.includes(k.name) && (k.interfaces.includes(klass.name) || k.parent === klass.name));
    return [...new Set(below.flatMap((k) => k.node.kind === "interface" || k.node.isAbstract ? this.kinds(k, [...open, klass.name]) : [k, ...this.kinds(k, [...open, klass.name])]))];
  }
  findOnly(name) {
    const klass = this.project.classes.get(name);
    if (!klass || klass.node.kind !== "interface" && !klass.node.isAbstract) return null;
    const found = [...this.project.classes.values()].filter((k) => k.interfaces.includes(name) || k.parent === name);
    return found.length === 1 ? found[0].name : null;
  }
  run(found, self, given, route) {
    const id = `${found.owner.name}::${text(found.node.name)}`;
    if (this.stack.includes(id)) {
      this.cut = Math.min(this.cut, this.stack.indexOf(id));
      return OTHER2;
    }
    if (this.stack.length >= DEPTH) {
      this.cut = -1;
      this.step({ kind: "unsure", text: `Calls go deeper than ${DEPTH} here, and are not followed further` }, found.owner.file, found.node.loc.start.line);
      return OTHER2;
    }
    this.stack.push(id);
    const scope = new Scope(found.owner.file, found.owner, self), before = this.steps.length;
    scope.top = Boolean(route);
    this.parameters(found.node, scope, given, route);
    this.body(found.node, scope);
    this.stack.pop();
    const idle = (steps) => steps.every((s) => s.kind === "leave" || ["if", "else", "loop"].includes(s.kind) && idle(s.steps ?? []));
    if (!route && idle(this.steps.slice(before))) this.steps.length = before;
    const result = scope.returned;
    if (result.is === "either" && result.options.some((o) => o.is === "other" && o.unknown)) {
      const type2 = this.typed(found.owner.file, found.node.type);
      return type2 ? either([...result.options.filter((o) => o.is !== "other"), type2]) : result;
    }
    const type = found.node.type, held = type?.kind === "name" ? this.project.resolve(found.owner.file, type) : "";
    if (result.is === "query" && result.model && /(^Illuminate\\.*Collection|Paginator)$/.test(held)) {
      if (!result.done) this.finishQuery(result, "Read", found.node, scope);
      return { is: "models", model: result.model, loaded: /* @__PURE__ */ new Map(), only: null };
    }
    return result.is === "other" ? this.typed(found.owner.file, type) ?? (result.unknown && type ? this.blank(found.owner.file, type) : result) : result;
  }
  typed(file, type, by = "") {
    if (type?.kind === "uniontype") {
      const all = type.types.map((t) => this.typed(file, t, by)).filter(Boolean);
      return all.length ? either(all) : null;
    }
    if (type?.kind !== "name") return null;
    const name = this.project.resolve(file, type), model = this.models.get(name);
    if (model) return one(model);
    if (/^Illuminate\\(Contracts\\Auth\\Authenticatable|Foundation\\Auth\\User)$/.test(name)) {
      const user = this.user();
      return user.is === "other" ? null : user;
    }
    if (name === "Illuminate\\Http\\Request") return { is: "request", klass: null, rules: null };
    if (/^Illuminate\\.*Collection$/.test(name)) return { is: "array", keys: null, items: /* @__PURE__ */ new Map(), each: UNKNOWN };
    if (this.project.is(name, "FormRequest")) return { is: "request", klass: name, rules: null };
    if (!this.project.classes.has(name)) return null;
    if (this.project.is(name, "Builder")) {
      const of = [...this.models.values()].filter((m) => this.builderOf(m) === name);
      if (of.length === 1) return this.begin(of[0]);
    }
    return this.make(name, [], by);
  }
  parameters(method, scope, given, route) {
    const bound = [...route?.uri.matchAll(/\{(\w+)(?::(\w+))?\??\}/g) ?? []];
    method.arguments.forEach((parameter, i) => {
      const name = text(parameter.name);
      const known = given[i];
      let value = known && known.is !== "other" ? known : this.typed(scope.file, parameter.type, scope.klass?.name) ?? known ?? (parameter.value ? this.eval(parameter.value, scope) : route ? OTHER2 : this.blank(scope.file, parameter.type));
      if (parameter.variadic) value = { is: "array", keys: null, items: /* @__PURE__ */ new Map(), list: given.slice(i), each: either(given.slice(i)) };
      if (route && value.is === "model") {
        const hit = bound.find(([, n]) => n === name || n === snake(name));
        const byHand = hit && this.binders.get(hit[1]), own = hit && this.project.method(value.model.klass.name, "resolveRouteBinding"), asked = hit && this.project.method(value.model.klass.name, "resolveRouteBindingQuery");
        if (byHand) this.invoke({ is: "function", node: byHand.node, scope: new Scope(byHand.file, null, null) }, [OTHER2], scope, parameter);
        else if (own) this.follow(own, value, [OTHER2, NOTHING], scope, parameter);
        else if (hit && asked) {
          const found = this.follow(asked, value, [this.begin(value.model), OTHER2, NOTHING], scope, parameter);
          if (found.is === "query") this.finishQuery(found, `Find the ${name} from the address, or answer 404`, parameter, scope);
        } else if (hit) {
          const key = hit[2] ?? this.routeKey(value.model);
          this.data("read", value.model.table, `Find the ${name} from the address, or answer 404`, [key, ...value.model.softDeletes ? ["deleted_at"] : []], [], scope, parameter);
          value = { ...value, bound: key };
        }
      }
      if (route && value.is === "request" && value.klass) value = this.validate(value, scope, parameter);
      scope.vars.set(name, value);
    });
  }
  routeKey(model) {
    const method = this.project.method(model.klass.name, "getRouteKeyName");
    const found = method && [...walk(method.node.body)].find((n) => n.kind === "return" && isString(n.expr));
    return found ? found.expr.value : model.key;
  }
  // -- requests --------------------------------------------------------------
  validate(request, scope, node) {
    const rules = this.project.method(request.klass, "rules");
    const allowed = this.project.method(request.klass, "authorize");
    const hook = (name, given = []) => {
      const found2 = this.project.method(request.klass, name);
      return found2 ? this.run(found2, request, given) : OTHER2;
    };
    hook("prepareForValidation");
    if (allowed) this.run(allowed, request, []);
    const later = () => {
      hook("withValidator", [OTHER2]);
      const more = hook("after");
      if (more.is === "array") for (const one2 of more.list ?? []) this.invoke(one2, [OTHER2], scope, node);
      hook("passedValidation");
    };
    const found = rules && [...walk(rules.node.body)].find((n) => n.kind === "return" && n.expr?.kind === "array");
    if (!found) {
      if (rules) this.unsure(`The rules of ${short(request.klass)} are put together while running`, scope, node);
      later();
      return request;
    }
    const checked = this.rules(found.expr, new Scope(rules.owner.file, rules.owner, request), short(request.klass));
    later();
    return { ...request, rules: checked };
  }
  /** Rules that are written in place, or were put into a variable first. */
  anyRules(node, scope, at) {
    if (node?.kind === "array") return this.rules(node, scope, "");
    const held = this.eval(node, scope);
    if (held.is !== "array" || !held.keys) {
      this.unsure("The rules are put together while running", scope, at);
      return null;
    }
    this.at({ kind: "validate", text: held.keys.filter((k) => !k.includes("*")).join(", ") }, scope, at);
    for (const [key, value] of held.items) {
      const field = key.split(".").at(-1);
      for (const one2 of value.is === "array" ? value.list ?? [] : value.is === "either" ? value.options : [value]) {
        for (const written2 of texts(one2, true)) this.ruleText(written2, field, scope, at);
        this.ruleCode(one2, scope, at);
      }
    }
    if (held.open) this.unsure("More rules are put together while running", scope, at);
    return [...new Set(held.keys.map((k) => k.split(".")[0]))];
  }
  lookup(table, columns, kind, field, scope, node) {
    const [name, connection] = table.split(".").reverse(), owner = this.models.get(table)?.table ?? this.tables.known(name, connection).name;
    this.data("read", owner, `Check that ${field} ${kind === "unique" ? "is not taken yet" : "exists"}`, columns, [], scope, node);
  }
  /** "required|unique:posts,title,except,id,extra column,value" */
  ruleText(written2, field, scope, node) {
    for (const rule of written2.split("|")) {
      const [, kind, rest] = /^(exists|unique):(.+)$/.exec(rule) ?? [];
      if (!kind) continue;
      const parts = rest.split(","), [table, column] = parts, more = parts.slice(kind === "unique" ? 4 : 2).filter((_, i) => i % 2 === 0);
      if (table.includes(HOLE)) this.unsure(`The table in the rule for ${field} is chosen while running`, scope, node);
      else this.lookup(table, [column && !column.includes(HOLE) ? column : field, ...kind === "unique" && parts[3] ? [parts[3]] : [], ...more].filter((c) => !c.includes(HOLE)), kind, field, scope, node);
    }
  }
  /** A rule that is a function or a class of the project. */
  ruleCode(value, scope, node) {
    if (value.is === "function" || value.is === "method") this.invoke(value, [OTHER2, OTHER2, OTHER2], scope, node);
    if (value.is === "object") for (const name of ["validate", "passes"]) {
      const found = this.project.method(value.klass, name);
      if (found) this.follow(found, value, [OTHER2, OTHER2, OTHER2], scope, node);
    }
  }
  rules(list, scope, name) {
    const keys = list.items.map((i) => i?.key).filter(isString).map((k) => k.value);
    this.at({ kind: "validate", text: `${name ? `${name}: ` : ""}${keys.filter((k) => !k.includes("*")).join(", ")}` }, scope, list);
    for (const item2 of list.items) {
      if (!item2) continue;
      const field = isString(item2.key) ? item2.key.value.split(".").at(-1) : "", own = /* @__PURE__ */ new Set();
      for (const one2 of item2.value.kind === "array" ? item2.value.items.map((i) => i?.value) : [item2.value]) {
        if (one2?.kind === "closure" || one2?.kind === "arrowfunc" || one2?.kind === "new" && one2.what.kind === "name") {
          for (const n of walk(one2)) own.add(n);
          this.ruleCode(this.eval(one2, scope), scope, item2);
        } else if (one2 && ["variable", "propertylookup", "staticlookup", "bin", "encapsed", "retif"].includes(one2.kind)) {
          for (const n of walk(one2)) own.add(n);
          const held = this.eval(one2, scope);
          for (const v of held.is === "array" ? held.list ?? [] : held.is === "either" ? held.options : [held]) {
            for (const written2 of texts(v, true)) this.ruleText(written2, field, scope, item2);
            this.ruleCode(v, scope, item2);
          }
        }
      }
      for (const node of walk(item2.value)) {
        if (own.has(node)) continue;
        if (isString(node)) this.ruleText(node.value, field, scope, item2);
        if (node.kind !== "call") continue;
        if (node.what.kind !== "staticlookup" || text(node.what.what).split("\\").at(-1) !== "Rule" || !["exists", "unique"].includes(text(node.what.offset))) continue;
        const [table, column] = args(node), [target] = [...this.classesOf(this.eval(table, scope)), ...texts(this.eval(table, scope))];
        if (!target) {
          this.unsure(`The table in the rule for ${field} is chosen while running`, scope, item2);
          continue;
        }
        const query = fresh(this.models.get(target)?.table ?? target);
        for (const outer of walk(item2.value)) {
          if (outer.kind !== "call" || outer.what.kind !== "propertylookup" || ![...walk(outer.what.what)].includes(node)) continue;
          const [a2, b] = args(outer), called = text(outer.what.offset);
          if (called === "ignore" && isString(b)) query.reads.add(b.value);
          if (called === "withoutTrashed" || called === "onlyTrashed") query.reads.add("deleted_at");
          if (/^(where|using)/.test(called)) {
            if (isString(a2)) query.reads.add(a2.value);
            else this.closure(a2, scope, [query]);
          }
        }
        this.settle(query);
        this.lookup(target, [isString(column) ? column.value : field, ...query.reads], text(node.what.offset), field, scope, item2);
      }
    }
    return [...new Set(keys.map((k) => k.split(".")[0]))];
  }
  // -- statements ------------------------------------------------------------
  body(method, scope) {
    if (method.kind === "arrowfunc") scope.results.push(this.eval(method.body, scope));
    else this.statement(method.body, scope);
  }
  statement(node, scope) {
    if (!node) return;
    switch (node.kind) {
      case "block":
        for (const child of node.children) this.statement(child, scope);
        return;
      case "expressionstatement":
        this.eval(node.expression, scope);
        return;
      case "echo":
        node.expressions.forEach((e) => this.asText(this.eval(e, scope), scope, node));
        return;
      case "return": {
        if (scope.top && node.expr?.kind === "call" && node.expr.what.kind === "variable" && node.expr.what.name === "next") {
          if (scope.depth) this.at({ kind: "leave", text: "Let the request pass" }, scope, node);
          return;
        }
        const value = node.expr ? this.eval(node.expr, scope) : OTHER2;
        scope.results.push(value);
        if (scope.top) this.shaped(value, scope, node);
        if (scope.top) {
          this.at({ kind: "respond", text: node.expr ? this.answer(node.expr) : "Answer 200, empty" }, scope, node);
          this.respond(value);
        } else if (scope.depth) this.at({ kind: "leave", text: "Skip the rest of this part" }, scope, node);
        return;
      }
      case "if":
        this.branch(node, scope);
        return;
      case "switch": {
        this.eval(node.test, scope);
        const before = new Map(scope.vars), ways = [], fixed = this.fixed(node.test, scope);
        const fits = (n) => {
          const f = n.test ? this.fixed(n.test, scope) : null;
          return !fixed || !f || f.some((x) => fixed.includes(x));
        };
        const list = node.body.children, first = list.findIndex((c) => c.test && fits(c)), falls = (n) => !n.body || !n.body.children.length;
        for (const one2 of list) {
          if (!fits(one2) && !(first !== -1 && list.slice(first, list.indexOf(one2)).every(falls) && list.indexOf(one2) > first)) continue;
          if (!one2.test && fixed?.length === 1 && first !== -1 && this.fixed(list[first].test, scope)) continue;
          scope.vars = new Map(before);
          scope.depth++;
          const steps = this.inside(() => one2.body && this.statement(one2.body, scope));
          scope.depth--;
          if (!ends(one2.body)) ways.push(scope.vars);
          if (steps.length) this.at({ kind: "if", text: one2.test ? `${source(node.test)} is ${source(one2.test)}` : "otherwise", steps }, scope, one2);
        }
        if (node.body.children.every((c) => c.test)) ways.push(before);
        scope.vars = joined(ways, before);
        return;
      }
      case "foreach": {
        const source1 = this.eval(node.source, scope), walked = source1.is === "object" ? this.project.method(source1.klass, "getIterator") ?? this.project.method(source1.klass, "current") : null;
        const list = walked ? this.follow(walked, source1, [], scope, node) : source1, item2 = this.element(list), before = new Map(scope.vars);
        const names = list.is === "array" && list.keys && node.key ? list.keys.map((k) => ({ is: "text", value: k })) : [];
        const steps = this.inside(() => {
          if (node.key) this.into(node.key, list.is === "array" && !list.open && names.length ? either(names) : OTHER2, scope);
          this.into(node.value, item2, scope);
          scope.depth++;
          this.statement(node.body, scope);
          scope.depth--;
        });
        scope.vars = joined([before, scope.vars], before);
        if (steps.length) this.at({ kind: "loop", text: `for each of ${source(node.source)}`, steps }, scope, node);
        return;
      }
      case "for":
      case "while":
      case "do": {
        const before = new Map(scope.vars);
        const steps = this.inside(() => {
          [node.init, node.test, node.increment].flat().filter(Boolean).forEach((e) => this.eval(e, scope));
          scope.depth++;
          this.statement(node.body, scope);
          scope.depth--;
        });
        scope.vars = joined([before, scope.vars], before);
        if (steps.length) this.at({ kind: "loop", text: `while ${source([node.test].flat()[0])}`, steps }, scope, node);
        return;
      }
      case "try": {
        const before = new Map(scope.vars);
        this.statement(node.body, scope);
        const ways = ends(node.body) ? [] : [scope.vars], after = joined([before, scope.vars], before);
        for (const handler2 of node.catches) {
          scope.vars = new Map(after);
          scope.depth++;
          if (handler2.variable) scope.vars.set(text(handler2.variable), either(handler2.what.map((w) => this.typed(scope.file, w) ?? OTHER2)));
          const steps = this.inside(() => this.statement(handler2.body, scope));
          scope.depth--;
          if (!ends(handler2.body)) ways.push(scope.vars);
          if (steps.length) this.at({ kind: "if", text: `${handler2.what.map((w) => short(text(w))).join(" or ")} is thrown`, steps }, scope, handler2);
        }
        scope.vars = joined(ways, after);
        if (node.always) this.statement(node.always, scope);
        return;
      }
      case "throw":
        this.eval(node, scope);
        return;
      default:
        this.eval(node, scope);
    }
  }
  /** Every text that a plain expression can be, or null when that is not known. A job made with a fixed name, for
   * example, takes only one way through a match on that name. */
  fixed(node, scope) {
    if (!["variable", "propertylookup", "string", "staticlookup"].includes(node?.kind)) return null;
    const value = this.eval(node, scope), all = texts(value);
    return all.length && (value.is === "text" || value.is === "either" && all.length === value.options.length) ? all : null;
  }
  /** Whether a condition such as $mode === "a" is always true or never. Null when it depends. */
  verdict(test, scope) {
    if (test?.kind !== "bin" || !["===", "==", "!==", "!="].includes(test.type)) return null;
    const a2 = this.fixed(test.left, scope), b = this.fixed(test.right, scope);
    if (!a2 || !b) return null;
    const equal = a2.length === 1 && b.length === 1 && a2[0] === b[0] ? true : a2.some((x) => b.includes(x)) ? null : false;
    return equal === null ? null : equal === test.type.startsWith("=");
  }
  branch(node, scope) {
    const verdict = this.verdict(node.test, scope);
    if (verdict !== null) {
      this.statement(verdict ? node.body : node.alternate, scope);
      return;
    }
    this.eval(node.test, scope);
    scope.depth++;
    const before = scope.vars, ways = [];
    scope.vars = new Map(before);
    const yes = this.inside(() => this.statement(node.body, scope));
    if (!ends(node.body)) ways.push(scope.vars);
    scope.vars = new Map(before);
    const no = node.alternate ? this.inside(() => this.statement(node.alternate, scope)) : [];
    if (!ends(node.alternate)) ways.push(scope.vars);
    scope.vars = joined(ways, before);
    scope.depth--;
    if (yes.length || no.length) this.at({ kind: "if", text: source(node.test), steps: yes }, scope, node);
    if (no.length) {
      if (node.alternate.kind === "if") this.steps.push(...no);
      else this.at({ kind: "else", text: "otherwise", steps: no }, scope, node.alternate);
    }
  }
  element(list) {
    if (list.is === "either") return either(list.options.map((o) => this.element(o)));
    if (list.is === "model") return OTHER2;
    if (list.is === "other" && list.unknown) return UNKNOWN;
    if (list.is === "models") return one(list.model, list.loaded, list.only);
    if (list.is === "row") return { ...list, many: false };
    if (list.is === "array") return either([...list.each ? [list.each] : [], ...list.list ?? [], ...list.items.values()]);
    return OTHER2;
  }
  // -- expressions -----------------------------------------------------------
  eval(node, scope) {
    if (!node || typeof node !== "object") return OTHER2;
    switch (node.kind) {
      case "string":
      case "nowdoc":
        return { is: "text", value: node.value };
      case "encapsed":
        return written(node.value.map((part) => this.asText(this.eval(part.expression ?? part, scope), scope, node)));
      case "nullkeyword":
        return NOTHING;
      case "yield":
        scope.results.push({ is: "array", keys: null, items: /* @__PURE__ */ new Map(), each: this.eval(node.value, scope) });
        return OTHER2;
      case "yieldfrom":
        scope.results.push(this.eval(node.value, scope));
        return OTHER2;
      case "clone":
        if (node.properties) this.eval(node.properties, scope);
        return this.eval(node.what, scope);
      case "silent":
        return this.eval(node.expr, scope);
      case "encapsedpart":
        return this.eval(node.expression, scope);
      case "cast": {
        const held = this.eval(node.expr, scope);
        return node.type === "string" ? this.asText(held, scope, node) : held;
      }
      case "include":
        this.eval(node.target, scope);
        this.unsure(`The code of ${source(node.target)} is not followed`, scope, node);
        return UNKNOWN;
      case "variable":
        return node.name === "this" ? scope.self ?? OTHER2 : scope.vars.get(node.name) ?? UNKNOWN;
      case "assign":
        return this.assign(node, scope);
      case "call":
        return this.call(node, scope);
      case "propertylookup":
      case "nullsafepropertylookup": {
        const owner = this.eval(node.what, scope);
        if (node.offset?.kind === "identifier") return this.property(owner, text(node.offset), scope, node);
        const held = this.eval(node.offset?.kind === "encapsedpart" ? node.offset.expression : node.offset, scope);
        const open = held.is === "either" ? held.options.some((o) => o.is !== "text") : held.is !== "text";
        return this.each(owner, (one2) => {
          const names = texts(held, true).flatMap((t) => t.includes(HOLE) ? this.fitting(one2, t) ?? [t] : [t]), known = names.filter((n) => !n.includes(HOLE));
          if (open || known.length < names.length) this.unnamed(one2, scope, node);
          return known.length ? either(known.map((n) => this.property(one2, n, scope, node))) : UNKNOWN;
        });
      }
      case "offsetlookup": {
        const list = this.eval(node.what, scope);
        const at = node.offset ? this.eval(node.offset, scope) : OTHER2, keys = texts(at);
        return this.each(list, (one2) => {
          if (one2.is === "array") {
            if (keys.length) return either(keys.map((k) => one2.items.get(k) ?? OTHER2));
            return (node.offset?.kind === "number" ? one2.list?.[Number(node.offset.value)] : void 0) ?? this.element(one2);
          }
          if (one2.is === "models" || one2.is === "row" && one2.many) return this.element(one2);
          const own = one2.is === "object" ? this.project.method(one2.klass, "offsetGet") : null;
          if (own) return this.follow(own, one2, [at], scope, node);
          return keys.length && (one2.is === "model" || one2.is === "row") ? this.property(one2, keys[0], scope, node) : one2.is === "other" ? one2 : OTHER2;
        });
      }
      case "staticlookup": {
        if (text(node.offset) === "class") return either(this.classes(node.what, scope).map((klass2) => ({ is: "class", klass: klass2 })));
        const klass = this.className(node.what, scope);
        if (node.offset.kind === "variable") {
          const held = this.statics.get(this.staticKey(klass, text(node.offset)));
          if (held) return held;
        }
        return node.offset.kind === "variable" ? this.initial(klass, text(node.offset)) : this.constant(klass, text(node.offset));
      }
      case "new": {
        this.seen.add(node);
        const given = args(node).flatMap((a2) => a2?.kind === "variadic" ? this.spread(a2, scope, 8).list : [this.eval(a2, scope)]);
        if (node.what.kind === "class") return this.make(this.project.unnamed(scope.file, node.what), given);
        const wanted = this.classes(node.what, scope);
        if (!wanted.length) return UNKNOWN;
        return either(wanted.map((klass) => {
          const model = this.models.get(klass), [first] = given;
          if (model) return { ...one(model), pending: new Set(first?.is === "array" ? first.keys ?? [] : []), bound: "new" };
          if (this.project.is(klass, "JsonResource") || this.project.is(klass, "ResourceCollection")) return this.resource(klass, first ?? OTHER2, scope, node);
          if (/^League\\Fractal\\Resource\\(Collection|Item|Primitive)$/.test(klass)) return this.fractal(klass, given, scope, node);
          if (/^Symfony\\.*\\StreamedResponse$|^Illuminate\\.*\\StreamedEvent$/.test(klass)) {
            given.forEach((v) => {
              if (v.is === "function" || v.is === "method") this.invoke(v, [], scope, node);
            });
            return { is: "class", klass };
          }
          return this.project.classes.has(klass) ? this.make(klass, given) : (this.looks(klass, scope) || given.forEach((v) => this.handed(v, short(klass), scope, node)), { is: "class", klass });
        }));
      }
      case "array": {
        const items = /* @__PURE__ */ new Map(), keys = [], list = [];
        const any = [];
        let complete = true;
        for (const item2 of node.items) {
          if (!item2) continue;
          const value = item2.value?.kind === "number" ? { is: "number", value: String(item2.value.value) } : this.eval(item2.value, scope);
          const named2 = item2.key ? texts(this.eval(item2.key, scope)) : [];
          if (item2.value?.kind === "variadic") {
            if (value.is === "array") {
              if (value.keys) keys.push(...value.keys);
              if (!value.keys || value.open) complete = false;
              for (const [k, v] of value.items) items.set(k, v);
              list.push(...value.list ?? []);
              if (value.each) any.push(value.each);
            } else complete = false;
          } else if (named2.length) for (const k of named2) {
            keys.push(k);
            items.set(k, value);
          }
          else if (item2.key) {
            if (item2.key.kind !== "number") complete = false;
            any.push(value);
          } else {
            list.push(value);
            any.push(value);
          }
        }
        return { is: "array", keys: complete || keys.length ? keys : null, items, list, each: any.length ? either(any) : void 0, open: !complete };
      }
      case "variadic":
        return this.eval(node.what, scope);
      case "exit": {
        this.at({ kind: "stop", text: "Stop here" }, scope, node);
        return OTHER2;
      }
      case "closure":
      case "arrowfunc":
        return this.made(node, scope);
      // runs only when something calls it
      case "retif": {
        const test = this.eval(node.test, scope), a2 = node.trueExpr ? this.eval(node.trueExpr, scope) : test, b = this.eval(node.falseExpr, scope);
        return either([a2, b]);
      }
      case "bin": {
        if (node.type === "|>") return this.invoke(this.callable(node.right, scope) ?? this.eval(node.right, scope), [this.eval(node.left, scope)], scope, node);
        const a2 = this.eval(node.left, scope), b = this.eval(node.right, scope);
        if (node.type === "??" || node.type === "?:") return either([a2, b]);
        if (node.type === ".") for (const one2 of [a2, b]) this.asText(one2, scope, node);
        if (node.type === ".") return texts(a2, true).length || texts(b, true).length ? written([a2, b]) : merged([a2, b]);
        if (node.type === "+" && a2.is === "array" && b.is === "array") return both(a2, b);
        return merged([a2, b]);
      }
      case "match": {
        const results = [];
        this.eval(node.cond, scope);
        const fixed = this.fixed(node.cond, scope), arms = node.arms.map((arm) => ({ arm, says: arm.conds?.map((c) => this.fixed(c, scope)) }));
        const sure = fixed?.length === 1 ? arms.find(({ says }) => says?.some((s) => s?.length === 1 && s[0] === fixed[0]))?.arm : null;
        for (const { arm, says } of arms) {
          if (sure ? arm !== sure : fixed && says && says.every((s) => s && !s.some((x) => fixed.includes(x)))) continue;
          if (!fixed) for (const c of arm.conds ?? []) this.eval(c, scope);
          const steps = this.inside(() => results.push(this.eval(arm.body, scope)));
          if (steps.length) this.at({ kind: "if", text: arm.conds ? `${source(node.cond)} is ${arm.conds.map(source).join(" or ")}` : "otherwise", steps }, scope, arm);
        }
        return either(results);
      }
      case "throw": {
        const thrown = this.eval(node.what, scope);
        if (thrown.is === "object") for (const m of ["report", "render"]) {
          const found = this.project.method(thrown.klass, m);
          if (found) this.follow(found, thrown, [OTHER2], scope, node);
        }
        this.at({ kind: "stop", text: `Throw ${node.what.kind === "new" ? short(text(node.what.what)) : source(node.what)}` }, scope, node);
        return OTHER2;
      }
      default: {
        for (const [key, value] of Object.entries(node)) {
          if (key === "loc") continue;
          for (const child of [value].flat()) if (child?.kind) this.eval(child, scope);
        }
        return OTHER2;
      }
    }
  }
  /** An object that is used as a text runs its __toString(). */
  asText(value, scope, node) {
    const found = value.is === "object" ? this.project.method(value.klass, "__toString") : null;
    return found ? this.follow(found, value, [], scope, node) : value;
  }
  /** What an object does when it becomes the answer, and what a model adds to it by itself. */
  shaped(value, scope, node, depth = 0) {
    if (depth > 4) return;
    if (value.is === "either") value.options.forEach((o) => this.shaped(o, scope, node, depth + 1));
    if (value.is === "array") [...value.items.values(), ...value.list ?? [], ...value.each ? [value.each] : []].forEach((v) => this.shaped(v, scope, node, depth + 1));
    if (value.is === "object") {
      const found = ["toResponse", "jsonSerialize", "toArray", "__toString"].map((m) => this.project.method(value.klass, m)).find(Boolean);
      if (found) this.follow(found, value, [OTHER2], scope, node);
    }
    if (value.is === "model" || value.is === "models") {
      const names = this.project.property(value.model.klass.name, "appends"), row = value.is === "model" ? value : one(value.model, value.loaded, value.only);
      for (const item2 of names?.kind === "array" ? names.items : []) if (isString(item2?.value)) this.property(row, item2.value.value, scope, node);
    }
  }
  /** A class of the project that turns a column into something else, from $casts or casts(). */
  casts = /* @__PURE__ */ new Map();
  cast(model, column, way, scope, node) {
    let known = this.casts.get(model);
    if (!known) {
      this.casts.set(model, known = /* @__PURE__ */ new Map());
      const method = this.project.method(model.klass.name, "casts"), lists = [this.project.property(model.klass.name, "casts"), ...method ? [...walk(method.node.body)].filter((n) => n.kind === "return").map((n) => n.expr) : []];
      for (const list of lists) for (const item2 of list?.kind === "array" ? list.items : []) {
        const klass2 = isString(item2?.key) ? this.project.literal(model.klass.file, item2.value)?.split(":")[0] : null;
        if (klass2 && this.project.method(klass2, "get")) known.set(item2.key.value, klass2);
      }
    }
    const klass = known.get(column), found = klass ? this.project.method(klass, way) : null;
    if (found) this.follow(found, this.make(klass, []), [one(model), { is: "text", value: column }, OTHER2, OTHER2], scope, node);
  }
  /** setTitleAttribute(), and casts, run when these columns are given a value. */
  changed(model, columns, scope, node) {
    for (const c of new Set(columns)) {
      const found = this.project.method(model.klass.name, `set${studly(c)}Attribute`);
      if (found) this.follow(found, one(model), [OTHER2], scope, node);
      this.cast(model, c, "set", scope, node);
    }
  }
  /** A method that a provider added with macro(). */
  macro(owner, name, given, scope, node) {
    const found = this.macros.get(name);
    if (!found || this.stack.includes(`macro ${name}`)) return null;
    this.stack.push(`macro ${name}`);
    const result = this.invoke({ is: "function", node: found.node, scope: new Scope(found.file, null, owner) }, given.map((a2) => this.callable(a2, scope) ?? this.eval(a2, scope)), scope, node);
    this.stack.pop();
    return result;
  }
  className(node, scope) {
    const written2 = text(node), { self } = scope;
    if (node.kind === "staticreference" || written2 === "static") return (self?.is === "object" || self?.is === "class" ? self.klass : self?.is === "model" ? self.model.klass.name : null) ?? scope.klass?.name ?? "";
    if (node.kind === "selfreference" || written2 === "self") return scope.klass?.name ?? "";
    if (node.kind === "parentreference") return scope.klass?.parent ?? "";
    return this.project.resolve(scope.file, node);
  }
  /** The classes that A, $class or $this->model can stand for in A::x() and new A. */
  classes(node, scope) {
    if (node.kind === "name" || /reference$/.test(node.kind)) return [this.className(node, scope)];
    return this.classesOf(this.eval(node, scope));
  }
  classesOf(value) {
    if (value.is === "either") return value.options.flatMap((o) => this.classesOf(o));
    if (value.is === "class" || value.is === "object") return [value.klass];
    if (value.is === "model") return [value.model.klass.name];
    return value.is === "text" && /^\\?[\w\\]+$/.test(value.value) && this.project.classes.has(value.value.replace(/^\\/, "")) ? [value.value.replace(/^\\/, "")] : [];
  }
  each(value, work) {
    return value.is === "either" ? either(value.options.map(work)) : work(value);
  }
  assign(node, scope) {
    const value = this.eval(node.right, scope), { left } = node;
    if (node.operator === ".=") this.into(left, written([this.eval(left, scope), value]), scope);
    else if (node.operator === "??=") this.into(left, either([this.eval(left, scope), value]), scope);
    else if (node.operator === "=") this.into(left, value, scope);
    else {
      this.eval(left, scope);
      if (left.kind === "propertylookup") this.into(left, OTHER2, scope);
    }
    return value;
  }
  /** Classes share the static property of the one that declares it. */
  staticKey(klass, name) {
    const owner = this.project.ancestry(klass).find((k) => [k, ...this.project.traits(k)].some((t) => t.node.body.some((n) => n.kind === "propertystatement" && n.properties.some((p) => text(p.name) === name))));
    return `${owner?.name ?? klass}::${name}`;
  }
  /** The columns that "price_{$size}" can stand for, or null when the table is not known or has none like it. */
  fitting(owner, written2) {
    const table = this.tables.get(owner.is === "model" ? owner.model.table : owner.is === "row" ? owner.table : "");
    if (!table || table.inferred || !written2.replaceAll(HOLE, "")) return null;
    const like = new RegExp(`^${written2.split(HOLE).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`), found = [...table.columns.keys()].filter((c) => like.test(c));
    return found.length ? found : null;
  }
  /** $post->{$name}, where the name is chosen while running. */
  unnamed(owner, scope, node) {
    if (owner.is === "model") this.unsure(`A column or relation of ${owner.model.klass.short} is chosen while running: ${source(node)}`, scope, node);
    else if (owner.is === "row" && !owner.many) this.unsure(`A column of ${owner.table} is chosen while running: ${source(node)}`, scope, node);
    else if (owner.is === "object" && node.offset?.name?.kind === "call") this.unsure(`The name of the method is chosen while running: ${source(node)}`, scope, node);
  }
  /** Puts a value where the left side of an assignment, or a loop, says. */
  into(left, value, scope) {
    if (left.kind === "variable" && typeof left.name === "string") scope.vars.set(left.name, value);
    else if (left.kind === "propertylookup") {
      const owners = this.eval(left.what, scope), names = left.offset?.kind === "identifier" ? [text(left.offset)] : texts(this.eval(left.offset?.kind === "encapsedpart" ? left.offset.expression : left.offset, scope));
      for (const owner of owners.is === "either" ? owners.options : [owners]) for (const name of names.length ? names : [null]) {
        if (!name) {
          if (owner.is === "model") this.unnamed(owner, scope, left);
          continue;
        }
        if (owner.is === "model") owner.pending.add(name);
        else if (owner.is === "row") (owner.named ??= /* @__PURE__ */ new Map()).set(name, merged([value]).is === "field" ? merged([value]).refs : []);
        else if (owner.is === "object") owner.props.set(name, value);
      }
    } else if (left.kind === "staticlookup" && left.offset.kind === "variable") {
      this.setStatic(this.staticKey(this.className(left.what, scope), text(left.offset)), value);
    } else if (left.kind === "variable") {
      this.unsure("The name of a variable is chosen while running", scope, left);
    } else if (left.kind === "offsetlookup") {
      const list = this.eval(left.what, scope), keys = left.offset ? texts(this.eval(left.offset, scope)) : [];
      if (list.is === "other" && left.what.kind !== "offsetlookup") {
        this.into(left.what, { is: "array", keys: keys.length ? keys : null, items: new Map(keys.map((k) => [k, value])), each: keys.length ? void 0 : value, open: Boolean(left.offset) && !keys.length }, scope);
        return;
      }
      if (list.is === "model") {
        for (const k of keys) list.pending.add(k);
        return;
      }
      if (list.is === "other" && left.what.kind === "offsetlookup") {
        this.into(left.what, { is: "array", keys, items: new Map(keys.map((k) => [k, value])) }, scope);
        return;
      }
      if (list.is !== "array") return;
      if (keys.length) for (const k of keys) {
        (list.keys ??= []).push(k);
        list.items.set(k, list.items.has(k) ? either([list.items.get(k), value]) : value);
      }
      else {
        if (left.offset) list.open = true;
        else list.list?.push(value);
        list.each = either([...list.each ? [list.each] : [], value]);
      }
    } else if (left.kind === "list" || left.kind === "array") {
      left.items.forEach((item2, i) => {
        if (!item2?.value) return;
        const at = value.is === "array" ? isString(item2.key) ? value.items.get(item2.key.value) : value.list?.[i] : isString(item2.key) && (value.is === "row" || value.is === "model") ? this.property(value, item2.key.value, scope, item2) : void 0;
        this.into(item2.value, at ?? OTHER2, scope);
      });
    }
  }
  /** The name after "->", also when it stands in a variable. */
  member(offset, scope) {
    if (offset?.kind === "identifier") return text(offset);
    return texts(this.eval(offset?.kind === "encapsedpart" ? offset.expression : offset, scope))[0] ?? null;
  }
  property(owner, name, scope, node) {
    if (owner.is === "either") return either(owner.options.map((o) => this.property(o, name, scope, node)));
    if ((owner.is === "models" || owner.is === "array" || owner.is === "row" && owner.many) && HIGHER.has(name)) return this.element(owner);
    if (owner.is === "request") return /^(headers|attributes|query|request|cookies|files|server|session|json)$/.test(name) ? OTHER2 : UNKNOWN;
    if (owner.is === "other" && owner.unknown) return UNKNOWN;
    if (owner.is === "resource" && (name === "collection" || name === "resource")) return owner.inner;
    if (owner.is === "resource") {
      const maker = this.project.method(owner.klass, "__construct"), at = maker?.node.arguments.findIndex((p) => p.flags && text(p.name) === name) ?? -1;
      if (maker && at === 0) return owner.inner;
      if (maker && at > 0) return this.typed(maker.owner.file, maker.node.arguments[at].type) ?? UNKNOWN;
      return this.property(owner.inner, name, scope, node);
    }
    if (owner.is === "object") {
      const magic = !owner.props.has(name) && !this.project.property(owner.klass, name) ? this.project.method(owner.klass, "__get") : null;
      if (magic && !this.declared(owner.klass, name)) return this.follow(magic, owner, [{ is: "text", value: name }], scope, node);
      if (!owner.props.has(name)) {
        const first = this.declared(owner.klass, name);
        if (first) owner.props.set(name, first);
      }
      return owner.props.get(name) ?? UNKNOWN;
    }
    const touch = (table2) => {
      this.use(table2, "read", [name]);
      if (this.sending) this.use(table2, "sent", [name]);
    };
    if (owner.is === "row") {
      const named2 = owner.named?.get(name);
      if (named2) {
        if (this.sending) for (const { table: table2, column } of named2) this.use(table2, "sent", [column]);
        return named2.length ? { is: "field", refs: named2 } : OTHER2;
      }
      if (owner.fields) return owner.fields.has(name) ? { is: "field", refs: owner.fields.get(name) } : OTHER2;
      if (owner.only) return OTHER2;
      touch(owner.table);
      return { is: "field", refs: [{ table: owner.table, column: name }] };
    }
    if (owner.is === "query" && owner.model) {
      const klass = this.builderOf(owner.model);
      return name === "model" ? one(owner.model) : klass && this.declared(klass, name) || OTHER2;
    }
    if (owner.is !== "model") return OTHER2;
    const { model } = owner, relation2 = model.relations.get(name);
    if (name === "attributes") return owner;
    if (relation2) {
      const target = this.models.get(relation2.model);
      if (!target) {
        if (relation2.kind === "morphTo") this.use(model.table, "read", relation2.keys);
        this.unsure(`The relation ${name} can lead to several tables`, scope, node);
        return OTHER2;
      }
      if (!owner.loaded.has(name)) {
        this.relationRead(model, relation2, target, `Load ${name}`, scope, node);
        owner.loaded.set(name, { only: null, loaded: /* @__PURE__ */ new Map() });
      }
      const { loaded, only } = owner.loaded.get(name);
      return relation2.many ? { is: "models", model: target, loaded, only } : one(target, loaded, only);
    }
    const given = NAMED.get(owner.loaded)?.get(name);
    if (given) {
      if (this.sending) for (const { table: table2, column } of given) this.use(table2, "sent", [column]);
      return given.length ? { is: "field", refs: given } : OTHER2;
    }
    const accessor = this.project.method(model.klass.name, `get${studly(name)}Attribute`) ?? (this.tables.get(model.table)?.columns.has(name) ? null : this.project.method(model.klass.name, camel(name)));
    if (accessor) {
      const result = this.run(accessor, owner, []);
      return ["model", "models", "row", "query"].includes(result.is) ? result : OTHER2;
    }
    if (this.project.declares(model.klass.name, name)) return this.declared(model.klass.name, name) ?? UNKNOWN;
    this.cast(model, name, "get", scope, node);
    const table = this.tables.get(model.table);
    if (!table || table.inferred || table.columns.has(name)) {
      touch(model.table);
      return { is: "field", refs: [{ table: model.table, column: name }] };
    } else if (!["pivot", "exists", "wasRecentlyCreated"].includes(name) && !/_(count|sum|exists|avg)/.test(name)) {
      const message = `$${name} is not a column of ${model.table}, a relation or an accessor`, named2 = this.named(name), others = named2 ? [] : this.having(name, model.table);
      const beside = [...this.brings(model).keys()].filter((t) => this.tables.get(t)?.columns.has(name));
      if (beside.length) {
        beside.forEach(touch);
        return { is: "field", refs: beside.map((table2) => ({ table: table2, column: name })) };
      }
      if (others.length) this.unsure(`${message}${among(others)}`, scope, node);
      else if (this.foreign(model.klass) && !named2 || /notifications$/i.test(name)) this.unsure(`${message}. A package may add it`, scope, node);
      else this.remark(message, scope, node);
    }
    return OTHER2;
  }
  /** What a static property holds before something of this API sets it. */
  initial(klass, name) {
    return this.project.property(klass, name)?.kind === "nullkeyword" ? NOTHING : this.declared(klass, name) ?? UNKNOWN;
  }
  declared(klass, name) {
    for (const owner of this.project.ancestry(klass).flatMap((k) => [k, ...this.project.traits(k)])) {
      for (const statement of owner.node.body) {
        if (statement.kind !== "propertystatement") continue;
        const found = statement.properties.find((p) => text(p.name) === name);
        if (!found) continue;
        const first = found.value ? this.eval(found.value, new Scope(owner.file, owner, { is: "class", klass })) : NOTHING;
        return first.is === "other" ? this.typed(owner.file, found.type, klass) ?? this.blank(owner.file, found.type) : first;
      }
    }
    return null;
  }
  /** The columns that a relation asks for by itself, as in $this->hasMany(Comment::class)->where("live", 1). */
  conditions(model, relation2, target) {
    const name = [...model.relations].find(([, r]) => r === relation2)?.[0], found = name ? this.project.method(model.klass.name, name) : null;
    const id = `relation ${model.klass.name}::${name}`;
    if (!found || this.stack.includes(id)) return [];
    const last2 = [...walk(found.node.body)].filter((n) => n.kind === "return").at(-1)?.expr;
    if (last2?.kind !== "call" || last2.what.kind !== "propertylookup" || last2.what.what.kind !== "call") return [];
    this.stack.push(id);
    const query = fresh(target.table, target), outer = this.defining;
    query.pivotOf = model;
    query.relation = relation2;
    this.defining = query;
    this.inside(() => {
      const scope = new Scope(found.owner.file, found.owner, one(model));
      this.body(found.node, scope);
    });
    this.defining = outer;
    this.stack.pop();
    this.settle(query);
    return [...query.reads];
  }
  defining = null;
  /** Reading a relation uses the key on one side, and for many to many the table in between. */
  relationRead(model, relation2, target, message, scope, node, more = []) {
    const reads = [...more, ...this.conditions(model, relation2, target)];
    if (relation2.kind === "belongsTo") {
      this.use(model.table, "read", relation2.keys);
      this.data("read", target.table, message, [target.key, ...reads], [], scope, node);
    } else if (relation2.through) {
      this.data("read", relation2.through.table, `${message}: through this table`, relation2.through.keys, [], scope, node);
      this.data("read", target.table, message, [...relation2.keys, ...reads], [], scope, node);
    } else if (relation2.pivot) {
      this.data("read", relation2.pivot, `${message}: which ones belong together`, relation2.keys, [], scope, node);
      this.data("read", target.table, message, [target.key, ...reads], [], scope, node);
    } else this.data("read", target.table, message, [...relation2.keys, ...reads], [], scope, node);
    for (const [table, columns] of this.brings(target)) this.data("read", table, `A scope of ${target.klass.short} joins it`, [...columns], [], scope, node);
  }
  // -- calls -----------------------------------------------------------------
  call(node, scope) {
    this.seen.add(node);
    const { what } = node, whole = node.arguments[0]?.kind === "variadicplaceholder";
    if (whole) return this.callable(node, scope) ?? UNKNOWN;
    if (what.kind === "name") return this.fn(what.name.replace(/^\\/, ""), node, scope);
    if (what.kind === "staticlookup") return this.static(node, scope);
    if (what.kind !== "propertylookup" && what.kind !== "nullsafepropertylookup") return this.invoke(this.eval(what, scope), args(node).map((a2) => this.eval(a2, scope)), scope, node);
    const owner = this.eval(what.what, scope), name = this.member(what.offset, scope);
    if (!name) {
      args(node).forEach((a2) => this.eval(a2, scope));
      if (owner.is === "model" || owner.is === "query" || owner.is === "object") this.unsure(`The name of the method is chosen while running: ${source(what)}()`, scope, node);
      return OTHER2;
    }
    if (name === "json" && what.what.kind === "call" && text(what.what.what) === "response") return args(node).map((a2) => this.eval(a2, scope))[0] ?? OTHER2;
    return this.each(owner, (one2) => this.on(one2, name, node, scope));
  }
  /** A function that the code hands over instead of calling it: a closure, [$this, "name"] or $this->name(...). */
  callable(node, scope) {
    if (node?.kind === "closure" || node?.kind === "arrowfunc") return this.made(node, scope);
    const list = node?.kind === "array" && node.items.length === 2 && isString(node.items[1]?.value) && !node.items[0].key;
    if (list || node?.kind === "call" && node.arguments[0]?.kind === "variadicplaceholder") {
      const target = list ? node.items[0].value : node.what.what, name = list ? node.items[1].value.value : text(node.what.offset);
      if (!list && node.what.kind === "name") {
        const own = this.project.functions.get(this.project.resolve(scope.file, node.what).toLowerCase()) ?? this.project.functions.get(text(node.what).toLowerCase());
        return own ? { is: "method", found: { owner: outside(own.file), node: own.node }, self: NOTHING } : null;
      }
      const self = !list && node.what.kind === "staticlookup" ? either(this.classes(target, scope).map((klass2) => ({ is: "class", klass: klass2 }))) : this.eval(target, scope);
      const [klass] = this.classesOf(self), found = klass ? this.project.method(klass, name) : null;
      if (found) return { is: "method", found, self };
      if (list || node.what.kind === "name") return null;
      const given = { kind: "variable", name: "given", loc: node.loc };
      return { is: "function", scope, node: { kind: "arrowfunc", loc: node.loc, arguments: [{ kind: "parameter", name: { kind: "identifier", name: "given" }, type: null, value: null }], body: { ...node, arguments: [given] } } };
    }
    return null;
  }
  /** Runs what callable() found, or a variable that holds something of the kind. */
  invoke(value, given, scope, node) {
    return this.each(value, (one2) => {
      if (one2 === NEXT) return given[0] ?? OTHER2;
      if (one2.is === "text") {
        const [, klass, method = "__invoke"] = /^\\?([\w\\]+?)(?:(?:::|@)(\w+))?$/.exec(one2.value) ?? [], own = this.project.functions.get((klass ?? "").toLowerCase());
        const found2 = klass && this.project.classes.has(klass) ? this.project.method(klass, method) : own ? { owner: outside(own.file), node: own.node } : null;
        return found2 ? this.follow(found2, klass && this.project.classes.has(klass) ? this.make(klass, []) : NOTHING, given, scope, node) : OTHER2;
      }
      if (one2.is === "array" && one2.list?.length === 2) {
        const [method] = texts(one2.list[1]);
        if (method) {
          const [klass] = this.classesOf(one2.list[0]), found2 = klass ? this.project.method(klass, method) : null;
          if (found2) return this.follow(found2, one2.list[0], given, scope, node);
        }
      }
      if (one2.is === "other" && one2.unknown) {
        this.unsure("The function that runs here is chosen while running", scope, node);
        return OTHER2;
      }
      if (one2.is === "function") return this.call1(one2, given);
      if (one2.is === "method") return this.follow(one2.found, one2.self, given, scope, node);
      const found = one2.is === "object" ? this.project.method(one2.klass, "__invoke") : null;
      return found ? this.follow(found, one2, given, scope, node) : OTHER2;
    });
  }
  call1(value, given) {
    const { start } = value.node.loc, id = `{closure} ${value.scope.file.path}:${start.line}:${start.column}`;
    if (this.stack.includes(id)) {
      this.cut = Math.min(this.cut, this.stack.indexOf(id));
      return OTHER2;
    }
    this.stack.push(id);
    this.ran.add(value.node);
    this.waiting.delete(value.node);
    const inner = value.scope.copy();
    inner.top = false;
    value.node.arguments.forEach((p, i) => inner.vars.set(text(p.name), given[i] && given[i].is !== "other" ? given[i] : this.typed(value.scope.file, p.type) ?? given[i] ?? this.blank(value.scope.file, p.type)));
    this.body(value.node, inner);
    for (const used of value.node.uses ?? []) if (used.byref && inner.vars.has(text(used.name))) value.scope.vars.set(text(used.name), either([value.scope.vars.get(text(used.name)) ?? NOTHING, inner.vars.get(text(used.name))]));
    this.stack.pop();
    return inner.returned;
  }
  closure(node, scope, given) {
    if (!node) return OTHER2;
    return this.invoke(this.callable(node, scope) ?? this.eval(node, scope), given, scope, node);
  }
  fn(name, node, scope) {
    const given = args(node);
    if (name === "abort" || name === "abort_if" || name === "abort_unless") {
      const [test, code] = name === "abort" ? [null, given[0]] : given;
      if (test) this.eval(test, scope);
      const stop = { kind: "stop", text: `Stop with ${source(code)}` };
      if (!test) this.at(stop, scope, node);
      else this.at({ kind: "if", text: name === "abort_if" ? source(test) : `not (${source(test)})`, steps: this.inside(() => this.at(stop, scope, node)) }, scope, node);
      return OTHER2;
    }
    if (name === "event" || name === "broadcast") {
      this.event(given[0], scope, node);
      return OTHER2;
    }
    if (name === "dispatch" || name === "dispatch_sync") {
      this.job(this.eval(given[0], scope), scope, node);
      return OTHER2;
    }
    if (name === "app" || name === "resolve") return given.length ? this.resolved(this.eval(given[0], scope)) : { is: "class", klass: "App" };
    const own = this.project.functions.get(this.project.resolve(scope.file, node.what).toLowerCase()) ?? this.project.functions.get(name.toLowerCase());
    if (own) return this.inline({ owner: outside(own.file), node: own.node }, null, given, scope, node);
    if (name === "call_user_func" || name === "call_user_func_array") return this.closure(given[0], scope, given.slice(1).map((a2) => this.eval(a2, scope)));
    if (name === "config" || name === "env") {
      given.forEach((a2) => this.eval(a2, scope));
      return OTHER2;
    }
    if (name === "request" && !given.length) return { is: "request", klass: null, rules: null };
    if (name === "tap") {
      const value = this.eval(given[0], scope);
      if (given[1]) this.closure(given[1], scope, [value]);
      return value;
    }
    if (["with", "optional", "value", "iterator_to_array", "array_values", "array_filter", "array_unique", "array_reverse"].includes(name) && given.length === 1) {
      const f = this.callable(given[0], scope);
      return f ? this.invoke(f, [], scope, node) : this.eval(given[0], scope);
    }
    if (name === "collect") {
      const held = this.eval(given[0], scope);
      return this.each(held, (one2) => one2.is === "other" ? { is: "array", keys: null, items: /* @__PURE__ */ new Map(), each: one2 } : one2);
    }
    if (name === "auth") return this.guardOf(given[0], scope);
    if (name === "array_merge" || name === "compact") {
      if (name === "compact") return { is: "array", keys: given.flatMap(strings), items: /* @__PURE__ */ new Map() };
      const lists = given.map((a2) => this.eval(a2, scope));
      return lists.reduce((a2, b) => a2.is === "array" && b.is === "array" ? both(a2, b) : a2.is === "array" ? { ...a2, open: true } : b.is === "array" ? { ...b, open: true } : a2);
    }
    const values = given.map((a2) => this.callable(a2, scope) ?? this.eval(a2, scope)), list = values.find((v) => v.is === "array" || v.is === "row" && v.many || v.is === "models");
    let made = OTHER2;
    for (const v of values) if (v.is === "function" || v.is === "method") made = this.invoke(v, list ? [this.element(list)] : [], scope, node);
    if (name === "array_map") return { is: "array", keys: null, items: /* @__PURE__ */ new Map(), each: made };
    if (list && /^array_|^iterator_to_array$/.test(name)) return list;
    if ((name === "count" || name === "sizeof") && values[0]?.is === "object") {
      const own2 = this.project.method(values[0].klass, "count");
      if (own2) this.follow(own2, values[0], [], scope, node);
    }
    if (name === "json_encode" && values[0]) this.shaped(values[0], scope, node);
    if (["max", "min", "count", "in_array", "is_array", "isset", "empty", "is_null"].includes(name)) return OTHER2;
    if (["trim", "strtoupper", "strtolower"].includes(name) && texts(values[0]).length) return values[0];
    if (name === "sprintf" && values[0]?.is === "text") {
      let n = 0;
      const parts = values[0].value.split(/%(?:\d+\$)?[sdfu]/), all = [];
      parts.forEach((p, i) => {
        if (i) all.push(values[++n] ?? OTHER2);
        all.push({ is: "text", value: p });
      });
      return written(all);
    }
    if (["session", "cache"].includes(name)) return given.length ? UNKNOWN : { is: "class", klass: "Cache" };
    if (["end", "reset", "current", "next", "prev"].includes(name) && list) return this.element(list);
    if (name === "implode" && given.length === 2 && values[1].is === "array") {
      const list2 = (values[1].list ?? []).flatMap((v, i) => i && values[0].is === "text" ? [values[0], v] : [v]);
      if (list2.length) return written(values[1].open ? [...list2, OTHER2] : list2);
    }
    const result = merged(values);
    return result.is === "other" && !HELPERS.has(name) ? UNKNOWN : result;
  }
  resolved(value) {
    const named2 = texts(value).filter((t) => this.bindings.has(t)), made = [...this.classesOf(value), ...named2].map((klass) => this.make(klass, []));
    return made.length ? either(made) : UNKNOWN;
  }
  static(node, scope) {
    const classes = this.classes(node.what.what, scope);
    if (classes.length) return either(classes.map((klass) => this.staticOn(klass, node, scope)));
    const name = text(node.what.offset);
    for (const a2 of args(node)) if (this.callable(a2, scope)) this.closure(a2, scope, []);
    else this.eval(a2, scope);
    if (this.suspicious(name) || FILTERS.test(name) || name === "query") this.unsure(`The class before ::${name}() is chosen while running`, scope, node);
    return OTHER2;
  }
  /** parent::save() where the parent is a class of Laravel, so that its code is not in the project. */
  above(name, node, scope) {
    const { self } = scope, model = self?.is === "class" ? this.models.get(self.klass) : void 0;
    if (self?.is === "resource" && name === "toArray") return self.inner;
    if (self?.is === "query") return this.query(self, name, node, scope);
    const asks = READS.has(name) || WRITES.has(name) || RAW.has(name) || PLAIN.has(name) || FILTERS.test(name);
    if (self?.is === "model" && (asks || SAME.has(name) || /^(newEloquentBuilder|resolveRouteBinding(Query)?)$/.test(name))) return name === "newEloquentBuilder" ? this.begin(self.model) : this.onModel(self, name, node, scope, true);
    if (model && asks) return this.query(this.begin(model), name, node, scope);
    args(node).forEach((a2) => {
      if (this.callable(a2, scope)) this.closure(a2, scope, []);
      else this.eval(a2, scope);
    });
    return OTHER2;
  }
  staticOn(klass, node, scope) {
    const name = text(node.what.offset), last2 = short(klass), given = args(node);
    const model = this.models.get(klass);
    if (["parentreference"].includes(node.what.what.kind)) {
      const found = scope.klass?.parent ? this.project.method(scope.klass.parent, name) : null;
      if (found) return this.run(found, scope.self, given.map((a2) => this.eval(a2, scope)));
      return this.above(name, node, scope);
    }
    if (model) {
      const own = this.project.method(klass, name);
      if (own?.node.isStatic || own && scope.self?.is === "model" && scope.self.model === model) return this.inline(own, own.node.isStatic ? { is: "class", klass } : scope.self, given, scope, node);
      if (name === "observe") return OTHER2;
      if (/^(withoutEvents|unguarded|withoutTouching|withoutTimestamps|withoutBroadcasting)$/.test(name)) return this.closure(given[0], scope, []);
      return this.query(this.begin(model), name, node, scope);
    }
    if (this.project.classes.has(klass)) {
      if (/^dispatch/.test(name) && !this.project.is(klass, "Facade") && !this.project.method(klass, name)) {
        const made = this.make(klass, given.map((a2) => this.eval(a2, scope)));
        if (/\\Events\\/.test(klass)) this.fire(klass, made, scope, node);
        else this.job(made, scope, node);
        return OTHER2;
      }
      if ((this.project.is(klass, "JsonResource") || this.project.is(klass, "ResourceCollection")) && (name === "collection" || name === "make")) {
        const inner = this.eval(given[0], scope);
        return this.resource(klass, name === "collection" ? this.element(inner) : inner, scope, node);
      }
      const found = this.project.method(klass, name);
      const self = scope.self?.is === "object" && this.project.ancestry(scope.self.klass).some((k) => k.name === klass) ? scope.self : { is: "class", klass };
      if (found) return this.inline(found, self, given, scope, node);
      const magic = this.project.method(klass, "__callStatic"), accessor = this.project.is(klass, "Facade") ? this.project.method(klass, "getFacadeAccessor") : null;
      if (accessor) {
        const made = this.resolved(this.run(accessor, { is: "class", klass }, []));
        if (made.is !== "other") return this.each(made, (one2) => this.on(one2, name, node, scope));
        if (/^dispatch/.test(name) && given[0]) this.job(this.eval(given[0], scope), scope, node);
      }
      const values = given.map((a2) => this.eval(a2, scope)), info = this.project.classes.get(klass);
      if (magic) return this.follow(magic, self, [{ is: "text", value: name }, { is: "array", keys: null, items: /* @__PURE__ */ new Map(), list: values }], scope, node);
      if (info.node.kind === "enum" && ["cases", "from", "tryFrom"].includes(name)) return name === "cases" ? OTHER2 : { is: "object", klass, props: /* @__PURE__ */ new Map() };
      if (accessor ? this.suspicious(name) || /^dispatch/.test(name) : this.whole(info)) this.unsure(`${info.short}::${name}() ${accessor ? "leads to something that is not known" : "does not exist in the project"}`, scope, node);
      else if (!this.whole(info) && this.outside(info, name)) this.unsure(`${info.short}::${name}() is code outside the project`, scope, node);
      return OTHER2;
    }
    if (last2 === "App" && ["make", "makeWith", "get"].includes(name)) return this.resolved(this.eval(given[0], scope));
    if (last2 === "Validator" && name === "make") {
      this.eval(given[0], scope);
      if (given[1]) return { is: "request", klass: null, rules: this.anyRules(given[1], scope, node) };
    }
    if (last2 === "DB") return this.db(name, given, node, scope);
    if (last2 === "Http") return this.http({ is: "class", klass: "Http" }, name, given, scope, node);
    if ((last2 === "Auth" || last2 === "Password") && LOGIN.test(name)) return this.login(name, given, scope, node);
    if (last2 === "Password" && name === "broker") return { is: "class", klass: "Password" };
    if (last2 === "Auth" && name === "user") return this.user();
    if (last2 === "Auth" && name === "guard") return this.guardOf(given[0], scope);
    if (last2 === "Pipeline") return this.pipeline({ is: "object", klass, props: /* @__PURE__ */ new Map() }, name, given, scope, node);
    if (last2 === "Mail" && /^(to|cc|bcc|mailer|locale)$/.test(name)) {
      given.forEach((a2) => this.eval(a2, scope));
      return { is: "class", klass };
    }
    if (last2 === "Mail" || last2 === "Notification") return this.mail(node, scope, given);
    if (last2 === "Event" && name === "dispatch") {
      this.event(given[0], scope, node);
      return OTHER2;
    }
    if ((last2 === "Bus" || last2 === "Queue") && ["dispatch", "push", "dispatchSync"].includes(name)) {
      this.job(this.eval(given[0], scope), scope, node);
      return OTHER2;
    }
    if (last2 === "Bus" && ["chain", "batch"].includes(name)) {
      const jobs = this.eval(given[0], scope);
      for (const one2 of jobs.is === "array" ? jobs.list ?? [] : [jobs]) this.job(one2, scope, node);
      return OTHER2;
    }
    if (last2 === "Gate" && ["authorize", "allows", "denies", "check"].includes(name)) {
      this.authorize(given, scope, node);
      return OTHER2;
    }
    if (last2 === "Cache" && /^(remember|rememberForever|flexible)$/.test(name)) {
      let value = OTHER2;
      const steps = this.inside(() => {
        value = this.closure(given.at(-1), scope, []);
      });
      if (steps.length) this.at({ kind: "if", text: `${source(given[0])} is not in the cache`, steps }, scope, node);
      return value;
    }
    if (last2 === "Artisan" && /^(call|queue|callSilent)$/.test(name)) {
      this.unsure(`The command ${source(given[0])} is run, and its code is not followed`, scope, node);
      return OTHER2;
    }
    let result = OTHER2;
    for (const a2 of given) if (this.callable(a2, scope)) result = this.closure(a2, scope, []);
    else {
      const held = this.eval(a2, scope);
      if (last2 !== "Arr" && !(last2 === "Cache" && /^(put|forever|add|set|putMany)$/.test(name))) this.handed(held, `${last2}::${name}()`, scope, node);
      if (held.is === "array" && last2 !== "Route") {
        for (const one2 of held.list ?? []) if (one2.is === "function") this.invoke(one2, [], scope, node);
      }
    }
    if (last2 === "Schema" && !/^(has|get|connection)/.test(name)) this.unsure(`Schema::${name}() changes the database itself`, scope, node);
    if ((last2 === "Cache" || last2 === "Session") && /^(get|pull|many)$/.test(name)) return UNKNOWN;
    return result;
  }
  /** A query of a model starts with the conditions that the model adds to all of them. */
  begin(model) {
    const query = fresh(model.table, model), always = this.project.property(model.klass.name, "with");
    for (const item2 of always?.kind === "array" ? always.items : []) if (isString(item2?.value)) query.with.push(item2.value.value);
    if (model.softDeletes) query.reads.add("deleted_at");
    for (const { file, klass, node } of model.scopes) {
      const id = `${klass.name}::scope ${node.loc.start.line}`;
      if (this.stack.includes(id)) continue;
      this.stack.push(id);
      const scope = new Scope(file, klass, { is: "class", klass: klass.name });
      this.parameters(node, scope, [query, one(model)]);
      this.inside(() => this.body(node, scope));
      this.stack.pop();
    }
    const own = this.builderOf(model), constructor = own ? this.project.method(own, "__construct") : null;
    if (constructor && !this.stack.includes(`${own}::__construct`)) {
      this.stack.push(`${own}::__construct`);
      const scope = new Scope(constructor.owner.file, constructor.owner, query);
      this.parameters(constructor.node, scope, []);
      this.inside(() => this.body(constructor.node, scope));
      this.stack.pop();
    }
    return query;
  }
  /** The class of the project that a model uses for its queries. */
  builderOf(model) {
    const method = this.project.method(model.klass.name, "newEloquentBuilder"), set = this.project.property(model.klass.name, "builder");
    const made = method && [...walk(method.node.body)].find((n) => n.kind === "new" && n.what.kind === "name");
    if (made) return this.project.resolve(method.owner.file, made.what);
    if (set) return this.project.literal(model.klass.file, set);
    const named2 = (model.klass.node.attrGroups ?? []).flatMap((g) => g.attrs).find((a2) => short(text(a2)) === "UseEloquentBuilder")?.args?.[0];
    return named2 ? this.project.literal(model.klass.file, named2.value ?? named2) : null;
  }
  /** A call into another class of the project becomes a step of its own when something happens there. */
  inline(found, self, given, scope, node) {
    return this.follow(found, self, this.ordered(found.node, given, scope), scope, node);
  }
  /** What ...$values puts in the place of parameters. When the list is not known, each place that is left can hold any of it. */
  spread(node, scope, left) {
    const held = this.eval(node.what, scope);
    if (held.is === "array" && held.list?.length) return { list: held.list.map((v, i) => held.items.get(String(i)) ?? v), named: /* @__PURE__ */ new Map() };
    if (held.is === "array" && held.items.size) return { list: [], named: new Map([...held.items].filter(([k]) => !/^\d+$/.test(k))) };
    return { list: Array.from({ length: Math.max(0, left) }, () => held.is === "array" && held.each || (held.is === "array" && !held.open && !held.keys?.length ? OTHER2 : this.element(held))), named: /* @__PURE__ */ new Map() };
  }
  /** The values for the parameters of a method, also when they are given by name. */
  ordered(method, given, scope) {
    const result = [];
    const named2 = (name, value) => {
      const at = method.arguments.findIndex((p) => text(p.name) === name);
      result[at === -1 ? result.length : at] = value;
    };
    for (const a2 of given) {
      if (a2?.kind === "namedargument") named2(a2.name, this.eval(a2.value, scope));
      else if (a2?.kind === "variadic") {
        const spread = this.spread(a2, scope, method.arguments.length - result.length);
        result.push(...spread.list);
        for (const [k, v] of spread.named) named2(k, v);
      } else result.push(this.callable(a2, scope) ?? this.eval(a2, scope));
    }
    return Array.from(result, (v) => v ?? OTHER2);
  }
  /** Steps that say the same are kept once. A large project has millions of them, and few different ones. */
  same(step) {
    if (this.kept.has(step)) return step;
    if (step.steps) step.steps = step.steps.map((s) => this.same(s));
    const { steps, ...own } = step, key = digest(`${JSON.stringify(own)} ${(steps ?? []).map((s) => this.kept.get(s)).join()}`), known = this.alike.get(key);
    if (known) return known;
    this.alike.set(key, step);
    this.kept.set(step, this.alike.size);
    return step;
  }
  alike = /* @__PURE__ */ new Map();
  kept = /* @__PURE__ */ new WeakMap();
  /** Whether a method says nothing about the object it is called on, so that it does the same for every one. */
  alone(node) {
    let known = this.lonely.get(node);
    if (known === void 0) this.lonely.set(node, known = ![...walk(node.body)].some((n) => n.kind === "variable" && (n.name === "this" || typeof n.name !== "string") || /^(self|static|parent)reference$/.test(n.kind) || n.kind === "name" && /^(self|static|parent)$/i.test(n.name)));
    return known;
  }
  lonely = /* @__PURE__ */ new WeakMap();
  follow(found, self, values, scope, node) {
    let result = OTHER2, steps;
    const alone = self !== null && self.is !== "query" && this.alone(found.node), print = () => [alone ? `of ${"klass" in self ? self.klass : self.is === "model" ? self.model.klass.name : self.is}` : fingerprint(self ?? NOTHING), ...values.map((v) => fingerprint(v))], before = this.remember ? print() : [null];
    const key = before.includes(null) ? null : digest(`${found.owner.name || found.owner.file.path}::${text(found.node.name)}:${found.node.loc.start.line} ${this.sending} ${this.acting} ${this.state} ${before.join("")}`), again = this.calls >= CALLS ? this.latest.get(found.node) : void 0;
    const known = (key === null ? void 0 : this.memory.get(key)) ?? again;
    if (known && known === again) {
      this.short = true;
      this.cut = -1;
    }
    if (known) {
      steps = known.steps;
      result = known.itself && self ? self : copy(known.result) ?? OTHER2;
      if (known.after && self?.is === "object") for (const [k, v] of known.after) self.props.set(k, copy(v));
      for (const [k, v] of known.wrote ?? []) this.setStatic(k, copy(v) ?? v);
      add(this.usage, known.usage);
      for (const n of known.ran) {
        this.ran.add(n);
        this.waiting.delete(n);
      }
      for (const [n, at] of known.waiting) if (!this.ran.has(n)) this.waiting.set(n, at);
    } else {
      this.calls++;
      const outer = this.usage, wrote = this.wrote, cut = this.cut, depth = this.stack.length, waiting = this.waiting, ran = this.ran;
      this.usage = /* @__PURE__ */ new Map();
      this.waiting = /* @__PURE__ */ new Map();
      this.ran = /* @__PURE__ */ new Set();
      this.cut = Infinity;
      this.wrote = /* @__PURE__ */ new Map();
      const old = key !== null && self?.is === "object" ? new Map(self.props) : /* @__PURE__ */ new Map();
      steps = this.inside(() => {
        result = this.run(found, self, values);
      }).map((s) => this.same(s));
      const whole = this.cut >= depth;
      this.cut = whole ? cut : Math.min(cut, this.cut);
      const itself = self !== null && result === self, kept = copy(result);
      const now = key !== null && kept && whole ? print() : null, after = now && self?.is === "object" && now[0] !== before[0] ? changes(old, self.props) : void 0;
      if (now && now.slice(1).join("") === before.slice(1).join("") && (now[0] === before[0] || after)) this.memory.set(key, { steps, usage: this.usage, result: kept, waiting: this.waiting, ran: this.ran, itself, after, wrote: new Map([...this.wrote].map(([k, v]) => [k, copy(v) ?? v])) });
      this.latest.set(found.node, { steps, usage: this.usage, result: kept ?? OTHER2, waiting: this.waiting, ran: this.ran });
      for (const n of this.ran) {
        ran.add(n);
        waiting.delete(n);
      }
      for (const [n, at] of this.waiting) if (!ran.has(n)) waiting.set(n, at);
      for (const [k, v] of this.wrote) wrote.set(k, v);
      this.wrote = wrote;
      this.waiting = waiting;
      this.ran = ran;
      add(outer, this.usage);
      this.usage = outer;
    }
    const name = self !== null && self === scope.self || !found.owner.name ? `${text(found.node.name)}()` : `${found.owner.short}::${text(found.node.name)}()`;
    if (steps.length) this.at({ kind: "call", text: name, steps }, scope, node);
    return result;
  }
  /** Auth, or one guard of it, which is written "contact@\\Auth". */
  guardOf(name, scope) {
    const [guard] = name ? texts(this.eval(name, scope)) : [];
    return { is: "class", klass: guard ? `${guard}@\\Auth` : "Auth" };
  }
  /** What Laravel does itself when somebody logs in or asks for a new password. */
  login(name, given, scope, node, guard) {
    const values = given.map((a2) => this.callable(a2, scope) ? OTHER2 : this.eval(a2, scope)), user = this.user(guard), [first] = values;
    if (user.is !== "model") {
      this.unsure(`${name}() looks for a user, and there is no model User`, scope, node);
      return OTHER2;
    }
    const { model } = user, columns = this.tables.get(model.table)?.columns, keys = first?.is === "array" && first.keys?.length ? first.keys.filter((k) => k !== "password" && k !== "password_confirmation" && k !== "token") : ["email"];
    if (/UsingId$/.test(name)) {
      this.data("read", model.table, "Find the user, and log in", [model.key], [], scope, node);
      return user;
    }
    const known = keys.filter((k) => !columns || columns.has(k));
    this.data("read", model.table, "Find the user", [...known, ...name === "sendResetLink" || name === "reset" ? [] : ["password"]], [], scope, node);
    if (name === "sendResetLink" || name === "reset") {
      const tokens = ["password_reset_tokens", "password_resets"].find((t) => this.tables.has(t)) ?? "password_reset_tokens";
      if (name === "reset") this.data("delete", tokens, "Check and remove the token for a new password", ["email", "token", "created_at"], [], scope, node);
      else this.data("create", tokens, "Keep a token for a new password", ["email", "created_at"], ["email", "token", "created_at"], scope, node);
    }
    if (name === "reset") {
      for (const a2 of given) if (this.callable(a2, scope)) this.closure(a2, scope, [user, OTHER2]);
    }
    return OTHER2;
  }
  /** The guard that a middleware such as auth:contact chose, for this API. */
  acting = "";
  /** The model of each guard, as config/auth.php says it. */
  guards = null;
  readGuards() {
    const result = /* @__PURE__ */ new Map(), file = this.project.files.find((f) => f.path === "config/auth.php"), all = file ? [...walk(file.tree)] : [];
    const part = (list, key) => list?.kind === "array" ? list.items.find((i) => i?.key?.value === key)?.value : void 0;
    const top = all.find((n) => n.kind === "return")?.expr, name = (n) => [...walk(n)].filter((x) => isString(x)).at(-1)?.value ?? "";
    for (const guard of part(top, "guards")?.items ?? []) {
      const model = part(part(part(top, "providers"), name(part(guard?.value, "provider") ?? {})), "model"), found = model && [...walk(model)].find((n) => n.kind === "staticlookup");
      if (isString(guard?.key)) result.set(guard.key.value, this.models.get(found ? this.project.resolve(file, found.what) : name(model ?? {})));
    }
    result.set("", result.get(name(part(part(top, "defaults"), "guard") ?? {})));
    return result;
  }
  /** Who is logged in: the model of the guard that is named, or of the one that this API uses. */
  user(guard = this.acting) {
    this.guards ??= this.readGuards();
    const model = this.guards.get(guard) ?? this.guards.get("") ?? [...this.models.values()].find((m) => m.klass.short === "User");
    return model ? one(model) : OTHER2;
  }
  on(owner, name, node, scope) {
    const given = args(node);
    if (owner.is === "query") return this.query(owner, name, node, scope);
    if (this.macros.has(name) && !(owner.is === "object" && this.project.method(owner.klass, name)) && owner.is !== "model") {
      const added = this.macro(owner, name, given, scope, node);
      if (added) return added;
    }
    if (owner.is === "function" && /^(call|bindTo|bind)$/.test(name) && given[0]) {
      const inner = owner.scope.copy(), bound = { is: "function", node: owner.node, scope: inner };
      inner.self = this.eval(given[0], scope);
      return name === "call" ? this.invoke(bound, given.slice(1).map((a2) => this.eval(a2, scope)), scope, node) : bound;
    }
    if (owner.is === "class" && short(owner.klass) === "App" && name === "call") return this.closure(given[0], scope, []);
    if (owner.is === "class" && short(owner.klass) === "App" && ["make", "makeWith", "get"].includes(name)) return this.resolved(this.eval(given[0], scope));
    if ((owner.is === "function" || owner.is === "method" || owner.is === "object") && name === "__invoke") return this.invoke(owner, given.map((a2) => this.eval(a2, scope)), scope, node);
    if (owner.is === "connection") return this.db(name, given, node, scope, owner.name);
    if (owner.is === "class" && short(owner.klass) === "Http") return this.http(owner, name, given, scope, node);
    if (owner.is === "class" && /^(Auth|Password)$/.test(short(owner.klass)) && LOGIN.test(name)) return this.login(name, given, scope, node, owner.klass.includes("@") ? owner.klass.split("@")[0] : void 0);
    if (owner.is === "class" && short(owner.klass) === "Auth" && name === "user") return this.user(owner.klass.includes("@") ? owner.klass.split("@")[0] : void 0);
    if (owner.is === "class" && short(owner.klass) === "Auth" && name === "guard") return this.guardOf(given[0], scope);
    if (owner.is === "class" && short(owner.klass) === "Mail") {
      if (/^(send|sendNow|queue|later)$/.test(name)) return this.mail(node, scope, given);
      given.forEach((a2) => this.eval(a2, scope));
      return owner;
    }
    if (owner.is === "object" && short(owner.klass) === "Pipeline") return this.pipeline(owner, name, given, scope, node);
    if (name === "toResource" && given[0]) return either(this.classesOf(this.eval(given[0], scope)).map((klass) => this.resource(klass, this.element(owner).is === "other" ? owner : this.element(owner), scope, node)));
    if (owner.is === "array" && ["only", "except", "merge"].includes(name)) {
      const other = this.eval(given[0], scope), names = given.flatMap((a2) => this.words(a2, scope));
      if (name === "merge") return other.is === "array" ? both(owner, other) : { ...owner, open: true };
      if (name === "only") return { is: "array", keys: names, items: new Map([...owner.items].filter(([k]) => names.includes(k))) };
      return { ...owner, keys: owner.keys?.filter((k) => !names.includes(k)) ?? null, items: new Map([...owner.items].filter(([k]) => !names.includes(k))) };
    }
    if (owner.is === "request") {
      if (name === "route" && given.length) return UNKNOWN;
      const own = owner.klass ? this.project.method(owner.klass, name) : null;
      if (own) return this.inline(own, owner, node.arguments, scope, node);
      if (name === "user") return this.user(given[0] ? texts(this.eval(given[0], scope))[0] : void 0);
      if (/^validate(WithBag)?$/.test(name) && given.length) return { is: "array", keys: this.anyRules(given[name === "validate" ? 0 : 1], scope, node), items: /* @__PURE__ */ new Map() };
      if (name === "validated" || name === "safe") return { is: "array", keys: owner.rules, items: /* @__PURE__ */ new Map() };
      if (name === "only") return { is: "array", keys: given.flatMap(strings), items: /* @__PURE__ */ new Map() };
      if (name === "all" || name === "input" || name === "except") {
        given.forEach((a2) => this.callable(a2, scope) ? this.closure(a2, scope, []) : this.eval(a2, scope));
        return given.length && name !== "except" ? OTHER2 : { is: "array", keys: null, items: /* @__PURE__ */ new Map() };
      }
      for (const a2 of given) if (this.callable(a2, scope)) this.closure(a2, scope, [OTHER2]);
    }
    if (owner.is === "resource") {
      if (name === "whenLoaded") return OTHER2;
      if (name === "additional") return owner;
      const own = this.project.method(owner.klass, name);
      if (own) return this.inline(own, owner, node.arguments, scope, node);
      if (name === "whenHas" && isString(given[0])) this.each(owner.inner, (inner) => this.property(inner, given[0].value, scope, node));
      if (RESOURCE2.test(name)) {
        let result = OTHER2;
        for (const a2 of given) if (this.callable(a2, scope)) result = this.closure(a2, scope, [OTHER2]);
        else this.eval(a2, scope);
        return /^(when|unless|transform)/.test(name) ? result : owner;
      }
      return this.each(owner.inner, (inner) => this.on(inner, name, node, scope));
    }
    if (owner.is === "object") {
      if (name === "authorize") {
        this.authorize(given, scope, node);
        return OTHER2;
      }
      if (name === "validate" && given[1] && !this.project.method(owner.klass, name)) return { is: "array", keys: this.anyRules(given[1], scope, node), items: /* @__PURE__ */ new Map() };
      if ((name === "dispatch" || name === "dispatchSync") && !this.project.method(owner.klass, name)) {
        this.job(this.eval(given[0], scope), scope, node);
        return OTHER2;
      }
      const found = this.project.method(owner.klass, name);
      if (found) return this.inline(found, owner, node.arguments, scope, node);
      if (name === "make" && given.length === 1 && /App|Container/i.test(short(owner.klass))) return this.resolved(this.eval(given[0], scope));
      const held = owner.props.get(name);
      if (held) return this.invoke(held, given.map((a2) => this.eval(a2, scope)), scope, node);
      if (/^(when|unless|tap|pipe)$/.test(name) && given.length) {
        let result = OTHER2;
        for (const a2 of given) if (this.callable(a2, scope)) result = this.closure(a2, scope, [owner]);
        else this.eval(a2, scope);
        return name === "pipe" ? result : owner;
      }
      const klass = this.project.classes.get(owner.klass), magic = this.project.method(owner.klass, "__call");
      if (magic) return this.follow(magic, owner, [{ is: "text", value: name }, { is: "array", keys: null, items: /* @__PURE__ */ new Map(), list: given.map((a2) => this.callable(a2, scope) ?? this.eval(a2, scope)) }], scope, node);
      given.forEach((a2) => {
        if (this.callable(a2, scope)) this.closure(a2, scope, []);
        else this.handed(this.eval(a2, scope), `${name}()`, scope, node);
      });
      if (klass && (klass.node.kind === "interface" || klass.node.isAbstract) && this.declares(klass, name)) {
        const several = this.kinds(klass), runs = several.map((k) => [k, this.project.method(k.name, name)]);
        if (!several.length || several.length > KINDS || runs.some(([, found2]) => !found2)) this.unsure(`${klass.short}::${name}() ${several.length ? `can be that of ${several.slice(0, 5).map((k) => k.short).join(", ")}${several.length > 5 ? ` and ${several.length - 5} more` : ""}` : "has no code in this project"}`, scope, node);
        if (several.length > KINDS) return OTHER2;
        const values = given.map((a2) => this.callable(a2, scope) ?? this.eval(a2, scope)), results = [];
        for (const [k, found2] of runs) {
          if (!found2) continue;
          const made = this.make(k.name, []), steps = this.inside(() => {
            results.push(made.is === "model" ? this.onModel({ ...made, bound: void 0 }, name, node, scope) : this.follow(found2, made, values, scope, node));
          });
          if (steps.length) this.at({ kind: "if", text: `The ${klass.short} is a ${k.short}`, steps }, scope, node);
        }
        return results.length ? either(results) : OTHER2;
      } else if (klass && klass.node.kind !== "enum" && !SAME.has(name)) {
        const queued = this.project.method(owner.klass, "handle") && /^(delete|release|fail)$/.test(name);
        if (this.whole(klass)) this.unsure(`${klass.short}::${name}() does not exist in the project`, scope, node);
        else if (!queued && this.outside(klass, name)) this.unsure(`${klass.short}::${name}() is code outside the project`, scope, node);
      }
      return SAME.has(name) ? owner : OTHER2;
    }
    if (owner.is === "model") return this.onModel(owner, name, node, scope);
    if (owner.is === "models" || owner.is === "row" && owner.many || owner.is === "array") {
      const item2 = this.element(owner);
      if (item2.is === "other" && item2.unknown && (/^(load|loadMissing|loadCount|loadMorph|loadExists|loadSum|toQuery|fresh)$/.test(name) || this.leads().has(name.toLowerCase()) && !this.macros.has(name) && !COUNTS.test(name) && !SAME.has(name) && !/^(map|each|flatMap|filter|get|first|last|where|find|pull|shift|pop)/.test(name))) this.unsure(`${name}() may use a table, but it is not clear what ${source(node.what.what)} holds`, scope, node);
      if (NUMBER.has(name) && isString(given[0]) && item2.is === "model") this.property(item2, given[0].value, scope, node);
      if (name === "load" && owner.is === "models") {
        this.eager(owner.model, given.flatMap((a2) => this.names(a2)), owner.loaded, scope, node, this.shapes(given, scope));
        return owner;
      }
      let mapped = OTHER2;
      const steps = this.inside(() => {
        for (const a2 of given) {
          const held = this.callable(a2, scope) ?? this.eval(a2, scope);
          if (["function", "method", "object"].includes(held.is)) mapped = this.invoke(held, name === "reduce" ? [OTHER2, item2] : name === "pipe" || name === "tap" || name === "when" ? [owner] : [item2], scope, node);
        }
      });
      if (steps.length) this.at({ kind: "loop", text: `for each of ${source(node.what.what)}`, steps }, scope, node);
      if (ONE.has(name) || ["last", "random", "pop", "shift"].includes(name)) return item2;
      if ((name === "get" || name === "pull") && given.length) {
        const held = owner.is === "array" && isString(given[0]) ? owner.items.get(given[0].value) : void 0;
        return held ?? (given[1] ? either([item2, this.callable(given[1], scope) ?? this.eval(given[1], scope)]) : item2);
      }
      if (/^(chunk|split|splitIn|partition|sliding|chunkWhile|groupBy)$/.test(name) && owner.is !== "array") return { is: "array", keys: null, items: /* @__PURE__ */ new Map(), each: owner };
      if (name === "map" || name === "flatMap" || name === "mapWithKeys" || name === "mapInto" || name === "through") return { is: "array", keys: null, items: /* @__PURE__ */ new Map(), each: mapped };
      return SAME.has(name) || /^(each|where.*|chunk|split|splitIn|partition|skip|slice|take|takeWhile|skipWhile|shuffle|nth|forPage|diff|intersect|duplicates|only|except|sliding|zip|pad|dedupe|getCollection|setCollection|items|withQueryString|appends|through|tap|pipe|when|unless|getIterator|lazy|remember|eager|values|collapse|flatten|sole|toBase|find|get|pull)$/.test(name) ? owner : item2.is === "model" && !COUNTS.test(name) ? UNKNOWN : OTHER2;
    }
    const before = this.steps.length;
    for (const a2 of given) if (this.callable(a2, scope)) this.closure(a2, scope, []);
    else this.handed(this.eval(a2, scope), `${name}()`, scope, node);
    const root = node.what.what;
    if (name === "chain" || name === "withChain") {
      const jobs = this.eval(given[0], scope);
      if (jobs.is === "array") for (const one2 of jobs.list ?? []) this.job(one2, scope, node);
    }
    if (this.steps.length === before && WRITES.has(name) && !["push", "create", "insert"].includes(name) && root.kind === "variable") {
      this.unsure(`$${root.name}->${name}() may change a table, but it is not clear what $${root.name} is`, scope, node);
      return OTHER2;
    }
    if (name === "get" && /propertylookup$/.test(root.kind) && text(root.offset) === "attributes") return UNKNOWN;
    if (owner.is !== "other" || !owner.unknown) return OTHER2;
    if (!this.suspicious(name)) return UNKNOWN;
    this.unsure(`${name}() may use a table, but it is not clear what ${source(root)} is`, scope, node);
    return OTHER2;
  }
  /** app(Pipeline::class)->send($query)->through([A::class])->thenReturn() */
  pipeline(self, name, given, scope, node) {
    const values = given.map((a2) => this.callable(a2, scope) ?? this.eval(a2, scope));
    if (name === "send") self.props.set("passable", values[0] ?? OTHER2);
    else if (name === "via") self.props.set("via", values[0] ?? OTHER2);
    else if (name === "through" || name === "pipe") {
      const before = self.props.get("pipes"), next = values[0]?.is === "array" ? values[0].list ?? [] : values;
      self.props.set("pipes", { is: "array", keys: null, items: /* @__PURE__ */ new Map(), list: [...before?.is === "array" ? before.list ?? [] : [], ...next], open: values[0]?.is === "other" });
    } else if (name === "then" || name === "thenReturn") {
      const pipes = self.props.get("pipes"), [via] = texts(self.props.get("via") ?? NOTHING);
      let passed = self.props.get("passable") ?? OTHER2;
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
  declares(klass, method) {
    return [klass, ...klass.interfaces.map((i) => this.project.classes.get(i)).filter((k) => k !== void 0), ...this.project.ancestry(klass.name)].some((k) => k.node.body.some((n) => n.kind === "method" && text(n.name) === method));
  }
  onModel(owner, name, node, scope, above = false) {
    if (this.defining && /^(has(One|Many)(Through)?|belongsTo(Many)?|morph(One|Many|To|ToMany|edByMany))$/.test(name)) return this.defining;
    const { model } = owner, given = args(node), relation2 = model.relations.get(name);
    const named2 = snake(model.klass.short).replaceAll("_", " ");
    if (relation2) {
      const target = this.models.get(relation2.model);
      if (!target) {
        if (relation2.kind === "morphTo") {
          this.use(model.table, "read", relation2.keys);
          if (/^(associate|dissociate)$/.test(name)) for (const k of relation2.keys) owner.pending.add(k);
        }
        this.unsure(`The relation ${name}() can lead to several tables`, scope, node);
        return OTHER2;
      }
      const query = this.begin(target);
      for (const c of this.conditions(model, relation2, target)) query.reads.add(c);
      for (const k of relation2.kind === "belongsTo" ? [target.key] : relation2.pivot ? [target.key] : relation2.keys) query.reads.add(k);
      if (relation2.pivot) query.extra.set(relation2.pivot, new Set(relation2.keys));
      if (relation2.through) query.extra.set(relation2.through.table, new Set(relation2.through.keys));
      return Object.assign(query, { relation: relation2, pivotOf: model, of: owner });
    }
    const own = this.project.method(model.klass.name, name);
    if (own && !above && !this.scoped(model, name)) return this.inline(own, owner, node.arguments, scope, node);
    const asks = !["update", "updateQuietly", "delete", "forceDelete", "increment", "decrement", "save", "saveQuietly", "saveOrFail", "push", "restore", "touch", "updateOrFail", "deleteOrFail", "append", "each", "value"].includes(name) && (READS.has(name) || WRITES.has(name) || RAW.has(name) || FILTERS.test(name) || ["query", "newQuery", "newModelQuery", "with", "when", "unless", "select", "addSelect", "latest", "oldest", "withCount", "has", "doesntHave", "withTrashed", "onlyTrashed", "limit", "take", "skip", "withoutGlobalScopes", "withoutGlobalScope", "lockForUpdate"].includes(name) || /^(or)?[wW]here(Has|DoesntHave|Relation|BelongsTo)$|[jJ]oin(Sub)?$/.test(name) || this.scoped(model, name));
    if (asks) return this.query(this.begin(model), name, node, scope);
    const values = given.map((a2) => this.eval(a2, scope));
    const keys = (value) => value?.is === "array" ? value.keys : null;
    const pending = [...owner.pending];
    switch (name) {
      case "can":
      case "cannot":
      case "cant":
        this.authorize(given, scope, node);
        return OTHER2;
      case "canAny":
        for (const one2 of given[0]?.kind === "array" ? given[0].items : []) this.authorize([one2.value, given[1]], scope, node);
        return OTHER2;
      case "load":
      case "loadMissing":
      case "loadCount":
        this.eager(model, given.flatMap((a2) => this.names(a2)), owner.loaded, scope, node, this.shapes(given, scope));
        return owner;
      case "fill":
      case "forceFill":
      case "setAttribute":
        if (name === "setAttribute" && isString(given[0])) owner.pending.add(given[0].value);
        else for (const k of keys(values[0]) ?? []) owner.pending.add(k);
        return owner;
      case "save":
      case "saveQuietly":
      case "saveOrFail":
      case "push": {
        const fresh2 = owner.bound === "new";
        this.changed(model, pending, scope, node);
        this.data(fresh2 ? "create" : "update", model.table, fresh2 ? `Add ${a(named2)}` : `Save the ${named2}`, fresh2 ? [] : [model.key], pending, scope, node);
        owner.pending.clear();
        if (name !== "saveQuietly") this.observe(owner, fresh2 ? "create" : "update", scope, node);
        return owner;
      }
      case "update":
      case "updateQuietly":
      case "updateOrFail": {
        const raw = this.begin(model);
        raw.reads.clear();
        this.rawInside(given, scope, node, raw);
        this.settle(raw);
        this.write("update", model, `Change the ${named2}`, [model.key, ...raw.reads], [...pending, ...keys(values[0]) ?? []], keys(values[0]) === null || values[0]?.is === "array" && Boolean(values[0].open), scope, node);
        if (name !== "updateQuietly") this.observe(owner, "update", scope, node);
        return owner;
      }
      case "increment":
      case "decrement": {
        const column = isString(given[0]) ? [given[0].value] : [];
        this.data("update", model.table, `${name === "increment" ? "Raise" : "Lower"} ${column[0] ?? "a number"} of the ${named2}`, [model.key, ...column], [...column, ...keys(values[2]) ?? []], scope, node);
        this.observe(owner, "update", scope, node);
        return OTHER2;
      }
      case "delete":
      case "deleteOrFail":
      case "forceDelete":
      case "deleteQuietly":
        if (model.softDeletes && name !== "forceDelete") this.data("delete", model.table, `Mark the ${named2} as deleted`, [model.key], ["deleted_at"], scope, node);
        else {
          this.data("delete", model.table, `Delete the ${named2}`, [model.key], [], scope, node);
          this.cascade(model.table, scope, node);
        }
        if (name !== "deleteQuietly") this.observe(owner, "delete", scope, node);
        return OTHER2;
      case "restore":
        this.data("update", model.table, `Restore the ${named2}`, [model.key], ["deleted_at"], scope, node);
        return owner;
      case "touch":
        this.data("update", model.table, `Set the time of the last change`, [model.key], ["updated_at"], scope, node);
        return owner;
      case "refresh":
      case "fresh":
        this.data("read", model.table, `Read the ${named2} again`, [model.key], [], scope, node);
        return owner;
      case "hasVerifiedEmail":
        this.property(owner, "email_verified_at", scope, node);
        return OTHER2;
      case "markEmailAsVerified":
      case "markEmailAsUnverified":
        this.write("update", model, `Save whether the address of the ${named2} is confirmed`, [model.key], ["email_verified_at"], false, scope, node);
        this.observe(owner, "update", scope, node);
        return OTHER2;
      case "resolveRouteBindingQuery":
      case "resolveRouteBinding": {
        const query = values[0]?.is === "query" ? values[0] : this.begin(model), column = texts(values[name === "resolveRouteBinding" ? 1 : 2] ?? NOTHING);
        for (const c of column.length ? column : [this.routeKey(model)]) query.reads.add(c);
        if (name === "resolveRouteBindingQuery") return query;
        this.finishQuery(query, `Find ${a(named2)} from the address`, node, scope);
        return one(model);
      }
      case "createToken":
        this.at({ kind: "create", text: "Create an API token (table of Laravel Sanctum or Passport)" }, scope, node);
        return OTHER2;
      case "notify":
        this.mailStep(given[0], scope, node);
        return OTHER2;
      case "setTable":
        this.unsure("The table of a model is changed while running", scope, node);
        return owner;
      case "getTable":
        return { is: "text", value: model.table };
      case "qualifyColumn":
        return written([{ is: "text", value: `${model.table}.` }, values[0] ?? OTHER2]);
      case "getKeyName":
        return { is: "text", value: model.key };
      case "getQualifiedKeyName":
        return { is: "text", value: `${model.table}.${model.key}` };
      case "getMorphClass":
        return { is: "text", value: snake(model.klass.short) };
      // stands for the name, which often becomes part of an alias
      case "getAttribute":
      case "getOriginal":
      case "only": {
        const refs = given.flatMap((a2) => this.words(a2, scope)).map((k) => this.property(owner, k, scope, node));
        return merged(refs);
      }
      case "replicate":
        return { ...owner, bound: "new", pending: new Set([...this.tables.get(model.table)?.columns.keys() ?? []].filter((c) => c !== model.key)) };
      default:
        if (SAME.has(name)) return owner;
        given.forEach((a2) => {
          if (this.callable(a2, scope)) this.closure(a2, scope, [owner]);
        });
        if (/^(shouldCache|withoutObjectCaching)$/.test(name)) return owner;
        if (!HARMLESS.test(name) && !this.foreign(model.klass) && this.elsewhere(model.klass, name)) this.remark(`${model.klass.short} has no method ${name}(). Another class of the project has`, scope, node);
        else if (!HARMLESS.test(name) || /^(get|set|is|was|has|merge|sync|unset|to|make|add|as|from)[A-Z]/.test(name) && !LARAVEL.test(name) && this.foreign(model.klass)) this.unsure(`${name}() of ${model.klass.short} has no code in this project, and may use a table`, scope, node);
        return OTHER2;
    }
  }
  write(kind, model, message, reads, columns, open, scope, node) {
    const allowed = columns.filter((c) => (model.fillable.length ? model.fillable.includes(c) : !model.guarded?.includes(c)) && this.tables.get(model.table)?.columns.has(c) !== false);
    this.changed(model, allowed, scope, node);
    this.data(kind, model.table, message, reads, allowed, scope, node);
    if (open) this.unsure(`${allowed.length ? "More columns" : "The columns"} are chosen while running${model.fillable.length ? `; at most ${model.fillable.join(", ")}` : ""}`, scope, node);
  }
  names(node) {
    if (isString(node)) return [node.value];
    if (node?.kind !== "array") return [];
    return node.items.flatMap((i) => isString(i?.key) ? [i.key.value] : isString(i?.value) ? [i.value.value] : []);
  }
  shapes(given, scope) {
    const result = /* @__PURE__ */ new Map();
    for (const item2 of given.flatMap((a2) => a2?.kind === "array" ? a2.items : [])) if (isString(item2?.key) && ["closure", "arrowfunc"].includes(item2.value.kind)) result.set(item2.key.value, { is: "function", node: item2.value, scope });
    if (isString(given[0]) && ["closure", "arrowfunc"].includes(given[1]?.kind)) result.set(given[0].value, { is: "function", node: given[1], scope });
    return result;
  }
  /** The names in an argument: texts, lists of texts, and constants with a text. */
  words(node, scope) {
    if (node?.kind === "array") return node.items.flatMap((i) => i?.value && !isString(i.key) ? this.words(i.value, scope) : []);
    if (!node || ["closure", "arrowfunc", "number", "boolean"].includes(node.kind)) return [];
    if (node.kind === "call") {
      let made = OTHER2;
      this.inside(() => {
        made = this.eval(node, scope);
      });
      return texts(made).filter((t) => /^[\w.]+$/.test(t));
    }
    const value = this.eval(node, scope);
    return value.is === "array" ? (value.list ?? []).flatMap((v) => texts(v)) : texts(value);
  }
  scoped(model, name) {
    const found = this.project.method(model.klass.name, `scope${studly(name)}`);
    if (found) return found;
    const own = this.project.method(model.klass.name, name);
    return own?.node.attrGroups?.some((g) => g.attrs.some((a2) => a2.name.split("\\").at(-1) === "Scope")) ? own : null;
  }
  /** with(['items.product:id,name']) reads one table for each part. */
  eager(model, names, loaded, scope, node, shaped = /* @__PURE__ */ new Map()) {
    const done = /* @__PURE__ */ new Set();
    for (const path2 of names) {
      let owner = model, prefix = "", place = loaded;
      const [route, columns] = path2.split(":");
      const parts = route.split(".");
      for (const [i, part] of parts.entries()) {
        const relation2 = owner?.relations.get(part.split(" ")[0]);
        if (!owner || !relation2) {
          this.unsure(`${path2} is not a relation of ${owner?.klass.short ?? "the model"}`, scope, node);
          break;
        }
        const target = this.models.get(relation2.model);
        if (!target) {
          this.unsure(`The relation ${part} can lead to several tables`, scope, node);
          break;
        }
        prefix += `${part}.`;
        const shape = i === parts.length - 1 ? shaped.get(path2) : void 0, inner = this.begin(target);
        if (shape && !done.has(prefix)) {
          this.call1(shape, [inner]);
          this.settle(inner);
        }
        const last2 = i === parts.length - 1 && columns ? columns.split(",") : inner.only ?? null;
        if (!done.has(prefix)) {
          this.relationRead(owner, relation2, target, `Load ${prefix.slice(0, -1)} with it`, scope, node, [...i === parts.length - 1 && columns ? columns.split(",") : [], ...inner.reads]);
          for (const [table, more] of inner.extra) this.data("read", table, `Joined to ${target.table}`, more, [], scope, node);
        }
        done.add(prefix);
        const entry = place.get(part) ?? { only: last2, loaded: /* @__PURE__ */ new Map() };
        place.set(part, entry);
        if (inner.with.length) this.eager(target, inner.with, entry.loaded, scope, node, inner.shaped);
        place = entry.loaded;
        owner = target;
      }
    }
  }
  // -- queries ---------------------------------------------------------------
  column(query, written2) {
    (query.later ??= []).push({ part: "column", text: written2 });
  }
  settle(query) {
    const later = query.later ?? [], named2 = query.named ??= /* @__PURE__ */ new Map();
    query.later = [];
    if (!query.table) return;
    const short2 = new Map([...query.names ?? []].map(([k, v]) => [v, k]));
    const from = [query.table, ...[...query.extra.keys()].filter((t) => !query.inner.has(t))].map((t) => `[${t}] ${short2.has(t) ? `[${short2.get(t)}]` : ""}`).join(", ");
    const other = [];
    for (const { part, text: sql } of later) {
      if (part === "column") {
        other.push(sql);
        continue;
      }
      if (part === "select") {
        const [column, as] = sql.split(/\s+as\s+/i), ref = this.place(query, column);
        this.note(query, column);
        if (ref) named2.set((as ?? ref.column).trim(), [ref]);
        continue;
      }
      const found = readSql(part === "raw" ? `SELECT 1 FROM ${from} WHERE ${sql}` : `SELECT ${sql} FROM ${from}`);
      if (part === "rawSelect") {
        for (const [name, refs] of found.fields) if (!name.startsWith("*")) named2.set(name, refs);
      }
      for (const t of found.tables) {
        const table = t.name === query.table || query.extra.has(t.name) ? t.name : this.tables.known(t.name, query.connection, t.place).name;
        if (table !== query.table && !query.extra.has(table)) {
          query.extra.set(table, /* @__PURE__ */ new Set());
          query.inner.add(table);
        }
        for (const c of t.reads) if (table !== query.table) query.extra.get(table).add(c);
        else if (!named2.has(c) || named2.get(c).some((x) => x.column === c)) query.reads.add(c);
      }
      const known = this.tables.get(query.table);
      if (query.extra.size > query.inner.size && known && !known.inferred) {
        for (const [word] of sql.replace(/'[^']*'|\w+\.\w+|\bas\s+\w+/gi, "").matchAll(/[a-z_]\w*(?!\s*[(\w])/gi)) if (known.columns.has(word)) query.reads.add(word);
      }
    }
    for (const column of other) {
      const own = named2.get(column.trim());
      if (own) {
        for (const ref of own) this.note(query, `${ref.table}.${ref.column}`);
        continue;
      }
      this.note(query, column);
    }
  }
  place(query, written2) {
    const clean = written2.trim().replace(/->.*$/, ""), cut = clean.lastIndexOf("."), column = clean.slice(cut + 1);
    if (!/[\p{L}_]/u.test(column) || /[()'"*]/.test(clean)) return null;
    const table = cut > 0 ? this.owner(query, clean.slice(0, cut)) : query.table;
    return table === query.table || query.extra.has(table) || this.tables.has(table) ? { table, column } : null;
  }
  /** The table that stands before the dot of a column: a short name, a table, or "schema.table". */
  owner(query, written2) {
    const known = query.names?.get(written2);
    if (known) return known;
    if (written2 === query.table || query.extra.has(written2)) return written2;
    const name = last(written2);
    return query.names?.get(name) ?? (query.table === name || query.extra.has(name) || !this.tables.has(name) ? name : this.tables.key(name, query.connection));
  }
  /** "schema.table as t" becomes the table, and the query remembers its other names. */
  table(query, written2) {
    const [full, short2] = written2.split(/\s+as\s+/i), name = last(full), { name: key } = this.tables.known(name, query.connection, full.replace(/\s+with\s*\(.*$/i, "").replace(/[[\]"`]/g, "").split(".").slice(0, -1).join("."));
    query.names ??= /* @__PURE__ */ new Map();
    if (short2) query.names.set(short2.trim(), key);
    if (key !== name) query.names.set(name, key);
    return key;
  }
  /** A query inside another one: its tables belong to the outer one as well. */
  absorb(query, held, scope, node) {
    if (held.is === "either") {
      held.options.forEach((o) => this.absorb(query, o, scope, node));
      return;
    }
    let inner;
    if (held.is === "function" || held.is === "method") {
      inner = fresh(null, null, query.connection);
      inner.names = new Map(query.names);
      if (query.table) inner.names.set(query.table, query.table);
      const made = this.invoke(held, [inner], scope, node);
      if (!inner.table && made.is === "query") inner = made;
    } else if (held.is === "query") inner = held;
    else return;
    this.settle(inner);
    if (!inner.table) {
      if (inner.reads.size || inner.extra.size) this.unsure("The table of a query inside this one is chosen while running", scope, node);
      return;
    }
    for (const [table, columns] of [[inner.table, inner.reads], ...inner.extra]) {
      if (table === query.table) {
        for (const c of columns) query.reads.add(c);
        continue;
      }
      if (!query.extra.has(table)) {
        query.extra.set(table, /* @__PURE__ */ new Set());
        query.inner.add(table);
      }
      for (const c of columns) query.extra.get(table).add(c);
    }
  }
  note(query, written2) {
    const clean = written2.split(/\s+as\s+/i)[0].trim().replace(/->.*$/, "");
    if (!/[\p{L}_]/u.test(clean) || /[()'"]/.test(clean)) return;
    const cut = clean.lastIndexOf("."), [table, name] = cut > 0 ? [this.owner(query, clean.slice(0, cut)), clean.slice(cut + 1)] : [null, clean];
    if (name === "*") return;
    if (!table || table === query.table) {
      query.reads.add(name);
      return;
    }
    if (!query.extra.has(table) && !this.tables.has(table)) return;
    const target = query.extra.get(table) ?? /* @__PURE__ */ new Set();
    target.add(name);
    query.extra.set(table, target);
  }
  query(query, name, node, scope) {
    const given = args(node), { model } = query;
    const scoped = model && this.scoped(model, name);
    if (scoped) {
      const made = this.run(scoped, one(model), [query, ...given.map((a2) => this.eval(a2, scope))]), ends2 = (made.is === "either" ? made.options : [made]).filter((o) => o.is !== "other");
      return ends2.length ? either(ends2) : query;
    }
    if (name === "scopes" && model) {
      const held = this.eval(given[0], scope), wanted = held.is === "array" ? [...(held.list ?? []).flatMap((v) => texts(v)).map((n) => [n, []]), ...[...held.items].map(([k, v]) => [k, v.is === "array" ? v.list ?? [] : [v]])] : texts(held).map((n) => [n, []]);
      if (!wanted.length || held.is === "array" && held.open) this.unsure("The scopes of a query are chosen while running", scope, node);
      for (const [one1, values] of wanted) {
        const found = this.scoped(model, one1);
        if (found) this.run(found, one(model), [query, ...values]);
        else this.unsure(`${one1} is not a scope of ${model.klass.short}`, scope, node);
      }
      return query;
    }
    if (query.relation?.pivot && /^((or)?wherePivot(In|NotIn|Between|NotBetween|Null|NotNull)?|orderByPivot(Desc)?|withPivotValue)$/.test(name)) {
      const pivot = query.extra.get(query.relation.pivot) ?? /* @__PURE__ */ new Set();
      query.extra.set(query.relation.pivot, pivot);
      for (const c of this.words(given[0], scope)) pivot.add(c.split(".").at(-1));
      given.slice(1).forEach((a2) => this.eval(a2, scope));
      return query;
    }
    if (model && /^(or)?[wW]here(Has|DoesntHave)Morph$/.test(name)) {
      const relation2 = model.relations.get(this.words(given[0], scope)[0] ?? ""), kinds = this.eval(given[1], scope), list = kinds.is === "array" ? kinds.list ?? [] : [kinds];
      const targets = list.map((k) => k.is === "class" ? this.models.get(k.klass) : void 0);
      for (const k of relation2?.keys ?? []) query.reads.add(k);
      if (!relation2 || !targets.length || targets.includes(void 0) || kinds.is === "array" && kinds.open) this.unsure(`${source(given[0])} can lead to several tables`, scope, node);
      for (const target of targets) {
        if (!target) continue;
        const inner = this.begin(target);
        inner.reads.add(target.key);
        const work = given.find((a2, i) => i > 1 && this.callable(a2, scope));
        if (work) this.closure(work, scope, [inner, { is: "text", value: target.klass.name }]);
        this.absorb(query, inner, scope, node);
      }
      return query;
    }
    if (PLAIN.has(name)) {
      given.forEach((a2) => {
        if (!this.callable(a2, scope)) this.eval(a2, scope);
      });
      return query;
    }
    if (name === "on" && model && !query.later?.length && !query.extra.size) {
      const [connection] = this.words(given[0], scope);
      if (connection === void 0) {
        this.unsure("The connection is chosen while running", scope, node);
        return query;
      }
      query.connection = connection;
      const { path: path2 } = this.tables.at(query.table);
      query.table = this.tables.known(last(query.table.split(":").at(-1)), connection, path2).name;
      return query;
    }
    if (name === "associate" || name === "dissociate") {
      given.forEach((a2) => this.eval(a2, scope));
      for (const k of query.relation?.keys ?? []) query.of?.pending.add(k);
      return query.of ?? OTHER2;
    }
    if (name === "tap" || name === "pipe") {
      const result = this.closure(given[0], scope, [query]);
      return name === "pipe" && result.is !== "other" ? result : query;
    }
    if (name === "withTrashed") {
      query.reads.delete("deleted_at");
      return query;
    }
    if (name === "lockForUpdate") {
      query.notes.push("and lock the rows");
      return query;
    }
    if (name === "latest" || name === "oldest") {
      if (given[0]) this.words(given[0], scope).forEach((c) => this.column(query, c));
      else query.reads.add("created_at");
      return query;
    }
    if (name === "select" || name === "addSelect") {
      const names = given.flatMap((a2) => this.words(a2, scope));
      for (const a2 of given) {
        for (const { key, value } of a2?.kind === "array" ? a2.items.filter(Boolean) : []) if (isString(key)) {
          const held = this.callable(value, scope) ?? this.eval(value, scope);
          this.absorb(query, held, scope, node);
          (query.named ??= /* @__PURE__ */ new Map()).set(key.value, this.fieldOf(held));
          query.only ??= name === "select" ? [] : void 0;
        }
        if (a2?.kind === "variable" && this.eval(a2, scope).is === "other") this.unsure(`The columns in ${source(a2)} are chosen while running`, scope, node);
      }
      names.forEach((c) => (query.later ??= []).push({ part: "select", text: c }));
      if (names.length && !names.some((c) => c.endsWith("*"))) query.only = [...query.only ?? [], ...names.map((c) => c.split(/\s+as\s+/i)[0].split(".").at(-1))];
      this.rawInside(given, scope, node, query, true);
      return query;
    }
    if (name === "whereKey") {
      query.reads.add(model?.key ?? "id");
      return query;
    }
    if (name === "with" || name === "withOnly") {
      query.with.push(...given.flatMap((a2) => this.names(a2)));
      for (const [k, v] of this.shapes(given, scope)) query.shaped.set(k, v);
      return query;
    }
    if (["withCount", "withSum", "withExists", "withAvg", "withMax", "withMin"].includes(name)) {
      const shapes = this.shapes(given, scope);
      for (const n of (name === "withCount" ? given : given.slice(0, 1)).flatMap((a2) => this.names(a2))) {
        const r = model?.relations.get(n.split(" ")[0]), t = r && this.models.get(r.model), shape = shapes.get(n);
        if (!r || !t) {
          this.unsure(`${n} is not a relation that can be followed`, scope, node);
          continue;
        }
        const inner = this.begin(t);
        if (shape) this.call1(shape, [inner]);
        this.settle(inner);
        this.relationRead(model, r, t, `Count ${n}`, scope, node, [...inner.reads, ...isString(given[1]) ? [given[1].value] : []]);
        this.more(inner, scope, node);
      }
      return query;
    }
    if (/^(or)?[wW]here(Has|DoesntHave)$|^(or)?([hH]as|[dD]oesntHave)$|^(or)?[wW]hereRelation$|^withWhereHas$/.test(name)) {
      let owner = model ?? void 0;
      for (const part of isString(given[0]) ? given[0].value.split(".") : []) {
        const relation2 = owner?.relations.get(part), target = relation2 && this.models.get(relation2.model);
        if (!owner || !relation2 || !target) {
          this.unsure(`${part} is not a relation that can be followed`, scope, node);
          break;
        }
        const inner = this.begin(target), end = part === given[0].value.split(".").at(-1);
        if (end && this.callable(given.at(-1), scope)) this.closure(given.at(-1), scope, [inner]);
        else if (end && /Relation$/.test(name)) this.words(given[1], scope).forEach((c) => this.column(inner, c));
        this.settle(inner);
        this.relationRead(owner, relation2, target, `Only those with matching ${part}`, scope, node, [...inner.reads]);
        this.more(inner, scope, node);
        owner = target;
      }
      if (name === "withWhereHas") {
        query.with.push(...this.names(given[0]));
        for (const [k, v] of this.shapes(given, scope)) query.shaped.set(k, v);
      }
      return query;
    }
    if (/^(or)?[wW]hereBelongsTo$/.test(name)) {
      const held = this.eval(given[0], scope), target = held.is === "model" || held.is === "models" ? held.model : null;
      const found = [...model?.relations.values() ?? []].find((x) => x.kind === "belongsTo" && (isString(given[1]) ? x.name === given[1].value : x.model === target?.klass.name));
      if (found) found.keys.forEach((k) => query.reads.add(k));
      else this.unsure(`${source(given[0])} belongs to a relation that is not known`, scope, node);
      return query;
    }
    if (/^(left|right|cross)?[jJ]oin$/.test(name)) {
      const names = this.words(given[0], scope);
      for (const written2 of names) {
        const table = this.table(query, written2);
        if (!query.extra.has(table)) query.extra.set(table, /* @__PURE__ */ new Set());
        query.inner.delete(table);
      }
      if (!names.length) this.unsure("A join uses a table that is not written out", scope, node);
      for (const a2 of given.slice(1)) if (this.callable(a2, scope)) this.closure(a2, scope, [query]);
      else this.words(a2, scope).filter((c) => /\w/.test(c) && !/^(inner|left|right|cross)$/.test(c)).forEach((c) => this.column(query, c));
      return query;
    }
    if (/^(left|right|cross)?[jJ]oin(Sub|Lateral)$|^leftJoinLateral$/.test(name) || name === "fromSub" || name === "from" && !this.words(given[0], scope).length) {
      const held = this.callable(given[0], scope) ?? this.eval(given[0], scope), [label] = given[1] ? this.words(given[1], scope) : [], from = /^from/.test(name);
      for (const one2 of held.is === "either" ? held.options : [held]) {
        if (from && !query.table) {
          let sub2 = one2;
          if (one2.is === "function" || one2.is === "method") {
            sub2 = fresh(null, null, query.connection);
            const made2 = this.invoke(one2, [sub2], scope, node);
            if (made2.is === "query" && made2.table) sub2 = made2;
          }
          if (sub2.is === "query" && sub2.table) {
            this.settle(sub2);
            Object.assign(query, { table: sub2.table, connection: sub2.connection, names: new Map([...sub2.names ?? [], ...query.names ?? [], ...label ? [[label, sub2.table]] : []]), named: new Map(sub2.named), inner: /* @__PURE__ */ new Set([...query.inner, ...sub2.inner]) });
            for (const c of sub2.reads) query.reads.add(c);
            for (const [k, v] of sub2.extra) query.extra.set(k, /* @__PURE__ */ new Set([...query.extra.get(k) ?? [], ...v]));
            continue;
          }
        }
        if (!["query", "function", "method"].includes(one2.is)) {
          this.unsure("A query inside this one is put together while running", scope, node);
          continue;
        }
        const sub = fresh(null, null, query.connection), made = one2.is === "query" ? one2 : this.invoke(one2, [sub], scope, node), found = made.is === "query" && made.table ? made : sub;
        this.absorb(query, found, scope, node);
        if (label && found.table) (query.results ??= /* @__PURE__ */ new Map()).set(label, new Map(found.named));
      }
      for (const a2 of given.slice(2)) if (this.callable(a2, scope)) this.closure(a2, scope, [query]);
      else this.words(a2, scope).filter((c) => /\w/.test(c)).forEach((c) => this.column(query, c));
      return query;
    }
    if (name === "union" || name === "unionAll") {
      this.absorb(query, this.callable(given[0], scope) ?? this.eval(given[0], scope), scope, node);
      return query;
    }
    if (name === "getGrammar" || name === "getConnection") return OTHER2;
    if (name === "qualifyColumn") return written([{ is: "text", value: `${(query.table ?? "").split(":").at(-1)}.` }, this.eval(given[0], scope)]);
    if (name === "from") {
      const [written2] = this.words(given[0], scope);
      query.table = this.table(query, isString(given[1]) ? `${written2} as ${given[1].value}` : written2);
      return query;
    }
    if (name === "when" || name === "unless") {
      const test = this.callable(given[0], scope) ? this.closure(given[0], scope, [query]) : this.eval(given[0], scope);
      for (const a2 of given.slice(1)) this.closure(a2, scope, [query, test]);
      return query;
    }
    if (RAW.has(name)) {
      this.raw(given[0], query, scope, node, name === "selectRaw");
      if (name === "selectRaw") {
        const all = texts(this.eval(given[0], scope));
        if (all.length && !all.some((v) => /(^|,|\.)\s*\*/.test(v))) query.only ??= [];
      }
      return query;
    }
    if (FILTERS.test(name)) {
      this.filter(query, name, given, scope, node);
      return query;
    }
    if (READS.has(name)) return this.finishRead(query, name, given, node, scope);
    if (WRITES.has(name)) return this.finishWrite(query, name, given, node, scope);
    if (/^(or)?[wW]here[A-Z]/.test(name) && !/Morph|Attached|Relation|Belongs/.test(name)) {
      const columns = name.replace(/^(or)?[wW]here/, "").split(/And(?=[A-Z])|Or(?=[A-Z])/).map(snake), known = query.table ? this.tables.at(query.table) : null;
      given.forEach((a2) => this.eval(a2, scope));
      if (known && (known.inferred || columns.every((c) => known.columns.has(c)))) {
        columns.forEach((c) => this.column(query, c));
        return query;
      }
    }
    given.forEach((a2) => {
      if (this.callable(a2, scope)) this.closure(a2, scope, [query]);
      else this.eval(a2, scope);
    });
    if (["toSql", "toRawSql", "dd", "dump", "ddRawSql", "dumpRawSql", "getModel", "getBindings", "getTable", "getKeyName", "getRelated", "explain"].includes(name)) return name === "getModel" && model ? one(model) : OTHER2;
    const added = this.macro(query, name, given, scope, node), builder = added || !model ? null : this.builderOf(model), own = builder ? this.project.method(builder, name) : null;
    if (added) return added.is === "other" ? query : added;
    if (own) {
      const result = this.inline(own, query, given, scope, node);
      return result.is === "other" ? query : result;
    }
    if (name === "withGlobalScope" && given[1]) {
      const held = this.eval(given[1], scope), apply = held.is === "object" ? this.project.method(held.klass, "apply") : null;
      if (apply) {
        this.run(apply, held, [query]);
        return query;
      }
    }
    this.unsure(`${name}() on a query of ${query.table ?? "an unknown table"} is not known to this tool`, scope, node);
    return query;
  }
  filter(query, name, given, scope, node) {
    const [first] = given;
    if (/Exists$/.test(name)) {
      this.absorb(query, this.callable(first, scope) ?? this.eval(first, scope), scope, node);
      return;
    }
    if (this.callable(first, scope)) this.closure(first, scope, [query]);
    else if (first?.kind === "call") {
      this.rawInside([first], scope, first, query);
      if (!this.isRaw(first)) {
        const held = this.eval(first, scope), names = texts(held);
        if (held.is === "query") this.absorb(query, held, scope, node);
        else {
          names.forEach((c) => this.column(query, c));
          if (!names.length) query.notes.push(`by a column chosen in ${source(first)}`);
        }
      }
    } else if (first?.kind === "array") {
      for (const item2 of first.items) {
        const inner = item2?.value;
        if (isString(item2?.key)) this.column(query, item2.key.value);
        else if (inner?.kind === "array") this.filter(query, name, inner.items.map((i) => i.value), scope, node);
        else this.words(inner, scope).forEach((c) => this.column(query, c));
      }
    } else if (first) {
      const held = this.eval(first, scope), names = held.is === "array" ? [...held.keys ?? [], ...(held.list ?? []).flatMap((v) => texts(v))] : texts(held);
      names.forEach((c) => this.column(query, c));
      if (!names.length || held.is === "either" && held.options.some((o) => o.is === "other" || o.is === "text" && o.value.includes(HOLE))) query.notes.push(`by a column chosen in ${source(first)}`);
    }
    for (const a2 of given.slice(1)) {
      if (PAIRS.test(name)) this.words(a2, scope).filter((c) => /\w/.test(c) && !/^(and|or|like)$/i.test(c)).forEach((c) => this.column(query, c));
      else if (/^(groupBy|distinct)$/.test(name)) this.words(a2, scope).forEach((c) => this.column(query, c));
      const held = this.callable(a2, scope) ?? this.eval(a2, scope);
      if (["function", "method", "query", "either"].includes(held.is)) this.absorb(query, held, scope, node);
      if (a2?.kind === "call") this.rawInside([a2], scope, a2, query);
    }
  }
  isRaw(node) {
    return node?.kind === "call" && text(node.what?.offset) === "raw";
  }
  /** The columns that the only result of a query comes from. */
  fieldOf(held) {
    return held.is === "query" ? [...held.named?.values() ?? []].flat() : held.is === "either" ? held.options.flatMap((o) => this.fieldOf(o)) : [];
  }
  /** Further tables of a query whose first table has a step of its own. */
  more(query, scope, node) {
    for (const [table, columns] of query.extra) this.data("read", table, query.inner.has(table) ? "Looked up inside this query" : `Joined to ${query.table}`, columns, [], scope, node);
  }
  raw(sql, query, scope, node, select = false) {
    const held = this.eval(sql, scope), all = texts(held, true).filter((v) => /\w/.test(v.replaceAll(HOLE, "")));
    for (const text2 of all) (query.later ??= []).push({ part: select ? "rawSelect" : "raw", text: text2 });
    if (!all.length && (held.is !== "text" || held.value.includes(HOLE)) && sql?.kind !== "number") this.unsure("A piece of SQL is put together while running", scope, node);
  }
  rawInside(given, scope, node, query, select = false) {
    for (const n of walk(given)) if (this.isRaw(n)) this.raw(args(n)[0], query, scope, node, select);
  }
  finishQuery(query, message, node, scope) {
    this.settle(query);
    query.done = true;
    if (query.relation?.kind === "belongsTo") this.use(query.pivotOf.table, "read", query.relation.keys);
    if (!query.table) {
      this.unsure("The name of the table is chosen while running", scope, node);
      return /* @__PURE__ */ new Map();
    }
    const mine = this.tables.get(query.table);
    if (mine && !mine.inferred) for (const c of [...query.reads]) {
      const from = mine.columns.has(c) ? void 0 : [...query.extra.keys()].find((t) => !query.inner.has(t) && t !== query.relation?.pivot && this.tables.get(t)?.columns.has(c) && !this.tables.get(t).inferred);
      if (from) {
        query.reads.delete(c);
        query.extra.get(from).add(c);
      }
    }
    if (query.relation?.pivot) {
      const between = this.tables.get(query.relation.pivot), own = this.tables.get(query.table);
      const beside = between && own && !own.inferred ? [...query.reads].filter((c) => !own.columns.has(c) && between.columns.has(c)) : [];
      for (const c of beside) query.reads.delete(c);
      this.data("read", query.relation.pivot, "See which ones belong together", [...query.relation.keys, ...beside], [], scope, node);
    }
    this.data("read", query.table, [message, ...query.notes].join(" "), query.reads, [], scope, node);
    for (const [table, columns] of query.extra) if (table !== query.relation?.pivot) this.data("read", table, query.inner.has(table) ? "Looked up inside this query" : `Joined to ${query.table}`, columns, [], scope, node);
    const loaded = /* @__PURE__ */ new Map();
    if (query.model) this.eager(query.model, query.with, loaded, scope, node, query.shaped);
    return loaded;
  }
  finishRead(query, name, given, node, scope) {
    if (/^find/.test(name)) query.reads.add(query.model?.key ?? "id");
    if (name === "firstWhere") this.filter(query, "where", given, scope, node);
    if (NUMBER.has(name) || name === "implode") given.forEach((a2) => {
      if (this.isRaw(a2)) this.rawInside([a2], scope, node, query);
      else this.words(a2, scope).forEach((c) => this.column(query, c));
    });
    else if (name === "get" || name === "all" || name === "first") {
      const columns = given.flatMap((a2) => this.words(a2, scope));
      if (columns.length && !query.only) this.query(query, "select", node, scope);
      else columns.forEach((c) => this.column(query, c));
    }
    const values = given.map((a2) => this.callable(a2, scope) ?? this.eval(a2, scope)), found = name === "firstOrNew" ? values.slice(0, 2).flatMap((v) => v.is === "array" ? v.keys ?? [] : []) : [];
    if (values[0]?.is === "array") for (const c of name === "firstOrNew" ? values[0].keys ?? [] : []) query.reads.add(c);
    const thing = query.model ? snake(query.model.klass.short).replaceAll("_", " ") : "row";
    const words = { count: `Count the ${plural(thing)}`, exists: `See whether there is ${a(thing)}`, doesntExist: `See whether there is no ${thing}`, sum: "Add up", avg: "Average", max: "Largest", min: "Smallest" };
    const value = isString(given[0]) ? ` ${given[0].value}` : "";
    const fails = name.endsWith("OrFail") ? ", or answer 404" : "";
    const message = words[name] ? words[name] + (NUMBER.has(name) ? value : "") : ONE.has(name) ? `Find ${a(thing)}${fails}` : NUMBER.has(name) ? `List${value} of ${plural(thing)}` : `List ${plural(thing)}${/aginate/.test(name) ? ", page by page" : ""}`;
    const loaded = this.finishQuery(query, message, node, scope), only = query.only ?? null;
    if (query.named?.size) NAMED.set(loaded, query.named);
    const result = !query.table ? OTHER2 : query.model ? ONE.has(name) ? one(query.model, loaded, only) : { is: "models", model: query.model, loaded, only } : { is: "row", table: query.table, many: !ONE.has(name), only, named: new Map(query.named) };
    if (query.model && (name === "firstOrNew" || name === "findOrNew")) return either([one(query.model, loaded, only), { ...one(query.model), bound: "new", pending: new Set(found) }]);
    if (/^(findOr|firstOr|existsOr|doesntExistOr)$/.test(name)) return either([result, ...values.filter((v) => v.is === "function" || v.is === "method").map((v) => this.invoke(v, [], scope, node))]);
    if (/^(chunk|each|lazy)/.test(name)) {
      const body = given.find((a2) => this.callable(a2, scope) || a2.kind === "variable");
      const steps = this.inside(() => {
        if (body) this.closure(body, scope, [/^chunk/.test(name) && name !== "chunkMap" ? result : this.element(result)]);
      });
      if (steps.length) this.at({ kind: "loop", text: `for each of the ${plural(thing)}`, steps }, scope, node);
    }
    const [asked] = /^(pluck|value|soleValue|valueOrFail)$/.test(name) && given[0] ? this.words(given[0], scope) : [];
    if (asked && query.table) {
      const refs = query.named?.get(asked) ?? [this.place(query, asked)].filter((x) => x !== null);
      return refs.length ? { is: "field", refs } : OTHER2;
    }
    return NUMBER.has(name) || ["count", "exists", "doesntExist"].includes(name) ? OTHER2 : result;
  }
  finishWrite(query, name, given, node, scope) {
    const values = given.map((a2) => this.eval(a2, scope)), { model, table } = query;
    this.rawInside(given, scope, node, query);
    this.settle(query);
    if (query.relation?.kind === "belongsTo") this.use(query.pivotOf.table, "read", query.relation.keys);
    if (!table) {
      this.unsure(`${name}() on a table whose name is chosen while running`, scope, node);
      return OTHER2;
    }
    const open = values.some((v) => v.is === "array" && v.open);
    if (open && !model) this.unsure("More columns are chosen while running", scope, node);
    const keysOf = (value) => value?.is === "array" ? value.keys?.length ? value.keys : value.each?.is === "array" ? value.each.keys : value.keys : null;
    const thing = model ? snake(model.klass.short).replaceAll("_", " ") : "row", { relation: relation2 } = query;
    const own = relation2 && !relation2.pivot && relation2.kind !== "belongsTo" ? relation2.keys : [];
    if (relation2?.pivot && ["sync", "attach", "detach", "syncWithoutDetaching", "syncWithPivotValues", "toggle", "updateExistingPivot"].includes(name)) {
      const kind = name === "detach" ? "delete" : name === "updateExistingPivot" ? "update" : "create", extra = name === "detach" ? [] : keysOf(values[1]) ?? [];
      this.data(kind, relation2.pivot, `${{ sync: "Replace", detach: "Remove", toggle: "Switch" }[name] ?? "Add"} the ${relation2.name} of the ${snake(query.pivotOf.klass.short).replaceAll("_", " ")}`, name === "attach" ? [] : relation2.keys, kind === "delete" ? [] : [...relation2.keys, ...extra], scope, node);
      if (["sync", "toggle", "syncWithPivotValues"].includes(name)) this.use(relation2.pivot, "read", [], "delete");
      return OTHER2;
    }
    const put = (kind, message, reads, columns2, extra = []) => {
      if (model && !["insert", "insertGetId", "insertOrIgnore", "upsert", "forceCreate"].includes(name)) this.write(kind, { ...model, fillable: model.fillable.length ? [...model.fillable, ...extra] : [] }, message, reads, [...columns2 ?? [], ...extra], columns2 === null || open, scope, node);
      else {
        this.data(kind, table, message, reads, [...columns2 ?? [], ...extra], scope, node);
        if (!columns2) this.unsure("The columns are not written out", scope, node);
      }
    };
    const made = model ? one(model) : OTHER2;
    if (/Using$/.test(name)) {
      const held = this.callable(given[1], scope) ?? values[1], sub = held?.is === "query" ? held : fresh(null, null, query.connection);
      if (held?.is === "function") this.call1(held, [sub]);
      this.finishQuery(sub, "Look up what to add", node, scope);
      this.data("create", table, `Add ${plural(thing)} that another query finds`, [], this.words(given[0], scope), scope, node);
      return OTHER2;
    }
    if (/^(create|insert|forceCreate)/.test(name)) {
      put("create", `Add ${/Many|^insert$/.test(name) ? plural(thing) : a(thing)}`, [], keysOf(values[0]), own);
      if (model && /^(create|forceCreate)/.test(name) && name !== "createQuietly") this.observe(made, "create", scope, node);
      return /Many/.test(name) && model ? { is: "models", model, loaded: /* @__PURE__ */ new Map(), only: null } : made;
    }
    if (["updateOrCreate", "firstOrCreate", "updateOrInsert", "createOrFirst"].includes(name)) {
      const find = keysOf(values[0]) ?? [], rest = keysOf(values[1]);
      put("create", `Find ${a(thing)}, or add it${/^update/.test(name) ? "; change it when it exists" : ""}`, [...query.reads, ...find], given[1] && rest === null ? null : [...find, ...rest ?? []], own);
      return made;
    }
    if (name === "upsert") {
      put("create", `Add ${plural(thing)}, or change those that exist`, strings(given[1]), keysOf(values[0]));
      return OTHER2;
    }
    if (name === "save" || name === "saveMany") {
      const [value] = values;
      const rows = (value?.is === "array" ? [value.each ?? OTHER2] : [value ?? OTHER2]).flatMap((v) => v.is === "either" ? v.options : [v]);
      put("create", `Add ${name === "save" ? a(thing) : plural(thing)}`, [], rows.flatMap((v) => v.is === "model" ? [...v.pending] : []), own);
      return made;
    }
    if (name === "incrementEach" || name === "decrementEach") {
      const c = keysOf(values[0]) ?? [];
      this.data("update", table, `Raise or lower numbers of ${plural(thing)}`, [...query.reads, ...c], [...c, ...keysOf(values[1]) ?? []], scope, node);
      return OTHER2;
    }
    if (name === "touch") {
      this.data("update", table, "Set the time of the last change", query.reads, ["updated_at"], scope, node);
      return OTHER2;
    }
    if (name === "increment" || name === "decrement") {
      const c = this.words(given[0], scope);
      this.data("update", table, `${name === "increment" ? "Raise" : "Lower"} ${c[0] ?? "a number"} of ${plural(thing)}`, [...query.reads, ...c], [...c, ...keysOf(values[2]) ?? []], scope, node);
      if (!c.length) this.unsure("The column is chosen while running", scope, node);
      return OTHER2;
    }
    if (name === "destroy" || name === "forceDestroy") query.reads.add(model?.key ?? "id");
    for (const [other, columns2] of query.extra) if (other !== relation2?.pivot) this.data("read", other, query.inner.has(other) ? "Looked up inside this query" : `Joined to ${table}`, columns2, [], scope, node);
    if (/^(delete|forceDelete|destroy|truncate)/.test(name)) {
      const soft2 = model?.softDeletes && !/^force/.test(name);
      this.data("delete", table, soft2 ? `Mark ${plural(thing)} as deleted` : `Delete ${plural(thing)}`, query.reads, soft2 ? ["deleted_at"] : [], scope, node);
      if (!soft2) this.cascade(table, scope, node);
      return OTHER2;
    }
    if (name === "restore") {
      this.data("update", table, `Restore ${plural(thing)}`, query.reads, ["deleted_at"], scope, node);
      return OTHER2;
    }
    const columns = keysOf(values[0]);
    this.data("update", table, `Change ${plural(thing)}`, query.reads, columns ?? [], scope, node);
    if (!columns) this.unsure("The columns are not written out", scope, node);
    return OTHER2;
  }
  /** Rows of other tables that the database deletes or empties by itself, as the migrations say. */
  cascade(table, scope, node, seen = [table]) {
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
  db(name, given, node, scope, connection = "") {
    if (name === "connection") {
      const chosen = this.eval(given[0], scope);
      const [first] = texts(chosen);
      if (given[0] && first === void 0) this.unsure("The connection is chosen while running", scope, node);
      return { is: "connection", name: first ?? connection };
    }
    if (name === "raw") return this.eval(given[0], scope);
    if (/^get(Raw|Read)?Pdo$/.test(name)) {
      this.unsure("The database is used without Laravel here, and this SQL is not read", scope, node);
      return OTHER2;
    }
    if (name === "transaction") {
      let value = OTHER2;
      const steps = this.inside(() => {
        value = this.closure(given[0], scope, [{ is: "connection", name: connection }]);
      });
      this.at({ kind: "transaction", text: "All or nothing", steps }, scope, node);
      return value;
    }
    if (name === "table") {
      const held = this.callable(given[0], scope) ?? this.eval(given[0], scope), names = texts(held);
      if (["function", "method", "query"].includes(held.is)) {
        const query = fresh(null, null, connection);
        this.query(query, "from", node, scope);
        return query;
      }
      const all = names.map((written2) => {
        const query = fresh(null, null, connection);
        query.table = this.table(query, isString(given[1]) ? `${written2} as ${given[1].value}` : written2);
        return query;
      });
      if (!names.length || held.is === "either" && held.options.some((o) => o.is === "other" || o.is === "text" && o.value.includes(HOLE))) all.push(fresh(null, null, connection));
      return either(all);
    }
    if (name === "query") return fresh(null, null, connection);
    if (["select", "selectOne", "insert", "update", "delete", "statement", "scalar", "unprepared", "cursor"].includes(name)) {
      const sql = this.eval(given[0], scope);
      given.slice(1).forEach((a2) => this.eval(a2, scope));
      const all = texts(sql, true).filter((v) => /\w/.test(v.replaceAll(HOLE, "")));
      if (!all.length) {
        this.unsure("This SQL is put together while running", scope, node);
        return OTHER2;
      }
      return this.sql(all, name, connection, scope, node);
    }
    given.forEach((a2) => {
      const v = this.callable(a2, scope) ?? this.eval(a2, scope);
      if (v.is === "function" || v.is === "method") this.invoke(v, [], scope, node);
    });
    return OTHER2;
  }
  /** Plain SQL: one step for the statement, with every table in it. */
  sql(all, method, connection, scope, node) {
    const usage = /* @__PURE__ */ new Map(), fields = /* @__PURE__ */ new Map(), everything = /* @__PURE__ */ new Set(), joins = [];
    let holes = false;
    for (const sql of all) {
      const found = readSql(sql), keys = new Map(found.tables.map((t) => [t.id, this.tables.known(t.name, connection, t.place).name])), refs = (list) => list.map((r) => ({ table: keys.get(r.table) ?? r.table, column: r.column }));
      holes ||= found.holes;
      for (const t of found.tables) {
        const table = keys.get(t.id), one2 = usage.get(table) ?? { table, reads: /* @__PURE__ */ new Set(), writes: /* @__PURE__ */ new Set(), action: t.action };
        if (one2.action === "read") one2.action = t.action;
        for (const c of t.reads) one2.reads.add(c);
        for (const c of t.writes) one2.writes.add(c);
        usage.set(table, one2);
      }
      for (const [k, v] of found.fields) fields.set(k, [...fields.get(k) ?? [], ...refs(v)]);
      for (const t of found.everything) everything.add(keys.get(t) ?? t);
      for (const [x, y] of found.joins) joins.push([refs([x])[0], refs([y])[0]]);
      if (found.missing) this.unsure("The table in this SQL is chosen while running", scope, node);
    }
    if (!usage.size) {
      if (!/^\s*((set|begin|commit|rollback|pragma|use)\b|select\s+(1|version\(\)|now\(\)|pg_(try_)?advisory\w+\([^()]*\)|(get|release)_lock\([^()]*\)|last_insert_id\(\))(\s+as\s+\w+)?\s*;?\s*$)/i.test(all[0])) this.unsure(holes ? "The table in this SQL is chosen while running" : "SQL without a table that can be recognized", scope, node);
      return OTHER2;
    }
    const tables = [...usage.values()], parts = tables.map((t) => ({ table: t.table, reads: this.use(t.table, "read", t.reads, t.action), writes: this.use(t.table, "write", t.writes, t.action) }));
    const main = Math.max(0, tables.findIndex((t) => t.action !== "read")), [first] = parts.splice(main, 1);
    const kind = tables[main].action, others = parts.length;
    const verbs = { read: "Look up", create: "Add to", update: "Change", delete: "Delete from" };
    this.at({ kind, text: `${verbs[kind]} ${first.table}${others ? `, together with ${others} more ${others === 1 ? "table" : "tables"}` : ""}`, ...first, also: parts, sql: all[0].replaceAll(HOLE, "\u2026").replace(/^\n+|\s+$/g, "") }, scope, node);
    for (const [x, y] of joins) if (x.column && y.column) this.join(x, y);
    for (const table of everything) for (const column of this.tables.get(table)?.columns.keys() ?? []) fields.set(column, [{ table, column }]);
    return method === "select" || method === "selectOne" || method === "cursor" ? { is: "row", table: first.table, many: method !== "selectOne", only: null, fields } : method === "scalar" ? { is: "field", refs: [...fields.values()].flat() } : OTHER2;
  }
  /** Tables that are joined belong together, even when no migration says so. */
  join(x, y) {
    const [child, parent] = x.column.toLowerCase() === "id" ? [y, x] : [x, y];
    const table = this.tables.get(child.table), column = table?.columns.get(child.column);
    if (!table?.inferred || !column || column.references || !this.tables.get(parent.table)?.columns.has(parent.column)) return;
    column.references = { table: parent.table, column: parent.column, onDelete: null };
  }
  // -- things that happen elsewhere --------------------------------------------
  resource(klass, inner, scope, node) {
    const self = { is: "resource", klass, inner }, found = this.project.method(klass, "toArray"), beside = ["with", "withResponse"].map((m) => this.project.method(klass, m)).filter((m) => m !== null);
    if (found) {
      const outer = this.sending;
      this.sending = true;
      const steps = this.inside(() => {
        const made = this.run(found, self, []);
        if (made.is === "model" || made.is === "models") this.respond(made);
      });
      this.sending = outer;
      if (steps.length) this.at({ kind: "call", text: `${short(klass)} shapes the answer`, steps }, scope, node);
    }
    if (this.project.is(klass, "ResourceCollection") && (!found || [...walk(found.node.body)].some((n) => n.kind === "propertylookup" && text(n.offset) === "collection" || n.kind === "parentreference"))) {
      const below = this.collected(klass), row = this.element(inner);
      if (below) this.resource(below, row.is === "other" && !row.unknown ? inner : row, scope, node);
      else if (!found) this.send(inner);
    } else if (!found) this.send(inner);
    for (const one2 of beside) this.follow(one2, self, [], scope, node);
    return self;
  }
  send(value) {
    const outer = this.sending;
    this.sending = true;
    this.respond(value);
    this.sending = outer;
  }
  /** The resource for each row: $collects, or TagCollection for Tag or TagResource. */
  collected(klass) {
    const named2 = this.project.property(klass, "collects"), file = this.project.classes.get(klass)?.file;
    if (named2 && file) return this.project.literal(file, named2, /* @__PURE__ */ new Map(), klass);
    const base = klass.replace(/Collection$/, "");
    return base === klass ? null : [base, `${base}Resource`].find((k) => this.project.is(k, "JsonResource")) ?? null;
  }
  /** new Collection($rows, $transformer) of League Fractal: the transformer makes the answer from each row. */
  fractal(klass, [data = OTHER2, by = OTHER2], scope, node) {
    const row = klass.endsWith("Collection") ? this.element(data) : data;
    if (by.is === "either") {
      by.options.forEach((o) => this.fractal(klass, [data, o], scope, node));
      return OTHER2;
    }
    if (by.is !== "object") {
      if (["function", "method"].includes(by.is)) this.invoke(by, [row], scope, node);
      else if (by.is === "other" && by.unknown) this.unsure("What makes the answer from the rows is chosen while running", scope, node);
      return OTHER2;
    }
    const outer = this.sending, more = this.project.classes.get(by.klass)?.node.body.filter((n) => n.kind === "method" && /^include[A-Z]/.test(text(n.name))).map((n) => text(n.name)) ?? [];
    this.sending = true;
    for (const name of ["transform", ...more]) {
      const found = this.project.method(by.klass, name);
      if (found) this.follow(found, by, [row], scope, node);
    }
    this.sending = outer;
    return OTHER2;
  }
  job(job, scope, node) {
    if (job.is === "either") {
      job.options.forEach((o) => this.job(o, scope, node));
      return;
    }
    if (job.is === "function" || job.is === "method") {
      const inner = this.inside(() => this.invoke(job, [], scope, node));
      this.at({ kind: "job", text: "A function, later in the queue", steps: inner }, scope, node);
      return;
    }
    if (job.is === "array") {
      this.job(this.element(job), scope, node);
      return;
    }
    if (job.is === "other" && job.unknown) this.unsure("The job is chosen while running", scope, node);
    if (job.is !== "object") return;
    const found = this.project.method(job.klass, "handle") ?? this.project.method(job.klass, "__invoke");
    const queued = this.project.classes.get(job.klass)?.interfaces.some((i) => i.endsWith("ShouldQueue"));
    const beside = ["uniqueId", "middleware", "failed"].map((m) => this.project.method(job.klass, m)).filter((m) => m !== null);
    const steps = this.inside(() => {
      if (found) this.run(found, queued ? separate(job) : job, []);
      for (const one2 of found ? beside : []) this.follow(one2, separate(job), [], scope, node);
    });
    this.at({ kind: "job", text: `${short(job.klass)}${queued ? ", later in the queue" : ""}`, steps }, scope, node);
  }
  event(node, scope, at) {
    const value = this.eval(node, scope);
    for (const one2 of value.is === "either" ? value.options : [value]) {
      if (one2.is === "object" || one2.is === "class") this.fire(one2.klass, one2, scope, at);
      else if (one2.is === "text" && (this.listeners.has(one2.value) || this.heard.has(one2.value))) this.fire(one2.value, OTHER2, scope, at);
      else if (one2.is === "other" && one2.unknown) this.unsure("The event is chosen while running", scope, at);
    }
  }
  fire(klass, event, scope, node) {
    const steps = this.inside(() => {
      for (const listener of this.listeners.get(klass) ?? []) {
        const [klass2, method = "handle"] = listener.split("@"), found = this.project.method(klass2, method) ?? this.project.method(klass2, "__invoke");
        if (!found) {
          if (this.project.classes.has(klass2)) this.step({ kind: "unsure", text: `${short(klass2)}::${method}() was not found in the project` }, scope.file, node.loc?.start.line ?? 0);
          continue;
        }
        const queued = found.owner.interfaces.some((i) => i.endsWith("ShouldQueue"));
        const inner = this.inside(() => this.run(found, this.make(klass2, []), [queued ? separate(event) : event]));
        this.step({ kind: "call", text: `${short(klass2)} reacts${queued ? ", later in the queue" : ""}`, steps: inner }, found.owner.file, found.node.loc.start.line);
      }
      for (const one2 of this.heard.get(klass) ?? []) this.invoke(one2, [event], scope, node);
    });
    this.at({ kind: "event", text: short(klass), steps }, scope, node);
  }
  observe(value, action, scope, node) {
    if (value.is !== "model") return;
    for (const hook of value.model.hooks.filter((h) => EVENTS[action].includes(h.event))) {
      const id = `${hook.klass.name}::${hook.event} ${hook.node.loc.start.line}`;
      if (this.stack.includes(id)) continue;
      this.stack.push(id);
      const inner = new Scope(hook.file, hook.klass, { is: "class", klass: value.model.klass.name });
      const steps = this.inside(() => {
        this.parameters(hook.node, inner, [value]);
        this.body(hook.node, inner);
      });
      this.stack.pop();
      if (steps.length) this.at({ kind: "observer", text: `${short(hook.klass.name)} reacts to ${hook.event}`, steps }, scope, node);
    }
    const touched = this.project.property(value.model.klass.name, "touches");
    for (const item2 of touched?.kind === "array" ? touched.items : []) {
      const relation2 = isString(item2?.value) ? value.model.relations.get(item2.value.value) : void 0, target = relation2 && this.models.get(relation2.model);
      if (!relation2 || !target) continue;
      if (relation2.kind === "belongsTo") this.use(value.model.table, "read", relation2.keys);
      this.data("update", target.table, `Set the time of the last change, since this belongs to it`, relation2.kind === "belongsTo" ? [target.key] : relation2.keys, ["updated_at"], scope, node);
    }
    for (const event of EVENTS[action]) {
      const klass = value.model.events.get(event), id = `${value.model.klass.name} dispatches ${event}`;
      if (!klass || this.stack.includes(id)) continue;
      this.stack.push(id);
      this.fire(klass, this.project.classes.has(klass) ? this.make(klass, [value]) : { is: "object", klass, props: /* @__PURE__ */ new Map() }, scope, node);
      this.stack.pop();
    }
    for (const observer of new Set(value.model.observers)) {
      for (const event of EVENTS[action]) {
        const found = this.project.method(observer, event);
        if (!found) continue;
        const steps = this.inside(() => this.run(found, this.make(observer, []), [value]));
        this.at({ kind: "observer", text: `${short(observer)} reacts to ${event}`, steps }, scope, node);
      }
    }
  }
  authorize(given, scope, node) {
    const held = this.eval(given[1], scope), value = held.is === "array" ? held.list?.[0] ?? held : held, names = texts(this.eval(given[0], scope));
    for (const ability of names.length ? names : [source(given[0])]) this.ask(ability, value, scope, node);
  }
  /** Whether a class that is not below this one has the method, so that the value cannot be of this class here. */
  elsewhere(klass, name) {
    const having = [...this.project.classes.values()].filter((k) => k.node.body.some((n) => n.kind === "method" && text(n.name).toLowerCase() === name.toLowerCase()));
    return having.length > 0 && !having.some((k) => this.project.ancestry(k.name).some((a2) => a2.name === klass.name)) && !this.kinds(klass).some((k) => this.project.method(k.name, name));
  }
  /** What a policy or Gate::define() does to answer. */
  ask(ability, value, scope, node) {
    if (value.is === "either") {
      value.options.forEach((o) => this.ask(ability, o, scope, node));
      return;
    }
    const model = value.is === "model" ? value.model : value.is === "class" ? this.models.get(value.klass) : void 0;
    const named2 = model && this.policies.get(model.klass.name), policy = model && (this.project.classes.get(named2 ?? "") ?? [...this.project.classes.values()].find((k) => k.short === `${model.klass.short}Policy`));
    const found = policy && this.project.method(policy.name, camel(ability)), gate = this.gates.get(ability), first = policy && this.project.method(policy.name, "before");
    const steps = this.inside(() => {
      if (first) this.run(first, this.make(policy.name, []), [this.user(), { is: "text", value: ability }]);
      if (found) this.run(found, this.make(policy.name, []), [this.user(), value]);
      else if (gate) this.invoke(gate, [this.user(), value], scope, node);
      else this.unsure(`What decides about ${ability} is not in the project`, scope, node);
    });
    this.at({ kind: "auth", text: `May the user ${ability}?${found ? ` ${policy.short}` : ""}`, steps }, scope, node);
  }
  mail(node, scope, given) {
    for (const a2 of given) if (a2?.kind === "closure" || a2?.kind === "arrowfunc") this.closure(a2, scope, []);
    else this.mailStep(a2, scope, node, true);
    this.at({ kind: "mail", text: "Send a message" }, scope, node);
    return OTHER2;
  }
  mailStep(content, scope, node, quiet = false) {
    const value = this.eval(content, scope);
    const parts = value.is === "object" ? ["toMail", "toArray", "toDatabase", "content", "build"].map((m) => this.project.method(value.klass, m)).filter((m) => m !== null) : [];
    const via = value.is === "object" ? this.project.method(value.klass, "via") : null, stored = via && [...walk(via.node.body)].some((n) => isString(n) && n.value === "database");
    const steps = this.inside(() => {
      parts.forEach((m) => this.run(m, value, [this.user()]));
      if (stored) this.data("create", this.tables.known("notifications").name, "Store the notification", [], ["id", "type", "notifiable_id", "notifiable_type", "data"], scope, node);
    });
    if (!quiet || steps.length) this.at({ kind: "mail", text: value.is === "object" ? short(value.klass) : "Send a message", steps }, scope, node);
  }
};
function separate(value) {
  if (value.is === "model") return { ...value, pending: /* @__PURE__ */ new Set(), loaded: /* @__PURE__ */ new Map() };
  if (value.is === "object") return { ...value, props: new Map([...value.props].map(([k, v]) => [k, v === value ? v : separate(v)])) };
  return value;
}
function add(to, from) {
  for (const [table, u] of from) {
    const known = to.get(table);
    if (!known) {
      to.set(table, { read: new Set(u.read), write: new Set(u.write), sent: new Set(u.sent), actions: new Set(u.actions) });
      continue;
    }
    for (const part of ["read", "write", "sent", "actions"]) for (const one2 of u[part]) known[part].add(one2);
  }
}
function fingerprint(value, depth = 0) {
  if (depth > 6) return null;
  const all = (parts) => {
    let s = "";
    for (const [k, v] of parts) {
      const f = fingerprint(v, depth + 1);
      if (f === null) return null;
      s += `${k}=${f};`;
    }
    return s;
  };
  const refs = (list) => list.map((r) => `${r.table}.${r.column}`).join(), loaded = (l) => [...l].map(([k, v]) => `${k}(${v.only}|${loaded(v.loaded)})`).join() + [...NAMED.get(l) ?? []].map(([k, r]) => k + refs(r));
  const wrap = (kind, inner) => inner === null ? null : `${kind}{${inner}}`;
  switch (value.is) {
    case "other":
      return value.nothing ? "0" : value.unknown ? "??" : "?";
    case "text":
      return JSON.stringify(value.value);
    case "number":
      return `n:${value.value}`;
    case "class":
      return `c:${value.klass}`;
    case "connection":
      return `db:${value.name}`;
    case "field":
      return `f:${refs(value.refs)}`;
    case "request":
      return `r:${value.klass}:${value.rules}`;
    case "model":
      return `m:${value.model.klass.name}:${value.bound}:${value.only}:${[...value.pending]}:${loaded(value.loaded)}`;
    case "models":
      return `ms:${value.model.klass.name}:${value.only}:${loaded(value.loaded)}`;
    case "row":
      return `w:${value.table}:${value.many}:${value.only}:${[...value.fields ?? []].map(([k, r]) => k + refs(r))}:${[...value.named ?? []].map(([k, r]) => k + refs(r))}`;
    case "object":
      return wrap(`o:${value.klass}`, all(value.props));
    case "resource":
      return wrap(`res:${value.klass}`, fingerprint(value.inner, depth + 1));
    case "either":
      return wrap("e", all(value.options.map((o, i) => [String(i), o])));
    case "array":
      return wrap(`a:${value.keys}:${value.open}`, all([...value.items, ...(value.list ?? []).map((v, i) => [`#${i}`, v]), ...value.each ? [["*", value.each]] : []]));
    default:
      return null;
  }
}
var digest = (key) => key.length < 200 ? key : createHash("sha256").update(key).digest("base64");
function plain(value) {
  if (value.is === "array") return [...value.items.values(), ...value.list ?? [], ...value.each ? [value.each] : []].every(plain);
  return value.is === "number" || value.is === "other" && !value.unknown;
}
function changes(old, now) {
  const set = /* @__PURE__ */ new Map();
  for (const [k, v] of now) {
    const before = old.get(k);
    if (before === v && !["object", "array", "either", "model", "models", "resource"].includes(v.is)) continue;
    if (before === v && v.is !== "array") {
      if (v.is === "object" || v.is === "either" || v.is === "resource") return void 0;
      continue;
    }
    const kept = copy(v);
    if (!kept) return void 0;
    set.set(k, kept);
  }
  return [...old.keys()].every((k) => now.has(k)) ? set : void 0;
}
function copy(value, depth = 0) {
  if (depth > 6) return null;
  const loaded = (l) => {
    const next = new Map([...l].map(([k, v]) => [k, { only: v.only, loaded: loaded(v.loaded) }])), names = NAMED.get(l);
    if (names) NAMED.set(next, names);
    return next;
  };
  const each = (parts) => {
    const m = /* @__PURE__ */ new Map();
    for (const [k, v] of parts) {
      const c = copy(v, depth + 1);
      if (!c) return null;
      m.set(k, c);
    }
    return m;
  };
  switch (value.is) {
    case "query":
    case "function":
    case "method":
      return null;
    case "model":
      return { ...value, pending: new Set(value.pending), loaded: loaded(value.loaded) };
    case "models":
      return { ...value, loaded: loaded(value.loaded) };
    case "row":
      return { ...value, named: new Map(value.named) };
    case "object": {
      const props = each(value.props);
      return props && { ...value, props };
    }
    case "resource": {
      const inner = copy(value.inner, depth + 1);
      return inner && { ...value, inner };
    }
    case "either": {
      const options = value.options.map((o) => copy(o, depth + 1));
      return options.includes(null) ? null : { is: "either", options };
    }
    case "array": {
      const items = each(value.items), list = (value.list ?? []).map((v) => copy(v, depth + 1)), one2 = value.each ? copy(value.each, depth + 1) : void 0;
      return !items || list.includes(null) || one2 === null ? null : { ...value, keys: value.keys && [...value.keys], items, list, each: one2 };
    }
    default:
      return value;
  }
}
var outside = (file) => ({ name: "", short: "", file, node: { body: [] }, parent: null, interfaces: [], traits: [] });
function ends(node) {
  if (!node) return false;
  if (node.kind === "block") return node.children.some(ends);
  if (node.kind === "expressionstatement") return node.expression.kind === "throw" || node.expression.kind === "exit" || node.expression.kind === "call" && text(node.expression.what) === "abort";
  if (node.kind === "if") return ends(node.body) && ends(node.alternate);
  return node.kind === "return" || node.kind === "throw";
}
function joined(ways, before) {
  if (!ways.length) return before;
  if (ways.length === 1) return ways[0];
  const result = /* @__PURE__ */ new Map();
  for (const name of new Set(ways.flatMap((w) => [...w.keys()]))) result.set(name, either(ways.map((w) => w.get(name) ?? NOTHING)));
  return result;
}
function either(values) {
  const kept = [];
  const said = /* @__PURE__ */ new Set();
  let unknown = false, anything = false;
  for (const value of values.flatMap((v) => v.is === "either" ? v.options : [v])) {
    if (value.is === "other") {
      unknown ||= !value.nothing;
      anything ||= Boolean(value.unknown);
      continue;
    }
    if (value.is === "text" || value.is === "number") {
      const key = `${value.is}:${value.value}`;
      if (!said.has(key)) {
        said.add(key);
        kept.push(value);
      }
      continue;
    }
    const at = kept.findIndex((k) => k === value || alike(k, value));
    if (at === -1) kept.push(value);
    else if (kept[at] !== value) kept[at] = blend(kept[at], value);
  }
  if (!kept.length) return anything ? UNKNOWN : unknown || !values.length ? OTHER2 : NOTHING;
  if (anything) kept.push(UNKNOWN);
  else if (unknown && kept.some((k) => k.is === "text")) kept.push(OTHER2);
  return kept.length === 1 ? kept[0] : { is: "either", options: kept };
}
function alike(a2, b) {
  if (a2.is !== b.is) return false;
  if (a2.is === "text" || a2.is === "number") return a2.value === b.value;
  if (a2.is === "class" || a2.is === "object" || a2.is === "request" || a2.is === "resource") return a2.klass === b.klass;
  if (a2.is === "model") return a2.model.klass === b.model.klass && a2.bound === b.bound;
  if (a2.is === "models") return a2.model.klass === b.model.klass;
  if (a2.is === "row") return a2.table === b.table && a2.many === b.many;
  if (a2.is === "function") return a2.node === b.node;
  if (a2.is === "method") return a2.found.node === b.found.node;
  if (a2.is === "connection") return a2.name === b.name;
  return a2.is === "field" || a2.is === "array";
}
var wider = (a2, b) => a2 && b ? [.../* @__PURE__ */ new Set([...a2, ...b])] : null;
function blend(a2, b) {
  if (a2.is === "field" && b.is === "field") return merged([a2, b]);
  if (a2.is === "array" && b.is === "array") return both(a2, b);
  if (a2.is === "models" && b.is === "models") return { ...a2, only: wider(a2.only, b.only) };
  if (a2.is === "model" && b.is === "model") {
    for (const p of b.pending) a2.pending.add(p);
    return a2.only === b.only ? a2 : { ...a2, only: wider(a2.only, b.only) };
  }
  if (a2.is === "row" && b.is === "row") return { ...a2, only: wider(a2.only, b.only), fields: a2.fields && b.fields ? new Map([...a2.fields, ...b.fields]) : a2.fields ?? b.fields, named: new Map([...a2.named ?? [], ...b.named ?? []]) };
  return a2;
}
function both(a2, b) {
  const items = new Map(a2.items), list = Array.from({ length: Math.max(a2.list?.length ?? 0, b.list?.length ?? 0) }, (_, i) => either([a2.list?.[i], b.list?.[i]].filter((v) => v !== void 0)));
  for (const [k, v] of b.items) items.set(k, items.has(k) ? either([items.get(k), v]) : v);
  const each = [a2.each, b.each].filter((v) => v !== void 0);
  return { is: "array", keys: a2.keys || b.keys ? [.../* @__PURE__ */ new Set([...a2.keys ?? [], ...b.keys ?? []])] : null, items, list, each: each.length ? either(each) : void 0, open: Boolean(a2.open || b.open || !a2.keys || !b.keys) };
}
function texts(value, partly = false) {
  if (value.is === "either") return value.options.flatMap((o) => texts(o, partly));
  return value.is === "text" && (partly || !value.value.includes(HOLE)) ? [value.value] : [];
}
function written(given) {
  const said = (v) => v.is === "number" ? { is: "text", value: v.value } : v.is === "either" ? { is: "either", options: v.options.map(said) } : v, parts = given.map(said);
  const forms = parts.map((p) => {
    const list = texts(p, true), open = p.is !== "either" ? !list.length && p.is !== "text" : p.options.some((o) => o.is !== "text");
    return [...new Set(list.length ? open ? [...list, HOLE] : list : [HOLE])];
  });
  const count = Math.min(24, Math.max(1, ...forms.map((f) => f.length)));
  const all = [forms.map((f) => f.reduce((x, y) => y.length > x.length ? y : x))];
  if (count > 1) for (let i = 0; i < count; i++) all.push(forms.map((f) => f[i % f.length]));
  return either([...new Set(all.map((p) => p.join("")))].map((value) => ({ is: "text", value })));
}
var last = (name) => name.replace(/\s+with\s*\(.*$/i, "").replace(/[[\]"`]/g, "").trim().split(".").at(-1);
function merged(values) {
  const refs = /* @__PURE__ */ new Map();
  for (const v of values.flatMap((v2) => v2.is === "either" ? v2.options : [v2])) if (v.is === "field") for (const r of v.refs) refs.set(`${r.table}${r.column}`, r);
  return refs.size ? { is: "field", refs: [...refs.values()] } : OTHER2;
}
var telling = (steps) => steps.some((s) => Boolean(s.table) || s.kind === "unsure" || telling(s.steps ?? []));
var among = (names) => `, but of ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;
var a = (thing) => `${/^[aeio]/.test(thing) ? "an" : "a"} ${thing}`;
var short = (name) => name.split("\\").at(-1);
var camel = (name) => {
  const s = studly(name);
  return s.charAt(0).toLowerCase() + s.slice(1);
};
function mask(code) {
  return code.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/'"@]+@/gi, "$1\u2022\u2022\u2022@").replace(/([?&](?:api_?key|key|token|secret|password|signature|access_token)=)[^&\s'"]+/gi, "$1\u2022\u2022\u2022").replace(/((?:password|passwd|secret|token|api_?key|credential|signature)\w*['"\])]*\s*(?:=>|[=!]==?|=|,|<>|LIKE)\s*)(['"])[^'"]{4,}\2/gi, "$1$2\u2022\u2022\u2022$2").replace(/(['"])((?:sk|pk|rk|ghp|gho|ghs|glpat|xox[abp]|AKIA|AIza|eyJ|SG\.|base64:)[\w.+/=-]{8,}|(?=[^'"]*\d)(?=[^'"]*[a-z])[A-Za-z0-9+/=_-]{32,})\1/g, "$1\u2022\u2022\u2022$1");
}
function source(node) {
  const code = String(node?.loc?.source ?? "").replace(/\s+/g, " ").trim();
  return code.length > 90 ? `${code.slice(0, 89)}\u2026` : code;
}

// src/analyze.ts
function analyze(root, name, remember = true, progress = () => {
}, before = []) {
  const project = new Project(root), schema = readSchema(project), models = readModels(project), routes = readRoutes(project);
  const missing = /* @__PURE__ */ new Set(), lost = (table, column = "") => missing.has(`${table}.`) || missing.has(`${table}.${column}`);
  for (const old of before) {
    const now = schema.tables.get(old.name);
    if (old.inferred) continue;
    if (!now || now.inferred) {
      missing.add(`${old.name}.`);
      schema.tables.set(old.name, { ...old, columns: new Map(old.columns) });
      continue;
    }
    for (const [name2, column] of old.columns) if (!now.columns.has(name2)) {
      missing.add(`${old.name}.${name2}`);
      now.columns.set(name2, column);
    }
  }
  const tracer = new Tracer(project, schema.tables, models, remember);
  const guards = [], known = /* @__PURE__ */ new Map();
  const doubts = (steps, found = /* @__PURE__ */ new Map(), seen = /* @__PURE__ */ new Set()) => {
    for (const s of steps) {
      if (seen.has(s)) continue;
      seen.add(s);
      if (s.kind === "unsure") found.set(`${s.file}:${s.line} ${s.text}`, s);
      doubts(s.steps ?? [], found, seen);
    }
    return found;
  };
  const owner = new Map([...models.values()].map((m) => [m.table, m.klass.short]));
  const result = {
    project: name,
    apis: routes.routes.map((route, i) => {
      progress(i, routes.routes.length);
      const { handler: handler2 } = route;
      let flow, failed = false;
      try {
        flow = tracer.trace(route);
      } catch (error) {
        failed = true;
        flow = { cut: false, guards: 0, tables: /* @__PURE__ */ new Map(), middleware: /* @__PURE__ */ new Map(), steps: [{ kind: "unsure", text: `This API could not be followed: ${error.message}`, file: route.file.path, line: route.line }] };
      }
      const before2 = doubts(flow.steps.slice(0, flow.guards));
      for (const [key, { text: text2, file, line }] of before2) {
        const one2 = known.get(key);
        if (one2) one2.apis++;
        else {
          const made = { text: text2, file, line, apis: 1 };
          known.set(key, made);
          guards.push(made);
        }
      }
      const unsure = doubts(flow.steps.slice(flow.guards)).size;
      const method = handler2.kind === "method" ? project.method(handler2.klass, handler2.method) : null;
      return {
        target: method ? { file: method.owner.file.path, line: method.node.loc.start.line } : null,
        id: `${route.method} ${route.uri}`,
        method: route.method,
        uri: route.uri,
        middleware: route.middleware,
        file: route.file.path,
        line: route.line,
        handler: handler2.kind === "method" ? `${handler2.klass.split("\\").at(-1)}@${handler2.method}` : handler2.kind === "closure" ? "closure" : handler2.text,
        steps: flow.steps,
        state: failed ? "failed" : flow.cut ? "cut" : unsure ? "uncertain" : handler2.kind === "method" && !method ? "missing" : "complete",
        unsure,
        unsureBefore: before2.size,
        tables: [...[...flow.tables].map((t) => [...t, false]), ...[...flow.middleware].map((t) => [...t, true])].map(([table, u, middleware]) => ({ name: table, middleware, read: [...u.read].sort(), write: [...u.write].sort(), sent: [...u.sent].sort(), actions: [...u.actions] }))
      };
    }),
    tables: [...schema.tables.values()].map((t) => ({ name: t.name, model: owner.get(t.name) ?? null, inferred: Boolean(t.inferred), place: [t.connection, t.path].filter(Boolean).join(" \xB7 "), columns: [...t.columns.values()] })),
    unreached: [],
    guards,
    problems: [...schema.problems, ...routes.problems, ...project.broken.map((b) => ({ text: `Could not be read: ${b.reason}`, file: b.path, line: 0 }))]
  };
  result.unreached = tracer.unreached();
  if (missing.size) takeOut(result, missing, lost);
  settleNames(result, schema.tables);
  return result;
}
function takeOut(result, missing, lost) {
  const gone = new Map([...missing].map((key) => {
    const [table, column] = key.split(/\.(?=[^.]*$)/);
    return [key, { table, column: column || null, named: [], sent: [], open: [] }];
  }));
  for (const api of result.apis) {
    for (const table of api.tables) {
      for (const [key, one2] of gone) {
        if (one2.table !== table.name) continue;
        const named2 = one2.column === null || table.read.includes(one2.column) || table.write.includes(one2.column);
        if (named2) one2.named.push(api.id);
        else if (table.sent.includes(one2.column)) one2.sent.push(api.id);
        else if (api.state !== "complete") gone.get(key).open.push(api.id);
      }
      for (const part of ["read", "write", "sent"]) table[part] = table[part].filter((c) => !lost(table.name, c));
    }
    api.tables = api.tables.filter((t) => !lost(t.name));
  }
  result.tables = result.tables.filter((t) => !missing.has(`${t.name}.`)).map((t) => ({ ...t, columns: t.columns.filter((c) => !lost(t.name, c.name)) }));
  result.gone = [...gone.values()];
}
function settleNames(result, tables) {
  const names = /* @__PURE__ */ new Map();
  for (const base of new Set([...tables.keys()].filter((k) => k.includes(":")).map((k) => k.slice(k.lastIndexOf(":") + 1)))) {
    const same = [...tables.values()].filter((t) => t.name === base || t.name.endsWith(`:${base}`)), several = new Set(same.map((t) => t.connection)).size > 1;
    for (const t of same) {
      const place = several && same.filter((o) => o.connection === t.connection).length === 1 ? t.connection : [t.connection, t.path].filter(Boolean).join(".");
      names.set(t.name, place ? `${place}:${base}` : base);
    }
  }
  if (![...names].some(([a2, b]) => a2 !== b)) return;
  const now = (key) => names.get(key) ?? key;
  const words = new RegExp(`(?<![\\w:.])(${[...names.keys()].sort((a2, b) => b.length - a2.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\w:])`, "g");
  const seen = /* @__PURE__ */ new Set();
  const visit = (steps) => {
    for (const s of steps) {
      if (seen.has(s)) continue;
      seen.add(s);
      if (s.table) {
        s.table = now(s.table);
        s.text = s.text.replace(words, now);
      }
      for (const t of s.also ?? []) t.table = now(t.table);
      visit(s.steps ?? []);
    }
  };
  for (const api of result.apis) {
    visit(api.steps);
    for (const t of api.tables) t.name = now(t.name);
  }
  for (const t of result.tables) {
    t.name = now(t.name);
    for (const c of t.columns) if (c.references) c.references = { ...c.references, table: now(c.references.table) };
  }
}

// src/compare.ts
import { existsSync as existsSync3, readFileSync as readFileSync3 } from "node:fs";
import { basename, join as join3 } from "node:path";
function compare(before, after, progress) {
  const tables = [...readSchema(new Project(before)).tables.values()];
  const old = analyze(before, basename(before), true, progress), now = analyze(after, basename(after), true, progress, tables);
  return difference(old, now, differing(before, after, now));
}
function differing(before, after, now) {
  const read2 = (folder, file) => existsSync3(join3(folder, file)) ? readFileSync3(join3(folder, file), "utf8").replaceAll("\r\n", "\n") : null;
  return new Set([...new Set(now.apis.flatMap((a2) => [...filesOf(a2)]))].filter((f) => read2(before, f) !== read2(after, f)));
}
function filesOf(api) {
  const files = new Set(api.target ? [api.target.file] : []), seen = /* @__PURE__ */ new Set();
  const visit = (steps) => {
    for (const s of steps) if (!seen.has(s)) {
      seen.add(s);
      files.add(s.file);
      visit(s.steps ?? []);
    }
  };
  visit(api.steps);
  return files;
}
function difference(old, now, files = /* @__PURE__ */ new Set()) {
  const was = new Map(old.apis.map((a2) => [a2.id, a2])), is2 = new Map(now.apis.map((a2) => [a2.id, a2])), changes2 = /* @__PURE__ */ new Map();
  const gone = new Set((now.gone ?? []).map((g) => `${g.table}.${g.column ?? ""}`));
  const note = (kind, does, names, api) => {
    const key = `${does} ${names.join()}`, one2 = changes2.get(key) ?? { kind, does, names, apis: [] };
    one2.apis.push(api);
    changes2.set(key, one2);
  };
  const list = (table, columns) => columns.length ? columns.map((c) => `${table}.${c}`) : [table];
  for (const [id, api] of is2) {
    const before = was.get(id);
    if (!before) continue;
    const mine = new Map(api.tables.map((t) => [t.name, t])), theirs = new Map(before.tables.map((t) => [t.name, t]));
    for (const [name, t] of mine) {
      const b = theirs.get(name), more = (part) => t[part].filter((c) => !b?.[part].includes(c));
      if (more("write").length) note("write", "now writes", list(name, more("write")), id);
      if (t.actions.includes("create") && !b?.actions.includes("create")) note("write", "now adds rows to", [name], id);
      if (t.actions.includes("delete") && !b?.actions.includes("delete")) note("delete", "now deletes from", [name], id);
      if (!b || more("read").length) note("read", "now reads", list(name, more("read")), id);
      if (b) {
        const less = (part) => b[part].filter((c) => !t[part].includes(c) && !gone.has(`${name}.${c}`));
        if (less("write").length) note("less", "no longer writes", list(name, less("write")), id);
        if (less("read").length) note("less", "no longer reads", list(name, less("read")), id);
        if (b.actions.includes("delete") && !t.actions.includes("delete")) note("less", "no longer deletes from", [name], id);
      }
    }
    for (const name of theirs.keys()) if (!mine.has(name) && !gone.has(`${name}.`)) note("less", "no longer uses", [name], id);
  }
  const altered = [], tables = new Map(old.tables.map((t) => [t.name, t]));
  for (const table of now.tables) for (const column of table.columns) {
    const before = tables.get(table.name)?.columns.find((c) => c.name === column.name), say = (c) => `${c.type || "unknown"}${c.nullable ? ", may be empty" : ""}`;
    if (!before || say(before) === say(column)) continue;
    altered.push({ table: table.name, column: column.name, from: say(before), to: say(column), apis: now.apis.filter((a2) => a2.tables.some((t) => t.name === table.name && [t.read, t.write, t.sent].some((p) => p.includes(column.name)))).map((a2) => a2.id) });
  }
  const order = ["delete", "write", "read", "less"];
  return {
    project: now.project,
    added: [...is2.keys()].filter((k) => !was.has(k)),
    removed: [...was.keys()].filter((k) => !is2.has(k)),
    changes: [...changes2.values()].sort((a2, b) => order.indexOf(a2.kind) - order.indexOf(b.kind) || b.apis.length - a2.apis.length || a2.names.join().localeCompare(b.names.join())),
    touched: now.apis.filter((a2) => was.has(a2.id) && files.size && [...filesOf(a2)].some((f) => files.has(f))).map((a2) => a2.id),
    gone: now.gone ?? [],
    altered,
    doubts: now.apis.filter((a2) => a2.unsure > (was.get(a2.id)?.unsure ?? 0)).map((a2) => ({ api: a2.id, state: a2.state, unsure: a2.unsure, was: was.get(a2.id)?.unsure ?? 0 })),
    uncertain: now.apis.filter((a2) => a2.state !== "complete").length,
    total: now.apis.length
  };
}
var RULES = {
  conflict: { says: "code of an API names a table or column that is gone", broken: (c) => c.gone.some((g) => g.named.length) },
  possible: { says: "an API that is not certain uses a table that lost a column", broken: (c) => c.gone.some((g) => g.open.length) },
  write: { says: "an API writes to or deletes from something new", broken: (c) => c.changes.some((x) => x.kind === "write" || x.kind === "delete") },
  uncertain: { says: "an API became less certain", broken: (c) => c.doubts.length > 0 }
};
function markdown(c, most = 8) {
  const code = (text2) => `\`${text2.replace(/[`\r\n|]/g, "")}\``;
  const some = (apis) => apis.slice(0, most).map(code).join(", ") + (apis.length > most ? ` and ${apis.length - most} more` : "");
  const count = (n, one2, many = `${one2}s`) => `${n} ${n === 1 ? one2 : many}`, lines = [];
  const part = (title, items, after = "") => {
    if (items.length) lines.push(`### ${title}`, "", ...items.slice(0, 40).map((i) => `- ${i}`), ...items.length > 40 ? [`- and ${items.length - 40} more`] : [], "", ...after ? [after, ""] : []);
  };
  const name = (g) => code(g.column === null ? g.table : `${g.table}.${g.column}`);
  const conflicts = c.gone.filter((g) => g.named.length), possible = c.gone.filter((g) => g.open.length), quiet = c.gone.filter((g) => !g.named.length);
  lines.push(`## Laravel Map: ${conflicts.length ? count(conflicts.length, "conflict") : c.changes.length || c.gone.length || c.altered.length || c.added.length || c.removed.length ? "what changes in the database" : "no table is used in another way"}`, "");
  part("Gone, but still used", conflicts.map((g) => `${name(g)}: the code of ${some(g.named)} still names it`), "This breaks these APIs, unless something outside the code brings it back.");
  part("Gone, and perhaps still used", possible.map((g) => `${name(g)}: ${some(g.open)} ${g.open.length === 1 ? "uses" : "use"} the table, and ${g.open.length === 1 ? "has" : "have"} a part that is not certain`));
  part("Gone", quiet.map((g) => `${name(g)}${g.sent.length ? `: no longer in the answer of ${some(g.sent)}` : ": no API was seen to name it"}`));
  part("Columns that are different", c.altered.map((a2) => `${code(`${a2.table}.${a2.column}`)}: from ${code(a2.from)} to ${code(a2.to)}${a2.apis.length ? `, used by ${some(a2.apis)}` : ""}`));
  part("What APIs do now", c.changes.filter((x) => x.kind !== "less").map((x) => `${some(x.apis)} ${x.does} ${x.names.map(code).join(", ")}`));
  part("What APIs no longer do", c.changes.filter((x) => x.kind === "less").map((x) => `${some(x.apis)} ${x.does} ${x.names.map(code).join(", ")}`));
  part("New APIs", c.added.length ? [some(c.added)] : []);
  part("APIs that are gone", c.removed.length ? [some(c.removed)] : []);
  part("Less certain than before", c.doubts.map((d) => `${code(d.api)}: ${count(d.unsure, "place")} that ${d.unsure === 1 ? "is" : "are"} not certain, before ${d.was}${d.state === "cut" ? ". It makes too many calls to follow all" : ""}`));
  if (c.touched.length) lines.push(`${count(c.touched.length, "API runs", "APIs run")} through a file that changed.`, "");
  lines.push(`${c.uncertain} of ${c.total} APIs have a part that is not certain. There, a change can be missing here.`);
  return lines.join("\n") + "\n";
}

// src/page.ts
import { readFileSync as readFileSync4 } from "node:fs";
var read = (name) => readFileSync4(new URL(`../page/${name}`, import.meta.url), "utf8");
var plain2 = (code) => code.replace(/^import .*$/gm, "").replace(/^export /gm, "");
function shared(result) {
  const steps = [], byStep = /* @__PURE__ */ new Map(), byText = /* @__PURE__ */ new Map();
  const number = (step) => {
    const known = byStep.get(step);
    if (known !== void 0) return known;
    const flat = { ...step, steps: step.steps?.map(number) }, text2 = JSON.stringify(flat), index = byText.get(text2) ?? steps.push(flat) - 1;
    byText.set(text2, index);
    byStep.set(step, index);
    return index;
  };
  return { ...result, apis: result.apis.map((a2) => ({ ...a2, steps: a2.steps.map(number) })), steps };
}
function page(result, root, editor) {
  const data = JSON.stringify({ ...shared(result), root, open: editor?.open }).replaceAll("<", "\\u003c");
  const script = ["layout.js", "erd.js", "app.js"].map((f) => plain2(read(f))).join("\n");
  const title = result.project.replace(/[<&]/g, "");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${editor ? `'nonce-${editor.nonce}'` : "'unsafe-inline'"}; style-src 'unsafe-inline'">
<title>${title} \xB7 Laravel Map</title>
<style>${read("style.css")}</style>
</head>
<body>
<script type="application/json" id="data">${data}</script>
<script type="module"${editor ? ` nonce="${editor.nonce}"` : ""}>${script}</script>
</body>
</html>
`;
}

// src/cli.ts
var USAGE = `Usage: node src/cli.ts LARAVEL_FOLDER [options]

  --out, -o FILE   where to write the page (laravel-map.html)
  --name NAME      the name of the project in the page (the name of its folder)
  --links          let file names open in VS Code; this writes the full path of the folder into the page
  --json           print the result as JSON instead of writing a page
  --against FOLDER compare with the same project in another folder, such as the main branch, and print what changes.
                   With --json as JSON, with --out FILE into a file
  --fail-on LIST   with --against: end with 3 when one of these is found, such as conflict,write
                   ${Object.entries(RULES).map(([name, rule]) => `${name}: ${rule.says}`).join("\n                   ")}
  --no-steps       leave the steps out of the JSON; only tables, columns and doubts
  --help, -h       show this text`;
function once(steps, seen = /* @__PURE__ */ new Set()) {
  return steps.map((s) => {
    if (!s.steps?.length) return s;
    if (seen.has(s)) return { ...s, steps: [], repeated: true };
    seen.add(s);
    return { ...s, steps: once(s.steps, seen) };
  });
}
function run() {
  let given;
  try {
    given = parseArgs({ allowPositionals: true, options: { out: { type: "string", short: "o" }, against: { type: "string" }, "fail-on": { type: "string" }, json: { type: "boolean", default: false }, "no-steps": { type: "boolean", default: false }, name: { type: "string" }, links: { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false } } });
  } catch (error) {
    console.error(`${error.message.split(". ")[0]}

${USAGE}`);
    return 2;
  }
  const { values, positionals } = given;
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (positionals.length !== 1) {
    console.error(USAGE);
    return 2;
  }
  const root = resolve2(positionals[0]), rules = (values["fail-on"] ?? "").split(",").map((r) => r.trim()).filter(Boolean), wrong = rules.find((r) => !Object.hasOwn(RULES, r));
  if (wrong || rules.length && !values.against) {
    console.error(`${wrong ? `--fail-on does not know "${wrong}"` : "--fail-on needs --against"}

${USAGE}`);
    return 2;
  }
  for (const folder of [root, ...values.against ? [resolve2(values.against)] : []]) if (!statSync2(folder, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`${folder} is not a folder.`);
    return 1;
  }
  try {
    let shown = Date.now();
    const progress = (done, all) => {
      if (!process.stderr.isTTY || Date.now() - shown < 500) return;
      shown = Date.now();
      process.stderr.write(`\r${done} of ${all} APIs`);
    };
    if (values.against) {
      const found = compare(resolve2(values.against), root, progress), written2 = values.json ? `${JSON.stringify(found, null, 2)}
` : markdown(found);
      if (process.stderr.isTTY) process.stderr.write("\r\x1B[K");
      if (values.out) writeFileSync(values.out, written2);
      else process.stdout.write(written2);
      const broken = rules.filter((r) => RULES[r].broken(found));
      for (const r of broken) console.error(`${r}: ${RULES[r].says}`);
      return broken.length ? 3 : 0;
    }
    const result = analyze(root, values.name ?? basename2(root), true, progress);
    if (process.stderr.isTTY) process.stderr.write("\r\x1B[K");
    if (values.json) {
      const { apis, ...rest } = result;
      process.stdout.write(`${JSON.stringify(rest, null, 2).slice(0, -2)},
  "apis": [`);
      apis.forEach((a2, i) => process.stdout.write(`${i ? "," : ""}
    ${JSON.stringify({ ...a2, steps: values["no-steps"] ? void 0 : once(a2.steps) })}`));
      process.stdout.write("\n  ]\n}\n");
      return 0;
    }
    const out = values.out ?? "laravel-map.html";
    writeFileSync(out, page(result, values.links ? root.replaceAll("\\", "/") : null));
    const unsure = result.apis.filter((a2) => a2.unsure).length;
    console.log(`${result.apis.length} APIs, ${result.tables.length} tables. ${unsure} APIs have a part that is not certain. ${result.problems.length} problems while reading.`);
    for (const p of result.problems.slice(0, 10)) console.log(`  ${p.file}:${p.line} ${p.text}`);
    if (result.problems.length > 10) console.log(`  and ${result.problems.length - 10} more, listed in the page`);
    if (result.guards.length) console.log(`${result.guards.length} ${result.guards.length === 1 ? "place" : "places"} in middleware or a constructor ${result.guards.length === 1 ? "is" : "are"} not certain. The page lists them once, apart from the APIs.`);
    const left = result.unreached.length;
    if (left) console.log(`${left} ${left === 1 ? "method uses" : "methods use"} tables, but no API leads there. The page lists them.`);
    console.log(`Open ${resolve2(out)}`);
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
process.exitCode = run();
