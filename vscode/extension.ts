import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import type { Api, Result } from "../src/analyze.ts";
import { many, say, speak, spoken } from "../page/words.js";
import { page } from "../src/page.ts";
import type { Told } from "./worker.ts";

/** What the map shows: one API or one table. */
type Place = { api: string } | { table: string } | { diagram: true };
type Item = { kind: "group"; name: string; apis: Api[] } | { kind: "api"; api: Api; group: string } | { kind: "table"; table: Result["tables"][number]; uses: number };

const own = (api: Api): Api["tables"] => api.tables.filter((t) => !t.middleware);
const isLaravel = (folder: string): boolean => existsSync(join(folder, "composer.json")) && existsSync(join(folder, "routes"));

const STOPPED = "Reading was stopped. This is the map from before it. Changes are not read until you choose Read Project Again.";

/** Laravel projects in the open folders, or one level below, such as "backend" next to "frontend". */
function findProjects(): string[] {
  const found: string[] = [];
  for (const { uri } of vscode.workspace.workspaceFolders ?? []) {
    if (uri.scheme !== "file") continue;
    if (isLaravel(uri.fsPath)) { found.push(uri.fsPath); continue; }
    let children: string[] = [];
    try { children = readdirSync(uri.fsPath, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== "node_modules" && e.name !== "vendor").map((e) => join(uri.fsPath, e.name)); } catch { /* the folder is gone */ }
    found.push(...children.filter(isLaravel));
  }
  return found;
}

/** A step that adds something to a table whose name is not known, such as an API token. */
const addsUnnamed = (steps: Api["steps"]): boolean => steps.some((s) => (s.kind === "create" && !s.table) || addsUnnamed(s.steps ?? []));

function summary(api: Api): string {
  const changed = own(api).filter((t) => t.write.length || t.actions.includes("delete")).map((t) => t.name), indonesian = spoken() === "id";
  const names = changed.length > 2 ? many(changed.length, "table") : changed.join(indonesian ? " dan " : " and ");
  const first = changed.length ? `${indonesian ? "mengubah" : "changes"} ${names}, ` : addsUnnamed(api.steps) ? say("adds to a table without a known name, ") : "";
  return `${first}${indonesian ? "memakai" : "uses"} ${many(own(api).length, "table")}`;
}

class Tree implements vscode.TreeDataProvider<Item> {
  private changed = new vscode.EventEmitter<void>();
  onDidChangeTreeData = this.changed.event;
  roots: Item[] = [];
  private groups = new Map<string, Item>();
  private items = new Map<string, Item>();

  set(roots: Item[]): void {
    this.roots = roots;
    this.groups.clear();
    this.items.clear();
    for (const item of roots) {
      if (item.kind === "group") { this.groups.set(item.name, item); for (const api of item.apis) this.items.set(api.id, { kind: "api", api, group: item.name }); }
      else if (item.kind === "table") this.items.set(item.table.name, item);
    }
    this.changed.fire();
  }

  item(id: string): Item | undefined { return this.items.get(id); }
  getChildren(item?: Item): Item[] { return !item ? this.roots : item.kind === "group" ? item.apis.map((a) => this.items.get(a.id)!) : []; }
  getParent(item: Item): Item | undefined { return item.kind === "api" ? this.groups.get(item.group) : undefined; }

  getTreeItem(item: Item): vscode.TreeItem {
    if (item.kind === "group") {
      const node = new vscode.TreeItem(say(item.name), vscode.TreeItemCollapsibleState.Collapsed);
      node.id = `group ${item.name}`;
      node.description = String(item.apis.length);
      return node;
    }
    const place: Place = item.kind === "api" ? { api: item.api.id } : { table: item.table.name };
    const node = new vscode.TreeItem(item.kind === "api" ? item.api.id : item.table.name);
    node.id = item.kind === "api" ? `api ${item.api.id}` : `table ${item.table.name}`;
    node.command = { command: "laravelMap.open", title: say("Open Map"), arguments: [place] };
    if (item.kind === "api") {
      const writes = own(item.api).some((t) => t.write.length || t.actions.includes("delete")) || addsUnnamed(item.api.steps);
      node.iconPath = new vscode.ThemeIcon(writes ? "edit" : "eye");
      node.description = item.api.unsure ? say("partly uncertain") : "";
      node.tooltip = `${item.api.id}\n${item.api.handler}\n${summary(item.api)}`;
    } else {
      node.iconPath = new vscode.ThemeIcon("table");
      node.description = many(item.uses, "API");
      node.tooltip = `${item.table.name}${item.table.place ? ` (${item.table.place})` : ""}\n${many(item.table.columns.length, "column")}`;
    }
    return node;
  }
}

