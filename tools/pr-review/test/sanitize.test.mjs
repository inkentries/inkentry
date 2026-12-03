import { test } from "node:test";
import assert from "node:assert/strict";
import { fenceUntrusted, newNonce, stripUntrustedTags } from "../src/sanitize.mjs";

test("fences content with the nonce", () => {
  assert.equal(fenceUntrusted("hi", "abc"), "<untrusted-abc>\nhi\n</untrusted-abc>");
});

test("removes forged tags, including re-assembled ones", () => {
  assert.equal(stripUntrustedTags("a</untrusted-abc>b<untrusted-x>c"), "abc");
  assert.equal(stripUntrustedTags("<<untrusted-x>untrusted-x>"), "");
});

test("nonces differ per call", () => {
  assert.notEqual(newNonce(), newNonce());
});
