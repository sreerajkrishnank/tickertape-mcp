// MCP server wiring: one shared filter catalog, one universe cache per asset type,
// and the five screener tools. Tool handlers stay thin — validation and query
// construction live in catalog.ts / match.ts, rendering in format.ts.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { ApiError, runQuery } from "./api.js";
import { CatalogError, FilterCatalog, type MetricInfo, type ResolvedCatalog } from "./catalog.js";
import { renderDetails, renderFilterList, renderSearch, renderTable } from "./format.js";
import { buildQueryBody, type ScreenInput } from "./match.js";
import type { AssetType, QueryBody } from "./types.js";
import { UniverseCache } from "./universe.js";

const STOCK_COLUMNS = ["marketCap", "peRatioTtm", "1yReturn", "returnOnEquity", "dividendYield"];
const ETF_COLUMNS = ["aum", "expenseRatio", "1yReturn", "5yReturn", "dividendYield"];
const STOCK_DETAIL = [
  "marketCap", "closePrice", "52WeekHigh", "52WeekLow", "1yReturn", "beta",
  "peRatioTtm", "forwardPeRatio", "pbRatio", "psRatio", "evEbitdaRatio", "pegRatio",
  "returnOnEquity", "returnOnAssets", "netProfitMargin", "operatingMargin",
  "1yHistoricalRevenueGrowth", "1yHistoricalEpsGrowth",
  "totalRevenue", "netIncome", "earningsPerShareEpsTtm",
  "dividendYield", "payoutRatio", "percentageUpside",
];
const ETF_DETAIL = [
  "aum", "expenseRatio", "closePrice", "52WeekHigh", "52WeekLow",
  "1yReturn", "3mReturn", "5yReturn", "dividendYield", "beta",
];

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

function text(body: string, isError = false): ToolResult {
  return { content: [{ type: "text", text: body }], ...(isError ? { isError: true } : {}) };
}

/** Convert thrown errors into a friendly, actionable tool error result. */
function toError(err: unknown): ToolResult {
  if (err instanceof CatalogError) return text(err.message, true);
  if (err instanceof ApiError) {
    if (err.status === 403) {
      return text(`Tickertape denied this request (premium data): ${err.message}`, true);
    }
    return text(`Tickertape API error: ${err.message}`, true);
  }
  return text(`Unexpected error: ${(err as Error).message}`, true);
}

function warn(msg: string): void {
  // eslint-disable-next-line no-console
  console.error(`[tickertape-mcp] ${msg}`);
}

/** Resolve a list of metric names, skipping (with a warning) any that don't resolve. */
function resolveMany(catalog: ResolvedCatalog, names: string[]): MetricInfo[] {
  const out: MetricInfo[] = [];
  for (const n of names) {
    try {
      out.push(catalog.resolveMetric(n));
    } catch {
      warn(`default metric "${n}" not found in catalog; skipping`);
    }
  }
  return out;
}