export class LaravelMap implements vscode.CodeLensProvider, vscode.Disposable {
  root: string | null = null;
  result: Result | null = null;
  panel: vscode.WebviewPanel | null = null;
  /** The last place that the map reported to show. */
  shown: Place | null = null;
  /** The place that was asked for last. The page may not have shown it yet. */
  private wanted: Place | null = null;
  /** The page has started, and hears messages. */
  private ready = false;
  /** The last problem while reading, for messages and tests. */
  error: string | null = null;
  private worker: Worker | null = null;
  private timer: NodeJS.Timeout | undefined;
  /** A file changed while the project was being read, so one more reading has to follow. */
  private again = false;
  /** Stopped by hand. Nothing is read until that is asked for. */
  private stopped = false;
  /** Of everything that the map which is there was made from. */
  private digest: string | null = null;
  private lensesChanged = new vscode.EventEmitter<void>();
  onDidChangeCodeLenses = this.lensesChanged.event;
  private apis = new Tree();
  private tables = new Tree();
  private apiView = vscode.window.createTreeView("laravelMap.apis", { treeDataProvider: this.apis, showCollapseAll: true });
  private tableView = vscode.window.createTreeView("laravelMap.tables", { treeDataProvider: this.tables });
  private log = vscode.window.createOutputChannel("Laravel Map");
  private context: vscode.ExtensionContext;

  constructor(context: vscode.ExtensionContext) { this.context = context; }

  // -- reading the project ------------------------------------------------------
  async start(): Promise<void> {
    const projects = findProjects(), last = this.context.workspaceState.get<string>("project");
    const root = projects.find((p) => p === last) ?? projects[0] ?? null;
    if (root !== this.root) { this.panel?.dispose(); this.result = null; this.apis.set([]); this.tables.set([]); }
    this.root = root;
    if (root) await this.read();
    else { this.stop(); await this.state("none"); this.apiView.description = ""; this.apiView.message = undefined; this.lensesChanged.fire(); }
  }

  private state(value: string): Thenable<unknown> { return vscode.commands.executeCommand("setContext", "laravelMap.state", value); }

  private stop(): void { clearTimeout(this.timer); this.again = false; void this.worker?.terminate(); this.busy(null); }

  private busy(worker: Worker | null): void { this.worker = worker; void vscode.commands.executeCommand("setContext", "laravelMap.reading", Boolean(worker)); }

  /** The command to stop reading, for a project that takes long. */
  async halt(): Promise<void> {
    if (!this.worker) return;
    this.stop();
    this.stopped = true;
    if (!this.result) await this.state("stopped"); // what was read before stays
    this.apiView.message = this.result ? say(STOPPED) : undefined;
  }

  progress(done: number, all: number): void { this.apiView.message = say(`Reading ${basename(this.root!)}: ${done} of ${all} ${all === 1 ? "API" : "APIs"}`); }

