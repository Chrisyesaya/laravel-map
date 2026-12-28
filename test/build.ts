// Small Laravel projects, written for one question each.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze } from "../src/analyze.ts";
import type { Api, Result } from "../src/analyze.ts";
import type { Step } from "../src/flow.ts";

/** Tables and models that every small project has. */
const BASE: Record<string, string> = {
  "composer.json": "{}",
  "database/migrations/2024_01_01_000000_create_tables.php": `<?php
use Illuminate\\Database\\Schema\\Blueprint; use Illuminate\\Support\\Facades\\Schema;
return new class extends Illuminate\\Database\\Migrations\\Migration { public function up(): void {
  Schema::create('countries', function (Blueprint $t) { $t->id(); $t->string('name'); });
  Schema::create('users', function (Blueprint $t) { $t->id(); $t->foreignId('country_id'); $t->string('name'); $t->string('email'); });
  Schema::create('posts', function (Blueprint $t) { $t->id(); $t->foreignId('user_id'); $t->string('title'); $t->text('body'); $t->string('status'); $t->integer('views'); $t->timestamps(); });
  Schema::create('comments', function (Blueprint $t) { $t->id(); $t->foreignId('post_id'); $t->foreignId('user_id'); $t->text('body'); });
  Schema::create('tags', function (Blueprint $t) { $t->id(); $t->string('name'); });
  Schema::create('post_tag', function (Blueprint $t) { $t->foreignId('post_id'); $t->foreignId('tag_id'); });
  Schema::create('images', function (Blueprint $t) { $t->id(); $t->morphs('imageable'); $t->string('url'); });
  Schema::create('taggables', function (Blueprint $t) { $t->foreignId('tag_id'); $t->morphs('taggable'); });
  Schema::create('logs', function (Blueprint $t) { $t->id(); $t->string('message'); });
} };`,
  ...Object.fromEntries(Object.entries({
    Country: "public function users() { return $this->hasMany(User::class); } public function posts() { return $this->hasManyThrough(Post::class, User::class); }",
    User: "public function posts() { return $this->hasMany(Post::class); } public function country() { return $this->belongsTo(Country::class); }",
    Post: `protected $guarded = [];
      public function user() { return $this->belongsTo(User::class); }
      public function comments() { return $this->hasMany(Comment::class); }
      public function tags() { return $this->belongsToMany(Tag::class); }
      public function images() { return $this->morphMany(Image::class, 'imageable'); }
      public function labels() { return $this->morphToMany(Tag::class, 'taggable'); }
      public function scopePublished($q) { return $q->where('status', 'published'); }`,
    Comment: "protected $guarded = []; public function post() { return $this->belongsTo(Post::class); } public function user() { return $this->belongsTo(User::class); }",
    Tag: "protected $guarded = []; public function posts() { return $this->belongsToMany(Post::class); }",
    Image: "protected $guarded = []; public function imageable() { return $this->morphTo(); }",
    Log: "protected $guarded = [];",
  }).map(([name, body]) => [`app/Models/${name}.php`, `<?php\nnamespace App\\Models;\nuse Illuminate\\Database\\Eloquent\\Model;\nclass ${name} extends Model { ${body} }`])),
};
const USES = `use App\\Models\\{Comment, Country, Image, Log, Post, Tag, User};
use Illuminate\\Http\\Request;
use Illuminate\\Support\\Facades\\DB;
use Illuminate\\Support\\Facades\\Route;
`;

/** Reads a project made of these files. Their "<?php", and the usual imports, are added. */
export function project(files: Record<string, string>): Result {
  const root = mkdtempSync(join(tmpdir(), "laravel-map-"));
  try {
    const all = { ...BASE, ...Object.fromEntries(Object.entries(files).map(([path, code]) => {
      const space = /^app\/(?:(.*)\/)?[^/]+\.php$/.exec(path);
      return [path, code.startsWith("<?php") || !path.endsWith(".php") || path.endsWith(".blade.php") ? code : `<?php\n${space && path !== "app/helpers.php" ? `namespace App${space[1] ? `\\${space[1].replaceAll("/", "\\")}` : ""};\n` : ""}${USES}${code}`];
    })) };
    for (const [path, code] of Object.entries(all)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), code); }
    return analyze(root, "test");
  } finally { rmSync(root, { recursive: true, force: true }); }
}

/** One API whose controller method has this body. */
export function api(body: string, files: Record<string, string> = {}, members = ""): Api {
  const result = project({ "routes/api.php": "Route::get('/x', [\\App\\Http\\Controllers\\XController::class, 'x']);",
    "app/Http/Controllers/XController.php": `class XController { ${members}\n public function x(Request $request) { ${body} } }`, ...files });
  if (result.apis.length !== 1) throw new Error(`${result.apis.length} APIs`);
  return result.apis[0];
}

export const flat = (steps: Step[]): Step[] => steps.flatMap((s) => [s, ...flat(s.steps ?? [])]);

/** "posts r:id,title w:status d", one part for each table. "?" at the end says that something is not certain. */
export function show(one: Api): string {
  return [...one.tables.filter((t) => !t.middleware).sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => [t.name, t.read.length && `r:${t.read.join(",")}`, t.write.length && `w:${t.write.join(",")}`, t.actions.includes("delete") && "d"].filter(Boolean).join(" ")), one.unsure && "?"].filter(Boolean).join(" | ");
}
