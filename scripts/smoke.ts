// Live end-to-end smoke test. Hits the real Tickertape API — NOT part of CI.
// Run with: npm run smoke
//
// Exercises every module and asserts semantic invariants that catch the API's
// silent-failure behaviour (e.g. a screen whose returned rows must respect its bounds).

import { runQuery } from "../src/api.js";
import { FilterCatalog } from "../src/catalog.js";
import { buildQueryBody } from "../src/match.js";
import { UniverseCache } from "../src/universe.js";

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

async function main(): Promise<void> {
  const catalog = await new FilterCatalog().get();
  console.log(`\n[1] list_filters: loaded ${catalog.metrics.length} metrics`);
  assert(catalog.metrics.length >= 70, "catalog has 70+ metrics");
  assert(catalog.resolveMetric("peRatioTtm").label === "priceEarningsTtm", "peRatioTtm resolves");

  console.log("\n[2] screen_stocks: Technology, PE<=25, ROE>=15, sorted by market cap");
  const { body, displayColumns } = buildQueryBody(
    {
      filters: [
        { metric: "peRatioTtm", max: 25 },
        { metric: "returnOnEquity", min: 15 },
      ],
      sectors: ["Technology"],
      sortBy: "marketCap",
      sortOrder: "desc",
      columns: ["marketCap", "peRatioTtm", "returnOnEquity"],
      limit: 10,
      offset: 0,
    },
    catalog,
  );
  assert(!JSON.stringify(body.match).includes('"in"'), "match uses plain arrays, not {in:[]}");
  const screen = await runQuery("US", "security", body);
  assert(screen.data.result.length > 0, "screen returned rows");
  // Invariant: every row must respect the filter bounds (guards silent filter failure).
  for (const r of screen.data.result) {
    const pe = r.metrics.priceEarningsTtm;
    const roe = r.metrics["returnOnEquityTtm,100,*"];
    assert(pe === null || (typeof pe === "number" && pe <= 25.0001), `${r.ticker} PE ${pe} <= 25`);
    assert(typeof roe === "number" && roe >= 14.9999, `${r.ticker} ROE ${roe} >= 15`);
    assert(r.sector === "Technology", `${r.ticker} sector is Technology`);
  }
  console.log(`  (${screen.data.count} total matches; columns: ${displayColumns.map((c) => c.alias).join(", ")})`);

  console.log("\n[3] screen_etfs: expense ratio <= 0.1, sorted by AUM");
  const etfQuery = buildQueryBody(
    {
      filters: [{ metric: "expenseRatio", max: 0.1 }],
      sortBy: "aum",
      sortOrder: "desc",
      columns: ["aum", "expenseRatio"],
      limit: 5,
      offset: 0,
    },
    catalog,
  );
  const etfs = await runQuery("US", "etf", etfQuery.body);
  assert(etfs.data.result.length > 0, "ETF screen returned rows");
  for (const r of etfs.data.result) {
    const er = r.metrics["expenseRatio,100,*"];
    assert(er === null || (typeof er === "number" && er <= 0.1001), `${r.ticker} expense ${er} <= 0.1`);
  }

  console.log("\n[4] search_stocks: 'nvidia'");
  const universe = new UniverseCache("security");
  await universe.ensureLoaded();
  const hits = universe.search("nvidia", 3);
  assert(hits.some((h) => h.ticker === "NVDA"), "search finds NVDA");
  const nvda = universe.resolveTicker("NVDA");
  assert(nvda !== undefined, "resolveTicker('NVDA') works");

  console.log("\n[5] get_stock_details: NVDA via assetIds");
  const detailBody = buildQueryBody(
    { filters: [], sortBy: "marketCap", sortOrder: "desc", columns: ["peRatioTtm", "returnOnEquity"], limit: 1, offset: 0 },
    catalog,
  );
  const detail = await runQuery("US", "security", {
    ...detailBody.body,
    assetIds: [nvda!.assetId],
    count: 1,
  });
  assert(detail.data.result.length === 1, "assetIds returns exactly one asset");
  assert(detail.data.result[0]?.ticker === "NVDA", "the returned asset is NVDA");

  console.log("\n[6] premium metric rejected as a filter (before any API call)");
  let rejected = false;
  try {
    buildQueryBody(
      { filters: [{ metric: "forwardPeRatio", max: 20 }], sortBy: "marketCap", sortOrder: "desc", columns: [], limit: 5, offset: 0 },
      catalog,
    );
  } catch {
    rejected = true;
  }
  assert(rejected, "premium filter is rejected client-side");

  console.log("\n✅ All smoke checks passed.\n");
}

main().catch((err) => {
  console.error("\n❌", err);
  process.exit(1);
});
