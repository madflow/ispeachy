import { createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import { createServerEntry } from "@tanstack/react-start/server-entry";
import { getRuntime } from "#runtime";
import { createApi } from "./backend/api";
import { normalizeApiRequest } from "./backend/request";
import { runScheduled } from "./backend/jobs";
const start = createStartHandler(defaultStreamHandler);
const entry = createServerEntry({
  fetch: async (request, options) => {
    if (new URL(request.url).pathname.startsWith("/api/"))
      return createApi(getRuntime()).fetch(normalizeApiRequest(request));
    return start(request, options);
  },
});
export default {
  ...entry,
  scheduled(
    event: { cron: string },
    _env: unknown,
    ctx: { waitUntil: (promise: Promise<unknown>) => void },
  ) {
    ctx.waitUntil(runScheduled(getRuntime(), event.cron));
  },
};
