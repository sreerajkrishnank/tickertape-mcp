// Shapes returned by the Tickertape ecosystem screener API and used internally.
// See docs/api-notes.md for the reverse-engineered API contract.

export type Market = "US";
export type AssetType = "security" | "etf";

/** A single UI control attached to a filter in the /filters response. */
export interface RawFilterUi {
  type: "slider" | "radio" | "list";
  min?: number;
  max?: number;
  elem?: Array<{ text?: string; name?: string; label?: string }>;
}

/** One filter entry as returned by GET /screener/US/security/filters. */
export interface RawFilter {
  label: string;
  display: string;
  short?: string;
  def?: string | null;
  category: string;
  unit?: string;
  premium?: boolean;
  ui: RawFilterUi[];
}

export interface FiltersResponse {
  success: boolean;
  data: {
    filters: Record<string, RawFilter[]>;
    order?: Record<string, number>;
  };
}

/** A numeric constraint in the query `match` object (greater/less than). */
export interface NumericBound {
  g?: number;
  l?: number;
}

/** The POST body accepted by /screener/US/{assetType}/query. */
export interface QueryBody {
  match: Record<string, NumericBound | string[]>;
  sortBy: string;
  sortOrder: -1 | 1;
  project: string[];
  offset: number;
  count: number;
  assetIds: string[];
}

/** One stock/ETF row in the query response. */
export interface QueryRow {
  assetId: string;
  ticker: string;
  name: string;
  type: string;
  slug: string;
  sector: string;
  industry: string;
  exchange: string;
  metrics: Record<string, number | string | null>;
}

export interface QueryResponse {
  success: boolean;
  data: {
    result: QueryRow[];
    count: number;
  };
}
