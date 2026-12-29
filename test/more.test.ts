// Ways to write code that were found in four more open source projects: hi.events, Lychee, Coolify and Laravel.io.
// The code here is written anew, as small as possible. The expected answers were worked out from the PHP.
import assert from "node:assert/strict";
import { test } from "node:test";
import { plural } from "../src/project.ts";
import { api, project, show } from "./build.ts";

const C = "app/Http/Controllers/", E = "use Illuminate\\Database\\Eloquent\\Model; ";
const repo = { [`${C}Repo.php`]: "use Illuminate\\Database\\Eloquent\\Builder; abstract class Repo { protected $model; protected $app; public function __construct() { $this->app = app(); $this->model = $this->initModel(); } abstract protected function getModel(): string; protected function initModel(?string $m = null): \\Illuminate\\Database\\Eloquent\\Model { return $this->app->make($m ?: $this->getModel()); } protected function resetModel(): void { $this->model = $this->initModel(); } protected function runQuery(\\Closure $c) { try { return $c(); } finally { $this->resetModel(); } } public function create($a) { return $this->runQuery(function () use ($a) { $m = $this->model->newInstance(collect($a)->toArray()); $m->save(); return $m; }); } }",
  [`${C}PostRepo.php`]: "use Illuminate\\Database\\Eloquent\\Builder; use Illuminate\\Database\\Query\\Builder as Q; class PostRepo extends Repo { protected function getModel(): string { return Post::class; } public function live($ids) { return $this->runQuery(fn () => $this->hand($this->model->whereIn('id', $ids)->where(fn (Builder $query) => $this->is($query, 'status', 'comments'))->get())); } private function hand($r) { return $r; } private function is(Builder $query, string $c, string $t): Builder { $g = $query->qualifyColumn($c); return $query->whereNull($g)->orWhereExists(fn (Q $x) => $x->selectRaw('1')->from($t)->whereColumn(\"$t.post_id\", $g)->whereNull(\"$t.body\")); } }" };
const injected = { ...repo, [`${C}Repo.php`]: repo[`${C}Repo.php`].replace("public function __construct() { $this->app = app();", "public function __construct(\\Illuminate\\Contracts\\Foundation\\Application $application) { $this->app = $application;").replace("protected function resetModel(): void { $this->model = $this->initModel(); }", "protected function resetModel(): void { $model = $this->getModel(); $this->model = new $model; }").replace("protected $model;", "protected Model|\\Illuminate\\Database\\Eloquent\\Builder $model;") };
const scopes = { [`${C}Vis.php`]: "class Vis implements \\Illuminate\\Database\\Eloquent\\Scope { public function apply(\\Illuminate\\Database\\Eloquent\\Builder $b, \\Illuminate\\Database\\Eloquent\\Model $m): void { if ($m instanceof Post) { $b->where($m->qualifyColumn('status'), 1); } else { $b->whereIn('id', Comment::query()->pluck('body')); } } }", [`${C}Seen.php`]: "#[\\Illuminate\\Database\\Eloquent\\Attributes\\ScopedBy(Vis::class)]\nclass Seen extends Post { protected $table = 'posts'; }" };
const owned = (b: string) => ({ [`${C}Owned.php`]: `trait Owned { public function owner() { ${b} return 1; } }`, [`${C}Label.php`]: "class Label extends \\Illuminate\\Database\\Eloquent\\Model { use Owned; protected $table = 'comments'; }", [`${C}Bare.php`]: "class Bare extends \\Illuminate\\Database\\Eloquent\\Model { use Owned; protected $table = 'users'; }" });
const asks = "if ($this->getAttribute('post_id') !== null) { return Post::find($this->post_id); } $x = $this->post_id ?? null;";
const kept = { [`${C}Alb.php`]: "abstract class Alb { protected \\Closure $c; protected function __construct(string $id, \\Closure $cond) { try { $this->c = $cond; } catch (\\Exception $e) { throw $e; } } public static function getInstance(): static { return new static(); } public function photos() { return Post::query()->where($this->c); } }", [`${C}One.php`]: "class One extends Alb { protected function __construct() { parent::__construct(id: 'x', cond: fn (\\Illuminate\\Database\\Eloquent\\Builder $q) => $q->where('title', 1)->whereNotNull('status')); } }" };
const mail = { [`${C}PostMail.php`]: "class PostMail extends \\Illuminate\\Mail\\Mailable { public function __construct(private Post $post) {} public function build() { return $this->view('x', ['n' => $this->post->comments()->count()]); } }" };

const of = (body: string) => ({ "app/Models/Post.php": `${E}class Post extends Model { ${body} }` });
const hook = (body: string) => ({ "app/Models/Base.php": `${E}abstract class Base extends Model { protected static function boot() { parent::boot(); static::creating(function (Model $model) { ${body} }); } }`, "app/Models/Post.php": "class Post extends Base { protected $fillable = ['title', 'status']; }" });
const hooked = of("protected $guarded = []; protected static function booted() { static::deleting(fn ($p) => $p->comments()->delete()); static::updating(function ($p) { $p->views = 1; }); static::created(function ($p) { $p->body = 1; }); } public function comments() { return $this->hasMany(Comment::class); }");

const pivot = { "database/migrations/2024_03_01_000000_p.php": `<?php\nuse Illuminate\\Database\\Schema\\Blueprint; use Illuminate\\Support\\Facades\\Schema;\nreturn new class extends Illuminate\\Database\\Migrations\\Migration { public function up(): void { Schema::table('post_tag', function (Blueprint $t) { $t->boolean('required'); $t->integer('rank'); $t->integer('extra'); }); } };`,
 "app/Models/Post.php": "use Illuminate\\Database\\Eloquent\\Model; class Post extends Model { public function tags() { return $this->belongsToMany(Tag::class)->withPivot('required', 'rank'); } }" };
