import { expect, it } from "vitest";
import { normalizeApiRequest } from "./request";
it("normalizes native requests without changing their URL or method", () => {
  const request = new Request("http://localhost/api/health");
  expect(normalizeApiRequest(request).url).toBe(request.url);
  expect(normalizeApiRequest(request).method).toBe("GET");
});
it("normalizes foreign fetch requests using their URL rather than their object identity", async () => {
  const request = {
    url: "http://localhost/api/v1/monitors/id",
    method: "DELETE",
    headers: new Headers({ cookie: "test-session" }),
    signal: new AbortController().signal,
    body: new ReadableStream({
      start(controller) {
        controller.close();
      },
    }),
  } as unknown as Request;
  const normalized = normalizeApiRequest(request);
  expect(normalized).toBeInstanceOf(Request);
  expect(normalized.method).toBe("DELETE");
  expect(normalized.headers.get("cookie")).toBe("test-session");
  expect(await normalized.text()).toBe("");
});
it("retains streamed JSON on foreign requests", async () => {
  const request = {
    url: "http://localhost/api/v1/monitors",
    method: "POST",
    headers: new Headers({ "content-type": "application/json" }),
    signal: new AbortController().signal,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"name":"Test"}'));
        controller.close();
      },
    }),
  } as unknown as Request;
  expect(await normalizeApiRequest(request).json()).toEqual({ name: "Test" });
});
