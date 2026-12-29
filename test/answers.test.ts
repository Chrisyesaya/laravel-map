// What reaches the answer, and scopes that hold everywhere. The clinic showed these, and Laravel 12 confirmed them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { project } from "./build.ts";

const SCOPED = { "app/Models/Comment.php": `class Comment extends \\Illuminate\\Database\\Eloquent\\Model { protected $guarded = [];
  protected static function booted() { static::addGlobalScope('visible', fn ($q) => $q->where('body', '<>', '')); }
  public function post() { return $this->belongsTo(Post::class); } }` };
const cases: [name: string, body: string, read: string, sent: string, files?: Record<string, string>, address?: string][] = [
  ["a text with a column in it", "$p = Post::first(); return ['n' => \"{$p->title} (new)\"];", "posts title", "posts title"],
  ["texts put together", "return Post::all()->map(fn ($p) => $p->title.' x');", "posts title", "posts title"],
  ["a date in another form", "return ['y' => Post::first()->created_at->format('Y')];", "posts created_at", "posts created_at"],
  ["a helper of Laravel", "return ['b' => \\Illuminate\\Support\\Str::limit(Post::first()->body, 9)];", "posts body", "posts body"],
  ["the sum of a list", "return ['n' => Post::first()->comments->sum('id')];", "comments id post_id", "comments id"],
  ["the sum of a query", "return Post::where('status', 'a')->sum('views');", "posts status views", "posts views"],
  ["withSum()", "return Post::select('title')->withSum('comments', 'user_id')->get();", "comments post_id user_id, posts title", "comments user_id, posts title"],
  ["columns in get() after withCount() change nothing", "return Post::withCount('comments')->get(['id']);", "comments post_id", "posts body created_at id status title updated_at user_id views"],
  ["columns in paginate()", "return Post::paginate(5, ['id', 'title']);", "posts id title", "posts id title"],
  ["a column of a joined table under another name", "return Post::join('users', 'users.id', '=', 'posts.user_id')->get(['posts.title', 'users.name as by']);", "posts title user_id, users id name", "posts title, users name"],
  ["a column of a joined table without its table", "return Post::join('users', 'users.id', '=', 'posts.user_id')->get(['title', 'email']);", "posts title user_id, users email id", "posts title, users email"],
  ["both halves of a union", "return DB::table('users')->select('email')->union(DB::table('posts')->select('title'))->get();", "posts title, users email", "posts title, users email"],
  ["the keys of a list", "return Post::pluck('title', 'id');", "posts id title", "posts id title"],
  ["a row that was just added holds only what it was given", "return Post::create(['title' => 'x']);", "", "posts created_at id title updated_at"],
  ["and everything after refresh()", "$p = Post::create(['title' => 'x']); $p->refresh(); return $p;", "posts id", "posts body created_at id status title updated_at user_id views"],
  ["a global scope when a relation is loaded with the query", "return Post::with('comments')->get('id');", "comments body post_id, posts id", "comments body id post_id user_id, posts id", SCOPED],
  ["a global scope when a relation is loaded later", "$p = Post::first(); $p->load('comments'); return 1;", "comments body post_id", "", SCOPED],
  ["a global scope when the address names the row", "return 1;", "comments body id", "", SCOPED, "Comment $c"],
  ["a query as the table", "$q = Post::select('user_id')->selectRaw('max(views) as top')->groupBy('user_id'); return DB::query()->fromSub($q, 't')->join('users', 'users.id', '=', 't.user_id')->get(['users.name', 't.top']);", "posts user_id views, users id name", "posts views, users name"],
];
for (const [name, body, read, sent, files, parameter] of cases) test(name, () => {
  const { apis: [api] } = project({ ...files, "routes/api.php": `Route::get('x${parameter ? "/{c}" : ""}', [\\App\\Http\\Controllers\\XController::class, 'x']);`, "app/Http/Controllers/XController.php": `class XController { public function x(${parameter ?? ""}) { ${body} } }` });
  const list = (kind: "read" | "sent") => api.tables.filter((t) => t[kind].length).map((t) => `${t.name} ${[...t[kind]].sort().join(" ")}`).sort().join(", ");
  assert.deepEqual([list("read"), list("sent"), api.unsure], [read, sent, 0]);
});

test("rows from the request that may be missing are not passed over in silence", () => {
  for (const code of ["Post::first()->comments()->createMany($r->validate(['rows' => 'array'])['rows'] ?? [])", "Post::insert($r->rows ?? [])"]) {
    const { apis: [api] } = project({ "routes/api.php": `Route::post('x', function (Request $r) { ${code}; });` });
    assert.ok(api.unsure, code);
  }
});
