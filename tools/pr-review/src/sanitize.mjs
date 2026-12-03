import { randomBytes } from "node:crypto";

const TAG_SYNTAX = /<\/?\s*untrusted-[^>\s]*\s*>?/gi;

export function newNonce() {
  return randomBytes(6).toString("hex");
}

/** @param {string} text */
export function stripUntrustedTags(text) {
  let current = text;
  for (;;) {
    const next = current.replace(TAG_SYNTAX, "");
    if (next === current) return next;
    current = next;
  }
}

/**
 * @param {string} text
 * @param {string} nonce
 */
export function fenceUntrusted(text, nonce) {
  return `<untrusted-${nonce}>\n${stripUntrustedTags(text)}\n</untrusted-${nonce}>`;
}
