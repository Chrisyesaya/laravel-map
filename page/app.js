// The page: APIs or tables on the left, the flow in the middle, the tables on the right.
const DATA = JSON.parse(document.getElementById("data").textContent);

// Steps are written once and named by their number. Inner steps come before those that hold them.
for (const step of DATA.steps) { step.steps = step.steps?.map((n) => DATA.steps[n]); step.built = step.built?.map((n) => DATA.parts[n]); }
for (const api of DATA.apis) api.steps = api.steps.map((n) => DATA.steps[n]);

// A saved page remembers the language that was picked in it. The storage of a browser can be closed.
const KEEP = "laravel-map-language";
let picked = null;
if (!globalThis.acquireVsCodeApi) try { picked = localStorage.getItem(KEEP); } catch { /* it begins in the language it was made with */ }
speak(picked ?? DATA.language);
document.documentElement.lang = spoken();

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
/** An address or a name of a class that may only break where a reader would pause. */
const breaking = (text) => text.split(/(?<=[/\\@]|::)/).flatMap((part, i) => (i ? [h("wbr"), part] : [part]));
const short = (name) => name.split("\\").at(-1);
const state = { tab: "apis", api: null, table: null, column: null, search: "", method: "", all: false, /** The diagram of all tables starts with keys alone when there are many. */ columns: DATA.tables.length <= 20 };

// -- tables for the diagram ----------------------------------------------------------
const byName = new Map(DATA.tables.map((t) => [t.name, t]));
/** What the API itself does. Tables of the login check would otherwise be on every page. */
const own = (api) => api.tables.filter((t) => !t.middleware);
const tables = DATA.tables.map((t) => ({ name: t.name, primary_key: t.columns.some((c) => c.name === "id") ? ["id"] : [],
  columns: t.columns.map((c) => ({ name: c.name, type: c.type, nullable: c.nullable, primary: c.name === "id", unique: false, references: c.references ? [`${c.references.table}.${c.references.column}`] : [] })),
  foreign_keys: t.columns.filter((c) => c.references && byName.get(c.references.table)?.columns.some((d) => d.name === c.references.column))
    .map((c) => ({ columns: [c.name], table: c.references.table, ref_columns: [c.references.column], optional: c.nullable, one_to_one: false, joined: t.inferred })) })); // a table without a migration has no foreign keys: what is known there comes from joins

let everyJoin = null;
const allJoins = () => (everyJoin ??= joinsOf(DATA.steps, tables));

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
  if (state.tab === "diagram" || state.table !== table || (state.column && state.column !== column)) return "";
  const uses = DATA.apis.flatMap((a) => a.tables.filter((t) => t.name === table));
  return Object.keys(LETTER).filter((k) => uses.some((u) => u[k].includes(column))).map((k) => LETTER[k]).join("");
}

const parts = (step) => (step.table ? [{ table: step.table, reads: step.reads ?? [], writes: step.writes ?? [] }, ...(step.also ?? [])] : []);

