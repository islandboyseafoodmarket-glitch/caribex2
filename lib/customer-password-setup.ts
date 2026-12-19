import { randomBytes } from "node:crypto";
import { secureLog } from "./secure-logger.ts";
import { formatPortName } from "./port-format.ts";

export const CUSTOMER_SETUP_REDIRECT = "https://www.caribexlogisticsgroup.com/?recovery=1";
export const CUSTOMER_PORTAL_URL = "https://www.caribexlogisticsgroup.com/portal/login";

export type SetupCustomer = {
  authUserId: string;
  email: string;
  name: string;
  accountNumber: number;
  phone: string;
  port: string;
  accountType: string;
};

type GeneratedLink = {
  data: {
    user?: { id: string; email?: string } | null;
    properties?: { action_link?: string } | null;
  } | null;
  error: unknown;
};

export type RecoveryLinkIssuer = {
  generateLink: (input: {
    type: "recovery";
    email: string;
    options: { redirectTo: string };
  }) => Promise<GeneratedLink>;
};

export type SetupEmailResult = { status: "sent" } | {
  status: "failed";
  reason: "configuration_missing" | "provider_failure" | "invalid_provider_link";
};

/** An undisclosed bootstrap credential, unrelated to customer/account identifiers. */
export function createUnsharedBootstrapPassword(): string {
  return `${randomBytes(32).toString("base64url")}!aA9`;
}

export function escapeSetupHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] || character);
}

/** Validate issuer/identity and reconstruct only the allowed provider parameters. */
export function validateCustomerSetupLink(
  response: GeneratedLink,
  customer: Pick<SetupCustomer, "authUserId" | "email">,
  supabaseUrl: string,
): string | null {
  try {
    if (response.error || response.data?.user?.id !== customer.authUserId ||
      response.data.user.email?.trim().toLowerCase() !== customer.email.trim().toLowerCase()) return null;
    const expected = new URL(supabaseUrl);
    const candidate = new URL(response.data.properties?.action_link || "");
    if (expected.protocol !== "https:" || expected.username || expected.password ||
      candidate.origin !== expected.origin || candidate.username || candidate.password ||
      candidate.pathname !== "/auth/v1/verify" || candidate.searchParams.getAll("token").length !== 1 ||
      candidate.searchParams.getAll("type").length !== 1 || candidate.searchParams.get("type") !== "recovery") return null;
    const token = candidate.searchParams.get("token") || "";
    if (!/^[A-Za-z0-9_-]{20,512}$/.test(token)) return null;
    const safe = new URL("/auth/v1/verify", expected.origin);
    safe.searchParams.set("token", token);
    safe.searchParams.set("type", "recovery");
    safe.searchParams.set("redirect_to", CUSTOMER_SETUP_REDIRECT);
    return safe.toString();
  } catch {
    return null;
  }
}

