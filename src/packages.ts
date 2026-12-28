// What some packages do that many projects build on, described in PHP of our own and only as far as tables are concerned.
// Code in vendor is not read. A project that builds on one of these is followed through the description instead.

/** What config() gives for a package whose settings the project has not made its own. */
export const SETTINGS: Record<string, string> = {
  permission: `<?php return ['table_names' => ['roles' => 'roles', 'permissions' => 'permissions', 'model_has_permissions' => 'model_has_permissions', 'model_has_roles' => 'model_has_roles', 'role_has_permissions' => 'role_has_permissions'],
    'column_names' => ['role_pivot_key' => null, 'permission_pivot_key' => null, 'model_morph_key' => 'model_id', 'team_foreign_key' => 'team_id'], 'teams' => false];`,
  audit: "<?php return ['user' => ['morph_prefix' => 'user'], 'drivers' => ['database' => ['table' => 'audits', 'connection' => null]]];",
  activitylog: "<?php return ['table_name' => 'activity_log', 'database_connection' => null];",
};

/** The name of a class or trait, with the place that is named for it and its description. A description with a file of
 * settings uses the names of that file for {such} words, or the names after the colon. What {is?written so?} counts when that
 * file turns it on. */
export const PACKAGES: Record<string, { place: string; code: string; settings?: string; /** Needed as soon as composer.json asks for this, because of its functions. */ composer?: string }> = {
  // https://github.com/andersao/l5-repository
  "Prettus\\Repository\\Eloquent\\BaseRepository": { place: "vendor/prettus/l5-repository", code: `<?php
namespace Prettus\\Repository\\Eloquent;

abstract class BaseRepository {
  protected $app;
  protected $model;

  public function __construct() { $this->makeModel(); $this->boot(); }
  public function boot() {}
  public function makeModel() { $this->model = app($this->model()); return $this->model; }
  public function getModel() { return $this->model; }
  public function resetModel() { $this->makeModel(); }

  // The package keeps these until the next query. Here they are applied at once, which leads to the same query.
  public function scopeQuery($scope) { $this->model = $scope($this->model); return $this; }
  public function resetScope() { return $this; }
  protected function applyScope() { return $this; }
  public function pushCriteria($criteria) { $one = is_string($criteria) ? app($criteria) : $criteria; $this->model = $one->apply($this->model, $this); return $this; }
  public function getByCriteria($criteria) { $this->model = $criteria->apply($this->model, $this); $found = $this->model->get(); $this->resetModel(); return $found; }
  public function resetCriteria() { return $this; }
  public function skipCriteria($status = true) { return $this; }
  protected function applyCriteria() { return $this; }
  public function parserResult($result) { return $result; }
  public function skipPresenter($status = true) { return $this; }

  public function all($columns = ['*']) { $found = $this->model->get($columns); $this->resetModel(); return $this->parserResult($found); }
  public function get($columns = ['*']) { return $this->all($columns); }
  public function pluck($column, $key = null) { return $this->model->pluck($column, $key); }
  public function lists($column, $key = null) { return $this->pluck($column, $key); }
  public function count(array $where = [], $columns = '*') { if ($where) { $this->model = $this->model->where($where); } $found = $this->model->count($columns); $this->resetModel(); return $found; }
  public function first($columns = ['*']) { $found = $this->model->first($columns); $this->resetModel(); return $this->parserResult($found); }
  public function firstOrNew(array $attributes = []) { $found = $this->model->firstOrNew($attributes); $this->resetModel(); return $this->parserResult($found); }
  public function firstOrCreate(array $attributes = []) { $found = $this->model->firstOrCreate($attributes); $this->resetModel(); return $this->parserResult($found); }
  public function limit($limit, $columns = ['*']) { $this->model = $this->model->limit($limit); return $this->all($columns); }
  public function paginate($limit = null, $columns = ['*'], $method = 'paginate') { $found = $this->model->paginate($limit, $columns); $this->resetModel(); return $this->parserResult($found); }
  public function simplePaginate($limit = null, $columns = ['*']) { return $this->paginate($limit, $columns); }
  public function find($id, $columns = ['*']) { $found = $this->model->findOrFail($id, $columns); $this->resetModel(); return $this->parserResult($found); }

  public function findByField($field, $value = null, $columns = ['*']) { $found = $this->model->where($field, '=', $value)->get($columns); $this->resetModel(); return $this->parserResult($found); }
  public function findWhere(array $where, $columns = ['*']) { $found = $this->model->where($where)->get($columns); $this->resetModel(); return $this->parserResult($found); }
  public function findWhereIn($field, array $values, $columns = ['*']) { $found = $this->model->whereIn($field, $values)->get($columns); $this->resetModel(); return $this->parserResult($found); }
  public function findWhereNotIn($field, array $values, $columns = ['*']) { return $this->findWhereIn($field, $values, $columns); }
  public function findWhereBetween($field, array $values, $columns = ['*']) { return $this->findWhereIn($field, $values, $columns); }

  public function create(array $attributes) { $row = $this->model->create($attributes); $this->resetModel(); return $this->parserResult($row); }
  public function update(array $attributes, $id) { $row = $this->model->findOrFail($id); $row->fill($attributes); $row->save(); $this->resetModel(); return $this->parserResult($row); }
  public function updateOrCreate(array $attributes, array $values = []) { $row = $this->model->updateOrCreate($attributes, $values); $this->resetModel(); return $this->parserResult($row); }
  public function delete($id) { $row = $this->find($id); $this->resetModel(); return $row->delete(); }
  public function deleteWhere(array $where) { $gone = $this->model->where($where)->delete(); $this->resetModel(); return $gone; }
  public function sync($id, $relation, $attributes, $detaching = true) { return $this->find($id)->{$relation}()->sync($attributes, $detaching); }
  public function syncWithoutDetaching($id, $relation, $attributes) { return $this->sync($id, $relation, $attributes, false); }

  public function has($relation) { $this->model = $this->model->has($relation); return $this; }
  public function with($relations) { $this->model = $this->model->with($relations); return $this; }
  public function withCount($relations) { $this->model = $this->model->withCount($relations); return $this; }
  public function whereHas($relation, $closure) { $this->model = $this->model->whereHas($relation, $closure); return $this; }
  public function orderBy($column, $direction = 'asc') { $this->model = $this->model->orderBy($column, $direction); return $this; }
  public function take($limit) { $this->model = $this->model->limit($limit); return $this; }
  public function __call($method, $arguments) { return $this->model->{$method}(...$arguments); }
  public function hidden(array $fields) { return $this; }
  public function visible(array $fields) { return $this; }
}
` },
  // https://github.com/laravel/ui: the traits behind the login of many projects, each with the methods that a controller can replace
  "Illuminate\\Foundation\\Auth\\AuthenticatesUsers": { place: "vendor/laravel/ui", code: `<?php
namespace Illuminate\\Foundation\\Auth;
use Illuminate\\Http\\Request;
use Illuminate\\Support\\Facades\\Auth;
use Illuminate\\Support\\Facades\\Password;

trait AuthenticatesUsers {
  public function showLoginForm() { return view('auth.login'); }
  public function login(Request $request) {
    $this->validateLogin($request);
    if ($this->attemptLogin($request)) { return $this->sendLoginResponse($request); }
    return $this->sendFailedLoginResponse($request);
  }
  protected function validateLogin(Request $request) { $request->validate([$this->username() => 'required|string', 'password' => 'required|string']); }
  protected function attemptLogin(Request $request) { return $this->guard()->attempt($this->credentials($request)); }
  protected function credentials(Request $request) { return [$this->username() => $request->input('name'), 'password' => $request->password]; }
  protected function sendLoginResponse(Request $request) { $this->authenticated($request, $this->guard()->user()); return redirect('/'); }
  protected function authenticated(Request $request, $user) {}
  protected function sendFailedLoginResponse(Request $request) { throw \\Illuminate\\Validation\\ValidationException::withMessages([]); }
  public function username() { return 'email'; }
  public function logout(Request $request) { $this->guard()->logout(); $this->loggedOut($request); return redirect('/'); }
  protected function loggedOut(Request $request) {}
  protected function guard() { return Auth::guard(); }
}
` },
  "Illuminate\\Foundation\\Auth\\RegistersUsers": { place: "vendor/laravel/ui", code: `<?php
namespace Illuminate\\Foundation\\Auth;
use Illuminate\\Http\\Request;
use Illuminate\\Support\\Facades\\Auth;
use Illuminate\\Support\\Facades\\Password;

trait RegistersUsers {
  public function showRegistrationForm() { return view('auth.register'); }
  public function register(Request $request) {
    $this->validator($request->all())->validate();
    $user = $this->create($request->all());
    event(new \\Illuminate\\Auth\\Events\\Registered($user));
    $this->guard()->login($user);
    $this->registered($request, $user);
    return redirect('/');
  }
  protected function guard() { return Auth::guard(); }
  protected function registered(Request $request, $user) {}
}
` },
  "Illuminate\\Foundation\\Auth\\SendsPasswordResetEmails": { place: "vendor/laravel/ui", code: `<?php
namespace Illuminate\\Foundation\\Auth;
use Illuminate\\Http\\Request;
use Illuminate\\Support\\Facades\\Auth;
use Illuminate\\Support\\Facades\\Password;

trait SendsPasswordResetEmails {
  public function showLinkRequestForm() { return view('auth.passwords.email'); }
  public function sendResetLinkEmail(Request $request) {
    $this->validateEmail($request);
    $this->broker()->sendResetLink($this->credentials($request));
    return back();
  }
  protected function validateEmail(Request $request) { $request->validate(['email' => 'required|email']); }
  protected function credentials(Request $request) { return ['email' => $request->email]; }
  public function broker() { return Password::broker(); }
}
` },
  "Illuminate\\Foundation\\Auth\\ResetsPasswords": { place: "vendor/laravel/ui", code: `<?php
namespace Illuminate\\Foundation\\Auth;
use Illuminate\\Http\\Request;
use Illuminate\\Support\\Facades\\Auth;
use Illuminate\\Support\\Facades\\Password;

trait ResetsPasswords {
  public function showResetForm(Request $request) { return view('auth.passwords.reset'); }
  public function reset(Request $request) {
    $request->validate($this->rules());
    $this->broker()->reset($this->credentials($request), function ($user, $password) { $this->resetPassword($user, $password); });
    return redirect('/');
  }
  protected function rules() { return ['token' => 'required', 'email' => 'required|email', 'password' => 'required|confirmed']; }
  protected function credentials(Request $request) { return ['email' => $request->email, 'password' => $request->password, 'token' => $request->token]; }
  protected function resetPassword($user, $password) {
    $this->setUserPassword($user, $password);
    $user->remember_token = 'new';
    $user->save();
    event(new \\Illuminate\\Auth\\Events\\PasswordReset($user));
    $this->guard()->login($user);
  }
  protected function setUserPassword($user, $password) { $user->password = $password; }
  public function broker() { return Password::broker(); }
  protected function guard() { return Auth::guard(); }
}
` },
  // https://github.com/korridor/laravel-model-validation-rules
  "Korridor\\LaravelModelValidationRules\\Rules\\ExistsEloquent": { place: "vendor/korridor/laravel-model-validation-rules", code: `<?php
namespace Korridor\\LaravelModelValidationRules\\Rules;
class ExistsEloquent {
  private $builder = null;
  private $ignored = null;
  public function __construct(private $model, private $key = null, $builder = null) { $this->builder = $builder; }
  public static function make($model, $key = null, $builder = null) { return new self($model, $key, $builder); }
  public function query($builder) { $this->builder = $builder; return $this; }
  public function ignore($id, $column = null) { $this->ignored = $column; return $this; }
  public function withMessage($text) { return $this; }
  public function withCustomTranslation($text) { return $this; }
  public function uuid() { return $this; }
  public function validate($attribute, $value, $fail) {
    $row = new $this->model;
    $query = $this->model::where($this->key ?? $row->getKeyName(), $value);
    if ($this->builder) { $query = ($this->builder)($query); }
    $query->exists();
  }
}
` },
  "Korridor\\LaravelModelValidationRules\\Rules\\UniqueEloquent": { place: "vendor/korridor/laravel-model-validation-rules", code: `<?php
namespace Korridor\\LaravelModelValidationRules\\Rules;
class UniqueEloquent {
  private $builder = null;
  private $ignored = null;
  public function __construct(private $model, private $key = null, $builder = null) { $this->builder = $builder; }
  public static function make($model, $key = null, $builder = null) { return new self($model, $key, $builder); }
  public function query($builder) { $this->builder = $builder; return $this; }
  public function ignore($id, $column = null) { $this->ignored = $column; return $this; }
  public function withMessage($text) { return $this; }
  public function withCustomTranslation($text) { return $this; }
  public function uuid() { return $this; }
  public function validate($attribute, $value, $fail) {
    $row = new $this->model;
    $query = $this->model::where($this->key ?? $row->getKeyName(), $value);
    if ($this->builder) { $query = ($this->builder)($query); }
    $query->exists();
  }
}
` },
  // https://github.com/laravel/sanctum
  "Laravel\\Sanctum\\HasApiTokens": { place: "vendor/laravel/sanctum", code: SANCTUM() },
  "Laravel\\Sanctum\\PersonalAccessToken": { place: "vendor/laravel/sanctum", code: SANCTUM() },
};

