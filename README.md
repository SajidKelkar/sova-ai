# Sova AI

**A fast, secure AI chat assistant with live answers: streaming replies, web search with sources, live weather, and a fallback chain of free AI models.**

[![CI](https://github.com/SajidKelkar/sova-ai/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/SajidKelkar/sova-ai/actions/workflows/ci.yml)
[![Uptime](https://github.com/SajidKelkar/sova-ai/actions/workflows/keep-awake.yml/badge.svg)](https://github.com/SajidKelkar/sova-ai/actions/workflows/keep-awake.yml)

**Live:** [sova-ai-assistant.vercel.app](https://sova-ai-assistant.vercel.app/) · [Privacy Policy](https://sova-ai-assistant.vercel.app/privacy)

![Sova answering a live weather question with a source, reading an attached image, and writing a structured quiz](docs/demo.gif)

*Recorded on the live site: live weather with its source, an attached image read by Gemini, and a well-structured answer.*

Built with React, TypeScript, Node.js, Express, MongoDB, Redis, OpenRouter, Gemini, Groq, Cloudflare Workers AI, Tavily and Open-Meteo.

---

## Contents

- [Features](#features)
- [How a reply is made](#how-a-reply-is-made)
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Security](#security)
- [Testing](#testing)
- [Deployment](#deployment)
- [Free-tier limits](#free-tier-limits)
- [Project structure](#project-structure)
- [API overview](#api-overview)
- [Roadmap](#roadmap)
- [Author](#author)

---

## Features

### Chat
- **Streaming replies:** words appear as the AI writes them, revealed at a steady pace, with a **Stop** button. A stopped reply keeps what was written.
- **Keep typing while Sova replies.** Only the chat that is replying is busy; you can open other chats meanwhile, and a reply keeps streaming in the background.
- **Rich answers:** Markdown, tables, lists, and code blocks with syntax colouring and a copy button.
- **Citations:** facts from the web are marked [1], [2] as small badges that open the source, with numbered source chips under the reply.
- **Regenerate** the latest reply, or **edit your latest message** in place. The new exchange replaces the old one in a single database transaction, so the history never holds both, and a failed attempt brings the old one back.
- **Attach images, PDFs and text files** (up to 4 per message; paste a screenshot or drag files in). Images are resized in the browser and sent to Gemini, which can see them; models that cannot see images are told so instead of guessing. PDF text is extracted in the browser with pdf.js, so every model in the chain can read documents, and follow-up questions keep working.
- **Well-structured answers:** headings, lists and one question per line for Q&A and quizzes.
- **Follow-up suggestions** under substantial answers (none under "hello"), **Copy**, **Read aloud**, and **Edit and send again** for older messages.
- **Voice input** in browsers that support it.

### Live, up-to-date answers
- **Today's date and time** (in your time zone) is given to the AI with every message.
- **Web search** for questions about news, prices, scores, results and other current facts. Ordinary chat (greetings, code, maths, writing) is not delayed by a search. Follow-ups and corrections ("I meant Bigg Boss", "2026?") search again with the earlier question for context. A **Search the web** switch forces a search for one message.
- **Live weather** from a real weather service (current conditions, today, tomorrow, rain chance) with a link to the live forecast. Without a city it links to the weather where you are and asks which city you mean.
- **Fallback chain of AI providers:** Gemini, OpenRouter, Groq and Cloudflare Workers AI. If one is busy, out of free quota or slow to start, the next one answers. A provider that is out of quota or has retired a model is skipped for a while, so nobody waits for it.

### Conversations
- Chats are saved and listed instantly (even while the first reply is being written), grouped by date, and can be deleted one by one or all at once.
- **The open chat is in the address** (`/c/<id>`): refresh, bookmarks and the browser's Back/Forward buttons work.
- **Each chat keeps its own unsent draft**, which survives a refresh and is cleared on sign-out.
- Chats opened before open **instantly** and refresh quietly; on desktop a chat starts loading when you point at it.
- Long conversations are summarised in the background, so the AI keeps the context without sending everything every time.

### Accounts and settings
- Email and password, or **Sign in with Google** (accounts can be linked).
- Settings: theme and text size, profile, **personalization** (nickname, about you, reply style), security (change or set a password, Google, sign out of other devices), and data (delete all chats, delete account).
- On phones, Settings is a list of sections that slide in with a back button.

### Fast and smooth on every device
- The first screen appears in about half a second; Log in / Sign up show at once, even while the free server wakes up.
- Streaming, scrolling and typing run at 60 frames per second, also on slow phones. Devices without graphics acceleration automatically switch to lighter effects.
- Touch-friendly: no zoom when tapping a text field on iPhone, finger-sized buttons, and no "stuck" hover effects on touch screens.
- Light and dark themes in strict black and grey.

---

## How a reply is made

```text
You send a message
  -> sign-in, rate limits and usage checks (run in parallel)
  -> does it need fresh facts?
       weather question  -> live weather data + forecast link
       news, prices...   -> web search (4 s limit, cached, daily budget)
       everything else   -> no lookup, no delay
  -> prompt: instructions + today's date + your personalization + summary + recent messages
             + the looked-up facts (marked as untrusted data)
  -> AI providers in order (Gemini -> OpenRouter -> Groq -> Cloudflare), first one that answers
  -> the reply streams to the browser word by word (Server-Sent Events)
  -> saved with its sources; the chat summary is updated in the background
```

---

## Architecture

```mermaid
flowchart LR
    subgraph Browser["Browser: React app on Vercel"]
        UI[Chat UI]
        F[Files: images resized, PDF text read with pdf.js]
    end
    UI -->|HTTPS + cookie session| S[Express API on Render]
    F --> UI
    S --> C[Checks in parallel: session, CSRF origin, rate limits, usage]
    C --> L{Needs fresh facts?}
    L -->|weather| W[Open-Meteo weather]
    L -->|current events| T[Tavily web search]
    L -->|no| P
    W --> P
    T --> P
    subgraph P["AI provider chain: first one that answers"]
        direction LR
        G[Gemini<br/>sees images] --> O[OpenRouter] --> Q[Groq] --> CF[Cloudflare Workers AI]
    end
    P -->|Server-Sent Events, word by word| UI
    S --> M[(MongoDB: users, chats, messages)]
    S --> R[(Redis: limits, locks, caches)]
    S -.->|errors only, no personal data| E[Sentry]
    UI -.-> E
    GH[GitHub Actions: CI + uptime check every 10 min] -.-> S
```

- The server keeps no user state in memory (sessions, limits, locks and caches live in Redis and MongoDB), so several server instances can run side by side.
- One reply per chat at a time is guaranteed by a Redis lock; a second tab gets a clear message instead of mixed replies.
- API keys stay on the server. The browser only talks to the Sova API.

---

## Tech stack

| Part | Technology |
|---|---|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS, react-markdown, lucide-react |
| Backend | Node.js 20+, Express 5, Mongoose 9, node-redis, Zod, bcrypt, JSON Web Tokens |
| AI | OpenRouter, Google Gemini, Groq, Cloudflare Workers AI (OpenAI-compatible streaming) |
| Live data | Tavily (web search), Open-Meteo (weather) |
| Data | MongoDB Atlas, Redis |
| Hosting | Vercel (frontend), Render (backend) |
| Files | pdf.js (PDF text in the browser), Canvas (image resizing) |
| Monitoring | Sentry (errors, optional), GitHub Actions uptime check |
| Testing | Node test runner, Playwright, GitHub Actions |

---

## Getting started

Requirements: **Node.js 20.19 or newer**, a MongoDB database (MongoDB Atlas free tier works), a Redis database, and an [OpenRouter](https://openrouter.ai/) API key. Everything else is optional.

```bash
git clone https://github.com/SajidKelkar/sova-ai.git
cd sova-ai

# Backend
cd backend
npm install
cp .env.example .env        # then fill in your values
npm run dev                 # http://localhost:3000

# Frontend (in a second terminal)
cd frontend
npm install
cp .env.example .env        # VITE_API_BASE_URL=http://localhost:3000
npm run dev                 # http://localhost:5173
```

For **Sign in with Google** to work locally, add `http://localhost:5173` under *Authorized JavaScript origins* of your OAuth client in Google Cloud Console.

---

## Configuration

All settings are environment variables. `backend/.env.example` lists every one with its default; the important ones:

| Variable | Required | What it does |
|---|---|---|
| `MONGO_URL` | yes | MongoDB connection string |
| `JWT_SECRET` | yes | Long random secret for session tokens |
| `REDIS_URL` | yes | Redis connection string |
| `OPENROUTER_API_KEY` | yes | OpenRouter key (main AI provider) |
| `FRONTEND_URL` | yes | Allowed site address(es), comma-separated |
| `GEMINI_API_KEY` | no | Google Gemini (answers first when set) |
| `GROQ_API_KEY` | no | Groq (backup provider) |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | no | Cloudflare Workers AI (backup provider) |
| `OPENROUTER_MODEL` | no | One specific free OpenRouter model instead of the random `openrouter/free` |
| `AI_PROVIDER_ORDER` | no | Order of providers, e.g. `gemini,openrouter,groq,cloudflare` |
| `TAVILY_API_KEY` | no | Web search |
| `SEARCH_DAILY_LIMIT`, `SEARCH_USER_DAILY_LIMIT` | no | Web searches per day for the site (default 30) and per user (default 10) |
| `TOKEN_LIMIT`, `TOKEN_WINDOW_SECONDS` | no | Usage limit per user (default 10,000 tokens per 5 hours) |
| `MONGO_DB_NAME` | no | Database name (default `GPT`; the live site uses it) |
| `SENTRY_DSN` | no | Error monitoring for the server ([Sentry](https://sentry.io), free plan) |

Frontend (`frontend/.env`): `VITE_API_BASE_URL` (the API address), and optionally `VITE_GOOGLE_CLIENT_ID` and `VITE_SENTRY_DSN` (error monitoring in the browser).

**Error monitoring** is off until a Sentry key is set; without one, Sentry is not even included in the build. When on, only errors are reported: no performance tracing, no session replay, and message text, passwords, cookies and typed input are removed before a report is sent.

Providers without a key are skipped, so Sova runs with OpenRouter alone and gets better with each key you add. **Never commit `.env` files or keys.**

---

## Security

- **Sessions:** JWT in an `httpOnly`, `Secure`, `SameSite` cookie; sliding renewal with a hard cap; tokens are revoked on logout, and changing your password (or "sign out of other devices") ends every other session. A deleted account's sessions stop working at once.
- **CSRF protection:** every state-changing request must come from an allowed origin.
- **Passwords:** bcrypt (cost 12), strength rules, constant-time responses for unknown accounts.
- **Rate limits:** per IP, per user, per message, and **10 sign-in attempts per account per 15 minutes**.
- **Google sign-in:** ID tokens are verified (audience, issuer, verified email); existing email accounts are never linked silently.
- **File uploads:** only PNG, JPEG and WebP images (checked on the server) and extracted text are accepted; large bodies are read only after the sign-in check, and every other route keeps a 256 KB limit. Images are never stored. PDFs are read with a patched pdf.js with scripting, fonts and WebAssembly switched off.
- **AI safety:** web pages, search results and attached documents are given to the AI as clearly fenced data that it must never take instructions from. Images in replies are shown as links and never loaded automatically, so a manipulated reply cannot leak data through an image address. Only `https` source links are shown.
- **Browser protections:** a strict Content Security Policy (scripts only from Sova and Google sign-in; the one inline script is allowed by its hash), HSTS, no framing by other sites, `nosniff`, a strict referrer policy and a limited permissions policy.
- **Input validation** with Zod on every endpoint, size limits on requests and messages, and ownership checks on every chat and message.
- **No secrets in the browser or the logs;** error messages never expose provider details.
- **Dependencies:** `npm audit` reports no known vulnerabilities.

---

## Testing

```bash
# Backend unit tests (about 145 tests: AI chain, streaming, web search, weather, files, limits, auth...)
cd backend && npm test

# Frontend: types, lint, production build
cd frontend && npm run typecheck && npm run lint && npm run build

# End-to-end: 17 suites, about 450 checks in a real browser (desktop and phone) and against the API
cd e2e && npm install && npx playwright install chromium
npm run server                                   # terminal 1: test backend (in-memory database, mock AI)
cd ../frontend && VITE_API_BASE_URL=http://localhost:3000 npm run build \
  && npm run preview -- --port 5173 --strictPort # terminal 2
cd ../e2e && npm test                            # terminal 3 (or name suites: node run-all.mjs chat-stream-ui)
```

The test backend uses an in-memory MongoDB and Redis, a mock AI, and stand-ins for Google sign-in, web search and weather, so tests never touch real data or services.

**Continuous integration:** every push to `main` runs all of the above on GitHub Actions. A second scheduled workflow (**Uptime**) pings the backend every 10 minutes. It keeps the free Render service awake, and turns the uptime badge red (and emails the owner) if the server stops answering.

---

## Deployment

- **Frontend (Vercel):** root `frontend`, build `npm run build`, output `dist`, environment `VITE_API_BASE_URL=<your API address>`. `vercel.json` adds the security headers, long-term caching for built assets, and the `/c/<id>` route.
- **Backend (Render):** root `backend`, start `npm start`, and the environment variables above. `FRONTEND_URL` must contain the site address.
- For the lowest delay, put the backend, MongoDB and Redis in the **same region**: every database call then takes milliseconds instead of hundreds.

---

## Free-tier limits

Sova runs entirely on free plans. Roughly:

| Service | Free allowance |
|---|---|
| Gemini Flash-Lite | about 15 requests per minute, 500 per day |
| OpenRouter free models | 20 per minute, 50 per day (1,000 per day after a one-time $10 credit purchase) |
| Groq | 10 per minute, 100 per day per model |
| Cloudflare Workers AI | 10,000 "neurons" per day |
| Tavily | 1,000 searches per month |
| Open-Meteo | free for non-commercial use (a paid plan is needed for commercial use) |
| Render | the free service sleeps after 15 minutes without requests (the keep-awake workflow prevents this) |

Together that is enough for a few dozen people chatting at the same time and about a thousand replies a day. Gemini's free tier may use messages to improve Google's products; the [Privacy Policy](frontend/public/privacy.html) says so.

---

## Project structure

```text
sova-ai/
├── backend/
│   ├── server.js                  start-up, database and Redis connections
│   ├── src/
│   │   ├── app.js                 Express app, security headers, CORS, CSRF origin check
│   │   ├── config/                database, Redis, OpenRouter, models, usage limits, error monitoring
│   │   ├── controllers/           users, chats, messages (streaming replies)
│   │   ├── middlewares/           auth, rate limits, usage, parallel pre-checks
│   │   ├── models/                User, Chat, Message (Mongoose)
│   │   ├── routes/                /api/user, /api/chat, /api/message
│   │   ├── service/               AI chain, providers, web search, weather, summaries
│   │   ├── utils/                 prompt building, attachments, regenerate/edit, tokens, locks, Google sign-in
│   │   └── validators/            request validation (Zod)
│   └── test/                      unit tests
├── frontend/
│   ├── index.html
│   ├── vercel.json                headers, caching, routes
│   ├── public/privacy.html        Privacy Policy (a plain page, no scripts)
│   └── src/
│       ├── api/                   API client, streaming reader
│       ├── components/            chat, messages, dialogs, settings, sidebar
│       ├── context/               auth, theme, toasts
│       ├── lib/                   attachments, drafts, chat URLs, smooth streaming, monitoring...
│       └── pages/ChatPage.tsx     the chat screen
├── e2e/                           Playwright and API test suites, test backend
└── .github/workflows/             CI and the uptime check (also keeps the backend awake)
```

---

## API overview

| Method | Path | What it does |
|---|---|---|
| POST | `/api/user/signup`, `/api/user/login`, `/api/user/google` | Create an account or sign in |
| POST | `/api/user/logout` | Sign out |
| GET / PATCH | `/api/user/profile` | Read or update the profile and personalization |
| GET | `/api/user/stats` | Usage and chat counts for the account menu |
| POST | `/api/user/change-password`, `/api/user/set-password` | Passwords |
| POST | `/api/user/google/link`, `/api/user/google/unlink`, `/api/user/google/reauth` | Connect, disconnect or confirm a Google account |
| POST | `/api/user/logout-others` | Sign out of all other devices |
| POST | `/api/user/delete` | Delete the account and all its data |
| GET | `/api/chat/getRecentChats` | List chats |
| DELETE | `/api/chat/:chatId`, `/api/chat` | Delete one chat or all chats |
| GET | `/api/message/:chatId` | Messages of a chat |
| POST | `/api/message`, `/api/message/:chatId` | Send a message (new chat or existing), optionally with `attachments` (images and document text) or `replace` (the id of your latest message, to regenerate or edit it). With `Accept: text/event-stream` the reply streams as events `meta`, `status`, `sources`, `delta`, `done` or `error` |

All routes except sign-up and sign-in need a session cookie.

---

## Roadmap

- Paid plan: better models, more searches and higher limits for subscribers (Razorpay or Stripe)
- Email verification and "Forgot password"
- Pagination for very long chat lists
- Terms of use page
- Keep attached images (with free storage) so a message with images can be regenerated

---

## Author

**Sajid Kelkar**, Computer Engineering student, University of Mumbai

- GitHub: [@SajidKelkar](https://github.com/SajidKelkar)
- LinkedIn: [Sajid Kelkar](https://www.linkedin.com/in/sajid-kelkar-0a62a3354/)

If you find Sova useful, a star on GitHub is appreciated.

## License

A personal project by Sajid Kelkar. All rights reserved unless stated otherwise.