const stage = h("div", { class: "stage" });
let erd = null;
/** What the two kinds of lines mean. Only those that are there are named. */
const lines = h("ul", { class: "lines" }, [["", "foreign key in the migrations"], ["joined", "join in a query, without a foreign key"]].map(([kind, says]) => h("li", null, h("i", { class: `sample ${kind}`, "aria-hidden": "true" }), say(says))));
function drawTables() {
  erd?.destroy();
  const used = state.tab === "apis" ? new Set(state.api ? own(state.api).map((t) => t.name) : []) : state.tab === "diagram" ? new Set() : neighbours(state.table);
  // With only the columns that matter here, many tables still fit on the screen.
  const touched = (t) => { const u = state.api?.tables.find((x) => x.name === t.name); return t.columns.filter((c) => c.primary || [u.read, u.write, u.sent].some((l) => l.includes(c.name))); };
  const shown = state.all || state.tab === "diagram" ? tables : tables.filter((t) => used.has(t.name)).map((t) => (state.tab === "apis" ? { ...t, columns: touched(t) } : t));
  if (!shown.length) { stage.replaceChildren(h("p", { class: "empty" }, say(state.tab === "diagram" ? "No table was found in this project." : "This API uses no table that is known."))); erd = null; return; }
  const names = new Set(shown.map((t) => t.name));
  const joins = state.tab === "apis" && !state.all ? joinsOf(state.api.steps, tables) : allJoins();
  const lined = shown.map((t) => ({ ...t, foreign_keys: [...t.foreign_keys, ...joins.filter((j) => j.from === t.name).map((j) => j.fk)].filter((fk) => names.has(fk.table)) }));
  const [keys, joined] = [false, true].map((kind) => lined.some((t) => t.foreign_keys.some((fk) => Boolean(fk.joined) === kind)));
  lines.children[0].hidden = !keys || (state.tab !== "diagram" && !joined); // with one kind only there is nothing to tell apart
  lines.children[1].hidden = !joined;
  erd = createDiagram(lined, {
    columns: state.tab === "diagram" && !state.columns ? "keys" : "all", least: editor && state.tab !== "diagram" && 0.5, perRow: state.tab === "diagram" ? Math.max(4, Math.min(12, Math.round(Math.sqrt(tables.length * stage.clientWidth / Math.max(1, stage.clientHeight))))) : editor ? Math.min(4, Math.max(1, Math.floor(stage.clientWidth / 165))) : 4, marks, touched: (name) => (hovered ? parts(hovered).some((p) => p.table === name) : used.has(name)), selected: null, onselect: (name) => { if (name) { openTable(name); widen(false); } } });
  erd.inset.left = 24; erd.inset.right = 24; erd.inset.bottom = 24;
  stage.replaceChildren(erd.element);
  requestAnimationFrame(() => erd?.begin());
}
function neighbours(name) {
  const result = new Set([name]);
  for (const t of tables) for (const fk of t.foreign_keys) { if (t.name === name) result.add(fk.table); if (fk.table === name) result.add(t.name); }
  for (const j of allJoins()) { if (j.from === name) result.add(j.fk.table); if (j.fk.table === name) result.add(j.from); }
  return result;
}

// -- the flow ------------------------------------------------------------------------
const NAMES = { validate: "Check input", auth: "Permission", read: "Read", create: "Add", update: "Change", delete: "Delete", if: "If", else: "Otherwise", loop: "Repeat", transaction: "Transaction",
  call: "Calls", job: "Job", event: "Event", observer: "Observer", mail: "Message", external: "Other service", stop: "Stop", respond: "Answer", leave: "Leave", unsure: "Not certain", note: "Note" };
const GROUP = { read: "is-read", create: "is-write", update: "is-write", delete: "is-delete", if: "is-if", else: "is-if", loop: "is-loop", transaction: "is-transaction", stop: "is-stop", respond: "is-answer", unsure: "is-unsure", job: "is-later", event: "is-later", observer: "is-later", mail: "is-later", external: "is-later" };

function place(step, near = false) {
  const file = near ? "" : step.file.split("/").at(-1); // ":22" next to a step of the same file
  if (editor) return h("button", { class: "place", type: "button", title: say(`Open ${step.file}, line ${step.line}`), onclick: () => editor.postMessage({ file: step.file, line: step.line }) }, `${file}:${step.line}`);
  return h("a", { class: "place", href: DATA.root ? `vscode://file/${encodeURI(`${DATA.root}/${step.file}`)}:${step.line}` : null, title: DATA.root ? say(`Open ${step.file}, line ${step.line}, in VS Code`) : `${step.file}${say(`, line ${step.line}`)}` }, `${file}:${step.line}`);
}
function columns(step) {
  const list = (names, kind) => names?.length > 0 && h("span", { class: `cols ${kind}` }, h("b", null, say(kind === "write" ? "changes" : "reads")), ` ${names.join(", ")}`);
  return parts(step).map((p) => h("div", { class: "touch" }, h("button", { class: "table", type: "button", onclick: () => openTable(p.table) }, p.table), list(p.reads, "read"), list(p.writes, "write")));
}
const sizes = new Map();
const size = (steps) => steps.reduce((n, s) => { if (!sizes.has(s)) sizes.set(s, 1 + size(s.steps ?? [])); return n + sizes.get(s); }, 0);
/** What is folded is drawn when it is opened, since a large API has thousands of steps. */
function folding(title, steps, open) {
  const box = h("details", { open, class: "inside" }, h("summary", null, title)), fill = () => { if (box.open && box.children.length === 1) box.append(flowView(steps)); };
  box.addEventListener("toggle", fill);
  box.unfold = () => { box.open = true; fill(); }; // "toggle" comes later, and this is needed at once
  fill();
  return box;
}
/** A query that was put together in several places: its parts in the order of the code, each with what it depends on. */
/** The name of a file is written once, for the lines that follow each other in it. */
const builtView = (step) => h("div", { class: "built" }, step.built.map((p, i, all) => h("div", { class: p.when ? "part sometimes" : "part" },
  p.when && h("p", { class: "when" }, breaking(p.when.map(say).join(", "))), h("div", { class: "line" }, h("pre", { class: "query" }, php(p.code)), (p.line !== step.line || p.file !== step.file) && place(p, p.file === (all[i - 1] ?? step).file)))));
