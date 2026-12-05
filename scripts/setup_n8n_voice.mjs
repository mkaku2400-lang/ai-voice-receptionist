// Builds and deploys the n8n workflow "Voice: speed-to-lead call + missed-call rescue".
//   New web lead (POST /webhook/voice-new-lead) -> AI calls the lead at once -> answered? done (booked or call back promised)
//   not answered -> text the lead through GHL -> wait -> call again -> still no answer -> task for the team.
// The calls and GHL updates are done by scripts/voice_server.mjs (local, port 8010); n8n handles order and timing.
// Usage (n8n running, N8N_EMAIL / N8N_PASSWORD or N8N_LOGIN_FILE set): node scripts/setup_n8n_voice.mjs
// Also writes n8n/voice_speed_to_lead.json (no secrets in it).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { ROOT } from './lib.mjs';

const N8N = (process.env.N8N_URL || 'http://localhost:5678').replace(/\/$/, '');
const VOICE = (process.env.VOICE_SERVER_URL || 'http://127.0.0.1:8010').replace(/\/$/, '');
const NAME = 'Voice: speed-to-lead call + missed-call rescue';

let x = 0;
const node = (name, type, typeVersion, parameters, extra = {}) => {
  const { y = 300, ...rest } = extra;
  x += 260;
  return { id: randomUUID(), name, type, typeVersion, position: [x, y], parameters, ...rest };
};
const post = (name, route, bodyExpr, extra) => node(name, 'n8n-nodes-base.httpRequest', 4.2, {
  method: 'POST', url: VOICE + route, sendBody: true, specifyBody: 'json', jsonBody: `={{ JSON.stringify(${bodyExpr}) }}`,
  options: { timeout: 600000 },
}, extra);
const ifTrue = (name, expr, extra) => node(name, 'n8n-nodes-base.if', 2.2, {
  conditions: {
    options: { caseSensitive: true, typeValidation: 'loose', version: 2 },
    conditions: [{ id: randomUUID(), leftValue: `={{ ${expr} }}`, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }],
    combinator: 'and',
  },
  options: {},
}, extra);

const L = "$('Lead').first().json";
const webhook = { ...node('New web lead (POST /webhook/voice-new-lead)', 'n8n-nodes-base.webhook', 2,
  { httpMethod: 'POST', path: 'voice-new-lead', responseMode: 'onReceived', options: {} }), webhookId: randomUUID() };
const lead = node('Lead', 'n8n-nodes-base.code', 2, { jsCode: `
const b = $json.body || $json;
const problem = String(b.problem || b.message || '').trim();
return [{ json: {
  name: String(b.name || '').trim(),
  phone: String(b.phone || '').trim(),
  email: String(b.email || '').trim(),
  area: String(b.area || '').trim(),
  problem,
  problem_short: String(b.problem_short || problem.split(/[.!?]/)[0].toLowerCase()).slice(0, 80),
  received_at: new Date().toISOString(),
  retry_minutes: Number(b.retry_minutes || 3),
  // Test only: the AI test caller who plays this lead, and how many calls to leave "unanswered".
  persona_facts: b.persona_facts || '',
  no_answer_attempts: Number(b.no_answer_attempts || 0),
} }];`.trim() });
const call1 = post('Call the lead now (AI)', '/dial', `{ ...${L}, attempt: 1, simulate_no_answer: ${L}.no_answer_attempts >= 1 }`);
const answered1 = ifTrue('Answered?', '$json.answered');
const done1 = node('Done: visit booked or call back promised', 'n8n-nodes-base.noOp', 1, {}, { y: 160 });
const sms = post('Text the lead (missed-call rescue)', '/rescue', `{ contactId: $json.contactId, name: ${L}.name, problem_short: ${L}.problem_short }`, { y: 460 });
const wait = node('Wait before calling again', 'n8n-nodes-base.wait', 1.1, { resume: 'timeInterval', amount: `={{ ${L}.retry_minutes }}`, unit: 'minutes' }, { y: 460, webhookId: randomUUID() });
const call2 = post('Call again (AI)', '/dial', `{ ...${L}, attempt: 2, simulate_no_answer: ${L}.no_answer_attempts >= 2 }`, { y: 460 });
const answered2 = ifTrue('Answered on retry?', '$json.answered', { y: 460 });
const done2 = node('Done after retry', 'n8n-nodes-base.noOp', 1, {}, { y: 360 });
const team = post('Hand to the team (tag + task)', '/give-up', `{ contactId: $json.contactId, name: ${L}.name, problem_short: ${L}.problem_short }`, { y: 580 });

