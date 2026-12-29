// The relationship diagram of SchemaViz (Apache-2.0), with marks for columns that are read, changed or sent.
import { many, say } from "./words.js";
function s(tag, props, ...children) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key.startsWith("--")) node.style.setProperty(key, value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
import { arrange, edgeKey, height, HEAD, PAD, ROW, rounded, rowOffset, WIDTH } from "./layout.js";

const clip = (text, length) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

// Widths of one character in the two sizes used for columns. A name may take the room of its type.
const NAME = 7.45, TYPE = 6.35, FAR = 0.45;
function fitRow(name, type) {
  const space = WIDTH - 32 - 10 - 10;
  const shortType = Math.max(7, Math.min(type.length, Math.floor((space - Math.min(name.length, 22) * NAME) / TYPE)));
  return [clip(name, Math.floor((space - Math.min(type.length, shortType) * TYPE) / NAME)), clip(type, shortType)];
}

export const ROLES = {
  base: ["Referenced", "Other tables point here; it points nowhere"],
  core: ["Connected", "References others and is referenced"],
  link: ["Junction", "Its primary key consists of references"],
  leaf: ["Detail", "References others only"],
  alone: ["Standalone", "No relationships"],
};
export function roles(tables) {
  const used = new Set(tables.flatMap((t) => t.foreign_keys.filter((fk) => fk.table !== t.name && !fk.joined).map((fk) => fk.table)));
  return new Map(tables.map((t) => {
    const out = t.foreign_keys.filter((fk) => fk.table !== t.name && !fk.joined);
    const keyed = new Set(out.flatMap((fk) => fk.columns));
    if (out.length > 1 && t.primary_key.length > 1 && t.primary_key.every((c) => keyed.has(c))) return [t.name, "link"];
    return [t.name, out.length ? (used.has(t.name) ? "core" : "leaf") : used.has(t.name) ? "base" : "alone"];
  }));
}

/**
 * options: columns ("all", "keys", "none"), selected, onselect(name), onopen(name), stored positions,
 * onmove(positions), wheel (false lets the page scroll).
 */
export function createDiagram(all, options = {}) {
  let tables = all, mode = options.columns ?? "all", selected = options.selected ?? null, hovered = null;
  const kind = roles(all), byName = new Map(all.map((t) => [t.name, t]));
  let positions, bends, moved = new Set(), lines = [], fitted = true;
  const view = { x: 0, y: 0, k: 1 };
  // Space that controls on top of the drawing need, so that nothing important hides behind them.
  const inset = { left: 30, right: 30, top: 26, bottom: 64 };

  const edges = s("g"), nodes = s("g"), world = s("g", null, edges, nodes);
  const canvas = s("svg", { class: "canvas", tabindex: "0", role: "application",
    "aria-label": say("Relationship diagram. Arrow keys move, plus and minus zoom, 0 fits everything. Tab goes through the tables.") }, world);

  const shown = (t) => (mode === "all" ? t.columns : mode === "keys" ? t.columns.filter((c) => c.primary || c.references.length || c.unique) : []);
  const visible = (name) => tables.some((t) => t.name === name);
  const box = () => canvas.getBoundingClientRect();

  // -- view
  const watchers = [];
  function apply() {
    world.setAttribute("transform", `translate(${view.x} ${view.y}) scale(${view.k})`);
    // From far away only the names of the tables can be read, so they use the space.
    world.classList.toggle("far", view.k < FAR);
    for (const f of watchers) f();
  }
  const room = () => {
    const { width, height: tall } = box();
    return { width: Math.max(80, width - inset.left - inset.right), tall: Math.max(80, tall - inset.top - inset.bottom), real: width > 0 && tall > 0 };
  };
  function bounds(names) {
    const placed = tables.filter((t) => !names || names.has(t.name)).map((t) => ({ ...positions.get(t.name), h: height(shown(t)) }));
    if (!placed.length) return { x: 0, y: 0, w: 1, h: 1 };
    const x = Math.min(...placed.map((p) => p.x)), y = Math.min(...placed.map((p) => p.y));
    return { x, y, w: Math.max(...placed.map((p) => p.x + WIDTH)) - x, h: Math.max(...placed.map((p) => p.y + p.h)) - y };
  }
  function zoom(factor, cx = box().width / 2, cy = box().height / 2) {
    const k = Math.min(2.5, Math.max(0.08, view.k * factor));
    view.x = cx - ((cx - view.x) * k) / view.k;
    view.y = cy - ((cy - view.y) * k) / view.k;
    view.k = k;
    fitted = false;
    apply();
  }
  /** Show everything, or only bring some tables into view without coming closer than now. */
  function fit(names) {
    const b = bounds(names), { width, tall, real } = room();
    if (!real) return;
    view.k = Math.max(0.08, Math.min(names ? view.k : 1.1, width / b.w, tall / b.h));
    view.x = inset.left + (width - b.w * view.k) / 2 - b.x * view.k;
    view.y = inset.top + (tall - b.h * view.k) / 2 - b.y * view.k;
    fitted = true;
    apply();
  }
  /** The first view: everything, unless the columns would be too small to read. Then it begins at the top left. */
  function begin() {
    fit();
    const least = options.least ?? 0, b = bounds();
    if (view.k >= least) return;
    const { width, tall, real } = room();
    if (!real) return;
    view.k = least;
    view.x = inset.left + Math.max(0, (width - b.w * least) / 2) - b.x * least;
    view.y = inset.top + Math.max(0, (tall - b.h * least) / 2) - b.y * least;
    apply();
  }
  function center(name) {
    const p = positions.get(name), { width, tall } = room();
    view.k = Math.max(view.k, 0.8);
    view.x = inset.left + width / 2 - (p.x + WIDTH / 2) * view.k;
    view.y = inset.top + tall / 2 - (p.y + height(shown(byName.get(name))) / 2) * view.k;
    fitted = false;
    apply();
  }

  // -- drawing
  function route(t, fk) {
    const parent = byName.get(fk.table), a = positions.get(t.name), b = positions.get(parent.name);
    const y1 = a.y + rowOffset(shown(t), fk.columns[0]), y2 = b.y + rowOffset(shown(parent), fk.ref_columns[0]);
    if (t === parent) return { d1: 1, d2: 1, points: [[a.x + WIDTH, y1], [a.x + WIDTH + 19, y1], [a.x + WIDTH + 19, y2], [a.x + WIDTH, y2]] };
    const bend = !moved.has(t.name) && !moved.has(parent.name) && bends.get(edgeKey(t, fk));
    if (bend) {
      const childRight = a.x > b.x; // the child stands to the right of its parent
      const [lx, ly, rx, ry] = childRight ? [b.x + WIDTH, y2, a.x, y1] : [a.x + WIDTH, y1, b.x, y2];
      const points = [[lx, ly]];
      let y = ly;
      bend.lanes.forEach((x, i) => {
        const next = i < bend.slots.length ? bend.slots[i] : ry;
        points.push([x, y], [x, next]);
        y = next;
      });
      points.push([rx, ry]);
      return childRight ? { d1: -1, d2: 1, points: points.reverse() } : { d1: 1, d2: -1, points };
    }
    // After a table was moved by hand: leave through the sides that face each other.
    const apart = Math.abs(a.x - b.x) > WIDTH + 30;
    const d1 = apart ? (b.x < a.x ? -1 : 1) : 1, d2 = apart ? -d1 : 1;
    const x1 = d1 < 0 ? a.x : a.x + WIDTH, x2 = d2 < 0 ? b.x : b.x + WIDTH;
    const mid = apart ? (x1 + x2) / 2 : Math.max(x1, x2) + 32;
    return { d1, d2, points: [[x1, y1], [mid, y1], [mid, y2], [x2, y2]] };
  }

  function drawEdge(t, fk) {
    const { d1, d2, points } = route(t, fk);
    const [x1, y1] = points[0], [x2, y2] = points.at(-1);
    const active = hovered ?? selected;
    const on = active === t.name || active === fk.table;
    const many = fk.one_to_one ? `M${x1 + 9 * d1} ${y1 - 5}v10` : `M${x1} ${y1 - 6}L${x1 + 11 * d1} ${y1}L${x1} ${y1 + 6}`;
    const text = `${t.name}.${fk.columns.join(", ")} → ${fk.table}.${fk.ref_columns.join(", ")}\n${say(`${fk.one_to_one ? "At most one" : "Any number"} per ${fk.table}, ${fk.optional ? "optional" : "required"}`)}`;
    const path = rounded(points);
    if (fk.joined) return s("g", { class: `edge joined ${on ? "on" : active ? "dim" : ""}` }, s("title", null, `${t.name}.${fk.columns[0]} = ${fk.table}.${fk.ref_columns[0]}\n${say("join in a query, without a foreign key")}`),
      s("path", { class: "hit", d: path }), s("path", { class: "line", d: path }), s("circle", { class: "end dot", cx: x1 + 3 * d1, cy: y1, r: 2.5 }), s("circle", { class: "end dot", cx: x2 + 3 * d2, cy: y2, r: 2.5 }));
    return s("g", { class: `edge ${on ? "on" : active ? "dim" : ""} ${fk.optional ? "optional" : ""}` }, s("title", null, text),
      s("path", { class: "hit", d: path }), s("path", { class: "line", d: path }), s("path", { class: "end", d: many }),
      fk.optional ? s("circle", { class: "end hollow", cx: x2 + 9 * d2, cy: y2, r: 4 }) : s("path", { class: "end", d: `M${x2 + 9 * d2} ${y2 - 5}v10` }));
  }

  /** The name for a view from far away, where nothing else can be read: large, and on two lines when it is long. */
  function farName(name, tall) {
    const words = name.split("_"), cut = words.length > 1 && name.length > 11 && tall >= 72 ? words.map((_, i) => i).slice(1).reduce((best, i) => (Math.abs(words.slice(0, i).join("_").length - name.length / 2) < Math.abs(words.slice(0, best).join("_").length - name.length / 2) ? i : best), 1) : 0;
    const lines = cut ? [`${words.slice(0, cut).join("_")}_`, words.slice(cut).join("_")] : [name], size = Math.min(tall > HEAD ? 34 : 26, (WIDTH - 20) / (Math.max(...lines.map((l) => l.length)) * 0.62));
    return s("text", { class: "far-name", "--far": `${size.toFixed(1)}px` }, lines.map((line, i) => s("tspan", { x: 12, y: (tall > HEAD ? 32 : 26) + i * size * 1.02 }, line)));
  }

  function drawNode(t) {
    const p = positions.get(t.name), columns = shown(t), tall = height(columns), active = hovered ?? selected;
    const near = !active || active === t.name || t.foreign_keys.some((fk) => fk.table === active) ||
      byName.get(active)?.foreign_keys.some((fk) => fk.table === t.name);
    // Mark the columns that take part in the relationships of the active table.
    const lit = new Set();
    if (active) {
      for (const fk of t.foreign_keys) if (t.name === active || fk.table === active) for (const c of fk.columns) lit.add(c);
      for (const o of tables) for (const fk of o.foreign_keys) if (fk.table === t.name && (o.name === active || t.name === active)) for (const c of fk.ref_columns) lit.add(c);
    }
    return s("g", { class: `node ${kind.get(t.name)} ${selected === t.name ? "on" : ""} ${near ? "" : "dim"} ${options.touched?.(t.name) ? "touched" : ""}`, id: `n-${t.name}`, "data-name": t.name,
      transform: `translate(${p.x} ${p.y})`, tabindex: "0", role: "button", "aria-pressed": String(selected === t.name),
      "aria-label": `${t.name}, ${many(t.columns.length, "column")}, ${many(t.foreign_keys.filter((fk) => !fk.joined).length, "reference")}`,
      onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); select(t.name); } } },
    s("rect", { class: "shade", x: 0, y: 2, width: WIDTH, height: tall, rx: 3 }),
    s("rect", { class: "body", width: WIDTH, height: tall, rx: 3 }),
    s("path", { class: "head", d: columns.length
      ? `M0 ${HEAD}V3a3 3 0 0 1 3 -3H${WIDTH - 3}a3 3 0 0 1 3 3V${HEAD}z`
      : `M0 3a3 3 0 0 1 3 -3H${WIDTH - 3}a3 3 0 0 1 3 3V${HEAD - 3}a3 3 0 0 1 -3 3H3a3 3 0 0 1 -3 -3z` }),
    s("text", { class: "title", x: 12, y: 24 }, clip(t.name, 27)),
    farName(t.name, tall),
    s("text", { class: "count", x: WIDTH - 10, y: 23, "text-anchor": "end" }, String(t.columns.length)),
    columns.map((c, i) => {
      const top = HEAD + PAD + i * ROW, y = top + 16.5, marked = options.marks?.(t.name, c.name) ?? "", type = c.type.toLowerCase().replaceAll(", ", ","), [label, short] = fitRow(c.name, type);
      return [lit.has(c.name) && s("rect", { class: "lit", x: 4, y: top, width: WIDTH - 8, height: ROW, rx: 4 }),
        (c.primary || c.references.length > 0) && s("text", { class: c.primary ? "pk" : "fk", x: 9, y: y - 0.5 }, c.primary ? "PK" : "FK"),
        s("text", { class: marked ? "" : "plain", x: 32, y }, label, s("title", null, `${c.name} ${type}`)),
        marked
          ? [...marked].map((letter) => { return s("text", { class: `letter ${letter}`, x: WIDTH - 54 + "RWS".indexOf(letter) * 20, y, "text-anchor": "middle" }, letter); }) // each letter has its own place, so that they can be read downwards
          : s("text", { class: "type plain", x: WIDTH - 10, y, "text-anchor": "end" }, short, s("title", null, `${c.name} ${type}`))];
    }), s("title", null, t.name));
  }

  function draw() {
    const focus = document.activeElement?.closest?.(".node")?.id;
    lines = tables.flatMap((t) => t.foreign_keys.filter((fk) => visible(fk.table)).map((fk) => ({ t, fk, element: drawEdge(t, fk) })));
    // Highlighted lines go last, on top of the others.
    edges.replaceChildren(...lines.map((l) => l.element).sort((a, b) => a.classList.contains("on") - b.classList.contains("on")));
    nodes.replaceChildren(...tables.map(drawNode));
    if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
  }
  function moveTable(name) {
    const { x, y } = positions.get(name);
    nodes.querySelector(`[data-name="${CSS.escape(name)}"]`).setAttribute("transform", `translate(${x} ${y})`);
    for (const line of lines) {
      if (line.t.name !== name && line.fk.table !== name) continue;
      const next = drawEdge(line.t, line.fk);
      line.element.replaceWith(next);
      line.element = next;
    }
    for (const f of watchers) f();
  }
  function select(name, quiet) {
    selected = selected === name ? null : name;
    hovered = null;
    draw();
    if (!quiet) options.onselect?.(selected);
  }

  function relayout() {
    ({ positions, bends } = arrange(tables, shown, options.perRow));
    moved = new Set();
    const stored = tables === all && options.stored?.[mode];
    for (const [name, p] of Object.entries(stored ?? {})) if (positions.has(name)) { positions.set(name, p); moved.add(name); }
  }

  let last = {};
  // -- gestures: dragging a table moves it, dragging the background moves the view
  canvas.addEventListener("pointerdown", (down) => {
    if (down.button !== 0) return;
    const name = down.target.closest(".node")?.dataset.name;
    const start = name ? { ...positions.get(name) } : { x: view.x, y: view.y };
    let dragged = false;
    const move = (e) => {
      const dx = e.clientX - down.clientX, dy = e.clientY - down.clientY;
      if (!dragged && Math.hypot(dx, dy) < 4) return;
      if (!dragged) { dragged = true; canvas.setPointerCapture(down.pointerId); canvas.classList.add("moving"); if (name) moved.add(name); }
      if (name) { positions.set(name, { x: start.x + dx / view.k, y: start.y + dy / view.k }); moveTable(name); }
      else { view.x = start.x + dx; view.y = start.y + dy; fitted = false; apply(); }
    };
    const up = (e) => {
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.classList.remove("moving");
      if (dragged) { if (name && tables === all) options.onmove?.(mode, Object.fromEntries([...moved].map((n) => [n, positions.get(n)]))); return; }
      if (e.type === "pointercancel") return;
      // A click draws the tables again, so the browser never reports a double click on one of them.
      const twice = name && last.name === name && e.timeStamp - last.time < 400;
      last = { name, time: e.timeStamp };
      if (twice && options.onopen) options.onopen(name);
      else if (name) select(name); else if (selected) select(selected);
    };
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
  });
  // Hovering previews the relationships of a table while nothing is selected.
  const hover = (name) => { if (selected || hovered === name || canvas.classList.contains("moving")) return; hovered = name; draw(); };
  canvas.addEventListener("pointerover", (e) => { if (e.pointerType === "mouse" && !e.buttons && tables.length <= 80) hover(e.target.closest(".node")?.dataset.name ?? null); });
  canvas.addEventListener("pointerleave", () => hover(null));
  canvas.addEventListener("wheel", (e) => {
    if (options.wheel === false && !e.ctrlKey) return;
    e.preventDefault();
    const { left, top } = box();
    if (e.shiftKey) { view.x -= e.deltaY || e.deltaX; fitted = false; apply(); }
    else zoom(Math.exp(-e.deltaY * 0.0015), e.clientX - left, e.clientY - top);
  }, { passive: false });
  canvas.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
    if (step) { view.x += step[0]; view.y += step[1]; fitted = false; apply(); }
    else if (e.key === "+" || e.key === "=") zoom(1.2);
    else if (e.key === "-") zoom(1 / 1.2);
    else if (e.key === "0") fit();
    else if (e.key === "Escape" && selected) select(selected);
    else return;
    e.preventDefault();
  });
  // Keep everything visible when the window changes, unless the user chose a view.
  const observer = new ResizeObserver(() => { if (fitted) begin(); });
  observer.observe(canvas);

  relayout();
  draw();
  return {
    element: canvas, inset,
    /** After the insets changed: show the given tables, or bring the selected one out from under a panel. */
    reveal(names) {
      if (fitted) { fit(names); return; }
      if (!selected) return;
      const p = positions.get(selected), { width } = box();
      const over = (p.x + WIDTH) * view.k + view.x - (width - inset.right);
      if (over > 0) { view.x -= over; apply(); }
    },
    redraw: draw, begin, fit: () => fit(), zoom, center, bounds, view, apply,
    get selected() { return selected; },
    tables: () => tables,
    place: (name) => ({ ...positions.get(name), w: WIDTH, h: height(shown(byName.get(name))) }),
    role: (name) => kind.get(name),
    size: box,
    watch: (f) => watchers.push(f),
    select(name) { if (selected !== name) select(name, true); },
    clear() { if (selected) select(selected); },
    setColumns(value) { mode = value; relayout(); draw(); fit(); },
    only(names) { tables = names ? all.filter((t) => names.has(t.name)) : all; relayout(); draw(); fit(); },
    reset() { options.onmove?.(mode, {}); if (options.stored) delete options.stored[mode]; relayout(); draw(); fit(); },
    picture,
    destroy: () => observer.disconnect(),
  };

  /** A standalone copy of the drawing, with every style written into the elements. */
  function picture() {
    world.classList.remove("far");
    const b = bounds(), copy = world.cloneNode(true);
    const styled = ["fill", "stroke", "stroke-width", "stroke-dasharray", "opacity", "font-family", "font-size", "font-weight"];
    const from = [world, ...world.querySelectorAll("*")], to = [copy, ...copy.querySelectorAll("*")];
    from.forEach((element, i) => {
      const style = getComputedStyle(element);
      for (const name of styled) to[i].setAttribute(name, style.getPropertyValue(name));
      for (const name of ["class", "tabindex", "role", "id", "style", "aria-label", "aria-pressed", "data-name"]) to[i].removeAttribute(name);
    });
    apply();
    copy.removeAttribute("transform");
    const x = b.x - 60, y = b.y - 40, w = b.w + 120, tall = b.h + 80;
    const background = getComputedStyle(canvas).backgroundColor;
    const svg = s("svg", { xmlns: "http://www.w3.org/2000/svg", viewBox: `${x} ${y} ${w} ${tall}`, width: w, height: tall },
      s("rect", { x, y, width: w, height: tall, fill: background }), copy);
    return { text: new XMLSerializer().serializeToString(svg), width: w, height: tall };
  }
}

