// What is registered in one place and runs in another: observers, functions at a change of a row, rules, limits and bindings.
import assert from "node:assert/strict";
import { test } from "node:test";
import { api, flat, project, show } from "./build.ts";

const LOG = "DB::table('logs')->insert(['message' => 1]);", T = "\\App\\Models\\Thing", O = "\\App\\Observers\\TO";
const base: Record<string, string> = {
  "app/Models/Thing.php": "class Thing extends \\Illuminate\\Database\\Eloquent\\Model { protected $table = 'posts'; protected $guarded = []; }",
  "app/Observers/TO.php": `class TO { public function created($t) { ${LOG} } public function kept($t) { ${LOG} } public function handle($e, $d = null) { ${LOG} } }`,
};
const prov = (body: string, members = "") => ({ "app/Providers/EventServiceProvider.php": `class EventServiceProvider extends \\Illuminate\\Foundation\\Support\\Providers\\EventServiceProvider { ${members} public function boot() { ${body} } }` });
const mod = (body: string, members = "") => ({ "app/Models/Thing.php": `class Thing extends \\Illuminate\\Database\\Eloquent\\Model { protected $table = 'posts'; protected $guarded = []; protected static function booted() { ${body} } ${members} }` });
/** Each of these has to be found when a row is made. */
const t = (title: string, files: Record<string, string>) => test(`at a new row: ${title}`, () => {
  const one = api("\\App\\Models\\Thing::create(['title' => 1]); return 1;", { ...base, ...files });
  assert.equal(show(one), "logs w:message | posts w:title");
});
t("observers prop",prov("",`protected $observers = [${T}::class => [${O}::class]];`));
t("observers prop one",prov("",`protected $observers = [${T}::class => ${O}::class];`));
t("observe in provider",prov(`${T}::observe(${O}::class);`));
t("observe loop",prov(`foreach ([${T}::class] as $m) { $m::observe(${O}::class); }`));
t("observe loop pairs",prov(`foreach ([${T}::class => ${O}::class] as $m => $o) { $m::observe($o); }`));
t("observe loop property",prov(`foreach ($this->mine as $m => $o) { $m::observe($o); }`,`protected $mine = [${T}::class => ${O}::class];`));
t("observe string",prov(`${T}::observe('App\\Observers\\TO');`));
t("observe new",prov(`${T}::observe(new ${O});`));
t("observe app",prov(`${T}::observe(app(${O}::class));`));
t("closure in provider",prov(`${T}::created(function ($t) { ${LOG} });`));
t("arrow in provider",prov(`${T}::created(fn ($t) => DB::table('logs')->insert(['message' => 1]));`));
t("callable in provider",prov(`${T}::created([${O}::class, 'kept']);`));
t("Class@method in provider",prov(`${T}::created('App\\Observers\\TO@kept');`));
t("eloquent.created listen",prov(`Event::listen('eloquent.created: App\\Models\\Thing', function ($t) { ${LOG} });`));
t("eloquent.created listen class",prov(`Event::listen('eloquent.created: '.${T}::class, ${O}::class);`));
t("eloquent.created wildcard",prov(`Event::listen('eloquent.created: *', ${O}::class);`));
t("eloquent.* wildcard",prov(`Event::listen('eloquent.*', ${O}::class);`));
t("listen prop eloquent",prov("",`protected $listen = ['eloquent.created: App\\Models\\Thing' => [${O}::class]];`));
t("booted method ref",mod("static::created([static::class, 'note']);",`public static function note($t) { ${LOG} }`));
t("booted first class",mod("static::created(static::note(...));",`public static function note($t) { ${LOG} }`));
t("booted fromCallable",mod("static::created(\\Closure::fromCallable([static::class, 'note']));",`public static function note($t) { ${LOG} }`));
t("booted string class",mod(`static::created(${O}::class.'@kept');`));
t("booted var",mod(`$f = function ($t) { ${LOG} }; static::created($f);`));
t("booted foreach",mod(`foreach (['created','updated'] as $e) static::$e(function ($t) { ${LOG} });`));
t("booted registerModelEvent",mod(`static::registerModelEvent('created', function ($t) { ${LOG} });`));
t("booted static helper",mod("static::hooks();",`private static function hooks() { static::created(function ($t) { ${LOG} }); }`));
t("booted Thing::",mod(`Thing::created(function ($t) { ${LOG} });`));
t("booted observe",mod(`static::observe(${O}::class);`)); t("booted observe self new",mod(`self::observe(new ${O});`));

