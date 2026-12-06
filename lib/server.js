#!/usr/bin/env node
'use strict';
// KaryaSaathi: dependency-free server for local workers & employers.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');

// Load .env if present (without overriding existing process.env)
try {
  const envPath = path.join(__dirname, '..', '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  }
} catch {}

const IS_VERCEL = Boolean(process.env.VERCEL);
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DEFAULT_DATA_FILE = IS_VERCEL ? '/tmp/karyasaathi-data.json' : path.join(__dirname, '..', 'data.json');
const DATA_FILE = process.env.DATA_FILE || DEFAULT_DATA_FILE;
const KV_URL = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const PUBLIC = path.join(__dirname, '..', 'public');
const SKILLS = [
  'electrician', 'plumber', 'carpenter', 'painter', 'driver', 'cook',
  'mason', 'tailor', 'cleaner', 'mechanic', 'gardener', 'other',
];
const LANGS = ['en', 'hi', 'mr', 'ta', 'kn'];
const LANG_BCP47 = { en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN', ta: 'ta-IN', kn: 'kn-IN' };
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

const SKILL_KEYWORDS = {
  electrician: ['electrician', 'electric', 'wiring', 'fan', 'light', 'bijli', 'बिजली', 'इलेक्ट्रीशियन', 'इलेक्ट्रिशियन', 'வீட்டு மின்சாரம்', 'எலக்ட்ரீஷியன்', 'மின்சார', 'ಎಲೆಕ್ಟ್ರಿಷಿಯನ್', 'ವಿದ್ಯುತ್'],
  plumber: ['plumber', 'plumbing', 'pipe', 'tap', 'water', 'nal', 'नल', 'प्लंबर', 'पाइप', 'प्लम्बर', 'பிளம்பர்', 'குழாய்', 'ಪ್ಲಂಬರ್', 'ನಳ', 'ಪೈಪ್'],
  carpenter: ['carpenter', 'wood', 'furniture', 'door', 'sutar', 'badhai', 'बढ़ई', 'सुतार', 'कारपेंटर', 'लकड़ी', 'தச்சர்', 'மரவேலை', 'ಬಡಗಿ', 'ಮರದ'],
  painter: ['painter', 'paint', 'wall', 'colour', 'color', 'rang', 'पेंटर', 'रंग', 'रंगारी', 'पेंट', 'பெயிண்டர்', 'வண்ணம்', 'ಪೇಂಟರ್', 'ಬಣ್ಣ'],
  driver: ['driver', 'drive', 'car', 'auto', 'truck', 'delivery', 'gadi', 'ड्राइवर', 'गाड़ी', 'चालक', 'ஓட்டுநர்', 'டிரைவர்', 'ಡ್ರೈವರ್', 'ಚಾಲಕ'],
  cook: ['cook', 'cooking', 'chef', 'kitchen', 'food', 'khana', 'rasoi', 'रसोइया', 'खाना', 'स्वयंपाकी', 'कुक', 'சமையல்', 'சமையல்காரர்', 'ಅಡುಗೆ'],
  mason: ['mason', 'brick', 'cement', 'tiles', 'construction', 'mistri', 'rajmistri', 'गवंडी', 'मिस्त्री', 'राजमिस्त्री', 'बांधकाम', 'கொத்தனார்', 'மேஸ்திரி', 'ಮೇಸ್ತ್ರಿ', 'ಗಾರೆ'],
  tailor: ['tailor', 'stitch', 'sewing', 'clothes', 'darzi', 'shimpi', 'दर्जी', 'शिंपी', 'सिलाई', 'தையல்காரர்', 'தையல்', 'ಟೈಲರ್', 'ದರ್ಜಿ'],
  cleaner: ['cleaner', 'clean', 'maid', 'housekeeping', 'wash', 'safai', 'झाड़ू', 'सफाई', 'स्वच्छता', 'क्लीनर', 'சுத்தம்', 'துப்புரவு', 'ಸ್ವಚ್ಛತೆ', 'ಕ್ಲೀನರ್'],
  mechanic: ['mechanic', 'repair', 'bike', 'garage', 'ac', 'fridge', 'मैकेनिक', 'रिपेयर', 'मेकॅनिक', 'दुरुस्ती', 'மெக்கானிக்', 'பழுது', 'ಮೆಕ್ಯಾನಿಕ್', 'ರಿಪೇರಿ'],
  gardener: ['gardener', 'garden', 'plant', 'lawn', 'mali', 'माली', 'बगीचा', 'माळी', 'தோட்டக்காரர்', 'ತೋಟಗಾರ', 'ಮಾಲಿ'],
};

const BOT_TEXT = {
  en: {
    welcome: (n) => `Hello ${n}! Tap the mic and tell me what work you do. For example: electrician, plumber, driver, or cook.`,
    askSkill: 'What work do you do? Say or tap a skill like electrician, plumber, or driver.',
    gotSkillAskArea: (s) => `Got it: ${s}. Which area or city do you work in?`,
    askExp: 'How many years of experience do you have? Say a number like 3.',
    saved: (p) => `Profile saved: ${p.skill} in ${p.area}, ${p.experience} years experience.`,
    noJobs: 'No open jobs match your profile right now. Try "jobs" again soon or open Find Work.',
    jobsHeader: 'Jobs near you:',
    jobsFooter: 'Say "book 1" (or tap Book #1) to book the first job.',
    bookNotFound: 'Please say "jobs" first, then say "book 1" to book a job.',
    booked: (j) => `Booked "${j.title}" in ${j.area}. The employer can now call you!`,
    reset: 'Okay, let us start again. What work do you do?',
    help: 'Say "jobs" to hear work near you, "book 1" to book the first job, or "reset" to update your profile.',
    navJobs: 'Opening Find Work so you can see all jobs.',
    navBookings: 'Opening My Bookings.',
    navProfile: 'Opening your Profile.',
    navHome: 'Going back Home.',
    cancelled: 'Cancelled your latest booking.',
    noBookingToCancel: 'You have no active booking to cancel.',
    langChanged: 'Language switched to English.',
    goingBack: 'Going back.',
    calling: (n) => `Calling ${n}.`,
    whatsapp: (n) => `Opening WhatsApp for ${n}.`,
    noEmployer: 'Book a job or view jobs first so I know which employer to contact.',
    updated: (k, v) => `Updated your ${k} to ${v}.`,
  },
  hi: {
    welcome: (n) => `नमस्ते ${n}! माइक दबाकर बताएं आप क्या काम करते हैं। जैसे: बिजली, प्लंबर, ड्राइवर या खाना बनाना।`,
    askSkill: 'आप क्या काम करते हैं? बोलें या चुनें: बिजली, प्लंबर, ड्राइवर, पेंटर।',
    gotSkillAskArea: (s) => `ठीक है: ${s}। आप किस इलाके या शहर में काम करते हैं?`,
    askExp: 'आपको कितने साल का अनुभव है? कोई नंबर बोलें, जैसे 3।',
    saved: (p) => `आपकी प्रोफ़ाइल बन गई: ${p.skill}, ${p.area}, ${p.experience} साल का अनुभव।`,
    noJobs: 'अभी आपके लिए कोई खाली काम नहीं मिला। थोड़ी देर बाद फिर पूछें।',
    jobsHeader: 'आपके पास के काम:',
    jobsFooter: 'पहला काम बुक करने के लिए "बुक 1" बोलें या Book #1 दबाएं।',
    bookNotFound: 'पहले "काम दिखाओ" बोलें, फिर "बुक 1" कहें।',
    booked: (j) => `"${j.title}" (${j.area}) बुक हो गया! मालिक अब आपको फोन कर सकते हैं।`,
    reset: 'ठीक है, फिर से शुरू करते हैं। आप क्या काम करते हैं?',
    help: 'काम देखने के लिए "काम दिखाओ", बुक करने के लिए "बुक 1", या बदलने के लिए "रीसेट" बोलें।',
    navJobs: 'सभी काम की सूची खोल रहा हूँ।',
    navBookings: 'आपकी बुकिंग खोल रहा हूँ।',
    navProfile: 'आपकी प्रोफ़ाइल खोल रहा हूँ।',
    navHome: 'होम पेज पर जा रहा हूँ।',
    cancelled: 'आपकी आखिरी बुकिंग रद्द कर दी गई।',
    noBookingToCancel: 'रद्द करने के लिए कोई बुकिंग नहीं है।',
    langChanged: 'भाषा हिंदी कर दी गई है।',
    goingBack: 'पिछले पेज पर जा रहा हूँ।',
    calling: (n) => `${n} को कॉल कर रहा हूँ।`,
    whatsapp: (n) => `${n} के लिए व्हाट्सएप खोल रहा हूँ।`,
    noEmployer: 'पहले कोई काम देखें या बुक करें, फिर मालिक को कॉल कर पाएंगे।',
    updated: (k, v) => `आपका ${k} बदलकर ${v} कर दिया गया है।`,
  },
  mr: {
    welcome: (n) => `नमस्कार ${n}! माइक दाबून सांगा तुम्ही काय काम करता. जसे: इलेक्ट्रिशियन, प्लंबर, ड्रायव्हर किंवा स्वयंपाकी.`,
    askSkill: 'तुम्ही काय काम करता? बोला किंवा निवडा: इलेक्ट्रिशियन, प्लंबर, सुतार, ड्रायव्हर.',
    gotSkillAskArea: (s) => `समजले: ${s}. तुम्ही कोणत्या भागात किंवा शहरात काम करता?`,
    askExp: 'तुम्हाला किती वर्षांचा अनुभव आहे? संख्या सांगा, जसे 3.',
    saved: (p) => `तुमची प्रोफाइल जतन झाली: ${p.skill}, ${p.area}, ${p.experience} वर्षे अनुभव.`,
    noJobs: 'सध्या तुमच्या जवळ कोणतेही काम उपलब्ध नाही. नंतर पुन्हा तपासा.',
    jobsHeader: 'तुमच्या जवळची कामे:',
    jobsFooter: 'पहिले काम बुक करण्यासाठी "बुक 1" बोला किंवा Book #1 दाबा.',
    bookNotFound: 'आधी "कामे दाखवा" बोला आणि मग "बुक 1" म्हणा.',
    booked: (j) => `"${j.title}" (${j.area}) बुक झाले! मालक आता तुम्हाला फोन करतील.`,
    reset: 'ठीक आहे, पुन्हा सुरू करूया. तुम्ही काय काम करता?',
    help: '"कामे दाखवा", "बुक 1" किंवा प्रोफाइल बदलण्यासाठी "रीसेट" बोला.',
    navJobs: 'सर्व कामे उघडत आहे.',
    navBookings: 'तुमची बुकिंग्ज उघडत आहे.',
    navProfile: 'तुमची प्रोफाइल उघडत आहे.',
    navHome: 'होम पेजवर जात आहे.',
    cancelled: 'तुमची शेवटची बुकिंग रद्द केली आहे.',
    noBookingToCancel: 'रद्द करण्यासाठी कोणतीही बुकिंग नाही.',
    langChanged: 'भाषा मराठी केली आहे.',
    goingBack: 'मागील पानावर जात आहे.',
    calling: (n) => `${n} यांना कॉल करत आहे.`,
    whatsapp: (n) => `${n} साठी व्हाट्सअॅप उघडत आहे.`,
    noEmployer: 'आधी काम पहा किंवा बुक करा, मग मालकाला कॉल करता येईल.',
    updated: (k, v) => `तुमचे ${k} बदलून ${v} केले आहे.`,
  },
  ta: {
    welcome: (n) => `வணக்கம் ${n}! மைக்கை அழுத்தி நீங்கள் என்ன வேலை செய்கிறீர்கள் என்று சொல்லுங்கள். உதாரணம்: எலக்ட்ரீஷியன், பிளம்பர், ஓட்டுநர்.`,
    askSkill: 'நீங்கள் என்ன வேலை செய்கிறீர்கள்? சொல்லுங்கள் அல்லது தேர்வு செய்யுங்கள்.',
    gotSkillAskArea: (s) => `புரிந்தது: ${s}. நீங்கள் எந்த ஊரில் அல்லது பகுதியில் வேலை செய்கிறீர்கள்?`,
    askExp: 'உங்களுக்கு எத்தனை வருட அனுபவம் உள்ளது? 3 போன்ற எண்ணைச் சொல்லுங்கள்.',
    saved: (p) => `உங்கள் சுயவிவரம் சேமிக்கப்பட்டது: ${p.skill}, ${p.area}, ${p.experience} வருடம்.`,
    noJobs: 'உங்கள் பகுதியில் இப்போது வேலைகள் இல்லை. சிறிது நேரம் கழித்து மீண்டும் முயற்சிக்கவும்.',
    jobsHeader: 'அருகிலுள்ள வேலைகள்:',
    jobsFooter: 'முதல் வேலையைப் பதிவு செய்ய "book 1" என்று சொல்லுங்கள்.',
    bookNotFound: 'முதலில் "jobs" என்று சொல்லிப் பிறகு "book 1" சொல்லுங்கள்.',
    booked: (j) => `"${j.title}" (${j.area}) பதிவு செய்யப்பட்டது! முதலாளி உங்களை அழைப்பார்.`,
    reset: 'சரி, மீண்டும் தொடங்கலாம். நீங்கள் என்ன வேலை செய்கிறீர்கள்?',
    help: 'வேலைகளைப் பார்க்க "jobs", பதிவு செய்ய "book 1", மாற்ற "reset" என்று சொல்லுங்கள்.',
    navJobs: 'அனைத்து வேலைகளையும் திறக்கிறேன்.',
    navBookings: 'உங்கள் பதிவுகளைத் திறக்கிறேன்.',
    navProfile: 'உங்கள் சுயவிவரத்தைத் திறக்கிறேன்.',
    navHome: 'முகப்புப் பக்கத்திற்குச் செல்கிறேன்.',
    cancelled: 'உங்கள் கடைசி பதிவு ரத்து செய்யப்பட்டது.',
    noBookingToCancel: 'ரத்து செய்ய பதிவுகள் எதுவும் இல்லை.',
    langChanged: 'மொழி தமிழ் என மாற்றப்பட்டது.',
    goingBack: 'முந்தைய பக்கத்திற்குச் செல்கிறேன்.',
    calling: (n) => `${n} அவர்களை அழைக்கிறேன்.`,
    whatsapp: (n) => `${n} அவர்களுக்கு வாட்ஸ்அப் திறக்கிறேன்.`,
    noEmployer: 'முதலில் வேலை பார்க்கவும் அல்லது பதிவு செய்யவும்.',
    updated: (k, v) => `உங்கள் ${k} ${v} என மாற்றப்பட்டது.`,
  },
  kn: {
    welcome: (n) => `ನಮಸ್ಕಾರ ${n}! ಕಾರ್ಯಸಾಥಿಗೆ ಸ್ವಾಗತ. ಮೈಕ್ ಒತ್ತಿ ನೀವು ಯಾವ ಕೆಲಸ ಮಾಡುತ್ತೀರಿ ಎಂದು ಹೇಳಿ. ಉದಾಹರಣೆ: ಎಲೆಕ್ಟ್ರಿಷಿಯನ್, ಪ್ಲಂಬರ್, ಡ್ರೈವರ್.`,
    askSkill: 'ನೀವು ಯಾವ ಕೆಲಸ ಮಾಡುತ್ತೀರಿ? ಹೇಳಿ ಅಥವಾ ಕೆಳಗೆ ಒತ್ತಿ.',
    gotSkillAskArea: (s) => `ಸರಿ: ${s}. ನೀವು ಯಾವ ಊರು ಅಥವಾ ಏರಿಯಾದಲ್ಲಿ ಕೆಲಸ ಮಾಡುತ್ತೀರಿ?`,
    askExp: 'ನಿಮಗೆ ಎಷ್ಟು ವರ್ಷದ ಅನುಭವ ಇದೆ? ಸಂಖ್ಯೆ ಹೇಳಿ, ಉದಾಹರಣೆಗೆ 3.',
    saved: (p) => `ನಿಮ್ಮ ಪ್ರೊಫೈಲ್ ಸೇವ್ ಆಗಿದೆ: ${p.skill}, ${p.area}, ${p.experience} ವರ್ಷ.`,
    noJobs: 'ನಿಮ್ಮ ಪ್ರೊಫೈಲ್‌ಗೆ ಸರಿಹೊಂದುವ ಕೆಲಸ ಈಗ ಇಲ್ಲ. ಸ್ವಲ್ಪ ಸಮಯದ ನಂತರ ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.',
    jobsHeader: 'ನಿಮ್ಮ ಹತ್ತಿರದ ಕೆಲಸಗಳು:',
    jobsFooter: 'ಮೊದಲ ಕೆಲಸ ಬುಕ್ ಮಾಡಲು "ಬುಕ್ 1" ಎಂದು ಹೇಳಿ ಅಥವಾ ಬಟನ್ ಒತ್ತಿ.',
    bookNotFound: 'ಮೊದಲು "ಕೆಲಸ ತೋರಿಸು" ಎಂದು ಹೇಳಿ, ನಂತರ "ಬುಕ್ 1" ಹೇಳಿ.',
    booked: (j) => `"${j.title}" (${j.area}) ಬುಕ್ ಆಗಿದೆ! ಮಾಲೀಕರು ಈಗ ನಿಮಗೆ ಫೋನ್ ಮಾಡಬಹುದು.`,
    reset: 'ಸರಿ, ಮತ್ತೆ ಶುರು ಮಾಡೋಣ. ನೀವು ಯಾವ ಕೆಲಸ ಮಾಡುತ್ತೀರಿ?',
    help: 'ಕೆಲಸ ನೋಡಲು "ಕೆಲಸ", ಬುಕ್ ಮಾಡಲು "ಬುಕ್ 1", ಅಥವಾ ಬದಲಿಸಲು "ರೀಸೆಟ್" ಎಂದು ಹೇಳಿ.',
    navJobs: 'ಎಲ್ಲಾ ಕೆಲಸಗಳನ್ನು ತೆರೆಯುತ್ತಿದ್ದೇನೆ.',
    navBookings: 'ನಿಮ್ಮ ಬುಕಿಂಗ್‌ಗಳನ್ನು ತೆರೆಯುತ್ತಿದ್ದೇನೆ.',
    navProfile: 'ನಿಮ್ಮ ವರ್ಕ್ ಕಾರ್ಡ್ ತೆರೆಯುತ್ತಿದ್ದೇನೆ.',
    navHome: 'ಹೋಮ್‌ಗೆ ಹೋಗುತ್ತಿದ್ದೇನೆ.',
    cancelled: 'ನಿಮ್ಮ ಕೊನೆಯ ಬುಕಿಂಗ್ ರದ್ದು ಮಾಡಲಾಗಿದೆ.',
    noBookingToCancel: 'ರದ್ದು ಮಾಡಲು ಯಾವುದೇ ಬುಕಿಂಗ್ ಇಲ್ಲ.',
    langChanged: 'ಭಾಷೆಯನ್ನು ಕನ್ನಡಕ್ಕೆ ಬದಲಾಯಿಸಲಾಗಿದೆ.',
    goingBack: 'ಹಿಂದಿನ ಪುಟಕ್ಕೆ ಹೋಗುತ್ತಿದ್ದೇನೆ.',
    calling: (n) => `${n} ಅವರಿಗೆ ಕರೆ ಮಾಡುತ್ತಿದ್ದೇನೆ.`,
    whatsapp: (n) => `${n} ಅವರಿಗೆ ವಾಟ್ಸಾಪ್ ತೆರೆಯುತ್ತಿದ್ದೇನೆ.`,
    noEmployer: 'ಮೊದಲು ಕೆಲಸ ನೋಡಿ ಅಥವಾ ಬುಕ್ ಮಾಡಿ.',
    updated: (k, v) => `ನಿಮ್ಮ ${k} ಅನ್ನು ${v} ಗೆ ಬದಲಾಯಿಸಲಾಗಿದೆ.`,
  },
};

function readSeedData() {
  try {
    const d = require('../data.json');
    return { users: d.users || [], jobs: d.jobs || [], bookings: d.bookings || [] };
  } catch {
    try {
      const raw = fs.readFileSync(path.join(__dirname, '..', 'data.json'), 'utf8');
      const d = JSON.parse(raw);
      return { users: d.users || [], jobs: d.jobs || [], bookings: d.bookings || [] };
    } catch {
      return { users: [], jobs: [], bookings: [] };
    }
  }
}

function loadFileDb() {
  try {
    const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return { users: d.users || [], jobs: d.jobs || [], bookings: d.bookings || [] };
  } catch {
    return IS_VERCEL && !process.env.DATA_FILE ? readSeedData() : { users: [], jobs: [], bookings: [] };
  }
}

const db = loadFileDb();
let kvLoadedOnce = false;
const MAX_MESSAGES = 100;

async function kvCmd(args) {
  if (!KV_URL || !KV_TOKEN) return null;
  const res = await fetch(KV_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`KV error ${res.status}`);
  return (await res.json()).result;
}

async function ensureDb() {
  if (KV_URL && KV_TOKEN) {
    try {
      const raw = await kvCmd(['GET', 'karyasaathi:db']);
      if (raw) {
        const parsed = JSON.parse(raw);
        db.users = parsed.users || [];
        db.jobs = parsed.jobs || [];
        db.bookings = parsed.bookings || [];
      } else if (!kvLoadedOnce) {
        const seed = readSeedData();
        db.users = seed.users;
        db.jobs = seed.jobs;
        db.bookings = seed.bookings;
        await kvCmd(['SET', 'karyasaathi:db', JSON.stringify(db)]);
      }
      kvLoadedOnce = true;
      return;
    } catch (err) {
      console.error('KV load fallback:', err.message);
    }
  }
  // File mode: this process owns the file and `db` was loaded at startup. Reloading per request
  // would swap out user objects that in-flight async requests are still mutating (lost writes).
}

function saveFileSync() {
  const tmp = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

async function saveDb() {
  if (KV_URL && KV_TOKEN) {
    try {
      await kvCmd(['SET', 'karyasaathi:db', JSON.stringify(db)]);
      return;
    } catch (err) {
      console.error('KV save fallback:', err.message);
    }
  }
  try { saveFileSync(); } catch (err) { console.error('File save error:', err.message); }
}

// Short-lived state (live screen snapshots, guest login sessions). Kept out of the main DB so
// frequent screen syncs don't rewrite the whole database; shared via KV across serverless instances.
const ephemeral = new Map(); // key -> { value, exp }

async function ephSet(key, value, ttlSec = 3600) {
  if (KV_URL && KV_TOKEN) {
    try { await kvCmd(['SET', `ks:eph:${key}`, JSON.stringify(value), 'EX', ttlSec]); return; } catch {}
  }
  ephemeral.set(key, { value, exp: Date.now() + ttlSec * 1000 });
  if (ephemeral.size > 1000) {
    const t0 = Date.now();
    for (const [k, v] of ephemeral) if (v.exp < t0) ephemeral.delete(k);
  }
}

async function ephGet(key) {
  if (KV_URL && KV_TOKEN) {
    try {
      const raw = await kvCmd(['GET', `ks:eph:${key}`]);
      if (raw) return JSON.parse(raw);
    } catch {}
  }
  const hit = ephemeral.get(key);
  if (!hit) return null;
  if (hit.exp < Date.now()) { ephemeral.delete(key); return null; }
  return hit.value;
}

async function ephDel(key) {
  ephemeral.delete(key);
  if (KV_URL && KV_TOKEN) { try { await kvCmd(['DEL', `ks:eph:${key}`]); } catch {} }
}

const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const clean = (v, max) => String(v ?? '').trim().slice(0, max);
const safeLang = (l) => (LANGS.includes(l) ? l : 'en');
const t = (u) => BOT_TEXT[safeLang(u && u.lang)];

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  throw e;
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) { req.destroy(); reject(Object.assign(new Error('Request too large'), { status: 413 })); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

// The caller's identity for the current request: a signed session token (or a verified
// per-user tool secret for HeyKoala tool calls). getUser() only resolves the caller's own id.
const authCtx = new AsyncLocalStorage();

function getUser(userId, role) {
  const ctx = authCtx.getStore();
  // Tool calls act for the user bound to the tool secret, whatever userId the LLM passed.
  const id = ctx && ctx.tool ? ctx.userId : userId;
  if (ctx && (!id || id !== ctx.userId)) fail(401, 'Please sign in again.');
  const u = db.users.find((x) => x.id === id && (!role || x.role === role));
  if (!u) fail(401, 'Please sign in again.');
  return u;
}

// Id of the authenticated caller (user id or guest-... id for voice login tools).
function callerId() {
  const ctx = authCtx.getStore();
  return (ctx && ctx.userId) || '';
}

// Look up another user (not the caller), e.g. the worker an employer is inviting.
function findUser(userId, role) {
  const u = db.users.find((x) => x.id === userId && (!role || x.role === role));
  if (!u) fail(404, role === 'worker' ? 'Worker not found.' : 'User not found.');
  return u;
}

const normalizeSkill = (v) => {
  const s = clean(v, 40).toLowerCase();
  return SKILLS.includes(s) ? s : (extractSkill(s) || 'other');
};

const defaultKaryaStats = () => ({
  confirmedCompleted: 0,
  onTime: 0,
  paymentConfirmed: 0,
  photoAccepted: 0,
  positiveFeedback: 0,
  rehires: 0,
  skillModules: 0,
  disputed: 0,
  noShowOrCancel: 0,
  invalidEvidence: 0,
});

function recalculateKaryaScore(u) {
  if (!u || u.role !== 'worker') return undefined;
  const s = u.karyaStats || (u.karyaStats = defaultKaryaStats());
  const raw = 3.0
    + (s.confirmedCompleted || 0) * 0.20
    + (s.onTime || 0) * 0.10
    + (s.paymentConfirmed || 0) * 0.10
    + (s.photoAccepted || 0) * 0.05
    + (s.positiveFeedback || 0) * 0.05
    + (s.rehires || 0) * 0.10
    + (s.skillModules || 0) * 0.05
    - (s.disputed || 0) * 0.30
    - (s.noShowOrCancel || 0) * 0.20
    - (s.invalidEvidence || 0) * 0.50;
  const clamped = Math.min(5.0, Math.max(0.0, Math.round(raw * 100) / 100));
  u.karyaScore = clamped;
  return clamped;
}

function checkAndApplyRehire(worker, booking) {
  if (!worker || worker.role !== 'worker' || !booking || booking.rehireCounted) return;
  const hasPriorCompleted = db.bookings.some((b) =>
    b.id !== booking.id
    && b.workerId === worker.id
    && b.employerId === booking.employerId
    && b.status === 'completed');
  if (hasPriorCompleted) {
    booking.rehireCounted = true;
    const s = worker.karyaStats || (worker.karyaStats = defaultKaryaStats());
    s.rehires = Number(s.rehires || 0) + 1;
    recalculateKaryaScore(worker);
  }
}

function workerRating(u) {
  const count = Number(u.ratingCount || 0);
  const avg = count > 0 ? Number((Number(u.ratingSum || 0) / count).toFixed(1)) : 0;
  const out = { rating: avg, ratingCount: count, completedJobs: Number(u.completedJobs || 0) };
  if (u.role === 'worker') {
    out.karyaScore = typeof u.karyaScore === 'number' ? u.karyaScore : recalculateKaryaScore(u);
    out.karyaStats = u.karyaStats || defaultKaryaStats();
    out.completedHistory = Array.isArray(u.completedHistory) ? u.completedHistory : [];
    out.completedLessons = Array.isArray(u.completedLessons) ? u.completedLessons : [];
  }
  return out;
}

const SKILL_LESSONS = [
  { id: 'elec-safety', skill: 'electrician', title: 'Home Wiring & MCB Safety Checks', duration: '6 min', query: 'electrician MCB wiring safety tutorial hindi english', tips: 'Always turn off the main isolator, test phase with a neon tester before touching wires, and tighten terminal screws.' },
  { id: 'elec-fan', skill: 'electrician', title: 'Ceiling Fan & Inverter Connection', duration: '8 min', query: 'ceiling fan capacitor and inverter wiring tutorial', tips: 'Match capacitor microfarad rating, insulate joints with dual-layer PVC tape, and verify earth continuity.' },
  { id: 'plumb-leak', skill: 'plumber', title: 'Tap Washer, Mixer & Pipe Leak Repair', duration: '6 min', query: 'plumber tap leak mixer cartridge repair tutorial', tips: 'Shut off the angle valve first, wrap PTFE tape clockwise 4-5 turns, and pressure-test for 2 minutes before leaving.' },
  { id: 'plumb-drain', skill: 'plumber', title: 'Sink Trap & Bathroom Drain Unblocking', duration: '7 min', query: 'sink P-trap drain cleaning plumbing tutorial', tips: 'Place a bucket under the P-trap, clean rubber gaskets cleanly, and check for zero drips after reassembly.' },
  { id: 'paint-prep', skill: 'painter', title: 'Wall Putty, Primer & Smooth Finish', duration: '7 min', query: 'wall putty primer smooth interior painting tutorial', tips: 'Sand putty with 220-grit paper, dust clean before primer, and cut edges neatly with a 2-inch angled brush.' },
  { id: 'carp-hinge', skill: 'carpenter', title: 'Door Hinge Alignment & Lock Fitting', duration: '8 min', query: 'wood door hinge mortise lock fitting carpentry tutorial', tips: 'Check plumb with a spirit level, pre-drill pilot holes to prevent splitting, and test latch smooth closing.' },
  { id: 'driv-safe', skill: 'driver', title: 'Defensive City Driving & Fuel Saving', duration: '6 min', query: 'safe city driving defensive driving india tutorial', tips: 'Check tyre pressure and mirrors before starting, keep 3-second following distance, and confirm drop location politely.' },
  { id: 'cook-hyg', skill: 'cook', title: 'Kitchen Hygiene & Fast Prep Standards', duration: '5 min', query: 'commercial kitchen hygiene food prep tips', tips: 'Wash hands before prep, keep raw and cooked boards separate, and leave the kitchen counter wiped clean.' },
  { id: 'gen-trust', skill: 'other', title: 'Customer Etiquette & Photo Proof Tips', duration: '4 min', query: 'home service technician customer etiquette professional tips', tips: 'Arrive 5 minutes early, explain the fix clearly before starting, and take clear before/after photos for Karya Score.' },
];

async function skillCoachReply(u, skill, question) {
  const wLang = safeLang(u.lang);
  const langName = { en: 'English', hi: 'Hindi', mr: 'Marathi', ta: 'Tamil', kn: 'Kannada' }[wLang];
  const targetSkill = clean(skill, 30) || (u.profile && u.profile.skill) || 'other';
  const q = clean(question, 300) || `Give me practical tips to improve my ${targetSkill} work quality and safety.`;
  if (GEMINI_KEY) {
    try {
      const sys = `You are a practical trade skill coach for local skilled workers in India. Reply in ${langName} using simple, clear bullet points (max 3 short tips) for skill="${targetSkill}".`;
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: sys }] }, contents: [{ role: 'user', parts: [{ text: q }] }] }),
        signal: AbortSignal.timeout(12000),
      });
      if (res.ok) {
        const data = await res.json();
        const out = ((data.candidates || [])[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
        if (out) return out;
      }
    } catch {}
  }
  const lesson = SKILL_LESSONS.find((l) => l.skill === targetSkill) || SKILL_LESSONS[SKILL_LESSONS.length - 1];
  const prefix = {
    hi: `${targetSkill} काम के लिए ज़रूरी सुझाव`,
    mr: `${targetSkill} कामासाठी महत्त्वाच्या टिप्स`,
    ta: `${targetSkill} வேலைக்கான முக்கிய குறிப்புகள்`,
    kn: `${targetSkill} ಕೆಲಸಕ್ಕೆ ಉಪಯುಕ್ತ ಸಲಹೆಗಳು`,
    en: `Pro tips for ${targetSkill}`,
  }[wLang];
  return `${prefix}: 1) ${lesson.tips} 2) Confirm tools & price clearly before starting. 3) Finish on time and share clear work photos to boost your Karya Score!`;
}