const PASSPORT = `<?php
namespace Laravel\\Passport;

class Token extends \\Illuminate\\Database\\Eloquent\\Model {
  protected $table = 'oauth_access_tokens';
  protected $guarded = [];
  public function client() { return $this->belongsTo(Client::class, 'client_id'); }
  public function user() { return $this->belongsTo(\\Illuminate\\Foundation\\Auth\\User::class, 'user_id'); }
  public function refreshToken() { return $this->hasOne(RefreshToken::class, 'access_token_id'); }
  public function can($scope) { return in_array($scope, $this->scopes); }
  public function cant($scope) { return ! $this->can($scope); }
  public function revoke() { return $this->forceFill(['revoked' => true])->save(); }
}
class RefreshToken extends \\Illuminate\\Database\\Eloquent\\Model {
  protected $table = 'oauth_refresh_tokens';
  protected $guarded = [];
  public $timestamps = false;
  public function accessToken() { return $this->belongsTo(Token::class, 'access_token_id'); }
  public function revoke() { return $this->forceFill(['revoked' => true])->save(); }
}
class AuthCode extends \\Illuminate\\Database\\Eloquent\\Model {
  protected $table = 'oauth_auth_codes';
  protected $guarded = [];
  public $timestamps = false;
  public function client() { return $this->belongsTo(Client::class, 'client_id'); }
}
class Client extends \\Illuminate\\Database\\Eloquent\\Model {
  protected $table = 'oauth_clients';
  protected $guarded = [];
  protected $hidden = ['secret'];
  public function user() { return $this->belongsTo(\\Illuminate\\Foundation\\Auth\\User::class, 'user_id'); }
  public function owner() { return $this->morphTo('owner'); }
  public function tokens() { return $this->hasMany(Token::class, 'client_id'); }
  public function authCodes() { return $this->hasMany(AuthCode::class, 'client_id'); }
}
class AccessToken {
  public function can($scope) { return true; }
  public function cant($scope) { return false; }
  public function transient() { return false; }
  public function revoke() { return Token::query()->whereKey($this->id)->update(['revoked' => true]); }
  public function __call($method, $arguments) { return Token::query()->find($this->id)->{$method}(...$arguments); }
}
class Passport {
  public static function token() { return new Token; }
  public static function refreshToken() { return new RefreshToken; }
  public static function authCode() { return new AuthCode; }
  public static function client() { return new Client; }
  public static function tokenModel() { return Token::class; }
  public static function refreshTokenModel() { return RefreshToken::class; }
  public static function authCodeModel() { return AuthCode::class; }
  public static function clientModel() { return Client::class; }
}
class Guard {
  public function handle($request, $next) {
    Client::where('revoked', false)->find(1);
    Token::query()->whereKey(1)->where('revoked', false)->exists();
  }
}
class PersonalAccessTokenResult { public $accessToken = 'text'; }
class ClientRepository {
  public function find($id) { return Client::query()->find($id); }
  public function findActive($id) { return Client::where('revoked', false)->find($id); }
  public function regenerateSecret(Client $client) { return $client->forceFill(['secret' => 'x'])->save(); }
  public function delete(Client $client) {
    foreach ($client->tokens()->with('refreshToken')->get() as $token) { $token->refreshToken->revoke(); $token->revoke(); }
    $client->forceFill(['revoked' => true])->save();
  }
}
trait HasApiTokens {
  public function clients() { return $this->hasMany(Client::class, 'user_id'); }
  public function oauthApps() { return $this->morphMany(Client::class, 'owner'); }
  public function tokens() { return $this->hasMany(Token::class, 'user_id'); }
  public function token() { return new AccessToken; }
  public function currentAccessToken() { return new AccessToken; }
  public function tokenCan($scope) { return true; }
  public function tokenCant($scope) { return false; }
  public function withAccessToken($token) { return $this; }
  public function createToken($name, array $scopes = []) {
    $client = Client::where('revoked', false)->first();
    Token::create(['id' => 'x', 'user_id' => $this->getKey(), 'client_id' => $client->id, 'name' => $name, 'scopes' => $scopes, 'revoked' => false, 'expires_at' => 'x']);
    return new PersonalAccessTokenResult;
  }
}
`;
for (const name of ["Token", "RefreshToken", "AuthCode", "Client", "AccessToken", "ClientRepository", "HasApiTokens", "Passport", "Guard"]) PACKAGES[`Laravel\\Passport\\${name}`] = { place: "vendor/laravel/passport", code: PASSPORT };

