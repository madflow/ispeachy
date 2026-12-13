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
  const { auth } = await authenticated(store);
  const app = createApi({ store, auth, key, origin, maxMonitors: 20, execute: vi.fn() });
  const shown = await addMonitor(store),
    hidden = await addMonitor(store);
  await store.db
    .update(monitors)
    .set({ status: "up", lastChecked: Date.now() })
    .where(eq(monitors.id, shown.id))
    .run();
  await store.db
    .update(monitors)
    .set({ status: "down", name: "private-hidden-monitor" })
    .where(eq(monitors.id, hidden.id))
    .run();
  const id = crypto.randomUUID();
  await store.db
    .insert(statusPages)
    .values({
      id,
      slug: "badge",
      title: 'Public <safe> & "page"',
      description: "",
      monitorIds: [shown.id],
      published: true,
    })
    .run();
  return {
    app,
    shown,
    hidden,
    id,
    badge: () => app.request(origin + "/api/public/status/badge/badge.svg"),
  };
}
it("renders only selected public state with escaped labels and defensive image/cache headers", async () => {
  const { badge, shown, hidden } = await setup();
  const selects = vi.spyOn(store.db, "select");
  const response = await badge(),
    text = await response.text();
  expect(selects).toHaveBeenCalledTimes(3);
  expect(Object.keys(selects.mock.calls[1]![0]!)).toEqual([
    "id",
    "status",
    "paused",
    "lastChecked",
    "interval",
    "latency",
  ]);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("image/svg+xml");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(response.headers.get("cache-control")).toBe("public, max-age=30");
  expect(text).toContain("operational");
  expect(text).toContain("&lt;safe&gt; &amp; &quot;page&quot;");
  for (const secret of [
    shown.id,
    hidden.id,
    "private-hidden-monitor",
    "https://",
    "agentId",
    "parentIds",
  ])
    expect(text).not.toContain(secret);
});
it("returns indistinguishable non-cacheable 404 for drafts and missing pages", async () => {
  const { badge, id, app } = await setup();
  await store.db.update(statusPages).set({ published: false }).where(eq(statusPages.id, id)).run();
  for (const response of [
    await badge(),
    await app.request(origin + "/api/public/status/missing/badge.svg"),
  ]) {
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).not.toContain("Public");
  }
});
it("distinguishes stale/paused/missing/maintenance and DOWN without reading history or secrets", async () => {
  const { badge, shown, id } = await setup();
  const text = async () => await (await badge()).text();
  await store.db
    .update(monitors)
    .set({ lastChecked: Date.now() - 181000 })
    .where(eq(monitors.id, shown.id))
    .run();
  expect(await text()).toContain(": unknown");
  await store.db
    .update(monitors)
    .set({ lastChecked: Date.now() + 60000 })
    .where(eq(monitors.id, shown.id))
    .run();
  expect(await text()).toContain(": unknown");
  await store.db
    .update(monitors)
    .set({ status: "down", lastChecked: Date.now() })
    .where(eq(monitors.id, shown.id))
    .run();
  expect(await text()).toContain(": down");
  await store.db
    .insert(maintenance)
    .values({
      id: crypto.randomUUID(),
      title: "Daily",
      monitorIds: [shown.id],
      recurrence: {
        timeZone: "UTC",
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        startTime: "00:00",
        durationMinutes: 1440,
        startDate: "2000-01-01",
        endDate: null,
      },
    })
    .run();
  expect(await text()).toContain(": maintenance");
  await store.db.update(monitors).set({ paused: true }).where(eq(monitors.id, shown.id)).run();
  expect(await text()).toContain(": unknown");
  await store.db.update(statusPages).set({ monitorIds: [] }).where(eq(statusPages.id, id)).run();
  expect(await text()).toContain(": unknown");
  await store.db
    .update(statusPages)
    .set({ monitorIds: [crypto.randomUUID()] })
    .where(eq(statusPages.id, id))
    .run();
  expect(await text()).toContain(": unknown");
});
it("counts duplicate selected IDs once", async () => {
  const { badge, shown, id } = await setup();
  await store.db
    .update(statusPages)
    .set({ monitorIds: [shown.id, shown.id] })
    .where(eq(statusPages.id, id))
    .run();
  expect(await (await badge()).text()).toContain(": operational");
});
