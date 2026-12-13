import assert from "node:assert/strict";
import { generateTlsFixtures } from "./tls-fixtures";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const protocol = process.argv[2] ?? "http";
assert(
  ["http", "http-json", "tcp", "dns", "tls", "websocket", "icmp"].includes(protocol),
  "Choose http, http-json, tcp, dns, tls, websocket or icmp",
);
const root = fileURLToPath(new URL("../", import.meta.url));
// Colima shares the project tree, but macOS's /var/folders temporary directory need not be mounted.
// data/ is excluded from Git and the Docker build context, including these temporary secrets.
mkdirSync(join(root, "data"), { recursive: true });
const directory = mkdtempSync(join(root, "data", "agent-docker-test-"));
const project = "ispeachy-agent-test-" + randomBytes(5).toString("hex");
const origin = "https://app.test";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const values: Record<string, string> = {
  ADMIN_EMAIL: "agent-smoke@example.com",
  ADMIN_PASSWORD: randomBytes(24).toString("hex"),
  BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
  ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  BETTER_AUTH_URL: origin,
  AGENT_SERVER_URL: origin,
  AGENT_ENROLLMENT_TOKEN: "",
};
const webhookSecret = randomBytes(32).toString("hex");
const envFile = join(directory, "test.env"),
  caPath = join(directory, "root.crt");
const override = join(directory, "compose.json");
const secretValues = new Set([
  ...Object.values(values).filter((v) => v.length >= 24),
  webhookSecret,
]);
const secrets = () => [...secretValues];
function redact(text: string) {
  for (const secret of secrets()) text = text.replaceAll(secret, "[redacted]");
  return text;
}
function saveEnv() {
  writeFileSync(
    envFile,
    Object.entries(values)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n"),
    { mode: 0o600 },
  );
}
function docker(args: string[], quiet = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      cwd: root,
      env: { ...process.env, ...values },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (data: Buffer) => {
        output += data.toString();
        if (!quiet) process.stdout.write(redact(data.toString()));
      });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve(output) : reject(new Error("Docker command failed: " + redact(output))),
    );
  });
}
const compose = (args: string[], quiet = false) =>
  docker(
    [
      "compose",
      "--project-name",
      project,
      "--env-file",
      envFile,
      "-f",
      "compose.agent.yaml",
      "-f",
      override,
      ...args,
    ],
    quiet,
  );
async function port() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}
async function until(check: () => Promise<boolean>, label: string, timeout = 130000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) {
    if (await check()) return;
    await pause(2000);
  }
  throw new Error("Timed out: " + label);
}

