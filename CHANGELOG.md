# Changelog

## 1.0.0

Maps of 0.3.0 can miss tables without a warning, against what it promised. This was found by reading five open source
projects, then five more, and then four. The first list below was completed by comparing maps with the PHP of all of them.

### Fixed

- In a narrow panel of VS Code, the steps of a long API lay over the diagram and over *Show all tables*.
- In a panel of 960 to 1100 pixels, the map took only a little more than half of the height.

Found by asking, for some 110 ways to write a query or an answer, whether the map leaves something out in silence:

- A column that is chosen while the application runs, as in `orderBy($request->sort)`, now says *Not certain*. A rule such
  as `in:title,views` or `Rule::in([...])` makes the choices known, and they are listed instead.
- Views, triggers, procedures and functions that a migration makes are followed. `EXEC` and `CALL` of any other procedure
  say *Not certain* with its name, also behind `SET NOCOUNT ON`.
- `call_user_func()` with a method that is chosen while running, `setTable()` on a new model, a base controller of a
  package, and `setting()` were passed over.
- Missing under *In the answer*: the keys of `mapWithKeys()`, `stdClass`, public properties and `jsonSerialize()` of an
  object, `json_encode()`, `$total += ...`, `echo` and `fputcsv()` in a streamed answer, both halves of `partition()`,
  `setRelation()`, a value that is put on a row under a new name, and texts with a column in a page.
- `{post:slug}` in an address reaches `resolveRouteBinding()` of the model, and texts in `config/` are read.

Found with a clinic of 36 APIs that are easy to misread (`test/clinic`), by comparing the map with the SQL and the answers
of Laravel 12 itself:

- Global scopes were left out in silence when a relation was loaded with `with()` or `load()`, and when the address of an
  API names the row.
- `createMany($data['rows'] ?? [])` and the like, with rows that come from the request, now say *Not certain*.
- The second half of a `union()`, `sum()`, `withSum()`, columns of joined tables in rows of a model, results of a query in
  `FROM`, and texts and dates that are made from a column were missing under *In the answer*.
- `get(['id'])` after `withCount()` sends every column, as Laravel does. A row that was just added sends only what it was
  given.
- Columns in `paginate(20, [...])` and `find(1, [...])`, values given to `whereRelation()`, and the key that `latestOfMany()` uses.

Found in hi.events, Lychee, Coolify and Laravel.io:

- Routes made with `$router`, `app('router')` or a parameter of that type. In hi.events 3 of 548 APIs were listed, without
  a warning. Routes that are made with something else now give a message.
- Routes that a function or a `Route::macro()` of the project makes. A macro of a package gives a message.
- A function that is kept before it is used, as in `where($this->condition)` and `join('comments', $on)`: its columns were
  left out in silence.
- Columns that `creating()`, `saving()` or `updating()` sets on the row, as in `$model->uuid = ...`. In Monica this left out a
  column that 560 APIs write.
- What a model does by itself after `updateOrCreate()`, `firstOrCreate()`, `destroy()`, `restore()`, and `save()` on a
  relation.
- Columns of a new row that come from `$attributes`, `HasUuids` or `HasUlids`.
- The table between two others: columns given to `sync()`, `attach()` and `toggle()`, `$tag->pivot->rank`, and the row that
  `create()`, `save()` and `updateOrCreate()` add there.
- A list that is spread into another, as in `create([...$request->validated(), 'user_id' => 1])`: its columns were left out.
- Other columns that `setTitleAttribute()` or the setter of `title(): Attribute` sets, and columns that its getter uses.
- `firstOrNew()`, `findOrNew()` and `make()` on a relation, parts of a JSON column as in `'options->theme'`, `ofMany()`,
  `Arr::only()` and `array_fill_keys()`.
- `$post->views++`, a column of `$post->user` that is saved later, what `broadcastWith()` of an event asks for, and the
  middleware of a job.
