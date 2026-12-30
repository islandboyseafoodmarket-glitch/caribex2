import { supabase } from "./supabaseClient";
import type { InvoiceDisplayItem, InvoiceDisplaySummary } from "./invoice-display";

export async function fetchInvoiceDisplayGroups(invoiceIds: string[], signal?: AbortSignal) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Your session has expired. Please sign in again.");
  const summaries: Record<string, InvoiceDisplaySummary> = {};
  const invoiceItems: Record<string, InvoiceDisplayItem[]> = {};
  const uniqueIds = Array.from(new Set(invoiceIds));
  for (let offset = 0; offset < uniqueIds.length; offset += 100) {
    const ids = uniqueIds.slice(offset, offset + 100);
    const response = await fetch(`/api/admin/invoice-summary?invoice_ids=${encodeURIComponent(ids.join(","))}`, {
      headers: { Authorization: `Bearer ${token}` }, signal, cache: "no-store",
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Invoice totals could not be verified");
    for (const id of ids) {
      const summary = payload.summaries?.[id] as InvoiceDisplaySummary | undefined;
      if (!summary || !Array.isArray(summary.member_ids) || ![summary.subtotal, summary.tax, summary.total, summary.paid, summary.balance].every(Number.isFinite)) {
        throw new Error("The server returned an incomplete invoice summary");
      }
      const items = payload.invoiceItems?.[id] as InvoiceDisplayItem[] | undefined;
      if (!items?.length || items.length !== summary.member_ids.length || new Set(items.map(item => item.id)).size !== items.length || items.some(item => !summary.member_ids.includes(item.id) || ![item.subtotal, item.tax, item.total].every(Number.isFinite))) {
        throw new Error("The server returned incomplete invoice items");
      }
      summaries[id] = summary;
      invoiceItems[id] = items;
    }
  }
  return { summaries, invoiceItems };
}
