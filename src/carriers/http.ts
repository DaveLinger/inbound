import { CarrierError, type CarrierId } from "./types.ts";

/** Client-credentials token cache, one per adapter instance. */
export class TokenCache {
  private token: string | undefined;
  private expiresAt = 0;
  private readonly fetchToken: () => Promise<{ token: string; expiresIn: number }>;

  constructor(fetchToken: () => Promise<{ token: string; expiresIn: number }>) {
    this.fetchToken = fetchToken;
  }

  async get(): Promise<string> {
    // Refresh 60s early so a token can't expire mid-request.
    if (this.token && Date.now() < this.expiresAt - 60_000) return this.token;
    const { token, expiresIn } = await this.fetchToken();
    this.token = token;
    this.expiresAt = Date.now() + expiresIn * 1000;
    return token;
  }
}

export async function readJson(carrier: CarrierId, res: Response, what: string): Promise<any> {
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    /* keep text */
  }
  if (!res.ok) {
    throw new CarrierError(carrier, `${what} failed: HTTP ${res.status}`, res.status, body);
  }
  return body;
}

/** "20261201" + "143000" → "2026-12-01T14:30:00" */
export function compactDateTime(date?: string, time?: string): string | undefined {
  if (!date || date.length !== 8) return undefined;
  const d = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  if (!time || time.length < 4) return d;
  const t = time.padEnd(6, "0");
  return `${d}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}`;
}

export function joinLocation(...parts: Array<string | undefined | null>): string | undefined {
  const s = parts.filter((p) => p && p.trim()).join(", ");
  return s || undefined;
}
