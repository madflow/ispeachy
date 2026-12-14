import { sql, type SQL } from "drizzle-orm";
import type { Store } from "@ispeachy/db";
import { bulkGroupInput, bulkPauseInput } from "@ispeachy/contracts";

export function bulkPauseMonitors(store: Store, input: unknown) {
  const { monitorIds, paused } = bulkPauseInput.parse(input);
  return updateSelection(
    store,
    monitorIds,
    sql`paused=${paused ? 1 : 0},version=version+1,lease=NULL,lease_until=0,next_check=0`,
  );
}

export function bulkGroupMonitors(store: Store, input: unknown) {
  const { monitorIds, groupName } = bulkGroupInput.parse(input);
  return updateSelection(store, monitorIds, sql`group_name=${groupName}`);
}

async function updateSelection(store: Store, monitorIds: string[], changes: SQL) {
  const ids = JSON.stringify(monitorIds);
  // Atomic all-or-nothing selection; four bindings even for 100 IDs on D1.
  const rows = await store.db.all<{ id: string }>(sql`
    UPDATE monitors SET ${changes}
    WHERE id IN (SELECT value FROM json_each(${ids}))
      AND (SELECT COUNT(*) FROM monitors WHERE id IN (SELECT value FROM json_each(${ids})))=${monitorIds.length}
    RETURNING id`);
  return rows.length === monitorIds.length;
}
