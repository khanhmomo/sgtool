"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  ImagePlus,
  X,
  Plus,
  Trash2,
  MailCheck,
  CheckCircle2,
  AlertTriangle,
  XCircle,
} from "lucide-react";
import { Button, Field, inputCls } from "@/components/ui";
import { CAMERA_BRANDS, CAMERA_BRAND_NAMES } from "@/lib/camera-brands";
import { cn, uid } from "@/lib/utils";

interface Preview {
  file: File;
  url: string;
}

interface CamResult {
  coreDone: boolean;
  error: string;
  analysis: { overall: string; summary: string; checks: { key: string; label: string; status: string; detail: string }[] } | null;
}

interface CamEntry {
  id: string;
  brand: string;
  model: string;
  purpose: "hand" | "ls";
  previews: Preview[];
  result?: CamResult | null;
}


function newCam(): CamEntry {
  return { id: uid(), brand: "", model: "", purpose: "hand", previews: [] };
}

// Downscale large photos before upload — camera-screen text stays legible
// at 1600px and AI latency is dominated by image size.
async function downscale(file: File): Promise<File> {
  const MAX = 1600;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
    if (scale >= 1 && file.size < 1024 * 1024 && file.type === "image/jpeg") {
      bmp.close();
      return file;
    }
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bmp.close();
      return file;
    }
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.87));
    if (!blob) return file;
    return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

const CONFETTI_COLORS = ["#10b981", "#3b82f6", "#f59e0b", "#ef4444", "#8b5cf6", "#ffffff"];

/** Full-screen validation-state overlay — dark backdrop, swapping through
 *  validating → success (animated checkmark + confetti) / failed. */
function ValidateOverlay({ state }: { state: "validating" | "success" | "failed" }) {
  const pieces = useMemo(() => {
    const rand = (n: number) => {
      const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
      return x - Math.floor(x);
    };
    return Array.from({ length: 42 }, (_, i) => ({
      id: i,
      dx: (rand(i * 4 + 1) - 0.5) * 320,
      up: -(30 + rand(i * 4 + 2) * 120),
      size: 5 + rand(i * 4 + 3) * 6,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      delay: rand(i * 4 + 4) * 0.25,
      round: rand(i * 7 + 5) > 0.5,
    }));
  }, []);
  return (
    <div className="fixed inset-0 z-[70] flex flex-col items-center justify-center bg-slate-950 px-6">
      <style>{`
        @keyframes ccf-check-circle { 0% { stroke-dashoffset: 166; } 100% { stroke-dashoffset: 0; } }
        @keyframes ccf-check-mark { 0% { stroke-dashoffset: 48; } 100% { stroke-dashoffset: 0; } }
        @keyframes ccf-pop-in { 0% { transform: scale(0.4); opacity: 0; } 60% { transform: scale(1.12); } 100% { transform: scale(1); opacity: 1; } }
        @keyframes ccf-confetti {
          0% { transform: translate(0, 0) rotate(0deg); opacity: 1; }
          35% { transform: translate(calc(var(--dx) * 0.7px), calc(var(--up) * 1px)) rotate(200deg); opacity: 1; }
          100% { transform: translate(calc(var(--dx) * 1px), 180px) rotate(480deg); opacity: 0; }
        }
      `}</style>

      {state === "validating" && (
        <>
          <div className="h-10 w-10 animate-spin rounded-full border-[3px] border-slate-700 border-t-blue-400" />
          <p className="mt-5 text-center text-lg font-semibold text-white">Validating your camera check…</p>
          <p className="mt-1 text-center text-sm text-slate-400">System is reading your camera screens — about 15–20 seconds</p>
        </>
      )}

      {state === "success" && (
        <>
          <div className="relative">
            {/* confetti burst above the text */}
            <div className="pointer-events-none absolute left-1/2 top-1/2">
              {pieces.map((pc) => (
                <span
                  key={pc.id}
                  className={pc.round ? "absolute rounded-full" : "absolute rounded-[1px]"}
                  style={{
                    width: pc.size,
                    height: pc.size * (pc.round ? 1 : 0.55),
                    background: pc.color,
                    ["--dx" as string]: pc.dx,
                    ["--up" as string]: pc.up,
                    animation: `ccf-confetti 1.5s cubic-bezier(0.2, 0.6, 0.4, 1) ${pc.delay}s forwards`,
                  }}
                />
              ))}
            </div>
            <svg
              viewBox="0 0 52 52"
              className="h-24 w-24"
              style={{ animation: "ccf-pop-in 0.45s ease-out both" }}
            >
              <circle
                cx="26" cy="26" r="24" fill="none" stroke="#10b981" strokeWidth="3"
                strokeDasharray="166" strokeLinecap="round"
                style={{ animation: "ccf-check-circle 0.6s ease-out 0.15s both" }}
              />
              <path
                d="M15 27l7.5 7.5L37 19" fill="none" stroke="#10b981" strokeWidth="4"
                strokeLinecap="round" strokeLinejoin="round" strokeDasharray="48"
                style={{ animation: "ccf-check-mark 0.4s ease-out 0.65s both" }}
              />
            </svg>
          </div>
          <p className="mt-6 text-center text-xl font-bold text-white">You&apos;re checked in and ready to shoot!</p>
          <p className="mt-1.5 text-center text-sm text-emerald-400">All cameras passed validation</p>
        </>
      )}

      {state === "failed" && (
        <>
          <svg viewBox="0 0 52 52" className="h-20 w-20" style={{ animation: "ccf-pop-in 0.4s ease-out both" }}>
            <circle cx="26" cy="26" r="24" fill="none" stroke="#ef4444" strokeWidth="3" />
            <path d="M18 18l16 16M34 18L18 34" fill="none" stroke="#ef4444" strokeWidth="4" strokeLinecap="round" />
          </svg>
          <p className="mt-5 text-center text-lg font-bold text-white">Camera check failed</p>
          <p className="mt-1.5 text-center text-sm text-slate-400">
            Please correct your camera settings, then try again
          </p>
        </>
      )}
    </div>
  );
}

