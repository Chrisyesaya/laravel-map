// Lists of rows that are joined, split, grown and answered with. Each of these left something out in silence once.
import assert from "node:assert/strict";
import { test } from "node:test";
import { api, flat, project, show } from "./build.ts";

const told = (body: string, files = {}) => { const one = api(body, files); return { tables: show(one), sent: Object.fromEntries(one.tables.filter((t) => t.sent.length).map((t) => [t.name, t.sent.join()])), one }; };

const LISTS: [body: string, expected: string][] = [
  ["return Post::get()->map(fn ($p) => $p->comments)->flatten()->pluck('body');", "comments r:body,post_id | posts"],
  ["return Post::get()->pluck('comments')->collapse()->first()->body;", "comments r:body,post_id | posts"],
  ["Post::get()->pluck('comments')->flatten()->each(fn ($c) => $c->delete()); return 1;", "comments r:id,post_id d | posts"],
  ["$all = collect(); foreach (Post::get() as $p) { $all = $all->merge($p->comments); } return $all->pluck('body');", "comments r:body,post_id | posts"],
  ["$all = collect(); foreach (Post::get() as $p) { $all->push($p->user); } return $all->pluck('email');", "posts r:user_id | users r:email,id"],
  ["$all = []; foreach (Post::get() as $p) { array_push($all, $p->user); } return $all[0]->email;", "posts r:user_id | users r:email,id"],
  ["$all = []; foreach (Post::get() as $p) { $all = array_merge($all, $p->comments->all()); } return $all[0]->body;", "comments r:body,post_id | posts"],
  ["$r = []; foreach (Post::all() as $p) { $r[$p->user_id][] = $p; } return $r[1][0]->title;", "posts r:title,user_id"],
  ["$r = ['a' => [], 'b' => []]; foreach (Post::all() as $p) { $r[$p->user_id][] = $p; } foreach ($r as $k => $ps) foreach ($ps as $p) $p->title; return 1;", "posts r:title,user_id"],
  ["$r = ['a' => [], 'b' => []]; foreach (Post::all() as $p) { $r[$request->x ? 'a' : 'b'][] = $p; } foreach ($r as $k => $ps) foreach ($ps as $p) $p->title; return 1;", "posts r:title"],
  ["return Post::get()->concat(User::get())->pluck('id');", "posts r:id | users r:id"],
  ["return Post::get()->mapToGroups(fn ($p) => [$p->status => $p])->map(fn ($g) => $g->first()->title);", "posts r:status,title"],
  ["return Post::get()->flatMap(fn ($p) => $p->comments->values())->first()->body;", "comments r:body,post_id | posts"],
  ["return Post::get()->crossJoin(Tag::get())->map(fn ($x) => $x[1]->name);", "posts | tags r:name"],
  ["return Post::get()->zip(User::get())->map(fn ($x) => $x[1]->name);", "posts | users r:name"],
  ["return Post::get()->reduce(function ($c, $p) { $c[] = $p->user; return $c; }, [])[0]->email;", "posts r:user_id | users r:email,id"],
  ["return Post::get()->pluck('user', 'id')->get(1)->email;", "posts r:id,user_id | users r:email,id"],
  ["return Post::get()->map(fn ($p) => ['u' => $p->user])->pluck('u.email');", "posts r:user_id | users r:email,id"],
  ["return Post::get()->map(fn ($p) => (object) ['u' => $p->user])->first()->u->email;", "posts r:user_id | users r:email,id"],
  ["return Post::get()->transform(fn ($p) => $p->user)->pluck('email');", "posts r:user_id | users r:email,id"],
  ["return Post::get()->implode('title', ',');", "posts r:title"],
  ["return array_column(Post::all()->toArray(), 'title');", "posts r:title"],
  ["return Post::get()->loadMissing('user')->first()->user->name;", "posts r:user_id | users r:id,name"],
  ["return Post::get()->loadMax('comments', 'body');", "comments r:body,post_id | posts"],
  ["Post::get()->toQuery()->update(['title' => 1]); return 1;", "posts r:id w:title"],
  ["return transform(Post::first(), fn ($p) => $p->title);", "posts r:title"],
  ["return Post::createOrFirst(['title' => 1], ['views' => 2]);", "posts r:title w:title,views"],
  ["return Post::whereAttachedTo(Tag::first())->get();", "post_tag r:post_id,tag_id | posts | tags r:id"],
  ["return Post::first()->user()->is(User::first()) ? 1 : 2;", "posts r:user_id | users"],
  ["$data = ['title' => 1]; $data += ['views' => 2]; Post::first()->update($data); return 1;", "posts r:id w:title,views"],
  ["$data = []; data_set($data, 'title', 1); Arr::set($data, 'views', 1); Post::first()->update($data); return 1;", "posts r:id w:title,views"],
  ["return inertia('Home', ['posts' => fn () => Post::all()]);", "posts"],
  ["return \\Inertia\\Inertia::render('Home', ['posts' => fn () => Post::first(), 'tags' => \\Inertia\\Inertia::defer(fn () => Tag::all())]);", "posts | tags"],
];
for (const [body, expected] of LISTS) test(`a list: ${body}`, () => assert.equal(told(body).tables, expected));

const shapes = (post: string) => ({ "app/Http/Resources/PostR.php": `class PostR extends \\Illuminate\\Http\\Resources\\Json\\JsonResource { public function toArray($r) { return ${post}; } }`,
  "app/Http/Resources/UserR.php": "class UserR extends \\Illuminate\\Http\\Resources\\Json\\JsonResource { public function toArray($r) { return ['e' => $this->email]; } }" });
