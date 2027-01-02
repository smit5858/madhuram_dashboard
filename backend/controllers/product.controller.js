const { Product, Stock, SerialUnit, Dealer, SaleItem, Sale, StockMovement } = require("../models");
const sequelize = require("../config/db");
const { Op } = require("sequelize");
const inventoryService = require("../services/inventory.service");
const { STOCK_TRACKED_TYPES } = inventoryService;
const { exportProducts: exportProductFile } = require("../services/productExport.service");
const { generateProductSharePdf } = require("../services/productShare.service");
const productImageService = require("../services/productImage.service");
const productDescriptionService = require("../services/productDescription.service");
const softwarePdfService = require("../services/softwarePdf.service");

const VALID_PRODUCT_TYPES = ["NON_SERIAL", "SERIALIZED", "SOFTWARE", "HARDWARE_ORDER_BASED"];

const DEALER_ATTRS = ["id", "name"];

// Bulk group-count of serial_units by productId/status for a page of SERIALIZED products —
// one query instead of N, mirrors inventoryService.getSerialAvailability's per-product version.
const getSerialCountsForProducts = async (productIds) => {
  if (!productIds.length) return {};
  const rows = await SerialUnit.findAll({
    where: { productId: { [Op.in]: productIds } },
    attributes: ["productId", "status", [sequelize.fn("COUNT", sequelize.col("id")), "count"]],
    group: ["productId", "status"],
    raw: true,
  });
  const byProduct = {};
  for (const row of rows) {
    if (!byProduct[row.productId]) byProduct[row.productId] = { AVAILABLE: 0, RESERVED: 0, SOLD: 0 };
    byProduct[row.productId][row.status] = parseInt(row.count, 10) || 0;
  }
  // AVAILABLE units already claimed by a sale whose serial hasn't been picked in Courier yet
  // aren't free stock — same adjustment as inventoryService.getSerialAvailability.
  const unassigned = await inventoryService.getUnassignedSerialDemand(productIds);
  for (const [productId, count] of Object.entries(unassigned)) {
    if (byProduct[productId]) byProduct[productId].AVAILABLE = Math.max(0, byProduct[productId].AVAILABLE - count);
  }
  return byProduct;
};

// Per-unit purchase/selling price varies across a SERIALIZED product's batches, so the list view
// (which has room for only one price pair per row) shows the most recently received unit's price
// rather than a meaningless product-level average — mirrors how STOCK_TRACKED_TYPES always show
// the latest Stock-row price. Rows come back ordered newest-first, so the first row seen per
// product is its latest.
const getLatestSerialPricesForProducts = async (productIds) => {
  if (!productIds.length) return {};
  const rows = await SerialUnit.findAll({
    where: { productId: { [Op.in]: productIds } },
    attributes: ["productId", "purchasePrice", "sellingPrice", "dealerId"],
    include: [{ model: Dealer, attributes: DEALER_ATTRS }],
    order: [
      ["receivedAt", "DESC"],
      ["id", "DESC"],
    ],
  });
  const byProduct = {};
  for (const row of rows) {
    if (!(row.productId in byProduct)) {
      byProduct[row.productId] = {
        purchasePrice: row.purchasePrice,
        sellingPrice: row.sellingPrice,
        dealer: row.Dealer ? { id: row.Dealer.id, name: row.Dealer.name } : null,
      };
    }
  }
  return byProduct;
};

// imagesByProduct: { [productId]: [{ id }, …] } from productImageService — photo refs only (cover
// first); the binaries are fetched separately via GET /products/:id/images/:imageId.
const serializeProduct = (p, serialCounts, latestSerialPrices = {}, imagesByProduct = {}) => {
  const images = imagesByProduct[p.id] || [];
  const base = {
    id: p.id,
    name: p.name,
    description: p.description,
    descriptionHtml: p.descriptionHtml ?? null,
    productType: p.productType,
    isActive: p.isActive,
    isMasterProduct: p.isMasterProduct,
    isPublished: !!p.isPublished,
    shareKey: p.isPublished ? p.shareKey : null,
    images,
    hasImage: images.length > 0,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };

  if (p.productType === "SOFTWARE") {
    // No physical/warehouse stock concept — currentStock/reserved/available are reported as
    // null ("not applicable"), distinct from a real, meaningful 0. The Stock row still exists
    // (permanently pinned at quantity 0) purely to hold purchasePrice/sellingPrice, same fields as
    // NON_SERIAL/HARDWARE_ORDER_BASED — never touched by any reserve/fulfill/receive logic.
    const stock = p.Stock;
    return {
      ...base,
      currentStock: null,
      reserved: null,
      available: null,
      purchasePrice: stock ? stock.purchasePrice : null,
      sellingPrice: stock ? stock.sellingPrice : null,
      dealer: null,
      pdf: softwarePdfService.serializePdf(p),
    };
  }

  if (STOCK_TRACKED_TYPES.includes(p.productType)) {
    // NON_SERIAL and HARDWARE_ORDER_BASED — identical Stock-row shape. HARDWARE_ORDER_BASED
    // simply starts (and stays) at quantity 0 until "Receive Stock" is used to arrange/procure
    // it per order, so these numbers are real and meaningful, just usually 0.
    const stock = p.Stock;
    const quantity = stock ? stock.quantity : 0;
    const reserved = stock ? stock.reserved : 0;
    return {
      ...base,
      currentStock: quantity,
      reserved,
      available: Math.max(0, quantity - reserved),
      purchasePrice: stock ? stock.purchasePrice : null,
      sellingPrice: stock ? stock.sellingPrice : null,
      dealer: stock && stock.Dealer ? { id: stock.Dealer.id, name: stock.Dealer.name } : null,
    };
  }

  // SERIALIZED — availability always derived from serial_units, never a stored counter.
  const counts = serialCounts[p.id] || { AVAILABLE: 0, RESERVED: 0, SOLD: 0 };
  const latest = latestSerialPrices[p.id] || null;
  return {
    ...base,
    currentStock: counts.AVAILABLE,
    reserved: counts.RESERVED,
    available: counts.AVAILABLE,
    sold: counts.SOLD,
    purchasePrice: latest ? latest.purchasePrice : null,
    sellingPrice: latest ? latest.sellingPrice : null,
    dealer: latest ? latest.dealer || null : null,
  };
};

