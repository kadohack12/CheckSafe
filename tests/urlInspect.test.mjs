/**
 * Passive URL inspection tests.
 *
 * The invariant under test: every judgement comes from the string alone. No
 * test opens a connection, and none may require network access.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { foldDomain, inspectUrls, levenshtein } from "../lib/urlInspect.js";

test("a message without a link produces no signal", () => {
  const result = inspectUrls("Salut, on se voit ce soir ?");
  assert.equal(result.level, "none");
  assert.deepEqual(result.signals, []);
  assert.deepEqual(result.links, []);
});

test("the official domain of a brand raises nothing", () => {
  const result = inspectUrls("Votre colis DHL: suivez-le sur https://www.dhl.com/fr");
  assert.equal(result.level, "none");
  assert.deepEqual(result.signals, []);
});

test("punycode is flagged: it hides non-Latin characters", () => {
  const result = inspectUrls("Colis bloqué: https://xn--dhl-9oa.com/pay");
  assert.equal(result.level, "dangerous");
  assert.ok(result.signals.includes("punycode"));
});

test("a raw IP address in the URL is flagged", () => {
  const result = inspectUrls("Payez ici http://45.13.220.9/pay");
  assert.equal(result.level, "dangerous");
  assert.deepEqual(result.signals, ["ip_host"]);
});

test("a site name before the @ is a disguise, not a destination", () => {
  const result = inspectUrls("https://dhl.com@evil-pay.top/login");
  assert.equal(result.level, "dangerous");
  assert.ok(result.signals.includes("credentials_in_url"));
});

test("a brand embedded in an unofficial domain is flagged", () => {
  const result = inspectUrls("DHL: votre colis, payez sur dhl-fee-secure.com");
  assert.equal(result.level, "dangerous");
  assert.ok(result.signals.includes("brand_in_unrelated_domain"));
});

test("a brand used as a subdomain of someone else's domain is flagged", () => {
  const result = inspectUrls("Verifiez votre compte DHL sur dhl.com.evil.top");
  assert.equal(result.level, "dangerous");
  assert.ok(result.signals.includes("brand_in_subdomain"));
});

test("a leet-substituted brand is detected as typosquatting", () => {
  const result = inspectUrls("Connexion: paypa1.com/secure");
  assert.equal(result.level, "dangerous");
  assert.ok(result.signals.includes("typosquatting"));
});

test("a cyrillic homoglyph is detected as typosquatting", () => {
  // "pаypal" with a Cyrillic "а" looks identical to the eye.
  const result = inspectUrls("Connexion: p\u0430ypal.com");
  assert.ok(result.signals.includes("typosquatting"));
});

test("a lure-word domain on a risky extension is dangerous", () => {
  const result = inspectUrls("Recharge: mtn-benin-cadeau.xyz");
  assert.equal(result.level, "dangerous");
  assert.ok(result.signals.includes("lure_words"));
  assert.ok(result.signals.includes("risky_tld"));
});

test("a lure-word domain alone stays suspicious, not dangerous", () => {
  const result = inspectUrls("Recharge: mtn-benin-cadeau.com");
  assert.equal(result.level, "suspicious");
  assert.deepEqual(result.signals, ["lure_words"]);
});

test("an ordinary commercial link raises nothing", () => {
  const result = inspectUrls("Votre facture: https://www.lemonde.fr/article");
  assert.equal(result.level, "none");
});

test("inspection never resolves anything: an unreachable host is judged the same", () => {
  // ".invalid" can never resolve; the verdict must still be produced.
  const result = inspectUrls("https://dhl-fee-secure.invalid/pay");
  assert.equal(result.level, "dangerous");
});

test("foldDomain maps leet digits and cyrillic lookalikes", () => {
  assert.equal(foldDomain("paypa1"), "paypal");
  assert.equal(foldDomain("p\u0430ypal"), "paypal");
  assert.equal(foldDomain("DHL"), "dhl");
});

test("levenshtein is exact below the bound and saturates above it", () => {
  assert.equal(levenshtein("paypal", "paypa1"), 1);
  assert.equal(levenshtein("paypal", "paypal"), 0);
  assert.equal(levenshtein("paypal", "zzzzzz", 2), 3);
});
