import httpService from "./http-service";
import type { CustomerType } from "@/shared/constants/customerType";

export interface CustomerData {
  id?: number;
  name: string;
  phone: string;
  email?: string | null;
  address?: string | null;
  city?: string | null;
  pincode?: string | null;
  notes?: string | null;
  customerType?: CustomerType | null;
  customerCategory?: string | null;
  isActive?: boolean;
  createdBy?: number;
  creator?: {
    id: number;
    name: string;
    email: string;
  };
  sales?: Array<{
    id: number;
    invoiceNumber: string;
    sellingAmount: number;
    collectedAmount: number;
    pendingAmount: number;
    status: string;
    createdAt: string;
  }>;
  createdAt?: string;
  updatedAt?: string;
}

export interface CreateCustomerPayload {
  name: string;
  phone: string;
  email?: string;
  address?: string;
  city?: string;
  pincode?: string;
  notes?: string;
  customerType?: CustomerType;
  customerCategory?: string | null;
}

export interface CustomerFilters {
  search?: string;
  city?: string;
  phone?: string;
  name?: string;
  customerType?: CustomerType;
  /** Created-date range (YYYY-MM-DD, inclusive). */
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
}

export interface CustomerResponse {
  success: boolean;
  data: CustomerData[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

const getCustomers = (filters: CustomerFilters = {}, config?: { signal?: AbortSignal }) =>
  httpService.get<CustomerResponse>("/customers", { params: filters, signal: config?.signal });

const getCustomerById = (id: number) =>
  httpService.get<{ success: boolean; data: CustomerData }>(`/customers/${id}`);

const getCustomerByPhone = (phone: string, config?: { signal?: AbortSignal }) =>
  httpService.get<{ success: boolean; data: CustomerData | null; message?: string }>(
    `/customers/phone/${encodeURIComponent(phone)}`,
    { signal: config?.signal }
  );

const createCustomer = (data: CreateCustomerPayload) =>
  httpService.post<{ success: boolean; message: string; data: CustomerData }>("/customers", data);

const updateCustomer = (id: number, data: Partial<CreateCustomerPayload & { isActive?: boolean }>) =>
  httpService.put<{ success: boolean; message: string; data: CustomerData }>(`/customers/${id}`, data);

const deleteCustomer = (id: number) =>
  httpService.delete<{ success: boolean; message: string }>(`/customers/${id}`);

export type CustomerExportFormat = "pdf" | "excel";

/** Unpaginated export of every customer matching the list's filters — page/limit are stripped. */
const exportCustomers = (format: CustomerExportFormat, filters?: CustomerFilters) => {
  const params: CustomerFilters & { format: CustomerExportFormat } = { ...filters, format };
  delete params.page;
  delete params.limit;
  return httpService.get<Blob>("/customers/export", { params, responseType: "blob" });
};

/** Customers_All.xlsx, Customers_2026-10-01_to_2026-10-15.pdf, … — kept in sync with backend
 *  customer.controller.js#customerExportFileBase. */
export const customerExportFileName = (format: CustomerExportFormat, filters?: CustomerFilters) => {
  const { startDate, endDate } = filters ?? {};
  let base = "Customers_All";
  if (startDate && endDate) base = `Customers_${startDate}_to_${endDate}`;
  else if (startDate) base = `Customers_from_${startDate}`;
  else if (endDate) base = `Customers_until_${endDate}`;
  return `${base}.${format === "pdf" ? "pdf" : "xlsx"}`;
};

export default {
  exportCustomers,
  getCustomers,
  getCustomerById,
  getCustomerByPhone,
  createCustomer,
  updateCustomer,
  deleteCustomer,
};
