import { NextResponse } from "next/server";

import { analyzeMessage, buildPublicResult } from "@/lib/analyze";
import { MAX_MESSAGE_LENGTH } from "@/lib/constants";
import { normalizeText, wasNormalized } from "@/lib/normalize";
import { analyzeLimiter, getClientKey } from "@/lib/rateLimit";
import { redactSensitiveData } from "@/lib/redact";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Worst case is bounded by the per-provider budgets plus overhead.

const MAX_DIAGNOSTIC_LENGTH = 160;

/**
 * Raw body ceiling. The business limit is 4,000 characters, about 16 KB in
 * UTF-8; 64 KB leaves room for a wrapped JSON envelope without ever parsing
 * several megabytes before saying no.
 */
const MAX_BODY_BYTES = 64 * 1024;

function tooManyRequests(limit) {
  return NextResponse.json(
    {
      error:
        "Too many requests from this connection. Please wait a moment and try again.",
      retry_after_seconds: limit.retryAfterSeconds,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(limit.retryAfterSeconds),
        "X-RateLimit-Limit": String(limit.limit),
        "X-RateLimit-Remaining": "0",
        "Cache-Control": "no-store",
      },
    },
  );
}

export async function POST(request) {
  // Per-client limiting, before the body is read: a refused request must cost
  // neither JSON parsing nor a model call.
  const clientKey = getClientKey(request.headers);
  const limit = analyzeLimiter.consume(clientKey);
  if (!limit.allowed) {
    console.log(
      `[CheckSafe] rate limited ${clientKey} (${limit.limit} per ${limit.windowSeconds}s)`,
    );
    return tooManyRequests(limit);
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return NextResponse.json(
      { error: "The request body is too large." },
      { status: 413 },
    );
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { error: "The request body must be valid JSON." },
      { status: 400 },
    );
  }

  const rawMessage =
    typeof payload?.message === "string" ? payload.message.trim() : "";

  if (!rawMessage) {
    return NextResponse.json(
      { error: "Please paste the message you want to check." },
      { status: 400 },
    );
  }

  if (rawMessage.length > MAX_MESSAGE_LENGTH) {
    return NextResponse.json(
      {
        error: `The message is too long (${rawMessage.length} characters). The limit is ${MAX_MESSAGE_LENGTH}.`,
      },
      { status: 413 },
    );
  }

  const startedAt = Date.now();

  // NFKC first: "ＤＨＬ" or "ｃｏｄｅ" in full-width characters must become
  // "DHL" and "code" BEFORE any detection pattern runs, otherwise the analysis
  // simply sees nothing.
  const message = normalizeText(rawMessage);

  // Redaction runs again here. The browser already masks the message, but the
  // API is public and can be called directly, so the server is the real
  // enforcement point rather than a second opinion.
  const redaction = redactSensitiveData(message);

  try {
    const { result, provider, attempts, local, network } = await analyzeMessage(
      redaction.text,
    );

    // Deliberately log metadata only, never the message itself: the content
    // may contain personal or financial details.
    console.log(
      `[CheckSafe] analysed ${message.length} chars in ${Date.now() - startedAt} ms (provider=${provider ?? "local-rules"}, masked=${redaction.total}, network=${network?.level ?? "none"})`,
    );

    const publicResult = buildPublicResult(result, redaction.text);

    return NextResponse.json(
      {
        ...publicResult,
        meta: {
          provider,
          // "degraded" means the answer came from the rules engine, not a model.
          degraded: provider === null,
          local_rules: local?.matched_rules || [],
          provider_errors: attempts.map((entry) =>
            entry.slice(0, MAX_DIAGNOSTIC_LENGTH),
          ),
          duration_ms: Date.now() - startedAt,
          masked: redaction.total,
          // Signals raised by the passive link inspection. Purely diagnostic:
          // they only ever raise the verdict, never lower it.
          network_signals: network?.signals || [],
          network_level: network?.level || "none",
          // True when NFKC or the invisible-character cleanup changed the text,
          // which is itself a sign that someone tried to evade detection.
          normalized: wasNormalized(rawMessage),
        },
      },
      {
        headers: {
          "X-RateLimit-Limit": String(limit.limit),
          "X-RateLimit-Remaining": String(limit.remaining),
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error) {
    console.error("[CheckSafe] unexpected error:", error?.message || error);
    return NextResponse.json(
      { error: "Something unexpected happened during the analysis." },
      { status: 500 },
    );
  }
}

export async function GET() {
  return NextResponse.json(
    { error: "Use POST to analyse a message." },
    { status: 405, headers: { Allow: "POST" } },
  );
}
