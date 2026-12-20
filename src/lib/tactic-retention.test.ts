import { describe, expect, it } from "vitest";
import { tacticHistoryRetentionInfo } from "./tactic-retention";

describe("event-relative tactic history retention", () => {
  it("keeps ten complete event-local calendar days after a multi-day event", () => {
    const info = tacticHistoryRetentionInfo({
      date: "2026-06-08",
      endDate: "2026-06-10",
      venue: { lat: 52.52, lng: 13.405 },
    }, new Date("2026-06-20T21:59:59Z"));
    expect(info.certain).toBe(true);
    expect(info.timezone).toBe("Europe/Berlin");
    expect(info.expiresOn).toBe("2026-06-21");
    expect(info.expiresAt?.toISOString()).toBe("2026-06-20T22:00:00.000Z");
    expect(info.expired).toBe(false);
    expect(tacticHistoryRetentionInfo({
      date: "2026-06-08",
      endDate: "2026-06-10",
      venue: { lat: 52.52, lng: 13.405 },
    }, new Date("2026-06-20T22:00:00Z")).expired).toBe(true);
  });

  it("uses the event timezone across winter UTC offsets", () => {
    const info = tacticHistoryRetentionInfo({
      date: "2026-01-09",
      endDate: "2026-01-10",
      venue: { lat: 40.7128, lng: -74.006 },
    }, new Date("2026-01-21T04:59:59Z"));
    expect(info.timezone).toBe("America/New_York");
    expect(info.expiresOn).toBe("2026-01-21");
    expect(info.expiresAt?.toISOString()).toBe("2026-01-21T05:00:00.000Z");
    expect(info.expired).toBe(false);
  });

  it("never treats uncertain dates or timezones as cleanup-eligible", () => {
    expect(tacticHistoryRetentionInfo({ date: "bad", endDate: "2026-01-10" }, new Date("2030-01-01T00:00:00Z")).certain).toBe(false);
    expect(tacticHistoryRetentionInfo({ date: "2026-02-31" }, new Date("2030-01-01T00:00:00Z")).certain).toBe(false);
    expect(tacticHistoryRetentionInfo({ date: "2026-01-10", endDate: "bad" }, new Date("2030-01-01T00:00:00Z")).certain).toBe(false);
    expect(tacticHistoryRetentionInfo({ date: "2026-01-10", endDate: "2026-01-01" }, new Date("2030-01-01T00:00:00Z")).certain).toBe(false);
    const noTz = tacticHistoryRetentionInfo({ date: "2026-01-10", endDate: "2026-01-10" }, new Date("2030-01-01T00:00:00Z"));
    expect(noTz.certain).toBe(false);
    expect(noTz.reason).toBe("uncertain-timezone");
    expect(noTz.expired).toBe(false);
  });
});
