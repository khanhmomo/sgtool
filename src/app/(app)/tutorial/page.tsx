import TutorialGuide from "@/components/tutorial/guide/TutorialGuide";

export const metadata = { title: "Tutorial — Sportograf TL Tool" };

export default function TutorialPage() {
  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8">
      <header className="mb-6 border-b border-slate-200 pb-4">
        <h1 className="text-xl font-bold text-slate-900">Tutorial</h1>
        <p className="mt-1 text-sm text-slate-500">
          A practical reference for current SGTool Team Leader workflows — jump directly to the section you need.
        </p>
      </header>
      <TutorialGuide />
    </div>
  );
}
