import { expect, it } from "vitest";
import { ExecutionError } from "../../../packages/probes/src/index";
import { dispatch } from "../../../apps/web/src/backend/jobs";
import { channels, outbox, maintenance } from "../../../packages/db/src/schema";
import { seal } from "../../../packages/domain/src/index";
import { fixture } from "../../../tests/support/database";
import { key, secret, email } from "../../../tests/support/constants";
import { addMonitor } from "../../../tests/support/monitors";
import { createAuth } from "../../../packages/auth/src/index";
function provider(response: Response, requests: { url: string; init?: RequestInit }[]) {
  const fetcher: typeof fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    if (String(url).includes("dns-query"))
      return Response.json({
        Status: 0,
        Answer: String(url).includes("type=AAAA") ? [] : [{ type: 1, data: "93.184.216.34" }],
      });
    return response;
  };
  return fetcher;
}
it.each([
  { status: 403, message: "Provider returned HTTP 403" },
  { status: 429, message: "Provider returned HTTP 429" },
  {
    error: new DOMException("sensitive timeout detail", "TimeoutError"),
    message: "Notification request timed out",
  },
  {
    error: new ExecutionError("DNS policy lookup unavailable"),
    message: "DNS policy lookup unavailable",
  },
  {
    error: new ExecutionError("private-token"),
    message: "Delivery failed; check endpoint, provider credentials and network connectivity",
  },
  {
    error: new Error("private-token"),
    message: "Delivery failed; check endpoint, provider credentials and network connectivity",
  },
])("records safe actionable delivery errors: $message", async ({ status, error, message }) => {
  const store = fixture();
  try {
    await store.db
      .insert(channels)
      .values({
        id: "channel",
        name: "Ntfy",
        type: "ntfy",
        config: await seal(
          { name: "Ntfy", type: "ntfy", url: "https://ntfy.sh/topic", token: "private-token" },
          key,
        ),
      })
      .run();
    await store.db
      .insert(outbox)
      .values({
        id: "job",
        channelId: "channel",
        kind: "test",
        payload: "{}",
        nextAttempt: 0,
        createdAt: Date.now(),
      })
      .run();
    await dispatch({
      store,
      key,
      maxMonitors: 20,
      origin: "http://localhost:3000",
      auth: createAuth(store.db, { secret, url: "http://localhost:3000", adminEmail: email }),
      execute: async () => {
        throw new Error("unused");
      },
      fetcher: async () => {
        if (error) throw error;
        return new Response("private provider body", { status });
      },
    });
    const job = await store.db.select().from(outbox).get();
    expect(job).toMatchObject({ status: "pending", attempts: 1, lastError: message });
    expect(job?.lastError).not.toContain("private-token");
    expect(job?.lastError).not.toContain("private provider body");
    expect(job?.nextAttempt).toBeGreaterThan(Date.now());
  } finally {
    store.sqlite.close();
  }
});
it("dispatches an outbox notification and records success", async () => {
  const store = fixture();
  try {
    await store.db
      .insert(channels)
      .values({
        id: "channel",
        name: "Channel",
        type: "webhook",
        config: await seal({ name: "Channel", type: "webhook", url: "https://example.com" }, key),
      })
      .run();
    await store.db
      .insert(outbox)
      .values({
        id: "job",
        channelId: "channel",
        kind: "test",
        payload: "{}",
        nextAttempt: 0,
        createdAt: Date.now(),
      })
      .run();
    await dispatch({
      store,
      key,
      maxMonitors: 20,
      origin: "http://localhost:3000",
      auth: createAuth(store.db, { secret, url: "http://localhost:3000", adminEmail: email }),
      execute: async () => {
        throw new Error();
      },
      fetcher: provider(new Response("ok"), []),
    });
    expect((await store.db.select().from(outbox).get())?.status).toBe("sent");
  } finally {
    store.sqlite.close();
  }
});
it.each([false, true])(
  "suppresses queued notifications during maintenance (recurring=%s)",
  async (recurring) => {
    const store = fixture();
    try {
      const monitor = await addMonitor(store);
      await store.db
        .insert(channels)
        .values({ id: "channel", name: "Channel", type: "webhook", config: "unused" })
        .run();
      await store.db
        .insert(outbox)
        .values({
          id: "job",
          monitorId: monitor.id,
          channelId: "channel",
          kind: "down",
          payload: "{}",
          nextAttempt: 0,
          createdAt: Date.now(),
        })
        .run();
      await store.db
        .insert(maintenance)
        .values({
          id: crypto.randomUUID(),
          title: "Work",
          startsAt: recurring ? null : Date.now() - 1000,
          endsAt: recurring ? null : Date.now() + 60000,
          monitorIds: [monitor.id],
          recurrence: recurring
            ? {
                timeZone: "UTC",
                weekdays: [0, 1, 2, 3, 4, 5, 6],
                startTime: "00:00",
                durationMinutes: 1440,
                startDate: "2000-01-01",
                endDate: null,
              }
            : null,
        })
        .run();
      await dispatch({
        store,
        key,
        maxMonitors: 20,
        origin: "http://localhost:3000",
        auth: createAuth(store.db, { secret, url: "http://localhost:3000", adminEmail: email }),
        execute: async () => {
          throw new Error();
        },
        fetcher: async () => {
          throw new Error("Must not send");
        },
      });
      expect((await store.db.select().from(outbox).get())?.status).toBe("cancelled");
    } finally {
      store.sqlite.close();
    }
  },
);
