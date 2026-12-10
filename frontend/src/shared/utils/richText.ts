import { toAbsoluteApiUrl } from "@/services/http-service";

/**
 * Helpers for rich product descriptions (HTML from shared/components/richText/RichTextEditor).
 *
 * Stored HTML is sanitized by the backend (services/productDescription.service.js) and its images
 * point at API-relative paths (/public/product-media/<key>). Before rendering, toDisplayHtml runs the
 * same whitelist again in the browser (defense in depth) and turns those paths into absolute URLs.
 */

/** Description images served by our API — the only images a description may contain. */
export const DESCRIPTION_MEDIA_RE = /\/public\/product-media\/([a-f0-9]{32})(?:[?#].*)?$/i;

const ALLOWED_TAGS = new Set(["p", "br", "h1", "h2", "h3", "strong", "b", "em", "i", "u", "s", "strike", "span", "a", "ul", "ol", "li", "img", "blockquote"]);
// Removed together with everything inside them (unlike other unknown tags, which are unwrapped).
const DROP_WITH_CONTENT = new Set(["script", "style", "iframe", "object", "embed", "noscript", "template", "svg", "math", "head", "title", "form", "textarea", "select", "button"]);
const ALLOWED_STYLES = ["color", "background-color", "text-align", "font-size"];
const SAFE_LINK_RE = /^(https?:|mailto:|tel:)/i;

const mediaUrl = (key: string) => toAbsoluteApiUrl(`/public/product-media/${key.toLowerCase()}`);

const cleanElement = (el: Element) => {
  for (const child of Array.from(el.children)) {
    const tag = child.tagName.toLowerCase();
    if (DROP_WITH_CONTENT.has(tag)) {
      child.remove();
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) {
      cleanElement(child);
      child.replaceWith(...Array.from(child.childNodes));
      continue;
    }

    const keptStyles = child instanceof HTMLElement
      ? ALLOWED_STYLES.map((p) => [p, child.style.getPropertyValue(p)] as const).filter(([, v]) => v && !/url\(|expression|javascript:/i.test(v))
      : [];
    for (const attr of Array.from(child.attributes)) {
      const name = attr.name.toLowerCase();
      const allowed = (tag === "a" && name === "href") || (tag === "img" && (name === "src" || name === "alt"));
      if (!allowed) child.removeAttribute(attr.name);
    }
    if (child instanceof HTMLElement) keptStyles.forEach(([p, v]) => child.style.setProperty(p, v));

    if (tag === "a") {
      const href = child.getAttribute("href")?.trim() ?? "";
      if (!SAFE_LINK_RE.test(href)) child.removeAttribute("href");
      child.setAttribute("target", "_blank");
      child.setAttribute("rel", "noopener noreferrer nofollow");
    }
    if (tag === "img") {
      const match = DESCRIPTION_MEDIA_RE.exec(child.getAttribute("src") ?? "");
      if (!match) {
        child.remove();
        continue;
      }
      child.setAttribute("src", mediaUrl(match[1]));
      child.setAttribute("loading", "lazy");
    }
    cleanElement(child);
  }
};

/** Whitelist-sanitized HTML with description images as absolute URLs — safe for dangerouslySetInnerHTML.
 *  DOMParser documents are inert: nothing in `html` runs or loads while it is being cleaned. */
export const toDisplayHtml = (html: string): string => {
  const doc = new DOMParser().parseFromString(`<!DOCTYPE html><body>${html}</body>`, "text/html");
  cleanElement(doc.body);
  return doc.body.innerHTML;
};

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// Lines starting with "-", "•" or "*" were the feature list in plain-text descriptions.
const BULLET_RE = /^\s*[-•*]\s+/;

/** Older (plain-text) descriptions as editor HTML: one paragraph per line, "- " lines as a bullet list. */
export const plainTextToHtml = (text: string | null | undefined): string => {
  if (!text || !text.trim()) return "";
  const out: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) out.push(`<ul>${list.map((li) => `<li>${escapeHtml(li)}</li>`).join("")}</ul>`);
    list = [];
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (BULLET_RE.test(line)) {
      list.push(line.replace(BULLET_RE, ""));
      continue;
    }
    flush();
    if (line) out.push(`<p>${escapeHtml(line)}</p>`);
  }
  flush();
  return out.join("");
};

/** HTML to load into the editor / render for a product: its rich description, or the converted plain one. */
export const productDescriptionHtml = (p: { descriptionHtml?: string | null; description?: string | null }): string =>
  p.descriptionHtml || plainTextToHtml(p.description);

// ---------------------------------------------------------------------------------------------
// WhatsApp text
// ---------------------------------------------------------------------------------------------

/** Wraps text in a WhatsApp marker (*bold*, _italic_, ~strike~). WhatsApp only honours a marker that
 *  touches non-space characters and never spans lines, so it's applied per line, spaces kept outside. */
const waWrap = (text: string, marker: string) =>
  text
    .split("\n")
    .map((line) => {
      const m = /^(\s*)(.*?)(\s*)$/.exec(line);
      return m && m[2] ? `${m[1]}${marker}${m[2]}${marker}${m[3]}` : line;
    })
    .join("\n");

const waInline = (node: Node): string => {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replace(/\u00a0/g, " ");
  if (!(node instanceof Element)) return "";
  const tag = node.tagName.toLowerCase();
  if (tag === "br") return "\n";
  if (tag === "img") return "";
  const inner = Array.from(node.childNodes).map(waInline).join("");
  switch (tag) {
    case "strong":
    case "b":
      return waWrap(inner, "*");
    case "em":
    case "i":
      return waWrap(inner, "_");
    case "s":
    case "strike":
      return waWrap(inner, "~");
    case "a": {
      const href = node.getAttribute("href") ?? "";
      return SAFE_LINK_RE.test(href) && href !== inner.trim() ? `${inner} (${href})` : inner;
    }
    default:
      return inner; // u (WhatsApp has no underline), span, …
  }
};

const waList = (list: Element, depth: number): string[] => {
  const ordered = list.tagName.toLowerCase() === "ol";
  const indent = "    ".repeat(depth);
  const lines: string[] = [];
  Array.from(list.children).forEach((li, i) => {
    const nested = Array.from(li.children).filter((c) => /^(ul|ol)$/i.test(c.tagName));
    const text = Array.from(li.childNodes)
      .filter((c) => !(c instanceof Element && /^(ul|ol)$/i.test(c.tagName)))
      .map(waInline)
      .join("")
      .trim();
    lines.push(`${indent}${ordered ? `${i + 1}.` : "•"} ${text}`);
    nested.forEach((n) => lines.push(...waList(n, depth + 1)));
  });
  return lines;
};

/** Rich description HTML as WhatsApp-formatted text: headings and bold → *bold*, italic → _italic_,
 *  strikethrough → ~strike~, lists → "•" / "1." lines. Images can't travel in text and are left out. */
export const htmlToWhatsAppText = (html: string): string => {
  const doc = new DOMParser().parseFromString(`<!DOCTYPE html><body>${toDisplayHtml(html)}</body>`, "text/html");
  const lines: string[] = [];
  for (const node of Array.from(doc.body.childNodes)) {
    if (!(node instanceof Element)) {
      const text = waInline(node).trim();
      if (text) lines.push(text);
      continue;
    }
    const tag = node.tagName.toLowerCase();
    if (tag === "ul" || tag === "ol") lines.push(...waList(node, 0));
    else if (/^h[1-6]$/.test(tag)) lines.push(waWrap(waInline(node).trim(), "*"));
    else if (tag === "blockquote") lines.push(`> ${waInline(node).trim()}`);
    else lines.push(waInline(node).replace(/[ \t]+$/gm, ""));
  }
  // Keep the author's blank lines, but never more than one in a row and none at the ends.
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
};

/** Absolute URLs of the images embedded in a rich description, in order. */
export const descriptionImageUrls = (html: string | null | undefined): string[] =>
  html ? [...new Set([...html.matchAll(/\/public\/product-media\/([a-f0-9]{32})/gi)].map((m) => mediaUrl(m[1])))] : [];
