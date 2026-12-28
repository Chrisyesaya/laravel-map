// The map may say that it is not certain. It must never leave something out without a word.
// Each case hides a use of a table behind code that is hard to follow. The expectation was derived from the PHP:
// either the tables are found, or the map says so with "?".
import assert from "node:assert/strict";
import { test } from "node:test";
import { api, flat, project, show } from "./build.ts";

const C = "app/Http/Controllers/", facades = "\\Illuminate\\Support\\Facades\\";
const cases: [name: string, body: string, expected: string, files?: Record<string, string>, members?: string][] = [
  // -- something is called on a value that is not known
  ["a parameter without a type", "return $this->go($request->input('x'));", "?", {}, "private function go($thing) { return $this->make2()->firstOrFail(); } private function make2() { return unknown_helper(); }"],
  ["a property that nothing sets", "return $this->repo->find(1);", "?", {}, "protected $repo;"],
  ["save() on a property that nothing sets", "$this->post->save(); return 1;", "?", {}, "protected $post;"],
  ["a class that is chosen while running", "$c = $request->type; $x = new $c; $x->save(); return 1;", "?"],
  ["something out of the container by a name that is not known", "return app('posts')->latest()->get();", "?"],
  ["a method of the project on something that is not known", "return app('stats')->countPosts();", "?", { [`${C}Stats.php`]: "class Stats { public function countPosts() { return Post::count(); } }" }],
  ["a static call on a class that is chosen while running", "$c = $request->type; $c::refreshAll(); return 1;", "?", { [`${C}Stats.php`]: "class Stats { public static function refreshAll() { Post::query()->update(['views' => 0]); } }" }],
  ["a row that middleware put into the request", "$request->attributes->get('post')->update(['title' => 1]); return 1;", "?"],
  ["the model of the route, asked by name", "$request->route('post')->delete(); return 1;", "?"],
  ["a model out of the cache", `${facades}Cache::get('post')->delete(); return 1;`, "?"],
  ["one of two values is not known", "$q = $request->a ? Post::query() : app('other'); return $q->where('title', 1)->count();", "posts r:title | ?"],
  ["rows in pieces", "foreach (Post::where('status', 1)->get()->chunk(10) as $some) { foreach ($some as $p) { $p->delete(); } } return 1;", "posts r:id,status d"],
  ["a method whose name is in a variable whose name is in a variable", "$a = 'b'; $b = $request->m; $this->$$a(); Post::find(1)->$$a(); return 1;", "posts r:id | ?"],
  ["a column whose name is not known, read", "$p = Post::find(1); $x = $p->{$request->a}; return 1;", "posts r:id | ?"],
  ["a column whose name is partly known", "$p = Post::find(1); $x = $p->{'vie' . $request->a}; return 1;", "posts r:id,views"],
  ["a column whose name is one of a list", "$p = Post::find(1); foreach (['title', 'body'] as $f) { $x = $p->$f; } return 1;", "posts r:body,id,title"],
  ["columns that are named with numbers of a list", "foreach (DB::table('sizes')->get() as $s) { foreach ([10, 20] as $n) { $x = $s->{\"price_{$n}\"}; $s->{\"made_$n\"} = 1; $y = $s->{\"made_$n\"}; } } return 1;", "sizes r:price_10,price_20"],
  ["a column whose name is not known, changed", "$p = Post::find(1); $p->{$request->a} = 1; $p->save(); return 1;", "posts r:id | ?"],
  // -- the method has no code that can be read
  ["a method that does not exist", "return $this->missing();", "?"],
  ["a method of a model that a package adds", "Post::find(1)->assignRole('x'); return 1;", "posts r:id | ?"],
  ["a repository of a package", "return $this->posts->find(1);", "?", { "app/Repositories/Posts.php": "class Posts extends \\Acme\\Repository\\BaseRepository { public function model() { return Post::class; } }" }, "public function __construct(private \\App\\Repositories\\Posts $posts) {}"],
  ["__call hands on to a model", "return (new Proxy)->count();", "posts", { [`${C}Proxy.php`]: "class Proxy { public function __call($name, $arguments) { return Post::query()->{$name}(...$arguments); } }" }],
  ["a facade of the project", "return Stats::total();", "posts", { [`${C}Stats.php`]: "class Stats extends \\Illuminate\\Support\\Facades\\Facade { protected static function getFacadeAccessor() { return Counter::class; } }", [`${C}Counter.php`]: "class Counter { public function total() { return Post::count(); } }" }],
  ["a facade with a name that is not known", "return Stats::total();", "?", { [`${C}Stats.php`]: "class Stats extends \\Illuminate\\Support\\Facades\\Facade { protected static function getFacadeAccessor() { return 'stats'; } }", [`${C}Counter.php`]: "class Counter { public function total() { return Post::count(); } }" }],
  // -- code of the project that something outside runs
  ["an export that a package runs", "return \\Maatwebsite\\Excel\\Facades\\Excel::download(new PostsExport, 'x.xlsx');", "?", { [`${C}PostsExport.php`]: "class PostsExport { public function query() { return Post::query(); } }" }],
  ["a class handed to a new object of a package", "(new \\Acme\\Runner(new Work))->start(); return 1;", "?", { [`${C}Work.php`]: "class Work { public function go() { Post::count(); } }" }],
  ["a command", `${facades}Artisan::call('posts:clean'); return 1;`, "?"],
  ["a function in a list for a package", "return new \\Acme\\Grid(['rows' => fn () => Post::count()]);", "?"],
  ["a job that is not known", "dispatch(app('job')); return 1;", "?"],
  // -- places that Laravel calls by itself
  ["a condition of match", "return match (true) { Post::where('title', 1)->exists() => 'a', default => 'b' };", "posts r:title"],
  ["a rule that is a function", "$request->validate(['title' => ['required', function ($a, $v, $fail) { if (Post::where('title', $v)->exists()) { $fail('x'); } }]]); return 1;", "posts r:title"],
  ["a rule that is a class", "$request->validate(['title' => [new Free]]); return 1;", "posts r:title", { [`${C}Free.php`]: "class Free { public function validate($a, $v, $fail) { if (Post::where('title', $v)->exists()) { $fail('x'); } } }" }],
  ["more conditions of Rule::unique", "$request->validate(['title' => [\\Illuminate\\Validation\\Rule::unique('posts', 'title')->where('status', 1)->where(fn ($q) => $q->where('views', 1))]]); return 1;", "posts r:status,title,views"],
  ["rules in a variable", "$rules = ['title' => 'unique:posts,title']; $request->validate($rules); return 1;", "posts r:title"],
  ["rules in a variable, given to Validator", `$rules = ['title' => ['exists:posts,title']]; ${facades}Validator::make($request->all(), $rules)->validate(); return 1;`, "posts r:title"],
  ["what a form request does before and after", "return $this->store(app(Save::class));", "comments | posts", { "routes/api.php": "Route::get('/x', [\\App\\Http\\Controllers\\XController::class, 'store']);", [`${C}Save.php`]: "class Save extends \\Illuminate\\Foundation\\Http\\FormRequest { public function rules() { return ['a' => 'required']; } protected function prepareForValidation() { Post::count(); } public function withValidator($v) { $v->after(function ($v) { Comment::count(); }); } }" }, "public function store(Save $request) { return 1; }"],
  ["a policy, asked through the user", "if ($request->user()->can('update', Post::find(1))) { return 1; } return 2;", "comments r:body | posts r:id", { "app/Policies/PostPolicy.php": "class PostPolicy { public function update(User $user, Post $post) { return Comment::where('body', 1)->exists(); } }" }],
  ["a gate", `${facades}Gate::authorize('see-stats'); return 1;`, "comments", { "app/Providers/P.php": `class P { public function boot() { ${facades}Gate::define('see-stats', fn ($user) => Comment::count() > 1); } }` }],
  ["a listener that a provider names", "event(new Seen); return 1;", "logs w:message", { [`${C}Seen.php`]: "class Seen {}", [`${C}Note.php`]: "class Note { public function handle($e) { Log::create(['message' => 1]); } }", "app/Providers/P.php": `class P { public function boot() { ${facades}Event::listen(\\App\\Http\\Controllers\\Seen::class, \\App\\Http\\Controllers\\Note::class); } }` }],
  ["a listener that is a function", "event(new Seen); return 1;", "logs w:message", { [`${C}Seen.php`]: "class Seen {}", "app/Providers/P.php": `class P { public function boot() { ${facades}Event::listen(function (\\App\\Http\\Controllers\\Seen $e) { Log::create(['message' => 1]); }); } }` }],
  ["an accessor that gives a model", "return Post::find(1)->newest->body;", "comments r:body,post_id | posts r:id", { "app/Models/Post.php": "use Illuminate\\Database\\Eloquent\\Model; class Post extends Model { public function comments() { return $this->hasMany(Comment::class); } public function getNewestAttribute() { return $this->comments()->first(); } }" }],
];

