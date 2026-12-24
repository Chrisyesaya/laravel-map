import { statSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { analyze } from "./analyze.ts";
import { page } from "./page.ts";

const USAGE = `Usage: node src/cli.ts LARAVEL_FOLDER [options]

  --out, -o FILE   where to write the page (laravel-map.html)
  --name NAME      the name of the project in the page (the name of its folder)
  --links          let file names open in VS Code; this writes the full path of the folder into the page
  --json           print the result as JSON instead of writing a page
  --help, -h       show this text`;

function run(): number {
  let given;
  try {
    given = parseArgs({ allowPositionals: true, options: { out: { type: "string", short: "o", default: "laravel-map.html" }, json: { type: "boolean", default: false }, name: { type: "string" }, links: { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false } } });
  } catch (error) {
    console.error(`${(error as Error).message.split(". ")[0]}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = given;
  if (values.help) { console.log(USAGE); return 0; }
  if (positionals.length !== 1) { console.error(USAGE); return 2; }
  const root = resolve(positionals[0]);
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) { console.error(`${root} is not a folder.`); return 1; }
  try {
    const result = analyze(root, values.name ?? basename(root));
    if (values.json) { process.stdout.write(`${JSON.stringify(result, null, 2)}\n`); return 0; }
    writeFileSync(values.out, page(result, values.links ? root.replaceAll("\\", "/") : null));
    const unsure = result.apis.filter((a) => a.unsure).length;
    console.log(`${result.apis.length} APIs, ${result.tables.length} tables. ${unsure} APIs have a part that is not certain. ${result.problems.length} problems while reading.`);
    for (const p of result.problems.slice(0, 10)) console.log(`  ${p.file}:${p.line} ${p.text}`);
    if (result.problems.length > 10) console.log(`  and ${result.problems.length - 10} more, listed in the page`);
    const left = result.unreached.length;
    if (left) console.log(`${left} ${left === 1 ? "method uses" : "methods use"} tables, but no API leads there. The page lists them.`);
    console.log(`Open ${resolve(values.out)}`);
    return 0;
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
}
process.exitCode = run();
