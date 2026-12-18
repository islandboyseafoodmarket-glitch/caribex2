import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { FERRY_PORT_LABELS, FERRY_PORT_ORDER, normalizeFerryPort, type FerryPort } from "@/lib/shipping-rules";
import { formatCustomerName } from "@/lib/customer-format";
import { applyShipmentVisibility } from "@/lib/shipment-visibility";

export const dynamic = "force-dynamic";

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

async function requireFerryAccess(request: Request) {
  const authorization = request.headers.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) throw new Error("Authentication is required");
  const supabase = adminClient();
  const { data, error } = await supabase.auth.getUser(authorization.slice(7));
  if (error || !data.user) throw new Error("Invalid authentication token");

  const { data: admin, error: adminError } = await supabase
    .from("administradores")
    .select("id")
    .eq("id", data.user.id)
    .maybeSingle();
  if (adminError) throw adminError;
  if (admin) return supabase;

  const { data: staff, error: staffError } = await supabase
    .from("personal")
    .select("permissions")
    .eq("id", data.user.id)
    .maybeSingle();
  if (staffError) throw staffError;
  const permissions = staff?.permissions && typeof staff.permissions === "object"
    ? staff.permissions as { ferry_manifests?: unknown }
    : {};
  if (permissions.ferry_manifests !== true) {
    throw new Error("Ferry manifest access is not enabled for this staff account");
  }
  return supabase;
}

function amount(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
}

function billStatus(total: number, paid: number, balance: number) {
  if (total <= 0) return "No invoice";
  if (balance <= 0) return "Paid";
  if (paid > 0) return "Partially paid";
  return "Unpaid";
}

