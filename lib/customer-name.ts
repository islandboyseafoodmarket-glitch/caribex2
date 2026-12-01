export function formatCustomerName(value: string | null | undefined): string {
  const normalized = String(value || "").trim().replace(/\s+/g, " ");
  if (!normalized) return "";

  return normalized
    .toLocaleLowerCase("en-US")
    .split(" ")
    .map((part) => part ? `${part.charAt(0).toLocaleUpperCase("en-US")}${part.slice(1)}` : part)
    .join(" ");
}
