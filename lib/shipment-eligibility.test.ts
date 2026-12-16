import test from "node:test";
import assert from "node:assert/strict";
import { isAvailableForPickupShipment } from "./shipment-eligibility.ts";

test("only unloaded, active physical shipments are available for pickup", () => {
  assert.equal(isAvailableForPickupShipment({ estado: "Descargado" }), true);
  assert.equal(isAvailableForPickupShipment({ estado: "Ready for Pickup" }), true);
  assert.equal(isAvailableForPickupShipment({ estado: "En tránsito" }), false);
  assert.equal(isAvailableForPickupShipment({ estado: "Recibido" }), false);
  assert.equal(isAvailableForPickupShipment({ estado: "Entregado" }), false);
  assert.equal(isAvailableForPickupShipment({ estado: "Descargado", fecha_entregado: "2026-12-15" }), false);
  assert.equal(isAvailableForPickupShipment({ estado: "Descargado", tipo_paquete: "Manual Invoice" }), false);
  assert.equal(isAvailableForPickupShipment({ estado: "Descargado", invoiceOnly: true }), false);
  assert.equal(isAvailableForPickupShipment({ estado: "Archivado" }), false);
});

test("a shipment dispatched to the ferry is not available for ordinary pickup", () => {
  assert.equal(isAvailableForPickupShipment({ estado: "Descargado" }, true), false);
});
