// What some packages do that many projects build on, described in PHP of our own and only as far as tables are concerned.
// Code in vendor is not read. A project that builds on one of these is followed through the description instead.

/** The name of a class or trait, with the place that is named for it and its description. */
export const PACKAGES: Record<string, { place: string; code: string }> = {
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
};
