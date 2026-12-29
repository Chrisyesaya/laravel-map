// What reaches the answer, and scopes that hold everywhere. The clinic showed these, and Laravel 12 confirmed them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { analyze } from "../src/analyze.ts";
import type { Step } from "../src/flow.ts";
import { project } from "./build.ts";

const SCOPED = { "app/Models/Comment.php": `class Comment extends \\Illuminate\\Database\\Eloquent\\Model { protected $guarded = [];
  protected static function booted() { static::addGlobalScope('visible', fn ($q) => $q->where('body', '<>', '')); }
  public function post() { return $this->belongsTo(Post::class); } }` };
const cases: [name: string, body: string, read: string, sent: string, files?: Record<string, string>, address?: string][] = [
  ["a text with a column in it", "$p = Post::first(); return ['n' => \"{$p->title} (new)\"];", "posts title", "posts title"],
  ["texts put together", "return Post::all()->map(fn ($p) => $p->title.' x');", "posts title", "posts title"],
  ["a date in another form", "return ['y' => Post::first()->created_at->format('Y')];", "posts created_at", "posts created_at"],
  ["a helper of Laravel", "return ['b' => \\Illuminate\\Support\\Str::limit(Post::first()->body, 9)];", "posts body", "posts body"],
  ["the sum of a list", "return ['n' => Post::first()->comments->sum('id')];", "comments id post_id", "comments id"],
  ["the sum of a query", "return Post::where('status', 'a')->sum('views');", "posts status views", "posts views"],
  ["withSum()", "return Post::select('title')->withSum('comments', 'user_id')->get();", "comments post_id user_id, posts title", "comments user_id, posts title"],
  ["columns in get() after withCount() change nothing", "return Post::withCount('comments')->get(['id']);", "comments post_id", "posts body created_at id status title updated_at user_id views"],
  ["columns in paginate()", "return Post::paginate(5, ['id', 'title']);", "posts id title", "posts id title"],
  ["a column of a joined table under another name", "return Post::join('users', 'users.id', '=', 'posts.user_id')->get(['posts.title', 'users.name as by']);", "posts title user_id, users id name", "posts title, users name"],
  ["a column of a joined table without its table", "return Post::join('users', 'users.id', '=', 'posts.user_id')->get(['title', 'email']);", "posts title user_id, users email id", "posts title, users email"],
  ["both halves of a union", "return DB::table('users')->select('email')->union(DB::table('posts')->select('title'))->get();", "posts title, users email", "posts title, users email"],
  ["the keys of a list", "return Post::pluck('title', 'id');", "posts id title", "posts id title"],
  ["a row that was just added holds only what it was given", "return Post::create(['title' => 'x']);", "", "posts created_at id title updated_at"],
  ["and everything after refresh()", "$p = Post::create(['title' => 'x']); $p->refresh(); return $p;", "posts id", "posts body created_at id status title updated_at user_id views"],
  ["a global scope when a relation is loaded with the query", "return Post::with('comments')->get('id');", "comments body post_id, posts id", "comments body id post_id user_id, posts id", SCOPED],
  ["a global scope when a relation is loaded later", "$p = Post::first(); $p->load('comments'); return 1;", "comments body post_id", "", SCOPED],
  ["a global scope when the address names the row", "return 1;", "comments body id", "", SCOPED, "Comment $c"],
  ["a query as the table", "$q = Post::select('user_id')->selectRaw('max(views) as top')->groupBy('user_id'); return DB::query()->fromSub($q, 't')->join('users', 'users.id', '=', 't.user_id')->get(['users.name', 't.top']);", "posts user_id views, users id name", "posts views, users name"],
];
for (const [name, body, read, sent, files, parameter] of cases) test(name, () => {
  const { apis: [api] } = project({ ...files, "routes/api.php": `Route::get('x${parameter ? "/{c}" : ""}', [\\App\\Http\\Controllers\\XController::class, 'x']);`, "app/Http/Controllers/XController.php": `class XController { public function x(${parameter ?? ""}) { ${body} } }` });
  const list = (kind: "read" | "sent") => api.tables.filter((t) => t[kind].length).map((t) => `${t.name} ${[...t[kind]].sort().join(" ")}`).sort().join(", ");
  assert.deepEqual([list("read"), list("sent"), api.unsure], [read, sent, 0]);
});

