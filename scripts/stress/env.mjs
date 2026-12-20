import { MongoMemoryServer } from "mongodb-memory-server";
import net from "net";
import { spawn } from "child_process";
import { createWriteStream, readFileSync, writeFileSync } from "fs";
import path from "path";
import { assertIsolatedMongoUri, ensureDir, sleep, timedFetch, writeJson } from "./lib.mjs";

/** Fail-closed TCP breakpoint in front of the isolated mongod. The real server
 * always connects here, letting failure injection close existing connections
 * and reject new ones without touching any non-test database. */
export class MongoTcpProxy {
  constructor(targetPort) {
    this.targetPort = targetPort;
    this.server = null;
    this.port = 0;
    this.offline = false;
    this.sockets = new Set();
  }
  async start() {
    this.server = net.createServer((client) => {
      if (this.offline) { client.destroy(); return; }
      this.sockets.add(client);
      client.on("close", () => this.sockets.delete(client));
      const upstream = net.connect({ host: "127.0.0.1", port: this.targetPort });
      this.sockets.add(upstream);
      upstream.on("close", () => this.sockets.delete(upstream));
      upstream.on("error", () => client.destroy());
      client.on("error", () => upstream.destroy());
      client.pipe(upstream);
      upstream.pipe(client);
    });
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", resolve);
    });
    this.port = this.server.address().port;
    return this.port;
  }
  setOffline(v) {
    this.offline = !!v;
    if (v) for (const s of [...this.sockets]) s.destroy();
  }
  isOffline() { return this.offline; }
  async close() {
    for (const s of [...this.sockets]) s.destroy();
    if (this.server) await new Promise((r) => this.server.close(() => r()));
  }
}

export class StressEnvironment {
  constructor({ outDir, appCount = 2, basePort = 4300, seed = true, seedArgs = [] } = {}) {
    this.outDir = ensureDir(outDir || path.join(process.cwd(), ".stress-artifacts", "env"));
    this.appCount = appCount;
    this.basePort = basePort;
    this.shouldSeed = seed;
    this.seedArgs = seedArgs;
    this.mongo = null;
    this.proxy = null;
    this.apps = [];
    this.manifestPath = path.join(this.outDir, "fixture-manifest.json");
    this.envInfoPath = path.join(this.outDir, "environment.json");
    this.stopped = false;
  }

  async startMongo() {
    const dbName = `sgstress-${path.basename(this.outDir).replace(/[^a-z0-9-]/gi, "-").toLowerCase()}`;
    this.mongo = await MongoMemoryServer.create({
      instance: { dbName, storageEngine: "wiredTiger" },
    });
    const directUri = this.mongo.getUri(dbName);
    const targetPort = Number(new URL(directUri).port);
    this.proxy = new MongoTcpProxy(targetPort);
    await this.proxy.start();
    const appUri = `mongodb://127.0.0.1:${this.proxy.port}/${dbName}`;
    this.identity = {
      direct: assertIsolatedMongoUri(directUri),
      app: assertIsolatedMongoUri(appUri),
      directUri,
      appUri,
      dbName,
      mongoPid: this.mongo.instance?.childProcess?.pid || null,
    };
    writeJson(this.envInfoPath, { mongo: this.identity, startedAt: new Date().toISOString() });
    return this.identity;
  }

