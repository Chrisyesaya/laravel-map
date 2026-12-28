// Ways to write code that were found in five open source projects: Koel, Monica, BookStack, Crater and Firefly III.
// The code here is written anew, as small as possible. The expected answers were worked out from the PHP.
import assert from "node:assert/strict";
import { test } from "node:test";
import { api, flat, project, show } from "./build.ts";

const C = "app/Http/Controllers/", E = "use Illuminate\\Database\\Eloquent\\Model; ";
const cases: [name: string, body: string, expected: string, files?: Record<string, string>, members?: string][] = [
  ["parent::query() in a query() of the model", "return Post::query()->where('status', 1)->count();", "posts r:status,title",
    { "app/Models/Post.php": `${E}class Post extends Model { public static function query() { return parent::query()->where('title', 'x'); } }` }],
  ["parent::save() in a save() of the model", "$p = Post::find(1); $p->title = 'x'; $p->save(); return 1;", "logs w:message | posts r:id w:title",
    { "app/Models/Post.php": `${E}class Post extends Model { protected $guarded = []; public function save(array $options = []) { Log::create(['message' => 'x']); return parent::save($options); } }` }],
  ["parent::delete() in a delete() of the model", "Post::find(1)->delete(); return 1;", "comments r:post_id d | posts r:id d",
    { "app/Models/Post.php": `${E}class Post extends Model { public function comments() { return $this->hasMany(Comment::class); } public function delete() { $this->comments()->delete(); return parent::delete(); } }` }],
  ["parent::toArray() in a toArray() of the model", "return Post::find(1)->toArray();", "posts r:id",
    { "app/Models/Post.php": `${E}class Post extends Model { public function toArray() { return parent::toArray() + ['a' => 1]; } }` }],
  ["parent::toArray() in a resource", "return new R(Post::find(1));", "posts r:id", { [`${C}R.php`]: "class R extends \\Illuminate\\Http\\Resources\\Json\\JsonResource { public function toArray($r) { return parent::toArray($r); } }" }],
  ["parent::get() in a builder of the project", "return Post::query()->live();", "posts r:status",
    { "app/Models/Post.php": `${E}class Post extends Model { public function newEloquentBuilder($q) { return new PostBuilder($q); } }`, "app/Models/PostBuilder.php": "class PostBuilder extends \\Illuminate\\Database\\Eloquent\\Builder { public function live() { return parent::where('status', 1)->get(); } }" }],
  ["a value that is partly unknown, with a type", "return $this->who()->posts()->count();", "posts r:user_id | users", {}, "private function who(): User { return cache('x') ?: User::first(); }"],
  ["a query whose type is a builder of the project", "return $this->live(Post::query())->count();", "posts r:status",
    { "app/Models/Post.php": `${E}class Post extends Model { public function newEloquentBuilder($q) { return new PostBuilder($q); } }`, "app/Models/PostBuilder.php": "class PostBuilder extends \\Illuminate\\Database\\Eloquent\\Builder { public function live(): self { return $this->where('status', 1); } }" },
    "private function live(\\App\\Models\\PostBuilder $q) { return $q->live()->whereNull('status'); }"],
  ["a function that only names the builder it returns", "return $this->some()->whereNull('status')->firstWhere('title', 1);", "posts r:status,title | ?",
    { "app/Models/Post.php": `${E}class Post extends Model { public function newEloquentBuilder($q) { return new PostBuilder($q); } }`, "app/Models/PostBuilder.php": "class PostBuilder extends \\Illuminate\\Database\\Eloquent\\Builder { }" },
    "private function some(): \\App\\Models\\PostBuilder { return $this->other($this->thing); }"],
  ["an interface with two classes in the project", "return $this->stats->total();", "comments | posts",
    { [`${C}Stats.php`]: "interface Stats { public function total(); }", [`${C}A.php`]: "class A implements Stats { public function total() { return Post::count(); } }", [`${C}B.php`]: "class B implements Stats { public function total() { return Comment::count(); } }" },
    "public function __construct(private Stats $stats) {}"],
  ["a relation through an interface of models", "return $this->go(cache('x'));", "comments r:post_id w:body,post_id d", { "app/Models/Talked.php": "interface Talked { public function comments(); }",
    "app/Models/Post.php": `${E}class Post extends Model implements Talked { public function comments() { return $this->hasMany(Comment::class); } }`, "app/Models/Extra.php": `${E}class Extra extends Model implements Talked { public function comments() { return $this->hasMany(Comment::class, 'post_id'); } }` },
    "private function go(\\App\\Models\\Talked $t) { $t->comments()->delete(); return $t->comments()->create(['body' => 1]); }"],
  ["an interface with a class that is not complete", "return $this->stats->total();", "posts | ?",
    { [`${C}Stats.php`]: "interface Stats { public function total(); }", [`${C}A.php`]: "class A implements Stats { public function total() { return Post::count(); } }", [`${C}B.php`]: "class B extends \\Vendor\\Base implements Stats { }" },
    "public function __construct(private Stats $stats) {}"],
  ["reflection that only looks", "$r = new \\ReflectionClass($this->box()); return $r->getShortName();", "", { [`${C}Box.php`]: "class Box { public function go() { return Post::count(); } }" }, "private function box() { return new Box; }"],
  ["reflection that makes an object", "$r = new \\ReflectionClass(new Box); return $r->newInstance();", "?", { [`${C}Box.php`]: "class Box { public function go() { return Post::count(); } }" }],
  ["a column that is in no migration", "return Post::find(1)->nothing;", "posts r:id"],
  ["a name that a trait of a package may add", "return Post::find(1)->roles;", "posts r:id | ?", { "app/Models/Post.php": `${E}class Post extends Model { use \\Vendor\\HasRoles; }` }],
  ["the notifications of a user", "return User::find(1)->notifications;", "notifications r:created_at,notifiable_id,notifiable_type | users r:id", { "app/Models/User.php": `${E}class User extends Model { use \\Illuminate\\Notifications\\Notifiable; }` }],
  ["a column of the table between two others", "return Post::find(1)->tags()->pluck('tag_id');", "post_tag r:post_id,tag_id | posts r:id | tags r:id"],
  ["instanceof with a class that is worked out", "$k = Post::class; return $request->x instanceof ($this->kind($k)) ? Comment::count() : 0;", "comments", {}, "private function kind($k) { return $k; }"],
  ["clone of an expression", "$q = clone ($request->q ?? Post::where('title', 1)); return $q->count();", "posts r:title | ?"],
  ["clone with other values", "$b = clone($this->box(), ['n' => Comment::count()]); return $b->go();", "comments | posts", { [`${C}Box.php`]: "class Box { public $n; public function go() { return Post::count(); } }" }, "private function box() { return new Box; }"],
  // -- second round
  ["a caught error of a package", "try { Post::count(); } catch (\\Vendor\\Failed $e) { return $e->getStatus(); } return 1;", "posts", { [`${C}Other.php`]: "class Other { public function getStatus() { return Comment::count(); } }" }],
  ["the answer and the text of a resource", "$r = new R(Post::find(1)); $r->resolve(); return $r->response()->setStatusCode(201);", "posts r:id,title", { [`${C}R.php`]: "class R extends \\Illuminate\\Http\\Resources\\Json\\JsonResource { public function toArray($r) { return ['t' => $this->title]; } }" }],
  ["whenHas() in a resource", "return new R(Post::find(1));", "comments | posts r:id,title", { [`${C}R.php`]: "class R extends \\Illuminate\\Http\\Resources\\Json\\JsonResource { public function toArray($r) { return ['t' => $this->whenHas('title', fn () => Comment::count())]; } }" }],
  ["scopes() by name", "return Post::query()->scopes('published')->scopes(['live', 'by' => [1]])->count();", "posts r:status,user_id,views",
    { "app/Models/Post.php": `${E}class Post extends Model { public function scopePublished($q) { $q->where('status', 1); } public function scopeLive($q) { $q->where('views', 1); } public function scopeBy($q, $u) { $q->where('user_id', $u); } }` }],
  ["scopes() by a name that is not known", "return Post::query()->scopes($request->s)->count();", "posts | ?"],
  ["whereBelongsTo with a property of a builder", "return Post::query()->mine()->count();", "posts r:user_id",
    { "app/Models/Post.php": `${E}class Post extends Model { public function user() { return $this->belongsTo(User::class); } public function newEloquentBuilder($q) { return new PostBuilder($q); } }`, "app/Models/PostBuilder.php": "class PostBuilder extends \\Illuminate\\Database\\Eloquent\\Builder { protected ?User $user = null; public function mine(): self { return $this->whereBelongsTo($this->user); } }" }],
  ["a join with a name made from the model", "return Post::query()->rated()->count();", "comments r:body,post_id | posts r:id",
    { "app/Models/Post.php": `${E}class Post extends Model { public function newEloquentBuilder($q) { return new PostBuilder($q); } }`, "app/Models/PostBuilder.php": "class PostBuilder extends \\Illuminate\\Database\\Eloquent\\Builder { public function rated(): self { $a = $this->model->getMorphClass() . '_c'; return $this->join(\"comments as $a\", fn ($j) => $j->on(\"$a.post_id\", $this->model->getQualifiedKeyName())->where(\"$a.body\", 1)); } }" }],
  ["a column that a method names", "return Post::orderBy($this->by())->where($this->by(), 1)->count();", "posts r:title", {}, "private function by() { return 'title'; }"],
  ["wherePivot and its relatives", "return Post::find(1)->tags()->wherePivot('tag_id', 1)->orderByPivot('post_id')->count();", "post_tag r:post_id,tag_id | posts r:id | tags r:id"],
  ["whereHasMorph with types", "return Image::whereHasMorph('imageable', [Post::class], fn ($q) => $q->where('title', 1))->count();", "images r:imageable_id,imageable_type | posts r:id,title"],
  ["whereHasMorph with every type", "return Image::whereHasMorph('imageable', '*')->count();", "images r:imageable_id,imageable_type | ?"],
  ["getCountForPagination", "return Post::where('title', 1)->toBase()->getCountForPagination();", "posts r:title"],
  ["a property that the class of the model declares", "$p = Post::find(1); return $p->quiet;", "posts r:id", { "app/Models/Post.php": `${E}class Post extends Model { public bool $quiet = false; }` }],
  ["a name that the project gives to a result", "return Post::selectRaw('count(*) as total')->first()->total + Post::find(1)->total;", "posts r:id", { "app/Models/Post.php": `${E}class Post extends Model { use \\Vendor\\HasRoles; }` }],
  ["a parameter that is a collection", "return $this->go(cache('x'));", "", {}, "private function go(\\Illuminate\\Support\\Collection $list) { return $list->map(fn ($x) => 1)->all(); }"],
  ["rows of a parameter that is a collection", "return $this->go(cache('x'));", "?", {}, "private function go(\\Illuminate\\Support\\Collection $list) { foreach ($list as $x) { $x->delete(); } }"],
  ["load() on a parameter that is a collection", "return $this->go(cache('x'));", "?", {}, "private function go(\\Illuminate\\Database\\Eloquent\\Collection $list) { return $list->load('user'); }"],
  ["a facade with a name from a list of singletons", "Stats::total(); return 1;", "posts", { [`${C}Stats.php`]: "class Stats extends \\Illuminate\\Support\\Facades\\Facade { protected static function getFacadeAccessor() { return 'stats'; } }", [`${C}Real.php`]: "class Real { public function total() { return Post::count(); } }",
    "app/Providers/P.php": "class P { public array $singletons = ['stats' => \\App\\Http\\Controllers\\Real::class]; }" }],
  ["a disk by its type", "$this->disk()->delete('x'); return 1;", "", {}, "private function disk(): \\Illuminate\\Contracts\\Filesystem\\Filesystem { return app('x')->disk('y'); }"],
  ["objects that are only stored in the cache", "\\Illuminate\\Support\\Facades\\Cache::forever('x', new Box); return 1;", "", { [`${C}Box.php`]: "class Box { public function go() { return Post::count(); } }" }],
  ["a method that only another model has", "$m = $request->a ? Post::find(1) : Tag::find(1); return $m->label();", "logs | posts r:id | tags r:id", { "app/Models/Tag.php": `${E}class Tag extends Model { public function label() { return Log::count(); } }` }],
  ["a method that only a class below the model has", "return Tag::find(1)->label();", "tags r:id | ?", { "app/Models/Tag.php": `${E}class Tag extends Model { }`, "app/Models/Label.php": "class Label extends Tag { public function label() { return Log::count(); } }" }],
  ["the rows of a page of results", "$p = Post::paginate(); return collect($p->items())->map(fn ($x) => $x->title);", "posts r:title"],
  ["a scope that the builder adds when it is made", "$p = Post::query()->find(1); return $p->body2;", "extras r:body2,post_id | posts r:id",
    { "database/migrations/2025_01_01_000000_x.php": "return new class extends \\Illuminate\\Database\\Migrations\\Migration { public function up(): void { \\Illuminate\\Support\\Facades\\Schema::create('extras', function ($t) { $t->id(); $t->foreignId('post_id'); $t->text('body2'); }); } };",
      "app/Models/Post.php": `${E}class Post extends Model { protected static string $builder = PostBuilder::class; }`, "app/Models/Extra.php": "class Extra implements \\Illuminate\\Database\\Eloquent\\Scope { public function apply($b, $m) { $b->leftJoin('extras', 'extras.post_id', '=', 'posts.id'); } }",
      "app/Models/PostBuilder.php": "class PostBuilder extends \\Illuminate\\Database\\Eloquent\\Builder { public function __construct($q) { parent::__construct($q); $this->withGlobalScope('x', new Extra); } }" }],
  ["a transformer of League Fractal", "return new \\League\\Fractal\\Resource\\Collection(Post::get(), app(T::class), 'posts');", "comments r:body,post_id | posts r:title,views",
    { [`${C}T.php`]: "class T { public function transform(Post $p) { return ['t' => $p->title, 'c' => $p->comments()->pluck('body')]; } public function includeViews(Post $p) { return $p->views; } }" }],
  ["an object that reads rows, handed to a package", "return new \\Vendor\\Table(new T);", "?", { [`${C}T.php`]: "class T { public function row(Post $p) { return $p->title; } }" }],
  ["a facade of the project with a method dispatch()", "Sender::dispatch(new Work); return 1;", "posts", { [`${C}Sender.php`]: "class Sender extends \\Illuminate\\Support\\Facades\\Facade { protected static function getFacadeAccessor() { return Real::class; } }",
    [`${C}Real.php`]: "class Real { public function dispatch(object $job) { return dispatch($job); } }", [`${C}Work.php`]: "class Work { public function handle() { Post::count(); } }" }],
  ["a facade with a dispatch() that leads to something unknown", "Sender::dispatch(new Work); return 1;", "posts | ?", { [`${C}Sender.php`]: "class Sender extends \\Illuminate\\Support\\Facades\\Facade { protected static function getFacadeAccessor() { return 'sender'; } }", [`${C}Work.php`]: "class Work { public function handle() { Post::count(); } }" }],
  ["a doubt in a constructor", "return (new Box)->go();", "posts | ?", { [`${C}Box.php`]: "class Box { private $x; public function __construct() { $this->x = app('x')->firstOrFail(); } public function go() { return Post::count(); } }" }],
  ["a method of a package on a model", "return Post::find(1)->syncTags('x');", "posts r:id | ?", { "app/Models/Post.php": `${E}class Post extends Model { use \\Spatie\\Tags\\HasTags; }` }],
  ["methods of Laravel on a model with a package", "$p = Post::find(1); $p->setHidden([]); $p->isDirty('title'); $p->getKey(); $p->makeHidden('x'); return $p->getTable();", "posts r:id,title", { "app/Models/Post.php": `${E}class Post extends Model { use \\Spatie\\MediaLibrary\\InteractsWithMedia; }` }],
  ["a scope that ends the query", "return Post::query()->some($request->n)->pluck('title');", "posts r:title",
    { "app/Models/Post.php": `${E}class Post extends Model { public function scopeSome($q, $n) { if ($n === 'all') { return $q->get(); } return $q->paginate($n); } }` }],
  ["a scope that returns nothing", "return Post::query()->live()->count();", "posts r:status", { "app/Models/Post.php": `${E}class Post extends Model { public function scopeLive($q) { $q->where('status', 1); } }` }],
  ["a resource that names its row in the constructor", "return R::collection(Post::all());", "posts r:title",
    { [`${C}R.php`]: "class R extends \\Illuminate\\Http\\Resources\\Json\\JsonResource { public function __construct(private readonly Post $post) { parent::__construct($post); } public function toArray($r) { return ['t' => $this->post->title]; } }" }],
  ["the user by the contract of Laravel", "return $this->who->posts()->count();", "posts r:user_id", {}, "public function __construct(private \\Illuminate\\Contracts\\Auth\\Authenticatable $who) {}"],
  ["an address that is confirmed", "$u = User::find(1); if (! $u->hasVerifiedEmail()) { $u->markEmailAsVerified(); } return 1;", "users r:email_verified_at,id w:email_verified_at", { "database/migrations/2025_01_01_000001_v.php": "return new class extends \\Illuminate\\Database\\Migrations\\Migration { public function up(): void { \\Illuminate\\Support\\Facades\\Schema::table('users', function ($t) { $t->timestamp('email_verified_at'); }); } };" }],
  ["a scope that joins a table, when a relation is loaded", "return Comment::find(1)->post->title;", "comments r:id,post_id | extras r:live,post_id | posts r:id,title",
    { "database/migrations/2025_01_01_000000_x.php": "return new class extends \\Illuminate\\Database\\Migrations\\Migration { public function up(): void { \\Illuminate\\Support\\Facades\\Schema::create('extras', function ($t) { $t->id(); $t->foreignId('post_id'); $t->boolean('live'); }); } };",
      "app/Models/Post.php": `${E}class Post extends Model { protected static function booted() { static::addGlobalScope('x', fn ($q) => $q->join('extras', 'extras.post_id', '=', 'posts.id')->where('extras.live', 1)); } }` }],
  ["methods that write into their own object, called again", "$b = new Box; $b->by('title'); $b->by('views'); $b->by('title'); $first = $b->rows(); $c = new Box; $c->by('views'); $c->by('body'); return [$first, $c->rows()];", "posts r:body,title",
    { [`${C}Box.php`]: "class Box { private $by = 'id'; public function by($c) { $this->by = $c; return $this; } public function rows() { return Post::where($this->by, 1)->count(); } }" }],
  ["a method that returns its own object, called again", "$b = new Box; $b->by('title'); $c = new Box; $c->by('title')->by('views'); return $c->rows();", "posts r:views",
    { [`${C}Box.php`]: "class Box { private $by = 'id'; public function by($c) { $this->by = $c; return $this; } public function rows() { return Post::where($this->by, 1)->count(); } }" }],
  ["a column without its table, of a table that is joined", "return DB::table('posts')->join('users', 'users.id', '=', 'posts.user_id')->where('email', 1)->count();", "posts r:user_id | users r:email,id"],
  ["a column that only another table has", "return Tag::find(1)->title;", "tags r:id | ?"],
  ["a method that returns a collection of rows", "return $this->some()->sortBy('title')->values();", "posts r:status,title", { "app/Providers/P.php": "class P { public function boot() { \\Illuminate\\Database\\Eloquent\\Builder::macro('rows', function () { return $this->getModel()->newCollection($this->where('status', 1)->get()->all()); }); } }" },
    "private function some(): \\Illuminate\\Support\\Collection { return Post::query()->rows(); }"],
];
for (const [name, body, expected, files, members] of cases) test(name, () => assert.equal(show(api(body, files, members)), expected));