const P = (b: string) => ({ "app/Models/Post.php": `use Illuminate\\Database\\Eloquent\\Model; use Illuminate\\Database\\Eloquent\\Casts\\Attribute; class Post extends Model { protected $guarded = []; ${b} }` });
const setter = P("public function setTitleAttribute($v) { $this->attributes['title'] = $v; $this->attributes['status'] = strtolower($v); }");
const both = P("protected function title(): Attribute { return Attribute::make(get: fn ($v, array $a) => $a['body'], set: fn ($v) => ['title' => $v, 'status' => strtolower($v)]); }");
const virtual = P("protected function full(): Attribute { return new Attribute(get: fn ($v, $a) => $a['title'], set: function ($v) { return ['title' => $v, 'body' => 1]; }); }");
const plain = P("protected function title(): Attribute { return Attribute::set(fn ($v) => strtolower($v)); }");
const cases: [name: string, body: string, expected: string, files?: Record<string, string>, members?: string][] = [
  ["a repository that makes its model from the name of a class", "return (new PostRepo)->live([1]);", "comments r:body,post_id | posts r:id,status", repo],
  ["a new row in such a repository", "return (new PostRepo)->create(['title' => 1]);", "posts w:title", repo],
  ["one group of rows, by its key", "$g = Post::all()->groupBy('status'); return $g->get(1, collect())->map(fn ($p) => $p->title);", "posts r:status,title"],
  ["an order by a column of the table in between", "return User::find(1)->posts;", "posts r:id | tags r:id,name | users r:id", { "app/Models/User.php": `${E}class User extends Model { public function posts() { return $this->belongsToMany(Post::class, 'tags', 'id', 'name')->withPivot('name')->orderBy('name'); } }` }],
  ["the cases of an enum in a trait", "return Kind::list();", "", { [`${C}Kind.php`]: "enum Kind: string { use L; case A = 'a'; }", [`${C}L.php`]: "trait L { public static function list() { return array_map(fn ($c) => $c->value, self::cases()); } }" }],
  ["new static in a class above", "return A2::make(Post::find(1))->go();", "posts r:id,title", { [`${C}A1.php`]: "abstract class A1 { public static function make($p) { return self::from($p); } public static function from($p) { $x = new static; $x->p = $p; return $x; } }", [`${C}A2.php`]: "class A2 extends A1 { public $p; public function go() { return $this->p->title; } }" }],
  ["what is only kept in the container", "app()->scoped(Box::class, fn () => new Box); $b = app(Box::class); request()->attributes->set('x', $b); return 1;", "", { [`${C}Box.php`]: "class Box { public function go() { return Post::count(); } }" }],
  ["a repository with the application in its constructor", "return $this->r->live([1]);", "comments r:body,post_id | posts r:id,status", injected, "public function __construct(private PostRepo $r) {}"],
  ["a new row there", "return $this->r->create(['title' => 1]);", "posts w:title", injected, "public function __construct(private PostRepo $r) {}"],
  ["a changed row there", "return $this->r->upd(1, ['title' => 1]);", "posts r:id w:title", { ...injected, [`${C}Repo.php`]: injected[`${C}Repo.php`].replace("public function create", "public function upd($id, $a) { return $this->runQuery(function () use ($id, $a) { $model = $this->model->findOrFail($id); $model->update($a); $model->save(); return $model; }); } public function create") }, "public function __construct(private PostRepo $r) {}"],
  ["a resource that says what it stands for in @mixin", "return new R(cache('x'));", "comments r:post_id | posts r:title", { [`${C}R.php`]: "\n/**\n * @mixin Post\n */\nclass R extends \\Illuminate\\Http\\Resources\\Json\\JsonResource { public function toArray($r) { return ['t' => $this->title, 'n' => $this->comments()->count()]; } }" }],
  ["a join that goes on after on()", "return Post::toBase()->leftJoin('comments as c', function (\\Illuminate\\Database\\Query\\JoinClause $j) { $j->on('c.post_id', '=', 'posts.id')->where('c.body', '=', 1); })->get(['posts.title', 'c.body as b']);", "comments r:body,post_id | posts r:id,title"],
  ["the database as DatabaseManager", "return $this->db->table('posts')->where('title', 1)->count() + count($this->db->select('select body from comments'));", "comments r:body | posts r:title", {}, "public function __construct(private \\Illuminate\\Database\\DatabaseManager $db) {}"],
  ["the database as ConnectionInterface", "return $this->db->transaction(fn () => $this->db->table('posts')->update(['title' => 1]));", "posts w:title", {}, "public function __construct(private \\Illuminate\\Database\\ConnectionInterface $db) {}"],
  ["instanceof with a class of another family", "$p = new Post; if ($p instanceof Comment) { $p->comments()->delete(); } elseif (!$p instanceof Post) { Comment::query()->delete(); } else { Comment::query()->count(); }", "comments d"],
  ["a global scope that asks for the class of the model", "return Seen::where('title', 1)->count();", "posts r:status,title", scopes],
  ["withoutGlobalScope", "return Seen::withoutGlobalScope(Vis::class)->where('title', 1)->count();", "posts r:title", scopes],
  ["withoutGlobalScopes after query()", "return Seen::query()->withoutGlobalScopes([Vis::class])->where('title', 1)->count();", "posts r:title", scopes],
  ["withSavepointIfNeeded, and create() without values", "return Post::query()->withSavepointIfNeeded(fn () => Post::create());", "posts"],
  ["a trait that asks for a column that the model has", "return (new Label)->owner();", "comments r:post_id | posts r:id", owned(asks)],
  ["the same trait on a model without that column", "return (new Bare)->owner();", "", owned(asks)],
  ["delete() on a disk", "$d = \\Illuminate\\Support\\Facades\\Storage::disk('a'); $d->delete('x'); return $d->exists('x');", ""],
  ["a condition that a class above keeps", "return One::getInstance()->photos()->get();", "posts r:status,title", kept],
  ["the same with new", "return (new One)->photos()->get();", "posts r:status,title", kept],
  ["where() with a function from a property", "return $this->q(fn ($q) => $q->where('title', 1));", "posts r:title", {}, "private $f; private function q(\\Closure $f) { $this->f = $f; return Post::query()->where($this->f)->get(); }"],
  ["the same with a named argument", "return $this->q(f: fn ($q) => $q->where('title', 1));", "posts r:title", {}, "private $f; private function q(\\Closure $f) { $this->f = $f; return Post::query()->where($this->f)->get(); }"],
  ["where() with a function from a variable", "$f = fn ($q) => $q->where('title', 1); return Post::query()->where($f)->orWhere($f)->get();", "posts r:title"],
  ["a function or a column", "$f = request('a') ? fn ($q) => $q->where('title', 1) : 'status'; return Post::query()->where($f, 2)->get();", "posts r:status,title"],
  ["join() with a function from a variable", "$f = fn ($j) => $j->on('comments.post_id', 'posts.id')->where('comments.body', 1); return Post::query()->join('comments', $f)->get(['title']);", "comments r:body,post_id | posts r:id,title"],
  ["when(), whereHas() and with() with such a function", "$f = fn ($q) => $q->where('title', 1); return Post::query()->when(request('a'), $f)->whereHas('comments', $f)->with(['comments' => $f])->get();", "comments r:post_id | posts r:title | ?"],
  ["where() with a function that a method makes", "return Post::query()->where($this->f())->tap($this->f())->get();", "posts r:title", {}, "private function f() { return fn ($q) => $q->where('title', 1); }"],
  ["a message through an injected Mailer", "$this->m->to('a@b.c')->send(new PostMail(Post::first()));", "comments r:post_id | posts", mail, "public function __construct(private \\Illuminate\\Contracts\\Mail\\Mailer $m) {}"],
  ["delete() on the job itself", "ServerJob::dispatch();", "posts", { [`${C}ServerJob.php`]: "class ServerJob implements \\Illuminate\\Contracts\\Queue\\ShouldQueue { use \\Illuminate\\Queue\\InteractsWithQueue; public function handle() { if ($this->job) { $this->job->delete(); } Post::query()->count(); } }" }],
  ["a join there, on the rows without a model", "return $this->r->flags(1);", "comments r:body,post_id | posts r:id,title", { ...injected, [`${C}PostRepo.php`]: injected[`${C}PostRepo.php`].replace(/\}\s*$/, "public function flags(int $a): \\Illuminate\\Support\\Collection { return $this->runQuery(fn () => $this->model->toBase()->leftJoin('comments as o', function (\\Illuminate\\Database\\Query\\JoinClause $join) use ($a) { $join->on('o.post_id', '=', 'posts.id')->where('o.body', '=', $a); })->get(['posts.title', 'o.body as override'])->map(static fn ($row) => [$row->title])); } }") }, "public function __construct(private PostRepo $r) {}"],
  ["instanceof with a value that can be missing", "return $this->f(Post::first());", "comments d | posts", {}, "private function f(?Post $p) { if ($p instanceof Post) { return 1; } Comment::query()->delete(); return $p instanceof Post ? 1 : 2; }"],
  ["instanceof with a class below it", "return $this->f(Post::first());", "comments | posts r:title", { "app/Models/Story.php": `${E}class Story extends Post { protected $table = 'posts'; }` }, "private function f(Post $p) { if ($p instanceof \\App\\Models\\Story) { return Comment::count(); } return $p->title; }"],
  ["a method whose name is partly known", "$b = new Box; $m = 'set' . ucfirst($request->k); $b->$m(1); return 1;", "comments", { [`${C}Box.php`]: "class Box { public function setA($v) { Comment::count(); } public function setB($v) { $this->b = $v; } public function getC() { return Post::count(); } }" }],
  ["a method whose name is not known", "$b = new Box; $m = $request->k; $b->$m(1); return 1;", "?", { [`${C}Box.php`]: "class Box { public function setA($v) { Comment::count(); } }" }],
  // -- what every way of saving does, found by comparing maps of Coolify with its code
  ["a column that creating() sets, in a class above", "Post::create(['title' => 1]); return 1;", "posts r:status w:status,title", hook("if (! $model->status) { $model->status = 'x'; }")],
  ["the same with new and save()", "$p = new Post; $p->title = 1; $p->save(); return 1;", "posts w:status,title", hook("$model->status = 'x';")],
  ["hooks of updateOrCreate()", "Post::updateOrCreate(['title' => 1], ['status' => 2]); return 1;", "logs w:message | posts r:title w:status,title,views", hook("$model->views = 1; Log::create(['message' => 1]);")],
  ["hooks of save() on a relation", "User::find(1)->posts()->save(new Post(['title' => 1])); return 1;", "logs w:message | posts w:title,user_id,views | users r:id", hook("$model->views = 1; Log::create(['message' => 1]);")],
  ["no hooks when it is saved quietly", "Post::createQuietly(['title' => 1]); return 1;", "posts w:title", hook("$model->status = 1; Log::create([]);")],
  ["hooks of destroy()", "Post::destroy([1]); return 1;", "comments r:post_id d | posts r:id d", hooked],
  ["no hooks when a query deletes", "Post::where('id', 1)->delete(); return 1;", "posts r:id d", hooked],
  ["a column that updating() sets, but not one that created() sets", "$p = Post::find(1); $p->title = 2; $p->save(); return 1;", "posts r:id w:title,views", hooked],
  ["a value that created() sets is not saved", "Post::create(['title' => 1]); return 1;", "posts w:title", hooked],
  ["values in $attributes are saved with a new row", "Post::create(['title' => 1]); return 1;", "posts w:status,title,views", of("protected $fillable = ['title']; protected $attributes = ['status' => 'draft', 'views' => 0];")],
  ["values in $attributes are not saved with a change", "Post::find(1)->update(['title' => 1]); return 1;", "posts r:id w:title", of("protected $attributes = ['status' => 'draft', 'views' => 0];")],
  ["a key that HasUuids makes", "Post::create(['title' => 1]); return 1;", "posts w:id,title", of("use \\Illuminate\\Database\\Eloquent\\Concerns\\HasUuids; protected $fillable = ['title'];")],
  ["other columns that HasUuids fills", "Post::create(['title' => 1]); return 1;", "posts w:status,title", of("use \\Illuminate\\Database\\Eloquent\\Concerns\\HasUuids; protected $fillable = ['title']; public function uniqueIds() { return ['status']; }")],
  ["save() on a relation does not look at $fillable", "$p = new Post; $p->views = 1; User::find(1)->posts()->save($p); return 1;", "posts w:user_id,views | users r:id", of("protected $fillable = ['title'];")],
  // -- the table between two others, found in Snipe-IT
  ["sync() with values", "Post::find(1)->tags()->sync([1 => ['rank' => 1]]); return 1;", "post_tag r:post_id,tag_id w:post_id,rank,tag_id d | posts r:id", pivot],
  ["sync() with values from a loop", "$p = Post::find(1); $f = []; foreach ($p->tags as $t) { $f[$t->id] = ['required' => $t->pivot->required, 'rank' => 2]; } $p->tags()->sync($f); return 1;", "post_tag r:post_id,required,tag_id w:post_id,rank,required,tag_id d | posts r:id | tags r:id", pivot],
  ["attach() with a list of values", "Post::find(1)->tags()->attach([1 => ['rank' => 1], 2]); return 1;", "post_tag w:post_id,rank,tag_id | posts r:id", pivot],
  ["attach() with values", "Post::find(1)->tags()->attach(1, ['rank' => 1]); return 1;", "post_tag w:post_id,rank,tag_id | posts r:id", pivot],
  ["sync() with mapWithKeys()", "Post::find(1)->tags()->sync(collect($request->x)->mapWithKeys(fn ($v, $k) => [$k => ['rank' => $v]])); return 1;", "post_tag r:post_id,tag_id w:post_id,rank,tag_id d | posts r:id", pivot],
  ["syncWithPivotValues()", "Post::find(1)->tags()->syncWithPivotValues([1, 2], ['rank' => 1]); return 1;", "post_tag r:post_id,tag_id w:post_id,rank,tag_id d | posts r:id", pivot],
  ["$tag->pivot in a list", "return Post::find(1)->tags->map(fn ($t) => $t->pivot->rank);", "post_tag r:post_id,rank,tag_id | posts r:id | tags r:id", pivot],
  ["$tag->pivot of one row", "return Post::find(1)->tags()->first()->pivot->rank;", "post_tag r:post_id,rank,tag_id | posts r:id | tags r:id", pivot],
  ["$tag->pivot that is saved", "$t = Post::find(1)->tags()->first(); $t->pivot->rank = 3; $t->pivot->save(); $t->pivot->update(['required' => 1]); return 1;", "post_tag r:post_id,tag_id w:rank,required | posts r:id | tags r:id", pivot],
  ["save() of a new row on both sides", "Post::find(1)->tags()->save(new Tag(['name' => 1]), ['rank' => 1]); return 1;", "post_tag w:post_id,rank,tag_id | posts r:id | tags w:name", pivot],
  ["create() of a new row on both sides", "Post::find(1)->tags()->create(['name' => 1], ['rank' => 1]); return 1;", "post_tag w:post_id,rank,tag_id | posts r:id | tags w:name", pivot],
  // -- values from other lists, rows that are not saved yet, setters and getters
  ["firstOrNew() on a relation", "$c = User::find(1)->comments2()->firstOrNew(['post_id' => 1], ['body' => 2]); $c->save(); return 1;", "comments r:id,post_id,user_id w:body,post_id,user_id | users r:id", { "app/Models/User.php": "use Illuminate\\Database\\Eloquent\\Model; class User extends Model { public function comments2() { return $this->hasMany(Comment::class); } }" }],
  ["make() on a relation", "$c = Post::find(1)->comments()->make(['body' => 1]); $c->save(); return 1;", "comments w:body,post_id | posts r:id"],
  ["make() on a relation of any kind", "$c = Post::find(1)->images()->make(['url' => 1]); $c->save(); return 1;", "images w:imageable_id,imageable_type,url | posts r:id"],
  ["make() on the model", "$c = Comment::make(['body' => 1]); $c->save(); return 1;", "comments w:body"],
  ["findOrNew() on a relation", "$c = Post::find(1)->comments()->findOrNew(3); $c->body = 1; $c->save(); return 1;", "comments r:id,post_id w:body,post_id | posts r:id"],
  ["push() with loaded relations", "$p = Post::with('comments')->find(1); $p->comments[0]->body = 'x'; $p->push(); return 1;", "comments r:post_id | posts r:id | ?"],
  ["a list spread into another, from only()", "Comment::create([...$request->only('body'), 'user_id' => 1]); return 1;", "comments w:body,user_id"],
  ["array_fill_keys()", "Post::create(array_fill_keys(['title', 'status'], 1)); return 1;", "posts w:status,title"],
  ["Arr::only()", "Post::create(Arr::only($request->all(), ['title', 'status'])); return 1;", "posts w:status,title"],
  ["Arr::except()", "Post::create(Arr::except(['title' => 1, 'status' => 2], ['status'])); return 1;", "posts w:title"],
  ["a list spread into another, from validate()", "$d = $request->validate(['body' => 'required']); Comment::create([...$d, 'user_id' => 1]); return 1;", "comments w:body,user_id"],
  ["a list of names spread into another", "foreach ([...['posts', 'tags'], 'logs'] as $x) { DB::table($x)->count(); } return 1;", "logs | posts | tags"],
  ["something unknown spread into a list", "Comment::create([...$request->x, 'user_id' => 1]); return 1;", "comments w:user_id | ?"],
  ["rows spread into a list", "foreach ([...Post::all(), new Post] as $p) { $p->title; } return 1;", "posts r:title"],
  ["makeMany()", "Post::find(1)->comments()->makeMany([['body' => 1]])->each->save(); return 1;", "comments w:body,post_id | posts r:id"],
  ["array_intersect_key() and array_flip()", "Comment::create(array_intersect_key($request->all(), array_flip(['body', 'user_id']))); return 1;", "comments w:body,user_id"],
  ["make() of the model itself", "$c = Tag::make('x'); return 1;", "tags w:name", { "app/Models/Tag.php": "use Illuminate\\Database\\Eloquent\\Model; class Tag extends Model { public static function make($n) { return static::create(['name' => $n]); } }" }],
  ["a setter that also sets another column, with create()", "Post::create(['title' => 1]); return 1;", "posts w:status,title", setter],
  ["the same with save()", "$p = new Post; $p->title = 1; $p->save(); return 1;", "posts w:status,title", setter],
  ["the same with update()", "Post::find(1)->update(['title' => 1]); return 1;", "posts r:id w:status,title", setter],
  ["a query does not run setters", "Post::where('id', 1)->update(['title' => 1]); return 1;", "posts r:id w:title", setter],
  ["the getter of an Attribute that uses another column", "return Post::find(1)->title;", "posts r:body,id,title", both],
  ["the setter of an Attribute that sets two columns", "Post::create(['title' => 1]); return 1;", "posts w:status,title", both],
  ["the same with save()", "$p = Post::find(1); $p->title = 1; $p->save(); return 1;", "posts r:id w:status,title", both],
  ["a name that is no column, but sets some", "$p = Post::find(1); $p->full = 1; $p->save(); return 1;", "posts r:id w:body,title", virtual],
  ["the same with create()", "Post::create(['full' => 1]); return 1;", "posts w:body,title", virtual],
  ["Attribute::set()", "Post::create(['title' => 1]); return 1;", "posts w:title", plain],
  ["setFullAttribute() for a name that is no column", "$p = Post::find(1); $p->full = 1; $p->save(); return 1;", "posts r:id w:title", P("public function setFullAttribute($v) { $this->title = $v; }")],
  ["a part of a JSON column, and a column with its table", "Post::where('id', 1)->update(['body->x' => 1]); Post::find(2)->update(['posts.title' => 1]); return 1;", "posts r:id w:body"],
  ["ofMany() with columns and a condition", "return Post::first()->last;", "comments r:body,id,post_id,user_id | posts", P("public function last() { return $this->hasOne(Comment::class)->ofMany(['body' => 'max', 'id' => 'max'], fn ($q) => $q->where('user_id', 1)); }")],
  ["latestOfMany() by a column", "return Post::first()->last;", "comments r:body,id,post_id | posts", P("public function last() { return $this->hasOne(Comment::class)->latestOfMany('body'); }")],
  ["what an event sends to the browser", "broadcast(new Ev(Post::first())); return 1;", "posts r:title | tags", { "app/Http/Controllers/Ev.php": "class Ev implements \\Illuminate\\Contracts\\Broadcasting\\ShouldBroadcast { public function __construct(public Post $p) {} public function broadcastWith() { return ['t' => $this->p->title, 'n' => Tag::count()]; } }" }],
  ["middleware of a job, and failed()", "J1::dispatch(); return 1;", "posts | tags", { "app/Http/Controllers/J1.php": "class J1 { use \\Illuminate\\Foundation\\Bus\\Dispatchable; public function middleware() { return [new Mw]; } public function handle() { } public function failed($e) { Tag::count(); } }", "app/Http/Controllers/Mw.php": "class Mw { public function handle($j, $next) { Post::count(); $next($j); } }" }],
  ["fresh() with relations", "$p = Post::first(); return $p->fresh(['comments'])->title;", "comments r:post_id | posts r:id,title"],
  ["$post->views++", "$p = Post::lockForUpdate()->find(1); $p->views++; $p->save(); return 1;", "posts r:id,views w:views"],
  ["+=, .= and ??= on a column", "$p = Post::find(1); $p->views += 2; $p->title .= 'x'; $p->status ??= 1; $p->save(); return 1;", "posts r:id,status,title,views w:status,title,views"],
  ["a column of $post->user, saved later", "$p = Post::find(1); $p->user->name = 'x'; $p->user->save(); return 1;", "posts r:id,user_id | users r:id w:name"],
  ["a method that is called again after a column of $post->user was set", "$p = Post::find(1); $this->keep($p); $p->user->name = 'x'; $this->keep($p); return 1; } private function keep($p) { $p->user->save();", "posts r:id,user_id | users r:id w:name"],
  ["a method that is called again after more was loaded", "$p = Post::find(1); $this->look($p); $p->load('user.posts'); $this->look($p); return 1; } private function look($p) { return $p->user->posts->first()->title;", "posts r:id,title,user_id | users r:id"],
  ["two traits with the same method", "return (new Ab)->go();", "posts", { [C + "Ab.php"]: "class Ab { use A1, B1 { A1::go insteadof B1; B1::go as other; } }", [C + "A1.php"]: "trait A1 { public function go() { return $this->other(); } }", [C + "B1.php"]: "trait B1 { public function go() { return Post::count(); } }" }],
  ["pluck() through a relation", "return Post::with('comments')->get()->pluck('comments.*.body');", "comments r:body,post_id | posts"],
  ["data_get()", "return data_get(Post::first(), 'user.name');", "posts r:user_id | users r:id,name"],
  ["mapInto() a resource", "return Post::all()->mapInto(R::class);", "posts r:title", { [C + "R.php"]: "class R extends \\Illuminate\\Http\\Resources\\Json\\JsonResource { public function toArray($r) { return ['t' => $this->title]; } }" }],
  ["count() of a column", "return Post::distinct()->count('status');", "posts r:status"],
  ["the database as app('db')", "return app('db')->table('posts')->count() + resolve('db')->table('tags')->count();", "posts | tags"],
  ["the connection of a model", "return (new Post)->getConnection()->table('tags')->count();", "tags"],
  ["columns that a list is filtered and sorted by", "return Post::all()->where('status', 1)->sortBy('views')->pluck('title');", "posts r:status,title,views"],
  ["a relation by another column than the key", "return Post::first()->w->name;", "posts r:views | users r:email,name", { "app/Models/Post.php": "use Illuminate\\Database\\Eloquent\\Model; class Post extends Model { public function w() { return $this->belongsTo(User::class, 'views', 'email'); } }" }],
  ["loadMorph()", "Image::all()->loadMorph('imageable', [Post::class => ['comments']]); return 1;", "comments r:post_id | images r:imageable_id,imageable_type | posts r:id"],
  ["relations in a variable", "$r = ['user', 'comments' => fn ($q) => $q->where('body', 1)]; return Post::with($r)->get();", "comments r:body,post_id | posts r:user_id | users r:id"],
  ["relations that are handed on", "return $this->rows(['user']); } private function rows($with = []) { return Post::with($with)->get();", "posts r:user_id | users r:id"],
  ["the same without any", "return $this->rows(); } private function rows($with = []) { return Post::with($with)->get();", "posts"],
  ["relations from the request", "return Post::with($request->include)->get();", "posts | ?"],
  ["load() with a variable", "$p = Post::find(1); $r = 'user'; $p->load($r); return 1;", "posts r:id,user_id | users r:id"],
  ["whereHas() with a variable", "$r = 'comments'; return Post::whereHas($r, fn ($q) => $q->where('body', 1))->count();", "comments r:body,post_id | posts"],
  ["has() with something from the request", "return Post::has($request->r)->count();", "posts | ?"],
  ["conditions in a variable", "$w = [['views', '>', 3], ['title', 'x']]; return Post::where($w)->count();", "posts r:title,views"],
  ["conditions that are added one by one", "$w = []; if ($request->a) $w[] = ['views', '>', 3]; $w['title'] = 2; return Post::where($w)->count();", "posts r:title,views"],
  ["a count loads no relations, but the rows after it do", "$q = Post::with('user'); $n = $q->count(); return $n ? 1 : $q->get();", "posts r:user_id | users r:id"],
  ["only a count", "return Post::with('user')->count();", "posts"],
  ["a table that is a query in SQL", "return DB::table(DB::raw('(select user_id, count(*) n from posts group by user_id) t'))->where('n', 1)->get();", "posts r:user_id"],
  ["the same in from() and fromRaw()", "DB::query()->fromRaw('(select title from posts) t')->get(); return DB::query()->from(DB::raw('(select body from comments) t'))->get();", "comments r:body | posts r:title"],
  ["tables in SQL with short names", "return DB::table(DB::raw('posts p, users u'))->whereRaw('p.user_id = u.id')->get();", "posts r:user_id | users r:id"],
  ["a join with a query in SQL", "return DB::table('users')->join(DB::raw('(select user_id, max(views) v from posts group by user_id) p'), 'p.user_id', '=', 'users.id')->select('p.v')->get();", "posts r:user_id,views | users r:id"],
  ["a table with an index", "return Post::query()->from(DB::raw('posts use index (x)'))->where('title', 1)->get();", "posts r:title"],
  ["a table in SQL that is not known", "return DB::table(DB::raw(\"({$request->x}) t\"))->get();", "?"],
  ["a scope whose name is in a variable", "$m = 'published'; return Post::$m()->get();", "posts r:status"],
  ["a method whose name is in a variable, in braces", "$m = 'find'; return Post::{$m}(1)->title;", "posts r:id,title"],
  ["getRelationValue()", "return Post::first()->getRelationValue('user')->name;", "posts r:user_id | users r:id,name"],
  ["a query for DataTables", "return DataTables::of(Post::query())->addColumn('u', fn ($p) => $p->user->name)->make(true);", "posts r:user_id | users r:id,name"],
  ["QueryBuilder of Spatie", "return QueryBuilder::for(Post::class)->allowedFilters(['title'])->get();", "posts | ?"],
  ["with() and a function", "return with(Post::first(), fn ($p) => $p->title);", "posts r:title"],
  ["a method of a collection of the project", "return Post::all()->tops();", "posts r:views", { "app/Models/Post.php": "use Illuminate\\Database\\Eloquent\\Model; class Post extends Model { public function newCollection(array $m = []) { return new Pc($m); } }", "app/Models/Pc.php": "class Pc extends \\Illuminate\\Database\\Eloquent\\Collection { public function tops() { return $this->filter(fn ($p) => $p->views > 1); } }" }],
  ["the same with CollectedBy", "return Post::all()->tops();", "posts r:views", { "app/Models/Post.php": "use Illuminate\\Database\\Eloquent\\Model; #[\\Illuminate\\Database\\Eloquent\\Attributes\\CollectedBy(Pc::class)] class Post extends Model { }", "app/Models/Pc.php": "class Pc extends \\Illuminate\\Database\\Eloquent\\Collection { public function tops() { return $this->filter(fn ($p) => $p->views > 1); } }" }],
  ["a query that is handed to code outside the project", "return Vendor\\Box::of(Post::where('title', 1));", "?"],
];
for (const [name, body, expected, files, members] of cases) test(name, () => assert.equal(show(api(body, files, members)), expected));