// https://github.com/spatie/laravel-permission
const PERMISSION = `<?php
namespace Spatie\\Permission\\Models;
use Illuminate\\Support\\Facades\\Cache;

trait Named {
  public static function findByName($name, $guardName = null) { return static::where('name', $name)->where('guard_name', 'web'){teams?->where('{team_foreign_key:team_id}', 1)?}->first(); }
  public static function findById($id, $guardName = null) { return static::whereKey($id)->where('guard_name', 'web')->first(); }
  public static function findOrCreate($name, $guardName = null) { return static::findByName($name) ?: static::query()->create(['name' => $name, 'guard_name' => 'web']); }
  public static function create(array $attributes = []) {
    static::findByName('x');
    return static::query()->create($attributes + ['guard_name' => 'web'{teams?, '{team_foreign_key:team_id}' => 1?}]);
  }
}
class Role extends \\Illuminate\\Database\\Eloquent\\Model {
  use Named;
  use \\Spatie\\Permission\\Traits\\HasPermissions;
  protected $table = '{roles}';
  protected $guarded = [];
  public function permissions() { return $this->belongsToMany({permission:\\Spatie\\Permission\\Models\\Permission}::class, '{role_has_permissions}', '{role_pivot_key:role_id}', '{permission_pivot_key:permission_id}'); }
  public function users() { return $this->morphedByMany(\\Illuminate\\Foundation\\Auth\\User::class, 'model', '{model_has_roles}', '{role_pivot_key:role_id}', '{model_morph_key:model_id}'); }
  public function hasPermissionTo($permission, $guardName = null) {
    {permission:\\Spatie\\Permission\\Models\\Permission}::known($permission);
    return $this->loadMissing('permissions')->permissions->contains('id', 1);
  }
}
class Permission extends \\Illuminate\\Database\\Eloquent\\Model {
  use Named;
  use \\Spatie\\Permission\\Traits\\HasRoles;
  protected $table = '{permissions}';
  protected $guarded = [];
  // The package keeps every permission in the cache, with its roles.
  public static function known($permission) { return Cache::remember('permissions', 86400, fn () => static::with('roles')->get()->map(fn ($one) => [$one->id, $one->name, $one->guard_name])); }
  public static function findByName($name, $guardName = null) { static::known($name); return new static; }
  public static function findById($id, $guardName = null) { static::known($id); return new static; }
  public function roles() { return $this->belongsToMany({role:\\Spatie\\Permission\\Models\\Role}::class, '{role_has_permissions}', '{permission_pivot_key:permission_id}', '{role_pivot_key:role_id}'); }
  public function users() { return $this->morphedByMany(\\Illuminate\\Foundation\\Auth\\User::class, 'model', '{model_has_permissions}', '{permission_pivot_key:permission_id}', '{model_morph_key:model_id}'); }
}
`, PERMISSION_TRAITS = `<?php
namespace Spatie\\Permission\\Traits;

trait HasRoles {
  use HasPermissions;
  public static function bootHasRoles() { static::deleting(function ($model) { $model->roles()->detach(); }); }
  public function roles() { return $this->morphToMany({role:\\Spatie\\Permission\\Models\\Role}::class, 'model', '{model_has_roles}', '{model_morph_key:model_id}', '{role_pivot_key:role_id}'){teams?->wherePivot('{team_foreign_key:team_id}', 1)?}; }
  public function scopeRole($query, $roles, $guard = null, $without = false) {
    {role:\\Spatie\\Permission\\Models\\Role}::findByName($roles);
    return $query->whereHas('roles', fn ($q) => $q->whereIn('{roles}.id', [1]));
  }
  public function scopeWithoutRole($query, $roles, $guard = null) { return $this->scopeRole($query, $roles); }
  public function assignRole(...$roles) {
    {role:\\Spatie\\Permission\\Models\\Role}::findByName('x');
    $this->roles->map(fn ($role) => $role->id);
    $this->roles()->attach([1]{teams?, ['{team_foreign_key:team_id}' => 1]?});
    return $this;
  }
  public function removeRole(...$role) { {role:\\Spatie\\Permission\\Models\\Role}::findByName('x'); $this->roles()->detach([1]); return $this; }
  public function syncRoles(...$roles) { $this->roles()->detach(); return $this->assignRole($roles); }
  public function hasRole($roles, $guard = null) { return $this->loadMissing('roles')->roles->contains('name', $roles); }
  public function hasAnyRole(...$roles) { return $this->hasRole($roles); }
  public function hasAllRoles($roles, $guard = null) { return $this->hasRole($roles); }
  public function hasExactRoles($roles, $guard = null) { return $this->hasRole($roles); }
  public function getRoleNames() { return $this->loadMissing('roles')->roles->pluck('name'); }
}
trait HasPermissions {
  public static function bootHasPermissions() { static::deleting(function ($model) { $model->permissions()->detach(); }); }
  public function permissions() { return $this->morphToMany({permission:\\Spatie\\Permission\\Models\\Permission}::class, 'model', '{model_has_permissions}', '{model_morph_key:model_id}', '{permission_pivot_key:permission_id}'){teams?->wherePivot('{team_foreign_key:team_id}', 1)?}; }
  public function scopePermission($query, $permissions, $without = false) {
    {permission:\\Spatie\\Permission\\Models\\Permission}::known($permissions);
    return $query->where(fn ($q) => $q->whereHas('permissions', fn ($p) => $p->whereIn('{permissions}.id', [1]))->orWhereHas('roles', fn ($r) => $r->whereIn('{roles}.id', [1])));
  }
  public function scopeWithoutPermission($query, $permissions) { return $this->scopePermission($query, $permissions); }
  public function hasDirectPermission($permission) {
    {permission:\\Spatie\\Permission\\Models\\Permission}::known($permission);
    return $this->loadMissing('permissions')->permissions->contains('id', 1);
  }
  public function hasPermissionTo($permission, $guardName = null) { return $this->hasDirectPermission($permission) || $this->hasRole($permission); }
  public function checkPermissionTo($permission, $guardName = null) { return $this->hasPermissionTo($permission); }
  public function hasAnyPermission(...$permissions) { return $this->hasPermissionTo($permissions); }
  public function hasAllPermissions(...$permissions) { return $this->hasPermissionTo($permissions); }
  public function hasAnyDirectPermission(...$permissions) { return $this->hasDirectPermission($permissions); }
  public function hasAllDirectPermissions(...$permissions) { return $this->hasDirectPermission($permissions); }
  public function getDirectPermissions() { return $this->permissions; }
  public function getPermissionsViaRoles() { return $this->loadMissing('roles', 'roles.permissions')->roles->flatMap(fn ($role) => $role->permissions); }
  public function getAllPermissions() { $this->getPermissionsViaRoles(); return $this->permissions; }
  public function getPermissionNames() { return $this->permissions->pluck('name'); }
  public function givePermissionTo(...$permissions) {
    {permission:\\Spatie\\Permission\\Models\\Permission}::known($permissions);
    $this->permissions->map(fn ($permission) => $permission->id);
    $this->permissions()->attach([1]{teams?, ['{team_foreign_key:team_id}' => 1]?});
    return $this;
  }
  public function revokePermissionTo($permission) { {permission:\\Spatie\\Permission\\Models\\Permission}::known($permission); $this->permissions()->detach([1]); return $this; }
  public function syncPermissions(...$permissions) { $this->permissions()->detach(); return $this->givePermissionTo($permissions); }
}
`;
const checks = (space: string) => `<?php
namespace Spatie\\Permission\\${space};
use Illuminate\\Support\\Facades\\Auth;

class RoleMiddleware { public function handle($request, $next, $role, $guard = null) { Auth::user()->hasRole($role); return $next($request); } }
class PermissionMiddleware { public function handle($request, $next, $permission, $guard = null) { Auth::user()->hasPermissionTo($permission); return $next($request); } }
class RoleOrPermissionMiddleware { public function handle($request, $next, $role, $guard = null) { Auth::user()->hasPermissionTo($role); return $next($request); } }
`;
for (const [names, code] of [
  [["Models\\Role", "Models\\Permission"], PERMISSION],
  [["Traits\\HasRoles", "Traits\\HasPermissions"], PERMISSION_TRAITS],
  ...["Middleware", "Middlewares"].map((space) => [["Role", "Permission", "RoleOrPermission"].map((n) => `${space}\\${n}Middleware`), checks(space)]),
] as [string[], string][]) for (const name of names) PACKAGES[`Spatie\\Permission\\${name}`] = { place: "vendor/spatie/laravel-permission", code, settings: "config/permission.php" };

