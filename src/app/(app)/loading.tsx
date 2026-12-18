/**
 * Route-level loading fallback — the key to perceived navigation speed.
 * With this present, Next.js partially prefetches dynamic routes and the
 * client transitions IMMEDIATELY on click: the shell + this stable
 * placeholder render while the server streams the real page. Dimensions
 * mirror typical content so nothing jumps when it arrives.
 */
export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-6xl animate-pulse px-2 py-4">
      <div className="mb-5 h-7 w-48 rounded-md bg-slate-200" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="h-28 rounded-lg border border-slate-200 bg-white" />
        ))}
      </div>
    </div>
  );
}
