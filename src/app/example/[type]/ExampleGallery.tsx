"use client";

import { useState } from "react";
import { Lightbox } from "@/components/FileViewers";
import { bestofThumb } from "@/lib/bestof";
import type { FileDTO } from "@/types";

/** Photo grid + the same lightbox viewer used on the photographer site. */
export default function ExampleGallery({ images, label }: { images: string[]; label: string }) {
  const [index, setIndex] = useState<number | null>(null);

  const files: FileDTO[] = images.map((src, i) => ({
    id: `ex-${i}`,
    url: src,
    filename: `${label} ${i + 1}`,
    mime: "image/jpeg",
    size: 0,
    category: "other",
    description: "",
    hidden: false,
    uploadedBy: "",
    createdAt: "",
  }));

  return (
    <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {images.map((img, i) => (
          <button
            key={i}
            type="button"
            onClick={() => setIndex(i)}
            className="group block overflow-hidden rounded-lg bg-slate-900"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={bestofThumb(img)}
              alt={`${label} example photo ${i + 1}`}
              loading="lazy"
              className="aspect-[3/2] w-full object-cover transition duration-300 group-hover:scale-105 group-hover:opacity-90"
            />
          </button>
        ))}
      </div>
      {index !== null && (
        <Lightbox files={files} index={index} onClose={() => setIndex(null)} onNavigate={setIndex} />
      )}
    </>
  );
}
