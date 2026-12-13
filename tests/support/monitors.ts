import { monitors } from "../../packages/db/src/schema";
import type { Store } from "../../packages/db/src/index";
import { monitorInput } from "../../packages/contracts/src/index";
import { seal } from "../../packages/domain/src/crypto";
import { key } from "./constants";
export async function addMonitor(store: Store, overrides: Record<string, unknown> = {}) {
  const config = monitorInput.parse({ name: "Example", url: "https://example.com", ...overrides });
  const id = crypto.randomUUID();
  await store.db
    .insert(monitors)
    .values({
      id,
      name: config.name,
      type: config.type,
      config: await seal(config, key),
      tags: config.tags,
      interval: config.interval,
      createdAt: Date.now(),
    })
    .run();
  return (await store.db
    .select()
    .from(monitors)
    .where((await import("drizzle-orm")).eq(monitors.id, id))
    .get())!;
}
