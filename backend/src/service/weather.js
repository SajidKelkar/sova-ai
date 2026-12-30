// Live weather for weather questions ("weather in Pune", "will it rain tomorrow in Delhi?").
// A web search returns articles about weather, not the weather itself, so these questions use a
// real weather service instead: Open-Meteo (free, no key; free use is for non-commercial projects,
// see https://open-meteo.com/en/terms - a paid plan exists for commercial use). If Open-Meteo
// refuses or does not answer, wttr.in (also free, no key) is asked. Reports are reused for 10 minutes.
//
// The answer gives the model real numbers, plus a link the user can open for the live forecast.
// Without a place ("weather in my city"), the model gets a link that shows the weather where the
// user is and is told to ask which city they mean.

const GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
// Second free service, asked only when Open-Meteo fails.
const WTTR_URL = "https://wttr.in";
const TIMEOUT_MS = 4000;

const WEATHER_WORDS = /\b(weather|temperature|temp|forecast|rain(ing|y|fall)?|snow(ing)?|humid(ity)?|wind(y)?|sunny|cloudy|storm|monsoon|heat ?wave|mausam|barish)\b/i;
// Words that are not a place, even right after "in" or "for".
const NOT_A_PLACE = /^(my|our|the|this|that|today|tomorrow|tonight|now|here|there|me|us|it|week|weekend|morning|evening|afternoon|night|general|detail|celsius|fahrenheit|live|current|real ?time)\b/i;
const MY_LOCATION = /\b(my (city|town|area|location|place)|near me|around me|here|where i (am|live)|local|current location)\b/i;

// Words that never belong to a place name ("link to see live weather").
const ORDINARY_WORDS = /\b(link|see|show|check|get|give|tell|know|want|need|what|how|is|are|was|will|a|an|to|me|please|about|any|good|bad)\b/i;

/** Whether a message asks about the weather. */
export const isWeatherQuestion = (text) => WEATHER_WORDS.test(String(text || ""));

