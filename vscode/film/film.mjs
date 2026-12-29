// node vscode/film/film.mjs OUT: installs laravel-map.vsix in an empty VS Code, uses it with the mouse, and films that.
// It needs Linux with Xvfb, ffmpeg and xdotool. See .github/workflows/pictures.yml.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import puppeteer from "puppeteer-core";

const [W, H] = [1440, 810], out = resolve(process.argv[2] ?? "pictures"), code = process.env.VSCODE_PATH;
const temp = mkdtempSync(join(tmpdir(), "film-")), project = join(temp, "clinic"), wait = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(out, { recursive: true });
cpSync(new URL("../../test/clinic", import.meta.url), project, { recursive: true });
const dirs = [`--user-data-dir=${join(temp, "user")}`, `--extensions-dir=${join(temp, "extensions")}`];
mkdirSync(join(temp, "user/User"), { recursive: true });
writeFileSync(join(temp, "user/User/settings.json"), JSON.stringify({ "workbench.colorTheme": process.env.THEME ?? "Default Dark Modern", "workbench.startupEditor": "none", "window.titleBarStyle": "custom", "window.commandCenter": false, "workbench.layoutControl.enabled": false,
  "security.workspace.trust.enabled": false, "update.mode": "none", "telemetry.telemetryLevel": "off", "workbench.tips.enabled": false, "workbench.secondarySideBar.defaultVisibility": "hidden", "chat.disableAIFeatures": true, "extensions.ignoreRecommendations": true, "git.enabled": false, "editor.minimap.enabled": false }));
console.log(execFileSync(join(code, "bin/code"), [...dirs, "--install-extension", resolve("laravel-map.vsix")], { encoding: "utf8" }));

const app = spawn(join(code, "code"), [project, ...dirs, "--no-sandbox", "--disable-gpu", "--skip-welcome", "--skip-release-notes", "--remote-debugging-port=9333", "--force-device-scale-factor=1"], { stdio: "ignore" });
const x = (...given) => spawnSync("xdotool", given.map(String), { encoding: "utf8" }).stdout?.trim();
const still = (name) => spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "x11grab", "-draw_mouse", "0", "-video_size", `${W}x${H}`, "-i", process.env.DISPLAY, "-frames:v", "1", join(out, name)]);
async function until(what, find, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(200)) { try { const found = await find(); if (found) return found; } catch { /* not there yet */ } }
  throw new Error(`${what} did not come`);
}
let at = [W / 2, H / 2];
/** The pointer goes there as a hand would, so that a reader can follow it. */
async function to(point, ms = 550) {
  const from = at, steps = Math.round(ms / 16);
  for (let i = 1; i <= steps; i++) { const t = i / steps, s = t * t * (3 - 2 * t); x("mousemove", Math.round(from[0] + (point[0] - from[0]) * s), Math.round(from[1] + (point[1] - from[1]) * s)); await wait(12); }
  at = point;
}
const click = async (point) => { await to(point); await wait(180); x("click", 1); };
const middle = async (handle, dx = 0.5) => { const b = await handle.boundingBox(); return b && b.width ? [b.x + b.width * dx, b.y + b.height / 2] : null; };

let film;
try {
  const browser = await until("VS Code", () => puppeteer.connect({ browserURL: "http://127.0.0.1:9333", defaultViewport: null }));
  const page = await until("its window", async () => (await browser.pages()).find((p) => p.url().includes("workbench")));
  const id = await until("the window", () => x("search", "--onlyvisible", "--class", "code").split("\n").at(-1));
  x("windowmove", id, 0, 0); x("windowsize", id, W, H);
  const icon = await until("the icon", () => page.$('.activitybar [aria-label^="Laravel Map"]'));
  await wait(3000);
  const row = (name) => until(name, () => page.$(`.monaco-list-row[aria-label*="${name}"]`));
  const map = () => until("the map", async () => { for (const f of browser.targets().length ? page.frames() : []) if (await f.$(".flow, .canvas").catch(() => null)) return f; }, 30);

  film = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "x11grab", "-framerate", "15", "-video_size", `${W}x${H}`, "-i", process.env.DISPLAY, "-c:v", "libx264", "-crf", "12", "-preset", "ultrafast", join(out, "film.mp4")], { stdio: ["pipe", "ignore", "inherit"] });
  await wait(700);
  await click(await middle(icon));
  await wait(900);
  await click(await middle(await row("InvoiceController"), 0.3));
  await wait(700);
  await click(await middle(await row("GET /api/invoices"), 0.3));
  const frame = await map();
  await wait(1600);
  still("api.png");
  const main = await frame.$("main");
  await to(await middle(main), 500);
  for (let i = 0; i < 4; i++) { x("click", 5); await wait(170); }
  await wait(1700);
  still("steps.png");
  await page.hover(".pane-header").catch(() => {});
  await click(await middle(await until("the button", () => page.$('.pane-header [aria-label^="Show Diagram of All Tables"], .title-actions [aria-label^="Show Diagram of All Tables"]'))));
  await wait(2600);
  still("diagram.png");
  film.stdin.write("q");
  await new Promise((r) => film.on("exit", r));
  film = null;
  console.log("done");
  await browser.disconnect();
} catch (error) {
  console.error(error);
  still("failed.png");
  process.exitCode = 1;
} finally {
  film?.kill("SIGINT");
  app.kill();
}
