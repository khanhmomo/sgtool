import crypto from "crypto";
import mongoose from "mongoose";
import tzLookup from "tz-lookup";
import {
  choice, clone, int, login, mulberry32, sleep, stats, timedFetch,
} from "./lib.mjs";

const HYROX_STATIONS = [
  "SkiErg", "Sled Push", "Sled Pull", "Burpees", "Rowing", "Farmers Carry",
  "Sandbag Lunges", "Wall Ball", "Finish", "Hero Wall", "LS Arch",
];
const YOUNGSTARS_STATIONS = [
  "SkiErg", "Sled Push", "Sled Pull/Sled Drag", "Burpees", "Row", "Farmers Carry",
  "Lunges/Lunges with Sandbag", "Wall Ball Squat/Wall Ball", "Finish", "Hero Wall", "LS Arch",
];
const PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

function rangeYmd(start, end, max = 60) {
  const out = [];
  let cur = new Date(`${start}T12:00:00`);
  const last = new Date(`${end || start}T12:00:00`);
  while (cur <= last && out.length < max) {
    out.push(`${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(cur.getDate()).padStart(2, "0")}`);
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

function tagsFromCsv(value) {
  return String(value || "").split(/[,/+]/).map((x) => x.trim().toUpperCase()).filter(Boolean);
}

function distanceM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const q = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(q));
}

export class StressRuntime {
  constructor({ env, manifest, metrics, rndSeed = 9917 }) {
    this.env = env;
    this.manifest = manifest;
    this.metrics = metrics;
    this.rnd = mulberry32(rndSeed);
    this.sessions = new Map();
    this.eventUsers = new Map();
    this.gpx = new Map();
    this.gpxCounts = new Map();
    this.fileIds = [];
    this.cameraSubmitted = new Set();
    this.gpxSubmitted = new Set();
    this.gpxRetryAttempts = 0;
    this.invalidGpxReplays = 0;
    this.stopBackground = false;
    this.backgroundTasks = [];
    this.writeClientIds = new Map();
  }

  base(vu = 0) {
    return this.env.apps[Math.abs(vu) % this.env.apps.length].base;
  }
  allLive() { return [...this.manifest.liveOutdoor, ...this.manifest.liveHyrox]; }
  outdoor() { return this.manifest.liveOutdoor; }
  hyrox() { return this.manifest.liveHyrox; }

  async init() {
    await mongoose.connect(this.env.identity.directUri, { bufferCommands: false });
    this.db = mongoose.connection.db;
    await this.loadGpxTargets();
    await this.createSessions();
    return this;
  }

  async close() {
    this.stopBackground = true;
    await Promise.allSettled(this.backgroundTasks);
    try { await mongoose.disconnect(); } catch {}
  }

  async createSessions() {
    const emails = new Set();
    for (const ev of this.allLive()) {
      if (ev.ownerEmail) emails.add(ev.ownerEmail);
      for (const email of ev.coLeaderEmails || []) emails.add(email);
    }
    for (const admin of this.manifest.admins) emails.add(admin.email);
    const list = [...emails];
    const results = await Promise.all(list.map(async (email) => {
      const cookie = await login(this.base(0), email, this.manifest.password, null, "auth.login", `203.0.113.${10 + (list.indexOf(email) % 200)}`);
      return [email, cookie];
    }));
    for (const [email, cookie] of results) {
      this.sessions.set(email, { email, cookie, writeClientId: crypto.randomUUID().replace(/-/g, "").slice(0, 24) });
    }
    for (const ev of this.allLive()) {
      const users = [ev.ownerEmail, ...(ev.coLeaderEmails || [])]
        .map((email) => this.sessions.get(email)).filter(Boolean);
      this.eventUsers.set(ev.id, users);
    }
    this.admins = this.manifest.admins.map((a) => this.sessions.get(a.email)).filter(Boolean);
  }

  userForEvent(ev, n = 0) {
    const users = this.eventUsers.get(ev.id) || [];
    return users[n % users.length] || users[0];
  }

