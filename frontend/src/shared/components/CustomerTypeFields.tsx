import { useId } from "react";
import {
  CUSTOMER_TYPES,
  REGULAR_CUSTOMER_CATEGORIES,
  type CustomerType,
  type CustomerTypeValue,
} from "@/shared/constants/customerType";

interface CustomerTypeFieldsProps {
  value: CustomerTypeValue;
  onChange: (next: CustomerTypeValue) => void;
}

const inputClass =
  "w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none";

// Customer Type (Dealer / Regular). Choosing Regular shows a Business Type box: type anything,
// or pick one of the suggestions (Workshop, Key Maker, ECU Repairing).
// Used by the Customers page form and the Sells form.
const CustomerTypeFields = ({ value, onChange }: CustomerTypeFieldsProps) => {
  const categoryListId = useId();

  return (
    <>
      <div>
        <label className="block text-xs font-semibold text-slate-700 mb-1">Customer Type</label>
        <select
          value={value.type}
          onChange={(e) => onChange({ type: e.target.value as CustomerType | "", category: "" })}
          className={inputClass}
        >
          <option value="">Select type</option>
          {CUSTOMER_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </div>

      {value.type === "Regular" && (
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Business Type</label>
          <input
            type="text"
            list={categoryListId}
            value={value.category}
            onChange={(e) => onChange({ ...value, category: e.target.value })}
            placeholder="Select or write business type"
            className={inputClass}
          />
          <datalist id={categoryListId}>
            {REGULAR_CUSTOMER_CATEGORIES.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </div>
      )}
    </>
  );
};

export default CustomerTypeFields;
