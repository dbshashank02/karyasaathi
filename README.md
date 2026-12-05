# KaryaSaathi

Voice-first mobile job platform for local workers (English, हिन्दी, मराठी, தமிழ், ಕನ್ನಡ) and employers, powered by the **HeyKoala Voice Agent API** (`@heykoalaai/client`, Sarvam `saaras:v3` STT, Sarvam `bulbul:v3` TTS, `gemini-3.1-flash-lite` LLM, Krisp Viva noise cancellation, and HTTP LLM tools).

## Local Development

```bash
cp .env.example .env   # add your HEYKOALA_API_KEY
npm install
npm start              # http://localhost:3000
npm test
```

## Deploying to Vercel

1. Import this repository (`dbshashank02/karyasaathi`) into **Vercel**.
2. In **Project Settings → Environment Variables**, add:
   * `HEYKOALA_API_KEY` = your HeyKoala API key
   * *(Recommended for persistence across serverless instances)* Connect **Upstash Redis / Vercel KV** (`KV_REST_API_URL` & `KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN`). Without Redis, it falls back to `/tmp` seeded from `data.json`.
   * *(Optional)* `TOOL_SECRET` = any random string (auto-derived from `HEYKOALA_API_KEY` if omitted).
3. Deploy — Vercel uses `vercel.json` (`npm run build` + `api/index.js` + `public/`) and gives you an HTTPS URL where mobile microphones, `HeyKoalaCall`, `/api/heykoala/webhook`, and all 6 LLM tools work out of the box.
