---
name: verify
description: Check a change to Laravel Map from start to end - tests, the page in a browser, and maps of real Laravel projects compared with their code. Use before saying that a change is done.
---

# Verify a change

Do every part that fits the change. Report what was run, its result, and what could not be run.

## 1. Always

```bash
npm ci            # only when node_modules is missing or package-lock.json changed
npm run types
npm test
npm run bench -- 20 100
```

## 2. The page, when `page/` or the output changed

```bash
node src/cli.ts test/shop --out /tmp/map.html
google-chrome --headless --no-sandbox --window-size=1400,900 --screenshot=/tmp/map.png file:///tmp/map.html
```

Use whichever Chrome or Chromium there is. Look at the picture, and at what the change is about. When it needs a click,
drive the browser. Do not guess from the code.

## 3. Real projects, when `src/` changed

Passing tests only show that known patterns work. Clone one or two projects outside this repository, such as
`koel/koel`, `BookStackApp/BookStack` or `crater-invoice/crater`, with `--depth 1`. Do not install or run them.

1. Write `--json` to a file with `main` and with the change, and compare them. Look up every table or column that is gone
   in the PHP. One that is gone but is used there is a bug.
2. Pick at least five APIs that the change touches, and some at random. Read the controller and the classes it calls, and
   write down the tables before looking at the map.
3. A map that misses something without *Not certain* gets a test in `test/real.test.ts` first, then the fix.

## 4. The extension, when `vscode/` or `page/` changed

`npm run test:extension` downloads VS Code and needs a screen (`xvfb-run -a` on Linux). Where that is not possible, let CI
run it, and wait for the result.

## 5. After pushing

Wait for CI on the pull request: Windows, Linux and macOS. A job on macOS that was *cancelled* because GitHub had no
machine is not a failed test. Run it again, and do not call it passed.
