import type { AxiosProgressEvent } from "axios";
import httpService from "./http-service";
import type { ProductData, ProductListResponse, SoftwarePdfRef } from "./product.service";

/** Software products use the product model (productType SOFTWARE) under the "/software" permission. */
export interface SoftwareFilters {
  search?: string;
  status?: "active" | "inactive" | "";
  /** Leaves out products quick-added from the Sells form (e.g. "Other"). */
  masterOnly?: boolean;
  page?: number;
  limit?: number;
}

export interface SoftwarePayload {
  name: string;
  description?: string;
  /** Rich description (editor HTML) — sanitized server-side, which also derives `description`. "" clears it. */
  descriptionHtml?: string;
  purchasePrice?: number | null;
  sellingPrice?: number | null;
}

export interface UpdateSoftwarePayload extends Partial<SoftwarePayload> {
  isActive?: boolean;
}

const getSoftware = (filters: SoftwareFilters = {}, config?: { signal?: AbortSignal }) =>
  httpService.get<ProductListResponse>("/software", { params: filters, signal: config?.signal });

const createSoftware = (data: SoftwarePayload) =>
  httpService.post<{ success: boolean; message: string; data: ProductData }>("/software", data);

const updateSoftware = (id: number, data: UpdateSoftwarePayload) =>
  httpService.put<{ success: boolean; message: string; data: ProductData }>(`/software/${id}`, data);

const deleteSoftware = (id: number) =>
  httpService.delete<{ success: boolean; message: string }>(`/software/${id}`);

/** Sets the item's single PDF (replaces any previous one). */
const uploadPdf = (id: number, file: File, onProgress?: (percent: number) => void) => {
  const form = new FormData();
  form.append("file", file, file.name);
  return httpService.post<{ success: boolean; message: string; data: { pdf: SoftwarePdfRef } }>(`/software/${id}/pdf`, form, {
    onUploadProgress: (e: AxiosProgressEvent) => {
      if (onProgress && e.total) onProgress(Math.round((e.loaded / e.total) * 100));
    },
  });
};

const deletePdf = (id: number) => httpService.delete<{ success: boolean; message: string }>(`/software/${id}/pdf`);

export default {
  getSoftware,
  createSoftware,
  updateSoftware,
  deleteSoftware,
  uploadPdf,
  deletePdf,
};
