import { useState } from "react";
import { Field, useField } from "formik";
import { Eye, EyeOff } from "lucide-react";

interface PasswordFieldProps {
  name: string;
  label: string;
  autoComplete?: string;
  autoFocus?: boolean;
}

/** Formik password input with a show/hide toggle and its validation message. */
const PasswordField = ({ name, label, autoComplete = "off", autoFocus }: PasswordFieldProps) => {
  const [visible, setVisible] = useState(false);
  const [, meta] = useField<string>(name);
  return (
    <div>
      <label htmlFor={`pf-${name}`} className="mb-1 block text-xs font-semibold text-slate-700">
        {label}
      </label>
      <div className="relative">
        <Field
          id={`pf-${name}`}
          name={name}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-3 pr-10 text-sm text-slate-800 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 hover:text-slate-600"
          aria-label={visible ? "Hide password" : "Show password"}
          tabIndex={-1}
        >
          {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
      {meta.touched && meta.error && <p className="mt-1 text-[11px] font-medium text-rose-600">{meta.error}</p>}
    </div>
  );
};

export default PasswordField;
