import { test } from "node:test";
import assert from "node:assert/strict";
import {
  forecastDate,
  normalizeForecast,
  weatherForecast,
  forecastAnswer,
} from "../src/main/weather";

const place = {
  id: 2772400,
  name: "Linz",
  country: "Austria",
  country_code: "AT",
  admin1: "Upper Austria",
  latitude: 48.3064,
  longitude: 14.2861,
  timezone: "Europe/Vienna",
};
const now = new Date("2026-09-06T10:00:00Z");
const payload = (date = "2026-09-07") => ({
  latitude: 48.3,
  longitude: 14.28,
  timezone: place.timezone,
  daily_units: {
    temperature_2m_max: "°C",
    temperature_2m_min: "°C",
    precipitation_probability_max: "%",
    precipitation_sum: "mm",
  },
  daily: {
    time: [date],
    temperature_2m_max: [24.3],
    temperature_2m_min: [12.1],
    precipitation_probability_max: [null] as (number | null)[],
    precipitation_sum: [null] as (number | null)[],
  },
});
const normalize = (data: any) =>
  normalizeForecast(
    data,
    place,
    "2026-09-07",
    "https://api.open-meteo.com/v1/forecast",
    now.toISOString(),
  );

test("relative forecast dates follow the destination timezone, including midnight and DST", () => {
  assert.equal(forecastDate("tomorrow", "Europe/Vienna", now), "2026-09-07");
  assert.equal(
    forecastDate("today", "Europe/Vienna", new Date("2026-09-06T22:30:00Z")),
    "2026-09-07",
  );
  assert.equal(
    forecastDate(
      "today",
      "America/Los_Angeles",
      new Date("2026-09-06T22:30:00Z"),
    ),
    "2026-09-06",
  );
  assert.equal(
    forecastDate("tomorrow", "Europe/Vienna", new Date("2026-03-28T23:30:00Z")),
    "2026-03-30",
  );
  for (const date of ["2026-02-30", "2026-9-7", "2026-09-05", "2026-09-22"])
    assert.throws(() => forecastDate(date, place.timezone, now));
});

test("missing precipitation remains missing; explicit zero remains a measured forecast value", () => {
  const missing = normalize(payload());
  assert.equal(missing.precipitationProbability, null);
  const text = forecastAnswer(missing)[0].text;
  assert.match(text, /Precipitation chance:\*\* Not provided/);
  assert.match(text, /Expected precipitation:\*\* Not provided/);
  assert.doesNotMatch(text, /dry|0%|0 mm/i);
  const zero = payload();
  zero.daily.precipitation_probability_max = [0];
  zero.daily.precipitation_sum = [0];
  const answer = forecastAnswer(normalize(zero))[0];
  assert.match(answer.text, /0%/);
  assert.match(answer.text, /0 mm/);
  assert.equal(answer.citations.length, 2);
  assert.match(answer.citations[1].url, /geonames.org\/2772400/);
});

test("forecast identity, date, units and impossible values are rejected before rendering", () => {
  for (const change of [
    (p: any) => (p.daily.time = ["2026-09-08"]),
    (p: any) => (p.timezone = "Europe/Berlin"),
    (p: any) => (p.latitude = 52.5),
    (p: any) => (p.daily_units.temperature_2m_max = "°F"),
    (p: any) => (p.daily.precipitation_probability_max = [101]),
    (p: any) => (p.daily.precipitation_sum = [-1]),
    (p: any) => (p.daily.temperature_2m_max = ["24.3"]),
    (p: any) => (p.daily.temperature_2m_min = [25]),
    (p: any) => p.daily.time.push("2026-09-08"),
  ]) {
    const data = payload();
    change(data);
    assert.throws(() => normalize(data));
  }
});

