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

/** Opens WhatsApp with the text filled in and lets the user pick the chat there (no phone number).
 *  api.whatsapp.com/send rather than wa.me for the encoding reason in courierShare.ts. */
export const getWhatsAppTextUrl = (text: string): string => `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;

/** Same, but straight into WhatsApp Web (desktop) — the customer is picked there. */
export const getWhatsAppWebUrl = (text: string): string => `https://web.whatsapp.com/send?text=${encodeURIComponent(text)}`;

/** Phones/tablets use the device share sheet; computers use WhatsApp Web. */
export const isMobileDevice = (): boolean => {
  const uaData = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData;
  if (typeof uaData?.mobile === "boolean") return uaData.mobile;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
};
