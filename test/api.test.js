'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const PORT = 3917;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = path.join(os.tmpdir(), `kaamsetu-test-${process.pid}.json`);
const TOOL_SECRET = 'test-tool-secret';
const sigFor = (id) => crypto.createHmac('sha256', TOOL_SECRET).update(`meta:${id}`).digest('hex');
let proc;

const tokens = new Map(); // userId -> session token

async function call(method, url, body) {
  const qId = new URL(BASE + url).searchParams.get('userId');
  const id = (body && body.userId) || qId;
  const headers = { 'Content-Type': 'application/json' };
  if (tokens.has(id)) headers.Authorization = `Bearer ${tokens.get(id)}`;
  const res = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json();
  if (data && data.token && data.id) tokens.set(data.id, data.token);
  return { status: res.status, data };
}

// HeyKoala tool call using the per-user headers from that user's webhook config
async function tool(headers, method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

const webhook = (userId, extra = {}) => call('POST', '/api/heykoala/webhook', { metadata: { userId, lang: 'en', sig: sigFor(userId), ...extra } });

before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'lib', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_FILE: DATA, GEMINI_API_KEY: '', HEYKOALA_API_KEY: '', TOOL_SECRET, PUBLIC_URL: '', KV_REST_API_URL: '', UPSTASH_REDIS_REST_URL: '' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try { await fetch(BASE + '/api/health'); return; }
    catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});

after(() => {
  if (proc) proc.kill();
  fs.rmSync(DATA, { force: true });
});

