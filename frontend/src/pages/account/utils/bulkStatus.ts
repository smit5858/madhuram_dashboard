interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

export interface BulkStatusResult {
  succeeded: number[];
  failed: { id: number; message: string }[];
}

/**
 * Runs a per-entry status action (approve/reject) for each id, one after another. The single-entry
 * endpoints are row-locked, idempotent and send the creator's notification, so bulk actions reuse
 * them rather than a separate bulk API. Sequential (not parallel) so the daily-balance
 * recalculation each approval triggers never races another.
 */
export const runBulkStatusAction = async (
  ids: number[],
  action: (id: number) => Promise<unknown>
): Promise<BulkStatusResult> => {
  const result: BulkStatusResult = { succeeded: [], failed: [] };
  for (const id of ids) {
    try {
      await action(id);
      result.succeeded.push(id);
    } catch (err) {
      const e = err as ApiErrorLike;
      result.failed.push({ id, message: e.response?.data?.message || e.message || "Request failed" });
    }
  }
  return result;
};
