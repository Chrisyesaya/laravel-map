// Reads the PHP files of a Laravel project. Nothing in them is executed.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, posix, relative, resolve } from "node:path";
import phpParser from "php-parser";
import { compile } from "./blade.ts";
import { PACKAGES, SETTINGS } from "./packages.ts";

/** A node of the PHP syntax tree. The parser has no useful types, so its fields stay open. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Node = any;

/** A piece of code, with the file and class that its names belong to. */
export interface Found { file: File; node: Node; klass: string | null }
export interface File { path: string; namespace: string; uses: Map<string, string>; tree: Node; source: string; /** Not a file of the project, but the description of a package. */ described?: boolean }
/** A page that was turned into PHP. */
export type Template = { file: File; node: Node } | { reason: string };
export interface Klass { name: string; short: string; file: File; node: Node; parent: string | null; interfaces: string[]; traits: string[] }

const parser = new phpParser.Engine({
  parser: { extractDoc: false, php8: true, version: "8.5", suppressErrors: false },
  ast: { withPositions: true, withSource: true },
} as object);

/** Places where the parser knows less than PHP 8: "$a instanceof ($b->type())", "clone (...)" around anything but a
 * variable, arguments by name after a list that is spread, and properties of interfaces with a type such as ?Album.
 * Without this, the whole file would be left out. */
const grammar = (parser as unknown as { parser: Node }).parser;
const className = grammar.read_class_name_reference, item = grammar.read_expr_item;
grammar.read_class_name_reference = function (this: Node, ...given: unknown[]) {
  if (this.token !== "(") return className.apply(this, given);
  const name = this.next().read_expr();
  if (this.expect(")")) this.next();
  return name;
};
grammar.read_expr_item = function (this: Node, ...given: unknown[]) {
  if (this.token !== this.tok.T_CLONE) return item.apply(this, given);
  const node = this.node("clone");
  if (this.next().token !== "(") return node(this.handleDereferencable(this.read_variable(false, false)), null);
  const what = this.next().read_expr(), changed = this.token === "," && this.next().token !== ")" ? this.read_expr() : null;
  if (this.token === ",") this.next();
  if (this.expect(")")) this.next();
  return node(changed ? what : this.handleDereferencable(what), changed);
};

grammar.read_non_empty_argument_list = function (this: Node) { return this.read_function_list(() => this.read_argument(), ","); };
grammar.read_interface_body = function (this: Node) {
  const result: Node[] = [], { T_COMMENT, T_DOC_COMMENT, T_ATTRIBUTE, T_CONST, T_FUNCTION } = this.tok;
  const end = () => { if (this.expect(";")) this.next(); };
  while (this.token !== this.EOF && this.token !== "}") {
    if (this.token === T_COMMENT) { result.push(this.read_comment()); continue; }
    if (this.token === T_DOC_COMMENT) { result.push(this.read_doc_comment()); continue; }
    const start = this.position(), attributes = this.token === T_ATTRIBUTE ? this.read_attr_list() : [], flags = this.read_member_flags(true);
    if (this.token === T_CONST) { result.push(...[this.read_constant_list(flags, attributes, start)].flat()); end(); }
    else if (this.token === T_FUNCTION) { const method = this.read_function_declaration(2, flags, attributes, start); method.parseFlags(flags); result.push(method); end(); }
    else result.push(this.read_variable_list(flags, attributes, start));
  }
  if (this.expect("}")) this.next();
  return result;
};

const SKIP = new Set(["vendor", "node_modules", "storage", ".git", "public", "bootstrap/cache"]);

export function text(name: Node): string {
  const found: unknown = typeof name === "string" ? name : name?.name; // in $a->$$b() the name is a node of its own
  return typeof found === "string" ? found : "";
}

export class Project {
  root: string;
  files: File[] = [];
  classes = new Map<string, Klass>();
  /** Classes that stand for a model, with that model. */
  private proxies = new Map<string, string>();
  /** Functions outside classes, by their full name in lower case. */
  /** const NAMES = [...] and define("NAMES", [...]) outside a class. */
  private constants = new Map<string, { file: File; node: Node }>();
  named(file: File, node: Node): { file: File; node: Node } | null {
    let held: { file: File; node: Node } | null = { file, node };
    for (let i = 0; held?.node.kind === "name"; i++) held = i > 9 ? null : this.constants.get(this.resolve(held.file, held.node)) ?? this.constants.get(text(held.node).replace(/^\\/, "")) ?? null; // one can name another
    return held;
  }
  functions = new Map<string, { file: File; node: Node }>();
  /** Files that could not be read, with the reason. They are reported, not ignored. */
  broken: { path: string; reason: string }[] = [];