test("what runs is only known while running", () => {
  const one = api("\\App\\Models\\Thing::create(['title' => 1]); return 1;", { ...base, ...prov(`${T}::created($this->chosen()); ${T}::observe($this->other());`) });
  assert.equal(one.state, "uncertain");
  assert.deepEqual(flat(one.steps).filter((s) => s.kind === "unsure").map((s) => s.text), ["What runs at created of Thing is only known while running", "An observer of Thing is only known while running"]);
});
test("a function at a change uses variables from around it", () => {
  const one = api("\\App\\Models\\Thing::create(['title' => 1]); return 1;", { ...base, ...prov(`$log = function () { ${LOG} }; ${T}::created(function ($t) use ($log) { $log(); });`) });
  assert.equal(show(one), "logs w:message | posts w:title");
});

const provider = (body: string) => ({ "app/Providers/AppServiceProvider.php": `class AppServiceProvider extends \\Illuminate\\Support\\ServiceProvider { public function boot() { ${body} } }` });
const user = "class User extends \\Illuminate\\Foundation\\Auth\\User { use \\Illuminate\\Notifications\\Notifiable;";
const ELSEWHERE: [title: string, body: string, files: Record<string, string>, middleware?: string][] = [
  ["Validator::extend()", "$request->validate(['a' => 'required|mine']);", provider(`Validator::extend('mine', function () { ${LOG} return true; });`)],
  ["Validator::extend() with a method", "$request->validate(['a' => 'required|mine:1']);", { ...provider("Validator::extend('mine', 'App\\Rules\\Mine@check');"), "app/Rules/Mine.php": `class Mine { public function check() { ${LOG} } }` }],
  ["RateLimiter::for()", "", provider(`RateLimiter::for('api', function ($r) { ${LOG} return Limit::perMinute(60); });`), "throttle:api"],
  ["Auth::viaRequest()", "", { ...provider(`Auth::viaRequest('custom', function ($r) { ${LOG} return null; });`), "config/auth.php": "return ['defaults' => ['guard' => 'web'], 'guards' => ['web' => ['driver' => 'custom', 'provider' => 'users']], 'providers' => []];" }, "auth"],
  ["a channel for notifications", "\\App\\Models\\User::first()->notify(new \\App\\Notifications\\N);", { "app/Models/User.php": `${user} }`, "app/Notifications/N.php": "class N extends \\Illuminate\\Notifications\\Notification { public function via($n) { return [\\App\\Channels\\C::class]; } }", "app/Channels/C.php": `class C { public function send($n, $x) { ${LOG} } }` }],
  ["the address for a notification", "\\App\\Models\\User::first()->notify(new \\App\\Notifications\\N);", { "app/Models/User.php": `${user} public function routeNotificationForMail() { ${LOG} } }`, "app/Notifications/N.php": "class N extends \\Illuminate\\Notifications\\Notification { public function via($n) { return ['mail']; } }" }],
  ["mixin()", "Str::mine();", { ...provider("Str::mixin(new \\App\\Mix);"), "app/Mix.php": `class Mix { public function mine() { return function () { ${LOG} }; } }` }],
  ["a macro on a facade", "Str::mine();", provider(`Str::macro('mine', function () { ${LOG} });`)],
  ["addGlobalScope() in a provider", "return \\App\\Models\\Thing::first();", { ...base, ...provider(`${T}::addGlobalScope('x', function ($q) { $q->whereIn('id', DB::table('logs')->select('id')); });`) }],
  ["a class around another one", "app(\\App\\S::class)->x();", { ...provider("$this->app->extend(\\App\\S::class, function ($s, $app) { return new \\App\\D($s); });"), "app/S.php": "class S { public function x() {} }", "app/D.php": `class D { public function x() { ${LOG} } }` }],
  ["a method by its name as text", "array_map('App\\S::x', [1]);", { "app/S.php": `class S { public static function x() { ${LOG} } }` }],
];
for (const [title, body, files, middleware] of ELSEWHERE) test(`registered elsewhere: ${title}`, () => {
  const one = api(`${body} return 1;`, { ...files, ...(middleware ? { "routes/api.php": `Route::get('/x', [\\App\\Http\\Controllers\\XController::class, 'x'])->middleware('${middleware}');` } : {}) });
  assert.ok(one.tables.some((table) => table.name === "logs"), JSON.stringify(one.tables));
  assert.equal(one.state, "complete");
});

