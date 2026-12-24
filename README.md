# Laravel Map

[![CI](https://github.com/Chrisyesaya/laravel-map/actions/workflows/ci.yml/badge.svg)](https://github.com/Chrisyesaya/laravel-map/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**Which APIs change this column? What does this endpoint really touch?** Laravel Map reads the code of a
Laravel project and shows for each API what it does, step by step, and which tables and columns it reads,
changes and sends. It follows the code through services, repositories, jobs, events and raw SQL.

It works in VS Code, or as a command that writes one HTML page. PHP is not needed, no database is opened, and
nothing leaves your computer.

![A map in VS Code: the APIs on the left, the steps and tables of POST /api/orders, and its controller](docs/vscode.png)

Pick a column to see every API that changes, reads or sends it:

![The column products.stock is changed by two APIs, read by four and sent by six](docs/column.png)

## Install in VS Code

1. Download `laravel-map.vsix` from the [latest release](https://github.com/Chrisyesaya/laravel-map/releases/latest).
2. In VS Code, open the command palette (`Ctrl+Shift+P`, on a Mac `Cmd+Shift+P`) and choose
   **Extensions: Install from VSIX...**, or run `code --install-extension laravel-map.vsix`.
3. Open the folder of a Laravel project and click the **Laravel Map** icon in the activity bar.

VS Code 1.95 or newer is needed. The [guide of the extension](vscode/README.md) describes its commands and
settings.

## Use it from the command line

With [Node.js](https://nodejs.org) 22.18 or newer:

```bash
git clone https://github.com/Chrisyesaya/laravel-map
cd laravel-map
npm ci --omit=dev
node src/cli.ts test/shop --out shop.html          # the example of this repository
node src/cli.ts /path/to/your/project --out map.html
```

```text
18 APIs, 12 tables. 2 APIs have a part that is not certain. 0 problems while reading.
Open /home/you/laravel-map/shop.html
```

| Option | |
|---|---|
| `--out`, `-o` | Where to write the page |
| `--name` | The name of the project in the page |
| `--links` | Let file names open in VS Code. This writes the full path of the folder into the page |
| `--json` | Print everything as JSON, for scripts of your own |

For example, all APIs that change `orders.status`, with [jq](https://jqlang.org):

```bash
node src/cli.ts test/shop --json | jq -r '.apis[] | select(any(.tables[]; .name == "orders" and (.write | index("status")))) | .id'
```

## What it understands

| | |
|---|---|
| **Routes** | Groups, prefixes, resources, singletons, loops, files loaded by `bootstrap/app.php`, by a service provider or by another file |
| **Middleware** | Of routes, groups and controllers, with the queries it makes. They are listed apart from those of the API |
| **Code** | Services, repositories behind interfaces, base classes, traits, actions, helper functions, pipelines, conditions, loops |
| **Eloquent** | Queries, scopes, relations also through and polymorphic, eager loading, soft deletes, mass assignment, observers and `booted()` |
| **Query builder** | Joins, subqueries, unions, `when()`, raw parts, transactions, several connections |
| **SQL** | SQL Server, PostgreSQL and MySQL: `WITH`, `MERGE`, updates with joins, SQL put together from pieces |
| **Tables** | Migrations, schema dumps, and tables without either, with the columns that the code names |
| **Around it** | Form requests, policies, API resources, jobs, events, listeners, mail, notifications |

## What it does not know

The map comes from reading, not from running, so no map can be promised to be complete. The aim is that it is never
wrong in silence. Where reading ends, a step says **Not certain** instead of guessing. Code that uses tables but that no
API leads to is listed below the APIs, so that a call this tool does not understand still leaves a trace.

Before you delete a table or a column, search the code for its name as well.

- Names of tables, columns or classes that come from a request, a configuration or a database.
- Branches: an API lists the tables of all of them, unless the condition compares fixed texts.
- **In the answer** is not complete: rows that are regrouped or rebuilt on the way are not always followed.
- Which code of `vendor` runs. Routes and queries of packages are not read. Livewire, Filament and Blade views
  are not followed either.
- `created_at` and `updated_at`, which Eloquent sets by itself, are not listed as changed. The own key of a table
  is not listed when only a relation needs it.
- Stored procedures and triggers of the database.
- A few very new words of PHP 8.5, such as `clone($a, [...])`. A file that cannot be read is listed as a problem.

## How well it works

Each of these runs with `npm test` or `npm run bench`, so you can check it.

- Over 170 small projects ask one question each, such as "which tables does a query inside `whereIn` read?". The
  expected answers were worked out from the PHP, not copied from the output.
- The benchmark makes projects whose right answer is known, with a repository, a service, a job and five APIs for
  each model. Read and changed columns have to match exactly:

  | files | APIs | tables | columns | exactly right | seconds | peak memory (MB) |
  |---|---|---|---|---|---|---|
  | 145 | 100 of 100 | 40 | 360 | 100.0% | 0.6 | 92 |
  | 705 | 500 of 500 | 200 | 1800 | 100.0% | 1.4 | 162 |
  | 2805 | 2000 of 2000 | 800 | 7200 | 100.0% | 4.9 | 289 |
  | 5605 | 4000 of 4000 | 1600 | 14400 | 100.0% | 9.1 | 379 |

  Measured on Windows 11 with Node 24.15.0, AMD Ryzen 5 5600H with Radeon Graphics. A large application takes seconds, not minutes.

  These projects are regular, and real ones are not, so do not expect the same share there. It was also tried on
  one real application with 142 APIs, where a sample was compared with the code by hand.

## Privacy

- The project is only read: none of its code runs, and no file in it is changed.
- `.env` is never opened. Only `DB_CONNECTION` is taken from `.env.example`.
- The tool has no code that could reach a network, and a test checks that. The page forbids it too, with a content
  security policy.
- **A map contains parts of your code**: conditions, SQL, and names of files, tables and columns. Keys and passwords
  that are recognized are replaced by dots, but look at a map before you share it.

More in [SECURITY.md](SECURITY.md).

## When something is wrong

| | |
|---|---|
| *is not a Laravel project* | The folder needs `composer.json` and `routes`. In VS Code it can also be one level below the open folder |
| An API has no tables | Open it and look for **Not certain**. Without such a step, please [report it](https://github.com/Chrisyesaya/laravel-map/issues/new/choose): that is the kind of mistake that matters most |
| *methods use tables, but no API leads there* | They are listed below the APIs. Often it is a command or dead code. If an API does call it, please report it |
| A table is missing its columns | No migration makes it, so only the columns that the code names are known |
| Two tables like `users` and `old:users` | Two connections have a table with that name |
| A file could not be read | The page lists it below the APIs, and VS Code in **Output, Laravel Map** |

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) says how to start. The most helpful report is a few lines of PHP that are read
wrongly. The diagram comes from [SchemaViz](https://github.com/Chrisyesaya/schemaviz). License: Apache-2.0.