const publicUser = (u) => ({
  id: u.id,
  role: u.role,
  name: u.name,
  phone: u.phone,
  lang: safeLang(u.lang),
  kycVerified: Boolean(u.kycVerified),
  kycMethod: u.kycMethod || '',
  ...workerRating(u),
});

// Rejected and no-show bookings free their slot so the employer can hire someone else.
const takesSlot = (b) => b.status !== 'rejected' && b.status !== 'no_show';
const slotsLeft = (job) => Math.max(1, Number(job.slots || 1))
  - db.bookings.filter((b) => b.jobId === job.id && takesSlot(b)).length;
const bookedJobIds = (u) => new Set(db.bookings.filter((b) => b.workerId === u.id && b.status !== 'rejected').map((b) => b.jobId));

// Open jobs the worker can still book, optionally filtered by skill / area text.
function openJobsFor(u, { skill = '', area = '' } = {}) {
  const booked = bookedJobIds(u);
  const a = String(area || '').toLowerCase().trim();
  return db.jobs.filter((j) => j.status === 'open' && !booked.has(j.id) && slotsLeft(j) > 0
    && (!skill || j.skill === skill)
    && (!a || j.area.toLowerCase().includes(a)));
}

function jobView(j) {
  const e = db.users.find((u) => u.id === j.employerId);
  const activeBookings = db.bookings.filter((b) => b.jobId === j.id && takesSlot(b));
  const slots = Math.max(1, Number(j.slots || 1));
  return {
    id: j.id,
    employerId: j.employerId,
    employerName: e ? e.name : '',
    employerPhone: e ? e.phone : '',
    title: j.title,
    skill: j.skill,
    area: j.area,
    pay: j.pay,
    payType: j.payType || 'day',
    shift: j.shift || '',
    date: j.date || '',
    slots,
    bookedCount: activeBookings.length,
    status: j.status,
    createdAt: j.createdAt,
  };
}

