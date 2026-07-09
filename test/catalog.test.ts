import { describe, expect, it } from "vitest";

import { CatalogError, FilterCatalog, toAlias } from "../src/catalog.js";
import { filtersFixture } from "./helpers.js";

const makeCatalog = () => new FilterCatalog({ fetchFn: async () => filtersFixture() });

describe("toAlias", () => {
  it("camelCases display names", () => {
    expect(toAlias("Market Cap")).toBe("marketCap");
    expect(toAlias("PE Ratio (TTM)")).toBe("peRatioTtm");
    expect(toAlias("Return on Equity")).toBe("returnOnEquity");
  });

  it("maps % to pct and strips symbols", () => {
    expect(toAlias("% Away From 52W High")).toBe("pctAwayFrom52wHigh");
    expect(toAlias("EV/EBITDA Ratio")).toBe("evEbitdaRatio");
  });

  it("keeps leading digits", () => {
    expect(toAlias("1Y Return")).toBe("1yReturn");
    expect(toAlias("52-Week High")).toBe("52WeekHigh");
  });
});

describe("FilterCatalog", () => {
  it("derives unique aliases for every metric in the fixture", async () => {
    const cat = await makeCatalog().get();
    const aliases = cat.metrics.map((m) => m.alias);
    expect(new Set(aliases).size).toBe(aliases.length);
  });

  it("resolves by alias, raw label, and display name", async () => {
    const cat = await makeCatalog().get();
    expect(cat.resolveMetric("marketCap").label).toBe("marketCapitalizationMln");
    expect(cat.resolveMetric("marketCapitalizationMln").alias).toBe("marketCap");
    expect(cat.resolveMetric("PE Ratio (TTM)").label).toBe("priceEarningsTtm");
  });

  it("flags premium and list-kind metrics", async () => {
    const cat = await makeCatalog().get();
    expect(cat.resolveMetric("forwardPeRatio").premium).toBe(true);
    const industry = cat.resolveMetric("industry");
    expect(industry.kind).toBe("list");
    expect(industry.allowedValues?.length).toBeGreaterThan(0);
    expect(cat.resolveMetric("marketCap").kind).toBe("numeric");
  });

  it("throws with suggestions for an unknown metric", async () => {
    const cat = await makeCatalog().get();
    try {
      cat.resolveMetric("marktCap");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(CatalogError);
      expect((err as Error).message).toContain("marketCap");
    }
  });

  it("resolves list values case-insensitively and suggests on miss", async () => {
    const cat = await makeCatalog().get();
    const sector = cat.resolveMetric("sector");
    expect(cat.resolveListValue(sector, "technology")).toBe("Technology");
    expect(() => cat.resolveListValue(sector, "Tecnology")).toThrow(CatalogError);
  });

  it("caches within the TTL and refetches after it expires", async () => {
    let calls = 0;
    const cat = new FilterCatalog({
      ttlMs: 0,
      fetchFn: async () => {
        calls += 1;
        return filtersFixture();
      },
    });
    await cat.get();
    await cat.get();
    expect(calls).toBe(2); // ttl 0 -> always refetch

    let calls2 = 0;
    const cached = new FilterCatalog({
      fetchFn: async () => {
        calls2 += 1;
        return filtersFixture();
      },
    });
    await cached.get();
    await cached.get();
    expect(calls2).toBe(1); // long ttl -> fetch once
  });
});
