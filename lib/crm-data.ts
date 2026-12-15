export type CrmCustomerIdentity = {
  id: string;
  accountNumber: number;
  name: string;
};

export type CrmInvoiceIdentity = {
  customerId?: string | null;
  accountNumber: number | null;
  customerName: string | null;
};

/** Prefer the relational customer UUID; only use unique account/name fallbacks for legacy rows. */
export function resolveCrmInvoiceCustomerId(
  invoice: CrmInvoiceIdentity,
  customers: readonly CrmCustomerIdentity[],
): string | null {
  if (invoice.customerId) {
    return customers.some((customer) => customer.id === invoice.customerId) ? invoice.customerId : null;
  }

  if (invoice.accountNumber !== null) {
    const matches = customers.filter((customer) => customer.accountNumber === invoice.accountNumber);
    return matches.length === 1 ? matches[0].id : null;
  }

  const name = invoice.customerName?.trim().toLocaleLowerCase();
  if (!name) return null;
  const matches = customers.filter((customer) => customer.name.trim().toLocaleLowerCase() === name);
  return matches.length === 1 ? matches[0].id : null;
}

export type CrmSearchTerms = {
  customer: string;
  invoice: string;
};

export function createCrmSearchTerms(customerSearch: string, invoiceSearch: string): CrmSearchTerms {
  const normalize = (value: string) => {
    const term = value.trim().toLocaleLowerCase();
    return term.length >= 2 ? term : "";
  };
  return { customer: normalize(customerSearch), invoice: normalize(invoiceSearch) };
}

export function hasCrmSearchTerms(terms: CrmSearchTerms): boolean {
  return Boolean(terms.customer || terms.invoice);
}

export function matchesCrmSearch(
  fields: {
    customer: readonly (string | number | null | undefined)[];
    trackingNumbers?: readonly (string | null | undefined)[];
    invoiceNumbers?: readonly (string | null | undefined)[];
  },
  terms: CrmSearchTerms,
): boolean {
  if (!hasCrmSearchTerms(terms)) return false;

  const customerMatch = !terms.customer || [
    ...fields.customer,
    ...(fields.trackingNumbers || []),
  ].some((value) => String(value ?? "").toLocaleLowerCase().includes(terms.customer));
  const invoiceMatch = !terms.invoice || (fields.invoiceNumbers || [])
    .some((value) => String(value ?? "").toLocaleLowerCase().includes(terms.invoice));

  return customerMatch && invoiceMatch;
}

export function packageNeedsFollowUp(hasIssue: boolean | null | undefined, status: string | null | undefined): boolean {
  const normalizedStatus = String(status || "").trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return Boolean(hasIssue) || normalizedStatus.includes("descargado") || normalizedStatus.includes("unloaded");
}
