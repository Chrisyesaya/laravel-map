// Everything about a project in one plain structure, for the page and for other tools.
import { Project } from "./project.ts";
import { readModels, readRoutes, readSchema } from "./schema.ts";
import type { Problem, Reference } from "./schema.ts";
import { Tracer } from "./flow.ts";
import type { Step } from "./flow.ts";

export interface Api { id: string; method: string; uri: string; handler: string; file: string; line: number; /** The method that answers. */ target: { file: string; line: number } | null; middleware: string[]; steps: Step[];
  tables: { name: string; read: string[]; write: string[]; sent: string[]; actions: string[]; middleware: boolean }[]; unsure: number }
export interface Result { project: string; apis: Api[]; problems: Problem[];
  tables: { name: string; model: string | null; inferred: boolean; place: string; columns: { name: string; type: string; nullable: boolean; references: Reference | null }[] }[] }

export function analyze(root: string, name: string): Result {
  const project = new Project(root), schema = readSchema(project), models = readModels(project), routes = readRoutes(project);
  const tracer = new Tracer(project, schema.tables, models);
  const count = (steps: Step[]): number => steps.reduce((n, s) => n + (s.kind === "unsure" ? 1 : 0) + count(s.steps ?? []), 0);
  const owner = new Map([...models.values()].map((m) => [m.table, m.klass.short]));
  return {
    project: name,
    apis: routes.routes.map((route) => {
      const { handler } = route;
      let flow;
      try { flow = tracer.trace(route); } catch (error) { // one strange API must not hide the others
        flow = { tables: new Map(), middleware: new Map(), steps: [{ kind: "unsure" as const, text: `This API could not be followed: ${(error as Error).message}`, file: route.file.path, line: route.line }] };
      }
      const method = handler.kind === "method" ? project.method(handler.klass, handler.method) : null;
      return { target: method ? { file: method.owner.file.path, line: method.node.loc.start.line } : null, id: `${route.method} ${route.uri}`, method: route.method, uri: route.uri, middleware: route.middleware, file: route.file.path, line: route.line,
        handler: handler.kind === "method" ? `${handler.klass.split("\\").at(-1)}@${handler.method}` : handler.kind === "closure" ? "closure" : handler.text,
        steps: flow.steps, unsure: count(flow.steps),
        tables: [...[...flow.tables].map((t) => [...t, false] as const), ...[...flow.middleware].map((t) => [...t, true] as const)].map(([table, u, middleware]) => ({ name: table, middleware, read: [...u.read].sort(), write: [...u.write].sort(), sent: [...u.sent].sort(), actions: [...u.actions] })) };
    }),
    tables: [...schema.tables.values()].map((t) => ({ name: t.name, model: owner.get(t.name) ?? null, inferred: Boolean(t.inferred), place: t.place ?? "", columns: [...t.columns.values()] })),
    problems: [...schema.problems, ...routes.problems, ...project.broken.map((b) => ({ text: `Could not be read: ${b.reason}`, file: b.path, line: 0 }))],
  };
}