test("weather requests filter the stated country and send only bounded public lookup parameters", async (t) => {
  const requests: { url: URL; init?: RequestInit }[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string | URL, init?: RequestInit) => {
      requests.push({ url: new URL(url), init });
      return Response.json(
        requests.length === 1
          ? {
              results: [
                place,
                { ...place, id: 2, country: "Germany", country_code: "DE" },
              ],
            }
          : payload(),
      );
    },
  );
  const result = await weatherForecast(
    { location: "Linz", countryCode: "AT", date: "tomorrow" },
    new AbortController().signal,
    async () => {
      throw new Error("Country filtered lookup should not ask");
    },
    now,
  );
  assert.equal(result.place.country, "Austria");
  assert.equal(result.date, "2026-09-07");
  assert.equal(requests[0].url.hostname, "geocoding-api.open-meteo.com");
  assert.equal(requests[0].url.searchParams.get("countryCode"), "AT");
  assert.equal(requests[1].url.hostname, "api.open-meteo.com");
  assert.equal(requests[1].url.searchParams.get("start_date"), result.date);
  assert.equal(requests[1].url.searchParams.get("end_date"), result.date);
  assert.equal(requests[1].url.searchParams.get("timezone"), place.timezone);
  for (const request of requests) {
    assert.deepEqual(request.init?.headers, { Accept: "application/json" });
    assert.equal(request.init?.credentials, "omit");
    assert.equal(request.init?.redirect, "error");
    assert.ok(request.init?.signal);
  }
});

test("same-named places require an explicit choice and cannot silently change the requested country", async (t) => {
  let calls = 0,
    prompt = "";
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({ results: [{ ...place, id: 2 }, place] });
  });
  await assert.rejects(
    () =>
      weatherForecast(
        { location: "Linz", countryCode: null, date: "tomorrow" },
        new AbortController().signal,
        async (p) => {
          prompt = p;
          return "3";
        },
        now,
      ),
    /No place was selected/,
  );
  assert.match(prompt, /1\. Linz, Upper Austria, Austria; 2\./);
  assert.equal(calls, 1);
  await assert.rejects(
    () =>
      weatherForecast(
        { location: "Linz", countryCode: "DE", date: "tomorrow" },
        new AbortController().signal,
        async () => "1",
        now,
      ),
    /No matching place/,
  );
  assert.equal(calls, 2);
});

test("cancelling a weather request reaches transport and never confirms a forecast", async (t) => {
  const controller = new AbortController();
  let signal: AbortSignal | undefined;
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: unknown, init: RequestInit) => {
      signal = init.signal as AbortSignal;
      return new Promise((_resolve, reject) =>
        signal!.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        }),
      );
    },
  );
  const pending = weatherForecast(
    { location: "Linz", countryCode: "AT", date: "tomorrow" },
    controller.signal,
    async () => "1",
    now,
  );
  controller.abort();
  await assert.rejects(pending, /Cancelled/);
  assert.equal(signal?.aborted, true);
});

test("invalid arguments, unavailable or oversized weather responses never produce guessed values", async (t) => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return new Response("private provider body", { status: 503 });
  });
  await assert.rejects(
    () =>
      weatherForecast(
        {
          location: "Linz",
          countryCode: "AT",
          date: "tomorrow",
          url: "http://localhost",
        },
        new AbortController().signal,
        async () => "1",
        now,
      ),
    /Provide a location/,
  );
  assert.equal(requests, 0);
  await assert.rejects(
    () =>
      weatherForecast(
        { location: "Linz", countryCode: "AT", date: "tomorrow" },
        new AbortController().signal,
        async () => "1",
        now,
      ),
    (e) =>
      /No forecast was confirmed/.test(String(e)) &&
      !String(e).includes("private"),
  );
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("x".repeat(256001)),
  );
  await assert.rejects(
    () =>
      weatherForecast(
        { location: "Linz", countryCode: "AT", date: "tomorrow" },
        new AbortController().signal,
        async () => "1",
        now,
      ),
    /No forecast was confirmed/,
  );
});
