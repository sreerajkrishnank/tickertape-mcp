// Filter catalog: fetches Tickertape's screener metric definitions once, derives
// friendly aliases, and resolves user-supplied metric names / list values against
// them. This is the guard against Tickertape's silent-failure behaviour: an unknown
// metric label in a query is *ignored* (returning unfiltered results), so every name
// is validated here before a request is built.
//
// Note: the ETF /filters endpoint returns nothing useful, and stocks & ETFs share the
// same metric vocabulary, so we always load the `security` catalog and use it for both.

import { fetchFilters } from "./api.js";
import type { FiltersResponse, RawFilter } from "./types.js";

export interface MetricInfo {
  /** Raw API label used in query `match`/`project`/`sortBy` (may be an RPN expression). */
  label: string;
  /** Derived, LLM-friendly name (e.g. `peRatioTtm`). Canonical for display. */
  alias: string;
  display: string;
  short?: string;
  def?: string | null;
  unit?: string;
  category: string;
  /** Premium metrics can be shown as columns but not used in match/sort (API 403s). */
  premium: boolean;
  min?: number;
  max?: number;
  kind: "numeric" | "list";
  /** For list-kind metrics (sector, industry): the allowed values. */
  allowedValues?: string[];
}

/** Thrown when a metric name or list value cannot be resolved; message is user-facing. */
export class CatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogError";
  }
}

/** Derive a friendly camelCase alias from a filter's display name. */
export function toAlias(display: string): string {
  const cleaned = display
    .replace(/%/g, " pct ")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  return words
    .map((w, i) => (i === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join("");
}

function toMetricInfo(raw: RawFilter): MetricInfo {
  const slider = raw.ui.find((u) => u.type === "slider");
  const list = raw.ui.find((u) => u.type === "list");
  const kind: "numeric" | "list" = list ? "list" : "numeric";
  const allowedValues = list?.elem
    ?.map((e) => e.label ?? e.name ?? e.text)
    .filter((v): v is string => typeof v === "string");
  return {
    label: raw.label,
    alias: toAlias(raw.display),
    display: raw.display,
    short: raw.short,
    def: raw.def,
    unit: raw.unit,
    category: raw.category,
    premium: Boolean(raw.premium),
    min: slider?.min,
    max: slider?.max,
    kind,
    ...(allowedValues && allowedValues.length > 0 ? { allowedValues } : {}),
  };
}

/** Resolved, indexed view of the catalog with synchronous lookup helpers. */
export class ResolvedCatalog {
  private readonly byAlias = new Map<string, MetricInfo>();
  private readonly byLabel = new Map<string, MetricInfo>();
  private readonly byDisplay = new Map<string, MetricInfo>();

  constructor(
    public readonly metrics: MetricInfo[],
    public readonly order: Record<string, number> = {},
  ) {
    for (const m of metrics) {
      if (!this.byAlias.has(m.alias)) this.byAlias.set(m.alias, m);
      this.byLabel.set(m.label, m);
      this.byDisplay.set(m.display.toLowerCase(), m);
    }
  }

  /**
   * Resolve a metric name. Precedence: exact alias > exact raw label >
   * case-insensitive display. Throws CatalogError with suggestions on miss.
   */
  resolveMetric(name: string): MetricInfo {
    const trimmed = name.trim();
    const found =
      this.byAlias.get(trimmed) ??
      this.byLabel.get(trimmed) ??
      this.byDisplay.get(trimmed.toLowerCase());
    if (found) return found;
    const suggestions = this.suggest(trimmed, 3);
    const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
    throw new CatalogError(
      `Unknown metric "${name}".${hint} Use the list_filters tool to see valid metric names.`,
    );
  }

  /** Resolve a list value (sector/industry) case-insensitively to its canonical form. */
  resolveListValue(metric: MetricInfo, value: string): string {
    const values = metric.allowedValues ?? [];
    const target = value.trim().toLowerCase();
    const exact = values.find((v) => v.toLowerCase() === target);
    if (exact) return exact;
    const suggestions = rank(target, values.map((v) => ({ key: v, terms: [v] })), 3);
    const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
    throw new CatalogError(
      `"${value}" is not a valid ${metric.display} value.${hint} ` +
        `Use list_filters with category="Classification" to see valid values.`,
    );
  }

  /** Suggest up to `limit` alias names similar to `input` (for typo hints). */
  suggest(input: string, limit = 3): string[] {
    const candidates = this.metrics.map((m) => ({
      key: m.alias,
      terms: [m.alias, m.display, m.short ?? "", m.label],
    }));
    return rank(input.toLowerCase(), candidates, limit);
  }

  listMetrics(opts: { category?: string; search?: string } = {}): MetricInfo[] {
    let result = this.metrics;
    if (opts.category) {
      const c = opts.category.toLowerCase();
      result = result.filter((m) => m.category.toLowerCase() === c);
    }
    if (opts.search) {
      const s = opts.search.toLowerCase();
      result = result.filter((m) =>
        [m.alias, m.display, m.short ?? "", m.label, m.category].some((t) => t.toLowerCase().includes(s)),
      );
    }
    return result;
  }

  get(alias: string): MetricInfo | undefined {
    return this.byAlias.get(alias);
  }
}

/** Substring/prefix scorer shared by metric and list-value suggestions. No deps. */
function rank(
  input: string,
  candidates: Array<{ key: string; terms: string[] }>,
  limit: number,
): string[] {
  const scored: Array<{ key: string; score: number }> = [];
  for (const { key, terms } of candidates) {
    let best = 0;
    for (const term of terms) {
      const t = term.toLowerCase();
      if (!t) continue;
      if (t === input) best = Math.max(best, 100);
      else if (t.startsWith(input)) best = Math.max(best, 80);
      else if (t.includes(input)) best = Math.max(best, 60);
      else if (input.length >= 3 && t.includes(input.slice(0, 3))) best = Math.max(best, 20);
    }
    if (best > 0) scored.push({ key, score: best });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.key);
}

/** Fetches and caches the catalog (per process, TTL). Async entry point. */
export class FilterCatalog {
  private cached?: { at: number; catalog: ResolvedCatalog };
  private inflight?: Promise<ResolvedCatalog>;
  private readonly ttlMs: number;
  private readonly fetchFn: () => Promise<FiltersResponse>;

  constructor(opts: { ttlMs?: number; fetchFn?: () => Promise<FiltersResponse> } = {}) {
    this.ttlMs = opts.ttlMs ?? 6 * 60 * 60 * 1000;
    this.fetchFn = opts.fetchFn ?? (() => fetchFilters("US", "security"));
  }

  async get(): Promise<ResolvedCatalog> {
    if (this.cached && Date.now() - this.cached.at < this.ttlMs) return this.cached.catalog;
    if (this.inflight) return this.inflight;
    this.inflight = this.fetchFn()
      .then((res) => {
        const metrics = Object.values(res.data.filters)
          .flat()
          .map(toMetricInfo);
        const catalog = new ResolvedCatalog(metrics, res.data.order ?? {});
        this.cached = { at: Date.now(), catalog };
        return catalog;
      })
      .finally(() => {
        this.inflight = undefined;
      });
    return this.inflight;
  }
}
