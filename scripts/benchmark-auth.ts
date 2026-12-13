import { hashPassword, verifyPassword } from "better-auth/crypto";
import { randomBytes } from "node:crypto";
const password = randomBytes(32).toString("base64"),
  hash = await hashPassword(password);
const measurements = [];
for (let run = 0; run < 5; run++) {
  const cpu = process.cpuUsage(),
    start = performance.now();
  if (!(await verifyPassword({ hash, password }))) throw new Error("Verification failed");
  const used = process.cpuUsage(cpu);
  measurements.push({
    wallMs: Number((performance.now() - start).toFixed(2)),
    cpuMs: Number(((used.user + used.system) / 1000).toFixed(2)),
  });
}
console.table(measurements);
console.log(
  "Node CPU timing is a risk indicator, not deployed Workers CPU accounting. Do not weaken hashing.",
);