// This public-numbered subnet exists only on an isolated Docker test bridge. No Internet
// endpoint is used or spoofed: this tests the unchanged public-address/pinned-DNS policy
// with a controlled local target, rather than disabling it to allow RFC1918/loopback.
// Minimal deterministic authoritative fixture, not production DNS transport code.
const dnsFixture = `
if(process.env.TEST_PROTOCOL==='dns'){
 const encodeName=name=>Buffer.concat(name.replace(/\\.$/,'').split('.').map(label=>{const b=Buffer.from(label);return Buffer.concat([Buffer.from([b.length]),b]);}).concat([Buffer.from([0])]));
 const dns=createUdpSocket('udp4');
 dns.on('message',(message,peer)=>{
  if(message.length<17 || message.readUInt16BE(4)!==1)return;
  let end=12;const labels=[];
  while(end<message.length && message[end]!==0){const size=message[end++];if(size>63||end+size>message.length)return;labels.push(message.subarray(end,end+size).toString());end+=size;}
  end++;if(end+4>message.length)return;
  const name=labels.join('.').toLowerCase(),type=message.readUInt16BE(end),question=message.subarray(12,end+4);
  if(name==='timeout.example')return;
  if(name==='monitor.example')checks.push({from:peer.address,at:Date.now(),status});
  let code=name==='missing.example'?3:name==='failure.example'?2:0,data;
  if(!code && name!=='empty.example'){
   if(type===1)data=Buffer.from(name==='private-answer.example'?[10,0,0,5]:status===200?[192,0,2,10]:[192,0,2,99]);
   if(type===28){data=Buffer.alloc(16);data.writeUInt16BE(0x2001,0);data.writeUInt16BE(0xdb8,2);data.writeUInt16BE(0x10,14);}
   if(type===5)data=encodeName('alias.example');
   if(type===2)data=encodeName('ns.example');
   if(type===15)data=name==='nullmx.example'?Buffer.from([0,0,0]):Buffer.concat([Buffer.from([0,10]),encodeName('mail.example')]);
   if(type===16)data=Buffer.from([4,112,97,114,116,4,32,116,119,111]);
  }
  const header=Buffer.alloc(12);header.writeUInt16BE(message.readUInt16BE(0),0);header.writeUInt16BE(0x8180|code,2);header.writeUInt16BE(1,4);header.writeUInt16BE(data?1:0,6);
  let answer=Buffer.alloc(0);
  if(data){const prefix=Buffer.alloc(12);prefix.writeUInt16BE(0xc00c,0);prefix.writeUInt16BE(type,2);prefix.writeUInt16BE(1,4);prefix.writeUInt32BE(30,6);prefix.writeUInt16BE(data.length,10);answer=Buffer.concat([prefix,data]);}
  dns.send(Buffer.concat([header,question,answer]),peer.port,peer.address);
 });
 dns.bind(53,'0.0.0.0');
}
`;
const tlsFixture = `
let tlsPayloadBytes=0;
if(process.env.TEST_PROTOCOL==='tls'){
 const key=readFileSync('/tls/target.key'), cert=name=>readFileSync('/tls/'+name+'.crt');
 const contexts=Object.fromEntries(['healthy','warning','failure','expired','future','untrusted'].map(name=>[name,createSecureContext({key,cert:cert(name)})]));
 const server=createTlsServer({key,cert:cert('healthy'),SNICallback:(name,done)=>done(null,contexts[name==='target.example'?(status===200?'healthy':status===201?'warning':'failure'):({'warn.example':'warning','fail.example':'failure','expired.example':'expired','future.example':'future','untrusted.example':'untrusted'}[name]||'healthy')])},socket=>{
  socket.on('data',data=>{tlsPayloadBytes+=data.length;});socket.on('error',()=>{});socket.end();
 });
 // A probe may close immediately after client-side verification, before the server emits
 // secureConnection (especially with TLS 1.3). Count transport accepts, not completed
 // server-side handshakes, so connection ownership assertions don't depend on that race.
 server.on('connection',socket=>checks.push({from:socket.remoteAddress.replace(/^::ffff:/,''),at:Date.now(),status}));
 server.on('tlsClientError',()=>{});server.listen(24443,'0.0.0.0');
 const hanging=createTcpServer(socket=>{socket.on('error',()=>{});socket.on('end',()=>socket.destroy());});hanging.listen(24444,'0.0.0.0');
}
`;
const websocketFixture = `
if(process.env.TEST_PROTOCOL==='websocket'){
 const {createRequire}=await import('node:module');
 const {WebSocketServer}=createRequire(import.meta.resolve('@ispeachy/probes/node'))('ws');
 const {createServer:createHttpsServer}=await import('node:https');
 const key=readFileSync('/tls/target.key'),cert=name=>readFileSync('/tls/'+name+'.crt');
 const contexts=Object.fromEntries(['healthy','expired','future','untrusted'].map(name=>[name,createSecureContext({key,cert:cert(name)})]));
 const wss=new WebSocketServer({noServer:true,perMessageDeflate:false});
 const upgrade=(req,socket,head)=>{
  const path=new URL(req.url,'http://fixture').pathname;
  socket.on('error',()=>{});socket.on('end',()=>socket.destroy());
  if(path==='/socket')checks.push({from:socket.remoteAddress.replace(/^::ffff:/,''),at:Date.now(),status,host:req.headers.host,sni:socket.servername,extensions:req.headers['sec-websocket-extensions']});
  if(path==='/hang'){socket.resume();return;}
  if(path==='/redirect'){socket.end('HTTP/1.1 302 Found\\r\\nLocation: ws://127.0.0.1/secret\\r\\nContent-Length: 0\\r\\n\\r\\n');socket.resume();return;}
  wss.handleUpgrade(req,socket,head,client=>{
   client.on('error',()=>{});
   client.on('message',data=>{websocketMessages.push(data.toString());if(path==='/echo')client.send(data,{binary:false});});
   if(path==='/socket')client.send(status===200?'ready':'degraded');
   if(path==='/greeting')client.send('  Hello\\nworld ');
   if(path==='/empty')client.send('');
   if(path==='/first'){client.send('secret target text');client.send('ready');}
   if(path==='/binary')client.send(Buffer.from('secret target text'));
   if(path==='/closed')client.close(1000,'secret target reason');
   if(path==='/large')client.send('x'.repeat(65537));
   if(path==='/limit')client.send('x'.repeat(65536));
   if(path==='/fragments')for(let i=0;i<34;i++)client.send('x',{binary:false,fin:i===33});
   if(path==='/control')for(let i=0;i<17;i++)client.ping('bounded');
   if(path==='/ping'){client.ping('ping');client.on('pong',()=>client.send('ready'));}
   if(path==='/protocol')socket.write(Buffer.from([0x83,0x00]));
  });
 };
 httpFixture.on('upgrade',upgrade);
 const secure=createHttpsServer({key,cert:cert('healthy'),SNICallback:(name,done)=>done(null,contexts[({'expired.example':'expired','future.example':'future','untrusted.example':'untrusted'}[name]||'healthy')])});
 secure.on('tlsClientError',()=>{});secure.on('upgrade',upgrade);secure.listen(24443,'0.0.0.0');
}
`;
const fixture = `
import {createServer} from 'node:http';
import {createServer as createTcpServer} from 'node:net';
import {createSocket as createUdpSocket} from 'node:dgram';
import {createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createServer as createTlsServer,createSecureContext} from 'node:tls';
let status=200; const checks=[], events=[], websocketMessages=[];
const tcp=createTcpServer(socket=>{if(process.env.TEST_PROTOCOL==='tcp')checks.push({from:socket.remoteAddress.replace(/^::ffff:/,''),at:Date.now(),status:200});socket.end();});
tcp.listen(23456,'0.0.0.0');
${dnsFixture}
${tlsFixture}
const httpFixture=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://fixture'); let body='';
 for await(const chunk of req){body+=chunk;if(body.length>16384){res.writeHead(413);res.end();return;}}
 res.setHeader('content-type','application/json');
 if(path.pathname==='/control'){
  if(path.searchParams.has('reset')){checks.length=0;websocketMessages.length=0;res.end('{}');return;}
  status=Number(path.searchParams.get('status'));
  if(process.env.TEST_PROTOCOL==='tcp'){
   if(status!==200 && tcp.listening)await new Promise(r=>tcp.close(r));
   if(status===200 && !tcp.listening)await new Promise(r=>tcp.listen(23456,'0.0.0.0',r));
  }
  res.end('{}');return;
 }
 if(path.pathname==='/events'){res.end(JSON.stringify({checks,events,tlsPayloadBytes,websocketMessages}));return;}
 if(path.pathname==='/receiver'){
  const valid=req.headers['x-ispeachy-signature']==='sha256='+createHmac('sha256',process.env.WEBHOOK_SECRET).update(body).digest('hex');
  if(!valid){res.writeHead(403);res.end('{}');return;}
  events.push({payload:JSON.parse(body),idempotencyKey:req.headers['idempotency-key'],validSignature:valid});res.end('{}');return;
 }
 if(path.pathname==='/json-invalid'){res.end('secret invalid response');return;}
 if(path.pathname==='/json-limit'){res.end('['.repeat(33)+'0'+']'.repeat(33));return;}
 if(path.pathname==='/json-large'){res.end(JSON.stringify('x'.repeat(65536)));return;}
 if(path.pathname==='/json-redirect'){res.writeHead(302,{location:'/target'});res.end();return;}
 if(path.pathname==='/target'){
  checks.push({from:req.socket.remoteAddress.replace(/^::ffff:/,''),at:Date.now(),status});
  if(process.env.TEST_PROTOCOL==='http-json'){
   res.writeHead(200);res.end(JSON.stringify({status:status===200?'ok':'degraded',ready:status===200,items:[{healthy:true}],'a/b':{'~key':null},count:42}));return;
  }
  res.writeHead(status);res.end(status===200?'healthy':'unavailable');return;
 }
 res.end('{}');
}).listen(80,'0.0.0.0');
${websocketFixture}
`;
type Events = {
  checks: { from: string; at: number; status: number }[];
  events: { payload: { status: string }; idempotencyKey: string; validSignature: boolean }[];
};
let cookie = "",
  ca: Buffer,
  httpsPort: number,
  fixturePort: number;
