import { describe, expect, it } from "vitest";
import { getFunctionErrorDetails, isMissingAiKey } from "@/lib/function-error";

function httpError(body: unknown, status: number) {
  return {
    message: "Edge Function returned a non-2xx status code",
    context: new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  };
}

describe("getFunctionErrorDetails", () => {
  it("extracts the real message and code from the response body", async () => {
    const details = await getFunctionErrorDetails(httpError({
      error: "OpenAI API key is not configured. Add it in Settings → AI Provider.",
      code: "ai_key_missing",
    }, 400));

    expect(details.message).toContain("OpenAI API key is not configured");
    expect(details.code).toBe("ai_key_missing");
    expect(details.status).toBe(400);
    expect(isMissingAiKey(details)).toBe(true);
  });

  it("keeps a useful non-generic error message", async () => {
    const details = await getFunctionErrorDetails(new Error("Network unavailable"));
    expect(details.message).toBe("Network unavailable");
    expect(isMissingAiKey(details)).toBe(false);
  });

  it("maps auth and timeout statuses to actionable text", async () => {
    const auth = await getFunctionErrorDetails({ status: 401 });
    const timeout = await getFunctionErrorDetails({ status: 546 });
    expect(auth.message).toContain("session expired");
    expect(timeout.message).toContain("took too long");
  });
});
