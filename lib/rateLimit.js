/**
 * Per-client rate limiting.
 *
 * Why in memory: Vercel offers no shared store without provisioning Redis or
 * KV, and a limiter that depends on an unconfigured service protects nothing.
 * Each function instance therefore keeps its own counters. Accepted
 * consequence: the real ceiling is (instances × limit). It caps damage, it is
 * not an exact quota — for a hard global limit, use the Vercel firewall or a
 * shared Redis counter.
 *
 * Anti-bypass: the client address is never read from the first
 * `x-forwarded-for` entry, which the caller writes. We use `x-real-ip` (set by
 * the platform), then `x-vercel-forwarded-for`, then the LAST
 * `x-forwarded-for` entry, appended by the closest proxy. A request with no
 * address at all shares one bucket rather than getting a free pass.
 */

/** Cleans an address: whitespace, optional port, IPv6 brackets. */
function normalizeIp(value) {
  return String(value)
    .trim()
    .replace(/^\[([^\]]+)\](?::\d+)?$/, "$1")
    .replace(/^([\d.]+):\d+$/, "$1");
}

/**
 * Rate-limiting key for a request.
 * @param {Headers} headers
 * @returns {string}
 */
export function getClientKey(headers) {
  const real = headers?.get?.("x-real-ip");
  if (real) return normalizeIp(real);

  const vercel = headers?.get?.("x-vercel-forwarded-for");
  if (vercel) return normalizeIp(vercel.split(",").pop());

  const forwarded = headers?.get?.("x-forwarded-for");
  if (forwarded) {
    // The last hop is the one added by the proxy: it cannot be spoofed.
    return normalizeIp(forwarded.split(",").pop());
  }

  return "unknown";
}

/**
 * Builds a limiter with several windows (for example minute + hour).
 *
 * @param {{ windows: Array<{limit: number, windowMs: number}>, maxKeys?: number }} options
 * @returns {{ consume: (key: string, now?: number) => {allowed: boolean, remaining: number, retryAfterSeconds: number, limit: number, windowSeconds: number} }}
 */
export function createRateLimiter({ windows, maxKeys = 5000 }) {
  const longestWindow = Math.max(...windows.map((window) => window.windowMs));
  /** @type {Map<string, number[]>} ascending timestamps */
  const buckets = new Map();

  function prune(cutoff) {
    for (const [key, hits] of buckets) {
      if (hits.length === 0 || hits[hits.length - 1] <= cutoff) buckets.delete(key);
    }
    // Last resort: evict the oldest keys so memory stays bounded.
    if (buckets.size > maxKeys) {
      const excess = buckets.size - maxKeys;
      let removed = 0;
      for (const key of buckets.keys()) {
        if (removed >= excess) break;
        buckets.delete(key);
        removed += 1;
      }
    }
  }

  return {
    consume(key, now = Date.now()) {
      const cutoff = now - longestWindow;
      let hits = buckets.get(key);
      if (!hits) {
        hits = [];
        buckets.set(key, hits);
      }
      while (hits.length > 0 && hits[0] <= cutoff) hits.shift();

      for (const window of windows) {
        const since = now - window.windowMs;
        const inWindow = hits.filter((timestamp) => timestamp > since);
        if (inWindow.length >= window.limit) {
          return {
            allowed: false,
            remaining: 0,
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((inWindow[0] + window.windowMs - now) / 1000),
            ),
            limit: window.limit,
            windowSeconds: Math.round(window.windowMs / 1000),
          };
        }
      }

      hits.push(now);
      if (buckets.size > maxKeys) prune(cutoff);

      // Report the tightest window, the one the caller is closest to hitting.
      const tightest = windows.reduce(
        (worst, window) => {
          const used = hits.filter(
            (timestamp) => timestamp > now - window.windowMs,
          ).length;
          const remaining = window.limit - used;
          return remaining < worst.remaining
            ? {
                remaining,
                limit: window.limit,
                windowSeconds: Math.round(window.windowMs / 1000),
              }
            : worst;
        },
        {
          remaining: Infinity,
          limit: windows[0].limit,
          windowSeconds: Math.round(windows[0].windowMs / 1000),
        },
      );

      return { allowed: true, ...tightest, retryAfterSeconds: 0 };
    },
  };
}

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const MINUTE = 60_000;
const HOUR = 3_600_000;

/**
 * Limiter for the analysis route. Tunable through environment variables so a
 * public demo can be loosened without touching the code.
 */
export const analyzeLimiter = createRateLimiter({
  windows: [
    {
      limit: positiveInt(process.env.RATE_LIMIT_ANALYZE_PER_MINUTE, 10),
      windowMs: MINUTE,
    },
    {
      limit: positiveInt(process.env.RATE_LIMIT_ANALYZE_PER_HOUR, 60),
      windowMs: HOUR,
    },
  ],
});

/**
 * Limiter for reports: stricter, because a report written to a log does not
 * need to be frequent to be useful.
 */
export const reportLimiter = createRateLimiter({
  windows: [
    {
      limit: positiveInt(process.env.RATE_LIMIT_REPORT_PER_MINUTE, 3),
      windowMs: MINUTE,
    },
    {
      limit: positiveInt(process.env.RATE_LIMIT_REPORT_PER_HOUR, 20),
      windowMs: HOUR,
    },
  ],
});
