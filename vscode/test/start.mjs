// node vscode/test/start.mjs [folder of the extension, or laravel-map.vsix]: tests it in a VS Code with its own, empty
// settings. A .vsix is installed there first, as a user would do it. The one that you use, with its extensions and windows, is not touched.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const code = process.env.VSCODE_PATH ?? join(process.env.LOCALAPPDATA ?? "", "Programs/Microsoft VS Code/Code.exe");
const here = import.meta.dirname, temp = mkdtempSync(join(tmpdir(), "laravel map ")), report = join(temp, "report.txt");
cpSync(resolve(here, "../../test/shop"), join(temp, "my shop"), { recursive: true });
const env = { ...process.env, LARAVEL_MAP_REPORT: report };
for (const name of Object.keys(env)) if (/^(ELECTRON_|VSCODE_)/.test(name)) delete env[name];
const own = [`--user-data-dir=${join(temp, "user")}`, `--extensions-dir=${join(temp, "extensions")}`];
let extension = resolve(process.argv[2] ?? join(here, ".."));
if (extension.endsWith(".vsix")) {
  const windows = process.platform === "win32", quoted = (s) => (windows ? `"${s}"` : s);
  const installed = spawnSync(quoted(join(dirname(code), "bin", windows ? "code.cmd" : "code")), [...own, "--install-extension", extension].map(quoted), { env, shell: windows, encoding: "utf8", timeout: 90_000 });
  console.log(installed.stdout, installed.stderr);
  if (installed.status !== 0) process.exit(1);
  // VS Code only runs tests next to an extension that is being developed. This one is empty, so what is tested is the installed one.
  extension = join(temp, "nothing");
  mkdirSync(extension);
  writeFileSync(join(extension, "package.json"), JSON.stringify({ name: "nothing", publisher: "test", version: "0.0.1", engines: { vscode: "*" } }));
}
const { status } = spawnSync(code, [join(temp, "my shop"), `--extensionDevelopmentPath=${extension}`, `--extensionTestsPath=${join(here, "run.cjs")}`, ...own,
  ...(process.platform === "linux" ? ["--no-sandbox", "--disable-gpu"] : []), "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--disable-updates", "--disable-telemetry"], { env, timeout: 90_000, stdio: "ignore" });
console.log(existsSync(report) ? readFileSync(report, "utf8") : "VS Code did not run the tests.");
try { rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* Windows may still hold a file */ }
process.exit(status ?? 1);
