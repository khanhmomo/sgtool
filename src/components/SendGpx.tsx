"use client";

import { useEffect, useRef, useState } from "react";
import { X, Check, MapPin, Camera, Cctv, Satellite, AlertTriangle, RotateCcw } from "lucide-react";

type Step = "gate" | "type" | "capture" | "confirm" | "problem" | "fallback" | "done";
type Fix = { lat: number; lng: number; accuracy: number };
type CameraType = "camera" | "ls";

interface Assignment {
  rowId: string;
  positionId: string;
  spot: string;
  positionName: string;
  sequence: number;
  day: string;
  category: string;
  arrival: string;
  finish: string;
  primary: boolean;
  lsCrew: boolean;
  hasCoordinates: boolean;
}

interface Candidate extends Assignment {
  distanceM?: number;
}

interface GateInfo {
  name: string;
  day: string;
  dayLabel: string;
  dayError: string;
  assignments: Assignment[];
  cameraAssignments: number;
  lsAssignments: number;
  supportedLsSlots: number[];
}

interface MatchProblem {
  code: string;
  error: string;
  candidates?: Candidate[];
  nearest?: Candidate | null;
  radiusM?: number;
  canManualFallback?: boolean;
}

interface DoneResult {
  label: string;
  spot: string;
  positionName: string;
  day: string;
  sequence: number;
  type: CameraType;
  lsIndex: number | null;
  matchMethod: "auto" | "confirmed" | "manual";
  distanceM: number | null;
}

// Accuracy at which the send button unlocks — consumer phone GPS bottoms out
// around 3-5m in open sky, so 1m is physically impossible; 5m is the best
// meaningful target. After FALLBACK_MS the best available fix is accepted
// rather than trapping the photographer forever. The server remains the
// authority and can still require a retry when accuracy is insufficient.
const GOOD_ENOUGH_M = 5;
const FALLBACK_MS = 20000;

function CaptureStep({
  onSend,
  sending,
}: {
  onSend: (fix: Fix) => void;
  sending: boolean;
}) {
  const [fix, setFix] = useState<Fix | null>(null);
  // geolocation support is a constant of the browser environment — evaluated
  // once in a lazy initializer rather than inside an effect
  const [err, setErr] = useState(() =>
    typeof navigator !== "undefined" && !navigator.geolocation
      ? "This browser can't read GPS — try your phone's default browser"
      : ""
  );
  const [elapsed, setElapsed] = useState(0);
  const startRef = useRef(0);

  useEffect(() => {
    if (!navigator.geolocation) return;
    startRef.current = Date.now();
    let best: Fix | null = null;
    const watch = navigator.geolocation.watchPosition(
      (pos) => {
        const f = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Math.round(pos.coords.accuracy),
        };
        if (!best || f.accuracy < best.accuracy) {
          best = f;
          setFix(f);
        } else {
          setFix(best);
        }
      },
      (e) => setErr(e.code === e.PERMISSION_DENIED
        ? "Location permission denied — allow it in your browser settings, then try again"
        : "Could not read GPS — move to open sky and try again"),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 }
    );
    const iv = setInterval(() => setElapsed(Date.now() - startRef.current), 500);
    return () => {
      navigator.geolocation.clearWatch(watch);
      clearInterval(iv);
    };
  }, []);

  const goodEnough = !!fix && fix.accuracy <= GOOD_ENOUGH_M;
  const fallbackReady = !!fix && elapsed >= FALLBACK_MS;
  const canSend = !sending && (goodEnough || fallbackReady);

  return (
    <div className="text-center">
      {!fix && !err && (
        <>
          <Satellite size={28} className="mx-auto animate-pulse text-blue-500" />
          <p className="mt-3 text-sm font-semibold text-slate-800">Getting GPS location…</p>
          <p className="mt-1 text-xs text-slate-500">Stand still in the open — accuracy improves over a few seconds</p>
        </>
      )}
      {fix && (
        <>
          <div className={`mx-auto flex h-16 w-16 items-center justify-center rounded-full ${goodEnough ? "bg-emerald-100" : "bg-blue-50"}`}>
            {goodEnough
              ? <Check size={30} strokeWidth={3} className="text-emerald-600" />
              : <Satellite size={28} className="animate-pulse text-blue-500" />}
          </div>
          <p className="mt-3 text-sm font-semibold text-slate-800">
            {goodEnough ? "Location locked" : "Getting GPS location…"}
          </p>
          <p className={`mt-1 font-mono text-lg font-bold ${goodEnough ? "text-emerald-600" : "text-blue-600"}`}>
            ±{fix.accuracy}m
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {fix.lat.toFixed(6)}, {fix.lng.toFixed(6)}
          </p>
          {!goodEnough && !fallbackReady && (
            <p className="mt-2 text-[11px] text-slate-400">
              Send unlocks at ±{GOOD_ENOUGH_M}m — accuracy improves as GPS settles
            </p>
          )}
          {fallbackReady && !goodEnough && (
            <p className="mt-2 text-[11px] font-medium text-amber-600">
              Best accuracy available — you can send now, or keep waiting for better
            </p>
          )}
        </>
      )}
      {err && <p className="mt-3 text-xs font-medium text-red-600">{err}</p>}
      <button
        onClick={() => fix && onSend(fix)}
        disabled={!canSend}
        className="mt-4 w-full rounded-md bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-40"
      >
        {sending ? "Matching and sending…" : "Send location"}
      </button>
    </div>
  );
}

