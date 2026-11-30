import afterServiceService, { type AfterServiceData, type AfterServiceFileData } from "@/services/afterService.service";

/** React Query options that download a message's files as File objects (cached, so the share sheet
 *  and the WhatsApp Web window reuse the same download). */
export const afterServiceShareFilesQuery = (entry: Pick<AfterServiceData, "id">, files: AfterServiceFileData[]) => ({
  queryKey: ["after-service-share-files", entry.id, files.map((f) => f.id).join(",")],
  queryFn: () =>
    Promise.all(
      files.map(async (f) => {
        const res = await afterServiceService.downloadFile(entry.id, f.id);
        return new File([res.data], f.originalName, { type: f.mimeType.split(";")[0] });
      })
    ),
  staleTime: 10 * 60_000,
});