// The same for five more projects: Akaunting, Invoice Ninja, Pixelfed, Snipe-IT and Solidtime.
const JOB = "class Job { protected $model; public function __construct(...$given) { $this->first(...$given); } public function first(...$given): void { if ($given[0] instanceof \\Illuminate\\Database\\Eloquent\\Model) { $this->model = $given[0]; } } }";
const RES = "class R extends \\Illuminate\\Http\\Resources\\Json\\JsonResource { public function toArray($r) { return ['t' => $this->title]; } }";
const more: typeof cases = [
  ["a list that is spread into parameters", "(new Remove(Post::find(1)))->handle(); return 1;", "posts r:id d", { [`${C}Job.php`]: JOB, [`${C}Remove.php`]: "class Remove extends Job { public function handle() { $this->model->delete(); } }" }],
  ["a list with names that is spread", "return $this->go(...['b' => 1, 'a' => Post::find(1)]);", "posts r:id,title", {}, "private function go($a, $b) { return $a->title; }"],
  ["a list that is not known and is spread", "return $this->go(...cache('x'));", "?", {}, "private function go($a) { return $a->firstOrFail(); }"],
  ["a list that is spread into a new object", "$given = [Post::find(1)]; return (new Box(...$given))->go();", "posts r:id,title", { [`${C}Box.php`]: "class Box { public function __construct(private $post) {} public function go() { return $this->post->title; } }" }],
  ["logging in", "if (! auth()->attempt($request->only('email', 'password'))) { return 0; } Auth::guard('web')->attempt(['name' => 1, 'password' => 2]); return 1;", "users r:email,name", {}],
  ["logging in by a number", "Auth::loginUsingId(1); return 1;", "users r:id"],
  ["a link for a new password", "return $this->broker()->sendResetLink($request->only('email'));", "password_reset_tokens r:created_at,email w:created_at,email,token | users r:email", {}, "private function broker() { return \\Illuminate\\Support\\Facades\\Password::broker(); }"],
  ["a token of Sanctum", "return User::find(1)->createToken('x')->plainTextToken;", "personal_access_tokens w:abilities,name,token,tokenable_id,tokenable_type | users r:id", { "database/migrations/2025_01_01_000001_t.php": "return new class extends \\Illuminate\\Database\\Migrations\\Migration { public function up(): void { \\Illuminate\\Support\\Facades\\Schema::create('personal_access_tokens', function ($t) { $t->id(); $t->morphs('tokenable'); $t->string('name'); $t->string('token'); $t->text('abilities'); }); } };" }],
  ["a token of Sanctum or Passport", "return User::find(1)->createToken('x')->plainTextToken;", "users r:id", { "database/migrations/2025_01_01_000001_t.php": "return new class extends \\Illuminate\\Database\\Migrations\\Migration { public function up(): void { \\Illuminate\\Support\\Facades\\Schema::create('personal_access_tokens', function ($t) { $t->id(); $t->morphs('tokenable'); $t->string('name'); $t->string('token'); $t->text('abilities'); }); } };", "database/migrations/2025_01_01_000002_t.php": "return new class extends \\Illuminate\\Database\\Migrations\\Migration { public function up(): void { \\Illuminate\\Support\\Facades\\Schema::create('oauth_access_tokens', function ($t) { $t->id();  }); } };" }],
  ["a new password", "return Password::reset($request->all(), function ($user) { $user->name = 'x'; $user->save(); });", "password_reset_tokens r:created_at,email,token d | users r:email,id w:name"],
  ["a collection of resources that names them", "return new Many(Post::where('status', 1)->paginate());", "posts r:status,title", { [`${C}R.php`]: RES, [`${C}Many.php`]: "class Many extends \\Illuminate\\Http\\Resources\\Json\\ResourceCollection { public $collects = R::class; }" }],
  ["a collection of resources by its name", "return new RCollection(Post::all());", "posts r:title", { [`${C}R.php`]: RES, [`${C}RCollection.php`]: "class RCollection extends \\Illuminate\\Http\\Resources\\Json\\ResourceCollection { public function toArray($r) { return ['data' => $this->collection]; } }" }],
  ["one row of a list, by its key", "$all = Post::all()->keyBy('id'); return $all->get(5)->title . $all->pull(6)->body . $all->random()->views;", "posts r:body,id,title,views"],
  ["a column with the name of its table", "return Post::live()->count();", "posts r:status,views", { "app/Models/Post.php": `${E}class Post extends Model { public function scopeLive($q) { return $q->where($this->qualifyColumn('status'), 1)->orderBy($q->qualifyColumn('views')); } }` }],
  ["an answer that is written while it is sent", "return new \\Symfony\\Component\\HttpFoundation\\StreamedResponse(function () { Post::orderBy('id')->chunk(5, function ($rows) { foreach ($rows as $row) { echo $row->title; } }); }, 200, []);", "posts r:id,title"],
  ["a download that is written while it is sent", "return response()->streamDownload(function () { echo Post::count(); }, 'x.csv');", "posts"],
  ["a function for a class of a package", "return new \\Vendor\\Later(function () { return Post::count(); });", "?"],
  ["a function for a class of a package, that calls a method with a table", "return new \\Vendor\\Later(function () { return $this->count(); });", "?", {}, "private function count() { return Post::count(); }"],
  ["a list with thousands of texts", `return Post::whereIn('status', [${Array.from({ length: 30000 }, (_, i) => `'a${i}'`).join()}])->count();`, "posts r:status"],
  ["a static property that a loop of calls sets", "Box::go(3); return Box::rows();", "posts r:title", { [`${C}Box.php`]: "class Box { private static $by = 'views'; private static $last = null; public static function go($n) { self::$last = $n > 1; self::$by = 'title'; if ($n) { return self::go($n - 1); } } public static function rows() { return Post::where(self::$by, 1)->count(); } }" }],
  ["a static property that is set again by a call that is remembered", "Box::by('title'); Box::by('body'); Box::by('title'); return Box::rows();", "posts r:title", { [`${C}Box.php`]: "class Box { private static $by = 'views'; public static function by($c) { self::$by = $c; } public static function rows() { return Post::where(self::$by, 1)->count(); } }" }],
];
for (const [name, body, expected, files, members] of more) test(name, () => { const start = Date.now(); assert.equal(show(api(body, files, members)), expected); assert.ok(Date.now() - start < 10000, "it takes too long"); });

