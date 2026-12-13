import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Generate short-lived test keys under the ignored acceptance directory, never the build context.
export async function generateTlsFixtures(directory: string, address: string) {
  const issuer = join(directory, "issuer"),
    fixtures = join(directory, "tls-fixture");
  mkdirSync(issuer, { mode: 0o700 });
  mkdirSync(fixtures, { mode: 0o755 });
  const run = (args: string[]) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn("openssl", args, { stdio: ["ignore", "ignore", "pipe"] });
      let error = "";
      child.stderr.on("data", (data: Buffer) => {
        error += data.toString();
      });
      child.once("error", reject);
      child.once("close", (code) =>
        code === 0 ? resolve() : reject(new Error("TLS fixture generation failed: " + error)),
      );
    });
  const ca = join(fixtures, "ca.crt"),
    caKey = join(issuer, "ca.key"),
    key = join(fixtures, "target.key"),
    csr = join(issuer, "target.csr"),
    config = join(issuer, "ca.cnf");
  writeFileSync(join(issuer, "index"), "");
  writeFileSync(join(issuer, "serial"), "1000\n");
  writeFileSync(
    config,
    `[ca]\ndefault_ca=authority\n[authority]\ndatabase=${issuer}/index\nserial=${issuer}/serial\nnew_certs_dir=${issuer}\ncertificate=${ca}\nprivate_key=${caKey}\ndefault_md=sha256\ndefault_days=90\npolicy=policy\nunique_subject=no\n[policy]\ncommonName=supplied\n[server]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:target.example,DNS:warn.example,DNS:fail.example,DNS:expired.example,DNS:future.example,DNS:untrusted.example,IP:${address}\n`,
  );
  await run([
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    caKey,
    "-out",
    ca,
    "-days",
    "3650",
    "-subj",
    "/CN=Ispeachy TLS acceptance CA",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
  ]);
  await run([
    "req",
    "-new",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    key,
    "-out",
    csr,
    "-subj",
    "/CN=target.example",
  ]);
  const now = Date.now(),
    day = 86400000;
  const stamp = (at: number) => new Date(at).toISOString().replace(/\D/g, "").slice(2, 14) + "Z";
  for (const [name, from, until] of [
    ["healthy", -1, 90],
    ["warning", -1, 20],
    ["failure", -1, 3],
    ["expired", -3, -2],
    ["future", 1, 90],
  ] as const)
    await run([
      "ca",
      "-batch",
      "-notext",
      "-config",
      config,
      "-extensions",
      "server",
      "-in",
      csr,
      "-out",
      join(fixtures, `${name}.crt`),
      "-startdate",
      stamp(now + from * day),
      "-enddate",
      stamp(now + until * day),
    ]);
  await run([
    "x509",
    "-req",
    "-in",
    csr,
    "-signkey",
    key,
    "-days",
    "90",
    "-extfile",
    config,
    "-extensions",
    "server",
    "-out",
    join(fixtures, "untrusted.crt"),
  ]);
  // The parent acceptance directory is 0700. Only the disposable fixture service receives
  // this read-only subdirectory; app/agent receive the PUBLIC CA certificate only.
  chmodSync(key, 0o644);
  return { directory: fixtures, ca };
}
