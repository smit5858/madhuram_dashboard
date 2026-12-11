import type { ReactNode } from "react";
import { MessageCircle, ShieldCheck, Tag } from "lucide-react";
import RichTextContent from "@/shared/components/richText/RichTextContent";
import ProductGallery from "@/pages/products/components/ProductGallery";
import { SHARE_COMPANY_NAME, formatSharePrice } from "@/pages/products/utils/productShare";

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
  /** Buttons shown under the price (e.g. Share / Copy link on the public page). */
  actions?: ReactNode;
}

/**
 * Customer-facing product view — the public product page and the form's Preview render exactly this.
 * Only customer-safe fields go in (see CatalogViewProduct). Always light, independent of the app theme.
 * Lays out by its own width (container queries), so it is two columns on a wide page and stacks
 * inside the narrower preview modal or on a phone.
 */
const ProductCatalogView = ({ product, imageUrls, imagesLoading = false, actions }: ProductCatalogViewProps) => {
  const hasDescription = !!(product.descriptionHtml || product.description?.trim());
  const name = product.name || "Untitled product";

  return (
    <div className="@container">
      <div className="grid gap-6 @3xl:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] @3xl:gap-10">
        <div className="rounded-3xl bg-white p-3 shadow-sm ring-1 ring-slate-200/70 @3xl:sticky @3xl:top-24 @3xl:self-start">
          <ProductGallery imageUrls={imageUrls} alt={name} isLoading={imagesLoading} />
        </div>

        <div className="flex min-w-0 flex-col">
          <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-[11px] font-bold uppercase tracking-wide text-emerald-700 ring-1 ring-emerald-200">
            <ShieldCheck className="h-3.5 w-3.5" /> Genuine product
          </span>

          <h1 className="mt-4 text-2xl font-extrabold leading-tight tracking-tight text-slate-900 wrap-break-word @xl:text-3xl @3xl:text-4xl">
            {name}
          </h1>
          <p className="mt-2 text-sm font-medium text-slate-500">by {SHARE_COMPANY_NAME}</p>

          <div className="mt-6 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
            {product.sellingPrice !== null ? (
              <>
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Price</p>
                <p className="mt-1 text-3xl font-extrabold tabular-nums text-slate-900 @xl:text-4xl">{formatSharePrice(product.sellingPrice)}</p>
              </>
            ) : (
              <>
                <p className="flex items-center gap-1.5 text-lg font-bold text-slate-900">
                  <Tag className="h-4 w-4 text-[#1652d9]" /> Price on request
                </p>
                <p className="mt-1 text-sm text-slate-500">Contact us for the latest price and availability.</p>
              </>
            )}
            {actions}
          </div>

          <ul className="mt-5 grid gap-3 @xl:grid-cols-2">
            <li className="flex items-start gap-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200/70">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#1652d9]">
                <ShieldCheck className="h-4.5 w-4.5" />
              </span>
              <span>
                <span className="block text-sm font-semibold text-slate-900">100% genuine</span>
                <span className="block text-xs text-slate-500">Original product</span>
              </span>
            </li>
            <li className="flex items-start gap-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200/70">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#1652d9]">
                <MessageCircle className="h-4.5 w-4.5" />
              </span>
              <span>
                <span className="block text-sm font-semibold text-slate-900">Need help?</span>
                <span className="block text-xs text-slate-500">Contact us for details &amp; orders</span>
              </span>
            </li>
          </ul>
        </div>
      </div>

      {hasDescription && (
        <div className="mt-8 rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70 @xl:p-8">
          <h2 className="text-lg font-bold text-slate-900">Product details</h2>
          <div className="mt-1 h-1 w-10 rounded-full bg-[#1652d9]" />
          <RichTextContent html={product.descriptionHtml} text={product.description} className="mt-5 text-[15px]" />
        </div>
      )}

      <div className="mt-8 overflow-hidden rounded-3xl bg-linear-to-r from-[#0b1f4d] to-[#1652d9] px-6 py-7 text-center text-white shadow-md">
        <p className="text-base font-bold @xl:text-lg">Interested in this product?</p>
        <p className="mt-1 text-sm text-blue-100">Contact {SHARE_COMPANY_NAME} for price, availability and orders.</p>
      </div>
    </div>
  );
};

export default ProductCatalogView;