  async seed() {
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [
        "scripts/stress/seed.mjs",
        `--uri=${this.identity.directUri}`,
        `--out=${this.manifestPath}`,
        ...this.seedArgs,
      ], { cwd: process.cwd(), stdio: ["ignore", "inherit", "inherit"] });
      child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`fixture generation exited ${code}`)));
    });
    this.manifest = JSON.parse(readFileSync(this.manifestPath, "utf8"));
    if (this.manifest.database.name !== this.identity.dbName) {
      throw new Error("Fixture manifest database identity mismatch");
    }
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [
        "--import", "tsx", "scripts/stress/ensure-indexes.mjs",
        `--uri=${this.identity.directUri}`,
      ], { cwd: process.cwd(), stdio: ["ignore", "inherit", "inherit"] });
      child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`index initialization exited ${code}`)));
    });
    return this.manifest;
  }

  appEnv(port) {
    const storageDir = path.join(this.outDir, `storage-${port}`);
    ensureDir(storageDir);
    writeFileSync(path.join(storageDir, "seed.pdf"), Buffer.from("%PDF-1.4\n% isolated fixture file\n"));
    return {
      ...process.env,
      NODE_ENV: "production",
      MONGODB_URI: this.identity.appUri,
      AUTH_SECRET: `stress-auth-${path.basename(this.outDir)}`,
      AUTH_TRUST_HOST: "true",
      NEXTAUTH_URL: `http://127.0.0.1:${port}`,
      CRON_SECRET: `stress-cron-${path.basename(this.outDir)}`,
      GEMINI_API_KEY: "loadtest-mock-key",
      GMAIL_USER: "stress@example.invalid",
      GMAIL_APP_PASSWORD: "loadtest-mock-password",
      // Next.js automatically loads .env.local after process spawn. Explicitly
      // blank every external-storage credential here so provider configuration
      // from the developer machine can never become active inside the isolated
      // harness; shell-provided process.env values also lose to these entries.
      R2_ACCOUNT_ID: "",
      R2_ACCESS_KEY_ID: "",
      R2_SECRET_ACCESS_KEY: "",
      R2_BUCKET_NAME: "",
      R2_PUBLIC_BASE_URL: "",
      SGTOOL_LOADTEST_MOCKS: "1",
      SGTOOL_LOADTEST_STORAGE_DIR: storageDir,
      SGTOOL_LOADTEST_STORAGE_BASE: `http://127.0.0.1:${port}/api/loadtest-storage`,
      SGTOOL_LOADTEST_FAULT_FILE: path.join(this.outDir, "faults.json"),
      SGTOOL_LOADTEST_MAIL_LOG: path.join(this.outDir, "mail-log.jsonl"),
      SGTOOL_LOADTEST_RETENTION_PAUSE_SIGNAL: path.join(this.outDir, "retention-pause.json"),
      TELEMETRY_SAMPLE_RATE: "1",
      TELEMETRY_RUM_SAMPLE_RATE: "1",
      TACTIC_HISTORY_CLEANUP_APPROVED: "1",
    };
  }

  async launchApp(index) {
    const nextBin = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
    const port = this.basePort + index;
    const log = createWriteStream(path.join(this.outDir, `app-${port}.log`), { flags: "a" });
    const child = spawn(process.execPath, [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(port)], {
      cwd: process.cwd(),
      env: this.appEnv(port),
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.pipe(log);
    child.stderr.pipe(log);
    const app = { port, pid: child.pid, child, base: `http://127.0.0.1:${port}`, log, index };
    child.on("exit", (code, signal) => {
      writeJson(path.join(this.outDir, `app-${port}-exit.json`), { at: new Date().toISOString(), code, signal });
    });
    this.apps[index] = app;
    await this.waitForApp(app);
    return app;
  }

  async startApps() {
    for (let i = 0; i < this.appCount; i++) await this.launchApp(i);
    writeJson(this.envInfoPath, {
      mongo: this.identity,
      apps: this.apps.map(({ port, pid, base }) => ({ port, pid, base })),
      manifest: this.manifestPath,
      startedAt: new Date().toISOString(),
    });
    return this.apps;
  }

  async killApp(index, signal = "SIGKILL") {
    const app = this.apps[index];
    if (!app) return;
    try { app.child.kill(signal); } catch {}
    await new Promise((resolve) => {
      if (app.child.exitCode !== null || app.child.signalCode) return resolve();
      const timer = setTimeout(resolve, 5000);
      app.child.once("exit", () => { clearTimeout(timer); resolve(); });
    });
  }

  async restartApp(index) {
    await this.killApp(index, "SIGTERM");
    return this.launchApp(index);
  }

  async waitForApp(app, timeoutMs = 60000) {
    const deadline = Date.now() + timeoutMs;
    let last = "";
    while (Date.now() < deadline) {
      if (app.child.exitCode !== null) throw new Error(`app ${app.port} exited ${app.child.exitCode}: ${last}`);
      const res = await timedFetch(null, "env.diagnostics", `${app.base}/api/loadtest-diagnostics`, {
        headers: { authorization: `Bearer ${this.cronSecret()}` },
      }).catch(() => null);
      if (res?.ok && res.json?.mongo) {
        const db = res.json.mongo.name;
        const host = res.json.mongo.host;
        if (db !== this.identity.dbName || !["127.0.0.1", "localhost"].includes(host)) {
          throw new Error(`runtime database identity mismatch on ${app.port}: ${host}/${db}`);
        }
        return res.json;
      }
      last = `${res?.status || "no response"} ${res?.text?.slice(0, 180) || res?.error || ""}`;
      await sleep(500);
    }
    throw new Error(`app ${app.port} did not become ready: ${last}`);
  }

  cronSecret() { return `stress-cron-${path.basename(this.outDir)}`; }

  async start() {
    await this.startMongo();
    if (this.shouldSeed) await this.seed();
    await this.startApps();
    return this;
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    for (const app of this.apps.filter(Boolean)) {
      try { app.child.kill("SIGTERM"); } catch {}
    }
    await Promise.all(this.apps.filter(Boolean).map((app) => new Promise((r) => {
      if (app.child.exitCode !== null || app.child.signalCode) return r();
      const timer = setTimeout(() => { try { app.child.kill("SIGKILL"); } catch {}; r(); }, 5000);
      app.child.once("exit", () => { clearTimeout(timer); r(); });
    })));
    await this.proxy?.close().catch(() => {});
    await this.mongo?.stop().catch(() => {});
  }
}