// https://github.com/spatie/laravel-activitylog
const activity = (space: string) => `<?php
namespace Spatie\\Activitylog\\${space} {
  trait CausesActivity { public function ${space === "Traits" ? "actions" : "activitiesAsCauser"}() { return $this->morphMany({activity_model:\\Spatie\\Activitylog\\Models\\Activity}::class, 'causer'); } }
  trait LogsActivity {
    public static function bootLogsActivity() {
      static::created(fn ($model) => (new \\Spatie\\Activitylog\\ActivityLogger)->performedOn($model)->log('created'));
      static::updated(fn ($model) => (new \\Spatie\\Activitylog\\ActivityLogger)->performedOn($model)->log('updated'));
      static::deleted(fn ($model) => (new \\Spatie\\Activitylog\\ActivityLogger)->performedOn($model)->log('deleted'));
    }
    public function ${space === "Traits" ? "activities" : "activitiesAsSubject"}() { return $this->morphMany({activity_model:\\Spatie\\Activitylog\\Models\\Activity}::class, 'subject'); }
    public function disableLogging() { return $this; }
    public function enableLogging() { return $this; }
  }
  trait HasActivity { use CausesActivity, LogsActivity; public function activities() { return $this->morphMany({activity_model:\\Spatie\\Activitylog\\Models\\Activity}::class, 'subject'); } }
}
`;
const ACTIVITY = `<?php
namespace Spatie\\Activitylog\\Models {
  class Activity extends \\Illuminate\\Database\\Eloquent\\Model {
    protected $table = '{table_name:activity_log}';
    public $guarded = [];
    public function subject() { return $this->morphTo(); }
    public function causer() { return $this->morphTo(); }
    public function scopeInLog($query, ...$names) { return $query->whereIn('log_name', $names); }
    public function scopeCausedBy($query, $causer) { return $query->where('causer_type', 'x')->where('causer_id', $causer->getKey()); }
    public function scopeForSubject($query, $subject) { return $query->where('subject_type', 'x')->where('subject_id', $subject->getKey()); }
    public function scopeForEvent($query, $event) { return $query->where('event', $event); }
    public function getExtraProperty($name, $default = null) { return $this->properties; }
    public function getProperty($name, $default = null) { return $this->properties; }
  }
}
namespace Spatie\\Activitylog {
  class ActivityLogger {
    public function __call($method, $arguments) { return $this; }
    public function withoutLogging($callback) { return $callback(); }
    public function log($description) {
      return {activity_model:\\Spatie\\Activitylog\\Models\\Activity}::create(['log_name' => 'x', 'description' => $description, 'subject_type' => 'x', 'subject_id' => 1, 'causer_type' => 'x', 'causer_id' => 1, 'event' => 'x', 'properties' => []]);
    }
  }
}
`;
for (const [name, code] of [
  ["Models\\Activity", ACTIVITY], ["ActivityLogger", ACTIVITY], ["activity", "<?php\nfunction activity($logName = null) { return new \\Spatie\\Activitylog\\ActivityLogger; }"],
  ...["Traits", "Models\\Concerns"].flatMap((space) => ["LogsActivity", "CausesActivity", "HasActivity"].map((t) => [`${space}\\${t}`, activity(space)])),
]) PACKAGES[`Spatie\\Activitylog\\${name}`] = { place: "vendor/spatie/laravel-activitylog", code, settings: "config/activitylog.php", composer: "spatie/laravel-activitylog" };

