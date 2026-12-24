// How code is written in real projects. Each expectation was derived by reading the PHP, not the output.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyze } from "../src/analyze.ts";
import { api, show } from "./build.ts";

const cases: [name: string, body: string, expected: string, files?: Record<string, string>, members?: string][] = [
  // -- values that depend on a condition
  ["a table name chosen by if", "$t = 'posts'; if ($request->old) { $t = 'comments'; } return DB::table($t)->where('id', 1)->first();", "comments r:id | posts r:id"],
  ["a query chosen by if and else", "if ($request->a) { $q = Post::where('title', 1); } else { $q = Comment::where('body', 1); } $q->get(); return 1;", "comments r:body | posts r:title"],
  ["a query chosen by ?:", "$q = $request->a ? Post::query() : Comment::query(); return $q->count();", "comments | posts"],
  ["a table name chosen by match", "$t = match ($request->kind) { 'a' => 'posts', 'b' => 'comments', default => 'tags' }; return DB::table($t)->count();", "comments | posts | tags"],
  ["a helper that returns one of two queries", "return $this->pick($request)->count();", "comments | posts", {}, "private function pick($r) { if ($r->a) { return Post::query(); } return Comment::query(); }"],
  ["a condition that only adds to a query", "$q = Post::query(); if ($request->a) { $q = $q->where('title', 1); } $q->get(['id']); return 1;", "posts r:id,title"],
  ["a table name from the configuration", "return DB::table(config('x.table'))->count();", "?"],
  // -- where a query starts
  ["an injected model", "return $this->post->where('title', 1)->orderBy('id')->count();", "posts r:id,title", {}, "public function __construct(private Post $post) {}"],
  ["a new model as a query", "return (new Post)->where('title', 1)->count() + (new Comment())->newQuery()->where('body', 1)->count();", "comments r:body | posts r:title"],
  ["full names", "\\App\\Models\\Post::where('title', 1)->count(); return \\DB::table('comments')->where('body', 1)->count();", "comments r:body | posts r:title"],
  ["a class name in a property", "return $this->model::where('title', 1)->count();", "posts r:title", {}, "protected $model = Post::class;"],
  ["a class name given to app()", "return app($this->model)->where('title', 1)->count();", "posts r:title", {}, "protected $model = Post::class;"],
  ["a table name in a static property and in a constant of another class", "DB::table(static::$t)->count(); return DB::table(Names::T . ' as c')->where('c.body', 1)->count();", "comments r:body | posts", { "app/Http/Controllers/Names.php": "class Names { const T = 'comments'; }" }, "protected static $t = 'posts';"],
  ["App::make and a chained constructor", "return \\Illuminate\\Support\\Facades\\App::make(Finder::class)->go();", "posts r:id", { "app/Http/Controllers/Finder.php": "class Finder { public function go() { return Post::find(1)->id; } }" }],
  // -- layers
  ["a base repository with an abstract model()", "return $this->posts->byId(5);", "posts r:id", {
    "app/Repositories/Base.php": "abstract class Base { abstract protected function model(): string; public function query() { return app($this->model())->newQuery(); } public function byId($id) { return $this->query()->where('id', $id)->count(); } }",
    "app/Repositories/Posts.php": "class Posts extends Base { protected function model(): string { return Post::class; } }" }, "public function __construct(private \\App\\Repositories\\Posts $posts) {}"],
  ["an interface bound with a closure", "return $this->s->go();", "comments", {
    "app/Contracts/Store.php": "interface Store { public function go(); }", "app/Services/A.php": "class A implements \\App\\Contracts\\Store { public function go() { return Post::count(); } }",
    "app/Services/B.php": "class B implements \\App\\Contracts\\Store { public function go() { return Comment::count(); } }",
    "app/Providers/P.php": "class P { public function register() { $this->app->bind(\\App\\Contracts\\Store::class, fn ($app) => new \\App\\Services\\B()); } }" }, "public function __construct(private \\App\\Contracts\\Store $s) {}"],
  ["an interface with two classes and no binding", "return $this->s->go();", "comments | posts", {
    "app/Contracts/Store.php": "interface Store { public function go(); }", "app/Services/A.php": "class A implements \\App\\Contracts\\Store { public function go() { return Post::count(); } }",
    "app/Services/B.php": "class B implements \\App\\Contracts\\Store { public function go() { return Comment::count(); } }" }, "public function __construct(private \\App\\Contracts\\Store $s) {}"],
  ["an action that is called like a function", "$save($request->all()); return $this->log(...)('x');", "logs w:message | posts w:title", { "app/Http/Controllers/Save.php": "class Save { public function __invoke($d) { Post::create(['title' => 1]); } }" },
    "private Save $s; public function x2() {} private function log($m) { Log::create(['message' => $m]); }"],
  ["a function of the project", "return latest_title();", "posts r:id,title", { "app/helpers.php": "function latest_title() { return DB::table('posts')->orderBy('id')->value('title'); }" }],
  ["a trait inside a trait", "return $this->deep();", "comments", { "app/Http/Controllers/T1.php": "trait T1 { use T2; }", "app/Http/Controllers/T2.php": "trait T2 { public function deep() { return Comment::count(); } }" }, "use T1;"],
  ["callables by name", "array_map([$this, 'one'], [1]); collect([1])->each([$this, 'two']); return 1;", "comments | posts", {}, "public function one($x) { Post::count(); } public function two($x) { Comment::count(); }"],
  ["services that go deeper than ten calls", "return $this->f1();", "posts", {}, `${Array.from({ length: 14 }, (_, i) => `private function f${i + 1}() { return $this->f${i + 2}(); }`).join(" ")} private function f15() { return Post::count(); }`],
  // -- Eloquent
  ["the table between two others", "return Country::find(1)->posts;", "countries r:id | posts r:user_id | users r:country_id,id"],
  ["polymorphic relations", "$p = Post::find(1); $p->images; return $p->labels()->count();", "images r:imageable_id,imageable_type | posts r:id | taggables r:tag_id,taggable_id,taggable_type | tags r:id"],
  ["the other side of a polymorphic relation", "return Image::find(1)->imageable;", "images r:id,imageable_id,imageable_type | ?"],
  ["whereHas inside whereHas, and its opposite", "return Post::whereHas('comments', fn ($q) => $q->where('body', 1)->whereHas('user', fn ($u) => $u->where('email', 1)))->orWhereDoesntHave('tags')->count();", "comments r:body,post_id,user_id | post_tag r:post_id,tag_id | posts | tags r:id | users r:email,id"], // posts.id is needed for every relation, and not listed for that
  ["associate, then save", "$p = Post::find(1); $p->user()->associate(User::find(2)); $p->save(); return 1;", "posts r:id w:user_id | users r:id"],
  ["firstOrNew, then save", "$p = Post::firstOrNew(['title' => 1]); $p->status = 'x'; $p->save(); return 1;", "posts r:id,title w:status,title"],
  ["higher order calls", "Post::where('status', 1)->get()->each->delete(); return 1;", "posts r:id,status d"],
  ["tap without a function", "return tap(Post::find(1))->update(['title' => 1]);", "posts r:id w:title"],
  ["delete through a relation", "Post::find(1)->comments()->where('body', 1)->delete(); return 1;", "comments r:body,post_id d | posts r:id"],
  ["events in booted()", "Post::create(['title' => 1]); return 1;", "logs w:message | posts w:title", { "app/Models/Post.php": "use Illuminate\\Database\\Eloquent\\Model; class Post extends Model { protected $guarded = []; protected static function booted() { static::created(function ($post) { Log::create(['message' => 1]); }); } }".replace(/^/, "") }],
  ["a nullsafe relation", "return $request->user()?->posts()->count();", "posts r:user_id"],
  ["createMany and saveMany", "$p = Post::find(1); $p->comments()->createMany([['body' => 1]]); $p->comments()->save(new Comment(['body' => 2])); return 1;", "comments w:body,post_id | posts r:id"],
  ["a query with its own connection", "return Post::on('other')->where('title', 1)->count();", "posts r:title"],
  ["constraints in with() and withCount()", "Post::with(['comments' => fn ($q) => $q->where('body', 1)->with('user:id,name')])->withCount(['tags' => fn ($q) => $q->where('name', 1)])->get(); return 1;", "comments r:body,post_id,user_id | post_tag r:post_id,tag_id | posts | tags r:id,name | users r:id,name"],
  ["a global scope", "return Post::where('title', 1)->count();", "posts r:status,title", { "app/Models/Post.php": "use Illuminate\\Database\\Eloquent\\Model; class Post extends Model { protected static function booted() { static::addGlobalScope('live', fn ($q) => $q->where('status', 1)); } }" }],
  ["the attribute Scope", "return Post::hot()->count();", "posts r:views", { "app/Models/Post.php": "use Illuminate\\Database\\Eloquent\\Model; class Post extends Model { #[\\Illuminate\\Database\\Eloquent\\Attributes\\Scope] protected function hot($q) { $q->where('views', '>', 9); } }" }],
  ["dynamic where, whereBelongsTo and whereRelation", "Post::whereTitleAndStatus(1, 2)->count(); Post::whereBelongsTo(User::find(1))->count(); return Post::whereRelation('comments', 'body', 1)->count();", "comments r:body,post_id | posts r:status,title,user_id | users r:id"],
  ["a pivot with more columns", "Post::find(1)->tags()->attach(1, ['added' => 1]); Post::find(1)->tags()->sync([1]); return 1;", "post_tag r:post_id,tag_id w:post_id,tag_id d | posts r:id"],
  ["methods of an instance that go to a query", "$p = Post::find(1); return $p->newQuery()->latest('views')->first()->title . $p->comments()->max('id');", "comments r:id,post_id | posts r:id,title,views"],
  // -- queries inside queries
  ["whereIn with a function", "return DB::table('posts')->whereIn('id', function ($q) { $q->select('post_id')->from('comments')->where('body', 1); })->count();", "comments r:body,post_id | posts r:id"],
  ["whereIn with a query", "return Post::whereIn('id', Comment::where('body', 1)->select('post_id'))->count();", "comments r:body,post_id | posts r:id"],
  ["whereExists", "return DB::table('posts')->whereExists(fn ($q) => $q->select(DB::raw(1))->from('comments')->whereColumn('comments.post_id', 'posts.id'))->count();", "comments r:post_id | posts r:id"],
  ["a query in addSelect", "Post::addSelect(['last' => Comment::select('body')->whereColumn('post_id', 'posts.id')->limit(1)])->get(); return 1;", "comments r:body,post_id | posts r:id"],
  ["union", "return DB::table('posts')->select('id')->union(DB::table('comments')->select('post_id'))->get()->count();", "comments r:post_id | posts r:id"],
  ["a join with conditions", "return DB::table('posts')->join('comments', function ($j) { $j->on('posts.id', '=', 'comments.post_id')->where('comments.body', 1); })->count();", "comments r:body,post_id | posts r:id"],
  ["a join inside when()", "return DB::table('posts')->when($request->a, fn ($q) => $q->join('comments as c', 'c.post_id', '=', 'posts.id'))->count();", "comments r:post_id | posts r:id"],
  ["whereColumn, whereAny and nested arrays", "return DB::table('posts')->whereColumn('created_at', '<', 'updated_at')->whereAny(['title', 'body'], 'x')->where([['status', '=', 1], ['views', '>', 2]])->count();", "posts r:body,created_at,status,title,updated_at,views"],
  ["insertUsing", "DB::table('logs')->insertUsing(['message'], DB::table('posts')->select('title')); return 1;", "logs w:message | posts r:title"],
  ["insertGetId, increment and truncate", "DB::table('logs')->insertGetId(['message' => 1]); DB::table('posts')->where('id', 1)->increment('views', 2, ['status' => 1]); DB::table('tags')->truncate(); return 1;", "logs w:message | posts r:id,views w:status,views | tags d"],
  ["DB::table() of a query, and fromSub", "DB::table(Post::select('title'), 'p')->where('p.title', 1)->get(); DB::query()->fromSub(fn ($q) => $q->from('comments')->select('body'), 'c')->count(); return 1;", "comments r:body | posts r:title"],
  ["leftJoinSub with its results", "$n = DB::table('comments')->select('post_id')->selectRaw('MAX(id) AS newest')->groupBy('post_id'); return DB::table('posts')->leftJoinSub($n, 'n', 'n.post_id', '=', 'posts.id')->select('posts.title', 'n.newest')->count();", "comments r:id,post_id | posts r:id,title"],
  ["raw parts with a query of their own", "return DB::table('posts')->whereRaw('EXISTS (SELECT 1 FROM comments c WHERE c.post_id = posts.id AND c.body = ?)', [1])->orderByRaw('views DESC')->count();", "comments r:body,post_id | posts r:id,views"],
  ["SQL put together from pieces", "$w = ''; if ($request->a) { $w = 'AND p.status = 1'; } if ($request->b) { $w .= ' AND p.views > 1'; } $t = $request->old ? 'comments' : 'tags'; DB::select(\"SELECT p.title FROM posts p JOIN {$t} x ON x.id = p.id WHERE 1=1 {$w}\"); return 1;", "comments r:id | posts r:id,status,title,views | tags r:id"],
  ["SQL with a table that is not known", "return DB::select('SELECT id FROM ' . $request->t);", "?"],
  ["INSERT SELECT, UPDATE FROM and DELETE with a join", "DB::statement('INSERT INTO logs (message) SELECT title FROM posts WHERE views > 1'); DB::update('UPDATE posts SET status = c.body FROM comments c WHERE c.post_id = posts.id'); DB::delete('DELETE t FROM tags t JOIN post_tag x ON x.tag_id = t.id'); return 1;", "comments r:body,post_id | logs w:message | post_tag r:tag_id | posts r:id,title,views w:status | tags r:id d"],
  // -- control flow
  ["a job that is made with a fixed name takes one way", "Refresh::dispatch('a'); return $this->pick('b') . $this->old('c');", "comments | posts | tags", { "app/Http/Controllers/Refresh.php": "class Refresh { public function __construct(private string $what) {} public function handle() { match ($this->what) { 'a' => Post::count(), 'b' => Log::count(), default => Image::count() }; } }" },
    "private function pick($m) { if ($m === 'a') { return Log::count(); } return Comment::count(); } private function old($m) { switch ($m) { case 'x': case 'c': return Tag::count(); case 'y': return Log::count(); default: return Image::count(); } }"],
  ["a name from the request takes every way", "return $this->pick($request->m);", "comments | logs", {}, "private function pick($m) { if ($m === 'a') { return Log::count(); } return Comment::count(); }"],
  ["a list of tables in a loop", "foreach (['posts', 'comments'] as $t) { DB::table($t)->where('id', 1)->delete(); } return 1;", "comments r:id d | posts r:id d"],
  ["columns from only(), in a loop", "$d = []; foreach ($request->only(['title', 'status']) as $k => $v) { $d[$k] = $v; } Post::where('id', 1)->update($d); return 1;", "posts r:id w:status,title"],
  ["columns in a property, set in pieces", "$this->d['title'] = 1; if ($request->a) { $this->d['status'] = 1; } Post::create($this->d); return 1;", "posts w:status,title", {}, "private array $d = [];"],
  ["a guard that leaves early does not blur what follows", "$t = 'posts'; if ($request->a) { $t = 'comments'; return 0; } return DB::table($t)->count();", "posts"],
  ["a variable changed inside a function by reference", "$q = null; DB::transaction(function () use (&$q) { $q = Post::find(1); }); $q->update(['title' => 1]); return 1;", "posts r:id w:title"],
  ["arguments by name", "return $this->go(id: 1, table: 'posts');", "posts r:id", {}, "private function go(string $table, int $id) { return DB::table($table)->where('id', $id)->count(); }"],
  ["a method name that is not known", "$m = $request->m; return Post::find(1)->$m();", "posts r:id | ?"],
  ["both ways of try and finally", "try { Post::count(); } catch (\\Exception $e) { Comment::count(); } finally { Tag::count(); } return 1;", "comments | posts | tags"],
  ["loops and yield", "foreach (Post::cursor() as $i => $p) { $p->update(['status' => 1]); } foreach ($this->all() as $c) { $c->delete(); } return 1;", "comments r:id d | posts r:id w:status", {}, "private function all() { foreach (Comment::get() as $c) { yield $c; } }"],
  ["rows by reference and list()", "[$p, $c] = [Post::find(1), Comment::find(2)]; $c->update(['body' => $p->title]); return 1;", "comments r:id w:body | posts r:id,title"],
  ["an assignment inside a condition", "if ($p = Post::find(1)) { $p->delete(); } return 1;", "posts r:id d"],
  ["a transaction on another connection", "DB::connection('b')->transaction(function () { DB::table('logs')->insert(['message' => 1]); }); return 1;", "logs w:message"],
  ["a transaction begun by hand", "DB::beginTransaction(); Post::where('id', 1)->update(['title' => 1]); DB::commit(); return 1;", "posts r:id w:title"],
  // -- helpers of Laravel
  ["functions given to retry, rescue, once and defer", "retry(3, fn () => Post::count()); rescue(function () { Comment::count(); }, fn () => Tag::count()); once(fn () => Log::count()); defer(fn () => Image::where('id', 1)->delete()); return 1;", "comments | images r:id d | logs | posts | tags"],
  ["Cache::lock, DB::afterCommit and withoutEvents", "\\Illuminate\\Support\\Facades\\Cache::lock('x')->block(5, fn () => Post::count()); DB::afterCommit(fn () => Comment::count()); return Tag::withoutEvents(fn () => Tag::create(['name' => 1]));", "comments | posts | tags w:name"],
  ["a chain and a batch of jobs", "\\Illuminate\\Support\\Facades\\Bus::chain([new J1, new J2(Post::find(1))])->dispatch(); \\Illuminate\\Support\\Facades\\Bus::batch([new J3])->then(fn () => Tag::count())->dispatch(); return 1;", "comments | logs w:message | posts r:id w:status | tags",
    { "app/Http/Controllers/J1.php": "class J1 { public function handle() { Comment::count(); } }", "app/Http/Controllers/J2.php": "class J2 { public function __construct(public Post $post) {} public function handle() { $this->post->update(['status' => 1]); } }", "app/Http/Controllers/J3.php": "class J3 { public function handle() { Log::create(['message' => 1]); } }" }],
  ["the user, in every spelling", "auth()->user()->update(['name' => 1]); auth('api')->user()->posts()->count(); \\Auth::guard('x')->user()->country; return $request->user('api')->email;", "countries r:id | posts r:user_id | users r:country_id,email,id w:name", { "app/Models/User.php": "use Illuminate\\Database\\Eloquent\\Model; class User extends Model { protected $guarded = []; public function posts() { return $this->hasMany(Post::class); } public function country() { return $this->belongsTo(Country::class); } }" }],
  ["parts of validated input", "$request->validate(['title' => 'required', 'body' => 'nullable']); Post::create($request->safe()->only(['title'])); return Comment::create($request->safe()->merge(['body' => 1])->all());", "comments w:body | posts w:title | ?"],
  ["a list that is kept in a static variable", "return $this->all()->first()->title;", "posts r:title", {}, "private function all() { static $list; return $list ??= Post::get(); }"],
  ["collections: map, filter, groupBy and pluck", "return collect(DB::table('posts')->select('title', 'views')->get())->filter(fn ($p) => $p->views > 1)->groupBy('title')->map(fn ($g) => $g->first()->title);", "posts r:title,views"],
  ["chunks", "Post::where('status', 1)->chunkById(100, function ($posts) { foreach ($posts as $p) { $p->comments()->update(['body' => 1]); } }); return 1;", "comments r:post_id w:body | posts r:status"],
  ["a message with a query in its view data", "\\Illuminate\\Support\\Facades\\Mail::to($request->user())->send(new Welcome(Post::find(1))); return 1;", "comments r:post_id | posts r:id", { "app/Http/Controllers/Welcome.php": "class Welcome extends \\Illuminate\\Mail\\Mailable { public function __construct(public Post $post) {} public function content() { return ['c' => $this->post->comments]; } }" }],
  ["a pipeline", "return app(\\Illuminate\\Pipeline\\Pipeline::class)->send(Post::query())->through([OnlyLive::class])->thenReturn()->count();", "posts r:status", { "app/Http/Controllers/OnlyLive.php": "class OnlyLive { public function handle($query, $next) { return $next($query->where('status', 1)); } }" }],
  ["the pipe operator", "return 'posts' |> $this->count(...);", "posts", {}, "private function count($t) { return DB::table($t)->count(); }"],
  ["a raw value in an update", "DB::table('posts')->where('id', 1)->update(['views' => DB::raw('views + 1'), 'title' => DB::raw('UPPER(body)')]); return 1;", "posts r:body,id,views w:title,views"],
  ["a property that is a query", "$this->q = Post::query(); $this->narrow(); return $this->q->count();", "posts r:status", {}, "private $q; private function narrow() { $this->q->where('status', 1); }"],
  ["a query that is handed to a class", "return (new Filter(Post::query()))->apply();", "posts r:views", { "app/Http/Controllers/Filter.php": "class Filter { public function __construct(protected \\Illuminate\\Database\\Eloquent\\Builder $b) {} public function apply() { foreach (['views'] as $f) { $this->$f(); } return $this->b->count(); } private function views() { $this->b->where('views', 1); } }" }],
  ["findMany, destroy, soft and whereKey", "Post::findMany([1, 2]); Post::destroy([1]); Comment::whereKey(1)->delete(); return Post::whereIn('user_id', User::pluck('id'))->exists();", "comments r:id d | posts r:id,user_id d | users r:id"],
];

