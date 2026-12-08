import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { CornerDownLeft, Search as SearchIcon, X } from "lucide-react";
import { useDebounce } from "@/hook/useDebounce";

interface PinnedOption {
  label: ReactNode;
  onPick: () => void;
}

interface LookupAutocompleteProps<T> {
  label: string;
  placeholder?: string;
  /** Text shown in the input (controlled by the parent so free text can be kept). */
  text: string;
  onTextChange: (text: string) => void;
  /** Called when a suggestion is picked. */
  onSelect: (item: T) => void;
  /** Called when the input is cleared with the × button. */
  onClear?: () => void;
  queryKey: string;
  search: (term: string, signal: AbortSignal) => Promise<T[]>;
  getKey: (item: T) => number;
  renderItem: (item: T) => ReactNode;
  /** A real record is selected (vs free text). */
  selected?: boolean;
  /** Pinned first row while typing: "use what I typed" (free text, nothing saved to the DB). */
  freeTextOption?: (text: string) => PinnedOption;
  /** Pinned row shown when the input is empty (e.g. "Other"). */
  emptyOption?: PinnedOption;
  /** Shown under the input while free text (not a saved record) is entered. */
  freeTextHint?: string;
  error?: string;
  emptyText?: string;
}

/**
 * Debounced search-as-you-type input with a suggestion dropdown — same pattern as
 * leads/components/ProductAutocompleteField.tsx, generalized so the complaint form can use it for
 * both customers and products against the module's own lookup endpoints, with free text allowed.
 */
const LookupAutocomplete = <T,>({
  label,
  placeholder,
  text,
  onTextChange,
  onSelect,
  onClear,
  queryKey,
  search,
  getKey,
  renderItem,
  selected,
  freeTextOption,
  emptyOption,
  freeTextHint,
  error,
  emptyText = "No matches",
}: LookupAutocompleteProps<T>) => {
  const [isOpen, setIsOpen] = useState(false);
  const debounced = useDebounce(text, 300);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) setIsOpen(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const term = debounced.trim();
  const typed = text.trim();
  const { data = [], isFetching } = useQuery({
    queryKey: [queryKey, term],
    queryFn: ({ signal }) => search(term, signal),
    enabled: isOpen && term.length > 0,
  });

  const pinned = typed ? (!selected && freeTextOption ? freeTextOption(typed) : null) : emptyOption ?? null;
  const showDropdown = isOpen && (typed.length > 0 || !!pinned);

  return (
    <div ref={wrapperRef} className="relative">
      <label className="form-input-label">{label}</label>
      <div className="form-input-wrapper relative">
        <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
        <input
          type="text"
          value={text}
          placeholder={placeholder}
          onFocus={() => setIsOpen(true)}
          onChange={(e) => {
            onTextChange(e.target.value);
            setIsOpen(true);
          }}
          onKeyDown={(e) => {
            // Enter accepts the typed text instead of submitting the whole form.
            if (e.key === "Enter") {
              e.preventDefault();
              if (pinned && typed) pinned.onPick();
              setIsOpen(false);
            }
          }}
          // See ProductAutocompleteField: `.form-input`'s own padding wins over a `pl-*` class.
          style={{ paddingLeft: "2.25rem", paddingRight: "2.5rem" }}
          className={`form-input ${error ? "form-input-error" : ""} ${selected ? "ring-1 ring-emerald-300" : ""}`}
        />
        {text && onClear && (
          <button
            type="button"
            onClick={() => {
              onClear();
              setIsOpen(false);
            }}
            className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-1 text-slate-400 transition hover:bg-slate-200 hover:text-slate-700"
            title="Clear"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {error ? (
        <div className="formik-input-error">{error}</div>
      ) : (
        freeTextHint && typed && !selected && <p className="mt-1 text-[11px] text-slate-400">{freeTextHint}</p>
      )}

      {showDropdown && (
        <div className="cmp-pop absolute z-30 mt-1.5 max-h-64 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
          {pinned && (
            <button
              type="button"
              onClick={() => {
                pinned.onPick();
                setIsOpen(false);
              }}
              className="mb-1 flex w-full items-center gap-2 rounded-lg border-b border-slate-100 px-3 py-2 text-left text-xs font-semibold text-slate-700 transition hover:bg-blue-50 hover:text-[#3d6fe0]"
            >
              <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              {pinned.label}
            </button>
          )}
          {typed &&
            (isFetching && data.length === 0 ? (
              <div className="space-y-1.5 p-2">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="cmp-skeleton h-8 rounded-lg" />
                ))}
              </div>
            ) : data.length === 0 ? (
              term && <div className="px-3 py-3 text-center text-xs text-slate-400">{emptyText}</div>
            ) : (
              data.map((item) => (
                <button
                  key={getKey(item)}
                  type="button"
                  onClick={() => {
                    onSelect(item);
                    setIsOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs text-slate-700 transition hover:bg-blue-50 hover:text-[#3d6fe0]"
                >
                  {renderItem(item)}
                </button>
              ))
            ))}
        </div>
      )}
    </div>
  );
};

export default LookupAutocomplete;
