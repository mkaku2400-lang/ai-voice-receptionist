// Voice server: the parts of the system that need code.
//   POST /vapi/tools   Vapi tool calls during a call: check_availability, book_appointment (GHL calendar).
//                      This is the only route meant to be public (through a tunnel), protected by x-tool-secret.
//   POST /dial         Call a new web lead now (speed-to-lead). Local only; n8n calls it.
//   POST /rescue       Missed call: text the lead through GHL and log it. Local only.
//   POST /give-up      Still no answer after the retry: tag the contact and give the team a task. Local only.
//   GET  /health
// Usage: node scripts/voice_server.mjs [--tunnel]
//   --tunnel starts a Cloudflare quick tunnel (cloudflared) for /vapi/tools and points the assistant's tools at it.
// Dialing: DIAL_MODE=phone uses Vapi's phone API (needs VAPI_PHONE_NUMBER_ID and a real number);
//          DIAL_MODE=web (default, for testing) runs the call as a web call with an AI test caller playing the lead.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, loadEnv, vapi, readState, writeState } from './lib.mjs';
import { loadGhlEnv, upsertContact, addNote, addTags, addTask, freeSlots, bookAppointment, sendSms, sayTime, TIMEZONE, usPhone } from './ghl.mjs';
import { assistantConfig } from './assistant_config.mjs';
import { runBridge } from './bridge.mjs';

await loadEnv();
await loadGhlEnv();
process.env.TOOL_SECRET ||= randomUUID();
const PORT = Number(process.env.VOICE_PORT || 8010);          // local: /dial, /rescue, /give-up
const PUBLIC_PORT = Number(process.env.TOOLS_PORT || 8011);   // tunneled: /vapi/tools only
const DIAL_MODE = process.env.DIAL_MODE || 'web';
const { id: assistantId } = await readState('assistant.json', {});
if (!assistantId) throw new Error('Run setup_vapi.mjs first');
if (!process.env.GHL_CALENDAR_ID) console.log('Warning: no GHL calendar yet (run setup_calendar.mjs); booking will fail.');
let toolsUrl = process.env.TOOLS_URL || '';

const EVENTS = path.join(ROOT, 'state', 'voice_events.jsonl');
async function logEvent(type, data) {
  const line = { at: new Date().toISOString(), type, ...data };
  console.log(`[${line.at.slice(11, 19)}] ${type}`, JSON.stringify(data).slice(0, 220));
  await mkdir(path.dirname(EVENTS), { recursive: true });
  await appendFile(EVENTS, JSON.stringify(line) + '\n');
}