/** The place named in a weather question, or null ("weather in my city" has none). */
export const placeFromQuestion = (text) => {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    const usable = (raw) => {
        const place = raw.trim().replace(/[.'-]+$/, "");
        return place.length >= 2 && !NOT_A_PLACE.test(place) && !MY_LOCATION.test(place) && !WEATHER_WORDS.test(place) ? place : null;
    };
    // "weather in Pune today", "rain for New York", "temperature at Mumbai?"
    for (const m of clean.matchAll(/\b(?:in|at|for|of)\s+([A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F .'-]{1,40}?)(?=\s+(?:today|tomorrow|tonight|now|right now|this week|this weekend|next week|in celsius|in fahrenheit)\b|[?.!,]|$)/gi)) {
        const place = usable(m[1]);
        if (place) return place.slice(0, 60);
    }
    // "in my city", "near me": the user means where they are, which we do not know.
    if (MY_LOCATION.test(clean)) return null;
    // "Pune weather", "delhi temperature today": a short name right before the weather word.
    for (const m of clean.matchAll(/(?:^|\s)([A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F .'-]{1,30}?)\s+(?:weather|temperature|forecast)\b/gi)) {
        const name = m[1].replace(/^(what('?s| is)|how('?s| is)|show( me)?|tell me|give me|check|the|today'?s|current|live)\s+/i, "");
        if (name.split(/\s+/).length > 3 || ORDINARY_WORDS.test(name)) continue;
        const place = usable(name);
        if (place) return place.slice(0, 60);
    }
    return null;
};

// Open-Meteo weather codes (WMO) in words.
const CONDITIONS = {
    0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "freezing fog",
    51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 56: "freezing drizzle", 57: "freezing drizzle",
    61: "light rain", 63: "rain", 65: "heavy rain", 66: "freezing rain", 67: "freezing rain",
    71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains", 80: "light showers", 81: "showers",
    82: "violent showers", 85: "snow showers", 86: "heavy snow showers", 95: "thunderstorm",
    96: "thunderstorm with hail", 99: "thunderstorm with heavy hail"
};

const getJson = async (url, signal) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const forward = () => controller.abort();
    signal?.addEventListener("abort", forward, { once: true });
    try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error(`Weather service answered ${response.status}`);
        return await response.json();
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", forward);
    }
};

// A link that opens the live forecast. Google shows a live weather card for the place, or for
// where the user is when no place is given.
const liveWeatherLink = (place) =>
    `https://www.google.com/search?q=${encodeURIComponent(place ? `weather ${place}` : "weather near me")}`;

/** The place's name as people say it: "Pune, Maharashtra, India". */
const placeLabel = (p) => [p.name, p.admin1 && p.admin1 !== p.name ? p.admin1 : null, p.country].filter(Boolean).join(", ");

// Weather changes slowly: a place's report is reused for 10 minutes, so popular questions do not
// call the (rate-limited) free services again and again.
const CACHE_MS = 10 * 60_000;
const MAX_CACHED_PLACES = 200;
const cache = new Map();
/** For tests. */
export const resetWeatherCache = () => cache.clear();

// Both services give the same shape: { label, name, source, time, now, days[3], sunrise, sunset },
// or { notFound: true } when the place does not exist.
const fromOpenMeteo = async (place, signal) => {
    const geo = await getJson(`${GEOCODE_URL}?name=${encodeURIComponent(place)}&count=1&language=en&format=json`, signal);
    const found = geo?.results?.[0];
    if (!found) return { notFound: true };
    const params = new URLSearchParams({
        latitude: String(found.latitude),
        longitude: String(found.longitude),
        current: "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,precipitation",
        daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset",
        timezone: "auto",
        forecast_days: "3"
    });
    const data = await getJson(`${FORECAST_URL}?${params}`, signal);
    const c = data?.current;
    const d = data?.daily;
    if (!c || !d) throw new Error("Incomplete weather data");
    return {
        label: placeLabel(found),
        name: found.name,
        source: "Open-Meteo",
        time: c.time,
        now: {
            desc: CONDITIONS[c.weather_code] ?? "mixed conditions",
            temp: c.temperature_2m,
            feels: c.apparent_temperature,
            humidity: c.relative_humidity_2m,
            wind: c.wind_speed_10m,
            precip: c.precipitation
        },
        days: [0, 1, 2].map((i) => ({
            desc: CONDITIONS[d.weather_code?.[i]] ?? "mixed conditions",
            min: d.temperature_2m_min?.[i],
            max: d.temperature_2m_max?.[i],
            rain: d.precipitation_probability_max?.[i]
        })),
        sunrise: String(d.sunrise?.[0] || "").slice(11),
        sunset: String(d.sunset?.[0] || "").slice(11)
    };
};

// wttr.in (free, no key) finds the place by name itself.
const fromWttr = async (place, signal) => {
    const data = await getJson(`${WTTR_URL}/${encodeURIComponent(place)}?format=j1`, signal);
    const c = data?.current_condition?.[0];
    const days = Array.isArray(data?.weather) ? data.weather : [];
    if (!c || days.length === 0) throw new Error("Incomplete weather data");
    const area = data?.nearest_area?.[0];
    // wttr.in names the nearest neighbourhood ("Ballard Estate" for Mumbai), so the place the user
    // asked about is kept, with wttr.in's state and country.
    const name = place.replace(/\b\p{Ll}/gu, (letter) => letter.toUpperCase());
    const label = [name, area?.region?.[0]?.value, area?.country?.[0]?.value]
        .filter((part, i, all) => part && all.indexOf(part) === i)
        .join(", ");
    const words = (list) => String(list?.[0]?.value || "").trim().toLowerCase() || "mixed conditions";
    return {
        label,
        name,
        source: "wttr.in",
        time: c.localObsDateTime || "",
        now: {
            desc: words(c.weatherDesc),
            temp: Number(c.temp_C),
            feels: Number(c.FeelsLikeC),
            humidity: Number(c.humidity),
            wind: Number(c.windspeedKmph),
            precip: Number(c.precipMM)
        },
        days: days.slice(0, 3).map((day) => {
            const hours = Array.isArray(day.hourly) ? day.hourly : [];
            return {
                // Midday describes the day best.
                desc: words(hours[Math.floor(hours.length / 2)]?.weatherDesc),
                min: Number(day.mintempC),
                max: Number(day.maxtempC),
                rain: hours.length ? Math.max(...hours.map((h) => Number(h.chanceofrain) || 0)) : undefined
            };
        }),
        sunrise: days[0]?.astronomy?.[0]?.sunrise || "",
        sunset: days[0]?.astronomy?.[0]?.sunset || ""
    };
};

/**
 * Looks up the weather for a question. Never throws.
 * @returns {Promise<{context: string, sources: Array<{title: string, url: string}>}>}
 */
export const lookUpWeather = async ({ question, signal }) => {
    const place = placeFromQuestion(question);
    if (!place) {
        const url = liveWeatherLink(null);
        return {
            sources: [{ title: "Live weather where you are", url }],
            context: [
                "The user asked about the weather but did not say which place, so you do not know their city.",
                `Give them this link as a short Markdown link, for example [Live weather near you](${url}): it shows the live weather for wherever they are right now. Do not also print the bare address.`,
                "Then ask which city they want, so you can give the current conditions and today's forecast. Do not guess a city."
            ].join("\n")
        };
    }

    try {
        const key = place.toLowerCase();
        const cached = cache.get(key);
        let report = cached && Date.now() - cached.at < CACHE_MS ? cached.report : null;
        if (!report) {
            try {
                report = await fromOpenMeteo(place, signal);
            } catch (error) {
                if (signal?.aborted) throw error;
                // Free services can refuse busy shared servers (Render's addresses are shared), so a
                // second free service is asked before giving up.
                console.warn("Open-Meteo failed, trying wttr.in:", error?.message);
                report = await fromWttr(place, signal);
            }
            if (report.notFound) {
                return {
                    sources: [],
                    context: `The user asked about the weather in "${place}", but no place with that name was found. Say so briefly and ask them to check the spelling or name a nearby city.`
                };
            }
            cache.set(key, { at: Date.now(), report });
            if (cache.size > MAX_CACHED_PLACES) cache.delete(cache.keys().next().value);
        }

        const { label, name, now, days } = report;
        const dayNames = ["Today", "Tomorrow", "Day after tomorrow"];
        const link = liveWeatherLink(label);
        return {
            sources: [{ title: `Live weather: ${label}`, url: link }],
            context: [
                `Live weather data for ${label}${report.time ? ` (local time ${report.time})` : ""}, from the ${report.source} weather service:`,
                `Now: ${now.desc}, ${Math.round(now.temp)} °C (feels like ${Math.round(now.feels)} °C), humidity ${now.humidity}%, wind ${Math.round(now.wind)} km/h, precipitation ${now.precip} mm.`,
                ...days.slice(0, 3).map((day, i) =>
                    `${dayNames[i]}: ${day.desc}, ${Math.round(day.min)} to ${Math.round(day.max)} °C, chance of rain ${day.rain ?? "?"}%`
                ),
                report.sunrise ? `Sunrise ${report.sunrise}, sunset ${report.sunset} (local time).` : "",
                `Answer from this data: lead with the current conditions, then what matters for the question (rain, heat, tomorrow...). Keep it short.`,
                `End with this link as a short Markdown link, for example [Live forecast for ${name}](${link}). Do not also print the bare address.`
            ].filter(Boolean).join("\n")
        };
    } catch (error) {
        if (signal?.aborted) return { sources: [], context: "" };
        console.error("Weather lookup failed:", error?.message);
        const link = liveWeatherLink(place);
        return {
            sources: [{ title: `Live weather: ${place}`, url: link }],
            context: `The weather service is not answering right now. Say you could not fetch the current weather for ${place}, and give this link as a short Markdown link, for example [Live forecast for ${place}](${link}).`
        };
    }
};
