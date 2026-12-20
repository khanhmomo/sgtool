import mongoose from "mongoose";

function objectId(id) {
  return new mongoose.Types.ObjectId(String(id));
}

function collectPlan(node, out = { stages: [], indexes: [] }) {
  if (!node || typeof node !== "object") return out;
  if (node.stage) out.stages.push(node.stage);
  if (node.indexName) out.indexes.push(node.indexName);
  for (const child of node.inputStage ? [node.inputStage] : []) collectPlan(child, out);
  for (const child of node.inputStages || []) collectPlan(child, out);
  for (const child of node.shards || []) collectPlan(child.winningPlan || child.executionStages, out);
  return out;
}

async function explainQuery(db, spec) {
  const cursor = db.collection(spec.collection).find(spec.filter);
  if (spec.projection) cursor.project(spec.projection);
  if (spec.sort) cursor.sort(spec.sort);
  if (spec.limit) cursor.limit(spec.limit);
  const raw = await cursor.explain("executionStats");
  const execution = raw.executionStats || {};
  const plan = collectPlan(raw.queryPlanner?.winningPlan || execution.executionStages || {});
  return {
    name: spec.name,
    collection: spec.collection,
    filterKeys: Object.keys(spec.filter || {}),
    nReturned: execution.nReturned ?? null,
    totalKeysExamined: execution.totalKeysExamined ?? null,
    totalDocsExamined: execution.totalDocsExamined ?? null,
    executionTimeMillis: execution.executionTimeMillis ?? null,
    stages: [...new Set(plan.stages)],
    indexNames: [...new Set(plan.indexes)],
    usesCollectionScan: plan.stages.includes("COLLSCAN"),
  };
}

async function collectionStats(db) {
  const rows = await db.listCollections({}, { nameOnly: true }).toArray();
  const out = {};
  for (const row of rows.sort((a, b) => a.name.localeCompare(b.name))) {
    try {
      const s = await db.command({ collStats: row.name });
      out[row.name] = {
        count: s.count || 0,
        sizeBytes: s.size || 0,
        storageBytes: s.storageSize || 0,
        avgObjSize: s.avgObjSize || 0,
        nindexes: s.nindexes || 0,
        totalIndexBytes: s.totalIndexSize || 0,
      };
    } catch {}
  }
  return out;
}

async function telemetryDbSummary(db, { since = null } = {}) {
  const match = { kind: "db", ver: { $ne: "stress-fixture" } };
  if (since) match.ts = { $gte: since };
  const rows = await db.collection("telemetryrequests").aggregate([
    { $match: match },
    {
      $group: {
        _id: "$route",
        count: { $sum: 1 },
        avgMs: { $avg: "$durMs" },
        maxMs: { $max: "$durMs" },
        errors: { $sum: { $cond: ["$ok", 0, 1] } },
        latencyPercentiles: { $percentile: { input: "$durMs", p: [0.5, 0.95, 0.99], method: "approximate" } },
        over50ms: { $sum: { $cond: [{ $gte: ["$durMs", 50] }, 1, 0] } },
        over100ms: { $sum: { $cond: [{ $gte: ["$durMs", 100] }, 1, 0] } },
      },
    },
    { $sort: { maxMs: -1 } },
    { $limit: 40 },
  ]).toArray().catch(() => []);
  return rows.map((r) => ({
    route: r._id,
    count: r.count,
    avgMs: Math.round((r.avgMs || 0) * 100) / 100,
    p50Ms: Math.round((r.latencyPercentiles?.[0] || 0) * 100) / 100,
    p95Ms: Math.round((r.latencyPercentiles?.[1] || 0) * 100) / 100,
    p99Ms: Math.round((r.latencyPercentiles?.[2] || 0) * 100) / 100,
    maxMs: Math.round((r.maxMs || 0) * 100) / 100,
    errors: r.errors,
    over50ms: r.over50ms,
    over100ms: r.over100ms,
  }));
}

/** Representative execution-plan and database-resource evidence for the exact
    isolated fixture. These are measurements of the memory-server deployment,
    not proof of production MongoDB capacity. */
