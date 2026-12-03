import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesAny } from "../src/glob.mjs";

test("double-star slash matches zero or more directories", () => {
  assert.ok(matchesAny("README.md", ["**/*.md"]));
  assert.ok(matchesAny("a/b/c.md", ["**/*.md"]));
  assert.ok(!matchesAny("a/b/c.mdx", ["**/*.md"]));
});

test("trailing double-star matches everything below", () => {
  assert.ok(matchesAny("docs/adr/001.txt", ["docs/**"]));
  assert.ok(!matchesAny("xdocs/a", ["docs/**"]));
});

test("single star stays inside a directory and dots are literal", () => {
  assert.ok(!matchesAny("a/b.md", ["*.md"]));
  assert.ok(!matchesAny("Cargoxlock", ["Cargo.lock"]));
});
