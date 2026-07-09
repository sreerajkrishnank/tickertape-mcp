// Pure builder that turns validated tool input into a Tickertape query body.
// Every metric name and list value is resolved through the catalog so we never
// emit a label the API would silently ignore, and never use the (ignored) `{in:[]}`
// syntax — list filters become plain arrays, exactly as the API expects.

import { CatalogError, type MetricInfo, type ResolvedCatalog } from "./catalog.js";
import type { NumericBound, QueryBody } from "./types.js";

export interface FilterInput {
  metric: string;
  min?: number;
  max?: number;
}

export interface ScreenInput {
  filters: FilterInput[];
  sectors?: string[];
  industries?: string[];
  sortBy: string;
  sortOrder: "asc" | "desc";
  /** Metric names to project as columns; identity fields are always included. */
  columns: string[];
  limit: number;
  offset: number;
}

export interface BuiltQuery {
  body: QueryBody;
  /** Numeric metric columns to render, in display order (identity fields excluded). */
  displayColumns: MetricInfo[];
}

const SECTOR_LABEL = "sector";
const INDUSTRY_LABEL = "industry";

export function buildQueryBody(input: ScreenInput, catalog: ResolvedCatalog): BuiltQuery {
  const match: QueryBody["match"] = {};

  // Numeric filters.
  const filterMetrics: MetricInfo[] = [];
  for (const f of input.filters) {
    const m = catalog.resolveMetric(f.metric);
    if (m.kind === "list") {
      throw new CatalogError(
        `"${m.display}" is a classification, not a numeric metric. ` +
          `Use the ${m.label === SECTOR_LABEL ? "sectors" : "industries"} parameter instead.`,
      );
    }
    if (m.premium) {
      throw new CatalogError(
        `"${m.display}" is a premium Tickertape metric and cannot be used as a filter ` +
          `without a subscription. You can still request it as a column.`,
      );
    }
    if (f.min === undefined && f.max === undefined) {
      throw new CatalogError(`Filter on "${f.metric}" needs a min and/or max value.`);
    }
    const bound: NumericBound = {};
    if (f.min !== undefined) bound.g = f.min;
    if (f.max !== undefined) bound.l = f.max;
    match[m.label] = bound;
    filterMetrics.push(m);
  }

  // Classification filters -> plain arrays (NOT {in:[]}, which the API ignores).
  if (input.sectors && input.sectors.length > 0) {
    const sectorMetric = catalog.resolveMetric(SECTOR_LABEL);
    match[SECTOR_LABEL] = input.sectors.map((v) => catalog.resolveListValue(sectorMetric, v));
  }
  if (input.industries && input.industries.length > 0) {
    const industryMetric = catalog.resolveMetric(INDUSTRY_LABEL);
    match[INDUSTRY_LABEL] = input.industries.map((v) => catalog.resolveListValue(industryMetric, v));
  }

  // Sort.
  const sortMetric = catalog.resolveMetric(input.sortBy);
  if (sortMetric.premium) {
    throw new CatalogError(
      `"${sortMetric.display}" is a premium Tickertape metric and cannot be used to sort ` +
        `without a subscription. Sort by a non-premium metric instead.`,
    );
  }
  if (sortMetric.kind === "list") {
    throw new CatalogError(`Cannot sort by the classification "${sortMetric.display}".`);
  }

  // Projection: user columns, then filter metrics, then the sort metric — deduped by
  // label so the LLM always sees the values it filtered and sorted on.
  const columnMetrics = input.columns.map((c) => catalog.resolveMetric(c)).filter((m) => m.kind === "numeric");
  const displayColumns = dedupeByLabel([...columnMetrics, ...filterMetrics, sortMetric]);

  const body: QueryBody = {
    match,
    sortBy: sortMetric.label,
    sortOrder: input.sortOrder === "asc" ? 1 : -1,
    project: displayColumns.map((m) => m.label),
    offset: input.offset,
    count: input.limit,
    assetIds: [],
  };

  return { body, displayColumns };
}

function dedupeByLabel(metrics: MetricInfo[]): MetricInfo[] {
  const seen = new Set<string>();
  const out: MetricInfo[] = [];
  for (const m of metrics) {
    if (seen.has(m.label)) continue;
    seen.add(m.label);
    out.push(m);
  }
  return out;
}
