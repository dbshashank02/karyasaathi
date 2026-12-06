# KaryaSaathi — Architecture & AI Model Handoff Guide

KaryaSaathi is a voice-first, multilingual local job marketplace connecting **Workers** (`worker`) and **Employers** (`employer`, "I want to hire") in India across **English (`en`)**, **Hindi (`hi`)**, **Marathi (`mr`)**, **Tamil (`ta`)**, and **Kannada (`kn`)**.

---

## 1. Tech Stack & Directory Map

Zero-build Node.js + Vanilla JS application (only 1 runtime npm dependency: `@heykoalaai/client`).

```
karyasaathi/
├── lib/server.js        # HTTP server, REST API, SSE/poll events, HeyKoala webhooks & LLM tools, persistence
├── public/
│   ├── index.html       # App shell, Firebase v11 ESM SDK, HeyKoala WebCall SDK (/vendor/heykoala.js), cache-busted scripts
│   ├── app.js           # Single-page frontend (Pre-login, Worker mobile shell, Employer desktop/mobile shell, screen sync, voice locks)
│   ├── i18n.js          # UI strings, skill labels/icons, and cities for en, hi, mr, ta, kn
│   └── styles.css       # Light/dark theme, bottom nav with centered mic, bento employer layout, inline star rating UI
├── test/api.test.js     # End-to-end Node test suite (node --test)
├── data.json            # Local JSON database (users, jobs, bookings) + demo seed data
├── api/index.js         # Serverless handler wrapper exporting lib/server.js
└── package.json         # Scripts: build, start (node lib/server.js), test
```

- **Static caching**: `serveStatic()` in `lib/server.js` sets `Cache-Control: no-store, must-revalidate` and `public/index.html` uses `?v=` query strings on CSS/JS assets so browsers do not serve stale client code.

---

## 2. How the Single-Voice LLM & Live Screen Visibility Work

KaryaSaathi uses **HeyKoala WebCall** (`@heykoalaai/client` + `https://worker.heykoala.ai/webCall`) as the **single voice AI** talking to the customer.

### A. Connection Flow
1. Browser opens a WebCall by calling `POST /api/heykoala/token` (`{ userId, role, lang, mode }`).
2. `detectPublicBase(req)` determines the public HTTPS URL (`PUBLIC_URL` env var, or `x-forwarded-proto: https` + `x-forwarded-host` on Render).
   - **Important for local development**: HeyKoala's cloud LiveKit agent must be able to reach `/api/heykoala/webhook` and `/api/heykoala/tools/*` over HTTPS. When running on `http://localhost:3000`, start an HTTPS tunnel (e.g. `localhost.run` / `cloudflared` / `ngrok`) and pass `PUBLIC_URL=https://<tunnel-domain>`.
3. HeyKoala's agent calls `POST /api/heykoala/webhook` to fetch:
   - `stt_config`: Sarvam `saaras:v3` (`language: "unknown"` for automatic multilingual detection)
   - `llm_config`: `gemini-3.1-flash-lite` (override via `HEYKOALA_LLM_MODEL`)
   - `tts_config`: Sarvam `bulbul:v3` (`speaker: "shubh"`, `target_language_code` matched to user language)
   - `vad_config`: `activation_threshold: 0.65` (prevents speaker-to-mic echo from interrupting the agent)
   - `system_prompt`, `first_message`, and role-specific `tools` secured by header `x-tool-secret`.

### B. Live Screen Visibility ("The LLM Sees the Screen")
- Whenever any Worker or Employer tab renders, filters change, or form inputs update in `public/app.js`, `syncScreenState()` debounces (`150ms`) a `POST /api/screen-state` request containing:
  `{ tab, pageTitle, filters, visibleItems (1-based indexed cards), formDraft, summary }`.
- `flushScreenState()` flushes the latest snapshot immediately before `/api/heykoala/token` is called.
- The HeyKoala LLM receives the initial screen summary in `system_prompt` and can call **`get_screen_state`** (`GET /api/heykoala/tools/screen`) at any time during the conversation to inspect what is currently on screen and act on numbered items (e.g. *"book the second job"*, *"invite worker 1"*).
- Tool actions push UI events (`navigate`, `back`, `filter_jobs`, `filter_workers`, `booked`, `cancelled`, `set_lang`, `toggle_theme`, `call`, `whatsapp`, `refresh`) via **SSE** (`GET /api/events`) with automatic **polling** fallback (`GET /api/events/poll`).

### C. Single-Voice Concurrency Rules (`public/app.js`)
To prevent two voices playing simultaneously:
- `speakText()` and `browserSpeak()` immediately abort if `koalaCall` or `koalaConnecting` is active.
- `startLiveKoalaCall()` uses `koalaConnecting` + `koalaEpoch` locks and awaits `endKoalaCall()` (`await old.end()`) before opening a new room.
- Tab navigation (`goTab`) never plays canned page-guide TTS; only the LLM talks to logged-in users.
- In offline fallback `speakText()`, `<audio>` (`POST /api/tts` / `/api/auth/tts`) only resolves after `browserSpeak()` finishes if fallback is triggered, and `workerVoiceKycView()` uses `askSeq` + a `300ms` tail pause before opening `SpeechRecognition`.

