import type { AfterServiceData, AfterServiceFileData } from "@/services/afterService.service";

/**
 * File types the browser share sheet accepts (Chrome's Web Share allow-list, intersected with what
 * After Services stores). Firmware, archives and Office files are refused by the browser, so those
 * have to be downloaded and attached in WhatsApp by hand.
 */
const SHARE_SHEET_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "pdf", "txt"]);

export const isShareSheetFile = (file: Pick<AfterServiceFileData, "extension">) => SHARE_SHEET_EXTENSIONS.has(file.extension);

/** Message sent with the files: bold title + the text, line breaks kept. */
export const buildAfterServiceMessage = (entry: Pick<AfterServiceData, "title" | "description">): string =>
  [`*${entry.title}*`, entry.description?.trim() || null].filter(Boolean).join("\n\n");

/** WhatsApp click-to-chat with the text filled in and no phone number: on a computer WhatsApp asks
 *  "Desktop app or WhatsApp Web", then the customer is picked there; on a phone it opens the app.
 *  api.whatsapp.com/send is what wa.me redirects to — used directly because wa.me's redirect garbles
 *  emoji/Gujarati text (see courierShare.ts). */
export const getWhatsAppTextUrl = (text: string): string => `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;

/** Phones/tablets use the device share sheet; computers use WhatsApp Web. */
export const isMobileDevice = (): boolean => {
  const uaData = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData;
  if (typeof uaData?.mobile === "boolean") return uaData.mobile;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
};

/** Text copy with an execCommand fallback for plain-http (non-secure) origins. */
export const copyText = async (text: string): Promise<void> => {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  if (!ok) throw new Error("Copy failed");
};

/** WhatsApp only keeps share-sheet text as a caption on photos/videos — with a PDF (or any other
 *  document) in the share it silently drops the text. */
export const shareDropsText = (files: File[]): boolean => files.some((f) => !f.type.startsWith("image/") && !f.type.startsWith("video/"));

/** Copies the message before a share that WhatsApp would strip the text from, so it can be pasted
 *  into the chat. Must run while the tap's user activation is still live. Resolves true if copied. */
export const copyMessageIfDropped = async (files: File[], message: string): Promise<boolean> => {
  if (!shareDropsText(files)) return false;
  try {
    await copyText(message);
    return true;
  } catch {
    return false;
  }
};