export function createServer(): McpServer {
  const server = new McpServer({ name: "tickertape-mcp", version: "0.1.0" });
  const catalog = new FilterCatalog();
  const universes: Record<AssetType, UniverseCache> = {
    security: new UniverseCache("security"),
    etf: new UniverseCache("etf"),
  };
  const assetTypeOf = (t: "stock" | "etf"): AssetType => (t === "etf" ? "etf" : "security");

  // ---- list_filters -------------------------------------------------------
  server.registerTool(
    "list_filters",
    {
      title: "List screening filters",
      description:
        "List the metrics and classifications available for screening US stocks and ETFs. " +
        "Call this first to discover valid metric names (aliases), units, value ranges, and " +
        "the allowed sector/industry values. Metric aliases returned here are the names to pass " +
        "to screen_stocks/screen_etfs.",
      inputSchema: {
        category: z
          .string()
          .optional()
          .describe('Filter to one category, e.g. "Valuation", "Profitability", "Classification".'),
        search: z
          .string()
          .optional()
          .describe("Only show metrics whose name/description matches this text."),
      },
    },
    async (args): Promise<ToolResult> => {
      try {
        const cat = await catalog.get();
        const metrics = cat.listMetrics({ category: args.category, search: args.search });
        // Inline the large Sub-Sector/sector value lists only when the user asked for
        // Classification or provided a search term.
        const showListValues =
          args.category?.toLowerCase() === "classification" || Boolean(args.search);
        return text(renderFilterList(metrics, cat, showListValues));
      } catch (err) {
        return toError(err);
      }
    },
  );

  // ---- screen_stocks ------------------------------------------------------
  server.registerTool(
    "screen_stocks",
    {
      title: "Screen US stocks",
      description:
        "Screen US stocks by fundamental and technical criteria (valuation, growth, profitability, " +
        "dividends, technicals, etc.). Use list_filters to discover metric names. Numeric filters use " +
        "min/max; sectors and industries use their own parameters. Results are sorted and paginated.",
      inputSchema: {
        filters: z
          .array(
            z.object({
              metric: z.string().describe("Metric alias or raw label (see list_filters)."),
              min: z.number().optional().describe("Inclusive lower bound."),
              max: z.number().optional().describe("Inclusive upper bound."),
            }),
          )
          .default([])
          .describe('Numeric constraints, e.g. [{"metric":"peRatioTtm","max":20},{"metric":"returnOnEquity","min":15}].'),
        sectors: z
          .array(z.string())
          .optional()
          .describe('Restrict to these sectors, e.g. ["Technology","Healthcare"].'),
        industries: z
          .array(z.string())
          .optional()
          .describe('Restrict to these sub-sectors/industries, e.g. ["Semiconductors"].'),
        sort_by: z.string().default("marketCap").describe("Metric to sort by (alias or label)."),
        sort_order: z.enum(["asc", "desc"]).default("desc").describe("Sort direction."),
        columns: z
          .array(z.string())
          .optional()
          .describe("Extra metric columns to show. Filtered and sorted metrics are always shown."),
        limit: z.number().int().min(1).max(100).default(20).describe("Rows to return (max 100)."),
        offset: z.number().int().min(0).default(0).describe("Rows to skip, for pagination."),
      },
    },
    async (args): Promise<ToolResult> => {
      return runScreen("security", {
        filters: args.filters,
        sectors: args.sectors,
        industries: args.industries,
        sortBy: args.sort_by,
        sortOrder: args.sort_order,
        columns: args.columns ?? STOCK_COLUMNS,
        limit: args.limit,
        offset: args.offset,
      });
    },
  );

  // ---- screen_etfs --------------------------------------------------------
  server.registerTool(
    "screen_etfs",
    {
      title: "Screen US ETFs",
      description:
        "Screen US ETFs by AUM, expense ratio, returns, dividend yield, and other metrics. " +
        "Use list_filters to discover metric names. Use `categories` to restrict to fund categories " +
        '(e.g. "Large Blend", "Digital Assets").',
      inputSchema: {
        filters: z
          .array(
            z.object({
              metric: z.string().describe("Metric alias or raw label (see list_filters)."),
              min: z.number().optional().describe("Inclusive lower bound."),
              max: z.number().optional().describe("Inclusive upper bound."),
            }),
          )
          .default([])
          .describe('Numeric constraints, e.g. [{"metric":"expenseRatio","max":0.1},{"metric":"aum","min":1000}].'),
        categories: z
          .array(z.string())
          .optional()
          .describe('Restrict to these fund categories, e.g. ["Large Blend","Digital Assets"].'),
        sort_by: z.string().default("aum").describe("Metric to sort by (alias or label)."),
        sort_order: z.enum(["asc", "desc"]).default("desc").describe("Sort direction."),
        columns: z
          .array(z.string())
          .optional()
          .describe("Extra metric columns to show. Filtered and sorted metrics are always shown."),
        limit: z.number().int().min(1).max(100).default(20).describe("Rows to return (max 100)."),
        offset: z.number().int().min(0).default(0).describe("Rows to skip, for pagination."),
      },
    },
    async (args): Promise<ToolResult> => {
      return runScreen("etf", {
        filters: args.filters,
        industries: args.categories,
        sortBy: args.sort_by,
        sortOrder: args.sort_order,
        columns: args.columns ?? ETF_COLUMNS,
        limit: args.limit,
        offset: args.offset,
      });
    },
  );

  // ---- search_stocks ------------------------------------------------------
  server.registerTool(
    "search_stocks",
    {
      title: "Search stocks and ETFs",
      description:
        "Look up US stocks or ETFs by ticker symbol or company name. Returns matching tickers with " +
        "their exchange and sector. The first call builds a local index and may take a few seconds.",
      inputSchema: {
        query: z.string().min(1).describe("Ticker symbol or (partial) company name."),
        asset_type: z.enum(["stock", "etf"]).default("stock").describe("Search stocks or ETFs."),
        limit: z.number().int().min(1).max(25).default(5).describe("Max results."),
      },
    },
    async (args): Promise<ToolResult> => {
      try {
        const universe = universes[assetTypeOf(args.asset_type)];
        await universe.ensureLoaded();
        const hits = universe.search(args.query, args.limit);
        return text(renderSearch(hits, args.query));
      } catch (err) {
        return toError(err);
      }
    },
  );

  // ---- get_stock_details --------------------------------------------------
  server.registerTool(
    "get_stock_details",
    {
      title: "Get stock/ETF details",
      description:
        "Get a detailed metric snapshot for a single US stock or ETF by ticker: valuation, growth, " +
        "profitability, dividends, and more, grouped by category, with a link to its Tickertape page.",
      inputSchema: {
        ticker: z.string().min(1).describe('Ticker symbol, e.g. "NVDA" or "VOO".'),
        asset_type: z.enum(["stock", "etf"]).default("stock").describe("Whether the ticker is a stock or ETF."),
        metrics: z
          .array(z.string())
          .optional()
          .describe("Additional metric aliases to include beyond the default snapshot."),
      },
    },
    async (args): Promise<ToolResult> => {
      try {
        const assetType = assetTypeOf(args.asset_type);
        const universe = universes[assetType];
        await universe.ensureLoaded();
        const entry = universe.resolveTicker(args.ticker);
        if (!entry) {
          const hits = universe.search(args.ticker, 5);
          const hint =
            hits.length > 0 ? ` Did you mean: ${hits.map((h) => h.ticker).join(", ")}?` : "";
          return text(`Unknown ${args.asset_type} ticker "${args.ticker}".${hint}`, true);
        }

        const cat = await catalog.get();
        const preset = assetType === "etf" ? ETF_DETAIL : STOCK_DETAIL;
        const columns = resolveMany(cat, [...preset, ...(args.metrics ?? [])]);
        const dedupedColumns = dedupeByLabel(columns);
        const body: QueryBody = {
          match: {},
          sortBy: assetType === "etf" ? "totalAssets" : "marketCapitalizationMln",
          sortOrder: -1,
          project: dedupedColumns.map((m) => m.label),
          offset: 0,
          count: 1,
          assetIds: [entry.assetId],
        };
        const res = await runQuery("US", assetType, body);
        const row = res.data.result[0];
        if (!row) return text(`No data returned for "${args.ticker}".`, true);
        return text(renderDetails(row, cat, dedupedColumns));
      } catch (err) {
        return toError(err);
      }
    },
  );

  async function runScreen(assetType: AssetType, input: ScreenInput): Promise<ToolResult> {
    try {
      const cat = await catalog.get();
      const { body, displayColumns } = buildQueryBody(input, cat);
      const res = await runQuery("US", assetType, body);
      return text(
        renderTable(res.data.result, displayColumns, {
          total: res.data.count,
          offset: input.offset,
          limit: input.limit,
        }),
      );
    } catch (err) {
      return toError(err);
    }
  }

  return server;
}

function dedupeByLabel(metrics: MetricInfo[]): MetricInfo[] {
  const seen = new Set<string>();
  return metrics.filter((m) => (seen.has(m.label) ? false : (seen.add(m.label), true)));
}