  private readonly hash = createHash("sha256");
  /** The text of a file of the project. Everything that the map is made from is read here. */
  read(path: string): string {
    const source = readFileSync(path, "utf8");
    this.hash.update(`${local(this.root, path)}\0${source.length}\0${source}`);
    return source;
  }
  /** The same as long as nothing that was read so far has changed. */
  digest(): string { return this.hash.copy().update(JSON.stringify(this.broken)).digest("hex"); }

  constructor(root: string) {
    this.root = root;
    if (!existsSync(join(root, "routes")) || !existsSync(join(root, "composer.json"))) {
      throw new Error(`${root} is not a Laravel project: it needs composer.json and a routes folder.`);
    }
    for (const place of ["app", "routes", "database/migrations", "bootstrap", "src", "Modules", "modules", "config/auth.php", ...this.autoloaded()]) {
      const path = join(root, place);
      if (place.endsWith(".php")) { if (existsSync(path)) this.open(path, local(root, path)); } else this.walk(path);
    }
    const above = [...this.classes.values()].flatMap((k) => [k.parent, ...k.traits]), named = this.files.flatMap((f) => [...f.uses.values()]);
    const wanted = new Set([...above, ...named]);
    const asked = this.read(join(root, "composer.json"));
    for (const [name, { composer }] of Object.entries(PACKAGES)) if ((composer && asked.includes(`"${composer}"`)) || this.files.some((f) => f.source.includes(name))) wanted.add(name);
    for (const name of wanted) if (name && !this.classes.has(name)) this.describe(name);
    // PostProxy::modelClass() and PostProxy::find() of the package Concord, which Bagisto and Krayin use, are those of Post.
    for (const { name, parent } of this.classes.values()) {
      const model = name.replace(/Proxy$/, "");
      if (parent === "Konekt\\Concord\\Proxies\\ModelProxy" && model !== name && this.classes.has(model)) this.proxies.set(name, model);
    }
    this.readTemplates();
  }

  /** The pages of the project by their name, "posts.show" or "shop::cart". All are read at the start, and looked into when an API shows them. */
  private readonly templates = new Map<string, { path: string; source: string; found?: Template }>();
  /** Conditions that providers add to Blade. */
  private readonly conditions = new Set<string>();
  /** Components of Blade that have a name of their own, with their class. */
  readonly components = new Map<string, string>();
  /** Where the classes and the pages of components with a prefix are, as in "shop::cart". */
  readonly families = new Map<string, string>();

  private readTemplates(): void {
    this.gather("resources/views", "");
    for (const file of this.files) {
      if (!/loadViewsFrom|Blade::|Livewire::component|addNamespace|callAfterResolving|->component/.test(file.source)) continue;
      const klass = [...this.classes.values()].find((k) => k.file === file)?.name ?? null, say = (n: Node) => this.literal(file, n, new Map(), klass);
      for (const node of walk(file.tree)) {
        if (node.kind !== "call" || !node.what.offset) continue;
        const name = text(node.what.offset), [a, b] = args(node), blade = /Blade|blade/.test(text(node.what.what));
        if (name === "loadViewsFrom" || name === "addNamespace") {
          const [place, prefix] = name === "loadViewsFrom" ? [say(a), say(b)] : [say(b), say(a)];
          if (place && prefix) this.gather(place.startsWith(this.root) ? place.slice(this.root.length) : place, `${prefix}::`);
        }
        if (blade && name === "if") { const own = say(a); if (own) this.conditions.add(own); }
        if (blade && name === "directive" && /<\?php\s+if\b/.test(node.loc?.source ?? "")) { const own = say(a); if (own) this.conditions.add(own); }
        if (blade && name === "component") { const [x, y] = [say(a), say(b)]; if (x && y) { if (this.classes.has(x)) this.components.set(y, x); else this.components.set(x, y); } }
        if (name === "component" && text(node.what.what) === "Livewire") { const [x, y] = [say(a), say(b)]; if (x && y) this.components.set(`livewire:${x}`, y); }
        if (blade && name === "components" && a?.kind === "array") for (const item of a.items) { const [key, value] = [say(item?.key), say(item?.value)]; if (key && value) this.components.set(key, value); }
        if (blade && name === "componentNamespace") { const [space, prefix] = [say(a), say(b)]; if (space && prefix) this.families.set(prefix, space); }
        if (blade && name === "anonymousComponentPath") { const [place, prefix] = [say(a), say(b)]; if (place) this.gather(place, `${prefix ? `${prefix}::` : ""}components.`); }
      }
    }
  }
  /** Whether a class is a component of Livewire. */
  wired(name: string): boolean { return this.ancestry(name).some((k) => k.parent?.startsWith("Livewire\\")); }
  private gather(folder: string, prefix: string): void {
    const root = join(this.root, folder), visit = (at: string, name: string): void => {
      for (const one of readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (one.name === "node_modules" || one.name === ".git") continue;
        const path = join(at, one.name);
        if (one.isDirectory()) visit(path, `${name}${one.name}.`);
        else if (one.isFile() && one.name.endsWith(".blade.php")) {
          const full = `${name}${one.name.slice(0, -10)}`, own = /^vendor\.([\w-]+)\.(.+)$/.exec(full); // resources/views/vendor/shop/cart.blade.php comes before the page of the package
          if (this.templates.has(full)) continue;
          const page = { path: local(this.root, path), source: this.read(path) };
          this.templates.set(full, page);
          if (own && !prefix) this.templates.set(`${own[1]}::${own[2]}`, page);
        }
      }
    };
    if (existsSync(root) && statSync(root).isDirectory()) visit(root, prefix);
  }

