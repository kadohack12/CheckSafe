import { NextResponse } from "next/server";

import { MAX_MESSAGE_LENGTH } from "@/lib/constants";
import { normalizeText } from "@/lib/normalize";
import { RISK_LEVELS } from "@/lib/prompt";
import { getClientKey, reportLimiter } from "@/lib/rateLimit";
import { redactSensitiveData } from "@/lib/redact";
import { recordReport } from "@/lib/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_TRAPS = 5;
const MAX_TRAP_LENGTH = 80;

/**
 * Anonymous scam report.
 *
 * The user sends the message as analysed, so already masked by their browser.
 * The server masks it again: a client is never trusted to decide what is
 * personal.
 *
 * Nothing exploitable is returned: only a fingerprint, so the interface can say
 * "already reported" without exposing anything.
 */
export async function POST(request) {
  const clientKey = getClientKey(request.headers);
  const limit = reportLimiter.consume(clientKey);
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: "Too many reports from this connection. Please try again later.",
        retry_after_seconds: limit.retryAfterSeconds,
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(limit.retryAfterSeconds),
          "X-RateLimit-Limit": String(limit.limit),
          "X-RateLimit-Remaining": "0",
        },
      },
    );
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
      { error: "There is no message to report." },
      { status: 400 },
    );
  }

  if (rawMessage.length > MAX_MESSAGE_LENGTH) {
    return NextResponse.json(
      { error: "The message is too long to be reported." },
      { status: 413 },
    );
  }

  const riskLevel = RISK_LEVELS.includes(payload?.risk_level)
    ? payload.risk_level
    : "Undetermined";

  const traps = Array.isArray(payload?.detected_traps)
    ? payload.detected_traps
        .filter((trap) => typeof trap === "string" && trap.trim())
        .map((trap) => trap.trim().slice(0, MAX_TRAP_LENGTH))
        .slice(0, MAX_TRAPS)
    : [];

  // The enforcement point: mask again here, whatever the client sent.
  const redaction = redactSensitiveData(normalizeText(rawMessage));

  const report = await recordReport({
    text: redaction.text,
    riskLevel,
    traps,
    masked: redaction.total,
  });

  return NextResponse.json(
    {
      accepted: true,
      duplicate: report.duplicate,
      fingerprint: report.fingerprint,
    },
    { status: 202, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET() {
  return NextResponse.json(
    { error: "Use POST to report a scam." },
    { status: 405, headers: { Allow: "POST" } },
  );
}
