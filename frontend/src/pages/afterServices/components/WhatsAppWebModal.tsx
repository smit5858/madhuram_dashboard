import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Check, Copy, Download, ExternalLink, Loader2, MessageCircle, Share2, XCircle } from "lucide-react";
import type { AfterServiceData } from "@/services/afterService.service";
import { canShareFiles, downloadBlob, shareFile } from "@/shared/utils/fileShare";
import { buildAfterServiceMessage, getWhatsAppWebUrl, isShareSheetFile } from "@/shared/utils/afterServiceShare";
import FileTypeIcon from "./FileTypeIcon";
import { afterServiceShareFilesQuery } from "./afterServiceShareFiles";

/** Images go on the clipboard as PNG (the only image type browsers reliably allow writing). */
const copyImageToClipboard = async (file: File) => {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Copy failed"))), "image/png"));
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
};

// Clipboard image writes need a secure context (https or localhost).
const canCopyImages = typeof window !== "undefined" && window.isSecureContext && typeof ClipboardItem !== "undefined" && !!navigator.clipboard?.write;

// Desktop flow: WhatsApp Web can't be handed files by another site, so the message goes in through
// the web.whatsapp.com/send link (pick the customer there) and the photos are added by pasting
// (Copy → Ctrl+V in the chat) or by dragging in the downloaded files.
const WhatsAppWebModal = ({ entry, onClose }: { entry: AfterServiceData; onClose: () => void }) => {
  const message = buildAfterServiceMessage(entry);
  const files = entry.files;
  const { data: loaded, isLoading, isError } = useQuery({ ...afterServiceShareFilesQuery(entry, files), enabled: files.length > 0 });
  const [copiedId, setCopiedId] = useState<number | null>(null);

  // Thumbnails for the image files (object URLs released on close).
  const previews = useMemo(
    () => (loaded || []).map((file, i) => ({ meta: files[i], file, url: file.type.startsWith("image/") ? URL.createObjectURL(file) : null })),
    [loaded, files]
  );
  useEffect(() => () => previews.forEach((p) => p.url && URL.revokeObjectURL(p.url)), [previews]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const openWhatsAppWeb = () => {
    // Named target so repeated sends reuse the same WhatsApp Web tab instead of opening new ones.
    const win = window.open(getWhatsAppWebUrl(message), "madhuram_whatsapp_web");
    if (win) win.opener = null;
  };

  const copyImage = async (id: number, file: File) => {
    try {
      await copyImageToClipboard(file);
      setCopiedId(id);
      toast.success("Photo copied — press Ctrl+V in the WhatsApp chat");
    } catch {
      toast.error("Could not copy this photo — download it instead");
    }
  };

  const downloadAll = () => previews.forEach((p) => downloadBlob(p.file, p.meta.originalName));

  const shareable = previews.filter((p) => isShareSheetFile(p.meta)).map((p) => p.file);
  const useShareSheet = async () => {
    try {
      if (await shareFile(shareable, { title: entry.title, text: message })) onClose();
    } catch {
      toast.error("This computer's share menu can't send these files");
    }
  };

  return (
    <div
      className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <MessageCircle className="h-4 w-4 text-green-600" /> Send on WhatsApp Web
          </h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <XCircle className="h-5 w-5" />
          </button>
        </div>

        <div className="flex flex-col gap-5 overflow-y-auto px-5 py-4">
          <section className="flex flex-col gap-2">
            <p className="text-xs font-semibold text-slate-700">1. Open WhatsApp Web, pick the customer — the message is filled in</p>
            <button
              type="button"
              onClick={openWhatsAppWeb}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-700"
            >
              <ExternalLink className="h-4 w-4" /> Open WhatsApp Web
            </button>
          </section>

          {files.length > 0 && (
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-700">2. Add the files to the chat</p>
                <button
                  type="button"
                  onClick={downloadAll}
                  disabled={!loaded}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#3d6fe0] hover:text-[#3162d2] disabled:opacity-40"
                >
                  <Download className="h-3.5 w-3.5" /> Download all
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                {canCopyImages ? "Copy a photo and press Ctrl+V in the chat, or " : ""}download them and drag them into the chat window.
              </p>

              {isLoading ? (
                <div className="flex h-20 items-center justify-center text-xs text-slate-400">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading files...
                </div>
              ) : isError ? (
                <p className="text-xs text-rose-600">Could not load the files. Close and try again.</p>
              ) : (
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {previews.map(({ meta, file, url }) => (
                    <li key={meta.id} className="flex items-center gap-3 px-3 py-2">
                      {url ? (
                        <img src={url} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover ring-1 ring-slate-200" />
                      ) : (
                        <FileTypeIcon name={meta.originalName} />
                      )}
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-800">{meta.originalName}</span>
                      {url && canCopyImages && (
                        <button
                          type="button"
                          onClick={() => copyImage(meta.id, file)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          {copiedId === meta.id ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
                          {copiedId === meta.id ? "Copied" : "Copy"}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => downloadBlob(file, meta.originalName)}
                        className="rounded-lg p-1.5 text-blue-600 hover:bg-blue-50"
                        title="Download"
                      >
                        <Download className="h-4 w-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>

        {canShareFiles && shareable.length > 0 && (
          <div className="border-t border-slate-100 px-5 py-3">
            <button type="button" onClick={useShareSheet} className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900">
              <Share2 className="h-3.5 w-3.5" /> Or use this computer's share menu (WhatsApp Desktop app)
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default WhatsAppWebModal;