function request(
  path: string,
  method = "GET",
  payload?: unknown,
): Promise<{ status: number; body: string; cookies: string[] }> {
  return new Promise((resolve, reject) => {
    const body = payload === undefined ? undefined : JSON.stringify(payload);
    const outgoing = httpsRequest(
      {
        hostname: "127.0.0.1",
        port: httpsPort,
        servername: "app.test",
        ca,
        method,
        path,
        headers: {
          host: "app.test",
          origin,
          cookie,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        timeout: 10000,
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
          if (text.length > 1048576) response.destroy(new Error("Response too large"));
        });
        response.once("error", reject);
        response.once("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body: text,
            cookies: response.headers["set-cookie"] ?? [],
          }),
        );
      },
    );
    outgoing.once("timeout", () => outgoing.destroy(new Error("Request timed out")));
    outgoing.once("error", reject);
    outgoing.end(body);
  });
}
async function api(path: string, method = "GET", payload?: unknown) {
  const response = await request(path, method, payload);
  assert(response.status >= 200 && response.status < 300, `API ${path}: HTTP ${response.status}`);
  return JSON.parse(response.body) as Record<string, unknown>;
}
async function events(): Promise<Events> {
  const response = await fetch(`http://127.0.0.1:${fixturePort}/events`, {
    signal: AbortSignal.timeout(10000),
  });
  assert(response.ok);
  return (await response.json()) as Events;
}
async function targetStatus(status: number) {
  const response = await fetch(`http://127.0.0.1:${fixturePort}/control?status=${status}`, {
    method: "POST",
    signal: AbortSignal.timeout(10000),
  });
  assert(response.ok);
}
async function fingerprint() {
  return (
    await compose(
      [
        "exec",
        "-T",
        "agent",
        "node",
        "-e",
        `
    const fs=require('node:fs'),crypto=require('node:crypto');
    const dir='/app/data',p=dir+'/credential.json',s=fs.statSync(p);
    if(process.getuid()===0 || (s.mode&0o777)!==0o600 || (fs.statSync(dir).mode&0o777)!==0o700 || fs.existsSync('/app/.env') || process.env.ADMIN_PASSWORD)process.exit(1);
    console.log(crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'));
  `,
      ],
      true,
    )
  ).trim();
}
let started = false;
try {
  await docker(["info", "--format", "{{.OSType}}/{{.Architecture}}"]);
  httpsPort = await port();
  do {
    fixturePort = await port();
  } while (fixturePort === httpsPort);
  writeFileSync(caPath, "", { mode: 0o644 });
  const caddyFile = join(directory, "Caddyfile");
  writeFileSync(caddyFile, "app.test {\n tls internal\n reverse_proxy ispeachy:3000\n}\n");
  saveEnv();
  writeFileSync(
    override,
    JSON.stringify(
      {
        services: {
          agent: {
            image: project + "-agent:local",
            ...(protocol === "icmp"
              ? {
                  build: { target: "agent-icmp-runtime" },
                  sysctls: { "net.ipv4.ping_group_range": "1000 1000" },
                }
              : {}),
            environment: {
              NODE_EXTRA_CA_CERTS: "/app/test-ca.crt",
              ...(protocol === "icmp" ? { AGENT_ENABLE_ICMP: "true" } : {}),
            },
            volumes: [
              { type: "bind", source: caPath, target: "/app/test-ca.crt", read_only: true },
            ],
            networks: ["default", "targets"],
          },
          ispeachy: {
            image: project + "-app:local",
            build: { context: root, target: "runtime" },
            environment: {
              ...Object.fromEntries(
                Object.entries(values).filter(([name]) => !name.startsWith("AGENT_")),
              ),
              DATABASE_PATH: "/app/data/ispeachy.sqlite",
              MAX_MONITORS: "20",
              ...(["tls", "websocket"].includes(protocol)
                ? { NODE_EXTRA_CA_CERTS: "/app/test-tls-ca.crt" }
                : {}),
            },
            volumes: [
              "app-data:/app/data",
              ...(["tls", "websocket"].includes(protocol)
                ? [`${join(directory, "tls-fixture", "ca.crt")}:/app/test-tls-ca.crt:ro`]
                : []),
            ],
            networks: ["default", "targets"],
            init: true,
            security_opt: ["no-new-privileges:true"],
            cap_drop: ["ALL"],
          },
          caddy: {
            image:
              "caddy:2.11.7-alpine@sha256:eb4d35b7452d1ab6171fbdbe8d9275b2301dad6dad92115d91e19fb9b24d510f",
            ports: [`127.0.0.1:${httpsPort}:443`],
            volumes: [
              `${caddyFile}:/etc/caddy/Caddyfile:ro`,
              "caddy-data:/data",
              "caddy-config:/config",
            ],
            networks: { default: { aliases: ["app.test"] } },
            depends_on: { ispeachy: { condition: "service_healthy" } },
          },
          fixture: {
            image: project + "-agent:local",
            entrypoint: ["node", "--input-type=module", "-e", fixture],
            healthcheck: {
              test: [
                "CMD",
                "node",
                "-e",
                "fetch('http://127.0.0.1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
              ],
              interval: "3s",
              timeout: "2s",
              retries: 10,
            },
            environment: { WEBHOOK_SECRET: webhookSecret, TEST_PROTOCOL: protocol },
            ...(["tls", "websocket"].includes(protocol)
              ? { volumes: [`${join(directory, "tls-fixture")}:/tls:ro`] }
              : {}),
            ports: [`127.0.0.1:${fixturePort}:80`],
            networks: {
              default: {},
              targets: {
                ipv4_address: `11.254.${1 + (randomBytes(1)[0] % 250)}.10`,
                aliases: [
                  "target.example",
                  "webhook.example",
                  "warn.example",
                  "fail.example",
                  "expired.example",
                  "future.example",
                  "untrusted.example",
                  "wrong.example",
                ],
              },
            },
            security_opt: ["no-new-privileges:true"],
            cap_drop: ["ALL"],
          },
        },
        volumes: { "app-data": {}, "caddy-data": {}, "caddy-config": {} },
        networks: { targets: { internal: true, ipam: { config: [] } } },
      },
      null,
      2,
    ),
  );
  // Match IPAM to the random fixture address without reserving any host/global route.
  const config = JSON.parse(readFileSync(override, "utf8"));
  config.networks.targets.ipam.config = [
    { subnet: config.services.fixture.networks.targets.ipv4_address.replace(/\.10$/, ".0/24") },
  ];
  writeFileSync(override, JSON.stringify(config, null, 2));
  if (["tls", "websocket"].includes(protocol)) {
    const fixtures = await generateTlsFixtures(
      directory,
      config.services.fixture.networks.targets.ipv4_address,
    );
    writeFileSync(caPath, readFileSync(fixtures.ca), { mode: 0o644 });
  }
  console.log("[agent:docker] Building actual application and agent images.");
  await compose(["build", "ispeachy", "agent"]);
  started = true;
  await compose(["up", "-d", "--wait", "--wait-timeout", "180", "ispeachy", "caddy", "fixture"]);
  await until(
    async () => {
      try {
        await compose(["cp", "caddy:/data/caddy/pki/authorities/local/root.crt", caPath], true);
        return true;
      } catch {
        return false;
      }
    },
    "Caddy local CA generation",
    30000,
  );
  if (["tls", "websocket"].includes(protocol))
    writeFileSync(
      caPath,
      Buffer.concat([readFileSync(caPath), readFileSync(join(directory, "tls-fixture", "ca.crt"))]),
    );
  ca = readFileSync(caPath);
  await until(
    async () => {
      try {
        return (await request("/api/health")).status === 200;
      } catch {
        return false;
      }
    },
    "verified HTTPS application startup",
    60000,
  );
  const login = await request("/api/auth/sign-in/email", "POST", {
    email: values.ADMIN_EMAIL,
    password: values.ADMIN_PASSWORD,
  });
  assert.equal(login.status, 200);
  assert(login.cookies.some((c) => /;\s*secure/i.test(c)));
  cookie = login.cookies.map((c) => c.split(";")[0]).join("; ");
  assert(cookie);
  const created = await api("/api/v1/agents", "POST", { name: "Container smoke agent" });
  const agentId = String(created.id);
  values.AGENT_ENROLLMENT_TOKEN = String(created.enrollmentToken);
  secretValues.add(values.AGENT_ENROLLMENT_TOKEN);
  secretValues.add(cookie);
  saveEnv();
  await compose(["up", "-d", "--wait", "--wait-timeout", "90", "agent"]);
  if (protocol !== "icmp") {
    const defaultPolicy = await compose(
      [
        "exec",
        "-T",
        "agent",
        "node",
        "--input-type=module",
        "-e",
        "import {existsSync} from 'node:fs';if(existsSync('/usr/bin/ping')||process.env.AGENT_ENABLE_ICMP==='true')process.exit(1);console.log('default-icmp-disabled')",
      ],
      true,
    );
    assert(defaultPolicy.includes("default-icmp-disabled"));
  }
  const originalFingerprint = await fingerprint();
  assert.match(originalFingerprint, /^[a-f0-9]{64}$/);
  const agentState = (await api("/api/v1/agents")).items as {
    id: string;
    enrolledAt: number;
    status: string;
  }[];
  assert.equal(agentState.length, 1);
  assert.equal(agentState[0].status, "online");
  const enrolledAt = agentState[0].enrolledAt;
  values.AGENT_ENROLLMENT_TOKEN = "";
  saveEnv();
  await compose(["up", "-d", "--force-recreate", "--wait", "--wait-timeout", "90", "agent"]);
  assert.equal(
    await fingerprint(),
    originalFingerprint,
    "Credential must survive recreation without bootstrap token",
  );
  assert.equal(
    ((await api("/api/v1/agents")).items as typeof agentState)[0].enrolledAt,
    enrolledAt,
  );
  const channel = await api("/api/v1/channels", "POST", {
    name: "Container signed webhook",
    type: "webhook",
    url: "http://webhook.example/receiver",
    secret: webhookSecret,
  });
  if (protocol === "tcp") {
    const local = await compose(
      [
        "exec",
        "-T",
        "ispeachy",
        "node",
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
      import {executeNodeJob} from './packages/probes/src/node.ts';
      import {monitorInput} from './packages/contracts/src/index.ts';
      const config=monitorInput.parse({name:'Local TCP',type:'tcp',host:'target.example',port:23456,timeout:5});
      const result=await executeNodeJob({id:crypto.randomUUID(),slot:Date.now(),expiresAt:Date.now()+45000,config});
      if(!result.ok)process.exit(1);console.log('node-tcp-ok');
    `,
      ],
      true,
    );
    assert(local.includes("node-tcp-ok"));
    const blackhole = config.services.fixture.networks.targets.ipv4_address.replace(/\.10$/, ".99");
    const bounded = await compose(
      [
        "exec",
        "-T",
        "agent",
        "node",
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
      import {executeNodeJob} from '@ispeachy/probes/node';
      import {monitorInput} from '@ispeachy/contracts';
      const run=(host)=>executeNodeJob({id:crypto.randomUUID(),slot:Date.now(),expiresAt:Date.now()+45000,config:monitorInput.parse({name:'Policy',type:'tcp',host,port:23456,timeout:1})});
      const timeout=await run('${blackhole}');
      if(timeout.ok || timeout.message!=='TCP connection timed out')throw new Error('Expected bounded connect timeout');
      for(const host of ['127.0.0.1','169.254.169.254','caddy']){
        let blocked=false;try{await run(host);}catch{blocked=true;}
        if(!blocked)throw new Error('Private literal/DNS policy bypass');
      }
      console.log('tcp-timeout-policy-ok');
    `,
      ],
      true,
    );
    assert(bounded.includes("tcp-timeout-policy-ok"));
    assert((await fetch(`http://127.0.0.1:${fixturePort}/control?reset=1`, { method: "POST" })).ok);
    console.log(
      "[agent:docker] Node-local TCP, real connect timeout, private literal/metadata/DNS policy passed.",
    );
  }
  const resolverAddress = config.services.fixture.networks.targets.ipv4_address;
  if (protocol === "dns") {
    const check = await compose(
      [
        "exec",
        "-T",
        "ispeachy",
        "node",
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
      import {executeNodeJob} from './packages/probes/src/node.ts';
      import {monitorInput} from './packages/contracts/src/index.ts';
      const run=(overrides={})=>executeNodeJob({id:crypto.randomUUID(),slot:Date.now(),expiresAt:Date.now()+45000,config:monitorInput.parse({name:'DNS acceptance',type:'dns',dnsName:'native.example',dnsRecord:'A',resolver:'${resolverAddress}',timeout:1,...overrides})});
      const records={A:'192.0.2.10',AAAA:'2001:0db8:0:0:0:0:0:10',CNAME:'ALIAS.EXAMPLE.',NS:'ns.example',MX:'10 MAIL.EXAMPLE.',TXT:'part two'};
      for(const [dnsRecord,answer] of Object.entries(records))if(!(await run({dnsRecord,expectedAnswers:[answer],dnsMatch:'exact'})).ok)throw new Error('Record assertion failed: '+dnsRecord);
      if(!(await run({dnsName:'nullmx.example',dnsRecord:'MX',expectedAnswers:['0 .'],dnsMatch:'exact'})).ok)throw new Error('Null MX assertion failed');
      if(!(await run({dnsName:'private-answer.example',expectedAnswers:['10.0.0.5']})).ok)throw new Error('Record data was incorrectly treated as a connection destination');
      for(const dnsName of ['missing.example','empty.example'])if((await run({dnsName})).ok)throw new Error('Expected missing record');
      for(const overrides of [{dnsName:'failure.example'},{dnsName:'timeout.example'},{resolver:'127.0.0.1'},{resolver:'169.254.169.254'}]){
        let blocked=false;try{await run(overrides);}catch{blocked=true;}if(!blocked)throw new Error('Resolver infrastructure/policy must not be a target observation');
      }
      console.log('dns-native-records-policy-timeout-ok');
    `,
      ],
      true,
    );
    assert(check.includes("dns-native-records-policy-timeout-ok"));
    console.log(
      "[agent:docker] Native DNS A/AAAA/CNAME/MX/TXT/NS assertions, missing records, resolver timeout/SERVFAIL and private resolver policy passed.",
    );
  }
  if (protocol === "tls") {
    for (const service of ["ispeachy", "agent"]) {
      const check = await compose(
        [
          "exec",
          "-T",
          service,
          "node",
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
        import {executeNodeJob} from '${service === "agent" ? "@ispeachy/probes/node" : "./packages/probes/src/node.ts"}';
        import {monitorInput} from '${service === "agent" ? "@ispeachy/contracts" : "./packages/contracts/src/index.ts"}';
        const run=(overrides={},signal)=>executeNodeJob({id:crypto.randomUUID(),slot:Date.now(),expiresAt:Date.now()+45000,config:monitorInput.parse({name:'TLS acceptance',type:'tls',host:'target.example',port:24443,timeout:2,tlsWarnDays:30,tlsFailDays:7,...overrides})},signal);
        const hostname=await run(),ip=await run({host:'${resolverAddress}'});if(!hostname.ok || !ip.ok)throw new Error('Valid hostname/IP SAN certificate rejected on ${service}: '+JSON.stringify({hostname,ip}));
        const warning=await run({host:'warn.example'});if(!warning.ok || !warning.message.startsWith('TLS expiry warning'))throw new Error('Warning threshold failed');
        for(const [host,state] of [['fail.example','verified'],['expired.example','expired'],['future.example','not-yet-valid'],['wrong.example','hostname'],['untrusted.example','invalid']]){
          const result=await run({host});if(result.ok || result.tls?.state!==state)throw new Error('Wrong certificate result: '+host+' '+JSON.stringify(result));
        }
        const timeout=await run({port:24444,timeout:1});if(timeout.ok || timeout.tls?.state!=='timeout')throw new Error('Hanging handshake not bounded');
        const refused=await run({port:24445});if(refused.ok || refused.tls?.state!=='connection')throw new Error('Refusal not detected');
        const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),100);let cancelled=false;try{await run({port:24444},controller.signal);}catch{cancelled=true;}finally{clearTimeout(timer);}if(!cancelled)throw new Error('Cancellation fabricated observation');
        for(const host of ['127.0.0.1','169.254.169.254','caddy']){let blocked=false;try{await run({host});}catch{blocked=true;}if(!blocked)throw new Error('Private literal/DNS policy bypass');}
        console.log('tls-certificates-timeout-policy-ok');
      `,
        ],
        true,
      );
      assert(check.includes("tls-certificates-timeout-policy-ok"));
    }
    assert((await fetch(`http://127.0.0.1:${fixturePort}/control?reset=1`, { method: "POST" })).ok);
    const events = (await fetch(`http://127.0.0.1:${fixturePort}/events`).then((response) =>
      response.json(),
    )) as { tlsPayloadBytes: number };
    assert.equal(events.tlsPayloadBytes, 0);
    console.log(
      "[agent:docker] Actual native/agent TLS hostname/IP SAN, chain trust, expired/future certificates, expiry thresholds, timeout/refusal/cancellation and private destination policy passed; no application payload sent.",
    );
  }
  if (protocol === "http-json") {
    for (const service of ["ispeachy", "agent"]) {
      const check = await compose(
        [
          "exec",
          "-T",
          service,
          "node",
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
        import {executeNodeJob} from '${service === "agent" ? "@ispeachy/probes/node" : "./packages/probes/src/node.ts"}';
        import {monitorInput} from '${service === "agent" ? "@ispeachy/contracts" : "./packages/contracts/src/index.ts"}';
        const run=(overrides={})=>executeNodeJob({id:crypto.randomUUID(),slot:Date.now(),expiresAt:Date.now()+45000,config:monitorInput.parse({name:'JSON acceptance',type:'http-json',url:'http://target.example/target',timeout:2,jsonAssertions:[{pointer:'/ready',operator:'equals',value:true}],...overrides})});
        const assertions=[{pointer:'',operator:'exists'},{pointer:'/status',operator:'equals',value:'ok'},{pointer:'/items/0/healthy',operator:'equals',value:true},{pointer:'/a~1b/~0key',operator:'equals',value:null},{pointer:'/missing',operator:'notExists'},{pointer:'/count',operator:'notEquals',value:'42'}];
        if(!(await run({jsonAssertions:assertions})).ok || !(await run({url:'http://target.example/json-redirect'})).ok)throw new Error('Typed JSON paths/redirect failed');
        const invalid=await run({url:'http://target.example/json-invalid'});if(invalid.ok || JSON.stringify(invalid).includes('secret'))throw new Error('Invalid JSON not sanitized');
        for(const url of ['http://target.example/json-limit','http://target.example/json-large','http://127.0.0.1','http://caddy']){let blocked=false;try{await run({url});}catch{blocked=true;}if(!blocked)throw new Error('JSON limits/policy must be infrastructure failures');}
        console.log('http-json-native-agent-assertions-policy-ok');
      `,
        ],
        true,
      );
      assert(check.includes("http-json-native-agent-assertions-policy-ok"));
    }
    assert((await fetch(`http://127.0.0.1:${fixturePort}/control?reset=1`, { method: "POST" })).ok);
    console.log(
      "[agent:docker] Actual Node/agent HTTP JSON typed pointers, all operators, invalid response sanitation, redirects and size/depth/private-destination policy passed.",
    );
  }
  if (protocol === "websocket") {
    for (const service of ["ispeachy", "agent"]) {
      const check = await compose(
        [
          "exec",
          "-T",
          service,
          "node",
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
        import {executeNodeJob} from '${service === "agent" ? "@ispeachy/probes/node" : "./packages/probes/src/node.ts"}';
        import {monitorInput} from '${service === "agent" ? "@ispeachy/contracts" : "./packages/contracts/src/index.ts"}';
        const run=(overrides={},signal)=>executeNodeJob({id:crypto.randomUUID(),slot:Date.now(),expiresAt:Date.now()+45000,config:monitorInput.parse({name:'WebSocket acceptance',type:'websocket',url:'wss://target.example:24443/socket',timeout:2,...overrides})},signal);
        if(!(await run()).ok || !(await run({url:'wss://${resolverAddress}:24443/socket'})).ok)throw new Error('Valid WSS hostname/IP certificate rejected');
        const state=await fetch('http://target.example/events').then(r=>r.json());if(state.websocketMessages.length)throw new Error('Handshake sent application data');
        for(const prefix of ['ws://target.example','wss://target.example:24443']){
          const message={wsMode:'message',wsExpected:'ready'};
          if(!(await run({...message,url:prefix+'/socket'})).ok)throw new Error('First message assertion failed');
          if(!(await run({...message,url:prefix+'/echo',wsSend:'request',wsExpected:'request'})).ok)throw new Error('Single text send failed');
          if(!(await run({...message,url:prefix+'/echo',wsSend:'',wsExpected:''})).ok)throw new Error('Empty text send failed');
          if(!(await run({...message,url:prefix+'/greeting',wsMatch:'contains',wsExpected:'Hello\\nworld'})).ok)throw new Error('Literal text contains failed');
          if(!(await run({...message,url:prefix+'/limit',wsMatch:'contains',wsExpected:'x'})).ok || !(await run({...message,url:prefix+'/ping'})).ok)throw new Error('Exact message budget/ping-pong failed');
          for(const [path,state] of [['/first','mismatch'],['/binary','binary'],['/closed','closed'],['/protocol','protocol'],['/redirect','handshake']]){const result=await run({...message,url:prefix+path});if(result.ok || result.websocket?.state!==state || JSON.stringify(result).includes('secret'))throw new Error('Unsafe/incorrect target failure: '+path);}
          for(const path of ['/large','/fragments','/control']){let blocked=false;try{await run({...message,url:prefix+path});}catch{blocked=true;}if(!blocked)throw new Error('Message limits must be infrastructure failures');}
          for(const path of ['/hang','/wait']){const result=await run({...message,url:prefix+path,timeout:1});if(result.ok || result.websocket?.state!=='timeout')throw new Error('Handshake/message timeout not bounded');}
        }
        for(const host of ['wrong.example','expired.example','future.example','untrusted.example']){const result=await run({url:'wss://'+host+':24443/socket'});if(result.ok || result.websocket?.state!=='tls')throw new Error('WSS verification bypass: '+host+' '+JSON.stringify(result));}
        const refused=await run({url:'ws://target.example:24445/socket'});if(refused.ok || refused.websocket?.state!=='connection')throw new Error('Refusal not detected');
        const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),100);let cancelled=false;try{await run({url:'wss://target.example:24443/wait',wsMode:'message',wsExpected:'ready'},controller.signal);}catch{cancelled=true;}finally{clearTimeout(timer);}if(!cancelled)throw new Error('Cancellation fabricated observation');
        for(const host of ['127.0.0.1','2130706433','0x7f000001','169.254.169.254','caddy']){let blocked=false;try{await run({url:'ws://'+host+'/socket'});}catch{blocked=true;}if(!blocked)throw new Error('Private literal/DNS policy bypass');}
        console.log('websocket-native-agent-assertions-tls-budgets-policy-ok');
      `,
        ],
        true,
      );
      assert(check.includes("websocket-native-agent-assertions-tls-budgets-policy-ok"));
      // The second executor starts with the same no-application-send assertion.
      assert(
        (await fetch(`http://127.0.0.1:${fixturePort}/control?reset=1`, { method: "POST" })).ok,
      );
    }
    console.log(
      "[agent:docker] Actual Node/agent WS/WSS handshake, literal/empty/first-message assertions, bounded sends, TLS chain/hostname/IP-SAN, redirects, budgets, timeout/refusal/cancellation and private destination policy passed.",
    );
  }
  if (protocol === "icmp") {
    const check = await compose(
      [
        "exec",
        "-T",
        "agent",
        "node",
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
      import assert from 'node:assert/strict';
      import {readFileSync,readdirSync} from 'node:fs';
      import {verifyIcmpSupport,executeIcmp} from '@ispeachy/probes/icmp';
      import {monitorInput} from '@ispeachy/contracts';
      assert.equal(process.getuid(),1000);
      assert.match(readFileSync('/proc/self/status','utf8'),/CapEff:\\s+0000000000000000/);
      await verifyIcmpSupport();
      const config=monitorInput.parse({name:'Actual ping',type:'icmp',host:'target.example',timeout:1});
      const observation=await executeIcmp(config);
      assert.equal(observation.ok,true);assert.equal(observation.icmp.state,'reply');
      assert.equal(observation.latency,observation.icmp.roundTripMs);
      for(const timeout of [1,5,10]){
        const start=Date.now();
        const absent=await executeIcmp({...config,host:'${config.services.fixture.networks.targets.ipv4_address.replace(/\.10$/, ".250")}',timeout});
        assert.equal(absent.ok,false);assert.equal(absent.latency,null);
        assert.equal(absent.icmp.state,'no-reply');assert(Date.now()-start<timeout*1000);
      }
      const controller=new AbortController();setTimeout(()=>controller.abort(),50);
      await assert.rejects(executeIcmp({...config,host:'${config.services.fixture.networks.targets.ipv4_address.replace(/\.10$/, ".250")}',timeout:10},controller.signal));
      const pings=readdirSync('/proc').filter(p=>/^[0-9]+$/.test(p)).filter(p=>{
        try{return readFileSync('/proc/'+p+'/comm','utf8').trim()==='ping';}catch{return false;}
      });
      assert.equal(pings.length,0,'Aborted ping child must be reaped');
      console.log('icmp-no-raw-capability-reply-and-reaping-ok');
    `,
      ],
      true,
    );
    assert(check.includes("icmp-no-raw-capability-reply-and-reaping-ok"));
    assert.equal(
      (await compose(["exec", "-T", "agent", "/usr/sbin/getcap", "/usr/bin/ping"], true)).trim(),
      "",
    );
    const permission = await docker(
      [
        "run",
        "--rm",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges:true",
        "--sysctl",
        "net.ipv4.ping_group_range=1 0",
        "--entrypoint",
        "node",
        project + "-agent:local",
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
        import {verifyIcmpSupport} from '@ispeachy/probes/icmp';
        try{await verifyIcmpSupport();process.exitCode=1;}
        catch{console.log('icmp-missing-permissions-rejected');}
      `,
      ],
      true,
    );
    assert(permission.includes("icmp-missing-permissions-rejected"));
  }
  const monitor = await api("/api/v1/monitors", "POST", {
    name: `Controlled container ${protocol.toUpperCase()} target`,
    type: protocol,
    agentId,
    ...(protocol === "icmp"
      ? { host: "target.example" }
      : protocol === "tcp"
        ? { host: "target.example", port: 23456 }
        : protocol === "websocket"
          ? { url: "wss://target.example:24443/socket", wsMode: "message", wsExpected: "ready" }
          : protocol === "tls"
            ? { host: "target.example", port: 24443, tlsWarnDays: 30, tlsFailDays: 7 }
            : protocol === "dns"
              ? {
                  dnsName: "monitor.example",
                  dnsRecord: "A",
                  resolver: resolverAddress,
                  expectedAnswers: ["192.0.2.10"],
                  dnsMatch: "exact",
                }
              : {
                  url: "http://target.example/target",
                  ...(protocol === "http-json"
                    ? { jsonAssertions: [{ pointer: "/ready", operator: "equals", value: true }] }
                    : {}),
                }),
    timeout: 10,
    channelIds: [channel.id],
  });
  const monitorId = String(monitor.id),
    detail = () => api(`/api/v1/monitors/${monitorId}`);
  await api(`/api/v1/monitors/${monitorId}/agent`, "PUT", { agentId });
  await until(async () => (await detail()).status === "up", "first real agent observation");
  console.log(
    `[agent:docker] HTTPS enrollment, secure state/recreation and assigned ${protocol.toUpperCase()} execution passed.`,
  );
  if (protocol === "tls") {
    await targetStatus(201);
    await until(
      async () => String((await detail()).message).startsWith("TLS expiry warning"),
      "scheduled certificate expiry warning",
    );
    assert.equal((await detail()).status, "up");
    const events = (await fetch(`http://127.0.0.1:${fixturePort}/events`).then((response) =>
      response.json(),
    )) as Events;
    assert.equal(
      events.events.length,
      0,
      "Advisory warnings must not fabricate DOWN notifications",
    );
    console.log(
      "[agent:docker] Scheduled agent warning persisted as advisory UP without incident notifications.",
    );
  }
  const setIcmpHost = (host: string) =>
    api(`/api/v1/monitors/${monitorId}`, "PUT", {
      name: "Controlled ICMP target",
      type: "icmp",
      host,
      agentId,
      timeout: 10,
      channelIds: [channel.id],
    });
  if (protocol === "icmp")
    await setIcmpHost(
      config.services.fixture.networks.targets.ipv4_address.replace(/\.10$/, ".250"),
    );
  else await targetStatus(503);
  await until(
    async () => (await detail()).status === "down",
    "two failed checks and DOWN transition",
    190000,
  );
  await until(
    async () => (await events()).events.some((e) => e.payload.status === "down"),
    "signed DOWN webhook",
    90000,
  );
  if (protocol === "icmp") await setIcmpHost("target.example");
  else await targetStatus(200);
  await until(async () => (await detail()).status === "up", "recovery observation");
  await until(
    async () => (await events()).events.some((e) => e.payload.status === "recovery"),
    "signed recovery webhook",
    90000,
  );
  const observed = await events();
  assert.equal(observed.events.length, 2);
  assert(observed.events.every((e) => e.validSignature && e.idempotencyKey));
  const agentContainer = (await compose(["ps", "--quiet", "agent"], true)).trim();
  const inspected = JSON.parse(await docker(["inspect", agentContainer], true))[0];
  const address = inspected.NetworkSettings.Networks[project + "_targets"].IPAddress;
  if (protocol === "icmp")
    assert.equal(observed.checks.length, 0, "ICMP must not substitute HTTP checks");
  else assert(observed.checks.length >= (protocol === "tcp" ? 2 : 4));
  assert(
    observed.checks.every((c) => c.from === address),
    "Only the assigned agent may execute the target",
  );
  console.log(
    `[agent:docker] Actual pinned ${protocol === "icmp" ? "Linux iputils" : "Node"} transport, DOWN/recovery and signed delivered webhooks passed.`,
  );
  await compose(["stop", "-t", "20", "agent"]);
  const count = (await events()).checks.length,
    lastChecked = (await detail()).lastChecked;
  await until(
    async () => (await detail()).status === "stale",
    "offline coverage becomes stale",
    190000,
  );
  await until(
    async () => ((await api("/api/v1/agents")).items as typeof agentState)[0].status === "offline",
    "offline heartbeat",
    120000,
  );
  assert.equal(
    (await events()).checks.length,
    count,
    "No application fallback during offline coverage",
  );
  assert.equal((await detail()).lastChecked, lastChecked, "No invented target observations");
  assert.equal(
    (await events()).events.length,
    2,
    "Agent loss must not fabricate a DOWN notification",
  );
  await compose(["up", "-d", "--wait", "--wait-timeout", "90", "agent"]);
  assert.equal(await fingerprint(), originalFingerprint);
  await until(async () => (await detail()).status === "up", "restarted agent resumes observations");
  await api(`/api/v1/agents/${agentId}`, "DELETE");
  await until(
    async () => {
      const id = (await compose(["ps", "--all", "--quiet", "agent"], true)).trim();
      const state = JSON.parse(await docker(["inspect", id], true))[0];
      return (
        state.State.Status === "exited" && state.State.ExitCode === 1 && state.RestartCount === 3
      );
    },
    "revocation terminates agent and bounded restarts",
    60000,
  );
  await until(async () => (await detail()).status === "stale", "revoked assignment remains stale");
  assert.equal((await events()).events.length, 2);
  const deliveries = (await api("/api/v1/deliveries")).items as { status: string }[];
  assert.equal(deliveries.length, 2);
  assert(deliveries.every((d) => d.status === "sent"));
  console.log(
    "[agent:docker] Offline/stale without fallback, credential restart persistence and revocation passed.",
  );
  console.log(
    "[agent:docker] PASS: isolated actual container acceptance; no production resources changed.",
  );
} catch (error) {
  // Safe lifecycle diagnostics only: never dump encrypted config, payloads or credentials.
  if (started && cookie)
    await api("/api/v1/deliveries").then(
      (data) =>
        console.error(
          "[agent:docker] Delivery lifecycle:",
          JSON.stringify(
            (data.items as { kind: string; status: string; attempts: number }[]).map(
              ({ kind, status, attempts }) => ({ kind, status, attempts }),
            ),
          ),
        ),
      () => {},
    );
  if (started)
    await compose(["logs", "--no-color", "--tail", "50"], true).then(
      (logs) => console.error(redact(logs)),
      () => {},
    );
  throw error;
} finally {
  try {
    if (started) await compose(["down", "--volumes", "--remove-orphans"], true);
  } finally {
    await docker(["image", "rm", project + "-agent:local", project + "-app:local"], true).catch(
      () => {},
    );
    rmSync(directory, { recursive: true, force: true });
  }
}
