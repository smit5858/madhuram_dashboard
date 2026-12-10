import { useState } from "react";
import { Check, ImageOff, Loader2 } from "lucide-react";
import LOGO from "@/assets/logo.png";
import RichTextContent from "@/shared/components/richText/RichTextContent";
import { SHARE_COMPANY_NAME, SHARE_TAGLINE, formatSharePrice } from "@/pages/products/utils/productShare";

export interface CatalogViewProduct {
  name: string;
  sellingPrice: number | null;
  descriptionHtml?: string | null;
  description?: string | null;
}

interface ProductCatalogViewProps {
  product: CatalogViewProduct;
  /** Ready-to-use photo URLs, cover first. */
  imageUrls: string[];
  imagesLoading?: boolean;
  /** "page": two columns on wide screens (public product page). "card": single column (preview modal). */
  layout?: "page" | "card";
}

/** Customer-facing product view — the public product page and the form's Preview show exactly this.
 *  Only customer-safe fields go in (see CatalogViewProduct). Always light, independent of the app theme. */
const ProductCatalogView = ({ product, imageUrls, imagesLoading = false, layout = "card" }: ProductCatalogViewProps) => {
  const [selected, setSelected] = useState(0);
  const activeIndex = Math.min(selected, Math.max(0, imageUrls.length - 1));
  const mainUrl = imageUrls[activeIndex];
  const isPage = layout === "page";
  const hasDescription = !!(product.descriptionHtml || product.description?.trim());

  return (
    <article className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-md">
      <header className="flex items-center justify-between gap-3 bg-linear-to-r from-[#0b1f4d] to-[#1652d9] px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-white p-1 shadow-sm">
            <img src={LOGO} alt="" className="h-9 w-9 rounded-lg object-contain" />
          </div>
          <div>
            <p className="text-base font-bold leading-tight text-white">{SHARE_COMPANY_NAME}</p>
            <p className="text-[11px] text-blue-200">{SHARE_TAGLINE}</p>
          </div>
        </div>
        <span className="hidden text-[9px] font-bold tracking-[0.15em] text-blue-200 sm:inline">PRODUCT CATALOGUE</span>
      </header>

      <div className={`grid gap-6 p-5 ${isPage ? "md:grid-cols-2 md:p-8" : ""}`}>
        {/* Gallery */}
        <div>
          <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden rounded-2xl bg-slate-50 ring-1 ring-slate-200">
            {mainUrl ? (
              <img src={mainUrl} alt={product.name} className="h-full w-full object-contain" />
            ) : imagesLoading ? (
              <Loader2 className="h-6 w-6 animate-spin text-slate-300" />
            ) : (
              <div className="flex flex-col items-center gap-2 text-slate-300">
                <ImageOff className="h-8 w-8" />
                <span className="text-[11px] font-medium">No photo</span>
              </div>
            )}
          </div>
          {imageUrls.length > 1 && (
            <div className="mt-3 grid grid-cols-4 gap-2">
              {imageUrls.map((url, i) => (
                <button
                  key={url}
                  type="button"
                  onClick={() => setSelected(i)}
                  aria-label={`Photo ${i + 1}`}
                  className={`aspect-square overflow-hidden rounded-lg border bg-white transition ${
                    i === activeIndex ? "border-[#1652d9] ring-2 ring-[#1652d9]/30" : "border-slate-200 hover:border-slate-300"
                  }`}
                >
                  <img src={url} alt="" className="h-full w-full object-contain p-0.5" />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Details */}
        <div className="min-w-0">
          <h1 className={`font-bold leading-snug text-slate-900 wrap-break-word ${isPage ? "text-2xl md:text-3xl" : "text-xl"}`}>
            {product.name || "Untitled product"}
          </h1>
          <div className="mt-2 h-1 w-10 rounded-full bg-[#1652d9]" />

          {product.sellingPrice !== null && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-linear-to-r from-[#0b1f4d] to-[#1652d9] px-5 py-3.5 text-white shadow-md">
              <div>
                <p className="text-[9px] font-bold tracking-[0.15em] text-blue-200">OUR PRICE</p>
                <p className="text-2xl font-bold tabular-nums">{formatSharePrice(product.sellingPrice)}</p>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[10px] font-bold text-[#1652d9]">
                <Check className="h-3 w-3" strokeWidth={3} /> GENUINE PRODUCT
              </span>
            </div>
          )}

          {hasDescription && (
            <section className="mt-5">
              <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <span className="h-3.5 w-1 rounded-full bg-[#1652d9]" /> About this product
              </h2>
              <RichTextContent html={product.descriptionHtml} text={product.description} className="mt-2" />
            </section>
          )}
        </div>
      </div>

      <footer className="bg-linear-to-r from-[#0b1f4d] to-[#1652d9] px-5 py-4 text-center">
        <p className="text-xs font-bold text-white">Contact us for more details or to place your order.</p>
        <p className="mt-1 text-[11px] text-blue-200">Thank you for choosing {SHARE_COMPANY_NAME}!</p>
      </footer>
    </article>
  );
};

export default ProductCatalogView;
