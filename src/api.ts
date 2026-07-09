// Thin HTTP client for the Tickertape ecosystem screener API.
// No auth is required. All diagnostics go to stderr — stdout is the MCP
// stdio transport and must never be written to.

import type { AssetType, FiltersResponse, Market, QueryBody, QueryResponse } from "./types.js";

const BASE = "https://ecosystem.api.tickertape.in";
const TIMEOUT_MS = 15_000;

const HEADERS: Record<string, string> = {
  Accept: "application/json, text/plain, */*",
  "accept-version": "8.0.0",
  "x-device-type": "web",
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
};

/** Error carrying the HTTP status so callers can special-case (e.g. 403 premium). */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function warn(msg: string): void {
  // eslint-disable-next-line no-console
  console.error(`[tickertape-mcp] ${msg}`);
}

async function request<T>(
  path: string,
  init: RequestInit,
  attempt = 0,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { ...HEADERS, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    // Network error or timeout: retry once with a short backoff.
    if (attempt === 0) {
      warn(`network error on ${path}, retrying: ${(err as Error).message}`);
      await sleep(500);
      return request<T>(path, init, attempt + 1);
    }
    throw new ApiError(0, `Network error contacting Tickertape: ${(err as Error).message}`);
  }

  if (res.status >= 500 && attempt === 0) {
    warn(`HTTP ${res.status} on ${path}, retrying`);
    await sleep(500);
    return request<T>(path, init, attempt + 1);
  }

  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ApiError(res.status, `Tickertape returned non-JSON (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }

  if (!res.ok || (isRecord(json) && json.success === false)) {
    const message =
      (isRecord(json) && typeof json.message === "string" && json.message) ||
      `Tickertape request failed with HTTP ${res.status}`;
    throw new ApiError(res.status, message);
  }

  return json as T;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function fetchFilters(market: Market, assetType: AssetType): Promise<FiltersResponse> {
  return request<FiltersResponse>(`/screener/${market}/${assetType}/filters`, { method: "GET" });
}

export function runQuery(
  market: Market,
  assetType: AssetType,
  body: QueryBody,
): Promise<QueryResponse> {
  return request<QueryResponse>(`/screener/${market}/${assetType}/query`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
