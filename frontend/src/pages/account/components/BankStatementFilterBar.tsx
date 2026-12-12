import React, { useEffect, useRef } from "react";
import { Field, Form, Formik, useFormikContext, type FormikProps } from "formik";
import { CalendarRange, Search as SearchIcon } from "lucide-react";
import { useDebounce } from "@/hook/useDebounce";
import { bankStatementFilterSchema, type BankStatementFilterValues } from "@/validation/bankStatement.validation";
import { RANGE_PRESETS, getPresetRange, type StatementRangeState } from "../utils/bankStatementRange";

interface BankStatementFilterBarProps {
  range: StatementRangeState;
  onRangeChange: (range: StatementRangeState) => void;
  /** Omit to hide the search box (summary page). */
  search?: string;
  onSearchChange?: (search: string) => void;
  /** Defaults to the Bank Statement wording. */
  searchPlaceholder?: string;
  /** Right-hand actions, e.g. the export dropdown. */
  children?: React.ReactNode;
}

const INPUT_CLASS =
  "rounded-full border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 focus:border-[#3d6fe0] focus:bg-white focus:outline-none";

const validate = (values: BankStatementFilterValues) => {
  const result = bankStatementFilterSchema.safeParse(values);
  if (result.success) return {};
  const errors: Partial<Record<keyof BankStatementFilterValues, string>> = {};
  for (const issue of result.error.issues) {
    const key = issue.path[0] as keyof BankStatementFilterValues;
    if (!errors[key]) errors[key] = issue.message;
  }
  return errors;
};

/** Pushes edits to the custom dates / search up to the page once they are valid. */
const FilterSync = ({
  range,
  onRangeChange,
  onSearchChange,
}: Pick<BankStatementFilterBarProps, "range" | "onRangeChange" | "onSearchChange">) => {
  const { values, errors } = useFormikContext<BankStatementFilterValues>();
  const debouncedSearch = useDebounce(values.search ?? "", 400);

  useEffect(() => {
    onSearchChange?.(debouncedSearch.trim());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  useEffect(() => {
    if (errors.from || errors.to || !values.from || !values.to) return;
    if (values.from === range.from && values.to === range.to) return;
    onRangeChange({ preset: "custom", from: values.from, to: values.to });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values.from, values.to, errors.from, errors.to]);

  return null;
};

/** Today / This Week / This Month / Custom range bar shared by the summary and statement pages. */
const BankStatementFilterBar = ({ range, onRangeChange, search, onSearchChange, searchPlaceholder, children }: BankStatementFilterBarProps) => {
  const formRef = useRef<FormikProps<BankStatementFilterValues>>(null);
  const showSearch = onSearchChange !== undefined;

  // Keep the date inputs in step when the range changes from outside (a preset, Back button).
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    if (form.values.from !== range.from || form.values.to !== range.to) {
      form.setValues({ ...form.values, from: range.from, to: range.to }, true);
    }
  }, [range.from, range.to]);

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm flex flex-col gap-3 text-xs lg:flex-row lg:items-start lg:justify-between">
      <Formik
        innerRef={formRef}
        initialValues={{ search: search ?? "", from: range.from, to: range.to }}
        validate={validate}
        validateOnMount
        onSubmit={() => {}}
      >
        {({ errors }) => (
          <Form className="flex flex-col gap-2">
            <FilterSync range={range} onRangeChange={onRangeChange} onSearchChange={onSearchChange} />
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              {showSearch && (
                <div className="relative flex-1 min-w-50 max-w-xs">
                  <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <Field
                    name="search"
                    type="text"
                    placeholder={searchPlaceholder ?? "Search customer, phone, reference, receipt no..."}
                    className={`w-full py-2.5 pl-9 pr-3 ${INPUT_CLASS}`}
                  />
                </div>
              )}

              <div className="inline-flex rounded-full border border-slate-200 bg-slate-50 p-0.5" role="group" aria-label="Date range">
                {RANGE_PRESETS.map((preset) => {
                  const active = range.preset === preset.value;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onRangeChange({ preset: preset.value, ...getPresetRange(preset.value) })}
                      className={`rounded-full px-3.5 py-2 font-semibold transition ${
                        active ? "bg-[#3d6fe0] text-white shadow-sm" : "text-slate-600 hover:bg-white"
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-3.5 py-2 font-semibold ${
                    range.preset === "custom" ? "bg-[#3d6fe0] text-white shadow-sm" : "text-slate-400"
                  }`}
                  title="Pick dates to use a custom range"
                >
                  <CalendarRange className="h-3.5 w-3.5" /> Custom
                </span>
              </div>

              <Field name="from" type="date" aria-label="From date" className={INPUT_CLASS} />
              <span className="hidden sm:inline text-slate-400">to</span>
              <Field name="to" type="date" aria-label="To date" className={INPUT_CLASS} />
            </div>
            {(errors.from || errors.to || errors.search) && (
              <p className="text-[11px] font-medium text-rose-600">{errors.to || errors.from || errors.search}</p>
            )}
          </Form>
        )}
      </Formik>
      {children && <div className="flex flex-wrap items-center gap-2 lg:justify-end">{children}</div>}
    </div>
  );
};

export default BankStatementFilterBar;