/** PHP that may break before an arrow, and never inside one. */
const php = (code) => code.split("->").flatMap((part, i) => (i ? [h("wbr"), h("span", { class: "arrow" }, "->"), part] : [part]));
function stepView(step, i, all) {
  const inner = step.steps?.length > 0, folded = inner && (["call", "job", "event", "observer"].includes(step.kind) && size(step.steps) > 8 || step.kind === "auth");
  // with('items.product') is one query in the code and three steps here: it is written once
  const last = all[i - 1], code = step.code && !(last?.code === step.code && last.line === step.line) ? step.code : null;
  const box = h("div", { class: "box" }, h("span", { class: "kind" }, say(NAMES[step.kind])), h("div", { class: "what" }, h("div", { class: "line" }, h("span", { class: ["if", "loop", "leave"].includes(step.kind) ? "text code" : "text" }, breaking(["respond", "stop"].includes(step.kind) ? say(step.text).replace(/^(Answer|Stop|Jawab|Berhenti) /, "") : ["if", "validate", "external", "event"].includes(step.kind) || (step.kind === "auth" && !step.text.startsWith("May ")) ? step.text : say(step.text))), place(step)), code && (step.built ? builtView(step) : h("pre", { class: "query" }, php(code))), step.sql && h("details", { class: "sql", open: step.sql.length < 400 }, h("summary", null, "SQL"), h("pre", { class: "query" }, step.sqlParts ? step.sqlParts.map((p) => (p.sometimes ? h("mark", null, p.text) : p.text)) : step.sql), step.sqlParts && h("p", { class: "when" }, say("The marked part is only there in some cases."))), columns(step)));
  const item = h("li", { class: `step ${GROUP[step.kind] ?? ""}` }, box,
    inner && folding(step.kind === "if" ? say("then") : step.kind === "transaction" ? say("inside the transaction") : step.kind === "loop" ? say("each time") : many(size(step.steps), "step"), step.steps, !folded));
  if (step.table) {
    box.addEventListener("pointerenter", () => { hovered = step; erd?.redraw(); });
    box.addEventListener("pointerleave", () => { hovered = null; erd?.redraw(); });
  }
  return item;
}
const flowView = (steps) => h("ol", { class: "flow" }, steps.map(stepView));

/** The way to each place that is not certain, as numbers of steps, each place once however often the code comes by. */
function doubts(steps, way = [], found = new Map(), seen = new Set()) {
  steps.forEach((s, i) => {
    if (seen.has(s)) return;
    seen.add(s);
    const key = `${s.file}:${s.line} ${s.text}`;
    if (s.kind === "unsure" && !found.has(key)) found.set(key, [...way, i]);
    doubts(s.steps ?? [], [...way, i], found, seen);
  });
  return found;
}
/** Opens what is folded on the way to a step, and shows it. */
function showStep(flow, way) {
  let item;
  for (const i of way) {
    if (item) { const box = item.querySelector(":scope > .inside"); box.unfold(); flow = box.querySelector(":scope > .flow"); }
    item = flow.children[i];
  }
  main.querySelector(".here")?.classList.remove("here");
  item.classList.add("here");
  item.scrollIntoView({ block: "center" });
}
/** Leads from one place that is not certain to the next. In a large API they are far apart, inside steps that are folded. */
function doubtBar(api, flow) {
  const ways = [...doubts(api.steps.slice(api.before)).values()];
  let at = -1;
  const go = (by) => { at = (at + by + ways.length) % ways.length; where.textContent = say(`${at + 1} of ${ways.length}`); before.hidden = ways.length < 2; showStep(flow, ways[at]); };
  const where = h("span", { role: "status" }), before = h("button", { type: "button", hidden: true, onclick: () => go(-1) }, say("Previous"));
  return h("div", { class: "warn" }, h("span", { class: "text" }, say(`${ways.length} ${ways.length === 1 ? "place is" : "places are"} not certain`)), where, before, h("button", { type: "button", onclick: () => go(1) }, say(ways.length < 2 ? "Show" : "Next")));
}

