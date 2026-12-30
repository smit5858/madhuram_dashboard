import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type Query } from "@tanstack/react-query";
import { useFormik } from "formik";
import type { AxiosError } from "axios";
import toast from "react-hot-toast";
import { ArrowLeftRight, Loader2, PackagePlus, Plus, Trash2, Undo2, XCircle } from "lucide-react";
import { DASHBOARD_KEY_PREFIX, QUERY_KEY_GROUPS } from "@/constants/queryKeys";
import type { ProductData } from "@/services/product.service";
import saleService, { type ReturnExchangePayload, type SaleData, type SaleItemData } from "@/services/sells.service";
import { blurNumberInputOnWheel } from "@/shared/utils/input";
import { returnExchangeSchema, type ReturnExchangeFormValues } from "@/validation/sells.validation";
import {
  createEmptyPaymentRow,
  sumPaymentRows,
  validatePaymentRows,
  type BankAccountOption,
  type PaymentRow,
} from "@/pages/sells/utils/paymentRows";
import PaymentsEditor from "./PaymentsEditor";
import ProductSearchSelect from "./ProductSearchSelect";
import QuickAddProductModal, { type QuickAddProductResult } from "./QuickAddProductModal";

interface ReturnExchangeModalProps {
  sale: SaleData;
  /** Choices for the products sent in exchange. */
  products: ProductData[];
  isProductsLoading?: boolean;
  bankAccounts: BankAccountOption[];
  onClose: () => void;
}

type ReturnRow = ReturnExchangeFormValues["returns"][number];
type NewRow = ReturnExchangeFormValues["newItems"][number];

// A return/exchange changes the sale, its courier entries, stock, the customer ledger and accounts.
const AFFECTED_ROOTS = new Set<string>([
  ...QUERY_KEY_GROUPS.sales,
  ...QUERY_KEY_GROUPS.courier,
  ...QUERY_KEY_GROUPS.stock,
  ...QUERY_KEY_GROUPS.accounts,
  ...QUERY_KEY_GROUPS.customers,
]);
const isAffectedQuery = (query: Query) => {
  const root = query.queryKey[0];
  return typeof root === "string" && (AFFECTED_ROOTS.has(root) || root.startsWith(DASHBOARD_KEY_PREFIX));
};

/** First message per field, keyed "returns", "returns.<itemId>", "newItems" or "newItems.<key>". */
const getErrors = (values: ReturnExchangeFormValues): Record<string, string> => {
  const result = returnExchangeSchema.safeParse(values);
  const errors: Record<string, string> = {};
  for (const issue of result.error?.issues ?? []) errors[issue.path.join(".")] ??= issue.message;
  return errors;
};

/** Units of a line that are with the customer (or on the way) and can come back. */
const unitsOut = (line: SaleItemData) => Math.max(0, (line.fulfilledQuantity || 0) - (line.returnedQuantity || 0)) || line.quantity;
/** Known serials out on a line; empty for products without serial numbers. */
const serialsOut = (line: SaleItemData) =>
  line.Product?.productType === "SERIALIZED" ? (line.SerialUnits ?? []).filter((u) => u.status === "SOLD") : [];

// Everything on a ticked line comes back by default; the user lowers it for a partial return.
const toReturnRow = (line: SaleItemData): ReturnRow => {
  const serials = serialsOut(line);
  return {
    itemId: line.id as number,
    max: unitsOut(line),
    quantity: serials.length || unitsOut(line),
    serialUnitIds: serials.map((u) => u.id),
  };
};

let newRowKey = 0;
const emptyNewRow = (): NewRow => ({ key: ++newRowKey, productId: "", quantity: 1, sellingPrice: "" });