function assignmentTime(a: Assignment): string {
  if (!a.arrival && !a.finish) return "";
  return `${a.arrival || "—"} → ${a.finish || "—"}`;
}

export default function SendGpx({ slug, onClose }: { slug: string; onClose: () => void }) {
  const [step, setStep] = useState<Step>("gate");
  const [acronym, setAcronym] = useState("");
  const [checking, setChecking] = useState(false);
  const [gateError, setGateError] = useState("");
  const [gate, setGate] = useState<GateInfo | null>(null);
  const [type, setType] = useState<CameraType>("camera");
  const [lsIndex, setLsIndex] = useState(1);
  const [sending, setSending] = useState(false);
  const [doneResult, setDoneResult] = useState<DoneResult | null>(null);
  const [sendError, setSendError] = useState("");
  const [problem, setProblem] = useState<MatchProblem | null>(null);
  const [lastFix, setLastFix] = useState<Fix | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [submissionId, setSubmissionId] = useState("");

  async function enter() {
    const acr = acronym.trim().toUpperCase();
    if (acr.length < 2 || checking) return;
    setChecking(true);
    setGateError("");
    try {
      const res = await fetch(`/api/public/spot-log/${slug}?acronym=${encodeURIComponent(acr)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not verify acronym");
      if (json.dayError === "timezone-unreliable") {
        throw new Error("The correct event day cannot be determined — ask your team leader to review the event location data");
      }
      if (!json.assignments?.length) {
        throw new Error(`You have no published spots assigned for ${json.dayLabel || "the relevant event day"} — ask your team leader`);
      }
      setGate({
        name: json.name || acr,
        day: json.day || "",
        dayLabel: json.dayLabel || "",
        dayError: json.dayError || "",
        assignments: json.assignments || [],
        cameraAssignments: Number(json.cameraAssignments) || 0,
        lsAssignments: Number(json.lsAssignments) || 0,
        supportedLsSlots: Array.isArray(json.supportedLsSlots) && json.supportedLsSlots.length ? json.supportedLsSlots : [1, 2],
      });
      setStep("type");
    } catch (e) {
      setGateError(e instanceof Error ? e.message : "Could not verify acronym");
    } finally {
      setChecking(false);
    }
  }

  function eligibleForSelectedType(): Assignment[] {
    return (gate?.assignments || []).filter((a) => type === "camera" ? a.primary : (a.primary || a.lsCrew));
  }

  function newSubmissionId() {
    return typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `gpx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  }

  function beginCapture(nextType: CameraType, nextLsIndex = 1) {
    setSubmissionId(newSubmissionId());
    setType(nextType);
    setLsIndex(nextLsIndex);
    setProblem(null);
    setSendError("");
    setLastFix(null);
    setAttempt((n) => n + 1);
    setStep("capture");
  }

  async function send(fix: Fix, selection: { confirmRowId?: string; manualRowId?: string } = {}) {
    setSending(true);
    setSendError("");
    setLastFix(fix);
    try {
      const res = await fetch(`/api/public/spot-log/${slug}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          acronym: acronym.trim().toUpperCase(),
          type,
          lsIndex: type === "ls" ? lsIndex : undefined,
          lat: fix.lat,
          lng: fix.lng,
          accuracy: fix.accuracy,
          confirmRowId: selection.confirmRowId,
          manualRowId: selection.manualRowId,
          manualConfirm: selection.manualRowId ? true : undefined,
          clientMutationId: submissionId,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (json.code) {
          const nextProblem: MatchProblem = {
            code: String(json.code),
            error: json.error || "The position could not be matched reliably",
            candidates: Array.isArray(json.candidates) ? json.candidates : undefined,
            nearest: json.nearest || null,
            radiusM: json.radiusM,
            canManualFallback: json.canManualFallback !== false,
          };
          setProblem(nextProblem);
          if ((json.code === "ambiguous" || json.code === "confirmation-stale") && nextProblem.candidates?.length) {
            setStep("confirm");
          } else {
            setStep("problem");
          }
          return;
        }
        throw new Error(json.error || "Send failed");
      }
      setDoneResult({
        label: json.label,
        spot: json.spot || "",
        positionName: json.positionName || json.spot || "",
        day: json.day || "",
        sequence: Number(json.sequence) || 0,
        type,
        lsIndex: type === "ls" ? lsIndex : null,
        matchMethod: json.matchMethod || "auto",
        distanceM: typeof json.distanceM === "number" ? json.distanceM : null,
      });
      setProblem(null);
      setStep("done");
    } catch (e) {
      setSendError(e instanceof Error ? e.message : "Send failed");
    } finally {
      setSending(false);
    }
  }

  function retryCapture() {
    setSubmissionId(newSubmissionId());
    setProblem(null);
    setSendError("");
    setAttempt((n) => n + 1);
    setStep("capture");
  }

  function resetForAnother() {
    setStep("type");
    setDoneResult(null);
    setProblem(null);
    setLastFix(null);
    setSendError("");
  }

  const inputCls =
    "mt-4 w-full rounded-md border border-slate-300 px-3 py-2.5 text-center text-lg font-bold uppercase tracking-widest outline-none focus:border-blue-500";
  const primaryBtn =
    "mt-3 w-full rounded-md bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50";
  const ghostBtn =
    "mt-2 w-full rounded-md border border-slate-300 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50";
  const selectedTypeLabel = type === "ls" ? `LS ${lsIndex}` : "hand camera";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/95 p-4" onClick={onClose}>
      <div data-testid="send-gpx-dialog" className="w-full max-w-sm rounded-xl bg-white px-6 py-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900">Send GPX location</h3>
            {gate?.dayLabel && step !== "gate" && (
              <p className="mt-0.5 text-[11px] font-medium text-slate-500">{gate.dayLabel} · automatic assignment matching</p>
            )}
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-full bg-slate-100 p-1.5 text-slate-500 hover:bg-slate-200">
            <X size={14} />
          </button>
        </div>

        {step === "gate" && (
          <>
            <p className="mt-1 text-xs text-slate-500">
              Enter your team acronym — your assigned positions come from the published tactic.
            </p>
            <input
              autoFocus
              className={inputCls}
              placeholder="e.g. KT"
              maxLength={6}
              value={acronym}
              onChange={(e) => setAcronym(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === "Enter" && void enter()}
            />
            {gateError && <p className="mt-2 text-xs font-medium text-red-600">{gateError}</p>}
            <button onClick={() => void enter()} disabled={acronym.trim().length < 2 || checking} className={primaryBtn}>
              {checking ? "Checking…" : "Continue"}
            </button>
          </>
        )}

        {step === "type" && gate && (
          <>
            <p className="mt-1 text-xs text-slate-500">
              What are you marking? GPS automatically selects your nearest eligible assigned position — no spot list in the normal workflow.
            </p>
            <button
              onClick={() => beginCapture("camera")}
              disabled={!gate.cameraAssignments}
              className="mt-4 flex w-full items-center gap-3 rounded-lg border-2 border-slate-200 px-4 py-3.5 text-left hover:border-blue-400 hover:bg-blue-50/50 disabled:opacity-45"
            >
              <Camera size={20} className="shrink-0 text-blue-600" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold text-slate-900">Hand camera</span>
                <span className="block text-xs text-slate-500">
                  {gate.cameraAssignments ? `${gate.cameraAssignments} assigned position${gate.cameraAssignments === 1 ? "" : "s"} today` : "No published hand-camera assignment today"}
                </span>
              </span>
            </button>
            <div className="mt-2 rounded-lg border-2 border-slate-200 px-4 py-3.5">
              <div className="flex items-center gap-3">
                <Cctv size={20} className="shrink-0 text-amber-500" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold text-slate-900">Automated camera (LS)</span>
                  <span className="block text-xs text-slate-500">
                    {gate.lsAssignments ? `${gate.lsAssignments} eligible assigned position${gate.lsAssignments === 1 ? "" : "s"} today` : "No eligible assignment today"}
                  </span>
                </span>
              </div>
              <div className="mt-2.5 flex items-center gap-2">
                <span className="text-xs font-medium text-slate-500">Which one?</span>
                {gate.supportedLsSlots.map((n) => (
                  <button
                    key={n}
                    onClick={() => beginCapture("ls", n)}
                    disabled={!gate.lsAssignments}
                    className="flex-1 rounded-md border border-slate-300 py-1.5 text-xs font-bold text-slate-700 hover:border-amber-400 hover:bg-amber-50 disabled:opacity-45"
                  >
                    LS {n}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {step === "capture" && (
          <>
            <p className="mt-1 text-xs text-slate-500">
              Logging <b className="text-slate-700">{selectedTypeLabel}</b>. The server will match this one-shot GPS fix only against your published assignments for {gate?.dayLabel || "the event day"}.
            </p>
            <div className="mt-4">
              <CaptureStep key={attempt} onSend={(fix) => void send(fix)} sending={sending} />
            </div>
            {sendError && <p className="mt-2 text-center text-xs font-medium text-red-600">{sendError}</p>}
            {!sending && (
              <button onClick={() => setStep("type")} className={ghostBtn}>Back</button>
            )}
          </>
        )}

        {step === "confirm" && problem && (
          <>
            <div className="mt-3 flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2.5 text-amber-800">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <div>
                <p className="text-xs font-bold">Confirm your assigned position</p>
                <p className="mt-0.5 text-xs">{problem.error}</p>
              </div>
            </div>
            <div className="mt-3 space-y-1.5">
              {(problem.candidates || []).map((a) => (
                <button
                  key={a.rowId}
                  onClick={() => lastFix && void send(lastFix, { confirmRowId: a.rowId })}
                  disabled={sending || !lastFix}
                  className="flex w-full items-center gap-2.5 rounded-md border border-slate-200 px-3 py-2.5 text-left hover:border-blue-400 hover:bg-blue-50/50 disabled:opacity-50"
                >
                  <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded bg-slate-900 px-1 text-[10px] font-bold text-white">{a.sequence}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-semibold text-slate-800">{a.spot}</span>
                    <span className="block text-[11px] text-slate-500">
                      {typeof a.distanceM === "number" ? `${a.distanceM}m away` : "distance unavailable"}
                      {assignmentTime(a) ? ` · ${assignmentTime(a)}` : ""}
                      {a.category !== "Race" ? ` · ${a.category}` : ""}
                    </span>
                  </span>
                </button>
              ))}
            </div>
            <button onClick={retryCapture} disabled={sending} className={ghostBtn}>
              <RotateCcw size={12} className="mr-1 inline" /> Retry GPS instead
            </button>
          </>
        )}

        {step === "problem" && problem && (
          <>
            <div className="mt-3 flex items-start gap-2 rounded-md bg-red-50 px-3 py-2.5 text-red-700">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <div>
                <p className="text-xs font-bold">Position not reliably matched</p>
                <p className="mt-0.5 text-xs">{problem.error}</p>
                {problem.nearest && (
                  <p className="mt-1 text-[11px] text-red-600">
                    Nearest eligible assignment: {problem.nearest.spot}
                    {typeof problem.nearest.distanceM === "number" ? ` · ${problem.nearest.distanceM}m away` : ""}
                  </p>
                )}
              </div>
            </div>
            <button onClick={retryCapture} className={primaryBtn}>
              <RotateCcw size={13} className="mr-1 inline" /> Try GPS again
            </button>
            {problem.canManualFallback && eligibleForSelectedType().length > 0 && (
              <button onClick={() => setStep("fallback")} className={ghostBtn}>
                Exceptional fallback: choose an assigned position
              </button>
            )}
            <button onClick={() => setStep("type")} className={ghostBtn}>Back</button>
          </>
        )}

        {step === "fallback" && (
          <>
            <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
              <b>Exceptional fallback.</b> Use this only when automatic GPS matching cannot work. The submission will be marked as manual rather than a reliable automatic match.
            </div>
            <div className="mt-3 max-h-72 space-y-1.5 overflow-y-auto pr-0.5">
              {eligibleForSelectedType().map((a) => (
                <button
                  key={`${a.rowId}-${a.sequence}`}
                  onClick={() => lastFix && void send(lastFix, { manualRowId: a.rowId })}
                  disabled={sending || !lastFix}
                  className="flex w-full items-center gap-2.5 rounded-md border border-slate-200 px-3 py-2.5 text-left hover:border-blue-400 hover:bg-blue-50/50 disabled:opacity-50"
                >
                  <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded bg-slate-900 px-1 text-[10px] font-bold text-white">{a.sequence}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-semibold text-slate-800">{a.spot}</span>
                    <span className="block text-[11px] text-slate-500">
                      {assignmentTime(a) || "time not set"}
                      {a.category !== "Race" ? ` · ${a.category}` : ""}
                      {!a.hasCoordinates ? " · planned coordinates missing" : ""}
                    </span>
                  </span>
                </button>
              ))}
            </div>
            {sendError && <p className="mt-2 text-center text-xs font-medium text-red-600">{sendError}</p>}
            <button onClick={() => setStep("problem")} disabled={sending} className={ghostBtn}>Back</button>
          </>
        )}

        {step === "done" && doneResult && (
          <>
            <div className="mt-4 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100">
              <Check size={26} strokeWidth={3} className="text-emerald-600" />
            </div>
            <h4 className="mt-3 text-sm font-bold text-slate-900">Location sent</h4>
            <p className="mt-1.5 flex items-center gap-1.5 rounded-md bg-slate-50 px-2.5 py-2 font-mono text-xs font-semibold text-slate-700">
              <MapPin size={12} className="shrink-0 text-blue-500" /> {doneResult.label}
            </p>
            <div className="mt-2 rounded-md border border-slate-200 px-3 py-2 text-xs text-slate-600">
              <p className="font-bold text-slate-900">{doneResult.positionName || doneResult.spot}</p>
              <p className="mt-0.5">
                Your position #{doneResult.sequence} · {doneResult.type === "ls" ? `LS ${doneResult.lsIndex}` : "hand camera"}
              </p>
              {doneResult.distanceM !== null && (
                <p className="mt-0.5">{doneResult.distanceM}m straight-line from the planned position</p>
              )}
              <p className="mt-1 text-[11px] text-slate-500">
                {doneResult.matchMethod === "auto" && "Automatically matched to your published assignment."}
                {doneResult.matchMethod === "confirmed" && "Matched after your confirmation because automatic matching was ambiguous."}
                {doneResult.matchMethod === "manual" && "Recorded through the exceptional manual fallback — not claimed as a reliable automatic match."}
              </p>
            </div>
            <p className="mt-2 text-xs text-slate-500">Your team leader sees the actual position name in the position list.</p>
            <button onClick={resetForAnother} className={primaryBtn}>
              Send another
            </button>
            <button onClick={onClose} className={ghostBtn}>Close</button>
          </>
        )}
      </div>
    </div>
  );
}
