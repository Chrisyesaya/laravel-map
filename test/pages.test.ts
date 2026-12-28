// What the pages of Blade ask for: rows that load while the page is written, components, and what is shared with pages.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "../src/blade.ts";
import { api, flat, project, show } from "./build.ts";

const V = "resources/views/";
const POST = "return view('p', ['post' => Post::first()]);";
const CASES: [what: string, expected: string, page: string, body?: string, more?: Record<string, string>][] = [
  ["a relation that loads", "comments r:body,post_id | posts", "@foreach ($post->comments as $c) {{ $c->body }} @endforeach"],
  ["a relation that was loaded", "comments r:body,post_id | posts", "@foreach ($post->comments as $c) {{ $c->body }} @endforeach", "return view('p', ['post' => Post::with('comments')->first()]);"],
  ["compact()", "comments r:post_id | posts", "{!! $post->comments->count() !!}", "$post = Post::first(); return view('p', compact('post'));"],
  ["with() and withPost()", "comments r:post_id | posts | tags r:name", "{{ $post->comments }} {{ $tag->name }}", "return view('p')->with('post', Post::first())->withTag(Tag::first());"],
  ["View::make()", "comments r:post_id | posts", "{{ $post->comments }}", "return \\Illuminate\\Support\\Facades\\View::make('p', ['post' => Post::first()]);"],
  ["response()->view()", "comments r:post_id | posts", "{{ $post->comments }}", "return response()->view('p', ['post' => Post::first()], 200);"],
  ["response(view())", "comments r:post_id | posts", "{{ $post->comments }}", "return response(view('p', ['post' => Post::first()]), 200);"],
  ["render() in JSON", "comments r:post_id | posts", "{{ $post->comments }}", "return response()->json(['html' => view('p', ['post' => Post::first()])->render()]);"],
  ["one of two pages", "comments r:post_id | posts r:title", "{{ $post->comments }}", "$post = Post::first(); return $request->x ? view('p', compact('post')) : view('q', compact('post'));", { [`${V}q.blade.php`]: "{{ $post->title }}" }],
  ["a page that is not shown", "posts", "{{ $post->comments }}", "$p = view('p', ['post' => Post::first()]); return 1;"],
  ["@include has the variables around it", "comments r:post_id | posts", "@include('parts.a')", undefined, { [`${V}parts/a.blade.php`]: "{{ $post->comments }}" }],
  ["@include with its own", "comments r:post_id | posts", "@include('parts.a', ['x' => $post])", undefined, { [`${V}parts/a.blade.php`]: "{{ $x->comments }}" }],
  ["@each", "comments r:post_id | posts", "@each('parts.a', $posts, 'one')", "return view('p', ['posts' => Post::all()]);", { [`${V}parts/a.blade.php`]: "{{ $one->comments }}" }],
  ["@extends", "comments r:post_id | posts", "@extends('layout') @section('a') b @endsection", undefined, { [`${V}layout.blade.php`]: "@yield('a') {{ $post->comments }}" }],
  ["a component without a class", "comments r:post_id | posts r:title", "<x-parts.card :one=\"$post\" big>{{ $post->title }}</x-parts.card>", undefined, { [`${V}components/parts/card.blade.php`]: "@props(['one', 'big' => false]) {{ $one->comments }} {{ $slot }}" }],
  ["a component does not see the variables around it", "posts", "<x-card/>", undefined, { [`${V}components/card.blade.php`]: "{{ $post?->name() }}" }],
  ["a component with a class", "comments r:post_id | posts | tags r:name", "<x-post-card :post=\"$post\"/>", undefined, { [`${V}components/post-card.blade.php`]: "{{ $post->comments }} {{ $label() }}",
    "app/View/Components/PostCard.php": "class PostCard extends \\Illuminate\\View\\Component { public function __construct(public Post $post) {} public function label() { return Tag::value('name'); } public function render() { return view('components.post-card'); } }" }],
  ["Livewire", "comments r:post_id | posts | tags r:name", "<livewire:post-list :post=\"$post\"/>", undefined, { [`${V}livewire/post-list.blade.php`]: "{{ $post->comments }} {{ $this->tags }}",
    "app/Livewire/PostList.php": "class PostList extends \\Livewire\\Component { public Post $post; public function mount(Post $post) { $this->post = $post; } #[Computed] public function tags() { return Tag::pluck('name'); } public function drop() { $this->post->delete(); } public function render() { return view('livewire.post-list'); } }" }],
  ["@can", "posts r:user_id | users r:id", "@can('edit', $post) a @endcan", undefined, { "app/Policies/PostPolicy.php": "class PostPolicy { public function edit(User $user, Post $post) { return $user->id === $post->user_id; } }" }],
  ["@php and <?php", "comments r:post_id | posts | tags r:name", "@php\nuse App\\Models\\Tag;\n$all = Tag::pluck('name');\n@endphp <?php $n = $post->comments; ?>"],
  ["a view composer", "posts | tags r:name", "{{ $tags }}", undefined, { "app/Providers/P.php": "class P extends \\Illuminate\\Support\\ServiceProvider { public function boot() { \\Illuminate\\Support\\Facades\\View::composer(['p', 'q.*'], \\App\\Menu::class); } }", "app/Menu.php": "class Menu { public function compose($view) { $view->with('tags', Tag::pluck('name')); } }" }],
  ["View::share()", "comments r:post_id | posts", "{{ $shared->comments }}", "return view('p');", { "app/Providers/P.php": "class P extends \\Illuminate\\Support\\ServiceProvider { public function boot() { \\Illuminate\\Support\\Facades\\View::share('shared', Post::first()); } }" }],
  ["view()->share() in the controller", "comments r:post_id | posts", "{{ $shared->comments }}", "view()->share(['shared' => Post::first()]); return view('p');"],
  ["@component does not hand on the variables around it", "posts | ?", "@component('parts.a', ['x' => 1]) @endcomponent", undefined, { [`${V}parts/a.blade.php`]: "{{ $x }} {{ $post->comments }}" }],
  ["pages of a package of the project", "comments r:post_id | posts", "", "return view('shop::a', ['post' => Post::first()]);", { "app/Shop/a.blade.php": "{{ $post->comments }}", "app/Providers/P.php": "class P extends \\Illuminate\\Support\\ServiceProvider { public function boot() { $this->loadViewsFrom(__DIR__.'/../Shop', 'shop'); } }" }],
  ["the page of a mail", "comments r:post_id | posts", "", "\\Illuminate\\Support\\Facades\\Mail::to('a')->send(new \\App\\Told(Post::first())); return 1;", { [`${V}mail.blade.php`]: "<x-mail::message>{{ $post->comments }} {{ $more->comments }}</x-mail::message>",
    "app/Told.php": "class Told extends \\Illuminate\\Mail\\Mailable { public function __construct(public Post $post) {} public function content() { return new \\Illuminate\\Mail\\Mailables\\Content(markdown: 'mail', with: ['more' => $this->post]); } }" }],
  ["build() of a mail", "comments r:post_id | posts", "", "\\Illuminate\\Support\\Facades\\Mail::to('a')->send(new \\App\\Told(Post::first())); return 1;", { [`${V}mail.blade.php`]: "{{ $one->comments }}",
    "app/Told.php": "class Told extends \\Illuminate\\Mail\\Mailable { public function __construct(private Post $post) {} public function build() { return $this->subject('x')->view('mail', ['one' => $this->post]); } }" }],
  ["with() after the page of a mail", "comments r:post_id | posts", "", "\\Illuminate\\Support\\Facades\\Mail::to('a')->send(new \\App\\Told(Post::first())); return 1;", { [`${V}mail.blade.php`]: "{{ $one->comments }}",
    "app/Told.php": "class Told extends \\Illuminate\\Mail\\Mailable { public function __construct(private Post $post) {} public function build() { return $this->markdown('mail')->subject('x')->with(['one' => $this->post]); } }" }],
  ["Mail::send() with a page", "comments r:post_id | posts | tags r:name", "{{ $post->comments }}", "\\Illuminate\\Support\\Facades\\Mail::send('p', ['post' => Post::first()], function ($m) { $m->to(Tag::value('name')); }); return 1;"],
  ["a page whose name is partly known", "comments r:post_id | posts | tags r:name", "", "return view(\"kind.{$request->x}\", ['post' => Post::first()]);", { [`${V}kind/a.blade.php`]: "{{ $post->comments }}", [`${V}kind/b.blade.php`]: "{{ \\App\\Models\\Tag::value('name') }}" }],
  // What cannot be known is said
  ["a page that is not there", "posts | ?", "", "return view('nowhere', ['post' => Post::first()]);"],
  ["a page that is not there, and gets no rows", "", "", "return view('nowhere', ['a' => 1]);"],
  ["a page whose name is not known", "posts | ?", "", "return view($request->x, ['post' => Post::first()]);"],
  ["a variable that nobody is seen to give", "?", "{{ $other->comments }}", "return view('p');"],
  ["a page that is broken", "posts | ?", "@if ($post->comments"],
  ["a page in itself", "comments r:id,post_id | posts", "@include('p', ['post' => $post]) {{ $post->comments->first()->id }}"],
];
for (const [what, expected, page, body = POST, more = {}] of CASES) test(`pages: ${what}`, () => assert.equal(show(api(body, { [`${V}p.blade.php`]: page, ...more })), expected));

