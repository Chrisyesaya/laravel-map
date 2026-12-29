// What happens around an API: jobs, events, notifications, commands and logging out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { api, flat, project, show } from "./build.ts";

const FILES = {
  "app/Models/User.php": "class User extends \\Illuminate\\Foundation\\Auth\\User { use \\Illuminate\\Notifications\\Notifiable; protected $guarded = []; }",
  "database/migrations/2030_01_01_000000_u.php": "return new class extends Migration { public function up() { Schema::table('users', function ($t) { $t->string('password'); $t->rememberToken(); }); } };",
  "app/Told.php": "class Told extends \\Illuminate\\Notifications\\Notification { public function __construct(public Post $post) {} public function via($n) { return ['mail']; } public function toMail($n) { return (new \\Illuminate\\Notifications\\Messages\\MailMessage)->line($this->post->title); } }",
  "app/Work.php": "class Work implements \\Illuminate\\Contracts\\Queue\\ShouldQueue { use \\Illuminate\\Foundation\\Bus\\Dispatchable; public function __construct(public Post $post) {} public function handle() { $this->post->update(['title' => 1]); } }",
  "app/Seen.php": "class Seen { use \\Illuminate\\Foundation\\Events\\Dispatchable; public function __construct(public Post $post) {} }",
  "app/Listeners/Drop.php": "class Drop { public function handle(\\App\\Seen $e) { $e->post->delete(); } }",
  "app/Console/Commands/Clean.php": "class Clean extends \\Illuminate\\Console\\Command { protected $signature = 'tags:clean {id : which} {--all}'; public function handle() { Tag::where('name', $this->argument('id'))->delete(); } }",
};
const CASES: [body: string, expected: string][] = [
  ["\\App\\Seen::dispatch(Post::first());", "posts r:id d"],
  ["\\App\\Seen::dispatchIf($request->x, Post::first());", "posts r:id d"],
  ["\\App\\Work::dispatchUnless($request->x, Post::first());", "posts r:id w:title"],
  ["\\App\\Work::withChain([new \\App\\Work(Post::first())])->dispatch(Post::first());", "posts r:id w:title"],
  ["\\Illuminate\\Support\\Facades\\Artisan::call('tags:clean', ['id' => 1]);", "tags r:name d"],
  ["\\Illuminate\\Support\\Facades\\Artisan::call('tags:clean 5 --all');", "tags r:name d"],
  ["\\Illuminate\\Support\\Facades\\Artisan::queue(\\App\\Console\\Commands\\Clean::class);", "tags r:name d"],
  ["\\Illuminate\\Support\\Facades\\Artisan::call('cache:clear');", "?"],
  ["\\Illuminate\\Support\\Facades\\Notification::route('mail', 'x')->notify(new \\App\\Told(Post::first()));", "posts r:title"],
  ["User::first()->unreadNotifications->markAsRead();", "notifications r:created_at,id,notifiable_id,notifiable_type,read_at w:read_at | users"],
  ["User::first()->unreadNotifications()->update(['read_at' => now()]);", "notifications r:created_at,notifiable_id,notifiable_type,read_at w:read_at | users"],
  ["\\Illuminate\\Support\\Facades\\Auth::logout();", "users r:id,remember_token w:remember_token"],
  ["auth('web')->logout();", "users r:id,remember_token w:remember_token"],
  ["\\Illuminate\\Support\\Facades\\Auth::logoutOtherDevices('x');", "users r:id,password w:password"],
];
for (const [body, expected] of CASES) test(`around an API: ${body}`, () => assert.equal(show(api(`${body} return 1;`, FILES)), expected));

test("a method of a trait of Laravel under another name", () => {
  const files = { ...FILES, "app/Models/User.php": "class User extends \\Illuminate\\Foundation\\Auth\\User { use \\Illuminate\\Foundation\\Auth\\Access\\Authorizable { can as protected first; } public function can($a, $b = []) { return $this->first($a, $b); } }",
    "app/Policies/PostPolicy.php": "class PostPolicy { public function edit(User $u, Post $p) { return Tag::where('name', $u->name)->exists(); } }" };
  assert.equal(show(api("return $request->user()->can('edit', Post::first()) ? 1 : 2;", files)), "posts | tags r:name | users r:name");
});

