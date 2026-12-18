import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { applyShipmentVisibility, isVisibleShipment, SHIPMENT_VISIBILITY_FILTER, visibleShipments } from "./shipment-visibility.ts";

test("excludes placeholders marked PURGED by status or package type", () => {
  assert.equal(isVisibleShipment({ estado: "PURGED", tipo_paquete: "PACKAGE" }), false);
  assert.equal(isVisibleShipment({ estado: "Descargado", tipo_paquete: "PURGED" }), false);
  assert.equal(isVisibleShipment({ estado: "PURGED", tipo_paquete: "PURGED" }), false);
});

test("handles normalized purge markers without matching other statuses", () => {
  assert.equal(isVisibleShipment({ estado: " purged " }), false);
  assert.equal(isVisibleShipment({ tipo_paquete: "Purged" }), false);
  assert.equal(isVisibleShipment({ estado: "PURGED_PENDING_REVIEW" }), true);
});

test("preserves ordinary workflow shipments and manual invoices", () => {
  for (const estado of ["Recibido", "Registrado", "En tránsito", "Descargado", "Entregado", "Archivado"]) {
    assert.equal(isVisibleShipment({ estado, tipo_paquete: "PACKAGE" }), true);
  }
  assert.equal(isVisibleShipment({ estado: "Descargado", tipo_paquete: "MANUAL_INVOICE" }), true);
});

test("preserves null and missing legacy statuses and package types", () => {
  assert.equal(isVisibleShipment({ estado: null, tipo_paquete: null }), true);
  assert.equal(isVisibleShipment({}), true);
  assert.equal(isVisibleShipment({ estado: null, tipo_paquete: "PURGED" }), false);
  assert.equal(isVisibleShipment({ estado: "PURGED", tipo_paquete: null }), false);
});

test("lists and derived counts exclude all 40 purge fixtures and keep the newer manual invoice", () => {
  const purged = Array.from({ length: 40 }, (_, index) => ({ id: `purged-${index}`, estado: "PURGED", tipo_paquete: "PURGED" }));
  const invoice = { id: "new-manual-invoice", estado: "Descargado", tipo_paquete: "MANUAL_INVOICE" };
  const original = [...purged, invoice];
  const rows = visibleShipments(original);
  assert.deepEqual(rows, [invoice]);
  assert.equal(rows.length, 1);
  assert.equal(rows.filter((row) => row.estado === "Descargado").length, 1);
  assert.equal(original.length, 41);
  assert.notEqual(rows, original);
});

test("handles empty loading responses", () => {
  assert.deepEqual(visibleShipments(null), []);
  assert.deepEqual(visibleShipments(undefined), []);
  assert.deepEqual(visibleShipments([]), []);
});

test("database visibility group preserves nulls and filters both purge markers", () => {
  const calls: string[] = [];
  const query = { or(filters: string) { calls.push(filters); return this; } };
  assert.equal(applyShipmentVisibility(query), query);
  assert.deepEqual(calls, [SHIPMENT_VISIBILITY_FILTER]);
  assert.equal(SHIPMENT_VISIBILITY_FILTER, "and(or(estado.is.null,estado.neq.PURGED),or(tipo_paquete.is.null,tipo_paquete.neq.PURGED))");
});

test("combines search OR with visibility instead of overwriting the search", () => {
  const calls: string[] = [];
  const query = { or(filters: string) { calls.push(filters); return this; } };
  const search = "tracking.ilike.%CBX%,nombre_paqueteria.ilike.%CBX%";
  applyShipmentVisibility(query, search);
  assert.deepEqual(calls, [`and(${SHIPMENT_VISIBILITY_FILTER},or(${search}))`]);
});

test("Supabase serializes visibility, count, pagination and search together without external traffic", async () => {
  const requests: URL[] = [];
  const db = createClient("https://fixture.invalid", "fake-key-for-local-test", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input) => {
      requests.push(new URL(String(input)));
      return new Response("[]", { status: 200, headers: { "Content-Type": "application/json", "Content-Range": "*/0" } });
    } },
  });
  const search = "tracking.ilike.%CBX%,nombre_paqueteria.ilike.%CBX%";
  const { error, count } = await applyShipmentVisibility(
    db.from("paquetes_registro").select("id", { count: "exact" }).eq("numero_cliente_id", "fixture-customer"), search,
  ).range(0, 19);
  assert.equal(error, null);
  assert.equal(count, 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].hostname, "fixture.invalid");
  assert.equal(requests[0].searchParams.get("or"), `(and(${SHIPMENT_VISIBILITY_FILTER},or(${search})))`);
  assert.equal(requests[0].searchParams.get("numero_cliente_id"), "eq.fixture-customer");
  assert.equal(requests[0].searchParams.get("limit"), "20");
});

test("Client 360 derives shipments and invoices from one server-filtered paginated source", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../app/client360/page.tsx", import.meta.url), "utf8");
  assert.equal((source.match(/from\("paquetes_registro"\)/g) || []).length, 1);
  assert.match(source, /applyShipmentVisibility\([\s\S]*?supabase\.from\("paquetes_registro"\)\.select\(SHIPMENT_FIELDS\)/);
  assert.match(source, /\.range\(offset, offset \+ SHIPMENT_PAGE_SIZE - 1\)/);
  assert.match(source, /const facturas = pedidos\.filter\([\s\S]*?shipment\.billing_total != null\)/);
  assert.match(source, /from\("contenedor_paquetes"\)[\s\S]*?\.in\("paquete_id", packageIds\)/);
  assert.doesNotMatch(source, /SHIPMENT_FIELDS = [^\n]*problema/);
});

test("ferry bill and manifest summaries filter purged shipments before totals", async () => {
  const { readFileSync } = await import("node:fs");
  const bills = readFileSync(new URL("../app/api/ferry-manifest-bills/route.ts", import.meta.url), "utf8");
  const manifests = readFileSync(new URL("../app/api/ferry-manifests/route.ts", import.meta.url), "utf8");
  const token = readFileSync(new URL("../app/api/ferry-manifests/[token]/route.ts", import.meta.url), "utf8");
  assert.match(bills, /applyShipmentVisibility\(supabase[\s\S]*?from\("paquetes_registro"\)/);
  for (const source of [manifests, token]) {
    assert.match(source, /shipment:paquetes_registro!inner\(id\)/);
    assert.match(source, /\.or\(SHIPMENT_VISIBILITY_FILTER, \{ referencedTable: "shipment" \}\)/);
  }
});

test("dispatch reports explicitly bypass upstream and route fetch caches", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../app/api/ferry-dispatches/route.ts", import.meta.url), "utf8");
  assert.match(source, /export const revalidate = 0/);
  assert.match(source, /export const fetchCache = "force-no-store"/);
  assert.match(source, /fetch\(input, \{ \.\.\.init, cache: "no-store" \}\)/);
  assert.match(source, /permissions\.ferry_manifests !== true/);
});
