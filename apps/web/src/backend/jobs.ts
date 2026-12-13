import { and, eq, lte } from "drizzle-orm";
import { outbox, channels, monitors } from "@ispeachy/db";
import { unseal, schedule, retain, maintenanceFor, dependenciesFor } from "@ispeachy/domain";
import { deliver } from "@ispeachy/notifications";
import { ExecutionError } from "@ispeachy/probes";
import type { ChannelInput } from "@ispeachy/contracts";
import type { Runtime } from "./runtime";
function deliveryError(error: unknown): string {
  // Only allow known diagnostics, never arbitrary exception messages or provider bodies.
  if (error && typeof error === "object" && "providerStatus" in error) {
    const status = Number(error.providerStatus);
    if (Number.isInteger(status) && status >= 300 && status <= 599)
      return (
        "Provider returned HTTP " +
        status +
        (status >= 300 && status < 400
          ? "; use the final endpoint URL (redirects are not followed)"
          : "")
      );
  }
  if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name))
    return "Notification request timed out";
  if (
    error instanceof ExecutionError &&
    new Set([
      "Destination is not permitted",
      "Private destination is not permitted",
      "Reserved destination is not permitted",
      "DNS policy lookup unavailable",
      "No supported public IPv4 address",
      "Reserved DNS destination",
      "DNS policy lookup failed",
      "Reserved IPv6 DNS destination",
      "Response exceeds size limit",
      "Egress gateway unavailable",
      "Egress policy rejected destination",
      "Gateway egress requires EGRESS_GATEWAY_URL and EGRESS_GATEWAY_TOKEN",
      "Native egress cannot use gateway settings",
      "Invalid egress gateway configuration",
    ]).has(error.message)
  )
    return error.message;
  return "Delivery failed; check endpoint, provider credentials and network connectivity";
}
export async function dispatch(rt: Runtime, now = Date.now()) {
  const jobs = await rt.store.db
    .select()
    .from(outbox)
    .where(
      and(eq(outbox.status, "pending"), lte(outbox.nextAttempt, now), lte(outbox.leaseUntil, now)),
    )
    // Deferred dependency jobs must not monopolize each minute’s first batch.
    .orderBy(outbox.nextAttempt, outbox.createdAt)
    .limit(5)
    .all();
  for (const job of jobs) {
    const claimed = await rt.store.db
      .update(outbox)
      .set({ leaseUntil: now + 30000 })
      .where(and(eq(outbox.id, job.id), eq(outbox.status, "pending"), lte(outbox.leaseUntil, now)))
      .returning()
      .get();
    if (!claimed) continue;
    try {
      if (job.monitorId) {
        const monitor = await rt.store.db
          .select()
          .from(monitors)
          .where(eq(monitors.id, job.monitorId))
          .get();
        if (
          !monitor ||
          monitor.paused ||
          (await maintenanceFor(rt.store, job.monitorId, now)) ||
          (job.kind === "down" && monitor.status !== "down") ||
          (job.kind === "recovery" && monitor.status === "down")
        ) {
          await rt.store.db
            .update(outbox)
            .set({ status: "cancelled", leaseUntil: 0 })
            .where(eq(outbox.id, job.id))
            .run();
          continue;
        }
        if ((await dependenciesFor(rt.store, job.monitorId, now)).blockingIds.length) {
          await rt.store.db
            .update(outbox)
            .set({
              leaseUntil: 0,
              nextAttempt: now + 60000,
              lastError: "Waiting for parent monitor recovery",
            })
            .where(and(eq(outbox.id, job.id), eq(outbox.status, "pending")))
            .run();
          continue;
        }
      }
      const channel = await rt.store.db
        .select()
        .from(channels)
        .where(eq(channels.id, job.channelId))
        .get();
      if (!channel) throw new Error("Channel removed");
      const config = await unseal<ChannelInput>(channel.config, rt.key);
      const result = await deliver(config, JSON.parse(job.payload), job.id, rt.fetcher);
      if (!result.ok)
        throw Object.assign(new Error("Provider rejected notification"), {
          retryAfter: result.retryAfter,
          providerStatus: result.status,
        });
      await rt.store.db
        .update(outbox)
        .set({ status: "sent", attempts: job.attempts + 1, leaseUntil: 0, lastError: null })
        .where(and(eq(outbox.id, job.id), eq(outbox.status, "pending")))
        .run();
    } catch (error) {
      const attempts = job.attempts + 1;
      const retryAfter =
        error && typeof error === "object" && "retryAfter" in error ? Number(error.retryAfter) : 0;
      await rt.store.db
        .update(outbox)
        .set({
          attempts,
          status: attempts >= 5 ? "dead" : "pending",
          leaseUntil: 0,
          nextAttempt: now + Math.max(retryAfter * 1000, Math.min(3600000, 30000 * 2 ** attempts)),
          lastError: deliveryError(error),
        })
        .where(and(eq(outbox.id, job.id), eq(outbox.status, "pending")))
        .run();
    }
  }
}
export async function runScheduled(rt: Runtime, cron: string) {
  if (cron === "0 * * * *") return retain(rt.store);
  if (cron === "0-59 * * * *") return dispatch(rt);
  await schedule(rt.store, rt.key, rt.execute, Date.now(), rt.maxMonitors);
}