/** A step that adds something to a table whose name is not known, such as an API token. */
const addsUnnamed = (steps) => steps.some((s) => (s.kind === "create" && !s.table) || addsUnnamed(s.steps ?? []));

/** Every table of the API with its columns, each named once, before the steps that use them. */
function ledger(api) {
  const used = own(api);
  if (!used.length) return null;
  const line = (name, columns, kind) => columns.length > 0 && [h("dt", { class: kind }, say(name)), h("dd", { class: "code" }, columns.join(", "))];
  const rows = used.map((t) => h("div", { class: "entry" }, h("button", { class: "table", type: "button", onclick: () => openTable(t.name) }, t.name),
    h("dl", null, line("Reads", t.read, "read"), line("Changes", t.write, "write"), line("Answers with", t.sent, "sent"), t.actions.includes("delete") && [h("dt", { class: "delete" }, say("Deletes")), h("dd", null, say("rows"))],
      !t.read.length && !t.write.length && !t.sent.length && !t.actions.includes("delete") && [h("dt", null, say("Reads")), h("dd", { class: "muted" }, say("rows, without naming a column"))])));
  return h("details", { class: "ledger", open: used.length <= 8 }, h("summary", null, h("h2", null, say("Tables and columns"))), rows);
}

function apiView(api) {
  const changed = own(api).filter((t) => t.write.length || t.actions.includes("delete")), before = api.steps.slice(0, api.before), flow = flowView(api.steps.slice(api.before));
  // Nearly every API of a project has the same middleware, so it waits behind one line.
  const said = say(`Before it: ${before.length} ${before.length === 1 ? "step" : "steps"} of middleware or the constructor${api.unsureBefore ? `, with ${api.unsureBefore} ${api.unsureBefore === 1 ? "place" : "places"} that could not be followed for certain` : ""}`);
  return [
    h("header", null, h("h1", null, method(api.method), " ", h("span", { class: "code" }, breaking(api.uri))),
      h("p", { class: "muted" }, breaking(api.handler), spoken() === "id" ? " di " : " in ", place(api), api.middleware.length > 0 && h("span", { title: api.middleware.join("\n") }, say(`, after ${api.middleware.map(short).join(", ")}`))),
!changed.length && h("p", null, addsUnnamed(api.steps) ? say("Adds to a table that the project does not name.") : api.state === "complete" ? say("Changes nothing.") : say("No change was found, but not everything here is certain."))),
    api.unsure > 0 && doubtBar(api, flow),
    ledger(api),
    h("h2", null, say("Steps")),
    before.length > 0 && folding(said, before, false),
    flow.children.length ? flow : h("p", { class: "empty" }, say(before.length ? "Nothing was found in the method itself." : "Nothing was found in this API.")),
  ];
}