const Up = (body: string, members = "") => `<?php\nuse Illuminate\\Database\\Schema\\Blueprint; use Illuminate\\Support\\Facades\\{DB, Schema};\nreturn new class extends Illuminate\\Database\\Migrations\\Migration { ${members} public function up(): void { ${body} } };`;
const columns = (files: Record<string, string>, table: string) => project({ "routes/api.php": "Route::get('/x', fn () => 1);", ...files }).tables.find((t) => t.name === table)?.columns.map((c) => c.name) ?? null;

test("routes on $router, however it was asked for", () => {
  const { apis, problems } = project({ "routes/api.php": `$router = app()->get('router');
    $router->prefix('v1')->group(function (\\Illuminate\\Routing\\Router $r): void { $r->get('/a', fn () => 1); $r->group(['prefix' => 'b'], function ($router) { $router->post('/c', fn () => 1); }); });
    app('router')->get('/d', fn () => 1); $list = collect([]); $list->get('x'); $list->get('/e', fn () => 1);` });
  assert.deepEqual(apis.map((a) => a.id).sort(), ["GET /api/d", "GET /api/v1/a", "POST /api/v1/b/c"]);
  assert.deepEqual(problems.map((p) => p.text), ["Routes are made with something that is not known to be the router, so they are not listed"]);
});

