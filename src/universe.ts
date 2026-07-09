// Local index of the full stock/ETF universe, used for ticker/name search and to
// resolve a ticker to an assetId (the query API has no ticker match or search
// endpoint). Loads lazily: memory -> disk cache -> paginated network fetch.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { runQuery } from "./api.js";
import type { AssetType, Market, QueryBody, QueryResponse } from "./types.js";

export interface UniverseEntry {
  assetId: string;
  ticker: string;
  name: string;
  sector: string;
  industry: string;
  exchange: string;
  slug: string;
}

const PAGE_SIZE = 500;
const CONCURRENCY = 4;
const DISK_TTL_MS = 24 * 60 * 60 * 1000;

// ETFs have no market cap; sort each universe by a field that exists for it so the
// paginated fetch is deterministic and complete.
const SORT_KEY: Record<AssetType, string> = {
  security: "marketCapitalizationMln",
  etf: "totalAssets",
};

function warn(msg: string): void {
  // eslint-disable-next-line no-console
  console.error(`[tickertape-mcp] ${msg}`);
}

function defaultCacheDir(): string {
  const base =
    process.env.TICKERTAPE_MCP_CACHE_DIR ??
    process.env.XDG_CACHE_HOME ??
    join(homedir(), ".cache");
  return join(base, "tickertape-mcp");
}

export class UniverseCache {
  private entries?: UniverseEntry[];
  private byTicker?: Map<string, UniverseEntry>;
  private inflight?: Promise<UniverseEntry[]>;
  private readonly market: Market;
  private readonly assetType: AssetType;
  private readonly cacheDir: string | null;
  private readonly queryFn: (market: Market, assetType: AssetType, body: QueryBody) => Promise<QueryResponse>;

  constructor(
    assetType: AssetType,
    opts: {
      market?: Market;
      /** Directory for the on-disk cache, or null to disable disk caching. */
      cacheDir?: string | null;
      queryFn?: (market: Market, assetType: AssetType, body: QueryBody) => Promise<QueryResponse>;
    } = {},
  ) {
    this.assetType = assetType;
    this.market = opts.market ?? "US";
    this.cacheDir = opts.cacheDir === undefined ? defaultCacheDir() : opts.cacheDir;
    this.queryFn = opts.queryFn ?? runQuery;
  }

  private get cacheFile(): string | null {
    return this.cacheDir ? join(this.cacheDir, `universe-${this.market}-${this.assetType}.json`) : null;
  }

  async ensureLoaded(): Promise<void> {
    if (this.entries) return;
    if (this.inflight) {
      await this.inflight;
      return;
    }
    this.inflight = this.load().finally(() => {
      this.inflight = undefined;
    });
    this.entries = await this.inflight;
    this.byTicker = new Map(this.entries.map((e) => [e.ticker.toUpperCase(), e]));
  }

  private async load(): Promise<UniverseEntry[]> {
    const fromDisk = await this.readDisk();
    if (fromDisk) return fromDisk;
    const fetched = await this.fetchAll();
    await this.writeDisk(fetched);
    return fetched;
  }

  private async readDisk(): Promise<UniverseEntry[] | null> {
    const file = this.cacheFile;
    if (!file) return null;
    try {
      const raw = await readFile(file, "utf8");
      const parsed = JSON.parse(raw) as { fetchedAt: number; entries: UniverseEntry[] };
      if (Date.now() - parsed.fetchedAt > DISK_TTL_MS) return null;
      if (!Array.isArray(parsed.entries) || parsed.entries.length === 0) return null;
      return parsed.entries;
    } catch {
      return null;
    }
  }

  private async writeDisk(entries: UniverseEntry[]): Promise<void> {
    const file = this.cacheFile;
    if (!file) return;
    try {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify({ fetchedAt: Date.now(), entries }), "utf8");
    } catch (err) {
      warn(`could not write universe cache: ${(err as Error).message}`);
    }
  }

  private async fetchAll(): Promise<UniverseEntry[]> {
    const first = await this.fetchPage(0);
    const total = first.total;
    const entries = [...first.entries];
    const pages: number[] = [];
    for (let offset = PAGE_SIZE; offset < total; offset += PAGE_SIZE) pages.push(offset);

    for (let i = 0; i < pages.length; i += CONCURRENCY) {
      const batch = pages.slice(i, i + CONCURRENCY);
      const results = await Promise.all(batch.map((offset) => this.fetchPage(offset)));
      for (const r of results) entries.push(...r.entries);
    }
    return entries;
  }

  private async fetchPage(offset: number): Promise<{ entries: UniverseEntry[]; total: number }> {
    const body: QueryBody = {
      match: {},
      sortBy: SORT_KEY[this.assetType],
      sortOrder: -1,
      project: [],
      offset,
      count: PAGE_SIZE,
      assetIds: [],
    };
    const res = await this.queryFn(this.market, this.assetType, body);
    const entries = res.data.result.map((r) => ({
      assetId: r.assetId,
      ticker: r.ticker,
      name: r.name,
      sector: r.sector,
      industry: r.industry,
      exchange: r.exchange,
      slug: r.slug,
    }));
    return { entries, total: res.data.count };
  }

  resolveTicker(ticker: string): UniverseEntry | undefined {
    return this.byTicker?.get(ticker.trim().toUpperCase());
  }

  search(query: string, limit: number): UniverseEntry[] {
    const entries = this.entries ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const scored: Array<{ entry: UniverseEntry; score: number; idx: number }> = [];
    entries.forEach((entry, idx) => {
      const score = scoreEntry(entry, q);
      if (score > 0) scored.push({ entry, score, idx });
    });
    // Higher score first; ties broken by universe order (market cap / AUM desc).
    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    return scored.slice(0, limit).map((s) => s.entry);
  }
}

function scoreEntry(entry: UniverseEntry, q: string): number {
  const ticker = entry.ticker.toLowerCase();
  const name = entry.name.toLowerCase();
  if (ticker === q) return 100;
  if (ticker.startsWith(q)) return 80;
  if (name.startsWith(q)) return 60;
  if (new RegExp(`\\b${escapeRegExp(q)}`).test(name)) return 40;
  if (name.includes(q) || ticker.includes(q)) return 20;
  return 0;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
