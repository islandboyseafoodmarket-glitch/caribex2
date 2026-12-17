export function escapeCrmEmailHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] || character);
}

export function buildCrmCustomerEmailHtml(customerName: string, messageBody: string, openPixelUrl?: string): string {
  const safeName = escapeCrmEmailHtml(customerName);
  const safeBody = escapeCrmEmailHtml(messageBody);
  const trackingPixel = openPixelUrl ? `<img src="${escapeCrmEmailHtml(openPixelUrl)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0" />` : "";
  return `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:Arial,sans-serif;color:#0f172a"><div style="max-width:640px;margin:24px auto;padding:24px;background:#fff;border:1px solid #dbe3ec;border-radius:12px"><p style="margin:0 0 20px;color:#0b3b66;font-size:18px;font-weight:700">Caribex Logistics</p><p style="margin:0 0 16px">Hello ${safeName},</p><div style="font-size:15px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere">${safeBody}</div><p style="margin:24px 0 0">Caribex Logistics Group</p>${trackingPixel}</div></body></html>`;
}

export function validateCrmMessageSubject(value: string): string | null {
  const subject = value.trim();
  if (!subject) return "A subject is required";
  if (subject.length > 200) return "Subject must be 200 characters or fewer";
  if (/[\r\n]/.test(subject)) return "Subject cannot contain line breaks";
  return null;
}

export function validateCrmMessageBody(value: string): string | null {
  const body = value.trim();
  if (!body) return "A message from 1 to 10,000 characters is required";
  if (body.length > 10_000) return "Message must be 10,000 characters or fewer";
  return null;
}
