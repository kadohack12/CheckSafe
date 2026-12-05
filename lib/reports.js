/**
 * Anonymous reports.
 *
 * What the user sends: the message ALREADY masked by redact.js, the verdict and
 * the detected traps. Nothing else. The server masks again anyway — a direct
 * API call must not be able to bypass the filter.
 *
 * Where reports go: into the function's structured log (one JSON line per
 * report), and to `REPORT_WEBHOOK_URL` when it is configured. Deliberately
 * modest: this is the first floor of a scam knowledge base, not a store of
 * personal data.
 *
 * Fingerprint: truncated SHA-256 of the masked text. It deduplicates reports
 * without ever using the text itself as a key.
 */

import { createHash } from "node:crypto";

/** In-memory deduplication window. */
const SEEN_LIMIT = 500;
/** @type {Set<string>} */
const seen = new Set();

/** Maximum time given to the webhook: it must never hold the response. */
const WEBHOOK_TIMEOUT_MS = 3000;

/**
 * @param {string} text already masked text
 * @returns {string} short, stable, non-reversible fingerprint
 */
export function fingerprint(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex").slice(0, 16);
}

function remember(key) {
  if (seen.has(key)) return true;
  seen.add(key);
  if (seen.size > SEEN_LIMIT) {
    // A Set keeps insertion order: drop the oldest entry.
    const oldest = seen.values().next().value;
    seen.delete(oldest);
  }
  return false;
}

async function forward(record) {
  const endpoint = process.env.REPORT_WEBHOOK_URL;
  if (!endpoint) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(record),
      signal: controller.signal,
    });
    return response.ok;
  } catch (error) {
    // A failing webhook must never make a report fail.
    console.error("[CheckSafe] report webhook failed:", error?.message || error);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Records a report.
 *
 * @param {object} input
 * @param {string} input.text already masked message
 * @param {string} input.riskLevel verdict shown to the user
 * @param {string[]} input.traps detected techniques
 * @param {number} input.masked number of masked items
 * @returns {Promise<{fingerprint: string, duplicate: boolean, forwarded: boolean}>}
 */
export async function recordReport({ text, riskLevel, traps, masked }) {
  const key = fingerprint(text);
  const duplicate = remember(key);

  const record = {
    received_at: new Date().toISOString(),
    fingerprint: key,
    risk_level: riskLevel,
    detected_traps: traps,
    masked,
    chars: String(text).length,
    // Masked text: no personal data should remain here. It was produced by the
    // server, not declared by the client.
    message: text,
  };

  if (!duplicate) {
    // Structured log: one JSON line per report, exportable without a database.
    console.log(`[CheckSafe][report] ${JSON.stringify(record)}`);
  }

  const forwarded = duplicate ? false : await forward(record);

  return { fingerprint: key, duplicate, forwarded };
}