### D. LLM Personas & Tools
- **Guest Voice Login** (`mode: 'login'` / `guest-*`): `get_screen_state`, `request_login_otp`, `verify_login_otp` (pushes `kyc_progress` and `voice_logged_in` events).
- **Worker** (`role: 'worker'`): `get_screen_state`, `get_my_status`, `update_profile`, `search_jobs`, `book_job`, `accept_offer`, `cancel_booking`, `ui_control`.
- **Employer** (`role: 'employer'`): `get_screen_state`, `get_employer_status`, `post_job`, `search_workers`, `invite_worker`, `manage_job` (`close`/`reopen`), `ui_control`.

---

## 3. Authentication Flows

1. **Firebase Phone SMS OTP (Primary Login)**:
   - `public/index.html` initializes Firebase JS SDK v11 (`forgex-d11e3`) and an invisible `#fb-recaptcha` container.
   - `manualLoginView()` (Worker & Employer) and `workerVoiceKycView()` (fallback) call `signInWithPhoneNumber()` (auto-prefixing `+91` for 10-digit Indian numbers), confirm the 6-digit SMS code via `confirmationResult.confirm(otp)`, and send the `idToken` to `POST /api/auth/firebase`.
   - `lib/server.js` verifies the `idToken` via `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`, extracts `phoneNumber`, upserts the user, and returns the session.
   - *Firebase Console setup required*: Enable **Authentication → Sign-in method → Phone** and add your domain (e.g. `karyasaathi.onrender.com`, `localhost`) under **Authorized domains**.
2. **Demo Quick-Login & Legacy OTP Endpoints**:
   - `Demo Worker (Ravi)` and `Demo Employer (Asha Hotel)` use `POST /api/login` (kept intentionally until demo values are removed for production).
   - `POST /api/auth/request-otp` and `POST /api/auth/verify-otp` remain available for automated tests and HeyKoala guest login tools.

---

## 4. Core Marketplace Workflows & API

- **Worker**:
  - **Home**: AI chat/status, action tiles (`Find Work`, `Booked`, `My Card`), top 3 matching jobs.
  - **Find Work**: Filter by skill & area, book open jobs (`POST /api/bookings`), call/WhatsApp employer.
  - **Booked**: View status (`booked`, `invited`, `accepted`, `completed`), accept employer invites (`POST /api/bookings/:id/accept`), cancel non-completed bookings (`DELETE /api/bookings/:id`).
  - **My Card**: Update skill, city/area, years of experience (`PUT /api/profile`).
- **Employer ("I want to hire")**:
  - **Dashboard**: Stats (`Open jobs`, `Total jobs`, `Workers booked`), filter bookings (`All`, `Pending`, `Accepted`, `Completed`), accept/reject applications, inline 1–5 star rating + review (`POST /api/bookings/:id/status`).
  - **My Jobs**: Filter (`All`, `Open`, `Closed`), close/reopen jobs (`POST /api/jobs/:id/close`, `POST /api/jobs/:id/reopen`), rate workers inline.
  - **Workers**: Filter directory (`GET /api/workers`), invite worker directly to an open job (`POST /api/jobs/:id/invite` → `status: 'invited'`).
  - **Post Job**: Quick templates + form (`POST /api/jobs`).

---

## 5. Data Persistence (JSON vs Upstash Redis)

In `lib/server.js`:
- **Default (local)**: Reads/writes JSON atomically to `data.json` (or `DATA_FILE` env var).
- **Production / Render**: Render's Free tier has an ephemeral disk that resets on redeploy/spin-down. `lib/server.js` already supports **Upstash Redis / Vercel KV REST** with zero extra packages—set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL` / `KV_REST_API_TOKEN`) to persist the database at key `karyasaathi:db`.

---

## 6. Environment Variables & Commands

| Variable | Purpose |
|---|---|
| `HEYKOALA_API_KEY` | Required for HeyKoala WebCall live voice LLM & `/api/tts` |
| `HEYKOALA_LLM_MODEL` | Optional override (default `gemini-3.1-flash-lite`) |
| `PUBLIC_URL` | Optional public HTTPS base URL (needed on `localhost` with an HTTPS tunnel) |
| `FIREBASE_API_KEY` | Firebase Web API key used by `POST /api/auth/firebase` |
| `GEMINI_API_KEY` | Optional fallback LLM for text `/api/chat` when WebCall isn't active |
| `UPSTASH_REDIS_REST_URL` / `TOKEN` | Persistent JSON store for production deployments (Render) |
| `TOOL_SECRET` | Optional HMAC secret for HeyKoala tool endpoints |
| `PORT` / `HOST` | Defaults to `3000` / `0.0.0.0` |

### Common Commands
```bash
cd karyasaathi
npm install        # installs @heykoalaai/client
npm run build      # copies @heykoalaai/client/dist/index.js -> public/vendor/heykoala.js
npm start          # starts server on http://localhost:3000
npm test           # runs node --test test/api.test.js
```