- Tables that are asked through the connection of a model, as in `$this->getConnection()->table('roles')`. In BookStack this
  left out the permissions of the user in 192 APIs.
- Columns that a list of rows is filtered, sorted or grouped by, and those behind `pluck('comments.*.body')`,
  `data_get()` and `mapInto()`.
- Relations by another column than the key, as in `belongsTo(User::class, 'email', 'email')`: `id` was shown instead.
- Collections of the project (`newCollection()` and `CollectedBy`), `loadMorph()`, and queries for DataTables and the
  QueryBuilder of Spatie. A query that is handed to other code outside the project now says *Not certain*.
- Names of tables are now made from models by the rules of Laravel itself. `Configs`, `SongAnalysis` and `Media` led to
  tables that do not exist, such as `configses`, in all 439 APIs of Lychee.
- `a IS DISTINCT FROM b` in SQL: the column after it was shown as a table.
- `$table->rename('playlist_user')` inside a change of a table: the map kept the old name.
- Migrations whose table names are constants, lists of constants or arguments of a method of their own, and tables in a
  file of SQL that a migration runs.
- Named arguments after a spread list, and properties of an interface: the whole file could not be read.
- `static` in a class above is the class that was called.
- The database, the application and the mailer from a constructor, `@mixin` above a resource, `withoutGlobalScope()`,
  `whereMorphedTo()`, `newInstance()`, and methods whose name is partly known.
- `$row instanceof Post` is no longer followed when the row can only be of another class. A trait that asks whether a model
  has a column gives no doubt when the model has none.

Found in Akaunting, Invoice Ninja, Pixelfed, Snipe-IT and Solidtime. Each of these left out tables or columns in silence:

- Lists that are spread into parameters, as in `$this->boot(...$arguments)`. In Akaunting this hid what 106 APIs change.
- Models with a `resolveRouteBinding()` that asks `resolveRouteBindingQuery()`.
- Logging in with `attempt()`, and links for a new password.
- The user of another guard, as in `auth()->guard('customer')->user()`: it was always the model `User`. `config/auth.php` is
  now read for this.
- Collections of resources that name their resource in `$collects`, or by their own name.
- One row of a list by its key, `$rows->get($id)`, and columns from `qualifyColumn()`.
- Answers that are written while they are sent, with `StreamedResponse`.
- Migrations that go through a list of tables in a method or a property.
- Controllers whose namespace is in a property of the service provider: another controller with the same name was shown.
- A function that is handed to a package, and uses a table only through another method.
- Pixelfed could not be read to the end, and now takes half a minute.

Found in Krayin, Pterodactyl and OpnForm:

- Relations in a variable, as in `Post::with($relations)`, `load($relations)` and `whereHas($name)`, were left out in silence,
  and so were the columns of `where($conditions)` when these are lists in a variable, as in `[['views', '>', 3]]`.
- Migrations in several folders were read folder by folder. They now run in the order of their names, as in Laravel. A column
  could be missing, or be there although it was dropped.
- `require 'more.php'` in a file of routes, for the one next to it.
- Words of `GRANT SELECT, CREATE ... ON` and `dual` were listed as tables.
- Repositories that extend `Prettus\Repository\Eloquent\BaseRepository` (l5-repository) are followed, and so are the proxies
  of models of Concord, which Krayin and Bagisto use. Of 257 APIs of Krayin, 87 are now complete instead of 38.
- Listeners of events that have a text as their name: patterns such as `post.*` and `*`, a list of names, names in a loop or in
  `$listen`, `app('events')`, and events of Eloquent such as `eloquent.deleted: *`. They were left out in silence. In Monica
  such a listener changes a table in 58 APIs. What is sent along with the name is now followed too.
- The login, registration and password traits of `laravel/ui`, with the methods that a controller replaces in them. Their APIs
  were *not certain*, without a table.
