import { connectDB } from "@/lib/db";
import { ActivityLog } from "@/lib/models";

/** Write one activity-log entry — fire-and-forget safe: logging must never
    break the mutation it describes. */
export async function logActivity(entry: {
  actor?: string;
  actorAcronym?: string;
  event: unknown;
  eventName?: string;
  action: string;
  detail?: string;
}): Promise<void> {
  try {
    await connectDB();
    await ActivityLog.create({
      actor: entry.actor || "",
      actorAcronym: entry.actorAcronym || "",
      event: entry.event,
      eventName: entry.eventName || "",
      action: entry.action,
      detail: entry.detail || "",
    });
  } catch {
    // audit logging is best-effort by design
  }
}
