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
| `--json` | Print everything as JSON, for scripts of your own. Steps of a helper that one API calls again stand there once, after that with `"repeated": true` |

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
| **Around it** | Form requests, policies, API resources, transformers of League Fractal, jobs, events, listeners, mail, notifications |
| **Interfaces** | The class that is bound to it, or else all classes of the project that stand behind it, like the branches of a condition |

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
- Very large APIs. After 5000 calls, a method that the same API already used counts as doing the same again, and the API
  says so. Compared with following everything, this left out at most 8 of 331 columns in the APIs that were tried.
- New words of PHP that the parser does not have yet. A file that cannot be read is listed as a problem.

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

  These projects are regular, and real ones are not, so do not expect the same share there.

### On real projects

Five open source projects were read on 24 December 2026. *Not certain* counts the APIs with at least one such place in
their own code. Places in middleware and in constructors of controllers are listed once for the whole project.

  | project | commit | APIs | not certain | seconds |
  |---|---|---|---|---|
  | [Koel](https://github.com/koel/koel) | `4f8753e` | 307 | 239 | 5 |
  | [Monica](https://github.com/monicahq/monica) | `62f5d4c` | 1179 | 382 | 15 |
  | [BookStack](https://github.com/BookStackApp/BookStack) | `173fd86` | 347 | 191 | 7 |
  | [Crater](https://github.com/crater-invoice/crater) | `05d5ce2` | 244 | 101 | 3 |
  | [Firefly III](https://github.com/firefly-iii/firefly-iii) | `0c0fd18` | 646 | 362 | 35 |

  Measured on two cores of an Intel Xeon at 2.8 GHz. Most of what is left has its answer outside the project: relations
  that can lead to any table, and methods that a model gets from a package.

Ten APIs of each were picked at random, and their tables were compared with the code of the controller and of the classes
that it calls. That comparison is the work of an AI assistant reading the code, not of the authors of these projects. In
very large APIs only the main tables were compared, not every column.

- In the first comparison 14 of the 50 maps were incomplete, 6 of them without a single *Not certain*. Missing were
  columns of the answer (Monica, Firefly III), tables that a scope joins (BookStack), and what a queued job or a relation
  behind an interface changes (Koel). Five addresses of Koel had `api` twice. These are fixed, and each cause has a test.
- After that, one known mistake is left: `DELETE /api/attachments/{id}` of BookStack does not list `entity_page_data`, which a
  scope joins when a *relation* is loaded.
- Tables of packages, such as those for roles and permissions, are not listed, as said above.
- These 50 were also used to find mistakes, so expect more of them in other APIs.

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