/** A small map of the whole diagram. Click or drag it to move the view. */
export function minimap(erd) {
  const map = s("svg", { class: "minimap", "aria-hidden": "true" });
  let box = { x: 0, y: 0, w: 1, h: 1 };
  function draw() {
    const b = erd.bounds(), { width, height: tall } = erd.size(), { x, y, k } = erd.view;
    box = { x: b.x - 80, y: b.y - 80, w: b.w + 160, h: b.h + 160 };
    map.setAttribute("viewBox", `${box.x} ${box.y} ${box.w} ${box.h}`);
    map.replaceChildren(...erd.tables().map((t) => {
      const p = erd.place(t.name);
      return s("rect", { class: `spot ${erd.role(t.name)}`, x: p.x, y: p.y, width: p.w, height: p.h });
    }), s("rect", { class: "frame", x: -x / k, y: -y / k, width: width / k, height: tall / k }));
  }
  const jump = (e) => {
    if (!e.buttons) return;
    const matrix = map.getScreenCTM()?.inverse();
    if (!matrix) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix), { width, height: tall } = erd.size();
    erd.view.x = width / 2 - p.x * erd.view.k;
    erd.view.y = tall / 2 - p.y * erd.view.k;
    erd.apply();
  };
  map.addEventListener("pointerdown", (e) => { map.setPointerCapture(e.pointerId); jump(e); });
  map.addEventListener("pointermove", jump);
  let queued = false;
  erd.watch(() => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; draw(); }); } });
  return map;
}
