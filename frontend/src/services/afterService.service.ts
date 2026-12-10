import type { AxiosProgressEvent } from "axios";
import httpService, { toAbsoluteApiUrl } from "./http-service";
import type { AfterServiceFileCategory } from "@/shared/constants/afterServiceFiles";

export interface AfterServiceFileData {
  id: number;
  originalName: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  category: AfterServiceFileCategory;
  previewable: boolean;
  createdAt: string;
}

export interface AfterServiceData {
  id: number;
  title: string;
  description: string | null;
  createdBy: number | null;
  creator: { id: number; name: string } | null;
  fileCount: number;
  files: AfterServiceFileData[];
  createdAt: string;
  updatedAt: string;
}

export interface AfterServiceFilters {
  page?: number;
  limit?: number;
  search?: string;
}

export interface AfterServiceListResponse {
  success: boolean;
  data: AfterServiceData[];
  meta: { page: number; limit: number; total: number; totalPages: number };
}

export interface AfterServicePayload {
  title: string;
  description?: string;
}

type DetailResponse = { success: boolean; message?: string; data: AfterServiceData };
type MessageResponse = { success: boolean; message: string };

const getAfterServices = (filters: AfterServiceFilters = {}, config?: { signal?: AbortSignal }) =>
  httpService.get<AfterServiceListResponse>("/after-services", { params: filters, signal: config?.signal });

const getAfterServiceById = (id: number) => httpService.get<DetailResponse>(`/after-services/${id}`);

const createAfterService = (data: AfterServicePayload) => {
  const form = new FormData();
  form.append("title", data.title);
  if (data.description) form.append("description", data.description);
  return httpService.post<DetailResponse>("/after-services", form);
};

const updateAfterService = (id: number, data: AfterServicePayload) => httpService.patch<DetailResponse>(`/after-services/${id}`, data);

const deleteAfterService = (id: number) => httpService.delete<MessageResponse>(`/after-services/${id}`);

/** One file per request so the form can show per-file progress. */
const uploadFile = (id: number, file: File, onProgress?: (percent: number) => void) => {
  const form = new FormData();
  form.append("files", file, file.name);
  return httpService.post<DetailResponse>(`/after-services/${id}/files`, form, {
    onUploadProgress: (e: AxiosProgressEvent) => {
      if (onProgress && e.total) onProgress(Math.round((e.loaded / e.total) * 100));
    },
  });
};

const deleteFile = (id: number, fileId: number) => httpService.delete<MessageResponse>(`/after-services/${id}/files/${fileId}`);

export interface AfterServiceShareLink {
  fileId: number;
  url: string;
}

/** Public, expiring download links (one per file) to put in the WhatsApp message — any type, any size.
 *  The backend returns paths; they're made absolute with the dashboard's own API address (which already
 *  includes any /api prefix of the live server) unless the backend has PUBLIC_API_URL configured. */
const getShareLinks = async (id: number): Promise<AfterServiceShareLink[]> => {
  const res = await httpService.get<{ success: boolean; data: { fileId: number; path: string; url: string | null }[] }>(`/after-services/${id}/share-links`);
  return res.data.data.map((l) => ({ fileId: l.fileId, url: l.url ?? toAbsoluteApiUrl(l.path) }));
};

const downloadFile = (id: number, fileId: number) =>
  httpService.get<Blob>(`/after-services/${id}/files/${fileId}/download`, { responseType: "blob" });

export default {
  getAfterServices,
  getAfterServiceById,
  createAfterService,
  updateAfterService,
  deleteAfterService,
  uploadFile,
  deleteFile,
  downloadFile,
  getShareLinks,
};