// https://github.com/spatie/laravel-medialibrary
const MEDIA = `<?php
namespace Spatie\\MediaLibrary\\MediaCollections\\Models {
  class Media extends \\Illuminate\\Database\\Eloquent\\Model {
    protected $table = 'media';
    protected $guarded = [];
    public function model() { return $this->morphTo(); }
    public function getUrl($conversion = '') { return $this->id . $this->file_name . $this->disk; }
    public function getFullUrl($conversion = '') { return $this->getUrl(); }
    public function getTemporaryUrl($until = null, $conversion = '') { return $this->getUrl(); }
    public function getPath($conversion = '') { return $this->getUrl(); }
    public function getCustomProperty($name, $default = null) { return $this->custom_properties; }
    public function hasCustomProperty($name) { return $this->custom_properties; }
    public function setCustomProperty($name, $value) { $this->custom_properties = $value; return $this; }
    public function forgetCustomProperty($name) { $this->custom_properties = []; return $this; }
  }
}
namespace Spatie\\MediaLibrary\\MediaCollections {
  class FileAdder {
    public function __construct(public $model) {}
    public function __call($method, $arguments) { return $this; }
    public function toMediaCollection($collection = 'default', $disk = '') {
      return $this->model->media()->create(['uuid' => 'x', 'collection_name' => $collection, 'name' => 'x', 'file_name' => 'x', 'mime_type' => 'x', 'disk' => 'x', 'conversions_disk' => 'x', 'size' => 1, 'manipulations' => [], 'custom_properties' => [], 'generated_conversions' => [], 'responsive_images' => [], 'order_column' => 1]);
    }
    public function toMediaLibrary($collection = 'default', $disk = '') { return $this->toMediaCollection(); }
  }
}
namespace Spatie\\MediaLibrary {
  use Spatie\\MediaLibrary\\MediaCollections\\FileAdder;
  trait InteractsWithMedia {
    public static function bootInteractsWithMedia() { static::deleting(function ($model) { $model->media()->get()->each(fn ($one) => $one->delete()); }); }
    public function media() { return $this->morphMany({media_model:\\Spatie\\MediaLibrary\\MediaCollections\\Models\\Media}::class, 'model'); }
    public function addMedia($file) { return new FileAdder($this); }
    public function addMediaFromRequest($key) { return new FileAdder($this); }
    public function addMediaFromDisk($key, $disk = null) { return new FileAdder($this); }
    public function addMediaFromUrl($url, ...$types) { return new FileAdder($this); }
    public function addMediaFromString($text) { return new FileAdder($this); }
    public function addMediaFromBase64($data, ...$types) { return new FileAdder($this); }
    public function addMediaFromStream($stream) { return new FileAdder($this); }
    public function copyMedia($file) { return new FileAdder($this); }
    public function addMultipleMediaFromRequest(array $keys) { return collect([new FileAdder($this)]); }
    public function addAllMediaFromRequest() { return collect([new FileAdder($this)]); }
    public function getMedia($collection = 'default', $filters = []) { return $this->loadMissing('media')->media->where('collection_name', $collection)->sortBy('order_column'); }
    public function hasMedia($collection = 'default', $filters = []) { return count($this->getMedia($collection)) > 0; }
    public function getFirstMedia($collection = 'default', $filters = []) { return $this->getMedia($collection)->first(); }
    public function getLastMedia($collection = 'default', $filters = []) { return $this->getMedia($collection)->last(); }
    public function getFirstMediaUrl($collection = 'default', $conversion = '') { return $this->getFirstMedia($collection)->getUrl(); }
    public function getLastMediaUrl($collection = 'default', $conversion = '') { return $this->getFirstMedia($collection)->getUrl(); }
    public function getFirstTemporaryUrl($until, $collection = 'default', $conversion = '') { return $this->getFirstMedia($collection)->getUrl(); }
    public function getFirstMediaPath($collection = 'default', $conversion = '') { return $this->getFirstMedia($collection)->getUrl(); }
    public function clearMediaCollection($collection = 'default') { $this->getMedia($collection)->each(fn ($one) => $one->delete()); return $this; }
    public function clearMediaCollectionExcept($collection = 'default', $except = []) { return $this->clearMediaCollection($collection); }
    public function deleteMedia($id) { $this->media()->find($id)->delete(); }
    public function deleteAllMedia() { $this->media()->get()->each(fn ($one) => $one->delete()); return $this; }
  }
}
`;
for (const name of ["InteractsWithMedia", "MediaCollections\\Models\\Media", "MediaCollections\\FileAdder"]) PACKAGES[`Spatie\\MediaLibrary\\${name}`] = { place: "vendor/spatie/laravel-medialibrary", code: MEDIA, settings: "config/media-library.php" };

// https://github.com/laravel/scout: what is searched is in the index, and the rows are then read by their keys
const SCOUT = `<?php
namespace Laravel\\Scout;

class Builder {
  public function __construct(public $found) {}
  public function __call($method, $arguments) { return $this; }
  public function query($callback) { $callback($this->found); return $this; }
  public function get() { return $this->found->whereKey([1])->get(); }
  public function first() { return $this->found->whereKey([1])->first(); }
  public function cursor() { return $this->found->whereKey([1])->cursor(); }
  public function paginate($perPage = null, $pageName = 'page', $page = null) { return $this->found->whereKey([1])->paginate($perPage); }
  public function simplePaginate($perPage = null, $pageName = 'page', $page = null) { return $this->found->whereKey([1])->simplePaginate($perPage); }
}
class Engine { public function __call($method, $arguments) { return null; } }
trait Searchable {
  public static function bootSearchable() { static::saved(function ($model) { $model->searchable(); }); }
  public static function search($query = '', $callback = null) { return new Builder(static::query()); }
  public static function makeAllSearchable($chunk = null) { static::query()->get()->each(fn ($one) => $one->searchable()); }
  public static function withoutSyncingToSearch($callback) { return $callback(); }
  public static function enableSearchSyncing() {}
  public static function disableSearchSyncing() {}
  public static function removeAllFromSearch() {}
  public function searchable() { $this->toSearchableArray(); }
  public function searchableSync() { $this->toSearchableArray(); }
  public function unsearchable() {}
  public function unsearchableSync() {}
  public function queueMakeSearchable($models) { $models->each(fn ($one) => $one->toSearchableArray()); }
  public function syncMakeSearchable($models) { $this->queueMakeSearchable($models); }
  public function queueRemoveFromSearch($models) {}
  public function syncRemoveFromSearch($models) {}
  public function makeSearchableUsing($models) { return $models; }
  public function searchableUsing() { return new Engine; }
  public function shouldBeSearchable() { return true; }
  public function toSearchableArray() { return $this->toArray(); }
  public function getScoutKey() { return $this->getKey(); }
  public function getScoutKeyName() { return $this->getKeyName(); }
}
`;
for (const name of ["Searchable", "Builder"]) PACKAGES[`Laravel\\Scout\\${name}`] = { place: "vendor/laravel/scout", code: SCOUT };