  /** Reads the project. After a change, following the APIs is left out when it changed nothing that they are made from. */
  async read(changed = false): Promise<void> {
    if (!this.root) return;
    this.stop();
    this.stopped = false;
    if (!this.result) { await this.state("reading"); this.apiView.message = say(`Reading ${basename(this.root)}`); }
    this.stop(); // another reading may have begun meanwhile
    const root = this.root, begin = Date.now();
    // Most of what the reading makes is thrown away at once. With more room for that, a very large project takes a fifth less time.
    const worker = new Worker(join(this.context.extensionPath, "dist", "worker.cjs"), { workerData: { root, name: basename(root), last: changed && this.result && !this.error ? this.digest : null }, resourceLimits: { maxYoungGenerationSizeMb: 192 } });
    this.busy(worker);
    const done = new Promise<Extract<Told, { result: Result } | { same: true }> | null>((finish, fail) => {
      worker.on("message", (told: Told) => { if (!("done" in told)) finish(told); else if (this.worker === worker) this.progress(told.done, told.all); });
      worker.once("error", fail);
      worker.once("exit", () => finish(null)); // a newer reading has replaced this one
    });
    let told: Awaited<typeof done>;
    try {
      told = await vscode.window.withProgress({ location: { viewId: "laravelMap.apis" } }, () => done);
    } catch (error) {
      if (this.worker !== worker) return;
      this.busy(null);
      this.error = (error as Error).message;
      this.log.appendLine(this.error);
      if (!this.result) await this.state("failed"); // what was read before stays
      this.apiView.message = this.result ? say("The last change could not be read. This is the map from before it.") : undefined;
      if (this.again) void this.read(true);
      return;
    }
    if (!told || this.worker !== worker) return;
    this.busy(null);
    this.error = null;
    if ("same" in told) { this.tell(this.result!); if (this.again) void this.read(true); return; }
    const { result } = told;
    this.digest = told.digest;
    this.result = result;
    this.fill(result);
    await this.state("ready");
    this.log.appendLine(`${root}: ${many(result.apis.length, "API")}, ${many(result.tables.length, "table")}, ${Date.now() - begin} ms`);
    for (const p of result.problems) this.log.appendLine(`  ${p.file}:${p.line} ${p.text}`);
    if (result.unreached.length) this.log.appendLine(`${many(result.unreached.length, "method")} with tables that no API leads to:`);
    for (const u of result.unreached) this.log.appendLine(`  ${u.file}:${u.line} ${u.name}`);
    if (this.again) void this.read(true);
  }

