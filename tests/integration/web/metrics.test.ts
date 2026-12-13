import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { fixture } from "../../support/database";
import { addMonitor } from "../../support/monitors";
import { authenticated } from "../../support/auth";
import { key, origin } from "../../support/constants";
import { monitors, statusPages, maintenance } from "../../../packages/db/src/index";
import { createApi } from "../../../apps/web/src/backend/api";
let store: ReturnType<typeof fixture>;
beforeEach(() => {
  store = fixture();
});
afterEach(() => store.sqlite.close());
async function setup() {
  const { auth } = await authenticated(store),
    shown = await addMonitor(store),
    hidden = await addMonitor(store);
  await store.db
    .update(monitors)
    .set({ status: "up", lastChecked: Date.now(), latency: 12.5 })
    .where(eq(monitors.id, shown.id))
    .run();
  const id = crypto.randomUUID();
  await store.db
    .insert(statusPages)
    .values({
      id,
      slug: "metrics",
      title: "Public",
      description: "",
      published: true,
      monitorIds: [shown.id],
    })
    .run();
  const execute = vi.fn(),
    app = createApi({ store, auth, key, origin, maxMonitors: 20, execute });
  return {
    id,
    shown,
    hidden,
    app,
    execute,
    get: () => app.request(origin + "/api/public/status/metrics/metrics"),
  };
}
it("exposes only selected public current state/timing with correct text headers and no probe execution", async () => {
  const { get, shown, hidden, execute } = await setup(),
    response = await get(),
    text = await response.text();
  expect(response.headers.get("content-type")).toBe("text/plain; version=0.0.4; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("public, max-age=30");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(text).toContain('monitor_id="' + shown.id + '",state="up"} 1');
  expect(text).toContain('ispeachy_monitor_latency_seconds{monitor_id="' + shown.id + '"} 0.0125');
  for (const secret of [hidden.id, "https://", "agentId", "parentIds", "config", "Authorization"])
    expect(text).not.toContain(secret);
  expect(execute).not.toHaveBeenCalled();
});
it("uses maintenance/stale states and counts missing selected records", async () => {
  const { shown, id, get } = await setup();
  await store.db
    .update(monitors)
    .set({ lastChecked: Date.now() - 181000 })
    .where(eq(monitors.id, shown.id))
    .run();
  expect(await (await get()).text()).toContain('state="stale"} 1');
  await store.db
    .insert(maintenance)
    .values({
      id: crypto.randomUUID(),
      title: "Work",
      startsAt: Date.now() - 1000,
      endsAt: Date.now() + 60000,
      monitorIds: [shown.id],
    })
    .run();
  expect(await (await get()).text()).toContain('state="maintenance"} 1');
  await store.db
    .update(statusPages)
    .set({ monitorIds: [shown.id, crypto.randomUUID()] })
    .where(eq(statusPages.id, id))
    .run();
  expect(await (await get()).text()).toContain("ispeachy_page_missing_monitors 1");
});
it("does not expose private/draft installation data", async () => {
  const { get, id, app } = await setup();
  await store.db.update(statusPages).set({ published: false }).where(eq(statusPages.id, id)).run();
  for (const response of [
    await get(),
    await app.request(origin + "/api/public/status/absent/metrics"),
  ]) {
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).not.toContain("ispeachy_monitor_state");
  }
});
