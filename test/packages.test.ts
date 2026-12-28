// Projects that build on common packages, and the ways of writing that were found with them in Krayin and Pterodactyl.
import assert from "node:assert/strict";
import { test } from "node:test";
import { api, flat, project, show } from "./build.ts";

const C = "app/Http/Controllers/", R = "app/Repositories/";
const Posts = (inside = "") => ({ [`${R}Posts.php`]: `class Posts extends \\Prettus\\Repository\\Eloquent\\BaseRepository { public function model() { return Post::class; } ${inside} }` });
const given = "public function __construct(private \\App\\Repositories\\Posts $posts) {}";

const CASES: [title: string, body: string, expected: string, inside?: string][] = [
  ["find()", "return $this->posts->find(1);", "posts r:id"],
  ["findWhere()", "return $this->posts->findWhere(['title' => 1, ['views', '>', 3]])->count();", "posts r:title,views"],
  ["findByField() and first()", "return $this->posts->findByField('title', 'x')->first()->views;", "posts r:title,views"],
  ["create()", "$this->posts->create(['title' => 1]); return 1;", "posts w:title"],
  ["update()", "$this->posts->update(['title' => 1], 5); return 1;", "posts r:id w:title"],
  ["delete()", "$this->posts->delete(5); return 1;", "posts r:id d"],
  ["deleteWhere()", "$this->posts->deleteWhere(['title' => 1]); return 1;", "posts r:title d"],
  ["with() and a relation", "return $this->posts->with('user')->paginate(5);", "posts r:user_id | users r:id"],
  ["a scope for the query", "return $this->posts->scopeQuery(fn ($q) => $q->where('status', 1)->orderBy('views'))->count();", "posts r:status,views"],
  ["a criterion of the project", "return $this->posts->pushCriteria(new Newest)->count();", "posts r:created_at"],
  ["a method that it hands on to the model", "return $this->posts->leftJoin('users', 'users.id', '=', 'posts.user_id')->where('users.email', 1)->count();", "posts r:user_id | users r:email,id"],
  ["a method of the project that uses the one above", "return $this->posts->create(['title' => 1]);", "comments w:body,post_id | posts r:id w:title", "public function create(array $a) { $p = parent::create($a); Comment::create(['post_id' => $p->id, 'body' => 'x']); return 1; }"],
  ["the model in a method of the project", "return $this->posts->hot();", "posts r:views", "public function hot() { $this->applyCriteria(); $n = $this->model->where('views', 9)->count(); $this->resetModel(); return $n; }"],
];
for (const [title, body, expected, inside] of CASES) test(`a repository of l5-repository: ${title}`, () => {
  const one = api(body, { ...Posts(inside), [`${C}Newest.php`]: "class Newest { public function apply($model, $repository) { return $model->latest(); } }" }, given);
  assert.equal(show(one), expected);
  for (const s of flat(one.steps)) assert.match(s.file, /^(app|routes)\//); // never a file that does not exist
});

test("the same method of such a repository, called in two places, is shown at both", () => {
  const one = api("$this->posts->find(1);\n$this->posts->find(1); return 1;", Posts(), given);
  assert.equal(new Set(flat(one.steps).filter((s) => s.table).map((s) => s.line)).size, 2);
});

test("a method of such a repository that is not known is still said", () => assert.match(show(api("return $this->posts->findNewest();", Posts(), given)), /\?$/));

test("a proxy of Concord stands for its model, also in a relation, and a contract for the one class behind it", () => {
  const files = {
    "app/Models/GroupProxy.php": "class GroupProxy extends \\Konekt\\Concord\\Proxies\\ModelProxy {}", "app/Contracts/Group.php": "interface Group {}",
    "app/Models/Group.php": "class Group extends \\Illuminate\\Database\\Eloquent\\Model implements \\App\\Contracts\\Group { public function parent() { return $this->belongsTo(GroupProxy::modelClass()); } }",
    "database/migrations/2024_02_01_000000_g.php": "return new class extends \\Illuminate\\Database\\Migrations\\Migration { public function up() { \\Illuminate\\Support\\Facades\\Schema::create('groups', function ($t) { $t->id(); $t->string('name'); $t->foreignId('parent_id'); }); } };",
  };
  assert.equal(show(api("return \\App\\Models\\GroupProxy::where('name', 1)->count();", files)), "groups r:name");
  assert.equal(show(api("return \\App\\Models\\Group::find(1)->parent->name;", files)), "groups r:id,name,parent_id");
  assert.equal(show(api("return app('App\\\\Contracts\\\\Group')->where('name', 1)->count();", files)), "groups r:name");
});

test("migrations in several folders run in the order of their names", () => {
  const up = (code: string) => `return new class extends \\Illuminate\\Database\\Migrations\\Migration { public function up() { ${code} } };`, S = "\\Illuminate\\Support\\Facades\\Schema";
  const { tables, problems } = project({ "routes/api.php": "Route::get('/x', fn () => 1);",
    "app/A/Migrations/2024_03_02_000000_more.php": up(`${S}::table('plans', function ($t) { $t->renameColumn('label', 'title'); });`),
    "app/B/Migrations/2024_03_01_000000_plans.php": up(`${S}::create('plans', function ($t) { $t->id(); $t->string('label'); });`) });
  assert.deepEqual(problems, []);
  assert.deepEqual(tables.find((t) => t.name === "plans")?.columns.map((c) => c.name).sort(), ["id", "title"]);
});

test("a file of routes that names the one next to it without a folder", () => {
  const { apis, problems } = project({ "routes/api.php": "Route::prefix('v1')->group(__DIR__ . '/v1/all.php');", "routes/v1/all.php": "require 'posts.php';", "routes/v1/posts.php": "Route::get('/posts', fn () => Post::count());" });
  assert.deepEqual(problems, []);
  assert.deepEqual(apis.map((a) => a.id), ["GET /api/v1/posts"]);
});

test("SQL about rights and settings has no tables of the project", () => {
  for (const sql of ["GRANT SELECT, CREATE, DROP, LOCK TABLES ON shop.* TO 'a'@'%'", "REVOKE ALL ON shop.* FROM 'a'", "FLUSH PRIVILEGES", "DROP USER 'a'", "SHOW VARIABLES LIKE 'x'", "CREATE DATABASE shop"]) assert.equal(show(api(`DB::statement("${sql}"); return 1;`)), "", sql);
  assert.equal(show(api('return DB::select("SELECT 1 AS one FROM dual");')).includes("dual"), false);
});

const more = { "database/migrations/2024_02_01_000000_u.php": "return new class extends \\Illuminate\\Database\\Migrations\\Migration { public function up() { \\Illuminate\\Support\\Facades\\Schema::table('users', function ($t) { $t->string('password'); $t->rememberToken(); }); } };" };
const UI: [method: string, trait: string, inside: string, expected: string][] = [
  ["login", "AuthenticatesUsers", "", "users r:email,password"],
  ["login", "AuthenticatesUsers", "public function username() { return 'name'; } protected function authenticated($request, $user) { $user->update(['email' => 1]); }", "users r:id,name,password w:email"],
  ["register", "RegistersUsers", "protected function validator(array $data) { return Validator::make($data, ['email' => 'unique:users']); } protected function create(array $data) { return User::create(['name' => 1, 'email' => 2]); }", "users r:email w:email,name"],
  ["sendResetLinkEmail", "SendsPasswordResetEmails", "", "password_reset_tokens r:created_at,email w:created_at,email,token | users r:email"],
  ["reset", "ResetsPasswords", "", "password_reset_tokens r:created_at,email,token d | users r:email,id w:password,remember_token"],
  ["reset", "ResetsPasswords", "protected function resetPassword($user, $password) { Log::create(['message' => 1]); }", "logs w:message | password_reset_tokens r:created_at,email,token d | users r:email"],
];
for (const [method, trait, inside, expected] of UI) test(`${method}() of laravel/ui${inside && ", with something of its own"}`, () => {
  const { apis: [one], unreached } = project({ "routes/api.php": `Route::post('/x', [\\App\\Http\\Controllers\\X::class, '${method}']);`, [`${C}X.php`]: `class X { use \\Illuminate\\Foundation\\Auth\\${trait}; ${inside} }`, ...more });
  assert.equal(show(one), expected);
  assert.deepEqual(unreached, []);
});

const withTokens = (of: string) => ({ "app/Models/User.php": `class User extends \\Illuminate\\Foundation\\Auth\\User { use \\Laravel\\${of}\\HasApiTokens; }` });
const TOKENS: [title: string, of: string, body: string, expected: string][] = [
  ["the token of this request", "Sanctum", "$request->user()->currentAccessToken()->delete(); return 1;", "personal_access_tokens r:id d"],
  ["the tokens of the user", "Sanctum", "$request->user()->tokens()->where('id', 1)->delete(); return 1;", "personal_access_tokens r:id,tokenable_id,tokenable_type d"],
  ["the model of a token", "Sanctum", "return \\Laravel\\Sanctum\\PersonalAccessToken::where('name', 'x')->get();", "personal_access_tokens r:name"],
  ["the token of this request", "Passport", "$request->user()->token()->revoke(); return 1;", "oauth_access_tokens r:id w:revoked"],
  ["the tokens of the user", "Passport", "return $request->user()->tokens;", "oauth_access_tokens r:user_id"],
  ["the clients of the user", "Passport", "return $request->user()->clients()->get();", "oauth_clients r:user_id"],
  ["a new token", "Passport", "return $request->user()->createToken('x')->accessToken;", "oauth_access_tokens w:client_id,expires_at,id,name,revoked,scopes,user_id | oauth_clients r:id,revoked"],
  ["a model of it", "Passport", "\\Laravel\\Passport\\RefreshToken::whereIn('access_token_id', [1])->delete(); return 1;", "oauth_refresh_tokens r:access_token_id d"],
];
for (const [title, of, body, expected] of TOKENS) test(`${of}: ${title}`, () => {
  const one = api(body, withTokens(of));
  assert.equal(show(one), expected, flat(one.steps).filter((s) => s.kind === "unsure").map((s) => s.text).join());
});

test("a model of a package that is not described is said, also when the project does not have its own class", () => {
  assert.deepEqual(flat(api("return \\Spatie\\Tags\\Tag::where('name', 1)->first()->name;").steps).filter((s) => s.kind === "unsure").map((s) => s.text), ["Tag belongs to a package, and where() may use a table of it"]);
  assert.match(flat(api("return \\App\\Models\\Gone::first();").steps).find((s) => s.kind === "unsure")!.text, /^App\\Models\\Gone was not found in the project/);
  for (const quiet of ["\\Carbon\\Carbon::create(1)", "\\Vendor\\X::first()", "\\Illuminate\\Support\\Facades\\Redis::get('x')", "\\Stripe\\Customer::create([])"]) assert.equal(show(api(`return ${quiet};`)), "", quiet);
});

const KINDS: [title: string, body: string, expected: string][] = [
  ["inside the condition", "$x = foo(); if ($x instanceof Post) return $x->title; return $x->name;", "posts r:title"],
  ["below a condition that leaves", "$x = foo(); if (! $x instanceof Post) return 1; return $x->title;", "posts r:title"],
  ["below a condition that skips a round", "foreach (foo() as $x) { if (! $x instanceof Post) continue; $x->delete(); } return 1;", "posts r:id d"],
  ["in the rest of the condition, and in a short one", "$x = foo(); if ($x instanceof Post && $x->title) return 1; return $x instanceof User ? $x->name : 1;", "posts r:title | users r:name"],
  ["in match (true)", "$x = foo(); return match (true) { $x instanceof Post => $x->title, $x instanceof User => $x->name, default => 1 };", "posts r:title | users r:name"],
  ["one of two models", "$x = $request->a ? Post::first() : User::first(); if ($x instanceof Post) return $x->title; return $x->name;", "posts r:title | users r:name"],
  ["nothing runs below a condition that always leaves", "$x = User::first(); if (! $x instanceof Post) { throw new \\Exception; } Tag::count(); return 1;", "users"],
  ["any model at all stays uncertain", "$x = foo(); if ($x instanceof \\Illuminate\\Database\\Eloquent\\Model) $x->delete(); return 1;", "?"],
];
for (const [title, body, expected] of KINDS) test(`what instanceof says: ${title}`, () => assert.equal(show(api(body)), expected));

const SPATIE = { "app/Models/User.php": "class User extends \\Illuminate\\Foundation\\Auth\\User { use \\Spatie\\Permission\\Traits\\HasRoles; }" };
const HELD = "model_has_roles r:model_id,model_type,role_id", GIVEN = "model_has_permissions r:model_id,model_type,permission_id", KNOWN = "permissions r:guard_name,id,name | role_has_permissions r:permission_id,role_id";
const ROLES: [title: string, body: string, expected: string][] = [
  ["a role of the user", "return User::first()->hasRole('x');", `${HELD} | roles r:id,name | users`],
  ["any check of the user", "return User::first()->can('x');", `${GIVEN} | ${HELD} | ${KNOWN} | roles r:id,name | users`],
  ["authorize()", "$this->authorize('x'); return 1;", `${GIVEN} | ${HELD} | ${KNOWN} | roles r:id,name`],
  ["a role that is given", "User::first()->assignRole('x'); return 1;", `${HELD} w:model_id,model_type,role_id | roles r:guard_name,id,name | users`],
  ["roles that are replaced", "User::first()->syncRoles(['x']); return 1;", `${HELD} w:model_id,model_type,role_id d | roles r:guard_name,id,name | users`],
  ["the users with a role", "return User::role('x')->get();", `${HELD} | roles r:guard_name,id,name | users`],
  ["a user that is deleted", "User::first()->delete(); return 1;", `${GIVEN} d | ${HELD} d | users r:id d`],
  ["the model of a role", "return \\Spatie\\Permission\\Models\\Role::find(1)->users;", `${HELD} | roles r:id | users r:id`],
  ["a new role", "return \\Spatie\\Permission\\Models\\Role::create(['name' => 1]);", "roles r:guard_name,name w:guard_name,name"],
];
for (const [title, body, expected] of ROLES) test(`laravel-permission: ${title}`, () => {
  const one = api(body, SPATIE);
  assert.equal(show(one), expected, flat(one.steps).filter((s) => s.kind === "unsure").map((s) => s.text).join());
});

test("laravel-permission: names and models of its settings", () => {
  const one = api("return User::first()->hasRole('x');", { ...SPATIE, "app/Models/Role.php": "class Role extends \\Spatie\\Permission\\Models\\Role { protected $table = 'tags'; }",
    "config/permission.php": "<?php\nuse App\\Models\\Role;\nreturn [\n  'models' => [\n    'role' => Role::class,\n  ],\n  'table_names' => [\n    'model_has_roles' => 'role_user',\n  ],\n];" });
  assert.equal(show(one), "role_user r:model_id,model_type,role_id | tags r:id,name | users");
});

test("laravel-permission: teams", () => {
  const teams = { ...SPATIE, "config/permission.php": "<?php\nreturn [\n  'column_names' => [\n    'team_foreign_key' => 'club_id',\n  ],\n  'teams' => true,\n];" };
  assert.equal(show(api("return User::first()->hasRole('x');", teams)), "model_has_roles r:club_id,model_id,model_type,role_id | roles r:id,name | users");
  assert.match(show(api("User::first()->assignRole('x'); return 1;", teams)), /model_has_roles r:\S+ w:club_id,model_id,model_type,role_id/);
});

test("laravel-permission: its middleware", () => {
  const { apis } = project({ ...SPATIE, "routes/api.php": "Route::get('/a', fn () => 1)->middleware('role:admin'); Route::get('/b', fn () => 1)->middleware('permission:x');",
    "bootstrap/app.php": "return Application::configure()->withMiddleware(function ($m) { $m->alias(['role' => \\Spatie\\Permission\\Middleware\\RoleMiddleware::class, 'permission' => \\Spatie\\Permission\\Middleware\\PermissionMiddleware::class]); })->create();" });
  assert.deepEqual(apis.map((a) => a.tables.map((t) => t.name).sort()), [["model_has_roles", "roles"], ["model_has_permissions", "model_has_roles", "permissions", "role_has_permissions", "roles"]]);
});

const THING = { "composer.json": '{"require": {"spatie/laravel-activitylog": "^4"}, "autoload": {"psr-4": {"App\\\\": "app/"}}}',
  "app/Models/Thing.php": "class Thing extends \\Illuminate\\Database\\Eloquent\\Model { use \\Spatie\\Activitylog\\Traits\\LogsActivity, \\Spatie\\MediaLibrary\\InteractsWithMedia; protected $table = 'posts'; protected $guarded = []; }" };
const LOG = "activity_log w:causer_id,causer_type,description,event,log_name,properties,subject_id,subject_type";
const KEPT: [title: string, body: string, expected: string][] = [
  ["activity()", "activity('d')->performedOn(User::first())->withProperties(['a' => 1])->log('x'); return 1;", `${LOG} | users`],
  ["a model that logs its changes", "\\App\\Models\\Thing::first()->update(['title' => 1]); return 1;", `${LOG} | posts r:id w:title`],
  ["what is logged about a model", "return \\App\\Models\\Thing::first()->activities;", "activity_log r:subject_id,subject_type | posts"],
  ["the model of the log", "return \\Spatie\\Activitylog\\Models\\Activity::inLog('x')->get();", "activity_log r:log_name"],
  ["the address of a file", "return \\App\\Models\\Thing::first()->getFirstMediaUrl('x');", "media r:collection_name,disk,file_name,id,model_id,model_type,order_column | posts"],
  ["the files of a model that is deleted", "\\App\\Models\\Thing::first()->delete(); return 1;", `${LOG} | media r:id,model_id,model_type d | posts r:id d`],
];
for (const [title, body, expected] of KEPT) test(`laravel-activitylog and laravel-medialibrary: ${title}`, () => assert.equal(show(api(body, THING)), expected));

test("laravel-medialibrary: a file that is added", () => {
  const { tables } = api("\\App\\Models\\Thing::first()->addMediaFromRequest('f')->usingName('x')->toMediaCollection('a'); return 1;", THING), media = tables.find((t) => t.name === "media")!;
  assert.ok(["collection_name", "file_name", "model_id", "model_type"].every((c) => media.write.includes(c)));
});

test("Gate::before() and Gate::after() run at every check", () => {
  const boot = (code: string) => ({ "app/Providers/P.php": `class P extends \\Illuminate\\Support\\ServiceProvider { public function boot() { ${code} } }` });
  for (const when of ["before", "after"]) assert.equal(show(api("return $request->user()->can('x');", boot(`Gate::${when}(function ($user, $ability) { return Tag::where('name', $ability)->exists(); });`))), "tags r:name");
  assert.equal(show(api("return $request->user()->can('x');", boot("Gate::before(fn ($user) => $user->email === 'admin');"))), "users r:email | ?"); // it does not ask which ability
});

const SEARCHED = { "app/Models/Thing.php": "class Thing extends \\Illuminate\\Database\\Eloquent\\Model { use \\Laravel\\Scout\\Searchable; protected $table = 'posts'; protected $guarded = []; public function toSearchableArray() { return ['t' => $this->title]; } }" };
const LANGUAGES = { "app/Models/Thing.php": "class Thing extends \\Illuminate\\Database\\Eloquent\\Model { use \\Astrotomic\\Translatable\\Translatable; protected $table = 'posts'; public $translatedAttributes = ['name']; }",
  "app/Models/ThingTranslation.php": "class ThingTranslation extends \\Illuminate\\Database\\Eloquent\\Model { protected $table = 'names'; }",
  "database/migrations/2030_01_01_000000_t.php": "return new class extends Migration { public function up() { Schema::create('names', function ($t) { $t->id(); $t->foreignId('thing_id'); $t->string('locale'); $t->string('name'); }); } };" };
const MORE: [title: string, files: Record<string, string>, body: string, expected: string][] = [
  ["Scout: a search", SEARCHED, "return Thing::search('x')->query(fn ($q) => $q->where('status', 1))->paginate(5);", "posts r:id,status"],
  ["Scout: a new row goes to the index", SEARCHED, "Thing::create(['views' => 1]); return 1;", "posts r:title w:views"],
  ["Scout: without the index", SEARCHED, "return Thing::withoutSyncingToSearch(fn () => Tag::first());", "tags"],
  ["Translatable: a column of the other table", LANGUAGES, "return Thing::first()->name;", "names r:locale,name,thing_id | posts"],
  ["Translatable: a condition", LANGUAGES, "return Thing::whereTranslation('name', 'x')->count();", "names r:locale,name,thing_id | posts"],
];
for (const [title, files, body, expected] of MORE) test(title, () => assert.equal(show(api(body.replaceAll("Thing::", "\\App\\Models\\Thing::"), files)), expected));

const columns = (up: string, files: Record<string, string> = {}, more = "") => Object.fromEntries(project({ "routes/api.php": "Route::get('/x', fn () => 1);", ...files,
  "database/migrations/2030_01_01_000000_x.php": `return new class extends Migration { ${more} public function up() { ${up} } };` }).tables.filter((t) => !t.inferred).map((t) => [t.name, t.columns.map((c) => c.name).join()]));

test("a migration with names from the settings", () => {
  const roles = "$names = config('permission.table_names'); $keys = config('permission.column_names'); $teams = config('permission.teams'); $role = $keys['role_pivot_key'] ?? 'role_id'; Schema::create($names['model_has_roles'], function ($t) use ($keys, $role, $teams) { $t->unsignedBigInteger($role); $t->unsignedBigInteger($keys['model_morph_key']); if ($teams) { $t->unsignedBigInteger($keys['team_foreign_key']); } });";
  assert.equal(columns(roles).model_has_roles, "role_id,model_id");
  const own = "<?php return ['teams' => true, 'table_names' => ['model_has_roles' => 'held'], 'column_names' => ['role_pivot_key' => 'r', 'model_morph_key' => 'm', 'team_foreign_key' => 'club']];";
  assert.equal(columns(roles, { "config/permission.php": own }).held, "r,m,club");
  assert.equal(columns(roles, { "config/permission.php": "<?php return ['models' => []];" }).model_has_roles, "role_id,model_id"); // the rest comes from the package
  assert.equal(columns("Schema::create($this->table(), fn ($t) => $t->id());", { "config/audit.php": "<?php return ['drivers' => ['database' => ['table' => env('AUDIT', 'audits')]]];" }, "private function table() { return config('audit.drivers.database.table'); }").audits, "id");
});

test("a migration with helpers for its columns", () => {
  const own = "private const NAMES = ['one' => 'a', 'two' => 'b']; private function money($t, string $name = 'amount') { $t->integer($name); }";
  assert.equal(columns("Schema::create('one', function ($t) { $t->id(); $this->money($t); $this->money($t, 'tax'); });", {}, own).one, "id,amount,tax");
  assert.deepEqual([columns("foreach (self::NAMES as $name => $column) Schema::create($name, function ($t) use ($name, $column) { $t->string($column); if ($name === 'two') { $t->id(); } });", {}, own)].map((t) => [t.one, t.two]), [["a", "b,id"]]);
  assert.equal(columns("Schema::create('one', fn ($t) => \\App\\Columns::add($t));", { "app/Columns.php": "class Columns { public static function add($table) { $table->id(); $table->timestamps(); } }" }).one, "id,created_at,updated_at");
});

test("names that lead to themselves end", () => {
  assert.equal(columns("$driver = $driver ?? DB::getDriverName(); $a = $a[$a]; if ($driver === 'sqlite') { return; } Schema::create($a, fn ($t) => $t->id()); Schema::create('one', fn ($t) => $t->id());").one, "id");
});

const AUDITS = { "app/Models/Thing.php": "class Thing extends \\Illuminate\\Database\\Eloquent\\Model { use \\OwenIt\\Auditing\\Auditable; protected $table = 'posts'; protected $guarded = []; }" };
const TREE = { "app/Models/Thing.php": "class Thing extends \\Illuminate\\Database\\Eloquent\\Model { use \\Kalnoy\\Nestedset\\NodeTrait; protected $guarded = []; public function kids() { return $this->hasMany(get_class($this), 'parent_id'); } }",
  "database/migrations/2030_01_01_000000_t.php": "return new class extends Migration { public function up() { Schema::create('things', function ($t) { $t->id(); $t->string('name'); $t->nestedSet(); }); } };" };
const KEPT_BY: [title: string, files: Record<string, string>, body: string, expected: string][] = [
  ["laravel-auditing: a change is kept", AUDITS, "Thing::first()->update(['title' => 1]); return 1;", "audits w:auditable_id,auditable_type,event,ip_address,new_values,old_values,tags,url,user_agent,user_id,user_type | posts r:id w:title"],
  ["laravel-auditing: what was kept", AUDITS, "return Thing::first()->audits;", "audits r:auditable_id,auditable_type | posts"],
  ["nestedset: the parent", TREE, "return Thing::first()->parent->name;", "things r:id,name,parent_id"],
  ["nestedset: a new row moves the others", TREE, "Thing::create(['name' => 1]); return 1;", "things r:_lft,_rgt w:_lft,_rgt,name"],
  ["nestedset: all above it", TREE, "return Thing::first()->ancestors()->get();", "things r:_lft,_rgt"],
  ["a relation to get_class($this)", TREE, "return Thing::first()->kids;", "things r:parent_id"],
  ["Passport: the model that it is told to use", {}, "\\Laravel\\Passport\\Passport::token()->newQuery()->where('user_id', 1)->update(['revoked' => true]); return 1;", "oauth_access_tokens r:user_id w:revoked"],
];
for (const [title, files, body, expected] of KEPT_BY) test(title, () => assert.equal(show(api(body.replaceAll("Thing::", "\\App\\Models\\Thing::"), files)), expected));

const GUARDS: [title: string, driver: string, brand: string, middleware: string, expected: string][] = [
  ["Sanctum looks up its token, and notes when", "session", "Sanctum", "auth:sanctum", "personal_access_tokens r:expires_at,id,token w:last_used_at"],
  ["a guard under another name, whose driver is Sanctum", "sanctum", "Sanctum", "auth:api", "personal_access_tokens r:expires_at,id,token w:last_used_at"],
  ["Passport looks up the client and the token", "passport", "Passport", "auth:api", "oauth_clients r:id,revoked w: | oauth_access_tokens r:id,revoked w:"],
  ["a session asks for no token", "session", "Sanctum", "auth:web", ""],
];
for (const [title, driver, brand, middleware, expected] of GUARDS) test(title, () => {
  const one = api("return 1;", {
    "config/auth.php": `return ['defaults' => ['guard' => 'web'], 'guards' => ['web' => ['driver' => 'session', 'provider' => 'users'], 'api' => ['driver' => '${driver}', 'provider' => 'users']], 'providers' => ['users' => ['driver' => 'eloquent', 'model' => \\App\\Models\\User::class]]];`,
    "app/Models/User.php": `class User extends \\Illuminate\\Foundation\\Auth\\User { use \\Laravel\\${brand}\\HasApiTokens; }`,
    "routes/api.php": `Route::get('/x', [\\App\\Http\\Controllers\\XController::class, 'x'])->middleware('${middleware}');`,
  });
  assert.equal(one.tables.map((t) => `${t.name} r:${t.read} w:${t.write}`).join(" | "), expected);
  assert.ok(one.tables.every((t) => t.middleware));
  assert.equal(one.state, "complete");
});

test("a resource in a folder names only itself in the address", () => {
  const { apis } = project({
    "routes/web.php": "Route::resource('admin/api-tokens', \\App\\Http\\Controllers\\XController::class)->only('show'); Route::resource('a/posts.comments', \\App\\Http\\Controllers\\XController::class)->only('show');",
    "app/Http/Controllers/XController.php": "class XController { public function show($a) { return 1; } }",
  });
  assert.deepEqual(apis.map((a) => a.uri), ["/admin/api-tokens/{api_token}", "/a/posts/{post}/comments/{comment}"]);
});

const BOUNCER = {
  "app/Models/User.php": "class User extends \\Illuminate\\Foundation\\Auth\\User { use \\Silber\\Bouncer\\Database\\HasRolesAndAbilities; }",
  "database/migrations/2030_01_01_000000_t.php": "return new class extends Migration { public function up() { Schema::create('abilities', function ($t) { $t->id(); $t->string('name'); $t->string('title'); $t->bigInteger('entity_id'); $t->string('entity_type'); $t->boolean('only_owned'); }); Schema::create('roles', function ($t) { $t->id(); $t->string('name'); }); Schema::create('assigned_roles', function ($t) { $t->id(); $t->bigInteger('role_id'); $t->bigInteger('entity_id'); $t->string('entity_type'); }); Schema::create('permissions', function ($t) { $t->id(); $t->bigInteger('ability_id'); $t->bigInteger('entity_id'); $t->string('entity_type'); $t->boolean('forbidden'); }); } };",
};
const MAY = "abilities r:entity_id,entity_type,id,name,only_owned | assigned_roles r:entity_id,entity_type,role_id | permissions r:ability_id,entity_id,entity_type,forbidden | roles r:id";
const ALLOWED: [title: string, body: string, expected: string][] = [
  ["a check of the facade", "return [BouncerFacade::can('edit', Post::first())];", MAY.replace("| roles", "| posts | roles")],
  ["a check on the user", "return $request->user()->can('edit') ? 1 : 0;", MAY],
  ["roles that are replaced", "BouncerFacade::sync($request->user())->roles(['a']); return 1;", "assigned_roles r:entity_id,entity_type,role_id w:entity_id,entity_type,role_id d | roles r:id,name"],
  ["an ability that is taken away", "BouncerFacade::disallow('admin')->to('edit'); return 1;", "abilities r:entity_id,entity_type,id,name | permissions r:ability_id,entity_id,entity_type d | roles r:name"],
  ["users with a role", "return \\App\\Models\\User::whereIs('admin')->get();", "assigned_roles r:entity_id,entity_type,role_id | roles r:id,name | users"],
];
for (const [title, body, expected] of ALLOWED) test(`bouncer: ${title}`, () => assert.equal(show(api(body.replaceAll("BouncerFacade", "\\Silber\\Bouncer\\BouncerFacade"), BOUNCER)), expected));

test("laravel-auditing: an event of the project's own", () => assert.equal(show(api("Event::dispatch(new \\OwenIt\\Auditing\\Events\\AuditCustom(\\App\\Models\\Thing::first())); return 1;", AUDITS)), "audits w:auditable_id,auditable_type,event,ip_address,new_values,old_values,tags,url,user_agent,user_id,user_type | posts"));

const SERVICE = { "app/Services/Keys.php": "class Keys { public function __construct(private \\Vendor\\Keys\\Generate $generate) {} public function run($post) { return ($this->generate)($post); } public function make($post) { return $this->generate->make($post); } public function plain() { return $this->generate->make(1); } }" };
const LEAVES: [body: string, unsure: string[]][] = [
  ["return app(\\App\\Services\\Keys::class)->run(Post::first());", ["Post is handed to Generate, which is code of a package"]],
  ["return app(\\App\\Services\\Keys::class)->make(Post::first());", ["Post is handed to Generate->make(), which is code of a package"]],
  ["return app(\\App\\Services\\Keys::class)->plain();", []],
  ["return \\Vendor\\Keys\\Store::put(Post::all());", ["Post is handed to Store::put(), which is code of a package"]],
  ["return new \\Vendor\\Keys\\Store(Post::first());", ["Post is handed to Store, which is code of a package"]],
  ["auth()->guard('web')->login(\\App\\Models\\User::first()); return 1;", []],
  ["\\Webmozart\\Assert\\Assert::notNull(Post::first()); return 1;", []],
];
for (const [body, unsure] of LEAVES) test(`a row that leaves the project: ${body}`, () => assert.deepEqual(flat(api(body, SERVICE).steps).filter((s) => s.kind === "unsure").map((s) => s.text), unsure));