test("constants, lists and helpers in a migration without a name", () => {
  const files = { "database/migrations/2024_02_01_000000_more.php": Up("Schema::create(self::NAME, function (Blueprint $t) { $t->id(); $t->string(self::OLD); $t->string('gone'); }); foreach (self::BOTH as $name) { $this->mark($name); }",
    "private const NAME = 'plans'; private const OLD = 'label'; private const BOTH = ['plans', 'tags']; private function mark(string $table): void { Schema::table($table, function (Blueprint $t) { $t->boolean('marked'); }); }"),
  "database/migrations/2024_02_02_000000_less.php": Up("Schema::table('plans', function (Blueprint $t) { $t->renameColumn(self::OLD, self::NEW); $t->dropColumn([self::GONE]); });", "private const OLD = 'label'; private const NEW = 'title'; private const GONE = 'gone';") };
  assert.deepEqual(columns(files, "plans")?.sort(), ["id", "marked", "title"]);
  assert.deepEqual(columns(files, "tags"), ["id", "name", "marked"]);
});

test("a table that gets another name, and the keys that point to it", () => {
  const files = { "database/migrations/2024_02_01_000000_more.php": Up("Schema::create('plans', function (Blueprint $t) { $t->id(); $t->string('title'); }); Schema::create('parts', function (Blueprint $t) { $t->id(); $t->foreignId('plan_id')->constrained('plans'); }); Schema::table('plans', function (Blueprint $t) { $t->string('note'); $t->rename('offers'); });") };
  const { tables } = project({ "routes/api.php": "Route::get('/x', fn () => 1);", ...files });
  assert.deepEqual(columns(files, "offers"), ["id", "title", "note"]);
  assert.equal(columns(files, "plans"), null);
  assert.equal(tables.find((x) => x.name === "parts")?.columns.find((c) => c.name === "plan_id")?.references?.table, "offers");
});