test("a column that a page writes is in the answer, and one that it only looks at is not", () => {
  const one = api(POST, { [`${V}p.blade.php`]: "@if ($post->status) {{ $post->title }} @endif" });
  assert.deepEqual(one.tables.map((t) => [t.read, t.sent]), [[["status", "title"], ["title"]]]);
});
test("a step of a page has the line of the template", () => {
  const step = flat(api(POST, { [`${V}p.blade.php`]: "{{-- one\ntwo --}}\n<a href=\"{{ $post->title }}\"\n>\n@foreach (\n  $post->comments as $c)\n@endforeach" }).steps).find((s) => s.table === "comments");
  assert.deepEqual([step?.file, step?.line], ["resources/views/p.blade.php", 5]);
});
test("a route that leads to a component of Livewire", () => {
  const [one] = project({ "routes/web.php": "Route::get('/x/{post}', \\App\\Livewire\\Edit::class);", [`${V}livewire/edit.blade.php`]: "{{ $post->comments }}", [`${V}layouts/app.blade.php`]: "{{ auth()->user()->name }}",
    "app/Livewire/Edit.php": "class Edit extends \\Livewire\\Component { public Post $post; public function mount(Post $post) { $this->post = $post; } }" }).apis;
  assert.equal(show(one), "comments r:post_id | posts r:id | users r:name");
  assert.equal(one.state, "complete");
});