  async loadGpxTargets() {
    const ids = this.outdoor().map((x) => new mongoose.Types.ObjectId(x.id));
    const docs = await this.db.collection("events").find({ _id: { $in: ids } })
      .project({ positions: 1, tacticDays: 1, photographers: 1, locationLogs: 1, date: 1, endDate: 1, venue: 1 })
      .toArray();
    for (const ev of docs) {
      const positions = new Map((ev.positions || []).map((p) => [String(p.id), p]));
      let selectedDay = ev.date;
      try {
        const tz = tzLookup(Number(ev.venue?.lat), Number(ev.venue?.lng));
        selectedDay = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      } catch {}
      const allRows = (ev.tacticDays || []).flatMap((d) => [
        ...(d.rows || []).map((row) => ({ ...row, day: d.date })),
        ...(d.categories || []).flatMap((cat) => (cat.rows || []).map((row) => ({ ...row, day: d.date }))),
      ]);
      // Mirror the server's operational-day selection: inside the event use
      // the event-zone current day; before/after it use the nearest boundary
      // day rather than inventing assignments from a different day.
      const eventDays = rangeYmd(ev.date, ev.endDate || ev.date);
      let effectiveDay = selectedDay;
      if (!eventDays.includes(effectiveDay)) {
        effectiveDay = selectedDay < eventDays[0] ? eventDays[0] : eventDays[eventDays.length - 1];
      }
      const rows = allRows.filter((row) => row.day === effectiveDay);
      const candidatesByAcronym = new Map();
      for (const row of rows) {
        const pos = positions.get(String(row.spot || ""));
        if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lng)) continue;
        for (const acr of tagsFromCsv(row.photographer)) {
          if (!candidatesByAcronym.has(acr)) candidatesByAcronym.set(acr, []);
          candidatesByAcronym.get(acr).push({
            acronym: acr, rowId: row.id, spot: row.spot, day: row.day,
            lat: pos.lat, lng: pos.lng, positionId: pos.id,
          });
        }
      }
      const byAcronym = new Map();
      for (const [acr, candidates] of candidatesByAcronym) {
        let best = null;
        for (const candidate of candidates) {
          const others = candidates.filter((x) => x.rowId !== candidate.rowId && x.positionId !== candidate.positionId);
          const nearestM = others.length ? Math.min(...others.map((x) => distanceM(candidate, x))) : Infinity;
          const scored = { ...candidate, nearestOtherAssignmentM: nearestM };
          if (!best || nearestM > best.nearestOtherAssignmentM) best = scored;
          // Prefer a target which is far enough away that an ordinary phone
          // fix can exercise the automatic path rather than the exceptional
          // confirmation flow. Fall back to the best-separated assignment when
          // a dense tactic genuinely has no isolated target.
          if (nearestM >= 160) { best = scored; break; }
        }
        if (best) byAcronym.set(acr, best);
      }
      const id = String(ev._id);
      this.gpx.set(id, { positions, byAcronym });
      const counts = new Map();
      for (const log of ev.locationLogs || []) counts.set(log.acronym, (counts.get(log.acronym) || 0) + 1);
      this.gpxCounts.set(id, counts);
    }
  }

  async req(user, vu, label, pathOrUrl, options = {}) {
    const base = options.base || this.base(vu);
    const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${base}${pathOrUrl}`;
    const headers = { ...(options.headers || {}) };
    if (user?.cookie) headers.Cookie = user.cookie;
    if (options.natIp) headers["x-forwarded-for"] = options.natIp;
    return timedFetch(this.metrics, label, url, { ...options, headers, role: options.role || (user ? "tl" : "photographer"), vu });
  }

  async getEvent(user, ev, vu, { course = false, label = "tl.event.read" } = {}) {
    const suffix = course ? "" : "?course=0";
    const res = await this.req(user, vu, label, `/api/events/${ev.id}${suffix}`, { role: "tl" });
    if (!res.ok || !res.json?.event) throw new Error(`event read failed ${res.status}: ${res.text.slice(0, 160)}`);
    return res.json.event;
  }

  newMutation(prefix = "lm") {
    return `${prefix}-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
  }

  async patchOutdoorTactic(user, ev, vu, { publish = false, dayIndex = null, notePrefix = "load-edit", clientId = null, mutationId = null, baseEvent = null, expect409 = false, extraBody = {}, fetchOptions = {} } = {}) {
    const event = baseEvent || await this.getEvent(user, ev, vu);
    const days = clone(event.tacticDays || []);
    if (!days.length) return { skipped: true, status: 0 };
    const di = dayIndex === null ? int(this.rnd, 0, days.length - 1) : dayIndex % days.length;
    const day = days[di];
    if (publish) {
      day.published = !day.published;
    } else {
      const row = day.rows?.[int(this.rnd, 0, Math.max(0, (day.rows || []).length - 1))];
      if (!row) return { skipped: true, status: 0 };
      row.note = `${notePrefix} ${mutationId || this.newMutation("n")}`.slice(0, 180);
    }
    const mid = mutationId || this.newMutation("tw");
    const cid = clientId || user.writeClientId;
    const body = {
      tacticDays: days,
      tacticDayChanged: [day._sid],
      writeClientId: cid,
      writeMutationId: mid,
      ...extraBody,
    };
    const res = await this.req(user, vu, publish ? "tl.tactic.publish-toggle" : "tl.tactic.save", `/api/events/${ev.id}?course=0`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), role: "tl", expect409, ...fetchOptions,
    });
    return { res, event, day, mutationId: mid, clientId: cid, body };
  }

  async patchHyroxTactic(user, ev, vu, { publish = false, jumper = false, dayIndex = null, shiftIndex = null, clientId = null, mutationId = null, baseEvent = null, expect409 = false, notePrefix = "hyrox-edit", fetchOptions = {} } = {}) {
    const event = baseEvent || await this.getEvent(user, ev, vu);
    const days = clone(event.hyrox || []);
    if (!days.length) return { skipped: true, status: 0 };
    const di = dayIndex === null ? int(this.rnd, 0, days.length - 1) : dayIndex % days.length;
    const day = days[di];
    if (publish) {
      day.published = !day.published;
    } else if (jumper) {
      const pool = (event.photographers || []).map((p) => p.acronym || p.name).filter(Boolean);
      day.jumpers = pool.slice(0, Math.max(1, Math.min(5, Math.floor(pool.length * 0.1))));
    } else {
      const shifts = day.tactic?.shifts || [];
      const si = shiftIndex === null ? int(this.rnd, 0, Math.max(0, shifts.length - 1)) : shiftIndex % Math.max(1, shifts.length);
      const row = shifts[si]?.[int(this.rnd, 0, Math.max(0, (shifts[si] || []).length - 1))];
      if (row) row.note = `${notePrefix} ${mutationId || this.newMutation("n")}`.slice(0, 160);
    }
    const mid = mutationId || this.newMutation("tw");
    const cid = clientId || user.writeClientId;
    const body = {
      hyrox: days,
      hyroxChanged: [day._sid],
      writeClientId: cid,
      writeMutationId: mid,
    };
    const res = await this.req(user, vu, publish ? "tl.hyrox.publish-toggle" : jumper ? "tl.hyrox.jumper-pool" : "tl.hyrox.save", `/api/events/${ev.id}?course=0`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), role: "tl", expect409, ...fetchOptions,
    });
    return { res, event, day, mutationId: mid, clientId: cid, body };
  }

  rotationConfig(event) {
    const stations = /youngstar/i.test(event.type || "") ? YOUNGSTARS_STATIONS : HYROX_STATIONS;
    const shooting = stations.map((_, i) => i).filter((i) => ![5, 10].includes(i));
    const dates = rangeYmd(String(event.date || "").slice(0, 10), String(event.endDate || event.date || "").slice(0, 10));
    const dayByDate = new Map((event.hyrox || []).map((d) => [d.date, d]));
    return {
      scope: dates.map((date) => {
        const count = Math.max(1, dayByDate.get(date)?.tactic?.shifts?.length || 1);
        return { date, shifts: Array.from({ length: count }, (_, i) => i), shiftCount: count, createShifts: [] };
      }),
      photographers: (event.photographers || []).map((p) => ({
        tag: (p.acronym || p.name || "").trim(), eligible: true, unavailable: [], allowedStations: null,
      })).filter((p) => p.tag),
      stations: shooting.map((stationIndex, order) => {
        const maxJumpers = Math.max(0, ...dates.map((date) => (dayByDate.get(date)?.jumpers || []).length));
        const feasibleStations = Math.max(1, Math.min(shooting.length, (event.photographers || []).length - maxJumpers));
        return { stationIndex, required: false, slots: order < feasibleStations ? 1 : 0 };
      }),
      stationUnits: [],
      jumpers: dates.map((date) => ({ date, photographers: [...new Set(dayByDate.get(date)?.jumpers || [])].sort() })),
      locks: [],
      options: {
        avoidConsecutiveDays: true,
        avoidSameDayRepeats: true,
        avoidSeparateRepeats: true,
        balanceWorkload: true,
        preferEquipmentFit: true,
        preserveExisting: true,
      },
    };
  }

  async rotation(user, ev, vu, { apply = false, expect409 = false, fixedMutationId = "" } = {}) {
    const event = await this.getEvent(user, ev, vu);
    const config = this.rotationConfig(event);
    const common = {
      method: "POST", headers: { "Content-Type": "application/json" }, role: "tl", expect409,
    };
    const preview = await this.req(user, vu, "tl.hyrox.rotation-preview", `/api/events/${ev.id}/hyrox-rotation`, {
      ...common, body: JSON.stringify({ action: "preview", config }),
    });
    if (!apply || !preview.ok) return { preview, applied: null, config, event };
    const mutationId = fixedMutationId || this.newMutation("rot");
    const applied = await this.req(user, vu, "tl.hyrox.rotation-apply", `/api/events/${ev.id}/hyrox-rotation`, {
      ...common,
      body: JSON.stringify({
        action: "apply", config,
        previewKey: preview.json.previewKey,
        resultKey: preview.json.generation.resultFingerprint,
        writeClientId: user.writeClientId,
        writeMutationId: mutationId,
      }),
    });
    return { preview, applied, config, event, mutationId };
  }


  makeCourseGpx(points = 12000) {
    const center = { lat: 52.52, lng: 13.405 };
    const lines = ["<?xml version=\"1.0\" encoding=\"UTF-8\"?>", "<gpx version=\"1.1\" creator=\"sgtool-stress\"><trk><name>Stress Championship Bike Loop</name><trkseg>"];
    for (let i = 0; i < points; i++) {
      const a = (i / points) * Math.PI * 2;
      const lat = center.lat + 0.045 * Math.sin(a) + 0.004 * Math.sin(a * 7);
      const lng = center.lng + 0.07 * Math.cos(a) + 0.005 * Math.cos(a * 5);
      lines.push(`<trkpt lat=\"${lat.toFixed(6)}\" lon=\"${lng.toFixed(6)}\"><ele>${(35 + 20 * Math.sin(a * 3)).toFixed(1)}</ele></trkpt>`);
    }
    lines.push("</trkseg></trk></gpx>");
    return lines.join("\n");
  }

  async heavyCourseUploadProbe(ev, vu = 9500) {
    const user = this.userForEvent(ev, 0);
    if (!user) return { skipped: true };
    const xml = this.makeCourseGpx(12000);
    const results = [];
    for (let i = 0; i < 2; i++) {
      const fd = new FormData();
      fd.append("file", new File([xml], `stress-large-course-${i + 1}.gpx`, { type: "application/gpx+xml" }));
      const res = await this.req(user, vu + i, "tl.course-upload-parse", `/api/events/${ev.id}/gpx`, {
        method: "POST", body: fd, role: "tl",
      });
      results.push({ status: res.status, durMs: res.durMs, bytes: res.bytes, legs: res.json?.event?.course?.legs?.length ?? null });
    }
    return {
      inputBytes: Buffer.byteLength(xml),
      results,
      latency: stats(results.map((r) => r.durMs)),
      pass: results.every((r) => r.status === 200 && r.legs > 0),
    };
  }

  async photographerAction(vu) {
    const natIp = `198.51.100.${1 + (vu % 8)}`;
    const outdoorBias = this.rnd() < 0.72;
    const ev = outdoorBias ? choice(this.rnd, this.outdoor()) : choice(this.rnd, this.hyrox());
    await this.req(null, vu, "photographer.event-page", `/e/${ev.slug}`, { natIp, role: "photographer" });
    if (!outdoorBias) {
      if (this.rnd() < 0.15) {
        const acr = choice(this.rnd, ev.photographers)?.acronym;
        if (acr) await this.req(null, vu, "photographer.camera-status", `/api/public/camera-check/${ev.slug}/status?acronym=${encodeURIComponent(acr)}`, { natIp, role: "photographer" });
      }
      return;
    }

    const acr = choice(this.rnd, ev.photographers)?.acronym;
    if (!acr) return;
    const assignments = await this.req(null, vu, "photographer.spot-assignments", `/api/public/spot-log/${ev.slug}?acronym=${encodeURIComponent(acr)}`, { natIp, role: "photographer" });
    const x = this.rnd();
    if (x < 0.12) {
      await this.submitGpx(ev, acr, vu, natIp, {
        type: this.rnd() < 0.28 ? "ls" : "camera",
        retryDuplicate: this.rnd() < 0.2,
      });
    } else if (x < 0.15) {
      await this.req(null, vu, "photographer.file-download", `/api/loadtest-storage/seed.pdf`, { natIp, role: "photographer" });
    } else if (x < 0.18) {
      await this.req(null, vu, "photographer.camera-status", `/api/public/camera-check/${ev.slug}/status?acronym=${encodeURIComponent(acr)}`, { natIp, role: "photographer" });
    } else if (x < 0.205) {
      // A legitimate photographer normally checks in once per event. Do not
      // manufacture repetitive same-person submissions merely to keep the
      // endpoint busy; retries are covered deterministically by fault tests.
      if (!this.cameraSubmitted.has(`${ev.id}:${acr}`)) {
        const cc = await this.submitCameraCheck(ev, acr, vu, natIp, { expectedLimited: false });
        if (cc.res?.status === 200) this.cameraSubmitted.add(`${ev.id}:${acr}`);
      }
    }
    void assignments;
  }

  async submitGpx(ev, acronym, vu, natIp, { type = "camera", retryDuplicate = false } = {}) {
    const target = this.gpx.get(ev.id)?.byAcronym.get(acronym);
    if (!target) return { skipped: true };
    // One photographer normally records one fix for a given assignment type.
    // Repeated network retries use the SAME mutation id below; endlessly
    // generating fresh mutations for the same person would test the safety cap
    // rather than representative race-day traffic.
    const submissionKey = `${ev.id}:${acronym}:${type}`;
    if (this.gpxSubmitted.has(submissionKey)) return { skipped: true, alreadySubmitted: true };
    const counts = this.gpxCounts.get(ev.id) || new Map();
    const count = counts.get(acronym) || 0;
    if (count >= 38) return { skipped: true, capped: true };
    const jitter = () => (this.rnd() - 0.5) * 0.00004;
    const body = {
      acronym, type, lsIndex: type === "ls" ? 1 : undefined,
      lat: target.lat + jitter(), lng: target.lng + jitter(), accuracy: 12,
      clientMutationId: crypto.randomUUID(),
    };
    let res = await this.req(null, vu, type === "ls" ? "photographer.gpx-submit-ls" : "photographer.gpx-submit", `/api/public/spot-log/${ev.slug}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), natIp, role: "photographer", expect409: true,
    });
    if (res.status === 409 && res.json?.code === "ambiguous" && (res.json.candidates || []).some((c) => c.rowId === target.rowId)) {
      res = await this.req(null, vu, "photographer.gpx-submit-confirmed", `/api/public/spot-log/${ev.slug}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, confirmRowId: target.rowId }), natIp, role: "photographer",
      });
    }
    if (res.ok) {
      this.gpxSubmitted.add(submissionKey);
      counts.set(acronym, (counts.get(acronym) || 0) + 1);
      this.gpxCounts.set(ev.id, counts);
      if (retryDuplicate) {
        this.gpxRetryAttempts += 1;
        const retry = await this.req(null, vu, "photographer.gpx-retry", `/api/public/spot-log/${ev.slug}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), natIp, role: "photographer",
        });
        if (retry.status !== 200 || retry.json?.idempotentReplay !== true) this.invalidGpxReplays += 1;
      }
    }
    return { res, target, body };
  }

  async submitCameraCheck(ev, acronym, vu, natIp, { expectedLimited = false } = {}) {
    const fd = new FormData();
    fd.append("acronym", acronym);
    fd.append("cameraCount", "1");
    fd.append("brand_0", "Sony");
    fd.append("model_0", "A7 IV");
    fd.append("purpose_0", "hand");
    fd.append("photos_0", new File([PIXEL_PNG], "stress-pixel.png", { type: "image/png" }));
    const res = await this.req(null, vu, "photographer.camera-check-submit", `/api/public/camera-check/${ev.slug}`, {
      method: "POST", body: fd, natIp, role: "photographer", expect429: expectedLimited,
    });
    return { res };
  }

  async tlAction(vu) {
    const live = this.allLive();
    const ev = choice(this.rnd, live);
    const users = this.eventUsers.get(ev.id) || [];
    if (!users.length) return;
    const user = choice(this.rnd, users);
    const x = this.rnd();
    if (x < 0.24) {
      await this.req(user, vu, "tl.poll-probe", `/api/events/${ev.id}?probe=1`, { role: "tl" });
    } else if (x < 0.43) {
      await this.req(user, vu, "tl.event.read-no-course", `/api/events/${ev.id}?course=0`, { role: "tl" });
    } else if (x < 0.49) {
      await this.req(user, vu, "tl.workspace-page", `/events/${ev.id}`, { role: "tl" });
    } else if (x < 0.58) {
      const isHyrox = this.manifest.liveHyrox.some((h) => h.id === ev.id);
      if (isHyrox) await this.patchHyroxTactic(user, ev, vu, { jumper: this.rnd() < 0.2, expect409: true });
      else await this.patchOutdoorTactic(user, ev, vu, { expect409: true });
    } else if (x < 0.65) {
      await this.operationsAction(user, ev, vu);
    } else if (x < 0.70) {
      const isHyrox = this.manifest.liveHyrox.some((h) => h.id === ev.id);
      if (isHyrox) await this.patchHyroxTactic(user, ev, vu, { publish: true, expect409: true });
      else await this.patchOutdoorTactic(user, ev, vu, { publish: true, expect409: true });
    } else if (x < 0.76) {
      const isHyrox = this.manifest.liveHyrox.some((h) => h.id === ev.id);
      if (isHyrox) await this.rotation(user, ev, vu, { apply: this.rnd() < 0.35, expect409: true });
      else await this.req(user, vu, "tl.gpx-submissions", `/api/events/${ev.id}/spot-log?day=${encodeURIComponent(ev.date)}`, { role: "tl" });
    } else if (x < 0.82) {
      await this.req(user, vu, "tl.tactic-history", `/api/events/${ev.id}/tactic-revisions?limit=20`, { role: "tl" });
    } else if (x < 0.87) {
      await this.filesAction(user, ev, vu);
    } else if (x < 0.91) {
      await this.req(user, vu, "tl.pdf-export", `/api/events/${ev.id}/tactic-pdf?day=${encodeURIComponent(ev.date)}`, { role: "tl" });
    } else if (x < 0.94) {
      await this.req(user, vu, "tl.duplicate-preview", `/api/events/${ev.id}/duplicate`, { role: "tl" });
    } else if (x < 0.97) {
      await this.req(user, vu, "tl.course-read", `/api/events/${ev.id}`, { role: "tl" });
    } else {
      await this.rosterTouch(user, ev, vu);
    }
  }

  async operationsAction(user, ev, vu) {
    const isHyrox = this.manifest.liveHyrox.some((h) => h.id === ev.id);
    if (isHyrox) return;
    const day = ev.date;
    const snap = await this.req(user, vu, "tl.operations-read", `/api/events/${ev.id}/operations?day=${encodeURIComponent(day)}`, { role: "tl" });
    if (this.rnd() < 0.45) {
      await this.req(user, vu, "tl.operations-note-create", `/api/events/${ev.id}/operations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, role: "tl",
        // The only 429 this endpoint produces is the intentional 100-notes-per-event-day
        // capacity cap with a truthful error message — an expected capacity response, not
        // rate limiting or a defect.
        expect429: true,
        body: JSON.stringify({
          day, kind: this.rnd() < 0.7 ? "note" : "issue",
          text: `Synthetic load operational note ${this.newMutation("op")}`,
          targetType: "none", targetId: "", targetLabel: "", mutationId: this.newMutation("op"),
        }),
      });
    } else if (snap.ok) {
      const notes = snap.json?.operations?.notes || [];
      const open = notes.filter((n) => n.kind === "issue" && n.status === "open");
      if (open.length) {
        await this.req(user, vu, "tl.operations-resolve", `/api/events/${ev.id}/operations`, {
          method: "PATCH", headers: { "Content-Type": "application/json" }, role: "tl", expect409: true,
          body: JSON.stringify({ action: "resolve", noteId: choice(this.rnd, open).id }),
        });
      }
    }
  }

  async filesAction(user, ev, vu) {
    if (this.rnd() < 0.18) {
      const fd = new FormData();
      const bytes = crypto.randomBytes(int(this.rnd, 10_000, 50_000));
      fd.append("file", new File([bytes], `stress-file-${vu}-${Date.now()}.pdf`, { type: "application/pdf" }));
      fd.append("eventId", ev.id);
      fd.append("category", choice(this.rnd, ["map", "briefing", "scouting", "other"]));
      fd.append("description", "Synthetic stress-test upload");
      const res = await this.req(user, vu, "tl.file-upload", `/api/files`, { method: "POST", body: fd, role: "tl" });
      if (res.ok && res.json?.file?.id) this.fileIds.push(res.json.file.id);
    } else {
      const listed = await this.req(user, vu, "tl.files-list", `/api/files?eventId=${encodeURIComponent(ev.id)}`, { role: "tl" });
      const url = listed.json?.files?.find((f) => !f.hidden)?.url;
      if (url && this.rnd() < 0.35) {
        const path = url.startsWith("http") ? url : `${this.base(vu)}${url}`;
        await this.req(user, vu, "tl.file-download", path, { role: "tl" });
      }
    }
  }

  async rosterTouch(user, ev, vu) {
    const event = await this.getEvent(user, ev, vu);
    const photographers = clone(event.photographers || []);
    if (!photographers.length) return;
    const p = photographers[int(this.rnd, 0, photographers.length - 1)];
    p.notes = `Synthetic roster touch ${this.newMutation("r")}`.slice(0, 160);
    await this.req(user, vu, "tl.roster-save", `/api/events/${ev.id}?course=0`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ photographers }), role: "tl",
    });
  }

  async adminAction(vu) {
    const admin = choice(this.rnd, this.admins);
    if (!admin) return;
    const x = this.rnd();
    if (x < 0.28) {
      await this.req(admin, vu, "admin.command-center-page", `/dashboard`, { role: "admin" });
    } else if (x < 0.58) {
      const range = choice(this.rnd, ["24h", "7d", "30d"]);
      await this.req(admin, vu, "admin.dashboard-api", `/api/admin/dashboard?range=${range}`, { role: "admin" });
    } else if (x < 0.78) {
      await this.req(admin, vu, "admin.monitoring", `/api/admin/monitoring`, { role: "admin" });
    } else if (x < 0.92) {
      await this.req(admin, vu, "admin.monitoring-samples", `/api/admin/monitoring/samples?endpoint=${encodeURIComponent("GET /api/events/[id]")}&range=24h`, { role: "admin" });
    } else {
      await this.req(admin, vu, "admin.lifecycle-events", `/api/admin/dashboard?range=24h&status=live`, { role: "admin" });
    }
  }

  async action(vu) {
    const x = this.rnd();
    if (x < 0.78) return this.photographerAction(vu);
    if (x < 0.97) return this.tlAction(vu);
    return this.adminAction(vu);
  }

  startBackground({ cronIntervalMs = 60_000, includeManual = true } = {}) {
    this.stopBackground = false;
    const cron = (async () => {
      while (!this.stopBackground) {
        await sleep(cronIntervalMs);
        if (this.stopBackground) break;
        await timedFetch(this.metrics, "background.cron-lifecycle", `${this.base(0)}/api/cron/lifecycle`, {
          headers: { authorization: `Bearer ${this.env.cronSecret()}` }, role: "background",
        });
      }
    })();
    this.backgroundTasks.push(cron);
    if (includeManual) {
      const manual = (async () => {
        while (!this.stopBackground) {
          await sleep(Math.max(15_000, cronIntervalMs / 2));
          if (this.stopBackground) break;
          const admin = choice(this.rnd, this.admins);
          if (admin) {
            await this.req(admin, 9900, "background.manual-lifecycle", `/api/admin/lifecycle/run`, {
              method: "POST", role: "background", expect409: true,
            });
          }
        }
      })();
      this.backgroundTasks.push(manual);
    }
  }

  async haltBackground() {
    this.stopBackground = true;
    await Promise.allSettled(this.backgroundTasks);
    this.backgroundTasks = [];
  }
}

