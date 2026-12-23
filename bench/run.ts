// npm run bench: how long it takes, how much memory it needs and how much it gets right, for projects that are
// made up here. Whoever makes the code knows which tables each API uses, so the result can be checked.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze } from "../src/analyze.ts";

/** Each module has a model, a repository behind an interface, a service, a controller with five methods and a job. */
function generate(root: string, modules: number): Map<string, string> {
  const truth = new Map<string, string>(), put = (path: string, code: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), code); };
  const use = "use Illuminate\\Support\\Facades\\DB;\nuse Illuminate\\Http\\Request;\n";
  put("composer.json", "{}");
  const routes: string[] = [], binds: string[] = [], tables: string[] = [];
  for (let i = 0; i < modules; i++) {
    const n = `Item${i}`, t = `item${i}s`, next = (i + 1) % modules, other = `Item${next}`;
    tables.push(`Schema::create('${t}', function (Blueprint $t) { $t->id(); $t->foreignId('item${next}_id')->constrained('item${next}s'); ${Array.from({ length: 12 }, (_, c) => `$t->string('c${c}');`).join(" ")} $t->timestamps(); }); Schema::create('log${i}', function (Blueprint $t) { $t->id(); $t->string('text'); });`);
    put(`app/Models/${n}.php`, `<?php\nnamespace App\\Models;\nclass ${n} extends \\Illuminate\\Database\\Eloquent\\Model { protected $guarded = []; public function next() { return $this->belongsTo(${other}::class, 'item${next}_id'); } }`);
    put(`app/Contracts/${n}Store.php`, `<?php\nnamespace App\\Contracts;\ninterface ${n}Store { public function page(array $f); public function one($id); public function add(array $d); }`);
    put(`app/Repositories/${n}Repository.php`, `<?php\nnamespace App\\Repositories;\nuse App\\Models\\${n};\n${use}class ${n}Repository implements \\App\\Contracts\\${n}Store {
  public function __construct(private ${n} $model) {}
  public function page(array $f) { $q = $this->model->newQuery()->with('next'); if ($f['a'] ?? null) { $q->where('c1', $f['a']); } else { $q->whereNull('c2'); } return $q->orderBy('c3')->paginate(); }
  public function one($id) { return $this->model->where('id', $id)->firstOrFail(); }
  public function add(array $d) { return $this->model->create(['c0' => $d['a'], 'c1' => $d['b']]); }\n}`);
    put(`app/Services/${n}Service.php`, `<?php\nnamespace App\\Services;\n${use}class ${n}Service {
  public function __construct(private \\App\\Contracts\\${n}Store $store) {}
  public function list(Request $r) { return $this->store->page($r->all()); }
  public function save(array $d) { return DB::transaction(function () use ($d) { $row = $this->store->add($d); \\App\\Jobs\\Log${n}::dispatch($row); return $row; }); }
  public function report() { return DB::select("SELECT a.c0, COUNT(*) AS n FROM ${t} a JOIN item${next}s b ON b.id = a.item${next}_id WHERE a.c5 > ? GROUP BY a.c0", [1]); }\n}`);
    put(`app/Jobs/Log${n}.php`, `<?php\nnamespace App\\Jobs;\n${use}class Log${n} implements \\Illuminate\\Contracts\\Queue\\ShouldQueue { public function __construct(private $row) {} public function handle() { DB::table('log${i}')->insert(['text' => $this->row->c0]); } }`);
    put(`app/Http/Controllers/${n}Controller.php`, `<?php\nnamespace App\\Http\\Controllers;\nuse App\\Services\\${n}Service;\n${use}class ${n}Controller {
  public function __construct(private ${n}Service $service) {}
  public function index(Request $request) { return response()->json($this->service->list($request)); }
  public function store(Request $request) { return $this->service->save($request->validate(['a' => 'required', 'b' => 'nullable'])); }
  public function show(\\App\\Models\\${n} $row) { return $row->load('next'); }
  public function report() { return $this->service->report(); }
  public function destroy($id) { DB::table('${t}')->where('id', $id)->delete(); return response()->noContent(); }\n}`);
    binds.push(`$this->app->bind(\\App\\Contracts\\${n}Store::class, \\App\\Repositories\\${n}Repository::class);`);
    const c = `\\App\\Http\\Controllers\\${n}Controller::class`;
    routes.push(`Route::get('/i${i}', [${c}, 'index']); Route::post('/i${i}', [${c}, 'store']); Route::get('/i${i}/report', [${c}, 'report']); Route::get('/i${i}/{row}', [${c}, 'show']); Route::delete('/i${i}/{id}', [${c}, 'destroy']);`);
    // As derived from the code above: "table read columns / written columns / deleted from"
    const show = (...parts: string[]) => parts.sort().join(" | ");
    truth.set(`GET /api/i${i}`, show(`${t} c1,c2,c3,item${next}_id//`, `item${next}s id//`));
    truth.set(`POST /api/i${i}`, show(`${t} c0/c0,c1/`, `log${i} /text/`));
    truth.set(`GET /api/i${i}/report`, show(`${t} c0,c5,item${next}_id//`, `item${next}s id//`));
    truth.set(`GET /api/i${i}/{row}`, show(`${t} id,item${next}_id//`, `item${next}s id//`));
    truth.set(`DELETE /api/i${i}/{id}`, show(`${t} id//deleted`));
  }
  put("database/migrations/2024_01_01_000000_all.php", `<?php\nuse Illuminate\\Database\\Schema\\Blueprint; use Illuminate\\Support\\Facades\\Schema;\nreturn new class extends \\Illuminate\\Database\\Migrations\\Migration { public function up() {\n${tables.join("\n")}\n} };`);
  put("app/Providers/AppServiceProvider.php", `<?php\nnamespace App\\Providers;\nclass AppServiceProvider { public function register() {\n${binds.join("\n")}\n} }`);
  put("routes/api.php", `<?php\nuse Illuminate\\Support\\Facades\\Route;\n${routes.join("\n")}`);
  return truth;
}