  private fill(result: Result): void {
    const groups = new Map<string, Api[]>();
    for (const api of result.apis) { const name = api.handler.includes("@") ? api.handler.split("@")[0] : "Routes without a controller"; groups.set(name, [...(groups.get(name) ?? []), api]); }
    this.apis.set([...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, apis]) => ({ kind: "group", name, apis })));
    const uses = (name: string) => result.apis.filter((a) => own(a).some((t) => t.name === name)).length;
    this.tables.set(result.tables.map((table) => ({ kind: "table" as const, table, uses: uses(table.name) })).sort((a, b) => b.uses - a.uses || a.table.name.localeCompare(b.table.name)));
    this.apiView.description = result.project;
    this.tell(result);
    this.lensesChanged.fire();
    if (this.panel) this.render();
  }

  /** The line above the list. */
  private tell(result: Result): void {
    const { length } = result.problems;
    this.apiView.message = length ? say(`${length} ${length === 1 ? "place" : "places"} could not be read. See Output, Laravel Map.`) : result.apis.length ? undefined : say("No API was found in the routes folder.");
  }

  /** A file was saved here, or changed by another program, such as a switch to another branch. */
  touched(path: string): void {
    if (!this.root || !path.endsWith(".php") || this.outside(path) || /[\\/](vendor|storage|node_modules)[\\/]/.test(path.slice(this.root.length)) || !vscode.workspace.getConfiguration("laravelMap").get("readOnSave")) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.follow(), 400);
  }

  /** Reads after a change. A reading that goes on is not thrown away: on a large project none would ever end. */
  follow(): void { if (this.stopped) return; if (this.worker) this.again = true; else void this.read(true); }

  private outside(path: string): boolean { const way = relative(this.root!, path); return way.startsWith("..") || isAbsolute(way); }

  // -- the map --------------------------------------------------------------------
  open(place?: Place): void {
    if (!this.result) { void this.explain(); return; }
    if (place) this.wanted = place;
    if (this.panel) {
      this.panel.reveal(undefined, true);
      if (place && this.ready) void this.panel.webview.postMessage(place);
      return;
    }
    const beside = vscode.window.activeTextEditor && !(place && "diagram" in place) ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;
    this.panel = vscode.window.createWebviewPanel("laravelMap", "Laravel Map", { viewColumn: beside, preserveFocus: true }, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
    this.panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, "media", "icon.png");
    this.panel.onDidDispose(() => { this.maximized = false; void this.widen(false); this.panel = null; this.shown = null; this.wanted = null; });
    this.panel.webview.onDidReceiveMessage((m) => void this.receive(m));
    this.render();
  }

  /** Why there is no map yet, with the way to get one. */
  private async explain(): Promise<void> {
    if (!this.root) { void vscode.window.showInformationMessage(say("No Laravel project is open.")); return; }
    if (this.worker) { void vscode.window.showInformationMessage(say("The project is still being read. The side bar of Laravel Map shows how far it is.")); return; }
    const read = say("Read Project");
    if (await vscode.window.showInformationMessage(say(this.stopped ? "Reading was stopped, so there is no map yet." : "The project could not be read. See Output, Laravel Map."), read) === read) await this.read();
  }

  private render(): void {
    this.ready = false;
    this.panel!.webview.html = page(this.result!, null, { nonce: randomBytes(16).toString("hex"), open: this.wanted }, spoken());
  }

  async receive(message: { show?: Place; file?: string; line?: number; wide?: boolean }): Promise<void> {
    if (message.show) {
      const first = !this.ready, asked = this.wanted;
      this.ready = true;
      if (first && asked && this.has(asked) && JSON.stringify(asked) !== JSON.stringify(message.show)) { void this.panel?.webview.postMessage(asked); return; } // asked for while the page was starting
      this.shown = this.wanted = message.show;
      if ("diagram" in message.show) { if (this.panel) this.panel.title = say("All tables"); return; }
      const id = "api" in message.show ? message.show.api : message.show.table, [view, tree] = "api" in message.show ? [this.apiView, this.apis] : [this.tableView, this.tables];
      if (this.panel) this.panel.title = id;
      const item = tree.item(id);
      if (item && view.visible) await view.reveal(item, { select: true, focus: false });
    } else if (typeof message.wide === "boolean") {
      await this.widen(message.wide);
    } else if (typeof message.file === "string") await this.show(message.file, Number(message.line) || 1);
  }

  /** The map over the whole editor, next to the lists, so that another API or table can still be picked. */
  private async widen(on: boolean): Promise<void> {
    if (on === this.wide) return;
    this.wide = on;
    const run = (name: string) => vscode.commands.executeCommand(`workbench.${name}`);
    if (on) this.panel?.reveal(undefined, false);
    if (on ? vscode.window.tabGroups.all.length > 1 : this.maximized) { await run("action.toggleMaximizeEditorGroup"); this.maximized = on; }
    if (on) await run("action.closePanel");
  }
  private wide = false;
  private maximized = false;

  private has(place: Place): boolean { if ("diagram" in place) return true; return Boolean("api" in place ? this.apis.item(place.api) : this.tables.item(place.table)); }

  /** Opens the code next to the map, never on top of it. */
  async show(file: string, line: number): Promise<void> {
    if (!this.root) return;
    const path = resolve(this.root, file);
    if (this.outside(path)) return;
    const map = this.panel?.viewColumn, open = vscode.window.visibleTextEditors.find((e) => e.viewColumn && e.viewColumn !== map);
    const column = open?.viewColumn ?? (map === vscode.ViewColumn.One ? vscode.ViewColumn.Beside : vscode.ViewColumn.One);
    try {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path)), at = document.lineAt(Math.min(line, document.lineCount) - 1).range;
      const editor = await vscode.window.showTextDocument(document, { viewColumn: column, selection: new vscode.Range(at.start, at.start) });
      editor.revealRange(at, vscode.TextEditorRevealType.InCenter);
    } catch { void vscode.window.showWarningMessage(say(`${file} could not be opened. Was it moved? Read the project again.`)); }
  }

  // -- above the methods ------------------------------------------------------------
  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!this.root || !this.result || this.outside(document.fileName) || !vscode.workspace.getConfiguration("laravelMap").get("codeLens")) return [];
    const file = relative(this.root, document.fileName).replaceAll("\\", "/");
    return this.result.apis.filter((a) => a.target?.file === file).map((api) => {
      const line = Math.min(api.target!.line, document.lineCount) - 1;
      return new vscode.CodeLens(new vscode.Range(line, 0, line, 0), { title: `${api.id}: ${summary(api)}`, tooltip: say("Show in Laravel Map"), command: "laravelMap.open", arguments: [{ api: api.id }] });
    });
  }

  // -- other commands -----------------------------------------------------------------
  async find(): Promise<void> {
    if (!this.result) { this.open(); return; }
    const picks: (vscode.QuickPickItem & { place?: Place })[] = [
      { label: say("APIs"), kind: vscode.QuickPickItemKind.Separator },
      ...this.result.apis.map((a) => ({ label: a.id, description: a.handler, detail: own(a).map((t) => t.name).join(", "), place: { api: a.id } })),
      { label: say("Tables"), kind: vscode.QuickPickItemKind.Separator },
      ...this.result.tables.map((t) => ({ label: t.name, description: t.place, detail: t.columns.map((c) => c.name).join(", "), place: { table: t.name } })),
    ];
    const pick = await vscode.window.showQuickPick(picks, { placeHolder: say("Address, controller, table or column"), matchOnDescription: true, matchOnDetail: true });
    if (pick?.place) this.open(pick.place);
  }

  async export(): Promise<void> {
    if (!this.result || !this.root) { this.open(); return; }
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(join(this.root, "..", `${this.result.project}-map.html`)), filters: { HTML: ["html"] }, title: say("The page contains parts of your code") });
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, Buffer.from(page(this.result, null, undefined, spoken())));
    const open = say("Open in Browser");
    if (await vscode.window.showInformationMessage(say("The map was saved. It contains parts of your code, so share it with care."), open) === open) await vscode.env.openExternal(target);
  }

  async choose(): Promise<void> {
    const projects = findProjects();
    if (!projects.length) { void vscode.window.showInformationMessage(say("No Laravel project is open.")); return; }
    const pick = await vscode.window.showQuickPick(projects.map((p) => ({ label: basename(p), description: p })), { placeHolder: say("Laravel project") });
    if (!pick) return;
    await this.context.workspaceState.update("project", pick.description);
    await this.start();
  }

  /** The command to pick a language. The setting is kept for all projects. */
  async pickLanguage(): Promise<void> {
    const pick = await vscode.window.showQuickPick([{ label: "English", key: "en" }, { label: "Bahasa Indonesia", key: "id" }].map((l) => ({ ...l, description: l.key === spoken() ? "✓" : "" })), { placeHolder: "Language / Bahasa" });
    if (pick) await vscode.workspace.getConfiguration("laravelMap").update("language", pick.key, vscode.ConfigurationTarget.Global);
  }

  /** The language of the setting, in everything that is shown. The project is not read again for it. */
  translate(): void {
    speak(vscode.workspace.getConfiguration("laravelMap").get("language"));
    if (!this.result) return;
    const { apis, tables } = this, stopped = this.stopped && this.apiView.message;
    apis.set(apis.roots);
    tables.set(tables.roots);
    this.tell(this.result);
    if (stopped) this.apiView.message = say(STOPPED);
    this.lensesChanged.fire();
    if (this.panel) { this.wanted = this.shown ?? this.wanted; this.render(); }
  }

  refreshLenses(): void { this.lensesChanged.fire(); }

  dispose(): void { this.stop(); this.panel?.dispose(); this.apiView.dispose(); this.tableView.dispose(); this.log.dispose(); }
}