function bookingView(b) {
  const job = db.jobs.find((j) => j.id === b.jobId);
  const w = db.users.find((u) => u.id === b.workerId);
  const e = job ? db.users.find((u) => u.id === job.employerId) : null;
  if (!job || !w || !e) return null;
  return {
    id: b.id,
    status: b.status || 'booked',
    rating: b.rating || null,
    review: b.review || '',
    createdAt: b.createdAt,
    job: {
      id: job.id, title: job.title, skill: job.skill, area: job.area,
      pay: job.pay, payType: job.payType || 'day', shift: job.shift || '',
      date: job.date || '', status: job.status,
    },
    worker: {
      id: w.id, name: w.name, phone: w.phone,
      skill: (w.profile || {}).skill || '',
      area: (w.profile || {}).area || '',
      experience: (w.profile || {}).experience || '',
      ...workerRating(w),
    },
    employer: { name: e.name, phone: e.phone },
  };
}

function bookJob(u, job) {
  if (job.status !== 'open') fail(400, 'This job is already closed.');
  if (bookedJobIds(u).has(job.id)) fail(409, 'You already booked this job.');
  if (slotsLeft(job) <= 0) fail(400, 'All worker slots for this job are full.');
  const b = { id: uid(), jobId: job.id, workerId: u.id, status: 'booked', rating: null, review: '', createdAt: now() };
  db.bookings.push(b);
  return b;
}

function matchingJobs(u) {
  const p = u.profile || {};
  const booked = bookedJobIds(u);
  const area = (p.area || '').toLowerCase().trim();
  const knownSkill = SKILLS.includes(p.skill) && p.skill !== 'other';
  return db.jobs.filter((j) => {
    if (j.status !== 'open' || booked.has(j.id)) return false;
    if (slotsLeft(j) <= 0) return false;
    if (knownSkill && j.skill !== p.skill) return false;
    if (area && !j.area.toLowerCase().includes(area) && !area.includes(j.area.toLowerCase())) return false;
    return true;
  });
}

function extractSkill(text) {
  const lower = text.toLowerCase();
  for (const [skill, words] of Object.entries(SKILL_KEYWORDS)) {
    if (words.some((w) => lower.includes(w))) return skill;
  }
  return SKILLS.find((s) => lower.includes(s)) || '';
}

function parseBookIndex(lower) {
  const numMatch = lower.match(/(?:book|बुक|புக்|பதிவு|ಬುಕ್)\s*#?\s*(\d+)/) || lower.match(/^(\d+)$/);
  if (numMatch) return Number(numMatch[1]);
  if (/(book|बुक|புக்|பதிவு|ಬುಕ್)/.test(lower)) {
    if (/(first|pehla|pahila|ek|पहला|पहिला|முதல்|ಮೊದಲ|1)/.test(lower)) return 1;
    if (/(second|dusra|do|दूसरा|दुसरा|இரண்ட|ಎರಡ|2)/.test(lower)) return 2;
    if (/(third|teesra|tisra|teen|तीसरा|तिसरा|மூன்ற|ಮೂರ|3)/.test(lower)) return 3;
    return 1;
  }
  return 0;
}

function detectLanguageSwitch(lower) {
  if (/(switch|change|bol|speak|language|भाषा|மொழி|ಭಾಷೆ)/.test(lower) || /^(english|hindi|marathi|tamil|kannada|हिंदी|हिन्दी|मराठी|தமிழ்|ಕನ್ನಡ)$/.test(lower.trim())) {
    if (/hindi|हिंदी|हिन्दी/.test(lower)) return 'hi';
    if (/marathi|मराठी/.test(lower)) return 'mr';
    if (/tamil|தமிழ்/.test(lower)) return 'ta';
    if (/kannada|ಕನ್ನಡ/.test(lower)) return 'kn';
    if (/english|अंग्रेजी/.test(lower)) return 'en';
  }
  return null;
}

function detectNav(lower) {
  if (/(my booking|bookings|मेरी बुकिंग|बुकिंग्ज|பதிவுகள்|ಬುಕಿಂಗ್)/.test(lower)) return 'bookings';
  if (/(my profile|profile|work card|प्रोफ़ाइल|प्रोफाइल|சுயவிவரம்|ಪ್ರೊಫೈಲ್)/.test(lower)) return 'profile';
  if (/(open find work|find work|all jobs page|काम पेज|कामाचे पान|வேலை பக்கம்|ಕೆಲಸದ ಪುಟ)/.test(lower)) return 'jobs';
  if (/(go home|home page|होम|முகப்பு|ಹೋಮ್)/.test(lower)) return 'home';
  return null;
}

function extractOneShotProfile(text) {
  const skill = extractSkill(text);
  const expMatch = text.match(/(\d+)\s*(?:years?|yrs?|saal|sal|साल|वर्ष|வருட|ವರ್ಷ)/i);
  const areaMatch = text.match(/(?:in|at|from|mein|me|मध्ये|में|ல்|ನಲ್ಲಿ)\s+([a-zA-Z\u0900-\u097F\u0B80-\u0BFF\u0C80-\u0CFF][a-zA-Z\u0900-\u097F\u0B80-\u0BFF\u0C80-\u0CFF\s]{1,35})/i);
  const area = areaMatch ? areaMatch[1].replace(/\b(with|and|having|experience|years?|yrs?|saal|साल|वर्ष|ವರ್ಷ)\b.*/i, '').trim() : '';
  return { skill, area, experience: expMatch ? expMatch[1] : '' };
}

function findContactEmployer(u) {
  const latestBooking = [...db.bookings].reverse().find((b) => b.workerId === u.id && b.status !== 'rejected');
  if (latestBooking) {
    const bv = bookingView(latestBooking);
    if (bv) return { name: bv.employer.name, phone: bv.employer.phone, jobTitle: bv.job.title };
  }
  const firstJob = db.jobs.find((j) => j.id === (u.lastJobs || [])[0]) || matchingJobs(u)[0];
  if (firstJob) {
    const emp = db.users.find((x) => x.id === firstJob.employerId);
    if (emp) return { name: emp.name, phone: emp.phone, jobTitle: firstJob.title };
  }
  return null;
}

function botReply(u, text) {
  const lower = text.toLowerCase().trim();
  const p = u.profile || (u.profile = { skill: '', area: '', experience: '' });
  const msg = t(u);

  const newLang = detectLanguageSwitch(lower);
  if (newLang) {
    u.lang = newLang;
    return { reply: BOT_TEXT[newLang].langChanged, action: { type: 'set_lang', lang: newLang } };
  }

  if (/^(back|go back|पीछे|वापस|मागे|பின்செல்|ಹಿಂದೆ)$/i.test(lower) || /(go back|previous page|पीछे जाओ|वापस जाओ|मागे जा|ಹಿಂದೆ ಹೋಗು)/.test(lower)) {
    return { reply: msg.goingBack, action: { type: 'back' } };
  }

  if (/^(reset|start over|रीसेट|पुन्हा|மீண்டும்|ರೀಸೆಟ್)$/i.test(lower) || /(change profile|reset profile|प्रोफ़ाइल बदल|प्रोफाइल बदल)/.test(lower)) {
    u.profile = { skill: '', area: '', experience: '' };
    u.chatStep = 'skill';
    return { reply: msg.reset };
  }

  if (/(cancel booking|बुकिंग रद्द|रद्द करा|ரத்து|ರದ್ದು)/.test(lower)) {
    const active = [...db.bookings].reverse().find((b) => b.workerId === u.id && ['booked', 'invited'].includes(b.status));
    if (!active) return { reply: msg.noBookingToCancel };
    cancelBooking(u, active);
    return { reply: msg.cancelled, action: { type: 'cancelled', bookingId: active.id } };
  }

  if (/(whatsapp|व्हाट्सएप|व्हाट्सअॅप|வாட்ஸ்அப்|ವಾಟ್ಸಾಪ್)/.test(lower)) {
    const emp = findContactEmployer(u);
    if (!emp) return { reply: msg.noEmployer };
    return { reply: msg.whatsapp(emp.name), action: { type: 'whatsapp', phone: emp.phone, name: emp.name, jobTitle: emp.jobTitle } };
  }

  if (/(call employer|call owner|call|phone|कॉल|फोन|அழை|ಕರೆ)/.test(lower)) {
    const emp = findContactEmployer(u);
    if (!emp) return { reply: msg.noEmployer };
    return { reply: msg.calling(emp.name), action: { type: 'call', phone: emp.phone, name: emp.name } };
  }

  const nav = detectNav(lower);
  if (nav && u.chatStep === 'done') {
    const navKey = { jobs: 'navJobs', bookings: 'navBookings', profile: 'navProfile', home: 'navHome' }[nav];
    return { reply: msg[navKey], action: { type: 'navigate', tab: nav } };
  }

  // Update individual profile fields anytime by voice once profile exists
  if (u.chatStep === 'done') {
    const areaUp = text.match(/(?:change\s+(?:area|city)\s+to|my\s+(?:area|city)\s+is|area|city|शहर|इलाका)\s+([a-zA-Z\u0900-\u097F\u0B80-\u0BFF\u0C80-\u0CFF][a-zA-Z\u0900-\u097F\u0B80-\u0BFF\u0C80-\u0CFF\s]{1,40})/i);
    if (areaUp && !/(jobs?|work|काम|வேலை|ಕೆಲಸ)/i.test(lower)) {
      p.area = clean(areaUp[1], 80);
      return { reply: msg.updated('area', p.area) };
    }
    const skillUp = /(change\s+(?:work|skill)|my\s+(?:work|skill)\s+is|i\s+am\s+(?:a|an)?)/i.test(lower) ? extractSkill(text) : '';
    if (skillUp) {
      p.skill = skillUp;
      return { reply: msg.updated('skill', p.skill) };
    }
  }

  // One-shot profile building if user says skill + area (+ optional experience) in one sentence
  if (u.chatStep !== 'done') {
    const oneShot = extractOneShotProfile(text);
    if (oneShot.skill && oneShot.area && u.chatStep === 'skill') {
      p.skill = oneShot.skill;
      p.area = clean(oneShot.area, 80);
      p.experience = oneShot.experience || '1';
      u.chatStep = 'done';
      const list = matchingJobs(u).slice(0, 5);
      u.lastJobs = list.map((j) => j.id);
      const jobsPart = list.length
        ? `\n\n${msg.jobsHeader}\n` + list.map((j, i) => `${i + 1}. ${j.title}, ${j.area}, ${j.pay}`).join('\n') + `\n${msg.jobsFooter}`
        : `\n\n${msg.noJobs}`;
      return { reply: msg.saved(p) + jobsPart };
    }
  }

  if (u.chatStep === 'skill') {
    const matched = extractSkill(text);
    p.skill = matched || clean(text, 40);
    u.chatStep = 'area';
    return { reply: msg.gotSkillAskArea(p.skill) };
  }
  if (u.chatStep === 'area') {
    p.area = clean(text, 80);
    u.chatStep = 'experience';
    return { reply: msg.askExp };
  }
  if (u.chatStep === 'experience') {
    const n = text.match(/\d+/);
    p.experience = n ? n[0].slice(0, 3) : '0';
    u.chatStep = 'done';
    const list = matchingJobs(u).slice(0, 5);
    u.lastJobs = list.map((j) => j.id);
    const jobsPart = list.length
      ? `\n\n${msg.jobsHeader}\n` + list.map((j, i) => `${i + 1}. ${j.title}, ${j.area}, ${j.pay}`).join('\n') + `\n${msg.jobsFooter}`
      : `\n\n${msg.noJobs}`;
    return { reply: msg.saved(p) + jobsPart };
  }

  const bookIdx = parseBookIndex(lower);
  if (bookIdx > 0) {
    if (!u.lastJobs || !u.lastJobs.length) {
      u.lastJobs = matchingJobs(u).slice(0, 5).map((j) => j.id);
    }
    const job = db.jobs.find((j) => j.id === (u.lastJobs || [])[bookIdx - 1]);
    if (!job) return { reply: msg.bookNotFound };
    try {
      const booking = bookJob(u, job);
      return { reply: msg.booked(job), action: { type: 'booked', booking: bookingView(booking) } };
    } catch (err) {
      return { reply: err.message };
    }
  }

  const spokenSkill = extractSkill(text);
  const spokenAreaMatch = text.match(/(?:in|at|near|mein|me|मध्ये|में|ல்|ನಲ್ಲಿ)\s+([a-zA-Z\u0900-\u097F\u0B80-\u0BFF\u0C80-\u0CFF][a-zA-Z\u0900-\u097F\u0B80-\u0BFF\u0C80-\u0CFF\s]{1,35})/i);
  const spokenArea = spokenAreaMatch ? spokenAreaMatch[1].trim() : '';

  if (/(jobs?|work|kaam|kam|काम|कामे|வேலை|ಕೆಲಸ)/.test(lower) || spokenSkill) {
    let list;
    if (spokenSkill || spokenArea) {
      list = openJobsFor(u, { skill: spokenSkill, area: spokenArea }).slice(0, 5);
    } else {
      list = matchingJobs(u).slice(0, 5);
    }
    u.lastJobs = list.map((j) => j.id);
    const filterAction = (spokenSkill || spokenArea) ? { type: 'filter_jobs', skill: spokenSkill, area: spokenArea } : undefined;
    if (!list.length) return { reply: msg.noJobs, action: filterAction };
    return {
      reply: `${msg.jobsHeader}\n` + list.map((j, i) => `${i + 1}. ${j.title}, ${j.area}, ${j.pay}`).join('\n') + `\n\n${msg.jobsFooter}`,
      action: filterAction,
    };
  }

  return { reply: msg.help };
}

const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
const KOALA_KEY = process.env.HEYKOALA_API_KEY || '';

async function askAI(u, screen) {
  if (!GEMINI_KEY) return null;
  const langName = { en: 'English', hi: 'Hindi', mr: 'Marathi', ta: 'Tamil', kn: 'Kannada' }[safeLang(u.lang)];
  const jobs = matchingJobs(u).slice(0, 5).map((j) => `${j.title} | ${j.skill} | ${j.area} | ${j.pay}`).join('\n') || 'none';
  const screenNote = screen ? `\nCustomer current screen: ${summarizeScreenForPrompt(screen)}` : '';
  const system = `You are the KaryaSaathi voice helper for local workers and employers in India. Reply in ${langName} using very simple, warm words in at most 2-3 short sentences. User (${u.role}): ${u.name}, profile: ${JSON.stringify(u.profile || {})}.${screenNote}\nMatching open jobs:\n${jobs}\nNever invent jobs. Answer based on what is on their screen and in the database.`;
  const contents = (u.messages || []).slice(-10).map((m) => ({ role: m.from === 'me' ? 'user' : 'model', parts: [{ text: m.text }] }));
  while (contents.length && contents[0].role !== 'user') contents.shift();
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`AI status ${res.status}`);
    const data = await res.json();
    const out = ((data.candidates || [])[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
    return out || null;
  } catch (err) {
    console.error('AI error:', err.message);
    return null;
  }
}

function upsertUser({ role, name, phone, lang }) {
  let u = db.users.find((x) => x.role === role && x.phone === phone);
  if (!u) {
    const chosenLang = safeLang(lang);
    u = {
      id: uid(), role, name, phone, lang: chosenLang,
      kycVerified: false, kycMethod: '',
      ratingSum: 0, ratingCount: 0, completedJobs: 0, createdAt: now(),
    };
    if (role === 'worker') {
      u.chatStep = 'skill';
      u.profile = { skill: '', area: '', experience: '' };
      u.lastJobs = [];
      u.karyaStats = defaultKaryaStats();
      u.karyaScore = 3.0;
      u.completedHistory = [];
      u.messages = [{ from: 'bot', text: BOT_TEXT[chosenLang].welcome(name), at: now() }];
    }
    db.users.push(u);
  } else if (lang && LANGS.includes(lang) && u.lang !== lang) {
    u.lang = lang;
  }
  return u;
}

async function synthesizeSpeech(res, text, langCode) {
  if (!KOALA_KEY) fail(503, 'Voice is not set up.');
  const bcp47 = LANG_BCP47[safeLang(langCode)] || 'en-IN';
  let up;
  try {
    up = await fetch('https://worker.heykoala.ai/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': KOALA_KEY },
      body: JSON.stringify({ provider: 'sarvam', model: 'bulbul:v3', voice: 'shubh', text, language: bcp47 }),
      signal: AbortSignal.timeout(15000),
    });
  } catch { fail(502, 'Voice service is busy. Please try again.'); }
  if (!up.ok) fail(502, 'Voice service is busy. Please try again.');
  res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
  res.end(Buffer.from(await up.arrayBuffer()));
}

