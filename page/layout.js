// Where tables go and how lines run between them. No drawing happens here.
//
// Tables are placed in columns, parents to the left of their children. A line that has to pass a
// column gets a slot of its own there, so it runs between tables and never behind one. Lines that
// start at the same key share one track.

export const WIDTH = 260, HEAD = 36, ROW = 24, PAD = 6;
const GAP_Y = 30, SLOT = 14, TRACK = 11;

export const height = (columns) => HEAD + (columns.length ? columns.length * ROW + PAD * 2 : 0);

/** The offset of a column inside its table, or the header when it is hidden. */
export function rowOffset(columns, name) {
  const index = columns.findIndex((c) => c.name === name);
  return index < 0 ? HEAD / 2 : HEAD + PAD + index * ROW + ROW / 2;
}

export const edgeKey = (table, fk) => `${table.name}\u0000${fk.columns.join("\u0000")}\u0000${fk.table}\u0000${fk.ref_columns.join("\u0000")}`;

/** The columns that queries join, as lines from one table to another: { from, fk }. A pair of columns that a foreign key
 * puts together has a line already, whichever way round the query writes it. */
export function joinsOf(steps, tables) {
  const pair = (a, x, b, y) => [`${a}.${x}`, `${b}.${y}`].sort().join(" "), columns = new Map(tables.map((t) => [t.name, new Set(t.columns.map((c) => c.name))]));
  const known = new Set(tables.flatMap((t) => t.foreign_keys.map((fk) => pair(t.name, fk.columns[0], fk.table, fk.ref_columns[0])))), found = [], seen = new Set();
  const look = (list) => {
    for (const s of list) {
      if (seen.has(s)) continue;
      seen.add(s);
      for (const [a, x, b, y] of s.joins ?? []) {
        const key = pair(a, x, b, y);
        if (known.has(key) || !columns.get(a)?.has(x) || !columns.get(b)?.has(y)) continue;
        known.add(key);
        const [from, column, table, other] = x === "id" && y !== "id" ? [b, y, a, x] : [a, x, b, y];
        found.push({ from, fk: { columns: [column], table, ref_columns: [other], optional: false, one_to_one: false, joined: true } });
      }
      look(s.steps ?? []);
    }
  };
  look(steps);
  return found;
}

function levels(tables, byName) {
  const level = new Map(), open = new Set();
  const depth = (name) => {
    if (level.has(name)) return level.get(name);
    if (open.has(name)) return -1; // this reference closes a cycle
    open.add(name);
    let result = 0;
    for (const fk of byName.get(name).foreign_keys) {
      if (!fk.joined && fk.table !== name && byName.has(fk.table)) result = Math.max(result, depth(fk.table) + 1);
    }
    open.delete(name);
    level.set(name, result);
    return result;
  };
  for (const t of tables) depth(t.name);
  beside(tables, byName, level);
  return level;
}

/** Joins do not say which table comes first, so they do not decide the order of tables that have foreign keys. A table
 * that has only joins goes next to one that it is joined to. In a database without foreign keys, the table with the
 * most joins begins. */
function beside(tables, byName, level) {
  const near = new Map(tables.map((t) => [t.name, new Set()])), keyed = new Set();
  for (const t of tables) for (const fk of t.foreign_keys) {
    if (fk.table === t.name || !byName.has(fk.table)) continue;
    if (fk.joined) { near.get(t.name).add(fk.table); near.get(fk.table).add(t.name); } else { keyed.add(t.name); keyed.add(fk.table); }
  }
  const left = new Set(tables.map((t) => t.name).filter((n) => !keyed.has(n) && near.get(n).size)), most = [...left].sort((a, b) => near.get(b).size - near.get(a).size);
  let edge = [...keyed].filter((n) => near.get(n).size);
  while (left.size) {
    if (!edge.length) { const first = most.find((n) => left.has(n)); left.delete(first); level.set(first, 0); edge = [first]; }
    const next = [];
    for (const from of edge) for (const n of near.get(from)) if (left.delete(n)) { level.set(n, level.get(from) + 1); next.push(n); }
    edge = next;
  }
}