// https://github.com/Astrotomic/laravel-translatable: schema.ts adds the relations, as their model has the name of this one with "Translation" behind it
PACKAGES["Astrotomic\\Translatable\\Translatable"] = { place: "vendor/astrotomic/laravel-translatable", code: `<?php
namespace Astrotomic\\Translatable;

trait Translatable {
  public function translate($locale = null, $withFallback = false) { return $this->translations->firstWhere('locale', $locale); }
  public function translateOrDefault($locale = null) { return $this->translate($locale); }
  public function translateOrFail($locale) { return $this->translate($locale); }
  public function getTranslation($locale = null, $withFallback = null) { return $this->translate($locale); }
  public function hasTranslation($locale = null) { return (bool) $this->translate($locale); }
  public function deleteTranslations($locales = null) { $this->translations()->get()->each(fn ($one) => $one->delete()); }
  public function scopeTranslated($query) { return $query->has('translations'); }
  public function scopeTranslatedIn($query, $locale = null) { return $query->whereHas('translations', fn ($q) => $q->where('locale', $locale)); }
  public function scopeNotTranslatedIn($query, $locale = null) { return $query->whereDoesntHave('translations', fn ($q) => $q->where('locale', $locale)); }
  public function scopeWithTranslation($query, $locale = null) { return $query->with(['translations' => fn ($q) => $q->where('locale', $locale)]); }
  public function scopeWhereTranslation($query, $field, $value, $locale = null) { return $query->whereHas('translations', fn ($q) => $q->where($field, $value)->where('locale', $locale)); }
  public function scopeOrWhereTranslation($query, $field, $value, $locale = null) { return $query->orWhereHas('translations', fn ($q) => $q->where($field, $value)->where('locale', $locale)); }
  public function scopeWhereTranslationLike($query, $field, $value, $locale = null) { return $query->whereHas('translations', fn ($q) => $q->where($field, $value)->where('locale', $locale)); }
  public function scopeOrWhereTranslationLike($query, $field, $value, $locale = null) { return $query->orWhereHas('translations', fn ($q) => $q->where($field, $value)->where('locale', $locale)); }
}
` };

// Laravel itself: the rows behind $user->notifications. What notify() does is in flow.ts.
const NOTIFIED = `<?php
namespace Illuminate\\Notifications;

class DatabaseNotification extends \\Illuminate\\Database\\Eloquent\\Model {
  protected $table = 'notifications';
  protected $guarded = [];
  public function notifiable() { return $this->morphTo(); }
  public function markAsRead() { $this->forceFill(['read_at' => 'x'])->save(); }
  public function markAsUnread() { $this->forceFill(['read_at' => null])->save(); }
  public function read() { return $this->read_at !== null; }
  public function unread() { return $this->read_at === null; }
  public function scopeRead($query) { return $query->whereNotNull('read_at'); }
  public function scopeUnread($query) { return $query->whereNull('read_at'); }
  public function newCollection(array $models = []) { return new DatabaseNotificationCollection($models); }
}
class DatabaseNotificationCollection extends \\Illuminate\\Database\\Eloquent\\Collection {
  public function markAsRead() { $this->each(fn ($one) => $one->markAsRead()); }
  public function markAsUnread() { $this->each(fn ($one) => $one->markAsUnread()); }
}
trait HasDatabaseNotifications {
  public function notifications() { return $this->morphMany(DatabaseNotification::class, 'notifiable')->latest(); }
  public function readNotifications() { return $this->morphMany(DatabaseNotification::class, 'notifiable')->latest()->whereNotNull('read_at'); }
  public function unreadNotifications() { return $this->morphMany(DatabaseNotification::class, 'notifiable')->latest()->whereNull('read_at'); }
}
trait Notifiable { use HasDatabaseNotifications; }
`;
for (const name of ["Notifiable", "HasDatabaseNotifications", "DatabaseNotification"]) PACKAGES[`Illuminate\\Notifications\\${name}`] = { place: "vendor/laravel/framework", code: NOTIFIED };

// https://github.com/owen-it/laravel-auditing
const AUDITED = `<?php
namespace OwenIt\\Auditing\\Models {
  class Audit extends \\Illuminate\\Database\\Eloquent\\Model {
    protected $table = '{table:audits}';
    protected $guarded = [];
    public function auditable() { return $this->morphTo(); }
    public function user() { return $this->morphTo('user', '{morph_prefix:user}_type', '{morph_prefix:user}_id'); }
    public function getModified() { return [$this->old_values, $this->new_values]; }
    public function getMetadata() { return [$this->event, $this->url, $this->ip_address, $this->user_agent, $this->tags, $this->created_at]; }
  }
}
namespace OwenIt\\Auditing\\Events {
  class AuditCustom {
    public function __construct(public $model) {}
  }
}
namespace OwenIt\\Auditing\\Listeners {
  class RecordCustomAudit { public function handle(\\OwenIt\\Auditing\\Events\\AuditCustom $event) { $event->model->keepAudit('custom'); } }
}
namespace OwenIt\\Auditing {
  trait Auditable {
    public static function bootAuditable() {
      static::created(fn ($model) => $model->keepAudit('created'));
      static::updated(fn ($model) => $model->keepAudit('updated'));
      static::deleted(fn ($model) => $model->keepAudit('deleted'));
      static::restored(fn ($model) => $model->keepAudit('restored'));
    }
    public function audits() { return $this->morphMany({implementation:\\OwenIt\\Auditing\\Models\\Audit}::class, 'auditable'); }
    public function keepAudit($event) {
      $this->audits()->create(['event' => $event, '{morph_prefix:user}_type' => 'x', '{morph_prefix:user}_id' => 1, 'old_values' => [], 'new_values' => [], 'url' => 'x', 'ip_address' => 'x', 'user_agent' => 'x', 'tags' => 'x']);
    }
    public static function withoutAuditing($callback, $globally = false) { return $callback(); }
    public static function disableAuditing() {}
    public static function enableAuditing() {}
    public function readyForAuditing() { return true; }
  }
}
`;
for (const name of ["Auditable", "Models\\Audit", "Events\\AuditCustom"]) PACKAGES[`OwenIt\\Auditing\\${name}`] = { place: "vendor/owen-it/laravel-auditing", code: AUDITED, settings: "config/audit.php" };

