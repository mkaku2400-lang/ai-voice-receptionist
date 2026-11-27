// Test setup (no paid numbers needed):
// - the receptionist answers on a free Vapi SIP line (sip:...@sip.vapi.ai)
// - one free Vapi US number is used by the AI "test callers" to phone that SIP line
// Vapi allows a limited number of free US numbers per account, so the inbound side uses SIP.
// For a real business you would attach the receptionist to the business's phone number instead.
// Usage: node scripts/setup_test_line.mjs [areaCode]
import { loadEnv, vapi, readState, writeState } from './lib.mjs';

await loadEnv();
const { id: assistantId } = await readState('assistant.json', {});
if (!assistantId) throw new Error('Run setup_vapi.mjs first');
const line = await readState('test_line.json', {});

if (!line.receptionistSipId) {
  const sipUri = `sip:northside-receptionist-${Math.random().toString(36).slice(2, 7)}@sip.vapi.ai`;
  const sip = await vapi('POST', '/phone-number', { provider: 'vapi', name: 'Northside receptionist SIP', sipUri, assistantId });
  Object.assign(line, { receptionistSipId: sip.id, receptionistSipUri: sip.sipUri });
  await writeState('test_line.json', line);
  console.log('Receptionist SIP line:', sip.sipUri);
}

if (!line.callerNumberId) {
  const existing = (await vapi('GET', '/phone-number')).find((n) => n.number);
  const num = existing || await vapi('POST', '/phone-number', {
    provider: 'vapi', name: 'Test caller line', numberDesiredAreaCode: process.argv[2] || '380',
  });
  Object.assign(line, { callerNumberId: num.id, callerNumber: num.number });
  await writeState('test_line.json', line);
  console.log('Test caller number:', num.number, num.status || '');
}
console.log('Test line ready (a new US number can take a few minutes to activate).');