test("models that find themselves by the address", () => {
  const of = (body: string) => project({ "app/Models/Post.php": `${E}class Post extends Model { ${body} }`, "routes/api.php": "Route::get('/x/{post}', [\\App\\Http\\Controllers\\X::class, 'show']);", [`${C}X.php`]: "class X { public function show(Post $post) { return 1; } }" }).apis.map(show).join();
  assert.equal(of("public function resolveRouteBinding($value, $field = null) { return $this->resolveRouteBindingQuery($this, $value, $field)->where('status', 1)->firstOrFail(); }"), "posts r:id,status");
  assert.equal(of("public function resolveRouteBinding($value, $field = null) { return parent::resolveRouteBinding($value, 'title'); }"), "posts r:title");
  assert.equal(of("public function resolveRouteBindingQuery($query, $value, $field = null) { return $query->where('views', $value); }"), "posts r:views");
});

test("who is logged in, for each guard", () => {
  const { apis } = project({
    "config/auth.php": "return ['defaults' => ['guard' => env('AUTH_GUARD', 'web')], 'guards' => ['web' => ['driver' => 'session', 'provider' => 'users'], 'reader' => ['provider' => 'readers']], 'providers' => ['users' => ['model' => env('AUTH_MODEL', \\App\\Models\\User::class)], 'readers' => ['model' => \\App\\Models\\Country::class]]];",
    [`${C}X.php`]: "class X { public function a() { return auth()->user()->name; } public function b() { return auth()->guard('reader')->user()->name . auth('web')->user()->email; } public function c(\\Illuminate\\Http\\Request $request) { return $request->user('reader')->name; } }",
    "routes/api.php": "foreach (['a', 'b', 'c'] as $m) { Route::get($m, [\\App\\Http\\Controllers\\X::class, $m]); } Route::get('d', [\\App\\Http\\Controllers\\X::class, 'a'])->middleware('auth:reader');" });
  assert.deepEqual(apis.map((a) => `${a.uri} ${show(a)}`), ["/api/a users r:name", "/api/b countries r:name | users r:email", "/api/c countries r:name", "/api/d countries r:name"]);
});

