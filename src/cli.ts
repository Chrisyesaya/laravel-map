import { statSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { analyze } from "./analyze.ts";
import { compare, markdown, RULES } from "./compare.ts";
import { page } from "./page.ts";
import type { Step } from "./flow.ts";

const USAGE = `Usage: laravel-map LARAVEL_FOLDER [options]

  --out, -o FILE   where to write the page (laravel-map.html)
  --name NAME      the name of the project in the page (the name of its folder)
  --lang en|id     the language that the page begins with (en); it can be changed in the page
  --links          let file names open in VS Code; this writes the full path of the folder into the page
  --json           print the result as JSON instead of writing a page
  --against FOLDER compare with the same project in another folder, such as the main branch, and print what changes.
                   With --json as JSON, with --out FILE into a file
  --fail-on LIST   with --against: end with 3 when one of these is found, such as conflict,write
                   ${Object.entries(RULES).map(([name, rule]) => `${name}: ${rule.says}`).join("\n                   ")}
  --no-steps       leave the steps out of the JSON; only tables, columns and doubts
  --help, -h       show this text`;

/** The steps of a helper that one API calls many times are written once. Without this, one API of a large project can
 * be hundreds of megabytes. */
function once(steps: Step[], seen = new Set<Step>()): Step[] {
  return steps.map((s) => {
    if (!s.steps?.length) return s;
    if (seen.has(s)) return { ...s, steps: [], repeated: true };
    seen.add(s);
    return { ...s, steps: once(s.steps, seen) };
  });
}

function run(): number {
  let given;
  try {
    given = parseArgs({ allowPositionals: true, options: { out: { type: "string", short: "o" }, against: { type: "string" }, "fail-on": { type: "string" }, json: { type: "boolean", default: false }, "no-steps": { type: "boolean", default: false }, name: { type: "string" }, lang: { type: "string", default: "en" }, links: { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false } } });
  } catch (error) {
    console.error(`${(error as Error).message.split(". ")[0]}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = given;
  if (values.help) { console.log(USAGE); return 0; }
  if (positionals.length !== 1) { console.error(USAGE); return 2; }
  if (!["en", "id"].includes(values.lang)) { console.error(`--lang does not know "${values.lang}"\n\n${USAGE}`); return 2; }
  const root = resolve(positionals[0]), rules = (values["fail-on"] ?? "").split(",").map((r) => r.trim()).filter(Boolean), wrong = rules.find((r) => !Object.hasOwn(RULES, r));
  if (wrong || (rules.length && !values.against)) { console.error(`${wrong ? `--fail-on does not know "${wrong}"` : "--fail-on needs --against"}\n\n${USAGE}`); return 2; }
  for (const folder of [root, ...(values.against ? [resolve(values.against)] : [])]) if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) { console.error(`${folder} is not a folder.`); return 1; }
  try {
    // A large project takes minutes. A terminal shows how far it is; a file or another program gets nothing extra.
    let shown = Date.now();
    const progress = (done: number, all: number) => {
      if (!process.stderr.isTTY || Date.now() - shown < 500) return;
      shown = Date.now();
      process.stderr.write(`\r${done} of ${all} APIs`);
    };
    if (values.against) {
      const found = compare(resolve(values.against), root, progress), written = values.json ? `${JSON.stringify(found, null, 2)}\n` : markdown(found);
      if (process.stderr.isTTY) process.stderr.write("\r\x1b[K");
      if (values.out) writeFileSync(values.out, written); else process.stdout.write(written);
      const broken = rules.filter((r) => RULES[r].broken(found));
      for (const r of broken) console.error(`${r}: ${RULES[r].says}`);
      return broken.length ? 3 : 0;
    }
    const result = analyze(root, values.name ?? basename(root), true, progress);
    if (process.stderr.isTTY) process.stderr.write("\r\x1b[K");
    if (values.json) { // one API on each line, since everything together can be more than a text may hold
      const { apis, ...rest } = result;
      process.stdout.write(`${JSON.stringify(rest, null, 2).slice(0, -2)},\n  "apis": [`);
      apis.forEach((a, i) => process.stdout.write(`${i ? "," : ""}\n    ${JSON.stringify({ ...a, steps: values["no-steps"] ? undefined : once(a.steps) })}`));
      process.stdout.write("\n  ]\n}\n");
      return 0;
    }
    const out = values.out ?? "laravel-map.html";
    writeFileSync(out, page(result, values.links ? root.replaceAll("\\", "/") : null, undefined, values.lang));
    const unsure = result.apis.filter((a) => a.unsure).length;
    console.log(`${result.apis.length} APIs, ${result.tables.length} tables. ${unsure} APIs have a part that is not certain. ${result.problems.length} problems while reading.`);
    for (const p of result.problems.slice(0, 10)) console.log(`  ${p.file}:${p.line} ${p.text}`);
    if (result.problems.length > 10) console.log(`  and ${result.problems.length - 10} more, listed in the page`);
    if (result.guards.length) console.log(`${result.guards.length} ${result.guards.length === 1 ? "place" : "places"} in middleware or a constructor ${result.guards.length === 1 ? "is" : "are"} not certain. The page lists them once, apart from the APIs.`);
    const left = result.unreached.length;
    if (left) console.log(`${left} ${left === 1 ? "method uses" : "methods use"} tables, but no API leads there. The page lists them.`);
    console.log(`Open ${resolve(out)}`);
    return 0;
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
}
process.exitCode = run();