const to = (n, i = 0) => [{ node: n.name, type: 'main', index: i }];
const workflow = {
  name: NAME,
  nodes: [webhook, lead, call1, answered1, done1, sms, wait, call2, answered2, done2, team],
  connections: {
    [webhook.name]: { main: [to(lead)] },
    [lead.name]: { main: [to(call1)] },
    [call1.name]: { main: [to(answered1)] },
    [answered1.name]: { main: [to(done1), to(sms)] },
    [sms.name]: { main: [to(wait)] },
    [wait.name]: { main: [to(call2)] },
    [call2.name]: { main: [to(answered2)] },
    [answered2.name]: { main: [to(done2), to(team)] },
  },
  settings: { executionOrder: 'v1', timezone: 'America/New_York' },
};
await mkdir(path.join(ROOT, 'n8n'), { recursive: true });
await writeFile(path.join(ROOT, 'n8n', 'voice_speed_to_lead.json'), JSON.stringify(workflow, null, 2));
console.log('Wrote n8n/voice_speed_to_lead.json');
if (process.argv.includes('--file-only')) process.exit(0);

// ---------- deploy ----------
let { N8N_EMAIL: email, N8N_PASSWORD: password } = process.env;
if ((!email || !password) && process.env.N8N_LOGIN_FILE) {
  const t = await readFile(process.env.N8N_LOGIN_FILE, 'utf8');
  email ||= (t.match(/^email=(.*)$/m) || [])[1]?.trim();
  password ||= (t.match(/^password=(.*)$/m) || [])[1]?.trim();
}
if (!email || !password) throw new Error('Set N8N_EMAIL and N8N_PASSWORD (or N8N_LOGIN_FILE)');
let cookie = '';
async function rest(method, url, body, apiKey) {
  const headers = { 'Content-Type': 'application/json', ...(apiKey ? { 'X-N8N-API-KEY': apiKey } : cookie ? { Cookie: cookie } : {}) };
  const res = await fetch(N8N + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get('set-cookie'); if (sc && !apiKey) cookie = sc.split(';')[0];
  const text = await res.text();
  if (!res.ok && res.status !== 404) throw new Error(`${method} ${url} -> ${res.status}: ${text.slice(0, 300)}`);
  const d = text ? JSON.parse(text) : {};
  return d.data !== undefined && Object.keys(d).length === 1 ? d.data : d;
}
await rest('POST', '/rest/login', { emailOrLdapLoginId: email, password });
const key = await rest('POST', '/rest/api-keys', { label: `voice setup ${Date.now()}`, scopes: await rest('GET', '/rest/api-keys/scopes'), expiresAt: Date.now() + 600e3 });
const apiKey = key.rawApiKey || key.apiKey;
const api = (m, u, b) => rest(m, '/api/v1' + u, b, apiKey);
for (const old of ((await api('GET', '/workflows?limit=200')).data || []).filter((w) => w.name === NAME)) {
  if (old.active) await api('POST', `/workflows/${old.id}/deactivate`);
  await api('DELETE', `/workflows/${old.id}`);
}
const created = await api('POST', '/workflows', workflow);
await api('POST', `/workflows/${created.id}/activate`);
console.log(`Live: ${N8N}/workflow/${created.id}\nWebhook: POST ${N8N}/webhook/voice-new-lead`);
