// Inbound test call without a phone: an AI test caller (persona) phones Riley over two connected web calls.
// Usage: node scripts/bridge_call.mjs 0      (persona index from sample_data/test_callers.json)
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, loadEnv, readState } from './lib.mjs';
import { runBridge } from './bridge.mjs';

await loadEnv();
const idx = Number(process.argv[2] ?? 0);
const personas = JSON.parse(await readFile(path.join(ROOT, 'sample_data', 'test_callers.json'), 'utf8'));
const persona = personas[idx];
if (!persona) throw new Error('No persona ' + idx);
const { id: assistantId } = await readState('assistant.json', {});
if (!assistantId) throw new Error('Run setup_vapi.mjs first');

await runBridge({ persona, voiceIdx: idx, receptionBody: { assistantId } });
console.log('Done. Vapi needs ~30 s to finish the summary; then run: node scripts/sync_calls.mjs');
