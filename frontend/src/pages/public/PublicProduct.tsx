import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Link2, PackageX, Share2 } from "lucide-react";
import LOGO from "@/assets/logo.png";
import publicProductService, { publicProductImageUrl } from "@/services/publicProduct.service";
import ProductCatalogView from "@/pages/products/components/ProductCatalogView";
import { SHARE_COMPANY_NAME, SHARE_TAGLINE } from "@/pages/products/utils/productShare";
import { useDocumentTitle } from "@/hook/useDocumentTitle";

const Skeleton = () => (
  <div className="grid animate-pulse gap-6 lg:grid-cols-2 lg:gap-10">
    <div className="aspect-square rounded-3xl bg-slate-200/70" />
    <div className="space-y-4">
      <div className="h-6 w-32 rounded-full bg-slate-200/70" />
      <div className="h-10 w-3/4 rounded-xl bg-slate-200/70" />
      <div className="h-32 rounded-2xl bg-slate-200/70" />
      <div className="h-20 rounded-2xl bg-slate-200/70" />
    </div>
  </div>
);

/**
 * Public product page (/p/:shareKey) — opened by customers from a shared link, no login. Shows only
 * what the public API returns (name, photos, price, formatted description) for published products.
 */
const PublicProduct = () => {
  const { shareKey = "" } = useParams();

  const { data: product, isLoading, isError } = useQuery({
    queryKey: ["public-product", shareKey],
    queryFn: async () => (await publicProductService.getPublicProduct(shareKey)).data.data,
    enabled: !!shareKey,
    retry: false,
  });

  useDocumentTitle(product ? product.name : "Product");

  const shareUrl = window.location.href;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast.success("Link copied");
    } catch {
      toast.error("Could not copy the link");
    }
  };

  const shareLink = async () => {
    if (!navigator.share) return copyLink();
    try {
      await navigator.share({ title: `${product?.name ?? "Product"} — ${SHARE_COMPANY_NAME}`, url: shareUrl });
    } catch (err) {
      if ((err as { name?: string })?.name !== "AbortError") void copyLink();
    }
  };

  const primaryBtn =
    "inline-flex items-center justify-center gap-2 rounded-xl bg-[#1652d9] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#0f45bf]";
  const secondaryBtn =
    "inline-flex items-center justify-center gap-2 rounded-xl bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50";

  return (
    <div className="flex min-h-screen flex-col bg-[#f4f6fb] text-slate-900">
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <img src={LOGO} alt="" className="h-9 w-9 shrink-0 rounded-xl object-contain ring-1 ring-slate-200" />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold leading-tight text-slate-900">{SHARE_COMPANY_NAME}</p>
              <p className="truncate text-[11px] text-slate-500">{SHARE_TAGLINE}</p>
            </div>
          </div>
          {product && (
            <button type="button" onClick={shareLink} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold text-[#1652d9] hover:bg-blue-50">
              <Share2 className="h-4 w-4" /> <span className="hidden sm:inline">Share</span>
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-28 pt-6 sm:px-6 sm:pt-10 lg:pb-12">
        {isLoading ? (
          <Skeleton />
        ) : isError || !product ? (
          <div className="mx-auto mt-10 max-w-md rounded-3xl bg-white p-10 text-center shadow-sm ring-1 ring-slate-200/70">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100">
              <PackageX className="h-7 w-7 text-slate-400" />
            </span>
            <h1 className="mt-4 text-lg font-bold text-slate-900">Product not available</h1>
            <p className="mt-1 text-sm text-slate-500">
              This product link is no longer active. Please contact {SHARE_COMPANY_NAME} for current details.
            </p>
          </div>
        ) : (
          <ProductCatalogView
            product={product}
            imageUrls={product.images.map((img) => publicProductImageUrl(product.shareKey, img.id))}
            actions={
              <div className="mt-5 hidden w-full gap-2 sm:flex">
                <button type="button" onClick={shareLink} className={`${primaryBtn} flex-1`}>
                  <Share2 className="h-4 w-4" /> Share product
                </button>
                <button type="button" onClick={copyLink} className={`${secondaryBtn} flex-1`}>
                  <Link2 className="h-4 w-4" /> Copy link
                </button>
              </div>
            }
          />
        )}
      </main>

      {/* Phones: actions stay within thumb reach. */}
      {product && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 p-3 backdrop-blur sm:hidden">
          <div className="flex gap-2">
            <button type="button" onClick={shareLink} className={`${primaryBtn} flex-1`}>
              <Share2 className="h-4 w-4" /> Share
            </button>
            <button type="button" onClick={copyLink} className={`${secondaryBtn} flex-1`}>
              <Link2 className="h-4 w-4" /> Copy link
            </button>
          </div>
        </div>
      )}

      <footer className="border-t border-slate-200/80 bg-white py-5 pb-24 text-center text-xs text-slate-400 sm:pb-5">
        © {new Date().getFullYear()} {SHARE_COMPANY_NAME} · {SHARE_TAGLINE}
      </footer>
    </div>
  );
};

export default PublicProduct;
