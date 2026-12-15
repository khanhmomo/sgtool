"use client";

import { useEffect, useRef, useState } from "react";
import {
  Camera,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ImagePlus,
  X,
  Plus,
  Trash2,
  PartyPopper,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import { Button, Card, CardHeader, Field, inputCls } from "@/components/ui";
import { CAMERA_BRANDS, CAMERA_BRAND_NAMES } from "@/lib/camera-brands";
import type { CameraCheckAnalysis, CheckStatus } from "@/lib/camera-check-ai";
import { cn, uid } from "@/lib/utils";

interface Preview {
  file: File;
  url: string;
}

interface CamEntry {
  id: string;
  brand: string;
  model: string;
  purpose: "hand" | "ls";
  previews: Preview[];
  coreDone?: boolean;
  error?: string;
  analysis?: CameraCheckAnalysis | null;
  expanded?: boolean;
}

const STATUS_ICON: Record<CheckStatus, React.ReactNode> = {
  pass: <CheckCircle2 size={14} className="text-emerald-600" />,
  warn: <AlertTriangle size={14} className="text-amber-600" />,
  fail: <XCircle size={14} className="text-red-600" />,
  unknown: <AlertTriangle size={14} className="text-slate-400" />,
};

function newCam(): CamEntry {
  return { id: uid(), brand: "", model: "", purpose: "hand", previews: [], expanded: false };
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

export default function CameraCheckTestPage() {
  const [acronym, setAcronym] = useState("");
  const [eventLocation, setEventLocation] = useState("");
  const [cameras, setCameras] = useState<CamEntry[]>([newCam()]);
  const [validating, setValidating] = useState(false);
  const [allDone, setAllDone] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");
  // Which camera card receives pasted images — last interacted one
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

  // Desktop: Cmd+V / Ctrl+V pastes into the camera card last interacted with
  // (or the first camera needing photos).
  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      const files = Array.from(e.clipboardData?.items || [])
        .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
        .map((it) => it.getAsFile())
        .filter((f): f is File => !!f);
      if (!files.length) return;
      const target =
        pasteTarget.current ||
        cameras.find((c) => c.previews.length < 3)?.id ||
        cameras[0]?.id;
      if (!target) return;
      e.preventDefault();
      addPhotos(target, files);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [cameras]);

  function removeCam(id: string) {
    setCameras((prev) => {
      if (prev.length <= 1) return prev;
      return prev.filter((c) => c.id !== id);
    });
  }

  const canValidate =
    acronym.trim().length >= 2 &&
    cameras.every((c) => c.brand && c.model && c.previews.length >= 1) &&
    !validating;

  async function validate() {
    if (!canValidate) return;
    setValidating(true);
    setError("");
    setSubmitted(false);
    setAllDone(false);
    try {
      const form = new FormData();
      form.set("acronym", acronym.trim());
      if (eventLocation) form.set("eventLocation", eventLocation);
      form.set("cameraCount", String(cameras.length));
      cameras.forEach((c, i) => {
        form.set(`brand_${i}`, c.brand);
        form.set(`model_${i}`, c.model);
        form.set(`purpose_${i}`, c.purpose);
        c.previews.forEach((p) => form.append(`photos_${i}`, p.file));
      });
      const res = await fetch("/api/camera-check-test", { method: "POST", body: form });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Validation failed");
      setSubmitted(true);
      setAllDone(!!json.allDone);
      setCameras((prev) =>
        prev.map((c, i) => ({
          ...c,
          coreDone: json.cameras[i]?.coreDone ?? false,
          error: json.cameras[i]?.error || "",
          analysis: json.cameras[i]?.analysis || null,
          expanded: !json.cameras[i]?.coreDone,
        }))
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Validation failed");
    } finally {
      setValidating(false);
    }
  }

  function reset() {
    cameras.forEach((c) => c.previews.forEach((p) => URL.revokeObjectURL(p.url)));
    setCameras([newCam()]);
    setAcronym("");
    setAllDone(false);
    setSubmitted(false);
    setError("");
  }

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="mb-4 flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-900">
        <Camera size={22} className="text-blue-600" /> Camera Check
      </h1>

      {allDone && submitted && (
        <div className="mb-4 flex items-center gap-3 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3">
          <PartyPopper size={20} className="shrink-0 text-emerald-600" />
          <p className="text-sm font-semibold text-emerald-800">
            You&apos;re checked in and ready to shoot
          </p>
        </div>
      )}

      <Card>
        <CardHeader title="Photographer" />
        <div className="grid gap-4 px-4 py-4 sm:grid-cols-2">
          <Field label="Your acronym">
            <input
              className={cn(inputCls, "uppercase")}
              placeholder="e.g. KT"
              value={acronym}
              maxLength={6}
              onChange={(e) => setAcronym(e.target.value.toUpperCase())}
            />
          </Field>
          <Field
            label="Event location"
            hint="Optional — verifies the clock location in your photos"
          >
            <input
              className={inputCls}
              placeholder="e.g. Houston, TX"
              value={eventLocation}
              onChange={(e) => setEventLocation(e.target.value)}
            />
          </Field>
        </div>
      </Card>

      <div className="mt-4 space-y-4">
        {cameras.map((cam, idx) => {
          const models = cam.brand ? CAMERA_BRANDS[cam.brand] || [] : [];
          const statusDone = submitted && cam.coreDone;
          const statusBad = submitted && !cam.coreDone;
          return (
            <Card
              key={cam.id}
              className={cn(
                statusDone && "border-emerald-300",
                statusBad && "border-amber-300"
              )}
            >
              <CardHeader
                title={
                  <span className="flex items-center gap-2">
                    Camera {idx + 1}
                    {cam.brand && (
                      <span className="text-slate-400">
                        — {cam.brand} {cam.model}
                      </span>
                    )}
                  </span>
                }
                action={
                  <span className="flex items-center gap-2">
                    {statusDone && (
                      <span className="flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-700">
                        <CheckCircle2 size={13} /> Done
                      </span>
                    )}
                    {statusBad && (
                      <span className="flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-700">
                        <AlertTriangle size={13} /> Needs attention
                      </span>
                    )}
                    {cameras.length > 1 && !submitted && (
                      <button
                        onClick={() => removeCam(cam.id)}
                        className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                        aria-label="Remove camera"
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                  </span>
                }
              />
              <div className="space-y-4 px-4 py-4">
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field label="Brand">
                    <select
                      className={inputCls}
                      value={cam.brand}
                      disabled={submitted}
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
                  <Field label="Model" hint={idx === 0 ? "Free text — e.g. A7iv, R6 mark ii" : undefined}>
                    <input
                      className={inputCls}
                      placeholder={cam.brand ? "Type model…" : "Pick a brand first"}
                      value={cam.model}
                      disabled={!cam.brand || submitted}
                      list={`models-${cam.id}`}
                      onChange={(e) => updateCam(cam.id, { model: e.target.value })}
                    />
                    <datalist id={`models-${cam.id}`}>
                      {models.map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                  </Field>
                  <Field label="Purpose">
                    <select
                      className={inputCls}
                      value={cam.purpose}
                      disabled={submitted}
                      onChange={(e) => updateCam(cam.id, { purpose: e.target.value as "hand" | "ls" })}
                    >
                      <option value="hand">Hand camera</option>
                      <option value="ls">LS</option>
                    </select>
                  </Field>
                </div>

                <div onClick={() => (pasteTarget.current = cam.id)}>
                  <div className="flex flex-wrap items-start gap-3">
                    {cam.previews.map((p, i) => (
                      <div key={p.url} className="relative">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={p.url}
                          alt={`Camera ${idx + 1} photo ${i + 1}`}
                          className="h-28 w-auto rounded-md border border-slate-200 object-cover"
                        />
                        {!submitted && (
                          <button
                            onClick={() =>
                              updateCam(cam.id, {
                                previews: cam.previews.filter((_, j) => j !== i),
                              })
                            }
                            className="absolute -right-2 -top-2 rounded-full bg-slate-900 p-1 text-white shadow hover:bg-slate-700"
                            aria-label="Remove image"
                          >
                            <X size={12} />
                          </button>
                        )}
                      </div>
                    ))}
                    {cam.previews.length < 3 && !submitted && (
                      <label className="flex h-28 w-28 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border-2 border-dashed border-slate-300 text-slate-400 hover:border-blue-400 hover:text-blue-500">
                        <ImagePlus size={18} />
                        <span className="text-xs">Add photo</span>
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
                  <p className="mt-2 text-xs text-slate-400">
                    {cam.purpose === "ls" ? "LS camera" : "Hand camera"} — up to 3 photos, or paste
                    (⌘V). Playback screen with the clock photo + settings screen.
                  </p>
                </div>

                {submitted && cam.error && (
                  <p className="text-sm text-red-600">Analysis error: {cam.error}</p>
                )}

                {submitted && cam.analysis && (
                  <div className="rounded-md border border-slate-200">
                    <button
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-semibold text-slate-600 hover:bg-slate-50"
                      onClick={() => updateCam(cam.id, { expanded: !cam.expanded })}
                    >
                      {cam.expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      {cam.coreDone
                        ? "Core checks passed — clock, date, AWB, JPEG"
                        : "What needs attention"}
                    </button>
                    {cam.expanded && (
                      <div className="divide-y divide-slate-100 border-t border-slate-100">
                        {cam.analysis.checks.map((chk) => (
                          <div key={chk.key} className="flex items-start gap-2 px-3 py-2">
                            <span className="mt-0.5 shrink-0">{STATUS_ICON[chk.status]}</span>
                            <div className="min-w-0 flex-1">
                              <span className="text-xs font-medium text-slate-800">{chk.label}</span>
                              <span className="block text-xs text-slate-500">{chk.detail}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </Card>
          );
        })}
      </div>

      {!submitted && (
        <Button variant="outline" size="sm" className="mt-4" onClick={() => setCameras((p) => [...p, newCam()])}>
          <Plus size={14} /> Add camera
        </Button>
      )}

      <div className="mt-6 flex items-center gap-3">
        {!submitted ? (
          <Button variant="accent" onClick={validate} disabled={!canValidate} loading={validating}>
            {validating ? "Validating…" : "Validate"}
          </Button>
        ) : (
          <Button variant="outline" onClick={reset}>
            New check-in
          </Button>
        )}
        {validating && (
          <span className="text-xs text-slate-400">
            Checking {cameras.length} camera{cameras.length > 1 ? "s" : ""} — about{" "}
            {cameras.length * 5}–{cameras.length * 10} seconds
          </span>
        )}
      </div>
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
    </div>
  );
}
