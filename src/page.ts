// One HTML file with everything in it. It loads nothing from the network.
import { readFileSync } from "node:fs";
import type { Result } from "./analyze.ts";

const read = (name: string): string => readFileSync(new URL(`../page/${name}`, import.meta.url), "utf8");
/** The scripts share one scope, so their imports and exports are not needed. */
const plain = (code: string): string => code.replace(/^import .*$/gm, "").replace(/^export /gm, "");

export function page(result: Result, root: string | null, editor?: { nonce: string; open: unknown }): string {
  const data = JSON.stringify({ ...result, root, open: editor?.open }).replaceAll("<", "\\u003c");
  const script = ["layout.js", "erd.js", "app.js"].map((f) => plain(read(f))).join("\n");
  const title = result.project.replace(/[<&]/g, "");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${editor ? `'nonce-${editor.nonce}'` : "'unsafe-inline'"}; style-src 'unsafe-inline'">
<title>${title} · Laravel map</title>
<style>${read("style.css")}</style>
</head>
<body>
<script type="application/json" id="data">${data}</script>
<script type="module"${editor ? ` nonce="${editor.nonce}"` : ""}>${script}</script>
</body>
</html>
`;
}
