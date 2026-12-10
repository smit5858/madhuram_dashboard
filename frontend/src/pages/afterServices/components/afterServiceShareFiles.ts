import afterServiceService, { type AfterServiceData, type AfterServiceFileData } from "@/services/afterService.service";

/** React Query options that download a message's photos as File objects for the share sheet (cached,
 *  so hovering the Share button and tapping it reuse the same download). */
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

/** React Query options for the public download links (one per file) put in the WhatsApp message. */
export const afterServiceShareLinksQuery = (entry: Pick<AfterServiceData, "id" | "files">) => ({
  queryKey: ["after-service-share-links", entry.id, entry.files.map((f) => f.id).join(",")],
  queryFn: async () => (await afterServiceService.getShareLinks(entry.id)).data.data,
  staleTime: 10 * 60_000,
});
