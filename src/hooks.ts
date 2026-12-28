// What runs when a row is saved or deleted: observers, and functions given to created(), saving() and the others.
import { args, isString, text, walk } from "./project.ts";
import type { File, Klass, Node, Project } from "./project.ts";
import type { Model } from "./schema.ts";

const HOOKS = new Set(["retrieved", "creating", "created", "updating", "updated", "saving", "saved", "deleting", "trashed", "deleted", "restoring", "restored", "forceDeleting", "forceDeleted", "replicating"]);
const OWN = ["staticreference", "selfreference"];
type Vars = Map<string, Node>;

/** A condition that a class adds to every query of a model. */
export function scopeClass(project: Project, model: Model, name: string): void {
  const found = project.method(name, "apply");
  if (found) model.scopes.push({ file: found.owner.file, klass: found.owner, node: found.node });
}

/** Every way through the foreach loops around each call: foreach ([A::class, B::class] as $model) $model::observe(...) */
export function rounds(project: Project, file: File, klass: string | null, body: Node): Map<Node, Vars[]> {
  const result = new Map<Node, Vars[]>();
  for (const node of walk(body)) {
    if (node.kind !== "foreach") continue;
    const { source } = node, ways: Vars[] = [];
    for (const outer of result.get(node) ?? [new Map() as Vars]) { // one inside another can go through what that one gives
      const mine = klass && (source.kind === "propertylookup" ? source.what.name === "this" : source.kind === "staticlookup" && source.offset.kind === "variable" && OWN.includes(source.what.kind));
      const held = project.value(file, (mine && project.property(klass!, text(source.offset))) || source, outer, klass), place = held?.file ?? file;
      const named = (n: Node): Node => { const name = project.literal(place, n, new Map(), held?.klass ?? klass); return name === null ? n : { ...n, kind: "string", value: name }; }; // the list can stand in another file
      for (const i of held?.node.kind === "array" ? held.node.items.filter(Boolean) : []) {
        const vars = new Map(outer);
        if (node.value?.kind === "variable") vars.set(node.value.name, named(i.value));
        if (node.key?.kind === "variable" && i.key) vars.set(node.key.name, named(i.key));
        ways.push(vars);
      }
    }
    for (const inside of walk(node.body)) if (inside.kind === "call" || inside.kind === "foreach") result.set(inside, ways);
  }
  return result;
}

