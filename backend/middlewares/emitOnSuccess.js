/**
 * emitOnSuccess.js
 *
 * Route middleware that emits realtime events AFTER a write request has succeeded — i.e. once
 * the response has been sent with a 2xx status. Every controller commits its transaction before
 * it responds (a rolled-back request always answers 4xx/5xx), so this is equivalent to emitting
 * in t.afterCommit() without threading the transaction into every controller and service.
 *
 * Usage in a route file:
 *   const realtime = emitOnSuccess("sale", ["sales:updated", ...BUNDLES.saleRipple]);
 *   router.post("/", authenticate, authorize("/sells", "create"),
 *     realtime("created", ["sales:created", ...BUNDLES.saleRipple]), saleController.createSale);
 *   router.put("/:id", authenticate, authorize("/sells", "update"), realtime("updated"), ...);
 *
 * Payload: { entity, action, id, ids?, saleId?, by: { id, name }, at } — never the record itself.
 */
const { emitEvent } = require("../socket");

const toId = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

/**
 * @param {string} entity          e.g. "sale", "courier", "customer"
 * @param {string[]} defaultEvents  events emitted when a route doesn't pass its own list
 * @returns {(action: string, events?: string[]) => import("express").RequestHandler}
 */
const emitOnSuccess = (entity, defaultEvents = []) => (action, events = defaultEvents) => (req, res, next) => {
  let responseBody;
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    responseBody = body;
    return originalJson(body);
  };

  res.on("finish", () => {
    if (res.statusCode < 200 || res.statusCode >= 300) return;
    if (responseBody && responseBody.success === false) return;

    const data = responseBody && responseBody.data;
    const firstRecord = Array.isArray(data) ? data[0] : data;
    const id = toId(req.params.id) ?? toId(firstRecord && firstRecord.id);
    const ids = Array.isArray(data) ? data.map((r) => toId(r && r.id)).filter(Boolean) : undefined;
    const saleId =
      toId(req.params.saleId) ??
      (entity === "sale" ? id : undefined) ??
      toId(firstRecord && firstRecord.saleId);

    const payload = {
      entity,
      action,
      ...(id !== undefined && { id }),
      ...(ids && ids.length > 1 && { ids }),
      ...(saleId !== undefined && { saleId }),
      by: { id: req.user ? req.user.id : null, name: req.user ? req.user.name : null },
      at: new Date().toISOString(),
    };

    // A set guards against duplicate names when a route merges bundles.
    for (const event of new Set(events)) emitEvent(event, payload);
  });

  next();
};

module.exports = emitOnSuccess;
