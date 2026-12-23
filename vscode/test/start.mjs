// node vscode/test/start.mjs [folder of the extension]: tests the built extension in a VS Code with its own, empty
// settings. The one that you use, with its extensions and windows, is not touched.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const code = process.env.VSCODE_PATH ?? join(process.env.LOCALAPPDATA ?? "", "Programs/Microsoft VS Code/Code.exe");
const here = import.meta.dirname, temp = mkdtempSync(join(tmpdir(), "laravel map ")), report = join(temp, "report.txt");
cpSync(resolve(here, "../../test/shop"), join(temp, "my shop"), { recursive: true });
const env = { ...process.env, LARAVEL_MAP_REPORT: report };
for (const name of Object.keys(env)) if (/^(ELECTRON_|VSCODE_)/.test(name)) delete env[name];
const { status } = spawnSync(code, [join(temp, "my shop"), `--extensionDevelopmentPath=${resolve(process.argv[2] ?? join(here, ".."))}`, `--extensionTestsPath=${join(here, "run.cjs")}`, `--user-data-dir=${join(temp, "user")}`, `--extensions-dir=${join(temp, "extensions")}`,
  ...(process.platform === "linux" ? ["--no-sandbox", "--disable-gpu"] : []), "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--disable-updates", "--disable-telemetry"], { env, timeout: 90_000, stdio: "ignore" });
console.log(existsSync(report) ? readFileSync(report, "utf8") : "VS Code did not run the tests.");
try { rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* Windows may still hold a file */ }
process.exit(status ?? 1);
