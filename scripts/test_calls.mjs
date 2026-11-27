// Phone test: an AI "caller" (persona from sample_data/test_callers.json) phones the receptionist's
// SIP line from the test number made by setup_test_line.mjs.
// Note: free Vapi numbers have a daily outbound limit; bridge_call.mjs (web calls) has no such limit.
// Usage: node scripts/test_calls.mjs 0
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, loadEnv, vapi, readState, writeState, callerAssistant } from './lib.mjs';

await loadEnv();
const idx = Number(process.argv[2] ?? 0);
const personas = JSON.parse(await readFile(path.join(ROOT, 'sample_data', 'test_callers.json'), 'utf8'));
const p = personas[idx];
if (!p) throw new Error('No persona ' + idx);
const line = await readState('test_line.json', {});
if (!line.callerNumberId || !line.receptionistSipUri) throw new Error('Run setup_test_line.mjs first');

const call = await vapi('POST', '/call', {
  phoneNumberId: line.callerNumberId,
  customer: { sipUri: line.receptionistSipUri },
  assistant: callerAssistant(p, idx),
});
console.log(`Calling as "${p.label}": outbound call ${call.id} (${call.status})`);
const log = await readState('test_calls.json', []);
log.push({ persona: p.label, outboundCallId: call.id, at: new Date().toISOString() });
await writeState('test_calls.json', log);
