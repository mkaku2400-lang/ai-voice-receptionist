// Builds the Vapi assistant settings from assistant/*.json and the prompt.
// With a tools URL, the booking tools (assistant/tools.json) point at the voice server.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './lib.mjs';

export async function assistantConfig({ toolsUrl, extraPrompt = '' } = {}) {
  const prompt = await readFile(path.join(ROOT, 'assistant', 'system_prompt.md'), 'utf8');
  const config = JSON.parse(await readFile(path.join(ROOT, 'assistant', 'assistant.json'), 'utf8'));
  config.model.messages = [{ role: 'system', content: prompt + (extraPrompt ? `\n\n${extraPrompt}` : '') }];
  if (toolsUrl) {
    const tools = JSON.parse(await readFile(path.join(ROOT, 'assistant', 'tools.json'), 'utf8'));
    config.model.tools = tools.map((t) => ({
      ...t,
      server: { url: toolsUrl.replace(/\/$/, '') + '/vapi/tools', headers: { 'x-tool-secret': process.env.TOOL_SECRET } },
    }));
  }
  return config;
}