test("a migration that goes through a list of tables", () => {
  const change = "Schema::table($t, function ($table) { $table->renameColumn('user_id', 'made_by'); });";
  for (const [list, more] of [["$this->names()", "private function names() { return ['posts', 'comments']; }"], ["$this->names", "private $names = ['posts', 'comments'];"]]) {
    const one = api("return Comment::find(1)->made_by . Post::find(1)->made_by;", { "database/migrations/2025_01_01_000000_x.php": `use Illuminate\\Support\\Facades\\Schema; return new class extends \\Illuminate\\Database\\Migrations\\Migration { public function up(): void { foreach (${list} as $t) { if (Schema::hasColumn($t, 'user_id')) { ${change} } } } ${more} };` });
    assert.equal(show(one), "comments r:id,made_by | posts r:id,made_by");
  }
});

test("a column that is only partly known is said", () => {
  const one = api("$by = in_array($request->by, ['title', 'views']) ? $request->input('by') : 'title'; return Post::orderBy('posts.' . $by)->get();");
  assert.ok(flat(one.steps).some((s) => /by a column chosen in/.test(s.text)));
});

test("the namespace of the controllers in a property of the provider", () => {
  const { apis } = project({
    "app/Http/Controllers/Tags.php": "class Tags { public function index() { return Post::count(); } }", "app/Http/Controllers/Api/Tags.php": "class Tags { public function index() { return Tag::count(); } }",
    "app/Providers/RouteProvider.php": "class RouteProvider { protected $namespace = 'App\\Http\\Controllers'; public function map() { Route::prefix('api')->namespace($this->namespace . '\\Api')->group(base_path('routes/api.php')); } }",
    "routes/api.php": "Route::get('tags', 'Tags@index');" });
  assert.deepEqual(apis.map((a) => `${a.id} ${show(a)}`), ["GET /api/tags tags"]);
});