  /** The pages whose name has these parts, with anything between them. */
  pages(parts: string[]): string[] {
    const fits = new RegExp(`^${parts.map((p) => p.replaceAll("/", ".").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^.]*")}$`);
    return [...this.templates.keys()].filter((name) => fits.test(name));
  }
  /** The code of a page, or why it cannot be read. */
  template(name: string): Template | null {
    const page = this.templates.get(name.replaceAll("/", "."));
    if (!page || page.found) return page?.found ?? null;
    const file: File = { path: page.path, namespace: "", uses: new Map(), tree: null, source: page.source };
    try { file.tree = parser.parseCode(compile(page.source, this.conditions), page.path); } catch (error) { return page.found = { reason: (error as Error).message.replace(/ on line \d+$/, "") }; }
    this.scan(file);
    this.functions.delete("template");
    const node = file.tree.children.find((n: Node) => n.kind === "function");
    node.page = name;
    return page.found = { file, node };
  }

  private readonly described = new Set<string>();
  /** Reads the description of a package, and of what it is made of. */
  private describe(name: string): void {
    const known = PACKAGES[name];
    if (!known || this.described.has(name)) return;
    this.described.add(name);
    const settings = known.settings && existsSync(join(this.root, known.settings)) ? this.read(join(this.root, known.settings)) : "";
    const on = (key: string) => new RegExp(`^\\s*['"]${key}['"]\\s*=>\\s*(?:true|env\\([^)]*,\\s*true\\))`, "m").test(settings);
    const code = known.code.replace(/\{(\w+)\?(.*?)\?\}/g, (_, key: string, part: string) => (on(key) ? part : "")).replace(/\{(\w+)(?::([\w\\]+))?\}/g, (_, key: string, usual: string = key) => {
      const own = new RegExp(`^\\s*['"]${key}['"]\\s*=>\\s*(?:['"](\\w+)['"]|\\\\?([\\w\\\\]+)::class)`, "m").exec(settings);
      if (!own?.[2]) return own?.[1] ?? usual;
      return `\\${own[2].includes("\\") ? own[2] : new RegExp(`^use\\s+([\\w\\\\]*\\b${own[2]});`, "m").exec(settings)?.[1] ?? usual.slice(1)}`;
    });
    const file: File = { path: known.place, namespace: "", uses: new Map(), tree: parser.parseCode(code, known.place), source: code, described: true };
    this.scan(file);
    for (const next of Object.keys(PACKAGES)) if (!this.classes.has(next) && code.includes(next)) this.describe(next);
  }

  /** Folders and files that composer.json loads, such as "domain/" or "helpers.php". */
  private autoloaded(): string[] {
    let composer: { autoload?: Record<string, unknown> };
    try { composer = JSON.parse(this.read(join(this.root, "composer.json"))); } catch (error) {
      this.broken.push({ path: "composer.json", reason: (error as Error).message });
      return [];
    }
    const { "psr-4": spaces, classmap, files } = composer?.autoload ?? {};
    return [Object.values(spaces ?? {}), classmap, files].flat(3).filter((p): p is string => typeof p === "string" && !relative(this.root, resolve(this.root, p)).startsWith("..") && !/^(database|tests|vendor)\b/.test(p));
  }

