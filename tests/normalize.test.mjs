/**
 * Unicode-normalisation tests.
 *
 * NFKC is the first line of defence against evasion: an attacker who writes
 * "ＤＨＬ" or "ｃｏｄｅ" in full-width characters defeats every ASCII pattern,
 * while the victim sees an ordinary message.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { normalizeText, wasNormalized } from "../lib/normalize.js";

test("folds full-width characters to their ASCII form", () => {
  assert.equal(normalizeText("ＤＨＬ"), "DHL");
  assert.equal(normalizeText("ｃｏｄｅ ｄｅ ｖｅｒｉｆｉｃａｔｉｏｎ"), "code de verification");
});

test("folds mathematical alphanumerics", () => {
  assert.equal(normalizeText("𝕯𝕳𝕷"), "DHL");
  assert.equal(normalizeText("𝗰𝗼𝗱𝗲"), "code");
});

test("removes zero-width characters used to split keywords", () => {
  assert.equal(normalizeText("co\u200Bde"), "code");
  assert.equal(normalizeText("dh\uFEFFl"), "dhl");
});

test("turns non-breaking spaces into ordinary spaces", () => {
  assert.equal(normalizeText("payez\u00A02,99"), "payez 2,99");
});

test("normalises line endings", () => {
  assert.equal(normalizeText("a\r\nb\rc"), "a\nb\nc");
});

test("leaves an ordinary message untouched", () => {
  const message = "Salut, on se voit ce soir à 19h ?";
  assert.equal(normalizeText(message), message);
  assert.equal(wasNormalized(message), false);
});

test("reports when the text had to be rewritten", () => {
  assert.equal(wasNormalized("ＤＨＬ"), true);
  assert.equal(wasNormalized("co\u200Bde"), true);
});

test("tolerates non-string input", () => {
  assert.equal(normalizeText(undefined), "");
  assert.equal(normalizeText(null), "");
  assert.equal(normalizeText(42), "");
  assert.equal(wasNormalized(null), false);
});

test("a full-width scam still trips the local rules after normalisation", async () => {
  const { analyzeLocally } = await import("../lib/localRules.js");
  const raw = "Ａｌｅｒｔｅ : ｅｎｖｏｙｅｚ ｌｅ ｃｏｄｅ ｒｅｃｕ ｐｏｕｒ ａｎｎｕｌｅｒ";
  // Without normalisation the pattern would never match.
  assert.equal(analyzeLocally(raw).risk_level, "Undetermined");
  assert.equal(analyzeLocally(normalizeText(raw)).risk_level, "Very dangerous");
});
