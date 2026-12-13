import { sql } from "drizzle-orm";
import type { Store } from "@ispeachy/db";
import { bulkPauseInput } from "@ispeachy/contracts";
export async function bulkPauseMonitors(store: Store, input: unknown) {
  const { monitorIds, paused } = bulkPauseInput.parse(input),
    ids = JSON.stringify(monitorIds);
  // Atomic all-or-nothing selection; four bindings even for 100 IDs on D1.
  const rows = await store.db.all<{ id: string }>(sql`
    UPDATE monitors SET paused=${paused ? 1 : 0},version=version+1,lease=NULL,lease_until=0,next_check=0
    WHERE id IN (SELECT value FROM json_each(${ids}))
      AND (SELECT COUNT(*) FROM monitors WHERE id IN (SELECT value FROM json_each(${ids})))=${monitorIds.length}
    RETURNING id`);
  return rows.length === monitorIds.length;
}