// Shared by GET /products and GET /software. `forcedType` pins the list to one product type
// regardless of the query string (the Software page must never see other types).
const listProducts = async (req, res, { forcedType } = {}) => {
  try {
    const { search, productType, excludeType, status, masterOnly, page, limit } = req.query;

    const where = {};

    if (search && search.trim()) {
      const s = `%${search.trim()}%`;
      where[Op.or] = [{ name: { [Op.like]: s } }, { description: { [Op.like]: s } }];
    }

    if (forcedType) {
      where.productType = forcedType;
    } else if (productType && VALID_PRODUCT_TYPES.includes(productType)) {
      where.productType = productType;
    } else if (excludeType && VALID_PRODUCT_TYPES.includes(excludeType)) {
      // The Products page lists every type except SOFTWARE, which has its own page.
      where.productType = { [Op.ne]: excludeType };
    }

    if (status === "active") {
      where.isActive = true;
    } else if (status === "inactive") {
      where.isActive = false;
    }

    // Excludes products quick-added from the Sells form without "Save as New Product" — those
    // rows exist only to back one sale's line item and aren't meant to show up in the master
    // product catalog. Callers that need every real product row (e.g. the Sells item picker,
    // which must still resolve/display one it just quick-added) simply omit this filter.
    if (masterOnly === "true") {
      where.isMasterProduct = true;
    }

    const pageNum = Math.max(parseInt(page, 10) || 1, 1);
    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 100);
    const offset = (pageNum - 1) * limitNum;

    const { count, rows } = await Product.findAndCountAll({
      where,
      include: {
        model: Stock,
        include: [{ model: Dealer, attributes: DEALER_ATTRS }],
      },
      order: [["name", "ASC"]],
      limit: limitNum,
      offset,
      distinct: true,
    });

    const serializedIds = rows.filter((p) => p.productType === "SERIALIZED").map((p) => p.id);
    const [serialCounts, latestSerialPrices, imagesByProduct] = await Promise.all([
      getSerialCountsForProducts(serializedIds),
      getLatestSerialPricesForProducts(serializedIds),
      productImageService.getImagesForProducts(rows.map((p) => p.id)),
    ]);

    const data = rows.map((p) => serializeProduct(p, serialCounts, latestSerialPrices, imagesByProduct));

    return res.status(200).json({
      success: true,
      data,
      meta: {
        page: pageNum,
        limit: limitNum,
        total: count,
        totalPages: Math.ceil(count / limitNum) || 1,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /products?search=&productType=&excludeType=&status=&masterOnly=&page=&limit=
exports.getProducts = (req, res) => listProducts(req, res);

// GET /software?search=&status=&masterOnly=&page=&limit=
exports.getSoftwareProducts = (req, res) => listProducts(req, res, { forcedType: "SOFTWARE" });

const VALID_EXPORT_FORMATS = ["excel", "pdf"];

// GET /products/export?format=excel|pdf — every product row in the database (active, inactive,
// sale-only, zero stock), deliberately ignoring list filters and pagination. Stock figures come
// from the same serializeProduct path as the list, and serialized counts/prices are fetched in
// bulk, so the whole export is a fixed handful of queries regardless of catalog size.
exports.exportProducts = async (req, res) => {
  try {
    const format = req.query.format || "excel";
    if (!VALID_EXPORT_FORMATS.includes(format)) {
      return res.status(400).json({ success: false, message: `format must be one of ${VALID_EXPORT_FORMATS.join(", ")}` });
    }

    const products = await Product.findAll({
      include: { model: Stock, include: [{ model: Dealer, attributes: DEALER_ATTRS }] },
      order: [
        ["name", "ASC"],
        ["id", "ASC"],
      ],
    });

    if (products.length === 0) {
      return res.status(404).json({ success: false, message: "No products available to export" });
    }

    const serializedIds = products.filter((p) => p.productType === "SERIALIZED").map((p) => p.id);
    const [serialCounts, latestSerialPrices] = await Promise.all([
      getSerialCountsForProducts(serializedIds),
      getLatestSerialPricesForProducts(serializedIds),
    ]);

    const rows = products.map((p) => serializeProduct(p, serialCounts, latestSerialPrices));
    await exportProductFile(format, rows, res);
  } catch (err) {
    // Once the file stream has started the status line is already sent — just drop the connection.
    if (res.headersSent) return res.destroy(err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /products/:id/share.pdf — customer-facing product catalogue card for the Products page Share
// action. Reuses serializeProduct for price/availability, then productShare.service whitelists only
// customer-safe fields (no purchase price, dealer, serials or stock counts ever reach the PDF).
exports.getProductSharePdf = async (req, res) => {
  try {
    const product = await Product.findByPk(req.params.id, { include: { model: Stock } });
    if (!product) {
      return res.status(404).json({ success: false, message: "Product not found" });
    }
    if (!product.isActive) {
      return res.status(400).json({ success: false, message: "Inactive products cannot be shared" });
    }

    // Optional share-only price (?price=52000) typed in the Share dialog — used for this PDF only and
    // never written to the database. price=0 hides the price; absent means the stored price.
    let priceOverride;
    if (req.query.price !== undefined) {
      priceOverride = Number(req.query.price);
      if (!Number.isFinite(priceOverride) || priceOverride < 0) {
        return res.status(400).json({ success: false, message: "price must be a non-negative number" });
      }
    }

    // Only the selling price is needed (no stock info is shared) — SERIALIZED prices live on its units.
    const latestSerialPrices = product.productType === "SERIALIZED" ? await getLatestSerialPricesForProducts([product.id]) : {};
    const shareData = serializeProduct(product, {}, latestSerialPrices);
    if (priceOverride !== undefined) shareData.sellingPrice = priceOverride > 0 ? priceOverride : null;

    return generateProductSharePdf(shareData, res, {
      images: await productImageService.getProductImageBuffers(product.id),
    });
  } catch (err) {
    if (res.headersSent) return res.destroy(err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /products/:id/images/:imageId — one product photo from the DB (authenticated; the frontend
// fetches it as a blob). A photo row is never modified — replacing means a new id — so it may be
// cached privately for a long time.
exports.getProductImage = async (req, res) => {
  try {
    const image = await productImageService.getProductImage(req.params.id, req.params.imageId);
    if (!image) {
      return res.status(404).json({ success: false, message: "Photo not found" });
    }
    res.set("Content-Type", image.mimeType);
    res.set("Cache-Control", "private, max-age=31536000, immutable");
    return res.send(image.data);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /products/:id/images — raw JPEG/PNG body (see routes: express.raw). Adds one photo (max 4).
exports.uploadProductImage = async (req, res) => {
  try {
    const images = await productImageService.addProductImage(req.params.id, req.body);
    return res.status(201).json({ success: true, message: "Product photo added", data: { images } });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// PUT /products/:id/images/:imageId/cover — make this photo the first (cover) one.
exports.setProductCoverImage = async (req, res) => {
  try {
    const images = await productImageService.setCoverImage(req.params.id, req.params.imageId);
    return res.status(200).json({ success: true, message: "Cover photo updated", data: { images } });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// DELETE /products/:id/images/:imageId
exports.deleteProductImage = async (req, res) => {
  try {
    const images = await productImageService.deleteProductImage(req.params.id, req.params.imageId);
    return res.status(200).json({ success: true, message: "Product photo removed", data: { images } });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// POST /software/:id/pdf — multipart, field "file" (see middlewares/softwarePdfUpload.js). Sets the
// item's single PDF, replacing any previous one.
exports.uploadSoftwarePdf = async (req, res) => {
  try {
    const pdf = await softwarePdfService.setPdf(req.params.id, req.file);
    return res.status(201).json({ success: true, message: "PDF uploaded", data: { pdf } });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// DELETE /software/:id/pdf
exports.deleteSoftwarePdf = async (req, res) => {
  try {
    await softwarePdfService.removePdf(req.params.id);
    return res.status(200).json({ success: true, message: "PDF removed", data: { pdf: null } });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// POST /products/description-media — raw JPEG/PNG body (see routes: rawImageBody). An image inserted
// into the rich description editor; returns its public path (/public/product-media/<key>), which the
// editor embeds. Not tied to a product yet — linked when the description is saved.
exports.uploadDescriptionMedia = async (req, res) => {
  try {
    const data = await productDescriptionService.addDescriptionMedia(req.body, req.user && req.user.id);
    return res.status(201).json({ success: true, message: "Image uploaded", data });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// PUT /products/:id/publish { isPublished: boolean } — turns the customer-facing public page on or
// off. Only active products can be published; the share key is created on first publish and kept
// afterwards, so re-publishing restores the same link.
exports.setProductPublished = async (req, res) => {
  try {
    const { isPublished } = req.body || {};
    if (typeof isPublished !== "boolean") {
      return res.status(400).json({ success: false, message: "isPublished must be true or false" });
    }
    const product = await Product.findByPk(req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, message: "Product not found" });
    }
    if (isPublished && (!product.isActive || !product.isMasterProduct)) {
      return res.status(400).json({ success: false, message: "Only active catalogue products can be published" });
    }

    product.isPublished = isPublished;
    if (isPublished && !product.shareKey) product.shareKey = productDescriptionService.generateShareKey();
    await product.save();

    return res.status(200).json({
      success: true,
      message: isPublished ? "Public product page published" : "Public product page unpublished",
      data: { isPublished: product.isPublished, shareKey: product.isPublished ? product.shareKey : null },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ---------------------------------------------------------------------------------------------
// Public (no login) — the customer-facing product page. A product is only visible while it is
// active, a catalogue product, and published; everything else answers 404 so unpublished products
// can't be told apart from missing ones.
// ---------------------------------------------------------------------------------------------

const findPublishedProduct = (shareKey, options = {}) =>
  typeof shareKey === "string" && /^[A-Za-z0-9_-]{8,32}$/.test(shareKey)
    ? Product.findOne({ where: { shareKey, isPublished: true, isActive: true, isMasterProduct: true }, ...options })
    : null;

// GET /public/products/:shareKey — explicit WHITELIST: name, formatted description, selling price and
// photo refs only. Purchase price, dealer, stock counts and serial numbers are never included.
exports.getPublicProduct = async (req, res) => {
  try {
    const product = await findPublishedProduct(req.params.shareKey, { include: { model: Stock } });
    if (!product) {
      return res.status(404).json({ success: false, message: "This product is not available" });
    }

    const latestSerialPrices = product.productType === "SERIALIZED" ? await getLatestSerialPricesForProducts([product.id]) : {};
    const { sellingPrice } = serializeProduct(product, {}, latestSerialPrices);
    const price = sellingPrice !== null && sellingPrice !== undefined ? Number(sellingPrice) : null;
    // Re-sanitized on read as well, in case a row was changed outside the API.
    const { html } = productDescriptionService.sanitizeDescriptionHtml(product.descriptionHtml);

    return res.status(200).json({
      success: true,
      data: {
        shareKey: product.shareKey,
        name: product.name,
        descriptionHtml: html,
        // Only for products saved before the rich editor existed (rendered as plain text).
        description: html ? null : product.description || null,
        sellingPrice: price !== null && Number.isFinite(price) && price > 0 ? price : null,
        images: await productImageService.listProductImages(product.id),
        updatedAt: product.updatedAt,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: "Could not load this product" });
  }
};

// Public addresses used inside the link-preview page below. A reverse proxy may mount this API under a
// path (e.g. https://example.com/api) that the server can't see, so set PUBLIC_API_URL in production;
// otherwise they're rebuilt from the (forwarded) request host. PUBLIC_APP_URL is the dashboard's own
// address (defaults to the same host, which is right when the dashboard is served at its root).
const firstHeader = (req, name) => (req.get(name) || "").split(",")[0].trim();
const requestOrigin = (req) => `${firstHeader(req, "x-forwarded-proto") || req.protocol}://${firstHeader(req, "x-forwarded-host") || req.get("host")}`;
const publicApiBase = (req) =>
  (process.env.PUBLIC_API_URL || `${requestOrigin(req)}${firstHeader(req, "x-forwarded-prefix")}`).replace(/\/+$/, "");
const publicAppBase = (req) => (process.env.PUBLIC_APP_URL || requestOrigin(req)).replace(/\/+$/, "");

const escapeAttr = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const slugify = (name) => String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
const formatInr = (n) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

// GET /public/p/:shareKey(/:slug) — the link put in WhatsApp messages. WhatsApp (and other apps) read
// its Open Graph tags to show a preview card with the product's cover PHOTO, name and price — the only
// way an image appears with a text share. People opening it are sent on to the dashboard's public
// product page (/p/:shareKey), which shows every photo and the formatted description.
exports.getPublicProductLinkPreview = async (req, res) => {
  const key = req.params.shareKey;
  const pageUrl = `${publicAppBase(req)}/p/${encodeURIComponent(key)}`;
  try {
    const product = await findPublishedProduct(key, { include: { model: Stock } });
    let meta = "";
    let title = "Madhuram Motors";
    if (product) {
      const latestSerialPrices = product.productType === "SERIALIZED" ? await getLatestSerialPricesForProducts([product.id]) : {};
      const { sellingPrice } = serializeProduct(product, {}, latestSerialPrices);
      const price = Number(sellingPrice);
      const [cover] = await productImageService.listProductImages(product.id);
      const summary = (product.description || "").replace(/\s+/g, " ").trim();
      const description = [price > 0 ? formatInr(price) : null, summary.length > 160 ? `${summary.slice(0, 157)}…` : summary]
        .filter(Boolean)
        .join(" · ");
      title = `${product.name} — Madhuram Motors`;
      const fullPageUrl = `${pageUrl}/${slugify(product.name)}`;
      const tags = [
        ["og:type", "product"],
        ["og:site_name", "Madhuram Motors"],
        ["og:title", product.name],
        ["og:description", description || "Car Diagnostic Solution"],
        ["og:url", fullPageUrl],
      ];
      if (cover) {
        tags.push(["og:image", `${publicApiBase(req)}/public/products/${encodeURIComponent(key)}/images/${cover.id}`]);
      }
      meta = tags.map(([p, c]) => `<meta property="${p}" content="${escapeAttr(c)}">`).join("\n");
      meta += `\n<meta name="twitter:card" content="${cover ? "summary_large_image" : "summary"}">`;
      meta += `\n<meta name="description" content="${escapeAttr(description)}">`;
    }
    const target = escapeAttr(pageUrl);
    res.status(product ? 200 : 404);
    res.set("Content-Type", "text/html; charset=utf-8");
    // Short cache so a preview refreshes after the product changes, without hammering the DB.
    res.set("Cache-Control", "public, max-age=300");
    return res.send(`<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeAttr(title)}</title>
${meta}
<meta http-equiv="refresh" content="0;url=${target}">
</head><body>
<p><a href="${target}">View product</a></p>
</body></html>`);
  } catch (err) {
    return res.redirect(302, pageUrl);
  }
};

const sendImage = (res, image, cacheControl) => {
  res.set("Content-Type", image.mimeType);
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Cache-Control", cacheControl);
  return res.send(image.data);
};

// GET /public/products/:shareKey/images/:imageId — a gallery photo of a published product.
// Cached only briefly, so unpublishing takes effect quickly.
exports.getPublicProductImage = async (req, res) => {
  try {
    const product = await findPublishedProduct(req.params.shareKey, { attributes: ["id"] });
    const image = product ? await productImageService.getProductImage(product.id, req.params.imageId) : null;
    if (!image) {
      return res.status(404).json({ success: false, message: "Photo not found" });
    }
    return sendImage(res, image, "public, max-age=3600");
  } catch (err) {
    return res.status(500).json({ success: false, message: "Could not load this photo" });
  }
};

// GET /public/product-media/:mediaKey — an image embedded in a rich description. Shown in the
// dashboard editor too, so it can't depend on the product being published; the 128-bit random key
// is what keeps it private. Never modified (a new image gets a new key), so it caches forever.
exports.getPublicDescriptionMedia = async (req, res) => {
  try {
    const media = await productDescriptionService.getDescriptionMedia(req.params.mediaKey);
    if (!media) {
      return res.status(404).json({ success: false, message: "Image not found" });
    }
    return sendImage(res, media, "public, max-age=31536000, immutable");
  } catch (err) {
    return res.status(500).json({ success: false, message: "Could not load this image" });
  }
};

// GET /public/software-pdf/:pdfKey(/:name) — the PDF link sent to a customer. The random key is the
// access control (independent of the public page being published); deactivating the item, or
// replacing/removing its PDF, turns the link off. The trailing name only makes the link readable.
exports.getPublicSoftwarePdf = async (req, res) => {
  try {
    const product = await softwarePdfService.findByPdfKey(req.params.pdfKey);
    if (!product) {
      return res.status(404).json({ success: false, message: "This file is not available" });
    }
    return await softwarePdfService.streamPdf(res, product);
  } catch (err) {
    if (res.headersSent) return res.destroy(err);
    return res.status(500).json({ success: false, message: "Could not load this file" });
  }
};

// GET /products/:id — SERIALIZED responses include the full per-unit list (§23): purchase
// provenance plus, for SOLD units, sale-side info read through saleItem -> sale, never duplicated.
exports.getProductById = async (req, res) => {
  try {
    const { id } = req.params;
    const product = await Product.findByPk(id, {
      include:
        // Only NON_SERIAL products have a Stock row — including it unconditionally is fine
        // either way since Sequelize just returns null for the missing side.
        { model: Stock, include: [{ model: Dealer, attributes: DEALER_ATTRS }] },
    });

    if (!product) {
      return res.status(404).json({ success: false, message: "Product not found" });
    }

    const imagesByProduct = { [product.id]: await productImageService.listProductImages(product.id) };

    if (product.productType === "SOFTWARE") {
      // No purchase history or serial units — just the base serialized shape.
      return res.status(200).json({ success: true, data: serializeProduct(product, {}, {}, imagesByProduct) });
    }

    if (STOCK_TRACKED_TYPES.includes(product.productType)) {
      const purchaseMovements = await StockMovement.findAll({
        where: { productId: id, type: "PURCHASE" },
        order: [
          ["purchaseDate", "ASC"],
          ["id", "ASC"],
        ],
      });

      // Same-day restocks are collapsed into one ledger row: quantities add up, and the
      // amount is the combined cost (qty * price per movement) so an average price falls
      // out naturally when the day's batches were bought at different rates.
      const groupsByDate = new Map();
      for (const m of purchaseMovements) {
        const key = m.purchaseDate ?? `__no-date-${m.id}`;
        if (!groupsByDate.has(key)) {
          groupsByDate.set(key, { id: m.id, purchaseDate: m.purchaseDate, quantity: 0, purchaseAmount: 0 });
        }
        const group = groupsByDate.get(key);
        group.quantity += m.quantity;
        group.purchaseAmount += m.purchasePrice != null ? Number(m.purchasePrice) * m.quantity : 0;
      }

      const data = {
        ...serializeProduct(product, {}, {}, imagesByProduct),
        purchases: Array.from(groupsByDate.values()),
        reservations: await inventoryService.getReservedLines(id),
      };
      return res.status(200).json({ success: true, data });
    }

    const units = await SerialUnit.findAll({
      where: { productId: id },
      include: [
        { model: Dealer, attributes: DEALER_ATTRS },
        {
          model: SaleItem,
          attributes: ["id", "sellingPrice", "createdAt"],
          include: [{ model: Sale, attributes: ["id", "invoiceNumber", "customerName", "createdAt"] }],
        },
      ],
      order: [["id", "ASC"]],
    });

    const counts = await inventoryService.getSerialAvailability(id);
    const waitingForSerial = await inventoryService.getUnassignedSerialLines(id);
    const latestSerialPrices = await getLatestSerialPricesForProducts([id]);
    const base = serializeProduct(
      product,
      { [id]: { AVAILABLE: counts.available, RESERVED: counts.reserved, SOLD: counts.sold } },
      latestSerialPrices,
      imagesByProduct
    );

    return res.status(200).json({
      success: true,
      data: {
        ...base,
        total: counts.total,
        reservations: await inventoryService.getReservedLines(id),
        // Sales still waiting for a serial pick in Courier — they hold AVAILABLE units by count,
        // which is why Available can be lower than the AVAILABLE rows in the unit list.
        waitingForSerial: waitingForSerial.map((l) => ({
          saleItemId: l.saleItemId,
          saleId: l.saleId,
          invoiceNumber: l.invoiceNumber,
          customerName: l.customerName,
          quantity: l.unassigned,
        })),
        units: units.map((u) => ({
          id: u.id,
          serialNumber: u.serialNumber,
          status: u.status,
          saleItemId: u.saleItemId,
          purchasePrice: u.purchasePrice,
          purchaseDate: u.purchaseDate,
          dealer: u.Dealer ? { id: u.Dealer.id, name: u.Dealer.name } : null,
          receivedAt: u.receivedAt,
          soldAt: u.soldAt,
          returnedAt: u.returnedAt,
          // Listed asking price until sold, then the price it actually sold for.
          sellingPrice: u.SaleItem ? u.SaleItem.sellingPrice : u.sellingPrice,
          sellingDate: u.SaleItem ? u.SaleItem.createdAt : null,
          customerName: u.SaleItem && u.SaleItem.Sale ? u.SaleItem.Sale.customerName : null,
          invoiceNumber: u.SaleItem && u.SaleItem.Sale ? u.SaleItem.Sale.invoiceNumber : null,
          saleId: u.SaleItem && u.SaleItem.Sale ? u.SaleItem.Sale.id : null,
          // Internal only: system-picked serial not yet confirmed (legacy auto-pick — see SerialUnit.autoPicked).
          autoPicked: !!u.autoPicked,
          confirmedAt: u.confirmedAt,
        })),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /products — combined creation (§25): NON_SERIAL optionally seeds Stock + an initial
// purchase movement in the same call; SERIALIZED optionally seeds its first serial units.
// Both are optional — "just the product, add inventory later via /inventory/receive" also works.
exports.createProduct = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const user = req.user;
    const { name, description, productType, quantity, purchasePrice, sellingPrice, dealerId, purchaseDate, units, isMasterProduct } =
      req.body || {};

    if (!name || !name.trim()) {
      await t.rollback();
      return res.status(400).json({ success: false, message: "Product name is required" });
    }
    if (productType !== undefined && !VALID_PRODUCT_TYPES.includes(productType)) {
      await t.rollback();
      return res.status(400).json({ success: false, message: `productType must be one of ${VALID_PRODUCT_TYPES.join(", ")}` });
    }
    const resolvedType = productType || "NON_SERIAL";
    // Defaults to true so every existing caller (the Products page "Add Product" flow) keeps
    // creating real master products — only the Sells quick-add modal ever sends `false`.
    const resolvedIsMaster = isMasterProduct === false ? false : true;
    const successMessage = resolvedIsMaster
      ? "Product created successfully"
      : "Product saved for this sale only — not added to the master product catalog";

    let dealer = null;
    if (dealerId) {
      dealer = await Dealer.findByPk(dealerId, { transaction: t });
      if (!dealer) {
        await t.rollback();
        return res.status(400).json({ success: false, message: "Selected dealer does not exist" });
      }
    }

    // Rich (descriptionHtml) or legacy plain description — sanitized; throws a 400 on bad input.
    const desc = productDescriptionService.prepareDescription({ description, descriptionHtml: req.body.descriptionHtml }) || {
      description: null,
      descriptionHtml: null,
      mediaKeys: [],
    };

    const product = await Product.create(
      {
        name: name.trim(),
        description: desc.description,
        descriptionHtml: desc.descriptionHtml,
        productType: resolvedType,
        isMasterProduct: resolvedIsMaster,
      },
      { transaction: t }
    );
    await productDescriptionService.linkDescriptionMedia(product.id, desc.mediaKeys, { transaction: t });

    if (resolvedType === "SOFTWARE") {
      // No quantity concept — no StockMovement. The Stock row exists solely to hold the
      // purchase/selling price (and dealer), permanently pinned at quantity 0.
      const stock = await Stock.create(
        { productId: product.id, quantity: 0, reserved: 0, purchasePrice: purchasePrice ?? null, sellingPrice: sellingPrice ?? null, dealerId: dealerId ?? null },
        { transaction: t }
      );
      await t.commit();
      return res.status(201).json({
        success: true,
        message: successMessage,
        data: serializeProduct({ ...product.toJSON(), Stock: stock.toJSON() }, {}),
      });
    }

    if (resolvedType === "HARDWARE_ORDER_BASED") {
      // Deliberately never reads req.body.quantity — this type always starts at 0 stock and is
      // procured per order via the existing Receive Stock flow, not pre-purchased in bulk. No
      // StockMovement here since nothing has actually been bought yet.
      const stock = await Stock.create(
        { productId: product.id, quantity: 0, reserved: 0, purchasePrice: purchasePrice ?? null, sellingPrice: sellingPrice ?? null, dealerId: dealerId ?? null },
        { transaction: t }
      );
      await t.commit();
      return res.status(201).json({
        success: true,
        message: successMessage,
        data: serializeProduct({ ...product.toJSON(), Stock: stock.toJSON() }, {}),
      });
    }

    if (resolvedType === "NON_SERIAL") {
      const initialQuantity = parseInt(quantity, 10) || 0;
      const stock = await Stock.create(
        {
          productId: product.id,
          quantity: initialQuantity,
          reserved: 0,
          purchasePrice: purchasePrice ?? null,
          sellingPrice: sellingPrice ?? null,
          dealerId: dealerId ?? null,
        },
        { transaction: t }
      );

      if (initialQuantity > 0) {
        await StockMovement.create(
          {
            productId: product.id,
            type: "PURCHASE",
            quantity: initialQuantity,
            reservedDelta: 0,
            purchasePrice: purchasePrice ?? null,
            dealerId: dealerId ?? null,
            purchaseDate: purchaseDate ?? null,
            referenceType: "manual",
            referenceId: null,
            createdBy: user.id,
            notes: "Initial stock on product creation",
          },
          { transaction: t }
        );
      }

      await t.commit();

      return res.status(201).json({
        success: true,
        message: successMessage,
        data: serializeProduct({ ...product.toJSON(), Stock: stock.toJSON() }, {}),
      });
    }

    // SERIALIZED
    const createdUnits = [];
    if (Array.isArray(units) && units.length > 0) {
      for (const u of units) {
        if (!u.serialNumber || !String(u.serialNumber).trim()) {
          await t.rollback();
          return res.status(400).json({ success: false, message: "Each unit requires a serialNumber" });
        }
        if (u.dealerId) {
          const dealer = await Dealer.findByPk(u.dealerId, { transaction: t });
          if (!dealer) {
            await t.rollback();
            return res.status(400).json({ success: false, message: "Selected dealer does not exist" });
          }
        }
        const unit = await SerialUnit.create(
          {
            productId: product.id,
            serialNumber: String(u.serialNumber).trim(),
            status: "AVAILABLE",
            purchasePrice: u.purchasePrice ?? null,
            sellingPrice: u.sellingPrice ?? null,
            purchaseDate: u.purchaseDate ?? new Date(),
            dealerId: u.dealerId ?? null,
            receivedAt: new Date(),
            createdBy: user.id,
          },
          { transaction: t }
        );
        createdUnits.push(unit);
      }

      await StockMovement.create(
        {
          productId: product.id,
          type: "PURCHASE",
          quantity: 0,
          reservedDelta: 0,
          referenceType: "manual",
          referenceId: null,
          createdBy: user.id,
          notes: `Received ${createdUnits.length} serial unit(s) on product creation`,
        },
        { transaction: t }
      );
    }

    await t.commit();

    // createdUnits are inserted in order, so the last one is the latest-added — same
    // "last added entry" rule getLatestSerialPricesForProducts applies for the list view.
    const lastUnit = createdUnits[createdUnits.length - 1];
    const latestPrices = lastUnit
      ? { [product.id]: { purchasePrice: lastUnit.purchasePrice, sellingPrice: lastUnit.sellingPrice } }
      : {};

    return res.status(201).json({
      success: true,
      message: successMessage,
      data: {
        ...serializeProduct(product, {}, latestPrices),
        units: createdUnits.map((u) => ({
          id: u.id,
          serialNumber: u.serialNumber,
          status: u.status,
          purchasePrice: u.purchasePrice,
          sellingPrice: u.sellingPrice,
          purchaseDate: u.purchaseDate,
        })),
      },
    });
  } catch (err) {
    if (!t.finished) await t.rollback();
    if (err.name === "SequelizeUniqueConstraintError") {
      return res.status(409).json({ success: false, message: "Product or serial number already exists" });
    }
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// PUT /products/:id
exports.updateProduct = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const user = req.user;
    const { id } = req.params;
    const { name, description, isActive, purchasePrice, sellingPrice, dealerId, quantity } = req.body || {};

    const product = await Product.findByPk(id, { transaction: t });
    if (!product) {
      await t.rollback();
      return res.status(404).json({ success: false, message: "Product not found" });
    }

    // productType is intentionally not editable here — changing it after stock/orders
    // already exist against the product would leave inventory data inconsistent.
    if (name !== undefined) product.name = name.trim();
    // Rich (descriptionHtml) or legacy plain description — sanitized; null when the body has neither.
    const desc = productDescriptionService.prepareDescription({ description, descriptionHtml: req.body.descriptionHtml });
    if (desc) {
      product.description = desc.description;
      product.descriptionHtml = desc.descriptionHtml;
    }
    if (isActive !== undefined) product.isActive = isActive;

    await product.save({ transaction: t });
    if (desc) await productDescriptionService.linkDescriptionMedia(product.id, desc.mediaKeys, { transaction: t });

    if (product.productType !== "SERIALIZED") {
      // NON_SERIAL, SOFTWARE, and HARDWARE_ORDER_BASED all carry a Stock row (see
      // serializeProduct) purely to hold sellingPrice/dealer — this branch covers all three.
      const [stock] = await Stock.findOrCreate({
        where: { productId: id },
        defaults: { productId: id, quantity: 0, reserved: 0 },
        transaction: t,
        lock: true,
      });

      if (sellingPrice !== undefined) {
        stock.sellingPrice = sellingPrice;
      }

      // Past StockMovement rows keep their own recorded price — this only changes the current value.
      if (purchasePrice !== undefined) {
        stock.purchasePrice = purchasePrice === "" ? null : purchasePrice;
      }

      if (dealerId !== undefined) {
        if (dealerId === null || dealerId === "") {
          stock.dealerId = null;
        } else {
          const dealer = await Dealer.findByPk(dealerId, { transaction: t });
          if (!dealer) {
            await t.rollback();
            return res.status(400).json({ success: false, message: "Selected dealer does not exist" });
          }
          stock.dealerId = dealer.id;
        }
      }

      await stock.save({ transaction: t });

      // Quantity is only settable for stock-tracked types (NON_SERIAL, HARDWARE_ORDER_BASED) —
      // SOFTWARE has no stock concept and stays pinned at 0. Delta is routed through
      // inventoryService.adjustStock so the reserved-quantity guard and StockMovement audit
      // trail stay consistent with every other place stock is mutated.
      if (quantity !== undefined && quantity !== null && quantity !== "" && STOCK_TRACKED_TYPES.includes(product.productType)) {
        const targetQuantity = parseInt(quantity, 10);
        if (isNaN(targetQuantity) || targetQuantity < 0) {
          await t.rollback();
          return res.status(400).json({ success: false, message: "quantity must be a non-negative integer" });
        }

        const delta = targetQuantity - stock.quantity;
        if (delta !== 0) {
          try {
            await inventoryService.adjustStock(
              {
                productId: id,
                delta,
                userId: user.id,
                notes: `Quantity updated to ${targetQuantity} via product edit`,
              },
              { transaction: t }
            );
          } catch (err) {
            await t.rollback();
            return res.status(err.statusCode || 400).json({ success: false, message: err.message });
          }
        }
      }
    } else {
      // SERIALIZED — price/dealer live on each unit. An edit applies only the fields sent, and only
      // to units still in stock (AVAILABLE); sold/reserved/returned units keep their own history.
      const unitChanges = {};
      if (purchasePrice !== undefined) unitChanges.purchasePrice = purchasePrice === "" ? null : purchasePrice;
      if (sellingPrice !== undefined) unitChanges.sellingPrice = sellingPrice === "" ? null : sellingPrice;
      if (dealerId !== undefined) {
        if (dealerId === null || dealerId === "") {
          unitChanges.dealerId = null;
        } else {
          const dealer = await Dealer.findByPk(dealerId, { transaction: t });
          if (!dealer) {
            await t.rollback();
            return res.status(400).json({ success: false, message: "Selected dealer does not exist" });
          }
          unitChanges.dealerId = dealer.id;
        }
      }
      if (Object.keys(unitChanges).length > 0) {
        const [updatedCount] = await SerialUnit.update(unitChanges, {
          where: { productId: id, status: "AVAILABLE" },
          transaction: t,
        });
        if (updatedCount > 0) {
          await StockMovement.create(
            {
              productId: id,
              type: "ADJUSTMENT",
              quantity: 0,
              reservedDelta: 0,
              referenceType: "manual",
              referenceId: null,
              createdBy: user.id,
              notes: `Product edit: updated ${Object.keys(unitChanges).join(", ")} on ${updatedCount} available serial unit(s)`,
            },
            { transaction: t }
          );
        }
      }
    }

    await t.commit();

    const refreshed = await Product.findByPk(id, {
      include: { model: Stock, include: [{ model: Dealer, attributes: DEALER_ATTRS }] },
    });

    const latestSerialPrices =
      refreshed.productType === "SERIALIZED" ? await getLatestSerialPricesForProducts([id]) : {};
    const imagesByProduct = { [refreshed.id]: await productImageService.listProductImages(refreshed.id) };

    return res.status(200).json({
      success: true,
      message: "Product updated successfully",
      data: serializeProduct(refreshed, {}, latestSerialPrices, imagesByProduct),
    });
  } catch (err) {
    if (!t.finished) await t.rollback();
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// DELETE /products/:id
exports.deleteProduct = async (req, res) => {
  try {
    const { id } = req.params;

    const product = await Product.findByPk(id);
    if (!product) {
      return res.status(404).json({ success: false, message: "Product not found" });
    }

    // Soft-delete: set isActive = false (preserves references in sells_items)
    product.isActive = false;
    await product.save();

    return res.status(200).json({
      success: true,
      message: "Product deactivated successfully",
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
