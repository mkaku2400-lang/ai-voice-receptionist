// Fetches finished calls of the receptionist from Vapi and sends each new one to the
// Project 6 n8n workflow (/webhook/ghl-lead), which rates it with AI and updates GoHighLevel.
// Usage: node scripts/sync_calls.mjs          (send calls not sent before)
//        node scripts/sync_calls.mjs --dry    (only print what would be sent)
// In production Vapi would POST the end-of-call report straight to n8n (server URL);
// this script does the same job for a local n8n that the internet cannot reach.
import { loadEnv, vapi, readState, writeState } from './lib.mjs';

await loadEnv();
const dry = process.argv.includes('--dry');
const N8N = (process.env.N8N_URL || 'http://localhost:5678').replace(/\/$/, '') + '/webhook/ghl-lead';
const { id: assistantId } = await readState('assistant.json', {});
if (!assistantId) throw new Error('Run setup_vapi.mjs first');

const sent = new Set(await readState('synced_calls.json', []));
const calls = await vapi('GET', `/call?assistantId=${assistantId}&limit=50`);
const finished = calls.filter((c) => c.status === 'ended' && !sent.has(c.id))
  .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

if (!finished.length) console.log('No new finished calls.');
// US numbers as +1XXXXXXXXXX, so GoHighLevel matches repeat callers.
const usPhone = (s) => {
  const digits = String(s || '').replace(/\D/g, '');
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits.startsWith('1')) return '+' + digits;
  return s || '';
};

for (const call of finished) {
  const d = call.analysis?.structuredData;
  if (!d || /error/.test(call.endedReason || '')) {
    // Dropped or failed call with nothing captured: nothing to send.
    console.log(`Skipped ${call.id.slice(0, 8)} (${call.endedReason || 'no data'})`);
    sent.add(call.id); await writeState('synced_calls.json', [...sent]);
    continue;
  }
  if (d.is_sales_or_spam) {
    // Sales pitches and spam calls stay out of the CRM.
    console.log(`Sales/spam call ${call.id.slice(0, 8)} (${d.caller_name || 'unknown'}): not added to GoHighLevel`);
    sent.add(call.id); await writeState('synced_calls.json', [...sent]);
    continue;
  }
  const urgency = d.urgency && d.urgency !== 'unknown' ? ` Urgency: ${d.urgency}.` : '';
  const lead = {
    name: d.caller_name || 'Unknown caller',
    phone: usPhone(d.callback_phone || call.customer?.number),
    email: d.email || '',
    address: d.area || '',
    message: `${d.problem || call.analysis?.summary || 'No details captured.'}${urgency} (Phone call taken by the AI receptionist.)`,
    source: 'phone call, AI receptionist',
    call_id: call.id,
    call_summary: call.analysis?.summary || '',
  };
  if (dry) { console.log(JSON.stringify(lead, null, 2)); continue; }
  const res = await fetch(N8N, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(lead) });
  console.log(`${lead.name} (${call.id.slice(0, 8)}): n8n ${res.status}`);
  if (res.ok) { sent.add(call.id); await writeState('synced_calls.json', [...sent]); }
}
