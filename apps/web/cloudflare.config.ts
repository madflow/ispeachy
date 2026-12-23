import { bindings, defineConfig, triggers } from "cf/config";
import { databaseName, placeholderDatabaseId, workerName } from "./cloudflare-target.ts";

const deploy = process.env.ISPEACHY_CF_DEPLOY_BUILD === "1";
const gateway = deploy && process.env.EGRESS_MODE === "gateway";

export default defineConfig({
  accountId: deploy ? process.env.CLOUDFLARE_ACCOUNT_ID : undefined,
  worker: {
    name: workerName,
    entrypoint: "./src/server.ts",
    compatibilityDate: "2026-10-25",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: true,
    previewUrls: false,
    observability: { enabled: true },
    triggers: ["* * * * *", "0-59 * * * *", "0 * * * *"].map((schedule) =>
      triggers.scheduled({ schedule }),
    ),
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({
        name: databaseName,
        id: (deploy && process.env.ISPEACHY_CF_DATABASE_ID) || placeholderDatabaseId,
      }),
      PROBE: bindings.worker({ worker: "ispeachy-probe" }),
      ADMIN_EMAIL: bindings.text(
        (deploy && process.env.ADMIN_EMAIL?.toLowerCase()) || "admin@example.com",
      ),
      BETTER_AUTH_URL: bindings.text(
        (deploy && process.env.BETTER_AUTH_URL) || "http://localhost:3000",
      ),
      MAX_MONITORS: bindings.text("20"),
      EGRESS_MODE: bindings.text(gateway ? "gateway" : "native"),
      ...(gateway ? { EGRESS_GATEWAY_URL: bindings.text(process.env.EGRESS_GATEWAY_URL!) } : {}),
    },
  },
});
