/**
 * Rate-limiting tests.
 *
 * Two properties matter here: the limiter must actually refuse, and it must not
 * be bypassable by writing a fake `x-forwarded-for` header.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { createRateLimiter, getClientKey } from "../lib/rateLimit.js";

const MINUTE = 60_000;

function limiter(limit = 2, windowMs = MINUTE) {
  return createRateLimiter({ windows: [{ limit, windowMs }] });
}

test("allows requests up to the limit, then refuses", () => {
  const limit = limiter(2);
  assert.equal(limit.consume("1.2.3.4", 1_000).allowed, true);
  assert.equal(limit.consume("1.2.3.4", 2_000).allowed, true);
  const refused = limit.consume("1.2.3.4", 3_000);
  assert.equal(refused.allowed, false);
  assert.equal(refused.remaining, 0);
  assert.ok(refused.retryAfterSeconds > 0);
});

test("the window slides: the first hit expires", () => {
  const limit = limiter(1, 1_000);
  assert.equal(limit.consume("k", 1_000).allowed, true);
  assert.equal(limit.consume("k", 1_500).allowed, false);
  assert.equal(limit.consume("k", 2_100).allowed, true);
});

test("clients are counted separately", () => {
  const limit = limiter(1);
  assert.equal(limit.consume("a", 1_000).allowed, true);
  assert.equal(limit.consume("b", 1_000).allowed, true);
  assert.equal(limit.consume("a", 1_100).allowed, false);
});

test("the strictest window wins", () => {
  const limit = createRateLimiter({
    windows: [
      { limit: 10, windowMs: MINUTE },
      { limit: 2, windowMs: 3_600_000 },
    ],
  });
  assert.equal(limit.consume("k", 1_000).allowed, true);
  assert.equal(limit.consume("k", 2_000).allowed, true);
  const refused = limit.consume("k", 3_000);
  assert.equal(refused.allowed, false);
  assert.equal(refused.limit, 2);
});

test("the remaining count reflects the tightest window", () => {
  const limit = createRateLimiter({
    windows: [
      { limit: 5, windowMs: MINUTE },
      { limit: 2, windowMs: 3_600_000 },
    ],
  });
  assert.equal(limit.consume("k", 1_000).remaining, 1);
});

test("x-real-ip takes priority over a client-written x-forwarded-for", () => {
  const headers = new Headers({
    "x-real-ip": "9.9.9.9",
    "x-forwarded-for": "1.1.1.1",
  });
  assert.equal(getClientKey(headers), "9.9.9.9");
});

test("the last x-forwarded-for entry is used, not the first", () => {
  // The first entry is written by the caller and can be anything; the last is
  // appended by the closest proxy.
  const headers = new Headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" });
  assert.equal(getClientKey(headers), "2.2.2.2");
});

test("a port or IPv6 brackets are stripped from the key", () => {
  assert.equal(getClientKey(new Headers({ "x-real-ip": "9.9.9.9:443" })), "9.9.9.9");
  assert.equal(getClientKey(new Headers({ "x-real-ip": "[::1]:3000" })), "::1");
});

test("a request with no address shares one bucket instead of bypassing", () => {
  assert.equal(getClientKey(new Headers()), "unknown");
});
