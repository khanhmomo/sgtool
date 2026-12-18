"use client";

import { useEffect, useRef, useState } from "react";
import { X, Check, MapPin, Camera, Cctv, Satellite } from "lucide-react";

type Step = "gate" | "type" | "spot" | "capture" | "done";
type Fix = { lat: number; lng: number; accuracy: number };

// Accuracy at which the send button unlocks — consumer phone GPS bottoms out
// around 3-5m in open sky, so 1m is physically impossible; 5m is the best
// meaningful target. After FALLBACK_MS the best available fix is accepted
// rather than trapping the photographer forever.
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
        {sending ? "Sending…" : "Send location"}
      </button>
    </div>
  );
}

export default function SendGpx({ slug, onClose }: { slug: string; onClose: () => void }) {
  const [step, setStep] = useState<Step>("gate");
  const [acronym, setAcronym] = useState("");
  const [checking, setChecking] = useState(false);
  const [gateError, setGateError] = useState("");
  const [spots, setSpots] = useState<string[]>([]);
  const [type, setType] = useState<"camera" | "ls">("camera");
  const [lsIndex, setLsIndex] = useState(1);
  const [spot, setSpot] = useState("");
  const [sending, setSending] = useState(false);
  const [doneLabel, setDoneLabel] = useState("");
  const [sendError, setSendError] = useState("");

  async function enter() {
    const acr = acronym.trim().toUpperCase();
    if (acr.length < 2 || checking) return;
    setChecking(true);
    setGateError("");
    try {
      const res = await fetch(`/api/public/spot-log/${slug}?acronym=${encodeURIComponent(acr)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not verify acronym");
      if (!json.spots?.length) {
        throw new Error("You have no spots assigned in the published tactic — ask your team leader");
      }
      setSpots(json.spots);
      setStep("type");
    } catch (e) {
      setGateError(e instanceof Error ? e.message : "Could not verify acronym");
    } finally {
      setChecking(false);
    }
  }

  async function send(fix: Fix) {
    setSending(true);
    setSendError("");
    try {
      const res = await fetch(`/api/public/spot-log/${slug}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          acronym: acronym.trim().toUpperCase(),
          spot,
          type,
          lsIndex: type === "ls" ? lsIndex : undefined,
          lat: fix.lat,
          lng: fix.lng,
          accuracy: fix.accuracy,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Send failed");
      setDoneLabel(json.label);
      setStep("done");
    } catch (e) {
      setSendError(e instanceof Error ? e.message : "Send failed");
    } finally {
      setSending(false);
    }
  }

  const inputCls =
    "mt-4 w-full rounded-md border border-slate-300 px-3 py-2.5 text-center text-lg font-bold uppercase tracking-widest outline-none focus:border-blue-500";
  const primaryBtn =
    "mt-3 w-full rounded-md bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50";
  const ghostBtn =
    "mt-2 w-full rounded-md border border-slate-300 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/95 p-4" onClick={onClose}>
      <div className="w-full max-w-sm rounded-xl bg-white px-6 py-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <h3 className="text-base font-bold text-slate-900">Send GPX location</h3>
          <button onClick={onClose} aria-label="Close" className="rounded-full bg-slate-100 p-1.5 text-slate-500 hover:bg-slate-200">
            <X size={14} />
          </button>
        </div>

        {step === "gate" && (
          <>
            <p className="mt-1 text-xs text-slate-500">
              Enter your team acronym — your assigned spots come from the tactic.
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

        {step === "type" && (
          <>
            <p className="mt-1 text-xs text-slate-500">What are you marking the location of?</p>
            <button
              onClick={() => { setType("camera"); setStep("spot"); }}
              className="mt-4 flex w-full items-center gap-3 rounded-lg border-2 border-slate-200 px-4 py-3.5 text-left hover:border-blue-400 hover:bg-blue-50/50"
            >
              <Camera size={20} className="shrink-0 text-blue-600" />
              <span>
                <span className="block text-sm font-bold text-slate-900">Hand camera</span>
                <span className="block text-xs text-slate-500">Where you stand and shoot</span>
              </span>
            </button>
            <div className="mt-2 rounded-lg border-2 border-slate-200 px-4 py-3.5">
              <div className="flex items-center gap-3">
                <Cctv size={20} className="shrink-0 text-amber-500" />
                <span>
                  <span className="block text-sm font-bold text-slate-900">Automated camera (LS)</span>
                  <span className="block text-xs text-slate-500">Where your remote camera is set up</span>
                </span>
              </div>
              <div className="mt-2.5 flex items-center gap-2">
                <span className="text-xs font-medium text-slate-500">Which one?</span>
                {[1, 2].map((n) => (
                  <button
                    key={n}
                    onClick={() => { setType("ls"); setLsIndex(n); setStep("spot"); }}
                    className="flex-1 rounded-md border border-slate-300 py-1.5 text-xs font-bold text-slate-700 hover:border-amber-400 hover:bg-amber-50"
                  >
                    LS {n}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {step === "spot" && (
          <>
            <p className="mt-1 text-xs text-slate-500">
              Which spot are you at? — logging <b className="text-slate-700">{type === "ls" ? `LS ${lsIndex}` : "hand camera"}</b>
            </p>
            <div className="mt-3 space-y-1.5">
              {spots.map((s, i) => (
                <button
                  key={s}
                  onClick={() => { setSpot(s); setSendError(""); setStep("capture"); }}
                  className="flex w-full items-center gap-2.5 rounded-md border border-slate-200 px-3 py-2.5 text-left hover:border-blue-400 hover:bg-blue-50/50"
                >
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-slate-900 text-[10px] font-bold text-white">{i + 1}</span>
                  <span className="text-sm font-semibold text-slate-800">{s}</span>
                </button>
              ))}
            </div>
            <button onClick={() => setStep("type")} className={ghostBtn}>Back</button>
          </>
        )}

        {step === "capture" && (
          <>
            <p className="mt-1 text-xs text-slate-500">
              <b className="text-slate-700">{spot}</b> — {type === "ls" ? `automated camera LS${lsIndex}` : "hand camera"}
            </p>
            <div className="mt-4">
              <CaptureStep onSend={(fix) => void send(fix)} sending={sending} />
            </div>
            {sendError && <p className="mt-2 text-center text-xs font-medium text-red-600">{sendError}</p>}
            {!sending && (
              <button onClick={() => setStep("spot")} className={ghostBtn}>Back</button>
            )}
          </>
        )}

        {step === "done" && (
          <>
            <div className="mt-4 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100">
              <Check size={26} strokeWidth={3} className="text-emerald-600" />
            </div>
            <h4 className="mt-3 text-sm font-bold text-slate-900">Location sent</h4>
            <p className="mt-1.5 flex items-center gap-1.5 rounded-md bg-slate-50 px-2.5 py-2 font-mono text-xs font-semibold text-slate-700">
              <MapPin size={12} className="shrink-0 text-blue-500" /> {doneLabel}
            </p>
            <p className="mt-2 text-xs text-slate-500">Your team leader sees it under the spot in the position list.</p>
            <button
              onClick={() => { setStep("type"); setSpot(""); setDoneLabel(""); }}
              className={primaryBtn}
            >
              Send another
            </button>
            <button onClick={onClose} className={ghostBtn}>Close</button>
          </>
        )}
      </div>
    </div>
  );
}