  /** What a piece of code stands for, as it is written elsewhere: a variable, a constant, an entry of a list, or a setting
   * such as config("permission.table_names"). The piece itself when it stands for nothing else, and null when that is not known. */
  value(file: File, node: Node, vars: Map<string, Node> = new Map(), klass: string | null = null): Found | null {
    if (!node || this.going > 30) return null; // $name = $names[$name]
    this.going++;
    try { return this.found(file, node, vars, klass); } finally { this.going--; }
  }
  private going = 0;
  private found(file: File, node: Node, vars: Map<string, Node>, klass: string | null): Found | null {
    const deeper = (n: Node, at: Found = { file, node: n, klass }) => this.value(at.file, n, at.file === file ? vars : new Map(), at.klass);
    if (node.kind === "variable") { const held = vars.get(node.name); return held && held !== node ? deeper(held) : null; }
    if (node.kind === "name") { const held = this.named(file, node); return held && this.value(held.file, held.node, new Map(), null); }
    if (node.kind === "bin" && (node.type === "??" || node.type === "?:")) { const left = deeper(node.left); return !left || left.node.kind === "nullkeyword" ? deeper(node.right) : left; }
    if (node.kind === "staticlookup" && node.offset?.kind === "identifier" && text(node.offset) !== "class") {
      const name = ["selfreference", "staticreference"].includes(node.what.kind) || ["self", "static"].includes(text(node.what)) ? klass : this.resolve(file, node.what), found = name ? this.constant(name, text(node.offset)) : null;
      return found && this.value(found.owner.file, found.value, new Map(), found.owner.name);
    }
    if (node.kind === "offsetlookup") {
      const list = node.what && deeper(node.what), key = node.offset && this.literal(file, node.offset, vars, klass);
      if (list?.node.kind === "nullkeyword") return list;
      if (list?.node.kind !== "array" || key === null) return null;
      const item = list.node.items.find((i: Node) => i?.key && this.literal(list.file, i.key, new Map(), list.klass) === key);
      return item ? this.value(list.file, item.value, new Map(), list.klass) : list.node.items.some((i: Node) => i?.unpack) ? null : { ...list, node: { kind: "nullkeyword" } as Node };
    }
    if (node.kind === "call" && node.what.kind === "propertylookup" && node.what.what.name === "this" && klass) { // $this->table(), when that only returns something
      const own = this.method(klass, text(node.what.offset)), said = own?.node.body?.children?.length === 1 && own.node.body.children[0].kind === "return" ? own.node.body.children[0].expr : null;
      return said ? this.value(own!.owner.file, said, new Map(), klass) : null;
    }
    if (node.kind === "call") {
      const given = args(node), name = node.what.kind === "name" ? text(node.what) : node.what.kind === "staticlookup" && /(^|\\)Config$/.test(text(node.what.what)) && text(node.what.offset) === "get" ? "config" : "";
      if ((name === "array_keys" || name === "array_values") && given.length === 1) {
        const list = deeper(given[0]);
        return list?.node.kind === "array" && list.node.items.every((i: Node) => i && !i.unpack && (name === "array_values" || i.key)) ? { ...list, node: { ...list.node, items: list.node.items.map((i: Node) => ({ ...i, key: null, value: name === "array_keys" ? i.key : i.value })) } } : null;
      }
      if (name === "env") return given[1] ? deeper(given[1]) : { file, node: { kind: "nullkeyword" } as Node, klass };
      if (name === "config" && given[0]) {
        const path = this.literal(file, given[0], vars, klass), found = path === null ? null : this.setting(path);
        return found?.node.kind === "nullkeyword" && given[1] ? deeper(given[1]) : found;
      }
      return null;
    }
    return { file, node, klass };
  }

  /** What config("a.b.c") gives, from the file config/a.php or from what a package puts there. */
  private setting(path: string): Found | null {
    const [name, ...parts] = path.split(".");
    let file = this.settings.get(name);
    if (file === undefined) {
      const place = `config/${name}.php`, own = /^[\w-]+$/.test(name) && existsSync(join(this.root, place));
      try {
        const source = own ? this.read(join(this.root, place)) : SETTINGS[name];
        file = source === undefined ? null : { path: place, namespace: "", uses: new Map(), tree: parser.parseCode(source, place), source };
        if (file) for (const node of walk(file.tree)) if (node.kind === "usegroup") for (const u of node.items) file.uses.set(text(u.alias) || u.name.split("\\").at(-1)!, u.name.replace(/^\\/, ""));
      } catch { file = null; }
      this.settings.set(name, file);
    }
    const top = file && [...walk(file.tree)].find((n) => n.kind === "return")?.expr;
    if (parts.length && file && SETTINGS[name] && file.source !== SETTINGS[name] && top?.kind === "array" && !top.items.some((i: Node) => i?.key && this.literal(file!, i.key) === parts[0])) { // Laravel adds what the package has at the top
      const usual = (parser.parseCode(SETTINGS[name], name) as Node).children[0].expr.items.find((i: Node) => i.key.value === parts[0]);
      if (usual) top.items.push(usual);
    }
    let held: Found | null = file && top ? { file, node: top, klass: null } : null;
    for (const part of parts) {
      if (held?.node.kind !== "array") return held?.node.kind === "nullkeyword" ? held : null;
      const list: Found = held, item = list.node.items.find((i: Node) => i?.key && this.literal(list.file, i.key) === part);
      held = item ? this.value(list.file, item.value, new Map(), null) : { ...list, node: { kind: "nullkeyword" } as Node };
    }
    return held;
  }
  private readonly settings = new Map<string, File | null>();

