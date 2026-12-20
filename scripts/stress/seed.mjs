#!/usr/bin/env node
/**
 * Generate the isolated SGTool stress-test corpus. The script positively
 * verifies a localhost sgstress-* database, drops only that database, and uses
 * deterministic pseudo-random distributions so campaigns are reproducible.
 */
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { gzipSync } from "zlib";
import {
  addDaysYmd, assertIsolatedMongoUri, choice, clone, dateRangeYmd, int,
  mulberry32, parseArgs, uuid, writeJson, ymdLocal,
} from "./lib.mjs";

const args = parseArgs();
const uri = args.uri || process.env.MONGODB_URI || "";
const outFile = args.out || "fixture-manifest.json";
const identity = assertIsolatedMongoUri(uri);
const rnd = mulberry32(Number(args.seed || 20261220));
const PASSWORD = "StressTest!2026";

const FIRST = ["An","Minh","Thu","Huy","Linh","Khoa","Trang","Duc","Mai","Son","Elena","Mateo","Ava","Liam","Noah","Mila","Sofia","Lucas","Emma","Chen","Yuki","Priya","Lars","Nina","Omar","Zoe","Felix","Anna","Marco","Julia"];
const LAST = ["Nguyen","Tran","Le","Pham","Hoang","Vo","Dang","Bui","Do","Ngo","Garcia","Smith","Brown","Miller","Wilson","Tanaka","Sharma","Meyer","Hansen","Ali","Rossi","Silva","Kim","Chen","Novak","Kumar"];
const LOCATIONS = [
  { city: "Houston", country: "United States", lat: 29.7604, lng: -95.3698 },
  { city: "Vancouver", country: "Canada", lat: 49.2827, lng: -123.1207 },
  { city: "Berlin", country: "Germany", lat: 52.52, lng: 13.405 },
  { city: "London", country: "United Kingdom", lat: 51.5072, lng: -0.1276 },
  { city: "Bangkok", country: "Thailand", lat: 13.7563, lng: 100.5018 },
  { city: "Tokyo", country: "Japan", lat: 35.6762, lng: 139.6503 },
  { city: "Sydney", country: "Australia", lat: -33.8688, lng: 151.2093 },
  { city: "Auckland", country: "New Zealand", lat: -36.8509, lng: 174.7645 },
];
const OUTDOOR_TYPES = ["Triathlon", "IRONMAN 70.3", "Marathon", "Trail Run", "Cycling Gran Fondo", "Obstacle Race"];
const HYROX_TYPES = ["HYROX", "HYROX Youngstars"];
const STATIONS = ["SkiErg", "Sled Push", "Sled Pull", "Burpees", "Rowing", "Farmers Carry", "Sandbag Lunges", "Wall Ball", "Finish", "Hero Wall", "LS Arch"];

