

https://github.com/user-attachments/assets/a5884f79-8275-4532-a2bf-0bcd7f5fc044

<div align="center">

# Sova AI

**An AI assistant that writes and explains code, researches the web with cited sources, reads your images and PDFs, and keeps the context of long conversations, streaming every answer as it is written.**

[![CI](https://github.com/SajidKelkar/sova-ai/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/SajidKelkar/sova-ai/actions/workflows/ci.yml)
[![Uptime](https://github.com/SajidKelkar/sova-ai/actions/workflows/keep-awake.yml/badge.svg)](https://github.com/SajidKelkar/sova-ai/actions/workflows/keep-awake.yml)
![React](https://img.shields.io/badge/React_18-TypeScript-18181b?logo=react)
![Node](https://img.shields.io/badge/Node.js-Express_5-18181b?logo=nodedotjs)
![MongoDB](https://img.shields.io/badge/MongoDB-Redis-18181b?logo=mongodb)

**[Try it live → sova-ai-assistant.vercel.app](https://sova-ai-assistant.vercel.app/)**

![Sova AI demo: streaming code answers, a structured comparison table, live web search with cited sources, reading a chart image, quick chat search, settings and themes, and the phone layout](docs/demo.gif)



https://github.com/user-attachments/assets/4e1b8f1d-282c-4061-996d-233348d5131f


</div>

---

## What Sova can do

| | |
|---|---|
| **Write and explain code** | Working code in highlighted blocks with a copy button, explanations, bug fixes and step-by-step walk-throughs. |
| **Research the web, with sources** | For news, prices, results and anything recent, Sova searches the web and cites its sources as numbered badges [1] [2] that open the page. |
| **Read images and documents** | Attach screenshots, charts, photos, PDFs or text files (or paste a screenshot). Sova reads them, and follow-up questions about a document keep working. |
| **Clear, structured answers** | Tables for comparisons, numbered steps, headings for long answers, and one question per line for quizzes and Q&A. |
| **Remember the conversation** | Long chats are summarised in the background, so Sova keeps the context without resending everything. |
| **Stay in control** | Answers stream word by word with a **Stop** button. **Regenerate** a reply, **edit** your last message, or open any past chat instantly. |
| **Answer in your style** | Personalization: what to call you, a few words about you, and a reply style (balanced, concise, detailed or friendly). |
| **Never go down with one provider** | Four AI providers in a chain: if Gemini is busy or out of free quota, OpenRouter, Groq or Cloudflare answers instead. |

Also: **Ctrl + K** to jump to any chat, voice input, read-aloud, Google sign-in, light and dark themes, links to chats (`/c/<id>`), per-chat drafts, live weather, and a phone layout built for touch.

---

## Engineering highlights

- **Real-time streaming** over Server-Sent Events, rendered at a steady 60 fps, with Stop that keeps the partial reply and a reply that keeps streaming in the background while you open other chats.
- **Multi-provider AI fallback chain** (Gemini → OpenRouter → Groq → Cloudflare): a provider must start within 15–20 s when a backup exists, failing providers cool down, image messages go to the model that can see them, and the chain never switches once text is on screen.
- **Retrieval only when it helps:** a router decides per message whether to search the web (with a 4 s limit, caching and daily budgets) or fetch live weather, so ordinary chat has no added delay. Retrieved pages and documents are fenced as untrusted text against prompt injection.
- **Consistency under concurrency:** one reply per chat via a Redis lock with atomic release; each exchange (and each regenerate/edit) is saved in a single MongoDB transaction; a stateless API that can run on several servers.
- **Security by default:** httpOnly cookie sessions with revocation, CSRF origin checks, rate limits per IP, user, message and login, Zod validation, bcrypt, a strict hash-based Content Security Policy, and file uploads read only after authentication.
- **Fast on free hosting:** the independent request checks run in parallel, chats are cached and prefetched on hover, the first screen appears in about half a second, and an uptime job keeps the free server awake.
- **Tested and monitored:** 147 backend unit tests and 450 end-to-end checks in real browsers (desktop and phone) run on every push; errors are reported to Sentry with personal data removed.
- **$0 to run:** everything is on free plans (Vercel, Render, MongoDB Atlas, Redis, Gemini, OpenRouter, Groq, Cloudflare, Tavily).

---

## Architecture

![Sova AI architecture: a React app on Vercel talks to an Express API on Render, which checks every request, builds the prompt, looks up fresh facts when needed, asks a chain of four AI providers, streams the reply back and stores data in MongoDB and Redis](docs/architecture.png)

### The life of one message

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant UI as React app
    participant API as Express API
    participant Redis
    participant Mongo as MongoDB
    participant Facts as Web search / weather
    participant AI as AI provider chain

    You->>UI: Type a question (optionally attach images or a PDF)
    UI->>UI: Resize images, read PDF text
    UI->>API: POST /api/message (cookie session, Accept: text/event-stream)
    par Checks run in parallel
        API->>Redis: Session, rate limits, token budget
    and
        API->>Mongo: Load the chat and recent messages
    end
    API->>Redis: Lock the chat (one reply at a time)
    API-->>UI: meta (chat id: the chat appears in the sidebar at once)
    opt The question needs fresh facts
        API->>Facts: Search the web or fetch the weather
        Facts-->>API: Results
        API-->>UI: sources
    end
    API->>AI: Prompt: instructions, date, personalization, summary, history, facts, files
    loop While the answer is written
        AI-->>API: Next words
        API-->>UI: delta (shown word by word)
    end
    API->>Mongo: Save question, answer, sources and tokens in one transaction
    API-->>UI: done
    API->>Redis: Release the lock
    API->>AI: Later, in the background: update the chat summary
```

---

## Tech stack

| Part | Technology |
|---|---|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS, react-markdown, highlight.js, pdf.js |
| Backend | Node.js 20+, Express 5, Mongoose 9, node-redis, Zod, bcrypt, JSON Web Tokens |
| AI | Google Gemini, OpenRouter, Groq, Cloudflare Workers AI (OpenAI-compatible streaming) |
| Live data | Tavily (web search), Open-Meteo and wttr.in (weather) |
| Data | MongoDB Atlas, Redis |
| Hosting | Vercel (frontend), Render (backend) |
| Quality | Node test runner, Playwright, GitHub Actions CI, Sentry |

---

## Getting started

Requirements: **Node.js 20.19 or newer**, a MongoDB database (the MongoDB Atlas free tier works), a Redis database, and an [OpenRouter](https://openrouter.ai/) API key. Everything else is optional.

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
| `OPENROUTER_API_KEY` | yes | OpenRouter key |
| `FRONTEND_URL` | yes | Allowed site address(es), comma-separated |
| `GEMINI_API_KEY` | no | Google Gemini (answers first when set, and reads images) |
| `GROQ_API_KEY` | no | Groq (backup provider) |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | no | Cloudflare Workers AI (backup provider) |
| `OPENROUTER_MODEL` | no | One specific free OpenRouter model instead of the random `openrouter/free` |
| `AI_PROVIDER_ORDER` | no | Order of providers, e.g. `gemini,openrouter,groq,cloudflare` |
| `TAVILY_API_KEY` | no | Web search |
| `SEARCH_DAILY_LIMIT`, `SEARCH_USER_DAILY_LIMIT` | no | Web searches per day for the site (default 30) and per user (default 10) |
| `TOKEN_LIMIT`, `TOKEN_WINDOW_SECONDS` | no | Usage limit per user (default 10,000 tokens per 5 hours) |
| `MONGO_DB_NAME` | no | Database name (default `GPT`; the live site uses it) |
| `SENTRY_DSN` | no | Error monitoring for the server ([Sentry](https://sentry.io), free plan) |

Frontend (`frontend/.env`): `VITE_API_BASE_URL` (the API address), and optionally `VITE_GOOGLE_CLIENT_ID` and `VITE_SENTRY_DSN`.

Providers without a key are skipped, so Sova runs with OpenRouter alone and gets better with each key you add. Error monitoring is off until a Sentry key is set; without one, Sentry is not even included in the build. **Never commit `.env` files or keys.**

---

## Security

- **Sessions:** JWT in an `httpOnly`, `Secure`, `SameSite` cookie; sliding renewal with a hard cap; tokens are revoked on logout, and changing your password (or "sign out of other devices") ends every other session. A deleted account's sessions stop working at once.
- **CSRF protection:** every state-changing request must come from an allowed origin.
- **Passwords:** bcrypt (cost 12), strength rules, constant-time responses for unknown accounts.
- **Rate limits:** per IP, per user, per message, and 10 sign-in attempts per account per 15 minutes.
- **Google sign-in:** ID tokens are verified (audience, issuer, verified email); existing email accounts are never linked silently.
- **File uploads:** only PNG, JPEG and WebP images (checked on the server) and extracted text are accepted; large bodies are read only after the sign-in check, and every other route keeps a 256 KB limit. Images are never stored. PDFs are read with a patched pdf.js with scripting, fonts and WebAssembly switched off.
- **AI safety:** web pages, search results and attached documents are given to the AI as fenced data that it must never take instructions from. Images in replies are shown as links and never loaded automatically, so a manipulated reply cannot leak data through an image address. Only `https` source links are shown.
- **Browser protections:** a strict Content Security Policy (scripts only from Sova and Google sign-in; the one inline script is allowed by its hash), HSTS, no framing by other sites, `nosniff`, a strict referrer policy and a limited permissions policy.
- **Input validation** with Zod on every endpoint, size limits on requests and messages, and ownership checks on every chat and message.
- **Monitoring without personal data:** Sentry reports leave out message text, passwords, cookies and typed input. `npm audit` reports no known vulnerabilities.

---

## Testing

```bash
# Backend unit tests (147: AI chain, streaming, web search, weather, files, regenerate/edit, limits, auth...)
cd backend && npm test

# Frontend: types, lint, production build
cd frontend && npm run typecheck && npm run lint && npm run build

# End-to-end: 17 suites, 450 checks in a real browser (desktop and phone) and against the API
cd e2e && npm install && npx playwright install chromium
npm run server                                   # terminal 1: test backend (in-memory database, mock AI)
cd ../frontend && VITE_API_BASE_URL=http://localhost:3000 npm run build \
  && npm run preview -- --port 5173 --strictPort # terminal 2
cd ../e2e && npm test                            # terminal 3 (or name suites: node run-all.mjs chat-stream-ui)
```

The test backend uses an in-memory MongoDB and Redis, a mock AI, and stand-ins for Google sign-in, web search and weather, so tests never touch real data or services. **Every push to `main` runs all of the above on GitHub Actions.** A scheduled **Uptime** workflow pings the backend every 10 minutes, keeps the free Render service awake, and turns the badge red (and emails the owner) if the server stops answering.

---

## Deployment

- **Frontend (Vercel):** root `frontend`, build `npm run build`, output `dist`, environment `VITE_API_BASE_URL=<your API address>`. `vercel.json` adds the security headers, long-term caching for built assets, and the `/c/<id>` and `/privacy` routes.
- **Backend (Render):** root `backend`, start `npm start`, and the environment variables above. `FRONTEND_URL` must contain the site address.
- For the lowest delay, put the backend, MongoDB and Redis in the **same region**: every database call then takes milliseconds instead of hundreds.

---

## Free-tier limits

| Service | Free allowance |
|---|---|
| Gemini Flash-Lite | about 15 requests per minute, 500 per day |
| OpenRouter free models | 20 per minute, 50 per day (1,000 per day after a one-time $10 credit purchase) |
| Groq | 10 per minute, 100 per day per model |
| Cloudflare Workers AI | 10,000 "neurons" per day |
| Tavily | 1,000 searches per month |
| Open-Meteo | free for non-commercial use |
| Render | the free service sleeps after 15 minutes without requests (the uptime workflow prevents this) |

Together that is enough for a few dozen people chatting at the same time and about a thousand replies a day. Gemini's free tier may use messages to improve Google's products; the [Privacy Policy](https://sova-ai-assistant.vercel.app/privacy) says so.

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
│   ├── vercel.json                headers, caching, routes
│   ├── public/privacy.html        Privacy Policy (a plain page, no scripts)
│   └── src/
│       ├── api/                   API client, streaming reader
│       ├── components/            chat, messages, message box, dialogs, settings, sidebar
│       ├── context/               auth, theme, toasts
│       ├── lib/                   attachments, drafts, chat URLs, smooth streaming, monitoring...
│       └── pages/ChatPage.tsx     the chat screen
├── e2e/                           Playwright and API test suites, test backend
├── docs/                          demo video and GIF, architecture diagram (source in docs/diagrams)
└── .github/workflows/             CI and the uptime check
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
| POST | `/api/message`, `/api/message/:chatId` | Send a message (new chat or existing), optionally with `attachments` or `replace` (regenerate/edit the latest exchange). With `Accept: text/event-stream` the reply streams as events `meta`, `status`, `sources`, `delta`, `done` or `error` |

All routes except sign-up and sign-in need a session cookie.

---

## Roadmap

- Paid plan: better models, more searches and higher limits (Razorpay or Stripe)
- Email verification and "Forgot password"
- Pagination for very long chat lists
- Keep attached images (with free storage) so a message with images can be regenerated

---

## Author

**Sajid Kelkar**, Computer Engineering student, University of Mumbai

[GitHub @SajidKelkar](https://github.com/SajidKelkar) · [LinkedIn](https://www.linkedin.com/in/sajid-kelkar-0a62a3354/)

If you find Sova useful, a star on GitHub is appreciated.

## License

A personal project by Sajid Kelkar. All rights reserved unless stated otherwise.
