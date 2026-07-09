import { beforeAll, describe, expect, it } from "vitest";

import { FilterCatalog, type ResolvedCatalog } from "../src/catalog.js";
import { fmtNum, fmtValue, renderFilterList, renderSearch, renderTable } from "../src/format.js";
import { filtersFixture, queryFixture } from "./helpers.js";

let catalog: ResolvedCatalog;

beforeAll(async () => {
  catalog = await new FilterCatalog({ fetchFn: async () => filtersFixture() }).get();
});

describe("fmtNum", () => {
  it("renders null/undefined as em dash", () => {
    expect(fmtNum(null)).toBe("—");
    expect(fmtNum(undefined)).toBe("—");
  });

  it("uses thousands separators and 2dp for small numbers", () => {
    expect(fmtNum(1234567.89)).toBe("1,234,568");
    expect(fmtNum(24.14)).toBe("24.14");
  });
});

describe("fmtValue", () => {
  it("suffixes percent and multiple units", () => {
    expect(fmtValue(12.3456, "%")).toBe("12.35%");
    expect(fmtValue(1.5, "x")).toBe("1.5x");
  });

  it("auto-scales raw-dollar ($B-labelled) values", () => {
    expect(fmtValue(215_938_000_000, "$B")).toBe("$215.94B");
    expect(fmtValue(1_033_499_074_065, "$B")).toBe("$1.03T");
  });

  it("treats $Mn values as millions (Market Cap)", () => {
    expect(fmtValue(5_204_124, "$Mn")).toBe("$5.20T");
  });

  it("keeps per-share $ values small", () => {
    expect(fmtValue(204.12, "$")).toBe("$204.12");
  });

  it("renders null as em dash regardless of unit", () => {
    expect(fmtValue(null, "$B")).toBe("—");
  });
});

describe("renderTable", () => {
  it("renders a header, rows, null cells, and a pagination footer", () => {
    const q = queryFixture();
    const columns = [
      catalog.resolveMetric("peRatioTtm"),
      catalog.resolveMetric("1yReturn"),
    ];
    const out = renderTable(q.data.result, columns, { total: q.data.count, offset: 0, limit: 3 });
    expect(out).toContain("| Ticker | Name | Sector |");
    expect(out).toContain("PE Ratio (TTM)");
    expect(out).toContain("—"); // the null we injected into row 3
    expect(out).toContain(`of ${q.data.count.toLocaleString("en-US")} matches`);
    expect(out).toContain("offset=3"); // more pages available
  });

  it("handles an empty result set", () => {
    expect(renderTable([], [], { total: 0, offset: 0, limit: 20 })).toMatch(/no matches/i);
  });
});

describe("renderSearch", () => {
  it("formats hits and the empty case", () => {
    const hit = { ticker: "NVDA", name: "NVIDIA Corporation", exchange: "NASDAQ", sector: "Technology", industry: "Semiconductors" };
    expect(renderSearch([hit], "nvidia")).toBe(
      "NVDA — NVIDIA Corporation (NASDAQ, Technology / Semiconductors)",
    );
    expect(renderSearch([], "zzz")).toMatch(/no matches/i);
  });
});

describe("renderFilterList", () => {
  it("groups by category and inlines list values only when asked", async () => {
    const metrics = catalog.listMetrics({});
    const hidden = renderFilterList(metrics, catalog, false);
    expect(hidden).toContain("## Valuation");
    expect(hidden).toContain("`marketCap`");
    expect(hidden).toMatch(/values; pass search/);

    const shown = renderFilterList(catalog.listMetrics({ category: "Classification" }), catalog, true);
    expect(shown).toContain("Technology");
  });

  it("tags premium metrics as column-only", async () => {
    const out = renderFilterList(catalog.listMetrics({ search: "forward" }), catalog, true);
    expect(out).toMatch(/premium: column-only/);
  });
});