  /** The text that a piece of code stands for: a literal, a constant, a class name or these joined. Null when it is only known while running. */
  literal(file: File, node: Node, vars: Map<string, Node> = new Map(), klass: string | null = null): string | null {
    if (isString(node)) return node.value;
    const deeper = (n: Node, k = klass) => this.literal(file, n, vars, k);
    const all = (parts: Node[]) => { const texts = parts.map((p) => deeper(p)); return texts.includes(null) ? null : texts.join(""); };
    switch (node?.kind) {
      case "number": return String(node.value);
      case "encapsed": return all(node.value);
      case "encapsedpart": return deeper(node.expression);
      case "bin": { if (node.type === ".") return all([node.left, node.right]); const held = this.value(file, node, vars, klass); return held && held.node !== node ? this.literal(held.file, held.node, new Map(), held.klass) : null; }
      case "offsetlookup": { const held = this.value(file, node, vars, klass); return held ? this.literal(held.file, held.node, new Map(), held.klass) : null; }
      case "variable": { const held = vars.get(node.name); return held && held !== node ? deeper(held) : null; }
      case "propertylookup": { // $this->namespace in a service provider
        const owner = klass ?? [...this.classes.values()].find((k) => k.file === file)?.name;
        const held = node.what.kind === "variable" && node.what.name === "this" && owner ? this.property(owner, text(node.offset)) : null;
        return held ? this.literal(file, held, new Map(), owner) : null;
      }
      case "name": { const held = this.named(file, node); return held && this.literal(held.file, held.node, new Map(), null); }
      case "magic": return node.value === "__DIR__" ? posix.dirname(`/${file.path}`) : null;
      case "staticlookup": {
        const name = ["selfreference", "staticreference"].includes(node.what.kind) || ["self", "static"].includes(text(node.what)) ? klass : this.resolve(file, node.what);
        if (!name) return null;
        if (text(node.offset) === "class") return name;
        const found = this.constant(name, text(node.offset));
        return found && this.literal(found.owner.file, found.value, new Map(), found.owner.name);
      }
      case "call": {
        const name = text(node.what), given = args(node);
        if (node.what.kind === "staticlookup" && text(node.what.offset) === "modelClass" && [...this.proxies.values()].includes(this.resolve(file, node.what.what))) return this.resolve(file, node.what.what);
        if (name === "get_class" && given[0]?.kind === "variable" && given[0].name === "this") return klass;
        if (name === "base_path") return given[0] ? all(given)?.replace(/^\/?/, "/") ?? null : "/";
        if (name === "app_path") return given[0] ? all(given)?.replace(/^\/?/, "/app/") ?? null : "/app";
        if (name === "dirname") return given[1] ? null : posix.dirname(deeper(given[0]) ?? "/");
        const made = node.what.kind === "propertylookup" && text(node.what.offset) === "getTable" && node.what.what.kind === "new" ? node.what.what.what : null;
        if (made?.kind === "name") return this.tableOf(this.resolve(file, made));
        const held = this.value(file, node, vars, klass ?? [...this.classes.values()].find((k) => k.file === file)?.name ?? null);
        return held ? this.literal(held.file, held.node, new Map(), held.klass) : null;
      }
      default: return null;
    }
  }

  /** What a constant of a class, or of one that it extends, stands for. */
  constant(klass: string, name: string): { owner: Klass; value: Node } | null {
    for (const owner of this.holders(klass)) for (const statement of owner.node.body) {
      const found = statement.kind === "classconstant" && statement.constants.find((c: Node) => text(c.name) === name);
      if (found) return { owner, value: found.value };
    }
    return null;
  }

  /** The table of a model: what it says itself, or else what Laravel makes of its name. */
  tableOf(klass: string): string {
    const node = this.property(klass, "table"), owner = this.classes.get(klass);
    return (node && owner ? this.literal(owner.file, node, new Map(), klass) : null) ?? plural(snake(klass.split("\\").at(-1)!));
  }