const round2 = (value: number) => Math.round(value * 100) / 100;
const formatINR = (value: number) => `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const INPUT_CLASS =
  "w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#3d6fe0] focus:outline-none";
const SECTION_TITLE_CLASS = "mb-1.5 text-xs font-semibold text-slate-700";

const ErrorText = ({ message }: { message?: string }) =>
  message ? <p className="mt-1 text-[11px] text-rose-600">{message}</p> : null;

/** Takes back products that were already sent out: Return only, or Exchange for other products. Any
 *  number can come back and any number can go out instead. The old courier entries become "Return" /
 *  "Exchange Return"; the new products share one new "Exchange" entry. Stock comes back when the old
 *  products are marked as received (PendingReturns). */
const ReturnExchangeModal = ({ sale, products, isProductsLoading, bankAccounts, onClose }: ReturnExchangeModalProps) => {
  const saleId = sale.id as number;
  const [isSaving, setIsSaving] = useState(false);

  // The list row doesn't say which lines were dispatched, so read the sale's own detail.
  const { data: detail, isLoading, isError } = useQuery({
    queryKey: ["sale-detail", "return-exchange", saleId],
    queryFn: () => saleService.getSaleById(saleId),
    select: (res) => res.data.data,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const lines = (detail?.items ?? []).filter((i) => i.id && i.isDispatched && i.fulfillmentStatus !== "CANCELLED");

  const close = () => {
    if (!isSaving) onClose();
  };

  return (
    <div
      className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Return / Exchange</h3>
            <p className="text-xs text-slate-500">
              {sale.invoiceNumber || `Sale #${sale.id}`} · {sale.customerName}
            </p>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="Close"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
          >
            <XCircle className="h-5 w-5" />
          </button>
        </div>

        {isLoading ? (
          <p className="flex items-center gap-2 py-6 text-xs text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading products…
          </p>
        ) : isError || !detail ? (
          <p className="py-6 text-xs text-rose-600">Couldn't load this sale's products. Close and try again.</p>
        ) : lines.length === 0 ? (
          <p className="py-6 text-xs text-slate-500">
            No product on this sale is out for delivery or delivered. Use Edit to change it.
          </p>
        ) : (
          <ReturnExchangeForm
            sale={detail}
            lines={lines}
            products={products}
            isProductsLoading={isProductsLoading}
            bankAccounts={bankAccounts}
            onSavingChange={setIsSaving}
            onClose={onClose}
          />
        )}
      </div>
    </div>
  );
};

interface ReturnExchangeFormProps {
  sale: SaleData;
  lines: SaleItemData[];
  products: ProductData[];
  isProductsLoading?: boolean;
  bankAccounts: BankAccountOption[];
  onSavingChange: (isSaving: boolean) => void;
  onClose: () => void;
}

