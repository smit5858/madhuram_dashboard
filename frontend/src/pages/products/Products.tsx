import React, { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import toast from "react-hot-toast";
import { Field, Form, Formik, useFormikContext, type FormikHelpers } from "formik";
import {
  Package,
  Search as SearchIcon,
  Plus,
  Edit2,
  Trash2,
  Eye,
  XCircle,
  Boxes,
  Tag,
  RotateCcw,
  AlertTriangle,
  Lock,
  Barcode,
  PackageCheck,
  PlusCircle,
  Receipt,
  Share2,
} from "lucide-react";
import { useDebounce } from "@/hook/useDebounce";
import { type RootState } from "../../store/store";
import FormikInput from "@/shared/components/formik-fields/FormikInput";
import FormikPhoneInput from "@/shared/components/formik-fields/FormikPhoneInput";
import ExportDropdown from "@/shared/components/ExportDropdown";
import ProductShareModal from "@/pages/products/components/ProductShareModal";
import ProductImageUpload from "@/pages/products/components/ProductImageUpload";
import ProductDescriptionField from "@/pages/products/components/ProductDescriptionField";
import ProductPreviewModal from "@/pages/products/components/ProductPreviewModal";
import RichTextContent from "@/shared/components/richText/RichTextContent";
import { productDescriptionHtml } from "@/shared/utils/richText";
import productService, {
  productExportFileName,
  type ProductData,
  type ProductDetail,
  type CreateProductPayload,
  type UpdateProductPayload,
  type ProductFilters,
  type SerialUnitDetail,
} from "../../services/product.service";
import dealerService, { type DealerData, type DealerListResponse } from "../../services/dealer.service";
import inventoryService, {
  type ReceiveNonSerialPayload,
  type ReceiveSerializedPayload,
  type UpdateSerialUnitPayload,
  type SerialStatus,
  type AddHistoricalSerialsPayload,
  type AddHistoricalSerialsResult,
} from "../../services/inventory.service";
import AddressAutocompleteInput from "@/shared/components/AddressAutocompleteInput";
import AutoPickedBadge from "@/shared/components/serials/AutoPickedBadge";
import SerialReviewModal from "@/shared/components/serials/SerialReviewModal";
import { getTodayISODate, formatDisplayDate } from "@/shared/utils/date";
import {
  productFilterSchema,
  createNonSerialSchema,
  createSerializedSchema,
  createSoftwareSchema,
  createHardwareOrderBasedSchema,
  editProductSchema,
  receiveNonSerialStockSchema,
  receiveSerializedStockSchema,
  editSerialUnitSchema,
  type ProductFilterValues,
} from "@/validation/product.validation";
import { createDealerSchema, type CreateDealerFormValues } from "@/validation/dealer.validation";
import { PRODUCT_TYPE_OPTIONS, PRODUCT_TYPE_LABELS, STOCK_TRACKED_PRODUCT_TYPES, type ProductType } from "@/shared/enum/product-type";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

interface UnitRowValues {
  serialNumber: string;
}

interface ProductFormValues {
  name: string;
  /** Plain text of the rich description — only used for length validation. */
  description: string;
  /** Rich description (editor HTML) — what is saved. */
  descriptionHtml: string;
  productType: ProductType | "";
  isActive: boolean;
  quantity: number | "";
  purchasePrice: number | "";
  sellingPrice: number | "";
  dealerId: number | "";
  purchaseDate: string;
  units: UnitRowValues[];
}

const EMPTY_UNIT_ROW: UnitRowValues = { serialNumber: "" };

// SERIALIZED forms generate one row per unit of `quantity` (see SerialUnitsInput) rather than
// letting units be added/removed by hand — so an empty quantity starts with zero rows.
const EMPTY_FORM_VALUES: ProductFormValues = {
  name: "",
  description: "",
  descriptionHtml: "",
  productType: "",
  isActive: true,
  quantity: "",
  purchasePrice: "",
  sellingPrice: "",
  dealerId: "",
  purchaseDate: getTodayISODate(),
  units: [],
};

/** Resizes a `units` array to match `quantity`, padding with blank rows or truncating from the
 *  end — used to keep the serial-number fields in lockstep with the Quantity input. */
const resizeSerialUnits = (units: UnitRowValues[], quantity: number): UnitRowValues[] => {
  if (quantity === units.length) return units;
  if (quantity > units.length) {
    return [...units, ...Array.from({ length: quantity - units.length }, () => ({ ...EMPTY_UNIT_ROW }))];
  }
  return units.slice(0, quantity);
};

const parseQuantityInput = (raw: string): number | "" => {
  if (raw === "") return "";
  const n = Math.max(0, Math.floor(Number(raw)));
  return Number.isFinite(n) ? n : "";
};

/**
 * Applies the Quantity field to `units` only when the user explicitly clicks Confirm/Update —
 * typing a quantity must never regenerate fields on its own (it used to steal focus mid-keystroke).
 * Shrinking prompts for confirmation only when it would discard a serial number already entered;
 * growing/no-op never prompts since no data is at risk. Returns null if the user cancels the prompt
 * (caller should leave `units` untouched).
 */
const confirmGenerateSerialUnits = (units: UnitRowValues[], quantity: number | ""): UnitRowValues[] | null => {
  const target = quantity === "" ? 0 : Math.max(0, Math.floor(Number(quantity)));
  if (target === units.length) return units;
  if (target < units.length) {
    const removed = units.slice(target);
    const wouldLoseData = removed.some((u) => u.serialNumber.trim());
    if (wouldLoseData) {
      const confirmed = window.confirm(
        `Reducing the quantity to ${target} will remove ${units.length - target} serial number field(s) that already have a value entered. Continue?`
      );
      if (!confirmed) return null;
    }
  }
  return resizeSerialUnits(units, target);
};

const PAGE_SIZE_OPTIONS = [10, 25, 50];

// Software is managed on its own page (see pages/software/Software.tsx).
const PRODUCT_PAGE_TYPE_OPTIONS = PRODUCT_TYPE_OPTIONS.filter((opt) => opt.value !== "SOFTWARE");

const TYPE_BADGE_CLASS: Record<ProductType, string> = {
  NON_SERIAL: "bg-slate-100 text-slate-700 border-slate-200",
  SERIALIZED: "bg-indigo-50 text-indigo-700 border-indigo-100",
  SOFTWARE: "bg-purple-50 text-purple-700 border-purple-200",
  HARDWARE_ORDER_BASED: "bg-amber-50 text-amber-700 border-amber-200",
};

const SERIAL_STATUS_BADGE_CLASS: Record<string, string> = {
  AVAILABLE: "bg-emerald-50 text-emerald-700 border-emerald-200",
  RESERVED: "bg-amber-50 text-amber-700 border-amber-200",
  SOLD: "bg-blue-50 text-blue-700 border-blue-200",
  RETURNED: "bg-slate-100 text-slate-700 border-slate-200",
  DAMAGED: "bg-rose-50 text-rose-700 border-rose-200",
  LOST: "bg-rose-50 text-rose-700 border-rose-200",
};

const formatCurrency = (value: number | null | undefined) =>
  value === null || value === undefined ? "—" : `₹${Number(value).toLocaleString("en-IN")}`;

/** Applies filter form values to the fetched list — search is debounced, selects apply immediately. */
const FilterSync = ({
  setAppliedFilters,
}: {
  setAppliedFilters: React.Dispatch<React.SetStateAction<ProductFilters>>;
}) => {
  const { values } = useFormikContext<ProductFilterValues>();
  const debouncedSearch = useDebounce(values.search, 400);

  useEffect(() => {
    setAppliedFilters((prev) => ({ ...prev, search: debouncedSearch || undefined, page: 1 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  useEffect(() => {
    setAppliedFilters((prev) => ({
      ...prev,
      productType: (values.productType || undefined) as ProductFilters["productType"],
      status: (values.status || undefined) as ProductFilters["status"],
      page: 1,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values.productType, values.status]);

  return null;
};

const EMPTY_DEALER_FORM_VALUES: CreateDealerFormValues = { name: "", phone: "", email: "", website: "", address: "" };

/**
 * Nested "quick add" modal for creating a dealer inline while filling out a product/unit form.
 * Closing this modal on success must NEVER close the parent Product form or reset its state —
 * only `onClose` (this modal) is called; the caller decides what to do with the new dealer.
 */
const QuickAddDealerModal = ({
  isOpen,
  mode,
  dealerId,
  onClose,
  onCreated,
}: {
  isOpen: boolean;
  mode: "create" | "edit";
  dealerId?: number;
  onClose: () => void;
  onCreated: (dealer: DealerData) => void;
}) => {
  const queryClient = useQueryClient();
  const [apiError, setApiError] = useState<string | null>(null);
  // Derived (not effect + setState) so the form has the right values on its first render.
  const formValues = useMemo<CreateDealerFormValues>(() => {
    if (!isOpen || mode !== "edit" || !dealerId) return EMPTY_DEALER_FORM_VALUES;
    const existing = queryClient.getQueryData<DealerListResponse>(["dealers"]) as { data?: { data?: DealerData[] } } | undefined;
    const match = existing?.data?.data?.find((dealer) => dealer.id === dealerId) ?? null;
    return {
      name: match?.name ?? "",
      phone: match?.phone ?? "",
      email: match?.email ?? "",
      website: match?.website ?? "",
      address: match?.address ?? "",
    };
  }, [isOpen, mode, dealerId, queryClient]);

  const createDealerMutation = useMutation({
    mutationFn: async (values: CreateDealerFormValues) => {
      const payload = {
        name: values.name.trim(),
        phone: values.phone?.trim() || undefined,
        email: values.email?.trim() || undefined,
        website: values.website?.trim() || undefined,
        address: values.address?.trim() || undefined,
      };

      if (mode === "edit" && dealerId) {
        const res = await dealerService.updateDealer(dealerId, payload);
        if (!res.data?.success || !res.data.data) {
          throw new Error(res.data?.message || "Dealer update did not return a valid response");
        }
        return res;
      }

      const res = await dealerService.createDealer(payload);
      if (!res.data?.success || !res.data.data) {
        throw new Error(res.data?.message || "Dealer creation did not return a valid response");
      }
      return res;
    },
    onSuccess: (res) => {
      toast.success(mode === "edit" ? "Dealer updated" : "Dealer added");
      setApiError(null);
      queryClient.invalidateQueries({ queryKey: ["dealers"] });
      onCreated(res.data.data);
      onClose();
    },
    onError: (err: ApiErrorLike) => {
      const message = err.response?.data?.message || err.message || (mode === "edit" ? "Failed to update dealer" : "Failed to add dealer");
      setApiError(message);
      toast.error(message);
    },
  });

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl border border-slate-200 max-h-[90vh] overflow-y-auto">
        <h3 className="text-sm font-bold text-slate-900 mb-1">{mode === "edit" ? "Edit Dealer" : "Add New Dealer"}</h3>
        <p className="text-xs text-slate-500 mb-4">
          {mode === "edit" ? "Update the selected supplier details." : "Quickly add a supplier you can select right away."}
        </p>

        <Formik<CreateDealerFormValues>
          initialValues={formValues}
          enableReinitialize
          validate={(values) => {
            const result = createDealerSchema.safeParse(values);
            if (result.success) return {};
            return result.error.issues.reduce(
              (errors: Record<string, string>, issue) => {
                const field = issue.path.join(".");
                if (!errors[field]) errors[field] = issue.message;
                return errors;
              },
              {} as Record<string, string>
            );
          }}
          onSubmit={(values, helpers) => {
            setApiError(null);
            createDealerMutation.mutate(values, { onSettled: () => helpers.setSubmitting(false) });
          }}
        >
          {({ values, setFieldValue, isSubmitting, errors, touched }) => (
            <Form className="space-y-3">
              <Field name="name" label="Dealer Name *" placeholder="e.g. ABC Traders" component={FormikInput} />
              <Field name="phone" label="Phone" placeholder="Optional" component={FormikPhoneInput} />
              <Field name="email" type="email" label="Email" placeholder="Optional" component={FormikInput} />
              <Field name="website" label="Website Link" placeholder="Optional — e.g. example.com" component={FormikInput} />

              <AddressAutocompleteInput
                id="dealer-address"
                value={values.address || ""}
                onChange={(address) => setFieldValue("address", address)}
                error={touched.address ? errors.address : undefined}
              />

              {apiError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-medium text-rose-600">
                  {apiError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting || createDealerMutation.isPending}
                  className="rounded-lg bg-[#3d6fe0] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#3162d2] disabled:opacity-50"
                >
                  {isSubmitting || createDealerMutation.isPending ? "Saving..." : mode === "edit" ? "Update Dealer" : "Save Dealer"}
                </button>
              </div>
            </Form>
          )}
        </Formik>
      </div>
    </div>
  );
};

interface ReceiveNonSerialFormValues {
  quantity: number | "";
  purchasePrice: number | "";
  dealerId: number | "";
  purchaseDate: string;
}

const EMPTY_RECEIVE_NON_SERIAL_VALUES: ReceiveNonSerialFormValues = {
  quantity: "",
  purchasePrice: "",
  dealerId: "",
  purchaseDate: getTodayISODate(),
};

interface ReceiveSerializedFormValues {
  quantity: number | "";
  purchasePrice: number | "";
  sellingPrice: number | "";
  dealerId: number | "";
  units: UnitRowValues[];
}

const EMPTY_RECEIVE_SERIALIZED_VALUES: ReceiveSerializedFormValues = {
  quantity: "",
  purchasePrice: "",
  sellingPrice: "",
  dealerId: "",
  units: [],
};

const parseFormikErrors = (result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) => {
  if (result.success || !result.error) return {};
  return result.error.issues.reduce(
    (errors: Record<string, string>, issue) => {
      const field = issue.path.join(".");
      if (!errors[field]) errors[field] = issue.message;
      return errors;
    },
    {} as Record<string, string>
  );
};

/**
 * Renders one input per serial unit — the count is set explicitly via the Quantity field's
 * Confirm/Update button (see `confirmGenerateSerialUnits`), never generated as the user types a
 * quantity, and each row can be individually removed with its own Cancel button regardless of how
 * many rows remain. Built for barcode-scanner input: a scanner acts like a keyboard that types the
 * code then sends Enter, so pressing Enter here jumps focus to the next empty field instead of
 * submitting the form — letting units be scanned back-to-back with no mouse clicks. Duplicate
 * serial numbers (case-insensitive, trimmed) are flagged inline and block auto-advance.
 */
const SerialUnitsInput = ({ units, onChange }: { units: UnitRowValues[]; onChange: (units: UnitRowValues[]) => void }) => {
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const prevLengthRef = useRef(units.length);

  const duplicateIndexes = useMemo(() => {
    const seen = new Map<string, number>();
    const dupes = new Set<number>();
    units.forEach((u, idx) => {
      const key = u.serialNumber.trim().toLowerCase();
      if (!key) return;
      if (seen.has(key)) {
        dupes.add(idx);
        dupes.add(seen.get(key) as number);
      } else {
        seen.set(key, idx);
      }
    });
    return dupes;
  }, [units]);

  // Growing the batch (quantity went up) should hand focus straight to the first new blank field
  // so scanning can continue without the user touching the mouse.
  useEffect(() => {
    if (units.length > prevLengthRef.current) {
      const firstEmpty = units.findIndex((u) => !u.serialNumber.trim());
      if (firstEmpty !== -1) {
        requestAnimationFrame(() => inputRefs.current[firstEmpty]?.focus());
      }
    }
    prevLengthRef.current = units.length;
  }, [units]);

  const handleSerialChange = (idx: number, value: string) => {
    onChange(units.map((u, i) => (i === idx ? { serialNumber: value } : u)));
  };

  // Cancels just this one row — the rest of the batch (including anything already
  // scanned/typed elsewhere) is left exactly as-is, and the Quantity field is untouched.
  const handleCancelRow = (idx: number) => {
    onChange(units.filter((_, i) => i !== idx));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, idx: number) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (!units[idx]?.serialNumber.trim() || duplicateIndexes.has(idx)) return;
    const nextEmpty = units.findIndex((u, i) => i > idx && !u.serialNumber.trim());
    const target = nextEmpty !== -1 ? nextEmpty : idx + 1 < units.length ? idx + 1 : -1;
    if (target !== -1) inputRefs.current[target]?.focus();
  };

  if (units.length === 0) {
    return <p className="text-xs text-slate-400 italic">Enter a quantity above and click Confirm to generate serial number fields.</p>;
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      {units.map((unit, idx) => {
        const isDuplicate = duplicateIndexes.has(idx);
        return (
          <div key={idx}>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-[11px] font-semibold text-slate-500">Serial #{idx + 1}</label>
              <button
                type="button"
                onClick={() => handleCancelRow(idx)}
                className="text-[11px] font-semibold text-rose-500 hover:text-rose-700"
              >
                Cancel
              </button>
            </div>
            <input
              ref={(el) => {
                inputRefs.current[idx] = el;
              }}
              type="text"
              value={unit.serialNumber}
              placeholder="Scan or type serial number"
              onChange={(e) => handleSerialChange(idx, e.target.value)}
              onKeyDown={(e) => handleKeyDown(e, idx)}
              className={`w-full rounded-lg border px-3 py-2 text-xs text-slate-900 focus:outline-none font-mono ${
                isDuplicate
                  ? "border-rose-400 bg-rose-50 focus:border-rose-500"
                  : "border-slate-200 bg-white focus:border-[#3d6fe0]"
              }`}
            />
            {isDuplicate && <p className="mt-1 text-[11px] text-rose-500">Duplicate serial number</p>}
          </div>
        );
      })}
    </div>
  );
};

/** Records a new purchase batch against an existing product, with its own purchase price/dealer/
 *  date — for SERIALIZED this is the only way to add units. For stock-tracked types, Products edit
 *  can also directly correct the on-hand Quantity (e.g. a stock-take adjustment), but that doesn't
 *  create a dated purchase batch or touch purchasePrice the way receiving stock does. */
const ReceiveStockModal = ({
  product,
  dealers,
  onClose,
}: {
  product: ProductData | null;
  dealers: DealerData[];
  onClose: () => void;
}) => {
  const queryClient = useQueryClient();

  const receiveStockMutation = useMutation({
    mutationFn: (payload: ReceiveNonSerialPayload | ReceiveSerializedPayload) => inventoryService.receiveStock(payload),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Stock received successfully");
      queryClient.invalidateQueries({ queryKey: ["products"] });
      if (product) queryClient.invalidateQueries({ queryKey: ["product-detail", product.id] });
      onClose();
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to receive stock");
    },
  });

  if (!product) return null;

  return (
    <div
      className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl border border-slate-200 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Receive Stock — {product.name}</h3>
            <p className="text-xs text-slate-500">Record a new purchase batch to add to available stock.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
          >
            <XCircle className="h-5 w-5" />
          </button>
        </div>

        {STOCK_TRACKED_PRODUCT_TYPES.includes(product.productType) ? (
          <Formik<ReceiveNonSerialFormValues>
            initialValues={EMPTY_RECEIVE_NON_SERIAL_VALUES}
            validate={(values) => parseFormikErrors(receiveNonSerialStockSchema.safeParse(values))}
            onSubmit={(values, helpers) => {
              receiveStockMutation.mutate(
                {
                  productId: product.id,
                  quantity: Number(values.quantity),
                  purchasePrice: values.purchasePrice === "" ? undefined : Number(values.purchasePrice),
                  dealerId: values.dealerId === "" ? undefined : Number(values.dealerId),
                  purchaseDate: values.purchaseDate || undefined,
                },
                { onSettled: () => helpers.setSubmitting(false) }
              );
            }}
          >
            {({ values, setFieldValue, isSubmitting }) => (
              <Form className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <Field name="quantity" type="number" label="Quantity *" placeholder="0" component={FormikInput} />
                  <Field name="purchasePrice" type="number" label="Purchase Price" placeholder="0.00" component={FormikInput} />
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Purchase Date</label>
                    <input
                      type="date"
                      value={values.purchaseDate}
                      onChange={(e) => setFieldValue("purchaseDate", e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Dealer / Supplier</label>
                    <select
                      value={values.dealerId}
                      onChange={(e) => setFieldValue("dealerId", e.target.value ? Number(e.target.value) : "")}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
                    >
                      <option value="">-- No dealer --</option>
                      {dealers.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmitting || receiveStockMutation.isPending}
                    className="rounded-lg bg-[#3d6fe0] px-5 py-2 text-xs font-semibold text-white shadow hover:bg-[#3162d2] disabled:opacity-50 transition"
                  >
                    {isSubmitting || receiveStockMutation.isPending ? "Saving..." : "Receive Stock"}
                  </button>
                </div>
              </Form>
            )}
          </Formik>
        ) : (
          <Formik<ReceiveSerializedFormValues>
            initialValues={EMPTY_RECEIVE_SERIALIZED_VALUES}
            validate={(values) => parseFormikErrors(receiveSerializedStockSchema.safeParse(values))}
            onSubmit={(values, helpers) => {
              receiveStockMutation.mutate(
                {
                  productId: product.id,
                  units: values.units
                    .filter((u) => u.serialNumber.trim())
                    .map((u) => ({
                      serialNumber: u.serialNumber.trim(),
                      purchasePrice: values.purchasePrice === "" ? undefined : Number(values.purchasePrice),
                      sellingPrice: values.sellingPrice === "" ? undefined : Number(values.sellingPrice),
                      dealerId: values.dealerId === "" ? undefined : Number(values.dealerId),
                    })),
                },
                { onSettled: () => helpers.setSubmitting(false) }
              );
            }}
          >
            {({ values, errors, setFieldValue, isSubmitting }) => (
              <Form className="space-y-3">
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 space-y-2">
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Quantity *</label>
                      <div className="flex gap-1.5">
                        <input
                          type="number"
                          min={0}
                          value={values.quantity}
                          placeholder="0"
                          onChange={(e) => setFieldValue("quantity", parseQuantityInput(e.target.value))}
                          className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={values.quantity === ""}
                          onClick={() => {
                            const result = confirmGenerateSerialUnits(values.units, values.quantity);
                            if (result !== null) setFieldValue("units", result);
                          }}
                          className="shrink-0 rounded-lg bg-[#3d6fe0] px-2.5 text-[11px] font-semibold text-white hover:bg-[#3162d2] disabled:opacity-40 disabled:cursor-not-allowed transition"
                        >
                          Confirm
                        </button>
                      </div>
                      {errors.quantity && <p className="mt-1 text-[11px] text-rose-500">{errors.quantity}</p>}
                    </div>
                    <Field name="purchasePrice" type="number" label="Purchase Price" placeholder="0.00" component={FormikInput} />
                    <Field name="sellingPrice" type="number" label="Selling Price" placeholder="0.00" component={FormikInput} />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Dealer / Supplier</label>
                    <select
                      value={values.dealerId}
                      onChange={(e) => setFieldValue("dealerId", e.target.value ? Number(e.target.value) : "")}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:outline-none"
                    >
                      <option value="">-- No dealer --</option>
                      {dealers.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-semibold text-slate-600">
                    Serial Numbers {values.units.length > 0 && `(${values.units.length})`}
                  </p>
                  {values.units.length > 0 && (
                    <p className="text-[11px] text-slate-400">
                      Scan each unit's barcode — the field fills in and focus jumps to the next one automatically.
                    </p>
                  )}
                  <SerialUnitsInput units={values.units} onChange={(units) => setFieldValue("units", units)} />
                  {typeof errors.units === "string" && <p className="text-[11px] text-rose-500">{errors.units}</p>}
                </div>

                <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmitting || receiveStockMutation.isPending}
                    className="rounded-lg bg-[#3d6fe0] px-5 py-2 text-xs font-semibold text-white shadow hover:bg-[#3162d2] disabled:opacity-50 transition"
                  >
                    {isSubmitting || receiveStockMutation.isPending ? "Saving..." : "Receive Stock"}
                  </button>
                </div>
              </Form>
            )}
          </Formik>
        )}
      </div>
    </div>
  );
};

/** One row of the Add Historical Serials form — a serial that was already sold/returned before
 *  this system tracked it (or before it was entered here), with nothing more than who had it
 *  and (optionally) when. */
interface HistoricalSerialRowValues {
  serialNumber: string;
  customerName: string;
  date: string;
}

const EMPTY_HISTORICAL_ROW: HistoricalSerialRowValues = { serialNumber: "", customerName: "", date: "" };

/** Quick manual backfill for old paper records — always SOLD or RETURNED, never AVAILABLE (that's
 *  what Receive Stock is for). Deliberately minimal: no price, no invoice, just serial history. */
const AddHistoricalSerialsModal = ({ product, onClose }: { product: ProductData | null; onClose: () => void }) => {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<"SOLD" | "RETURNED">("SOLD");
  const [rows, setRows] = useState<HistoricalSerialRowValues[]>([{ ...EMPTY_HISTORICAL_ROW }]);
  const [result, setResult] = useState<AddHistoricalSerialsResult | null>(null);

  const mutation = useMutation({
    mutationFn: (payload: AddHistoricalSerialsPayload) => inventoryService.addHistoricalSerials(payload),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Historical records added");
      queryClient.invalidateQueries({ queryKey: ["products"] });
      if (product) queryClient.invalidateQueries({ queryKey: ["product-detail", product.id] });
      setResult(res.data?.data || null);
      setRows([{ ...EMPTY_HISTORICAL_ROW }]);
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to add historical records");
    },
  });

  if (!product) return null;

  const updateRow = (idx: number, patch: Partial<HistoricalSerialRowValues>) =>
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  const addRow = () => setRows((prev) => [...prev, { ...EMPTY_HISTORICAL_ROW }]);
  const removeRow = (idx: number) => setRows((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));

  const handleSubmit = () => {
    const cleaned = rows
      .map((r) => ({ serialNumber: r.serialNumber.trim(), customerName: r.customerName.trim(), date: r.date || undefined }))
      .filter((r) => r.serialNumber);
    if (cleaned.length === 0) {
      toast.error("Enter at least one serial number");
      return;
    }
    setResult(null);
    mutation.mutate({ productId: product.id, status, rows: cleaned });
  };

  return (
    <div
      className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl border border-slate-200 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Add Historical Record — {product.name}</h3>
            <p className="text-xs text-slate-500">Backfill old sold/returned serials. No price or invoice — just serial history.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition">
            <XCircle className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Status *</label>
            <div className="flex gap-2">
              {(["SOLD", "RETURNED"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setStatus(s)}
                  className={`flex-1 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                    status === s ? "border-[#3d6fe0] bg-[#3d6fe0]/10 text-[#3d6fe0]" : "border-slate-200 text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {s === "SOLD" ? "Sold" : "Returned"}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[11px] text-slate-400">Applies to every row below. Use Receive Stock instead to add units that are actually in hand.</p>
          </div>

          <div className="space-y-2">
            {rows.map((row, idx) => (
              <div key={idx} className="grid grid-cols-[1.2fr_1.2fr_1fr_auto] gap-1.5 items-start">
                <input
                  type="text"
                  value={row.serialNumber}
                  onChange={(e) => updateRow(idx, { serialNumber: e.target.value })}
                  placeholder="Serial number *"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-900 font-mono focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
                />
                <input
                  type="text"
                  value={row.customerName}
                  onChange={(e) => updateRow(idx, { customerName: e.target.value })}
                  placeholder="Customer name"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
                />
                <input
                  type="date"
                  value={row.date}
                  onChange={(e) => updateRow(idx, { date: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => removeRow(idx)}
                  disabled={rows.length === 1}
                  className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-500 disabled:opacity-30 disabled:hover:bg-transparent transition"
                >
                  <XCircle className="h-4 w-4" />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={addRow}
              className="text-[11px] font-semibold text-[#3d6fe0] hover:text-[#3162d2]"
            >
              + Add another row
            </button>
          </div>

          {result && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] space-y-1">
              <p className="font-semibold text-emerald-600">{result.created.length} added</p>
              {result.skipped.length > 0 && (
                <div className="text-amber-600">
                  <p className="font-semibold">{result.skipped.length} skipped:</p>
                  <ul className="list-disc pl-4">
                    {result.skipped.map((s, i) => (
                      <li key={i}>
                        {s.serialNumber || "(blank)"} — {s.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={mutation.isPending}
              className="rounded-lg bg-[#3d6fe0] px-5 py-2 text-xs font-semibold text-white shadow hover:bg-[#3162d2] disabled:opacity-50 transition"
            >
              {mutation.isPending ? "Saving..." : "Add Records"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface EditSerialUnitFormValues {
  serialNumber: string;
  purchasePrice: number | "";
  sellingPrice: number | "";
  purchaseDate: string;
  dealerId: number | "";
  status: SerialStatus;
  /** Sale line (customer) the unit is assigned to — "" for none. */
  saleItemId: number | "";
}

const SERIAL_STATUS_OPTIONS: SerialStatus[] = ["AVAILABLE", "RESERVED", "SOLD", "RETURNED", "DAMAGED", "LOST"];
const isSaleLinkedStatus = (status: SerialStatus) => status === "RESERVED" || status === "SOLD";

/** Edits one already-received serial unit from the product detail's Serial Units table,
 *  including its status and assigned customer (sale). While RESERVED/SOLD the unit is tied to
 *  a sale, so its serial number and selling price stay locked (the backend enforces the same
 *  rule) — set it to AVAILABLE / remove the customer first to change those. */
const EditSerialUnitModal = ({
  unit,
  productId,
  dealers,
  onClose,
}: {
  unit: SerialUnitDetail;
  productId: number;
  dealers: DealerData[];
  onClose: () => void;
}) => {
  const queryClient = useQueryClient();
  const wasSaleLinked = isSaleLinkedStatus(unit.status);

  const { data: saleLinesResponse, isLoading: saleLinesLoading } = useQuery({
    queryKey: ["serial-sale-lines", productId],
    queryFn: ({ signal }) => inventoryService.getAssignableSaleLines(productId, { signal }),
    gcTime: 0,
  });
  const saleLines = saleLinesResponse?.data?.data || [];

  const updateSerialUnitMutation = useMutation({
    mutationFn: (payload: UpdateSerialUnitPayload) => inventoryService.updateSerialUnit(unit.id, payload),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Serial unit updated successfully");
      queryClient.invalidateQueries({ queryKey: ["products"] });
      queryClient.invalidateQueries({ queryKey: ["product-detail", productId] });
      onClose();
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to update serial unit");
    },
  });

  const initialValues: EditSerialUnitFormValues = {
    serialNumber: unit.serialNumber,
    purchasePrice: unit.purchasePrice ?? "",
    sellingPrice: wasSaleLinked ? "" : (unit.sellingPrice ?? ""),
    purchaseDate: unit.purchaseDate ? unit.purchaseDate.slice(0, 10) : "",
    dealerId: unit.dealer?.id ?? "",
    status: unit.status,
    saleItemId: unit.saleItemId ?? "",
  };

  return (
    <div
      className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl border border-slate-200 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Edit Serial Unit</h3>
            <p className="text-xs text-slate-500 font-mono">{unit.serialNumber}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
          >
            <XCircle className="h-5 w-5" />
          </button>
        </div>

        <Formik<EditSerialUnitFormValues>
          initialValues={initialValues}
          validate={(values) => parseFormikErrors(editSerialUnitSchema.safeParse(values))}
          onSubmit={(values, helpers) => {
            const payload: UpdateSerialUnitPayload = {
              purchasePrice: values.purchasePrice === "" ? null : Number(values.purchasePrice),
              purchaseDate: values.purchaseDate || null,
              dealerId: values.dealerId === "" ? null : Number(values.dealerId),
            };
            const saleItemId = values.status === "AVAILABLE" || values.saleItemId === "" ? null : Number(values.saleItemId);
            if (values.status !== unit.status || saleItemId !== (unit.saleItemId ?? null)) {
              payload.status = values.status;
              payload.saleItemId = saleItemId;
            }
            if (!isSaleLinkedStatus(values.status)) {
              payload.serialNumber = values.serialNumber.trim();
              if (!wasSaleLinked) payload.sellingPrice = values.sellingPrice === "" ? null : Number(values.sellingPrice);
            }
            updateSerialUnitMutation.mutate(payload, { onSettled: () => helpers.setSubmitting(false) });
          }}
        >
          {({ values, errors, touched, setFieldValue, isSubmitting }) => {
            const isSaleLinked = isSaleLinkedStatus(values.status);
            return (
            <Form className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Status</label>
                  <select
                    value={values.status}
                    onChange={(e) => {
                      const status = e.target.value as SerialStatus;
                      setFieldValue("status", status);
                      if (status === "AVAILABLE") setFieldValue("saleItemId", "");
                    }}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
                  >
                    {SERIAL_STATUS_OPTIONS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Assigned Customer{isSaleLinked ? " *" : ""}
                  </label>
                  <select
                    value={values.saleItemId}
                    disabled={values.status === "AVAILABLE" || saleLinesLoading}
                    onChange={(e) => setFieldValue("saleItemId", e.target.value ? Number(e.target.value) : "")}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none disabled:opacity-60"
                  >
                    <option value="">{saleLinesLoading ? "Loading..." : "-- No customer --"}</option>
                    {/* Keep the current assignment selectable even if its sale is no longer listed (e.g. cancelled). */}
                    {unit.saleItemId && !saleLines.some((l) => l.saleItemId === unit.saleItemId) && (
                      <option value={unit.saleItemId}>
                        {unit.customerName || "Unknown customer"}
                        {unit.invoiceNumber ? ` (${unit.invoiceNumber})` : ""}
                      </option>
                    )}
                    {saleLines.map((l) => (
                      <option key={l.saleItemId} value={l.saleItemId}>
                        {l.customerName || "Unknown customer"}
                        {l.invoiceNumber ? ` (${l.invoiceNumber})` : ""} — {l.heldCount}/{l.requiredCount} serials
                      </option>
                    ))}
                  </select>
                  {touched.saleItemId && errors.saleItemId && (
                    <div className="formik-input-error">{errors.saleItemId}</div>
                  )}
                </div>
              </div>
              {wasSaleLinked && !isSaleLinked && (
                <p className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] text-amber-700">
                  This removes the unit from {unit.customerName || "its customer"} — their sale will show this serial as "Not Selected".
                </p>
              )}
              {isSaleLinked && (
                <p className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] text-amber-700">
                  While {values.status}, the serial number can't be changed — set it to AVAILABLE first to edit it.
                </p>
              )}
              {isSaleLinked ? (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Serial Number</label>
                  <div className="rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-xs font-mono text-slate-500">
                    {unit.serialNumber}
                  </div>
                </div>
              ) : (
                <Field name="serialNumber" label="Serial Number *" placeholder="Scan or type serial number" component={FormikInput} />
              )}
              <div className="grid grid-cols-2 gap-3">
                <Field name="purchasePrice" type="number" label="Purchase Price" placeholder="0.00" component={FormikInput} />
                {!isSaleLinked && !wasSaleLinked && (
                  <Field name="sellingPrice" type="number" label="Selling Price" placeholder="0.00" component={FormikInput} />
                )}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Purchase Date</label>
                  <input
                    type="date"
                    value={values.purchaseDate}
                    onChange={(e) => setFieldValue("purchaseDate", e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Dealer / Supplier</label>
                  <select
                    value={values.dealerId}
                    onChange={(e) => setFieldValue("dealerId", e.target.value ? Number(e.target.value) : "")}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
                  >
                    <option value="">-- No dealer --</option>
                    {dealers.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting || updateSerialUnitMutation.isPending}
                  className="rounded-lg bg-[#3d6fe0] px-5 py-2 text-xs font-semibold text-white shadow hover:bg-[#3162d2] disabled:opacity-50 transition"
                >
                  {isSubmitting || updateSerialUnitMutation.isPending ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </Form>
            );
          }}
        </Formik>
      </div>
    </div>
  );
};

/** Global "search by serial number → history" lookup. A serial is only unique per product
 *  (see serialUnit.model.js), so a query can legitimately match units on more than one
 *  product — the user picks which match they meant before the full timeline loads. */
const SerialLookupModal = ({ onClose }: { onClose: () => void }) => {
  const [reviewSaleId, setReviewSaleId] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebounce(query, 400);
  const [selectedSerialId, setSelectedSerialId] = useState<number | null>(null);

  // A fresh search should never keep a match selected from the previous query — adjusted
  // during render (not an effect) per https://react.dev/learn/you-might-not-need-an-effect.
  const [queryAtSelection, setQueryAtSelection] = useState(debouncedQuery);
  if (debouncedQuery !== queryAtSelection) {
    setQueryAtSelection(debouncedQuery);
    if (selectedSerialId !== null) setSelectedSerialId(null);
  }

  const { data: matchesResponse, isFetching: isSearching } = useQuery({
    queryKey: ["serial-lookup", debouncedQuery],
    queryFn: ({ signal }) => inventoryService.getSerials({ serialNumber: debouncedQuery }, { signal }),
    enabled: debouncedQuery.trim().length > 0,
  });
  const matches = matchesResponse?.data?.data || [];

  // A single match is shown directly without requiring a click — derived at render time
  // rather than stored, so there's nothing to keep in sync via an effect.
  const effectiveSerialId = selectedSerialId ?? (matches.length === 1 ? matches[0].id : null);

  const { data: detailResponse, isLoading: isDetailLoading } = useQuery({
    queryKey: ["serial-detail", effectiveSerialId],
    queryFn: () => inventoryService.getSerialById(effectiveSerialId as number),
    enabled: effectiveSerialId !== null,
  });
  const detail = detailResponse?.data?.data;

  return (
    <div
      className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl border border-slate-200 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Search by Serial Number</h3>
            <p className="text-xs text-slate-500">Look up a single unit's purchase and sale history.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition">
            <XCircle className="h-5 w-5" />
          </button>
        </div>

        <div className="relative mb-4">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. TC001"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-2.5 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none font-mono"
          />
        </div>

        {selectedSerialId !== null && matches.length > 1 && (
          <button
            type="button"
            onClick={() => setSelectedSerialId(null)}
            className="mb-3 text-xs font-semibold text-[#3d6fe0] hover:text-[#3162d2]"
          >
            ← Back to matches
          </button>
        )}

        {debouncedQuery.trim().length === 0 ? (
          <p className="text-xs text-slate-400 text-center py-8">Type a serial number to search across all products.</p>
        ) : effectiveSerialId === null ? (
          isSearching ? (
            <div className="flex justify-center py-8">
              <div className="h-6 w-6 animate-spin rounded-full border-4 border-[#3d6fe0] border-t-transparent"></div>
            </div>
          ) : matches.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-8">No serial number matching "{debouncedQuery}" was found.</p>
          ) : (
            <div className="space-y-1.5">
              {matches.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setSelectedSerialId(m.id)}
                  className="w-full flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left text-xs hover:bg-slate-50 transition"
                >
                  <div>
                    <div className="font-mono font-semibold text-slate-800">{m.serialNumber}</div>
                    <div className="text-[11px] text-slate-400">{m.productName}</div>
                  </div>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold border ${SERIAL_STATUS_BADGE_CLASS[m.status]}`}>
                    {m.status}
                  </span>
                  {m.autoPicked && <AutoPickedBadge compact />}
                </button>
              ))}
            </div>
          )
        ) : isDetailLoading || !detail ? (
          <div className="flex justify-center py-8">
            <div className="h-6 w-6 animate-spin rounded-full border-4 border-[#3d6fe0] border-t-transparent"></div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-xl bg-slate-50 p-4 border border-slate-100">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-mono text-sm font-bold text-slate-900">{detail.serialNumber}</div>
                  <div className="text-xs text-slate-500">{detail.productName}</div>
                </div>
                <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold border ${SERIAL_STATUS_BADGE_CLASS[detail.status]}`}>
                  {detail.status}
                </span>
              </div>
              {detail.autoPicked && (
                <div className="mt-2 flex items-center gap-2">
                  <AutoPickedBadge />
                  {detail.saleId && (
                    <button type="button" onClick={() => setReviewSaleId(detail.saleId ?? null)} className="text-[11px] font-semibold text-amber-800 underline hover:text-amber-900">
                      Review serial
                    </button>
                  )}
                </div>
              )}
            </div>

            <ol className="space-y-3">
              <li className="flex gap-3">
                <div className="flex flex-col items-center pt-0.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#3d6fe0]" />
                  <span className="w-px flex-1 bg-slate-200" />
                </div>
                <div className="pb-1">
                  <div className="text-xs font-semibold text-slate-800">Purchased</div>
                  <div className="text-[11px] text-slate-500">
                    {detail.purchaseDate ? formatDisplayDate(detail.purchaseDate) : "Date unknown"}
                    {" · "}
                    from {detail.dealer?.name || "unknown dealer"}
                    {detail.purchasePrice !== null && detail.purchasePrice !== undefined ? ` · ${formatCurrency(detail.purchasePrice)}` : ""}
                  </div>
                </div>
              </li>

              {(detail.status === "SOLD" || detail.status === "RETURNED" || detail.customerName) && (
                <li className="flex gap-3">
                  <div className="flex flex-col items-center pt-0.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-blue-500" />
                    <span className="w-px flex-1 bg-slate-200" />
                  </div>
                  <div className="pb-1">
                    <div className="text-xs font-semibold text-slate-800">Sold</div>
                    <div className="text-[11px] text-slate-500">
                      {detail.sellingDate ? formatDisplayDate(detail.sellingDate) : "Date unknown"}
                      {" · "}
                      to {detail.customerName || "unknown customer"}
                      {detail.invoiceNumber ? ` · Invoice ${detail.invoiceNumber}` : ""}
                      {detail.sellingPrice !== null && detail.sellingPrice !== undefined ? ` · ${formatCurrency(detail.sellingPrice)}` : ""}
                    </div>
                  </div>
                </li>
              )}

              {detail.status === "RETURNED" && (
                <li className="flex gap-3">
                  <div className="flex flex-col items-center pt-0.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-slate-400" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-slate-800">Returned</div>
                    <div className="text-[11px] text-slate-500">
                      {detail.returnedAt ? formatDisplayDate(detail.returnedAt) : "Date unknown"}
                    </div>
                  </div>
                </li>
              )}
            </ol>
          </div>
        )}
      </div>
      {reviewSaleId !== null && <SerialReviewModal saleId={reviewSaleId} onClose={() => setReviewSaleId(null)} />}
    </div>
  );
};

const Products = () => {
  const queryClient = useQueryClient();
  const { permissions } = useSelector((state: RootState) => state.auth);

  const pagePermission = useMemo(() => {
    if (!permissions) {
      return { canRead: false, canCreate: false, canUpdate: false, canDelete: false };
    }
    const p = permissions.find(
      (perm) => perm.routePath.toLowerCase() === "/products" || perm.routeName.toLowerCase() === "products"
    );
    return p ?? { canRead: false, canCreate: false, canUpdate: false, canDelete: false };
  }, [permissions]);

  // Default to Active only — deactivated (deleted) products stay out of the default view.
  const [appliedFilters, setAppliedFilters] = useState<ProductFilters>({ status: "active" });
  const [pageSize, setPageSize] = useState(10);

  const queryFilters = useMemo<ProductFilters>(
    // The master catalog never shows products quick-added from the Sells form without
    // "Save as New Product" — those exist only to back one sale's line item.
    // Software products live on their own Software page.
    () => ({ ...appliedFilters, masterOnly: true, excludeType: "SOFTWARE", page: appliedFilters.page ?? 1, limit: pageSize }),
    [appliedFilters, pageSize]
  );

  const {
    data: productsResponse,
    isLoading,
    isFetching,
    isError,
    error,
  } = useQuery({
    queryKey: ["products", queryFilters],
    queryFn: ({ signal }) => productService.getProducts(queryFilters, { signal }),
    enabled: pagePermission.canRead,
  });

  const productsList: ProductData[] = productsResponse?.data?.data || [];
  const paginationMeta = productsResponse?.data?.meta || { page: 1, limit: pageSize, total: 0, totalPages: 1 };
  // "active" is the default status filter, not a user-applied one — only count it once they've picked something else.
  const hasNonDefaultFilters = Boolean(
    appliedFilters.search || appliedFilters.productType || (appliedFilters.status && appliedFilters.status !== "active")
  );

  const { data: dealersResponse } = useQuery({
    queryKey: ["dealers"],
    queryFn: () => dealerService.getDealers({ status: "active", limit: 100 }),
    enabled: pagePermission.canRead,
  });
  const dealers: DealerData[] = dealersResponse?.data?.data || [];

  const [isFormModalOpen, setIsFormModalOpen] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<ProductData | null>(null);
  const [detailProductId, setDetailProductId] = useState<number | null>(null);
  // Share → customer catalogue card modal (see ProductShareModal); null when closed.
  const [shareProduct, setShareProduct] = useState<ProductData | null>(null);
  // Customer preview of the product form's current (unsaved) values.
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [unitSearchQuery, setUnitSearchQuery] = useState("");
  const [editingSerialUnit, setEditingSerialUnit] = useState<SerialUnitDetail | null>(null);
  const [reviewSerialSaleId, setReviewSerialSaleId] = useState<number | null>(null);
  const [receiveStockProduct, setReceiveStockProduct] = useState<ProductData | null>(null);
  const [historicalSerialsProduct, setHistoricalSerialsProduct] = useState<ProductData | null>(null);
  const [isSerialLookupOpen, setIsSerialLookupOpen] = useState(false);
  const [dealerQuickAdd, setDealerQuickAdd] = useState<{
    open: boolean;
    mode: "create" | "edit";
    target: "product" | null;
    dealerId: number | null;
  }>({
    open: false,
    mode: "create",
    target: null,
    dealerId: null,
  });

  const { data: detailResponse, isLoading: isDetailLoading } = useQuery({
    queryKey: ["product-detail", detailProductId],
    queryFn: () => productService.getProductById(detailProductId as number),
    enabled: detailProductId !== null,
  });
  const detailProduct: ProductDetail | undefined = detailResponse?.data?.data;

  const createProductMutation = useMutation({
    mutationFn: (payload: CreateProductPayload) => productService.createProduct(payload),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Product created successfully");
      queryClient.invalidateQueries({ queryKey: ["products"] });
      closeFormModal();
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to create product");
    },
  });

  const updateProductMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: UpdateProductPayload }) => productService.updateProduct(id, data),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Product updated successfully");
      queryClient.invalidateQueries({ queryKey: ["products"] });
      closeFormModal();
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to update product");
    },
  });

  const deleteProductMutation = useMutation({
    mutationFn: (id: number) => productService.deleteProduct(id),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Product deactivated successfully");
      queryClient.invalidateQueries({ queryKey: ["products"] });
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to deactivate product");
    },
  });

  const deleteSerialUnitMutation = useMutation({
    mutationFn: (id: number) => inventoryService.deleteSerialUnit(id),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Serial unit deleted successfully");
      queryClient.invalidateQueries({ queryKey: ["products"] });
      queryClient.invalidateQueries({ queryKey: ["product-detail", detailProductId] });
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to delete serial unit");
    },
  });

  const openCreateModal = () => {
    setSelectedProduct(null);
    setIsFormModalOpen(true);
  };
  const openEditModal = (product: ProductData) => {
    setSelectedProduct(product);
    setIsFormModalOpen(true);
  };
  const closeFormModal = () => {
    setIsFormModalOpen(false);
    setIsPreviewOpen(false);
    setSelectedProduct(null);
  };
  const openDetailModal = (product: ProductData) => setDetailProductId(product.id);
  const closeDetailModal = () => {
    setDetailProductId(null);
    setUnitSearchQuery("");
  };

  const CREATE_SCHEMA_BY_TYPE: Record<ProductType, typeof createNonSerialSchema | typeof createSerializedSchema | typeof createSoftwareSchema | typeof createHardwareOrderBasedSchema> = {
    NON_SERIAL: createNonSerialSchema,
    SERIALIZED: createSerializedSchema,
    SOFTWARE: createSoftwareSchema,
    HARDWARE_ORDER_BASED: createHardwareOrderBasedSchema,
  };

  const validateProductForm = (values: ProductFormValues) => {
    if (!selectedProduct && !values.productType) {
      return { productType: "Select a product type" };
    }

    const schema = selectedProduct
      ? editProductSchema
      : CREATE_SCHEMA_BY_TYPE[values.productType as ProductType] ?? createNonSerialSchema;

    const result = schema.safeParse(values);
    if (result.success) return {};
    return result.error.issues.reduce(
      (errors: Record<string, string>, issue) => {
        const field = issue.path.join(".");
        if (!errors[field]) errors[field] = issue.message;
        return errors;
      },
      {} as Record<string, string>
    );
  };

  const handleFormSubmit = (values: ProductFormValues, helpers: FormikHelpers<ProductFormValues>) => {
    if (selectedProduct) {
      const updatePayload: UpdateProductPayload = {
        name: values.name.trim(),
        // Always sent ("" clears it) — the backend sanitizes it and derives the plain-text description.
        descriptionHtml: values.descriptionHtml,
        isActive: values.isActive,
      };
      if (selectedProduct.productType === "SERIALIZED") {
        // Price/dealer live on each unit — send only what the user changed, so units in stock with
        // their own differing prices aren't overwritten by an untouched field.
        const toAmount = (v: number | "") => (v === "" ? null : Number(v));
        if (toAmount(values.purchasePrice) !== toAmount(selectedProduct.purchasePrice ?? "")) {
          updatePayload.purchasePrice = toAmount(values.purchasePrice);
        }
        if (toAmount(values.sellingPrice) !== toAmount(selectedProduct.sellingPrice ?? "")) {
          updatePayload.sellingPrice = toAmount(values.sellingPrice);
        }
        const dealerId = values.dealerId === "" ? null : Number(values.dealerId);
        if (dealerId !== (selectedProduct.dealer?.id ?? null)) updatePayload.dealerId = dealerId;
      } else {
        // NON_SERIAL, SOFTWARE, and HARDWARE_ORDER_BASED all carry a Stock row for pricing.
        if (values.sellingPrice !== "") {
          updatePayload.sellingPrice = Number(values.sellingPrice);
        }
        if (selectedProduct.productType !== "SOFTWARE") {
          updatePayload.purchasePrice = values.purchasePrice === "" ? null : Number(values.purchasePrice);
          updatePayload.dealerId = values.dealerId === "" ? null : Number(values.dealerId);
          // Only stock-tracked types have a quantity; sent only when changed. The backend routes the
          // difference through inventoryService.adjustStock (can't go below reserved pcs).
          if (
            STOCK_TRACKED_PRODUCT_TYPES.includes(selectedProduct.productType) &&
            values.quantity !== "" &&
            Number(values.quantity) !== selectedProduct.currentStock
          ) {
            updatePayload.quantity = Number(values.quantity);
          }
        }
      }
      updateProductMutation.mutate(
        { id: selectedProduct.id, data: updatePayload },
        { onSettled: () => helpers.setSubmitting(false) }
      );
      return;
    }

    const basePayload = {
      name: values.name.trim(),
      descriptionHtml: values.descriptionHtml || undefined,
      productType: values.productType as ProductType,
    };

    let createPayload: CreateProductPayload;
    if (values.productType === "SERIALIZED") {
      createPayload = {
        ...basePayload,
        units: values.units
          .filter((u) => u.serialNumber.trim())
          .map((u) => ({
            serialNumber: u.serialNumber.trim(),
            purchasePrice: values.purchasePrice === "" ? undefined : Number(values.purchasePrice),
            sellingPrice: values.sellingPrice === "" ? undefined : Number(values.sellingPrice),
            dealerId: values.dealerId === "" ? undefined : Number(values.dealerId),
          })),
      };
    } else if (values.productType === "SOFTWARE") {
      // No quantity/purchasePrice/dealer at all — just the selling price.
      createPayload = {
        ...basePayload,
        sellingPrice: values.sellingPrice === "" ? undefined : Number(values.sellingPrice),
      };
    } else if (values.productType === "HARDWARE_ORDER_BASED") {
      // Deliberately never includes `quantity` — this type always starts at 0 stock and is
      // procured per order via Receive Stock, not pre-purchased in bulk at creation time.
      createPayload = {
        ...basePayload,
        purchasePrice: values.purchasePrice === "" ? undefined : Number(values.purchasePrice),
        sellingPrice: values.sellingPrice === "" ? undefined : Number(values.sellingPrice),
        dealerId: values.dealerId === "" ? undefined : Number(values.dealerId),
      };
    } else {
      createPayload = {
        ...basePayload,
        quantity: values.quantity === "" ? undefined : Number(values.quantity),
        purchasePrice: values.purchasePrice === "" ? undefined : Number(values.purchasePrice),
        sellingPrice: values.sellingPrice === "" ? undefined : Number(values.sellingPrice),
        dealerId: values.dealerId === "" ? undefined : Number(values.dealerId),
        purchaseDate: values.purchaseDate || undefined,
      };
    }

    createProductMutation.mutate(createPayload, { onSettled: () => helpers.setSubmitting(false) });
  };

  const handleDeleteSerialUnit = (unit: SerialUnitDetail) => {
    if (window.confirm(`Are you sure you want to delete serial number "${unit.serialNumber}"? This cannot be undone.`)) {
      deleteSerialUnitMutation.mutate(unit.id);
    }
  };

  const handleDelete = (product: ProductData) => {
    if (window.confirm(`Are you sure you want to deactivate "${product.name}"? It will no longer be sellable.`)) {
      deleteProductMutation.mutate(product.id);
    }
  };

  const isMutating = createProductMutation.isPending || updateProductMutation.isPending;

  return (
    <div className="space-y-6 p-6 bg-white rounded-xl shadow-md flex flex-col gap-6">
      {/* KPI Stats Overview */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm flex items-center gap-4">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-blue-50 text-[#3d6fe0]">
            <Package className="h-6 w-6" />
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Total Products</p>
            <h3 className="text-2xl font-bold text-slate-800 mt-0.5">{paginationMeta.total}</h3>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm flex items-center gap-4">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
            <PackageCheck className="h-6 w-6" />
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Active On This Page</p>
            <h3 className="text-2xl font-bold text-slate-800 mt-0.5">{productsList.filter((p) => p.isActive).length}</h3>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm flex items-center gap-4">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-purple-50 text-purple-600">
            <Boxes className="h-6 w-6" />
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Current View</p>
            <h3 className="text-2xl font-bold text-slate-800 mt-0.5">
              Page {paginationMeta.page} / {paginationMeta.totalPages}
            </h3>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-2xl flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border border-slate-200 bg-white p-4 shadow-sm">
        <Formik
          initialValues={{ search: "", productType: "", status: "active" }}
          validate={(values) => {
            const result = productFilterSchema.safeParse(values);
            return result.success ? {} : { search: result.error.issues[0]?.message };
          }}
          onSubmit={(values) => {
            setAppliedFilters((prev) => ({
              ...prev,
              search: values.search || undefined,
              productType: (values.productType || undefined) as ProductFilters["productType"],
              status: (values.status || undefined) as ProductFilters["status"],
              page: 1,
            }));
          }}
        >
          {({ resetForm }) => (
            <Form className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <FilterSync setAppliedFilters={setAppliedFilters} />

              <div className="relative flex-1 min-w-50 max-w-md">
                <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Field
                  name="search"
                  type="text"
                  placeholder="Search by name or description..."
                  className="w-full form-input pl-9"
                  component={FormikInput}
                />
              </div>

              <Field
                as="select"
                name="productType"
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-medium text-slate-700 focus:border-[#3d6fe0] focus:bg-white focus:outline-none cursor-pointer"
              >
                <option value="">All Types</option>
                {PRODUCT_PAGE_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Field>

              <Field
                as="select"
                name="status"
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-medium text-slate-700 focus:border-[#3d6fe0] focus:bg-white focus:outline-none cursor-pointer"
              >
                <option value="">All Statuses</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </Field>

              <button
                type="button"
                onClick={() => {
                  resetForm();
                  setAppliedFilters({ status: "active" });
                }}
                title="Reset filters"
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </Form>
          )}
        </Formik>

        <div className="flex flex-wrap items-center gap-2">
          {pagePermission.canRead && (
            <button
              type="button"
              onClick={() => setIsSerialLookupOpen(true)}
              title="Search by Serial Number"
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition-all"
            >
              <Barcode className="h-4 w-4" />
              <span>Serial Lookup</span>
            </button>
          )}

          {pagePermission.canRead && (
            <ExportDropdown
              filePrefix="products"
              fileName={productExportFileName}
              successMessage="Products exported successfully"
              onExport={productService.exportProducts}
              buttonClassName="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition-all disabled:opacity-60"
            />
          )}

          {pagePermission.canCreate && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#3d6fe0] px-4 py-2.5 text-xs font-semibold text-white shadow-md shadow-blue-500/20 hover:bg-[#3162d2] transition-all"
            >
              <Plus className="h-4 w-4" />
              <span>Add Product</span>
            </button>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        {!pagePermission.canRead ? (
          <div className="flex h-64 flex-col items-center justify-center text-slate-400 gap-2 px-6 text-center">
            <Lock className="h-8 w-8 text-slate-300" />
            <p className="text-sm font-semibold text-slate-600">You do not have permission to view products.</p>
            <p className="text-xs text-slate-400">Contact an administrator if you believe this is a mistake.</p>
          </div>
        ) : isLoading ? (
          <div className="flex h-64 items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#3d6fe0] border-t-transparent"></div>
          </div>
        ) : isError ? (
          <div className="flex h-64 flex-col items-center justify-center text-rose-500 gap-2 px-6 text-center">
            <AlertTriangle className="h-8 w-8" />
            <p className="text-sm font-semibold">
              {(error as ApiErrorLike)?.response?.data?.message || (error as ApiErrorLike)?.message || "Failed to load products"}
            </p>
          </div>
        ) : productsList.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center text-slate-400 gap-2 px-6 text-center">
            <Package className="h-10 w-10 text-slate-300" />
            <p className="text-sm font-medium text-slate-600">
              {hasNonDefaultFilters
                ? "No products match your filters."
                : "No products found."}
            </p>
            {hasNonDefaultFilters ? (
              <button
                type="button"
                onClick={() => setAppliedFilters({ status: "active" })}
                className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Filters
              </button>
            ) : (
              pagePermission.canCreate && (
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-[#3d6fe0] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#3162d2]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Product
                </button>
              )
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-600">
              <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-100">
                <tr>
                  <th className="px-4 py-3.5 whitespace-nowrap">Sr.</th>
                  <th className="px-4 py-3.5 whitespace-nowrap">Name</th>
                  <th className="px-4 py-3.5 whitespace-nowrap">Type</th>
                  <th className="px-4 py-3.5 whitespace-nowrap">Available</th>
                  <th className="hidden md:table-cell px-4 py-3.5 whitespace-nowrap">Purchase Price</th>
                  <th className="hidden md:table-cell px-4 py-3.5 whitespace-nowrap">Selling Price</th>
                  <th className="hidden lg:table-cell px-4 py-3.5 whitespace-nowrap">Dealer</th>
                  <th className="px-4 py-3.5 whitespace-nowrap">Status</th>
                  <th className="px-4 py-3.5 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-normal">
                {productsList.map((product, index) => (
                  <tr key={product.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="px-4 py-3.5 text-slate-400 font-medium whitespace-nowrap">
                      {(paginationMeta.page - 1) * paginationMeta.limit + index + 1}
                    </td>

                    <td className="px-4 py-3.5">
                      <div className="font-semibold text-slate-900 whitespace-nowrap">{product.name}</div>
                      {product.description && (
                        <div className="text-[11px] text-slate-400 max-w-xs truncate">{product.description}</div>
                      )}
                    </td>

                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border ${TYPE_BADGE_CLASS[product.productType]}`}>
                        {PRODUCT_TYPE_LABELS[product.productType]}
                      </span>
                    </td>

                    <td className="px-4 py-3.5 whitespace-nowrap">
                      {product.productType === "SOFTWARE" ? (
                        <div className="text-slate-400 italic">Not applicable</div>
                      ) : (
                        <>
                          <div className="font-semibold text-slate-800">{product.available} pcs</div>
                          {!!product.reserved && product.reserved > 0 && (
                            <div className="text-[11px] text-slate-400">{product.reserved} reserved</div>
                          )}
                        </>
                      )}
                    </td>

                    {/* For SERIALIZED, the backend already resolves these to the most recently
                        received unit's price (individual units can still vary — see unit detail
                        in the View modal) rather than a per-unit value that can't fit one cell. */}
                    <td className="hidden md:table-cell px-4 py-3.5 whitespace-nowrap">{formatCurrency(product.purchasePrice)}</td>
                    <td className="hidden md:table-cell px-4 py-3.5 whitespace-nowrap">{formatCurrency(product.sellingPrice)}</td>
                    <td className="hidden lg:table-cell px-4 py-3.5 whitespace-nowrap">
                      {STOCK_TRACKED_PRODUCT_TYPES.includes(product.productType) ? product.dealer?.name || "—" : "—"}
                    </td>

                    <td className="px-4 py-3.5 whitespace-nowrap">
                      {product.isActive ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 border border-emerald-200">
                          Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700 border border-rose-200">
                          Inactive
                        </span>
                      )}
                    </td>

                    <td className="px-4 py-3.5 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => openDetailModal(product)}
                          title={product.productType === "SERIALIZED" ? "View Units" : "View Product Details"}
                          className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 transition"
                        >
                          <Eye className="h-4 w-4" />
                        </button>

                        {product.isActive && (
                          <button
                            type="button"
                            onClick={() => setShareProduct(product)}
                            title="Share Product"
                            className="rounded p-1 text-emerald-600 hover:bg-emerald-50 transition"
                          >
                            <Share2 className="h-4 w-4" />
                          </button>
                        )}

                        {pagePermission.canUpdate && (
                          <button
                            type="button"
                            onClick={() => openEditModal(product)}
                            title="Edit Product"
                            className="rounded p-1 text-blue-600 hover:bg-blue-50 transition"
                          >
                            <Edit2 className="h-4 w-4" />
                          </button>
                        )}

                        {pagePermission.canCreate && product.isActive && product.productType !== "SOFTWARE" && (
                          <button
                            type="button"
                            onClick={() => setReceiveStockProduct(product)}
                            title="Receive Stock"
                            className="rounded p-1 text-emerald-600 hover:bg-emerald-50 transition"
                          >
                            <Boxes className="h-4 w-4" />
                          </button>
                        )}

                        {pagePermission.canDelete && (
                          <button
                            type="button"
                            onClick={() => handleDelete(product)}
                            disabled={!product.isActive}
                            title={product.isActive ? "Deactivate Product" : "Product is already inactive"}
                            className="rounded p-1 text-rose-500 hover:bg-rose-50 transition disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {pagePermission.canRead && !isLoading && !isError && productsList.length > 0 && (
          <div className="flex flex-col gap-3 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
            <span>
              Page {paginationMeta.page} of {paginationMeta.totalPages} · {paginationMeta.total} total products
              {isFetching && <span className="ml-2 text-slate-400">(refreshing…)</span>}
            </span>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-slate-500">
                Rows:
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setAppliedFilters((prev) => ({ ...prev, page: 1 }));
                  }}
                  className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs focus:border-[#3d6fe0] focus:outline-none"
                >
                  {PAGE_SIZE_OPTIONS.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={paginationMeta.page <= 1}
                  onClick={() => setAppliedFilters((prev) => ({ ...prev, page: Math.max(1, paginationMeta.page - 1) }))}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={paginationMeta.page >= paginationMeta.totalPages}
                  onClick={() =>
                    setAppliedFilters((prev) => ({ ...prev, page: Math.min(paginationMeta.totalPages, paginationMeta.page + 1) }))
                  }
                  className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* CREATE / EDIT PRODUCT MODAL */}
      {isFormModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/40 backdrop-blur-sm"
          onClick={(e) => { if (e.target === e.currentTarget) closeFormModal(); }}
        >
          <div className="w-full max-w-2xl rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900">{selectedProduct ? "Edit Product" : "Add New Product"}</h3>
                <p className="text-xs text-slate-500">
                  {selectedProduct
                    ? "Product type cannot be changed after creation."
                    : "Choose the inventory behavior for this product carefully — it cannot be changed later."}
                </p>
              </div>
              <button
                type="button"
                onClick={closeFormModal}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
              >
                <XCircle className="h-5 w-5" />
              </button>
            </div>

            <Formik<ProductFormValues>
              initialValues={
                selectedProduct
                  ? {
                      ...EMPTY_FORM_VALUES,
                      name: selectedProduct.name || "",
                      description: selectedProduct.description || "",
                      descriptionHtml: productDescriptionHtml(selectedProduct),
                      productType: selectedProduct.productType,
                      isActive: selectedProduct.isActive ?? true,
                      quantity: selectedProduct.currentStock ?? "",
                      purchasePrice: selectedProduct.purchasePrice ?? "",
                      sellingPrice: selectedProduct.sellingPrice ?? "",
                      dealerId: selectedProduct.dealer?.id ?? "",
                    }
                  : EMPTY_FORM_VALUES
              }
              enableReinitialize
              validate={validateProductForm}
              onSubmit={handleFormSubmit}
            >
              {({ values, errors, setFieldValue, isSubmitting }) => (
                <>
                  <Form className="mt-5 space-y-4">
                    <Field name="name" label="Product Name *" placeholder="e.g. THINKCAR Diagnostic Tool" component={FormikInput} />
                    <ProductDescriptionField key={selectedProduct?.id ?? "new"} />

                    {/* Photo is saved immediately (its own upload request), independent of this form's Save. */}
                    {selectedProduct ? (
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Product Photos</label>
                        <div className="max-w-xs">
                          <ProductImageUpload
                            key={selectedProduct.id}
                            productId={selectedProduct.id}
                            images={selectedProduct.images}
                            productName={selectedProduct.name}
                            canEdit={pagePermission.canUpdate}
                          />
                        </div>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-400">You can add up to 4 product photos after saving, from Edit or Share.</p>
                    )}

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Product Type *</label>
                      <select
                        value={values.productType}
                        disabled={Boolean(selectedProduct)}
                        onChange={(e) => setFieldValue("productType", e.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        <option value="">-- Select Product Type --</option>
                        {PRODUCT_PAGE_TYPE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    {!selectedProduct && values.productType === "NON_SERIAL" && (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                        <p className="text-xs font-semibold text-slate-600">Initial Stock</p>
                        <div className="grid grid-cols-2 gap-3">
                          <Field name="quantity" type="number" label="Quantity" placeholder="0" component={FormikInput} />
                          <Field name="purchasePrice" type="number" label="Purchase Price" placeholder="0.00" component={FormikInput} />
                          <Field name="sellingPrice" type="number" label="Selling Price" placeholder="0.00" component={FormikInput} />
                          <div>
                            <label className="block text-xs font-semibold text-slate-700 mb-1">Purchase Date</label>
                            <input
                              type="date"
                              value={values.purchaseDate}
                              onChange={(e) => setFieldValue("purchaseDate", e.target.value)}
                              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:outline-none"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">Dealer / Supplier</label>
                          <div className="flex gap-2">
                            <select
                              value={values.dealerId}
                              onChange={(e) => setFieldValue("dealerId", e.target.value ? Number(e.target.value) : "")}
                              className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:outline-none"
                            >
                              <option value="">-- No dealer --</option>
                              {dealers.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() => setDealerQuickAdd({ open: true, mode: "create", target: "product", dealerId: null })}
                              title="Add new dealer"
                              className="rounded-lg border border-slate-200 px-2 text-slate-500 hover:bg-slate-100"
                            >
                              <PlusCircle className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {!selectedProduct && values.productType === "SOFTWARE" && (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                        <p className="text-xs text-slate-500">
                          Software has no physical stock — it's fulfilled via installation/service, not shipped. Just set a selling price.
                        </p>
                        <Field name="sellingPrice" type="number" label="Selling Price" placeholder="0.00" component={FormikInput} />
                      </div>
                    )}

                    {!selectedProduct && values.productType === "HARDWARE_ORDER_BASED" && (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                        <p className="text-xs text-slate-500">
                          This hardware isn't kept in warehouse stock — it's arranged/purchased per sale. It starts with 0 stock; use
                          "Receive Stock" once you've bought it for a specific order.
                        </p>
                        <div className="grid grid-cols-2 gap-3">
                          <Field name="purchasePrice" type="number" label="Purchase Price" placeholder="0.00" component={FormikInput} />
                          <Field name="sellingPrice" type="number" label="Selling Price" placeholder="0.00" component={FormikInput} />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">Dealer / Supplier</label>
                          <div className="flex gap-2">
                            <select
                              value={values.dealerId}
                              onChange={(e) => setFieldValue("dealerId", e.target.value ? Number(e.target.value) : "")}
                              className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:outline-none"
                            >
                              <option value="">-- No dealer --</option>
                              {dealers.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() => setDealerQuickAdd({ open: true, mode: "create", target: "product", dealerId: null })}
                              title="Add new dealer"
                              className="rounded-lg border border-slate-200 px-2 text-slate-500 hover:bg-slate-100"
                            >
                              <PlusCircle className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {!selectedProduct && values.productType === "SERIALIZED" && (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                        <p className="text-xs font-semibold text-slate-600">Serial Units (optional — you can also add these later)</p>
                        <div className="rounded-lg bg-white border border-slate-200 p-3 space-y-2">
                          <div className="grid grid-cols-3 gap-2">
                            <div>
                              <label className="block text-xs font-semibold text-slate-700 mb-1">Quantity</label>
                              <div className="flex gap-1.5">
                                <input
                                  type="number"
                                  min={0}
                                  value={values.quantity}
                                  placeholder="0"
                                  onChange={(e) => setFieldValue("quantity", parseQuantityInput(e.target.value))}
                                  className="w-full min-w-0 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
                                />
                                <button
                                  type="button"
                                  disabled={values.quantity === ""}
                                  onClick={() => {
                                    const result = confirmGenerateSerialUnits(values.units, values.quantity);
                                    if (result !== null) setFieldValue("units", result);
                                  }}
                                  className="shrink-0 rounded-lg bg-[#3d6fe0] px-2.5 text-[11px] font-semibold text-white hover:bg-[#3162d2] disabled:opacity-40 disabled:cursor-not-allowed transition"
                                >
                                  Confirm
                                </button>
                              </div>
                              {errors.quantity && <p className="mt-1 text-[11px] text-rose-500">{errors.quantity}</p>}
                            </div>
                            <Field name="purchasePrice" type="number" label="Purchase Price" placeholder="0.00" component={FormikInput} />
                            <Field name="sellingPrice" type="number" label="Selling Price" placeholder="0.00" component={FormikInput} />
                          </div>
                          <div>
                            <label className="block text-xs font-semibold text-slate-700 mb-1">Dealer / Supplier</label>
                            <div className="flex gap-2">
                              <select
                                value={values.dealerId}
                                onChange={(e) => setFieldValue("dealerId", e.target.value ? Number(e.target.value) : "")}
                                className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
                              >
                                <option value="">-- No dealer --</option>
                                {dealers.map((d) => (
                                  <option key={d.id} value={d.id}>
                                    {d.name}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() => setDealerQuickAdd({ open: true, mode: "create", target: "product", dealerId: null })}
                                title="Add new dealer"
                                className="rounded-lg border border-slate-200 px-2 text-slate-500 hover:bg-slate-100"
                              >
                                <PlusCircle className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        </div>
                        <div className="space-y-2">
                          <p className="text-xs font-semibold text-slate-600">
                            Serial Numbers {values.units.length > 0 && `(${values.units.length})`}
                          </p>
                          {values.units.length > 0 && (
                            <p className="text-[11px] text-slate-400">
                              Scan each unit's barcode — the field fills in and focus jumps to the next one automatically.
                            </p>
                          )}
                          <SerialUnitsInput units={values.units} onChange={(units) => setFieldValue("units", units)} />
                          {typeof errors.units === "string" && <p className="text-[11px] text-rose-500">{errors.units}</p>}
                        </div>
                      </div>
                    )}

                    {selectedProduct && STOCK_TRACKED_PRODUCT_TYPES.includes(selectedProduct.productType) && (
                      <>
                        <div className="grid grid-cols-2 gap-3">
                          <Field
                            name="quantity"
                            type="number"
                            label="Quantity"
                            placeholder="0"
                            // Direct correction (e.g. stock-take) — recorded as an ADJUSTMENT, not a
                            // dated purchase batch; use Restock for new purchases.
                            component={FormikInput}
                          />
                          <Field name="purchasePrice" type="number" label="Purchase Price" placeholder="0.00" component={FormikInput} />
                          <Field name="sellingPrice" type="number" label="Selling Price" placeholder="0.00" component={FormikInput} />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">Dealer / Supplier</label>
                          <div className="flex gap-2">
                            <select
                              value={values.dealerId}
                              onChange={(e) => setFieldValue("dealerId", e.target.value ? Number(e.target.value) : "")}
                              className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:outline-none"
                            >
                              <option value="">-- No dealer --</option>
                              {dealers.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() => {
                                const selectedDealerId = values.dealerId === "" ? null : Number(values.dealerId);
                                if (selectedDealerId) {
                                  setDealerQuickAdd({ open: true, mode: "edit", target: "product", dealerId: selectedDealerId });
                                  return;
                                }
                                setDealerQuickAdd({ open: true, mode: "create", target: "product", dealerId: null });
                              }}
                              className="rounded-lg border border-slate-200 px-2 text-slate-500 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
                              title={values.dealerId ? "Edit selected dealer" : "Add a dealer"}
                            >
                              {values.dealerId ? "Edit" : "Add"}
                            </button>
                          </div>
                        </div>
                      </>
                    )}

                    {selectedProduct && selectedProduct.productType === "SERIALIZED" && (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                        <p className="text-[11px] text-slate-500">
                          Shown from the latest received unit. Changes apply to all units still in stock — sold units keep their own values.
                        </p>
                        <div className="grid grid-cols-2 gap-3">
                          <Field name="purchasePrice" type="number" label="Purchase Price" placeholder="0.00" component={FormikInput} />
                          <Field name="sellingPrice" type="number" label="Selling Price" placeholder="0.00" component={FormikInput} />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">Dealer / Supplier</label>
                          <div className="flex gap-2">
                            <select
                              value={values.dealerId}
                              onChange={(e) => setFieldValue("dealerId", e.target.value ? Number(e.target.value) : "")}
                              className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:outline-none"
                            >
                              <option value="">-- No dealer --</option>
                              {dealers.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() => setDealerQuickAdd({ open: true, mode: "create", target: "product", dealerId: null })}
                              title="Add new dealer"
                              className="rounded-lg border border-slate-200 px-2 text-slate-500 hover:bg-slate-100"
                            >
                              <PlusCircle className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {selectedProduct && selectedProduct.productType === "SOFTWARE" && (
                      <Field name="sellingPrice" type="number" label="Selling Price" placeholder="0.00" component={FormikInput} />
                    )}

                    {selectedProduct && (
                      <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                        <input
                          type="checkbox"
                          checked={values.isActive}
                          onChange={(e) => setFieldValue("isActive", e.target.checked)}
                          className="h-4 w-4 rounded border-slate-300 text-[#3d6fe0] focus:ring-[#3d6fe0]"
                        />
                        Active (available for sale)
                      </label>
                    )}

                    <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => setIsPreviewOpen(true)}
                        className="mr-auto inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-[#3d6fe0] hover:bg-slate-50 transition"
                      >
                        <Eye className="h-3.5 w-3.5" /> Preview
                      </button>
                      <button
                        type="button"
                        onClick={closeFormModal}
                        className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={isSubmitting || isMutating}
                        className="rounded-lg bg-[#3d6fe0] px-5 py-2 text-xs font-semibold text-white shadow hover:bg-[#3162d2] disabled:opacity-50 transition"
                      >
                        {isSubmitting || isMutating ? "Saving..." : selectedProduct ? "Update Product" : "Create Product"}
                      </button>
                    </div>
                  </Form>

                  {isPreviewOpen && (
                    <ProductPreviewModal
                      product={{
                        name: values.name.trim(),
                        sellingPrice: values.sellingPrice !== "" && Number(values.sellingPrice) > 0 ? Number(values.sellingPrice) : null,
                        descriptionHtml: values.descriptionHtml || null,
                      }}
                      productId={selectedProduct?.id}
                      images={selectedProduct?.images}
                      onClose={() => setIsPreviewOpen(false)}
                    />
                  )}

                  <QuickAddDealerModal
                    key={dealerQuickAdd.open ? `open-${dealerQuickAdd.mode}-${dealerQuickAdd.target}-${dealerQuickAdd.dealerId ?? "new"}` : "closed"}
                    isOpen={dealerQuickAdd.open}
                    mode={dealerQuickAdd.mode}
                    dealerId={dealerQuickAdd.dealerId ?? undefined}
                    onClose={() => setDealerQuickAdd({ open: false, mode: "create", target: null, dealerId: null })}
                    onCreated={(dealer) => {
                      if (dealerQuickAdd.target === "product") {
                        setFieldValue("dealerId", dealer.id);
                      }
                    }}
                  />
                </>
              )}
            </Formik>
          </div>
        </div>
      )}

      {/* PRODUCT DETAILS MODAL */}
      {detailProductId !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/40 backdrop-blur-sm"
          onClick={(e) => { if (e.target === e.currentTarget) closeDetailModal(); }}
        >
          <div className="w-full max-w-3xl rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 max-h-[90vh] overflow-y-auto">
            {isDetailLoading || !detailProduct ? (
              <div className="flex h-40 items-center justify-center">
                <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#3d6fe0] border-t-transparent"></div>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between border-b border-slate-100 pb-4">
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">{detailProduct.name}</h3>
                    <div className="flex items-center gap-2 mt-1">
                      <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border ${TYPE_BADGE_CLASS[detailProduct.productType]}`}>
                        {PRODUCT_TYPE_LABELS[detailProduct.productType]}
                      </span>
                      {detailProduct.isActive ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 border border-emerald-200">
                          Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700 border border-rose-200">
                          Inactive
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    {detailProduct.isActive && (
                      <button
                        type="button"
                        onClick={() => setShareProduct(detailProduct)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 transition"
                      >
                        <Share2 className="h-3.5 w-3.5" /> Share
                      </button>
                    )}
                    <button type="button" onClick={closeDetailModal} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition">
                      <XCircle className="h-5 w-5" />
                    </button>
                  </div>
                </div>

                <div className="mt-5 space-y-4 text-xs">
                  {detailProduct.hasImage && (
                    <div className="mx-auto w-full max-w-sm">
                      <ProductImageUpload
                        key={detailProduct.id}
                        productId={detailProduct.id}
                        images={detailProduct.images}
                        productName={detailProduct.name}
                        canEdit={false}
                      />
                    </div>
                  )}
                  <div className="rounded-xl bg-slate-50 p-4 border border-slate-100 space-y-3">
                    <div>
                      <span className="text-slate-400 font-medium flex items-center gap-1">
                        <Tag className="h-3 w-3" /> Description
                      </span>
                      {/* Long descriptions scroll inside their own box instead of stretching the modal. */}
                      <RichTextContent
                        html={detailProduct.descriptionHtml}
                        text={detailProduct.description}
                        emptyText="No description provided"
                        className="mt-1 max-h-72 overflow-y-auto text-xs"
                      />
                    </div>
                    <div>
                      <span className="text-slate-400 font-medium block">Created On</span>
                      <span className="text-slate-800 font-semibold">
                        {detailProduct.createdAt ? formatDisplayDate(detailProduct.createdAt) : "—"}
                      </span>
                    </div>
                  </div>

                  {detailProduct.productType === "SOFTWARE" ? (
                    <div className="rounded-xl bg-slate-50 p-4 border border-slate-100">
                      <div className="text-center">
                        <div className="text-lg font-bold text-slate-800">{formatCurrency(detailProduct.sellingPrice)}</div>
                        <div className="text-[11px] text-slate-400">Selling Price</div>
                      </div>
                      <p className="mt-3 text-center text-slate-400 italic">
                        No physical stock — fulfilled via installation/update/service, not shipped.
                      </p>
                    </div>
                  ) : STOCK_TRACKED_PRODUCT_TYPES.includes(detailProduct.productType) ? (
                    <div className="rounded-xl bg-slate-50 p-4 border border-slate-100">
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-center">
                        <div>
                          <div className="text-lg font-bold text-slate-800">{detailProduct.available}</div>
                          <div className="text-[11px] text-slate-400">Available</div>
                        </div>
                        <div>
                          <div className="text-lg font-bold text-amber-600">{detailProduct.reserved}</div>
                          <div className="text-[11px] text-slate-400">Reserved</div>
                        </div>
                        <div>
                          <div className="text-lg font-bold text-slate-800">{formatCurrency(detailProduct.purchasePrice)}</div>
                          <div className="text-[11px] text-slate-400">Purchase Price</div>
                        </div>
                        <div>
                          <div className="text-lg font-bold text-slate-800">{formatCurrency(detailProduct.sellingPrice)}</div>
                          <div className="text-[11px] text-slate-400">Selling Price</div>
                        </div>
                      </div>
                      <div className="mt-3 text-center text-slate-500">Dealer: {detailProduct.dealer?.name || "—"}</div>
                      {detailProduct.productType === "HARDWARE_ORDER_BASED" && (
                        <p className="mt-3 text-center text-slate-400 italic">
                          Not kept in warehouse stock — arranged/purchased per order via Receive Stock.
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-xl bg-slate-50 p-4 border border-slate-100">
                      <div className="grid grid-cols-3 gap-3 text-center">
                        <div>
                          <div className="text-lg font-bold text-emerald-600">{detailProduct.available}</div>
                          <div className="text-[11px] text-slate-400">Available</div>
                        </div>
                        <div>
                          <div className="text-lg font-bold text-amber-600">{detailProduct.reserved}</div>
                          <div className="text-[11px] text-slate-400">Reserved</div>
                        </div>
                        <div>
                          <div className="text-lg font-bold text-blue-600">{detailProduct.sold ?? 0}</div>
                          <div className="text-[11px] text-slate-400">Sold</div>
                        </div>
                      </div>
                      {detailProduct.waitingForSerial && detailProduct.waitingForSerial.length > 0 && (
                        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                          <div className="font-semibold">
                            Kept for sales waiting for serial selection in Courier (not counted as Available):
                          </div>
                          <ul className="mt-1 space-y-0.5">
                            {detailProduct.waitingForSerial.map((l) => (
                              <li key={l.saleItemId}>
                                {l.customerName || "—"}
                                {l.invoiceNumber ? ` (${l.invoiceNumber})` : ""} — {l.quantity} pc
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}

                  {STOCK_TRACKED_PRODUCT_TYPES.includes(detailProduct.productType) && (
                    <div className="rounded-xl bg-slate-50 p-4 border border-slate-100">
                      <div className="flex items-center gap-2 text-slate-500 font-medium mb-2">
                        <Receipt className="h-3.5 w-3.5" /> Purchase History
                      </div>
                      {!detailProduct.purchases || detailProduct.purchases.length === 0 ? (
                        <p className="text-slate-400">No purchases recorded yet.</p>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-[11px]">
                            <thead className="text-slate-400 uppercase tracking-wide">
                              <tr>
                                <th className="py-1.5 pr-3 whitespace-nowrap">Sr. No.</th>
                                <th className="py-1.5 pr-3 whitespace-nowrap">Purchase Date</th>
                                <th className="py-1.5 pr-3 whitespace-nowrap">Quantity</th>
                                <th className="py-1.5 pr-3 whitespace-nowrap">Purchase Amount</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200">
                              {detailProduct.purchases.map((p, idx) => (
                                <tr key={p.id}>
                                  <td className="py-1.5 pr-3 whitespace-nowrap">{idx + 1}</td>
                                  <td className="py-1.5 pr-3 whitespace-nowrap">
                                    {p.purchaseDate ? formatDisplayDate(p.purchaseDate) : "—"}
                                  </td>
                                  <td className="py-1.5 pr-3 whitespace-nowrap">{p.quantity}</td>
                                  <td className="py-1.5 pr-3 whitespace-nowrap">{formatCurrency(p.purchaseAmount)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}

                  {detailProduct.productType === "SERIALIZED" && (
                    <div className="rounded-xl bg-slate-50 p-4 border border-slate-100">
                      <div className="flex items-center justify-between gap-3 mb-2">
                        <div className="flex items-center gap-2 text-slate-500 font-medium">
                          <Barcode className="h-3.5 w-3.5" /> Serial Units {detailProduct.units && detailProduct.units.length > 0 && `(${detailProduct.units.length})`}
                        </div>
                        <button
                          type="button"
                          onClick={() => setHistoricalSerialsProduct(detailProduct)}
                          className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-white transition"
                        >
                          + Add Historical
                        </button>
                        {detailProduct.units && detailProduct.units.length > 0 && (
                          <div className="relative w-full max-w-56">
                            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                            <input
                              type="text"
                              value={unitSearchQuery}
                              onChange={(e) => setUnitSearchQuery(e.target.value)}
                              placeholder="Search serial number..."
                              className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-2.5 py-1.5 text-[11px] text-slate-900 focus:border-[#3d6fe0] focus:outline-none font-mono"
                            />
                          </div>
                        )}
                      </div>
                      {!detailProduct.units || detailProduct.units.length === 0 ? (
                        <p className="text-slate-400">No serial units received yet.</p>
                      ) : (
                        (() => {
                          const filteredUnits = detailProduct.units.filter((u) =>
                            u.serialNumber.toLowerCase().includes(unitSearchQuery.trim().toLowerCase())
                          );
                          return filteredUnits.length === 0 ? (
                            <p className="text-slate-400">No serial unit matching "{unitSearchQuery}" was found.</p>
                          ) : (
                            <div className="max-h-96 overflow-y-auto overflow-x-auto">
                              <table className="w-full text-left text-[11px]">
                                <thead className="text-slate-400 uppercase tracking-wide sticky top-0 bg-slate-50">
                                  <tr>
                                    <th className="py-1.5 pr-3 whitespace-nowrap">Sr. No.</th>
                                    <th className="py-1.5 pr-3 whitespace-nowrap">Serial No.</th>
                                    <th className="py-1.5 pr-3 whitespace-nowrap">Purchase Date</th>
                                    <th className="py-1.5 pr-3 whitespace-nowrap">Purchase Amount</th>
                                    <th className="py-1.5 pr-3 whitespace-nowrap">Dealer</th>
                                    <th className="py-1.5 pr-3 whitespace-nowrap">Status</th>
                                    <th className="py-1.5 pr-3 whitespace-nowrap">Customer Name</th>
                                    <th className="py-1.5 pr-3 whitespace-nowrap">Selling Date</th>
                                    <th className="py-1.5 pr-3 whitespace-nowrap">Selling Amount</th>
                                    {(pagePermission.canUpdate || pagePermission.canDelete) && (
                                      <th className="py-1.5 pr-3 whitespace-nowrap text-right">Actions</th>
                                    )}
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200">
                                  {filteredUnits.map((u, idx) => {
                                    const isSold = u.status === "SOLD";
                                    // Mirrors inventory.service.js#deleteSerialUnit — units ever tied to a sale can't be deleted.
                                    const canDeleteUnit = !["RESERVED", "SOLD", "RETURNED"].includes(u.status);
                                    return (
                                      <tr key={u.id}>
                                        <td className="py-1.5 pr-3 whitespace-nowrap">{idx + 1}</td>
                                        <td className="py-1.5 pr-3 font-mono text-slate-700 whitespace-nowrap">{u.serialNumber}</td>
                                        <td className="py-1.5 pr-3 whitespace-nowrap">{u.purchaseDate ? formatDisplayDate(u.purchaseDate) : "—"}</td>
                                        <td className="py-1.5 pr-3 whitespace-nowrap">{formatCurrency(u.purchasePrice)}</td>
                                        <td className="py-1.5 pr-3 whitespace-nowrap">{u.dealer?.name || "—"}</td>
                                        <td className="py-1.5 pr-3 whitespace-nowrap">
                                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold border ${SERIAL_STATUS_BADGE_CLASS[u.status]}`}>
                                            {u.status}
                                          </span>
                                          {u.autoPicked && (
                                            <span className="ml-1 inline-flex items-center gap-1">
                                              <AutoPickedBadge compact />
                                              {u.saleId && (
                                                <button type="button" onClick={() => setReviewSerialSaleId(u.saleId ?? null)} className="text-[10px] font-semibold text-amber-800 underline hover:text-amber-900">
                                                  Review
                                                </button>
                                              )}
                                            </span>
                                          )}
                                        </td>
                                        <td className="py-1.5 pr-3 whitespace-nowrap">
                                          {isSold || u.status === "RESERVED" ? (
                                            u.customerName || "—"
                                          ) : (
                                            <span className="italic text-slate-400">Not Assigned</span>
                                          )}
                                        </td>
                                        <td className="py-1.5 pr-3 whitespace-nowrap">
                                          {isSold ? (
                                            u.sellingDate ? formatDisplayDate(u.sellingDate) : "—"
                                          ) : (
                                            <span className="italic text-slate-400">Not Sold</span>
                                          )}
                                        </td>
                                        <td className="py-1.5 pr-3 whitespace-nowrap">
                                          {isSold ? formatCurrency(u.sellingPrice) : <span className="italic text-slate-400">Not Sold</span>}
                                        </td>
                                        {(pagePermission.canUpdate || pagePermission.canDelete) && (
                                          <td className="py-1.5 pr-3 whitespace-nowrap">
                                            <div className="flex items-center justify-end gap-1">
                                              {pagePermission.canUpdate && (
                                                <button
                                                  type="button"
                                                  onClick={() => setEditingSerialUnit(u)}
                                                  title="Edit Serial Unit"
                                                  className="rounded p-1 text-blue-600 hover:bg-blue-50 transition"
                                                >
                                                  <Edit2 className="h-3.5 w-3.5" />
                                                </button>
                                              )}
                                              {pagePermission.canDelete && (
                                                <button
                                                  type="button"
                                                  onClick={() => handleDeleteSerialUnit(u)}
                                                  disabled={!canDeleteUnit || deleteSerialUnitMutation.isPending}
                                                  title={canDeleteUnit ? "Delete Serial Unit" : `A ${u.status} unit cannot be deleted`}
                                                  className="rounded p-1 text-rose-500 hover:bg-rose-50 transition disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                                                >
                                                  <Trash2 className="h-3.5 w-3.5" />
                                                </button>
                                              )}
                                            </div>
                                          </td>
                                        )}
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          );
                        })()
                      )}
                    </div>
                  )}
                </div>

                <div className="mt-6 flex justify-end">
                  <button
                    type="button"
                    onClick={closeDetailModal}
                    className="rounded-lg bg-slate-800 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-900 transition"
                  >
                    Close
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {receiveStockProduct && (
        <ReceiveStockModal
          product={receiveStockProduct}
          dealers={dealers}
          onClose={() => setReceiveStockProduct(null)}
        />
      )}

      {historicalSerialsProduct && (
        <AddHistoricalSerialsModal
          product={historicalSerialsProduct}
          onClose={() => setHistoricalSerialsProduct(null)}
        />
      )}

      {editingSerialUnit && detailProductId !== null && (
        <EditSerialUnitModal
          unit={editingSerialUnit}
          productId={detailProductId}
          dealers={dealers}
          onClose={() => setEditingSerialUnit(null)}
        />
      )}

      {isSerialLookupOpen && <SerialLookupModal onClose={() => setIsSerialLookupOpen(false)} />}
      {reviewSerialSaleId !== null && <SerialReviewModal saleId={reviewSerialSaleId} onClose={() => setReviewSerialSaleId(null)} />}

      {shareProduct && (
        <ProductShareModal
          product={shareProduct}
          canEditImage={pagePermission.canUpdate}
          onImageChange={(images) => setShareProduct((p) => (p ? { ...p, images, hasImage: images.length > 0 } : p))}
          onPublishChange={(state) => setShareProduct((p) => (p ? { ...p, ...state } : p))}
          onClose={() => setShareProduct(null)}
        />
      )}
    </div>
  );
};

export default Products;
