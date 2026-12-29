// Puts the extension and everything it needs into vscode/dist and vscode/page.
import { build } from "esbuild";
import { copyFileSync, cpSync, readFileSync, writeFileSync } from "node:fs";

process.chdir(import.meta.dirname);
await build({ absWorkingDir: import.meta.dirname, entryPoints: { extension: "./extension.ts", worker: "./worker.ts" }, outdir: "dist", outExtension: { ".js": ".cjs" }, bundle: true, platform: "node", format: "cjs", target: "node20",
  external: ["vscode"], minifySyntax: true, legalComments: "inline", logLevel: "warning",
  define: { "import.meta.url": "hereUrl" }, banner: { js: "const hereUrl = require('node:url').pathToFileURL(__filename).href;" } });
cpSync("../page", "page", { recursive: true, filter: (path) => !path.endsWith(".d.ts") });
copyFileSync("../LICENSE", "LICENSE");
writeFileSync("THIRD-PARTY.md", `# Software in this extension\n\n## php-parser (BSD-3-Clause)\n\n${readFileSync("../node_modules/php-parser/LICENSE", "utf8")}\n\n## Diagram of SchemaViz (Apache-2.0)\n\npage/erd.js and page/layout.js come from https://github.com/Chrisyesaya/schemaviz and were changed. See LICENSE.\n\n## Names of tables, from doctrine/inflector (MIT)\n\n${readFileSync("../licenses/doctrine-inflector.txt", "utf8")}`);
