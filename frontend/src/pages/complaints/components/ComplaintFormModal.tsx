import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Field, Form, Formik } from "formik";
import toast from "react-hot-toast";
import { Check, MessageSquareWarning, Search as SearchIcon, X } from "lucide-react";
import complaintService, { type ComplaintData, type CustomerLookup, type ProductLookup } from "@/services/complaint.service";
import FormikInput from "@/shared/components/formik-fields/FormikInput";
import FormikPhoneInput from "@/shared/components/formik-fields/FormikPhoneInput";
import {
  COMPLAINT_CATEGORIES,
  COMPLAINT_CATEGORY_META,
  COMPLAINT_PRIORITIES,
  COMPLAINT_PRIORITY_META,
  complaintRef,
  type ComplaintCategory,
  type ComplaintPriority,
} from "@/shared/constants/complaint";
import { complaintEntrySchema, type ComplaintEntryFormValues } from "@/validation/complaint.validation";
import { formatPhoneDisplay, normalizePhoneDigits } from "@/shared/utils/phone";
import LookupAutocomplete from "./LookupAutocomplete";
import { UserAvatar } from "./ComplaintBadges";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

interface ComplaintFormModalProps {
  /** null = logging a new complaint */
  complaint: ComplaintData | null;
  onClose: () => void;
}

