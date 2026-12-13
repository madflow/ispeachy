import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { fixture } from "../../support/database";
import { addMonitor } from "../../support/monitors";
import { key, origin, secret, email } from "../../support/constants";
import { authenticated } from "../../support/auth";
import {
  monitors,
  monitorDependencies,
  channels,
  outbox,
  maintenance,
  incidents,
  checkBuckets,
} from "../../../packages/db/src/index";
import {
  replaceDependencies,
  dependenciesFor,
  seal,
  schedule,
} from "../../../packages/domain/src/index";
import { dispatch } from "../../../apps/web/src/backend/jobs";
import { createApi } from "../../../apps/web/src/backend/api";
import { createAuth } from "../../../packages/auth/src/index";
let store: ReturnType<typeof fixture>;
beforeEach(() => {
  store = fixture();
});
afterEach(() => store.sqlite.close());
it("atomically rejects self/missing/cyclic edges and retains the previous selection", async () => {
  const a = await addMonitor(store),
    b = await addMonitor(store),
    c = await addMonitor(store);
  expect(await replaceDependencies(store, a.id, { parentIds: [b.id] })).toBe(true);
  expect(await replaceDependencies(store, b.id, { parentIds: [c.id] })).toBe(true);
  expect(await replaceDependencies(store, c.id, { parentIds: [a.id] })).toBe(false);
  expect(await replaceDependencies(store, a.id, { parentIds: [a.id] })).toBe(false);
  expect(await replaceDependencies(store, a.id, { parentIds: [crypto.randomUUID()] })).toBe(false);
  expect((await dependenciesFor(store, a.id)).parentIds).toEqual([b.id]);
  await replaceDependencies(store, a.id, { parentIds: [] });
  await replaceDependencies(store, b.id, { parentIds: [] });
  const attempts = await Promise.all([
    replaceDependencies(store, a.id, { parentIds: [c.id] }),
    replaceDependencies(store, c.id, { parentIds: [a.id] }),
  ]);
  expect(attempts.filter(Boolean)).toHaveLength(1);
});
it("bounds parents, rejects duplicates and cascades either monitor deletion", async () => {
  const a = await addMonitor(store),
    parents = await Promise.all(Array.from({ length: 11 }, () => addMonitor(store)));
  await expect(
    replaceDependencies(store, a.id, { parentIds: parents.map((p) => p.id) }),
  ).rejects.toThrow();
  await expect(
    replaceDependencies(store, a.id, { parentIds: [parents[0]!.id, parents[0]!.id] }),
  ).rejects.toThrow();
  expect(
    await replaceDependencies(store, a.id, { parentIds: parents.slice(0, 10).map((p) => p.id) }),
  ).toBe(true);
  expect(() =>
    store.db
      .insert(monitorDependencies)
      .values({ monitorId: a.id, parentId: parents[10]!.id })
      .run(),
  ).toThrow();
  await store.db.delete(monitors).where(eq(monitors.id, parents[0]!.id)).run();
  expect((await dependenciesFor(store, a.id)).parentIds).toHaveLength(9);
  await store.db.delete(monitors).where(eq(monitors.id, a.id)).run();
  expect(await store.db.select().from(monitorDependencies)).toHaveLength(0);
});
it("blocks only fresh confirmed DOWN direct parents, ignoring paused/stale/maintenance states", async () => {
  const child = await addMonitor(store),
    p = await addMonitor(store);
  const now = Date.now();
  await replaceDependencies(store, child.id, { parentIds: [p.id] });
  for (const status of ["pending", "up", "stale"]) {
    await store.db
      .update(monitors)
      .set({ status, lastChecked: now })
      .where(eq(monitors.id, p.id))
      .run();
    expect((await dependenciesFor(store, child.id, now)).blockingIds).toEqual([]);
  }
  await store.db
    .update(monitors)
    .set({ status: "down", lastChecked: now })
    .where(eq(monitors.id, p.id))
    .run();
  expect((await dependenciesFor(store, child.id, now)).blockingIds).toEqual([p.id]);
  expect((await dependenciesFor(store, child.id, now + 180001)).blockingIds).toEqual([]);
  await store.db.update(monitors).set({ paused: true }).where(eq(monitors.id, p.id)).run();
  expect((await dependenciesFor(store, child.id, now)).blockingIds).toEqual([]);
  await store.db.update(monitors).set({ paused: false }).where(eq(monitors.id, p.id)).run();
  await store.db
    .insert(maintenance)
    .values({
      id: crypto.randomUUID(),
      title: "Work",
      monitorIds: [p.id],
      startsAt: now - 1,
      endsAt: now + 60000,
    })
    .run();
  expect((await dependenciesFor(store, child.id, now)).blockingIds).toEqual([]);
});
it("exposes authenticated graph management and documents PUT without leaking graph data publicly", async () => {
  const { auth, cookie } = await authenticated(store),
    a = await addMonitor(store),
    b = await addMonitor(store);
  const app = createApi({ store, auth, key, origin, maxMonitors: 20, execute: vi.fn() });
  const request = (path: string, method = "GET", data?: unknown) =>
    app.request(origin + path, {
      method,
      headers: { cookie, origin, "content-type": "application/json" },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
  expect((await app.request(origin + "/api/v1/monitors/" + a.id + "/dependencies")).status).toBe(
    401,
  );
  const path = "/api/v1/monitors/" + a.id + "/dependencies";
  expect((await request(path, "PUT", { parentIds: [b.id] })).status).toBe(200);
  expect(await (await request(path)).json()).toEqual({ parentIds: [b.id], blockingIds: [] });
  expect((await request(path, "PUT", { parentIds: [a.id] })).status).toBe(409);
  expect((await request(path, "PUT", { parentIds: [b.id, b.id] })).status).toBe(400);
  expect((await request("/api/v1/monitors/" + crypto.randomUUID() + "/dependencies")).status).toBe(
    404,
  );
  const schema = (await (await request("/api/v1/openapi.json")).json()) as {
    paths: Record<string, unknown>;
  };
  expect(JSON.stringify(schema.paths["/api/v1/monitors/{id}/dependencies"])).toContain("parentIds");
  expect(JSON.stringify(await (await request("/api/v1/monitors")).json())).not.toContain(
    "parentIds",
  );
});
it("continues observations/incidents, defers notifications without attempts, then delivers after recovery", async () => {
  const now = Math.floor(Date.now() / 60000) * 60000;
  const channel = crypto.randomUUID();
  await store.db
    .insert(channels)
    .values({
      id: channel,
      name: "Hook",
      type: "webhook",
      config: await seal({ name: "Hook", type: "webhook", url: "https://hooks.example" }, key),
    })
    .run();
  const parent = await addMonitor(store),
    child = await addMonitor(store, { channelIds: [channel] });
  await store.db.update(monitors).set({ paused: true }).where(eq(monitors.id, parent.id)).run();
  await replaceDependencies(store, child.id, { parentIds: [parent.id] });
  const execute = vi.fn(async () => ({
    ok: false,
    latency: 1,
    message: "Down",
    observedAt: Date.now(),
  }));
  await schedule(store, key, execute, now);
  await schedule(store, key, execute, now + 60000);
  await store.db
    .update(monitors)
    .set({ status: "down", paused: false, lastChecked: now + 60000 })
    .where(eq(monitors.id, parent.id))
    .run();
  expect(
    (await store.db.select().from(monitors).where(eq(monitors.id, child.id)).get())!.status,
  ).toBe("down");
  expect(await store.db.select().from(incidents)).toHaveLength(1);
  expect(
    (await store.db.select().from(checkBuckets)).reduce(
      (n, b) => n + Object.keys(b.samples).length,
      0,
    ),
  ).toBe(2);
  const fetcher = vi.fn(async () => new Response("ok"));
  const runtime = {
    store,
    key,
    origin,
    maxMonitors: 20,
    auth: createAuth(store.db, { secret, url: origin, adminEmail: email }),
    execute,
    fetcher,
  };
  const dispatchAt = Date.now() + 60000;
  await dispatch(runtime, dispatchAt);
  expect(fetcher).not.toHaveBeenCalled();
  expect(await store.db.select().from(outbox).get()).toMatchObject({
    status: "pending",
    attempts: 0,
    lastError: "Waiting for parent monitor recovery",
  });
  await store.db.update(monitors).set({ status: "up" }).where(eq(monitors.id, parent.id)).run();
  await dispatch(runtime, dispatchAt + 60000);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(await store.db.select().from(outbox).get()).toMatchObject({ status: "sent", attempts: 1 });
});

it("defers fairly and cancels obsolete dependency-delayed DOWN/recovery jobs", async () => {
  const now = Date.now(),
    p = await addMonitor(store),
    child = await addMonitor(store),
    other = await addMonitor(store);
  await replaceDependencies(store, child.id, { parentIds: [p.id] });
  await store.db.update(monitors).set({ status: "down", lastChecked: now }).run();
  const channel = crypto.randomUUID();
  await store.db
    .insert(channels)
    .values({
      id: channel,
      name: "Hook",
      type: "webhook",
      config: await seal({ name: "Hook", type: "webhook", url: "https://hooks.example" }, key),
    })
    .run();
  for (let i = 0; i < 6; i++)
    await store.db
      .insert(outbox)
      .values({
        id: "fair-" + i,
        monitorId: i < 5 ? child.id : other.id,
        channelId: channel,
        kind: "down",
        payload: "{}",
        nextAttempt: now,
        createdAt: now + i,
      })
      .run();
  const fetcher = vi.fn(async () => new Response("ok"));
  const rt = {
    store,
    key,
    origin,
    maxMonitors: 20,
    auth: createAuth(store.db, { secret, url: origin, adminEmail: email }),
    execute: vi.fn(),
    fetcher,
  };
  await dispatch(rt, now);
  expect(fetcher).not.toHaveBeenCalled();
  await dispatch(rt, now + 60000);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await store.db.update(monitors).set({ status: "up" }).where(eq(monitors.id, child.id)).run();
  await dispatch(rt, now + 120000);
  expect((await store.db.select().from(outbox).where(eq(outbox.id, "fair-0")).get())!.status).toBe(
    "cancelled",
  );
  await store.db
    .insert(outbox)
    .values({
      id: "recovery",
      monitorId: child.id,
      channelId: channel,
      kind: "recovery",
      payload: "{}",
      nextAttempt: now,
      createdAt: now,
    })
    .run();
  await dispatch(rt, now);
  expect(
    (await store.db.select().from(outbox).where(eq(outbox.id, "recovery")).get())!.attempts,
  ).toBe(0);
  await store.db.update(monitors).set({ status: "down" }).where(eq(monitors.id, child.id)).run();
  await dispatch(rt, now + 60000);
  expect(
    (await store.db.select().from(outbox).where(eq(outbox.id, "recovery")).get())!.status,
  ).toBe("cancelled");
});
