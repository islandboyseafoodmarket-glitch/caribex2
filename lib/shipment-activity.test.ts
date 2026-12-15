import test from "node:test";
import assert from "node:assert/strict";
import { isMeaningfulShipmentActivity, shipmentActivityActionLabel, shipmentActivityChangeLines } from "./shipment-activity.ts";

const makeDbLog = (entityType: string, operation: string, next: Record<string, unknown>, old: Record<string, unknown> = {}) => ({
  action: operation.toLowerCase(),
  entity_type: entityType,
  details: { source: "database_trigger", operation, new: next, old },
});

test("keeps a scan-only shipment insert hidden", () => {
  const event = makeDbLog("paquetes_registro", "INSERT", {
    id: "shipment-1",
    tracking: "TRACK-001",
    tipo_paquete: "PACKAGE",
    estado: "Recibido",
    numero_cliente_id: "customer-1",
  });
  assert.equal(isMeaningfulShipmentActivity(event), false);
});

test("shows a check-in insert that records a problem and charges", () => {
  const event = makeDbLog("paquetes_checkin", "INSERT", {
    paquete_id: "shipment-1",
    problema: true,
    problema_notas: "Box damaged",
    cargos_adicionales: "Business Discount (10%) (-$12.00)",
  });
  assert.equal(isMeaningfulShipmentActivity(event), true);
  const lines = shipmentActivityChangeLines(event);
  assert.ok(lines.some((line) => line.includes("Problem flag")));
  assert.ok(lines.some((line) => line.includes("Invoice charges / discount")));
});

test("shows receipt events only when unknown-owner or photo metadata makes them meaningful", () => {
  assert.equal(isMeaningfulShipmentActivity({ action: "receiving_package_created", details: { owner_unknown: false, photo_uploaded: false } }), false);
  assert.equal(isMeaningfulShipmentActivity({ action: "receiving_package_created", details: { owner_unknown: true } }), true);
  assert.equal(isMeaningfulShipmentActivity({ action: "receiving_package_created", details: { photo_uploaded: true, photo_count: 1 } }), true);
});

test("shows attached photos and summarizes their count", () => {
  const event = { action: "receiving_package_photo_attached", details: { photo_count: 2 } };
  assert.equal(isMeaningfulShipmentActivity(event), true);
  assert.ok(shipmentActivityChangeLines(event).some((line) => line === "Photos added: 2"));

  const photoUpdate = makeDbLog("paquetes_registro", "UPDATE", { notas_imagenes: ["one.jpg", "two.jpg"] }, { notas_imagenes: ["one.jpg"] });
  assert.ok(shipmentActivityChangeLines(photoUpdate).some((line) => line === "Problem photos: 1 photo → 2 photos"));
});

test("shows applied and removed invoice discounts with amounts", () => {
  const applied = { action: "invoice_discount_applied", details: { discount_code: "business_discount", discount_amount: 12, subtotal: 108, tax: 16.2, total: 124.2 } };
  assert.equal(isMeaningfulShipmentActivity(applied), true);
  assert.ok(shipmentActivityChangeLines(applied).some((line) => line === "Discount applied: Business Discount (10%) ($12.00)"));
  assert.ok(shipmentActivityChangeLines(applied).some((line) => line === "Invoice total: $124.20"));

  const removed = { action: "invoice_discount_removed", details: { discount_code: "business_discount", discount_amount: 12 } };
  assert.ok(shipmentActivityChangeLines(removed).some((line) => line.startsWith("Discount removed:")));
});

test("renders partial pickup as an operational shipment event", () => {
  const event = {
    action: "pickup_signature_saved",
    actor_name: "Maria Lopez",
    actor_email: "maria@example.com",
    actor_role: "staff",
    created_at: "2026-12-15T22:18:00.000Z",
    details: {
      signature_id: "signature-1",
      partial_pickup_reason: "Customer will return for the remaining packages",
      shipment_count: 1,
      source: "client_pickup_session",
    },
  };

  assert.equal(isMeaningfulShipmentActivity(event), true);
  assert.equal(shipmentActivityActionLabel(event.action, false, event.details), "Partial pickup");
  assert.deepEqual(shipmentActivityChangeLines(event), [
    "Reason: Customer will return for the remaining packages",
  ]);
  assert.equal(shipmentActivityActionLabel(event.action, true, event.details), "Retiro parcial");
  assert.deepEqual(shipmentActivityChangeLines(event, true), [
    "Motivo del retiro parcial: Customer will return for the remaining packages",
  ]);
});

test("shows customer assignment and tracking-number updates", () => {
  const event = makeDbLog("paquetes_registro", "UPDATE", {
    tracking: "TRACK-002",
    numero_cliente_id: "customer-2",
  }, {
    tracking: "TRACK-001",
    numero_cliente_id: "customer-1",
  });
  assert.equal(isMeaningfulShipmentActivity(event), true);
  const lines = shipmentActivityChangeLines(event);
  assert.ok(lines.some((line) => line === "Tracking number: TRACK-001 → TRACK-002"));
  assert.ok(lines.some((line) => line === "Customer: customer-1 → customer-2"));
});

test("keeps Staff activity labels in Spanish", () => {
  const event = makeDbLog("paquetes_registro", "UPDATE", { estado: "En tránsito", tracking: "TRACK-002" }, { estado: "Recibido", tracking: "TRACK-001" });
  const lines = shipmentActivityChangeLines(event, true);
  assert.ok(lines.some((line) => line.startsWith("Estado del flujo:")));
  assert.ok(lines.some((line) => line.startsWith("Número de seguimiento:")));
  assert.equal(shipmentActivityActionLabel("invoice_discount_applied", true), "Descuento aplicado a la factura");
});
