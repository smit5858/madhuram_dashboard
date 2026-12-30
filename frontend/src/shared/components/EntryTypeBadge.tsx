import { ENTRY_TYPE_BADGE_CLASS, ENTRY_TYPE_LABEL, type CourierEntryType } from "@/shared/constants/courierEntryType";

/** Exchange / Exchange Return / Return marker; nothing for a normal entry. */
const EntryTypeBadge = ({ type }: { type?: CourierEntryType | null }) =>
  type ? (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] font-bold ${ENTRY_TYPE_BADGE_CLASS[type]}`}
    >
      {ENTRY_TYPE_LABEL[type]}
    </span>
  ) : null;

export default EntryTypeBadge;
