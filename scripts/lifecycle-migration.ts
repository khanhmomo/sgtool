/**
 * Lifecycle migration — bring existing events under automatic management.
 *
 *   npx tsx scripts/lifecycle-migration.ts            → DRY-RUN report only
 *   npx tsx scripts/lifecycle-migration.ts --apply    → perform the migration
 *
 * What it does per event:
 *   - evaluates the correct lifecycle status with the shared engine rules
 *   - reports conflicts between the stored status and the schedule
 *   - NEVER touches archived events
 *   - NEVER touches events the engine cannot safely evaluate — they are
 *     flagged for administrative review instead
 *
 * --apply sets statusMode:"auto" on every non-archived event and writes the
 * evaluated status ONLY where it differs, as engine transitions (audit-logged).
 * Events whose stored status contradicts the schedule are reported BEFORE
 * anything is written — read the dry-run output first.
 */
import mongoose from "mongoose";
import { readFileSync } from "fs";
import { evaluateLifecycle, type LifecycleStatus } from "../src/lib/lifecycle";

// .env.local without a dotenv dependency
for (const line of readFileSync(".env.local", "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, "");
}

const APPLY = process.argv.includes("--apply");

async function main() {
  await mongoose.connect(process.env.MONGODB_URI!);
  const db = mongoose.connection.db!;
  const events = await db.collection("events").find({}).toArray();

  console.log(`\n=== LIFECYCLE MIGRATION ${APPLY ? "— APPLYING" : "— DRY RUN (nothing is written)"} ===\n`);

  const stats = { total: 0, archived: 0, alreadyCorrect: 0, wouldTransition: 0, flagged: 0, conflicts: 0 };
  const transitions: { name: string; from: string; to: string; reason: string }[] = [];
  const flagged: { name: string; why: string }[] = [];
  const flaggedIds: import("mongodb").ObjectId[] = [];

  for (const e of events) {
    stats.total++;
    const status = (e.status || "planning") as LifecycleStatus;
    if (status === "archived") { stats.archived++; continue; }

    const evaluation = evaluateLifecycle({
      date: e.date, endDate: e.endDate, type: e.type, status, ownerAcronym: e.ownerAcronym,
      positions: e.positions, venue: e.venue, course: e.course, photographers: e.photographers,
      tacticPublished: e.tacticPublished, tacticDays: e.tacticDays, hyrox: e.hyrox,
    });

    if (!evaluation.targetStatus) {
      stats.flagged++;
      flagged.push({ name: e.name, why: evaluation.explanation });
      flaggedIds.push(e._id);
      continue;
    }

    if (evaluation.targetStatus === status) {
      stats.alreadyCorrect++;
      continue;
    }

    stats.wouldTransition++;
    const conflict =
      (status === "live" && evaluation.targetStatus !== "live") ||
      ((status === "planning" || status === "ready") && evaluation.targetStatus === "live");
    if (conflict) stats.conflicts++;
    transitions.push({
      name: e.name,
      from: status,
      to: evaluation.targetStatus,
      reason: `${evaluation.reason}${conflict ? " — CONTRADICTS stored status" : ""}`,
    });

    if (APPLY) {
      await db.collection("events").updateOne(
        { _id: e._id, status }, // conditional — a concurrent manual edit cancels
        {
          $set: {
            status: evaluation.targetStatus,
            statusMode: "auto",
            lifecycleFlag: "",
            lifecycleEvaluatedAt: new Date(),
          },
        }
      );
      await db.collection("activitylogs").insertOne({
        actor: "lifecycle-engine", actorAcronym: "SYS",
        event: e._id, eventName: e.name,
        action: "status_changed",
        detail: `auto (migration): ${status} → ${evaluation.targetStatus} — ${evaluation.explanation}`,
        createdAt: new Date(),
      });
    } else if (APPLY === false) {
      // dry-run: still nothing written
    }
  }

  if (APPLY) {
    // everyone else joins auto-management without a status write —
    // EXCEPT events the evaluation flagged as unsafe to assess: opting those
    // into automatic management would let the engine act on data it already
    // told us it cannot trust. They stay manual until a human reviews them.
    await db.collection("events").updateMany(
      { status: { $nin: ["archived"] }, statusMode: { $exists: false }, _id: { $nin: flaggedIds } },
      { $set: { statusMode: "auto", lifecycleEvaluatedAt: new Date() } }
    );
  }

  console.log(`events total:        ${stats.total}`);
  console.log(`archived (untouched): ${stats.archived}`);
  console.log(`already correct:     ${stats.alreadyCorrect}`);
  console.log(`${APPLY ? "transitioned:" : "would transition:"}  ${stats.wouldTransition}  (${stats.conflicts} contradict the stored status)`);
  console.log(`flagged for review:  ${stats.flagged}\n`);

  if (transitions.length) {
    console.log("── transitions ──");
    for (const t of transitions) console.log(`  ${t.name}\n    ${t.from} → ${t.to}   [${t.reason}]`);
    console.log();
  }
  if (flagged.length) {
    console.log("── flagged — needs administrative review (never auto-touched) ──");
    for (const f of flagged) console.log(`  ${f.name}\n    ${f.why}`);
    console.log();
  }
  if (!APPLY) console.log("dry run complete — re-run with --apply to perform the migration\n");

  await mongoose.disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
