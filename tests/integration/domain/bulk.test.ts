import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { fixture } from "../../support/database";
import { addMonitor } from "../../support/monitors";
import { authenticated } from "../../support/auth";
import { key, origin } from "../../support/constants";
import { monitors } from "../../../packages/db/src/index";
import { bulkPauseMonitors, commitObservation } from "../../../packages/domain/src/index";
import { createApi } from "../../../apps/web/src/backend/api";
let store: ReturnType<typeof fixture>;
beforeEach(() => {
  store = fixture();
});
afterEach(() => store.sqlite.close());
it("changes selected monitors atomically, preserves config/assignment and invalidates old leases", async () => {
  const a = await addMonitor(store),
    b = await addMonitor(store),
    other = await addMonitor(store);
  await store.db
    .update(monitors)
    .set({ lease: "old", leaseUntil: Date.now() + 50000, nextCheck: 99999 })
    .where(eq(monitors.id, a.id))
    .run();
  expect(await bulkPauseMonitors(store, { monitorIds: [a.id, b.id], paused: true })).toBe(true);
  const rows = await store.db.select().from(monitors);
  expect(rows.find((m) => m.id === a.id)).toMatchObject({
    paused: true,
    config: a.config,
    agentId: a.agentId,
    lease: null,
    leaseUntil: 0,
    nextCheck: 0,
    version: a.version + 1,
  });
  expect(rows.find((m) => m.id === other.id)!.paused).toBe(false);
  expect(
    await commitObservation(
      store,
      a,
      "old",
      Date.now(),
      { ok: false, latency: 1, message: "late", observedAt: Date.now() },
      key,
    ),
  ).toBe(false);
  expect(await bulkPauseMonitors(store, { monitorIds: [a.id, b.id], paused: false })).toBe(true);
  expect((await store.db.select().from(monitors).where(eq(monitors.id, a.id)).get())!.paused).toBe(
    false,
  );
});
it("makes no partial changes when any selected monitor was deleted", async () => {
  const a = await addMonitor(store);
  expect(
    await bulkPauseMonitors(store, { monitorIds: [a.id, crypto.randomUUID()], paused: true }),
  ).toBe(false);
  expect(await store.db.select().from(monitors).get()).toMatchObject({
    paused: false,
    version: a.version,
  });
});
it("groups only selected monitors without disturbing checks or partially moving deleted selections", async () => {
  const { auth, cookie } = await authenticated(store),
    a = await addMonitor(store),
    b = await addMonitor(store);
  const app = createApi({ store, auth, key, origin, maxMonitors: 20, execute: vi.fn() });
  const move = (groupName: string | null, monitorIds = [a.id]) =>
    app.request(origin + "/api/v1/monitors/bulk-group", {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ monitorIds, groupName }),
    });
  for (const name of ["  ", "x".repeat(61), "a\nb"]) expect((await move(name)).status).toBe(400);
  expect((await move("  API  ")).status).toBe(200);
  expect((await move("Other", [a.id, crypto.randomUUID()])).status).toBe(409);
  expect(await store.db.select().from(monitors).where(eq(monitors.id, a.id)).get()).toEqual({
    ...a,
    groupName: "API",
  });
  expect(await store.db.select().from(monitors).where(eq(monitors.id, b.id)).get()).toEqual(b);
  expect((await move(null)).status).toBe(200);
  expect(await store.db.select().from(monitors).where(eq(monitors.id, a.id)).get()).toEqual(a);
});
it("flags incomplete inventory for group health only above the page limit", async () => {
  const { auth, cookie } = await authenticated(store);
  const app = createApi({ store, auth, key, origin, maxMonitors: 101, execute: vi.fn() });
  const list = async () =>
    (await (await app.request(origin + "/api/v1/monitors", { headers: { cookie } })).json()) as {
      items: unknown[];
      truncated?: boolean;
    };
  for (let i = 0; i < 100; i++) await addMonitor(store);
  expect((await list()).truncated).toBeUndefined();
  await addMonitor(store);
  const page = await list();
  expect(page.items).toHaveLength(100);
  expect(page.truncated).toBe(true);
});
it("requires session/Origin, validates body and exposes the action schema", async () => {
  const { auth, cookie } = await authenticated(store),
    a = await addMonitor(store);
  const app = createApi({ store, auth, key, origin, maxMonitors: 20, execute: vi.fn() });
  const request = (body: unknown, headers: Record<string, string> = { cookie, origin }) =>
    app.request(origin + "/api/v1/monitors/bulk-pause", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const data = { monitorIds: [a.id], paused: true };
  expect((await request(data, {})).status).toBe(401);
  expect((await request(data, { cookie, origin: "https://elsewhere.example" })).status).toBe(403);
  expect((await request({ monitorIds: [], paused: true })).status).toBe(400);
  expect((await request({ monitorIds: [a.id, crypto.randomUUID()], paused: true })).status).toBe(
    409,
  );
  expect(await (await request(data)).json()).toMatchObject({ ok: true, updated: 1 });
  const openapi = (await (
    await app.request(origin + "/api/v1/openapi.json", { headers: { cookie } })
  ).json()) as { paths: Record<string, unknown> };
  expect(JSON.stringify(openapi.paths["/api/v1/monitors/bulk-pause"])).toContain("monitorIds");
});
