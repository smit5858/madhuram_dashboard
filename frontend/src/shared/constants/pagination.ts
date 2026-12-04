/** Batch sizes offered by PageSizeSelect — how many records each infinite-scroll fetch loads. */
export const PAGE_SIZE_OPTIONS = [10, 20, 30, 50] as const;

export const DEFAULT_PAGE_SIZE: number = PAGE_SIZE_OPTIONS[0];

/** Fixed batch size for feeds without a PageSizeSelect (Income, Expense, Debited, Sells) — the
 *  first 20 rows load up front and each scroll to the bottom loads the next 20. */
export const FEED_BATCH_SIZE = 20;
