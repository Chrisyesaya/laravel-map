// The page: APIs or tables on the left, the flow in the middle, the tables on the right.
const DATA = JSON.parse(document.getElementById("data").textContent);

// Steps are written once and named by their number. Inner steps come before those that hold them.
for (const step of DATA.steps) step.steps = step.steps?.map((n) => DATA.steps[n]);
for (const api of DATA.apis) api.steps = api.steps.map((n) => DATA.steps[n]);

/** Inside VS Code, the lists stand in its side bar and files open in the editor. */
const editor = globalThis.acquireVsCodeApi?.() ?? null;

const h = (tag, props, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};
const many = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
const state = { tab: "apis", api: null, table: null, column: null, search: "", method: "", all: false };

// -- tables for the diagram ----------------------------------------------------------
const byName = new Map(DATA.tables.map((t) => [t.name, t]));
/** What the API itself does. Tables of the login check would otherwise be on every page. */
const own = (api) => api.tables.filter((t) => !t.middleware);
const tables = DATA.tables.map((t) => ({ name: t.name, primary_key: t.columns.some((c) => c.name === "id") ? ["id"] : [],
  columns: t.columns.map((c) => ({ name: c.name, type: c.type, nullable: c.nullable, primary: c.name === "id", unique: false, references: c.references ? [`${c.references.table}.${c.references.column}`] : [] })),
  foreign_keys: t.columns.filter((c) => c.references && byName.get(c.references.table)?.columns.some((d) => d.name === c.references.column))
    .map((c) => ({ columns: [c.name], table: c.references.table, ref_columns: [c.references.column], optional: c.nullable, one_to_one: false })) }));

const LETTER = { read: "R", write: "W", sent: "S" };
const MEANING = { read: "read", write: "changed", sent: "in the answer" };
let hovered = null; // a step of the flow, while the pointer is on it

/** Which marks a column gets: from the step under the pointer, or from the whole API or table. */
function marks(table, column) {
  if (hovered) { const part = parts(hovered).find((p) => p.table === table); return part ? (part.reads.includes(column) ? "R" : "") + (part.writes.includes(column) ? "W" : "") : ""; }
  if (state.tab === "apis") {
    const used = state.api?.tables.find((t) => t.name === table);
    return used ? Object.keys(LETTER).filter((k) => used[k].includes(column)).map((k) => LETTER[k]).join("") : "";
  }
  if (state.table !== table || (state.column && state.column !== column)) return "";
  const uses = DATA.apis.flatMap((a) => a.tables.filter((t) => t.name === table));
  return Object.keys(LETTER).filter((k) => uses.some((u) => u[k].includes(column))).map((k) => LETTER[k]).join("");
}

const parts = (step) => (step.table ? [{ table: step.table, reads: step.reads ?? [], writes: step.writes ?? [] }, ...(step.also ?? [])] : []);

const stage = h("div", { class: "stage" });
let erd = null;
function drawTables() {
  erd?.destroy();
  const used = state.tab === "apis" ? new Set(state.api ? own(state.api).map((t) => t.name) : []) : neighbours(state.table);
  // With only the columns that matter here, many tables still fit on the screen.
  const touched = (t) => { const u = state.api?.tables.find((x) => x.name === t.name); return t.columns.filter((c) => c.primary || [u.read, u.write, u.sent].some((l) => l.includes(c.name))); };
  const shown = state.all ? tables : tables.filter((t) => used.has(t.name)).map((t) => (state.tab === "apis" ? { ...t, columns: touched(t) } : t));
  if (!shown.length) { stage.replaceChildren(h("p", { class: "empty" }, "This API uses no table that is known.")); erd = null; return; }
  const names = new Set(shown.map((t) => t.name));
  erd = createDiagram(shown.map((t) => ({ ...t, foreign_keys: t.foreign_keys.filter((fk) => names.has(fk.table)) })), {
    columns: "all", least: editor && 0.55, perRow: editor ? Math.min(4, Math.max(1, Math.floor(stage.clientWidth / 165))) : 4, marks, touched: (name) => (hovered ? parts(hovered).some((p) => p.table === name) : used.has(name)), selected: null, onselect: (name) => { if (name) openTable(name); } });
  erd.inset.left = 24; erd.inset.right = 24; erd.inset.bottom = 24;
  stage.replaceChildren(erd.element);
  requestAnimationFrame(() => erd?.begin());
}
function neighbours(name) {
  const result = new Set([name]);
  for (const t of tables) for (const fk of t.foreign_keys) { if (t.name === name) result.add(fk.table); if (fk.table === name) result.add(t.name); }
  return result;
}

