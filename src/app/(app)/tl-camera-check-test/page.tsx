import { ClipboardCheck, CheckCircle2, AlertTriangle, Camera } from "lucide-react";
import { notFound } from "next/navigation";
import { connectDB } from "@/lib/db";
import { cameraCheckTestEnabled } from "@/lib/dev-tools";
import { CameraCheckSubmission } from "@/lib/models";
import { Card, Empty } from "@/components/ui";
import type { CameraCheckAnalysis, CheckStatus } from "@/lib/camera-check-ai";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

interface SubCam {
  brand: string;
  model: string;
  purpose: "hand" | "ls";
  photos: { url: string; filename: string }[];
  analysis: CameraCheckAnalysis | null;
  coreDone: boolean;
  error?: string;
}

interface Sub {
  _id: string;
  acronym: string;
  createdAt: string;
  allDone: boolean;
  cameras: SubCam[];
}

const STATUS_STYLE: Record<CheckStatus, string> = {
  pass: "text-emerald-700",
  warn: "text-amber-700",
  fail: "text-red-700",
  unknown: "text-slate-500",
};

const STATUS_DOT: Record<CheckStatus, string> = {
  pass: "bg-emerald-500",
  warn: "bg-amber-500",
  fail: "bg-red-500",
  unknown: "bg-slate-300",
};

export default async function TlCameraCheckTestPage() {
  if (!cameraCheckTestEnabled()) notFound();
  await connectDB();
  const subs = (
    await CameraCheckSubmission.find({ source: "test" }).sort({ createdAt: -1 }).limit(50).lean()
  ).map((d) => JSON.parse(JSON.stringify(d)) as Sub);

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="mb-1 flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-900">
        <ClipboardCheck size={22} className="text-blue-600" /> Camera Check — TL review
      </h1>
      <p className="mb-6 text-sm text-slate-500">
        Check-in log with photos and full system extraction for manual verification ({subs.length}{" "}
        shown)
      </p>

      {subs.length === 0 ? (
        <Empty
          icon={<ClipboardCheck size={28} />}
          title="No check-ins yet"
          hint="Photographer submissions from the camera check page will appear here."
        />
      ) : (
        <div className="space-y-3">
          {subs.map((sub) => (
            <Card key={sub._id}>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-slate-50">
                  <span
                    className={cn(
                      "flex h-9 w-9 shrink-0 items-center justify-center rounded-md border text-sm font-bold",
                      sub.allDone
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                        : "border-amber-200 bg-amber-50 text-amber-700"
                    )}
                  >
                    {sub.acronym}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-slate-900">
                      {sub.cameras.length} camera{sub.cameras.length > 1 ? "s" : ""}
                      <span className="ml-2 text-xs font-normal text-slate-400">
                        {new Date(sub.createdAt).toLocaleString()}
                      </span>
                    </p>
                    <p className="truncate text-xs text-slate-500">
                      {sub.cameras
                        .map((c) => `${c.brand} ${c.model} (${c.purpose === "ls" ? "LS" : "hand"})`)
                        .join(" · ")}
                      {sub.cameras.some((c) =>
                        c.analysis?.checks.some((chk) => chk.key === "date" && chk.status === "warn")
                      ) && (
                        <span className="ml-2 font-medium text-amber-600">
                          ⚠ date format needs re-verification
                        </span>
                      )}
                    </p>
                  </div>
                  {sub.allDone ? (
                    <span className="flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-700">
                      <CheckCircle2 size={13} /> All done
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-700">
                      <AlertTriangle size={13} /> Review
                    </span>
                  )}
                </summary>

                <div className="space-y-4 border-t border-slate-100 px-4 py-4">
                  {sub.cameras.map((cam, i) => (
                    <div key={i} className="rounded-md border border-slate-200">
                      <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-2">
                        <p className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                          <Camera size={13} className="text-slate-400" />
                          {cam.brand} {cam.model}
                          <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                            {cam.purpose === "ls" ? "LS" : "Hand camera"}
                          </span>
                        </p>
                        {cam.coreDone ? (
                          <span className="text-xs font-semibold text-emerald-600">Done</span>
                        ) : (
                          <span className="text-xs font-semibold text-amber-600">Needs review</span>
                        )}
                      </div>

                      {cam.analysis?.checks.some((c) => c.key === "date" && c.status === "warn") && (
                        <div className="mx-3 mt-3 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2">
                          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-600" />
                          <p className="text-xs font-medium text-amber-800">
                            Date format ambiguous (MM/DD vs DD/MM) — re-verify the camera date
                            manually against the photos before approving
                          </p>
                        </div>
                      )}

                      <div className="grid gap-4 px-3 py-3 lg:grid-cols-2">
                        {/* Photos */}
                        <div>
                          <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                            Photos
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {cam.photos.map((ph, j) => (
                              <a key={j} href={ph.url} target="_blank" rel="noreferrer">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={ph.url}
                                  alt={ph.filename}
                                  className="h-28 w-auto rounded-md border border-slate-200 object-cover hover:border-blue-400"
                                />
                              </a>
                            ))}
                          </div>
                          {cam.error && (
                            <p className="mt-2 text-xs text-red-600">Analysis error: {cam.error}</p>
                          )}
                        </div>

                        {/* Validation checks */}
                        <div>
                          <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                            Validation
                          </p>
                          {cam.analysis ? (
                            <ul className="space-y-1.5">
                              {cam.analysis.checks.map((chk) => (
                                <li key={chk.key} className="flex items-start gap-2">
                                  <span
                                    className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", STATUS_DOT[chk.status])}
                                  />
                                  <div className="min-w-0">
                                    <span className={cn("text-xs font-medium", STATUS_STYLE[chk.status])}>
                                      {chk.label}
                                    </span>
                                    <span className="block text-xs text-slate-500">{chk.detail}</span>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-xs text-slate-400">No analysis available</p>
                          )}
                        </div>
                      </div>

                      {/* Raw extraction */}
                      {cam.analysis && (
                        <details className="border-t border-slate-100">
                          <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-slate-500 hover:bg-slate-50">
                            Raw system extraction
                          </summary>
                          <pre className="max-h-80 overflow-auto bg-slate-900 p-3 text-xs text-slate-100">
                            {JSON.stringify(cam.analysis.extraction, null, 2)}
                          </pre>
                        </details>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