function person(i) {
  return `${choice(rnd, FIRST)} ${choice(rnd, LAST)} ${i}`;
}
function acr(i) {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  return `${letters[i % letters.length]}${letters[Math.floor(i / letters.length) % letters.length]}${String(i % 97).padStart(2, "0")}`;
}
function makeRoster(size) {
  return Array.from({ length: size }, (_, i) => ({
    id: `p${i + 1}-${crypto.randomBytes(3).toString("hex")}`,
    acronym: acr(i + 1),
    name: person(i + 1),
    phone: `+1 555 ${String(1000 + i).padStart(4, "0")}`,
    email: `photographer${i + 1}@stress.invalid`,
    role: i === 0 ? "Team Leader" : choice(rnd, ["Photographer", "Photographer", "Photographer", "Drone", "LS"]),
    vehicle: choice(rnd, ["", "Car", "Motorbike", "Bike", "Van"]),
    notes: rnd() < 0.2 ? "Synthetic stress-test roster member" : "",
    cameras: choice(rnd, ["Sony A7 IV", "Sony A9 III, Sony A7 IV", "Canon EOS R6 Mark II", "Nikon Z6 III"]),
    lenses: choice(rnd, ["70-200", "24-70, 70-200", "16-35, 100-400"]),
    flashes: rnd() < 0.35 ? "Godox AD200" : "",
    remoteCamera: rnd() < 0.25 ? "yes" : "no",
  }));
}
function teamSize(large = false) {
  if (large) return int(rnd, 55, 100);
  const x = rnd();
  if (x < 0.55) return int(rnd, 5, 10);
  if (x < 0.9) return int(rnd, 20, 35);
  return int(rnd, 50, 100);
}
function distM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const q = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(q));
}
function makeLeg(center, name, sport, radiusKm, count, lapCount = 1) {
  const pts = [];
  let prev = null, distanceKm = 0;
  const steps = Math.max(20, count);
  for (let lap = 0; lap < lapCount; lap++) {
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const wobble = 1 + 0.18 * Math.sin(a * 3 + radiusKm);
      const p = {
        lat: center.lat + ((radiusKm * wobble) / 111.32) * Math.sin(a),
        lng: center.lng + ((radiusKm * wobble) / (111.32 * Math.cos(center.lat * Math.PI / 180))) * Math.cos(a),
      };
      if (prev) distanceKm += distM(prev, p) / 1000;
      pts.push({ ...p, d: Math.round(distanceKm * 1000) / 1000, ele: Math.round(20 + 70 * Math.sin(a * 2)) });
      prev = p;
    }
  }
  return { name, sport, points: pts, distanceKm: Math.round(distanceKm * 10) / 10, color: sport === "run" ? "#16a34a" : sport === "bike" ? "#2563eb" : "#f97316" };
}
function makeCourse(loc, large) {
  const scale = large ? 1 : 0.35;
  return {
    legs: [
      makeLeg(loc, "Swim", "swim", 0.45, Math.round(80 * scale) + 40),
      makeLeg(loc, "Bike", "bike", large ? 3.2 : 1.5, large ? 1300 : 220, large ? 2 : 1),
      makeLeg(loc, "Run", "run", large ? 1.4 : 0.8, large ? 850 : 180),
    ],
    fileName: large ? "large-championship-course.gpx" : "stress-course.gpx",
    updatedAt: new Date().toISOString(),
  };
}
function makeSchedule(days, outdoor = true) {
  const rows = [];
  for (const [di, day] of days.entries()) {
    const items = outdoor
      ? [["05:30", "Team briefing", "Media tent"], ["06:30", "First start", "Start area"], ["09:00", "Course coverage check", "Radio check"], ["13:30", "Final athlete window", "Finish"], ["16:00", "Backup and debrief", "Media tent"]]
      : [["06:00", "Crew call", "Photographer room"], ["07:30", "Shift 1 starts", "Arena floor"], ["12:00", "Shift change", "Station check"], ["17:30", "Last wave", "Finish"], ["19:00", "Debrief", "Photographer room"]];
    for (const [ii, [time, title, detail]] of items.entries()) {
      rows.push({ id: `s-${day}-${ii}`, day, time, title, detail });
    }
    void di;
  }
  return rows;
}
function makeOutdoorTactic(days, roster, positions, published) {
  return days.map((date, dayIdx) => {
    const rows = positions.map((pos, i) => {
      const primary = roster[(i + dayIdx) % roster.length];
      const ls = roster[(i + dayIdx + 3) % roster.length];
      return {
        id: `row-${date}-${i}-${crypto.randomBytes(2).toString("hex")}`,
        spot: pos.id,
        photographer: primary.acronym,
        ls: rnd() < 0.5 ? ls.acronym : "",
        lens: choice(rnd, ["70-200", "24-70", "100-400", "16-35"]),
        arrival: `${String(6 + (i % 3)).padStart(2, "0")}:${choice(rnd, ["00", "15", "30", "45"])}`,
        finish: `${String(12 + (i % 5)).padStart(2, "0")}:${choice(rnd, ["00", "20", "40"])}`,
        mapLink: `https://www.google.com/maps/search/?api=1&query=${pos.lat},${pos.lng}`,
        note: rnd() < 0.35 ? "Synthetic assignment note" : "",
        color: choice(rnd, ["", "#fef3c7", "#dbeafe", "#dcfce7"]),
      };
    });
    return {
      date,
      rows,
      mainName: "Race",
      categories: rnd() < 0.25 ? [{ id: `cat-${date}`, name: "Kids race", rows: clone(rows.slice(0, Math.min(3, rows.length))).map((r, i) => ({ ...r, id: `kid-${date}-${i}`, spot: rows[i]?.spot || r.spot })) }] : [],
      callTime: "05:30",
      note: rnd() < 0.4 ? "Synthetic race-day instruction" : "",
      published,
    };
  });
}
function makePositions(loc, count) {
  return Array.from({ length: count }, (_, i) => {
    const a = (i / Math.max(1, count)) * Math.PI * 2;
    const lat = loc.lat + (0.018 + (i % 7) * 0.002) * Math.sin(a);
    const lng = loc.lng + (0.018 + (i % 5) * 0.002) * Math.cos(a);
    const id = `SP${String(i + 1).padStart(2, "0")}`;
    return {
      id,
      photographer: id,
      sport: choice(rnd, ["bike", "run", "swim", "other"]),
      section: i % 4 === 0 ? `Lap ${1 + (i % 2)}` : "",
      distances: [Math.round((2 + i * 1.7) * 10) / 10],
      lat, lng,
      mapLink: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`,
      notes: rnd() < 0.25 ? "Synthetic scouting note" : "",
      status: rnd() < 0.9 ? "confirmed" : "draft",
    };
  });
}
function blankStation(station) {
  return { station, photographers: [], ls: [], breaks: [], cover: [], note: "" };
}
function makeHyroxDays(days, roster, shiftCount, published) {
  return days.map((date, dayIdx) => {
    const shifts = [];
    for (let shift = 0; shift < shiftCount; shift++) {
      shifts.push(STATIONS.map((station, si) => {
        const row = blankStation(station);
        const primaryCount = si < 8 ? (roster.length > 35 && rnd() < 0.3 ? 2 : 1) : si >= 8 ? 1 : 0;
        for (let k = 0; k < primaryCount; k++) row.photographers.push(roster[(si * 3 + shift * 11 + dayIdx * 5 + k * 17) % roster.length].acronym);
        if (rnd() < 0.45) row.ls.push(roster[(si + shift + 7) % roster.length].acronym);
        if (rnd() < 0.35) row.breaks.push({ start: shift ? "14:00" : "10:00", end: shift ? "14:20" : "10:20" });
        return row;
      }));
    }
    const jumperCount = Math.max(1, Math.min(8, Math.floor(roster.length * 0.12)));
    return {
      date,
      callTime: "06:00",
      published,
      note: rnd() < 0.35 ? "Synthetic HYROX day note" : "",
      jumpers: roster.slice(-jumperCount).map((p) => p.acronym),
      tactic: {
        shifts,
        switchGroups: [],
        switchNote: "",
        breaks: shifts.map(() => ({ rows: {} })),
        breakNote: "",
      },
    };
  });
}
function makeVenue(loc) {
  return {
    name: `${loc.city} Synthetic Arena`,
    address: `${int(rnd, 10, 999)} Test Boulevard, ${loc.city}`,
    mapLink: `https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lng}`,
    lat: loc.lat,
    lng: loc.lng,
    entrance: "Staff gate A",
    parking: "Media parking east",
    access: "Accreditation required",
    accreditation: "Race office pickup",
    meetingPoint: "Media tent",
    notes: "Synthetic venue fixture",
  };
}
function commonEventFields(owner, idx, kind, loc, date, endDate, status, statusMode, large) {
  return {
    ownerId: owner._id,
    ownerAcronym: owner.acronym,
    teamLeaders: [],
    name: `SGSTRESS ${kind} ${String(idx).padStart(3, "0")} ${loc.city}`,
    type: kind === "HYROX" ? choice(rnd, HYROX_TYPES) : choice(rnd, OUTDOOR_TYPES),
    date,
    endDate,
    location: loc.city,
    country: loc.country,
    organizer: "Synthetic Events Org",
    website: "https://example.invalid",
    status,
    statusMode,
    shareSlug: crypto.randomBytes(16).toString("hex"),
    venue: makeVenue(loc),
    hotels: [],
    bestof: null,
    briefing: `# Synthetic briefing\n\nRace-day contacts, timing and safety notes for ${loc.city}.`,
    transport: [],
    contacts: [{ id: `c-${idx}`, role: "Event Manager", name: person(900 + idx), phone: "+1 555 0100", email: "ops@stress.invalid" }],
    preSpots: [],
    documents: [{ id: `doc-${idx}`, title: "Synthetic operations brief", category: "briefing", body: "Synthetic fixture briefing document.", updatedAt: new Date().toISOString() }],
    checklist: [{ id: `chk-${idx}`, title: "Race readiness", items: ["Confirm accreditation", "Verify course access", "Check roster"].map((text, i) => ({ id: `chk-${idx}-${i}`, text, done: rnd() < 0.5 })) }],
    cameraCheck: {},
    notes: "Synthetic stress-test event",
    largeFixture: large,
  };
}

function makeOutdoor(idx, owner, loc, date, endDate, status, statusMode, large = false, published = true) {
  const size = teamSize(large);
  const roster = makeRoster(size);
  const days = dateRangeYmd(date, endDate || date);
  const positionCount = Math.min(roster.length + int(rnd, 4, 20), large ? 120 : 55);
  const positions = makePositions(loc, positionCount);
  const course = makeCourse(loc, large);
  return {
    ...commonEventFields(owner, idx, "OUTDOOR", loc, date, endDate, status, statusMode, large),
    photographers: roster,
    positions,
    schedule: makeSchedule(days, true),
    tactic: [],
    tacticPublished: false,
    tacticDays: makeOutdoorTactic(days, roster, positions, published),
    tacticManaged: true,
    hyrox: null,
    course,
    locationLogs: [],
  };
}
function makeHyrox(idx, owner, loc, date, endDate, status, statusMode, large = false, published = true) {
  const size = teamSize(large);
  const roster = makeRoster(size);
  const days = dateRangeYmd(date, endDate || date);
  return {
    ...commonEventFields(owner, idx, "HYROX", loc, date, endDate, status, statusMode, large),
    photographers: roster,
    positions: [],
    schedule: makeSchedule(days, false),
    tactic: [],
    tacticPublished: false,
    tacticDays: [],
    tacticManaged: false,
    hyrox: makeHyroxDays(days, roster, large ? 2 : int(rnd, 1, 2), published),
    course: null,
    locationLogs: [],
  };
}
function gz(value) {
  const json = JSON.stringify(value ?? null);
  const data = gzipSync(Buffer.from(json, "utf8"), { level: 6 }).toString("base64");
  return { snapshot: { encoding: "gzip-json-base64", data }, snapshotBytes: Buffer.byteLength(json), storedBytes: data.length };
}

async function main() {
  console.log(`verified isolated MongoDB: host=${identity.host} db=${identity.db}`);
  await mongoose.connect(uri, { bufferCommands: false });
  await mongoose.connection.db.dropDatabase();
  console.log("dropped only the verified isolated stress database");

  const db = mongoose.connection.db;
  const usersCol = db.collection("users");
  const eventsCol = db.collection("events");
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  const adminDocs = [];
  const tlDocs = [];
  for (let i = 0; i < 3; i++) {
    adminDocs.push({
      name: `Stress Admin ${i + 1}`, acronym: `ADM${i + 1}`, email: `stress-admin${i + 1}@stress.invalid`,
      passwordHash, image: "", role: "admin", mustChangePassword: false, active: true,
      createdAt: new Date(), updatedAt: new Date(),
    });
  }
  for (let i = 0; i < 80; i++) {
    tlDocs.push({
      name: `Stress TL ${i + 1}`, acronym: `TL${String(i + 1).padStart(2, "0")}`, email: `stress-tl${i + 1}@stress.invalid`,
      passwordHash, image: "", role: "team_leader", mustChangePassword: false, active: true,
      createdAt: new Date(), updatedAt: new Date(),
    });
  }
  await usersCol.insertMany([...adminDocs, ...tlDocs]);
  const users = await usersCol.find({}).toArray();
  const admins = users.filter((u) => u.role === "admin");
  const tls = users.filter((u) => u.role === "team_leader");

  const today = ymdLocal(new Date());
  const events = [];
  const groups = { historicalOutdoor: [], historicalHyrox: [], planningOutdoor: [], planningHyrox: [], liveOutdoor: [], liveHyrox: [], largeEvents: [] };
  let seq = 1;
  const pushEvent = (group, ev) => {
    ev._id = new mongoose.Types.ObjectId();
    const coleaders = tls.filter((u) => String(u._id) !== String(ev.ownerId)).slice(int(rnd, 0, 3), int(rnd, 4, 7)).slice(0, int(rnd, 1, 3));
    ev.teamLeaders = coleaders.map((u) => u._id);
    ev.createdAt = new Date(Date.now() - int(rnd, 1, 300) * 86400000);
    ev.updatedAt = new Date();
    events.push(ev);
    groups[group].push(String(ev._id));
    if (ev.largeFixture) groups.largeEvents.push(String(ev._id));
  };

  // 200 historical events: deterministic mix, including several deliberately large fixtures.
  for (let i = 0; i < 200; i++) {
    const owner = tls[i % tls.length];
    const loc = LOCATIONS[i % LOCATIONS.length];
    const daysBack = int(rnd, 14, 560);
    const start = addDaysYmd(today, -daysBack);
    const length = rnd() < 0.62 ? 1 : int(rnd, 2, 4);
    const end = addDaysYmd(start, length - 1);
    const large = i < 10;
    const hyrox = i % 3 === 0;
    const ev = hyrox
      ? makeHyrox(seq++, owner, loc, start, end, "completed", "auto", large && hyrox, true)
      : makeOutdoor(seq++, owner, loc, start, end, "completed", "auto", large && !hyrox, true);
    pushEvent(hyrox ? "historicalHyrox" : "historicalOutdoor", ev);
  }

  // 30 planning/ready future events.
  for (let i = 0; i < 30; i++) {
    const owner = tls[(i * 7 + 3) % tls.length];
    const loc = LOCATIONS[(i * 3 + 1) % LOCATIONS.length];
    const start = addDaysYmd(today, int(rnd, 7, 180));
    const length = i === 1 ? 2 : rnd() < 0.7 ? int(rnd, 1, 2) : int(rnd, 3, 4);
    const end = addDaysYmd(start, length - 1);
    const hyrox = i % 2 === 0;
    const ready = i % 3 !== 0;
    const published = ready || rnd() < 0.4;
    const ev = hyrox
      ? makeHyrox(seq++, owner, loc, start, end, ready ? "ready" : "planning", "auto", false, published)
      : makeOutdoor(seq++, owner, loc, start, end, ready ? "ready" : "planning", "auto", false, published);
    if (i === 1) {
      // Deliberate mixed-publication control fixture: race weekend preparation
      // often publishes day one while later days remain private working copies.
      for (const [scopeIndex, scope] of (ev.tacticDays || ev.hyrox || []).entries()) {
        scope.published = scopeIndex === 0;
      }
    }
    pushEvent(hyrox ? "planningHyrox" : "planningOutdoor", ev);
  }

  // 20 simultaneous live events across regions; multi-day windows intentionally
  // include today independent of the runner's exact civil time.
  for (let i = 0; i < 20; i++) {
    const owner = tls[(i * 11 + 5) % tls.length];
    const loc = LOCATIONS[i % LOCATIONS.length];
    const startOffset = i % 4 === 0 ? 0 : -1;
    const start = addDaysYmd(today, startOffset);
    const end = addDaysYmd(today, i % 3 === 0 ? 1 : 0);
    const hyrox = i % 2 === 1;
    const large = i >= 15;
    const ev = hyrox
      ? makeHyrox(seq++, owner, loc, start, end, "live", "auto", large, true)
      : makeOutdoor(seq++, owner, loc, start, end, "live", "auto", large, true);
    pushEvent(hyrox ? "liveHyrox" : "liveOutdoor", ev);
  }

  // Populate operational evidence and one-shot logs with realistic uneven volume.
  let totalLogs = 0;
  const historicalLogSeqs = new Map();
  for (const ev of events) {
    const outdoor = !Array.isArray(ev.hyrox);
    if (outdoor) {
      const n = ev.status === "live" ? int(rnd, 5, 35) : ev.status === "completed" ? int(rnd, 0, 35) : 0;
      for (let i = 0; i < n; i++) {
        const p = ev.photographers[int(rnd, 0, ev.photographers.length - 1)];
        const rows = (ev.tacticDays?.[0]?.rows || []);
        const row = rows[int(rnd, 0, Math.max(0, rows.length - 1))];
        const pos = ev.positions.find((x) => x.id === row?.spot) || ev.positions[0];
        if (!row || !pos) continue;
        const type = rnd() < 0.75 ? "camera" : "ls";
        const lsIndex = type === "ls" ? int(rnd, 1, 2) : null;
        const seqKey = `${p.acronym}|${type}|${lsIndex || "camera"}|${ev.tacticDays[0]?.date || ev.date}|${row.id}`;
        const seq = (historicalLogSeqs.get(seqKey) || 0) + 1;
        historicalLogSeqs.set(seqKey, seq);
        const rowIndex = rows.findIndex((x) => x.id === row.id);
        const positionSeq = Math.max(1, rows.slice(0, rowIndex + 1).filter((x) => String(x.photographer || "").split(",").map((v) => v.trim().toUpperCase()).includes(p.acronym)).length);
        ev.locationLogs.push({
          id: uuid(), spot: row.spot, acronym: p.acronym, photographerName: p.name,
          type, lsIndex,
          seq, label: `${p.acronym}${positionSeq} - ${row.spot} (#${seq})`,
          lat: pos.lat + (rnd() - 0.5) * 0.0002, lng: pos.lng + (rnd() - 0.5) * 0.0002,
          accuracy: int(rnd, 5, 45), sentAt: new Date(Date.now() - int(rnd, 0, 72) * 3600000),
          positionId: pos.id, tacticRowId: row.id, day: ev.tacticDays[0]?.date || ev.date,
          positionSeq, matchMethod: "auto", matchDistanceM: int(rnd, 0, 35),
        });
      }
      totalLogs += ev.locationLogs.length;
    }
  }

  await eventsCol.insertMany(events, { ordered: false });
  console.log(`inserted ${events.length} events (${totalLogs} embedded GPS submissions)`);

  // Tactic revision history approaching configured per-event caps on selected fixtures.
  const revisionEvents = events.filter((e) => e.largeFixture).concat(events.slice(20, 28));
  const revisions = [];
  for (const ev of revisionEvents) {
    const outdoor = !Array.isArray(ev.hyrox);
    const scopes = outdoor ? ev.tacticDays : ev.hyrox;
    const count = 180 + int(rnd, 0, 25);
    for (let i = 0; i < count; i++) {
      const scope = scopes[i % scopes.length];
      const before = clone(scope);
      const encoded = gz(before);
      const created = new Date(Date.now() - int(rnd, 0, 90) * 86400000 + i * 1000);
      revisions.push({
        eventId: ev._id,
        scopeType: outdoor ? "tactic-day" : "hyrox-day",
        scopeKey: outdoor ? `${scope.date || ""}|` : String(scope.date || ""),
        scopeLabel: scope.date || "",
        schemaVersion: 1,
        reason: i % 19 === 0 ? "publish" : i % 17 === 0 ? "bulk" : "edit",
        actorId: String(ev.ownerId), actorAcronym: ev.ownerAcronym,
        mutationId: `fixture-${String(ev._id)}-${i}`,
        baseVersion: i, resultVersion: i + 1,
        ...encoded,
        changeSummary: { rowsChanged: int(rnd, 1, 8), synthetic: true },
        status: "committed", createdAt: created, updatedAt: created,
      });
    }
  }
  await db.collection("tacticrevisions").insertMany(revisions, { ordered: false });

  // Operational notes and camera-check history.
  const notes = [];
  const noteCounters = [];
  const cameraSubs = [];
  for (const ev of events.filter((e) => e.status === "live" || e.status === "completed").slice(0, 140)) {
    const day = ev.date;
    const n = int(rnd, 1, 12);
    for (let i = 0; i < n; i++) {
      notes.push({
        eventId: ev._id, day, kind: choice(rnd, ["note", "issue", "confirmation"]),
        text: `Synthetic operational record ${i + 1} for ${ev.name}`,
        targetType: "none", targetId: "", targetLabel: "", mutationId: `fixture-note-${String(ev._id)}-${i}`,
        authorId: String(ev.ownerId), authorAcronym: ev.ownerAcronym,
        status: rnd() < 0.7 ? "open" : "resolved", resolvedBy: "", resolvedByAcronym: "", resolvedAt: null,
        createdAt: new Date(Date.now() - int(rnd, 0, 36) * 3600000),
      });
    }
    noteCounters.push({ eventId: ev._id, day, count: n });
    const subs = ev.status === "completed" ? int(rnd, 0, Math.min(18, ev.photographers.length)) : 0;
    for (let i = 0; i < subs; i++) {
      const p = ev.photographers[i];
      cameraSubs.push({
        acronym: p.acronym, source: String(ev._id), photographerId: p.id,
        eventLocation: `${ev.location}, ${ev.country}`,
        cameras: [{ brand: "Sony", model: "A7 IV", purpose: "hand", photos: [], analysis: null, coreDone: rnd() < 0.7, error: "" }],
        allDone: rnd() < 0.7,
        review: { status: choice(rnd, ["accepted", "pending", "denied"]), reason: "", by: "fixture", at: Date.now(), wasAccepted: true },
        createdAt: new Date(Date.now() - int(rnd, 0, 48) * 3600000), updatedAt: new Date(),
      });
    }
  }
  if (notes.length) await db.collection("operationalnotes").insertMany(notes, { ordered: false });
  if (noteCounters.length) await db.collection("operationalnotecounters").insertMany(noteCounters, { ordered: false });
  if (cameraSubs.length) await db.collection("camerachecksubmissions").insertMany(cameraSubs, { ordered: false });

  // Representative analytics/monitoring history. Load-generated telemetry will
  // augment this; these rows exercise historical aggregation and retention shapes.
  const now = Date.now();
  const pageviews = [];
  for (let i = 0; i < 12000; i++) {
    const ev = events[int(rnd, 0, events.length - 1)];
    pageviews.push({
      event: ev._id, slug: ev.shareSlug, category: rnd() < 0.86 ? "photographer" : "team_leader",
      visitorId: crypto.createHash("sha256").update(`fixture-${i}`).digest("hex").slice(0, 32),
      userId: "", country: choice(rnd, ["US", "CA", "DE", "GB", "TH", "JP", "AU", ""]),
      referrer: choice(rnd, ["", "direct", "message"]), createdAt: new Date(now - int(rnd, 0, 89) * 86400000 - int(rnd, 0, 86400000)),
    });
  }
  await db.collection("pageviews").insertMany(pageviews, { ordered: false });
  const telemetryRequests = [];
  const routes = ["/api/events/[id]", "/api/public/spot-log/[slug]", "/api/admin/dashboard", "/api/files", "/api/events/[id]/operations"];
  for (let i = 0; i < 4000; i++) {
    const dbop = i % 3 === 0;
    telemetryRequests.push({
      ts: new Date(now - (1 + int(rnd, 0, 5)) * 86400000 - int(rnd, 1, 86400000)),
      route: dbop ? `db:${choice(rnd, ["events.findOne", "events.find", "operationalnotes.find", "telemetryrequests.insertMany"])}` : choice(rnd, routes),
      method: dbop ? choice(rnd, ["find", "findOne", "insertMany"]) : choice(rnd, ["GET", "PATCH", "POST"]),
      status: rnd() < 0.985 ? 200 : 500, durMs: 4 + rnd() * 180, ok: rnd() < 0.985,
      kind: dbop ? "db" : "api", env: "production", ver: "stress-fixture", category: choice(rnd, ["photographer", "team-leader", "admin"]),
    });
  }
  await db.collection("telemetryrequests").insertMany(telemetryRequests, { ordered: false });
  const health = [];
  for (let i = 0; i < 720; i++) {
    for (const service of ["database", "storage", "auth"]) {
      health.push({ ts: new Date(now - (1500 + i) * 60000), service, ok: rnd() > 0.01, durMs: 2 + rnd() * 40, detail: "", env: "production" });
    }
  }
  await db.collection("telemetryhealths").insertMany(health, { ordered: false });

  // Historical investigation/incident shapes are deliberately older than the
  // current 24h operations window. They exercise aggregation and resolution
  // history without diluting measurements of the live campaign itself.
  const oldIncidentStart = new Date(now - 3 * 86400000);
  const oldIncidentEnd = new Date(now - 3 * 86400000 + 45 * 60000);
  await db.collection("telemetryerrors").insertMany([{
    fingerprint: "fixture-historical-database-timeout",
    category: "database", severity: "warning",
    message: "Synthetic historical database timeout", stack: "",
    route: "/api/events/[id]", eventId: "", env: "production", ver: "stress-fixture", reqId: "fixture",
    count: 6, first: oldIncidentStart, last: oldIncidentEnd,
    resolvedAt: new Date(now - 3 * 86400000 + 2 * 3600000), ackedAt: null, regressions: 0,
  }], { ordered: false });
  await db.collection("incidentrecords").insertMany([{
    key: "database|Synthetic historical database degradation",
    env: "production", title: "Synthetic historical database degradation", service: "database", severity: "warning",
    detail: "synthetic resolved incident fixture used to verify resolution history",
    firstSeen: oldIncidentStart, lastSeen: oldIncidentEnd, active: false, resolvedAt: oldIncidentEnd,
  }], { ordered: false });

  const fileDocs = [];
  const fileEvents = events.filter((ev) => ev.status === "live").concat(events.slice(0, 100));
  for (const ev of fileEvents) {
    const count = int(rnd, 0, 4);
    for (let i = 0; i < count; i++) {
      fileDocs.push({
        eventId: ev._id, ownerId: ev.ownerId, url: "/api/loadtest-storage/seed.pdf", filename: `synthetic-file-${i + 1}.pdf`,
        mime: "application/pdf", size: int(rnd, 20000, 500000), category: choice(rnd, ["map", "briefing", "venue", "hotel", "scouting", "other"]),
        description: "Synthetic metadata fixture", hidden: rnd() < 0.2, uploadedBy: ev.ownerAcronym,
        createdAt: new Date(now - int(rnd, 0, 90) * 86400000), updatedAt: new Date(),
      });
    }
  }
  if (fileDocs.length) await db.collection("filedocs").insertMany(fileDocs, { ordered: false });

  const counts = Object.fromEntries(await Promise.all([
    "users", "events", "tacticrevisions", "operationalnotes", "camerachecksubmissions", "pageviews", "telemetryrequests", "telemetryerrors", "telemetryhealths", "incidentrecords", "filedocs",
  ].map(async (name) => [name, await db.collection(name).countDocuments()])));

  const liveOutdoorDocs = await eventsCol.find({ _id: { $in: groups.liveOutdoor.map((id) => new mongoose.Types.ObjectId(id)) } }).toArray();
  const liveHyroxDocs = await eventsCol.find({ _id: { $in: groups.liveHyrox.map((id) => new mongoose.Types.ObjectId(id)) } }).toArray();
  const summarizeEvent = (ev) => ({
    id: String(ev._id), name: ev.name, slug: ev.shareSlug, ownerId: String(ev.ownerId),
    ownerEmail: users.find((u) => String(u._id) === String(ev.ownerId))?.email,
    coLeaderIds: (ev.teamLeaders || []).map(String),
    coLeaderEmails: (ev.teamLeaders || []).map((id) => users.find((u) => String(u._id) === String(id))?.email).filter(Boolean),
    date: ev.date, endDate: ev.endDate, type: ev.type, location: ev.location,
    photographers: ev.photographers.map((p) => ({ id: p.id, acronym: p.acronym, name: p.name })),
    photographerCount: ev.photographers.length,
    large: !!ev.largeFixture,
  });
  const manifest = {
    generatedAt: new Date().toISOString(),
    database: { uri, host: identity.host, name: identity.db },
    password: PASSWORD,
    admins: admins.map((u) => ({ id: String(u._id), email: u.email, acronym: u.acronym })),
    tls: tls.map((u) => ({ id: String(u._id), email: u.email, acronym: u.acronym })),
    counts,
    groups,
    liveOutdoor: liveOutdoorDocs.map(summarizeEvent),
    liveHyrox: liveHyroxDocs.map(summarizeEvent),
    today,
    deterministicSeed: Number(args.seed || 20261220),
  };
  writeJson(outFile, manifest);
  console.log(`fixture complete: ${JSON.stringify(counts)}`);
  console.log(`manifest: ${outFile}`);
  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error(e);
  try { await mongoose.disconnect(); } catch {}
  process.exit(1);
});
