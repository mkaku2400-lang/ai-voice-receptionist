// Sends a sample web lead to the n8n workflow, like a website form would.
// Usage: node scripts/send_web_lead.mjs 0 [retryMinutes]   (index in sample_data/web_leads.json)
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, loadEnv } from './lib.mjs';

await loadEnv();
const leads = JSON.parse(await readFile(path.join(ROOT, 'sample_data', 'web_leads.json'), 'utf8'));
const lead = leads[Number(process.argv[2] ?? 0)];
if (!lead) throw new Error('No lead ' + process.argv[2]);
const url = (process.env.N8N_URL || 'http://localhost:5678').replace(/\/$/, '') + '/webhook/voice-new-lead';
const res = await fetch(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ ...lead, retry_minutes: Number(process.argv[3] || 3) }),
});
console.log(`${lead.name} (${lead.label}): n8n ${res.status} at ${new Date().toISOString()}`);