const FALLBACK_SECRET = crypto.randomBytes(16).toString('hex');
const TOOL_SECRET = process.env.TOOL_SECRET
  || (process.env.HEYKOALA_API_KEY ? crypto.createHmac('sha256', process.env.HEYKOALA_API_KEY).update('karyasaathi-tool').digest('hex') : FALLBACK_SECRET);
const SESSION_SECRET = crypto.createHmac('sha256', TOOL_SECRET).update('karyasaathi-session').digest('hex');
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const sseClients = new Map(); // userId -> Set<ServerResponse>
const uiQueue = new Map(); // userId -> Array<event>

const hmac = (key, data, enc = 'hex') => crypto.createHmac('sha256', key).update(data).digest(enc);

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Stateless signed session token: base64url({uid, exp}).signature
function signSession(userId) {
  const payload = Buffer.from(JSON.stringify({ uid: userId, exp: Date.now() + SESSION_TTL_MS })).toString('base64url');
  return `${payload}.${hmac(SESSION_SECRET, payload, 'base64url')}`;
}

function verifySession(token) {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig || !safeEqual(sig, hmac(SESSION_SECRET, payload, 'base64url'))) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return d && d.exp > Date.now() ? String(d.uid) : null;
  } catch {
    return null;
  }
}

// Each HeyKoala call gets tool headers bound to one user, so the LLM can only act for that user.
const toolSecretFor = (id) => hmac(TOOL_SECRET, `tool:${id}`);
const toolHeadersFor = (id) => ({ 'x-tool-secret': toolSecretFor(id), 'x-tool-user': id });
// Signs the call metadata so /api/heykoala/webhook only builds configs for calls we started.
const metaSigFor = (id) => hmac(TOOL_SECRET, `meta:${id}`);

const authPayload = (u) => ({ ...publicUser(u), token: signSession(u.id) });

function requestAuth(req, url) {
  if (url.pathname.startsWith('/api/heykoala/tools/')) {
    const id = clean(req.headers['x-tool-user'], 80);
    if (!id || !safeEqual(req.headers['x-tool-secret'], toolSecretFor(id))) fail(401, 'Unauthorized tool call.');
    return { userId: id, tool: true };
  }
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7) : url.searchParams.get('token');
  return { userId: token ? verifySession(token) : null, tool: false };
}

// Brute-force guard for phone + password sign-in (in-memory, per role+phone).
const LOGIN_MAX_FAILS = 8;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const loginFailures = new Map(); // key -> { count, until }

function checkLoginRate(key) {
  const r = loginFailures.get(key);
  if (r && r.until < Date.now()) { loginFailures.delete(key); return; }
  if (r && r.count >= LOGIN_MAX_FAILS) fail(429, 'Too many wrong attempts. Please wait 15 minutes and try again.');
}

function noteLoginFailure(key) {
  const r = loginFailures.get(key) || { count: 0, until: 0 };
  r.count += 1;
  r.until = Date.now() + LOGIN_LOCK_MS;
  loginFailures.set(key, r);
}

function normalizePhone(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  return digits;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hashHex] = stored.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

async function registerWithPassword({ role, name, phone, password, lang, method }) {
  const cleanPhone = normalizePhone(phone);
  const cleanName = clean(name, 80);
  const pw = String(password || '');
  if (!['worker', 'employer'].includes(role)) fail(400, 'Choose worker or employer.');
  if (!cleanName) fail(400, 'Please enter your name.');
  if (cleanPhone.length < 7) fail(400, 'Please enter a valid mobile number.');
  if (pw.length < 4) fail(400, 'Password must be at least 4 characters.');
  const existing = db.users.find((x) => x.role === role && x.phone === cleanPhone);
  if (existing) fail(409, 'An account with this phone number already exists. Please sign in.');
  const u = upsertUser({ role, name: cleanName, phone: cleanPhone, lang });
  u.passwordHash = hashPassword(pw);
  u.kycVerified = true;
  u.kycMethod = method === 'voice' ? 'voice' : 'password';
  await saveDb();
  return u;
}

async function loginWithPassword({ role, phone, password, lang }) {
  const cleanPhone = normalizePhone(phone);
  const pw = String(password || '');
  if (!['worker', 'employer'].includes(role)) fail(400, 'Choose worker or employer.');
  if (cleanPhone.length < 7 || !pw) fail(400, 'Please enter your mobile number and password.');
  const rateKey = `${role}:${cleanPhone}`;
  checkLoginRate(rateKey);
  const u = db.users.find((x) => x.role === role && x.phone === cleanPhone);
  if (!u || !u.passwordHash || !verifyPassword(pw, u.passwordHash)) {
    noteLoginFailure(rateKey);
    fail(401, 'Invalid mobile number or password.');
  }
  loginFailures.delete(rateKey);
  if (lang && LANGS.includes(lang) && u.lang !== lang) {
    u.lang = lang;
    await saveDb();
  }
  return u;
}

function buildLoginHeyKoalaConfig(guestId, rawLang, baseUrl, gs = {}) {
  const wLang = safeLang(rawLang);
  const headers = toolHeadersFor(guestId);
  const screenSummary = gs.screen ? JSON.stringify(gs.screen) : 'Voice Login screen (asking for Name, Mobile Number, and Password).';

  const firstMessages = {
    hi: 'नमस्ते! कार्यसाथी में स्वागत है। नया खाता बनाने या साइन इन करने के लिए अपना नाम, मोबाइल नंबर और पासवर्ड बताइए।',
    mr: 'नमस्कार! कार्यसाथी मध्ये स्वागत आहे. नवीन खाते उघडण्यासाठी किंवा साइन इन करण्यासाठी तुमचे नाव, मोबाईल नंबर आणि पासवर्ड सांगा.',
    ta: 'வணக்கம்! கார்யசாதிக்கு வரவேற்கிறோம். புதிய கணக்கு தொடங்க அல்லது உள்நுழைய உங்கள் பெயர், மொபைல் எண் மற்றும் கடவுச்சொல்லைச் சொல்லுங்கள்.',
    kn: 'ನಮಸ್ಕಾರ! ಕಾರ್ಯಸಾಥಿಗೆ ಸ್ವಾಗತ. ಹೊಸ ಖಾತೆ ತೆರೆಯಲು ಅಥವಾ ಸೈನ್ ಇನ್ ಆಗಲು ನಿಮ್ಮ ಹೆಸರು, ಮೊಬೈಲ್ ಸಂಖ್ಯೆ ಮತ್ತು ಪಾಸ್‌ವರ್ಡ್ ಹೇಳಿ.',
    en: 'Namaste! Welcome to KaryaSaathi. Tell me your mobile number and password to sign in, or also your name to create a new account.',
  };

  return {
    system_prompt: [
      `You are KaryaSaathi, the ONLY voice & screen-aware AI assistant helping a worker sign in or create an account with phone + password.`,
      `Guest session guestId="${guestId}", language=${wLang}. Current screen: ${screenSummary}.`,
      `Rules:`,
      `1. Speak in simple, warm, short sentences (1-2 sentences) matching the user's language (English, Hindi, Marathi, Tamil, or Kannada).`,
      `2. If they already have an account, collect their mobile number (7-10 digits) and password (at least 4 characters), then call login_worker.`,
      `3. If they are new, collect their full name, mobile number, and a password (at least 4 characters), then call register_worker.`,
      `4. Always check get_screen_state if needed to see anything they already typed on screen.`,
      `5. Once login_worker or register_worker succeeds, say ONE short sentence like "Signed in! Opening your home screen now."`,
    ].join('\n'),
    model_type: 'standard',
    first_message: firstMessages[wLang] || firstMessages.en,
    uninterruptible_greeting: false,
    stt_config: { provider: 'sarvam', config: { model: 'saaras:v3', language: 'unknown' } },
    llm_config: { provider: 'inference', config: { model: process.env.HEYKOALA_LLM_MODEL || 'gemini-3.1-flash-lite', temperature: 0.3 } },
    tts_config: { provider: 'sarvam', config: { model: 'bulbul:v3', target_language_code: LANG_BCP47[wLang] || 'en-IN', speaker: 'shubh' } },
    vad_config: {
      min_silence_duration: 0.55,
      activation_threshold: 0.65,
      min_speech_duration: 0.05,
      prefix_padding_duration: 0.5,
      min_endpointing_delay: 0.3,
      max_endpointing_delay: 1.5,
      min_interruption_duration: 0.5,
      min_interruption_words: 0,
      resume_false_interruption: true,
      false_interruption_timeout: 0.9,
    },
    call_event_webhook: {
      webhook_url: `${baseUrl}/api/heykoala/events`,
      call_events: ['room_started', 'room_finished', 'participant_joined', 'participant_left'],
    },
    tools: [
      {
        name: 'get_screen_state',
        description: 'See the live Voice Login screen.',
        method: 'GET',
        url: `${baseUrl}/api/heykoala/tools/screen`,
        headers,
        parameters: [{ name: 'userId', type: 'string', description: 'Guest session guestId', required: true, location: 'query' }],
      },
      {
        name: 'register_worker',
        description: 'Create a new worker account with name, mobile number, and password (at least 4 characters).',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/login-register`,
        headers,
        parameters: [
          { name: 'guestId', type: 'string', description: 'Guest session guestId', required: true, location: 'body' },
          { name: 'name', type: 'string', description: 'Worker full name', required: true, location: 'body' },
          { name: 'phone', type: 'string', description: 'Worker mobile number', required: true, location: 'body' },
          { name: 'password', type: 'string', description: 'Password (at least 4 characters)', required: true, location: 'body' },
          { name: 'lang', type: 'string', description: 'Language code (en, hi, mr, ta, kn)', required: false, location: 'body' },
        ],
      },
      {
        name: 'login_worker',
        description: 'Sign in an existing worker using mobile number and password.',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/login-signin`,
        headers,
        parameters: [
          { name: 'guestId', type: 'string', description: 'Guest session guestId', required: true, location: 'body' },
          { name: 'phone', type: 'string', description: 'Worker mobile number', required: true, location: 'body' },
          { name: 'password', type: 'string', description: 'Account password', required: true, location: 'body' },
        ],
      },
    ],
  };
}

async function pushUiEvent(userId, event) {
  if (!userId) return;
  const set = sseClients.get(userId);
  if (set && set.size) {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of set) {
      try { res.write(payload); } catch {}
    }
    // Delivered live; queueing too would replay stale actions if the client later falls back to polling.
    return;
  }
  if (KV_URL && KV_TOKEN) {
    try {
      await kvCmd(['RPUSH', `ks:ui:${userId}`, JSON.stringify(event)]);
      await kvCmd(['EXPIRE', `ks:ui:${userId}`, 120]);
      return;
    } catch {}
  }
  let q = uiQueue.get(userId);
  if (!q) { q = []; uiQueue.set(userId, q); }
  q.push(event);
  if (q.length > 20) q.shift();
}

async function drainUiEvents(userId) {
  if (KV_URL && KV_TOKEN) {
    try {
      const items = await kvCmd(['LRANGE', `ks:ui:${userId}`, 0, -1]);
      if (Array.isArray(items) && items.length) {
        await kvCmd(['DEL', `ks:ui:${userId}`]);
        return items.map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean);
      }
      return [];
    } catch {}
  }
  const q = uiQueue.get(userId) || [];
  uiQueue.delete(userId);
  return q;
}

function detectPublicBase(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (proto === 'https' && host && !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) {
    return `https://${host}`;
  }
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return '';
}

const getScreen = (id) => ephGet(`screen:${id}`);
const getGuest = async (id) => (await ephGet(`guest:${id}`)) || {};

function screenItem(screen, index, type) {
  const items = screen && Array.isArray(screen.visibleItems) ? screen.visibleItems : [];
  return items.find((it) => Number(it.index) === Number(index) && it.type === type) || null;
}

function summarizeScreenForPrompt(s) {
  if (!s) return 'Not synced yet (user is on their home dashboard).';
  return JSON.stringify({
    tab: s.tab,
    pageTitle: s.pageTitle,
    filters: s.filters || {},
    visibleItems: (s.visibleItems || []).slice(0, 10),
    formDraft: s.formDraft || undefined,
    summary: s.summary || '',
  });
}

function buildEmployerSnapshot(u) {
  const myJobs = db.jobs.filter((j) => j.employerId === u.id).map(jobView);
  const myJobIds = new Set(myJobs.map((j) => j.id));
  const bookings = db.bookings.filter((b) => myJobIds.has(b.jobId)).map(bookingView).filter(Boolean);
  const workers = db.users
    .filter((w) => w.role === 'worker' && w.profile && w.profile.skill)
    .slice(0, 12)
    .map((w) => ({
      id: w.id,
      name: w.name,
      skill: w.profile.skill,
      area: w.profile.area,
      experience: w.profile.experience,
      rating: workerRating(w),
      completedJobs: w.completedJobs || 0,
    }));
  return { myJobs, bookings, workers };
}

