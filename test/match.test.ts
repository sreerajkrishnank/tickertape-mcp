import { beforeAll, describe, expect, it } from "vitest";

import { FilterCatalog, type ResolvedCatalog } from "../src/catalog.js";
import { buildQueryBody, type ScreenInput } from "../src/match.js";
import { filtersFixture } from "./helpers.js";

let catalog: ResolvedCatalog;

beforeAll(async () => {
  catalog = await new FilterCatalog({ fetchFn: async () => filtersFixture() }).get();
});

const base = (over: Partial<ScreenInput>): ScreenInput => ({
  filters: [],
  sortBy: "marketCap",
  sortOrder: "desc",
  columns: [],
  limit: 20,
  offset: 0,
  ...over,
});

describe("buildQueryBody", () => {
  it("builds numeric g/l bounds from min/max", () => {
    const { body } = buildQueryBody(
      base({ filters: [{ metric: "peRatioTtm", min: 5, max: 20 }] }),
      catalog,
    );
    expect(body.match.priceEarningsTtm).toEqual({ g: 5, l: 20 });
  });

  it("omits the missing side of a one-sided bound", () => {
    const { body } = buildQueryBody(base({ filters: [{ metric: "peRatioTtm", max: 20 }] }), catalog);
    expect(body.match.priceEarningsTtm).toEqual({ l: 20 });
  });

  it("uses plain arrays for sector filters, never the {in:[]} syntax", () => {
    const { body } = buildQueryBody(base({ sectors: ["technology"] }), catalog);
    expect(body.match.sector).toEqual(["Technology"]);
    expect(JSON.stringify(body.match)).not.toContain('"in"');
  });

  it("maps sort order to -1/1", () => {
    expect(buildQueryBody(base({ sortOrder: "desc" }), catalog).body.sortOrder).toBe(-1);
    expect(buildQueryBody(base({ sortOrder: "asc" }), catalog).body.sortOrder).toBe(1);
  });

  it("projects filtered and sorted metrics even if not in columns", () => {
    const { body } = buildQueryBody(
      base({ filters: [{ metric: "returnOnEquity", min: 10 }], sortBy: "peRatioTtm", columns: [] }),
      catalog,
    );
    expect(body.project).toContain("returnOnEquityTtm,100,*");
    expect(body.project).toContain("priceEarningsTtm");
    expect(body.sortBy).toBe("priceEarningsTtm");
  });

  it("rejects an unknown metric", () => {
    expect(() => buildQueryBody(base({ filters: [{ metric: "nope", min: 1 }] }), catalog)).toThrow();
  });

  it("rejects a premium metric used as a filter", () => {
    expect(() =>
      buildQueryBody(base({ filters: [{ metric: "forwardPeRatio", max: 20 }] }), catalog),
    ).toThrow(/premium/i);
  });

  it("rejects sorting by a premium metric", () => {
    expect(() => buildQueryBody(base({ sortBy: "forwardPeRatio" }), catalog)).toThrow(/premium/i);
  });

  it("rejects a classification used as a numeric filter", () => {
    expect(() =>
      buildQueryBody(base({ filters: [{ metric: "sector", min: 1 }] }), catalog),
    ).toThrow(/sectors/i);
  });

  it("rejects a filter with neither min nor max", () => {
    expect(() => buildQueryBody(base({ filters: [{ metric: "peRatioTtm" }] }), catalog)).toThrow();
  });
});