test("rows from the request that may be missing are not passed over in silence", () => {
  for (const code of ["Post::first()->comments()->createMany($r->validate(['rows' => 'array'])['rows'] ?? [])", "Post::insert($r->rows ?? [])"]) {
    const { apis: [api] } = project({ "routes/api.php": `Route::post('x', function (Request $r) { ${code}; });` });
    assert.ok(api.unsure, code);
  }
});

const flat = (steps: Step[]): Step[] => steps.flatMap((s) => [s, ...flat(s.steps ?? [])]);
const clinic = analyze(fileURLToPath(new URL("clinic", import.meta.url)), "clinic");
const steps = (id: string) => flat(clinic.apis.find((a) => a.id === id)!.steps);

test("a query of several places is shown in the order of the code, with what each part depends on", () => {
  const parts = (id: string) => steps(id).find((s) => s.built)!.built!.map((p) => `${p.when ? `[${p.when.join(", ")}] ` : ""}${p.code.replace(/\s+/g, " ")} ${p.file.split("/").at(-1)}:${p.line}`);
  assert.deepEqual(parts("GET /api/invoices"), [
    "Invoice::query() ->join('visits', 'visits.id', '=', 'invoices.visit_id') ->join('pets', 'pets.id', '=', 'visits.pet_id') ->select('invoices.id', 'invoices.number', 'invoices.total', 'pets.name as pet') InvoiceQuery.php:13",
    "[if isset($filters['status'])] $this->query->whereIn('invoices.status', (array) $filters['status']) InvoiceQuery.php:27",
    "[if isset($filters['owner'])] $this->query->where('pets.owner_id', $filters['owner']) InvoiceQuery.php:30",
    "[if $by is 'total'] $this->query->orderByDesc('invoices.total') InvoiceQuery.php:37",
    "[otherwise] $this->query->orderByDesc('invoices.issued_on') InvoiceQuery.php:38",
    "$this->invoices->build($request->all())->paginate() InvoiceController.php:17",
  ]);
  assert.deepEqual(parts("GET /api/invoices/late").map((p) => p.replace(/^(.{40}).* /, "$1 ")), ["Invoice::unpaid() InvoiceController.php:23", "$query->whereColumn('paid_total', '<', ' Invoice.php:16", "->where('issued_on', '<', now()->subDays InvoiceController.php:23"]);
  assert.deepEqual(parts("GET /api/board/filter").slice(1, 2), ["[for each of $filters, if $request->has($name)] $q->where('status', $value) BoardController.php:45"]);
  assert.equal(parts("GET /api/board/agenda")[0], "[if $request->user_type === 'vet'] Visit::where('vet_id', $request->id) BoardController.php:62");
  assert.ok(!steps("GET /api/reports/medicines").some((s) => s.built), "one statement stays as it is");
});

test("a condition that SQL gets only sometimes is marked", () => {
  const step = steps("GET /api/reports/income").find((s) => s.sqlParts)!;
  assert.equal(step.sqlParts!.map((p) => p.text).join(""), step.sql);
  assert.deepEqual(step.sqlParts!.filter((p) => p.sometimes).map((p) => p.text.trim()), ["and b.city = ?"]);
});

test("joins say which columns they put together, through aliases, closures, queries and SQL", () => {
  const joins = (id: string) => steps(id).flatMap((s) => s.joins ?? []).map(([a, x, b, y]) => `${a}.${x}=${b}.${y}`);
  assert.deepEqual(joins("GET /api/visits"), ["pets.id=visits.pet_id", "owners.id=pets.owner_id", "vets.id=visits.vet_id", "invoices.visit_id=visits.id"]);
  assert.deepEqual(joins("GET /api/reports/partners"), ["owners.email=suppliers.email", "branches.id=owners.branch_id", "branches.name=suppliers.name"]);
  assert.deepEqual(joins("GET /api/reports/vets"), ["visits.vet_id=vets.id"]);
  assert.deepEqual(joins("GET /api/board/busy"), ["vets.id=visits.vet_id"]);
  assert.deepEqual(joins("GET /api/reports/income"), ["invoices.id=payments.invoice_id", "visits.id=invoices.visit_id", "vets.id=visits.vet_id", "branches.id=vets.branch_id"]);
});
