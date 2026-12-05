/**
 * Text normalisation, applied before any matching.
 *
 * An attacker can replace letters with visually identical characters to defeat
 * every pattern: "ＤＨＬ" and "ｃｏｄｅ" never match /\bdhl\b/i while looking
 * exactly like the expected text. NFKC folds those compatibility forms
 * (full-width, mathematical alphanumerics, ligatures) back to canonical ones.
 *
 * Zero-width and bidirectional control characters are removed too: they split
 * a keyword in two without changing its appearance. Non-breaking spaces become
 * ordinary spaces.
 *
 * Pure module, like redact.js: the browser and the server apply the exact same
 * transformation, otherwise highlighted excerpts would no longer line up with
 * the analysed text.
 *
 * Deliberate limit: NFKC does not unify homoglyphs across alphabets (a Cyrillic
 * "а" stays different from a Latin "a"). That case is handled where it matters,
 * on domain names, in urlInspect.js — rewriting a whole message through a
 * confusables table would corrupt legitimate Cyrillic or Greek text.
 */

const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\u00AD]/g;

/** Exotic spaces produced by some messaging clients. */
const ODD_SPACES = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g;

/**
 * @param {string} text
 * @returns {string} normalised text, never null
 */
export function normalizeText(text) {
  if (typeof text !== "string") return "";
  return text
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .replace(ODD_SPACES, " ")
    .replace(/\r\n?/g, "\n");
}

/**
 * True when normalisation actually changed the text. Reported in `meta` so an
 * evasion attempt is visible instead of silently succeeding.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function wasNormalized(text) {
  if (typeof text !== "string") return false;
  return normalizeText(text) !== text;
}
