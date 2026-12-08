/** Pinned Graph API version for every WhatsApp Cloud API request. */
export const GRAPH_API = "https://graph.facebook.com/v23.0";

export class InvalidWhatsAppCredentials extends Error {
  constructor() {
    super("Invalid WhatsApp phone number ID or access token");
  }
}

/** Phone Number IDs and WhatsApp IDs (`wa_id`) are numeric strings. */
export function isWhatsAppId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{4,19}$/.test(value);
}

export function isWhatsAppAccessToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._|-]{16,2048}$/.test(value);
}

export function isWhatsAppAppSecret(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9]{16,128}$/.test(value);
}

/** Digits only, so "+1 555-0100" and "15550100" compare equal. */
export function whatsAppDigits(value: string) {
  return value.replace(/\D/g, "");
}

/** Verify the number and token without exposing provider errors or response bodies. */
export async function verifyWhatsAppNumber(
  phoneNumberId: string,
  accessToken: string,
  request: typeof fetch = fetch,
) {
  if (!isWhatsAppId(phoneNumberId) || !isWhatsAppAccessToken(accessToken))
    throw new InvalidWhatsAppCredentials();
  const response = await request(
    `${GRAPH_API}/${phoneNumberId}?fields=display_phone_number,verified_name`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    },
  ).catch(() => undefined);
  if (response && response.status >= 400 && response.status < 500)
    throw new InvalidWhatsAppCredentials();
  if (!response?.ok) throw new Error("Could not verify WhatsApp number");
  const number: unknown = await response.json().catch(() => undefined);
  if (
    !number ||
    typeof number !== "object" ||
    !("id" in number) ||
    number.id !== phoneNumberId ||
    !("display_phone_number" in number) ||
    typeof number.display_phone_number !== "string"
  )
    throw new Error("Could not verify WhatsApp number");
  const displayNumber = whatsAppDigits(number.display_phone_number);
  if (!/^[1-9]\d{4,19}$/.test(displayNumber))
    throw new Error("Could not verify WhatsApp number");
  return { phoneNumberId, displayNumber };
}

/** Message IDs (`wamid.…`) are opaque, printable and bounded. */
export function isWhatsAppMessageId(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]{1,256}$/.test(value);
}