- Listeners that a subscriber names with `$this->saved(...)` or `[$this, 'saved']` were left out in silence.
- Rules of a request that are put together in steps, merged, or different for each method. Before, only the first list that
  `rules()` returned was read, and the others were left out in silence. So were queries in `Rule::in()`, `Rule::requiredIf()`,
  `Rule::when()`, `messages()`, `attributes()` and `validationData()`.
- `$request->route('post')` and `$request->post` are the model in the address, also in middleware.
- Tables that are written as SQL, as in `DB::table(DB::raw('(select ...) t'))`, `fromRaw()` and `join(DB::raw('posts p'), ...)`.
- `Post::$scope()`, `getRelationValue()`, and the rules of `korridor/laravel-model-validation-rules`.
- A model of a package, as in `Token::where(...)` of Passport or `Role::create(...)` of Spatie, was passed over in silence. The
  tables of Sanctum and Passport are now shown, and any other model of a package says *Not certain*.
- Three packages of Spatie: roles and permissions, with the names and models of `config/permission.php`, the check that they
  add to every `can()` and `authorize()`, and their middleware; the log of `laravel-activitylog`; and the files of
  `laravel-medialibrary`.
- `Gate::before()` and `Gate::after()`, which run at every check.
- What a relation asks for by itself beyond its own table, as in `$this->hasMany(Item::class)->with('list')`, `->join(...)` or
  `->wherePivot(...)`. In Monica this left out the table `value_lists` in 42 APIs.
- What `$this->whenLoaded('user')` gives in a resource, when the query has loaded it: `UserResource::make(...)` around it, a
  function after it, or the row itself. The same for `mergeWhen()`, `parent::toArray()` with more beside it, `compact()` and
  `toResource()`.
- Lists that are joined, split or grown: `merge()`, `concat()`, `push()`, `flatten()`, `collapse()`, `pluck()` of a relation,
  `flatMap()`, `mapToGroups()`, `zip()`, `reduce()`, `array_merge()`, `array_push()`, `array_column()`, `+=`, `Arr::set()` and
  `$rows[$key][] = $row`. The columns that were read from their rows afterwards were left out.
- `implode('title')`, `loadMissing()`, `loadCount()`, `loadMax()` and `toQuery()` of a list of rows, `whereAttachedTo()`,
  `createOrFirst()`, and the functions for a page of Inertia.
- A relation that builds on another one, as in `return $this->comments()->where('live', 1)`.
- A migration that does one thing for SQLite and another for the rest: only the way of the usual database is read now. In Koel
  the columns `id` and `artist_id` were missing from the tables `albums` and `artists`.
- Migrations that take names from the settings, as in `Schema::create(config('permission.table_names')['roles'], ...)`, and
  those with a method for some of their columns, as in `$this->money($table)`. In Koel five tables were missing.
- Routes loaded with the facade under another name, `use ...\Facades\Route as Router`: the address had no prefix, and a
  controller of the same name was shown. In Akaunting 573 of 582 addresses were wrong, and 104 APIs showed the
  wrong controller. When a provider loads routes in a
  way that is not known, a problem now says so.
- Loops in service providers, also inside each other: `foreach ($map as $listener => $events)`, and the same for `bind()`
  and `Gate::define()`. In hi.events this adds the webhooks that 34 APIs send.
- Controllers that answer through `__call()`. The map said that such an API can only answer with an error, in LibreNMS for
  115 of them.
- What listens to `Login`, `Failed` and `Logout`, and the token that remembers a user.
- A relation of something that is not known, as in `session('order')->tickets`, says *Not certain*. It was left out without a
  word.
- Types in comments, `/** @var Post $post */` and `@param Collection<int, Post> $posts`, are used where the code itself does
  not tell. Where the code tells something else, the code counts.