function buildFirstMessage(u, nearby) {
  const wLang = safeLang(u.lang);
  if (u.role === 'employer') {
    const snap = buildEmployerSnapshot(u);
    const openCount = snap.myJobs.filter((j) => j.status === 'open').length;
    const pendingCount = snap.bookings.filter((b) => b.status === 'pending').length;
    if (wLang === 'hi') {
      if (pendingCount > 0) return `नमस्ते ${u.name}! आपके पास ${openCount} खुले काम हैं और ${pendingCount} नए कामगार अनुरोध प्रतीक्षा में हैं। बताइए किसकी मदद करूँ?`;
      return `नमस्ते ${u.name}! कार्यसाथी में स्वागत है। आप मुझे स्क्रीन के बारे में पूछ सकते हैं, नया काम डाल सकते हैं, या किसी कामगार को बुला सकते हैं।`;
    }
    if (wLang === 'mr') {
      if (pendingCount > 0) return `नमस्कार ${u.name}! तुमच्याकडे ${openCount} उघडी कामे आणि ${pendingCount} नवीन विनंत्या आहेत. मी कशी मदत करू?`;
      return `नमस्कार ${u.name}! कार्यसाथी मध्ये स्वागत आहे. स्क्रीनवर काय आहे ते विचारा, नवीन काम टाका किंवा कामगाराला आमंत्रित करा.`;
    }
    if (wLang === 'ta') {
      if (pendingCount > 0) return `வணக்கம் ${u.name}! உங்களிடம் ${openCount} திறந்த வேலைகளும் ${pendingCount} புதிய விண்ணப்பங்களும் உள்ளன. நான் எப்படி உதவலாம்?`;
      return `வணக்கம் ${u.name}! கார்யசாதிக்கு வரவேற்கிறோம். திரையில் உள்ளதை கேட்கலாம், புதிய வேலை சேர்க்கலாம், அல்லது தொழிலாளர்களை அழைக்கலாம்.`;
    }
    if (wLang === 'kn') {
      if (pendingCount > 0) return `ನಮಸ್ಕಾರ ${u.name}! ನಿಮ್ಮಲ್ಲಿ ${openCount} ತೆರೆದ ಕೆಲಸಗಳು ಮತ್ತು ${pendingCount} ಹೊಸ ವಿನಂತಿಗಳು ಇವೆ. ಹೇಗೆ ಸಹಾಯ ಮಾಡಲಿ?`;
      return `ನಮಸ್ಕಾರ ${u.name}! ಕಾರ್ಯಸಾಥಿಗೆ ಸ್ವಾಗತ. ಪರದೆಯಲ್ಲಿರುವುದನ್ನು ಕೇಳಿ, ಹೊಸ ಕೆಲಸ ಸೇರಿಸಿ, ಅಥವಾ ಕೆಲಸಗಾರರನ್ನು ಆಹ್ವಾನಿಸಿ.`;
    }
    if (pendingCount > 0) {
      return `Namaste ${u.name}! You have ${pendingCount} pending worker request${pendingCount > 1 ? 's' : ''} across ${openCount} open job${openCount === 1 ? '' : 's'}. Ask me about your screen, or tell me who you want to hire.`;
    }
    return `Namaste ${u.name}! Welcome to KaryaSaathi. Ask me what is on your screen, post a new job, or invite a worker.`;
  }
  const p = u.profile || {};
  const invited = db.bookings
    .filter((b) => b.workerId === u.id && b.status === 'invited')
    .map(bookingView)
    .find(Boolean);
  if (invited) {
    if (wLang === 'hi') return `नमस्ते ${u.name}! ${invited.employer.name} ने आपको ${invited.job.area} में "${invited.job.title}" (${invited.job.pay}) काम के लिए बुलाया है। क्या आप यह काम स्वीकार करेंगे?`;
    if (wLang === 'mr') return `नमस्कार ${u.name}! ${invited.employer.name} यांनी तुम्हाला ${invited.job.area} मध्ये "${invited.job.title}" (${invited.job.pay}) कामासाठी आमंत्रित केले आहे. स्वीकारायचे का?`;
    if (wLang === 'ta') return `வணக்கம் ${u.name}! ${invited.employer.name} உங்களை ${invited.job.area} பகுதியில் "${invited.job.title}" (${invited.job.pay}) வேலைக்கு அழைத்துள்ளார். ஏற்கலாமா?`;
    if (wLang === 'kn') return `ನಮಸ್ಕಾರ ${u.name}! ${invited.employer.name} ನಿಮಗೆ ${invited.job.area} ನಲ್ಲಿ "${invited.job.title}" (${invited.job.pay}) ಕೆಲಸಕ್ಕೆ ಆಹ್ವಾನ ನೀಡಿದ್ದಾರೆ. ಒಪ್ಪಿಕೊಳ್ಳಲಾ?`;
    return `Namaste ${u.name}! ${invited.employer.name} invited you for "${invited.job.title}" in ${invited.job.area} for ${invited.job.pay}. Would you like to accept or check your bookings?`;
  }
  const top = nearby[0];
  if (wLang === 'hi') {
    if (top) return `नमस्ते ${u.name}! कार्यसाथी में स्वागत है। आपके लिए ${top.area} में "${top.title}" का काम है, ${top.pay}। क्या मैं यह काम बुक कर दूँ, या और काम बताऊँ?`;
    if (p.skill && p.area) return `नमस्ते ${u.name}! कार्यसाथी में स्वागत है। आप काम देखने, प्रोफ़ाइल बदलने या मदद के लिए बोल सकते हैं।`;
    return `नमस्ते ${u.name}! कार्यसाथी में स्वागत है। बताइए आप क्या काम करते हैं और किस इलाके में काम चाहिए?`;
  }
  if (wLang === 'mr') {
    if (top) return `नमस्कार ${u.name}! कार्यसाथी मध्ये स्वागत आहे. तुमच्यासाठी ${top.area} मध्ये "${top.title}" हे काम आहे, ${top.pay}. हे काम बुक करू का?`;
    return `नमस्कार ${u.name}! कार्यसाथी मध्ये स्वागत आहे. तुम्ही काय काम करता आणि कोणत्या भागात काम हवे आहे ते सांगा.`;
  }
  if (wLang === 'ta') {
    if (top) return `வணக்கம் ${u.name}! கார்யசாதிக்கு வரவேற்கிறோம். ${top.area} பகுதியில் "${top.title}" வேலை உள்ளது, ${top.pay}. இதை புக் செய்யவா?`;
    return `வணக்கம் ${u.name}! கார்யசாதிக்கு வரவேற்கிறோம். நீங்கள் என்ன வேலை செய்கிறீர்கள், எந்த ஊர் என்று சொல்லுங்கள்.`;
  }
  if (wLang === 'kn') {
    if (top) return `ನಮಸ್ಕಾರ ${u.name}! ಕಾರ್ಯಸಾಥಿಗೆ ಸ್ವಾಗತ. ನಿಮ್ಮ ಹತ್ತಿರದ ${top.area} ನಲ್ಲಿ "${top.title}" ಕೆಲಸ ಇದೆ, ${top.pay}. ಇದನ್ನು ಬುಕ್ ಮಾಡಲಾ?`;
    return `ನಮಸ್ಕಾರ ${u.name}! ಕಾರ್ಯಸಾಥಿಗೆ ಸ್ವಾಗತ. ನೀವು ಯಾವ ಕೆಲಸ ಮಾಡುತ್ತೀರಿ ಮತ್ತು ಯಾವ ಊರಿನಲ್ಲಿ ಕೆಲಸ ಬೇಕು ಎಂದು ಹೇಳಿ.`;
  }
  if (top) return `Namaste ${u.name}! Welcome to KaryaSaathi. You have a job proposal in ${top.area}: ${top.title} for ${top.pay} per ${top.payType || 'day'}. Would you like me to book it for you or check more jobs?`;
  if (p.skill && p.area) return `Namaste ${u.name}! Welcome back to KaryaSaathi. Ask me to find jobs, check your bookings, or open any page.`;
  return `Namaste ${u.name}! Welcome to KaryaSaathi. Tell me what work you do and which city or area you work in, and I will set up your profile.`;
}

function buildHeyKoalaConfig(u, baseUrl, screen) {
  const wLang = safeLang(u.lang);
  const headers = toolHeadersFor(u.id);
  const isEmployer = u.role === 'employer';
  const nearby = isEmployer ? [] : matchingJobs(u).slice(0, 5).map(jobView);
  const screenSummary = summarizeScreenForPrompt(screen);

  let systemPrompt;
  let tools;

  if (isEmployer) {
    const snap = buildEmployerSnapshot(u);
    systemPrompt = [
      `You are KaryaSaathi, the ONLY voice & screen-aware AI assistant for employer "${u.name}" (id=${u.id}, language=${wLang}).`,
      `Current live customer screen: ${screenSummary}`,
      `Employer jobs: ${JSON.stringify(snap.myJobs.map((j) => ({ id: j.id, title: j.title, skill: j.skill, area: j.area, pay: j.pay, status: j.status, bookedCount: j.bookedCount, slots: j.slots })))}.`,
      `Bookings on employer jobs: ${JSON.stringify(snap.bookings.map((b) => ({ bookingId: b.id, jobId: b.job.id, title: b.job.title, workerName: b.worker.name, status: b.status })))}.`,
      `Available workers sample: ${JSON.stringify(snap.workers)}.`,
      `Rules:`,
      `1. You are the ONLY voice speaking to the customer. Speak warmly in simple, concise 1-3 sentence replies in whatever language they speak (English, Hindi, Marathi, Tamil, or Kannada).`,
      `2. You CAN see the customer's live screen. Whenever they ask about what is on their screen ("what do you see?", "read this page", "invite the first worker", "close that job"), ALWAYS call get_screen_state first so you see their latest tab, filters, visible items, and form draft.`,
      `3. Use post_job, search_workers, invite_worker, manage_job, update_booking, get_employer_status, and ui_control to perform actions and move their screen directly. Never invent IDs; always pass userId="${u.id}".`,
      `4. Use update_booking to accept or reject a worker request, mark a no-show, or confirm a job as completed with a 1-5 star rating. Before completing, ask for the star rating if they have not given one.`,
    ].join('\n');

    tools = [
      {
        name: 'get_screen_state',
        description: 'See what is currently visible on the employer screen right now (active tab, page title, filters, visible cards in numbered order 1..N, and Post Job form inputs).',
        method: 'GET',
        url: `${baseUrl}/api/heykoala/tools/screen`,
        headers,
        parameters: [{ name: 'userId', type: 'string', description: 'Employer userId', required: true, location: 'query' }],
      },
      {
        name: 'get_employer_status',
        description: 'Get the employer jobs, worker bookings/requests, and available workers list.',
        method: 'GET',
        url: `${baseUrl}/api/heykoala/tools/employer-status`,
        headers,
        parameters: [{ name: 'userId', type: 'string', description: 'Employer userId', required: true, location: 'query' }],
      },
      {
        name: 'post_job',
        description: 'Post a new job for the employer and show My Jobs on their screen.',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/post-job`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Employer userId', required: true, location: 'body' },
          { name: 'title', type: 'string', description: 'Job title, e.g. Fix 3 ceiling fans', required: true, location: 'body' },
          { name: 'skill', type: 'string', description: 'Required skill (electrician, plumber, carpenter, painter, driver, cook, mason, tailor, cleaner, mechanic, gardener, other)', required: true, location: 'body' },
          { name: 'area', type: 'string', description: 'Job area/city', required: true, location: 'body' },
          { name: 'pay', type: 'string', description: 'Pay text e.g. Rs 700', required: true, location: 'body' },
          { name: 'payType', type: 'string', description: 'day, hour, or fixed', required: false, enum: ['day', 'hour', 'fixed'], location: 'body' },
          { name: 'shift', type: 'string', description: 'Optional shift timing', required: false, location: 'body' },
          { name: 'date', type: 'string', description: 'Optional job date', required: false, location: 'body' },
          { name: 'slots', type: 'number', description: 'Workers needed (default 1)', required: false, location: 'body' },
        ],
      },
      {
        name: 'search_workers',
        description: 'Search workers by skill and/or area and update the Workers screen.',
        method: 'GET',
        url: `${baseUrl}/api/heykoala/tools/workers`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Employer userId', required: true, location: 'query' },
          { name: 'skill', type: 'string', description: 'Optional skill filter', required: false, location: 'query' },
          { name: 'area', type: 'string', description: 'Optional area filter', required: false, location: 'query' },
        ],
      },
      {
        name: 'invite_worker',
        description: 'Invite a worker (by workerId, name, or 1-based screen number) to one of the employer open jobs.',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/invite`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Employer userId', required: true, location: 'body' },
          { name: 'workerId', type: 'string', description: 'Worker ID, worker name, or 1-based list number on screen', required: true, location: 'body' },
          { name: 'jobId', type: 'string', description: 'Optional job ID or job title; defaults to latest open job', required: false, location: 'body' },
        ],
      },
      {
        name: 'manage_job',
        description: 'Close or reopen an employer job.',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/job-status`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Employer userId', required: true, location: 'body' },
          { name: 'jobId', type: 'string', description: 'Job ID or title', required: true, location: 'body' },
          { name: 'action', type: 'string', description: 'close or reopen', required: true, enum: ['close', 'reopen'], location: 'body' },
        ],
      },
      {
        name: 'update_booking',
        description: 'Accept or reject a worker booking request, mark a no-show, or confirm completion with a star rating (updates the worker Karya Score).',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/booking-status`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Employer userId', required: true, location: 'body' },
          { name: 'bookingId', type: 'string', description: 'Booking ID, worker name, or 1-based booking number on the Dashboard screen', required: true, location: 'body' },
          { name: 'status', type: 'string', description: 'New booking status', required: true, enum: ['accepted', 'rejected', 'completed', 'no_show'], location: 'body' },
          { name: 'rating', type: 'number', description: 'Star rating 1-5 when status=completed', required: false, location: 'body' },
          { name: 'review', type: 'string', description: 'Optional short review when status=completed', required: false, location: 'body' },
          { name: 'onTime', type: 'boolean', description: 'Worker finished on time (completed only)', required: false, location: 'body' },
          { name: 'paymentConfirmed', type: 'boolean', description: 'Employer has paid the worker (completed only)', required: false, location: 'body' },
        ],
      },
      {
        name: 'ui_control',
        description: 'Control the employer screen: switch tab, go back, change language, or toggle theme.',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/ui`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Employer userId', required: true, location: 'body' },
          { name: 'action', type: 'string', description: 'UI action', required: true, enum: ['navigate', 'back', 'set_language', 'toggle_theme'], location: 'body' },
          { name: 'tab', type: 'string', description: 'Target tab when action=navigate', required: false, enum: ['home', 'jobs', 'workers', 'post'], location: 'body' },
          { name: 'lang', type: 'string', description: 'Target language when action=set_language', required: false, enum: ['en', 'hi', 'mr', 'ta', 'kn'], location: 'body' },
        ],
      },
    ];
  } else {
    const bookings = db.bookings.filter((b) => b.workerId === u.id).map(bookingView).filter(Boolean);
    systemPrompt = [
      `You are KaryaSaathi, the ONLY voice & screen-aware AI assistant for worker "${u.name}" (id=${u.id}, language=${wLang}, profile=${JSON.stringify(u.profile || {})}).`,
      `Current live customer screen: ${screenSummary}`,
      `Matching open jobs near worker right now: ${JSON.stringify(nearby)}.`,
      `Worker's current bookings: ${JSON.stringify(bookings.map((b) => ({ bookingId: b.id, title: b.job.title, area: b.job.area, status: b.status, employer: b.employer.name })))}.`,
      `Rules:`,
      `1. You are the ONLY voice speaking to the customer. Speak in very simple, warm, short sentences (1-3 sentences) in whatever language they speak (English, Hindi, Marathi, Tamil, or Kannada).`,
      `2. You CAN see the customer's live screen. Whenever they ask what is on their screen ("what do you see?", "read the first job", "book the second one"), ALWAYS call get_screen_state first so you know their active tab, filters, and exact visible list.`,
      `3. You have real tools to do EVERYTHING a user can do manually:`,
      `   - Use update_profile whenever they tell you their skill, city/area, or years of experience.`,
      `   - Use search_jobs when they ask for work or filter by skill/area (this also opens and filters Find Work on their screen!).`,
      `   - Use book_job when they confirm booking a job (pass userId="${u.id}" and exact jobId or screen index).`,
      `   - Use accept_offer when they want to accept an employer invitation.`,
      `   - Use mark_work_done when the worker says the work is done or finished, to send a confirmation message to the employer.`,
      `   - Use complete_skill_lesson when the worker finishes a YouTube or AI skill coaching lesson to boost their Karya Score (+0.05).`,
      `   - Use cancel_booking if they want to cancel a booking.`,
      `   - Use get_my_status to check latest profile, jobs, or bookings.`,
      `   - Use ui_control to open pages (home, jobs, bookings, skills, profile), go back, call employer, open WhatsApp, switch language, or toggle dark mode.`,
      `4. Never invent jobs or fake IDs. Always pass userId="${u.id}" to tools.`,
    ].join('\n');

    tools = [
      {
        name: 'get_screen_state',
        description: 'See what is currently open and visible on the worker screen right now (active tab, page title, filters, visible numbered items 1..N, and My Card form state).',
        method: 'GET',
        url: `${baseUrl}/api/heykoala/tools/screen`,
        headers,
        parameters: [{ name: 'userId', type: 'string', description: 'Worker userId', required: true, location: 'query' }],
      },
      {
        name: 'get_my_status',
        description: 'Get the worker profile, matching nearby jobs, and current bookings.',
        method: 'GET',
        url: `${baseUrl}/api/heykoala/tools/status`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Worker userId', required: true, location: 'query' },
        ],
      },
      {
        name: 'update_profile',
        description: 'Save or update the worker profile (skill, area/city, years of experience).',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/profile`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Worker userId', required: true, location: 'body' },
          { name: 'skill', type: 'string', description: 'Skill name (electrician, plumber, carpenter, painter, driver, cook, mason, tailor, cleaner, mechanic, gardener, other)', required: false, location: 'body' },
          { name: 'area', type: 'string', description: 'City or local area', required: false, location: 'body' },
          { name: 'experience', type: 'string', description: 'Years of experience as a number string, e.g. 3', required: false, location: 'body' },
        ],
      },
      {
        name: 'search_jobs',
        description: 'Search open local jobs by skill and/or area, and show them on the worker screen.',
        method: 'GET',
        url: `${baseUrl}/api/heykoala/tools/jobs`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Worker userId', required: true, location: 'query' },
          { name: 'skill', type: 'string', description: 'Optional skill filter', required: false, location: 'query' },
          { name: 'area', type: 'string', description: 'Optional area/city filter', required: false, location: 'query' },
        ],
      },
      {
        name: 'book_job',
        description: 'Book an open job for the worker once they confirm.',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/book`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Worker userId', required: true, location: 'body' },
          { name: 'jobId', type: 'string', description: 'Exact job ID, job title, or 1-based screen number', required: true, location: 'body' },
        ],
      },
      {
        name: 'accept_offer',
        description: 'Accept an employer job invitation/offer.',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/accept`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Worker userId', required: true, location: 'body' },
          { name: 'bookingId', type: 'string', description: 'Optional bookingId; if omitted, accepts the latest invited offer', required: false, location: 'body' },
        ],
      },
      {
        name: 'mark_work_done',
        description: 'Mark the worker job as done and automatically send a confirmation request to the employer.',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/worker-done`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Worker userId', required: true, location: 'body' },
          { name: 'bookingId', type: 'string', description: 'Optional bookingId; if omitted, marks the latest active accepted booking as done', required: false, location: 'body' },
        ],
      },
      {
        name: 'cancel_booking',
        description: 'Cancel a worker booking.',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/cancel`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Worker userId', required: true, location: 'body' },
          { name: 'bookingId', type: 'string', description: 'Optional bookingId; if omitted, cancels the latest active booking', required: false, location: 'body' },
        ],
      },
      {
        name: 'complete_skill_lesson',
        description: 'Mark a worker skill training lesson or AI coaching session completed to boost their Karya Score (+0.05).',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/skill-complete`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Worker userId', required: true, location: 'body' },
          { name: 'lessonId', type: 'string', description: 'Optional lessonId (e.g. elec-safety, plumb-leak, gen-trust)', required: false, location: 'body' },
          { name: 'method', type: 'string', description: 'youtube or ai_coach', required: false, enum: ['youtube', 'ai_coach'], location: 'body' },
        ],
      },
      {
        name: 'ui_control',
        description: 'Control the app screen for the worker: open a tab, go back, call employer, open WhatsApp, change language, or toggle dark mode.',
        method: 'POST',
        url: `${baseUrl}/api/heykoala/tools/ui`,
        headers,
        parameters: [
          { name: 'userId', type: 'string', description: 'Worker userId', required: true, location: 'body' },
          { name: 'action', type: 'string', description: 'UI action to perform', required: true, enum: ['navigate', 'back', 'call_employer', 'whatsapp_employer', 'set_language', 'toggle_theme'], location: 'body' },
          { name: 'tab', type: 'string', description: 'Target tab when action=navigate', required: false, enum: ['home', 'jobs', 'bookings', 'skills', 'profile'], location: 'body' },
          { name: 'lang', type: 'string', description: 'Target language when action=set_language', required: false, enum: ['en', 'hi', 'mr', 'ta', 'kn'], location: 'body' },
        ],
      },
    ];
  }

  return {
    system_prompt: systemPrompt,
    model_type: 'standard',
    first_message: buildFirstMessage(u, nearby),
    uninterruptible_greeting: false,
    stt_config: {
      provider: 'sarvam',
      config: { model: 'saaras:v3', language: 'unknown' },
    },
    llm_config: {
      provider: 'inference',
      config: { model: process.env.HEYKOALA_LLM_MODEL || 'gemini-3.1-flash-lite', temperature: 0.4 },
    },
    tts_config: {
      provider: 'sarvam',
      config: { model: 'bulbul:v3', target_language_code: LANG_BCP47[wLang] || 'en-IN', speaker: 'shubh' },
    },
    vad_config: {
      min_silence_duration: 0.55,
      activation_threshold: 0.65,
      min_speech_duration: 0.05,
      prefix_padding_duration: 0.5,
      min_endpointing_delay: 0.3,
      max_endpointing_delay: 1.5,
      min_interruption_duration: 0.5,
      min_interruption_words: 0,
      resume_false_interruption: true,
      false_interruption_timeout: 0.9,
    },
    call_event_webhook: {
      webhook_url: `${baseUrl}/api/heykoala/events`,
      call_events: ['room_started', 'room_finished', 'participant_joined', 'participant_left'],
    },
    tools,
  };
}