export async function analyzeDatabase(runtime, { label = "final", since = null } = {}) {
  const db = runtime.db;
  const event = runtime.outdoor()[0];
  const eventObjectId = objectId(event.id);
  const owner = await db.collection("users").findOne({ email: event.ownerEmail }, { projection: { _id: 1 } });
  const ownerId = owner?._id || eventObjectId;
  const now = new Date();
  const horizon = new Date(now.getTime() - 3 * 86400000).toISOString().slice(0, 10);
  const revision = await db.collection("tacticrevisions").findOne({}, { projection: { eventId: 1, scopeType: 1, scopeKey: 1 } });
  const revisionEventId = revision?.eventId || eventObjectId;
  const note = await db.collection("operationalnotes").findOne({ eventId: eventObjectId }, { projection: { day: 1 } });

  const specs = [
    {
      name: "public-event-by-share-slug",
      collection: "events",
      filter: { shareSlug: event.slug },
    },
    {
      name: "authorized-event-by-id",
      collection: "events",
      filter: { _id: eventObjectId, $or: [{ ownerId }, { teamLeaders: ownerId }] },
    },
    {
      name: "lifecycle-candidate-scan",
      collection: "events",
      filter: {
        statusMode: { $in: ["auto", "manual"] },
        status: { $nin: ["archived"] },
        $or: [
          { status: { $in: ["planning", "ready", "live"] } },
          { status: "completed", endDate: { $gte: horizon } },
          { status: "completed", endDate: "", date: { $gte: horizon } },
        ],
      },
      projection: { name: 1, status: 1, statusMode: 1, date: 1, endDate: 1 },
    },
    {
      name: "tactic-revisions-event-scope-recent",
      collection: "tacticrevisions",
      filter: {
        eventId: revisionEventId,
        scopeType: revision?.scopeType || "tactic-day",
        scopeKey: revision?.scopeKey || "__missing_scope__",
      },
      sort: { createdAt: -1 },
      limit: 50,
    },
    {
      name: "tactic-revisions-event-total-cap-scan",
      collection: "tacticrevisions",
      filter: { eventId: revisionEventId },
      sort: { createdAt: -1 },
      limit: 300,
    },
    {
      name: "operations-event-day-recent",
      collection: "operationalnotes",
      filter: { eventId: eventObjectId, day: note?.day || event.date },
      sort: { createdAt: -1 },
      limit: 100,
    },
    {
      name: "telemetry-kind-route-recent",
      collection: "telemetryrequests",
      filter: { kind: "api", route: "/api/events/[id]" },
      sort: { ts: -1 },
      limit: 100,
    },
    {
      name: "pageviews-event-recent",
      collection: "pageviews",
      filter: { event: eventObjectId },
      sort: { createdAt: -1 },
      limit: 100,
    },
  ];

  const explains = [];
  for (const spec of specs) {
    try { explains.push(await explainQuery(db, spec)); }
    catch (e) { explains.push({ name: spec.name, collection: spec.collection, error: e instanceof Error ? e.message : String(e) }); }
  }

  let server = null;
  try {
    const s = await db.admin().serverStatus();
    const latency = {};
    for (const [kind, v] of Object.entries(s.opLatencies || {})) {
      latency[kind] = {
        ops: v.ops || 0,
        totalLatencyMicros: v.latency || 0,
        averageLatencyMicros: v.ops ? Math.round((v.latency || 0) / v.ops) : null,
      };
    }
    server = {
      connections: s.connections || null,
      opcounters: s.opcounters || null,
      opLatencies: latency,
      documentMetrics: s.metrics?.document || null,
      operationMetrics: s.metrics?.operation || null,
      queryExecutorMetrics: s.metrics?.queryExecutor || null,
      writeConflictMetricAvailable: s.metrics?.writeConflicts !== undefined,
      writeConflicts: s.metrics?.writeConflicts ?? null,
    };
  } catch (e) {
    server = { error: e instanceof Error ? e.message : String(e) };
  }

  return {
    label,
    at: new Date().toISOString(),
    limitation: "mongodb-memory-server runs a local single-member WiredTiger instance on this workstation; absolute database latency, cache behavior, replication behavior and write-conflict internals are not production MongoDB/Atlas evidence.",
    explains,
    stats: await collectionStats(db),
    server,
    telemetryDbOperations: await telemetryDbSummary(db, { since }),
    telemetrySince: since ? since.toISOString() : null,
  };
}

export function compareCollectionStats(before, after) {
  const out = {};
  const b = before?.stats || {};
  const a = after?.stats || {};
  for (const name of new Set([...Object.keys(b), ...Object.keys(a)])) {
    out[name] = {
      countDelta: (a[name]?.count || 0) - (b[name]?.count || 0),
      sizeBytesDelta: (a[name]?.sizeBytes || 0) - (b[name]?.sizeBytes || 0),
      storageBytesDelta: (a[name]?.storageBytes || 0) - (b[name]?.storageBytes || 0),
      finalCount: a[name]?.count || 0,
      finalSizeBytes: a[name]?.sizeBytes || 0,
      finalStorageBytes: a[name]?.storageBytes || 0,
    };
  }
  return out;
}
