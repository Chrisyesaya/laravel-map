# Laravel Map

Shows which tables and columns each API of a Laravel project reads, changes and sends, by reading the code.
`CONTRIBUTING.md` says where things are and how a wrong map is fixed. `SECURITY.md` says what the tool may touch.

## Principles

1. Never wrong in silence. What cannot be known is marked with `unsure()`. Fewer *Not certain* marks are only better when
   the maps behind them are right.
2. The tool reads. It never runs PHP, opens `.env`, uses a network or starts programs.
3. Numbers in the README and the changelog are measured, with the date and the commit of the project they came from.
4. No code, names or data of a company or a private project, also not in tests, commits or pull requests.

## How to work

- Finish the task without asking for permission to go on. When there are several ways, take the safest one that is easy to
  undo, and name that choice in the report.
- Ask only before a release, before merging, before deleting something that git cannot bring back, or when the goal itself
  is unclear.
- Work on a new branch, up to a pull request.
- Before saying that something is done, use the `verify` skill and show its results. A test is not removed or loosened to
  make a change pass.
