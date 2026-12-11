const crypto = require("crypto");
const { Op } = require("sequelize");
const sanitizeHtml = require("sanitize-html");
const { ProductMedia } = require("../models");
const { detectImageType } = require("./productImage.service");
const logger = require("../helper/logger");

// Rich product descriptions: the product form's editor (Quill, frontend
// shared/components/richText/RichTextEditor.tsx) sends HTML. Every write goes through
// prepareDescription below, which sanitizes it against an explicit whitelist and derives the
// plain-text `description` column from it. The public product endpoint sanitizes again on read.

const MAX_HTML_LENGTH = 500_000; // characters of HTML (images are links, never inline data)
const MAX_TEXT_LENGTH = 5_000; // characters of visible text — kept in sync with frontend product.validation.ts

// Images inside a description may only point at our own description-media store. Stored as this
// API-relative path; the frontend prefixes its API base URL when rendering (a reverse proxy may mount
// the API under e.g. /api, which this server can't see). Absolute URLs to the same path are accepted
// on save and normalized back to the relative form.
const MEDIA_PATH_PREFIX = "/public/product-media/";
const MEDIA_SRC_RE = /\/public\/product-media\/([a-f0-9]{32})(?:[?#].*)?$/i;
const ORPHAN_MEDIA_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const httpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

const COLOR_RE = [/^#[0-9a-f]{3,8}$/i, /^[a-z]{3,20}$/i,/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+))?\s*\)$/i];

// Mirrors the editor's toolbar: headings, inline formats, colors, sizes, alignment, lists, links, images.
// font-size values are the editor's size picker options (RichTextEditor.tsx#FONT_SIZES).
const SANITIZE_OPTIONS = {
  allowedTags: ["p", "br", "h1", "h2", "h3", "strong", "b", "em", "i", "u", "s", "strike", "span", "a", "ul", "ol", "li", "img", "blockquote"],
  allowedAttributes: {
    a: ["href", "target", "rel"],
    img: ["src", "alt"],
    "*": ["style"],
  },
  allowedStyles: {
    "*": {
      color: COLOR_RE,
      "background-color": COLOR_RE,
      "text-align": [/^(left|right|center|justify)$/],
      "font-size": [/^(12|18|24|32)px$/],
    },
  },
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowedSchemesAppliedToAttributes: ["href", "src"],
  allowProtocolRelative: false,
  transformTags: {
    // Every link opens in a new tab without giving the target page access to ours.
    a: (tagName, attribs) => ({
      tagName,
      attribs: { ...(attribs.href ? { href: attribs.href } : {}), target: "_blank", rel: "noopener noreferrer nofollow" },
    }),
    img: (tagName, attribs) => {
      const match = MEDIA_SRC_RE.exec(attribs.src || "");
      return { tagName, attribs: match ? { src: `${MEDIA_PATH_PREFIX}${match[1].toLowerCase()}`, alt: attribs.alt || "" } : {} };
    },
  },
  // Images not served from our media store (external, data: URIs) are dropped entirely.
  exclusiveFilter: (frame) => frame.tag === "img" && !frame.attribs.src,
};

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeEntities = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });

/**
 * Plain text of sanitized description HTML — one line per paragraph/heading, list items prefixed
 * with "- " (the share PDF and WhatsApp text treat those lines as the feature list).
 */
const htmlToPlainText = (html) =>
  decodeEntities(
    html
      .replace(/<li[^>]*>/gi, "- ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|h[1-6]|li|blockquote|ul|ol)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/ /g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line && line !== "-")
    .join("\n");

/** Sanitizes editor HTML. Returns { html, text, mediaKeys }; html/text are null when nothing is left. */
const sanitizeDescriptionHtml = (input) => {
  if (input === null || input === undefined) return { html: null, text: null, mediaKeys: [] };
  if (typeof input !== "string") throw httpError("descriptionHtml must be a string", 400);
  if (input.length > MAX_HTML_LENGTH) throw httpError("Description is too long", 400);

  // Quill 2.0.3's getSemanticHTML writes every space as &nbsp;, which stops lines from wrapping.
  const html = sanitizeHtml(input, SANITIZE_OPTIONS).replace(/&nbsp;| /g, " ").trim();
  const text = htmlToPlainText(html);
  const mediaKeys = [...html.matchAll(/\/public\/product-media\/([a-f0-9]{32})/g)].map((m) => m[1]);

  if (!text && mediaKeys.length === 0) return { html: null, text: null, mediaKeys: [] };
  return { html, text: text || null, mediaKeys: [...new Set(mediaKeys)] };
};

/**
 * Resolves the description fields of a create/update request body:
 * - `descriptionHtml` present → sanitized HTML + plain text derived from it.
 * - only `description` (older callers, e.g. the Sells quick-add) → plain text, rich copy cleared.
 * Returns null when the body changes neither (update leaves both columns as they are).
 */
const prepareDescription = ({ description, descriptionHtml }) => {
  if (descriptionHtml !== undefined) {
    const { html, text, mediaKeys } = sanitizeDescriptionHtml(descriptionHtml);
    if (text && text.length > MAX_TEXT_LENGTH) throw httpError(`Description must be under ${MAX_TEXT_LENGTH} characters`, 400);
    return { description: text, descriptionHtml: html, mediaKeys };
  }
  if (description !== undefined) {
    const text = description === null ? null : String(description);
    if (text && text.length > MAX_TEXT_LENGTH) throw httpError(`Description must be under ${MAX_TEXT_LENGTH} characters`, 400);
    return { description: text || null, descriptionHtml: null, mediaKeys: [] };
  }
  return null;
};

/** Stores one description image (JPEG/PNG, checked by magic bytes) and returns its public path. */
const addDescriptionMedia = async (buffer, userId) => {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw httpError("No image received", 400);
  const type = detectImageType(buffer);
  if (!type) throw httpError("Only JPEG or PNG images are supported", 400);

  const mediaKey = crypto.randomBytes(16).toString("hex");
  await ProductMedia.create({ mediaKey, data: buffer, mimeType: type.mime, size: buffer.length, createdBy: userId ?? null });
  return { mediaKey, path: `${MEDIA_PATH_PREFIX}${mediaKey}` };
};

/** Claims not-yet-linked description images used by a product's saved description. */
const linkDescriptionMedia = async (productId, mediaKeys, { transaction } = {}) => {
  if (!mediaKeys || mediaKeys.length === 0) return;
  await ProductMedia.update({ productId }, { where: { mediaKey: { [Op.in]: mediaKeys }, productId: null }, transaction });
};

/** Claims not-yet-linked images used by a complaint's saved rich reason. */
const linkComplaintMedia = async (complaintId, mediaKeys, { transaction } = {}) => {
  if (!mediaKeys || mediaKeys.length === 0) return;
  await ProductMedia.update(
    { complaintId },
    { where: { mediaKey: { [Op.in]: mediaKeys }, productId: null, complaintId: null }, transaction }
  );
};

/** One description image including its binary, or null. */
const getDescriptionMedia = (mediaKey) =>
  /^[a-f0-9]{32}$/i.test(mediaKey || "") ? ProductMedia.findOne({ where: { mediaKey: mediaKey.toLowerCase() } }) : null;

/** Removes images uploaded in the editor but never saved with a product or complaint (form closed, image deleted before saving). */
const cleanupOrphanProductMedia = async () => {
  try {
    const removed = await ProductMedia.destroy({
      where: { productId: null, complaintId: null, createdAt: { [Op.lt]: new Date(Date.now() - ORPHAN_MEDIA_MAX_AGE_MS) } },
    });
    if (removed) logger.info(`Removed ${removed} unused product description image(s)`);
  } catch (err) {
    logger.error(`Failed to clean up unused product description images: ${err.message}`);
  }
};

/** Random, URL-safe id for a product's public page (16 chars). */
const generateShareKey = () => crypto.randomBytes(12).toString("base64url");

module.exports = {
  MAX_TEXT_LENGTH,
  sanitizeDescriptionHtml,
  htmlToPlainText,
  prepareDescription,
  addDescriptionMedia,
  linkDescriptionMedia,
  linkComplaintMedia,
  getDescriptionMedia,
  cleanupOrphanProductMedia,
  generateShareKey,
};
