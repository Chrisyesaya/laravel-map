# Laravel Map

See which tables and columns each API of your Laravel project reads, changes and sends, without running it.

![Clicking GET /api/invoices opens its map: the tables and columns, the query with its conditions, and a diagram](https://raw.githubusercontent.com/Chrisyesaya/laravel-map/main/docs/map.gif)

## Use it in three steps

1. Open the folder of a Laravel project in VS Code.
2. Click the **Laravel Map** icon in the activity bar.
3. Click an API. Its map opens next to your code.

There is nothing to set up. PHP, Composer and a database are not needed.

## What it shows

- **Tables and columns of an API**: what it reads, what it changes, and what is in its answer.
- **The steps behind it**, followed through services, repositories, scopes, jobs, events, observers, policies, API resources and raw SQL. Click a file name to go to that line.
- **Each query as it stands in your code.** A query that is put together with `if`, `when()`, scopes or other methods is shown as one, in order, with the condition of each part.
- **A diagram of the tables.** A solid line is a foreign key in the migrations. A dashed line is a join in a query that has no foreign key.
- **The other way round**: click a table or a column to see every API that uses it.
- **Above each controller method**: which API it answers and what it changes.
- **Search** in APIs, controllers, tables and columns, and **Save Map as HTML** for one file that opens in any browser.
- **English and Bahasa Indonesia**: the globe above the lists changes the language.

The map is read again when a PHP file changes.

## Privacy

- The extension only reads files. It does not run your PHP, start other programs or open a database.
- It has no code that uses a network, and no telemetry. Your code stays on your computer. A [test](https://github.com/Chrisyesaya/laravel-map/blob/main/test/cli.test.ts) checks this on every change.
- `.env` is never opened. `.env.example` is read for the kind of database.
- Texts that look like passwords or keys are hidden in the map. This cannot recognise every secret, so look at a saved map before you share it: it contains parts of your code.

This is about the extension. VS Code has [telemetry settings](https://code.visualstudio.com/docs/configure/telemetry) of its own.

## What it cannot know

The map comes from reading code, not from running it, so **it can be incomplete**. Before you delete a table or a column, search the code for its name too.

- Names of tables, columns or classes that are chosen while the application runs. These steps say **Not certain**.
- Code in `vendor`, apart from a [list of packages](https://github.com/Chrisyesaya/laravel-map#what-it-understands). Filament, and the actions of Livewire components, are not followed.
- What is in the answer, when rows are regrouped or rebuilt on the way.
- Procedures and triggers that only exist on the server. Those that a migration makes are followed.
- Which branch a request takes. An API lists the tables of all of them.

A large project can take minutes and a few gigabytes of memory. The side bar counts the APIs, and **Stop Reading** ends it. [How well it works](https://github.com/Chrisyesaya/laravel-map#how-well-it-works) has numbers for real projects.

## Settings

| Setting | |
|---|---|
| `laravelMap.language` | English (`en`) or Bahasa Indonesia (`id`) |
| `laravelMap.codeLens` | Show the line above controller methods |
| `laravelMap.readOnSave` | Read the project again after a PHP file has changed |

## Is something wrong?

[Tell us](https://github.com/Chrisyesaya/laravel-map/issues/new/choose) with made-up names. The shape of the query is enough, so please do not post code of your company.

[Source code](https://github.com/Chrisyesaya/laravel-map), Apache-2.0. Not made by or connected to Laravel.