/** Photographer camera-check-in form — acronym + camera(s) + photos,
    submitted as one check-in to the given endpoint. When `fixedAcronym` is
    provided the acronym step is already done and the field is hidden. */
export default function CameraCheckForm({
  submitUrl,
  fixedAcronym,
  onDone,
}: {
  submitUrl: string;
  fixedAcronym?: string;
  onDone?: () => void;
}) {
  const [acronym, setAcronym] = useState(fixedAcronym || "");
  const [cameras, setCameras] = useState<CamEntry[]>([newCam()]);
  const [validating, setValidating] = useState(false);
  const [overlay, setOverlay] = useState<"validating" | "success" | "failed" | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");
  const pasteTarget = useRef<string | null>(null);

  function updateCam(id: string, patch: Partial<CamEntry>) {
    setCameras((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }

  function addPhotos(camId: string, files: File[]) {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (!images.length) return;
    setError("");
    void (async () => {
      const processed: Preview[] = [];
      for (const file of images) {
        const small = await downscale(file);
        processed.push({ file: small, url: URL.createObjectURL(small) });
      }
      setCameras((prev) =>
        prev.map((c) =>
          c.id === camId ? { ...c, previews: [...c.previews, ...processed].slice(0, 3) } : c
        )
      );
    })();
  }

  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      const files = Array.from(e.clipboardData?.items || [])
        .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
        .map((it) => it.getAsFile())
        .filter((f): f is File => !!f);
      if (!files.length) return;
      const target =
        pasteTarget.current || cameras.find((c) => c.previews.length < 3)?.id || cameras[0]?.id;
      if (!target) return;
      e.preventDefault();
      addPhotos(target, files);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  function removeCam(id: string) {
    setCameras((prev) => (prev.length <= 1 ? prev : prev.filter((c) => c.id !== id)));
  }

  const canSend =
    acronym.trim().length >= 2 &&
    cameras.every((c) => c.brand && c.model && c.previews.length >= 1) &&
    !validating;

  async function send() {
    if (!canSend) return;
    setValidating(true);
    setOverlay("validating");
    setError("");
    try {
      const form = new FormData();
      form.set("acronym", acronym.trim());
      form.set("cameraCount", String(cameras.length));
      cameras.forEach((c, i) => {
        form.set(`brand_${i}`, c.brand);
        form.set(`model_${i}`, c.model);
        form.set(`purpose_${i}`, c.purpose);
        c.previews.forEach((p) => form.append(`photos_${i}`, p.file));
      });
      // clear previous results while validating
      setCameras((prev) => prev.map((c) => ({ ...c, result: null })));
      const res = await fetch(submitUrl, { method: "POST", body: form });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to send");
      if (json.allDone) {
        setOverlay("success");
        // let the checkmark + confetti land, then close out
        setTimeout(() => {
          if (onDone) onDone();
          else {
            setOverlay(null);
            setSubmitted(true);
          }
        }, 5200);
      } else {
        setCameras((prev) =>
          prev.map((c, i) => ({ ...c, result: json.cameras?.[i] || null }))
        );
        setOverlay("failed");
        setTimeout(() => setOverlay(null), 2600);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send");
      setOverlay(null);
    } finally {
      setValidating(false);
    }
  }

  // ── Confirmation state ────────────────────────────────────────────────
  if (submitted) {
    return (
      <div className="flex items-start gap-3 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3">
        <MailCheck size={20} className="mt-0.5 shrink-0 text-emerald-600" />
        <div>
          <p className="text-sm font-semibold text-emerald-800">You&apos;re checked in and ready to shoot</p>
          <p className="mt-0.5 text-xs text-emerald-700">
            All cameras passed validation. A confirmation email is on its way to your registration
            address.
          </p>
        </div>
      </div>
    );
  }

  // ── Entry form ────────────────────────────────────────────────────────
  return (
    <div>
      {overlay && <ValidateOverlay state={overlay} />}
      {!fixedAcronym && (
        <Field label="Your acronym" className="mb-4">
          <input
            className={cn(inputCls, "uppercase")}
            placeholder="e.g. KT"
            value={acronym}
            maxLength={6}
            onChange={(e) => setAcronym(e.target.value.toUpperCase())}
          />
        </Field>
      )}

      <div className="space-y-4">
        {cameras.map((cam, idx) => {
          const models = cam.brand ? CAMERA_BRANDS[cam.brand] || [] : [];
          return (
            <div key={cam.id} className="rounded-md border border-slate-200 px-3 py-3">
              <div className="mb-3 flex items-center justify-between">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                  <Camera size={13} className="text-slate-400" /> Camera {idx + 1}
                </p>
                {cameras.length > 1 && (
                  <button
                    onClick={() => removeCam(cam.id)}
                    className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                    aria-label="Remove camera"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Brand">
                  <select
                    className={inputCls}
                    value={cam.brand}
                    onChange={(e) => updateCam(cam.id, { brand: e.target.value, model: "" })}
                  >
                    <option value="">Select…</option>
                    {CAMERA_BRAND_NAMES.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Model">
                  <input
                    className={inputCls}
                    placeholder="e.g. A7iv"
                    value={cam.model}
                    disabled={!cam.brand}
                    list={`ccf-models-${cam.id}`}
                    onChange={(e) => updateCam(cam.id, { model: e.target.value })}
                  />
                  <datalist id={`ccf-models-${cam.id}`}>
                    {models.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </Field>
                <Field label="Purpose">
                  <select
                    className={inputCls}
                    value={cam.purpose}
                    onChange={(e) => updateCam(cam.id, { purpose: e.target.value as "hand" | "ls" })}
                  >
                    <option value="hand">Hand camera</option>
                    <option value="ls">LS</option>
                  </select>
                </Field>
              </div>

              {cam.result && (
                <div
                  className={cn(
                    "mt-3 rounded-md border px-3 py-2",
                    cam.result.coreDone
                      ? "border-emerald-200 bg-emerald-50"
                      : cam.result.analysis?.checks?.some((ch) => ch.status === "fail") || cam.result.error
                        ? "border-red-200 bg-red-50"
                        : "border-amber-200 bg-amber-50"
                  )}
                >
                  {cam.result.coreDone ? (
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                      <CheckCircle2 size={14} /> All checks passed — this camera is done
                    </p>
                  ) : cam.result.error ? (
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-red-700">
                      <XCircle size={14} /> {cam.result.error} — try again
                    </p>
                  ) : (
                    <>
                      {(cam.result.analysis?.checks || []).filter((ch) => ch.status === "fail").length > 0 ? (
                        <>
                          <p className="flex items-center gap-1.5 text-xs font-semibold text-red-700">
                            <XCircle size={14} /> Fix these, retake the photos, and validate again:
                          </p>
                          <ul className="mt-1 space-y-0.5 pl-5 text-[11px] text-red-600">
                            {(cam.result.analysis?.checks || [])
                              .filter((ch) => ch.status === "fail")
                              .map((ch) => (
                                <li key={ch.key} className="list-disc">{ch.detail}</li>
                              ))}
                          </ul>
                        </>
                      ) : (
                        <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-700">
                          <AlertTriangle size={14} /> Some checks need a manual look — your team leader
                          will verify this one. You can also retake clearer photos and try again.
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}

              <div className="mt-3" onClick={() => (pasteTarget.current = cam.id)}>
                <div className="flex flex-wrap items-start gap-2">
                  {cam.previews.map((p, i) => (
                    <div key={p.url} className="relative">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={p.url}
                        alt={`Camera ${idx + 1} photo ${i + 1}`}
                        className="h-24 w-auto rounded-md border border-slate-200 object-cover"
                      />
                      <button
                        onClick={() => updateCam(cam.id, { previews: cam.previews.filter((_, j) => j !== i) })}
                        className="absolute -right-2 -top-2 rounded-full bg-slate-900 p-1 text-white shadow hover:bg-slate-700"
                        aria-label="Remove image"
                      >
                        <X size={11} />
                      </button>
                    </div>
                  ))}
                  {cam.previews.length < 3 && (
                    <label className="flex h-24 w-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border-2 border-dashed border-slate-300 text-slate-400 hover:border-blue-400 hover:text-blue-500">
                      <ImagePlus size={16} />
                      <span className="text-[11px]">Add photo</span>
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        className="hidden"
                        onChange={(e) => {
                          addPhotos(cam.id, e.target.files ? Array.from(e.target.files) : []);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  )}
                </div>
                <p className="mt-1.5 text-[11px] text-slate-400">
                  Up to 3 photos per camera — playback screen with the clock photo + settings screen
                </p>
              </div>
            </div>
          );
        })}
      </div>

      <Button variant="outline" size="sm" className="mt-3" onClick={() => setCameras((p) => [...p, newCam()])}>
        <Plus size={14} /> Add camera
      </Button>

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      <div className="mt-4 flex items-center gap-3">
        <Button variant="accent" onClick={send} disabled={!canSend} loading={validating} className="w-full">
          {validating ? "Validating…" : "Start validating"}
        </Button>
        {validating && (
          <span className="text-xs text-slate-400">System validation takes about 15–20 seconds</span>
        )}

      </div>
    </div>
  );
}
