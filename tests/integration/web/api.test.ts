import { afterEach, describe, expect, it } from "vitest";
import { ExecutionError } from "../../../packages/probes/src/index";
import { createApi } from "../../../apps/web/src/backend/api";
import { fixture } from "../../../tests/support/database";
import { authenticated } from "../../../tests/support/auth";
import { symmetricDecrypt } from "better-auth/crypto";
import { email, secret, key, password, origin } from "../../../tests/support/constants";
import { addMonitor } from "../../../tests/support/monitors";
import { createAuth } from "../../../packages/auth/src/index";
import { maintenance } from "../../../packages/db/src/schema";
const stores: ReturnType<typeof fixture>[] = [];
const setup = () => {
  const s = fixture();
  stores.push(s);
  return s;
};
afterEach(() => stores.splice(0).forEach((s) => s.sqlite.close()));
async function client(capacity = 20) {
  const store = setup(),
    { auth, cookie } = await authenticated(store);
  const rt = {
    store,
    auth,
    key,
    maxMonitors: capacity,
    origin: "http://localhost:3000",
    execute: async () => ({ ok: true, latency: 1, message: "OK", observedAt: Date.now() }),
  };
  const app = createApi(rt);
  return {
    store,
    app,
    rt,
    cookie,
    request: (path: string, method = "GET", data?: unknown) =>
      app.request("http://localhost:3000" + path, {
        method,
        headers: { cookie, origin: "http://localhost:3000", "content-type": "application/json" },
        ...(data ? { body: JSON.stringify(data) } : {}),
      }),
  };
}
describe("API/auth", () => {
  it("scopes keys without granting a session or leaking configuration", async () => {
    const { app, request, store, cookie } = await client();
    const monitor = await addMonitor(store);
    const path = "/api/v1/api-keys";
    const create = async (scopes: string[]) =>
      request(path, "POST", { name: "Reader", days: 30, scopes });
    expect((await create(["monitors:write"])).status).toBe(400);
    const response = await create(["monitors:read"]);
    expect(response.status).toBe(201);
    const { key, id } = (await response.json()) as { key: string; id: string };
    const read = (route: string, token = key, method = "GET") =>
      app.request(origin + "/api/v1/" + route, {
        method,
        headers: { authorization: "Bearer " + token, cookie, origin },
      });
    const inventory = await app.request("/api/v1/monitors", {
      headers: { authorization: "Bearer " + key },
    });
    expect(inventory.status).toBe(200);
    const data = (await inventory.json()) as { items: Record<string, unknown>[] };
    expect(data.items[0]?.id).toBe(monitor.id);
    expect(data.items[0]).not.toHaveProperty("message");
    expect(data.items[0]).not.toHaveProperty("config");
    const history = "monitors/" + monitor.id + "/history";
    expect((await read(history)).status).toBe(401);
    expect((await read("monitors", key, "POST")).status).toBe(403);
    for (const route of ["monitors/" + monitor.id, "channels", "api-keys", "settings"])
      expect((await read(route)).status).toBe(403);
    const other = (await (await create(["history:read", "incidents:read"])).json()) as {
      key: string;
    };
    expect((await read(history, other.key)).status).toBe(200);
    store.sqlite
      .prepare("INSERT INTO incidents(id,monitor_id,started_at,message) VALUES (?,?,?,?)")
      .run(crypto.randomUUID(), monitor.id, Date.now(), "private");
    const incidents = await read("incidents", other.key);
    expect(incidents.status).toBe(200);
    expect(await incidents.text()).not.toContain("private");
    const listed = await (await request(path)).text();
    const record = await store.db.query.apikey.findFirst();
    expect(record?.key === key).toBe(false);
    expect(listed.includes(key) || listed.includes(record!.key)).toBe(false);
    expect((await request(path + "/" + id, "DELETE")).status).toBe(200);
    expect((await read("monitors")).status).toBe(401);
    store.sqlite.exec("UPDATE apikey SET rate_limit_max = 1");
    expect((await read(history, other.key)).status).toBe(429);
    store.sqlite.exec("UPDATE apikey SET expires_at = 1");
    expect((await read(history, other.key)).status).toBe(401);
    expect((await request("/api/auth/api-key/create", "POST", {})).status).toBe(404);
  });
  it("requires a second factor after enrollment and consumes recovery codes once", async () => {
    const { request, app, rt, store } = await client();
    const setup = await request("/api/auth/two-factor/enable", "POST", { password });
    expect(setup.status).toBe(200);
    const { backupCodes } = (await setup.json()) as { backupCodes: string[] };
    const factor = (await store.db.query.twoFactor.findFirst())!;
    const secretValue = await symmetricDecrypt({ key: secret, data: factor.secret });
    const { code } = await rt.auth.api.generateTOTP({ body: { secret: secretValue } });
    expect((await request("/api/auth/two-factor/verify-totp", "POST", { code })).status).toBe(200);
    const cookies = (response: Response) =>
      response.headers
        .getSetCookie()
        .map((s) => s.split(";")[0])
        .join("; ");
    const login = async () => {
      const challenge = await app.request(origin + "/api/auth/sign-in/email", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      expect(await challenge.json()).toMatchObject({ twoFactorRedirect: true });
      const cookie = cookies(challenge);
      expect((await app.request("/api/v1/monitors", { headers: { cookie } })).status).toBe(401);
      return app.request(origin + "/api/auth/two-factor/verify-backup-code", {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify({ code: backupCodes[0] }),
      });
    };
    const recovered = await login();
    expect(recovered.status).toBe(200);
    expect(
      (await app.request("/api/v1/monitors", { headers: { cookie: cookies(recovered) } })).status,
    ).toBe(200);
    expect((await login()).ok).toBe(false);
    const disabled = await app.request(origin + "/api/auth/two-factor/disable", {
      method: "POST",
      headers: { origin, cookie: cookies(recovered), "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
    expect(disabled.status).toBe(200);
    expect((await store.db.query.user.findFirst())?.twoFactorEnabled).toBe(false);
  });
  it("requires a session for private data", async () => {
    const store = setup(),
      auth = createAuth(store.db, { secret, url: "http://localhost:3000", adminEmail: email });
    const app = createApi({
      store,
      auth,
      key,
      maxMonitors: 20,
      origin: "http://localhost:3000",
      execute: async () => {
        throw new Error();
      },
    });
    expect((await app.request("/api/v1/monitors")).status).toBe(401);
  });
  it("disables signup, OTP, and email recovery", async () => {
    const { request } = await client();
    for (const path of [
      "sign-up/email",
      "forget-password",
      "request-password-reset",
      "email-otp/send-verification-otp",
    ])
      expect((await request("/api/auth/" + path, "POST", {})).status).toBe(404);
  });
  it("creates monitors and enforces installation capacity", async () => {
    const { request } = await client(1);
    const response = await request("/api/v1/monitors", "POST", {
      name: "Example",
      url: "https://example.com",
    });
    expect(response.status).toBe(201);
    expect(
      (
        await request("/api/v1/monitors", "POST", {
          name: "Other",
          url: "https://other.example.com",
        })
      ).status,
    ).toBe(409);
    const list = (await (await request("/api/v1/monitors")).json()) as { items: unknown[] };
    expect(list.items).toHaveLength(1);
  });
  it("returns bounded field-specific errors without submitted values or record keys", async () => {
    const { request, store } = await client();
    for (const [input, path, message] of [
      [
        { type: "tls", host: "https://user:private-secret@good.badssl.com", port: 443 },
        ["host"],
        "Enter a hostname or IP address without a URL, port or credentials",
      ],
      [
        { type: "tls", host: "good.badssl.com", port: 443, tlsWarnDays: 2, tlsFailDays: 7 },
        ["tlsWarnDays"],
        "Warning threshold must be at least the failure threshold",
      ],
      [
        { url: "private-secret" },
        ["url"],
        "Enter a complete URL beginning with http:// or https://.",
      ],
      [
        { type: "http-json", jsonAssertions: [{ pointer: "private-secret", operator: "exists" }] },
        ["jsonAssertions", 0, "pointer"],
        "Use a JSON Pointer such as /status or /items/0/healthy (empty selects the root)",
      ],
      [
        { headers: { ["private-secret".repeat(12)]: "value-private-secret".repeat(200) } },
        ["headers"],
        "Use header names of 100 characters or fewer.",
      ],
      [
        { headers: { Authorization: "value-private-secret".repeat(200) } },
        ["headers"],
        "Use 2048 characters or fewer.",
      ],
    ] as const) {
      const response = await request("/api/v1/monitors", "POST", {
        name: "Validation",
        url: "https://example.com",
        ...input,
      });
      expect(response.status).toBe(400);
      const result = (await response.json()) as { error: { details: unknown[] } };
      expect(result).toMatchObject({
        error: {
          code: "VALIDATION",
          message: "Please correct the highlighted fields.",
          details: expect.arrayContaining([{ path, message }]),
        },
      });
      expect(JSON.stringify(result)).not.toContain("private-secret");
      expect(result.error.details.length).toBeLessThanOrEqual(20);
    }
    expect(await store.db.query.monitors.findMany()).toEqual([]);
    const provider = await request("/api/v1/channels", "POST", {
      name: "Private",
      type: "telegram",
      token: "provider-private-secret".repeat(40),
    });
    expect(provider.status).toBe(400);
    expect(await provider.text()).not.toContain("provider-private-secret");
    const strict = await request("/api/v1/agents", "POST", {
      name: "Agent",
      "unknown-private-secret": "value-private-secret",
    });
    expect(strict.status).toBe(400);
    expect(await strict.text()).not.toContain("private-secret");
  });
  it("locates provider, status-page and maintenance configuration failures", async () => {
    const { request } = await client();
    for (const [endpoint, input, field] of [
      ["channels", { name: "Telegram", type: "telegram" }, "token"],
      ["channels", { name: "Webhook", type: "webhook", url: "invalid" }, "url"],
      ["pages", { title: "Page", slug: "Invalid Slug", monitorIds: [] }, "slug"],
      [
        "maintenance",
        { title: "Window", startsAt: 20, endsAt: 10, monitorIds: [crypto.randomUUID()] },
        "endsAt",
      ],
    ] as const) {
      const response = await request(`/api/v1/${endpoint}`, "POST", input);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: {
          code: "VALIDATION",
          details: expect.arrayContaining([expect.objectContaining({ path: [field] })]),
        },
      });
    }
  });
  it("publishes only explicit public fields", async () => {
    const { request, app, store } = await client();
    const monitor = await addMonitor(store, { headers: { authorization: "super-secret" } });
    await request("/api/v1/pages", "POST", {
      slug: "services",
      title: "Services",
      published: true,
      monitorIds: [monitor.id],
    });
    const response = await app.request("/api/public/status/services"),
      text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain("super-secret");
    expect(text).not.toContain("example.com");
    expect(text).not.toContain("config");
  });
  it("does not expose unpublished status pages", async () => {
    const { request, app } = await client();
    await request("/api/v1/pages", "POST", { slug: "draft", title: "Draft", monitorIds: [] });
    expect((await app.request("/api/public/status/draft")).status).toBe(404);
  });
  it("rejects cross-origin mutations", async () => {
    const { app } = await client();
    expect(
      (
        await app.request("/api/v1/monitors", {
          method: "POST",
          headers: { origin: "https://evil.example" },
          body: "{}",
        })
      ).status,
    ).toBe(401);
  });
  it("accepts push latency/status, rate-limits ingestion, and revokes old tokens", async () => {
    const { request, app } = await client();
    const response = await request("/api/v1/monitors", "POST", { name: "Heartbeat", type: "push" });
    const created = (await response.json()) as { id: string; pushToken: string };
    expect(
      (await app.request("/api/push/" + created.pushToken + "?status=up&ping=12.5&msg=OK")).status,
    ).toBe(200);
    expect((await app.request("/api/push/" + created.pushToken)).status).toBe(429);
    expect(
      (await request("/api/v1/monitors/" + created.id + "/rotate-token", "POST", {})).status,
    ).toBe(200);
    expect((await app.request("/api/push/" + created.pushToken)).status).toBe(404);
  });
  it("bounds manual test checks and leaves scheduled state unchanged", async () => {
    const { request, store } = await client();
    const m = await addMonitor(store);
    for (let i = 0; i < 10; i++)
      expect((await request("/api/v1/monitors/" + m.id + "/test", "POST", {})).status).toBe(200);
    expect((await request("/api/v1/monitors/" + m.id + "/test", "POST", {})).status).toBe(429);
    const detail = (await (await request("/api/v1/monitors/" + m.id)).json()) as {
      lastChecked: number | null;
    };
    expect(detail.lastChecked).toBeNull();
  });
  it("returns actionable execution failures without marking the target down", async () => {
    const { request, store, rt } = await client();
    const monitor = await addMonitor(store);
    rt.execute = async () => {
      throw new ExecutionError("DNS policy lookup unavailable");
    };
    const response = await request("/api/v1/monitors/" + monitor.id + "/test", "POST");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: { code: "EXECUTION", message: "DNS policy lookup unavailable" },
    });
    const detail = (await (await request("/api/v1/monitors/" + monitor.id)).json()) as {
      status: string;
      lastChecked: number | null;
    };
    expect(detail.status).toBe("pending");
    expect(detail.lastChecked).toBeNull();
  });
  it("deletes a monitor through the authenticated API", async () => {
    const { request, app, store } = await client();
    app.onError((error) => {
      throw error;
    });
    const monitor = await addMonitor(store);
    expect((await request("/api/v1/monitors/" + monitor.id, "DELETE")).status).toBe(200);
    expect((await request("/api/v1/monitors/" + monitor.id)).status).toBe(404);
  });
  it("edits encrypted channel configuration without changing monitor routing", async () => {
    const { request, app, store } = await client();
    const initial = {
      name: "Ntfy",
      type: "ntfy",
      url: "https://ntfy.sh",
      topic: "old-topic",
      token: "private-token",
    };
    const created = await request("/api/v1/channels", "POST", initial);
    const { id } = (await created.json()) as { id: string };
    const monitor = await addMonitor(store, { channelIds: [id] });
    expect((await app.request("/api/v1/channels/" + id)).status).toBe(401);
    expect(
      (
        await app.request("/api/v1/channels/" + id, {
          method: "PUT",
          body: JSON.stringify(initial),
        })
      ).status,
    ).toBe(401);
    const detail = await request("/api/v1/channels/" + id);
    expect(detail.headers.get("cache-control")).toBe("no-store");
    expect(await detail.json()).toEqual({ id, config: initial });
    const updated = {
      ...initial,
      name: "Updated ntfy",
      url: "https://ntfy.sh/new-topic",
      topic: undefined,
    };
    expect((await request("/api/v1/channels/" + id, "PUT", updated)).status).toBe(200);
    expect(await (await request("/api/v1/channels/" + id)).json()).toEqual({
      id,
      config: { name: updated.name, type: updated.type, url: updated.url, token: updated.token },
    });
    expect(await (await request("/api/v1/channels")).text()).not.toContain("private-token");
    const stored = store.sqlite.prepare("SELECT config FROM channels WHERE id = ?").get(id) as {
      config: string;
    };
    expect(stored.config).not.toContain("private-token");
    expect(stored.config).not.toContain("new-topic");
    const monitorDetail = (await (await request("/api/v1/monitors/" + monitor.id)).json()) as {
      config: { channelIds: string[] };
    };
    expect(monitorDetail.config.channelIds).toEqual([id]);
    expect((await request("/api/v1/channels/" + id + "/test", "POST", {})).status).toBe(202);
    const deliveries = (await (await request("/api/v1/deliveries")).json()) as {
      items: { channelId: string; status: string }[];
    };
    expect(deliveries.items).toMatchObject([{ channelId: id, status: "pending" }]);
    expect((await request("/api/v1/channels/" + id, "PUT", { name: "" })).status).toBe(400);
    expect((await request("/api/v1/channels/missing")).status).toBe(404);
    expect((await request("/api/v1/channels/missing", "PUT", initial)).status).toBe(404);
    const spec = (await (await request("/api/v1/openapi.json")).json()) as {
      paths: Record<string, { put: { requestBody?: unknown } }>;
    };
    expect(spec.paths["/api/v1/channels/{id}"].put.requestBody).toBeDefined();
  });
  it("enforces the sole account in the database", async () => {
    const s = setup();
    await authenticated(s);
    expect(() =>
      s.sqlite
        .prepare(
          "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES('second','Second','other@example.com',0,0,0)",
        )
        .run(),
    ).toThrow("Only one administrator");
  });
});