- **Pages.** Blade templates were not looked into, so a relation that loads while a page is written, as in
  `@foreach ($post->comments as $comment)`, was left out without a word, and so was everything that a view model does when the
  page asks for it. Pages are now followed with their layouts, `@include`, components, `@can`, view composers and
  `View::share()`, also those of mails, and Livewire components as far as they run when they are shown. A page or component
  that cannot be read says *Not certain*. Together with the next two
  points this adds tables or columns to 524 of 1179 APIs in Monica, 303 of 763 in Snipe-IT and 124 of 347 in BookStack.
- Arguments by name in another order than the parameters, as in `new Report(user: $user, post: $post)`, a static method, a
  function or a job: the values were taken for the wrong parameters.
- Columns that are only named: `isDirty('status')`, `wasChanged()`, `getRawOriginal()`, `getAttributes()['title']`, `trashed()`, and
  `partition()`, `every()`, `sole()`, `duplicates()`, `median()` and `doesntContain()` of a list.
- `$row = legacy(); $row['title'] = 1;` had other columns before. That they are not known is now said when `$row` is written.
- What middleware changes in a table that the API uses itself was only in the steps. It is now also in `--json`, as `before`, and
  the page of a table counts it.
- Groups of a list of objects, as in `$tickets->groupBy('order')->map(...)`, are followed into the methods of these objects.
- Observers and functions at a change of a row that were registered in any way but the plainest: `$observers` of a service
  provider, a loop over models, `Post::created(...)` outside the model, `static::created([static::class, 'log'])`,
  `registerModelEvent()` and others. **They were left out without a word.** In Pelican this hid the activity log of 22
  APIs. What cannot be known now says *Not certain*.
- What a provider registers under a name: `Validator::extend()`, `RateLimiter::for()`, `Auth::viaRequest()`, `mixin()`,
  macros on facades, `addGlobalScope()` and `$app->extend()`.
- Channels of a notification, and `routeNotificationForMail()` and the like.
- Middleware `auth:sanctum` and guards of Passport now name the tables of their tokens, apart from those of the API.
- Constants of a class in a variable, `$class::TABLE`, headers after `$resource->response()`, and `withPivot()` where a
  relation is loaded. In hi.events 111 more APIs have no *Not certain*.
- Constants outside a class, `const MODELS = [...]` and `define()`, and methods that a trait renames inside another trait.
- `Route::resource('admin/tokens', ...)` had `{admin/token}` in its address instead of `{token}`.
- An event that dispatches itself, as in `PostSeen::dispatch($post)`, when it is not in a folder `Events`; the condition of
  `dispatchIf()`, which was taken for the first value; and jobs in `withChain()`.
- `Artisan::call('tags:clean')` of a command in the project, the rows behind `$user->unreadNotifications`, and what
  `logout()` and `logoutOtherDevices()` write.
- A method of a row that gives the row back, such as `unsetRelation()`, and a method of a trait under another name.
- `silber/bouncer`: every check asks four tables, which was left out without a word. In Crater 72 more APIs are complete.
- A row that is handed to the code of a package, as in `VerifyPasskey` of Laravel, says *Not certain*. Before, such an API
  could be shown as complete although the package reads its own table.
- `owen-it/laravel-auditing`, which adds a row at every change, and `kalnoy/nestedset`.
- Two objects of one class, of which either can be meant: what the second one holds was dropped.
- Scout, and `astrotomic/laravel-translatable` with the columns that a model has in its table of translations.
- A route whose prefix comes from the settings.
- `$x instanceof Post` tells what `$x` is: inside the condition, below one that leaves, in `match (true)` and in `? :`. Code
  below a condition that always leaves is no longer followed. A listener that only acts on users, for example, is no longer
  followed into its work for assets.
- `count()`, `exists()` and `pluck()` no longer list the relations of `with()`: Laravel does not load them there.

Found with CodeQL:

- A file could be written so that reading it never ended, with many attributes behind `@mixin`. This matters when you read code
  that you do not trust.

Found in Koel, Monica, BookStack, Crater and Firefly III:

