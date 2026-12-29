// Runs inside VS Code, started by test/start.mjs with a copy of test/shop as the open folder.
const assert = require("node:assert/strict");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

const until = async (what, check) => { for (let i = 0; i < 300; i++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`Waited in vain: ${what}`); };

const tests = {
  async "the project is found and read"(map) {
    await until("the result", () => map.result);
    assert.equal(map.result.apis.length, 18);
    assert.ok(!map.apiView.message);
    assert.equal(map.apis.roots.flatMap((g) => g.apis).length, 18);
    assert.equal(map.tables.roots.length, 12);
    const login = map.apis.getTreeItem(map.apis.item("POST /api/login")); // it adds a token, to a table that the project does not name
    assert.match(login.tooltip, /adds to a table without a known name, uses 1 table$/);
    assert.equal(login.iconPath.id, "edit");
  },
  async "opening a map reports the place, and the page works under its content policy"(map) {
    await vscode.commands.executeCommand("laravelMap.open", { api: "GET /api/legacy" });
    await until("the page", () => map.shown?.api === "GET /api/legacy");
    assert.equal(map.panel.title, "GET /api/legacy");
  },
  async "an open map moves to another place"(map) {
    const { panel } = map;
    await vscode.commands.executeCommand("laravelMap.open", { table: "sessions" });
    await until("the table", () => map.shown?.table === "sessions");
    assert.equal(map.panel, panel);
  },
  async "the diagram takes the whole editor, and gives it back"(map) {
    const commands = await vscode.commands.getCommands(true), groups = vscode.window.tabGroups.all.length;
    assert.ok(commands.includes("workbench.action.toggleMaximizeEditorGroup"));
    await map.receive({ wide: true });
    await map.receive({ wide: false });
    assert.equal(vscode.window.tabGroups.all.length, groups);
  },
  async "the diagram of all tables has a button of its own"(map) {
    const before = map.shown;
    await vscode.commands.executeCommand("laravelMap.diagram");
    await until("the diagram", () => map.shown?.diagram && map.wide);
    assert.equal(map.panel.title, "All tables");
    await map.receive({ wide: false });
    await vscode.commands.executeCommand("laravelMap.open", before);
    await until("the table again", () => map.shown?.table === before.table);
  },
  async "a step opens its line next to the map"(map) {
    const step = map.result.apis.find((a) => a.id === "GET /api/legacy").steps.find((s) => s.table);
    await map.receive({ file: step.file, line: step.line });
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor.document.fileName.endsWith("LegacyController.php"));
    assert.equal(editor.selection.active.line, step.line - 1);
    assert.notEqual(editor.viewColumn, map.panel.viewColumn);
  },
  async "files outside the project are not opened"(map) {
    const before = vscode.window.activeTextEditor.document.fileName;
    for (const file of ["../secret.txt", "C:/Windows/win.ini", "/etc/passwd"]) await map.receive({ file, line: 1 });
    assert.equal(vscode.window.activeTextEditor.document.fileName, before);
  },
  async "controller methods say which API they answer"() {
    const { document } = vscode.window.activeTextEditor;
    const lenses = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", document.uri, 50);
    assert.equal(lenses.length, 3);
    for (const lens of lenses) assert.match(document.lineAt(lens.range.start.line).text, /function (index|update|totals)\(/);
    assert.ok(lenses.some((l) => /^PATCH \/api\/legacy\/\{id\}: changes old_unit, uses 1 table$/.test(l.command.title)), lenses.map((l) => l.command.title).join("\n"));
  },
  async "saving a file reads the project again, and the map stays where it was"(map) {
    const old = map.result, path = join(map.root, "routes", "api.php");
    const document = await vscode.workspace.openTextDocument(path), edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(document.lineCount, 0), "\nRoute::get('/added', [\\App\\Http\\Controllers\\LegacyController::class, 'index']);\n");
    await vscode.workspace.applyEdit(edit);
    map.shown = null;
    const place = { table: "sessions" };
    map.shown = place;
    await document.save();
    await until("the new result", () => map.result !== old);
    assert.ok(map.result.apis.some((a) => a.id === "GET /api/added"));
    await until("the same place", () => map.shown !== place && map.shown?.table === "sessions");
  },
  async "a file that another program changes is noticed, and one in storage is not"(map) {
    await new Promise((r) => setTimeout(r, 1000)); // the events of the test before
    await map.read();
    let old = map.result;
    mkdirSync(join(map.root, "storage", "framework", "views"), { recursive: true });
    writeFileSync(join(map.root, "storage", "framework", "views", "a.php"), "<?php echo 1;");
    await new Promise((r) => setTimeout(r, 2000));
    assert.equal(map.result, old);
    const path = join(map.root, "routes", "api.php"), code = readFileSync(path, "utf8");
    writeFileSync(path, `${code}\nRoute::get('/outside', [\\App\\Http\\Controllers\\LegacyController::class, 'index']);\n`);
    await until("the new result", () => map.result !== old && map.result.apis.some((a) => a.id === "GET /api/outside"));
  },
  async "a file that is half written does not break the map"(map) {
    const old = map.result, path = join(map.root, "app", "Http", "Controllers", "LegacyController.php"), code = readFileSync(path, "utf8");
    writeFileSync(path, code.slice(0, code.length / 2));
    await map.read();
    assert.notEqual(map.result, old);
    assert.match(map.apiView.message, /could not be read/);
    writeFileSync(path, code);
    await map.read();
    assert.ok(!map.apiView.message);
    assert.equal(map.error, null);
  },
  async "two readings at once end with one result"(map) {
    await Promise.all([map.read(), map.read(), map.read()]);
    assert.equal(map.worker, null);
    assert.equal(map.error, null);
  },
  async "a change while the project is read does not start over, and is read afterwards"(map) {
    await new Promise((r) => setTimeout(r, 1500)); // the events of the tests before
    await until("rest", () => !map.worker);
    const old = map.result, reading = map.read();
    await until("a reading", () => map.worker);
    const { worker } = map, path = join(map.root, "routes", "api.php");
    writeFileSync(path, `${readFileSync(path, "utf8")}\nRoute::get('/meanwhile', [\\App\\Http\\Controllers\\LegacyController::class, 'index']);\n`);
    map.follow();
    assert.equal(map.worker, worker);
    await reading;
    const first = map.result;
    assert.notEqual(first, old);
    await until("the reading after it", () => !map.worker && !map.again && map.result.apis.some((a) => a.id === "GET /api/meanwhile"));
    assert.equal(map.again, false);
  },
  async "saving without a change that matters does not follow every API again"(map) {
    await new Promise((r) => setTimeout(r, 1500)); // the events of the test before
    await until("rest", () => !map.worker);
    const old = map.result, path = join(map.root, "routes", "api.php"), code = readFileSync(path, "utf8");
    writeFileSync(path, code);
    map.follow();
    await until("a reading", () => map.worker);
    await until("its end", () => !map.worker);
    assert.equal(map.result, old);
    assert.ok(!map.apiView.message);
    writeFileSync(path, code.replace("/meanwhile", "/later"));
    map.follow();
    await until("the new result", () => map.result.apis.some((a) => a.id === "GET /api/later"));
    assert.ok(!map.result.apis.some((a) => a.id === "GET /api/meanwhile"));
  },
  async "reading can be stopped, and the map from before it stays"(map) {
    const old = map.result, reading = map.read();
    await until("a reading", () => map.worker);
    map.progress(40, 812);
    assert.equal(map.apiView.message, "Reading my shop: 40 of 812 APIs");
    await vscode.commands.executeCommand("laravelMap.stop");
    await reading;
    assert.equal(map.worker, null);
    assert.equal(map.result, old);
    assert.match(map.apiView.message, /was stopped/);
    map.follow(); // saving a file does not start it again
    assert.equal(map.worker, null);
    await vscode.commands.executeCommand("laravelMap.refresh");
    assert.notEqual(map.result, old);
    assert.ok(!map.apiView.message);
  },
  async "a map that is opened while the project is read again shows what was asked for"(map) {
    for (const again of [() => map.fill(map.result), () => vscode.commands.executeCommand("laravelMap.open", { table: "orders" })]) {
      map.panel?.dispose();
      await until("closed", () => !map.panel);
      await vscode.commands.executeCommand("laravelMap.open", { table: "sessions" });
      await again(); // before the page has started
      const wanted = again.toString().includes("orders") ? "orders" : "sessions";
      await until(wanted, () => map.shown?.table === wanted);
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(map.shown.table, wanted);
    }
  },
  async "the language can be changed, and the map stays where it was"(map) {
    const setting = vscode.workspace.getConfiguration("laravelMap"), lens = () => map.provideCodeLenses(document)[0].command.title, old = map.result, { shown } = map;
    const document = await vscode.workspace.openTextDocument(join(map.root, map.result.apis.find((a) => a.target).target.file));
    assert.match(lens(), /uses \d+ table/);
    await setting.update("language", "id", vscode.ConfigurationTarget.Global);
    await until("Indonesian", () => /memakai \d+ tabel/.test(lens()));
    assert.match(map.panel.webview.html, /<html lang="id">/);
    await until("the same place", () => map.ready);
    assert.deepEqual(map.shown, shown);
    assert.equal(map.result, old); // nothing was read again
    await setting.update("language", undefined, vscode.ConfigurationTarget.Global);
    await until("English", () => /uses \d+ table/.test(lens()));
    await until("the page", () => map.ready);
  },
  async "a closed map can be opened again"(map) {
    map.panel.dispose();
    await until("closed", () => !map.panel);
    await vscode.commands.executeCommand("laravelMap.open", { api: "GET /api/added" });
    await until("open", () => map.shown?.api === "GET /api/added");
  },
};

exports.run = async () => {
  const found = vscode.extensions.getExtension("chrisyesaya.laravel-map"), lines = [`version ${found.packageJSON.version} from ${found.extensionPath}`], map = await found.activate();
  let failed = 0;
  for (const [name, test] of Object.entries(tests)) {
    const begin = Date.now();
    try { await test(map); lines.push(`ok    ${name} (${Date.now() - begin} ms)`); } catch (error) { failed++; lines.push(`FAIL  ${name}\n${error.stack}`); }
  }
  writeFileSync(process.env.LARAVEL_MAP_REPORT, lines.join("\n") + "\n");
  if (failed) throw new Error(`${failed} tests failed`);
};