// ---- Shared marketplace actions (used by both the REST API and the HeyKoala voice tools) ----

function createJob(u, b) {
  const job = {
    id: uid(), employerId: u.id,
    title: clean(b.title, 100),
    skill: normalizeSkill(b.skill),
    area: clean(b.area, 80),
    pay: clean(b.pay, 60),
    payType: ['day', 'hour', 'fixed'].includes(b.payType) ? b.payType : 'day',
    shift: clean(b.shift, 40),
    date: clean(b.date, 60),
    slots: Math.min(20, Math.max(1, Math.round(Number(b.slots)) || 1)),
    status: 'open',
    createdAt: now(),
  };
  if (!job.title || !job.area || !job.pay) fail(400, 'Please fill job title, area and pay.');
  db.jobs.push(job);
  return job;
}

function inviteWorker(employer, job, worker) {
  if (job.employerId !== employer.id) fail(403, 'You can only invite workers to your own jobs.');
  if (job.status !== 'open') fail(400, 'Reopen this job before inviting workers.');
  if (db.bookings.some((x) => x.jobId === job.id && x.workerId === worker.id && x.status !== 'rejected')) {
    fail(409, 'This worker is already booked or invited for this job.');
  }
  if (slotsLeft(job) <= 0) fail(400, 'All worker slots for this job are full.');
  const booking = { id: uid(), jobId: job.id, workerId: worker.id, status: 'invited', rating: null, review: '', createdAt: now() };
  db.bookings.push(booking);
  return booking;
}

// Which current statuses an employer may move a booking out of, per target status.
const EMPLOYER_TRANSITIONS = {
  accepted: ['booked'],
  rejected: ['booked', 'invited', 'accepted'],
  no_show: ['booked', 'accepted'],
  completed: ['booked', 'accepted', 'completion_requested'],
};

function setBookingStatus(employer, booking, b) {
  const job = db.jobs.find((j) => j.id === booking.jobId);
  if (!job || job.employerId !== employer.id) fail(403, 'You can only manage bookings for your own jobs.');
  const next = b.status;
  if (!EMPLOYER_TRANSITIONS[next]) fail(400, 'Invalid booking status.');
  const prev = booking.status || 'booked';
  if (prev === next) return booking;
  if (!EMPLOYER_TRANSITIONS[next].includes(prev)) fail(400, `A ${prev.replace('_', ' ')} booking cannot be marked ${next.replace('_', ' ')}.`);
  booking.status = next;
  booking.updatedAt = now();
  const worker = db.users.find((x) => x.id === booking.workerId);
  if (!worker) return booking;
  if (next === 'accepted') checkAndApplyRehire(worker, booking);
  if (next === 'no_show' && !booking.noShowCounted) {
    booking.noShowCounted = true;
    const s = worker.karyaStats || (worker.karyaStats = defaultKaryaStats());
    s.noShowOrCancel = Number(s.noShowOrCancel || 0) + 1;
    recalculateKaryaScore(worker);
  }
  if (next === 'completed') {
    worker.completedJobs = Number(worker.completedJobs || 0) + 1;
    const stars = Number(b.rating);
    if (stars >= 1 && stars <= 5 && !booking.rating) {
      booking.rating = Math.round(stars);
      booking.review = clean(b.review, 200);
      worker.ratingSum = Number(worker.ratingSum || 0) + booking.rating;
      worker.ratingCount = Number(worker.ratingCount || 0) + 1;
    }
    if (!booking.karyaApplied) {
      booking.karyaApplied = true;
      checkAndApplyRehire(worker, booking);
      const s = worker.karyaStats || (worker.karyaStats = defaultKaryaStats());
      s.confirmedCompleted = Number(s.confirmedCompleted || 0) + 1;
      booking.onTime = Boolean(b.onTime);
      booking.paymentConfirmed = Boolean(b.paymentConfirmed);
      booking.photoAccepted = Boolean(b.photoAccepted);
      booking.disputed = Boolean(b.disputed);
      booking.invalidEvidence = Boolean(b.invalidEvidence);
      if (booking.onTime) s.onTime = Number(s.onTime || 0) + 1;
      if (booking.paymentConfirmed) s.paymentConfirmed = Number(s.paymentConfirmed || 0) + 1;
      if (booking.photoAccepted) s.photoAccepted = Number(s.photoAccepted || 0) + 1;
      if ((booking.rating && booking.rating >= 4) || b.positiveFeedback === true) {
        s.positiveFeedback = Number(s.positiveFeedback || 0) + 1;
      }
      if (booking.disputed) s.disputed = Number(s.disputed || 0) + 1;
      if (booking.invalidEvidence) s.invalidEvidence = Number(s.invalidEvidence || 0) + 1;
      recalculateKaryaScore(worker);
      const hist = Array.isArray(worker.completedHistory) ? worker.completedHistory : (worker.completedHistory = []);
      if (!hist.some((h) => h.bookingId === booking.id)) {
        hist.unshift({
          bookingId: booking.id,
          jobId: job.id,
          title: job.title,
          skill: job.skill,
          area: job.area,
          pay: job.pay,
          payType: job.payType || 'day',
          employerId: job.employerId,
          employerName: employer.name,
          rating: booking.rating || null,
          review: booking.review || '',
          onTime: booking.onTime,
          paymentConfirmed: booking.paymentConfirmed,
          photoAccepted: booking.photoAccepted,
          disputed: booking.disputed,
          invalidEvidence: booking.invalidEvidence,
          completedAt: now(),
        });
      }
    }
  }
  return booking;
}

function acceptInvite(u, booking) {
  if (booking.status !== 'invited') fail(400, 'This job offer is no longer waiting for acceptance.');
  booking.status = 'accepted';
  booking.updatedAt = now();
  checkAndApplyRehire(u, booking);
  return booking;
}

function markWorkerDone(u, booking, note) {
  if (booking.status === 'completed') fail(400, 'This job is already confirmed completed.');
  if (!['accepted', 'booked', 'completion_requested'].includes(booking.status)) {
    fail(400, 'Accept or book the job before marking work done.');
  }
  booking.status = 'completion_requested';
  booking.workerDoneAt = now();
  if (note) booking.workerNote = clean(note, 200);
  return booking;
}

// Worker cancels a booking. Cancelling an accepted job counts as a no-show/cancellation (-0.20).
function cancelBooking(u, booking) {
  if (booking.status === 'completed') fail(400, 'Completed jobs cannot be cancelled.');
  if (booking.status === 'no_show') fail(400, 'This booking is already closed.');
  db.bookings.splice(db.bookings.indexOf(booking), 1);
  if (booking.status === 'accepted') {
    const s = u.karyaStats || (u.karyaStats = defaultKaryaStats());
    s.noShowOrCancel = Number(s.noShowOrCancel || 0) + 1;
    recalculateKaryaScore(u);
  }
  return booking;
}

const jobEmployerId = (booking) => (db.jobs.find((j) => j.id === booking.jobId) || {}).employerId;

// Skill lessons: curated SKILL_LESSONS ids, or one AI-coach session per skill ("ai-<skill>").
function completeLesson(u, lessonId, method) {
  const id = clean(lessonId, 60);
  let lesson = SKILL_LESSONS.find((l) => l.id === id);
  if (!lesson) {
    const aiSkill = (id.match(/^ai-([a-z]+)$/) || [])[1];
    if (!SKILLS.includes(aiSkill)) fail(400, 'Unknown lesson.');
    lesson = { id, skill: aiSkill, title: `AI Skill Coaching (${aiSkill})` };
  }
  const list = Array.isArray(u.completedLessons) ? u.completedLessons : (u.completedLessons = []);
  if (list.some((x) => x.lessonId === lesson.id)) return { lesson, addedPoints: 0 };
  list.unshift({
    lessonId: lesson.id,
    skill: lesson.skill,
    title: lesson.title,
    method: method === 'ai_coach' || id.startsWith('ai-') ? 'ai_coach' : 'youtube',
    points: 0.05,
    completedAt: now(),
  });
  const s = u.karyaStats || (u.karyaStats = defaultKaryaStats());
  s.skillModules = Number(s.skillModules || 0) + 1;
  recalculateKaryaScore(u);
  return { lesson, addedPoints: 0.05 };
}

function workerCardView(w) {
  return {
    id: w.id, name: w.name, phone: w.phone,
    skill: w.profile.skill, area: w.profile.area, experience: w.profile.experience,
    ...workerRating(w),
  };
}

function searchWorkers({ skill = '', area = '' } = {}) {
  const a = String(area || '').toLowerCase().trim();
  return db.users
    .filter((w) => w.role === 'worker' && w.profile && w.profile.skill)
    .filter((w) => (!skill || w.profile.skill === skill) && (!a || (w.profile.area || '').toLowerCase().includes(a)))
    .sort((x, y) => (y.karyaScore || 3) - (x.karyaScore || 3));
}

function pushMessage(u, from, text) {
  const list = Array.isArray(u.messages) ? u.messages : (u.messages = []);
  list.push({ from, text, at: now() });
  if (list.length > MAX_MESSAGES) list.splice(0, list.length - MAX_MESSAGES);
}

async function handleApi(req, res, url) {
  await ensureDb();
  const p = url.pathname;
  const m = req.method;

  // Real Phone + Password authentication (stored with scrypt salt:hash in DB)
  if (m === 'POST' && p === '/api/auth/register') {
    const b = await readBody(req);
    const u = await registerWithPassword(b);
    return send(res, 201, authPayload(u));
  }

  if (m === 'POST' && p === '/api/auth/login') {
    const b = await readBody(req);
    const u = await loginWithPassword(b);
    return send(res, 200, authPayload(u));
  }

  // Pre-login Voice KYC TTS (capped to short prompts)
  if (m === 'POST' && p === '/api/auth/tts') {
    const b = await readBody(req);
    const text = clean(b.text, 300);
    if (!text) fail(400, 'Nothing to read.');
    return await synthesizeSpeech(res, text, b.lang);
  }

  if (m === 'GET' && p === '/api/health') {
    return send(res, 200, {
      ok: true,
      storage: KV_URL && KV_TOKEN ? 'kv' : 'file',
      voice: Boolean(KOALA_KEY),
      textAi: Boolean(GEMINI_KEY),
      users: db.users.length,
      jobs: db.jobs.length,
    });
  }

  // Everything below needs a signed-in user (tools use the per-call tool secret instead).
  const auth = requestAuth(req, url);
  const isGuestCall = auth.tool && auth.userId.startsWith('guest-');
  const isGuestPath = p === '/api/events' || p === '/api/events/poll' || p === '/api/screen-state'
    || p === '/api/heykoala/token' || p === '/api/heykoala/webhook' || p === '/api/heykoala/events';
  if (!auth.userId && !isGuestPath) fail(401, 'Please sign in again.');
  return authCtx.run(auth.userId ? auth : { userId: '', tool: false }, () => (
    p.startsWith('/api/heykoala/') ? handleHeyKoala(req, res, url, isGuestCall) : handleUserApi(req, res, url)
  ));
}

// Guest (pre-login) ids are random client-generated "guest-..." strings; signed-in users must
// use their own id from the session token.
function resolveEventsId(rawId) {
  const id = clean(rawId, 80);
  if (/^guest-[a-z0-9]{6,40}$/i.test(id)) return id;
  return getUser(id).id;
}