function tableView(name) {
  const table = byName.get(name), uses = DATA.apis.map((api) => ({ api, use: api.tables.find((t) => t.name === name) })).filter((u) => u.use && !u.use.middleware);
  const checks = DATA.apis.filter((a) => a.tables.some((t) => t.name === name && t.middleware)).length;
  /** APIs whose middleware changes the table, or the column that was picked, whatever they do themselves. */
  const around = DATA.apis.filter((a) => a.tables.some((t) => { const changed = t.name === name && (t.middleware ? t.write : t.before?.write); return changed && (state.column ? changed.includes(state.column) : changed.length > 0); })).length;
  const hit = (use, kind) => (state.column ? use[kind].includes(state.column) : use[kind].length > 0);
  const row = ({ api, use }, kind) => h("li", null, h("button", { class: "api", type: "button", onclick: () => openApi(api) }, method(api.method), h("span", { class: "code" }, breaking(api.uri))),
    kind !== "delete" && !state.column && h("span", { class: "muted" }, use[kind].join(", ")));
  const section = (title, list, kind) => h("section", null, h("h2", null, say(title), h("span", { class: "muted" }, ` ${list.length}`)),
    list.length ? h("ul", { class: "uses" }, list.map((u) => row(u, kind))) : h("p", { class: "muted" }, say("No API")));
  return [
    h("header", null, h("h1", { class: "code" }, name), h("p", { class: "muted" }, say(`${table?.model ? `Model ${table.model}` : "No model"}${table?.place ? `, ${table.place}` : ""}. Used by ${uses.length} ${uses.length === 1 ? "API" : "APIs"}.`)),
      checks > 0 && h("p", { class: "muted" }, say(`Middleware also uses it before ${checks} other ${checks === 1 ? "API" : "APIs"}.`)),
      around > 0 && h("p", { class: "muted" }, say(`Middleware changes ${state.column ?? "it"} before ${around} ${around === 1 ? "API" : "APIs"}.`)),
      table?.inferred && h("p", { class: "muted" }, say("No migration makes this table, so only the columns that the code names are listed."))),
    h("div", { class: "chips", role: "group", "aria-label": say("Column") }, h("button", { type: "button", "aria-pressed": String(!state.column), onclick: () => { state.column = null; draw(); } }, say("All columns")),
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
const search = h("input", { type: "search", "aria-label": say("Search"), "aria-keyshortcuts": "/", oninput: () => { state.search = search.value.trim().toLowerCase(); drawList(); } });
const found = h("p", { class: "found muted", role: "status" });
const tabs = h("div", { class: "tabs", role: "tablist" });

const counts = new Map();
for (const api of DATA.apis) for (const { name } of own(api)) counts.set(name, (counts.get(name) ?? 0) + 1);
const count = (table) => counts.get(table.name) ?? 0;
/** What the search looks in, and the APIs of each controller together, in the order of the routes. */
const byController = Map.groupBy(DATA.apis, (a) => (a.handler.includes("@") ? a.handler.split("@")[0] : "Without a controller"));
const said = new Map(DATA.apis.map((a) => [a, `${a.id} ${a.handler} ${a.tables.map((t) => t.name).join(" ")}`.toLowerCase()]));
const ordered = [...DATA.tables].sort((x, y) => count(y) - count(x) || x.name.localeCompare(y.name));
/** The buttons in the list, by their API or table. They stay when only another one is opened, and with them the focus. */
let items = new Map(), listed = null;
function drawList() {
  const now = `${state.tab} ${state.search}`, current = state.tab === "apis" ? state.api : state.table;
  if (listed !== now) { listed = now; fillList(); }
  list.querySelector("[aria-current]")?.removeAttribute("aria-current");
  items.get(current)?.setAttribute("aria-current", "true");
}
function fillList() {
  items = new Map();
  const item = (key, open, ...inside) => { const button = h("button", { class: "item", type: "button", onclick: open }, inside); items.set(key, button); return button; };
  tabs.replaceChildren(...[["apis", `${say("APIs")} ${DATA.apis.length}`], ["tables", `${say("Tables")} ${DATA.tables.length}`]].map(([key, label]) =>
    h("button", { type: "button", role: "tab", "aria-selected": String(state.tab === key), onclick: () => { if (key === "apis") openApi(state.api ?? DATA.apis[0]); else openTable(state.table ?? DATA.tables[0]?.name); } }, label)));
  const words = state.search, has = (text) => words.split(/\s+/).every((word) => text.includes(word));
  const apiItem = (a) => item(a, () => openApi(a), method(a.method), h("span", { class: "code" }, breaking(a.uri)), a.unsure > 0 && h("span", { class: "dot", role: "img", "aria-label": say("Partly uncertain"), title: say("Partly uncertain") }));
  const tableItem = (t) => item(t.name, () => openTable(t.name), h("span", { class: "code" }, t.name), h("span", { class: "muted" }, many(count(t), "API")));
  let shown, all;
  if (state.tab === "apis") {
    all = DATA.apis.length;
    const groups = [...byController].map(([name, apis]) => [name, apis.filter((a) => has(said.get(a)))]).filter(([, apis]) => apis.length);
    shown = groups.reduce((n, [, apis]) => n + apis.length, 0);
    list.replaceChildren(...groups.flatMap(([name, apis]) => [h("h2", null, say(name)), ...apis.map(apiItem)]));
  } else {
    const tables = ordered.filter((t) => has(`${t.name} ${t.columns.map((c) => c.name).join(" ")}`.toLowerCase()));
    all = ordered.length;
    shown = tables.length;
    list.replaceChildren(...tables.map(tableItem));
  }
  search.placeholder = say(state.tab === "apis" ? "Address, controller or table" : "Table or column");
  found.replaceChildren(...(!words ? [] : shown ? [say(`${shown} of ${all}`)] : [say(`Nothing matches “${search.value.trim()}”. `), h("button", { class: "link", type: "button", onclick: clear }, say("Clear the search"))]));
}
function clear() { search.value = state.search = ""; drawList(); search.focus(); }
function draw() {
  hovered = null;
  drawList();
  main.replaceChildren(...[editor && trail.length > 1 && h("button", { class: "back", type: "button", onclick: back }, say("← Back")), state.tab === "apis" ? (state.api ? apiView(state.api) : h("p", { class: "empty" }, say("No API was found."))) : state.tab === "tables" ? tableView(state.table) : null].flat().filter(Boolean));
  layout();
  drawTables();
}
const top = () => { main.scrollTop = 0; };
const reveal = () => list.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
/** Where the reader has been, for the way back. */
const trail = [];
function visit(place) {
  if (!editor) { // so that the back button of the browser leads to the place before
    const hash = place.api ? `#${encodeURIComponent(place.api)}` : `#table:${encodeURIComponent(place.table)}`;
    if (hash !== location.hash) history[location.hash ? "pushState" : "replaceState"](null, "", hash);
    return;
  }
  if (JSON.stringify(trail.at(-1)) !== JSON.stringify(place)) trail.push(place);
  editor.postMessage({ show: place });
}
const go = (place) => { if (place?.diagram) openDiagram(); else if (place?.table) openTable(place.table); else openApi(DATA.apis.find((a) => a.id === place?.api)); };
function back() { trail.pop(); go(trail.at(-1)); }
function openApi(api) { if (!api) return; Object.assign(state, { tab: "apis", api }); visit({ api: api.id }); draw(); top(); reveal(); }
function openTable(name) { if (!byName.has(name)) return; if (state.table !== name) state.column = null; Object.assign(state, { tab: "tables", table: name }); visit({ table: name }); draw(); top(); reveal(); }
/** All tables and how they belong together, without an API or a table beside them. */
function openDiagram() { state.tab = "diagram"; visit({ diagram: true }); draw(); }

/** The languages, in a saved page. In VS Code it is a setting, with a button above the lists. */
const speech = h("label", { class: "speech" }, h("span", { class: "muted" }, say("Language")), h("select", { onchange: (e) => { try { localStorage.setItem(KEEP, e.target.value); location.reload(); } catch { /* a browser that keeps nothing cannot change it */ } } },
  [["en", "English"], ["id", "Bahasa Indonesia"]].map(([key, name]) => h("option", { value: key, selected: spoken() === key }, name))));
const everything = h("label", { class: "check" }, h("input", { type: "checkbox", onchange: (e) => { state.all = e.target.checked; drawTables(); } }), say("Show all tables"));
const whole = h("label", { class: "check-columns" }, h("input", { type: "checkbox", checked: state.columns, onchange: (e) => { state.columns = e.target.checked; drawTables(); } }), say("Show all columns"));
/** The diagram alone, over all the space there is. In VS Code the map also takes the place of the file beside it. */
const full = h("button", { type: "button", "aria-pressed": "false", onclick: () => widen(!wide) }, say("Full screen"));
let wide = false;
function layout() { document.body.classList.toggle("wide", wide || state.tab === "diagram"); document.body.classList.toggle("every", state.tab === "diagram"); }
function widen(on, tell = true) {
  if (on === wide) return;
  wide = on; layout();
  full.textContent = say(on ? "Exit full screen" : "Full screen"); full.setAttribute("aria-pressed", String(on));
  if (tell) editor?.postMessage({ wide: on });
  editor?.setState({ ...editor.getState(), wide: on });
  resized();
}
let later = 0;
function resized() { clearTimeout(later); later = setTimeout(() => { if (state.tab === "diagram") drawTables(); else if (wide) erd?.fit(); }, 150); }
addEventListener("resize", () => { if (wide || state.tab === "diagram") resized(); });
addEventListener("keydown", (e) => { if (e.key === "Escape") widen(false); });
document.body.append(...[
  !editor && h("aside", null, h("div", { class: "brand" }, h("strong", null, DATA.project), h("small", null, "Laravel Map")), speech, tabs, search, found, list,
    DATA.problems.length > 0 && h("details", { class: "problems" }, h("summary", null, say(`${DATA.problems.length} ${DATA.problems.length === 1 ? "place" : "places"} could not be read`)), h("ul", null, DATA.problems.map((p) => h("li", null, say(p.text), " ", h("span", { class: "muted" }, `${p.file}:${p.line}`))))),
    DATA.guards.length > 0 && h("details", { class: "problems" }, h("summary", null, say(`${DATA.guards.length} ${DATA.guards.length === 1 ? "place that runs before APIs is" : "places that run before APIs are"} not certain`)), h("p", { class: "muted" }, say("Middleware and constructors of controllers run before many APIs, so they are listed here once.")),
      h("ul", null, DATA.guards.map((g) => h("li", null, say(g.text), " ", h("span", { class: "muted" }, `${g.file}:${g.line}${say(`, before ${g.apis} ${g.apis === 1 ? "API" : "APIs"}`)}`))))),
    DATA.unreached.length > 0 && h("details", { class: "problems" }, h("summary", null, say(`${DATA.unreached.length} ${DATA.unreached.length === 1 ? "method uses" : "methods use"} tables outside the APIs`)), h("p", { class: "muted" }, say("No API was found that leads here: a command, scheduled work, code that nothing calls, or a call that could not be followed.")),
      h("ul", null, DATA.unreached.map((u) => h("li", null, u.name, " ", h("span", { class: "muted" }, `${u.file}:${u.line}`)))))),
  main,
  h("section", { class: "diagram", "aria-label": say("Tables") }, h("div", { class: "bar" }, h("ul", { class: "legend" }, Object.entries(LETTER).map(([key, letter]) => h("li", null, h("i", { class: `mark ${key}` }, letter), say(MEANING[key])))), lines, everything, whole,
    h("button", { type: "button", onclick: () => erd?.fit() }, say("Fit")), full), stage)].filter(Boolean));

if (editor) {
  document.body.classList.add("editor");
  addEventListener("message", (e) => { const every = state.tab === "diagram"; go(e.data); if (e.data?.diagram) widen(true); else if (every) widen(false); });
  // The page is made anew after each reading of the project. Stay where the reader was.
  let before = editor.getState();
  if (before?.wide) widen(true, false);
  main.addEventListener("scroll", () => editor.setState({ place: trail.at(-1), scroll: main.scrollTop, wide }));
  go(DATA.open ?? { api: DATA.apis[0]?.id });
  if (DATA.open?.diagram && !before) widen(true);
  if (!trail.length) go({ api: DATA.apis[0]?.id }); // the place is gone from the project
  if (before && JSON.stringify(before.place) === JSON.stringify(trail.at(-1))) main.scrollTop = before.scroll;
}

/** Opens what the address of the page names, or else the first API. */
function fromAddress() {
  const wanted = decodeURIComponent(location.hash.slice(1));
  if (wanted.startsWith("table:") && byName.has(wanted.slice(6))) openTable(wanted.slice(6));
  else if (DATA.apis.length) openApi(DATA.apis.find((a) => a.id === wanted) ?? DATA.apis[0]);
  else draw();
}
if (editor) { if (!trail.length) draw(); } else {
  fromAddress();
  addEventListener("popstate", fromAddress);
  addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "/" && e.target !== search) { e.preventDefault(); search.select(); }
    if (e.key === "Escape" && e.target === search && state.search) { e.preventDefault(); clear(); }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const all = [...items.values()], at = all.indexOf(e.target), next = e.target === search ? 0 : at + (e.key === "ArrowDown" ? 1 : -1);
    if (e.target !== search && at === -1 || e.target === search && e.key === "ArrowUp") return;
    e.preventDefault();
    (next < 0 ? search : all[Math.min(next, all.length - 1)])?.focus();
  });
}