export function arrange(tables, shown, few = 4) {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const links = tables.flatMap((t) => t.foreign_keys.filter((fk) => byName.has(fk.table)).map((fk) => ({ t, fk })));
  const linked = new Set(links.flatMap(({ t, fk }) => (fk.table === t.name ? [] : [t.name, fk.table])));
  const level = levels(tables, byName);
  // Among many tables, room for each join would make everything else too small to read. Those lines take the direct way.
  const keyed = new Set(links.flatMap(({ t, fk }) => (fk.joined ? [] : [t.name, fk.table])));
  const direct = ({ t, fk }) => fk.joined && tables.length > 40 && keyed.has(t.name) && keyed.has(fk.table);

  // -- columns
  const layers = [];
  for (const t of tables) if (linked.has(t.name)) (layers[level.get(t.name)] ??= []).push(t);
  const perColumn = Math.max(7, Math.ceil(Math.sqrt(linked.size) * 1.3));
  const columns = [], columnOf = new Map();
  for (const layer of layers) {
    for (let i = 0; i < (layer?.length ?? 0); i += perColumn) {
      columns.push(layer.slice(i, i + perColumn).map((t) => {
        columnOf.set(t.name, columns.length);
        return { key: t.name, h: height(shown(t)), near: new Set(), y: 0 };
      }));
    }
  }
  const items = new Map(columns.flat().map((item) => [item.key, item]));

  // -- lines, as a chain of columns from left to right
  const routes = [];
  for (const { t, fk } of links.filter((l) => !direct(l))) {
    const a = columnOf.get(t.name), b = columnOf.get(fk.table);
    if (t.name === fk.table || a === b) continue;
    const parentFirst = b < a;
    const left = parentFirst ? { name: fk.table, column: fk.ref_columns[0] } : { name: t.name, column: fk.columns[0] };
    const right = parentFirst ? { name: t.name, column: fk.columns[0] } : { name: fk.table, column: fk.ref_columns[0] };
    const from = Math.min(a, b), to = Math.max(a, b), track = `${left.name}\u0000${left.column}`;
    let previous = items.get(left.name);
    const slots = [];
    for (let i = from + 1; i < to; i++) {
      const key = `${track}\u0000${i}`;
      let slot = items.get(key);
      if (!slot) { slot = { key, h: SLOT, near: new Set(), y: 0, slot: true }; items.set(key, slot); columns[i].push(slot); }
      slot.near.add(previous); previous.near.add(slot);
      slots.push(slot);
      previous = slot;
    }
    const end = items.get(right.name);
    end.near.add(previous); previous.near.add(end);
    routes.push({ key: edgeKey(t, fk), from, to, track, left, right, slots });
  }

  // -- order and vertical position
  const gap = (a, b) => (a.slot && b.slot ? 4 : a.slot || b.slot ? 16 : GAP_Y);
  const middle = (item) => item.y + item.h / 2;
  const wish = (item) => (item.near.size ? [...item.near].reduce((sum, n) => sum + middle(n), 0) / item.near.size : middle(item));
  const stack = (column, start) => {
    column.forEach((item, i) => { item.y = i ? column[i - 1].y + column[i - 1].h + gap(column[i - 1], item) : start; });
  };
  const tall = (column) => column.reduce((sum, item, i) => sum + item.h + (i ? gap(column[i - 1], item) : 0), 0);
  for (const column of columns) stack(column, -tall(column) / 2);
  for (let sweep = 0; sweep < 10; sweep++) {
    for (const column of sweep % 2 ? [...columns].reverse() : columns) {
      const weight = new Map(column.map((item) => [item, wish(item)]));
      column.sort((a, b) => weight.get(a) - weight.get(b));
      stack(column, -tall(column) / 2);
    }
  }
  // Pull each table towards its relatives as far as its neighbours in the column allow.
  for (let sweep = 0; sweep < 8; sweep++) {
    for (const column of sweep % 2 ? [...columns].reverse() : columns) {
      const target = column.map((item) => wish(item) - item.h / 2);
      column.forEach((item, i) => {
        item.y = i ? Math.max(target[i], column[i - 1].y + column[i - 1].h + gap(column[i - 1], item)) : target[i];
      });
      const drift = column.reduce((sum, item, i) => sum + item.y - target[i], 0) / column.length;
      for (const item of column) item.y -= drift;
    }
  }

  // -- horizontal position: a gutter is as wide as its number of tracks
  const tracks = columns.map(() => new Map());
  for (const route of routes) for (let i = route.from; i < route.to; i++) tracks[i].set(route.track, route);
  const start = (route) => items.get(route.left.name).y + rowOffset(shown(byName.get(route.left.name)), route.left.column);
  const xs = [], lanes = [];
  let x = 0;
  columns.forEach((_, i) => {
    xs.push(x);
    const names = [...tracks[i].entries()].sort((a, b) => start(a[1]) - start(b[1])).map(([name]) => name);
    lanes.push(new Map(names.map((name, n) => [name, x + WIDTH + 30 + n * TRACK])));
    x += WIDTH + 60 + Math.max(0, names.length - 1) * TRACK;
  });

  const top = Math.min(0, ...columns.flat().map((item) => item.y));
  const positions = new Map(), bends = new Map();
  columns.forEach((column, i) => { for (const item of column) { item.y -= top; if (!item.slot) positions.set(item.key, { x: xs[i], y: item.y }); } });
  for (const route of routes) {
    bends.set(route.key, {
      lanes: Array.from({ length: route.to - route.from }, (_, n) => lanes[route.from + n].get(route.track)),
      slots: route.slots.map(middle),
    });
  }

  // -- tables without relationships go below, in rows
  const bottom = Math.max(0, ...columns.flat().map((item) => item.y + item.h));
  const alone = tables.filter((t) => !linked.has(t.name));
  const perRow = Math.max(few, columns.length);
  let y = bottom ? bottom + 56 : 0;
  for (let i = 0; i < alone.length; i += perRow) {
    const line = alone.slice(i, i + perRow);
    line.forEach((t, n) => positions.set(t.name, { x: n * (WIDTH + 40), y }));
    y += Math.max(...line.map((t) => height(shown(t)))) + GAP_Y;
  }
  return { positions, bends };
}

/** A path through points with rounded corners. */
export function rounded(points, radius = 9) {
  let d = `M${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i - 1], [x, y] = points[i], [nx, ny] = points[i + 1];
    const before = Math.hypot(x - px, y - py), after = Math.hypot(nx - x, ny - y);
    const r = Math.min(radius, before / 2, after / 2);
    if (r < 0.5) { d += `L${x} ${y}`; continue; }
    d += `L${x - ((x - px) / before) * r} ${y - ((y - py) / before) * r}Q${x} ${y} ${x + ((nx - x) / after) * r} ${y + ((ny - y) / after) * r}`;
  }
  const last = points.at(-1);
  return `${d}L${last[0]} ${last[1]}`;
}
