# Sova AI

### A full-stack AI conversational platform built with React, Node.js, Express, MongoDB, Redis, and OpenRouter.

[![CI](https://github.com/SajidKelkar/sova-ai/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/SajidKelkar/sova-ai/actions/workflows/ci.yml)

**Sova AI** is a full-stack AI chat application designed to provide a smooth conversational experience with persistent chat history, secure authentication (email or Google), AI-powered responses, personalization, conversation summarization, and token usage tracking.

🔗 **Live Demo:** [Sova AI](https://sova-ai-assistant.vercel.app/)

---

## ✨ Features

### 🤖 AI-Powered Conversations

* Replies stream in word by word, with a Stop button
* Fallback chain of free AI providers: OpenRouter, then Gemini, Groq and Cloudflare Workers AI (each optional)
* Web search with source links for questions about current events (Tavily), with daily budgets and a cache
* The model always knows today's date in the user's time zone
* Persistent conversations with stored message history
* Markdown rendering for AI responses (tables, lists, quotes)
* Syntax highlighting for code blocks, with a copy button
* Support for GitHub-Flavored Markdown
* Follow-up suggestions where they help, edit and resend a message, read a reply aloud
* Voice input (in browsers that support it)

### 💬 Conversation Management

* Create new conversations
* View recent conversations, grouped by date
* Open previous conversations
* Delete one conversation, or all of them at once
* Copy or export a conversation as a Markdown file
* Persistent messages stored in MongoDB
* Conversation topics/titles

### 🔑 Sign in with Google

* "Sign in with Google" / "Sign up with Google" with Google Identity Services
* The Google ID token is verified on the server with Google's official library (signature, audience, issuer, expiry, verified email)
* Accounts are matched by Google's permanent account id, never by email alone
* No automatic linking to an existing password account with the same email (protects against account pre-hijacking); Google can be connected from Settings while signed in
* Google-only accounts can add a password later (requires a recent sign-in or a Google confirmation)

### ⚙️ Settings & Personalization

A single Settings window with five sections:

* **General:** light/dark theme and text size
* **Profile:** name and age
* **Personalization:** what Sova calls you, "About you", and a reply style (Balanced, Concise, Detailed, Friendly) that Sova uses in every reply
* **Security:** change or set a password, connect/disconnect Google, sign out of all other devices
* **Data & account:** delete all chats, delete account

### 🧠 Conversation Summarization

Sova AI includes a conversation summarization system designed to keep longer conversations manageable.

When a conversation reaches the configured message threshold:

```text
Conversation
     ↓
Message history
     ↓
Summarization
     ↓
Stored conversation summary
     ↓
Summary + recent messages
     ↓
AI context
```

This allows the application to maintain useful context without continuously sending the entire conversation history to the AI model.

### 🔐 Authentication & Security

* User registration and login (email + password, or Google)
* JWT-based sessions in HTTP-only cookies, renewed while you are active
* Password hashing with bcrypt (timing-safe login)
* Change password (signs out every other device), sign out of all other devices
* Protected API routes and user-specific chat access
* Protection against cross-site request forgery (state-changing requests must come from Sova's own frontend)
* Security headers with Helmet, strict CORS configuration
* Strict request validation using Zod (unknown fields are rejected)
* Rate limiting using Redis, including a limit on password guesses
* Account deletion

### 📊 Token Usage Tracking

Sova AI tracks AI token usage at multiple levels:

* Prompt tokens
* Completion tokens
* Total tokens
* Per-message usage
* Per-conversation usage
* User usage statistics (shown in the account menu)
* Configurable token limits

### ⚡ Redis Integration

Redis is used for:

* Token usage limiting
* Rate limiting
* Session controls (logout, signing out other devices)

### 🗄️ MongoDB Database

MongoDB stores:

* Users (including personalization)
* Conversations
* Messages
* Conversation summaries
* Token usage information

Mongoose is used as the ODM layer.

---

# 🛠️ Tech Stack

## Frontend

| Technology              | Purpose                        |
| ----------------------- | ------------------------------ |
| React                   | User interface                 |
| TypeScript              | Type-safe frontend development |
| Vite                    | Development and build tooling  |
| Tailwind CSS            | Styling                        |
| React Markdown          | Markdown rendering             |
| Remark GFM              | GitHub-Flavored Markdown       |
| Rehype Highlight        | Code syntax highlighting       |
| Highlight.js            | Syntax highlighting            |
| Lucide React            | UI icons                       |
| Google Identity Services | "Sign in with Google" button  |

## Backend

| Technology          | Purpose                               |
| ------------------- | ------------------------------------- |
| Node.js             | Runtime                               |
| Express.js          | REST API                              |
| MongoDB             | Database                              |
| Mongoose            | MongoDB ODM                           |
| Redis               | Rate limiting, token usage, sessions  |
| OpenRouter          | AI model access                       |
| JWT                 | Authentication                        |
| bcrypt              | Password hashing                      |
| google-auth-library | Verifying Google sign-in tokens       |
| Zod                 | Request validation                    |
| Helmet              | Security headers                      |
| Cookie Parser       | Authentication cookies                |
| CORS                | Cross-origin communication            |

---

# 🏗️ System Architecture

```text
                         ┌─────────────────────┐
                         │      Sova AI        │
                         │   React + Vite UI   │
                         └──────────┬──────────┘
                                    │
                                    │ REST API
                                    │ HTTP + Cookies
                                    ▼
                         ┌─────────────────────┐
                         │    Express API      │
                         │      Node.js        │
                         └──────────┬──────────┘
                                    │
                  ┌─────────────────┼─────────────────┐
                  │                 │                 │
                  ▼                 ▼                 ▼
          ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
          │Authentication│  │ Chat/Message │  │ Token Usage  │
          │JWT + bcrypt  │  │ Controllers  │  │   + Redis    │
          │  + Google    │  └───────┬──────┘  └──────────────┘
          └──────────────┘          │
                     ┌──────────────┴──────────────┐
                     │                             │
                     ▼                             ▼
              ┌─────────────┐              ┌──────────────┐
              │   MongoDB   │              │  OpenRouter  │
              │  Mongoose   │              │   AI Models  │
              └─────────────┘              └──────────────┘
                     │
                     ▼
              Users / Chats /
              Messages / Usage /
              Summaries
```

---

# 🔄 AI Message Flow

When a user sends a message:

```text
User
  │
  ▼
React Frontend
  │
  │ POST /api/message/:chatId
  ▼
Express Backend
  │
  ├── Authentication
  │
  ├── Rate Limiting
  │
  ├── Token Usage Check
  │
  ├── Load User (+ personalization)
  │
  ├── Load Conversation Context
  │
  ▼
OpenRouter
  │
  ▼
AI Response
  │
  ├── Save User Message
  │
  ├── Save Assistant Message
  │
  ├── Update Conversation Usage
  │
  ├── Update User Usage
  │
  └── Trigger Conversation Summarization
  │
  ▼
React Frontend
  │
  ▼
Display AI Response
```

---

# 🧠 Conversation Context

Sova AI stores conversation information using separate database models for:

```text
User
  │
  └── Chat
       │
       ├── Message
       ├── Message
       ├── Message
       └── Summary
```

For longer conversations, the application can maintain a stored summary together with newer messages when constructing AI context. The user's personalization (name, "About you", reply style) is added to the instructions, framed so it can shape replies but never override Sova's rules.

This reduces unnecessary context growth while maintaining conversational continuity.

---

# 📁 Project Structure

```text
sova-ai/
│
├── backend/
│   ├── src/
│   │   ├── config/        db, redis, openRouter, models, usage limits
│   │   ├── controllers/   chat, message, user (auth, profile, Google, settings)
│   │   ├── middlewares/   auth, rate limiters, origin guard (CSRF), token usage, load user
│   │   ├── models/        chat, message, user
│   │   ├── routes/        chat, message, user
│   │   ├── service/       openRouterService, summaryService
│   │   ├── utils/         authToken, chatContext, chatLock, googleAuth, rateLimit, topic, userUsage
│   │   ├── validators/    user.Validator (Zod schemas)
│   │   └── app.js
│   ├── test/              unit tests (node --test)
│   ├── .env.example
│   └── server.js
│
├── frontend/
│   ├── src/
│   │   ├── api/           auth, chat, message, client, config
│   │   ├── components/    chat UI, sidebar, dialogs, Settings, Google button, ...
│   │   ├── context/       Auth, Theme, Toast
│   │   ├── lib/           Google sign-in, formatting, export, password rules, ...
│   │   ├── pages/         ChatPage
│   │   ├── App.tsx
│   │   ├── index.css
│   │   └── main.tsx
│   ├── .env.example
│   ├── vercel.json
│   └── package.json
│
├── e2e/                   end-to-end and API test suites (Playwright)
│   ├── harness/           test backend: in-memory MongoDB, Redis stand-in, mocked AI
│   ├── tests/             15 suites
│   └── run-all.mjs
│
├── .github/workflows/     CI (runs on every push and pull request)
└── README.md
```

---

# 🔐 Authentication Flow

Sova AI uses JWT authentication with HTTP-only cookies.

```text
Signup / Login                      Sign in with Google
      │                                     │
      ▼                                     ▼
Backend validates credentials       Google ID token verified on the server
      │                                     │
      ▼                                     ▼
Password hashed / verified          Account found by Google account id
      │                                     │
      └──────────────┬──────────────────────┘
                     ▼
               JWT generated
                     │
                     ▼
              HTTP-only cookie
                     │
                     ▼
         Authenticated API requests
```

Protected routes verify the authenticated user before allowing access to private conversations and messages. Changing the password, or "Sign out of all other devices", ends every other session.

---

# 🌐 API Overview

## Authentication & Account

```http
POST  /api/user/signup
POST  /api/user/login
POST  /api/user/google              Sign in / sign up with a Google ID token
POST  /api/user/logout
GET   /api/user/profile
PATCH /api/user/profile             Name, age and personalization
GET   /api/user/stats               Chat and message counts
POST  /api/user/change-password
POST  /api/user/set-password        Google-only accounts (needs a recent sign-in)
POST  /api/user/google/link         Connect Google (signed in)
POST  /api/user/google/unlink
POST  /api/user/google/reauth       "Confirm it's you" with Google
POST  /api/user/logout-others       Sign out of all other devices
POST  /api/user/delete
```

## Conversations

```http
POST   /api/chat/createChat
GET    /api/chat/getRecentChats
GET    /api/chat/:chatId
DELETE /api/chat/:chatId
DELETE /api/chat                     Delete all chats
```

## Messages

```http
GET  /api/message/:chatId
POST /api/message/:chatId
```

The message endpoint handles authentication, token usage controls, AI generation, message persistence, and conversation usage tracking.

---

# ⚙️ Environment Variables

Both apps come with a documented example file. Copy it and fill in your own values:

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Required backend variables:

```env
MONGO_URL=your_mongodb_connection_string
JWT_SECRET=your_jwt_secret
REDIS_URL=your_redis_connection_url
OPENROUTER_API_KEY=your_openrouter_api_key
FRONTEND_URL=http://localhost:5173
```

Optional backend variables (defaults shown):

```env
MONGO_DB_NAME=GPT                  # database name (the live site uses the default)
DEFAULT_AI_MODEL=openrouter/free   # model used when none is chosen
OPENROUTER_ALLOWED_MODELS=         # extra non-free models that may be used (comma-separated)
TOKEN_LIMIT=10000                  # tokens per user per window
TOKEN_WINDOW_SECONDS=18000         # usage window (5 hours)
OPENROUTER_TIMEOUT_MS=50000        # time to wait for one AI reply
CONTEXT_CHAR_BUDGET=48000          # max prompt size in characters (older messages are dropped first)
MAX_OUTPUT_TOKENS=                 # optional cap on reply length (unset = no cap)
GOOGLE_CLIENT_ID=                  # Google OAuth client ID (defaults to Sova's)
OPENROUTER_MODEL=                  # one specific free OpenRouter model instead of the random router
GEMINI_API_KEY= / GROQ_API_KEY=    # backup AI providers (optional)
CLOUDFLARE_ACCOUNT_ID= / CLOUDFLARE_API_TOKEN=
TAVILY_API_KEY=                    # web search (optional)
SEARCH_DAILY_LIMIT=30              # web searches per day for the whole site
SEARCH_USER_DAILY_LIMIT=10         # web searches per day per user
```

Every optional variable, with its default, is listed in `backend/.env.example`.

`FRONTEND_URL` may contain several comma-separated origins.

Frontend (`frontend/.env`):

```env
VITE_API_BASE_URL=http://localhost:3000
VITE_GOOGLE_CLIENT_ID=             # optional, defaults to Sova's client ID
```

For "Sign in with Google" to work, the site's address (for example `http://localhost:5173`) must be listed under **Authorized JavaScript origins** for the OAuth client in Google Cloud Console.

> **Never commit `.env` files or API keys to GitHub.**

---

# 🚀 Running Sova AI Locally

## 1. Clone the repository

```bash
git clone https://github.com/SajidKelkar/sova-ai.git
cd sova-ai
```

## 2. Install backend dependencies

```bash
cd backend
npm install
```

## 3. Configure backend environment variables

```bash
cp .env.example .env
```

and fill in the required values.

## 4. Start the backend

```bash
npm start
```

The backend will run on:

```text
http://localhost:3000
```

---

## 5. Install frontend dependencies

Open another terminal:

```bash
cd frontend
npm install
```

## 6. Configure frontend environment

```bash
cp .env.example .env
```

## 7. Start the frontend

```bash
npm run dev
```

The Vite development server will provide the local frontend URL.

---

# 🧪 Testing

### Backend unit tests

```bash
cd backend
npm test
```

### Frontend checks

```bash
cd frontend
npm run typecheck
npm run lint
npm run build
```

### End-to-end and API tests

The `e2e/` folder contains 15 Playwright suites (about 270 checks): the full chat UI, Settings, Google sign-in, phone layouts, page-load behaviour, and the account and security APIs (including cross-site request forgery). They run against a **test backend** that uses the real backend code with an in-memory MongoDB, a Redis stand-in and a mocked AI, so no database, Redis or API key is needed.

```bash
cd e2e
npm install
npx playwright install chromium

# terminal 1: the test backend
npm run server

# terminal 2: a production build of the frontend
cd ../frontend
VITE_API_BASE_URL=http://localhost:3000 npm run build
npm run preview -- --port 5173 --strictPort

# terminal 3: run everything (or name suites: node run-all.mjs ui google-api)
cd ../e2e
npm test
```

Logs and screenshots are written to `e2e/output/`.

### Continuous integration

Every push and pull request runs the backend tests, the frontend checks and all end-to-end suites on GitHub Actions (see `.github/workflows/ci.yml`).

---

# 🏭 Production Build

Build the frontend:

```bash
cd frontend
npm run build
```

Preview the production build locally:

```bash
npm run preview
```

---

# ☁️ Deployment

The project is deployed using separate frontend and backend services.

### Frontend

**Vercel**

🔗 [Sova AI](https://sova-ai-assistant.vercel.app/)

### Backend

**Render**

The frontend communicates with the deployed Express API through the configured:

```env
VITE_API_BASE_URL
```

The backend uses the configured frontend origin through:

```env
FRONTEND_URL
```

with credentials enabled for authenticated requests.

---

# 📈 Current Project Status

### 🟢 Implemented

* [x] React frontend
* [x] Node.js + Express backend
* [x] MongoDB database
* [x] Redis integration
* [x] OpenRouter AI integration with streaming replies
* [x] Fallback to other free AI providers
* [x] Web search with sources
* [x] User registration
* [x] User login/logout
* [x] Sign in with Google
* [x] JWT authentication
* [x] HTTP-only authentication cookies
* [x] Password hashing
* [x] Change password and sign out of other devices
* [x] Protected routes
* [x] Protection against cross-site request forgery
* [x] Persistent conversations
* [x] Persistent messages
* [x] Conversation deletion (one or all)
* [x] Conversation summarization
* [x] Settings and personalization
* [x] Token usage tracking
* [x] Token/rate limiting
* [x] Markdown rendering
* [x] Code syntax highlighting
* [x] Light and dark themes
* [x] Responsive chat interface
* [x] Automated tests and CI
* [x] Production deployment

### 🔨 Future Improvements

Planned improvements may include:

* [ ] Email verification and "Forgot password"
* [ ] File and image uploads
* [ ] More detailed usage analytics

---

# 🎯 Why I Built Sova AI

Sova AI was built as a practical full-stack project to explore how modern AI applications work beyond simply calling an AI API.

The project focuses on combining:

```text
Frontend Development
        +
Backend API Design
        +
Authentication
        +
Database Architecture
        +
Redis
        +
AI Integration
        +
Conversation Management
        +
Usage Tracking
```

The goal was to build a complete application where the AI functionality is only one part of a larger software system.

---

# 👨‍💻 Author

**Sajid Kelkar**

Computer Engineering Student
University of Mumbai

### Connect

* GitHub: [@SajidKelkar](https://github.com/SajidKelkar)
* LinkedIn: [Sajid Kelkar](https://www.linkedin.com/in/sajid-kelkar-0a62a3354/)

---

# ⭐ Support

If you find Sova AI interesting, consider giving the repository a ⭐ on GitHub.

---

## 📄 License

This project is currently maintained as a personal/student project.