/** One virtual user is one concurrent session worker; each loop records its own
 * completed operations. Think time is outside request latency, so reported
 * request rate is honest completed work rather than a nominal target. */
export async function runLoadStage(runtime, {
  name, vus, durationSec, thinkMinMs = 350, thinkMaxMs = 1400, rampSec = 0,
  activeSchedule = null,
}) {
  runtime.metrics.setStage(name);
  const started = Date.now();
  const end = started + durationSec * 1000;
  let completedLoops = 0;
  let cancelled = false;
  const workers = Array.from({ length: vus }, async (_, vu) => {
    if (rampSec > 0) await sleep((rampSec * 1000 * vu) / Math.max(1, vus - 1));
    while (Date.now() < end && !cancelled) {
      const elapsed = (Date.now() - started) / 1000;
      if (activeSchedule && !activeSchedule(elapsed, vu)) {
        await sleep(150);
        continue;
      }
      try {
        await runtime.action(vu);
        completedLoops += 1;
      } catch (e) {
        runtime.metrics.record({
          label: "harness.worker-error", method: "", url: "", status: 0, durMs: 0, bytes: 0,
          error: e instanceof Error ? e.message : String(e), role: "harness", vu,
        });
      }
      await sleep(thinkMinMs + Math.floor(runtime.rnd() * Math.max(1, thinkMaxMs - thinkMinMs)));
    }
  });
  await Promise.all(workers);
  const actualSec = (Date.now() - started) / 1000;
  return {
    stage: name,
    configuredVirtualUsers: vus,
    durationSec: actualSec,
    completedUserLoops: completedLoops,
    averageCompletedLoopsPerSecond: completedLoops / actualSec,
    rampSec,
  };
}

export function spikeSchedule(spikeAtSec, spikeEndSec) {
  return (elapsed, vu) => {
    if (elapsed < spikeAtSec || elapsed >= spikeEndSec) return vu < 10;
    return true;
  };
}
