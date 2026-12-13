import { afterEach, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { maintenance, monitors, incidents } from "../../../packages/db/src/schema";
import { nodeStore } from "../../../packages/db/src/node";
import { maintenanceFor, commitObservation, history } from "../../../packages/domain/src/index";
import { fixture, readMigrations } from "../../support/database";
import { addMonitor } from "../../support/monitors";
import { key } from "../../support/constants";
const stores: ReturnType<typeof fixture>[] = [];
afterEach(() => stores.splice(0).forEach((s) => s.sqlite.close()));
const rule = {
  timeZone: "UTC",
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  startTime: "02:00",
  durationMinutes: 60,
  startDate: "2026-01-01",
  endDate: null,
};
it("upgrades existing maintenance rows without losing timestamps or monitor selection", () => {
  const store = nodeStore(":memory:");
  stores.push(store);
  const migrations = readMigrations();
  for (const sql of migrations.slice(0, -1))
    store.sqlite.exec(sql.replaceAll("--> statement-breakpoint", ""));
  store.sqlite
    .prepare("INSERT INTO maintenance(id,title,starts_at,ends_at,monitor_ids) VALUES(?,?,?,?,?)")
    .run("legacy", "Existing", 1000, 2000, '["monitor"]');
  store.sqlite.exec(migrations.at(-1)!.replaceAll("--> statement-breakpoint", ""));
  expect(store.sqlite.prepare("SELECT * FROM maintenance WHERE id='legacy'").get()).toEqual({
    id: "legacy",
    title: "Existing",
    starts_at: 1000,
    ends_at: 2000,
    monitor_ids: '["monitor"]',
    recurrence: null,
    enabled: 1,
  });
  expect(store.sqlite.pragma("foreign_key_check")).toEqual([]);
});
it("evaluates recurrence without materializing rows, honors pause, selection and overlaps", async () => {
  const s = fixture();
  stores.push(s);
  const m = await addMonitor(s);
  const id = crypto.randomUUID();
  await s.db
    .insert(maintenance)
    .values({ id, title: "Repeated", monitorIds: [m.id], recurrence: rule })
    .run();
  for (const date of ["2026-01-02", "2026-11-07", "2027-01-02"])
    expect(await maintenanceFor(s, m.id, Date.parse(date + "T02:30:00Z"))).toBe(true);
  const now = Date.parse("2026-11-07T02:30:00Z");
  expect(await maintenanceFor(s, "other", now)).toBe(false);
  expect(await maintenanceFor(s, m.id, now + 3600000)).toBe(false);
  await s.db.update(maintenance).set({ enabled: false }).where(eq(maintenance.id, id)).run();
  expect(await maintenanceFor(s, m.id, now)).toBe(false);
  await s.db
    .insert(maintenance)
    .values({
      id: crypto.randomUUID(),
      title: "One-off",
      monitorIds: [m.id],
      startsAt: now - 1,
      endsAt: now + 1,
    })
    .run();
  expect(await maintenanceFor(s, m.id, now)).toBe(true);
  expect(await s.db.select().from(maintenance)).toHaveLength(2);
});
it("continues observations while suppressing incidents and excluding coverage, then resumes normal transitions", async () => {
  const s = fixture();
  stores.push(s);
  const m = await addMonitor(s);
  const slot = Date.parse("2026-11-07T02:30:00Z");
  await s.db
    .insert(maintenance)
    .values({ id: crypto.randomUUID(), title: "Repeated", monitorIds: [m.id], recurrence: rule })
    .run();
  await s.db
    .update(monitors)
    .set({ lease: "maint", failures: 1 })
    .where(eq(monitors.id, m.id))
    .run();
  expect(
    await commitObservation(
      s,
      m,
      "maint",
      slot,
      { ok: false, latency: 10, message: "failure", observedAt: slot },
      key,
    ),
  ).toBe(true);
  const h = await history(s, m.id);
  expect(h.samples[0]?.s).toBe("maintenance");
  expect(h.uptime).toBeNull();
  expect(await s.db.select().from(incidents)).toHaveLength(0);
  const current = (await s.db.select().from(monitors).where(eq(monitors.id, m.id)).get())!;
  await s.db.update(monitors).set({ lease: "after" }).where(eq(monitors.id, m.id)).run();
  await commitObservation(
    s,
    current,
    "after",
    slot + 3600000,
    { ok: false, latency: 10, message: "failure", observedAt: slot + 3600000 },
    key,
  );
  expect(await s.db.select().from(incidents)).toHaveLength(1);
});