test("tables in a file of SQL that a migration runs, but only inside the project", () => {
  const files = { "database/plans.sql": "CREATE TABLE plans (id bigint PRIMARY KEY, title varchar(255) NOT NULL);", "database/migrations/2024_02_01_000000_more.php": Up("DB::unprepared(file_get_contents(__DIR__ . '/../plans.sql'));") };
  assert.deepEqual(columns(files, "plans"), ["id", "title"]);
  assert.equal(columns({ ...files, "database/migrations/2024_02_01_000000_more.php": Up("DB::unprepared(file_get_contents('/../../../../../../etc/plans.sql'));") }, "plans"), null);
});

test("PHP that the parser does not know: names after a spread list, and properties of an interface", () => {
  const { apis, problems } = project({ "routes/api.php": "Route::get('/x', [\\App\\Http\\Controllers\\X::class, 'go']);",
    [`${C}Shown.php`]: "interface Shown { const A = 1; /** the title */ public ?string $title { get; } public string|int $id { get; set; } public function go(...$all); }",
    [`${C}X.php`]: "class X implements Shown { public ?string $title = null; public string|int $id = 1; public function go(...$all) { return $this->count(...[1], by: Post::count()); } private function count($a, $by) { return Comment::count(); } }" });
  assert.deepEqual(problems, []);
  assert.equal(show(apis[0]), "comments | posts");
});