  private folders = new Set<string>();
  private walk(folder: string): void {
    if (!existsSync(folder)) return;
    const real = realpathSync(folder);
    if (this.folders.has(real)) return; // a link that leads back would never end
    this.folders.add(real);
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name), place = local(this.root, path);
      if (SKIP.has(name) || SKIP.has(place)) continue;
      let found;
      try { found = statSync(path); } catch { this.broken.push({ path: place, reason: "it is a link to nowhere, or may not be read" }); continue; }
      if (found.isDirectory()) this.walk(path);
      else if (name.endsWith(".php") && !name.endsWith(".blade.php")) this.open(path, place);
    }
  }

  private seen = new Set<string>();
  private open(path: string, place: string): void {
    if (this.seen.has(place)) return; // a folder can be named twice, for example "app" and "app/Domain"
    this.seen.add(place);
    let source: string, tree: Node;
    try { source = this.read(path); tree = parser.parseCode(source, place); } catch (error) {
      this.broken.push({ path: place, reason: (error as { code?: string }).code ?? (error as Error).message }); // messages of the system have the whole path
      return;
    }
    const file: File = { path: place, namespace: "", uses: new Map(), tree, source };
    this.files.push(file);
    this.scan(file);
  }

  /** The classes and functions of a file. */
  private scan(file: File): void {
    const scan = (nodes: Node[]) => {
      for (const node of nodes) {
        if (node.kind === "namespace") { file.namespace = node.name; scan(node.children); }
        if (node.kind === "function") this.functions.set(`${file.namespace ? `${file.namespace}\\` : ""}${text(node.name)}`.toLowerCase(), { file, node });
        if (node.kind === "if" && node.body?.children) scan(node.body.children); // if (! function_exists(...))
        if (node.kind === "constantstatement" || node.kind === "constant") for (const c of node.constants ?? []) this.constants.set(`${file.namespace ? `${file.namespace}\\` : ""}${text(c.name)}`, { file, node: c.value });
        if (node.kind === "expressionstatement" && node.expression.kind === "call" && text(node.expression.what) === "define" && isString(args(node.expression)[0]) && args(node.expression)[1]) this.constants.set(args(node.expression)[0].value, { file, node: args(node.expression)[1] });
        if (node.kind === "usegroup" && (node.type === null || node.type === "function")) {
          for (const item of node.items) {
            const full = (node.name ? `${node.name}\\` : "") + item.name;
            file.uses.set(text(item.alias) || full.split("\\").at(-1)!, full.replace(/^\\/, ""));
          }
        }
        if (["class", "interface", "trait", "enum"].includes(node.kind)) this.addClass(file, node);
      }
    };
    scan(file.tree.children);
  }

  /** A class without a name, as in "new class { ... }", known by where it stands. */
  unnamed(file: File, node: Node): string {
    const { line, column } = node.loc.start, name = `class@${file.path}:${line}:${column}`;
    if (!this.classes.has(name)) this.classes.set(name, { ...this.asClass(file, node, name), short: "class" });
    return name;
  }

  private addClass(file: File, node: Node): void {
    const short = text(node.name), name = file.namespace ? `${file.namespace}\\${short}` : short;
    this.classes.set(name, this.asClass(file, node, name));
  }

  private asClass(file: File, node: Node, name: string): Klass {
    const list = (items: Node[] | null | undefined) => (items ?? []).map((n) => this.resolve(file, n));
    return ({ name, short: name.split("\\").at(-1)!, file, node, parent: node.kind === "class" && node.extends ? this.resolve(file, node.extends) : null,
      interfaces: list(node.implements), traits: node.body.filter((n: Node) => n.kind === "traituse").flatMap((n: Node) => list(n.traits)) });
  }

  /** The full name of a class as it is written in this file. */
  resolve(file: File, node: Node): string {
    const written = text(node);
    if (written.startsWith("\\")) return this.proxies.get(written.slice(1)) ?? written.slice(1);
    const [first, ...rest] = written.split("\\");
    const used = file.uses.get(first);
    const full = used ? [used, ...rest].join("\\") : file.namespace ? `${file.namespace}\\${written}` : written;
    return this.proxies.get(full) ?? full;
  }

  /** Whatever can give a class its constants: what it extends, and the traits and interfaces of those. */
  holders(name: string): Set<Klass> {
    const result = new Set<Klass>(this.ancestry(name));
    for (const k of result) { // what is added meanwhile is looked at as well
      const wider = k.node.kind === "interface" ? [k.node.extends ?? []].flat().map((n: Node) => this.resolve(k.file, n)) : [];
      for (const t of this.traits(k)) result.add(t);
      for (const n of [...k.interfaces, ...wider]) { const found = this.classes.get(n); if (found) result.add(found); }
    }
    return result;
  }

  /** A class and everything it extends, as far as the project contains it. */
  ancestry(name: string): readonly Klass[] {
    const known = this.lines.get(name);
    if (known) return known;
    const result: Klass[] = [];
    for (let next = this.classes.get(name); next && !result.includes(next); next = next.parent ? this.classes.get(next.parent) : undefined) result.push(next);
    this.lines.set(name, result);
    return result;
  }
  /** Asked for again and again, and the same every time: all classes with a name are known once the constructor is done,
   * and nobody asks for one without a name before unnamed() has added it. */
  private lines = new Map<string, readonly Klass[]>();

  is(name: string, short: string): boolean {
    const line = this.ancestry(name);
    return line.some((k) => k.short === short || k.parent?.split("\\").at(-1) === short);
  }

  /** The traits of a class, also those that its traits use. */
  traits(klass: Klass): readonly Klass[] {
    let known = this.used.get(klass);
    if (!known) {
      const seen = new Set<Klass>(), find = (from: Klass) => {
        for (const name of from.traits) {
          const trait = this.classes.get(name);
          if (trait && !seen.has(trait)) { seen.add(trait); find(trait); }
        }
      };
      find(klass);
      this.used.set(klass, known = [...seen]);
    }
    return known;
  }
  private used = new Map<Klass, readonly Klass[]>();

  private methods = new Map<string, Map<string, { owner: Klass; node: Node } | null>>();
  /** The method that runs, looked up in the class, its traits and its parents. */
  method(name: string, method: string): { owner: Klass; node: Node } | null {
    let known = this.methods.get(name);
    if (!known) this.methods.set(name, known = new Map());
    const before = known.get(method);
    if (before !== undefined) return before;
    const wanted = method.toLowerCase();
    let found: { owner: Klass; node: Node } | null = null;
    search: for (const klass of this.ancestry(name)) {
      // use A { first as second; }
      const other = klass.node.body.filter((n: Node) => n.kind === "traituse").flatMap((n: Node) => n.adaptations ?? []).find((a: Node) => a.kind === "traitalias" && text(a.as).toLowerCase() === wanted);
      for (const owner of [klass, ...this.traits(klass)]) {
        if (owner !== klass && other?.trait && this.resolve(klass.file, other.trait) !== owner.name) continue; // B::go as other
        if (owner !== klass && !other && klass.node.body.some((n: Node) => n.kind === "traituse" && n.adaptations?.some((a: Node) => a.kind === "traitprecedence" && text(a.method).toLowerCase() === wanted && a.instead.some((t: Node) => this.resolve(klass.file, t) === owner.name)))) continue; // A::go insteadof B
        const asked = other && owner !== klass ? text(other.method).toLowerCase() : wanted;
        const node = owner.node.body.find((n: Node) => n.kind === "method" && text(n.name).toLowerCase() === asked);
        if (node?.body) { found = { owner, node }; break search; }
      }
      for (const user of this.traits(klass)) { // the same in a trait that uses another one
        const alias = user.node.body.filter((n: Node) => n.kind === "traituse").flatMap((n: Node) => n.adaptations ?? []).find((a: Node) => a.kind === "traitalias" && text(a.as).toLowerCase() === wanted);
        for (const owner of alias ? this.traits(user) : []) {
          const node = alias.trait && this.resolve(user.file, alias.trait) !== owner.name ? null : owner.node.body.find((n: Node) => n.kind === "method" && text(n.name).toLowerCase() === text(alias.method).toLowerCase());
          if (node?.body) { found = { owner, node }; break search; }
        }
      }
    }
    known.set(method, found);
    return found;
  }

  /** Whether a class says "public $name" itself. */
  declares(name: string, property: string): boolean {
    return this.ancestry(name).flatMap((k) => [k, ...this.traits(k)]).some((klass) => klass.node.body.some((n: Node) => n.kind === "propertystatement" && n.properties.some((p: Node) => text(p.name) === property)));
  }

  /** The value of a property with a default, such as $table or $fillable. */
  property(name: string, property: string): Node | null {
    let known = this.defaults.get(name);
    if (!known) this.defaults.set(name, known = new Map());
    let found = known.get(property);
    if (found === undefined) known.set(property, found = this.findProperty(name, property));
    return found;
  }
  private defaults = new Map<string, Map<string, Node | null>>();
  private findProperty(name: string, property: string): Node | null {
    for (const klass of this.ancestry(name).flatMap((k) => [k, ...this.traits(k)])) {
      for (const statement of klass.node.body) {
        if (statement.kind !== "propertystatement") continue;
        const found = statement.properties.find((p: Node) => text(p.name) === property);
        if (found) return found.value;
      }
    }
    return null;
  }
}