// https://github.com/JosephSilber/bouncer
const BOUNCER = `<?php
namespace Silber\\Bouncer\\Database {
  class Ability extends \\Illuminate\\Database\\Eloquent\\Model {
    protected $table = 'abilities';
    protected $guarded = [];
    public function roles() { return $this->morphedByMany(Role::class, 'entity', 'permissions'); }
    public function users() { return $this->morphedByMany(\\Illuminate\\Foundation\\Auth\\User::class, 'entity', 'permissions'); }
  }
  class Role extends \\Illuminate\\Database\\Eloquent\\Model {
    use Concerns\\HasAbilities;
    protected $table = 'roles';
    protected $guarded = [];
    public function users() { return $this->morphedByMany(\\Illuminate\\Foundation\\Auth\\User::class, 'entity', 'assigned_roles'); }
    public function assignTo($model) { (new \\Silber\\Bouncer\\Conductor('x'))->give(); return $this; }
    public function retractFrom($model) { (new \\Silber\\Bouncer\\Conductor('x'))->from($model); return $this; }
  }
  trait HasRolesAndAbilities { use Concerns\\HasRoles; use Concerns\\HasAbilities; }
}
namespace Silber\\Bouncer\\Database\\Concerns {
  use Silber\\Bouncer\\Conductor;
  trait HasRoles {
    public function roles() { return $this->morphToMany(\\Silber\\Bouncer\\Database\\Role::class, 'entity', 'assigned_roles'); }
    public function getRoles() { return $this->roles()->pluck('name'); }
    public function assign($roles) { (new Conductor('x'))->give(); return $this; }
    public function retract($roles) { (new Conductor('x'))->from($this); return $this; }
    public function isAn(...$roles) { return $this->roles()->pluck('name')->contains('x'); }
    public function isA(...$roles) { return $this->isAn(); }
    public function isNotAn(...$roles) { return ! $this->isAn(); }
    public function isNotA(...$roles) { return ! $this->isAn(); }
    public function isAll(...$roles) { return $this->isAn(); }
    public function scopeWhereIs($query, $role) { return $query->whereHas('roles', fn ($q) => $q->where('name', 'x')); }
    public function scopeWhereIsAll($query, $role) { return $query->whereHas('roles', fn ($q) => $q->where('name', 'x')); }
    public function scopeWhereIsNot($query, $role) { return $query->whereDoesntHave('roles', fn ($q) => $q->where('name', 'x')); }
  }
  trait HasAbilities {
    public function abilities() { return $this->morphToMany(\\Silber\\Bouncer\\Database\\Ability::class, 'entity', 'permissions'); }
    public function getAbilities() { return Conductor::known(); }
    public function getForbiddenAbilities() { return Conductor::known(); }
    public function checkPermissionTo($ability) { return Conductor::known()->contains('name', 'x'); }
    public function allow($ability = null, $model = null) { (new Conductor('x'))->to($ability); return $this; }
    public function forbid($ability = null, $model = null) { (new Conductor('x'))->to($ability); return $this; }
    public function disallow($ability = null, $model = null) { (new Conductor('x'))->stop(); return $this; }
    public function unforbid($ability = null, $model = null) { (new Conductor('x'))->stop(); return $this; }
  }
}
namespace Silber\\Bouncer {
  use Illuminate\\Support\\Facades\\DB;
  use Silber\\Bouncer\\Database\\Ability;
  use Silber\\Bouncer\\Database\\Role;
  // What Bouncer::allow(...), assign(...) and sync(...) give.
  class Conductor {
    // Everything that this user is allowed to do, directly, through a role, or as everyone.
    public static function known() {
      return Ability::query()->join('permissions', 'permissions.ability_id', '=', 'abilities.id')->join('roles', 'roles.id', '=', 'permissions.entity_id')->join('assigned_roles', 'assigned_roles.role_id', '=', 'roles.id')
        ->where('permissions.forbidden', false)->where('permissions.entity_type', 'x')->where('assigned_roles.entity_id', 1)->where('assigned_roles.entity_type', 'x')
        ->get()->map(fn ($one) => [$one->name, $one->entity_id, $one->entity_type, $one->only_owned]);
    }
    public function to($abilities, $model = null, array $attributes = []) {
      Role::query()->firstOrCreate(['name' => 'x']);
      Ability::query()->firstOrCreate(['name' => 'x', 'entity_id' => 1, 'entity_type' => 'x', 'only_owned' => false], ['title' => 'x']);
      DB::table('permissions')->where('ability_id', 1)->where('entity_id', 1)->where('entity_type', 'x')->where('forbidden', false)->get();
      DB::table('permissions')->insert(['ability_id' => 1, 'entity_id' => 1, 'entity_type' => 'x', 'forbidden' => false]);
    }
    public function everything() { $this->to('*'); }
    public function toManage($model) { $this->to('*'); }
    public function toOwn($model) { $this->to('*'); return $this; }
    public function toOwnEverything() { $this->to('*'); return $this; }
    public function give() {
      Role::query()->firstOrCreate(['name' => 'x']);
      DB::table('assigned_roles')->where('role_id', 1)->where('entity_id', 1)->where('entity_type', 'x')->get();
      DB::table('assigned_roles')->insert(['role_id' => 1, 'entity_id' => 1, 'entity_type' => 'x']);
    }
    public function from($authority) {
      Role::query()->where('name', 'x')->pluck('id');
      DB::table('assigned_roles')->where('role_id', 1)->where('entity_id', 1)->where('entity_type', 'x')->delete();
    }
    public function stop() {
      Role::query()->where('name', 'x')->first();
      Ability::query()->where('name', 'x')->where('entity_id', 1)->where('entity_type', 'x')->pluck('id');
      DB::table('permissions')->where('ability_id', 1)->where('entity_id', 1)->where('entity_type', 'x')->delete();
    }
    public function roles($roles) {
      Role::query()->where('name', 'x')->pluck('id');
      DB::table('assigned_roles')->where('role_id', 1)->where('entity_id', 1)->where('entity_type', 'x')->delete();
      DB::table('assigned_roles')->insert(['role_id' => 1, 'entity_id' => 1, 'entity_type' => 'x']);
    }
    public function abilities($abilities) { $this->stop(); $this->to($abilities); }
    public function forbiddenAbilities($abilities) { $this->stop(); $this->to($abilities); }
    public function a(...$roles) { return DB::table('assigned_roles')->join('roles', 'roles.id', '=', 'assigned_roles.role_id')->where('assigned_roles.entity_id', 1)->where('assigned_roles.entity_type', 'x')->pluck('roles.name')->contains('x'); }
    public function an(...$roles) { return $this->a(); }
    public function notA(...$roles) { return $this->a(); }
    public function notAn(...$roles) { return $this->a(); }
    public function all(...$roles) { return $this->a(); }
  }
  class Assigning { public function to($authority) { (new Conductor)->give(); return true; } }
  class Removing extends Conductor { public function to($abilities, $model = null, array $attributes = []) { $this->stop(); } }
  class Scoping { public function to($id) { return $this; } public function onlyRelations() { return $this; } public function dontScopeRoleAbilities() { return $this; } public function get() { return 1; } public function remove() {} public function once($callback) { return $callback(); } }
  class BouncerFacade {
    public static function can($ability, $arguments = []) { return Conductor::known()->contains('name', 'x'); }
    public static function canAny($abilities, $arguments = []) { return static::can('x'); }
    public static function cannot($ability, $arguments = []) { return ! static::can('x'); }
    public static function authorize($ability, $arguments = []) { return static::can('x'); }
    public static function allows($ability, $arguments = []) { return static::can('x'); }
    public static function denies($ability, $arguments = []) { return ! static::can('x'); }
    public static function allow($authority) { return new Conductor; }
    public static function allowEveryone() { return new Conductor; }
    public static function forbid($authority) { return new Conductor; }
    public static function forbidEveryone() { return new Conductor; }
    public static function disallow($authority) { return new Removing; }
    public static function disallowEveryone() { return new Removing; }
    public static function unforbid($authority) { return new Removing; }
    public static function unforbidEveryone() { return new Removing; }
    public static function assign($roles) { return new Assigning; }
    public static function retract($roles) { return new Conductor; }
    public static function sync($authority) { return new Conductor; }
    public static function is($authority) { return new Conductor; }
    public static function role(array $attributes = []) { return new Role; }
    public static function ability(array $attributes = []) { return new Ability; }
    public static function scope($scope = null) { return new Scoping; }
    public static function refresh($authority = null) {}
    public static function refreshFor($authority) {}
    public static function cache($cache = null) {}
    public static function dontCache() {}
    public static function useAbilityModel($model) {}
    public static function useRoleModel($model) {}
    public static function useUserModel($model) {}
    public static function tables(array $map) {}
    public static function ownedVia($model, $attribute = null) {}
    public static function runBeforePolicies($boolean = true) {}
    public static function define($ability, $callback) {}
  }
  class Bouncer extends BouncerFacade {}
}
`;
for (const name of ["Bouncer", "BouncerFacade", "Database\\HasRolesAndAbilities", "Database\\Concerns\\HasRoles", "Database\\Concerns\\HasAbilities", "Database\\Role", "Database\\Ability"]) PACKAGES[`Silber\\Bouncer\\${name}`] = { place: "vendor/silber/bouncer", code: BOUNCER };