const ReturnExchangeForm = ({
  sale,
  lines,
  products,
  isProductsLoading,
  bankAccounts,
  onSavingChange,
  onClose,
}: ReturnExchangeFormProps) => {
  const queryClient = useQueryClient();
  // Money already paid on the sale, less anything given back — same as the backend's getNetPaidAmount.
  const netPaid = Number(sale.collectedAmount || 0) - Number(sale.refundedAmount || 0);
  const courierCharge = Number(sale.courierCharge || 0);
  const wasFullyPaid = netPaid >= Number(sale.sellingAmount || 0) + courierCharge - 0.005;

  // null = not chosen yet: money given back, or extra from a customer who had paid in full, is settled
  // now; a customer who still owed money is assumed to pay later.
  const [settleChoice, setSettleChoice] = useState<boolean | null>(null);
  const [paymentRows, setPaymentRows] = useState<PaymentRow[]>([createEmptyPaymentRow()]);
  // While true, the single payment row's amount follows the difference as products change.
  const [amountFollows, setAmountFollows] = useState(true);
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);

  const mutation = useMutation({
    mutationFn: ({ values, settlement }: { values: ReturnExchangeFormValues; settlement: ReturnExchangePayload["settlement"] }) =>
      saleService.returnExchange(sale.id as number, {
        settlement,
        returns: values.returns.map((r) => ({
          saleItemId: r.itemId,
          quantity: Number(r.quantity),
          serialUnitIds: r.serialUnitIds.length > 0 ? r.serialUnitIds : undefined,
        })),
        newItems:
          values.type === "EXCHANGE"
            ? values.newItems.map((n) => ({
                productId: Number(n.productId),
                quantity: Number(n.quantity),
                sellingPrice: Number(n.sellingPrice),
                notes: n.notes,
              }))
            : [],
      }),
    onMutate: () => onSavingChange(true),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Saved");
      queryClient.invalidateQueries({ predicate: isAffectedQuery });
      onClose();
    },
    onError: (err: AxiosError<{ message?: string }>) =>
      toast.error(err.response?.data?.message || err.message || "Failed to save the return"),
    onSettled: () => onSavingChange(false),
  });

  const { values, setFieldValue, handleSubmit, submitCount } = useFormik<ReturnExchangeFormValues>({
    initialValues: {
      type: "RETURN",
      returns: lines.length === 1 ? [toReturnRow(lines[0])] : [],
      newItems: [emptyNewRow()],
    },
    onSubmit: (submitted) => {
      if (Object.keys(getErrors(submitted)).length > 0) return;
      if (!direction || !settleNow) {
        mutation.mutate({ values: submitted, settlement: undefined });
        return;
      }
      const payments = validatePaymentRows(shownPaymentRows);
      if (!payments) return; // it already showed why
      if (payments.length === 0) {
        toast.error("Enter the payment amount, or choose the \"later\" option");
        return;
      }
      if (sumPaymentRows(shownPaymentRows) > maxAmount + 0.005) {
        toast.error(`The payment can't be more than ${formatINR(maxAmount)}`);
        return;
      }
      mutation.mutate({ values: submitted, settlement: { direction, payments } });
    },
  });

  const isExchange = values.type === "EXCHANGE";
  // Messages appear after the first try to save, then update as the form is corrected.
  const errors = submitCount > 0 ? getErrors(values) : {};

  const setReturn = (itemId: number, change: Partial<ReturnRow>) =>
    setFieldValue("returns", values.returns.map((r) => (r.itemId === itemId ? { ...r, ...change } : r)));
  const setNewItem = (key: number, change: Partial<NewRow>) =>
    setFieldValue("newItems", values.newItems.map((n) => (n.key === key ? { ...n, ...change } : n)));

  // There is always at least one row to fill in while exchanging.
  const removeNewItem = (key: number) => {
    const rest = values.newItems.filter((n) => n.key !== key);
    setFieldValue("newItems", rest.length > 0 ? rest : [emptyNewRow()]);
  };
  // Takes the place of rows still waiting for a product, so none is left behind as an error.
  const handleQuickAdd = (result: QuickAddProductResult) => {
    setFieldValue("newItems", [
      ...values.newItems.filter((n) => n.productId !== ""),
      {
        ...emptyNewRow(),
        productId: result.productId,
        quantity: result.quantity,
        sellingPrice: result.price,
        quickName: result.name,
        notes: result.notes,
      },
    ]);
    setIsQuickAddOpen(false);
  };

  const returnValue = values.returns.reduce(
    (sum, r) => sum + (Number(r.quantity) || 0) * Number(lines.find((l) => l.id === r.itemId)?.sellingPrice || 0),
    0
  );
  const newValue = isExchange
    ? values.newItems.reduce((sum, n) => sum + (Number(n.quantity) || 0) * (Number(n.sellingPrice) || 0), 0)
    : 0;
  const change = round2(newValue - returnValue);

  // Same sums as backend order.service.js#returnExchange, which has the final say.
  const isEverythingBack =
    !isExchange &&
    (sale.items ?? [])
      .filter((i) => i.fulfillmentStatus !== "CANCELLED")
      .every((i) => Number(values.returns.find((r) => r.itemId === i.id)?.quantity || 0) >= i.quantity);
  const newSelling = isEverythingBack ? 0 : Math.max(0, Number(sale.sellingAmount || 0) + change);
  const due = round2(newSelling + courierCharge - netPaid);
  const direction = values.returns.length === 0 ? null : due < 0 ? "REFUND" : due > 0 && change > 0 ? "COLLECT" : null;
  const maxAmount = Math.abs(due);
  const suggestedAmount = direction === "COLLECT" ? Math.min(due, change) : maxAmount;
  const settleNow = settleChoice ?? (direction === "REFUND" || wasFullyPaid);
  const shownPaymentRows =
    amountFollows && paymentRows.length === 1 ? [{ ...paymentRows[0], amount: String(suggestedAmount) }] : paymentRows;
  const handlePaymentRowsChange = (rows: PaymentRow[]) => {
    setAmountFollows(rows.length === 1 && rows[0].amount === String(suggestedAmount));
    setPaymentRows(rows);
  };

  return (
    <>
    <form onSubmit={handleSubmit} noValidate className="space-y-5 text-xs">
      <div className="grid grid-cols-2 gap-2">
        {([
          ["RETURN", "Return only", Undo2],
          ["EXCHANGE", "Exchange", ArrowLeftRight],
        ] as const).map(([type, label, Icon]) => (
          <button
            key={type}
            type="button"
            aria-pressed={values.type === type}
            onClick={() => setFieldValue("type", type)}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 font-semibold ${
              values.type === type
                ? "border-[#3d6fe0] bg-blue-50 text-[#3d6fe0]"
                : "border-slate-200 text-slate-600 hover:bg-slate-50"
            }`}
          >
            <Icon className="h-3.5 w-3.5" /> {label}
          </button>
        ))}
      </div>

      <fieldset>
        <legend className={SECTION_TITLE_CLASS}>Products coming back</legend>
        <div className="space-y-1.5">
          {lines.map((line) => {
            const itemId = line.id as number;
            const row = values.returns.find((r) => r.itemId === itemId);
            const serials = serialsOut(line);
            return (
              <div key={itemId} className={`rounded-lg border p-2.5 ${row ? "border-[#3d6fe0] bg-blue-50/60" : "border-slate-200"}`}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={!!row}
                      onChange={(e) =>
                        setFieldValue(
                          "returns",
                          e.target.checked ? [...values.returns, toReturnRow(line)] : values.returns.filter((r) => r.itemId !== itemId)
                        )
                      }
                    />
                    <span className="font-semibold text-slate-800">{line.Product?.name || line.productName}</span>
                    <span className="whitespace-nowrap text-slate-500">
                      ×{line.quantity} · {formatINR(Number(line.sellingPrice))} each
                    </span>
                  </label>
                  {row && serials.length === 0 && row.max > 1 && (
                    <label className="inline-flex items-center gap-1.5 text-slate-600">
                      Qty back
                      <input
                        type="number"
                        min="1"
                        max={row.max}
                        value={row.quantity}
                        onChange={(e) => setReturn(itemId, { quantity: e.target.value })}
                        onWheel={blurNumberInputOnWheel}
                        className="w-16 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs focus:border-[#3d6fe0] focus:outline-none"
                      />
                      of {row.max}
                    </label>
                  )}
                </div>
                {row && serials.length > 0 && (
                  <div className="mt-2 flex max-h-32 flex-wrap gap-x-4 gap-y-1.5 overflow-y-auto pl-5">
                    {serials.map((unit) => (
                      <label key={unit.id} className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-700">
                        <input
                          type="checkbox"
                          checked={row.serialUnitIds.includes(unit.id)}
                          onChange={(e) => {
                            const ids = e.target.checked
                              ? [...row.serialUnitIds, unit.id]
                              : row.serialUnitIds.filter((id) => id !== unit.id);
                            setReturn(itemId, { serialUnitIds: ids, quantity: ids.length });
                          }}
                        />
                        {unit.serialNumber}
                      </label>
                    ))}
                  </div>
                )}
                <ErrorText message={errors[`returns.${itemId}`]} />
              </div>
            );
          })}
        </div>
        <ErrorText message={errors.returns} />
      </fieldset>

      {isExchange && (
        <fieldset>
          <legend className={SECTION_TITLE_CLASS}>New products to send</legend>
          <div className="space-y-2">
            {values.newItems.map((row) => (
              <div key={row.key} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="w-full min-w-0 sm:w-auto sm:flex-1">
                    <span className="mb-0.5 block text-[10px] font-semibold text-slate-500">Product *</span>
                    {row.quickName ? (
                      <input
                        type="text"
                        readOnly
                        disabled
                        value={row.quickName}
                        title="Quick-added product. Its name can't be changed here."
                        className="w-full rounded-md border border-slate-200 bg-slate-100 px-2.5 py-1.5 text-xs text-slate-700"
                      />
                    ) : (
                      <ProductSearchSelect
                        products={products}
                        value={row.productId}
                        isLoading={isProductsLoading}
                        onChange={(productId) =>
                          setNewItem(row.key, {
                            productId,
                            sellingPrice: products.find((p) => p.id === Number(productId))?.sellingPrice ?? "",
                          })
                        }
                      />
                    )}
                  </div>
                  <label className="w-16">
                    <span className="mb-0.5 block text-[10px] font-semibold text-slate-500">Qty *</span>
                    <input
                      type="number"
                      min="1"
                      value={row.quantity}
                      onChange={(e) => setNewItem(row.key, { quantity: e.target.value })}
                      onWheel={blurNumberInputOnWheel}
                      className={INPUT_CLASS}
                    />
                  </label>
                  <label className="w-28">
                    <span className="mb-0.5 block text-[10px] font-semibold text-slate-500">Price / Unit (₹) *</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={row.sellingPrice}
                      onChange={(e) => setNewItem(row.key, { sellingPrice: e.target.value })}
                      onWheel={blurNumberInputOnWheel}
                      className={INPUT_CLASS}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={values.newItems.length === 1 && row.productId === ""}
                    onClick={() => removeNewItem(row.key)}
                    aria-label="Remove this new product"
                    className="mb-1 rounded p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30 disabled:hover:text-slate-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                {row.notes && <p className="mt-1 text-[11px] text-slate-500">Notes: {row.notes}</p>}
                <ErrorText message={errors[`newItems.${row.key}`]} />
              </div>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setFieldValue("newItems", [...values.newItems, emptyNewRow()])}
              className="inline-flex items-center gap-1 rounded-md border border-[#3d6fe0] px-3 py-1 text-xs font-semibold text-[#3d6fe0] hover:bg-blue-50"
            >
              <Plus className="h-3 w-3" /> Add another product
            </button>
            <button
              type="button"
              onClick={() => setIsQuickAddOpen(true)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <PackagePlus className="h-3 w-3" /> Quick add product
            </button>
          </div>
        </fieldset>
      )}

      {values.returns.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
          <dl className="space-y-1">
            <div className="flex justify-between">
              <dt>Coming back</dt>
              <dd>−{formatINR(returnValue)}</dd>
            </div>
            {isExchange && (
              <div className="flex justify-between">
                <dt>New products</dt>
                <dd>+{formatINR(newValue)}</dd>
              </div>
            )}
            <div className="flex justify-between border-t border-amber-200 pt-1 font-bold">
              <dt>{change > 0 ? "Sale total goes up by" : change < 0 ? "Sale total goes down by" : "Sale total doesn't change"}</dt>
              <dd>{formatINR(Math.abs(change))}</dd>
            </div>
          </dl>
          <p className="mt-2 text-[11px] leading-relaxed">
            Products coming back are marked <span className="font-semibold">{isExchange ? "Exchange Return" : "Return"}</span> and go
            into stock once they're marked as received.
            {isExchange && (
              <>
                {" "}New products go out together in one new <span className="font-semibold">Exchange</span> courier entry.
              </>
            )}
          </p>
        </div>
      )}

      {direction && (
        <fieldset className="rounded-lg border border-slate-200 p-3">
          <legend className="px-1 text-xs font-semibold text-slate-700">
            {direction === "REFUND" ? "Give back to customer" : "Collect from customer"}: {formatINR(suggestedAmount)}
          </legend>
          <div className="mb-2 flex flex-wrap gap-x-5 gap-y-1.5">
            {([
              [true, direction === "REFUND" ? "Given back now" : "Received now"],
              [false, direction === "REFUND" ? "Not given back yet" : "Customer will pay later"],
            ] as const).map(([now, label]) => (
              <label key={label} className="inline-flex cursor-pointer items-center gap-1.5 text-slate-700">
                <input type="radio" name="settle-now" checked={settleNow === now} onChange={() => setSettleChoice(now)} />
                {label}
              </label>
            ))}
          </div>
          {settleNow ? (
            <>
              <PaymentsEditor
                rows={shownPaymentRows}
                onChange={handlePaymentRowsChange}
                bankAccounts={bankAccounts}
                addLabel="Split payment"
              />
              <p className="mt-2 text-[11px] text-slate-500">
                An {direction === "REFUND" ? "Expense" : "Income"} entry is created with this payment method and bank. It counts once an
                Admin approves it.
              </p>
            </>
          ) : (
            <p className="text-[11px] text-slate-500">
              {direction === "REFUND"
                ? "No Expense entry is created. The sale will show the extra amount as overpaid."
                : "No Income entry is created. The amount is added to what the customer owes."}
            </p>
          )}
        </fieldset>
      )}

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          disabled={mutation.isPending}
          className="rounded-lg border border-slate-200 px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Close
        </button>
        <button
          type="submit"
          disabled={mutation.isPending}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#3d6fe0] px-4 py-2 font-semibold text-white hover:bg-[#3162d2] disabled:opacity-50"
        >
          {mutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {isExchange ? "Create exchange" : "Create return"}
        </button>
      </div>
    </form>
    {/* Outside the form above: it has a form of its own. */}
    {isQuickAddOpen && <QuickAddProductModal onClose={() => setIsQuickAddOpen(false)} onAdd={handleQuickAdd} />}
    </>
  );
};

export default ReturnExchangeModal;