/** A path inside the project, written with "/". */
const local = (root: string, path: string): string => relative(root, path).replaceAll("\\", "/");

/** Every node below this one, itself included. */
export function walk(node: Node, found: Node[] = []): Node[] {
  if (!node || typeof node !== "object") return found;
  if (Array.isArray(node)) { for (const item of node) walk(item, found); return found; }
  if (node.kind) found.push(node);
  for (const key of Object.keys(node)) { const value = node[key]; if (key !== "loc" && value && typeof value === "object") walk(value, found); }
  return found;
}

export const isString = (node: Node): boolean => node?.kind === "string" || node?.kind === "nowdoc";
export const strings = (node: Node): string[] => (node?.kind === "array" ? node.items.map((i: Node) => i?.value) : [node]).filter(isString).map((n: Node) => n.value);
export const args = (call: Node): Node[] => (call.arguments ?? []).map((a: Node) => (a.kind === "namedargument" ? a.value : a));

/** A chain such as Route::get(...)->name(...) as a list of calls, the first one first. */
export function chain(node: Node): { root: Node; calls: { name: string; args: Node[]; node: Node }[] } {
  const calls: { name: string; args: Node[]; node: Node }[] = [];
  let at = node;
  while (at?.kind === "call" && ["propertylookup", "nullsafepropertylookup", "staticlookup"].includes(at.what.kind)) {
    calls.unshift({ name: text(at.what.offset), args: args(at), node: at });
    if (at.what.kind === "staticlookup") return { root: at.what.what, calls };
    at = at.what.what;
  }
  return { root: at, calls };
}

