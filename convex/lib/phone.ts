// Phone helpers. Stored form is digits only, Saudi mobile: 9665XXXXXXXX (12 digits).
// The sheet shows the local form 05XXXXXXXX.

export const isBusinessId = (id: string) => /^bsuid:[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/.test(id);

/** Keep digits only (drops "+", spaces, dashes, brackets, RTL marks...). Arabic-Indic digits are converted. */
export function digitsOnly(input: string | null | undefined): string {
  if (input === null || input === undefined) return "";
  const converted = String(input)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  return converted.replace(/\D+/g, "");
}

/**
 * Normalise any reasonable way of writing a Saudi mobile number to 9665XXXXXXXX.
 * Accepts 05XXXXXXXX, 5XXXXXXXX, 9665XXXXXXXX, +966 5X..., 009665X...
 * Returns null when it is not a Saudi mobile number.
 */
export function normalizeSaudiMobile(input: string | null | undefined): string | null {
  let d = digitsOnly(input);
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("966")) d = d.slice(3);
  if (d.startsWith("0")) d = d.slice(1);
  if (!/^5\d{8}$/.test(d)) return null;
  return "966" + d;
}

/** 9665XXXXXXXX -> 05XXXXXXXX (for the sheet). Returns the input unchanged if it is not in stored form. */
export function toLocalForm(stored: string): string {
  if (/^9665\d{8}$/.test(stored)) return "0" + stored.slice(3);
  return stored;
}

/** Mask a phone for logs: keep the last 3 digits only. */
export function maskPhone(phone: string): string {
  const d = digitsOnly(phone);
  return d.length <= 3 ? "***" : "*".repeat(d.length - 3) + d.slice(-3);
}