test('Password auth, multilingual voice NLU, bookings, ratings, and worker directory', async () => {
  // 1. Real phone + password registration & login for worker
  const badPw = await call('POST', '/api/auth/register', { role: 'worker', name: 'Ravi', phone: '9876543210', password: '12', lang: 'hi' });
  assert.equal(badPw.status, 400);

  const wReg = await call('POST', '/api/auth/register', { role: 'worker', name: 'Ravi', phone: '9876543210', password: 'pass123', lang: 'hi', method: 'voice' });
  assert.equal(wReg.status, 201);
  assert.equal(wReg.data.role, 'worker');
  assert.equal(wReg.data.lang, 'hi');
  assert.equal(wReg.data.passwordHash, undefined);

  const dupReg = await call('POST', '/api/auth/register', { role: 'worker', name: 'Ravi', phone: '9876543210', password: 'pass123' });
  assert.equal(dupReg.status, 409);

  const wrongLogin = await call('POST', '/api/auth/login', { role: 'worker', phone: '9876543210', password: 'wrong' });
  assert.equal(wrongLogin.status, 401);

  const w = await call('POST', '/api/auth/login', { role: 'worker', phone: '9876543210', password: 'pass123', lang: 'hi' });
  assert.equal(w.status, 200);
  assert.equal(w.data.id, wReg.data.id);

  const ttsEmpty = await call('POST', '/api/auth/tts', { text: '', lang: 'hi' });
  assert.equal(ttsEmpty.status, 400);

  const msgs = await call('GET', `/api/messages?userId=${w.data.id}`);
  assert.equal(msgs.data.messages.length, 1);

  // 2. Hindi skill keyword + step-by-step onboarding
  await call('POST', '/api/chat', { userId: w.data.id, message: 'मैं प्लंबर हूँ', lang: 'hi' });
  await call('POST', '/api/chat', { userId: w.data.id, message: 'Pune' });
  const saved = await call('POST', '/api/chat', { userId: w.data.id, message: '5 साल' });
  assert.equal(saved.data.profile.skill, 'plumber');
  assert.equal(saved.data.profile.experience, '5');
  assert.equal(saved.data.chatStep, 'done');

  // 3. Employer registration & job posting with capacity=1
  const e = await call('POST', '/api/auth/register', { role: 'employer', name: 'Asha Hotel', phone: '9000000001', password: 'emp123' });
  assert.equal(e.status, 201);
  const job = await call('POST', '/api/jobs', { userId: e.data.id, title: 'Fix pipes', skill: 'plumber', area: 'Pune Camp', pay: 'Rs 600', payType: 'day', slots: 1 });
  assert.equal(job.status, 201);
  assert.equal(job.data.slots, 1);

  // 4. Voice search & booking in Hindi
  const jobs = await call('POST', '/api/chat', { userId: w.data.id, message: 'काम दिखाओ' });
  assert.match(jobs.data.reply, /Fix pipes/);

  const booked = await call('POST', '/api/chat', { userId: w.data.id, message: 'बुक 1' });
  assert.equal(booked.data.action.type, 'booked');

  // Duplicate booking blocked (409)
  const dup = await call('POST', '/api/bookings', { userId: w.data.id, jobId: job.data.id });
  assert.equal(dup.status, 409);

  // Second worker blocked because slots=1 is full (400)
  const w2 = await call('POST', '/api/auth/register', { role: 'worker', name: 'Mohan', phone: '9876543211', password: 'mohan123' });
  assert.equal(w2.status, 201);
  const full = await call('POST', '/api/bookings', { userId: w2.data.id, jobId: job.data.id });
  assert.equal(full.status, 400);

  // 5. Voice navigation & language switch
  const nav = await call('POST', '/api/chat', { userId: w.data.id, message: 'मेरी बुकिंग खोलो' });
  assert.equal(nav.data.action.type, 'navigate');
  assert.equal(nav.data.action.tab, 'bookings');

  const sw = await call('POST', '/api/chat', { userId: w.data.id, message: 'english' });
  assert.equal(sw.data.action.type, 'set_lang');
  assert.equal(sw.data.action.lang, 'en');

  // 6. Employer accepts & completes booking with 5-star rating
  const eb = await call('GET', `/api/bookings?userId=${e.data.id}`);
  assert.equal(eb.data.bookings.length, 1);
  const bId = eb.data.bookings[0].id;

  const acc = await call('POST', `/api/bookings/${bId}/status`, { userId: e.data.id, status: 'accepted' });
  assert.equal(acc.data.status, 'accepted');

  const comp = await call('POST', `/api/bookings/${bId}/status`, { userId: e.data.id, status: 'completed', rating: 5 });
  assert.equal(comp.data.status, 'completed');
  assert.equal(comp.data.rating, 5);
  assert.equal(comp.data.worker.rating, 5);
  assert.equal(comp.data.worker.completedJobs, 1);

  // Completed booking cannot be cancelled by worker
  const cancelComp = await call('DELETE', `/api/bookings/${bId}?userId=${w.data.id}`);
  assert.equal(cancelComp.status, 400);

  // 7. Employer worker-directory
  const dir = await call('GET', `/api/workers?userId=${e.data.id}&skill=plumber`);
  assert.equal(dir.status, 200);
  assert.equal(dir.data.workers.length, 1);
  assert.equal(dir.data.workers[0].rating, 5);

  // 8. One-shot profile extraction in chat
  const w3 = await call('POST', '/api/auth/register', { role: 'worker', name: 'Karthik', phone: '9876543212', password: 'kar123', lang: 'en' });
  const oneShot = await call('POST', '/api/chat', { userId: w3.data.id, message: 'I am electrician in Pune with 4 years experience' });
  assert.equal(oneShot.data.chatStep, 'done');
  assert.equal(oneShot.data.profile.skill, 'electrician');
  assert.equal(oneShot.data.profile.area, 'Pune');
  assert.equal(oneShot.data.profile.experience, '4');

  // 9. Profile validation & close job & favicon
  const pf = await call('PUT', '/api/profile', { userId: w.data.id, skill: 'plumber', area: 'Pune', experience: '6 yrs' });
  assert.equal(pf.data.profile.experience, '6');

  const closed = await call('POST', `/api/jobs/${job.data.id}/close`, { userId: e.data.id });
  assert.equal(closed.data.status, 'closed');

  const fav = await fetch(BASE + '/favicon.ico');
  assert.equal(fav.status, 204);

  // 10. Kannada language NLU + employerPhone on jobView
  const kw = await call('POST', '/api/auth/register', { role: 'worker', name: 'Raju', phone: '9988776655', password: 'raju123', lang: 'kn', method: 'voice' });
  assert.equal(kw.status, 201);
  assert.equal(kw.data.lang, 'kn');
  const kJob = await call('POST', '/api/jobs', { userId: e.data.id, title: 'Wiring fix', skill: 'electrician', area: 'Bengaluru', pay: 'Rs 750' });
  assert.equal(kJob.data.employerPhone, '9000000001');
  await call('POST', '/api/chat', { userId: kw.data.id, message: 'ಎಲೆಕ್ಟ್ರಿಷಿಯನ್' });
  await call('POST', '/api/chat', { userId: kw.data.id, message: 'Bengaluru' });
  const kSaved = await call('POST', '/api/chat', { userId: kw.data.id, message: '3 ವರ್ಷ' });
  assert.equal(kSaved.data.profile.skill, 'electrician');
  assert.match(kSaved.data.reply, /Wiring fix/);
  const kBooked = await call('POST', '/api/chat', { userId: kw.data.id, message: 'ಬುಕ್ 1' });
  assert.equal(kBooked.data.action.type, 'booked');

  // 11. Voice call, whatsapp, back, and filter_jobs actions
  const vCall = await call('POST', '/api/chat', { userId: kw.data.id, message: 'call employer' });
  assert.equal(vCall.data.action.type, 'call');
  assert.equal(vCall.data.action.phone, '9000000001');

  const vWa = await call('POST', '/api/chat', { userId: kw.data.id, message: 'whatsapp employer' });
  assert.equal(vWa.data.action.type, 'whatsapp');

  const vBack = await call('POST', '/api/chat', { userId: kw.data.id, message: 'go back' });
  assert.equal(vBack.data.action.type, 'back');

  await call('POST', '/api/jobs', { userId: e.data.id, title: 'Bathroom pipe fix', skill: 'plumber', area: 'Bengaluru', pay: 'Rs 650' });
  const vFilter = await call('POST', '/api/chat', { userId: kw.data.id, message: 'plumber jobs' });
  assert.equal(vFilter.data.action.type, 'filter_jobs');
  assert.equal(vFilter.data.action.skill, 'plumber');
  assert.match(vFilter.data.reply, /Bathroom pipe fix/);

  // 12. HeyKoala SDK serving, token fallback on localhost, webhook & LLM tools
  const sdk = await fetch(BASE + '/vendor/heykoala.js');
  assert.equal(sdk.status, 200);

  const tok = await call('POST', '/api/heykoala/token', { userId: kw.data.id, lang: 'en' });
  assert.equal(tok.status, 200);
  assert.equal(tok.data.available, false);

  const badHook = await call('POST', '/api/heykoala/webhook', { metadata: { userId: kw.data.id, lang: 'en' } });
  assert.equal(badHook.status, 401);
  const hook = await webhook(kw.data.id);
  assert.equal(hook.status, 200);
  assert.equal(hook.data.stt_config.provider, 'sarvam');
  assert.equal(hook.data.llm_config.config.model, 'gemini-3.1-flash-lite');
  assert.equal(hook.data.tts_config.config.model, 'bulbul:v3');
  assert.equal(hook.data.vad_config.activation_threshold, 0.65);
  assert.equal(hook.data.tools.length, 10);

  const kwTools = hook.data.tools[0].headers;
  assert.equal(kwTools['x-tool-user'], kw.data.id);
  const unauthTool = await call('GET', `/api/heykoala/tools/status?userId=${kw.data.id}`);
  assert.equal(unauthTool.status, 401);

  const tJobs = await tool(kwTools, 'GET', `/api/heykoala/tools/jobs?userId=${kw.data.id}&skill=plumber`);
  assert.equal(tJobs.status, 200);
  assert.equal(tJobs.data.jobs.length, 1);

  const tUi = await tool(kwTools, 'POST', '/api/heykoala/tools/ui', { userId: kw.data.id, action: 'navigate', tab: 'bookings' });
  assert.equal(tUi.status, 200);

  // 13. Vercel polling queue, call_event_webhook, smart book_job by title, and api/index.js export
  const poll1 = await call('GET', `/api/events/poll?userId=${kw.data.id}`);
  assert.equal(poll1.status, 200);
  assert.ok(poll1.data.events.some((ev) => ev.type === 'navigate' && ev.tab === 'bookings'));

  const pollEmpty = await call('GET', `/api/events/poll?userId=${kw.data.id}`);
  assert.equal(pollEmpty.data.events.length, 0);

  assert.equal(typeof hook.data.call_event_webhook.webhook_url, 'string');
  const ce = await call('POST', '/api/heykoala/events', { event: 'room_finished', participant_identity: kw.data.id });
  assert.equal(ce.status, 200);

  const tBook = await tool(kwTools, 'POST', '/api/heykoala/tools/book', { userId: kw.data.id, jobId: 'Bathroom pipe' });
  assert.equal(tBook.status, 200);

  assert.equal(typeof require('../api/index.js'), 'function');

  // 14. Employer reopen job, invite worker, worker accepts offer, and webhook announces invite
  const reopened = await call('POST', `/api/jobs/${job.data.id}/reopen`, { userId: e.data.id });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.data.status, 'open');

  const invJob = await call('POST', '/api/jobs', { userId: e.data.id, title: 'Shop painting', skill: 'painter', area: 'Pune', pay: 'Rs 800', slots: 2 });
  assert.equal(invJob.status, 201);

  const inv = await call('POST', `/api/jobs/${invJob.data.id}/invite`, { userId: e.data.id, workerId: w2.data.id });
  assert.equal(inv.status, 201);
  assert.equal(inv.data.status, 'invited');

  const dupInv = await call('POST', `/api/jobs/${invJob.data.id}/invite`, { userId: e.data.id, workerId: w2.data.id });
  assert.equal(dupInv.status, 409);

  const invHook = await webhook(w2.data.id);
  assert.match(invHook.data.first_message, /invited you/);

  const accOffer = await call('POST', `/api/bookings/${inv.data.id}/accept`, { userId: w2.data.id });
  assert.equal(accOffer.status, 200);
  assert.equal(accOffer.data.status, 'accepted');

  // 15. Live screen-state sync + Employer HeyKoala webhook & tools + voice accept_offer
  const scW = await call('POST', '/api/screen-state', {
    userId: kw.data.id,
    role: 'worker',
    screen: {
      tab: 'jobs',
      pageTitle: 'Find Work',
      filters: { skill: 'plumber', area: 'Bengaluru' },
      visibleItems: [{ index: 1, type: 'job', id: kJob.data.id, title: kJob.data.title }],
      summary: 'Worker viewing Find Work in Bengaluru.',
    },
  });
  assert.equal(scW.status, 200);

  const tScreen = await tool(kwTools, 'GET', `/api/heykoala/tools/screen?userId=${kw.data.id}`);
  assert.equal(tScreen.status, 200);
  assert.equal(tScreen.data.screen.tab, 'jobs');
  assert.equal(tScreen.data.screen.visibleItems[0].id, kJob.data.id);

  const scEmp = await call('POST', '/api/screen-state', {
    userId: e.data.id,
    role: 'employer',
    screen: {
      tab: 'workers',
      pageTitle: 'Workers',
      visibleItems: [{ index: 1, type: 'worker', id: w3.data.id, name: w3.data.name }],
      summary: 'Employer viewing Karthik on Workers directory.',
    },
  });
  assert.equal(scEmp.status, 200);

  const empHook = await webhook(e.data.id);
  assert.equal(empHook.status, 200);
  assert.equal(empHook.data.tools.length, 8);
  const empTools = empHook.data.tools[0].headers;
  assert.match(empHook.data.system_prompt, /Employer viewing Karthik/);
  assert.match(empHook.data.first_message, /Asha Hotel/);

  // A worker's tool secret cannot act for the employer, even if the LLM passes the employer's id
  const crossTool = await tool(kwTools, 'POST', '/api/heykoala/tools/post-job', { userId: e.data.id, title: 'x', area: 'y', pay: '1' });
  assert.equal(crossTool.status, 401);

  const tInv = await tool(empTools, 'POST', '/api/heykoala/tools/invite', { userId: e.data.id, workerId: '1', jobId: invJob.data.id });
  assert.equal(tInv.status, 200);
  assert.equal(tInv.data.booking.status, 'invited');

  const w3Tools = (await webhook(w3.data.id)).data.tools[0].headers;
  const tAcc = await tool(w3Tools, 'POST', '/api/heykoala/tools/accept', { userId: w3.data.id });
  assert.equal(tAcc.status, 200);
  assert.equal(tAcc.data.booking.status, 'accepted');

  // 16. Guest single-LLM Voice Login with password (webhook + login-register + login-signin + no-store headers)
  const appJsRes = await fetch(BASE + '/app.js');
  assert.equal(appJsRes.status, 200);
  assert.match(appJsRes.headers.get('cache-control') || '', /no-store/);

  const guestId = 'guest-test123';
  await call('POST', '/api/screen-state', { userId: guestId, lang: 'en', screen: { tab: 'voiceKyc', summary: 'Voice login screen' } });
  const loginHook = await webhook(guestId, { mode: 'login' });
  assert.equal(loginHook.status, 200);
  assert.equal(loginHook.data.tools.length, 3);
  assert.match(loginHook.data.first_message, /password/i);

  const guestTools = loginHook.data.tools[0].headers;
  const lRegRes = await tool(guestTools, 'POST', '/api/heykoala/tools/login-register', { guestId, name: 'Meena', phone: '9888777666', password: 'meena123', lang: 'en' });
  assert.equal(lRegRes.status, 200);
  const lReg = lRegRes.data;
  assert.equal(lReg.user.name, 'Meena');
  assert.equal(lReg.user.kycMethod, 'voice');
  assert.equal(lReg.user.token, undefined); // the session token only goes to the browser, never to the LLM

  const guest2Tools = (await webhook('guest-test456', { mode: 'login' })).data.tools[0].headers;
  const lSignRes = await tool(guest2Tools, 'POST', '/api/heykoala/tools/login-signin', { guestId: 'guest-test456', phone: '9888777666', password: 'meena123' });
  assert.equal(lSignRes.status, 200);
  assert.equal(lSignRes.data.user.id, lReg.user.id);

  const guestPoll = await call('GET', `/api/events/poll?userId=${guestId}`);
  assert.equal(guestPoll.status, 200);
  const loggedIn = guestPoll.data.events.find((ev) => ev.type === 'voice_logged_in');
  assert.equal(loggedIn.user.name, 'Meena');
  assert.ok(loggedIn.user.token);

  // 17. Karya Score calculation, rehire bonus, penalties, and DB persistence
  const ksW = await call('POST', '/api/auth/register', { role: 'worker', name: 'KaryaTester', phone: '9777666555', password: 'test123' });
  assert.equal(ksW.status, 201);
  assert.equal(ksW.data.karyaScore, 3);

  const ksJob1 = await call('POST', '/api/jobs', { userId: e.data.id, title: 'Fan install', skill: 'electrician', area: 'Pune', pay: 'Rs 700', slots: 2 });
  const ksBk1 = await call('POST', '/api/bookings', { userId: ksW.data.id, jobId: ksJob1.data.id });
  const ksDone1 = await call('POST', `/api/bookings/${ksBk1.data.id}/status`, {
    userId: e.data.id, status: 'completed', rating: 5, onTime: true, paymentConfirmed: true, photoAccepted: true,
  });
  assert.equal(ksDone1.status, 200);
  assert.equal(ksDone1.data.worker.karyaScore, 3.5);

  // Rehire (+0.10) then no_show (-0.20) -> 3.40
  const ksJob2 = await call('POST', '/api/jobs', { userId: e.data.id, title: 'Switch fix', skill: 'electrician', area: 'Pune', pay: 'Rs 500' });
  const ksBk2 = await call('POST', '/api/bookings', { userId: ksW.data.id, jobId: ksJob2.data.id });
  const ksAcc2 = await call('POST', `/api/bookings/${ksBk2.data.id}/status`, { userId: e.data.id, status: 'accepted' });
  assert.equal(ksAcc2.data.worker.karyaScore, 3.6);
  const ksNoShow = await call('POST', `/api/bookings/${ksBk2.data.id}/status`, { userId: e.data.id, status: 'no_show' });
  assert.equal(ksNoShow.data.worker.karyaScore, 3.4);

  // Disputed (-0.30) + invalidEvidence (-0.50) + completed (+0.20) + rehire (+0.10) -> 2.90
  const ksJob3 = await call('POST', '/api/jobs', { userId: e.data.id, title: 'Meter check', skill: 'electrician', area: 'Pune', pay: 'Rs 600' });
  const ksBk3 = await call('POST', '/api/bookings', { userId: ksW.data.id, jobId: ksJob3.data.id });
  const ksDone3 = await call('POST', `/api/bookings/${ksBk3.data.id}/status`, {
    userId: e.data.id, status: 'completed', rating: 2, disputed: true, invalidEvidence: true,
  });
  assert.equal(ksDone3.data.worker.karyaScore, 2.9);

  const ksDash = await call('GET', `/api/dashboard?userId=${ksW.data.id}`);
  assert.equal(ksDash.data.user.karyaScore, 2.9);
  assert.equal(ksDash.data.user.karyaStats.rehires, 2);

  // 18. Worker marks work done -> auto-sends confirmation alert to employer -> employer confirms -> saves completedHistory + updates Karya Score
  const ksJob4 = await call('POST', '/api/jobs', { userId: e.data.id, title: 'AC wiring check', skill: 'electrician', area: 'Pune', pay: 'Rs 900' });
  const ksBk4 = await call('POST', '/api/bookings', { userId: ksW.data.id, jobId: ksJob4.data.id });
  await call('POST', `/api/bookings/${ksBk4.data.id}/status`, { userId: e.data.id, status: 'accepted' });

  const wDoneRes = await call('POST', `/api/bookings/${ksBk4.data.id}/worker-done`, { userId: ksW.data.id });
  assert.equal(wDoneRes.status, 200);
  assert.equal(wDoneRes.data.booking.status, 'completion_requested');

  const empPoll = await call('GET', `/api/events/poll?userId=${e.data.id}`);
  assert.ok(empPoll.data.events.some((ev) => ev.type === 'worker_done' && /AC wiring check/.test(ev.message)));

  const ksDone4 = await call('POST', `/api/bookings/${ksBk4.data.id}/status`, {
    userId: e.data.id, status: 'completed', rating: 5, review: 'Great job', onTime: true, paymentConfirmed: true,
  });
  assert.equal(ksDone4.status, 200);
  assert.equal(ksDone4.data.worker.karyaScore, 3.45);

  const ksDashAfter = await call('GET', `/api/dashboard?userId=${ksW.data.id}`);
  assert.ok(ksDashAfter.data.user.completedHistory.some((h) => h.bookingId === ksBk4.data.id && h.title === 'AC wiring check' && h.rating === 5));

  // 19. Skills section (YouTube lessons + AI Coach + Karya Score boost)
  const skLessons = await call('GET', `/api/skills/lessons?userId=${ksW.data.id}&skill=electrician`);
  assert.equal(skLessons.status, 200);
  assert.ok(skLessons.data.lessons.length >= 2);

  const skDone = await call('POST', '/api/skills/complete', { userId: ksW.data.id, lessonId: 'elec-safety', method: 'youtube' });
  assert.equal(skDone.status, 200);
  assert.equal(skDone.data.addedPoints, 0.05);
  assert.equal(skDone.data.karyaScore, 3.5);

  const skCoach = await call('POST', '/api/skills/ai-coach', { userId: ksW.data.id, skill: 'electrician', question: 'How to test MCB safely?' });
  assert.equal(skCoach.status, 200);
  assert.ok(skCoach.data.reply.length > 10);
});
