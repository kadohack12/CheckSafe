/**
 * Passive link inspection.
 *
 * HARD RULE: this module never resolves a hostname, never opens a connection
 * and never downloads anything. Every judgement comes from the string alone.
 * Following a scam link from our server would warn the attacker, expose the
 * infrastructure's IP and risk SSRF.
 *
 * What can be inferred without network:
 *   - punycode (xn--), which hides non-Latin characters in a domain;
 *   - a raw IP address in the URL;
 *   - credentials disguised before the @ ("https://dhl.com@evil.top");
 *   - edit distance to a registry brand (typosquatting);
 *   - a brand used as a subdomain of an unknown domain ("dhl.com.evil.top");
 *   - a brand name embedded in a domain that is not its own
 *     ("dhl-fee-secure.com");
 *   - a domain built from lure words ("mtn-benin-cadeau.com");
 *   - a high-abuse extension (.top, .xyz, .zip…).
 *
 * This is not proof. It is an extra signal, and it can only RAISE a verdict,
 * never lower it.
 */

import { extractLinks } from "./defang.js";
import { OFFICIAL_SITES } from "./officialSites.js";

/** Extensions with a very high abuse ratio compared to legitimate use. */
const RISKY_TLDS = new Set([
  "top", "xyz", "click", "link", "zip", "mov", "country", "gq", "tk", "ml",
  "cf", "ga", "work", "rest", "buzz", "icu", "cam", "sbs", "cfd", "lol",
  "autos", "monster", "quest",
]);

/** Words that have no business being in a legitimate domain. */
const LURE_WORDS = new Set([
  "secure", "securite", "security", "verify", "verification", "verifier",
  "confirm", "confirmer", "login", "signin", "account", "compte", "update",
  "refund", "remboursement", "rembourse", "bonus", "cadeau", "gift", "promo",
  "offer", "offre", "claim", "reclamer", "winner", "gagnant", "prize", "lot",
  "delivery", "livraison", "colis", "parcel", "payment", "paiement", "pay",
  "wallet", "portefeuille", "crypto", "bitcoin", "airtime", "recharge",
  "support", "service", "invoice", "facture", "impot", "amende", "fine",
  "restore", "unlock", "deblocage", "recovery", "recuperation",
]);

/**
 * Homoglyphs and "leet" substitutions seen in typosquats. Applied to domain
 * names ONLY, never to the message: rewriting legitimate Cyrillic text would
 * be a bug.
 */
const CONFUSABLES = {
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x",
  "і": "i", "ѕ": "s", "ј": "j", "ԁ": "d", "һ": "h", "ӏ": "l", "ԛ": "q",
  "α": "a", "ε": "e", "ι": "i", "κ": "k", "ν": "v", "ο": "o", "ρ": "p",
  "τ": "t", "υ": "u", "χ": "x",
  "0": "o", "1": "l", "3": "e", "4": "a", "5": "s",
};

/** Registry brands, with the token to look for in a domain. */
const BRANDS = OFFICIAL_SITES.map((site) => {
  const host = new URL(site.officialUrl).hostname.replace(/^www\./, "").toLowerCase();
  return {
    id: site.id,
    displayName: site.displayName,
    host,
    token: host.split(".")[0],
    pattern: site.pattern,
  };
});

const OFFICIAL_HOSTS = new Set(BRANDS.map((brand) => brand.host));

/** Folds a domain into a comparable form. */
export function foldDomain(value) {
  return String(value)
    .toLowerCase()
    .replace(/[\u0430-\u044f\u03b1-\u03c9\u0400-\u04ff]/g, (char) => CONFUSABLES[char] || char)
    .replace(/[01345]/g, (char) => CONFUSABLES[char] || char);
}

/**
 * Bounded edit distance: returns `max + 1` as soon as the answer cannot be
 * under the threshold, so the full matrix is never built for distant strings.
 */
export function levenshtein(a, b, max = Infinity) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;

  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost,
      );
      current.push(value);
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    previous = current;
  }
  return previous[b.length];
}

/** Parses a link found in the text, with or without a scheme. */
function parseLink(link) {
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(link) ? link : `https://${link}`;
  try {
    return new URL(candidate);
  } catch {
    return null;
  }
}

