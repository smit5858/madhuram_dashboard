import type { AfterServiceData, AfterServiceFileData } from "@/services/afterService.service";
import { formatFileSize } from "@/shared/constants/afterServiceFiles";

/**
 * Sharing an After Service on WhatsApp: photos are attached directly through the device share sheet
 * when possible (WhatsApp keeps the text as their caption); every other file — any type, any size —
 * goes in the message as a public download link. Browsers can't hand firmware/zip/Office/exe files
 * or more than 10 files / ~50 MB to WhatsApp, which is why links are used for the rest.
 */
const ATTACH_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp"]);
const SHARE_SHEET_MAX_FILES = 10;
const SHARE_SHEET_MAX_BYTES = 50 * 1024 * 1024;

/** Photos that can be attached together in one share sheet, staying within the browser's limits. */
export const pickAttachablePhotos = <T extends Pick<AfterServiceFileData, "extension" | "sizeBytes">>(files: T[]): T[] => {
  const picked: T[] = [];
  let total = 0;
  for (const file of files) {
    if (!ATTACH_EXTENSIONS.has(file.extension) || picked.length >= SHARE_SHEET_MAX_FILES) continue;
    const size = Number(file.sizeBytes) || 0;
    if (total + size > SHARE_SHEET_MAX_BYTES) continue;
    picked.push(file);
    total += size;
  }
  return picked;
};

/** Message sent on WhatsApp: bold title, the text, then one download link per linked file. */
export const buildAfterServiceMessage = (
  entry: Pick<AfterServiceData, "title" | "description">,
  links: { file: Pick<AfterServiceFileData, "originalName" | "sizeBytes">; url: string }[] = []
): string => {
  const fileLines = links.map(({ file, url }) => `📎 ${file.originalName} (${formatFileSize(Number(file.sizeBytes))})\n${url}`);
  const filesBlock = fileLines.length ? `*Download files:*\n\n${fileLines.join("\n\n")}` : null;
  return [`*${entry.title}*`, entry.description?.trim() || null, filesBlock].filter(Boolean).join("\n\n");
};

/** WhatsApp click-to-chat with the text filled in and no phone number: on a computer WhatsApp asks
 *  "Desktop app or WhatsApp Web", then the customer is picked there; on a phone it opens the app.
 *  api.whatsapp.com/send is what wa.me redirects to — used directly because wa.me's redirect garbles
 *  emoji/Gujarati text (see courierShare.ts). */
export const getWhatsAppTextUrl = (text: string): string => `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;