// -- the flow ------------------------------------------------------------------------
const NAMES = { validate: "Check input", auth: "Permission", read: "Read", create: "Add", update: "Change", delete: "Delete", if: "If", else: "Otherwise", loop: "Repeat", transaction: "Transaction",
  call: "Calls", job: "Job", event: "Event", observer: "Observer", mail: "Message", external: "Other service", stop: "Stop", respond: "Answer", leave: "Leave", unsure: "Not certain", note: "Note" };
const GROUP = { read: "is-read", create: "is-write", update: "is-write", delete: "is-delete", if: "is-if", else: "is-if", loop: "is-loop", transaction: "is-transaction", stop: "is-stop", respond: "is-answer", unsure: "is-unsure", job: "is-later", event: "is-later", observer: "is-later", mail: "is-later", external: "is-later" };

function place(step) {
  const file = step.file.split("/").at(-1);
  if (editor) return h("button", { class: "place", type: "button", title: `Open ${step.file}, line ${step.line}`, onclick: () => editor.postMessage({ file: step.file, line: step.line }) }, `${file}:${step.line}`);
  return h("a", { class: "place", href: DATA.root ? `vscode://file/${encodeURI(`${DATA.root}/${step.file}`)}:${step.line}` : null, title: DATA.root ? `Open ${step.file}, line ${step.line}, in VS Code` : `${step.file}, line ${step.line}` }, `${file}:${step.line}`);
}
function columns(step) {
  const list = (names, kind) => names?.length > 0 && h("span", { class: `cols ${kind}` }, h("b", null, kind === "write" ? "changes" : "uses"), ` ${names.join(", ")}`);
  return parts(step).map((p) => h("div", { class: "touch" }, h("button", { class: "table", type: "button", onclick: () => openTable(p.table) }, p.table), list(p.reads, "read"), list(p.writes, "write")));
}
const sizes = new Map();
const size = (steps) => steps.reduce((n, s) => { if (!sizes.has(s)) sizes.set(s, 1 + size(s.steps ?? [])); return n + sizes.get(s); }, 0);
/** What is folded is drawn when it is opened, since a large API has thousands of steps. */
function folding(title, steps, open) {
  const box = h("details", { open, class: "inside" }, h("summary", null, title)), fill = () => { if (box.open && box.children.length === 1) box.append(flowView(steps)); };
  box.addEventListener("toggle", fill);
  fill();
  return box;
}
function stepView(step) {
  const inner = step.steps?.length > 0, folded = inner && (["call", "job", "event", "observer"].includes(step.kind) && size(step.steps) > 8 || step.kind === "auth");
  const box = h("div", { class: "box" }, h("div", { class: "line" }, h("span", { class: "kind" }, NAMES[step.kind]), h("span", { class: ["if", "loop", "leave"].includes(step.kind) ? "text code" : "text" }, ["respond", "stop"].includes(step.kind) ? step.text.replace(/^(Answer|Stop) /, "") : step.text), place(step)), columns(step),
    step.sql && h("details", { class: "sql" }, h("summary", null, "SQL"), h("pre", null, step.sql)));
  const item = h("li", { class: `step ${GROUP[step.kind] ?? ""}` }, box,
    inner && folding(step.kind === "if" ? "then" : step.kind === "transaction" ? "inside the transaction" : step.kind === "loop" ? "each time" : many(size(step.steps), "step"), step.steps, !folded));
  if (step.table) {
    box.addEventListener("pointerenter", () => { hovered = step; erd?.redraw(); });
    box.addEventListener("pointerleave", () => { hovered = null; erd?.redraw(); });
  }
  return item;
}
const flowView = (steps) => h("ol", { class: "flow" }, steps.map(stepView));

/** A step that adds something to a table whose name is not known, such as an API token. */
const addsUnnamed = (steps) => steps.some((s) => (s.kind === "create" && !s.table) || addsUnnamed(s.steps ?? []));

function apiView(api) {
  const changed = own(api).filter((t) => t.write.length || t.actions.includes("delete"));
  return [
    h("header", null, h("h1", null, method(api.method), " ", h("span", { class: "code" }, api.uri)),
      h("p", { class: "muted" }, api.handler, " · ", place(api), api.middleware.length > 0 && ` · ${api.middleware.join(", ")}`),
      h("p", null, changed.length ? ["Changes ", changed.map((t, i) => [i > 0 && ", ", h("button", { class: "table", type: "button", onclick: () => openTable(t.name) }, t.name)])] : addsUnnamed(api.steps) ? "Adds to a table that the project does not name" : "Changes nothing",
        `, uses ${many(own(api).length, "table")}.`),
      api.unsure > 0 && h("p", { class: "warn" }, `${many(api.unsure, "place")} could not be followed for certain. Look for “Not certain” below.`),
      api.unsureBefore > 0 && h("p", { class: "muted" }, `${many(api.unsureBefore, "place")} in the code before it (middleware, or the constructor) could not be followed for certain.`)),
    api.steps.length ? flowView(api.steps) : h("p", { class: "empty" }, "Nothing was found in this API."),
  ];
}

