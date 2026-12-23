# Laravel map (prototype)

Shows for each API of a Laravel project what its code does, and which tables and columns it reads,
changes and sends. Also the other way round: which APIs use this column?

```bash
npm install
node src/cli.ts C:/path/to/laravel-project --out map.html
```

Open `map.html` in a browser. Node 22.18 or newer is needed, PHP is not.

## In VS Code

`laravel-map.vsix` is the same map as an extension: APIs and tables in the side bar, the map next to the
code, and above each controller method the API that it answers. What it does is described in
[vscode/README.md](vscode/README.md).

Download `laravel-map.vsix` from the [latest release](https://github.com/Chrisyesaya/laravel-map/releases/latest).
Then choose **Extensions: Install from VSIX...** in the command palette of VS Code, or run:

```bash
code --install-extension laravel-map.vsix
```

To make the file yourself:

```bash
npm install
npm run package             # makes laravel-map.vsix
npm run test:extension      # tests it in a VS Code with empty settings
```

## Privacy

The project is only read. None of its code runs, nothing in it is changed, and nothing leaves the
computer. The page has the paths of your files and parts of your code, so share it with care.

## What it follows

- Routes: groups, prefixes, middleware, resources, controllers, closures
- Migrations: create, change, rename, drop, foreign keys and what they delete
- Eloquent: queries, scopes, relations, eager loading, soft deletes, mass assignment, route binding
- `DB::table`, named connections, and plain SQL for SQL Server, PostgreSQL and MySQL: joins, subqueries,
  `WITH`, aliases. Tables without a migration are listed with the columns that the code names.
- Middleware of the project, apart from what the API itself does
- Form requests, with the queries of `exists` and `unique`
- Services through the container, repositories behind interfaces, jobs, events, listeners, observers,
  policies and API resources

## What it cannot do yet

- Names of tables or columns that are chosen while the application runs. These steps say *Not certain*.
- Polymorphic relations, global scopes, `$dispatchesEvents`, `booted()` hooks
- Packages in `vendor`: their routes and queries are not read
- `created_at` and `updated_at`, which Eloquent sets by itself, are not listed as changed
- Schema dumps: a table that only stands there counts as a table without a migration
- *In the answer* is not complete: rows that are regrouped or rebuilt on the way are not always followed
- A branch is never ruled out, so an API may list tables that some requests do not touch

It was tested with the example in `test/shop` and with one real project of 142 APIs. In that project every
write and every read that a route can reach was found, and a few APIs were compared with the code by hand.
Other projects are written differently, so expect mistakes there.

The diagram comes from [SchemaViz](https://github.com/Chrisyesaya/schemaviz), Apache-2.0.