test("names of tables, as Laravel makes them from a model", () => {
  const words = "configs:configs address:addresses user_status:user_statuses category:categories quiz:quizzes hero:heroes photo:photos leaf:leaves analysis:analyses criterion:criteria campus:campuses gas:gases media:media staff:staff day:days shelf:shelves person:people order_item:order_items money:money bus:buses";
  for (const [one, many] of words.split(" ").map((w) => w.split(":"))) assert.equal(plural(one), many);
});

test("routes that a macro or a function makes", () => {
  const { apis, problems } = project({ "routes/api.php": `Route::macro('crud', function ($name, $class) { Route::prefix($name)->group(function () use ($class) { Route::get('/', [$class, 'index']); Route::post('/', [$class, 'store']); }); });
    function report(string $class) { Route::get('/report', [$class, 'index']); }
    Route::prefix('v1')->group(function () { Route::crud('posts', \\App\\Http\\Controllers\\X::class); report(\\App\\Http\\Controllers\\X::class); }); Route::livewire('/x', 'counter');`,
    [`${C}X.php`]: "class X { public function index() { return Post::count(); } public function store() { return 1; } }" });
  assert.deepEqual(apis.map((a) => `${a.id} ${show(a)}`), ["GET /api/v1/posts posts", "POST /api/v1/posts ", "GET /api/v1/report posts"]);
  assert.deepEqual(problems.map((p) => p.text), ["Route::livewire() is not known here, so routes that it may make are not listed"]);
});

