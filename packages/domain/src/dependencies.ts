import { eq, sql } from "drizzle-orm";
import { monitorDependencies, monitors, type Store } from "@ispeachy/db";
import { monitorDependenciesInput } from "@ispeachy/contracts";
import { maintenanceFor } from "./index";
export async function dependenciesFor(store: Store, id: string, now = Date.now()) {
  const parents = await store.db
    .select({
      id: monitors.id,
      status: monitors.status,
      paused: monitors.paused,
      lastChecked: monitors.lastChecked,
      interval: monitors.interval,
    })
    .from(monitorDependencies)
    .innerJoin(monitors, eq(monitors.id, monitorDependencies.parentId))
    .where(eq(monitorDependencies.monitorId, id))
    .all();
  const blockingIds: string[] = [];
  for (const p of parents) {
    if (
      p.status === "down" &&
      !p.paused &&
      p.lastChecked !== null &&
      p.lastChecked <= now &&
      now - p.lastChecked <= Math.max(180, p.interval * 2) * 1000 &&
      !(await maintenanceFor(store, p.id, now))
    )
      blockingIds.push(p.id);
  }
  return { parentIds: parents.map((p) => p.id), blockingIds };
}
export async function replaceDependencies(store: Store, id: string, input: unknown) {
  const { parentIds } = monitorDependenciesInput.parse(input);
  try {
    await store.atomic([
      sql`DELETE FROM monitor_dependencies WHERE monitor_id=${id}`,
      ...parentIds.map(
        (parent) =>
          sql`INSERT INTO monitor_dependencies(monitor_id,parent_id) VALUES(${id},${parent})`,
      ),
      sql`UPDATE monitors SET version=version+1,lease=NULL,lease_until=0,next_check=0 WHERE id=${id}`,
    ]);
    return true;
  } catch (error) {
    let cause: unknown = error;
    for (let i = 0; i < 5 && cause instanceof Error; i++, cause = cause.cause)
      if (/Invalid monitor dependencies|FOREIGN KEY constraint failed/.test(cause.message))
        return false;
    throw error;
  }
}