const REACT = { "app/Events/Ev.php": "class Ev {}", "app/Reacts/R.php": `class R { public function handle($e) { ${LOG} } }` };
const props = (body: string, members: string) => ({ "app/Providers/AppServiceProvider.php": `class AppServiceProvider extends \\Illuminate\\Support\\ServiceProvider { ${members} public function boot() { ${body} } }` });
const LOOPS: [title: string, body: string, files: Record<string, string>][] = [
  ["listeners in a list of lists", "event(new \\App\\Events\\Ev);", { ...REACT, ...props("foreach (self::$map as $l => $events) { foreach ($events as $e) { Event::listen($e, [$l, 'handle']); } }", "private static array $map = [\\App\\Reacts\\R::class => [\\App\\Events\\Ev::class]];") }],
  ["listeners in a property", "event(new \\App\\Events\\Ev);", { ...REACT, ...props("foreach ($this->map as $e => $l) { Event::listen($e, $l); }", "protected $map = [\\App\\Events\\Ev::class => \\App\\Reacts\\R::class];") }],
  ["classes behind interfaces", "app(\\App\\C\\Repo::class)->go();", { "app/C/Repo.php": "interface Repo { public function go(); }", "app/I/One.php": `class One implements \\App\\C\\Repo { public function go() { ${LOG} } }`, "app/I/Two.php": "class Two implements \\App\\C\\Repo { public function go() { DB::table('tags')->get(); } }", ...props("foreach ($this->all as $c => $i) { $this->app->bind($c, $i); }", "protected $all = [\\App\\C\\Repo::class => \\App\\I\\One::class];") }],
  ["abilities", "Gate::authorize('edit');", provider(`foreach (['edit', 'see'] as $a) { Gate::define($a, function ($u) { ${LOG} return true; }); }`)],
];
for (const [title, body, files] of LOOPS) test(`a loop in a provider: ${title}`, () => assert.equal(show(api(`${body} return 1;`, files)), "logs w:message"));

const ACCOUNT = { "database/migrations/2030_01_01_000000_t.php": "return new class extends Migration { public function up() { Schema::table('users', function ($t) { $t->string('password'); $t->rememberToken(); }); } };",
  "app/Listeners/Seen.php": "class Seen { public function handle(\\Illuminate\\Auth\\Events\\Login $event) { $event->user->update(['name' => 1]); } }" };
const SIGNED: [body: string, expected: string][] = [
  ["Auth::attempt(['email' => 1, 'password' => 2], true);", "users r:email,id,password,remember_token w:name,remember_token"],
  ["Auth::attempt(['email' => 1, 'password' => 2], false);", "users r:email,id,password w:name"],
  ["auth()->login(User::first());", "users r:id w:name"],
  ["auth()->guard('web')->login(User::first(), $request->boolean('remember'));", "users r:id,remember_token w:name,remember_token"],
  ["Auth::once(['email' => 1, 'password' => 2]);", "users r:email,password"],
];
for (const [body, expected] of SIGNED) test(`signing in: ${body}`, () => assert.equal(show(api(`${body.replace("User::", "\\App\\Models\\User::")} return 1;`, ACCOUNT)), expected));

const TWO = {
  "app/Http/Controllers/A.php": "class A { public function index() { return DB::table('tags')->get(); } }",
  "app/Http/Controllers/Api/A.php": "class A { public function index() { return DB::table('logs')->get(); } }",
};
test("the facade Route under another name", () => {
  const { apis, problems } = project({ ...TWO, "routes/api.php": "Route::get('x', 'A@index');",
    "app/Providers/Routes.php": "use Illuminate\\Support\\Facades\\Route as Router; class Routes extends \\Illuminate\\Foundation\\Support\\Providers\\RouteServiceProvider { protected $namespace = 'App\\Http\\Controllers'; public function map() { Router::prefix('v1')->namespace($this->namespace . '\\Api')->group(base_path('routes/api.php')); } }" });
  assert.deepEqual(apis.map((a) => `${a.uri} ${a.tables.map((t) => t.name)}`), ["/v1/x logs"]);
  assert.deepEqual(problems, []);
});
test("routes that a provider loads in a way that is not known", () => {
  const { problems } = project({ ...TWO, "routes/api.php": "Route::get('x', 'A@index');",
    "app/Providers/Routes.php": "class Routes extends \\Illuminate\\Foundation\\Support\\Providers\\RouteServiceProvider { public function map() { $route = Route::prefix($this->folder()); $route->group(base_path('routes/api.php')); } }" });
  assert.match(problems.map((p) => p.text).join(), /loads routes\/api\.php in a way that is not known here/);
});
test("a controller that answers through __call()", () => {
  const { apis: [one, two] } = project({
    "routes/web.php": "Route::get('/a', [\\App\\Http\\Controllers\\Old::class, 'tags']); Route::get('/b', [\\App\\Http\\Controllers\\Plain::class, 'gone']);",
    "app/Http/Controllers/Old.php": "class Old { public function __call($name, $given) { return DB::table($name)->get(); } }",
    "app/Http/Controllers/Plain.php": "class Plain { public function here() { return 1; } }",
  });
  assert.equal(show(one), "tags");
  assert.equal(one.state, "complete");
  assert.equal(two.state, "missing");
});
