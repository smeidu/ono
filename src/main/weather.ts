import type { AnswerPart } from "../shared/citations";

type Place = {
  id: number;
  name: string;
  country: string;
  country_code: string;
  admin1?: string;
  latitude: number;
  longitude: number;
  timezone: string;
};
export type DailyForecast = {
  place: Place;
  date: string;
  retrievedAt: string;
  highCelsius: number | null;
  lowCelsius: number | null;
  precipitationProbability: number | null;
  precipitationMillimetres: number | null;
  sourceUrl: string;
};
const sameName = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .trim()
    .toLowerCase();
const placeName = (p: Place) =>
  [p.name, p.admin1, p.country].filter(Boolean).join(", ");

/** Fixed public endpoints only. No provider key, browser cookies or workspace data. */
async function readJSON(url: URL, signal: AbortSignal): Promise<any> {
  const deadline = AbortSignal.timeout(10000);
  const abort = AbortSignal.any([signal, deadline]);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(url, {
      signal: abort,
      redirect: "error",
      credentials: "omit",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Weather lookup is unavailable. Try again shortly.");
    }
    reader = response.body?.getReader();
    if (!reader) throw new Error("Weather lookup returned no data.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      abort.throwIfAborted();
      if (done) break;
      size += value.length;
      if (size > 256000)
        throw new Error("Weather response exceeded its limit.");
      chunks.push(value);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data) || data.error)
      throw new Error("Weather lookup returned invalid data.");
    return data;
  } catch {
    if (signal.aborted) throw new Error("Cancelled");
    throw new Error(
      deadline.aborted
        ? "Weather lookup timed out. Try again shortly."
        : "Weather lookup is unavailable or returned invalid data. No forecast was confirmed.",
    );
  } finally {
    await reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
}
export function forecastDate(
  value: string,
  timezone: string,
  now = new Date(),
) {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const midnight = Date.parse(today + "T00:00:00Z");
  const date =
    value === "today"
      ? today
      : value === "tomorrow"
        ? new Date(midnight + 86400000).toISOString().slice(0, 10)
        : value;
  const parsed = Date.parse(date + "T00:00:00Z");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(parsed) ||
    new Date(parsed).toISOString().slice(0, 10) !== date
  )
    throw new Error("Choose today, tomorrow, or a date in YYYY-MM-DD format.");
  const days = (parsed - midnight) / 86400000;
  if (days < 0 || days > 15)
    throw new Error(
      "This weather lookup covers today and the next 15 days. Choose a date in that range.",
    );
  return date;
}
export function normalizeForecast(
  data: any,
  place: Place,
  date: string,
  sourceUrl: string,
  retrievedAt: string,
): DailyForecast {
  if (
    data?.timezone !== place.timezone ||
    !Number.isFinite(data.latitude) ||
    !Number.isFinite(data.longitude) ||
    Math.abs(data.latitude - place.latitude) > 1 ||
    Math.abs(data.longitude - place.longitude) > 1 ||
    !Array.isArray(data.daily?.time) ||
    data.daily.time.length !== 1 ||
    data.daily.time[0] !== date
  )
    throw new Error(
      "The forecast response did not match the requested place and date. No forecast was confirmed.",
    );
  const value = (name: string, unit: string, min: number, max: number) => {
    const values = data.daily[name];
    if (values === undefined) return null;
    if (!Array.isArray(values) || values.length !== 1)
      throw new Error("Weather lookup returned an incomplete day.");
    const v = values[0];
    if (v === null) return null;
    if (
      data.daily_units?.[name] !== unit ||
      typeof v !== "number" ||
      !Number.isFinite(v) ||
      v < min ||
      v > max
    )
      throw new Error(
        "Weather lookup returned unexpected values or units. No forecast was confirmed.",
      );
    return v;
  };
  const highCelsius = value("temperature_2m_max", "°C", -100, 70);
  const lowCelsius = value("temperature_2m_min", "°C", -100, 70);
  if (highCelsius !== null && lowCelsius !== null && highCelsius < lowCelsius)
    throw new Error("Weather lookup returned inconsistent temperatures.");
  return {
    place,
    date,
    sourceUrl,
    retrievedAt,
    highCelsius,
    lowCelsius,
    precipitationProbability: value(
      "precipitation_probability_max",
      "%",
      0,
      100,
    ),
    precipitationMillimetres: value("precipitation_sum", "mm", 0, 2000),
  };
}
export async function weatherForecast(
  args: any,
  signal: AbortSignal,
  choose: (prompt: string) => Promise<string>,
  now = new Date(),
): Promise<DailyForecast> {
  if (
    !args ||
    Object.keys(args).some(
      (k) => !["location", "countryCode", "date"].includes(k),
    ) ||
    typeof args.location !== "string" ||
    args.location.trim().length < 2 ||
    args.location.length > 150 ||
    /[\x00-\x1f]/.test(args.location) ||
    typeof args.date !== "string" ||
    args.date.length > 10 ||
    !(
      args.countryCode === null ||
      (typeof args.countryCode === "string" &&
        /^[A-Z]{2}$/.test(args.countryCode))
    )
  )
    throw new Error(
      "Provide a location, an explicit country code or null, and today, tomorrow or a forecast date.",
    );
  const search = new URL("https://geocoding-api.open-meteo.com/v1/search");
  search.search = new URLSearchParams({
    name: args.location.trim(),
    count: "10",
    language: "en",
    format: "json",
    ...(args.countryCode ? { countryCode: args.countryCode } : {}),
  }).toString();
  const data = await readJSON(search, signal);
  const valid = (p: any): p is Place => {
    if (
      !p ||
      !Number.isSafeInteger(p.id) ||
      p.id <= 0 ||
      typeof p.name !== "string" ||
      p.name.length > 150 ||
      typeof p.country !== "string" ||
      p.country.length > 150 ||
      typeof p.country_code !== "string" ||
      !/^[A-Z]{2}$/.test(p.country_code) ||
      !Number.isFinite(p.latitude) ||
      Math.abs(p.latitude) > 90 ||
      !Number.isFinite(p.longitude) ||
      Math.abs(p.longitude) > 180 ||
      typeof p.timezone !== "string" ||
      p.timezone.length > 100 ||
      (p.admin1 !== undefined &&
        (typeof p.admin1 !== "string" || p.admin1.length > 150))
    )
      return false;
    try {
      new Intl.DateTimeFormat("en", { timeZone: p.timezone });
      return true;
    } catch {
      return false;
    }
  };
  const places: Place[] = (Array.isArray(data.results) ? data.results : [])
    .filter(valid)
    .filter(
      (p: Place) => !args.countryCode || p.country_code === args.countryCode,
    );
  const exact = places.filter(
    (p) => sameName(p.name) === sameName(args.location.split(",")[0]),
  );
  const candidates = (exact.length ? exact : places).slice(0, 5);
  if (!candidates.length)
    throw new Error(
      "No matching place was found in that country. Include the city and country in a new request.",
    );
  let place = candidates[0];
  if (candidates.length > 1 || !exact.length) {
    const answer = (
      await choose(
        `Which place should I use? Reply with its number: ${candidates.map((p, i) => `${i + 1}. ${placeName(p)}`).join("; ")}`,
      )
    ).trim();
    if (!/^[1-5]$/.test(answer) || !candidates[Number(answer) - 1])
      throw new Error(
        "No place was selected. Start a new request with the city and country.",
      );
    place = candidates[Number(answer) - 1];
  }
  signal.throwIfAborted();
  const date = forecastDate(args.date, place.timezone, now);
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.search = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    timezone: place.timezone,
    start_date: date,
    end_date: date,
    temperature_unit: "celsius",
    precipitation_unit: "mm",
    daily:
      "temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum",
  }).toString();
  const forecast = await readJSON(url, signal);
  signal.throwIfAborted();
  return normalizeForecast(
    forecast,
    place,
    date,
    url.href,
    new Date().toISOString(),
  );
}
const markdownText = (text: string) =>
  text.replace(/[\\`*_{}[\]()<>#+.!|~-]/g, "\\$&");
/** A forecast is rendered from validated fields, without an inferred rain verdict. */
export function forecastAnswer(f: DailyForecast): AnswerPart[] {
  const date = new Intl.DateTimeFormat("en", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(f.date + "T12:00:00Z"));
  const number = (v: number | null, unit: string) =>
    v === null ? "Not provided" : `${v}${unit}`;
  const text = `**${markdownText(placeName(f.place))} — ${date}**\n\n- **High:** ${number(f.highCelsius, "°C")} · **Low:** ${number(f.lowCelsius, "°C")}\n- **Precipitation chance:** ${number(f.precipitationProbability, "%")} (daily maximum)\n- **Expected precipitation:** ${number(f.precipitationMillimetres, " mm")} (rain, showers and snow combined)\n\nForecast: Open-Meteo · Location: GeoNames · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Retrieved ${f.retrievedAt.slice(0, 16).replace("T", " ")} UTC. Dates use ${f.place.timezone}.`;
  return [
    {
      text,
      citations: [
        {
          url: f.sourceUrl,
          title: `Open-Meteo · ${placeName(f.place)} · ${f.date}`,
          start: text.length,
          end: text.length,
        },
        {
          url: `https://www.geonames.org/${f.place.id}/`,
          title: `GeoNames · ${placeName(f.place)}`,
          start: text.length,
          end: text.length,
        },
      ],
    },
  ];
}