export async function GET(request: Request) {
  try {
    const supabase = await requireFerryAccess(request);
    const containerId = new URL(request.url).searchParams.get("container_id")?.trim() || "";
    if (!containerId) return NextResponse.json({ error: "A container is required" }, { status: 400 });

    const [{ data: container, error: containerError }, { data: links, error: linksError }] = await Promise.all([
      supabase.from("contenedores").select("id, codigo, creado_en").eq("id", containerId).maybeSingle(),
      supabase.from("contenedor_paquetes").select("paquete_id").eq("contenedor_id", containerId).limit(5000),
    ]);
    if (containerError) throw containerError;
    if (linksError) throw linksError;
    if (!container) return NextResponse.json({ error: "Container not found" }, { status: 404 });

    const packageIds = Array.from(new Set((links || []).map((link) => link.paquete_id).filter(Boolean)));
    if (!packageIds.length) {
      return NextResponse.json({ container, ports: [], summary: { bills: 0, customers: 0, unpaid_bills: 0, billed: 0, paid: 0, balance: 0 } });
    }

    const [{ data: packages, error: packageError }, { data: balances, error: balanceError }] = await Promise.all([
      applyShipmentVisibility(supabase
        .from("paquetes_registro")
        .select("id, tracking, numero_cliente_id, invoice_number, billing_total, invoice_status")
        .in("id", packageIds))
        .limit(5000),
      supabase
        .from("invoice_payment_balances")
        .select("invoice_id, billing_total, paid, balance, invoice_status")
        .in("invoice_id", packageIds)
        .limit(5000),
    ]);
    if (packageError) throw packageError;
    if (balanceError) throw balanceError;

    const customerIds = Array.from(new Set((packages || []).map((item) => item.numero_cliente_id).filter(Boolean)));
    const { data: customers, error: customerError } = customerIds.length
      ? await supabase.from("numero_cliente").select("id, numero_cliente, nombre, puerto").in("id", customerIds).limit(5000)
      : { data: [], error: null };
    if (customerError) throw customerError;

    const customerById = new Map((customers || []).map((customer) => [customer.id, customer]));
    const balanceById = new Map((balances || []).map((balance) => [String(balance.invoice_id), balance]));
    const grouped = new Map<FerryPort, Map<string, { customer_id: string; customer_name: string; account_number: string; bills: any[] }>>();
    const seenPackages = new Set<string>();

    for (const packageRow of packages || []) {
      if (seenPackages.has(packageRow.id)) continue;
      seenPackages.add(packageRow.id);
      const customer = customerById.get(packageRow.numero_cliente_id);
      const port = normalizeFerryPort(customer?.puerto);
      // Roatán and unknown destinations normalize to null and are intentionally excluded.
      if (!port || !FERRY_PORT_ORDER.includes(port)) continue;

      const ledger = balanceById.get(String(packageRow.id));
      const total = amount(ledger?.billing_total ?? packageRow.billing_total);
      if (total <= 0 && !String(packageRow.invoice_number || "").trim()) continue;
      const paid = amount(ledger?.paid);
      const balance = Math.max(amount(ledger?.balance ?? total - paid), 0);
      const customerId = String(customer?.id || packageRow.numero_cliente_id || "unknown");
      const portGroups = grouped.get(port) || new Map();
      const current = portGroups.get(customerId) || {
        customer_id: customerId,
        customer_name: formatCustomerName(customer?.nombre || "Unassigned", "Unassigned"),
        account_number: customer?.numero_cliente == null ? "" : String(customer.numero_cliente),
        bills: [],
      };
      current.bills.push({
        package_id: packageRow.id,
        invoice_number: String(packageRow.invoice_number || "").trim() || null,
        tracking: packageRow.tracking || "—",
        total,
        paid,
        balance,
        status: billStatus(total, paid, balance),
        invoice_status: ledger?.invoice_status || packageRow.invoice_status || null,
      });
      portGroups.set(customerId, current);
      grouped.set(port, portGroups);
    }

    const ports = FERRY_PORT_ORDER.flatMap((port) => {
      const customersForPort = grouped.get(port);
      if (!customersForPort?.size) return [];
      const customerGroups = Array.from(customersForPort.values())
        .map((group) => ({
          ...group,
          bills: group.bills.sort((a, b) => String(a.invoice_number || a.tracking).localeCompare(String(b.invoice_number || b.tracking))),
          billed: group.bills.reduce((sum, bill) => sum + bill.total, 0),
          paid: group.bills.reduce((sum, bill) => sum + bill.paid, 0),
          balance: group.bills.reduce((sum, bill) => sum + bill.balance, 0),
          unpaid_bills: group.bills.filter((bill) => bill.balance > 0).length,
        }))
        .sort((a, b) => a.customer_name.localeCompare(b.customer_name));
      return [{
        port,
        label: FERRY_PORT_LABELS[port],
        customers: customerGroups,
        bills: customerGroups.reduce((sum, group) => sum + group.bills.length, 0),
        unpaid_bills: customerGroups.reduce((sum, group) => sum + group.unpaid_bills, 0),
        billed: customerGroups.reduce((sum, group) => sum + group.billed, 0),
        paid: customerGroups.reduce((sum, group) => sum + group.paid, 0),
        balance: customerGroups.reduce((sum, group) => sum + group.balance, 0),
      }];
    });

    return NextResponse.json({
      container,
      ports,
      summary: {
        bills: ports.reduce((sum, port) => sum + port.bills, 0),
        customers: ports.reduce((sum, port) => sum + port.customers.length, 0),
        unpaid_bills: ports.reduce((sum, port) => sum + port.unpaid_bills, 0),
        billed: ports.reduce((sum, port) => sum + port.billed, 0),
        paid: ports.reduce((sum, port) => sum + port.paid, 0),
        balance: ports.reduce((sum, port) => sum + port.balance, 0),
      },
    });
  } catch (error: any) {
    const message = error?.message || "Could not load container bills";
    return NextResponse.json({ error: message }, { status: /authentication|token|required|access/i.test(message) ? 403 : 500 });
  }
}
