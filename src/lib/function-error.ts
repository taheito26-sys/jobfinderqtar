/**
 * Supabase FunctionsHttpError only exposes a generic message such as
 * "Edge Function returned a non-2xx status code". The real reason is in the
 * response body, so parse it before showing the error to the user.
 */
export interface FunctionErrorDetails {
  message: string;
  code?: string;
  status?: number;
}

const GENERIC_MESSAGES = new Set([
  "Edge Function returned a non-2xx status code",
  "Failed to send a request to the Edge Function",
]);

function asMessage(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (typeof obj.message === "string" && obj.message.trim()) return obj.message.trim();
    if (typeof obj.error === "string" && obj.error.trim()) return obj.error.trim();
  }
  return undefined;
}

export async function getFunctionErrorDetails(error: unknown): Promise<FunctionErrorDetails> {
  const err = (error || {}) as any;
  const status: number | undefined = err?.context?.status ?? err?.status;
  let body: any = null;

  const context = err?.context;
  if (context && typeof context.clone === "function") {
    try {
      body = await context.clone().json();
    } catch {
      try {
        const text = await context.clone().text();
        body = text ? { error: text } : null;
      } catch {
        body = null;
      }
    }
  } else if (context && typeof context.json === "function") {
    try {
      body = await context.json();
    } catch {
      body = null;
    }
  }

  const bodyMessage = asMessage(body?.error) || asMessage(body?.message) || asMessage(body);
  const code = typeof body?.code === "string" ? body.code : err?.code;
  const original = asMessage(err?.message);
  const message = bodyMessage
    || (original && !GENERIC_MESSAGES.has(original) ? original : undefined)
    || (status === 401
      ? "Your session expired. Please sign in again."
      : status === 546
        ? "The AI provider took too long to respond. Please try again."
        : status === 429
          ? "Too many requests. Please wait a moment and try again."
          : "Something went wrong. Please try again.");

  return { message, code, status };
}

export function isMissingAiKey(details: FunctionErrorDetails): boolean {
  return details.code === "ai_key_missing"
    || /api key is not configured/i.test(details.message);
}