// ---------- dates ----------
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
function localToday() {
  return new Date().toLocaleDateString('en-CA', { timeZone: TIMEZONE() }); // YYYY-MM-DD
}
function addDays(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function resolveDay(text) {
  const today = localToday();
  const t = String(text || '').toLowerCase().trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t < today ? today : t;
  if (!t || /today|asap|soon/.test(t)) return today;
  if (/tomorrow/.test(t)) return addDays(today, 1);
  if (/next week/.test(t)) {
    const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
    return addDays(today, ((8 - dow) % 7) || 7);
  }
  const i = WEEKDAYS.findIndex((w) => t.includes(w));
  if (i >= 0) {
    const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
    return addDays(today, ((i - dow + 7) % 7) || 7);
  }
  return today;
}

// ---------- tools ----------
const callContacts = new Map(); // Vapi call id -> GHL contact id, for outbound calls to known leads
const TOOLS = {
  async check_availability({ preferred_day }) {
    const day = resolveDay(preferred_day);
    const slots = await freeSlots(day, 5);
    if (!slots.length) return 'No open times in the next few days. Offer a call back from the team instead.';
    // Two on the asked day (or the first open day), plus the next day's first time.
    const first = slots[0].slice(0, 10);
    const pick = [...slots.filter((s) => s.startsWith(first)).slice(0, 2), slots.find((s) => !s.startsWith(first))].filter(Boolean);
    await logEvent('slots offered', { preferred_day, day, slots: pick });
    return 'Open times (say them naturally, offer at most two; pass the ISO value to book_appointment):\n' +
      pick.map((s) => `- ${sayTime(s)} | ${s}`).join('\n');
  },
  async book_appointment({ start_time, name, phone, problem, area }, call) {
    // On a call back to a web lead the contact is already known: book on it, never make a second one.
    let contact = callContacts.has(call?.id) ? { id: callContacts.get(call.id) } : null;
    if (contact) {
      await addTags(contact.id, ['booked-by-ai']);
    } else {
      const digits = String(phone || '').replace(/\D/g, '');
      if (!usPhone(phone).startsWith('+1') || usPhone(phone).length !== 12) {
        return `Not booked: the phone number has ${digits.length} digits and a US number has 10. ` +
          'Ask the caller to say the full number again, read it back, then call book_appointment again.';
      }
      contact = await upsertContact({ name, phone, tags: ['booked-by-ai'], source: 'AI voice assistant' });
    }
    const appt = await bookAppointment({
      contactId: contact.id, startIso: start_time,
      title: `Service visit: ${name} - ${String(problem || '').slice(0, 60)}`,
      notes: `${problem}${area ? `\nArea: ${area}` : ''}\nBooked by the AI voice assistant (call ${call?.id || 'n/a'}).`,
    });
    await addNote(contact.id, `Visit booked by the AI voice assistant for ${sayTime(start_time)}.\nJob: ${problem}${area ? `\nArea: ${area}` : ''}`);
    await logEvent('visit booked', { name, start_time, contactId: contact.id, appointmentId: appt?.id || appt?.appointment?.id });
    return `Booked for ${sayTime(start_time)}. Tell the caller it is booked and a technician will come in that two-hour window.`;
  },
};

async function handleTools(body) {
  const msg = body.message || {};
  const list = msg.toolCallList || msg.toolCalls || [];
  const results = [];
  for (const tc of list) {
    const name = tc.function?.name || tc.name;
    let args = tc.function?.arguments ?? tc.arguments ?? {};
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
    let result;
    try {
      result = TOOLS[name] ? await TOOLS[name](args, msg.call) : `Unknown tool ${name}`;
    } catch (e) {
      await logEvent('tool error', { name, error: String(e.message).slice(0, 200) });
      result = 'The calendar could not be reached. Do not book; tell the caller a team member will call back within one business day to set a time.';
    }
    results.push({ toolCallId: tc.id, result });
  }
  return { results };
}

// ---------- outbound calls ----------
const NOT_ANSWERED = ['customer-did-not-answer', 'customer-busy', 'voicemail', 'twilio-failed-to-connect-call', 'vonage-failed-to-connect-call'];

async function outboundOverrides(lead) {
  const first = String(lead.name || '').split(/\s+/)[0] || 'there';
  const extraPrompt = `This call: you are calling back a new web lead who filled in the form ${lead.received_at ? 'a moment ago' : 'recently'}.\n` +
    `Form details - name: ${lead.name}; phone: ${lead.phone}; area: ${lead.area || 'not given'}; message: "${lead.problem}".`;
  const model = (await assistantConfig({ toolsUrl, extraPrompt })).model;
  return {
    firstMessage: `Hi ${first}, this is Riley from Northside Heating and Plumbing. You just sent us a message about ${lead.problem_short || 'a job at your home'}. Is now a good time for a quick chat?`,
    firstMessageMode: 'assistant-speaks-first',
    model,
  };
}

async function waitForEnd(callId, maxMs = 8 * 60e3) {
  // Returns once the call has ended and Vapi's analysis is in (or 90 s after the end without it).
  const until = Date.now() + maxMs;
  let endedAt = 0;
  for (;;) {
    const c = await vapi('GET', `/call/${callId}`);
    if (c.status === 'ended') {
      endedAt ||= Date.now();
      if (c.analysis?.structuredData || NOT_ANSWERED.includes(c.endedReason) || Date.now() - endedAt > 90e3) return c;
    }
    if (Date.now() > until) return c;
    await new Promise((r) => setTimeout(r, 4000));
  }
}

async function dial(lead) {
  const t0 = lead.received_at ? new Date(lead.received_at).getTime() : Date.now();
  const contact = await upsertContact({
    name: lead.name, phone: lead.phone, email: lead.email,
    tags: lead.attempt > 1 ? ['call-retry'] : ['web-lead', 'speed-to-lead'], source: 'website form',
  });
  if (lead.attempt === 1 || !lead.attempt) await addNote(contact.id, `New web lead: "${lead.problem}". AI call back started automatically.`);
  let startedAfter = null;
  const markStart = async (callId) => {
    startedAfter = (Date.now() - t0) / 1000;
    callContacts.set(callId, contact.id);
    await logEvent('call started', { name: lead.name, attempt: lead.attempt || 1, callId, seconds_after_form: Number(startedAfter.toFixed(1)) });
  };

  if (lead.simulate_no_answer) {
    // Test only: there is no real phone to leave unanswered, so the no-answer outcome is simulated.
    await markStart('simulated');
    await new Promise((r) => setTimeout(r, 3000));
    await logEvent('no answer (simulated)', { name: lead.name, attempt: lead.attempt || 1 });
    return { answered: false, endedReason: 'customer-did-not-answer', simulated: true, contactId: contact.id, startedAfter };
  }

  const assistantOverrides = await outboundOverrides(lead);
  let callId;
  if (DIAL_MODE === 'phone') {
    const call = await vapi('POST', '/call', {
      assistantId, assistantOverrides, phoneNumberId: process.env.VAPI_PHONE_NUMBER_ID,
      customer: { number: lead.phone, name: lead.name },
    });
    callId = call.id;
    await markStart(callId);
  } else {
    if (!lead.persona_facts) throw new Error('DIAL_MODE=web needs persona_facts (the AI test caller playing this lead)');
    const r = await runBridge({
      persona: { label: `web lead ${lead.name}`, facts: lead.persona_facts },
      voiceIdx: lead.attempt || 0, receptionBody: { assistantId, assistantOverrides }, onStarted: markStart, quiet: true,
    });
    callId = r.receptionCallId;
  }
  const call = await waitForEnd(callId);
  const answered = !NOT_ANSWERED.includes(call.endedReason);
  const booked = call.analysis?.structuredData?.booked_visit || '';
  await logEvent('call ended', { name: lead.name, callId, endedReason: call.endedReason, answered, booked });
  return { answered, endedReason: call.endedReason, callId, contactId: contact.id, startedAfter, booked, summary: call.analysis?.summary || '' };
}

async function rescue({ contactId, name, problem_short }) {
  const first = String(name || '').split(/\s+/)[0] || 'there';
  const text = `Hi ${first}, this is Riley from Northside Heating & Plumbing. We just tried to call you about ${problem_short || 'your request'}. ` +
    'We will try again in a few minutes, or reply with a good time to call. Reply STOP to opt out.';
  await addTags(contactId, ['missed-call-rescue']);
  try {
    await sendSms(contactId, text);
    await logEvent('rescue sms sent', { name });
    return { sms_sent: true, text };
  } catch (e) {
    // e.g. no SMS number in the GHL account yet: keep the text on the contact so nothing is lost.
    await addNote(contactId, `Missed-call text (NOT sent: ${String(e.message).slice(0, 120)}):\n${text}`);
    await logEvent('rescue sms not sent', { name, reason: String(e.message).slice(0, 160) });
    return { sms_sent: false, text, reason: String(e.message).slice(0, 160) };
  }
}

async function giveUp({ contactId, name, problem_short }) {
  await addTags(contactId, ['no-answer']);
  await addTask(contactId, `Call ${name}: AI call and retry not answered`, `Web lead about ${problem_short || 'a job'}. A text was sent after the first missed call.`, 60);
  await logEvent('handed to team', { name });
  return { ok: true };
}

// ---------- tunnel ----------
async function startTunnel() {
  const exe = process.env.CLOUDFLARED || 'D:/Tools/cloudflared/cloudflared.exe';
  const p = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PUBLIC_PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  process.on('exit', () => p.kill());
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('cloudflared gave no URL in 40 s')), 40e3);
    const onData = (d) => {
      const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m) { clearTimeout(timer); resolve(m[0]); }
    };
    p.stdout.on('data', onData); p.stderr.on('data', onData);
  });
  // The public name needs a few seconds before it resolves everywhere.
  for (let i = 0; i < 15; i++) {
    try { if ((await fetch(url + '/health')).ok) break; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return url;
}

// ---------- http ----------
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
const readBody = (req) => new Promise((resolve) => {
  let s = ''; req.on('data', (c) => { s += c; if (s.length > 1e6) req.destroy(); });
  req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch { resolve({}); } });
});
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

