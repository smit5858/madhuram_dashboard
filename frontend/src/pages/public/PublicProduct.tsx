import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Link2, Loader2, PackageX, Share2 } from "lucide-react";
import publicProductService, { publicProductImageUrl } from "@/services/publicProduct.service";
import ProductCatalogView from "@/pages/products/components/ProductCatalogView";
import { SHARE_COMPANY_NAME } from "@/pages/products/utils/productShare";
import { useDocumentTitle } from "@/hook/useDocumentTitle";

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

  return (
    <div className="min-h-screen overflow-y-auto bg-slate-100">
      <main className="mx-auto w-full max-w-5xl px-3 py-4 sm:px-6 sm:py-8">
        {isLoading ? (
          <div className="flex h-[60vh] items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-[#1652d9]" />
          </div>
        ) : isError || !product ? (
          <div className="mx-auto mt-16 max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
            <PackageX className="mx-auto h-10 w-10 text-slate-300" />
            <h1 className="mt-3 text-lg font-bold text-slate-900">Product not available</h1>
            <p className="mt-1 text-sm text-slate-500">
              This product link is no longer active. Please contact {SHARE_COMPANY_NAME} for current details.
            </p>
          </div>
        ) : (
          <>
            <ProductCatalogView
              layout="page"
              product={product}
              imageUrls={product.images.map((img) => publicProductImageUrl(product.shareKey, img.id))}
            />
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={shareLink}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1652d9] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-[#0f45bf]"
              >
                <Share2 className="h-4 w-4" /> Share
              </button>
              <button
                type="button"
                onClick={copyLink}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Link2 className="h-4 w-4" /> Copy link
              </button>
            </div>
          </>
        )}
        <p className="mt-6 text-center text-[11px] text-slate-400">© {new Date().getFullYear()} {SHARE_COMPANY_NAME}</p>
      </main>
    </div>
  );
};

export default PublicProduct;
