// Addresses, their middleware, and tables from migrations. Expectations were derived by reading the PHP.
import assert from "node:assert/strict";
import { test } from "node:test";
import { project, show } from "./build.ts";

const C = { "app/Http/Controllers/XController.php": "class XController { public function __call($a, $b) {} public function index() { return Post::count(); } public function show($id) { return Post::find($id); } public function store() {} public function update() {} public function destroy() {} public function edit() {} public function create() {} }" };
const X = "\\App\\Http\\Controllers\\XController::class";
const ids = (files: Record<string, string>) => project({ ...C, ...files }).apis.map((a) => a.id);

test("groups by controller, prefix, name and a file of their own", () => {
  assert.deepEqual(ids({
    "routes/api.php": `Route::prefix('v1')->group(function () {
        Route::controller(${X})->prefix('posts')->group(function () { Route::get('/', 'index'); Route::get('/{id}', 'show'); });
        Route::middleware('auth')->prefix('admin')->group(base_path('routes/admin.php'));
        require __DIR__ . '/more.php';
      });`,
    "routes/admin.php": `Route::get('/stats', [${X}, 'index']);`, "routes/more.php": `Route::get('/more', [${X}, 'index']);`,
  }), ["GET /api/v1/posts", "GET /api/v1/posts/{id}", "GET /api/v1/admin/stats", "GET /api/v1/more"]);
});

test("the prefix of bootstrap/app.php, and more files of routes", () => {
  assert.deepEqual(ids({
    "bootstrap/app.php": "return Application::configure(basePath: dirname(__DIR__))->withRouting(web: __DIR__.'/../routes/web.php', api: __DIR__.'/../routes/api.php', apiPrefix: 'rest/v2', then: function () { Route::middleware('api')->prefix('hooks')->group(base_path('routes/hooks.php')); })->create();",
    "routes/api.php": `Route::get('/a', [${X}, 'index']);`, "routes/hooks.php": `Route::post('/b', [${X}, 'store']);`,
  }).sort(), ["GET /rest/v2/a", "POST /hooks/b"]);
});

test("the prefixes of an older RouteServiceProvider", () => {
  assert.deepEqual(ids({
    "app/Providers/RouteServiceProvider.php": "class RouteServiceProvider { public function boot() { Route::middleware('api')->prefix('api')->group(base_path('routes/api.php')); Route::middleware('api')->prefix('api/partner')->group(base_path('routes/partner.php')); } }",
    "routes/api.php": `Route::get('/a', [${X}, 'index']);`, "routes/partner.php": `Route::get('/b', [${X}, 'index']);`,
  }).sort(), ["GET /api/a", "GET /api/partner/b"]);
});

test("resources: only, except, nested, shallow, singleton and renamed parameters", () => {
  const list = ids({ "routes/api.php": `Route::apiResource('posts.comments', ${X})->shallow()->only(['index', 'show']);
    Route::resource('photos', ${X})->except(['create', 'edit', 'store', 'destroy'])->parameters(['photos' => 'pic']);
    Route::apiResources(['tags' => ${X}], ['only' => ['index']]); Route::singleton('profile', ${X})->only('show'); Route::apiResource('files', ${X}, ['only' => ['show']]);` });
  assert.deepEqual(list, ["GET /api/posts/{post}/comments", "GET /api/comments/{comment}", "GET /api/photos", "GET /api/photos/{pic}", "PUT /api/photos/{pic}", "GET /api/tags", "GET /api/profile", "GET /api/files/{file}"]);
});

test("routes in a loop, and other verbs", () => {
  assert.deepEqual(ids({ "routes/web.php": `foreach (['a', 'b'] as $x) { Route::get("/$x", [${X}, 'index']); } Route::match(['get', 'post'], '/m', [${X}, 'index']); Route::any('/any', ${X}); Route::redirect('/old', '/new'); Route::view('/page', 'page');` }),
    ["GET /a", "GET /b", "GET /m", "POST /m", "ANY /any"]);
});

test("middleware: of the controller, without some, and names of groups", () => {
  const files = {
    "app/Http/Middleware/Track.php": "class Track { public function handle($request, $next) { Log::create(['message' => 1]); return $next($request); } }",
    "app/Http/Middleware/Seen.php": "class Seen { public function handle($request, $next) { $r = $next($request); User::where('id', 1)->update(['name' => 1]); return $r; } }",
    "bootstrap/app.php": "return Application::configure()->withMiddleware(function ($m) { $m->group('own', [\\App\\Http\\Middleware\\Seen::class]); $m->alias(['track' => \\App\\Http\\Middleware\\Track::class]); })->create();",
    "app/Http/Controllers/OldController.php": "class OldController { public function __construct() { $this->middleware('track')->only('index'); } public function index() { return 1; } public function show() { return 1; } }",
    "app/Http/Controllers/NewController.php": "use Illuminate\\Routing\\Controllers\\{HasMiddleware, Middleware}; class NewController implements HasMiddleware { public static function middleware(): array { return ['own', new Middleware('track', except: ['show'])]; } public function index() { return 1; } public function show() { return 1; } }",
    "routes/api.php": "use App\\Http\\Controllers\\{OldController, NewController}; Route::get('/o', [OldController::class, 'index']); Route::get('/o1', [OldController::class, 'show']); Route::get('/n', [NewController::class, 'index']); Route::get('/n1', [NewController::class, 'show']); Route::middleware(['own', 'track'])->group(function () { Route::get('/g', fn () => 1); Route::get('/w', fn () => 1)->withoutMiddleware('track'); });",
  };
  const found = Object.fromEntries(project(files).apis.map((a) => [a.uri, a.tables.filter((t) => t.middleware).map((t) => t.name).sort().join(" ")]));
  assert.deepEqual(found, { "/api/o": "logs", "/api/o1": "", "/api/n": "logs users", "/api/n1": "users", "/api/g": "logs users", "/api/w": "users" });
});