test("actions of routes as a list with names, and groups with a whole namespace", () => {
  const { apis } = project({
    "app/Api/PostController.php": "class PostController { public function index() { return Post::count(); } public function store() { Comment::count(); } }",
    "app/Http/Controllers/Admin/TagController.php": "class TagController { public function index() { return Tag::count(); } }",
    "routes/api.php": `Route::group(['namespace' => 'App\\Api', 'prefix' => 'v1/posts'], function () {
        Route::get('', ['uses' => 'PostController@index', 'as' => 'index']); Route::post('', ['as' => 'store', 'middleware' => 'auth', 'uses' => 'PostController@store']); });
      Route::group(['namespace' => 'Admin'], function () { Route::get('tags', ['uses' => 'TagController@index', 'as' => 'tags']); });
      Route::get('users', ['as' => 'users', function () { return User::count(); }]);
      Route::get('whole', ['uses' => '\\App\\Api\\PostController@index', 'as' => 'whole']);` });
  assert.deepEqual(apis.map((a) => `${a.id} ${show(a)}`), ["GET /api/v1/posts posts", "POST /api/v1/posts comments", "GET /api/tags tags", "GET /api/users users", "GET /api/whole posts"]);
  assert.deepEqual(apis[1].middleware, ["auth"]);
});