function tableView(name) {
  const table = byName.get(name), uses = DATA.apis.map((api) => ({ api, use: api.tables.find((t) => t.name === name) })).filter((u) => u.use && !u.use.middleware);
  const checks = DATA.apis.filter((a) => a.tables.some((t) => t.name === name && t.middleware)).length;
  const hit = (use, kind) => (state.column ? use[kind].includes(state.column) : use[kind].length > 0);
  const row = ({ api, use }, kind) => h("li", null, h("button", { class: "api", type: "button", onclick: () => openApi(api) }, method(api.method), h("span", { class: "code" }, api.uri)),
    kind !== "delete" && !state.column && h("span", { class: "muted" }, use[kind].join(", ")));
  const section = (title, list, kind) => h("section", null, h("h2", null, title, h("span", { class: "muted" }, ` ${list.length}`)),
    list.length ? h("ul", { class: "uses" }, list.map((u) => row(u, kind))) : h("p", { class: "muted" }, "No API"));
  return [
    h("header", null, h("h1", { class: "code" }, name), h("p", { class: "muted" }, table?.model ? `Model ${table.model}` : "No model", " · ", table?.place && `${table.place} · `, many(uses.length, "API")),
      checks > 0 && h("p", { class: "muted" }, `Middleware also uses it before ${many(checks, "other API")}.`),
      table?.inferred && h("p", { class: "muted" }, "No migration makes this table, so only the columns that the code names are listed.")),
    h("div", { class: "chips", role: "group", "aria-label": "Column" }, h("button", { type: "button", "aria-pressed": String(!state.column), onclick: () => { state.column = null; draw(); } }, "All columns"),
      table?.columns.map((c) => h("button", { type: "button", class: "code", "aria-pressed": String(state.column === c.name), onclick: () => { state.column = c.name; draw(); } }, c.name))),
    section(state.column ? `Changes ${state.column}` : "Changes it", uses.filter((u) => hit(u.use, "write")), "write"),
    !state.column && section("Deletes from it", uses.filter((u) => u.use.actions.includes("delete")), "delete"),
    section(state.column ? `Reads ${state.column}` : "Reads it", uses.filter((u) => hit(u.use, "read")), "read"),
    section(state.column ? `Sends ${state.column} in its answer` : "Sends it in the answer", uses.filter((u) => hit(u.use, "sent")), "sent"),
  ];
}

// -- around it -------------------------------------------------------------------------
const method = (name) => h("span", { class: `method ${name.toLowerCase()}` }, name);
const list = h("div", { class: "list" }), main = h("main", { tabindex: "-1" });
const search = h("input", { type: "search", placeholder: "Search", "aria-label": "Search", oninput: (e) => { state.search = e.target.value.toLowerCase(); drawList(); } });
const tabs = h("div", { class: "tabs", role: "tablist" });

