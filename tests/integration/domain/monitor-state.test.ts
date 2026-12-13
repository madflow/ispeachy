import { afterEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  monitors,
  incidents,
  channels,
  outbox,
  checkBuckets,
  hourly,
  maintenance,
} from "../../../packages/db/src/schema";
import {
  schedule,
  commitObservation,
  history,
  retain,
  publicSummary,
  seal,
} from "../../../packages/domain/src/index";
import { fixture } from "../../../tests/support/database";
import { addMonitor } from "../../../tests/support/monitors";
import { key } from "../../../tests/support/constants";
const stores: ReturnType<typeof fixture>[] = [];
const setup = () => {
  const s = fixture();
  stores.push(s);
  return s;
};
afterEach(() => stores.splice(0).forEach((s) => s.sqlite.close()));
describe("monitor state", () => {
  it("commits a check once and rejects out-of-order leases", async () => {
    const s = setup(),
      m = await addMonitor(s);
    await s.db.update(monitors).set({ lease: "lease" }).where(eq(monitors.id, m.id)).run();
    const obs = { ok: true, latency: 40, message: "OK", observedAt: Date.now() },
      slot = Math.floor(Date.now() / 60000) * 60000;
    expect(await commitObservation(s, m, "lease", slot, obs, key)).toBe(true);
    expect(await commitObservation(s, m, "lease", slot, obs, key)).toBe(false);
    const h = await history(s, m.id);
    expect(h.samples).toHaveLength(1);
    expect(h.uptime).toBe(100);
  });
  it("invalidates results after configuration changes", async () => {
    const s = setup(),
      m = await addMonitor(s);
    await s.db
      .update(monitors)
      .set({ lease: "lease", version: 2 })
      .where(eq(monitors.id, m.id))
      .run();
    expect(
      await commitObservation(
        s,
        m,
        "lease",
        Date.now(),
        { ok: false, latency: null, message: "fail", observedAt: Date.now() },
        key,
      ),
    ).toBe(false);
    expect(await s.db.select().from(checkBuckets).all()).toHaveLength(0);
  });
  it("atomically creates incidents and notification outbox entries", async () => {
    const s = setup(),
      channelId = crypto.randomUUID();
    await s.db
      .insert(channels)
      .values({
        id: channelId,
        name: "Test",
        type: "webhook",
        config: await seal({ name: "Test", type: "webhook", url: "https://example.com" }, key),
      })
      .run();
    const m = await addMonitor(s, { channelIds: [channelId] });
    const slot = Math.floor(Date.now() / 60000) * 60000;
    for (let i = 0; i < 2; i++) {
      const current = (await s.db.select().from(monitors).where(eq(monitors.id, m.id)).get())!;
      await s.db
        .update(monitors)
        .set({ lease: "lease" + i })
        .where(eq(monitors.id, m.id))
        .run();
      await commitObservation(
        s,
        current,
        "lease" + i,
        slot + i * 60000,
        { ok: false, latency: 10, message: "failed", observedAt: Date.now() },
        key,
      );
    }
    expect(await s.db.select().from(incidents).all()).toHaveLength(1);
    expect(await s.db.select().from(outbox).all()).toHaveLength(1);
    const current = (await s.db.select().from(monitors).where(eq(monitors.id, m.id)).get())!;
    await s.db.update(monitors).set({ lease: "recovery" }).where(eq(monitors.id, m.id)).run();
    await commitObservation(
      s,
      current,
      "recovery",
      slot + 120000,
      { ok: true, latency: 5, message: "OK", observedAt: Date.now() },
      key,
    );
    expect((await s.db.select().from(incidents).get())?.resolvedAt).toBe(slot + 120000);
    const queue = await s.db.select().from(outbox).all();
    expect(queue.find((j) => j.kind === "down")?.status).toBe("cancelled");
    expect(queue.find((j) => j.kind === "recovery")?.status).toBe("pending");
  });
  it("suppresses maintenance incidents and excludes maintenance coverage", async () => {
    const s = setup(),
      m = await addMonitor(s),
      slot = Math.floor(Date.now() / 60000) * 60000;
    await s.db
      .insert(maintenance)
      .values({
        id: crypto.randomUUID(),
        title: "Work",
        startsAt: slot - 1,
        endsAt: slot + 600000,
        monitorIds: [m.id],
      })
      .run();
    await s.db
      .update(monitors)
      .set({ lease: "test", failures: 1 })
      .where(eq(monitors.id, m.id))
      .run();
    await commitObservation(
      s,
      m,
      "test",
      slot,
      { ok: false, latency: 10, message: "failed", observedAt: Date.now() },
      key,
    );
    expect(await s.db.select().from(incidents).all()).toHaveLength(0);
    expect((await history(s, m.id)).uptime).toBeNull();
  });
  it("marks executor failures stale without fabricating downtime", async () => {
    const s = setup(),
      m = await addMonitor(s);
    await schedule(s, key, async () => {
      throw new Error("Infrastructure failure");
    });
    expect((await s.db.select().from(monitors).where(eq(monitors.id, m.id)).get())?.status).toBe(
      "stale",
    );
    expect(await s.db.select().from(incidents).all()).toHaveLength(0);
  });
  it("rolls up completed hours and expires raw history", async () => {
    const s = setup(),
      m = await addMonitor(s),
      hour = Math.floor(Date.now() / 3600000) * 3600000 - 3600000;
    await s.db
      .insert(checkBuckets)
      .values({ monitorId: m.id, hour, samples: { [hour]: { s: "up", d: 60, ms: 20 } } })
      .run();
    await retain(s);
    expect((await s.db.select().from(hourly).get())?.up).toBe(60);
    expect((await publicSummary(s, m.id)).uptime).toBe(100);
    await retain(s);
    expect(await s.db.select().from(hourly).all()).toHaveLength(1);
  });
  it("rolls back atomic side effects on failure", async () => {
    const s = setup();
    await expect(
      s.atomic([
        sql`INSERT INTO channels VALUES('one','One','webhook','cipher')`,
        sql`INSERT INTO missing_table VALUES(1)`,
      ]),
    ).rejects.toThrow();
    expect(await s.db.select().from(channels).all()).toHaveLength(0);
  });
});