test("a sum that is added to itself again and again stays small", () => {
  const lines = "$a = $a + $b + $a; $b = $b + $a + $b; ".repeat(60);
  assert.equal(show(api(`$p = Post::find(1); $a = $p->views; $b = $p->id; ${lines} return $a;`)), "posts r:id,views");
});

test("an API with endless calls ends, keeps its tables, and says that it was cut", () => {
  // Every method calls the next one twice with other values, so that there would be a million calls.
  const depth = 20, methods = Array.from({ length: depth }, (_, i) => `private function m${i}($v) { ${i === depth - 1 ? "return Tag::where('name', $v)->count();" : `$this->m${i + 1}($v . 'a'); return $this->m${i + 1}($v . 'b');`} }`).join(" ");
  const one = api("$this->m0('x'); return Comment::where('body', 1)->count();", {}, methods), start = Date.now();
  assert.equal(show(one), "comments r:body | tags r:name | ?");
  assert.ok(flat(one.steps).some((s) => /more than \d+ calls/.test(s.text)));
  assert.ok(Date.now() - start < 20000);
});

test("parent::toArray() of a resource sends every column", () => {
  const one = api("return new R(Post::find(1));", { [`${C}R.php`]: "class R extends \\Illuminate\\Http\\Resources\\Json\\JsonResource { public function toArray($r) { return parent::toArray($r); } }" });
  assert.deepEqual(one.tables[0].sent, ["body", "created_at", "id", "status", "title", "updated_at", "user_id", "views"]);
});

