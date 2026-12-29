// What cannot be known from the code has to be said. Each case here was once passed over in silence.
import assert from "node:assert/strict";
import { test } from "node:test";
import { calledIn, readBody, readStored } from "../src/stored.ts";
import { flat, project } from "./build.ts";

const CONTROLLER = "app/Http/Controllers/XController.php";
const run = (body: string, files: Record<string, string> = {}, members = "") => {
  const { apis: [api] } = project({ "routes/api.php": "Route::get('/x', [\\App\\Http\\Controllers\\XController::class, 'x']);",
    [CONTROLLER]: `use App\\Models\\{Post, User}; use Illuminate\\Http\\Request; use Illuminate\\Validation\\Rule; class XController { public function x(Request $request) { ${body} } ${members} }`, ...files });
  return { api, marks: flat(api.steps).filter((s) => s.kind === "unsure").map((s) => s.text), list: (mode: "read" | "write" | "sent") => api.tables.filter((t) => t[mode].length).map((t) => `${t.name} ${[...t[mode]].sort().join(" ")}`).sort().join(", ") };
};
const migration = (sql: string) => ({ "database/migrations/2025_01_01_000000_more.php": `return new class extends Illuminate\\Database\\Migrations\\Migration { public function up(): void { \\Illuminate\\Support\\Facades\\DB::unprepared(<<<'SQL'\n${sql}\nSQL); } };` });

test("a column that is chosen while running is marked", () => {
  for (const [body, from] of [
    ["return Post::orderBy($request->sort)->get('id');", "$request->sort"], ["return Post::where($request->col, 1)->count();", "$request->col"], ["return Post::select($request->cols)->get();", "$request->cols"],
    ["return Post::select(explode(',', $request->cols))->get();", "explode(',', $request->cols)"], ["return Post::get($request->cols);", "$request->cols"], ["return Post::pluck($request->c);", "$request->c"],
    ["return Post::sum($request->c);", "$request->c"], ["return DB::table('posts')->groupBy($request->g)->count();", "$request->g"], ["Post::first()->increment($request->c); return 1;", "$request->c"], ["return Post::latest($request->c)->first();", "$request->c"],
  ]) assert.deepEqual(run(body).marks, [`A column of posts is chosen while running: ${from}`], body);
});

test("and one that is known is not", () => {
  for (const body of [
    "return Post::whereKey($request->id)->get();", "return Post::orderBy(DB::raw('views'))->get();", "return Post::where(fn ($q) => $q->where('id', 1))->get();", "return Post::where(['id' => $request->id])->get();", "return Post::whereIn('id', $request->ids)->get();",
    "$by = $request->new ? 'created_at' : 'views'; return Post::orderBy($by)->get();", "$m = new Post; return Post::where($m->getKeyName(), 1)->get();", "return Post::paginate(perPage: 5, page: $request->page);", "foreach ([] as $c) Post::where($c, 1)->get(); return 1;",
  ]) assert.deepEqual(run(body).marks, [], body);
});

test("a rule that lists the choices makes them known", () => {
  for (const body of [
    "$data = $request->validate(['sort' => 'required|in:title,views']); return Post::orderBy($data['sort'])->get('id');", "$request->validate(['sort' => ['nullable', Rule::in(['title', 'views'])]]); return Post::orderBy($request->sort)->get('id');",
    "$request->validate(['sort' => 'in:title,views']); return Post::orderBy($request->input('sort', 'title'))->get('id');",
  ]) { const { marks, list } = run(body); assert.deepEqual(marks, [], body); assert.equal(list("read"), "posts id title views", body); }
  assert.equal(run("$request->validate(['sort' => 'string']); return Post::orderBy($request->sort)->get('id');").marks.length, 1);
});

