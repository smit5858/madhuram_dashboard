import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Loader2, MessageCircle } from "lucide-react";
import type { AfterServiceData } from "@/services/afterService.service";
import { canShareFiles, getBlobErrorMessage, shareFile } from "@/shared/utils/fileShare";
import { buildAfterServiceMessage, getWhatsAppTextUrl, isMobileDevice, isShareSheetFile } from "@/shared/utils/afterServiceShare";
import { afterServiceShareFilesQuery } from "./afterServiceShareFiles";
import WhatsAppWebModal from "./WhatsAppWebModal";

type Phase = "idle" | "preparing" | "ready";

// "Share on WhatsApp" for an After Service message.
//  - Computer: opens WhatsApp's click-to-chat link (it asks Desktop app or WhatsApp Web, then you
//    pick the customer; message prefilled). Photos can't travel in the link, so a helper window
//    offers Copy (→ Ctrl+V) / Download for them.
//  - Phone: device share sheet with the photos + message → tap WhatsApp → pick the customer. Text-only
//    messages open WhatsApp directly. Files are downloaded on the first tap and cached; browsers only
//    allow the share sheet within a few seconds of a tap, so a slow download turns the button into
//    "Tap again to share".
const AfterServiceShareButton = ({ entry, size = "md" }: { entry: AfterServiceData; size?: "sm" | "md" }) => {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<Phase>("idle");
  const [webOpen, setWebOpen] = useState(false);
  const closeWeb = useCallback(() => setWebOpen(false), []);
  const shareable = entry.files.filter(isShareSheetFile);
  const skipped = entry.files.length - shareable.length;
  const message = buildAfterServiceMessage(entry);

  const openWhatsAppText = () => window.open(getWhatsAppTextUrl(message), "_blank", "noopener,noreferrer");
  const loadFiles = () => queryClient.fetchQuery(afterServiceShareFilesQuery(entry, shareable));

  const share = async (fileList: File[]) => {
    const payload = { title: entry.title, text: message };
    if (!navigator.canShare?.({ files: fileList, ...payload })) {
      openWhatsAppText();
      toast("This device can't attach these files — sent the message only.", { icon: "ℹ️" });
      return;
    }
    await shareFile(fileList, payload);
    if (skipped > 0) toast(`${skipped} file${skipped > 1 ? "s" : ""} (firmware/zip/Office) can't be shared from the browser — attach from the details page.`, { icon: "📎" });
  };

  const handleClick = async () => {
    if (!isMobileDevice()) {
      // WhatsApp's click-to-chat page: choose Desktop app or WhatsApp Web, then the customer. The
      // link can only carry text, so a message with files also opens the "add photos" helper.
      openWhatsAppText();
      if (entry.files.length > 0) setWebOpen(true);
      return;
    }
    if (shareable.length === 0 || !canShareFiles) {
      openWhatsAppText();
      if (shareable.length > 0) toast("This browser can't attach files. Use Chrome (Android) or Safari (iPhone).", { icon: "ℹ️" });
      return;
    }
    try {
      if (phase === "ready") {
        setPhase("idle");
        await share(await loadFiles()); // cached — resolves immediately
        return;
      }
      setPhase("preparing");
      const fileList = await loadFiles();
      // The tap's permission to open the share sheet may have expired during the download.
      if (navigator.userActivation && !navigator.userActivation.isActive) {
        setPhase("ready");
        return;
      }
      setPhase("idle");
      await share(fileList);
    } catch (err) {
      if ((err as { name?: string })?.name === "NotAllowedError") {
        setPhase("ready");
        return;
      }
      setPhase("idle");
      toast.error(await getBlobErrorMessage(err, "Could not share"));
    }
  };

  const small = size === "sm";
  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        disabled={phase === "preparing"}
        title="Share on WhatsApp"
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold text-white transition disabled:opacity-60 ${
          phase === "ready" ? "bg-amber-500 hover:bg-amber-600" : "bg-green-600 hover:bg-green-700"
        } ${small ? "px-2.5 py-1.5 text-xs" : "px-4 py-2.5 text-sm"}`}
      >
        {phase === "preparing" ? <Loader2 className={small ? "h-3.5 w-3.5 animate-spin" : "h-4 w-4 animate-spin"} /> : <MessageCircle className={small ? "h-3.5 w-3.5" : "h-4 w-4"} />}
        {phase === "preparing" ? "Preparing..." : phase === "ready" ? "Tap again to share" : "Share"}
      </button>
      {webOpen && <WhatsAppWebModal entry={entry} onClose={closeWeb} />}
    </>
  );
};

export default AfterServiceShareButton;