test("a method that no controller has is said, but hides no table", () => {
  const { apis } = project({ "routes/api.php": "Route::get('/x', [\\App\\Http\\Controllers\\X::class, 'gone']); Route::get('/y', [\\App\\Http\\Controllers\\Y::class, 'gone']);",
    [`${C}X.php`]: "class X extends \\Illuminate\\Routing\\Controller { }", [`${C}Y.php`]: "class Y { use \\Illuminate\\Foundation\\Auth\\ResetsPasswords; }" });
  assert.deepEqual(apis.map((a) => [a.unsure, flat(a.steps).map((s) => s.kind).join()]), [[0, "note"], [1, "unsure"]]);
});

test("a doubt in middleware is told once, apart from the APIs behind it", () => {
  const { apis, guards } = project({ "routes/api.php": "Route::middleware(\\App\\Http\\Middleware\\Check::class)->group(function () { Route::get('/a', fn () => Post::count()); Route::get('/b', fn () => app('x')->firstOrFail()); });",
    "app/Http/Middleware/Check.php": "class Check { public function handle($request, $next) { app('y')->firstOrFail(); return $next($request); } }" });
  assert.deepEqual(apis.map((a) => [a.unsure, a.unsureBefore]), [[0, 1], [1, 1]]);
  for (const one of apis) assert.ok(one.before > 0 && one.before < one.steps.length); // the page folds these
  assert.deepEqual(guards.map((g) => [g.file, g.apis]), [["app/Http/Middleware/Check.php", 2]]);
});

test("a file of routes that writes the prefix api itself does not get it twice", () => {
  const { apis } = project({ "routes/api.base.php": "Route::prefix('api')->group(function () { Route::get('a', fn () => 1); });", "routes/api.v2.php": "Route::get('b', fn () => 1);" });
  assert.deepEqual(apis.map((a) => a.id).sort(), ["GET /api/a", "GET /api/b"]);
});