describe("maintenance schedules API", () => {
  it("creates, edits, pauses and resumes recurring maintenance without pausing monitors", async () => {
    const { request, store } = await client();
    const monitor = await addMonitor(store);
    const recurrence = {
      timeZone: "UTC",
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      startTime: "00:00",
      durationMinutes: 1440,
      startDate: "2000-01-01",
      endDate: null,
    };
    const created = await request("/api/v1/maintenance", "POST", {
      title: "Daily",
      monitorIds: [monitor.id],
      recurrence,
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect(await (await request("/api/v1/maintenance")).json()).toMatchObject({
      items: [{ id, title: "Daily", recurrence, enabled: true, startsAt: null, endsAt: null }],
    });
    expect(await (await request("/api/v1/monitors/" + monitor.id)).json()).toMatchObject({
      status: "maintenance",
      paused: false,
    });
    expect((await request("/api/v1/maintenance/" + id, "PATCH", { enabled: false })).status).toBe(
      200,
    );
    expect(await (await request("/api/v1/monitors/" + monitor.id)).json()).toMatchObject({
      status: "pending",
      paused: false,
    });
    expect((await request("/api/v1/maintenance/" + id, "PATCH", { enabled: true })).status).toBe(
      200,
    );
    expect(await (await request("/api/v1/monitors/" + monitor.id)).json()).toMatchObject({
      status: "maintenance",
      paused: false,
    });
    expect(
      (
        await request("/api/v1/maintenance/" + id, "PUT", {
          title: "One off",
          monitorIds: [monitor.id],
          startsAt: 1,
          endsAt: 2,
        })
      ).status,
    ).toBe(200);
    expect(await (await request("/api/v1/maintenance")).json()).toMatchObject({
      items: [{ id, recurrence: null, startsAt: 1, endsAt: 2 }],
    });
    expect((await request("/api/v1/maintenance/" + id, "DELETE")).status).toBe(200);
    expect(await store.db.select().from(maintenance)).toHaveLength(0);
    expect(
      (
        await request("/api/v1/maintenance/" + id, "PUT", {
          title: "Missing",
          monitorIds: [monitor.id],
          recurrence,
        })
      ).status,
    ).toBe(404);
    expect((await request("/api/v1/maintenance/" + id, "PATCH", { enabled: true })).status).toBe(
      404,
    );
  });
  it("returns bounded inline errors for recurring fields without reflecting private inputs", async () => {
    const { request } = await client();
    const response = await request("/api/v1/maintenance", "POST", {
      title: "Bad",
      monitorIds: [crypto.randomUUID()],
      recurrence: {
        timeZone: "private-secret",
        weekdays: [],
        startTime: "02:00",
        durationMinutes: 60,
        startDate: "2026-11-07",
        endDate: "2026-11-06",
      },
    });
    expect(response.status).toBe(400);
    const result = await response.json();
    expect(result).toMatchObject({
      error: {
        code: "VALIDATION",
        details: expect.arrayContaining([
          expect.objectContaining({ path: ["recurrence", "timeZone"] }),
          expect.objectContaining({ path: ["recurrence", "weekdays"] }),
          expect.objectContaining({ path: ["recurrence", "endDate"] }),
        ]),
      },
    });
    expect(JSON.stringify(result)).not.toContain("private-secret");
  });
  it("atomically bounds the inventory at 100 across concurrent creates", async () => {
    const { request, store } = await client();
    await store.db
      .insert(maintenance)
      .values(
        Array.from({ length: 99 }, (_, i) => ({
          id: crypto.randomUUID(),
          title: "Window " + i,
          startsAt: 1,
          endsAt: 2,
          monitorIds: [crypto.randomUUID()],
        })),
      )
      .run();
    const input = { title: "Last slot", startsAt: 1, endsAt: 2, monitorIds: [crypto.randomUUID()] };
    const results = await Promise.all([
      request("/api/v1/maintenance", "POST", input),
      request("/api/v1/maintenance", "POST", input),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await store.db.select().from(maintenance)).toHaveLength(100);
    expect(
      ((await (await request("/api/v1/maintenance")).json()) as { items: unknown[] }).items,
    ).toHaveLength(100);
  });
});

it("documents the maintenance pause body separately from full replacement in OpenAPI", async () => {
  const { request } = await client();
  const response = await request("/api/v1/openapi.json");
  expect(response.status).toBe(200);
  const document = (await response.json()) as {
    paths: Record<
      string,
      Record<string, { requestBody: { content: Record<string, { schema: unknown }> } }>
    >;
  };
  expect(
    document.paths["/api/v1/maintenance/{id}"]!.patch!.requestBody.content["application/json"]!
      .schema,
  ).toMatchObject({
    properties: { enabled: { type: "boolean" } },
    required: ["enabled"],
    additionalProperties: false,
  });
});