async function handleUserApi(req, res, url) {
  const p = url.pathname;
  const m = req.method;

  if (m === 'GET' && p === '/api/me') {
    const u = getUser(callerId());
    return send(res, 200, publicUser(u));
  }

  if (m === 'PUT' && p === '/api/user/lang') {
    const b = await readBody(req);
    const u = getUser(b.userId);
    u.lang = safeLang(b.lang);
    await saveDb();
    return send(res, 200, { lang: u.lang });
  }

  if (m === 'POST' && p === '/api/chat') {
    const b = await readBody(req);
    const u = getUser(b.userId, 'worker');
    if (b.lang && LANGS.includes(b.lang)) u.lang = b.lang;
    const text = clean(b.message, 500);
    if (!text) fail(400, 'Please type or speak a message.');
    pushMessage(u, 'me', text);
    const rule = botReply(u, text);
    const isCommand = rule.action || /^(jobs|work|reset|book\s+\d+|बुक|काम|कामे|வேலை|ಕೆಲಸ|ಬುಕ್)/i.test(text) || u.chatStep !== 'done';
    let reply = rule.reply;
    if (!isCommand && u.chatStep === 'done' && rule.reply === t(u).help) {
      const ai = await askAI(u, await getScreen(u.id));
      if (ai) reply = ai;
    }
    pushMessage(u, 'bot', reply);
    await saveDb();
    return send(res, 200, { reply, action: rule.action || null, profile: u.profile, chatStep: u.chatStep });
  }

  if (m === 'GET' && p === '/api/messages') {
    const u = getUser(url.searchParams.get('userId'), 'worker');
    return send(res, 200, { messages: u.messages || [] });
  }

  if (m === 'GET' && p === '/api/jobs') {
    const area = (url.searchParams.get('area') || '').toLowerCase().trim();
    const skill = url.searchParams.get('skill') || '';
    const me = callerId();
    const mine = new Set(db.bookings.filter((b) => b.workerId === me && b.status !== 'rejected').map((b) => b.jobId));
    const jobs = db.jobs
      .filter((j) => {
        if (j.status !== 'open') return false;
        if (area && !j.area.toLowerCase().includes(area) && !j.title.toLowerCase().includes(area)) return false;
        if (skill && j.skill !== skill) return false;
        return true;
      })
      .map((j) => ({ ...jobView(j), booked: mine.has(j.id) }))
      // Bookable first, then newest
      .sort((a, b) => (Number(a.booked || a.bookedCount >= a.slots) - Number(b.booked || b.bookedCount >= b.slots))
        || String(b.createdAt).localeCompare(String(a.createdAt)));
    return send(res, 200, { jobs });
  }

  if (m === 'POST' && p === '/api/jobs') {
    const b = await readBody(req);
    const u = getUser(b.userId, 'employer');
    const job = createJob(u, b);
    await saveDb();
    return send(res, 201, jobView(job));
  }

  if (m === 'GET' && p === '/api/jobs/mine') {
    const u = getUser(url.searchParams.get('userId'), 'employer');
    const jobs = db.jobs.filter((j) => j.employerId === u.id).reverse().map((j) => ({
      ...jobView(j),
      workers: db.bookings.filter((b) => b.jobId === j.id).map((b) => {
        const w = db.users.find((x) => x.id === b.workerId);
        if (!w) return null;
        return {
          bookingId: b.id,
          status: b.status || 'booked',
          rating: b.rating || null,
          name: w.name,
          phone: w.phone,
          skill: (w.profile || {}).skill || '',
          ...workerRating(w),
        };
      }).filter(Boolean),
    }));
    return send(res, 200, { jobs });
  }

  const jobAction = p.match(/^\/api\/jobs\/([^/]+)\/(close|reopen)$/);
  if (m === 'POST' && jobAction) {
    const b = await readBody(req);
    const u = getUser(b.userId, 'employer');
    const job = db.jobs.find((j) => j.id === jobAction[1]);
    if (!job) fail(404, 'Job not found.');
    if (job.employerId !== u.id) fail(403, `You can only ${jobAction[2]} your own jobs.`);
    job.status = jobAction[2] === 'close' ? 'closed' : 'open';
    await saveDb();
    return send(res, 200, jobView(job));
  }

  const invite = p.match(/^\/api\/jobs\/([^/]+)\/invite$/);
  if (m === 'POST' && invite) {
    const b = await readBody(req);
    const u = getUser(b.userId, 'employer');
    const job = db.jobs.find((j) => j.id === invite[1]);
    if (!job) fail(404, 'Job not found.');
    const worker = findUser(b.workerId, 'worker');
    const booking = inviteWorker(u, job, worker);
    await saveDb();
    await pushUiEvent(worker.id, { type: 'refresh', message: `${u.name} invited you for "${job.title}".` });
    return send(res, 201, bookingView(booking));
  }

  if (m === 'POST' && p === '/api/bookings') {
    const b = await readBody(req);
    const u = getUser(b.userId, 'worker');
    const job = db.jobs.find((j) => j.id === b.jobId);
    if (!job) fail(404, 'Job not found.');
    const booking = bookJob(u, job);
    await saveDb();
    await pushUiEvent(job.employerId, { type: 'refresh', message: `${u.name} booked "${job.title}".` });
    return send(res, 201, bookingView(booking));
  }

  if (m === 'GET' && p === '/api/bookings') {
    const u = getUser(url.searchParams.get('userId'));
    const list = u.role === 'worker'
      ? db.bookings.filter((b) => b.workerId === u.id)
      : db.bookings.filter((b) => jobEmployerId(b) === u.id);
    return send(res, 200, { bookings: list.slice().reverse().map(bookingView).filter(Boolean) });
  }

  // Employer updates booking status (accepted / rejected / completed / no_show + star rating & Karya Score)
  const bStatus = p.match(/^\/api\/bookings\/([^/]+)\/status$/);
  if (m === 'POST' && bStatus) {
    const b = await readBody(req);
    const u = getUser(b.userId, 'employer');
    const booking = db.bookings.find((x) => x.id === bStatus[1]);
    if (!booking) fail(404, 'Booking not found.');
    setBookingStatus(u, booking, b);
    await saveDb();
    await pushUiEvent(booking.workerId, { type: 'refresh' });
    return send(res, 200, bookingView(booking));
  }

  // Worker marks work as done -> automatically sends confirmation notification to employer
  const wDone = p.match(/^\/api\/bookings\/([^/]+)\/worker-done$/);
  if (m === 'POST' && wDone) {
    const b = await readBody(req);
    const u = getUser(b.userId, 'worker');
    const booking = db.bookings.find((x) => x.id === wDone[1] && x.workerId === u.id);
    if (!booking) fail(404, 'Booking not found.');
    markWorkerDone(u, booking, b.note);
    await saveDb();
    const job = db.jobs.find((j) => j.id === booking.jobId);
    if (job) {
      await pushUiEvent(job.employerId, {
        type: 'worker_done',
        message: `${u.name} marked "${job.title}" as done. Please confirm completion.`,
      });
    }
    return send(res, 200, { ok: true, booking: bookingView(booking), message: 'Confirmation sent to employer.' });
  }

  // Worker accepts an employer invitation
  const wAccept = p.match(/^\/api\/bookings\/([^/]+)\/accept$/);
  if (m === 'POST' && wAccept) {
    const b = await readBody(req);
    const u = getUser(b.userId, 'worker');
    const booking = db.bookings.find((x) => x.id === wAccept[1] && x.workerId === u.id);
    if (!booking) fail(404, 'Invitation not found.');
    acceptInvite(u, booking);
    await saveDb();
    await pushUiEvent(jobEmployerId(booking), { type: 'refresh', message: `${u.name} accepted your job offer.` });
    return send(res, 200, bookingView(booking));
  }

  // Worker cancels own booking (penalizes Karya Score -0.20 if already accepted).
  const cancel = p.match(/^\/api\/bookings\/([^/]+)$/);
  if (m === 'DELETE' && cancel) {
    const u = getUser(url.searchParams.get('userId'), 'worker');
    const booking = db.bookings.find((b) => b.id === cancel[1] && b.workerId === u.id);
    if (!booking) fail(404, 'Booking not found.');
    cancelBooking(u, booking);
    await saveDb();
    await pushUiEvent(jobEmployerId(booking), { type: 'refresh' });
    return send(res, 200, { ok: true, karyaScore: u.karyaScore });
  }

  if (m === 'PUT' && p === '/api/profile') {
    const b = await readBody(req);
    const u = getUser(b.userId, 'worker');
    const expMatch = String(b.experience ?? '').match(/\d+/);
    const skill = clean(b.skill, 40);
    u.profile = {
      skill: skill ? normalizeSkill(skill) : '',
      area: clean(b.area, 80),
      experience: expMatch ? expMatch[0].slice(0, 3) : '',
    };
    if (u.profile.skill && u.profile.area) u.chatStep = 'done';
    await saveDb();
    return send(res, 200, { profile: u.profile });
  }

  // Worker Skills & Upskilling (YouTube training + AI Coach -> +0.05 Karya Score per completed lesson)
  if (m === 'GET' && p === '/api/skills/lessons') {
    const u = getUser(url.searchParams.get('userId'), 'worker');
    const skillParam = clean(url.searchParams.get('skill'), 30);
    const reqLang = safeLang(url.searchParams.get('lang') || u.lang);
    const langWord = { en: 'english', hi: 'hindi', mr: 'marathi', ta: 'tamil', kn: 'kannada' }[reqLang];
    const doneSet = new Set((u.completedLessons || []).map((x) => x.lessonId));
    const list = SKILL_LESSONS
      .filter((l) => !skillParam || skillParam === 'all' || l.skill === skillParam || l.skill === 'other')
      .map((l) => ({
        ...l,
        youtubeUrl: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${l.query} ${langWord}`)}`,
        points: 0.05,
        completed: doneSet.has(l.id),
      }));
    return send(res, 200, {
      lessons: list,
      karyaScore: typeof u.karyaScore === 'number' ? u.karyaScore : recalculateKaryaScore(u),
      karyaStats: u.karyaStats || defaultKaryaStats(),
      completedLessons: u.completedLessons || [],
    });
  }

  if (m === 'POST' && p === '/api/skills/complete') {
    const b = await readBody(req);
    const u = getUser(b.userId, 'worker');
    const { addedPoints } = completeLesson(u, b.lessonId, b.method);
    if (addedPoints) await saveDb();
    return send(res, 200, {
      ok: true,
      addedPoints,
      karyaScore: u.karyaScore,
      karyaStats: u.karyaStats,
      completedLessons: u.completedLessons,
    });
  }

  if (m === 'POST' && p === '/api/skills/ai-coach') {
    const b = await readBody(req);
    const u = getUser(b.userId, 'worker');
    if (b.lang && LANGS.includes(b.lang)) u.lang = b.lang;
    const reply = await skillCoachReply(u, b.skill, b.question);
    return send(res, 200, { ok: true, reply });
  }

  if (m === 'GET' && p === '/api/workers') {
    getUser(url.searchParams.get('userId'), 'employer');
    const skill = url.searchParams.get('skill') || '';
    const area = url.searchParams.get('area') || '';
    return send(res, 200, { workers: searchWorkers({ skill, area }).map(workerCardView) });
  }

  if (m === 'GET' && p === '/api/dashboard') {
    const u = getUser(url.searchParams.get('userId'));
    if (u.role === 'worker') {
      const pr = u.profile || { skill: '', area: '', experience: '' };
      const bookings = db.bookings.filter((b) => b.workerId === u.id).reverse().map(bookingView).filter(Boolean);
      const nearby = matchingJobs(u).reverse().map(jobView);
      const filled = [pr.skill, pr.area, pr.experience].filter(Boolean).length;
      return send(res, 200, {
        profile: pr,
        user: publicUser(u),
        stats: {
          complete: Math.round((filled / 3) * 100),
          nearby: nearby.length,
          bookings: bookings.length,
          invites: bookings.filter((b) => b.status === 'invited').length,
        },
        nearby: nearby.slice(0, 6),
        bookings,
      });
    }
    const mine = db.jobs.filter((j) => j.employerId === u.id);
    const ids = new Set(mine.map((j) => j.id));
    const bookings = db.bookings.filter((b) => ids.has(b.jobId)).reverse().map(bookingView).filter(Boolean);
    return send(res, 200, {
      user: publicUser(u),
      stats: {
        open: mine.filter((j) => j.status === 'open').length,
        total: mine.length,
        bookings: bookings.length,
        pending: bookings.filter((b) => ['booked', 'completion_requested'].includes(b.status)).length,
      },
      jobs: mine.map(jobView),
      bookings,
    });
  }

  // Voice out: HeyKoala TTS (Sarvam bulbul:v3 for en-IN, hi-IN, mr-IN, ta-IN, kn-IN).
  if (m === 'POST' && p === '/api/tts') {
    const b = await readBody(req);
    const u = getUser(b.userId);
    const text = clean(b.text, 500);
    if (!text) fail(400, 'Nothing to read.');
    return await synthesizeSpeech(res, text, b.lang || u.lang);
  }

  // Server-Sent Events stream for real-time UI updates (works for guest-... pre-login too)
  if (m === 'GET' && p === '/api/events') {
    const uId = resolveEventsId(url.searchParams.get('userId'));
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    let set = sseClients.get(uId);
    if (!set) { set = new Set(); sseClients.set(uId, set); }
    set.add(res);
    // Flush anything queued while the client was disconnected
    for (const ev of await drainUiEvents(uId)) res.write(`data: ${JSON.stringify(ev)}\n\n`);
    const keepAlive = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
    req.on('close', () => {
      clearInterval(keepAlive);
      set.delete(res);
      if (set.size === 0) sseClients.delete(uId);
    });
    return;
  }

  // Polling fallback for serverless platforms (Vercel) where SSE isn't shared across instances
  if (m === 'GET' && p === '/api/events/poll') {
    const uId = resolveEventsId(url.searchParams.get('userId'));
    const events = await drainUiEvents(uId);
    return send(res, 200, { events });
  }

  // Sync current customer screen state so the LLM can "see the screen" live
  if (m === 'POST' && p === '/api/screen-state') {
    const b = await readBody(req);
    const id = resolveEventsId(b.userId);
    const sc = b.screen && typeof b.screen === 'object' ? b.screen : {};
    const sanitized = {
      tab: clean(sc.tab, 30) || 'home',
      pageTitle: clean(sc.pageTitle, 80),
      filters: sc.filters && typeof sc.filters === 'object' ? sc.filters : {},
      visibleItems: Array.isArray(sc.visibleItems) ? sc.visibleItems.slice(0, 15) : [],
      formDraft: sc.formDraft && typeof sc.formDraft === 'object' ? sc.formDraft : undefined,
      summary: clean(sc.summary, 300),
      updatedAt: now(),
    };
    if (JSON.stringify(sanitized).length > 20000) fail(413, 'Screen state too large.');
    if (id.startsWith('guest-')) {
      const prev = await getGuest(id);
      await ephSet(`guest:${id}`, { ...prev, lang: safeLang(b.lang || prev.lang), screen: { role: 'guest', ...sanitized } }, 1800);
      return send(res, 200, { ok: true, screen: sanitized });
    }
    const u = getUser(id);
    sanitized.role = u.role;
    await ephSet(`screen:${u.id}`, sanitized, 6 * 3600);
    return send(res, 200, { ok: true, screen: sanitized });
  }

  fail(404, 'Not found');
}