const DOMAIN = {
  "app/Domain/Notes.php": "class Notes { const PLURAL = 'comments'; public function getStatus() { return 1; } }",
  "app/Http/Resources/R.php": "class R extends \\Illuminate\\Http\\Resources\\Json\\JsonResource { public function toArray($r) { return []; } }",
  "app/Relationship.php": "class Relationship { public function __construct(private string $of, private ?string $name = null) {} public function name() { return $this->name ?? $this->of::PLURAL; } }",
};
const KNOWN: [title: string, body: string, expected: string][] = [
  ["a constant of a class in a variable", "$c = \\App\\Domain\\Notes::class; return Post::with($c::PLURAL)->get();", "comments r:post_id | posts"],
  ["a constant of a class in a property", "return Post::with((new \\App\\Relationship(\\App\\Domain\\Notes::class))->name())->get();", "comments r:post_id | posts"],
  ["the answer of a resource around an object", "return (new \\App\\Http\\Resources\\R(new \\App\\Domain\\Notes))->response()->setStatusCode(201)->header('a', 'b');", ""],
  ["a lock of PostgreSQL", "DB::selectOne(\"SELECT pg_try_advisory_xact_lock(hashtext('x'), ?) AS locked\", [1]); return 1;", ""],
  ["withPivot() where a relation is loaded", "return Post::with(['tags' => fn ($q) => $q->select('tags.name')->withPivot('role')->wherePivot('tag_id', 1)])->get();", "post_tag r:post_id,tag_id | posts | tags r:id,name"],
];
for (const [title, body, expected] of KNOWN) test(title, () => assert.equal(show(api(body, DOMAIN)), expected));

const HELPERS = {
  "composer.json": '{"autoload": {"psr-4": {"App\\\\": "app/"}, "files": ["app/helpers.php"]}}',
  "app/helpers.php": "const BOTH = [\\App\\Models\\Post::class, \\App\\Models\\Comment::class]; const ONE = OTHER; define('OTHER', 'tags'); const LOOP = LOOP;",
  "app/Models/Tokens.php": "trait Tokens { use \\Laravel\\Sanctum\\HasApiTokens { tokens as private own; } public function mine() { return $this->own(); } }",
  "app/Models/User.php": "class User extends \\Illuminate\\Foundation\\Auth\\User { use Tokens; }",
};
const OUTSIDE: [title: string, body: string, expected: string][] = [
  ["classes in a constant outside a class", "foreach (BOTH as $m) $m::where('user_id', 1)->first(); return 1;", "comments r:user_id | posts r:user_id"],
  ["a table in define()", "return DB::table(ONE)->get();", "tags"],
  ["a constant that names itself", "return DB::table(LOOP)->get();", "?"],
  ["a method that a trait renamed in another trait", "return \\App\\Models\\User::first()->mine()->get();", "personal_access_tokens r:tokenable_id,tokenable_type | users"],
];
for (const [title, body, expected] of OUTSIDE) test(title, () => assert.equal(show(api(body, HELPERS)), expected));

const TOLD: [title: string, body: string, expected: string, files?: Record<string, string>][] = [
  ["on a foreach", "/** @var \\App\\Models\\Post $p */\nforeach (unknown() as $p) { $x = $p->comments; } return 1;", "comments r:post_id"],
  ["inside a foreach", "foreach (unknown() as $p) {\n/** @var \\App\\Models\\Post $p */\n$x = $p->comments; } return 1;", "comments r:post_id"],
  ["on an assignment, or null", "/** @var \\App\\Models\\Post|null $p */\n$p = session('x'); return $p?->comments;", "comments r:post_id"],
  ["a collection", "/**\n * @var \\Illuminate\\Support\\Collection<int, \\App\\Models\\Post> $l\n */\n$l = session('x'); foreach ($l as $p) { $p->comments; } return 1;", "comments r:post_id"],
  ["a list", "/** @var \\App\\Models\\Post[] $l */\n$l = session('x'); foreach ($l as $p) { $p->comments; } return 1;", "comments r:post_id"],
  ["a parameter", "return app(\\App\\S::class)->a(session('x'));", "comments r:post_id", { "app/S.php": "class S {\n/**\n * Text.\n *\n * @param \\App\\Models\\Post $p The post\n */\npublic function a($p) { return $p->comments; } }" }],
  ["not against what the code says", "/** @var \\App\\Models\\Tag $p */\n$p = Post::first(); return $p->comments;", "comments r:post_id | posts"],
  ["nothing but text", "/** @var string $p */\n$p = session('x'); return $p;", ""],
];
for (const [title, body, expected, files] of TOLD) test(`a type in a comment: ${title}`, () => assert.equal(show(api(body, files)), expected));

