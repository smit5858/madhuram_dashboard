import { Eye, XCircle } from "lucide-react";
import type { ProductApiBase, ProductImageRef } from "@/services/product.service";
import { useProductImages } from "@/hook/useProductImage";
import ProductCatalogView, { type CatalogViewProduct } from "@/pages/products/components/ProductCatalogView";

interface ProductPreviewModalProps {
  product: CatalogViewProduct;
  /** Saved product's photos (edit mode); omitted for a product that hasn't been created yet. */
  productId?: number;
  images?: ProductImageRef[];
  apiBase?: ProductApiBase;
  onClose: () => void;
}

/** "Preview" from the product form — the customer-facing view of the form's current (unsaved) values. */
const ProductPreviewModal = ({ product, productId, images, apiBase = "/products", onClose }: ProductPreviewModalProps) => {
  const { urls, isLoading } = useProductImages(productId ?? 0, productId ? images : [], apiBase);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/50 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[94vh] w-full max-w-4xl flex-col rounded-t-2xl bg-[#f4f6fb] shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Eye className="h-4 w-4 text-[#3d6fe0]" /> Customer preview
          </h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-200 hover:text-slate-700">
            <XCircle className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-3 sm:p-4">
          <ProductCatalogView product={product} imageUrls={urls} imagesLoading={isLoading} />
          <p className="mt-3 text-center text-[11px] text-slate-500">
            This is how customers see the product page and shared details. Unsaved changes are included — remember to save.
          </p>
        </div>
      </div>
    </div>
  );
};

export default ProductPreviewModal;
