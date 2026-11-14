import {
  defaults,
  filterKey,
  type Filters,
  type Kind,
} from "./job-board-model";
import { normalizeDateWindow } from "./date-window";

export const sharedFilterKey = "radar-filters-shared-v9";
type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

function read(storage: Storage, key: string): Partial<Filters> | undefined {
  try {
    const value = JSON.parse(storage.getItem(key) || "null");
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

function shared(prior: Partial<Filters>) {
  return {
    added_date: normalizeDateWindow(prior.added_date),
  };
}

export function readBoardFilters(storage: Storage, kind: Kind): Filters {
  const legacy = read(storage, filterKey) || {};
  const oldKind = read(storage, `${filterKey}:${kind}`);
  const otherKind = read(
    storage,
    `${filterKey}:${kind === "newgrad" ? "internship" : "newgrad"}`,
  );
  let common = read(storage, sharedFilterKey);
  if (!common) {
    // Prefer the current kind's date and leave the legacy records intact.
    // Status is fixed by the view, never a preference.
    common = shared({ ...legacy, ...otherKind, ...oldKind });
  }
  // Also strip retired status/search fields from any earlier v9 snapshot.
  storage.setItem(sharedFilterKey, JSON.stringify(shared(common)));
  return {
    ...defaults,
    ...shared(common),
    text: "",
    page: 1,
  };
}

export function saveBoardFilters(storage: Storage, filters: Filters) {
  storage.setItem(sharedFilterKey, JSON.stringify(shared(filters)));
}
