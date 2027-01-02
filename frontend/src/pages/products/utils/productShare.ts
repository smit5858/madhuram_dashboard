import type { ProductData, SoftwarePdfRef } from "@/services/product.service";
import { toAbsoluteApiUrl } from "@/services/http-service";
import { formatFileSize } from "@/shared/constants/afterServiceFiles";
import { htmlToWhatsAppText, toDisplayHtml } from "@/shared/utils/richText";

/** Shareable product link. It points at the API (backend public.routes.js), which serves WhatsApp the
 *  preview tags — cover photo, name, price — and sends people on to the public product page. */
export const productShareLink = (shareKey: string, name: string) => {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return toAbsoluteApiUrl(`/public/p/${encodeURIComponent(shareKey)}${slug ? `/${slug}` : ""}`);
};

/** No-login link to a software item's PDF. Works until the PDF is replaced/removed or the item deactivated. */
export const softwarePdfLink = (pdf: SoftwarePdfRef) =>
  toAbsoluteApiUrl(`/public/software-pdf/${encodeURIComponent(pdf.key)}/${encodeURIComponent(pdf.name)}`);

export const SHARE_COMPANY_NAME = "Madhuram Motors";
export const SHARE_TAGLINE = "Car Diagnostic Solution";

/** What a customer is allowed to see — nothing else from ProductData ever reaches the preview, the
 *  WhatsApp text or the PDF (purchase price, dealer, serials and all stock information stay internal). */
export interface CustomerProduct {
  id: number;
  name: string;
  description: string | null;
  features: string[];
  sellingPrice: number | null;
  /** Sanitized rich description (with formatting/images), when the product has one. */
  descriptionHtml: string | null;
  /** Public product page — only while the product is published. */
  publicUrl: string | null;
  /** Software's attached PDF, as a link the customer can open. */
  pdf: { name: string; sizeBytes: number; url: string } | null;
}

const hasValue = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== "";
// Lines starting with "-", "•" or "*" in the description are treated as a feature/spec list.
const BULLET_RE = /^\s*[-•*]\s+/;

/**
 * Explicit WHITELIST mapping — mirrors backend services/productShare.service.js#toCustomerProduct so
 * the preview and PDF always match. Empty fields become null/[] and are not rendered.
 */
export const toCustomerProduct = (p: ProductData): CustomerProduct => {
  const lines = hasValue(p.description)
    ? String(p.description).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    : [];
  const features = lines.filter((l) => BULLET_RE.test(l)).map((l) => l.replace(BULLET_RE, ""));
  const description = lines.filter((l) => !BULLET_RE.test(l)).join("\n");
  const price = hasValue(p.sellingPrice) ? Number(p.sellingPrice) : null;

  return {
    id: p.id,
    name: p.name,
    description: description || null,
    features,
    sellingPrice: price !== null && price > 0 ? price : null,
    descriptionHtml: p.descriptionHtml || null,
    publicUrl: p.isPublished && p.shareKey ? productShareLink(p.shareKey, p.name) : null,
    pdf: p.pdf ? { name: p.pdf.name, sizeBytes: p.pdf.sizeBytes, url: softwarePdfLink(p.pdf) } : null,
  };
};

export const formatSharePrice = (value: number) =>
  `₹${value.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

const DIVIDER = "━━━━━━━━━━━━━━━━━━";

/** WhatsApp product message — uses WhatsApp's own formatting (*bold*, _italic_) and sections
 *  separated by dividers, so it reads like a catalogue card rather than a plain text dump. */
export const buildProductShareMessage = (cp: CustomerProduct): string => {
  const lines: string[] = [
    `🚘 *${SHARE_COMPANY_NAME.toUpperCase()}*`,
    `_${SHARE_TAGLINE}_`,
    DIVIDER,
    "",
    `🛠️ *${cp.name}*`,
  ];
  if (cp.sellingPrice !== null) lines.push("", `💰 *Price:* *${formatSharePrice(cp.sellingPrice)}*`, "✅ 100% Genuine Product");
  // Rich descriptions keep their bold/italic/lists as WhatsApp formatting; older plain ones are split
  // into text + a feature list.
  const about = cp.descriptionHtml ? htmlToWhatsAppText(cp.descriptionHtml) : cp.description;
  if (about) lines.push("", "📝 *About this product*", about);
  if (!cp.descriptionHtml && cp.features.length) {
    lines.push("", "✨ *Key Features*");
    cp.features.forEach((f) => lines.push(`   ✔️ ${f}`));
  }
  // WhatsApp text can't carry photos or formatting — the public page shows both.
  if (cp.publicUrl) lines.push("", "🖼️ *View photos & full details:*", cp.publicUrl);
  if (cp.pdf) lines.push("", `📎 *PDF:* ${cp.pdf.name} (${formatFileSize(cp.pdf.sizeBytes)})`, cp.pdf.url);
  lines.push(
    "",
    DIVIDER,
    "📞 *Contact us for more details or to place your order.*",
    "",
    `🙏 Thank you for choosing *${SHARE_COMPANY_NAME}*!`
  );
  return lines.join("\n");
};

/** No customer is attached to a product, so this opens WhatsApp's own contact picker with the
 *  message ready. api.whatsapp.com/send, not wa.me — see courierShare.ts for why. */
export const getProductWhatsAppUrl = (cp: CustomerProduct) =>
  `https://api.whatsapp.com/send?text=${encodeURIComponent(buildProductShareMessage(cp))}`;

/** Kept in sync with backend productShare.service.js#productShareFileBase. */
export const productShareFileName = (cp: CustomerProduct) =>
  `${cp.name.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "Product"}_Madhuram-Motors.pdf`;

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** "Copy Details" as HTML — pastes with headings, bold, lists, links and images into email, Docs,
 *  Word etc. Description images are absolute public URLs, so they load wherever it is pasted. */
export const buildProductDetailsHtml = (cp: CustomerProduct): string => {
  const parts = [`<h2>${escapeHtml(cp.name)}</h2>`];
  if (cp.sellingPrice !== null) parts.push(`<p><strong>Price: ${escapeHtml(formatSharePrice(cp.sellingPrice))}</strong></p>`);
  if (cp.descriptionHtml) {
    parts.push(toDisplayHtml(cp.descriptionHtml));
  } else {
    if (cp.description) cp.description.split("\n").forEach((line) => parts.push(`<p>${escapeHtml(line)}</p>`));
    if (cp.features.length) parts.push(`<ul>${cp.features.map((f) => `<li>${escapeHtml(f)}</li>`).join("")}</ul>`);
  }
  if (cp.publicUrl) parts.push(`<p>Photos &amp; full details: <a href="${escapeHtml(cp.publicUrl)}">${escapeHtml(cp.publicUrl)}</a></p>`);
  if (cp.pdf) parts.push(`<p>PDF: <a href="${escapeHtml(cp.pdf.url)}">${escapeHtml(cp.pdf.name)}</a></p>`);
  parts.push(`<p><em>${escapeHtml(SHARE_COMPANY_NAME)} — ${escapeHtml(SHARE_TAGLINE)}</em></p>`);
  return parts.join("");
};

/** Copies rich HTML where the browser supports it (with the WhatsApp-style text as the plain fallback),
 *  otherwise plain text only. */
export const copyRichText = async (html: string, text: string) => {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([text], { type: "text/plain" }),
      }),
    ]);
    return;
  }
  await navigator.clipboard.writeText(text);
};