test("conditions that come as a list, with a branch for each form", () => {
  const { marks, list } = run("return $this->find(['title' => $request->t, ['views', '>', 2], fn ($q) => $q->where('status', 'a')]);", {}, `private function find(array $where) { $q = Post::query();
    foreach ($where as $field => $value) { if (is_callable($value) && ! is_string($value)) { $q->where($value); } elseif (is_array($value)) { [$field, $how, $to] = $value; $q->where($field, $how, $to); } else { $q->where($field, $value); } } return $q->count(); }`);
  assert.deepEqual(marks, []);
  assert.equal(list("read"), "posts status title views");
});

test("names from config/ are read, and from .env they are not known", () => {
  const body = "return DB::table(config('blog.table'))->get();";
  assert.equal(run(body, { "config/blog.php": "<?php return ['table' => 'posts'];" }).api.tables[0].name, "posts");
  assert.equal(run(body, { "config/blog.php": "<?php return ['table' => env('T', 'posts')];" }).marks.length, 1);
});

test("a method, a table and a package that decide while running", () => {
  assert.match(run("return call_user_func([$this, $request->m]);", {}, "public function a() { return User::first(); }").marks[0], /^The name of the method is chosen while running/);
  assert.match(run("$p = new Post; $p->setTable($request->t); return $p->get();").marks[0], /^The table of a model is changed/);
  assert.match(run("return setting('theme');").marks[0], /^setting\(\) belongs to a package/);
  assert.match(run("", { [CONTROLLER]: "class XController extends \\Acme\\CrudController { public function x() { return $this->respondAll(); } }" }).marks[0], /respondAll\(\) is code outside the project/);
});

test("views, triggers and procedures that a migration makes are followed", () => {
  const view = run("return DB::table('v_posts')->where('author', 'x')->get('title');", migration("CREATE VIEW v_posts AS SELECT p.id, p.title, u.name AS author FROM posts p JOIN users u ON u.id = p.user_id"));
  assert.equal(view.list("read"), "posts id title user_id, users id name, v_posts author title");
  assert.deepEqual(view.marks, []);
  const trigger = run("Post::create(['title' => 'x']); return 1;", migration("CREATE TRIGGER t AFTER INSERT ON posts FOR EACH ROW BEGIN INSERT INTO comments (post_id) VALUES (NEW.id); UPDATE users SET name = 'x' WHERE id = NEW.user_id; END"));
  assert.equal(trigger.list("write"), "comments post_id, posts title, users name");
  assert.equal(run("Post::where('id', 1)->delete(); return 1;", migration("CREATE TRIGGER t AFTER INSERT ON posts FOR EACH ROW INSERT INTO comments (post_id) VALUES (NEW.id)")).api.tables.length, 1, "it watches another change");
  const audit = run("DB::update('update posts set title = 1 where id = 2'); return 1;", migration("CREATE FUNCTION audit() RETURNS trigger AS $$ BEGIN INSERT INTO comments(post_id) VALUES (NEW.id); RETURN NEW; END; $$ LANGUAGE plpgsql;\nCREATE TRIGGER t2 AFTER UPDATE OF title ON posts FOR EACH ROW EXECUTE FUNCTION audit();"));
  assert.equal(audit.list("write"), "comments post_id, posts title");
  const top = run("return DB::select('EXEC dbo.top_posts ?', [1]);", migration("CREATE PROCEDURE dbo.top_posts @a int AS BEGIN SET NOCOUNT ON; SELECT id, title FROM posts WHERE views > @a; END"));
  assert.equal(top.list("read"), "posts id title views");
  assert.equal(top.list("sent"), "posts id title");
});

