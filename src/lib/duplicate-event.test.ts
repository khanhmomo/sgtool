import { describe, expect, it } from "vitest";
import {
  buildDuplicatedEvent,
  civilDiffDays,
  collectFileUrls,
  rewriteUrls,
  shiftDayLabel,
  shiftYmd,
  validYmd,
  type DuplicateSections,
} from "./duplicate-event";

const ALL: DuplicateSections = { info: true, briefing: true, roster: true, equipment: true, tactic: true, schedule: true, course: true, checklist: true };
const NONE: DuplicateSections = { info: false, briefing: false, roster: false, equipment: false, tactic: false, schedule: false, course: false, checklist: false };

function source(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "Cozumel 2026", type: "Triathlon",
    date: "2026-11-20", endDate: "2026-11-22",
    location: "Cozumel", country: "Mexico", organizer: "Org", website: "https://x",
    venue: { name: "Venue", notes: "Gate A" },
    hotels: [{ name: "H", checkIn: "Nov 19, 14:00", roomAssign: [{ id: "r1", room: "101", members: ["AA"] }] }],
    transport: [{ id: "t1", date: "2026-11-21", time: "05:30", label: "Hotel to venue" }],
    contacts: [{ id: "c1", role: "Event Manager", name: "Ana" }],
    notes: "private note",
    briefing: "# Briefing\nSee /uploads/map-brief.pdf for details",
    photographers: [
      { id: "p1", acronym: "AA", name: "Alex", cameras: "A9III", lenses: "70-200 f2.8", flashes: "yes", remoteCamera: "no" },
      { id: "p2", acronym: "BB", name: "Ben", lenses: "24-70" },
    ],
    positions: [{ id: "pos1", photographer: "AA", lat: 20.4, lng: -86.9, images: ["/uploads/scout1.jpg"], status: "confirmed" }],
    preSpots: [{ id: "ps1", name: "Bridge", lat: 20.5, lng: -86.8 }],
    course: { legs: [{ name: "Bike", sport: "bike", points: [{ lat: 20.4, lng: -86.9, d: 0 }], distanceKm: 180 }], fileName: "bike.gpx", updatedAt: "2026-01-01" },
    schedule: [
      { id: "s1", day: "2026-11-20", time: "06:00", title: "Check-in" },
      { id: "s2", day: "Nov 21", time: "05:00", title: "Transition opens" },
      { id: "s3", day: "Race day", time: "07:00", title: "Start" },
    ],
    tactic: [{ id: "lr1", spot: "Legacy spot", photographer: "AA" }],
    tacticPublished: true,
    tacticManaged: true,
    tacticDays: [
      { date: "2026-11-20", rows: [{ id: "r1", spot: "Swim", photographer: "AA" }], published: true, _sid: "x", _v: 4, _key: "k" },
      { date: "2026-11-21", rows: [], callTime: "06:00", published: true },
      { date: "2026-11-22", rows: [{ id: "r3", spot: "Finish" }] },
    ],
    hyrox: [],
    checklist: [{ id: "g1", title: "Prep", items: [{ id: "i1", text: "Charge batteries", done: true }] }],
    cameraCheck: { "2026-11-20": { p1: { checked: true } } },
    locationLogs: [{ id: "l1", acronym: "AA", lat: 1, lng: 2 }],
    shareSlug: "sourceslug123",
    teamLeaders: ["someotheruser"],
    documents: [{ id: "d1", title: "Doc", body: "x" }],
    ...over,
  };
}