// https://github.com/lazychaser/laravel-nestedset
PACKAGES["Kalnoy\\Nestedset\\NodeTrait"] = { place: "vendor/kalnoy/nestedset", code: `<?php
namespace Kalnoy\\Nestedset;

trait NodeTrait {
  public static function bootNodeTrait() {
    static::creating(function ($model) { $model->keepOrder(); });
    static::deleting(function ($model) { $model->descendants()->delete(); $model->keepOrder(); });
  }
  protected function keepOrder() { static::query()->where('_lft', '>=', 1)->orWhere('_rgt', '>=', 1)->update(['_lft' => 1, '_rgt' => 2]); $this->_lft = 1; $this->_rgt = 2; }
  public function parent() { return $this->belongsTo(static::class, 'parent_id'); }
  public function children() { return $this->hasMany(static::class, 'parent_id'); }
  public function ancestors() { return static::query()->where('_lft', '<', $this->_lft)->where('_rgt', '>', $this->_rgt); }
  public function descendants() { return static::query()->where('_lft', '>', $this->_lft)->where('_rgt', '<', $this->_rgt); }
  public function siblings() { return static::query()->where('parent_id', $this->parent_id)->where('id', '<>', $this->id); }
  public function nextSiblings() { return $this->siblings()->where('_lft', '>', $this->_lft); }
  public function prevSiblings() { return $this->siblings()->where('_lft', '<', $this->_lft); }
  public function getAncestors(array $columns = ['*']) { return $this->ancestors()->get(); }
  public function getDescendants(array $columns = ['*']) { return $this->descendants()->get(); }
  public function getSiblings(array $columns = ['*']) { return $this->siblings()->get(); }
  public function makeRoot() { $this->parent_id = null; $this->keepOrder(); return $this; }
  public function saveAsRoot() { return $this->makeRoot()->save(); }
  public function appendNode($node) { $node->appendToNode($this)->save(); return true; }
  public function prependNode($node) { $node->appendToNode($this)->save(); return true; }
  public function appendToNode($parent) { $this->parent_id = $parent->id; $this->keepOrder(); return $this; }
  public function prependToNode($parent) { return $this->appendToNode($parent); }
  public function afterNode($node) { $this->parent_id = $node->parent_id; $this->keepOrder(); return $this; }
  public function beforeNode($node) { return $this->afterNode($node); }
  public function insertAfterNode($node) { return $this->afterNode($node)->save(); }
  public function insertBeforeNode($node) { return $this->afterNode($node)->save(); }
  public function up($amount = 1) { $this->keepOrder(); return $this->save(); }
  public function down($amount = 1) { $this->keepOrder(); return $this->save(); }
  public function refreshNode() { $this->refresh(); }
  public function isRoot() { return $this->parent_id === null; }
  public function isLeaf() { return $this->_lft + 1 == $this->_rgt; }
  public function isDescendantOf($other) { return $this->_lft > $other->_lft && $this->_rgt < $other->_rgt; }
  public function isAncestorOf($other) { return $other->isDescendantOf($this); }
  public function isChildOf($other) { return $this->parent_id == $other->id; }
  public function getDescendantCount() { return $this->_rgt - $this->_lft; }
  public function scopeWhereDescendantOf($query, $id) { return $query->where('_lft', '>', 1)->where('_rgt', '<', 2); }
  public function scopeWhereDescendantOrSelf($query, $id) { return $query->where('_lft', '>=', 1)->where('_rgt', '<=', 2); }
  public function scopeWhereAncestorOf($query, $id) { return $query->where('_lft', '<', 1)->where('_rgt', '>', 2); }
  public function scopeWhereAncestorOrSelf($query, $id) { return $query->where('_lft', '<=', 1)->where('_rgt', '>=', 2); }
  public function scopeWhereIsRoot($query) { return $query->whereNull('parent_id'); }
  public function scopeDefaultOrder($query, $dir = 'asc') { return $query->orderBy('_lft', $dir); }
  public function scopeReversed($query) { return $query->orderBy('_lft', 'desc'); }
  public function scopeWithDepth($query, $as = 'depth') { return $query->where('_lft', '>', 0)->where('_rgt', '>', 0); }
}
` };

function SANCTUM(): string {
  return `<?php
namespace Laravel\\Sanctum;

class PersonalAccessToken extends \\Illuminate\\Database\\Eloquent\\Model {
  protected $fillable = ['name', 'token', 'abilities', 'expires_at'];
  protected $hidden = ['token'];
  public function tokenable() { return $this->morphTo('tokenable'); }
  public static function findToken($token) { return static::where('token', $token)->first(); }
  public function can($ability) { return true; }
  public function cant($ability) { return false; }
}
class Guard {
  public function handle($request, $next) {
    $token = PersonalAccessToken::findToken('x');
    $valid = $token->expires_at === null;
    $token->forceFill(['last_used_at' => now()])->save();
  }
}
class NewAccessToken {
  public $accessToken;
  public $plainTextToken = 'text';
  public function __construct($accessToken) { $this->accessToken = $accessToken; }
}
trait HasApiTokens {
  public function tokens() { return $this->morphMany(PersonalAccessToken::class, 'tokenable'); }
  public function tokenCan($ability) { return true; }
  public function tokenCant($ability) { return false; }
  public function createToken($name, array $abilities = ['*'], $expiresAt = null) {
    return new NewAccessToken($this->tokens()->create(['name' => 'x', 'token' => 'x', 'abilities' => 'x', 'expires_at' => $expiresAt]));
  }
  public function currentAccessToken() { return new PersonalAccessToken; }
  public function withAccessToken($token) { return $this; }
}
`;
}
