// Google Sheets REST with a service-account JWT (RS256 via Web Crypto; no Node APIs).
// The key comes from GOOGLE_SERVICE_ACCOUNT_KEY_B64 (base64 of the JSON key). Never logged.

const SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";

type ServiceAccount = { client_email: string; private_key: string; token_uri?: string };

let cached: { token: string; exp: number } | null = null;

function b64urlFromBytes(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlFromString(str: string): string {
  return b64urlFromBytes(new TextEncoder().encode(str));
}

function readKey(): ServiceAccount {
  const b64 = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_B64;
  if (!b64) throw new Error("google: service account key not configured");
  const bin = atob(b64.trim());
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const json = JSON.parse(new TextDecoder().decode(bytes)) as ServiceAccount;
  if (!json.client_email || !json.private_key) throw new Error("google: malformed service account key");
  return json;
}

function pemToDer(pem: string): Uint8Array {
  const body = pem.replace(/-----BEGIN [^-]+-----/, "").replace(/-----END [^-]+-----/, "").replace(/\s+/g, "");
  const bin = atob(body);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function sheetsConfigured(): boolean {
  return !!process.env.GOOGLE_SERVICE_ACCOUNT_KEY_B64 && !!process.env.SHEET_ID;
}

export async function googleAccessToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.exp - 60 > now) return cached.token;
  const sa = readKey();
  const aud = sa.token_uri ?? "https://oauth2.googleapis.com/token";
  const header = b64urlFromString(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64urlFromString(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud, iat: now, exp: now + 3600 }));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(sa.private_key) as unknown as ArrayBuffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claims}`) as unknown as ArrayBuffer);
  const assertion = `${header}.${claims}.${b64urlFromBytes(new Uint8Array(sig))}`;
  const res = await fetch(aud, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
  });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !json.access_token) throw new Error(`google: token request failed (${res.status} ${json.error ?? ""})`);
  cached = { token: json.access_token, exp: now + (json.expires_in ?? 3600) };
  return json.access_token;
}

async function call(path: string, init: RequestInit = {}): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const token = await googleAccessToken();
  const res = await fetch(`${SHEETS}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (json as { error?: { message?: string } }).error?.message ?? `HTTP ${res.status}`;
    throw new Error(`google sheets: ${msg}`);
  }
  return json;
}

export function a1(tab: string, range: string): string {
  return `'${tab.replace(/'/g, "''")}'!${range}`;
}

type Cell = string | number | boolean | null;

export async function readValues(
  spreadsheetId: string,
  range: string,
  render: "UNFORMATTED_VALUE" | "FORMULA" | "FORMATTED_VALUE" = "UNFORMATTED_VALUE",
): Promise<Cell[][]> {
  const q = new URLSearchParams({ valueRenderOption: render, majorDimension: "ROWS" });
  const json = await call(`${spreadsheetId}/values/${encodeURIComponent(range)}?${q}`);
  return (json.values as Cell[][]) ?? [];
}

export async function writeValuesRaw(spreadsheetId: string, data: { range: string; values: Cell[][] }[]) {
  if (data.length === 0) return null;
  return await call(`${spreadsheetId}/values:batchUpdate`, {
    method: "POST",
    body: JSON.stringify({ valueInputOption: "RAW", data }),
  });
}

export async function clearRanges(spreadsheetId: string, ranges: string[]) {
  if (ranges.length === 0) return null;
  return await call(`${spreadsheetId}/values:batchClear`, { method: "POST", body: JSON.stringify({ ranges }) });
}

export async function tabProperties(spreadsheetId: string, tab: string): Promise<{ sheetId: number; rowCount: number; columnCount: number }> {
  const json = await call(`${spreadsheetId}?fields=sheets.properties`);
  const sheet = ((json.sheets as { properties: any }[]) ?? []).find((s) => s.properties?.title === tab); // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!sheet) throw new Error(`google sheets: tab not found`);
  return {
    sheetId: sheet.properties.sheetId,
    rowCount: sheet.properties.gridProperties?.rowCount ?? 0,
    columnCount: sheet.properties.gridProperties?.columnCount ?? 0,
  };
}

export async function appendRows(spreadsheetId: string, sheetId: number, length: number) {
  return await call(`${spreadsheetId}:batchUpdate`, {
    method: "POST",
    body: JSON.stringify({ requests: [{ appendDimension: { sheetId, dimension: "ROWS", length } }] }),
  });
}

/** Read-only: one range with its cell values, validation and format, plus the tab's own settings. */
export async function gridData(spreadsheetId: string, range: string): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const q = new URLSearchParams({
    ranges: range,
    fields:
      "sheets(properties,merges,protectedRanges(range,description,warningOnly),conditionalFormats,basicFilter,data(startRow,startColumn,columnMetadata(pixelSize,hiddenByUser),rowData(values(userEnteredValue,formattedValue,dataValidation,userEnteredFormat(numberFormat,horizontalAlignment,backgroundColor,textFormat(bold,fontSize))))))",
  });
  return await call(`${spreadsheetId}?${q}`);
}

/** Structural changes (insert columns, validation, copy or delete a tab). Returns the replies in order. */
export async function batchUpdate(spreadsheetId: string, requests: unknown[]): Promise<any[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const json = await call(`${spreadsheetId}:batchUpdate`, { method: "POST", body: JSON.stringify({ requests }) });
  return (json.replies as any[]) ?? []; // eslint-disable-line @typescript-eslint/no-explicit-any
}
