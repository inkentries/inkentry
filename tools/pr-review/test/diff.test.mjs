import { test } from "node:test";
import assert from "node:assert/strict";
import { filterDiff, parseUnifiedDiff, renderDiff } from "../src/diff.mjs";

const DIFF = `diff --git a/src/a.rs b/src/a.rs
index 1..2 100644
--- a/src/a.rs
+++ b/src/a.rs
@@ -1,3 +1,4 @@
 one
-two
+TWO
+extra
 three
@@ -20,2 +21,2 @@ fn x
 keep
-gone
+new
diff --git a/Cargo.lock b/Cargo.lock
index 1..2 100644
--- a/Cargo.lock
+++ b/Cargo.lock
@@ -1 +1 @@
-a
+b
diff --git a/img.png b/img.png
index 1..2 100644
Binary files a/img.png and b/img.png differ
diff --git a/old.txt b/old.txt
deleted file mode 100644
index 1..0
--- a/old.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
`;

test("computes right-side commentable lines from hunks", () => {
  const [a] = parseUnifiedDiff(DIFF);
  assert.equal(a.path, "src/a.rs");
  assert.deepEqual([...a.commentableLines].sort((x, y) => x - y), [1, 2, 3, 4, 21, 22]);
});

test("detects binary and deleted files", () => {
  const files = parseUnifiedDiff(DIFF);
  assert.equal(files.find((f) => f.path === "img.png").binary, true);
  const old = files.find((f) => f.path === "old.txt");
  assert.equal(old.deleted, true);
  assert.equal(old.commentableLines.size, 0);
});

test("filter drops excluded and binary files and reports them", () => {
  const { kept, excluded } = filterDiff(parseUnifiedDiff(DIFF), ["**/Cargo.lock", "Cargo.lock"]);
  assert.deepEqual(kept.map((f) => f.path), ["src/a.rs", "old.txt"]);
  assert.deepEqual(excluded.map((e) => e.path), ["Cargo.lock", "img.png"]);
  assert.ok(!renderDiff(kept).includes("Cargo.lock"));
});