/** The rules by which Laravel names the table of a model, from doctrine/inflector (MIT, Copyright (c) 2006-2015 Doctrine Project, see licenses/). */
const IRREGULAR = new Map("abuse:abuses alga:algae atlas:atlases avalanche:avalanches axis:axes axe:axes beef:beefs blouse:blouses brother:brothers brownie:brownies cache:caches cafe:cafes canvas:canvases cave:caves chateau:chateaux child:children cookie:cookies corpus:corpuses cow:cows criterion:criteria curriculum:curricula curve:curves demo:demos die:dice domino:dominoes echo:echoes emphasis:emphases epoch:epochs foe:foes foot:feet fungus:fungi ganglion:ganglions gas:gases genie:genies genus:genera goose:geese graffito:graffiti grave:graves hippopotamus:hippopotami hoax:hoaxes hoof:hoofs human:humans iris:irises larva:larvae leaf:leaves lens:lenses loaf:loaves man:men medium:media memorandum:memoranda money:monies mongoose:mongooses motto:mottoes move:moves mythos:mythoi neurosis:neuroses niche:niches niveau:niveaux nucleus:nuclei numen:numina nursery:nurseries oasis:oases occiput:occiputs octopus:octopuses opus:opuses ox:oxen passerby:passersby penis:penises person:people plateau:plateaux safe:safes save:saves sex:sexes sieve:sieves soliloquy:soliloquies stadium:stadiums syllabus:syllabi testis:testes thief:thieves tooth:teeth tornado:tornadoes trilby:trilbys turf:turfs valve:valves volcano:volcanoes wave:waves zombie:zombies".split(" ").map((p) => p.split(":") as [string, string]));
const UNCOUNTED = new Set("advice aircraft amoyese art audio baggage bison borghese bream breeches britches buffalo butter cantus carp cattle chassis clippers clothing coal cod coitus compensation congoese contretemps coreopsis corps cotton data debris deer diabetes djinn education eland elk emoji equipment evidence faroese feedback fish flounder flour foochowese food furniture gallows genevese genoese gilbertese gold headquarters herpes hijinks homework hottentotese impatience information innings jackanapes jeans jedi kin kiplingese knowledge kongoese leather love lucchese luggage mackerel maltese management metadata mews money moose mumps music nankingese news nexus niasese nutrition offspring oil patience pekingese piedmontese pincers pistoiese plankton pliers pokemon police polish portuguese proceedings progress rabies rain research rhinoceros rice salmon sand sarawakese scissors series shavese shears sheep siemens silk sms soap spam species staff sugar swine talent toothpaste traffic travel trousers trout tuna us vermontese vinegar weather wenchowese wheat whiting wildebeest wood wool yengeese people trivia media recommended related".split(" "));
const PLURALS: [RegExp, string][] = [
  [/(s)tatus$/i, "$1tatuses"],
  [/(quiz)$/i, "$1zes"],
  [/^(ox)$/i, "$1en"],
  [/([m|l])ouse$/i, "$1ice"],
  [/(matr|vert|ind)(ix|ex)$/i, "$1ices"],
  [/(x|ch|ss|sh)$/i, "$1es"],
  [/([^aeiouy]|qu)y$/i, "$1ies"],
  [/(hive|gulf)$/i, "$1s"],
  [/(?:([^f])fe|([lr])f)$/i, "$1$2ves"],
  [/sis$/i, "ses"],
  [/([ti])um$/i, "$1a"],
  [/(tax)on$/i, "$1a"],
  [/(c)riterion$/i, "$1riteria"],
  [/(p)erson$/i, "$1eople"],
  [/(m)an$/i, "$1en"],
  [/(c)hild$/i, "$1hildren"],
  [/(f)oot$/i, "$1eet"],
  [/(buffal|her|potat|tomat|volcan)o$/i, "$1oes"],
  [/(alumn|bacill|cact|foc|fung|nucle|radi|stimul|syllab|termin|vir)us$/i, "$1i"],
  [/us$/i, "uses"],
  [/(alias)$/i, "$1es"],
  [/(analys|ax|cris|test|thes)is$/i, "$1es"],
  [/s$/i, "s"],
];
export function plural(word: string): string {
  const [, head, last] = /^(.*?)([^_]*)$/.exec(word) ?? ["", "", word], low = last.toLowerCase();
  if (UNCOUNTED.has(low) || /\wmedia$|\wware$/.test(low)) return word;
  if (IRREGULAR.has(low)) return head + IRREGULAR.get(low);
  const [ending, put] = PLURALS.find(([r]) => r.test(last)) ?? [/$/, "s"];
  return head + last.replace(ending, put);
}
export function singular(word: string): string {
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(ses|xes|zes|ches|shes)$/.test(word)) return word.slice(0, -2);
  return word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}
export const snake = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").toLowerCase();
export const studly = (name: string): string => name.split(/[_-]/).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join("");
