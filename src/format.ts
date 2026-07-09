// Renders API results as compact, LLM-friendly markdown. Tables for screens/search,
// category-grouped key/value for details, grouped lines for the filter listing.

import type { MetricInfo, ResolvedCatalog } from "./catalog.js";
import type { QueryRow } from "./types.js";

/** Plain numeric format: 2dp, thousands separators, `—` for null. */
export function fmtNum(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const maximumFractionDigits = abs >= 1000 ? 0 : 2;
  return value.toLocaleString("en-US", { maximumFractionDigits });
}

// Units come from Tickertape's catalog but their scale is inconsistent: `$Mn` values are
// pre-scaled to millions (Market Cap), while `$B`/`$`/`USD` values are raw dollars despite
// the label. So we normalise every monetary value to raw dollars, then auto-scale for
// display — never trusting the unit label as a literal multiplier.
const MONEY_UNITS = new Set(["$", "$B", "$Mn", "USD"]);

function toDollars(value: number, unit?: string): number {
  return unit === "$Mn" ? value * 1e6 : value;
}

function humanDollars(dollars: number): string {
  const abs = Math.abs(dollars);
  if (abs >= 1e12) return `$${(dollars / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `$${(dollars / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(dollars / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${dollars.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  return `$${dollars.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

/** Unit-aware value format used for table cells and detail lines. */
export function fmtValue(value: number | string | null | undefined, unit?: string): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (!Number.isFinite(value)) return "—";
  if (unit && MONEY_UNITS.has(unit)) return humanDollars(toDollars(value, unit));
  if (unit === "%") return `${fmtNum(value)}%`;
  if (unit === "x") return `${fmtNum(value)}x`;
  return fmtNum(value);
}

function columnHeader(m: MetricInfo): string {
  // Monetary/percent/multiple values carry their own marker via fmtValue, so headers
  // only annotate other units (there are effectively none in the catalog).
  const carried = !m.unit || MONEY_UNITS.has(m.unit) || m.unit === "%" || m.unit === "x";
  return carried ? m.display : `${m.display} (${m.unit})`;
}

export interface ResultMeta {
  total: number;
  offset: number;
  limit: number;
}

/** Render screen results as a markdown table. Identity columns first, then metrics. */
export function renderTable(rows: QueryRow[], columns: MetricInfo[], meta: ResultMeta): string {
  if (rows.length === 0) {
    return "No matches found. Try loosening your filters.";
  }
  const headers = ["Ticker", "Name", "Sector", ...columns.map(columnHeader)];
  const lines: string[] = [];
  lines.push(`| ${headers.join(" | ")} |`);
  lines.push(`| ${headers.map(() => "---").join(" | ")} |`);
  for (const r of rows) {
    const cells = [
      r.ticker,
      r.name,
      r.sector,
      ...columns.map((m) => fmtValue(r.metrics[m.label], m.unit)),
    ];
    lines.push(`| ${cells.map((c) => String(c).replace(/\|/g, "\\|")).join(" | ")} |`);
  }
  lines.push("");
  lines.push(footer(rows.length, meta));
  return lines.join("\n");
}

function footer(shown: number, meta: ResultMeta): string {
  const from = meta.offset + 1;
  const to = meta.offset + shown;
  const total = meta.total.toLocaleString("en-US");
  const more =
    meta.offset + shown < meta.total
      ? ` Pass offset=${meta.offset + meta.limit} for the next page.`
      : "";
  return `Showing ${from}-${to} of ${total} matches.${more}`;
}

/** Render one asset's metrics grouped by category, plus its Tickertape URL. */
export function renderDetails(row: QueryRow, catalog: ResolvedCatalog, columns: MetricInfo[]): string {
  const lines: string[] = [];
  lines.push(`# ${row.name} (${row.ticker})`);
  lines.push(`${row.exchange} · ${row.sector}${row.industry ? ` / ${row.industry}` : ""}`);
  lines.push("");

  const byCategory = new Map<string, MetricInfo[]>();
  for (const m of columns) {
    if (!(m.label in row.metrics)) continue;
    const arr = byCategory.get(m.category) ?? [];
    arr.push(m);
    byCategory.set(m.category, arr);
  }

  const order = catalog.order;
  const categories = [...byCategory.keys()].sort((a, b) => (order[a] ?? 99) - (order[b] ?? 99));
  for (const cat of categories) {
    lines.push(`**${cat}**`);
    for (const m of byCategory.get(cat) ?? []) {
      lines.push(`- ${m.display}: ${fmtValue(row.metrics[m.label], m.unit)}`);
    }
    lines.push("");
  }

  if (row.slug) lines.push(`https://www.tickertape.in${row.slug}`);
  return lines.join("\n").trimEnd();
}

export interface SearchHit {
  ticker: string;
  name: string;
  exchange: string;
  sector: string;
  industry: string;
}

export function renderSearch(hits: SearchHit[], query: string): string {
  if (hits.length === 0) return `No matches for "${query}".`;
  return hits
    .map((h) => `${h.ticker} — ${h.name} (${h.exchange}, ${h.sector}${h.industry ? ` / ${h.industry}` : ""})`)
    .join("\n");
}

/** Render the filter catalog grouped by category. `showIndustryValues` inlines the
 *  ~294-item Sub-Sector list only when explicitly requested (it is large). */
export function renderFilterList(
  metrics: MetricInfo[],
  catalog: ResolvedCatalog,
  showListValues: boolean,
): string {
  if (metrics.length === 0) return "No matching filters.";
  const byCategory = new Map<string, MetricInfo[]>();
  for (const m of metrics) {
    const arr = byCategory.get(m.category) ?? [];
    arr.push(m);
    byCategory.set(m.category, arr);
  }
  const order = catalog.order;
  const categories = [...byCategory.keys()].sort((a, b) => (order[a] ?? 99) - (order[b] ?? 99));

  const lines: string[] = [];
  for (const cat of categories) {
    lines.push(`## ${cat}`);
    for (const m of byCategory.get(cat) ?? []) {
      lines.push(describeMetric(m, showListValues));
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

function describeMetric(m: MetricInfo, showListValues: boolean): string {
  const tags: string[] = [];
  if (m.premium) tags.push("premium: column-only");
  if (m.kind === "list") {
    const count = m.allowedValues?.length ?? 0;
    if (showListValues && m.allowedValues) {
      return `- \`${m.alias}\` — ${m.display} (${count} values): ${m.allowedValues.join(", ")}`;
    }
    const tagStr = tags.length ? ` [${tags.join("; ")}]` : "";
    return `- \`${m.alias}\` — ${m.display} (${count} values; pass search= or category="Classification" to list)${tagStr}`;
  }
  // The humanised range already carries the unit marker ($, %, x), so we don't repeat it.
  const range =
    m.min !== undefined && m.max !== undefined
      ? ` [${fmtValue(m.min, m.unit)} .. ${fmtValue(m.max, m.unit)}]`
      : "";
  const tagStr = tags.length ? ` [${tags.join("; ")}]` : "";
  return `- \`${m.alias}\` — ${m.display}${range}${tagStr}`;
}