async function handleHeyKoala(req, res, url, isGuestCall) {
  const p = url.pathname;
  const m = req.method;

  // HeyKoala Live WebCall token endpoint (used when server has a public HTTPS URL)
  if (m === 'POST' && p === '/api/heykoala/token') {
    const b = await readBody(req);
    const isLogin = b.mode === 'login' || String(b.userId || '').startsWith('guest-');
    let identity;
    let participantName = 'Guest Worker';
    let userLang = safeLang(b.lang);
    if (isLogin) {
      identity = resolveEventsId(b.userId);
      if (!identity.startsWith('guest-')) fail(400, 'Voice login needs a guest session.');
      const prev = await getGuest(identity);
      await ephSet(`guest:${identity}`, { ...prev, lang: userLang }, 1800);
    } else {
      const u = getUser(b.userId, b.role === 'employer' ? 'employer' : 'worker');
      if (b.lang && LANGS.includes(b.lang) && u.lang !== b.lang) { u.lang = b.lang; await saveDb(); }
      identity = u.id;
      participantName = u.name;
      userLang = safeLang(u.lang);
    }
    if (!KOALA_KEY) return send(res, 200, { available: false, reason: 'api_key_missing' });
    const publicBase = detectPublicBase(req);
    if (!publicBase) return send(res, 200, { available: false, reason: 'public_url_required' });
    try {
      const up = await fetch('https://worker.heykoala.ai/webCall', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': KOALA_KEY },
        body: JSON.stringify({
          participant_name: participantName,
          participant_identity: identity,
          webhook_url: `${publicBase}/api/heykoala/webhook`,
          metadata: { userId: identity, lang: userLang, mode: isLogin ? 'login' : 'user', publicBase, sig: metaSigFor(identity) },
          noise_cancellation: true,
          noise_cancellation_provider: 'krisp_viva',
          noise_cancellation_level: 75,
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!up.ok) return send(res, 200, { available: false, reason: `upstream_${up.status}` });
      const data = await up.json();
      return send(res, 200, { available: true, ...data });
    } catch {
      return send(res, 200, { available: false, reason: 'network_error' });
    }
  }

  // HeyKoala agent config webhook (called by HeyKoala LiveKit agent). Metadata is signed by /token
  // so outsiders can't fetch per-user tool secrets.
  if (m === 'POST' && p === '/api/heykoala/webhook') {
    const b = await readBody(req);
    const meta = b.metadata || {};
    const id = clean(meta.userId, 80);
    if (!id || !safeEqual(meta.sig, metaSigFor(id))) fail(401, 'Unknown call.');
    const baseUrl = String(meta.publicBase || detectPublicBase(req) || `http://127.0.0.1:${PORT}`).replace(/\/+$/, '');
    if (meta.mode === 'login' || id.startsWith('guest-')) {
      const gs = await getGuest(id);
      return send(res, 200, buildLoginHeyKoalaConfig(id, meta.lang || gs.lang, baseUrl, gs));
    }
    const u = db.users.find((x) => x.id === id);
    if (!u) fail(404, 'User not found.');
    return send(res, 200, buildHeyKoalaConfig(u, baseUrl, await getScreen(u.id)));
  }

  // HeyKoala call lifecycle events webhook
  if (m === 'POST' && p === '/api/heykoala/events') {
    const b = await readBody(req);
    const ev = b.event || b.type || '';
    const userId = clean(b.participant_identity || (b.metadata && b.metadata.userId), 80);
    const known = userId && (userId.startsWith('guest-') || db.users.some((x) => x.id === userId));
    if (known && (ev === 'room_finished' || ev === 'participant_left')) {
      await pushUiEvent(userId, { type: 'refresh' });
    }
    return send(res, 200, { ok: true });
  }

  if (!p.startsWith('/api/heykoala/tools/')) fail(404, 'Not found');

  // ---- HeyKoala LLM Tools ("hands and legs" + live screen visibility) ----
  // Authenticated by requestAuth(): x-tool-user + x-tool-secret bound to exactly one user/guest.
  const toolUser = callerId();

  if (m === 'GET' && p === '/api/heykoala/tools/screen') {
    if (isGuestCall) {
      const gs = await getGuest(toolUser);
      return send(res, 200, {
        role: 'guest',
        lang: safeLang(gs.lang),
        screen: gs.screen || { tab: 'voiceKyc', summary: 'Customer is on Voice Login screen.' },
      });
    }
    const u = getUser(toolUser);
    return send(res, 200, {
      role: u.role,
      name: u.name,
      lang: safeLang(u.lang),
      screen: (await getScreen(u.id)) || { tab: 'home', summary: 'Customer is on the home dashboard.' },
    });
  }

  if (m === 'POST' && (p === '/api/heykoala/tools/login-register' || p === '/api/heykoala/tools/login-signin')) {
    if (!isGuestCall) fail(403, 'Already signed in.');
    const b = await readBody(req);
    const gs = await getGuest(toolUser);
    const u = p.endsWith('login-register')
      ? await registerWithPassword({ role: 'worker', name: b.name, phone: b.phone, password: b.password, lang: b.lang || gs.lang, method: 'voice' })
      : await loginWithPassword({ role: 'worker', phone: b.phone, password: b.password, lang: gs.lang });
    await ephDel(`guest:${toolUser}`);
    const userPayload = authPayload(u);
    await pushUiEvent(toolUser, { type: 'voice_logged_in', user: userPayload });
    return send(res, 200, { ok: true, user: publicUser(u) });
  }

  if (isGuestCall) fail(403, 'Please sign in first.');

  if (m === 'GET' && p === '/api/heykoala/tools/status') {
    const u = getUser(toolUser, 'worker');
    const nearby = matchingJobs(u).slice(0, 5).map(jobView);
    const bookings = db.bookings.filter((b) => b.workerId === u.id).map(bookingView).filter(Boolean);
    return send(res, 200, { profile: u.profile || {}, rating: workerRating(u), nearbyJobs: nearby, bookings });
  }

  if (m === 'POST' && p === '/api/heykoala/tools/profile') {
    const b = await readBody(req);
    const u = getUser(toolUser, 'worker');
    const pr = u.profile || (u.profile = { skill: '', area: '', experience: '' });
    if (b.skill) pr.skill = normalizeSkill(b.skill);
    if (b.area) pr.area = clean(b.area, 80);
    if (b.experience !== undefined) {
      const mExp = String(b.experience).match(/\d+/);
      pr.experience = mExp ? mExp[0].slice(0, 3) : pr.experience;
    }
    if (pr.skill && pr.area) u.chatStep = 'done';
    await saveDb();
    await pushUiEvent(u.id, { type: 'refresh' });
    return send(res, 200, { ok: true, profile: pr, nearbyJobs: matchingJobs(u).slice(0, 5).map(jobView) });
  }

  if (m === 'GET' && p === '/api/heykoala/tools/jobs') {
    const u = getUser(toolUser, 'worker');
    const rawSkill = clean(url.searchParams.get('skill'), 30);
    const skill = rawSkill ? normalizeSkill(rawSkill) : '';
    const area = clean(url.searchParams.get('area'), 80);
    const list = openJobsFor(u, { skill, area }).slice(0, 6).map(jobView);
    u.lastJobs = list.map((j) => j.id);
    await saveDb();
    await pushUiEvent(u.id, { type: 'filter_jobs', skill, area });
    return send(res, 200, { jobs: list.map((j, i) => ({ index: i + 1, ...j })) });
  }

  if (m === 'POST' && p === '/api/heykoala/tools/book') {
    const b = await readBody(req);
    const u = getUser(toolUser, 'worker');
    const q = String(b.jobId || '').trim();
    let job = db.jobs.find((j) => j.id === q);
    if (!job && /^\d+$/.test(q)) {
      const hit = screenItem(await getScreen(u.id), q, 'job');
      if (hit) job = db.jobs.find((j) => j.id === hit.id);
      if (!job) {
        const pool = (u.lastJobs && u.lastJobs.length) ? u.lastJobs : matchingJobs(u).map((x) => x.id);
        job = db.jobs.find((j) => j.id === pool[Number(q) - 1]);
      }
    }
    if (!job && q) {
      job = db.jobs.find((j) => j.status === 'open' && j.title.toLowerCase().includes(q.toLowerCase()));
    }
    if (!job) fail(404, 'Job not found.');
    const booking = bookJob(u, job);
    await saveDb();
    await pushUiEvent(u.id, { type: 'booked', booking: bookingView(booking) });
    await pushUiEvent(job.employerId, { type: 'refresh', message: `${u.name} booked "${job.title}".` });
    return send(res, 200, { ok: true, booking: bookingView(booking) });
  }

  if (m === 'POST' && p === '/api/heykoala/tools/cancel') {
    const b = await readBody(req);
    const u = getUser(toolUser, 'worker');
    const mine = db.bookings.filter((x) => x.workerId === u.id);
    const bk = b.bookingId
      ? mine.find((x) => x.id === b.bookingId)
      : [...mine].reverse().find((x) => !['completed', 'no_show'].includes(x.status));
    if (!bk) fail(404, 'No active booking found to cancel.');
    cancelBooking(u, bk);
    await saveDb();
    await pushUiEvent(u.id, { type: 'cancelled', bookingId: bk.id });
    await pushUiEvent(jobEmployerId(bk), { type: 'refresh' });
    return send(res, 200, { ok: true, cancelledId: bk.id, karyaScore: u.karyaScore });
  }

  if (m === 'POST' && p === '/api/heykoala/tools/accept') {
    const b = await readBody(req);
    const u = getUser(toolUser, 'worker');
    let bk = b.bookingId ? db.bookings.find((x) => x.id === b.bookingId && x.workerId === u.id) : null;
    if (!bk) {
      const invited = db.bookings.filter((x) => x.workerId === u.id && x.status === 'invited');
      bk = invited[invited.length - 1] || null;
    }
    if (!bk) fail(404, 'No pending job invitation found.');
    acceptInvite(u, bk);
    await saveDb();
    await pushUiEvent(u.id, { type: 'refresh' });
    await pushUiEvent(jobEmployerId(bk), { type: 'refresh', message: `${u.name} accepted your job offer.` });
    return send(res, 200, { ok: true, booking: bookingView(bk) });
  }

  if (m === 'POST' && p === '/api/heykoala/tools/worker-done') {
    const b = await readBody(req);
    const u = getUser(toolUser, 'worker');
    let bk = b.bookingId ? db.bookings.find((x) => x.id === b.bookingId && x.workerId === u.id) : null;
    if (!bk) {
      const active = db.bookings.filter((x) => x.workerId === u.id && ['accepted', 'booked'].includes(x.status));
      bk = active[active.length - 1] || null;
    }
    if (!bk) fail(404, 'No active booking found to mark as done.');
    markWorkerDone(u, bk, b.note);
    await saveDb();
    const job = db.jobs.find((j) => j.id === bk.jobId);
    await pushUiEvent(u.id, { type: 'refresh' });
    if (job) {
      await pushUiEvent(job.employerId, {
        type: 'worker_done',
        message: `${u.name} marked "${job.title}" as done. Please confirm completion.`,
      });
    }
    return send(res, 200, { ok: true, booking: bookingView(bk), message: 'Confirmation sent to employer.' });
  }

  if (m === 'GET' && p === '/api/heykoala/tools/employer-status') {
    const u = getUser(toolUser, 'employer');
    const snap = buildEmployerSnapshot(u);
    return send(res, 200, { employer: u.name, jobs: snap.myJobs, bookings: snap.bookings, workers: snap.workers });
  }

  if (m === 'POST' && p === '/api/heykoala/tools/post-job') {
    const b = await readBody(req);
    const u = getUser(toolUser, 'employer');
    const job = createJob(u, b);
    await saveDb();
    await pushUiEvent(u.id, { type: 'navigate', tab: 'jobs' });
    return send(res, 200, { ok: true, job: jobView(job) });
  }

  if (m === 'GET' && p === '/api/heykoala/tools/workers') {
    const u = getUser(toolUser, 'employer');
    const rawSkill = clean(url.searchParams.get('skill'), 30);
    const skill = rawSkill ? normalizeSkill(rawSkill) : '';
    const area = clean(url.searchParams.get('area'), 80);
    const list = searchWorkers({ skill, area }).slice(0, 12).map((w, i) => {
      const card = workerCardView(w);
      return {
        index: i + 1, id: card.id, name: card.name, skill: card.skill, area: card.area, experience: card.experience,
        karyaScore: card.karyaScore, rating: card.rating, completedJobs: card.completedJobs,
      };
    });
    await pushUiEvent(u.id, { type: 'filter_workers', skill, area });
    return send(res, 200, { workers: list });
  }

  if (m === 'POST' && p === '/api/heykoala/tools/invite') {
    const b = await readBody(req);
    const u = getUser(toolUser, 'employer');
    const myOpen = db.jobs.filter((j) => j.employerId === u.id && j.status === 'open');
    const job = myOpen.find((j) => j.id === b.jobId)
      || (b.jobId && myOpen.find((j) => j.title.toLowerCase().includes(String(b.jobId).toLowerCase())))
      || myOpen[myOpen.length - 1];
    if (!job) fail(400, 'No open job found to invite to. Post or reopen a job first.');

    const q = String(b.workerId || '').trim();
    const allWorkers = db.users.filter((x) => x.role === 'worker');
    let worker = allWorkers.find((x) => x.id === q);
    if (!worker && /^\d+$/.test(q)) {
      const hit = screenItem(await getScreen(u.id), q, 'worker');
      if (hit) worker = allWorkers.find((x) => x.id === hit.id);
    }
    if (!worker && q) worker = allWorkers.find((x) => x.name.toLowerCase().includes(q.toLowerCase()));
    if (!worker) fail(404, 'Worker not found.');

    const booking = inviteWorker(u, job, worker);
    await saveDb();
    await pushUiEvent(u.id, { type: 'refresh' });
    await pushUiEvent(worker.id, { type: 'refresh', message: `${u.name} invited you for "${job.title}".` });
    return send(res, 200, { ok: true, booking: bookingView(booking) });
  }

  if (m === 'POST' && p === '/api/heykoala/tools/job-status') {
    const b = await readBody(req);
    const u = getUser(toolUser, 'employer');
    const q = String(b.jobId || '').trim().toLowerCase();
    const job = db.jobs.find((j) => j.employerId === u.id && (j.id === b.jobId || (q && j.title.toLowerCase().includes(q))));
    if (!job) fail(404, 'Job not found.');
    job.status = b.action === 'reopen' ? 'open' : 'closed';
    await saveDb();
    await pushUiEvent(u.id, { type: 'refresh' });
    return send(res, 200, { ok: true, job: jobView(job) });
  }

  if (m === 'POST' && p === '/api/heykoala/tools/booking-status') {
    const b = await readBody(req);
    const u = getUser(toolUser, 'employer');
    const q = String(b.bookingId || '').trim();
    const mine = db.bookings.filter((x) => jobEmployerId(x) === u.id);
    let bk = mine.find((x) => x.id === q);
    if (!bk && /^\d+$/.test(q)) {
      const hit = screenItem(await getScreen(u.id), q, 'booking');
      if (hit) bk = mine.find((x) => x.id === hit.id);
    }
    if (!bk && q) {
      // Match by worker name, preferring bookings that are still active
      const byName = mine.filter((x) => {
        const w = db.users.find((y) => y.id === x.workerId);
        return w && w.name.toLowerCase().includes(q.toLowerCase());
      });
      bk = [...byName].reverse().find((x) => !['completed', 'rejected', 'no_show'].includes(x.status)) || byName[byName.length - 1];
    }
    if (!bk) fail(404, 'Booking not found.');
    setBookingStatus(u, bk, b);
    await saveDb();
    await pushUiEvent(u.id, { type: 'refresh' });
    await pushUiEvent(bk.workerId, { type: 'refresh' });
    return send(res, 200, { ok: true, booking: bookingView(bk) });
  }

  if (m === 'POST' && p === '/api/heykoala/tools/skill-complete') {
    const b = await readBody(req);
    const u = getUser(toolUser, 'worker');
    const skill = (u.profile && SKILLS.includes(u.profile.skill)) ? u.profile.skill : 'other';
    const lessonId = clean(b.lessonId, 60) || (b.method === 'youtube' ? 'gen-trust' : `ai-${skill}`);
    const { lesson, addedPoints } = completeLesson(u, lessonId, b.method);
    if (addedPoints) await saveDb();
    await pushUiEvent(u.id, { type: 'refresh' });
    return send(res, 200, { ok: true, addedPoints, karyaScore: u.karyaScore, lessonTitle: lesson.title });
  }

  if (m === 'POST' && p === '/api/heykoala/tools/ui') {
    const b = await readBody(req);
    const u = getUser(toolUser);
    const act = b.action;
    const validTabs = u.role === 'employer' ? ['home', 'jobs', 'workers', 'post'] : ['home', 'jobs', 'bookings', 'skills', 'profile'];
    if (act === 'navigate' && validTabs.includes(b.tab)) {
      await pushUiEvent(u.id, { type: 'navigate', tab: b.tab });
      return send(res, 200, { ok: true, navigatedTo: b.tab });
    }
    if (act === 'back') {
      await pushUiEvent(u.id, { type: 'back' });
      return send(res, 200, { ok: true });
    }
    if (act === 'set_language' && LANGS.includes(b.lang)) {
      u.lang = b.lang;
      await saveDb();
      await pushUiEvent(u.id, { type: 'set_lang', lang: b.lang });
      return send(res, 200, { ok: true, lang: b.lang });
    }
    if (act === 'toggle_theme') {
      await pushUiEvent(u.id, { type: 'toggle_theme' });
      return send(res, 200, { ok: true });
    }
    if ((act === 'call_employer' || act === 'whatsapp_employer') && u.role === 'worker') {
      const emp = findContactEmployer(u);
      if (!emp) return send(res, 200, { ok: false, message: 'No employer found. Search or book a job first.' });
      await pushUiEvent(u.id, {
        type: act === 'call_employer' ? 'call' : 'whatsapp',
        phone: emp.phone, name: emp.name, jobTitle: emp.jobTitle,
      });
      return send(res, 200, { ok: true, employer: emp });
    }
    fail(400, 'Unsupported UI action.');
  }

  fail(404, 'Not found');
}

function serveStatic(res, p) {
  if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (p === '/vendor/heykoala.js') {
    // Prefer the installed package; fall back to the copy made by `npm run build` (serverless bundles).
    const sdkFiles = [
      path.join(__dirname, '..', 'node_modules', '@heykoalaai', 'client', 'dist', 'index.js'),
      path.join(PUBLIC, 'vendor', 'heykoala.js'),
    ];
    const trySend = (i) => fs.readFile(sdkFiles[i], (err, buf) => {
      if (err) {
        if (i + 1 < sdkFiles.length) return trySend(i + 1);
        res.writeHead(404); return res.end('SDK not found');
      }
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
      res.end(buf);
    });
    return trySend(0);
  }
  const file = path.normalize(path.join(PUBLIC, p === '/' ? 'index.html' : p));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store, must-revalidate',
    });
    res.end(buf);
  });
}

async function handleRequest(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return serveStatic(res, url.pathname);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (res.headersSent) { try { res.end(); } catch {} return; }
    send(res, status, { error: status === 500 ? 'Server error. Please try again.' : e.message });
  }
}

const server = http.createServer(handleRequest);

if (require.main === module) {
  server.listen(PORT, HOST, () => console.log(`KaryaSaathi running at http://localhost:${PORT} (host ${HOST})`));
}

handleRequest.handleRequest = handleRequest;
handleRequest.botReply = botReply;
handleRequest.extractSkill = extractSkill;
handleRequest.extractOneShotProfile = extractOneShotProfile;
module.exports = handleRequest;
