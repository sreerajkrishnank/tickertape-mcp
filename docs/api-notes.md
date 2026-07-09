# Tickertape screener API — reverse-engineered notes

This documents the undocumented `ecosystem.api.tickertape.in` screener endpoints that
this server wraps. It is **not** an official spec — it was derived by observing the
public Tickertape web app and probing the API. Behaviour may change without notice.

Base URL: `https://ecosystem.api.tickertape.in`

## Auth & headers

No authentication or CSRF token is required for the endpoints below. These headers are
sent to look like the web app; the important ones are `accept-version` and
`x-device-type`:

```
Accept: application/json, text/plain, */*
accept-version: 8.0.0
x-device-type: web
User-Agent: <a browser UA string>
```

## Markets & asset types

- **Market**: only `US` works. `IN` returns HTTP 400.
- **Asset type**: `security` (stocks) and `etf`.
- Stocks and ETFs share the **same metric vocabulary**. The `security` filters catalog
  is the source of truth for both; the `etf` `/filters` endpoint returns nothing useful
  (`{"data":{"none":[]}}`), so this server always loads the `security` catalog.

## 1. Filters catalog

```
GET /screener/US/security/filters
```

Returns `{ success, data: { filters: { <category>: RawFilter[] }, order: { <category>: rank } } }`.
73 filters across 12 categories (Price & Volume, Valuation, Profitability, Growth,
Financial Ratios, Income Statement, Balance Sheet & Cash Flow, Dividend, Analyst Ratings,
Ownership, Technical Indicators, Classification).

Each `RawFilter` has:

- `label` — the key used in queries. Usually a plain field (`marketCapitalizationMln`,
  `priceEarningsTtm`) but sometimes an **RPN expression** encoding a derived metric, e.g.
  `"1YReturn,100,*"` or `"week52High,prevClosePrice,-,week52High,/,100,*"`. Pass these
  verbatim.
- `display`, `short`, `def` — human-facing text. This server derives its friendly
  aliases from `display`.
- `category`, `unit` (`$`, `%`, `$Mn`, `$B`, `x`, ...), `premium` (boolean).
- `ui[]` — controls. A `slider` entry carries `min`/`max` bounds; a `list` entry
  (only on `sector` and `industry`) carries the enumerated allowed values.

`sector` has 15 values; `industry` ("Sub-Sector") has ~294 values that mix GICS
industries with Morningstar-style fund categories (e.g. "Large Blend", "Digital Assets").

## 2. Query

```
POST /screener/US/{security|etf}/query
Content-Type: application/json
```

Body:

```json
{
  "match": { },
  "sortBy": "marketCapitalizationMln",
  "sortOrder": -1,
  "project": ["priceEarningsTtm", "1YReturn,100,*"],
  "offset": 0,
  "count": 20,
  "assetIds": []
}
```

- **`match`** — the filter object:
  - Numeric: `{ "<label>": { "g": <min>, "l": <max> } }` (`g` = greater-than-or-equal,
    `l` = less-than-or-equal; either may be omitted).
  - Classification (`sector`, `industry`): a **plain array**, e.g.
    `{ "sector": ["Technology"] }`.
- **`sortBy`** — a metric label. `sortOrder` is `-1` (desc) or `1` (asc).
- **`project`** — metric labels to return under `metrics`. `[]` still returns identity
  fields. Values may be `null`.
- **`assetIds`** — when non-empty, restricts results to exactly those assets. Used by
  `get_stock_details` to fetch one asset by id.
- **`count`** — page size; 500 works. `offset` paginates.

Response: `{ success, data: { result: QueryRow[], count: <total match count> } }`. Each
`QueryRow`: `assetId, ticker, name, type, slug, sector, industry, exchange, metrics{}`.

### ⚠️ Gotchas this server guards against

1. **Silent filter failure.** An unknown `match` key, or the `{ "in": [...] }` syntax on
   a classification, is **silently ignored** — the API returns *unfiltered* results with
   HTTP 200. There is no error. This server validates every metric name and list value
   against the catalog before building a request, and only ever emits plain arrays for
   classifications.
2. **Premium metrics.** ~13 filters are `premium: true`. They can be **projected**
   (returned as columns) without auth, but using one in `match` or `sortBy` returns
   **HTTP 403** (`"Access to <label> filter(s) is restricted"`). This server rejects
   premium metrics in filters/sort client-side and allows them only as columns.
3. **No ticker match / no search endpoint.** `{ "ticker": [...] }` in `match` returns 0
   results, and there is no search/typeahead endpoint. Ticker → assetId resolution is
   done client-side from a cached full-universe fetch (paginate with `project: []`).

## Universe sizes (approx.)

- US stocks (`security`): ~12,875
- US ETFs (`etf`): ~5,205
