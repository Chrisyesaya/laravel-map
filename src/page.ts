// One HTML file with everything in it. It loads nothing from the network.
import { readFileSync } from "node:fs";
import type { Result } from "./analyze.ts";
import type { Step } from "./flow.ts";

const read = (name: string): string => readFileSync(new URL(`../page/${name}`, import.meta.url), "utf8");
/** The scripts share one scope, so their imports and exports are not needed. */
const plain = (code: string): string => code.replace(/^import .*$/gm, "").replace(/^export /gm, "");

/** Each step once, with numbers in place of its inner steps. In a large project most steps belong to helpers
 * that many APIs call, so that this is a small part of writing them all out. */
function shared(result: Result): object {
  const steps: object[] = [], parts: object[] = [], byPart = new Map<string, number>(), byStep = new Map<Step, number>(), byText = new Map<string, number>();
  const number = (step: Step): number => {
    const known = byStep.get(step);
    if (known !== undefined) return known;
    const built = step.built?.map((p) => { const key = JSON.stringify(p), at = byPart.get(key) ?? parts.push(p) - 1; byPart.set(key, at); return at; });
    const flat = { ...step, built, steps: step.steps?.map(number) }, text = JSON.stringify(flat), index = byText.get(text) ?? steps.push(flat) - 1;
    byText.set(text, index);
    byStep.set(step, index);
    return index;
  };
  return { ...result, apis: result.apis.map((a) => ({ ...a, steps: a.steps.map(number) })), steps, parts };
}

export function page(result: Result, root: string | null, editor?: { nonce: string; open: unknown }, /** The language that the page begins with, "en" or "id". */ language = "en"): string {
  const data = JSON.stringify({ ...shared(result), root, open: editor?.open, language }).replaceAll("<", "\\u003c");
  const script = ["words.js", "layout.js", "erd.js", "app.js"].map((f) => plain(read(f))).join("\n");
  const title = result.project.replace(/[<&]/g, "");
  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${editor ? `'nonce-${editor.nonce}'` : "'unsafe-inline'"}; style-src 'unsafe-inline'">
<title>${title} · Laravel Map</title>
<style>${read("style.css")}</style>
</head>
<body>
<script type="application/json" id="data">${data}</script>
<script type="module"${editor ? ` nonce="${editor.nonce}"` : ""}>${script}</script>
</body>
</html>
`;
}