test("resources: single, a list, and a page", () => {
  const files = { "app/Http/Resources/PostResource.php": "class PostResource extends \\Illuminate\\Http\\Resources\\Json\\JsonResource { public function toArray($r) { return ['t' => $this->title, 'by' => $this->user->name]; } }" };
  for (const body of ["return new PostResource(Post::find(1));", "return PostResource::collection(Post::paginate());", "return PostResource::make(Post::first())->additional(['x' => 1]);", "return Post::first()->toResource(PostResource::class);"]) {
    const found = api(`${body}`.replaceAll("PostResource", "\\App\\Http\\Resources\\PostResource"), files), sent = Object.fromEntries(found.tables.map((t) => [t.name, t.sent.join()]));
    assert.deepEqual(sent, { posts: "title", users: "name" }, body);
  }
});

test("a link that leads back to its own folder does not hang", () => {
  const root = mkdtempSync(join(tmpdir(), "laravel-map-"));
  try {
    for (const folder of ["app", "routes"]) mkdirSync(join(root, folder));
    writeFileSync(join(root, "composer.json"), "{}");
    writeFileSync(join(root, "routes", "api.php"), "<?php Route::get('/a', fn () => 1);");
    symlinkSync(root, join(root, "app", "again"), "junction");
    assert.equal(analyze(root, "x").apis.length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const [name, body, expected, files, members] of cases) {
  test(name, () => {
    let code = body, more = members ?? "";
    if (body.startsWith("$save(")) { code = `$save = new Save; ${body}`; }
    assert.equal(show(api(code, files, more)), expected);
  });
}
