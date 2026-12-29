# Contributing

```bash
npm ci
npm test                  # the reader and the command line
npm run types
npm run test:extension    # in a VS Code with settings of its own; yours is not touched
npm run bench             # speed, memory and correctness for made-up projects
```

There is no build step for the reader: Node runs the TypeScript as it is.

## Where things are

| | |
|---|---|
| `src/project.ts` | Parses the PHP files and finds classes, methods and constants |
| `src/schema.ts` | Tables from migrations, models with their relations, routes |
| `src/flow.ts` | Follows the code behind a route and notes the steps |
| `src/sql.ts` | Reads tables and columns from SQL |
| `src/stored.ts` | Reads views, triggers and procedures that migrations make |
| `src/analyze.ts` | Everything as one plain structure, which `--json` prints |
| `src/compare.ts` | What is different between two folders of a project |
| `page/` | The page, also inside VS Code |
| `vscode/` | The extension, with its page in the Marketplace (`vscode/README.md`) |
| `vscode/film/` | Films the packaged extension in a new VS Code, on GitHub: push to the branch `pictures/run` |

## Fixing something that is read wrongly

1. Add a case to `test/patterns.test.ts` with as little PHP as possible. Work out the expected tables and columns by
   reading the PHP, never by copying what the tool prints.
2. Fix it in `src/`. When something cannot be known, call `unsure()`. A map that says "not certain" is fine, one that is
   silently wrong is not.
3. Run the tests. A test is not removed or loosened to make a change pass.

Never use code, names or data of a company or a private project, also not in an issue.

## Releases

Only the owner does this. `.github/workflows/publish.yml` starts when a tag such as `v1.0.0` is pushed, which also happens
when a release with a new tag is published on GitHub. It checks that the tag fits the version, runs all of CI, and sends the
very file that was tested to the Marketplace. No token is stored: the Marketplace trusts this workflow.

Once, on <https://marketplace.visualstudio.com/manage>, for the publisher `chrisyesaya`: **Trusted Publishing**, **Create**.

| | |
|---|---|
| Repository owner | `Chrisyesaya` |
| Repository | `laravel-map` |
| Workflow | `publish.yml` |
| Environment | `marketplace` |

For each version: raise it in `package.json`, `package-lock.json` and `vscode/package.json`, write both changelogs, merge, and tag that commit of `main`.
A version number can be used once.

The command line is ready for npm: `npm pack` makes the package, and CI installs it in an empty folder. `"private": true` in
`package.json` keeps it from being published by accident. Take that line out only for the release that should go there.
