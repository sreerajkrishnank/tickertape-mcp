import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import type { FiltersResponse, QueryResponse } from "../src/types.js";

const here = dirname(fileURLToPath(import.meta.url));

export function loadFixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(here, "fixtures", name), "utf8")) as T;
}

export const filtersFixture = (): FiltersResponse => loadFixture<FiltersResponse>("filters-security.json");
export const queryFixture = (): QueryResponse => loadFixture<QueryResponse>("query-result.json");