test("a table that only a different route file of the same project uses is not mixed in", () => {
  const { apis } = project({ ...C, "routes/api.php": `Route::get('/a', [${X}, 'index']); Route::get('/b', fn () => Comment::count());` });
  assert.deepEqual(apis.map(show), ["posts", "comments"]);
});

const schema = (code: string, more: Record<string, string> = {}) => Object.fromEntries(project({ "routes/api.php": "", "database/migrations/2025_01_01_000000_x.php": `<?php use Illuminate\\Support\\Facades\\Schema; return new class { public function up() { ${code} } public function down() { Schema::drop('posts'); } };`, ...more })
  .tables.map((t) => [t.name, t.columns.map((c) => `${c.name}${c.references ? `>${c.references.table}.${c.references.column}` : ""}`).join(" ")]));

test("migrations that change, rename and remove", () => {
  const t = schema(`Schema::table('logs', function ($t) { $t->string('level')->after('id'); $t->renameColumn('message', 'text'); $t->foreignIdFor(\\App\\Models\\User::class)->constrained(); $t->after('text', function ($t) { $t->integer('size'); }); });
    Schema::rename('images', 'pictures'); Schema::table('pictures', function ($t) { $t->dropMorphs('imageable'); $t->dropColumn(['url']); $t->ulid(); });
    Schema::dropColumns('posts', ['views']); Schema::dropIfExists('taggables');
    Schema::table('comments', function ($t) { $t->dropConstrainedForeignId('user_id'); $t->foreign('post_id')->references('id')->on('posts'); });
    if (!Schema::hasColumn('tags', 'color')) { Schema::table('tags', fn ($t) => $t->string('color')); }`);
  assert.equal(t.logs, "id text level user_id>users.id size");
  assert.equal(t.pictures, "id ulid");
  assert.equal(t.images, undefined);
  assert.equal(t.taggables, undefined);
  assert.doesNotMatch(t.posts, /views/);
  assert.equal(t.comments, "id post_id>posts.id body");
  assert.equal(t.tags, "id name color");
});

test("migrations with names in constants, a loop, another connection and plain SQL", () => {
  const t = schema(`Schema::create((new \\App\\Models\\Extra)->getTable(), function ($t) { $t->id(); });
    foreach (['a_one', 'a_two'] as $name) { Schema::create($name, function ($t) { $t->id(); }); }
    Schema::connection('second')->create('far', function ($t) { $t->id(); }); $table = 'held'; Schema::create($table, function ($t) { $t->id(); });
    DB::statement('ALTER TABLE logs ADD COLUMN extra text'); DB::statement('CREATE TABLE plain (id int primary key, "full name" varchar(20) not null, constraint c unique (id))');`,
  { "app/Models/Extra.php": "use Illuminate\\Database\\Eloquent\\Model; class Extra extends Model { protected $table = 'extra_rows'; }" });
  for (const name of ["extra_rows", "a_one", "a_two", "far", "held"]) assert.equal(t[name], "id", name);
  assert.match(t.logs, /extra$/);
  assert.equal(t.plain, "id full name");
});

test("the same name on two connections, and in two databases, stays two tables", () => {
  const { apis, tables } = project({ ".env.example": "DB_CONNECTION=mysql\n", "routes/api.php": `Route::get('/a', fn () => DB::table('users')->where('email', 1)->count()); Route::get('/b', fn () => DB::connection('old')->table('users')->where('login', 1)->count());
    Route::get('/c', fn () => DB::connection('mysql')->table('users')->where('name', 1)->count()); Route::get('/d', fn () => Far::where('login', 1)->count());
    Route::get('/e', fn () => DB::select('SELECT u.a, v.b FROM one.dbo.unit u JOIN two.dbo.unit v ON v.id = u.id'));`.replace("Far::", "\\App\\Models\\Far::"),
    "app/Models/Far.php": "use Illuminate\\Database\\Eloquent\\Model; class Far extends Model { protected $connection = 'old'; protected $table = 'users'; }" });
  assert.deepEqual(apis.map(show), ["users r:email", "old:users r:login", "users r:name", "old:users r:login", "one.dbo:unit r:a,id | two.dbo:unit r:b,id"]);
  assert.equal(tables.find((t) => t.name === "old:users")!.place, "old");
  // A table that only another connection has keeps its plain name, whoever asks for it.
  const far = project({ ".env.example": "DB_CONNECTION=mysql\n", "routes/api.php": "Route::get('/a', fn () => DB::connection('old')->table('far')->where('x', 1)->update(['y' => 1]));" });
  assert.deepEqual(far.apis.map(show), ["far r:x w:y"]);
  assert.ok(!far.tables.some((t) => t.name.includes(":")));
});