describe("civil date helpers", () => {
  it("validates strict real civil dates", () => {
    expect(validYmd("2026-02-28")).toBe(true);
    expect(validYmd("2026-02-30")).toBe(false);
    expect(validYmd("2024-02-29")).toBe(true);
    expect(validYmd("18/10/2026")).toBe(false);
    expect(validYmd("")).toBe(false);
    expect(validYmd(null)).toBe(false);
  });
  it("computes civil diffs across month and year boundaries", () => {
    expect(civilDiffDays("2026-11-20", "2026-11-22")).toBe(2);
    expect(civilDiffDays("2026-12-31", "2027-01-01")).toBe(1);
    expect(civilDiffDays("2026-11-22", "2026-11-20")).toBe(-2);
  });
  it("shifts dates across boundaries without timezone drift", () => {
    expect(shiftYmd("2026-11-20", 365)).toBe("2027-11-20");
    expect(shiftYmd("2024-02-28", 1)).toBe("2024-02-29");
    expect(shiftYmd("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftYmd("2026-01-01", -1)).toBe("2025-12-31");
  });
});

describe("shiftDayLabel", () => {
  it("shifts strict dates", () => {
    expect(shiftDayLabel("2026-11-20", 365)).toBe("2027-11-20");
  });
  it("shifts month-name formats and preserves the written shape", () => {
    expect(shiftDayLabel("Nov 21", 365)).toBe("Nov 21");
    expect(shiftDayLabel("Oct 18", 5)).toBe("Oct 23");
    expect(shiftDayLabel("18 Oct", 5)).toBe("23 Oct");
    expect(shiftDayLabel("Oct 18 2026", 365)).toBe("Oct 18 2027");
    expect(shiftDayLabel("Nov 30", 1)).toBe("Dec 1");
  });
  it("leaves relative labels and uninterpretable text verbatim", () => {
    expect(shiftDayLabel("Race day", 365)).toBe("Race day");
    expect(shiftDayLabel("Day 2", 10)).toBe("Day 2");
    expect(shiftDayLabel("setup morning", 10)).toBe("setup morning");
    expect(shiftDayLabel("", 10)).toBe("");
    expect(shiftDayLabel(null, 10)).toBe("");
  });
  it("never shifts when the offset is zero", () => {
    expect(shiftDayLabel("2026-11-20", 0)).toBe("2026-11-20");
  });
  it("anchors year-less labels to the source event year for exact shifts", () => {
    // 2026-11-20 → 2027-11-19 is +364 days; the label must land exactly.
    const off = 364;
    expect(shiftDayLabel("Nov 21", off, "2026-11-20")).toBe("Nov 20");
    // events spanning New Year mean the following January
    expect(shiftDayLabel("Jan 2", 365, "2026-12-28")).toBe("Jan 2");
    expect(shiftDayLabel("Dec 29", 365, "2026-12-28")).toBe("Dec 29");
  });
});

describe("buildDuplicatedEvent — section copying", () => {
  it("copies all sections with shifted dates and stripped live state", () => {
    const { doc, summary } = buildDuplicatedEvent(source(), {
      name: "Cozumel 2027", date: "2027-11-19", endDate: "2027-11-21", sections: ALL,
    });
    expect(doc.name).toBe("Cozumel 2027");
    expect(doc.type).toBe("Triathlon");
    // 2026-11-20 → 2027-11-19 is +364 days
    const off = civilDiffDays("2026-11-20", "2027-11-19");
    expect(doc.tacticDays).toHaveLength(3);
    expect((doc.tacticDays as { date: string }[])[0].date).toBe(shiftYmd("2026-11-20", off));
    expect((doc.tacticDays as { date: string }[])[2].date).toBe(shiftYmd("2026-11-22", off));
    expect((doc.transport as { date: string }[])[0].date).toBe(shiftYmd("2026-11-21", off));
    expect((doc.schedule as { day: string }[])[0].day).toBe(shiftYmd("2026-11-20", off));
    expect(summary.copiedPhotographers).toBe(2);
    expect(summary.copiedPositions).toBe(1);
    expect(summary.dropped).toHaveLength(0);
  });

  it("strips publication flags, concurrency metadata and live activity", () => {
    const { doc } = buildDuplicatedEvent(source(), { name: "X", date: "2027-11-19", endDate: "2027-11-21", sections: ALL });
    const day0 = (doc.tacticDays as Record<string, unknown>[])[0];
    expect(day0.published).toBeUndefined();
    expect(day0._sid).toBeUndefined();
    expect(day0._v).toBeUndefined();
    expect(day0._key).toBeUndefined();
    expect(doc.tacticPublished).toBe(false);
    expect(doc.cameraCheck).toEqual({});
    expect(doc.locationLogs).toEqual([]);
    expect(doc.shareSlug).toBeUndefined();
    expect(doc.teamLeaders).toBeUndefined();
    expect(doc.status).toBeUndefined();
    expect(doc.tacticVersion).toBeUndefined();
  });

  it("resets checklist completion and keeps literal times", () => {
    const { doc } = buildDuplicatedEvent(source(), { name: "X", date: "2027-11-19", endDate: "2027-11-21", sections: ALL });
    expect((doc.checklist as { items: { done: boolean }[] }[])[0].items[0].done).toBe(false);
    expect((doc.schedule as { time: string }[])[0].time).toBe("06:00");
    expect((doc.transport as { time: string }[])[0].time).toBe("05:30");
  });

  it("copies nothing when no sections are selected", () => {
    const { doc } = buildDuplicatedEvent(source(), { name: "X", date: "2027-11-19", endDate: "2027-11-21", sections: NONE });
    expect(doc.photographers).toEqual([]);
    expect(doc.tacticDays).toEqual([]);
    expect(doc.briefing).toBe("");
    expect(doc.venue).toEqual({});
    expect(doc.course).toBeNull();
    expect(doc.checklist).toEqual([]);
    expect(doc.type).toBe("Triathlon"); // type is structural, always carried
  });

  it("equipment exclusion strips gear fields but keeps the roster", () => {
    const { doc } = buildDuplicatedEvent(source(), {
      name: "X", date: "2027-11-19", endDate: "2027-11-21",
      sections: { ...ALL, equipment: false },
    });
    const aa = (doc.photographers as Record<string, unknown>[])[0];
    expect(aa.acronym).toBe("AA");
    expect(aa.cameras).toBeUndefined();
    expect(aa.lenses).toBeUndefined();
    expect(aa.flashes).toBeUndefined();
    expect(aa.remoteCamera).toBeUndefined();
  });
});

describe("buildDuplicatedEvent — duration handling", () => {
  it("drops overflow tactic days explicitly when the target is shorter", () => {
    const { doc, summary } = buildDuplicatedEvent(source(), {
      name: "X", date: "2027-11-19", endDate: "2027-11-20", sections: ALL, // 2 days, source had 3
    });
    expect(doc.tacticDays).toHaveLength(2);
    expect(summary.dropped).toHaveLength(1);
    expect(summary.dropped[0]).toMatchObject({ kind: "tacticDay", date: "2026-11-22" });
  });

  it("copies categorical out-of-range tabs verbatim instead of dropping them", () => {
    const src = source({
      tacticDays: [
        { date: "2026-11-20", rows: [] },
        { date: "2026-11-25", label: "100K", rows: [{ id: "x" }] }, // outside the 3-day source range
      ],
    });
    const { doc, summary } = buildDuplicatedEvent(src, {
      name: "X", date: "2027-11-19", endDate: "2027-11-20", sections: ALL,
    });
    expect(doc.tacticDays).toHaveLength(2);
    const cat = (doc.tacticDays as { label?: string; date: string }[])[1];
    expect(cat.label).toBe("100K");
    expect(cat.date).toBe("2026-11-25"); // verbatim — not an event-relative day
    expect(summary.dropped).toHaveLength(0);
  });

  it("shifts multi-day endDate spans and never inverts them", () => {
    const src = source({ tacticDays: [{ date: "2026-11-20", endDate: "2026-11-22", label: "100K", rows: [] }] });
    const { doc } = buildDuplicatedEvent(src, { name: "X", date: "2027-11-19", endDate: "2027-11-21", sections: ALL });
    const d = (doc.tacticDays as { date: string; endDate: string }[])[0];
    const off = civilDiffDays("2026-11-20", "2027-11-19");
    expect(d.date).toBe(shiftYmd("2026-11-20", off));
    expect(d.endDate).toBe(shiftYmd("2026-11-22", off));
    expect(d.endDate >= d.date).toBe(true);
  });

  it("shifts hyrox days with the same rules and strips publication", () => {
    const src = source({
      type: "HYROX",
      hyrox: [
        { date: "2026-11-20", callTime: "07:00", published: true, jumpers: ["AA", "BB"], tactic: { shifts: [[]], switchGroups: [], breaks: [] }, _sid: "z" },
        { date: "2026-11-22", callTime: "08:00", tactic: { shifts: [[]], switchGroups: [], breaks: [] } },
      ],
    });
    const { doc, summary } = buildDuplicatedEvent(src, { name: "X", date: "2027-11-19", endDate: "2027-11-20", sections: ALL });
    expect(summary.copiedHyroxDays).toBe(1);
    expect(summary.dropped.filter((d) => d.kind === "hyroxDay")).toHaveLength(1);
    const d0 = (doc.hyrox as Record<string, unknown>[])[0];
    expect(d0.published).toBeUndefined();
    expect(d0._sid).toBeUndefined();
    expect(d0.callTime).toBe("07:00");
    expect(d0.jumpers).toEqual(["AA", "BB"]);
  });

  it("keeps dates verbatim with a warning when the source has no valid start date", () => {
    const src = source({ date: "", endDate: "" });
    const { doc, summary } = buildDuplicatedEvent(src, { name: "X", date: "2027-11-19", endDate: "2027-11-21", sections: ALL });
    expect((doc.tacticDays as { date: string }[])[0].date).toBe("2026-11-20");
    expect(summary.warnings.some((w) => w.includes("no valid start date"))).toBe(true);
  });
});

describe("file reference collection and rewriting", () => {
  it("collects local upload urls from copied content", () => {
    const { fileUrls } = buildDuplicatedEvent(source(), { name: "X", date: "2027-11-19", endDate: "2027-11-21", sections: ALL }, ["/uploads/"]);
    expect(fileUrls).toContain("/uploads/scout1.jpg");
    expect(fileUrls).toContain("/uploads/map-brief.pdf");
  });

  it("does not collect file urls from sections that are not copied", () => {
    const { fileUrls } = buildDuplicatedEvent(source(), { name: "X", date: "2027-11-19", endDate: "2027-11-21", sections: { ...NONE, course: true } }, ["/uploads/"]);
    expect(fileUrls).toContain("/uploads/scout1.jpg");
    expect(fileUrls).not.toContain("/uploads/map-brief.pdf"); // briefing off
  });

  it("collectFileUrls handles r2 prefixes and strips trailing punctuation", () => {
    const urls = collectFileUrls({ a: "see https://files.example.com/abc.jpg, and x" }, ["https://files.example.com/"]);
    expect([...urls]).toEqual(["https://files.example.com/abc.jpg"]);
  });

  it("rewriteUrls replaces references recursively without touching unmatched text", () => {
    const mapping = new Map([["/uploads/old.jpg", "https://cdn/new.jpg"]]);
    const out = rewriteUrls({ a: ["img /uploads/old.jpg end", "other"], b: 4 }, mapping) as { a: string[]; b: number };
    expect(out.a[0]).toBe("img https://cdn/new.jpg end");
    expect(out.a[1]).toBe("other");
    expect(out.b).toBe(4);
  });
});

describe("source immutability", () => {
  it("never mutates the source event object", () => {
    const src = source();
    const frozen = JSON.stringify(src);
    buildDuplicatedEvent(src, { name: "X", date: "2027-11-19", endDate: "2027-11-21", sections: ALL });
    expect(JSON.stringify(src)).toBe(frozen);
  });
});