function isRawIp(host) {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

/**
 * Inspects a single link.
 *
 * @param {string} link
 * @param {Set<string>} mentionedBrandIds brands actually quoted in the message
 * @returns {{url: string, host: string, level: string, signals: Array<{id: string, detail: string}>}|null}
 */
function inspectLink(link, mentionedBrandIds) {
  const parsed = parseLink(link);
  if (!parsed) return null;

  const host = parsed.hostname.replace(/\.$/, "").toLowerCase();
  if (!host) return null;

  const bareHost = host.replace(/^www\./, "");
  if (OFFICIAL_HOSTS.has(bareHost)) {
    return { url: link, host: bareHost, level: "none", signals: [] };
  }

  const labels = bareHost.split(".").filter(Boolean);
  const tld = labels[labels.length - 1] || "";
  const sld = labels[labels.length - 2] || "";
  const foldedSld = foldDomain(sld);
  const signals = [];

  if (isRawIp(host)) {
    signals.push({ id: "ip_host", detail: host });
  }

  if (parsed.username || parsed.password) {
    // "https://dhl.com@evil.top": the real host is evil.top, everything before
    // the @ is only a visual decoy.
    signals.push({ id: "credentials_in_url", detail: `${parsed.username}@${bareHost}` });
  }

  if (labels.some((label) => label.startsWith("xn--"))) {
    signals.push({ id: "punycode", detail: bareHost });
  }

  if (RISKY_TLDS.has(tld)) {
    signals.push({ id: "risky_tld", detail: `.${tld}` });
  }

  // A raw IP has four dot-separated blocks; without this guard it would also be
  // reported as subdomain stacking.
  if (!isRawIp(host) && labels.length >= 4) {
    signals.push({ id: "many_subdomains", detail: bareHost });
  }

  const lureHits = sld.split("-").filter((word) => LURE_WORDS.has(word));
  if (lureHits.length > 0 && (sld.includes("-") || lureHits.length >= 2)) {
    signals.push({ id: "lure_words", detail: lureHits.join(", ") });
  }

  for (const brand of BRANDS) {
    const mentioned = mentionedBrandIds.has(brand.id);

    // Typosquatting: "paypa1" or "pаypal" (Cyrillic a) for "paypal".
    //
    // The comparison uses the folded form, but the inequality test uses the RAW
    // form: "paypa1" and "paypal" look different and fold to the same string,
    // which is exactly the fraud. A distance of 2 is only accepted on a long
    // enough token, otherwise "ample" would be reported as imitating "apple".
    if (sld !== brand.token && brand.token.length >= 4) {
      const distance = levenshtein(foldedSld, foldDomain(brand.token), 2);
      const tolerated = brand.token.length >= 6 ? 2 : 1;
      if (distance <= tolerated) {
        signals.push({ id: "typosquatting", detail: `${sld} ~ ${brand.token}` });
      }
    }

    if (!mentioned) continue;

    if (sld === brand.token) {
      // Same name, another extension: neither official nor necessarily hostile.
      signals.push({ id: "brand_other_tld", detail: `${sld}.${tld}` });
    } else if (
      sld.startsWith(`${brand.token}-`) ||
      sld.endsWith(`-${brand.token}`) ||
      (brand.token.length >= 4 && sld.includes(brand.token))
    ) {
      signals.push({ id: "brand_in_unrelated_domain", detail: `${sld}.${tld}` });
    } else if (labels.slice(0, -2).includes(brand.token)) {
      // Brand as a subdomain of a domain that does not belong to it.
      signals.push({ id: "brand_in_subdomain", detail: bareHost });
    }
  }

  const dangerous = new Set([
    "ip_host",
    "credentials_in_url",
    "punycode",
    "typosquatting",
    "brand_in_unrelated_domain",
    "brand_in_subdomain",
  ]);

  let level = "none";
  if (signals.some((signal) => dangerous.has(signal.id))) level = "dangerous";
  else if (signals.length > 0) level = "suspicious";

  // A lure-word domain on a risky extension has no reason to exist: treat it as
  // dangerous rather than merely suspicious.
  if (
    level === "suspicious" &&
    signals.some((signal) => signal.id === "lure_words") &&
    signals.some((signal) => signal.id === "risky_tld")
  ) {
    level = "dangerous";
  }

  return { url: link, host: bareHost, level, signals };
}

/**
 * Inspects every link of a message.
 *
 * @param {string} text
 * @returns {{level: "none"|"suspicious"|"dangerous", signals: string[], links: object[]}}
 */
export function inspectUrls(text) {
  const links = extractLinks(text);
  if (links.length === 0) return { level: "none", signals: [], links: [] };

  // Brand matching only runs for brands the message actually mentions; without
  // that, "free-stuff.com" would be read as an imitation of the brand "Free".
  const mentionedBrandIds = new Set(
    BRANDS.filter((brand) => brand.pattern.test(text)).map((brand) => brand.id),
  );

  const inspected = [];
  const signalIds = new Set();
  let level = "none";

  for (const link of links) {
    const result = inspectLink(link, mentionedBrandIds);
    if (!result) continue;
    inspected.push(result);
    for (const signal of result.signals) signalIds.add(signal.id);
    if (result.level === "dangerous") level = "dangerous";
    else if (result.level === "suspicious" && level === "none") level = "suspicious";
  }

  return { level, signals: [...signalIds], links: inspected };
}

const LABELS = {
  punycode: {
    fr: "Nom de domaine encodé (punycode)",
    en: "Encoded domain name (punycode)",
  },
  ip_host: {
    fr: "Lien vers une adresse IP brute",
    en: "Link to a raw IP address",
  },
  credentials_in_url: {
    fr: "Lien déguisé avec un nom de site avant l'arobase",
    en: "Link disguised with a site name before the @",
  },
  typosquatting: {
    fr: "Nom de domaine imitant une marque",
    en: "Domain name imitating a brand",
  },
  brand_in_subdomain: {
    fr: "Marque placée en sous-domaine d'un domaine inconnu",
    en: "Brand placed as a subdomain of an unknown domain",
  },
  brand_in_unrelated_domain: {
    fr: "Nom de marque intégré dans un domaine non officiel",
    en: "Brand name embedded in an unofficial domain",
  },
  brand_other_tld: {
    fr: "Marque utilisée sur une extension non vérifiée",
    en: "Brand name on an unverified domain extension",
  },
  lure_words: {
    fr: "Domaine construit avec des mots d'appât",
    en: "Domain built from lure words",
  },
  risky_tld: {
    fr: "Extension de domaine à forte proportion d'abus",
    en: "Domain extension with a high abuse rate",
  },
  many_subdomains: {
    fr: "Empilement de sous-domaines",
    en: "Excessive subdomain stacking",
  },
};

/**
 * Human-readable labels for signals, in the language of the message.
 * @param {string[]} signalIds
 * @param {"fr"|"en"} language
 * @returns {string[]}
 */
export function describeNetworkSignals(signalIds, language = "en") {
  const lang = language === "fr" ? "fr" : "en";
  return signalIds
    .filter((id) => LABELS[id])
    .map((id) => LABELS[id][lang]);
}
