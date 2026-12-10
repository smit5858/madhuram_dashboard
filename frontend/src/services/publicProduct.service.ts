import httpService, { toAbsoluteApiUrl } from "./http-service";

/** Customer-safe product data served by the public (no login) endpoint — see backend
 *  product.controller.js#getPublicProduct. Nothing internal (stock, purchase price, dealer) exists here. */
export interface PublicProduct {
  shareKey: string;
  name: string;
  /** Sanitized rich description, or null for older products (then `description` is plain text). */
  descriptionHtml: string | null;
  description: string | null;
  sellingPrice: number | null;
  images: { id: number }[];
  updatedAt: string;
}

const getPublicProduct = (shareKey: string) =>
  httpService.get<{ success: boolean; data: PublicProduct }>(`/public/products/${encodeURIComponent(shareKey)}`);

/** Plain <img src> URL of a published product's gallery photo (no auth needed). */
export const publicProductImageUrl = (shareKey: string, imageId: number) =>
  toAbsoluteApiUrl(`/public/products/${encodeURIComponent(shareKey)}/images/${imageId}`);

export default { getPublicProduct };
