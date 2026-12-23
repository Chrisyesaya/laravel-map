// Reads the PHP files of a Laravel project. Nothing in them is executed.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import phpParser from "php-parser";

/** A node of the PHP syntax tree. The parser has no useful types, so its fields stay open. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Node = any;

export interface File { path: string; namespace: string; uses: Map<string, string>; tree: Node; source: string }
export interface Klass { name: string; short: string; file: File; node: Node; parent: string | null; interfaces: string[]; traits: string[] }

const parser = new phpParser.Engine({
  parser: { extractDoc: false, php8: true, version: "8.4", suppressErrors: false },
  ast: { withPositions: true, withSource: true },
} as object);

const SKIP = new Set(["vendor", "node_modules", "storage", ".git", "public", "bootstrap/cache"]);

export function text(name: Node): string {
  return typeof name === "string" ? name : name?.name ?? "";
}

export class Project {
  root: string;
  files: File[] = [];
  classes = new Map<string, Klass>();
  /** Files that could not be read, with the reason. They are reported, not ignored. */
  broken: { path: string; reason: string }[] = [];

  constructor(root: string) {
    this.root = root;
    if (!existsSync(join(root, "routes")) || !existsSync(join(root, "composer.json"))) {
      throw new Error(`${root} is not a Laravel project: it needs composer.json and a routes folder.`);
    }
    for (const folder of ["app", "routes", "database/migrations", "bootstrap", "src", "Modules", "modules"]) this.walk(join(root, folder));
  }

  private walk(folder: string): void {
    if (!existsSync(folder)) return;
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name), local = relative(this.root, path).replaceAll("\\", "/");
      if (SKIP.has(name) || SKIP.has(local)) continue;
      if (statSync(path).isDirectory()) this.walk(path);
      else if (name.endsWith(".php") && !name.endsWith(".blade.php")) this.read(path, local);
    }
  }

  private read(path: string, local: string): void {
    const source = readFileSync(path, "utf8");
    let tree: Node;
    try { tree = parser.parseCode(source, local); } catch (error) {
      this.broken.push({ path: local, reason: (error as Error).message });
      return;
    }
    const file: File = { path: local, namespace: "", uses: new Map(), tree, source };
    this.files.push(file);
    const scan = (nodes: Node[]) => {
      for (const node of nodes) {
        if (node.kind === "namespace") { file.namespace = node.name; scan(node.children); }
        if (node.kind === "usegroup" && node.type === null) {
          for (const item of node.items) {
            const full = (node.name ? `${node.name}\\` : "") + item.name;
            file.uses.set(text(item.alias) || full.split("\\").at(-1)!, full.replace(/^\\/, ""));
          }
        }
        if (["class", "interface", "trait", "enum"].includes(node.kind)) this.addClass(file, node);
      }
    };
    scan(tree.children);
  }

  private addClass(file: File, node: Node): void {
    const short = text(node.name), name = file.namespace ? `${file.namespace}\\${short}` : short;
    const list = (items: Node[] | null | undefined) => (items ?? []).map((n) => this.resolve(file, n));
    this.classes.set(name, { name, short, file, node, parent: node.kind === "class" && node.extends ? this.resolve(file, node.extends) : null,
      interfaces: list(node.implements), traits: node.body.filter((n: Node) => n.kind === "traituse").flatMap((n: Node) => list(n.traits)) });
  }

  /** The full name of a class as it is written in this file. */
  resolve(file: File, node: Node): string {
    const written = text(node);
    if (written.startsWith("\\")) return written.slice(1);
    const [first, ...rest] = written.split("\\");
    const used = file.uses.get(first);
    if (used) return [used, ...rest].join("\\");
    return file.namespace ? `${file.namespace}\\${written}` : written;
  }

  /** A class and everything it extends, as far as the project contains it. */
  ancestry(name: string): Klass[] {
    const result: Klass[] = [];
    for (let next = this.classes.get(name); next && !result.includes(next); next = next.parent ? this.classes.get(next.parent) : undefined) result.push(next);
    return result;
  }

  is(name: string, short: string): boolean {
    const line = this.ancestry(name);
    return line.some((k) => k.short === short || k.parent?.split("\\").at(-1) === short);
  }

  /** The method that runs, looked up in the class, its traits and its parents. */
  method(name: string, method: string): { owner: Klass; node: Node } | null {
    const wanted = method.toLowerCase();
    for (const klass of this.ancestry(name)) {
      for (const owner of [klass, ...klass.traits.map((t) => this.classes.get(t)).filter((t) => t !== undefined)]) {
        const node = owner.node.body.find((n: Node) => n.kind === "method" && text(n.name).toLowerCase() === wanted);
        if (node?.body) return { owner, node };
      }
    }
    return null;
  }

  /** The value of a property with a default, such as $table or $fillable. */
  property(name: string, property: string): Node | null {
    for (const klass of this.ancestry(name)) {
      for (const statement of klass.node.body) {
        if (statement.kind !== "propertystatement") continue;
        const found = statement.properties.find((p: Node) => text(p.name) === property);
        if (found) return found.value;
      }
    }
    return null;
  }
}

/** Every node below this one, itself included. */
export function* walk(node: Node): Generator<Node> {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) { for (const item of node) yield* walk(item); return; }
  if (node.kind) yield node;
  for (const [key, value] of Object.entries(node)) if (key !== "loc" && value && typeof value === "object") yield* walk(value);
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

const IRREGULAR: Record<string, string> = { person: "people", child: "children", man: "men", woman: "women", mouse: "mice", datum: "data", index: "indices", matrix: "matrices" };
const UNCOUNTED = new Set(["equipment", "information", "news", "series", "species", "feedback", "metadata", "sheep", "fish", "police"]);
export function plural(word: string): string {
  const [, head, last] = /^(.*?)([^_]+)$/.exec(word) ?? ["", "", word];
  if (UNCOUNTED.has(last)) return word;
  if (IRREGULAR[last]) return head + IRREGULAR[last];
  if (/[^aeiou]y$/.test(last)) return `${head}${last.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/.test(last)) return `${head}${last}es`;
  return `${head}${last}s`;
}
export function singular(word: string): string {
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(ses|xes|zes|ches|shes)$/.test(word)) return word.slice(0, -2);
  return word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}
export const snake = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").toLowerCase();
export const studly = (name: string): string => name.split(/[_-]/).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join("");