test("code that is written to keep the reader busy", () => {
  const begin = performance.now(), R = "class R extends \\Illuminate\\Http\\Resources\\Json\\JsonResource { public function toArray($r) { return ['t' => $this->title]; } }";
  const one = (between: string) => show(api("return new R(cache('x'));", { [`${C}R.php`]: `/** @mixin Post */ ${between} ${R}` }));
  assert.equal(one("#[A]#[B(1)] #[C]\n#[D]\n"), "posts r:title");
  one(`${"#[A]".repeat(400)} function f() {} `); // each attribute more used to double the time
  assert.ok(performance.now() - begin < 10_000);
});

const listening = (boot: string, body: string, more: Record<string, string> = {}, members = "") => show(api(body, {
  "app/Providers/EventServiceProvider.php": `use Illuminate\\Support\\Facades\\Event; class EventServiceProvider extends \\Illuminate\\Support\\ServiceProvider { public function boot() { ${boot} } }`,
  "app/Listeners/Note.php": "class Note { public function handle($e) { Log::count(); } public function other($e) { Comment::count(); } }", "app/Events/Saved.php": "class Saved {}", ...more }, members));
const N = "\\App\\Listeners\\Note::class", S = "\\App\\Events\\Saved";
const EVENTS: [title: string, boot: string, body: string, expected: string, members?: string][] = [
  ["every name", "Event::listen('*', function ($name, array $data) { Tag::count(); });", "event('post.saved'); return 1;", "tags"],
  ["names that begin alike", `Event::listen('post.*', ${N});`, "event('post.saved'); return 1;", "logs"],
  ["other names", `Event::listen('user.*', ${N});`, "event('post.saved'); return 1;", ""],
  ["a list of names", "Event::listen(['a', 'post.saved'], fn () => Tag::count());", "event('post.saved'); return 1;", "tags"],
  ["names in a loop", `foreach (['a', 'post.saved'] as $e) { Event::listen($e, ${N}); }`, "event('post.saved'); return 1;", "logs"],
  ["app('events')", `$this->app['events']->listen('post.saved', ${N});`, "app('events')->dispatch('post.saved'); return 1;", "logs"],
  ["a dispatcher that is given", `Event::listen(${S}::class, ${N});`, `$this->events->dispatch(new ${S}); return 1;`, "logs", "public function __construct(private \\Illuminate\\Contracts\\Events\\Dispatcher $events) {}"],
  ["a function that is queued", `Event::listen(${S}::class, queueable(function ($e) { Tag::count(); }));`, `event(new ${S}); return 1;`, "tags"],
  ["what goes with a name", "Event::listen('post.saved', function ($post) { return $post->title; });", "event('post.saved', [Post::find(1)]); return 1;", "posts r:id,title"],
  ["what goes with a name, for a pattern", "Event::listen('post.*', function ($name, $data) { return $data[0]->title; });", "event('post.saved', [Post::find(1)]); return 1;", "posts r:id,title"],
  ["a name that is partly known", `Event::listen('post.saved', ${N});`, "event('post.' . $request->x); return 1;", "logs"],
  ["an event of Eloquent", "Event::listen('eloquent.created: *', function ($name, $data) { Tag::count(); });", "Post::create(['title' => 1]); return 1;", "posts w:title | tags"],
  ["a listener for a name that is not known", `Event::listen(config('x'), ${N});`, "event('post.saved'); return 1;", "?"],
];
for (const [title, boot, body, expected, members] of EVENTS) test(`listeners: ${title}`, () => assert.equal(listening(boot, body, {}, members), expected));
for (const way of ["$this->note(...)", "self::note(...)", "[$this, 'note']", "[self::class, 'note']"]) test(`listeners: a class that subscribes with ${way}`, () => assert.equal(listening("Event::subscribe(\\App\\Listeners\\Sub::class);", "event('post.saved'); return 1;",
  { "app/Listeners/Sub.php": `class Sub { public function subscribe($events) { $events->listen('post.saved', ${way}); } public function note() { Tag::count(); } }` }), "tags"));
