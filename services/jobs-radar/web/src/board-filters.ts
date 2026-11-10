import {
  defaults,
  filterKey,
  splitCompanies,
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
    exclude_companies:
      typeof prior.exclude_companies === "string"
        ? prior.exclude_companies
        : "",
  };
}

export function readBoardFilters(storage: Storage, kind: Kind): Filters {
  const legacy =
    [
      filterKey,
      "radar-filters-shared-v7",
      "radar-filters-shared-v5",
      "radar-filters-shared-v4",
      "radar-filters-shared-v3",
    ]
      .map((key) => read(storage, key))
      .find(Boolean) || {};
  const oldKind = read(storage, `${filterKey}:${kind}`);
  const otherKind = read(
    storage,
    `${filterKey}:${kind === "newgrad" ? "internship" : "newgrad"}`,
  );
  let common = read(storage, sharedFilterKey);
  if (!common) {
    // Prefer the current kind's date, retain every exclusion, and leave the
    // legacy records intact. Status is fixed by the view, never a preference.
    const prior = { ...legacy, ...otherKind, ...oldKind };
    const exclusions = [oldKind, otherKind].filter(Boolean);
    common = shared({
      ...prior,
      exclude_companies: splitCompanies(
        (exclusions.length ? exclusions : [legacy])
          .map(
            (value) =>
              value?.exclude_companies ?? legacy.exclude_companies ?? "",
          )
          .join(", "),
      ).join(", "),
    });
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
