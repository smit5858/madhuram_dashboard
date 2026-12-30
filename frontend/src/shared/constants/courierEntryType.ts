/** Why a courier entry exists, once a product was returned or exchanged after dispatch. Null = a
 *  normal entry. Mirrors Courier.entryType in the backend. */
export type CourierEntryType = "EXCHANGE" | "EXCHANGE_RETURN" | "RETURN";

export const ENTRY_TYPE_LABEL: Record<CourierEntryType, string> = {
    EXCHANGE: "Exchange",
    EXCHANGE_RETURN: "Exchange Return",
    RETURN: "Return",
};

export const ENTRY_TYPE_BADGE_CLASS: Record<CourierEntryType, string> = {
    EXCHANGE: "border-indigo-200 bg-indigo-50 text-indigo-700",
    EXCHANGE_RETURN: "border-orange-200 bg-orange-50 text-orange-700",
    RETURN: "border-rose-200 bg-rose-50 text-rose-700",
};
