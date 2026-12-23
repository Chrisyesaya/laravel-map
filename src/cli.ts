import { writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { analyze } from "./analyze.ts";
import { page } from "./page.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string", short: "o", default: "laravel-map.html" }, json: { type: "boolean", default: false }, name: { type: "string" } } });
if (positionals.length !== 1) {
  console.error("Usage: node src/cli.ts LARAVEL_FOLDER [--out FILE.html] [--name NAME] [--json]");
  process.exit(2);
}
try {
  const root = resolve(positionals[0]), result = analyze(root, values.name ?? basename(root));
  if (values.json) console.log(JSON.stringify(result, null, 2));
  else {
    writeFileSync(values.out, page(result, root.replaceAll("\\", "/")));
    const unsure = result.apis.filter((a) => a.unsure).length;
    console.log(`${result.apis.length} APIs, ${result.tables.length} tables. ${unsure} APIs have a part that is not certain. ${result.problems.length} problems while reading.`);
    console.log(`Open ${resolve(values.out)}`);
  }
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
