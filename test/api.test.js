'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const PORT = 3917;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = path.join(os.tmpdir(), `kaamsetu-test-${process.pid}.json`);
let proc;

async function call(method, url, body) {
  const res = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}

before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'lib', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_FILE: DATA, GEMINI_API_KEY: '', HEYKOALA_API_KEY: '' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try { await fetch(BASE + '/api/jobs'); return; }
    catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});

after(() => {
  if (proc) proc.kill();
  fs.rmSync(DATA, { force: true });
});

test('OTP login, multilingual voice NLU, bookings, ratings, and worker directory', async () => {
  // 1. 4-digit Demo OTP login for worker
  const otpReq = await call('POST', '/api/auth/request-otp', { role: 'worker', name: 'Ravi', phone: '9876543210', lang: 'hi' });
  assert.equal(otpReq.status, 200);
  assert.match(otpReq.data.demoOtp, /^\d{4}$/);

  const badOtp = await call('POST', '/api/auth/verify-otp', { role: 'worker', name: 'Ravi', phone: '9876543210', otp: '0000' });
  assert.equal(badOtp.status, 401);

  const w = await call('POST', '/api/auth/verify-otp', { role: 'worker', name: 'Ravi', phone: '9876543210', otp: otpReq.data.demoOtp, lang: 'hi', method: 'voice' });
  assert.equal(w.status, 200);
  assert.equal(w.data.role, 'worker');
  assert.equal(w.data.lang, 'hi');
  assert.equal(w.data.kycVerified, true);
  assert.equal(w.data.kycMethod, 'voice');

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

  // 3. Employer login & job posting with capacity=1
  const e = await call('POST', '/api/login', { role: 'employer', name: 'Asha Hotel', phone: '9000000001' });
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
  const w2 = await call('POST', '/api/login', { role: 'worker', name: 'Mohan', phone: '9876543211' });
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
  const w3 = await call('POST', '/api/login', { role: 'worker', name: 'Karthik', phone: '9876543212', lang: 'en' });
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
  const knOtp = await call('POST', '/api/auth/request-otp', { role: 'worker', name: 'Raju', phone: '9988776655', lang: 'kn' });
  const kw = await call('POST', '/api/auth/verify-otp', { role: 'worker', name: 'Raju', phone: '9988776655', otp: knOtp.data.demoOtp, lang: 'kn', method: 'voice' });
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

  const hook = await call('POST', '/api/heykoala/webhook', { metadata: { userId: kw.data.id, lang: 'en' } });
  assert.equal(hook.status, 200);
  assert.equal(hook.data.stt_config.provider, 'sarvam');
  assert.equal(hook.data.llm_config.config.model, 'gemini-3.1-flash-lite');
  assert.equal(hook.data.tts_config.config.model, 'bulbul:v3');
  assert.equal(hook.data.vad_config.activation_threshold, 0.65);
  assert.equal(hook.data.tools.length, 8);

  const toolSecret = hook.data.tools[0].headers['x-tool-secret'];
  const unauthTool = await call('GET', `/api/heykoala/tools/status?userId=${kw.data.id}`);
  assert.equal(unauthTool.status, 401);

  const tJobsRes = await fetch(`${BASE}/api/heykoala/tools/jobs?userId=${kw.data.id}&skill=plumber`, {
    headers: { 'x-tool-secret': toolSecret },
  });
  assert.equal(tJobsRes.status, 200);
  const tJobs = await tJobsRes.json();
  assert.equal(tJobs.jobs.length, 1);

  const tUiRes = await fetch(`${BASE}/api/heykoala/tools/ui`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tool-secret': toolSecret },
    body: JSON.stringify({ userId: kw.data.id, action: 'navigate', tab: 'bookings' }),
  });
  assert.equal(tUiRes.status, 200);

  // 13. Vercel polling queue, call_event_webhook, smart book_job by title, and api/index.js export
  const poll1 = await call('GET', `/api/events/poll?userId=${kw.data.id}`);
  assert.equal(poll1.status, 200);
  assert.ok(poll1.data.events.some((ev) => ev.type === 'navigate' && ev.tab === 'bookings'));

  const pollEmpty = await call('GET', `/api/events/poll?userId=${kw.data.id}`);
  assert.equal(pollEmpty.data.events.length, 0);

  assert.equal(typeof hook.data.call_event_webhook.webhook_url, 'string');
  const ce = await call('POST', '/api/heykoala/events', { event: 'room_finished', participant_identity: kw.data.id });
  assert.equal(ce.status, 200);

  const tBookRes = await fetch(`${BASE}/api/heykoala/tools/book`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tool-secret': toolSecret },
    body: JSON.stringify({ userId: kw.data.id, jobId: 'Bathroom pipe' }),
  });
  assert.equal(tBookRes.status, 200);

  // Stateless otpToken check
  assert.ok(otpReq.data.otpToken);
  const sOtpReq = await call('POST', '/api/auth/request-otp', { role: 'worker', name: 'Stateless', phone: '9123456789', lang: 'en' });
  const sOtpVer = await call('POST', '/api/auth/verify-otp', { role: 'worker', name: 'Stateless', phone: '9123456789', otp: sOtpReq.data.demoOtp, otpToken: sOtpReq.data.otpToken });
  assert.equal(sOtpVer.status, 200);
  assert.equal(sOtpVer.data.kycVerified, true);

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

  const invHook = await call('POST', '/api/heykoala/webhook', { metadata: { userId: w2.data.id, lang: 'en' } });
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

  const tScreenRes = await fetch(`${BASE}/api/heykoala/tools/screen?userId=${kw.data.id}`, {
    headers: { 'x-tool-secret': toolSecret },
  });
  assert.equal(tScreenRes.status, 200);
  const tScreen = await tScreenRes.json();
  assert.equal(tScreen.screen.tab, 'jobs');
  assert.equal(tScreen.screen.visibleItems[0].id, kJob.data.id);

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

  const empHook = await call('POST', '/api/heykoala/webhook', { metadata: { userId: e.data.id, lang: 'en' } });
  assert.equal(empHook.status, 200);
  assert.equal(empHook.data.tools.length, 7);
  assert.match(empHook.data.system_prompt, /Employer viewing Karthik/);
  assert.match(empHook.data.first_message, /Asha Hotel/);

  const tInvRes = await fetch(`${BASE}/api/heykoala/tools/invite`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tool-secret': toolSecret },
    body: JSON.stringify({ userId: e.data.id, workerId: '1', jobId: invJob.data.id }),
  });
  assert.equal(tInvRes.status, 200);
  const tInv = await tInvRes.json();
  assert.equal(tInv.booking.status, 'invited');

  const tAccRes = await fetch(`${BASE}/api/heykoala/tools/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tool-secret': toolSecret },
    body: JSON.stringify({ userId: w3.data.id }),
  });
  assert.equal(tAccRes.status, 200);
  const tAcc = await tAccRes.json();
  assert.equal(tAcc.booking.status, 'accepted');

  // 16. Guest single-LLM Voice Login (webhook + request_login_otp + verify_login_otp + no-store headers)
  const appJsRes = await fetch(BASE + '/app.js');
  assert.equal(appJsRes.status, 200);
  assert.match(appJsRes.headers.get('cache-control') || '', /no-store/);

  const guestId = 'guest-test123';
  await call('POST', '/api/screen-state', { userId: guestId, lang: 'en', screen: { tab: 'voiceKyc', summary: 'Voice login screen' } });
  const loginHook = await call('POST', '/api/heykoala/webhook', { metadata: { userId: guestId, mode: 'login', lang: 'en' } });
  assert.equal(loginHook.status, 200);
  assert.equal(loginHook.data.tools.length, 3);
  assert.match(loginHook.data.first_message, /full name/i);

  const lOtpRes = await fetch(`${BASE}/api/heykoala/tools/login-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tool-secret': toolSecret },
    body: JSON.stringify({ guestId, name: 'Meena', phone: '9888777666', lang: 'en' }),
  });
  assert.equal(lOtpRes.status, 200);
  const lOtp = await lOtpRes.json();
  assert.match(lOtp.demoOtp, /^\d{4}$/);

  const lVerRes = await fetch(`${BASE}/api/heykoala/tools/login-verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tool-secret': toolSecret },
    body: JSON.stringify({ guestId, otp: lOtp.demoOtp }),
  });
  assert.equal(lVerRes.status, 200);
  const lVer = await lVerRes.json();
  assert.equal(lVer.user.name, 'Meena');
  assert.equal(lVer.user.kycMethod, 'voice');

  const guestPoll = await call('GET', `/api/events/poll?userId=${guestId}`);
  assert.equal(guestPoll.status, 200);
  assert.ok(guestPoll.data.events.some((ev) => ev.type === 'kyc_progress' && ev.demoOtp === lOtp.demoOtp));
  assert.ok(guestPoll.data.events.some((ev) => ev.type === 'voice_logged_in' && ev.user.name === 'Meena'));

  // 17. Firebase auth endpoint rejects missing role/name/idToken cleanly
  const fbBadRole = await call('POST', '/api/auth/firebase', { role: 'admin', name: 'Test', idToken: 'fake' });
  assert.equal(fbBadRole.status, 400);
  const fbNoToken = await call('POST', '/api/auth/firebase', { role: 'worker', name: 'Test', idToken: '' });
  assert.equal(fbNoToken.status, 401);
});
