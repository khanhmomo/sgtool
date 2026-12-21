/**
 * Workspace-shaped loading fallback. Navigation to an event transitions
 * IMMEDIATELY on click — the persistent application shell plus this stable
 * skeleton render while the server streams the real page. The tab strip and
 * content blocks mirror the workspace layout so nothing jumps when it
 * arrives; no spinners, no layout shift.
 */
export default function Loading() {
  return (
    <div className="animate-pulse">
      {/* tab strip — mirrors the real tab bar position/height */}
      <div className="sticky top-[var(--sg-header-height,61px)] z-20 -mx-3 -mt-3 mb-4 border-b border-slate-200 bg-slate-50/95 px-3 backdrop-blur md:-mx-6 md:-mt-6 md:px-6">
        <div className="flex gap-1 overflow-hidden py-2">
          {Array.from({ length: 7 }, (_, i) => (
            <div key={i} className="h-7 w-20 shrink-0 rounded-md bg-slate-200" />
          ))}
        </div>
      </div>
      <div className="space-y-3">
        <div className="h-6 w-56 rounded-md bg-slate-200" />
        <div className="h-40 rounded-lg border border-slate-200 bg-white" />
        <div className="h-24 rounded-lg border border-slate-200 bg-white" />
      </div>
    </div>
  );
}
