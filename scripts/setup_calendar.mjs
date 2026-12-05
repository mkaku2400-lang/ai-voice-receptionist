// Creates the "Northside service visits" calendar in GoHighLevel (once) and saves its id in state/calendar.json.
// Weekdays 8 AM - 5 PM, 2-hour visit windows, auto-confirmed. Needs the calendars.write scope on the token.
// Usage: node scripts/setup_calendar.mjs
import { loadEnv, readState, writeState } from './lib.mjs';
import { loadGhlEnv, ghl, TIMEZONE } from './ghl.mjs';

await loadEnv();
await loadGhlEnv();
const NAME = 'Northside service visits';

const existing = await readState('calendar.json', {});
const list = await ghl('GET', `/calendars/?locationId=${process.env.GHL_LOCATION_ID}`, null, '2021-04-15');
let cal = (list.calendars || []).find((c) => c.id === existing.id || c.name === NAME);
if (cal) {
  console.log('Calendar exists:', cal.name, cal.id);
} else {
  const body = {
    locationId: process.env.GHL_LOCATION_ID,
    name: NAME,
    description: 'Service visits booked by the AI voice assistant (demo, fictional company).',
    calendarType: 'event',
    slotDuration: 120, slotDurationUnit: 'mins',
    slotInterval: 120, slotIntervalUnit: 'mins',
    slotBuffer: 0,
    autoConfirm: true,
    allowReschedule: true, allowCancellation: true,
    openHours: [1, 2, 3, 4, 5].map((d) => ({ daysOfTheWeek: [d], hours: [{ openHour: 8, openMinute: 0, closeHour: 17, closeMinute: 0 }] })),
  };
  cal = (await ghl('POST', '/calendars/', body, '2021-04-15')).calendar;
  console.log('Created calendar:', cal.name, cal.id);
}
await writeState('calendar.json', { id: cal.id, name: cal.name, timezone: TIMEZONE() });