- `parent::save()`, `parent::delete()`, `parent::query()` and others in a model were left out in silence.
- Routes written as `['uses' => 'PostController@index', 'as' => 'posts']`, and groups with a whole namespace: the
  controller was not found, so that the API was empty.
- A project could fill the memory until reading stopped, since columns in a sum were noted twice each time.
- Transformers of League Fractal, `items()` of a page of results, jobs sent through a facade of the project, relations
  through an interface, scopes that a builder adds when it is made, and columns that a method names.
- Scopes that end the query, as in `return $query->paginate($limit)`: the columns of the answer were missing.
- Tables that a scope joins, when a relation is loaded.
- Resources that name their row in the constructor, and a user that is asked for by the contract `Authenticatable`.
- `markEmailAsVerified()` changes a column.
- Methods that a package adds to a model, such as `hasRole()` and `getFirstMedia()`, were left out without a word. They now
  say *Not certain*.
- Doubts and tables in constructors were counted, but no step showed them.
- `$a instanceof ($b->type())` and `clone (...)` around anything but a variable: the whole file could not be read.
- A file of routes that writes the prefix `api` itself got it twice.
- `--json` stopped with *Invalid string length* for large projects.
- `createToken()` now names the table `personal_access_tokens` when the project has it. Without it, the map said *Changes
  nothing*, although a step showed the token.

### Added

- Joins of queries in the diagram, as dashed lines. The bar above it says what each kind of line means. Columns that a
  foreign key puts together already have a line, so they get no second one.
- A query that is put together in several places is shown as one, in the order of the code: the lines of an `if`, of
  `when()`, of a scope and of other methods, each with its condition and its place. In plain SQL, what is only there in
  some cases is marked.
- Names of tables can be read when a large diagram is seen as a whole.
- The extension and the page in Bahasa Indonesia, next to English. In VS Code: the globe above the lists, or the setting `laravelMap.language`. In a saved page: Language on the left. On the command line: `--lang id`. What `--json` and `--against` print stays in English.
- Each step that asks the database shows its query, as it is written in the PHP. It is in `--json` too, as `code`.
- An API begins with **Tables and columns**: what it reads, changes, deletes and answers with, table by table.
- The steps and the diagram are drawn anew, with less around the text. In the diagram, R, W and S each have their own place, so that a
  table can be read downwards.
- A button above the lists in VS Code shows all tables as one diagram, over the whole editor, without an API to pick first.
- **Full screen** above the diagram gives it all the space there is, also in VS Code. `Escape` goes back.
- The page puts the APIs of a controller together, says how many a search finds, and leads back with the back button of the
  browser. `/` goes to the search, and the arrow keys through the list.
- On a narrow screen the name of a file moves below its step, instead of squeezing the text.
- The extension counts the APIs while it reads, and reading can be stopped. A file that is saved meanwhile no longer
  starts the reading over, which on a project of minutes meant that it never ended.
- `--against`: what a branch changes in the tables behind each API, and dropped or renamed columns that code still names.
  With `--fail-on` for scripts, and an action for GitHub that can comment on pull requests.
- `state` for each API in `--json`: `complete`, `uncertain`, `cut`, `failed` or `missing`.
- `--no-steps` for a small JSON with only tables, columns and doubts.
- A terminal shows how many APIs are done.
- Followed: `scopes()`, `wherePivot()`, `whereHasMorph()` with types, properties of a builder, and all classes behind an
  interface that is bound to none.
- One API is followed for 5000 calls. After that it says that it was cut.
- *Note*: something is odd, but no table can be missing because of it, such as a column that no table has.

### Changed

- A dashed line used to mean a foreign key that may be empty. That is now only the open circle at its end.
- `--json` has `built`, `joins` and `sqlParts` in steps. It is up to half as large again in projects that build queries in many places.
- The same map of a very large project takes less time: in one comparison Invoice Ninja went from 334 to 205 seconds. Since then
  much more is followed, so that it now takes about 5 minutes. An earlier version had not finished after 14 minutes.
