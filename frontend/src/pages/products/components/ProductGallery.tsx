import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ImageOff, Loader2, X, ZoomIn } from "lucide-react";

interface ProductGalleryProps {
  /** Ready-to-use photo URLs, cover first. */
  imageUrls: string[];
  alt: string;
  isLoading?: boolean;
}

/** Customer-facing photo gallery: large photo (fitted, never cropped), arrows, thumbnails and a
 *  full-screen viewer (arrow keys / Esc). Used by the public product page and the form preview. */
const ProductGallery = ({ imageUrls, alt, isLoading = false }: ProductGalleryProps) => {
  const [selected, setSelected] = useState(0);
  const [isViewerOpen, setIsViewerOpen] = useState(false);
  const count = imageUrls.length;
  const active = Math.min(selected, Math.max(0, count - 1));
  const mainUrl = imageUrls[active];

  const go = useCallback((delta: number) => setSelected((i) => (Math.min(i, count - 1) + delta + count) % count), [count]);

  useEffect(() => {
    if (!isViewerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsViewerOpen(false);
      else if (e.key === "ArrowLeft" && count > 1) go(-1);
      else if (e.key === "ArrowRight" && count > 1) go(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isViewerOpen, count, go]);

  const arrowClass =
    "absolute top-1/2 -translate-y-1/2 flex h-9 w-9 items-center justify-center rounded-full bg-white/90 text-slate-700 shadow-md ring-1 ring-slate-200 transition hover:bg-white hover:text-slate-900";

  return (
    <div>
      <div className="group relative flex aspect-square items-center justify-center overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/80">
        {mainUrl ? (
          <button type="button" onClick={() => setIsViewerOpen(true)} className="h-full w-full cursor-zoom-in" aria-label="View photo full screen">
            <img src={mainUrl} alt={alt} className="h-full w-full object-contain p-4 transition duration-300 group-hover:scale-[1.03]" />
          </button>
        ) : isLoading ? (
          <Loader2 className="h-7 w-7 animate-spin text-slate-300" />
        ) : (
          <div className="flex flex-col items-center gap-2 text-slate-300">
            <ImageOff className="h-10 w-10" />
            <span className="text-xs font-medium">No photo available</span>
          </div>
        )}

        {mainUrl && (
          <span className="pointer-events-none absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full bg-white/90 text-slate-500 opacity-0 shadow ring-1 ring-slate-200 transition group-hover:opacity-100">
            <ZoomIn className="h-4 w-4" />
          </span>
        )}
        {count > 1 && (
          <>
            <button type="button" onClick={() => go(-1)} aria-label="Previous photo" className={`${arrowClass} left-3`}>
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button type="button" onClick={() => go(1)} aria-label="Next photo" className={`${arrowClass} right-3`}>
              <ChevronRight className="h-5 w-5" />
            </button>
            <span className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-slate-900/70 px-2.5 py-0.5 text-[11px] font-semibold text-white">
              {active + 1} / {count}
            </span>
          </>
        )}
      </div>

      {count > 1 && (
        <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
          {imageUrls.map((url, i) => (
            <button
              key={url}
              type="button"
              onClick={() => setSelected(i)}
              aria-label={`Photo ${i + 1}`}
              className={`h-16 w-16 shrink-0 overflow-hidden rounded-xl bg-white transition sm:h-20 sm:w-20 ${
                i === active ? "ring-2 ring-[#1652d9]" : "opacity-70 ring-1 ring-slate-200 hover:opacity-100"
              }`}
            >
              <img src={url} alt="" className="h-full w-full object-contain p-1" />
            </button>
          ))}
        </div>
      )}

      {isViewerOpen && mainUrl && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/90 p-4" onClick={() => setIsViewerOpen(false)}>
          <img src={mainUrl} alt={alt} className="max-h-full max-w-full object-contain" onClick={(e) => e.stopPropagation()} />
          <button
            type="button"
            onClick={() => setIsViewerOpen(false)}
            aria-label="Close"
            className="absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20"
          >
            <X className="h-5 w-5" />
          </button>
          {count > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); go(-1); }}
                aria-label="Previous photo"
                className="absolute left-4 flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20"
              >
                <ChevronLeft className="h-6 w-6" />
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); go(1); }}
                aria-label="Next photo"
                className="absolute right-4 flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20"
              >
                <ChevronRight className="h-6 w-6" />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default ProductGallery;
