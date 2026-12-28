# Security

## Reporting

Please report a weakness [privately](https://github.com/Chrisyesaya/laravel-map/security/advisories/new), not in an
issue. The newest release is the one that gets fixes.

## What the tool does with a project

It may be used on code that is not trusted, so:

- It parses PHP and never runs it. The extension also works in a folder that VS Code does not trust.
- It reads PHP files below the project, `composer.json`, `.env.example`, `config/auth.php`, `config/database.php` and `database/schema`. It
  never opens `.env`. A link in the project can lead to PHP files elsewhere on the disk, and those are read as well.
- It writes only the page that you ask for.
- It has no code for a network or for starting programs. `test/cli.test.ts` checks the sources for it.
- The page shows names from the project as text, not as HTML. Its content security policy allows no connections, and
  inside VS Code only its own script. The extension opens only files inside the project.

## What a map contains

Conditions, SQL and the names of files, tables, columns and classes. It is as confidential as the code. Keys, tokens and
passwords are replaced by dots when they look like one or stand next to such a name. This cannot find everything. The
full path of the project is written into the page only with `--links`.

## Dependencies

The released extension contains one other package, [php-parser](https://github.com/glayzzle/php-parser). CI checks it
for known weaknesses on every change, [Trivy](.github/workflows/security.yml) checks all packages every day, and
[CodeQL](.github/workflows/codeql.yml) looks at the code itself.
