import { describe, expect, it, vi } from "vitest";

import type { QueryBody, QueryResponse, QueryRow } from "../src/types.js";
import { UniverseCache } from "../src/universe.js";

const KNOWN: Array<Partial<QueryRow>> = [
  { ticker: "NVDA", name: "NVIDIA Corporation", industry: "Semiconductors" },
  { ticker: "NVAX", name: "Novavax Inc", industry: "Biotechnology" },
  { ticker: "SMCI", name: "Super Micro Computer Inc", industry: "Computer Hardware" },
];

function makeUniverse(total: number): QueryRow[] {
  const rows: QueryRow[] = [];
  for (let i = 0; i < total; i++) {
    const known = KNOWN[i];
    rows.push({
      assetId: `id-${i}`,
      ticker: known?.ticker ?? `T${String(i).padStart(4, "0")}`,
      name: known?.name ?? `Company ${i}`,
      type: "stock",
      slug: `/us-stocks/company-${i}`,
      sector: "Technology",
      industry: known?.industry ?? "Software",
      exchange: "NASDAQ",
      metrics: {},
    });
  }
  return rows;
}

function makeQueryFn(rows: QueryRow[]) {
  return vi.fn(async (_m: unknown, _a: unknown, body: QueryBody): Promise<QueryResponse> => {
    const slice = rows.slice(body.offset, body.offset + body.count);
    return { success: true, data: { result: slice, count: rows.length } };
  });
}

describe("UniverseCache", () => {
  it("paginates the full universe across pages", async () => {
    const rows = makeUniverse(1200);
    const queryFn = makeQueryFn(rows);
    const uni = new UniverseCache("security", { cacheDir: null, queryFn });
    await uni.ensureLoaded();
    // 1200 rows -> offsets 0, 500, 1000 -> 3 calls.
    expect(queryFn).toHaveBeenCalledTimes(3);
    expect(uni.resolveTicker("T1199")).toBeDefined();
    expect(uni.resolveTicker("t0500")?.ticker).toBe("T0500"); // case-insensitive
  });

  it("loads only once for concurrent callers", async () => {
    const queryFn = makeQueryFn(makeUniverse(200));
    const uni = new UniverseCache("security", { cacheDir: null, queryFn });
    await Promise.all([uni.ensureLoaded(), uni.ensureLoaded()]);
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("ranks exact ticker above prefix and name matches", async () => {
    const uni = new UniverseCache("security", { cacheDir: null, queryFn: makeQueryFn(makeUniverse(500)) });
    await uni.ensureLoaded();
    expect(uni.search("nvda", 5)[0]?.ticker).toBe("NVDA");
    // "nv" prefixes both NVDA (idx 0) and NVAX (idx 1); order preserved by universe rank.
    const nv = uni.search("nv", 5).map((e) => e.ticker);
    expect(nv.slice(0, 2)).toEqual(["NVDA", "NVAX"]);
    // name match
    expect(uni.search("nvidia", 5)[0]?.ticker).toBe("NVDA");
    expect(uni.search("micro", 5).map((e) => e.ticker)).toContain("SMCI");
  });

  it("returns nothing for an empty query", async () => {
    const uni = new UniverseCache("security", { cacheDir: null, queryFn: makeQueryFn(makeUniverse(50)) });
    await uni.ensureLoaded();
    expect(uni.search("   ", 5)).toEqual([]);
  });
});
