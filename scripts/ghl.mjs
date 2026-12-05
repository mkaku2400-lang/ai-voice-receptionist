// Small GoHighLevel API helper: contacts, notes, tasks, calendar slots, appointments and SMS.
// Settings: GHL_TOKEN and GHL_LOCATION_ID (in .env, or in the file named by GHL_ENV_FILE),
// GHL_CALENDAR_ID (written by scripts/setup_calendar.mjs into state/calendar.json), GHL_TIMEZONE.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, readState } from './lib.mjs';

const BASE = 'https://services.leadconnectorhq.com';
export const TIMEZONE = () => process.env.GHL_TIMEZONE || 'America/New_York';

export async function loadGhlEnv() {
  if (process.env.GHL_ENV_FILE && !process.env.GHL_TOKEN) {
    const text = await readFile(path.resolve(ROOT, process.env.GHL_ENV_FILE), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(GHL_[A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  if (!process.env.GHL_TOKEN || !process.env.GHL_LOCATION_ID) throw new Error('GHL_TOKEN / GHL_LOCATION_ID missing');
  if (!process.env.GHL_CALENDAR_ID) process.env.GHL_CALENDAR_ID = (await readState('calendar.json', {})).id || '';
}

export async function ghl(method, route, body, version = '2021-07-28') {
  const res = await fetch(BASE + route, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.GHL_TOKEN}`, Version: version,
      Accept: 'application/json', 'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`GHL ${method} ${route.split('?')[0]} -> ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}

export const usPhone = (s) => {
  const digits = String(s || '').replace(/\D/g, '');
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits.startsWith('1')) return '+' + digits;
  return s || '';
};

export async function upsertContact({ name, phone, email, tags = [], source }) {
  const [firstName, ...rest] = String(name || '').trim().split(/\s+/);
  const body = {
    locationId: process.env.GHL_LOCATION_ID, firstName: firstName || 'Unknown', lastName: rest.join(' '),
    tags, source: source || 'AI voice assistant',
  };
  // Only a full US number is saved; anything else would get the account's default country code.
  if (/^\+1\d{10}$/.test(usPhone(phone))) body.phone = usPhone(phone);
  if (email) body.email = email;
  const data = await ghl('POST', '/contacts/upsert', body);
  return data.contact;
}

export const addTags = (contactId, tags) => ghl('POST', `/contacts/${contactId}/tags`, { tags });
export const addNote = (contactId, text) => ghl('POST', `/contacts/${contactId}/notes`, { body: text });
export const addTask = (contactId, title, body, dueInMinutes = 30) => ghl('POST', `/contacts/${contactId}/tasks`, {
  title, body, completed: false, dueDate: new Date(Date.now() + dueInMinutes * 60e3).toISOString(),
});

// Free slots from the GHL calendar, from `fromDate` (YYYY-MM-DD, default today) for `days` days.
export async function freeSlots(fromDate, days = 4) {
  // Ask a little wider than needed (time zones), then keep only slots on or after fromDate in the business zone.
  const start = fromDate ? new Date(Date.parse(`${fromDate}T00:00:00Z`) - 12 * 3600e3) : new Date();
  const end = new Date(start.getTime() + days * 864e5 + 24 * 3600e3);
  const q = new URLSearchParams({ startDate: String(start.getTime()), endDate: String(end.getTime()), timezone: TIMEZONE() });
  const data = await ghl('GET', `/calendars/${process.env.GHL_CALENDAR_ID}/free-slots?${q}`, null, '2021-04-15');
  const slots = [];
  for (const [day, v] of Object.entries(data || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    for (const iso of v.slots || []) {
      const localDay = new Date(iso).toLocaleDateString('en-CA', { timeZone: TIMEZONE() });
      if (new Date(iso) > new Date(Date.now() + 2 * 3600e3) && (!fromDate || localDay >= fromDate)) slots.push(iso);
    }
  }
  return slots.sort();
}

export async function bookAppointment({ contactId, startIso, minutes = 120, title, notes }) {
  const start = new Date(startIso);
  return ghl('POST', '/calendars/events/appointments', {
    calendarId: process.env.GHL_CALENDAR_ID, locationId: process.env.GHL_LOCATION_ID, contactId,
    startTime: start.toISOString(), endTime: new Date(start.getTime() + minutes * 60e3).toISOString(),
    title, description: notes, appointmentStatus: 'confirmed', toNotify: false,
  }, '2021-04-15');
}

// Sends an SMS through GHL Conversations. Needs an SMS-capable number in the GHL account.
export const sendSms = (contactId, message) => ghl('POST', '/conversations/messages', { type: 'SMS', contactId, message }, '2021-04-15');

// "Thursday, December 10 at 9:00 AM" in the business time zone.
export const sayTime = (iso) => new Date(iso).toLocaleString('en-US', {
  timeZone: TIMEZONE(), weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
}).replace(/, (\d{1,2}:\d{2} [AP]M)$/, ' at $1');
