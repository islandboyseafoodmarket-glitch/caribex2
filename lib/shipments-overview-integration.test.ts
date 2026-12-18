import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const admin = readFileSync(new URL("../app/login/panelAdmin.tsx", import.meta.url), "utf8");
const live = readFileSync(new URL("../app/live/page.tsx", import.meta.url), "utf8");

test("the standalone overview tab is removed only after overview is embedded in Shipments", () => {
  assert.doesNotMatch(admin, /setActiveTab\(['"]operationsOverview['"]\)/);
  assert.doesNotMatch(admin, /activeTab\s*[!=]==?\s*['"]operationsOverview['"]/);
  assert.doesNotMatch(admin, /const dashboardMetrics\s*=/);
  assert.doesNotMatch(admin, /from Operations Overview or Scanner Devices/);
  assert.match(admin, /activeTab === 'pedidos' && <section aria-labelledby="shipments-overview-heading"/);
  assert.ok(admin.indexOf('id="shipments-overview-heading"') < admin.indexOf('<div className="card-header-inner"'));
});

test("only the Shipments sidebar count badge is removed", () => {
  const line = admin.split("\n").find(line => line.includes('<Package /> Shipments'));
  assert.ok(line);
  assert.doesNotMatch(line, /count-badge/);
  assert.match(admin, /Track Package <span className="count-badge">\{pedidos.length\}/);
  assert.match(admin, /Invoices <span className="count-badge">\{facturasCount\}/);
});

test("Shipments overview retains authenticated no-store reads, polling, focus and realtime updates", () => {
  assert.equal((admin.match(/if \(activeTab !== "pedidos"\) return;/g) || []).length, 2);
  assert.match(admin, /fetch\("\/api\/admin\/operations-overview", \{ cache: "no-store", headers: \{ Authorization:/);
  assert.match(admin, /setInterval\(\(\) => void cargarOperationsOverview\(\), 10000\)/);
  assert.match(admin, /addEventListener\("visibilitychange", refreshWhenVisible\)/);
  for (const table of ['paquetes_registro', 'paquetes_checkin', 'contenedores', 'contenedor_paquetes', 'ferry_manifests', 'ferry_manifest_entries']) {
    assert.ok(admin.includes(`table: "${table}" }, refreshOverviewFromLiveData`));
  }
  assert.match(admin, /clearTimeout\(refreshTimer\)/);
  assert.match(admin, /removeChannel\(overviewSubscription\)/);
});

test("overlapping refreshes coalesce and rerun so in-flight changes cannot be dropped", () => {
  assert.match(admin, /if \(operationsOverviewInFlightRef.current\) \{\s*operationsOverviewRefreshQueuedRef.current = true;\s*return;/);
  assert.match(admin, /while \(operationsOverviewRefreshQueuedRef.current\)/);
  assert.match(admin, /setTimeout\([\s\S]*?void cargarOperationsOverview\(\);[\s\S]*?\}, 300\)/);
  assert.match(admin, /The last successful snapshot remains displayed/);
  assert.match(admin, /formatStaffDateTime\(operationsOverview.generated_at\)/);
});

test("shipment list filters, details, edit, and deletion handlers remain connected", () => {
  assert.match(admin, /setPedidoFiltro\(e.target.value\)/);
  assert.match(admin, /abrirDetallePedido\(/);
  assert.match(admin, /abrirEditarPedido\(/);
  assert.match(admin, /No shipments to display/);
  assert.match(admin, /marginBottom: '2rem'/);
  assert.match(admin, /grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
});

test("the unloading board selects only containers with physical visible shipments", () => {
  assert.match(live, /shipments: physicalShipments\(container.shipments\)/);
  assert.match(live, /filter\(\(container\) => container.shipments.length > 0\)/);
  assert.match(live, /setContainers\(next\)/);
  assert.match(live, /next.some\(\(container\) => container.id === current\)/);
});
