import { bindings, defineConfig } from "cf/config";

const deploy = process.env.ISPEACHY_CF_DEPLOY_BUILD === "1";
const gateway = deploy && process.env.EGRESS_MODE === "gateway";

export default defineConfig({
  accountId: deploy ? process.env.CLOUDFLARE_ACCOUNT_ID : undefined,
  worker: {
    name: "ispeachy-probe",
    entrypoint: "./src/index.ts",
    compatibilityDate: "2026-10-25",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: false,
    previewUrls: false,
    observability: { enabled: true },
    env: {
      EGRESS_MODE: bindings.text(gateway ? "gateway" : "native"),
      ...(gateway ? { EGRESS_GATEWAY_URL: bindings.text(process.env.EGRESS_GATEWAY_URL!) } : {}),
    },
  },
});
