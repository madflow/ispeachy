import { getRuntime } from "../apps/web/src/backend/node-runtime";
import { runScheduled } from "../apps/web/src/backend/jobs";
import { startBackgroundJobs } from "../apps/web/src/backend/background";
const runtime = getRuntime();
const stop = startBackgroundJobs((cron) => runScheduled(runtime, cron), {
  onError: (cron, error) => {
    console.error(
      "[jobs] " +
        cron +
        " failed (" +
        (error instanceof Error ? error.name : "unknown error") +
        "). Check database and runtime configuration.",
    );
  },
});
for (const event of ["SIGINT", "SIGTERM"] as const)
  process.once(event, () => void stop().then(() => process.exit(0)));
console.log(
  "[jobs] Running checks and notifications every minute; retention at startup and hourly. Backend changes restart this process.",
);
