import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import {
  applyPhysicalShipmentVisibility,
  hasKnownInvoiceTrackingPrefix,
  isPhysicalShipment,
  PHYSICAL_SHIPMENT_FILTER,
  physicalShipments,
} from "./physical-shipment-visibility.ts";

const routeSource = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("keeps null legacy fields and ordinary invoiced physical shipments", () => {
  assert.equal(isPhysicalShipment({ estado: null, tipo_paquete: null, nombre_paqueteria: null, tracking: null }), true);
  assert.equal(isPhysicalShipment({ estado: "Descargado", tipo_paquete: "PACKAGE", nombre_paqueteria: "DHL", tracking: "DHL-123", invoice_status: "PAID" }), true);
  assert.equal(isPhysicalShipment({ estado: "Descargado", tipo_paquete: "BOX", nombre_paqueteria: "Manual Invoice", tracking: "BOX-123" }), false);
});

test("excludes manual invoice type/carrier, generated tracking prefix, and purged rows", () => {
  assert.equal(isPhysicalShipment({ estado: "Descargado", tipo_paquete: "MANUAL_INVOICE", tracking: "MANUAL-123" }), false);
  assert.equal(isPhysicalShipment({ estado: "Descargado", tipo_paquete: "Manual Invoice", tracking: "INV-123" }), false);
  assert.equal(isPhysicalShipment({ estado: "Descargado", nombre_paqueteria: " manual_invoice ", tracking: "INV-123" }), false);
  assert.equal(isPhysicalShipment({ estado: "Descargado", tipo_paquete: "PACKAGE", tracking: " manual-123 " }), false);
  assert.equal(isPhysicalShipment({ estado: "PURGED", tipo_paquete: "PACKAGE", tracking: "BOX-123" }), false);
  assert.equal(isPhysicalShipment({ estado: "Descargado", tipo_paquete: "PURGED", tracking: "BOX-123" }), false);
  assert.equal(hasKnownInvoiceTrackingPrefix("manual-2026"), true);
  assert.equal(hasKnownInvoiceTrackingPrefix(null), false);
});

test("filters nullable mixed fixtures without mutating the source list", () => {
  const rows = [
    { id: "physical", estado: "Descargado", tipo_paquete: "PACKAGE", tracking: "BOX-1" },
    { id: "invoice", estado: "Descargado", tipo_paquete: "MANUAL_INVOICE", tracking: "MANUAL-1" },
    { id: "purged", estado: "PURGED", tipo_paquete: null, tracking: "BOX-2" },
    { id: "legacy-null", estado: null, tipo_paquete: null, tracking: null },
  ];
  assert.deepEqual(physicalShipments(rows).map((row) => row.id), ["physical", "legacy-null"]);
  assert.equal(rows.length, 4);
});

test("serializes the physical filter with null-safe purge, invoice, and prefix clauses", async () => {
  const requests: URL[] = [];
  const db = createClient("https://fixture.invalid", "fake-key-for-local-test", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input) => {
        requests.push(new URL(String(input)));
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json", "Content-Range": "*/0" } });
      },
    },
  });
  const { error } = await applyPhysicalShipmentVisibility(
    db.from("paquetes_registro").select("id").eq("estado", "Descargado"),
  ).limit(20);
  assert.equal(error, null);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].searchParams.get("estado"), "eq.Descargado");
  assert.equal(requests[0].searchParams.get("limit"), "20");
  assert.equal(requests[0].searchParams.get("or"), `(${PHYSICAL_SHIPMENT_FILTER})`);
  assert.match(PHYSICAL_SHIPMENT_FILTER, /estado\.is\.null/);
  assert.match(PHYSICAL_SHIPMENT_FILTER, /tipo_paquete\.not\.ilike\.MANUAL_INVOICE/);
  assert.match(PHYSICAL_SHIPMENT_FILTER, /nombre_paqueteria\.not\.ilike\.Manual Invoice/);
  assert.match(PHYSICAL_SHIPMENT_FILTER, /tracking\.not\.ilike\.MANUAL-\*/);
});

test("operations overview applies physical filters to workflow, check-in, exception, and dispatch counts", () => {
  const source = routeSource("../app/api/admin/operations-overview/route.ts");
  assert.match(source, /applyPhysicalShipmentVisibility/);
  assert.match(source, /referencedTable: "shipment"/);
  assert.match(source, /checkInResult[\s\S]*?referencedTable: "shipment"/);
  assert.match(source, /countRows\(supabase, "paquetes_checkin",[\s\S]*?problema/);
  assert.match(source, /countRows\(supabase, "ferry_manifest_entries"/);
  assert.match(source, /requireAdmin\(request, supabase\)/);
});

test("assigned endpoints force fresh upstream reads without changing auth gates", () => {
  const overview = routeSource("../app/api/admin/operations-overview/route.ts");
  const containers = routeSource("../app/api/admin/containers/route.ts");
  for (const source of [overview, containers]) {
    assert.match(source, /export const revalidate = 0/);
    assert.match(source, /export const fetchCache = "force-no-store"/);
    assert.match(source, /fetch\(input, \{ \.\.\.init, cache: "no-store" \}\)/);
  }
  assert.match(containers, /requireScannerPermission\(request, supabase, "workflow_container_unloading", \{ requireScannerSession: false \}\)/);
  assert.match(containers, /containers: \(containers \|\| \[\]\)\.map/);
  assert.match(containers, /shipments: linksByContainer\.get\(container\.id\) \|\| \[\]/);
  assert.match(containers, /applyPhysicalShipmentVisibility\(/);
});