export function renderCustomerSetupEmail(customer: SetupCustomer, setupLink: string): string {
  const name = escapeSetupHtml(customer.name);
  const email = escapeSetupHtml(customer.email);
  const phone = escapeSetupHtml(customer.phone || "Not provided");
  const port = escapeSetupHtml(customer.port || "Not provided");
  const accountType = escapeSetupHtml(customer.accountType);
  const account = escapeSetupHtml(`${(customer.port[0] || "X").toUpperCase()}-${customer.accountNumber}`);
  const link = escapeSetupHtml(setupLink);
  const prepaid = /prepaid|prepago/i.test(customer.accountType);
  const business = /business|negocio|empresa/i.test(customer.accountType);
  const description = business ? "business shipping account" : "customer shipping account";
  const destinationKey = customer.port.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (destinationKey && destinationKey !== "roatan") {
    const destination = escapeSetupHtml(formatPortName(customer.port));
    return `<!DOCTYPE html><html><body style="margin:0;background:#eef5fb;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#163f60;">
<div style="max-width:620px;margin:0 auto;padding:24px 16px;"><div style="background:#fff;border-radius:16px;overflow:hidden;">
<div style="background:#164d83;color:#fff;padding:22px 26px;"><strong style="font-size:22px;">CARIBEX LOGISTICS GROUP</strong><p style="margin:8px 0 0;">Your account is ready / Tu cuenta está lista</p></div>
<div style="padding:24px 26px;line-height:1.6;">
<h1 style="font-size:22px;margin:0 0 12px;">Welcome, ${name} / Bienvenido, ${name}</h1>
<p>Your Caribex account <strong>${account}</strong> has been created for deliveries to <strong>${destination}</strong>.</p>
<p>Tu cuenta Caribex <strong>${account}</strong> ha sido creada para recibir tus encomiendas en <strong>${destination}</strong>.</p>
<p><a href="${link}" style="display:inline-block;background:#176db3;color:#fff;text-decoration:none;font-weight:700;padding:12px 18px;border-radius:8px;">Set your password / Crear contraseña</a></p>
<p>This link is single-use and expires. Do not forward it. Then sign in with <strong>${email}</strong> at the <a href="${CUSTOMER_PORTAL_URL}">Caribex Customer Portal</a>.<br>Este enlace es de un solo uso y caduca. No lo reenvíes. Después, inicia sesión con <strong>${email}</strong> en el <a href="${CUSTOMER_PORTAL_URL}">Portal de Clientes Caribex</a>.</p>
<h2 style="font-size:17px;">Ship your purchases to Caribex / Envía tus compras a Caribex</h2>
<div style="background:#eef5fb;border-radius:8px;padding:14px;">${name}<br>1092 NE Industrial Blvd<br>Jensen Beach, FL 34957<br>United States</div>
<p>Use your exact registered name and this address. Do not add your account number to the address.<br>Usa tu nombre tal como lo registraste y esta dirección. No agregues tu número de cuenta a la dirección.</p>
<h2 style="font-size:17px;">Your delivery to ${destination} / Tu entrega en ${destination}</h2>
<p>Caribex receives and sorts your parcel in Roatán, then sends it to the ferry terminal for processing. Once the terminal provides a booking number and we enter it on the ferry manifest, it is automatically emailed to you. This confirms your parcel is checked in at the ferry for the next boat to <strong>${destination}</strong>. Keep the booking number to claim your parcel.</p>
<p>Caribex recibe y clasifica tu encomienda en Roatán y luego la envía a la terminal del ferry para su procesamiento. Cuando la terminal proporciona el número de reserva y lo ingresamos en el manifiesto del ferry, se te envía automáticamente por correo. Esto confirma que tu encomienda está registrada en el ferry para el próximo barco hacia <strong>${destination}</strong>. Conserva el número de reserva para reclamar tu encomienda.</p>
<p>Track your parcel in the portal after we receive and scan it. Once it reaches your selected destination, we’ll email your invoice.<br>Rastrea tu encomienda en el portal después de que la recibamos y escaneemos. Cuando llegue al destino que seleccionaste, te enviaremos tu factura por correo.</p>
${prepaid ? '<p>Caribex confirms your prepaid allowance and rate separately. Signup does not guarantee a discount.<br>Caribex confirma tu límite prepago y tarifa por separado. Registrarte no garantiza un descuento.</p>' : ''}
<p>Link expired? Use password recovery. Do not register again.<br>¿Caducó el enlace? Usa la recuperación de contraseña. No te registres de nuevo.</p>
<p style="margin-bottom:0;">Caribex support / Ayuda Caribex: <strong>+50489467476</strong></p>
</div></div></div></body></html>`;
  }
  return `<!DOCTYPE html><html><body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
<div style="max-width:680px;margin:0 auto;padding:28px 16px;"><div style="background:#fff;border-radius:16px;padding:32px;">
<h1>Welcome, ${name}</h1>
<p>Thank you for opening a Caribex ${description}. Your customer account has been created. Set your password to access the Customer Portal.</p>
<p>Tu cuenta de cliente ha sido creada. Crea tu contraseña para acceder al Portal del Cliente.</p>
<h2>Account profile / Perfil de cuenta</h2>
<p><strong>Name / Nombre:</strong> ${name}<br><strong>Email:</strong> ${email}<br><strong>Phone / Teléfono:</strong> ${phone}<br><strong>Port / Puerto:</strong> ${port}<br><strong>Account type / Tipo de cuenta:</strong> ${accountType}<br><strong>Customer account number / Número de cuenta:</strong> ${account}</p>
<h2>Set your password / Crea tu contraseña</h2>
<p><a href="${link}" style="display:inline-block;background:#2563eb;color:#fff;padding:12px 20px;border-radius:8px;">Set your password / Crear contraseña</a></p>
<p>This is a single-use setup link. It expires according to our authentication service settings. Do not forward this email. No temporary password is included.</p>
<p>Este enlace es de un solo uso y caduca según la configuración del servicio de autenticación. No reenvíes este correo.</p>
<h2>Your Caribex receiving address</h2>
<p>Use this address when ordering from U.S. retailers or suppliers:</p>
<p>${name}<br>1092 NE Industrial Blvd<br>Jensen Beach, FL 34957<br>United States</p>
<p>Do not place the account number in the shipping address. Keep it only as your Caribex account and portal reference.</p>
${prepaid ? "<h2>How the prepaid program works</h2><ol><li>Caribex records your project, expected volume, and account information.</li><li>Caribex assigns a prepaid cubic-foot allowance to your account.</li><li>Your allowance is reduced as eligible shipments are received and measured.</li><li>You can view your allowance, used cubic feet, and remaining balance in the Customer Portal.</li></ol><p>A prepaid allowance is not a guaranteed discount or an automatic rate approval. Your final rate and allowance are confirmed by Caribex.</p>" : ""}
<h2>Important order requirements</h2>
<p>The name on every order must exactly match the name registered with Caribex, and the address must be entered correctly. Caribex is not responsible for shipments delayed, misrouted, lost, returned, refused, or otherwise affected because of a name mismatch, incorrect or incomplete address, misspelled information, or missing delivery details.</p>
<p>El nombre de cada pedido debe coincidir exactamente con el nombre registrado en Caribex y la dirección debe escribirse correctamente. Caribex no se responsabiliza por envíos afectados por diferencias en el nombre, una dirección incorrecta o incompleta, información mal escrita o datos faltantes.</p>
<h2>Customer Portal access</h2>
<p>Use the portal to view your prepaid allowance, shipment history, shipment statuses, shipment counts, invoices, and—when applicable—ferry information for your assigned port.</p>
<p>After setting your password, sign in using your registered email at <a href="${CUSTOMER_PORTAL_URL}">Customer Portal</a>.</p>
<p>If this setup link expires or email delivery fails, use the existing password-recovery/help flow or ask an administrator to resend a reset link. Do not submit a second account registration.</p>
<p>Need help? Contact Caribex at <strong>+50489467476</strong>.<br>¿Necesitas ayuda? Comunícate con Caribex al <strong>+50489467476</strong>.</p>
</div></div></body></html>`;
}

