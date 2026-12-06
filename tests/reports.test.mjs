/**
 * Anonymous-report tests.
 *
 * The promise made to the user is narrow and must hold exactly: a report
 * carries the masked text, never the raw one, and the same message reported
 * twice is stored once.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { redactSensitiveData } from "../lib/redact.js";
import { fingerprint, recordReport } from "../lib/reports.js";

/** Runs `fn` while capturing console.log lines. */
async function captureLogs(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    await fn();
  } finally {
    console.log = original;
  }
  return lines;
}

test("the fingerprint is short, stable and does not contain the text", () => {
  const text = "Payez [AMOUNT] sur dhl-fee-secure[.]com";
  const first = fingerprint(text);
  assert.equal(first, fingerprint(text));
  assert.match(first, /^[0-9a-f]{16}$/);
  assert.ok(!first.includes("dhl"));
});

test("two different messages get different fingerprints", () => {
  assert.notEqual(fingerprint("message A"), fingerprint("message B"));
});

test("a report stores the masked text and nothing else", async () => {
  const raw = "URGENT: payez 480 EUR au +33 6 12 34 56 78 sur evil.top";
  const { text } = redactSensitiveData(raw);

  const lines = await captureLogs(async () => {
    await recordReport({
      text,
      riskLevel: "Very dangerous",
      traps: ["Payment requested through a link"],
      masked: 2,
    });
  });

  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0].replace("[CheckSafe][report] ", ""));

  assert.equal(record.message, text);
  assert.ok(!record.message.includes("+33"));
  assert.ok(!record.message.includes("480"));
  assert.ok(record.message.includes("[AMOUNT]"));
  assert.ok(record.message.includes("[PHONE]"));
  assert.equal(record.risk_level, "Very dangerous");
  assert.equal(record.masked, 2);
  assert.equal(record.chars, text.length);
  assert.match(record.fingerprint, /^[0-9a-f]{16}$/);
});

test("the same message reported twice is stored once", async () => {
  const text = "Votre colis est bloque, confirmez ici";
  let first;
  let second;

  const lines = await captureLogs(async () => {
    first = await recordReport({ text, riskLevel: "Suspicious", traps: [], masked: 0 });
    second = await recordReport({ text, riskLevel: "Suspicious", traps: [], masked: 0 });
  });

  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(first.fingerprint, second.fingerprint);
  assert.equal(lines.length, 1);
});

test("a webhook that fails never makes the report fail", async () => {
  const previous = process.env.REPORT_WEBHOOK_URL;
  // Port 9 on localhost is closed: the forward must fail fast and be swallowed.
  process.env.REPORT_WEBHOOK_URL = "http://127.0.0.1:9/hook";

  try {
    const result = await recordReport({
      text: `webhook failure probe ${Date.now()}`,
      riskLevel: "Suspicious",
      traps: [],
      masked: 0,
    });
    assert.equal(result.forwarded, false);
    assert.match(result.fingerprint, /^[0-9a-f]{16}$/);
  } finally {
    if (previous === undefined) delete process.env.REPORT_WEBHOOK_URL;
    else process.env.REPORT_WEBHOOK_URL = previous;
  }
});