test("a procedure that only the server has is marked, however it is called", () => {
  for (const sql of ["EXEC sp_x ?", "SET NOCOUNT ON; EXEC sp_x ?", "{call sp_x(?)}", "CALL sp_x(1)", "exec @r = dbo.sp_x"]) assert.deepEqual(run(`return DB::select('${sql}', [1]);`).marks, ["The procedure sp_x runs in the database, and its code is not in the migrations"], sql);
  assert.equal(run("return DB::select('CALL p1()');", migration("CREATE PROCEDURE p1() BEGIN SELECT id FROM posts; END;\nDROP PROCEDURE p1")).marks.length, 1, "it was dropped again");
  assert.match(run("DB::statement('EXEC p1'); return 1;", migration("CREATE PROCEDURE p1 @s nvarchar(max) AS EXEC sp_executesql @s")).marks[0], /not all of its SQL can be read$/);
  assert.deepEqual(calledIn("select * from posts where title = 'call me' and note = 'exec sp_x'"), []);
});

test("statements in the body of a procedure", () => {
  const [one] = readStored("CREATE TRIGGER dbo.t ON dbo.posts AFTER INSERT, UPDATE AS\nBEGIN\nINSERT INTO logs (post_id)\nVALUES (1)\nUPDATE users SET n = 1 WHERE id IN (\nSELECT user_id FROM posts)\nEND");
  assert.deepEqual([one.on, one.when], ["posts", ["create", "update"]]);
  assert.deepEqual(readBody(one.body).statements.flatMap((s) => s.tables.map((t) => `${t.name} ${t.action}`)), ["logs create", "users update", "posts read"]);
});

test("columns that reach the answer in a less common way", () => {
  const D = (code: string) => ({ "app/D.php": `namespace App; class D ${code}` });
  const cases: [body: string, sent: string, files?: Record<string, string>][] = [
    ["return Post::all()->mapWithKeys(fn ($p) => [$p->title => $p->views]);", "posts title views"], ["$t = 0; foreach (Post::all() as $p) $t += $p->views; return ['t' => $t];", "posts views"],
    ["return json_encode(User::first());", "users country_id email id name"], ["return response()->stream(function () { foreach (Post::cursor() as $p) echo $p->title; });", "posts title"],
    ["return response()->streamDownload(function () { $f = fopen('php://output', 'w'); foreach (Post::all() as $p) fputcsv($f, [$p->title]); });", "posts title"],
    ["$r = []; foreach (Post::all() as $p) { $o = new \\stdClass; $o->t = $p->title; $r[] = $o; } return $r;", "posts title"], ["[$a, $b] = Post::all()->partition(fn ($p) => $p->views > 1); return ['a' => $a->pluck('title')];", "posts title"],
    ["$p = Post::first(['id']); $p->by = User::first()->name; return $p;", "posts id, users name"], ["$p = Post::first(['id']); $p->setRelation('user', User::first(['name'])); return $p;", "posts id, users name"],
    ["return new \\App\\D(Post::first()->title);", "posts title", D("implements \\JsonSerializable { public function __construct(private string $t) {} public function jsonSerialize(): mixed { return ['t' => $this->t]; } }")],
    ["return response()->json(new \\App\\D(Post::first()->title, Post::first()->body));", "posts title", D("{ public function __construct(public string $t, private string $secret) {} }")],
  ];
  for (const [body, sent, files] of cases) assert.equal(run(body, files).list("sent"), sent, body);
});

test("the keys of a list are kept once, however often it is joined", () => {
  const { list } = run(`$r = []; foreach (Post::all() as $p) { ${"if ($p->views) { $r[$p->title] = 1; } else { $r[$p->status] = 2; } ".repeat(40)} } return $r;`); // twice as many after each condition would not end
  assert.equal(list("sent"), "posts status title");
});

test("an address that names a column reaches a binding of the model itself", () => {
  const { apis: [api] } = project({ "routes/api.php": "Route::get('/x/{post:title}', fn (\\App\\Models\\Post $post) => 1);", "app/Models/Post.php": "class Post extends \\Illuminate\\Database\\Eloquent\\Model { public function resolveRouteBinding($value, $field = null) { return $this->where($field ?? $this->getRouteKeyName(), $value)->firstOrFail(); } }" });
  assert.ok(api.tables[0].read.includes("title"));
  assert.equal(flat(api.steps).some((s) => s.kind === "unsure"), false);
});
