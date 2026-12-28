// Turns a Blade template into the PHP that says what it does. Texts are left out, and every line keeps its number.

/** Where the bracket that opens at this place closes, or -1. Brackets in strings do not count. */
function closing(code: string, at: number): number {
  let depth = 0;
  for (let i = at; i < code.length; i++) {
    const c = code[i];
    if (c === "'" || c === '"') { for (i++; i < code.length && code[i] !== c; i++) if (code[i] === "\\") i++; }
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if ((c === ")" || c === "]" || c === "}") && --depth === 0) return i;
  }
  return -1;
}

const lines = (text: string): string => "\n".repeat(text.split("\n").length - 1);
const camel = (name: string): string => name.replace(/-+(\w)/g, (_, c: string) => c.toUpperCase());
const quoted = (text: string): string => `'${text.replace(/[\\']/g, "\\$&")}'`;
const plain = (code: string): string => code.trim().replace(/;+$/, "") || "null";

/** Directives that open a block, with the condition that they stand for. */
const OPEN: Record<string, (given: string) => string> = {
  if: (e) => e, unless: (e) => `!(${e})`, isset: (e) => `isset(${e})`, empty: (e) => `empty(${e})`,
  can: (e) => `\\Illuminate\\Support\\Facades\\Gate::allows(${e})`, cannot: (e) => `\\Illuminate\\Support\\Facades\\Gate::denies(${e})`, canany: (e) => `\\Illuminate\\Support\\Facades\\Gate::any(${e})`,
  auth: (e) => `\\Illuminate\\Support\\Facades\\Auth::guard(${e})->check()`, guest: (e) => `\\Illuminate\\Support\\Facades\\Auth::guard(${e})->guest()`,
  env: () => "true", production: () => "true", hasSection: () => "true", sectionMissing: () => "true", error: () => "true", session: () => "true", once: () => "true", pushOnce: () => "true", prependOnce: () => "true", pushIf: (e) => `[${e}]`,
};
const CLOSE = new Set([...Object.keys(OPEN).map((n) => `end${n.toLowerCase()}`), "endif", "endforeach", "endforelse", "endfor", "endwhile", "endswitch"]);
/** Projects can give these another meaning, and then nothing closes them. */
const SINGLE = new Set(["error", "session", "env", "once"]);
/** Directives that only look at what they are given. */
const LOOK = new Set(["class", "style", "checked", "selected", "disabled", "readonly", "required", "json", "js", "section", "yield", "stack", "push", "prepend", "slot", "lang", "choice", "method", "dump", "dd", "bool", "context"]);

/** These end a part of the page, not a condition. */
const BLOCKS = /^end(section|push|prepend|slot|component(First)?|php|verbatim|fragment|teleport|persist|assets|script|volt|filter|lang)$/;