const P = "\\App\\Http\\Resources\\PostR";
const LOADED: [shape: string, sent: Record<string, string>][] = [
  ["['u' => UserR::make($this->whenLoaded('user'))]", { users: "email" }],
  ["['u' => new UserR($this->whenLoaded('user'))]", { users: "email" }],
  ["['u' => $this->whenLoaded('user')]", { users: "country_id,email,id,name" }],
  ["['u' => $this->whenLoaded('user', fn () => $this->user->name)]", { users: "name" }],
  ["['u' => $this->whenLoaded('user', fn ($u) => $u->name, fn () => Tag::count())]", { users: "name" }],
];
for (const [shape, sent] of LOADED) test(`a resource sends a loaded relation: ${shape}`, () => {
  for (const from of [`new ${P}(Post::with('user')->first())`, `${P}::collection(Post::with('user')->paginate())`, `new ${P}(Post::first()->load('user'))`]) {
    const found = told(`return ${from};`, shapes(shape));
    assert.deepEqual([found.sent, found.one.unsure], [sent, 0], from);
  }
  const without = told(`return new ${P}(Post::first());`, shapes(shape)); // not loaded: left out, and no query runs
  assert.ok(!without.one.tables.some((t) => t.name === "users"));
});

test("a resource sends what is beside parent::toArray(), a whole row, and counted relations", () => {
  const all = "body,created_at,id,status,title,updated_at,user_id,views";
  assert.equal(told(`return new ${P}(Post::first());`, shapes("[...parent::toArray($r), 'n' => Tag::count()]")).sent.posts, all);
  assert.equal(told(`return new ${P}(Post::first());`, shapes("array_merge(parent::toArray($r), ['n' => 1])")).sent.posts, all);
  assert.equal(told(`return new ${P}(Post::first());`, shapes("['u' => $this->user]")).sent.users, "country_id,email,id,name");
  assert.equal(told(`return new ${P}(Post::first());`, shapes("['n' => $this->whenCounted('comments'), 't' => $this->title]")).one.unsure, 0);
  assert.equal(told("$p = Post::first(); return response()->json(compact('p'));").sent.posts, all);
});

test("one of two objects of a class keeps what each holds", () => {
  const files = { "app/Rep.php": "class Rep { public function __construct(private $q) {} public function go() { return $this->q->where('id', 1)->count(); } }" };
  for (const body of ["$r = $request->a ? new \\App\\Rep(Post::query()) : new \\App\\Rep(User::query()); return $r->go();", "foreach ([new \\App\\Rep(Post::query()), new \\App\\Rep(User::query())] as $r) $r->go(); return 1;"]) assert.equal(told(body, files).tables, "posts r:id | users r:id", body);
});

test("a relation that builds on another one", () => {
  const thing = { "app/Models/Thing.php": "class Thing extends \\Illuminate\\Database\\Eloquent\\Model { protected $table = 'posts'; public function comments() { return $this->hasMany(Comment::class, 'post_id'); } public function live() { return $this->comments()->where('body', 1); } public function many() { return $this->comments()->count(); } }" };
  for (const body of ["Thing::first()->live", "Thing::with('live')->get()", "Thing::first()->live()->get()", "Thing::withCount('live')->get()"]) assert.equal(told(`return \\App\\Models\\${body};`, thing).tables, "comments r:body,post_id | posts", body);
  assert.equal(told("return \\App\\Models\\Thing::first()->many();", thing).tables, "comments r:post_id | posts");
});

test("a migration takes the way of the usual database, not of SQLite", () => {
  const up = (code: string, env = "") => project({ "routes/api.php": "Route::get('/x', fn () => 1);", ...(env ? { ".env.example": env } : {}),
    "database/migrations/2030_01_01_000000_x.php": `return new class extends Migration { public function up() { ${code} } };` }).tables.find((t) => t.name === "tags")!.columns.map((c) => c.name).join();
  const swap = "Schema::table('tags', function ($t) { $t->string('code'); }); if (DB::getDriverName() === 'sqlite') { Schema::create('new', function ($t) { $t->string('id'); $t->string('name'); }); Schema::drop('tags'); Schema::rename('new', 'tags'); } else { Schema::table('tags', function ($t) { $t->dropColumn('id'); $t->renameColumn('code', 'id'); }); }";
  assert.equal(up(swap), "name,id");
  assert.equal(up("$driver = DB::connection()->getDriverName(); if ($driver !== 'sqlite') { return; } Schema::drop('tags');"), "id,name");
  assert.equal(up("Schema::table('tags', function ($t) { if (in_array(DB::getDriverName(), ['mysql', 'mariadb'])) { $t->string('a'); } else { $t->string('b'); } });"), "id,name,a");
  assert.equal(up("Schema::table('tags', function ($t) { if (DB::getDriverName() === 'pgsql') { $t->string('a'); } else { $t->string('b'); } });", "DB_CONNECTION=pgsql"), "id,name,a");
});

test("a method of a row that gives the row back", () => {
  for (const same of ["unsetRelation('user')", "setRelation('user', 1)", "setHidden([])", "makeHiddenIf(true, 'a')", "mergeCasts([])", "syncOriginal()"]) assert.equal(told(`return Post::first()->${same}->title;`).tables, "posts r:title", same);
});