const ComplaintFormModal = ({ complaint, onClose }: ComplaintFormModalProps) => {
  const queryClient = useQueryClient();
  const isEdit = !!complaint;
  const [assigneeSearch, setAssigneeSearch] = useState("");

  const { data: usersResp, isLoading: usersLoading } = useQuery({
    queryKey: ["complaint-assignees"],
    queryFn: () => complaintService.getAssignableUsers(),
  });
  const users = useMemo(() => usersResp?.data?.data ?? [], [usersResp]);
  const filteredUsers = useMemo(() => {
    const term = assigneeSearch.trim().toLowerCase();
    if (!term) return users;
    return users.filter((u) => u.name.toLowerCase().includes(term) || (u.role || "").toLowerCase().includes(term));
  }, [users, assigneeSearch]);

  const initialValues: ComplaintEntryFormValues = {
    customerId: complaint?.customerId ?? "",
    customerName: complaint?.customerName ?? "",
    customerPhone: normalizePhoneDigits(complaint?.customerPhone).slice(-10),
    productId: complaint?.productId ?? "",
    productName: complaint?.productName ?? "",
    category: complaint?.category ?? "SOFTWARE_INSTALLATION",
    priority: complaint?.priority ?? "MEDIUM",
    reason: complaint?.reason ?? "",
    assigneeIds: complaint?.assigneeIds ?? [],
  };

  const saveMutation = useMutation({
    mutationFn: (values: ComplaintEntryFormValues) => {
      const payload = {
        customerId: values.customerId ? Number(values.customerId) : null,
        customerName: values.customerName.trim(),
        customerPhone: values.customerPhone || null,
        productId: values.productId ? Number(values.productId) : null,
        productName: values.productId ? null : values.productName.trim() || null,
        category: values.category as ComplaintCategory,
        priority: values.priority as ComplaintPriority,
        reason: values.reason.trim(),
        assigneeIds: values.assigneeIds,
      };
      return isEdit ? complaintService.updateComplaint(complaint!.id, payload) : complaintService.createComplaint(payload);
    },
    onSuccess: (res) => {
      toast.success(res.data?.message || (isEdit ? "Complaint updated" : "Complaint logged"));
      queryClient.invalidateQueries({ queryKey: ["complaints"] });
      queryClient.invalidateQueries({ queryKey: ["complaint-stats"] });
      queryClient.invalidateQueries({ queryKey: ["complaint-detail"] });
      onClose();
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to save complaint");
    },
  });

  const validate = (values: ComplaintEntryFormValues) => {
    const result = complaintEntrySchema.safeParse(values);
    const errors: Partial<Record<keyof ComplaintEntryFormValues, string>> = {};
    if (!result.success) {
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof ComplaintEntryFormValues;
        if (!errors[key]) errors[key] = issue.message;
      }
    }
    return errors;
  };

  return (
    <div
      className="cmp-backdrop fixed inset-0 z-70 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="cmp-pop flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="relative shrink-0 border-b border-slate-100 bg-white px-6 py-4">
          <div className="relative flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-[#3d6fe0] ring-1 ring-blue-100">
                <MessageSquareWarning className="h-5 w-5" />
              </span>
              <div>
                <h3 className="text-base font-bold leading-tight text-slate-900">{isEdit ? `Edit ${complaintRef(complaint!.id)}` : "Log a Complaint"}</h3>
                <p className="text-xs text-slate-500">
                  {isEdit ? "Update details or reallocate to someone else." : "The allocated employee is notified instantly."}
                </p>
              </div>
            </div>
            <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <Formik initialValues={initialValues} validate={validate} onSubmit={(values) => saveMutation.mutate(values)}>
          {({ values, errors, touched, setFieldValue, submitCount }) => {
            const showError = (key: keyof ComplaintEntryFormValues) => (touched[key] || submitCount > 0 ? (errors[key] as string | undefined) : undefined);
            return (
              <Form className="flex flex-1 flex-col overflow-hidden">
                <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
                  {/* Category */}
                  <div>
                    <p className="form-input-label">What is it about?</p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {COMPLAINT_CATEGORIES.map((cat) => {
                        const meta = COMPLAINT_CATEGORY_META[cat];
                        const Icon = meta.icon;
                        const active = values.category === cat;
                        return (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => setFieldValue("category", cat)}
                            className={`group relative flex flex-col items-center gap-1.5 rounded-2xl border px-2 py-3 text-center text-[11px] font-semibold transition-all duration-200 ${
                              active
                                ? "border-[#3d6fe0] bg-blue-50/60 text-[#3d6fe0]"
                                : "border-slate-200 bg-white text-slate-600 hover:-translate-y-0.5 hover:border-blue-200 hover:shadow-sm"
                            }`}
                          >
                            <span className={`flex h-9 w-9 items-center justify-center rounded-xl transition-transform duration-200 group-hover:scale-110 ${meta.tint}`}>
                              <Icon className="h-4.5 w-4.5" />
                            </span>
                            <span className="leading-tight">{meta.label}</span>
                            {active && (
                              <span className="cmp-pop absolute right-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[#3d6fe0] text-white">
                                <Check className="h-2.5 w-2.5" />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Customer */}
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <LookupAutocomplete<CustomerLookup>
                      label="Customer"
                      placeholder="Search or type customer name"
                      text={values.customerName}
                      selected={!!values.customerId}
                      onTextChange={(text) => {
                        setFieldValue("customerName", text);
                        // Editing the text unlinks a previously picked customer.
                        if (values.customerId) setFieldValue("customerId", "");
                      }}
                      onSelect={(c) => {
                        setFieldValue("customerId", c.id);
                        setFieldValue("customerName", c.name);
                        if (c.phone) setFieldValue("customerPhone", normalizePhoneDigits(c.phone).slice(-10));
                      }}
                      onClear={() => {
                        setFieldValue("customerId", "");
                        setFieldValue("customerName", "");
                      }}
                      queryKey="complaint-customer-lookup"
                      search={async (term, signal) => (await complaintService.searchCustomers(term, { signal })).data.data}
                      getKey={(c) => c.id}
                      renderItem={(c) => (
                        <>
                          <UserAvatar name={c.name} size="sm" />
                          <span className="flex min-w-0 flex-col">
                            <span className="truncate font-semibold">{c.name}</span>
                            <span className="truncate text-[10px] text-slate-400">
                              {[c.phone ? formatPhoneDisplay(c.phone) : null, c.city].filter(Boolean).join(" · ") || "No phone"}
                            </span>
                          </span>
                        </>
                      )}
                      freeTextOption={(typed) => ({
                        label: (
                          <>
                            Use “{typed}” <span className="font-normal text-slate-400">— new customer, not saved</span>
                          </>
                        ),
                        onPick: () => {
                          setFieldValue("customerId", "");
                          setFieldValue("customerName", typed);
                        },
                      })}
                      freeTextHint="New customer — stored on this complaint only, not added to Customers."
                      emptyText="No saved customer found"
                      error={showError("customerName")}
                    />
                    <Field name="customerPhone" label="Phone (optional)" placeholder="00000 00000" component={FormikPhoneInput} />
                  </div>

                  {/* Product */}
                  <LookupAutocomplete<ProductLookup>
                    label="Product (optional)"
                    placeholder="Search, or type any product name"
                    text={values.productName}
                    selected={!!values.productId}
                    onTextChange={(text) => {
                      setFieldValue("productName", text);
                      if (values.productId) setFieldValue("productId", "");
                    }}
                    onSelect={(p) => {
                      setFieldValue("productId", p.id);
                      setFieldValue("productName", p.name);
                    }}
                    onClear={() => {
                      setFieldValue("productId", "");
                      setFieldValue("productName", "");
                    }}
                    queryKey="complaint-product-lookup"
                    search={async (term, signal) => (await complaintService.searchProducts(term, { signal })).data.data}
                    getKey={(p) => p.id}
                    renderItem={(p) => (
                      <span className="flex w-full items-center justify-between gap-2">
                        <span className="truncate font-semibold">{p.name}</span>
                        {p.productType && <span className="shrink-0 text-[10px] uppercase text-slate-400">{p.productType.replace(/_/g, " ").toLowerCase()}</span>}
                      </span>
                    )}
                    freeTextOption={(typed) => ({
                      label: (
                        <>
                          Use “{typed}” <span className="font-normal text-slate-400">— other product, not in list</span>
                        </>
                      ),
                      onPick: () => {
                        setFieldValue("productId", "");
                        setFieldValue("productName", typed);
                      },
                    })}
                    emptyOption={{
                      label: (
                        <>
                          Other <span className="font-normal text-slate-400">— product not in the list</span>
                        </>
                      ),
                      onPick: () => {
                        setFieldValue("productId", "");
                        setFieldValue("productName", "Other");
                      },
                    }}
                    freeTextHint="Other product — stored on this complaint only, not added to Products."
                    emptyText="No matching products"
                  />

                  {/* Priority */}
                  <div>
                    <p className="form-input-label">Priority</p>
                    <div className="inline-flex w-full rounded-2xl bg-slate-100 p-1 sm:w-auto">
                      {COMPLAINT_PRIORITIES.map((p) => {
                        const active = values.priority === p;
                        return (
                          <button
                            key={p}
                            type="button"
                            onClick={() => setFieldValue("priority", p)}
                            className={`flex-1 rounded-xl px-4 py-2 text-xs font-bold transition-all duration-200 sm:flex-none ${
                              active ? `${COMPLAINT_PRIORITY_META[p].chip} shadow-sm ring-1 ring-black/5` : "text-slate-500 hover:text-slate-800"
                            }`}
                          >
                            {COMPLAINT_PRIORITY_META[p].label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <Field
                    name="reason"
                    label="Reason / details"
                    placeholder="e.g. Customer needs ThinkDiag software installed on new laptop"
                    multiline
                    component={FormikInput}
                  />

                  {/* Assignee */}
                  <div>
                    <div className="mb-2 flex items-center justify-between gap-3">
                      <p className="form-input-label mb-0!">
                        Allocate to{" "}
                        {values.assigneeIds.length > 0 && (
                          <span className="ml-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-[#3d6fe0]">{values.assigneeIds.length} selected</span>
                        )}
                      </p>
                      <div className="relative w-44">
                        <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400" />
                        <input
                          value={assigneeSearch}
                          onChange={(e) => setAssigneeSearch(e.target.value)}
                          placeholder="Find employee"
                          className="w-full rounded-full border border-slate-200 bg-slate-50 py-1.5 pl-7 pr-3 text-xs focus:border-blue-400 focus:bg-white focus:outline-none"
                        />
                      </div>
                    </div>
                    <div className="grid max-h-52 grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                      {usersLoading
                        ? [0, 1, 2, 3].map((i) => <div key={i} className="cmp-skeleton h-14 rounded-2xl" />)
                        : filteredUsers.map((u) => {
                            const active = values.assigneeIds.includes(u.id);
                            return (
                              <button
                                key={u.id}
                                type="button"
                                onClick={() =>
                                  setFieldValue(
                                    "assigneeIds",
                                    active ? values.assigneeIds.filter((id) => id !== u.id) : [...values.assigneeIds, u.id]
                                  )
                                }
                                className={`flex items-center gap-3 rounded-2xl border px-3 py-2.5 text-left transition-all duration-200 ${
                                  active
                                    ? "border-[#3d6fe0] bg-blue-50/60"
                                    : "border-slate-200 bg-white hover:border-blue-200 hover:bg-slate-50"
                                }`}
                              >
                                <UserAvatar name={u.name} />
                                <span className="flex min-w-0 flex-1 flex-col">
                                  <span className="truncate text-sm font-semibold text-slate-800">{u.name}</span>
                                  <span className="truncate text-[11px] text-slate-400">{u.role || "Employee"}</span>
                                </span>
                                <span
                                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 transition ${
                                    active ? "border-[#3d6fe0] bg-[#3d6fe0] text-white" : "border-slate-300"
                                  }`}
                                >
                                  {active && <Check className="h-3 w-3" />}
                                </span>
                              </button>
                            );
                          })}
                      {!usersLoading && filteredUsers.length === 0 && (
                        <p className="col-span-full py-4 text-center text-xs text-slate-400">No employee matches “{assigneeSearch}”.</p>
                      )}
                    </div>
                    {showError("assigneeIds") && <div className="formik-input-error">{showError("assigneeIds")}</div>}
                  </div>
                </div>

                <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/60 px-6 py-4">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-full border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saveMutation.isPending}
                    className="inline-flex items-center gap-2 rounded-full bg-[#3d6fe0] px-6 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#3162d2] active:scale-[0.98] disabled:opacity-60"
                  >
                    {saveMutation.isPending && <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />}
                    {isEdit ? "Save Changes" : "Log Complaint"}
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

export default ComplaintFormModal;