if (process.argv[2] === "one") {
  const root = mkdtempSync(join(tmpdir(), "laravel-map-bench-"));
  try {
    const truth = generate(root, Number(process.argv[3])), begin = performance.now(), result = analyze(root, "bench"), time = performance.now() - begin;
    let right = 0;
    for (const api of result.apis) {
      const found = api.tables.map((t) => `${t.name} ${t.read}/${t.write}/${t.actions.includes("delete") ? "deleted" : ""}`).sort().join(" | ");
      if (found === truth.get(api.id)) right++; else if (process.argv[4]) console.error(api.id, "\n  found   ", found, "\n  expected", truth.get(api.id));
    }
    console.log(JSON.stringify({ files: Number(process.argv[3]) * 7 + 5, APIs: `${result.apis.length} of ${truth.size}`, tables: result.tables.length, columns: result.tables.reduce((n, t) => n + t.columns.length, 0), "exactly right": `${(100 * right / truth.size).toFixed(1)}%`, seconds: (time / 1000).toFixed(1), "peak memory (MB)": Math.round(process.resourceUsage().maxRSS / 1024) }));
  } finally { rmSync(root, { recursive: true, force: true }); }
} else {
  // One process for each size, so that the memory of one does not count for the next.
  const rows = (process.argv.slice(2).length ? process.argv.slice(2) : ["20", "100", "400", "800"]).map((n) => JSON.parse(spawnSync(process.execPath, [import.meta.filename, "one", n], { encoding: "utf8", maxBuffer: 1e8 }).stdout));
  console.log(`Node ${process.versions.node}, ${cpus()[0]?.model.trim()}\n\n| ${Object.keys(rows[0]).join(" | ")} |\n|${Object.keys(rows[0]).map(() => "---|").join("")}`);
  for (const row of rows) console.log(`| ${Object.values(row).join(" | ")} |`);
  if (rows.some((r) => r["exactly right"] !== "100.0%")) process.exitCode = 1;
}
