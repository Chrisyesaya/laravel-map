# Changelog

## Unreleased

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
