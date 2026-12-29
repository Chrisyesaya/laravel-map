# Laravel Map

[![CI](https://github.com/Chrisyesaya/laravel-map/actions/workflows/ci.yml/badge.svg)](https://github.com/Chrisyesaya/laravel-map/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**Which APIs change this column? What does this endpoint really touch?** Laravel Map reads the code of a
Laravel project and shows for each API what it does, step by step, and which tables and columns it reads,
changes and sends. It follows the code through services, repositories, jobs, events and raw SQL.

It works in VS Code, or as a command that writes one HTML page. PHP is not needed, no database is opened, and
nothing leaves your computer.

![Clicking GET /api/invoices in VS Code opens its map: the tables and columns, the query with its conditions, and a diagram](docs/map.gif)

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
| `--lang id` | Begin the page in Bahasa Indonesia. The page itself has the choice too, next to English |
| `--links` | Let file names open in VS Code. This writes the full path of the folder into the page |
| `--no-steps` | Leaves the steps out of the JSON: only tables, columns and doubts. For a large project that is a small part of it |
| `--against` | Compare with the same project in another folder, see below |
| `--json` | Print everything as JSON, for scripts of your own. Steps of a helper that one API calls again stand there once, after that with `"repeated": true` |

For example, all APIs that change `orders.status`, with [jq](https://jqlang.org):

```bash
node src/cli.ts test/shop --json | jq -r '.apis[] | select(any(.tables[]; .name == "orders" and (.write | index("status")))) | .id'
```

## Before you merge: what does this branch change?

Give it the same project twice, for example the main branch in a second folder:

```bash
git worktree add ../before main
node src/cli.ts . --against ../before
```

```text
## Laravel Map: 1 conflict

### Gone, but still used
- `products.stock`: the code of `POST /api/orders` still names it

### What APIs do now
- `POST /api/login` now writes `orders.total`
```

It lists tables and columns that APIs newly read, write or delete from, those they no longer use, new and removed APIs, and
columns with another type. A migration that drops or renames something is checked against the code that is left:

| | |
|---|---|
| **Gone, but still used** | The code of an API names the column or table. This breaks |
| **Gone, and perhaps still used** | An API uses the table, and has a part that is not certain |
| **Gone** | No API was seen to name it. Commands, scheduled work and pages that no API shows are not looked at, so search for the name too |

`--fail-on conflict,possible,write,uncertain` ends with an error for the kinds that you choose. `--json` and `--out FILE`
work here as well.

### On every pull request

```yaml
# .github/workflows/laravel-map.yml
on: pull_request
permissions:
  contents: read
  pull-requests: write   # only for the comment
jobs:
  map:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: Chrisyesaya/laravel-map@main   # better: the SHA of a commit
        with:
          fail-on: conflict
          comment: "true"
```

Everything runs on the machine of GitHub Actions, and nothing is sent elsewhere. Pull requests from forks get the report in
the summary of the job, but no comment, because GitHub does not let them write. Do not use `pull_request_target` for that.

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
| **Pages** | Blade: relations that load while a page is written, `@include`, layouts, components with and without a class, `@can`, view composers and `View::share()`. Livewire: what a component does when it is shown |
| **Around it** | Form requests, policies, API resources, transformers of League Fractal, jobs, events, listeners, mail, notifications |
| **Packages** | The login traits of `laravel/ui`, the tokens of Sanctum and Passport, `laravel-permission`, `laravel-activitylog` and `laravel-medialibrary` of Spatie, `laravel/scout`, `astrotomic/laravel-translatable`, `owen-it/laravel-auditing`, `kalnoy/nestedset`, `silber/bouncer`, repositories of `prettus/l5-repository`, model proxies of `konekt/concord` and rules of `korridor/laravel-model-validation-rules`, through a description of what they do. Other packages are not read |
| **Interfaces** | The class that is bound to it, or else all classes of the project that stand behind it, like the branches of a condition |

## What it does not know

The map comes from reading, not from running, so no map can be promised to be complete. The aim is that it is never
wrong in silence. Where reading ends, a step says **Not certain** instead of guessing. Code that uses tables but that no
API leads to is listed below the APIs, so that a call this tool does not understand still leaves a trace.

Before you delete a table or a column, search the code for its name as well.

- Names of tables, columns or classes that come from a request, `.env` or a database. Each of these says **Not certain**.
  A rule such as `in:title,views` makes the choices known, and so does a text that is written out in `config/`.
- Branches: an API lists the tables of all of them, unless the condition compares fixed texts.
- **In the answer** is not complete: rows that are regrouped or rebuilt on the way are not always followed.
- Which code of `vendor` runs. Routes and queries of packages are not read, apart from those above. Filament is not followed
  either. A function or a facade of a package that uses tables of its own gives no warning, unless something of the
  project is handed to it or the class calls itself a model.
- What the actions of a Livewire component do, as with `wire:click`. What it does when it is shown is followed.
- `created_at` and `updated_at`, which Eloquent sets by itself, are not listed as changed. The own key of a table
  is not listed when only a relation needs it.
- `remember_token` and a new hash of the password, which Laravel can write by itself at login and logout.
- Laravel's own events, such as `QueryExecuted`, for a listener of every event (`*`). It is followed for the events of the project.
- Procedures, triggers and views that no migration makes. Those of the migrations and of a schema dump are followed. For
  others, a call says **Not certain**, but a trigger that only the server has cannot be seen at all.
- Very large APIs. After 5000 calls, a method that the same API already used counts as doing the same again, and the API
  says so. Compared with following everything, this left out at most 7 of 333 columns in the APIs that were tried.
- New words of PHP that the parser does not have yet. A file that cannot be read is listed as a problem.

## How well it works

Each of these runs with `npm test` or `npm run bench`, so you can check it.

- An example with 36 APIs that are easy to misread, such as five joined tables, queries that are put together over several
  methods, unions and scopes. The answers were written before the map was looked at, and Laravel 12 decided where the two
  differed: [what it did](https://github.com/Chrisyesaya/laravel-map/blob/main/test/clinic/laravel.txt).
- Over 800 small projects ask one question each, such as "which tables does a query inside `whereIn` read?". The
  expected answers were worked out from the PHP, not copied from the output.
- The benchmark makes projects whose right answer is known, with a repository, a service, a job and five APIs for
  each model. Read and changed columns have to match exactly:

  | files | APIs | tables | columns | exactly right | seconds | peak memory (MB) |
  |---|---|---|---|---|---|---|
  | 145 | 100 of 100 | 40 | 360 | 100.0% | 0.6 | 92 |
  | 705 | 500 of 500 | 200 | 1800 | 100.0% | 1.4 | 162 |
  | 2805 | 2000 of 2000 | 800 | 7200 | 100.0% | 4.9 | 289 |
  | 5605 | 4000 of 4000 | 1600 | 14400 | 100.0% | 9.1 | 379 |

  Measured on Windows 11 with Node 24.15.0, AMD Ryzen 5 5600H with Radeon Graphics. Most real applications take seconds too, but a very
  large one can take minutes, see below.

  These projects are regular, and real ones are not, so do not expect the same share there.

### On real projects

Fourteen open source projects were read on 29 December 2026, each at one commit. An API is in one of these groups:

- *complete*: no place in its own code is marked. This does not promise that nothing is missing, see below.
- *not certain*: at least one place is marked.
- *cut*: it makes more than 5000 calls, and says so. It may miss more than the others.
- *no method*: the route names a method that does not exist, so that it can only answer with an error.

No API of these projects failed. In `--json` this is `state`: `complete`, `uncertain`, `cut`, `failed` or `missing`.

  | project | commit | APIs | complete | not certain | cut | no method | seconds |
  |---|---|---|---|---|---|---|---|
  | [Akaunting](https://github.com/akaunting/akaunting) | `3ca1add` | 582 | 41 | 460 | 0 | 81 | 12 |
  | [BookStack](https://github.com/BookStackApp/BookStack) | `173fd86` | 347 | 64 | 283 | 0 | 0 | 5 |
  | [Coolify](https://github.com/coollabsio/coolify) | `a7ead9e` | 646 | 123 | 488 | 35 | 0 | 115 |
  | [Crater](https://github.com/crater-invoice/crater) | `05d5ce2` | 244 | 186 | 40 | 0 | 18 | 3 |
  | [Firefly III](https://github.com/firefly-iii/firefly-iii) | `0c0fd18` | 646 | 394 | 210 | 36 | 6 | 34 |
  | [hi.events](https://github.com/HiEventsDev/hi.events) | `dd22846` | 548 | 266 | 282 | 0 | 0 | 26 |
  | [Invoice Ninja](https://github.com/invoiceninja/invoiceninja) | `40a67c4` | 671 | 93 | 401 | 175 | 2 | 300 |
  | [Koel](https://github.com/koel/koel) | `4f8753e` | 307 | 53 | 229 | 0 | 25 | 4 |
  | [Laravel.io](https://github.com/laravelio/laravel.io) | `b9f773b` | 67 | 52 | 15 | 0 | 0 | 1 |
  | [Lychee](https://github.com/LycheeOrg/Lychee) | `0ce4e9e` | 439 | 141 | 298 | 0 | 0 | 8 |
  | [Monica](https://github.com/monicahq/monica) | `62f5d4c` | 1179 | 664 | 510 | 5 | 0 | 17 |
  | [Pixelfed](https://github.com/pixelfed/pixelfed) | `b8ed3fe` | 1308 | 588 | 712 | 8 | 0 | 35 |
  | [Snipe-IT](https://github.com/grokability/snipe-it) | `4e27cce` | 763 | 203 | 550 | 1 | 9 | 28 |
  | [Solidtime](https://github.com/solidtime-io/solidtime) | `b4ee40a` | 116 | 97 | 19 | 0 | 0 | 2 |

  Measured on two cores of an Intel Xeon. Invoice Ninja needs about 4 GB of memory, Pixelfed and
  Coolify up to 1.4 GB, Firefly III up to 0.9 GB, and the others at most 0.7 GB. Most of
  what is not certain has its answer outside the project: relations that can lead to any table, and methods that a model
  gets from a package.

APIs were picked at random, and their tables were compared with the code of the controller and of the classes that it
calls. That comparison is the work of an AI assistant reading the code, not of the authors of these projects. In very
large APIs only the main tables were compared, not every column.

  | projects | sample | APIs | incomplete | of those, without any *Not certain* |
  |---|---|---|---|---|
  | Koel, Monica, BookStack, Crater, Firefly III | First | 50 | 14 | 6 |
  | | Second, after fixing the first | 30 others | 4 | 3 |
  | | Third, only APIs without *Not certain* | 20 others | 2 | 2 |
  | Akaunting, Pixelfed, Snipe-IT, Solidtime | Only APIs without *Not certain* | 32 | 7 | 7 |
  | | Again, after fixing those | 32 | 1 | 1 |
  | Firefly III, Invoice Ninja | Only APIs without *Not certain* | 16 | 2 | 2 |
  | hi.events, Lychee, Laravel.io, Koel | Only APIs without *Not certain*, after many fixes on 28 December | 12 | 1 | 1 |
  | Projects of this table, and Attendize, Coolify, InvoiceShelf, LibreNMS, LinkAce, Pelican, roadmap and UnoPim | Only APIs without *Not certain*, on 29 December | about 85 | at least 8 | at least 8 |

Each cause was fixed and has a test, apart from one map that says *Not certain*: `getCoverArt` of Koel, where the class of
a model is worked out from the name of another class. A few APIs were drawn in two samples, and
the largest of the last sample were not read to their end. The last cause was that pages of Blade were not looked into, which
had left something out of 201 of the 1179 APIs of Monica. Since every sample still found something, expect that a few
maps in other projects are incomplete without saying so.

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
