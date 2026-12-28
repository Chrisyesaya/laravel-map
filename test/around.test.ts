// What happens around an API: jobs, events, notifications, commands and logging out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { api, show } from "./build.ts";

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
