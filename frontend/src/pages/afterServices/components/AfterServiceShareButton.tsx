import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Loader2, MessageCircle } from "lucide-react";
import type { AfterServiceData } from "@/services/afterService.service";
import { canShareFiles, getBlobErrorMessage, shareFile } from "@/shared/utils/fileShare";
import { buildAfterServiceMessage, getWhatsAppTextUrl, pickAttachablePhotos } from "@/shared/utils/afterServiceShare";
import { afterServiceShareFilesQuery, afterServiceShareLinksQuery } from "./afterServiceShareFiles";

type Phase = "idle" | "preparing" | "ready";

// "Share on WhatsApp" for an After Service message. Every file is shared, whatever its type or size:
//  - Photos are attached directly through the device share sheet when the browser supports it
//    (Chrome/Edge on Windows, Chrome on Android, Safari on iPhone); the message is their caption.
//  - Every other file (firmware, zip, Office, exe, large files, ...) goes in the message as a public
//    download link that expires (backend AFTER_SERVICE_SHARE_LINK_EXPIRY).
//  - Without a usable share sheet, WhatsApp's click-to-chat opens with the message and links for all files.
// Browsers only allow opening the share sheet / a new tab within a few seconds of a tap, so a slow
// download turns the button into "Tap again to share".
const AfterServiceShareButton = ({ entry, size = "md" }: { entry: AfterServiceData; size?: "sm" | "md" }) => {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<Phase>("idle");
  const photos = canShareFiles ? pickAttachablePhotos(entry.files) : [];
  const photoIds = new Set(photos.map((f) => f.id));

  const prepare = async () => {
    const [links, photoFiles] = await Promise.all([
      entry.files.length ? queryClient.fetchQuery(afterServiceShareLinksQuery(entry)) : Promise.resolve([]),
      photos.length ? queryClient.fetchQuery(afterServiceShareFilesQuery(entry, photos)) : Promise.resolve([] as File[]),
    ]);
    const urlById = new Map(links.map((l) => [l.fileId, l.url]));
    const linksFor = (files: AfterServiceData["files"]) =>
      files.flatMap((file) => {
        const url = urlById.get(file.id);
        return url ? [{ file, url }] : [];
      });
    return {
      photoFiles,
      // Photos attached, links for the rest.
      withPhotos: buildAfterServiceMessage(entry, linksFor(entry.files.filter((f) => !photoIds.has(f.id)))),
      // Text only: links for every file.
      allLinks: buildAfterServiceMessage(entry, linksFor(entry.files)),
    };
  };

  const openWhatsAppText = (text: string) => window.open(getWhatsAppTextUrl(text), "_blank", "noopener,noreferrer");

  const send = async ({ photoFiles, withPhotos, allLinks }: Awaited<ReturnType<typeof prepare>>) => {
    const payload = { title: entry.title, text: withPhotos };
    if (photoFiles.length > 0 && navigator.canShare?.({ files: photoFiles, ...payload })) {
      try {
        await shareFile(photoFiles, payload);
        return;
      } catch (err) {
        // Expired tap → let the user tap again; any other refusal → fall back to links only.
        if ((err as { name?: string })?.name === "NotAllowedError" && navigator.userActivation && !navigator.userActivation.isActive) throw err;
      }
    }
    openWhatsAppText(allLinks);
  };

  const handleClick = async () => {
    try {
      setPhase("preparing");
      const prepared = await prepare(); // cached after the first tap / hover
      if (navigator.userActivation && !navigator.userActivation.isActive) {
        // The tap's permission to open WhatsApp expired during the download.
        setPhase("ready");
        return;
      }
      setPhase("idle");
      await send(prepared);
    } catch (err) {
      if ((err as { name?: string })?.name === "NotAllowedError") {
        setPhase("ready");
        return;
      }
      setPhase("idle");
      toast.error(await getBlobErrorMessage(err, "Could not share"));
    }
  };

  const prefetch = () => {
    if (phase === "idle" && entry.files.length > 0) prepare().catch(() => undefined);
  };

  const small = size === "sm";
  return (
    <button
      type="button"
      onClick={handleClick}
      onMouseEnter={prefetch}
      disabled={phase === "preparing"}
      title="Share on WhatsApp"
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold text-white transition disabled:opacity-60 ${
        phase === "ready" ? "bg-amber-500 hover:bg-amber-600" : "bg-green-600 hover:bg-green-700"
      } ${small ? "px-2.5 py-1.5 text-xs" : "px-4 py-2.5 text-sm"}`}
    >
      {phase === "preparing" ? <Loader2 className={small ? "h-3.5 w-3.5 animate-spin" : "h-4 w-4 animate-spin"} /> : <MessageCircle className={small ? "h-3.5 w-3.5" : "h-4 w-4"} />}
      {phase === "preparing" ? "Preparing..." : phase === "ready" ? "Tap again to share" : "Share"}
    </button>
  );
};

export default AfterServiceShareButton;
