// Creates (or updates) the "Northside AI Receptionist" assistant in Vapi.
// Usage: node scripts/setup_vapi.mjs [toolsUrl]
//   toolsUrl: public address of scripts/voice_server.mjs; adds the calendar booking tools.
//   Without it the assistant has no booking tools and offers a call back instead.
import { loadEnv, vapi, readState, writeState } from './lib.mjs';
import { assistantConfig } from './assistant_config.mjs';

await loadEnv();
const toolsUrl = process.argv[2] || process.env.TOOLS_URL || '';
const config = await assistantConfig({ toolsUrl });

const state = await readState('assistant.json', {});
let assistant;
if (state.id) {
  assistant = await vapi('PATCH', `/assistant/${state.id}`, config);
  console.log('Updated assistant', assistant.id, toolsUrl ? '(with booking tools)' : '(no booking tools)');
} else {
  assistant = await vapi('POST', '/assistant', config);
  console.log('Created assistant', assistant.id);
}
await writeState('assistant.json', { id: assistant.id, name: assistant.name });