test("a relation of something that is not known", () => {
  const texts = (body: string) => flat(api(body).steps).filter((s) => s.kind === "unsure").map((s) => s.text);
  assert.deepEqual(texts("$t = session()->get('t'); foreach ($t['post']->comments as $c) { $c->body; } return 1;"), ["$t['post']->comments may load a relation, but it is not clear what $t['post'] is"]);
  assert.deepEqual(texts("$t = session()->get('t'); return $t->title;"), []);
});

test("groups of objects are lists of objects", () => {
  const files = { "app/D.php": "class D { public function go() { return DB::table('tags')->get(); } }", "app/S.php": "class S {\n/** @param Collection<int, \\App\\D> $l */\npublic function a(\\Illuminate\\Support\\Collection $l) { return $l->groupBy('x')->map(fn ($group) => $group->first()->go()); } }" };
  for (const list of ["unknown()", "collect([new \\App\\D])"]) assert.equal(show(api(`return app(\\App\\S::class)->a(${list});`, files)), "tags");
});

const NAMED: string[] = ["(new \\App\\D)->go(b: Post::first(), a: 1)", "app(\\App\\D::class)->go(1, c: 2, b: Post::first())", "\\App\\D::st(b: Post::first(), a: 1)", "(new \\App\\D)(b: Post::first(), a: 1)", "(new \\App\\N(b: Post::first(), a: 1))->b->comments",
  "\\App\\N::dispatch(b: Post::first(), a: 1)", "\\App\\N::dispatchIf(true, b: Post::first(), a: 1)", "dispatch(new \\App\\N(b: Post::first()))", "(function ($a, $b = null) { return $b->comments; })(b: Post::first(), a: 1)"];
const TAKES = { "app/D.php": "class D { public function go($a, $b = null, $c = null) { return $b->comments; } public static function st($a, $b = null) { return $b->comments; } public function __invoke($a, $b = null) { return $b->comments; } }",
  "app/N.php": "class N { public function __construct(public $a = null, public $b = null) {} public function handle() { return $this->b->comments; } }" };
for (const body of NAMED) test(`arguments by name: ${body}`, () => assert.equal(show(api(`${body}; return 1;`, TAKES)), "comments r:post_id | posts"));

test("what middleware does to a table that the API uses too stands beside it", () => {
  const { apis } = project({ "routes/api.php": "Route::middleware(\\App\\Http\\Middleware\\Seen::class)->group(function () { Route::get('/a', [\\App\\Http\\Controllers\\C::class, 'a']); Route::get('/b', [\\App\\Http\\Controllers\\C::class, 'b']); });",
    "app/Http/Middleware/Seen.php": "class Seen { public function handle($request, $next) { User::where('id', 1)->update(['name' => 'x']); return $next($request); } }",
    "app/Http/Controllers/C.php": "class C { public function a() { return Tag::count(); } public function b() { return User::pluck('email'); } }" });
  const users = apis.map((a) => a.tables.find((t) => t.name === "users"));
  assert.deepEqual(users.map((t) => [t?.middleware, t?.write, t?.before]), [[true, ["name"], undefined], [false, [], { read: ["id"], write: ["name"] }]]);
});

test("a step that asks the database has its query as it is written", () => {
  const code = (body: string) => flat(api(body).steps).filter((s) => s.table).map((s) => s.code);
  assert.deepEqual(code("return Post::where('title', 'x')\n        ->with('comments')\n        ->get();").slice(0, 1), ["Post::where('title', 'x')\n    ->with('comments')\n    ->get()"]);
  assert.deepEqual(code("Post::create(['title' => 1]); return 1;"), ["Post::create(['title' => 1])"]);
  assert.ok(!JSON.stringify(code("Post::where(['title' => 'x', 'password' => 'hunter2hunter2'])->get(); return 1;")).includes("hunter2"), "a secret in the code is hidden");
});
