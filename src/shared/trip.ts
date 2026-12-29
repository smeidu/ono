import { t as uiText } from "./i18n";
import type { BrowserWindowState } from "./contracts";

export interface TripValues {
  departure: string;
  returnDate: string;
  adults: number;
  children: number;
  budget: number;
  budgetBasis: "total" | "per-person";
  currency: string;
  destinations: string;
  constraints: string;
  price: number;
  travelTime: number;
  family: number;
  flexibility: number;
}
export interface TripOption {
  id: string;
  title: string;
  description: string;
  price: string;
  evidence: "sample" | "estimate" | "observed" | "unknown";
  availability: string;
  sources: { url: string; title: string; observedAt: string }[];
}
export type TripPanel =
  | { version: 1; type: "preferences"; revision: number; values: TripValues }
  | {
      version: 1;
      type: "comparison";
      revision: number;
      preferencesId: string;
      inputRevision: number;
      conditions: TripValues;
      options: TripOption[];
      selectedId: string | null;
    }
  | {
      version: 1;
      type: "summary";
      revision: number;
      comparisonId: string;
      inputRevision: number;
      text: string;
      unknowns: string;
      conditions: TripValues;
      options: TripOption[];
    };

export const emptyTripValues = (): TripValues => ({
  departure: "",
  returnDate: "",
  adults: 1,
  children: 0,
  budget: 0,
  budgetBasis: "total",
  currency: "EUR",
  destinations: "",
  constraints: "",
  price: 50,
  travelTime: 50,
  family: 50,
  flexibility: 50,
});
const object = (x: any) => !!x && typeof x === "object" && !Array.isArray(x);
const text = (x: any, max: number): x is string =>
  typeof x === "string" && x.length <= max;
const integer = (
  x: any,
  min = 0,
  max = Number.MAX_SAFE_INTEGER - 1,
): x is number => Number.isSafeInteger(x) && x >= min && x <= max;
const id = (x: any) => text(x, 80) && /^[-\w]+$/.test(x);
const date = (x: any) =>
  x === "" ||
  (text(x, 10) &&
    /^\d{4}-\d{2}-\d{2}$/.test(x) &&
    !Number.isNaN(Date.parse(x)) &&
    new Date(x).toISOString().slice(0, 10) === x);
export function tripValues(x: any): TripValues {
  if (
    !object(x) ||
    !date(x.departure) ||
    !date(x.returnDate) ||
    !integer(x.adults, 1, 20) ||
    !integer(x.children, 0, 20) ||
    typeof x.budget !== "number" ||
    !Number.isFinite(x.budget) ||
    x.budget < 0 ||
    x.budget > 1e7 ||
    !["total", "per-person"].includes(x.budgetBasis) ||
    !text(x.currency, 3) ||
    !/^[A-Z]{3}$/.test(x.currency) ||
    !text(x.destinations, 1000) ||
    !text(x.constraints, 3000) ||
    ![x.price, x.travelTime, x.family, x.flexibility].every((n) =>
      integer(n, 0, 100),
    )
  )
    throw Error(uiText("Invalid trip preferences."));
  return {
    departure: x.departure,
    returnDate: x.returnDate,
    adults: x.adults,
    children: x.children,
    budget: x.budget,
    budgetBasis: x.budgetBasis,
    currency: x.currency,
    destinations: x.destinations,
    constraints: x.constraints,
    price: x.price,
    travelTime: x.travelTime,
    family: x.family,
    flexibility: x.flexibility,
  };
}
export function tripInputErrors(v: TripValues) {
  return [
    !v.departure && uiText("Choose a departure date."),
    !v.returnDate && uiText("Choose a return date."),
    v.departure &&
      v.returnDate &&
      v.returnDate < v.departure &&
      uiText("Return must be on or after departure."),
    !v.budget && uiText("Enter a budget greater than zero."),
    !v.destinations.trim() &&
      uiText("Enter destinations or the places you want to explore."),
  ].filter(Boolean) as string[];
}
export function tripOptions(x: any): TripOption[] {
  if (!Array.isArray(x) || x.length < 1 || x.length > 8)
    throw Error(uiText("Provide one to eight trip options."));
  const ids = new Set<string>();
  return x.map((o) => {
    if (
      !object(o) ||
      !id(o.id) ||
      ids.has(o.id) ||
      !text(o.title, 180) ||
      !o.title.trim() ||
      !text(o.description, 1500) ||
      !text(o.price, 150) ||
      !["sample", "estimate", "observed", "unknown"].includes(o.evidence) ||
      !text(o.availability, 300) ||
      !Array.isArray(o.sources) ||
      o.sources.length > 5
    )
      throw Error(uiText("Invalid trip option."));
    ids.add(o.id);
    const sources = o.sources.map((s: any) => {
      if (
        !object(s) ||
        !text(s.url, 8192) ||
        !text(s.title, 200) ||
        !text(s.observedAt, 40) ||
        Number.isNaN(Date.parse(s.observedAt))
      )
        throw Error(
          uiText("Each source needs its address, title and observation time."),
        );
      const u = new URL(s.url);
      if (!["https:", "http:"].includes(u.protocol) || u.username || u.password)
        throw Error(
          uiText("Sources must be HTTP(S) addresses without credentials."),
        );
      return { url: u.href, title: s.title, observedAt: s.observedAt };
    });
    if (o.evidence === "observed" && !sources.length)
      throw Error(uiText("An observed price needs a source."));
    return {
      id: o.id,
      title: o.title,
      description: o.description,
      price: o.price,
      evidence: o.evidence,
      availability: o.availability,
      sources,
    };
  });
}
export function tripPanel(x: any): TripPanel {
  if (!x || JSON.stringify(x).length > 18000)
    throw Error(uiText("Keep trip panels below 18,000 characters."));
  if (!object(x) || x.version !== 1 || !integer(x.revision))
    throw Error(uiText("Invalid trip panel version or revision."));
  if (x.type === "preferences")
    return {
      version: 1,
      type: x.type,
      revision: x.revision,
      values: tripValues(x.values),
    };
  if (!integer(x.inputRevision)) throw Error(uiText("Invalid input revision."));
  if (x.type === "comparison" && id(x.preferencesId)) {
    const options = tripOptions(x.options);
    return {
      version: 1,
      type: x.type,
      revision: x.revision,
      preferencesId: x.preferencesId,
      inputRevision: x.inputRevision,
      conditions: tripValues(x.conditions),
      options,
      selectedId: options.some((o) => o.id === x.selectedId)
        ? x.selectedId
        : null,
    };
  }
  if (
    x.type === "summary" &&
    id(x.comparisonId) &&
    text(x.text, 6000) &&
    text(x.unknowns, 2000)
  )
    return {
      version: 1,
      type: x.type,
      revision: x.revision,
      comparisonId: x.comparisonId,
      inputRevision: x.inputRevision,
      text: x.text,
      unknowns: x.unknowns,
      conditions: tripValues(x.conditions),
      options: tripOptions(x.options),
    };
  throw Error(uiText("Unknown trip panel."));
}
export function tripStale(
  panel: TripPanel,
  windows: BrowserWindowState[],
): boolean {
  if (panel.type === "preferences") return false;
  const input = windows.find(
    (w) =>
      w.id ===
      (panel.type === "comparison" ? panel.preferencesId : panel.comparisonId),
  )?.trip;
  return (
    !input ||
    input.revision !== panel.inputRevision ||
    (panel.type === "summary" && input.type !== "comparison") ||
    (panel.type === "comparison" && input.type !== "preferences") ||
    tripStale(input, windows)
  );
}