export function activate(context: vscode.ExtensionContext): LaravelMap {
  const map = new LaravelMap(context), command = (name: string, run: (...given: never[]) => unknown) => vscode.commands.registerCommand(`laravelMap.${name}`, run);
  const watcher = vscode.workspace.createFileSystemWatcher("**/*.php");
  context.subscriptions.push(
    map,
    command("open", (place?: Place) => map.open(place)), command("diagram", () => map.open({ diagram: true })), command("find", () => map.find()), command("export", () => map.export()), command("choose", () => map.choose()), command("language", () => map.pickLanguage()),
    command("stop", () => map.halt()), command("refresh", () => (map.root ? map.read() : map.start())),
    vscode.languages.registerCodeLensProvider({ scheme: "file", pattern: "**/*.php" }, map),
    watcher, watcher.onDidChange((u) => map.touched(u.fsPath)), watcher.onDidCreate((u) => map.touched(u.fsPath)), watcher.onDidDelete((u) => map.touched(u.fsPath)),
    vscode.workspace.onDidSaveTextDocument((d) => map.touched(d.fileName)),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void map.start()),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("laravelMap.codeLens")) map.refreshLenses(); if (e.affectsConfiguration("laravelMap.language")) map.translate(); }),
  );
  map.translate();
  void map.start();
  return map;
}
