// Creates (or updates) the "Northside AI Receptionist" assistant in Vapi.
// Usage: node scripts/setup_vapi.mjs
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, loadEnv, vapi, readState, writeState } from './lib.mjs';

await loadEnv();
const prompt = await readFile(path.join(ROOT, 'assistant', 'system_prompt.md'), 'utf8');
const config = JSON.parse(await readFile(path.join(ROOT, 'assistant', 'assistant.json'), 'utf8'));
config.model.messages = [{ role: 'system', content: prompt }];

const state = await readState('assistant.json', {});
let assistant;
if (state.id) {
  assistant = await vapi('PATCH', `/assistant/${state.id}`, config);
  console.log('Updated assistant', assistant.id);
} else {
  assistant = await vapi('POST', '/assistant', config);
  console.log('Created assistant', assistant.id);
}
await writeState('assistant.json', { id: assistant.id, name: assistant.name });
console.log('Open it in the Vapi dashboard (Assistants) and press "Talk to Assistant" for a browser test call.');
