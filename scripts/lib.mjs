// Shared helpers: read .env, call the Vapi API, keep small local state files.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');

export async function loadEnv() {
  try {
    const text = await readFile(path.join(ROOT, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env file: use the shell environment */ }
  if (!process.env.VAPI_PRIVATE_KEY) throw new Error('VAPI_PRIVATE_KEY is missing (put it in .env)');
}

export async function vapi(method, route, body) {
  const res = await fetch('https://api.vapi.ai' + route, {
    method,
    headers: { Authorization: `Bearer ${process.env.VAPI_PRIVATE_KEY}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Vapi ${method} ${route} -> ${res.status}: ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
}

// The AI "test caller": plays a customer from sample_data/test_callers.json.
export function callerAssistant(persona, idx = 0) {
  return {
    name: 'Test caller',
    firstMessageMode: 'assistant-waits-for-user',
    model: {
      provider: 'openai', model: 'gpt-4o-mini', temperature: 0.4,
      messages: [{ role: 'system', content:
        `You are a customer phoning Northside Heating & Plumbing. ${persona.facts}\n` +
        'Speak naturally and briefly, like a real person on the phone (one or two short sentences). ' +
        'Answer each question directly the first time it is asked (for example, say your phone number right away). ' +
        'Do not volunteer everything at once. ' +
        'Never say goodbye first: wait until the receptionist has recapped and said goodbye, then say "Thanks, bye" and end the call.' }],
    },
    voice: { provider: 'vapi', voiceId: ['Savannah', 'Cole', 'Harry'][idx % 3] },
    transcriber: { provider: 'deepgram', model: 'nova-2', language: 'en' },
    // Two AIs on one line talk over each other easily: the caller waits a little before answering.
    startSpeakingPlan: { waitSeconds: 1.5 },
    endCallFunctionEnabled: true,
    maxDurationSeconds: 240,
  };
}

// Creates a browser (web) call with the public key; returns { id, webCallUrl }.
export async function createWebCall(body) {
  if (!process.env.VAPI_PUBLIC_KEY) throw new Error('VAPI_PUBLIC_KEY is missing (put it in .env)');
  const res = await fetch('https://api.vapi.ai/call/web', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.VAPI_PUBLIC_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Vapi web call -> ${res.status}: ${text.slice(0, 400)}`);
  return JSON.parse(text);
}

export async function readState(name, fallback) {
  try { return JSON.parse(await readFile(path.join(STATE, name), 'utf8')); } catch { return fallback; }
}

export async function writeState(name, value) {
  await mkdir(STATE, { recursive: true });
  await writeFile(path.join(STATE, name), JSON.stringify(value, null, 2));
}
