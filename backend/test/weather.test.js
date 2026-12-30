import test from "node:test";
import assert from "node:assert/strict";

const { isWeatherQuestion, placeFromQuestion, lookUpWeather, resetWeatherCache } = await import("../src/service/weather.js");

test("recognises weather questions", () => {
    for (const q of ["today weather", "will it rain tomorrow in Delhi?", "temperature in Pune", "mausam kaisa hai", "is it humid in Mumbai"]) {
        assert.equal(isWeatherQuestion(q), true, q);
    }
    for (const q of ["who won the match", "explain photosynthesis", "write a poem"]) {
        assert.equal(isWeatherQuestion(q), false, q);
    }
});

test("finds the place in a weather question", () => {
    const cases = {
        "weather in Pune today": "Pune",
        "will it rain tomorrow in New Delhi?": "New Delhi",
        "what's the temperature at Mumbai": "Mumbai",
        "Pune weather": "Pune",
        "london weather today": "london",
        "give me the forecast for San Francisco this week": "San Francisco",
        "give me link to see live weather in my city": null,
        "today weather": null,
        "what is the weather near me": null,
        "weather today in celsius": null
    };
    for (const [q, place] of Object.entries(cases)) assert.equal(placeFromQuestion(q), place, q);
});

const withFetch = async (handler, run) => {
    const original = globalThis.fetch;
    globalThis.fetch = handler;
    try { return await run(); } finally { globalThis.fetch = original; }
};
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

test("a named place gets live numbers and a live-weather link", async () => {
    const result = await withFetch(async (url) => {
        if (String(url).includes("geocoding")) return json({ results: [{ name: "Pune", admin1: "Maharashtra", country: "India", latitude: 18.5, longitude: 73.8 }] });
        return json({
            current: { time: "2026-12-30T14:00", temperature_2m: 29.4, apparent_temperature: 30.1, relative_humidity_2m: 41, wind_speed_10m: 9, weather_code: 1, precipitation: 0 },
            daily: { weather_code: [1, 61, 3], temperature_2m_max: [31, 28, 29], temperature_2m_min: [15, 16, 15], precipitation_probability_max: [5, 70, 10], sunrise: ["2026-12-30T07:05"], sunset: ["2026-12-30T18:09"] }
        });
    }, () => lookUpWeather({ question: "weather in Pune today" }));
    assert.match(result.context, /Pune, Maharashtra, India/);
    assert.match(result.context, /Now: mainly clear, 29 °C \(feels like 30 °C\), humidity 41%/);
    assert.match(result.context, /Tomorrow: light rain, 16 to 28 °C, chance of rain 70%/);
    assert.equal(result.sources.length, 1);
    assert.equal(result.sources[0].url, "https://www.google.com/search?q=weather%20Pune%2C%20Maharashtra%2C%20India");
});

test("no place: a link for the weather where the user is, and the model asks for the city", async () => {
    let called = false;
    const result = await withFetch(async () => { called = true; return json({}); }, () => lookUpWeather({ question: "give me link to see live weather in my city" }));
    assert.equal(called, false, "no weather request without a place");
    assert.equal(result.sources[0].url, "https://www.google.com/search?q=weather%20near%20me");
    assert.match(result.context, /ask which city/i);
});

test("an unknown place is reported, not guessed", async () => {
    const result = await withFetch(async () => json({ results: [] }), () => lookUpWeather({ question: "weather in Xyzzyville" }));
    assert.match(result.context, /no place with that name was found/);
    assert.deepEqual(result.sources, []);
});

test("a weather service failure still gives a live link", async () => {
    resetWeatherCache();
    const result = await withFetch(async () => { throw new Error("down"); }, () => lookUpWeather({ question: "weather in Pune" }));
    assert.match(result.context, /could not fetch the current weather/);
    assert.equal(result.sources[0].url, "https://www.google.com/search?q=weather%20Pune");
});

// What wttr.in answers (shortened).
const wttrReply = {
    current_condition: [{ temp_C: "26", FeelsLikeC: "27", humidity: "64", windspeedKmph: "6", precipMM: "0.0", weatherDesc: [{ value: "Haze" }] }],
    nearest_area: [{ areaName: [{ value: "Ballard Estate" }], region: [{ value: "Maharashtra" }], country: [{ value: "India" }] }],
    weather: [0, 1, 2].map((i) => ({
        mintempC: String(23 + i), maxtempC: String(32 + i),
        astronomy: [{ sunrise: "07:11 AM", sunset: "06:11 PM" }],
        hourly: [{ chanceofrain: "0", weatherDesc: [{ value: "Clear" }] }, { chanceofrain: String(10 * (i + 1)), weatherDesc: [{ value: "Patchy rain nearby" }] }]
    }))
};

test("if Open-Meteo refuses, wttr.in answers instead (with the place the user named)", async () => {
    resetWeatherCache();
    const asked = [];
    const result = await withFetch(async (url) => {
        asked.push(String(url));
        if (String(url).includes("open-meteo")) return new Response("busy", { status: 429 });
        return json(wttrReply);
    }, () => lookUpWeather({ question: "will it rain tomorrow in mumbai?" }));
    assert.ok(asked.some((u) => u.startsWith("https://wttr.in/mumbai?format=j1")), asked.join(" "));
    assert.match(result.context, /Live weather data for Mumbai, Maharashtra, India, from the wttr.in weather service/);
    assert.match(result.context, /Now: haze, 26 °C \(feels like 27 °C\), humidity 64%/);
    assert.match(result.context, /Tomorrow: patchy rain nearby, 24 to 33 °C, chance of rain 20%/);
    assert.equal(result.sources[0].url, "https://www.google.com/search?q=weather%20Mumbai%2C%20Maharashtra%2C%20India");
});

test("a place's weather is reused for a while instead of asked again", async () => {
    resetWeatherCache();
    let calls = 0;
    const handler = async (url) => {
        calls += 1;
        if (String(url).includes("geocoding")) return json({ results: [{ name: "Delhi", country: "India", latitude: 28.6, longitude: 77.2 }] });
        return json({
            current: { time: "2026-12-30T14:00", temperature_2m: 20, apparent_temperature: 19, relative_humidity_2m: 40, wind_speed_10m: 5, weather_code: 0, precipitation: 0 },
            daily: { weather_code: [0, 0, 0], temperature_2m_max: [24, 24, 24], temperature_2m_min: [10, 10, 10], precipitation_probability_max: [0, 0, 0], sunrise: ["x"], sunset: ["y"] }
        });
    };
    const first = await withFetch(handler, () => lookUpWeather({ question: "weather in Delhi" }));
    const second = await withFetch(handler, () => lookUpWeather({ question: "temperature in delhi today" }));
    assert.equal(calls, 2, "one geocoding and one forecast request in total");
    assert.equal(first.context, second.context);
});
