// A sale's courier rows normally form ONE entry in the Courier module (see
// frontend pages/couriers/utils/groupCouriers.ts). A product sent after the original parcel already
// left — a swap after dispatch, or a product added after dispatch — is a separate parcel, so its
// row gets its own shipment group "SALE-{saleId}-R{saleItemId}" and is a separate entry: its status,
// serials and delete never touch the original parcel's rows, and vice versa.
const separateShipmentGroupId = (saleId, saleItemId) => `SALE-${saleId}-R${saleItemId}`;

// The separate entry a shipment group belongs to (a Ship Available split adds "-A"/"-B" after it),
// or null for the sale's original entry. Mirrored in groupCouriers.ts#separateEntryKey.
const separateEntryKey = (shipmentGroupId) => {
  const match = /^SALE-\d+-R\d+/.exec(shipmentGroupId || "");
  return match ? match[0] : null;
};

module.exports = { separateShipmentGroupId, separateEntryKey };
