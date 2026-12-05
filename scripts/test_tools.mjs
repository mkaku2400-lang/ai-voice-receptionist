// Free test of the booking tools, without Vapi: sends the same tool-call requests Vapi sends during a call
// to a running voice server (TOOL_SECRET must match the server's).
// Usage: node scripts/test_tools.mjs [preferredDay]     e.g. thursday
import { loadEnv } from './lib.mjs';

await loadEnv();
const URL_ = (process.env.TOOLS_TEST_URL || 'http://127.0.0.1:8011') + '/vapi/tools';
const ask = async (name, args) => {
  const res = await fetch(URL_, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tool-secret': process.env.TOOL_SECRET },
    body: JSON.stringify({ message: { type: 'tool-calls', call: { id: 'test-' + Date.now() },
      toolCallList: [{ id: 'tc1', type: 'function', function: { name, arguments: args } }] } }),
  });
  const data = await res.json();
  console.log(`\n${name}(${JSON.stringify(args)}) -> ${res.status}\n${data.results?.[0]?.result ?? JSON.stringify(data)}`);
  return data.results?.[0]?.result || '';
};

const slots = await ask('check_availability', { preferred_day: process.argv[2] || 'thursday' });
const iso = (slots.match(/\| (\S+)/) || [])[1];
if (!iso) process.exit(1);
await ask('book_appointment', { start_time: iso, name: 'Test Booking', phone: '614 555 0100', problem: 'Tool test (no call)', area: 'Test' });