for (const [name, body, expected, files, members] of cases) test(name, () => assert.equal(show(api(body, files, members)), expected));

for (const [name, how] of [["middleware", "->middleware('can:update,post')"], ["can() of a route", "->can('update', 'post')"]]) test(`a policy, asked by ${name}`, () => {
  const found = project({ "routes/api.php": `Route::get('/posts/{post}', [\\App\\Http\\Controllers\\XController::class, 'x'])${how};`,
    [`${C}XController.php`]: "class XController { public function x(Post $post) { return 1; } }", "app/Policies/PostPolicy.php": "class PostPolicy { public function update(User $user, Post $post) { return Comment::where('body', 1)->exists(); } }" }).apis[0];
  assert.deepEqual(found.tables.find((t) => t.name === "comments")?.read, ["body"]);
});

// The opposite matters too: a map that doubts everything says nothing.
const plain: [name: string, body: string, members?: string][] = [
  ["dates, texts and files", `$d = \\Carbon\\Carbon::parse($request->d)->startOfDay()->format('Y'); ${facades}Storage::disk('x')->put('a', $d); ${facades}Log::info('x', ['a' => $d]); return \\Illuminate\\Support\\Str::of($d)->upper()->value();`],
  ["headers and uploads", "$f = $request->file('a'); $f->store('x'); return $request->headers->get('x') . $request->header('y') . $f->getSize();"],
  ["plain lists", "$c = collect([1, 2])->map(fn ($x) => $x * 2)->filter(); return $c->first() + $c->count() + $c->sum() + collect(range(1, 3))->map(fn ($x) => [$x])->first() + collect($request->a)->first();"],
  ["numbers out of the cache", `return ${facades}Cache::remember('x', 5, fn () => 5) + (int) ${facades}Cache::get('n');`],
  ["errors", "try { throw new \\RuntimeException('x'); } catch (\\Throwable $e) { report($e); return response()->json(['m' => $e->getMessage()], 500); }"],
  ["a parameter that is a text", "return $this->go('a');", "private function go(string $t) { return strtoupper(trim($t)); }"],
];
for (const [name, body, members] of plain) test(`no doubt about ${name}`, () => {
  const found = api(body, {}, members);
  assert.deepEqual(flat(found.steps).filter((s) => s.kind === "unsure").map((s) => s.text), []);
});

