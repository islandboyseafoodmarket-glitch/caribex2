export const CUSTOMER_ACCOUNT_TYPES = [
  { value: "Personal", labelEn: "Personal", labelEs: "Personal" },
  { value: "Negocio", labelEn: "Business", labelEs: "Negocio" },
  {
    value: "Developer / Builder — Prepaid",
    labelEn: "Prepaid",
    labelEs: "Prepago",
  },
] as const;

export type PublicCustomerAccountType = (typeof CUSTOMER_ACCOUNT_TYPES)[number]["value"];

export function isAllowedCustomerAccountType(value: string): boolean {
  return [
    ...CUSTOMER_ACCOUNT_TYPES.map((type) => type.value),
    "Business",
    "Prepaid",
    "Prepago",
  ].includes(value as PublicCustomerAccountType | "Business" | "Prepaid" | "Prepago");
}