test("listeners: names in $listen, and a method of a listener", () => assert.equal(listening("", "event('post.saved'); return 1;", {
  "app/Providers/EventServiceProvider.php": "class EventServiceProvider extends \\Illuminate\\Support\\ServiceProvider { protected $listen = ['post.saved' => ['App\\Listeners\\Note@other']]; }" }), "comments"));

const RULES: [title: string, rules: string, expected: string, members?: string][] = [
  ["in() with a query", "return ['a' => Rule::in(Post::pluck('title'))];", "posts r:title"],
  ["requiredIf() with a function", "return ['a' => [Rule::requiredIf(fn () => Post::exists())]];", "posts"],
  ["when(), with the rules it gives", "return ['a' => Rule::when(Post::exists(), ['exists:tags,name'])];", "posts | tags r:name"],
  ["put together in steps", "$r = ['a' => 'required']; if (Post::exists()) { $r['b'] = 'exists:tags,name'; } return $r;", "posts | tags r:name"],
  ["merged with those of another method", "return array_merge($this->base(), ['a' => 'exists:tags,name']);", "posts r:title | tags r:name", "private function base() { return ['c' => 'unique:posts,title']; }"],
  ["different for each method", "return match ($this->method()) { 'POST' => ['a' => 'unique:posts,title'], default => ['a' => 'exists:tags,name'] };", "posts r:title | tags r:name"],
  ["two returns", "if ($this->isMethod('POST')) { return ['a' => 'unique:posts,title']; } return ['a' => 'exists:tags,name'];", "posts r:title | tags r:name"],
  ["exists() with more conditions", "return ['a' => Rule::exists('posts', 'title')->where('status', 1)->where(fn ($q) => $q->whereNull('views'))->withoutTrashed()];", "posts r:deleted_at,status,title,views"],
  ["messages() with a query", "return ['a' => 'required'];", "tags r:name", "public function messages() { return ['a' => Tag::first()->name]; }"],
  ["the model in the address", "return ['title' => Rule::unique('posts')->ignore($this->post->id)];", "posts r:id,title,user_id | users r:id,name", "public function authorize() { return $this->route('post')->user->name === 'x'; }"],
  ["rules of a package", "return ['a' => \\Korridor\\LaravelModelValidationRules\\Rules\\UniqueEloquent::make(Tag::class, 'name', fn ($q) => $q->where('id', '>', 1))->ignore(1)];", "tags r:id,name"],
  ["that cannot be known", "return config('rules');", "?"],
];
for (const [title, rules, expected, members = ""] of RULES) test(`rules: ${title}`, () => {
  const bound = rules.includes("->post"); // a model in the address is read by its id
  const { apis: [one] } = project({ "routes/api.php": `Route::put('/x${bound ? "/{post}" : ""}', [\\App\\Http\\Controllers\\X::class, 'x']);`, [`${C}X.php`]: `class X { public function x(\\App\\Http\\Requests\\R $request${bound ? ", Post $post" : ""}) { return 1; } }`,
    "app/Http/Requests/R.php": `use Illuminate\\Validation\\Rule; use Korridor\\LaravelModelValidationRules\\Rules\\UniqueEloquent; class R extends \\Illuminate\\Foundation\\Http\\FormRequest { public function rules(): array { ${rules} } ${members} }`,
    "database/migrations/2024_02_01_000000_d.php": Up("Schema::table('posts', function (Blueprint $t) { $t->softDeletes(); });") });
  assert.equal(show(one), expected);
});

test("the same code behind two addresses gets the model of each", () => {
  const { apis } = project({ "routes/api.php": "Route::put('/p/{item}', [\\App\\Http\\Controllers\\X::class, 'x']); Route::put('/t/{item}', [\\App\\Http\\Controllers\\X::class, 'y']);",
    [`${C}X.php`]: "class X { public function x(Post $item) { return (new \\App\\Gone)->go(); } public function y(Tag $item) { return (new \\App\\Gone)->go(); } }",
    "app/Gone.php": "class Gone { public function go() { return $this->in(); } private function in() { return request()->route('item')->delete(); } }" });
  assert.deepEqual(apis.map(show), ["posts r:id d", "tags r:id d"]);
});

const OWN: [title: string, relation: string, asked: string][] = [
  ["the table between", "$this->belongsToMany(Tag::class, 'post_tag', 'post_id', 'tag_id')->wherePivot('created_at', 1)", "post_tag r:created_at,post_id,tag_id | posts | tags r:id"],
  ["the order of the table between", "$this->belongsToMany(Tag::class, 'post_tag', 'post_id', 'tag_id')->orderByPivot('created_at')", "post_tag r:created_at,post_id,tag_id | posts | tags r:id"],
  ["another table that is loaded", "$this->hasMany(Comment::class, 'post_id')->with('user')", "comments r:post_id,user_id | posts | users r:id"],
  ["another table that is joined", "$this->hasMany(Comment::class, 'post_id')->join('users', 'users.id', '=', 'comments.user_id')->orderBy('users.name')", "comments r:post_id,user_id | posts | users r:id,name"],
  ["another table inside whereExists()", "$this->hasMany(Comment::class, 'post_id')->whereExists(fn ($q) => $q->from('tags')->where('tags.name', 1))", "comments r:post_id | posts | tags r:name"],
];
for (const [title, relation, asked] of OWN) test(`a relation asks for more by itself: ${title}`, () => {
  const thing = { "app/Models/Thing.php": `class Thing extends \\Illuminate\\Database\\Eloquent\\Model { protected $table = 'posts'; public function own() { return ${relation}; } }`,
    "database/migrations/2024_01_02_000000_pivot.php": "return new class extends Migration { public function up() { Schema::table('post_tag', fn ($table) => $table->timestamps()); } };" };
  for (const body of ["Thing::first()->own", "Thing::with('own')->get()", "Thing::first()->own()->get()"]) assert.equal(show(api(`return \\App\\Models\\${body};`, thing)), asked, body);
});