// Public server (the only one behind the tunnel): Vapi tool calls only.
http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true });
    if (req.method === 'POST' && req.url === '/vapi/tools') {
      if (req.headers['x-tool-secret'] !== process.env.TOOL_SECRET) return send(res, 401, { error: 'bad secret' });
      return send(res, 200, await handleTools(await readBody(req)));
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    await logEvent('error', { url: req.url, error: String(e.message).slice(0, 300) });
    return send(res, 500, { error: 'failed' });
  }
}).listen(PUBLIC_PORT, '127.0.0.1');

// Local server (never tunneled): n8n calls these.
http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true, tools: Boolean(toolsUrl) });
    if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
    if (!isLocal(req)) return send(res, 403, { error: 'local only' });
    const body = await readBody(req);
    if (req.url === '/dial') return send(res, 200, await dial(body));
    if (req.url === '/rescue') return send(res, 200, await rescue(body));
    if (req.url === '/give-up') return send(res, 200, await giveUp(body));
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    await logEvent('error', { url: req.url, error: String(e.message).slice(0, 300) });
    return send(res, 500, { error: String(e.message).slice(0, 300) });
  }
}).listen(PORT, '127.0.0.1', async () => {
  console.log(`Voice server on http://localhost:${PORT} (dial mode: ${DIAL_MODE})`);
  if (process.argv.includes('--tunnel')) {
    toolsUrl = await startTunnel();
    await vapi('PATCH', `/assistant/${assistantId}`, await assistantConfig({ toolsUrl }));
    await writeState('tunnel.json', { url: toolsUrl, at: new Date().toISOString() });
    console.log('Tunnel ready; assistant tools now point at', toolsUrl + '/vapi/tools');
  }
});
