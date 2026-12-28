// What some packages do that many projects build on, described in PHP of our own and only as far as tables are concerned.
// Code in vendor is not read. A project that extends one of these classes is followed through the description instead.

/** The name of a class, with the place that is named for it and its description. */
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
};