test("every use of a table is in a map or in the list of code that no API reaches", () => {
  const found = project({ "routes/api.php": "Route::get('/x', [\\App\\Http\\Controllers\\XController::class, 'x']);",
    [`${C}XController.php`]: "class XController {\n public function x() { return Post::count(); }\n private function dead() { return Comment::count(); }\n public function __destruct() { DB::table('logs')->insert(['message' => 1]); } }",
    "app/Console/Commands/Clean.php": "class Clean extends \\Illuminate\\Console\\Command { public function handle() { Tag::query()->delete(); } }" });
  assert.deepEqual(found.apis[0].tables.map((t) => t.name), ["posts"]);
  assert.deepEqual(found.unreached.map((u) => u.name), ["Clean::handle()", "XController::dead()", "XController::__destruct()"]);
  assert.ok(found.unreached.every((u) => u.line > 0));
});

const NAMES: [string, string][] = [["$p->trashed()", "deleted_at"], ["$p->isDirty('status')", "status"], ["$p->wasChanged(['title', 'status'])", "status,title"], ["$p->isClean('title')", "title"], ["$p->getRawOriginal('title')", "title"],
  ["$p->offsetGet('title')", "title"], ["$p->getAttributes()['title']", "title"], ["$p->getChanges()['title']", "title"], ["$p->getAttributeValue('title')", "title"]];
for (const [body, columns] of NAMES) test(`a column that is only named: ${body}`, () => assert.equal(show(api(`$p = Post::withTrashed()->first(); $x = ${body}; return 1;`, {
  "database/migrations/2030_01_01_000000_d.php": "return new class extends Migration { public function up() { Schema::table('posts', function ($t) { $t->softDeletes(); }); } };",
  "app/Models/Post.php": "class Post extends \\Illuminate\\Database\\Eloquent\\Model { use \\Illuminate\\Database\\Eloquent\\SoftDeletes; protected $guarded = []; }" })), `posts r:${columns}`));
for (const call of ["partition('user_id')", "every('user_id')", "some('user_id', 1)", "sole('user_id', 1)", "duplicates('user_id')", "median('user_id')", "doesntContain('user_id', 1)"]) {
  test(`a column that a list of rows is asked by: ${call}`, () => assert.equal(show(api(`$x = Comment::all()->${call}; return 1;`)), "comments r:user_id"));
}

test("a copy of the columns of a row that is changed and written again", () => {
  const one = api("$row = Post::first()->getAttributes(); $row['title'] = 1; DB::table('posts')->insert($row); return 1;");
  assert.deepEqual([one.tables[0].write.includes("title"), one.unsure > 0], [true, true]);
});