const count = (table) => DATA.apis.filter((a) => own(a).some((u) => u.name === table.name)).length;
function drawList() {
  tabs.replaceChildren(...[["apis", `APIs ${DATA.apis.length}`], ["tables", `Tables ${DATA.tables.length}`]].map(([key, label]) =>
    h("button", { type: "button", role: "tab", "aria-selected": String(state.tab === key), onclick: () => { if (key === "apis") openApi(state.api ?? DATA.apis[0]); else openTable(state.table ?? DATA.tables[0]?.name); } }, label)));
  const words = state.search;
  list.replaceChildren(...(state.tab === "apis"
    ? DATA.apis.filter((a) => `${a.id} ${a.handler} ${a.tables.map((t) => t.name).join(" ")}`.toLowerCase().includes(words)).map((a) =>
      h("button", { class: "item", type: "button", "aria-current": a === state.api ? "true" : null, onclick: () => openApi(a) }, method(a.method), h("span", { class: "code" }, a.uri), a.unsure > 0 && h("span", { class: "dot", title: "Partly uncertain" })))
    : [...DATA.tables].sort((x, y) => count(y) - count(x) || x.name.localeCompare(y.name)).filter((t) => `${t.name} ${t.columns.map((c) => c.name).join(" ")}`.toLowerCase().includes(words)).map((t) =>
      h("button", { class: "item", type: "button", "aria-current": t.name === state.table ? "true" : null, onclick: () => openTable(t.name) }, h("span", { class: "code" }, t.name),
        h("span", { class: "muted" }, many(count(t), "API"))))));
}
function draw() {
  hovered = null;
  drawList();
  main.replaceChildren(...[editor && trail.length > 1 && h("button", { class: "back", type: "button", onclick: back }, "← Back"), state.tab === "apis" ? (state.api ? apiView(state.api) : h("p", { class: "empty" }, "No API was found.")) : tableView(state.table)].flat().filter(Boolean));
  drawTables();
}
const top = () => { main.scrollTop = 0; };
/** Where the reader has been, for the way back. */
const trail = [];
function visit(place) {
  if (!editor) { history.replaceState(null, "", place.api ? `#${encodeURIComponent(place.api)}` : `#table:${encodeURIComponent(place.table)}`); return; }
  if (JSON.stringify(trail.at(-1)) !== JSON.stringify(place)) trail.push(place);
  editor.postMessage({ show: place });
}
const go = (place) => { if (place?.table) openTable(place.table); else openApi(DATA.apis.find((a) => a.id === place?.api)); };
function back() { trail.pop(); go(trail.at(-1)); }
function openApi(api) { if (!api) return; Object.assign(state, { tab: "apis", api }); visit({ api: api.id }); draw(); top(); }
function openTable(name) { if (!byName.has(name)) return; if (state.table !== name) state.column = null; Object.assign(state, { tab: "tables", table: name }); visit({ table: name }); draw(); top(); }

const everything = h("label", { class: "check" }, h("input", { type: "checkbox", onchange: (e) => { state.all = e.target.checked; drawTables(); } }), "Show all tables");
document.body.append(...[
  !editor && h("aside", null, h("div", { class: "brand" }, h("strong", null, DATA.project), h("small", null, "Laravel Map")), tabs, search, list,
    DATA.problems.length > 0 && h("details", { class: "problems" }, h("summary", null, many(DATA.problems.length, "file or line"), " could not be read"), h("ul", null, DATA.problems.map((p) => h("li", null, p.text, " ", h("span", { class: "muted" }, `${p.file}:${p.line}`))))),
    DATA.guards.length > 0 && h("details", { class: "problems" }, h("summary", null, many(DATA.guards.length, "place"), DATA.guards.length === 1 ? " that runs before APIs is not certain" : " that run before APIs are not certain"), h("p", { class: "muted" }, "Middleware and constructors of controllers run before many APIs, so they are listed here once."),
      h("ul", null, DATA.guards.map((g) => h("li", null, g.text, " ", h("span", { class: "muted" }, `${g.file}:${g.line}, before ${many(g.apis, "API")}`))))),
    DATA.unreached.length > 0 && h("details", { class: "problems" }, h("summary", null, many(DATA.unreached.length, "method"), DATA.unreached.length === 1 ? " uses" : " use", " tables outside the APIs"), h("p", { class: "muted" }, "No API was found that leads here: a command, scheduled work, code that nothing calls, or a call that could not be followed."),
      h("ul", null, DATA.unreached.map((u) => h("li", null, u.name, " ", h("span", { class: "muted" }, `${u.file}:${u.line}`)))))),
  main,
  h("section", { class: "diagram", "aria-label": "Tables" }, h("div", { class: "bar" }, h("ul", { class: "legend" }, Object.entries(LETTER).map(([key, letter]) => h("li", null, h("i", { class: `mark ${key}` }, letter), MEANING[key]))), everything,
    h("button", { type: "button", onclick: () => erd?.fit() }, "Fit")), stage)].filter(Boolean));

if (editor) {
  document.body.classList.add("editor");
  addEventListener("message", (e) => go(e.data));
  // The page is made anew after each reading of the project. Stay where the reader was.
  let before = editor.getState();
  main.addEventListener("scroll", () => editor.setState({ place: trail.at(-1), scroll: main.scrollTop }));
  go(DATA.open ?? { api: DATA.apis[0]?.id });
  if (!trail.length) go({ api: DATA.apis[0]?.id }); // the place is gone from the project
  if (before && JSON.stringify(before.place) === JSON.stringify(trail.at(-1))) main.scrollTop = before.scroll;
}

const wanted = decodeURIComponent(location.hash.slice(1));
if (editor) { if (!trail.length) draw(); }
else if (wanted.startsWith("table:") && byName.has(wanted.slice(6))) openTable(wanted.slice(6));
else { state.api = DATA.apis.find((a) => a.id === wanted) ?? DATA.apis[0] ?? null; draw(); }