- An API opens with its own steps. Middleware and the constructor of the controller, which are the same for nearly every
  API, wait behind one line. *Next* leads from one place that is not certain to the next, and opens the steps around it.
- Steps that lie deep inside others keep to the width of the page.
- In VS Code, saving a file that does not change the map, such as a test, a view or one without a change, no longer follows
  every API again. In Snipe-IT that takes 3 seconds instead of 17, in the background.
- Places in middleware and in constructors of controllers that are not certain are listed once, and no longer counted for
  every API behind them. In `--json` they are `guards`, and `unsureBefore` is their number for one API.
- `--json` writes one API on each line, and the steps of a repeated helper once.
- An interface with several classes and no binding lists the tables of all of them, instead of only *Not certain*.

## 0.3.0

No tool can know everything about a program without running it. This version is about never being wrong in silence:
what is not known is said, and code that uses tables but is on no map is listed.

### Added

- A list of the code that uses tables, but that no API leads to: commands, scheduled work, dead code, and calls that
  could not be followed. It is in the page, in the output of VS Code and in `--json` as `unreached`.
- *Not certain* now also stands where a value is not known and something is called on it that may use a table, where a
  method has no code in the project, and where code of the project is handed to a package.
- Followed: gates and policies asked through `can`, `Event::listen`, subscribers, facades and macros of the project,
  `__call`, `__get` and other methods that PHP calls by itself, casts, mutators, `$with`, `$appends`, `$touches`, custom
  query builders, `Route::bind`, validation rules that are functions or classes, hooks of form requests, `failed()` of
  jobs, `terminate()` of middleware, classes without a name, and conditions that a relation has of its own.

### Fixed

- Columns whose name is put together, such as `$row->{"price_{$size}"}` or `$row->$field` in a loop over a list: only the
  first one was listed, or none.
- Conditions of `match (true)` were not read.
- Rules in a variable, and more conditions of `Rule::unique` and `Rule::exists`.

## 0.2.0

Maps of 0.1.0 can miss tables. Reading a project again with this version is worthwhile.

### Fixed

- Of 51 common ways to write Laravel code, 39 gave a wrong or incomplete map, most without a warning. Among them:
  - values that depend on a condition: only the last branch counted
  - models injected into a repository, `new Post` and `$this->model::query()` as the start of a query
  - queries inside `whereIn`, `whereExists`, `addSelect`, `union`, `joinSub` and `join` with a function
  - relations through another table, polymorphic relations with many rows, constraints inside `with()`
  - `booted()`, `$dispatchesEvents`, global scopes and the `Scope` attribute
  - helper functions, classes that are called like a function, bindings with a function, traits inside traits
- Addresses: prefixes and files from `bootstrap/app.php`, service providers and other route files were ignored, and
  `apiResources` with `only` listed APIs that do not exist.
- Middleware given as a class, asked for by a controller, or left out with `withoutMiddleware`.
- SQL: `UPDATE p SET ... FROM posts p` was listed as a change of a table named `p`. `MERGE`, `TRUNCATE`, `REPLACE`,
  `INSERT ... SELECT` and recursive queries are read.
- Tables with the same name on two connections or in two databases were mixed up.
- Migrations with loops, constants, helper methods, `foreignIdFor`, `dropMorphs` or plain SQL.

- In VS Code, a map that was opened while the project was being read could show the first API instead of the one that
  was clicked.

### Added

- Schema dumps, and folders and files that `composer.json` loads.
- In VS Code, the map is read again when files change outside the editor, such as after switching to another branch.
- `--help`, and messages instead of a stack trace for wrong options.

### Changed

- The page no longer contains the full path of the project. Use `--links` for file names that open in VS Code.
- Keys and passwords in the code are replaced by dots.
- The page is much smaller, since steps of shared helpers are written once.

## 0.1.0

First release: the reader, the page and the VS Code extension.