const CODE: [blade: string, php: string][] = [
  ["{{ $a }}{!! $b !!}@{{ $c }}", "echo $a;echo $b;"], ["a@b.c @media (x) @click=\"f('}')\"", ""], ["@if ($a > 1) x @elseif(b(')')) @else @endif", "if ($a > 1) {} elseif (b(')')) {} else {}"],
  ["@forelse ($a as $b) x @empty y @endforelse", "foreach ($a as $b) {} {}"], ["@unless($a) @endunless @isset($b) @endisset @empty($c) @endempty", "if (!($a)) {}if (isset($b)) {}if (empty($c)) {}"],
  ["@verbatim {{ $a }} @endverbatim {{-- {{ $b }} --}}", ""], ["@switch($a) @case(1) x @break @default y @endswitch", "switch ($a) {case 1:break;default:}"],
  ["<x-a.b :c-d=\"$e\" :$f g=\"h {{ $i }}\" j @click=\"k > 1\" />", "__component('a.b', ['cD' => ($e), 'f' => $f, 'g' => ($i), 'j' => true]);"],
  ["@role('x') {{ $a }} @endrole", "if (['x']) {echo $a;}"], ["<?= '?>' . $a ?>", "echo '?>' . $a;"],
];
for (const [blade, php] of CODE) test(`Blade: ${blade}`, () => assert.equal(compile(blade).replace("<?php  function template() { ", "").replace(/\n}$/, ""), php));