/** The PHP of a template, as the body of a function. */
export function compile(source: string, /** Names of conditions that the project adds, as in Blade::if("isFree", ...). */ conditions: ReadonlySet<string> = new Set()): string {
  const uses: string[] = [];
  const hoist = (code: string): string => code.replace(/(?<=^|;|\*\/)[ \t]*use\s+(?:function\s+|const\s+)?[\w\\]+(?:\{[^}]*\})?(?:\s+as\s+\w+)?\s*;/gm, (found) => { uses.push(found.trim().replace(/\s+/g, " ")); return lines(found); });
  const code = source.replace(/\{\{--[^]*?--\}\}/g, lines).replace(/(?<!@)@verbatim\b[^]*?@endverbatim\b/g, lines);
  const closed = new Set([...code.matchAll(/(?<![\w@])@end(\w+)/g)].map((m) => m[1]));
  const next = /@?\{\{\{?|@?\{!!|<\?(?:php\b|=)?|<\/?x[-:][\w.:-]+|<\/?livewire:[\w.:-]+|(?<![\w@])@\w+/g;
  const echoes = (text: string): string[] => [...text.matchAll(/(?<!@)(?:\{\{\{?([^]*?)\}\}\}?|\{!!([^]*?)!!\})/g)].map((m) => plain(m[1] ?? m[2]));
  let out = "", from = 0;
  for (let found = next.exec(code); found; found = next.exec(code)) {
    const [what] = found, at = found.index;
    let end = at + what.length, made = "";
    if (what.startsWith("@{")) made = ""; // written out as it is
    else if (what.startsWith("{")) {
      const mark = what === "{!!" ? "!!}" : what === "{{{" ? "}}}" : "}}", to = code.indexOf(mark, end);
      if (to === -1) continue;
      made = `echo ${plain(code.slice(end, to))};`;
      end = to + mark.length;
    } else if (what.startsWith("<?")) {
      const to = what === "<?=" ? /^(?:'[^']*'|"[^"]*"|(?!\?>)[^])*/.exec(code.slice(end))![0].length + end : code.indexOf("?>", end), inner = code.slice(end, to === -1 ? undefined : to);
      made = what === "<?=" ? `echo ${plain(inner)};` : `${hoist(inner)}\n`.replace(/\n$/, ";");
      end = to === -1 ? code.length : to + 2;
    } else if (what.startsWith("</")) made = "";
    else if (what.startsWith("<")) {
      const tag = attributes(code, end), name = what.replace(/^<(x[-:]|livewire:)/, ""), wire = what.startsWith("<livewire:");
      end = tag.end;
      const given = tag.given.map(([k, v]) => `${quoted(k)} => ${v}`).join(", "), chosen = tag.given.find(([k]) => k === "component")?.[1];
      made = tag.looks.map((e) => `[${e}];`).join("");
      if (/^slot\b/.test(name)) made += `[${given}];`;
      else made += `${wire ? "__livewire" : "__component"}(${name === "dynamic-component" && chosen ? chosen : quoted(name)}, [${given}]);`;
    } else {
      const name = what.slice(1), space = /^[ \t]*/.exec(code.slice(end))![0].length, open = code[end + space] === "(" ? end + space : -1, to = open === -1 ? -1 : closing(code, open);
      const given = to === -1 ? null : code.slice(open + 1, to);
      if (name === "php" && given === null) { const stop = code.indexOf("@endphp", end); if (stop === -1) continue; made = `${hoist(code.slice(end, stop))};`; end = stop + 7; }
      else {
        const used = SINGLE.has(name) && !closed.has(name) ? `[${given ?? ""}];` : directive(name, given, uses) ?? ((closed.has(name) && !BLOCKS.test(`end${name}`)) || conditions.has(name) ? `if (${given?.trim() ? `[${given}]` : "true"}) {` : /^end/.test(name) && (conditions.has(name.slice(3)) || closed.has(name.slice(3))) && !BLOCKS.test(name) ? "}" : null);
        if (used === null) continue; // an address, a rule of CSS, or a directive of a package
        made = used;
        if (to !== -1) end = to + 1;
      }
    }
    out += lines(code.slice(from, at)) + made;
    const missing = code.slice(at, end).split("\n").length - made.split("\n").length;
    if (missing > 0) out += "\n".repeat(missing);
    from = next.lastIndex = Math.max(end, at + 1);
  }
  out += lines(code.slice(from));
  return `<?php ${uses.join(" ")} function template() { ${out}\n}`;

  /** The attributes behind the name of a component. */
  function attributes(text: string, at: number): { end: number; given: [string, string][]; looks: string[] } {
    const given: [string, string][] = [], looks: string[] = [];
    let i = at;
    while (i < text.length) {
      if (/\s/.test(text[i])) { i++; continue; }
      if (text[i] === ">" || text.startsWith("/>", i)) return { end: i + (text[i] === ">" ? 1 : 2), given, looks };
      const echo = /^(?:\{\{[^]*?\}\}|\{!![^]*?!!\})/.exec(text.slice(i, i + 4000));
      if (echo) { looks.push(...echoes(echo[0])); i += echo[0].length; continue; }
      const rule = /^@(\w+)\s*\(/.exec(text.slice(i, i + 60));
      if (rule) { const open = i + rule[0].length - 1, to = closing(text, open); if (to !== -1) { looks.push(text.slice(open + 1, to)); i = to + 1; continue; } }
      const short = /^:\$(\w+)/.exec(text.slice(i, i + 80));
      if (short) { given.push([short[1], `$${short[1]}`]); i += short[0].length; continue; }
      const name = /^[^\s=>/]+|^\//.exec(text.slice(i, i + 200))?.[0] ?? text[i];
      i += name.length;
      const is = /^\s*=\s*/.exec(text.slice(i, i + 40));
      if (!is) { if (/^[\w-]+$/.test(name)) given.push([camel(name), "true"]); continue; }
      i += is[0].length;
      const mark = text[i];
      let value: string;
      if (mark === '"' || mark === "'") {
        let to = i + 1;
        while (to < text.length && text[to] !== mark) to = text.startsWith("{{", to) && text.indexOf("}}", to) !== -1 ? text.indexOf("}}", to) + 2 : to + 1; // href="{{ route("home") }}"
        value = text.slice(i + 1, to); i = to + 1;
      } else { value = /^[^\s>]*/.exec(text.slice(i))![0]; i += value.length; }
      if (/^:[\w-]+$/.test(name)) given.push([camel(name.slice(1)), `(${plain(value)})`]);
      else if (/^[\w-]+$/.test(name)) { const parts = echoes(value); given.push([camel(name), parts.length ? parts.map((p) => `(${p})`).join(" . ") : quoted(value)]); }
      else looks.push(...echoes(value));
    }
    return { end: at, given: [], looks };
  }
}

/** What one directive does, or null for one that Blade does not know. */
function directive(name: string, given: string | null, uses: string[]): string | null {
  const e = given === null ? "" : given.trim().replace(/,$/, "");
  if (name === "empty" && given === null) return "} {";
  if (name === "else") return "} else {";
  if (name === "elseif") return `} elseif (${e || "true"}) {`;
  if (/^else(can|cannot|canany|auth|guest)$/.test(name)) return `} elseif (${OPEN[name.slice(4)](e)}) {`;
  if (OPEN[name] && Object.hasOwn(OPEN, name)) return `if (${OPEN[name](e) || "true"}) {`;
  if (CLOSE.has(name.toLowerCase())) return "}";
  if (name === "foreach" || name === "forelse") return `foreach (${e}) {`;
  if (name === "for" || name === "while" || name === "switch") return `${name} (${e}) {`;
  if (name === "case") return `case ${e}:`;
  if (name === "default") return "default:";
  if (name === "break" || name === "continue") return e && !/^\d+$/.test(e) ? `if (${e}) { ${name}; }` : `${name};`;
  if (name === "php") return `${plain(e)};`;
  if (name === "use") { const [klass, as] = [...e.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]); if (klass) uses.push(`use ${klass}${as ? ` as ${as}` : ""};`); return ""; }
  if (name === "inject") { const [variable, klass] = [/^\s*['"](\w+)['"]/.exec(e)?.[1], e.slice(e.indexOf(",") + 1)]; return variable ? `$${variable} = app(${klass.trim()});` : ""; }
  if (name === "props") return `__props(${e || "[]"});`;
  if (["include", "includeIf", "extends"].includes(name)) return `__include(${e});`;
  if (name === "component" || name === "includeIsolated") return `__part(${e});`;
  if (name === "includeWhen") return `__includeWhen(${e});`;
  if (name === "includeUnless") return `__includeWhen(${e});`;
  if (name === "includeFirst" || name === "extendsFirst" || name === "componentFirst") return `__includeFirst(${e});`;
  if (name === "each") return `__each(${e});`;
  if (name === "livewire") return `__livewire(${e});`;
  if (LOOK.has(name)) return given === null ? "" : `[${e}];`;
  return null;
}