/** Only the newly created account identity/recipient may receive this link. */
export async function sendCustomerPasswordSetup(input: {
  issuer: RecoveryLinkIssuer;
  customer: SetupCustomer;
  supabaseUrl: string;
  resendApiKey: string;
  fetcher?: typeof fetch;
}): Promise<SetupEmailResult> {
  const fail = (reason: Extract<SetupEmailResult, { status: "failed" }> ["reason"]): SetupEmailResult => {
    secureLog("customer_setup_email_failed", { reason });
    return { status: "failed", reason };
  };
  if (!input.resendApiKey || !input.supabaseUrl) return fail("configuration_missing");
  try {
    const generated = await input.issuer.generateLink({
      type: "recovery",
      email: input.customer.email,
      options: { redirectTo: CUSTOMER_SETUP_REDIRECT },
    });
    if (generated.error) return fail("provider_failure");
    const link = validateCustomerSetupLink(generated, input.customer, input.supabaseUrl);
    if (!link) return fail("invalid_provider_link");
    const sent = await (input.fetcher || fetch)("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${input.resendApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "info@caribexlogisticsgroup.com",
        to: input.customer.email,
        subject: `Caribex Logistics — Set up your Customer Portal account #${input.customer.accountNumber}`,
        html: renderCustomerSetupEmail(input.customer, link),
      }),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!sent.ok) return fail("provider_failure");
    secureLog("customer_setup_email_sent", { status: sent.status });
    return { status: "sent" };
  } catch {
    return fail("provider_failure");
  }
}
