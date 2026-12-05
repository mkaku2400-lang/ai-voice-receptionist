// Test call without a phone: starts two Vapi web calls (the assistant, and an AI "test caller"
// playing a customer) and connects them in a headless browser, so each one hears the other.
// Vapi records and analyses the call like a real phone call.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { ROOT, readState, writeState, callerAssistant, createWebCall } from './lib.mjs';

// persona: { label, facts }  |  receptionBody: body for the assistant's web call ({ assistantId, assistantOverrides })
// onStarted(callId): called as soon as the assistant's call exists.
export async function runBridge({ persona, voiceIdx = 0, receptionBody, onStarted, quiet = false }) {
  const say = (...a) => { if (!quiet) console.log(...a); };
  const dailyJs = await readFile(path.join(ROOT, 'node_modules', '@daily-co', 'daily-js', 'dist', 'daily.js'));
  // Tiny local server, so the page runs on http://localhost (WebRTC needs a secure origin).
  const server = http.createServer((req, res) => {
    if (req.url === '/daily.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(dailyJs); }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><meta charset="utf-8"><title>bridge</title><script src="/daily.js"></script>');
  }).listen(0);
  const port = server.address().port;

  // Each web call is created right before it is joined: Vapi ends a call that gets no audio for ~15 s.
  let callerCall, receptionCall;
  const browser = await chromium.launch({
    channel: 'msedge', headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'],
  });
  try {
    const page = await browser.newPage();
    page.on('console', (m) => { if (/error/i.test(m.type())) say('  page:', m.text().slice(0, 200)); });
    await page.goto(`http://localhost:${port}/`);
    await page.exposeFunction('newCallerCall', async () => {
      callerCall = await createWebCall({ assistant: callerAssistant(persona, voiceIdx) });
      return callerCall.webCallUrl;
    });
    await page.exposeFunction('newReceptionCall', async () => {
      receptionCall = await createWebCall(receptionBody);
      say(`Persona "${persona.label}" | assistant call ${receptionCall.id}`);
      if (onStarted) await onStarted(receptionCall.id);
      return receptionCall.webCallUrl;
    });

    const log = await page.evaluate(async () => {
      const ctx = new AudioContext();
      await ctx.resume();
      const intoCaller = ctx.createMediaStreamDestination();     // what the caller bot hears
      const intoReception = ctx.createMediaStreamDestination();  // what the assistant hears
      const both = ctx.createMediaStreamDestination();           // both voices, for our own recording
      const recorder = new MediaRecorder(both.stream, { mimeType: 'audio/webm;codecs=opus' });
      const chunks = [];
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      const out = [];
      const t0 = Date.now();
      const note = (s) => out.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${s}`);
      let ended = false;
      const ready = {};

      function make(name, myMic, otherMic) {
        const co = window.DailyIframe.createCallObject({
          audioSource: myMic.stream.getAudioTracks()[0], videoSource: false, allowMultipleCallInstances: true,
        });
        co.on('track-started', (ev) => {
          if (!ev.participant || ev.participant.local || ev.track.kind !== 'audio') return;
          const src = ctx.createMediaStreamSource(new MediaStream([ev.track]));
          src.connect(otherMic);
          src.connect(both);
          const a = new Audio(); a.srcObject = new MediaStream([ev.track]); a.muted = true; a.play().catch(() => {});
          co.sendAppMessage('playable', '*');
          ready[name] = true;
          note(`${name} bot audio started`);
        });
        co.on('participant-left', (ev) => { if (!ev.participant.local) { note(`${name} bot left`); ended = true; } });
        co.on('error', (e) => { note(`${name} error ${JSON.stringify(e).slice(0, 200)}`); ended = true; });
        return co;
      }

      const caller = make('caller', intoCaller, intoReception);
      const reception = make('reception', intoReception, intoCaller);
      await caller.join({ url: await window.newCallerCall() });
      for (let i = 0; i < 40 && !ready.caller; i++) await new Promise((r) => setTimeout(r, 250));
      recorder.start(1000);
      note('recording started');
      await reception.join({ url: await window.newReceptionCall() });
      note('both joined');
      const deadline = Date.now() + 6 * 60 * 1000;
      while (!ended && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500));
      await new Promise((r) => setTimeout(r, 2500));
      await reception.leave(); await caller.leave();
      note('left both calls');
      await new Promise((r) => { recorder.onstop = r; recorder.stop(); });
      const buf = await new Blob(chunks, { type: 'audio/webm' }).arrayBuffer();
      let bin = ''; const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { out, audio: btoa(bin) };
    });

    say(log.out.map((l) => '  ' + l).join('\n'));
    const recDir = path.join(ROOT, 'state', 'recordings');
    await mkdir(recDir, { recursive: true });
    const recFile = path.join(recDir, `${receptionCall.id}.webm`);
    await writeFile(recFile, Buffer.from(log.audio, 'base64'));
    say('Recording saved:', recFile);
    const calls = await readState('test_calls.json', []);
    calls.push({ persona: persona.label, receptionCallId: receptionCall.id, callerCallId: callerCall.id, at: new Date().toISOString() });
    await writeState('test_calls.json', calls);
    return { receptionCallId: receptionCall.id, callerCallId: callerCall.id, recFile, log: log.out };
  } finally {
    await browser.close();
    server.close();
  }
}
