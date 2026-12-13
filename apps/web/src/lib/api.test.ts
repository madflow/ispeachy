import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, fieldError, parseHeaders } from "./api";

afterEach(() => vi.unstubAllGlobals());
describe("form API errors", () => {
  it("preserves safe validation details and HTTP error codes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: "VALIDATION",
              message: "Please correct the highlighted fields.",
              details: [
                { path: ["jsonAssertions", 1, "value"], message: "Choose a scalar value." },
              ],
            },
          }),
          { status: 400 },
        ),
      ),
    );
    await expect(api("/api/v1/monitors")).rejects.toMatchObject({
      name: "ApiError",
      code: "VALIDATION",
      details: [{ path: ["jsonAssertions", 1, "value"], message: "Choose a scalar value." }],
    });
  });
  it("ignores malformed or excessive detail metadata", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: "VALIDATION",
              message: "Check input",
              details: [
                null,
                {},
                { path: "not-an-array", message: "bad" },
                { path: ["a".repeat(500)], message: "bad" },
                { path: ["name"], message: {} },
                ...Array.from({ length: 30 }, () => ({ path: ["name"], message: "Check name" })),
              ],
            },
          }),
          { status: 400 },
        ),
      ),
    );
    try {
      await api("/api/v1/monitors");
      throw new Error("Expected rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).details).toHaveLength(20);
    }
  });
  it("keeps non-validation failures at form level", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ error: { code: "CONFLICT", message: "Reload and retry" } }),
            { status: 409 },
          ),
        ),
    );
    await expect(api("/api/v1/monitors")).rejects.toMatchObject({
      message: "Reload and retry",
      code: "CONFLICT",
      details: [],
    });
    expect(fieldError(["headers"], "Check headers").details).toEqual([
      { path: ["headers"], message: "Check headers" },
    ]);
  });
  it.each([
    '{"Authorization":"do-not-echo"',
    "null",
    "[]",
    '"private-secret"',
    '{"X-Secret":false}',
    '{"X-Secret":{}}',
  ])("rejects malformed header drafts without echoing the input (%s)", (text) => {
    try {
      parseHeaders(text);
      throw new Error("Expected rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({
        code: "VALIDATION",
        details: [
          { path: ["headers"], message: "Enter headers as a JSON object with text values." },
        ],
      });
      expect(JSON.stringify(error)).not.toMatch(/do-not-echo|private-secret|X-Secret/);
    }
  });
  it.each([
    new Response("private-response-secret", { status: 500 }),
    new Response("null", { status: 500 }),
  ])("handles unreadable and unstructured responses without parser excerpts", async (response) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    await expect(api("/api/v1/monitors")).rejects.toBeInstanceOf(ApiError);
  });
  it("does not expose non-JSON response text in errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("private-response-secret", { status: 500 })),
    );
    await expect(api("/api/v1/monitors")).rejects.toMatchObject({
      message: "The server returned an unreadable response. Try again.",
      details: [],
    });
  });
  it("preserves valid headers without changing their values", () => {
    expect(
      parseHeaders('{"Authorization":"Bearer private-secret","Accept":"application/json"}'),
    ).toEqual({ Authorization: "Bearer private-secret", Accept: "application/json" });
  });
});