/** Adds what this code hangs on models. "own" is the model of static:: and self::, and without it only calls that name a model count. */
export function hang(project: Project, models: Map<string, Model>, file: File, klass: Klass | null, own: Model | null, body: Node, open: Node[] = []): void {
  if (open.includes(body)) return;
  const self = own?.klass.name ?? klass?.name ?? null, loops = rounds(project, file, self, body);

  const made = (name: string): Node | undefined => walk(body).findLast((x) => x.kind === "assign" && x.left.kind === "variable" && x.left.name === name)?.right;
  /** The code behind created($this), as a function or as the method of a class. */
  const code = (n: Node, vars: Vars): Pick<Model["hooks"][number], "file" | "klass" | "node" | "on" | "outer"> | null => {
    const method = (name: string | null, called: string) => { const found = name ? project.method(name, called) : null; return found && { file: found.owner.file, klass: found.owner, node: found.node, on: name! }; };
    if (n?.kind === "closure" || n?.kind === "arrowfunc") {
      const used = new Set<string>(walk(n.kind === "closure" ? n.uses : n.body).filter((x) => x.kind === "variable").map((x) => x.name)), outer: [string, Node][] = [];
      for (const name of used) { const value = vars.get(name) ?? made(name); if (value && name !== "this") outer.push([name, value]); }
      return { file, klass, node: n, outer };
    }
    if (n?.kind === "variable" && made(n.name) && made(n.name) !== n) return code(made(n.name)!, vars);
    const whose = (x: Node): string | null => (OWN.includes(x?.kind) || (x?.kind === "variable" && x.name === "this") ? self : x?.kind === "new" && x.what.kind === "name" ? project.resolve(file, x.what) : project.literal(file, x, vars, self));
    if (n?.kind === "array" && n.items.length === 2) return method(whose(n.items[0].value), project.literal(file, n.items[1].value, vars, self) ?? "");
    if (n?.kind === "call" && n.arguments[0]?.kind === "variadicplaceholder" && ["staticlookup", "propertylookup"].includes(n.what.kind)) { // static::note(...)
      const { what } = n.what;
      return method(what.kind === "name" ? project.resolve(file, what) : whose(what), text(n.what.offset));
    }
    if (n?.kind === "call" && args(n)[0] && /(^|\\)(queueable|fromCallable)$/.test(text(n.what.kind === "staticlookup" ? n.what.offset : n.what))) return code(args(n)[0], vars);
    const [name, called] = (project.literal(file, n, vars, self) ?? "").split("@");
    return name ? method(name, called ?? "handle") ?? method(name, "__invoke") : null;
  };

  for (const call of walk(body)) {
    if (call.kind !== "call" || call.what.kind !== "staticlookup") continue;
    const on = call.what.what, inside = OWN.includes(on.kind);
    if (inside ? !own : on.kind !== "name" && on.kind !== "variable") continue;
    for (const vars of loops.get(call) ?? [new Map() as Vars]) {
      let name = call.what.offset.kind === "variable" ? project.literal(file, call.what.offset, vars, self) ?? "" : text(call.what.offset), given = args(call);
      if (name === "registerModelEvent") { name = project.literal(file, given[0], vars, self) ?? ""; given = given.slice(1); }
      if (name !== "observe" && name !== "addGlobalScope" && !HOOKS.has(name)) {
        const helper = inside && own ? project.method(own.klass.name, name) : null; // static::hooks()
        if (helper?.node.isStatic && helper.node.body && !/^boot/.test(name)) hang(project, models, helper.owner.file, helper.owner, own, helper.node.body, [...open, body]);
        continue;
      }
      const model = inside ? own : models.get((on.kind === "name" ? project.resolve(file, on) : project.literal(file, on, vars, self)) ?? "");
      if (!model || !given[0]) continue;
      if (name === "addGlobalScope") { // in the model itself this is read with its other scopes
        const last = given.at(-1);
        if (!inside && (last?.kind === "closure" || last?.kind === "arrowfunc")) model.scopes.push({ file, klass: klass!, node: last });
        else if (!inside && last?.kind === "new" && last.what.kind === "name") scopeClass(project, model, project.resolve(file, last.what));
        continue;
      }
      if (name === "observe") {
        for (const one of given.flatMap((a) => (a.kind === "array" ? a.items.map((i: Node) => i?.value) : [a]))) {
          const made = one?.kind === "call" && ["app", "resolve", "make"].includes(text(one.what.kind === "name" ? one.what : one.what.offset)) ? args(one)[0] : one;
          const observer = made?.kind === "new" && made.what.kind === "name" ? project.resolve(file, made.what) : project.literal(file, made, vars, self);
          model.observers.push(observer ?? "");
        }
      } else if (!project.method(model.klass.name, name)) model.hooks.push({ event: name, file, klass, node: null, line: call.loc.start.line, ...code(given[0], vars) });
    }
  }
}

/** protected $observers = [Post::class => [PostObserver::class]] in a service provider, and calls that name a model. */
export function hangAll(project: Project, models: Map<string, Model>): void {
  const some = new RegExp(`::\\s*(observe|registerModelEvent|addGlobalScope|\\$\\w+|${[...HOOKS].join("|")})\\s*\\(`);
  for (const file of project.files) {
    if (file.described) continue;
    const own = [...project.classes.values()].filter((k) => k.file === file), klass = own[0] ?? null;
    if (some.test(file.source)) {
      for (const k of own) for (const n of k.node.body) if (n.kind === "method" && n.body) hang(project, models, file, k, null, n.body);
      if (!own.length) hang(project, models, file, null, null, file.tree);
    }
    const list = /\$observers\b/.test(file.source) && klass && project.ancestry(klass.name).some((k) => /ServiceProvider$/.test(k.parent ?? "")) ? project.property(klass.name, "observers") : null;
    for (const item of list?.kind === "array" ? list.items : []) {
      const model = models.get((item?.key && project.literal(file, item.key, new Map(), klass!.name)) ?? "");
      for (const one of item?.value?.kind === "array" ? item.value.items.map((i: Node) => i?.value) : [item?.value]) if (model && one) model.observers.push(isString(one) ? one.value : project.literal(file, one, new Map(), klass!.name) ?? "");
    }
  }
}
