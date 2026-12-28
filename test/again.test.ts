// The extension leaves following the APIs out when nothing that the map is made from has changed. A map that is not
// renewed when it should be would be wrong in silence, so every kind of file that is read is changed here once.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { analyze } from "../src/analyze.ts";

test("the digest changes with every file that the map is made from, and with no other", () => {
  const root = mkdtempSync(join(tmpdir(), "laravel-map-"));
  const write = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  const digest = () => { let now = ""; try { analyze(root, "shop", true, undefined, [], (text) => { now = text; throw new Error("enough"); }); } catch (error) { assert.equal((error as Error).message, "enough"); } return now; };
  try {
    cpSync(fileURLToPath(new URL("shop", import.meta.url)), root, { recursive: true });
    write("composer.json", '{ "autoload": { "psr-4": { "App\\\\": "app/", "Shop\\\\": "domain/" } } }');
    let last = digest();
    assert.ok(last);
    assert.equal(digest(), last);
    for (const path of ["tests/Feature/A.php", "storage/framework/a.php", "vendor/a/b.php", "config/app.php"]) { write(path, "<?php return 1;"); assert.equal(digest(), last, path); }
    const files: [string, string][] = [
      ["app/Models/New.php", "<?php namespace App\\Models; class New1 {}"], ["app/Models/New.php", "<?php namespace App\\Models; class New2 {}"], ["app/Broken.php", "<?php class {"],
      ["resources/views/a.blade.php", "{{ $a }}"], ["domain/A.php", "<?php namespace Shop; class A {}"], ["routes/more.php", "<?php"], ["database/migrations/2030_01_01_000000_a.php", "<?php"],
      ["database/schema/mysql-schema.sql", "CREATE TABLE a (id int);"], ["config/auth.php", "<?php return [];"], ["config/database.php", "<?php return ['default' => 'pgsql'];"],
      [".env.example", "DB_CONNECTION=mysql"], ["composer.json", '{ "autoload": { "psr-4": { "App\\\\": "app/" } } }'],
    ];
    for (const [path, text] of files) { write(path, text); const now = digest(); assert.notEqual(now, last, path); last = now; }
    rmSync(join(root, "app/Models/New.php"));
    assert.notEqual(digest(), last);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
