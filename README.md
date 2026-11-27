# AI Voice Receptionist (Vapi + n8n + GoHighLevel)

An AI phone receptionist for a home services company. When the team can't pick up, "Riley" answers,
finds out what the problem is and how urgent it is, takes the caller's name, call-back number and area,
and tells them what happens next. After the call, the details go into GoHighLevel as a rated lead
with tags, a note and, for urgent calls, a call-back task.

The demo runs for a fictional company (Northside Heating & Plumbing, Columbus, Ohio). All callers in the
tests are AI test callers playing made-up customers; names and numbers are fictional.

```
Caller ──> Vapi assistant "Riley" ──(end of call: summary + structured data)──> n8n ──> GoHighLevel
           speech-to-text, GPT-4o-mini,                                    (Project 6 workflow:
           voice, call recording                                            AI rating, contact, tags,
                                                                            note, pipeline, task)
```

## What Riley does on a call

1. Asks what the problem is and how urgent it is.
2. Takes first and last name, and the call-back number, which she **reads back digit by digit** to confirm.
3. Takes the street or neighborhood, and an email only if the caller wants a written quote.
4. Tells the caller what happens next: a call back within the hour for urgent problems, within one business day otherwise.
5. Recaps the details, then ends the call.

Guardrails in the prompt (`assistant/system_prompt.md`):
- No prices, no estimates, no promised arrival times or visits; the team confirms those on the call back.
- Safety first: gas smell -> leave the house and call the gas company; active leak -> how to shut the water off.
- Sales pitches and spam calls get a polite "not interested" and are kept out of the CRM.
- No invented company details (hours, warranties, staff names).

## Test results

| Test caller (AI) | What happened | In GoHighLevel |
|---|---|---|
| Linda, furnace out, 58 degrees inside, toddler at home | All details taken, number read back, "call back within the hour" | `ai-hot`, `urgent`, `furnace-repair`, call-back task |
| James, 12-year-old water heater, wants a quote | Email taken and spelled back | Warm stage, reply draft in the note |
| Marcus, water heater leaking in the basement | Clean 95-second call (in the demo video) | `ai-hot`, `urgent`, `water-heater`, Hot stage, task |
| Kyle, selling SEO for $99 a month | "Thanks, we're not interested", call ended in 20 s | Not added |

## How the pieces connect

- **Vapi assistant** (`assistant/assistant.json`): GPT-4o-mini, Deepgram speech-to-text, a Vapi voice,
  and an end-of-call analysis that fills a fixed schema: `caller_name`, `callback_phone`, `email`, `area`,
  `problem`, `urgency`, `is_sales_or_spam`.
- **Sync** (`scripts/sync_calls.mjs`): reads finished calls, skips failed calls and sales calls, formats the
  phone number as +1..., and posts each lead to the n8n webhook `/webhook/ghl-lead` from
  [ghl-ai-speed-to-lead](https://github.com/mkaku2400-lang/ghl-ai-speed-to-lead), which rates it and updates GoHighLevel.
  In production, Vapi's server URL (end-of-call report) would post straight to a hosted n8n instead.
- **Testing without a phone** (`scripts/bridge_call.mjs`): starts two Vapi web calls, one for Riley and one
  for an AI test caller with a persona from `sample_data/test_callers.json`, and connects their audio in a
  headless browser. The whole call is recorded and analysed by Vapi like a real one.

## Set it up

You need Node.js 20+, a Vapi account (the free credits are enough for testing) and, for the CRM part,
the n8n workflow from the GHL project above running on `N8N_URL`.

```powershell
npm install
copy .env.example .env        # then paste VAPI_PRIVATE_KEY and VAPI_PUBLIC_KEY from the Vapi dashboard
node scripts/setup_vapi.mjs   # creates or updates the assistant
node scripts/bridge_call.mjs 0   # AI test call with persona 0 (see sample_data/test_callers.json)
node scripts/sync_calls.mjs      # sends finished calls to n8n -> GoHighLevel
```

To take real calls, attach the assistant to the business's phone number in Vapi (Phone Numbers), or import
the business's Twilio number. `scripts/setup_test_line.mjs` and `scripts/test_calls.mjs` set up a phone test
line, but free Vapi numbers have a daily outbound limit, which is why the web-call bridge is used for testing.

## Adapting it for a business

- **Company, services, rules:** `assistant/system_prompt.md` (business name, what counts as urgent, safety tips, call-back promises).
- **What gets captured:** the schema in `assistant/assistant.json` (`analysisPlan.structuredDataPlan`).
- **Voice and model:** `voice` and `model` in `assistant/assistant.json`.
- **Where leads go:** `scripts/sync_calls.mjs` posts to any webhook, so the same call data can go to another CRM.

## Files

| File | Purpose |
|---|---|
| `assistant/system_prompt.md` | Riley's instructions and guardrails |
| `assistant/assistant.json` | Vapi assistant settings and the end-of-call data schema |
| `scripts/setup_vapi.mjs` | Creates or updates the assistant through the Vapi API |
| `scripts/bridge_call.mjs` | AI-to-AI test call over two web calls, with recording |
| `scripts/sync_calls.mjs` | Sends finished calls to n8n / GoHighLevel |
| `scripts/setup_test_line.mjs`, `scripts/test_calls.mjs` | Phone-number test line (limited on free numbers) |
| `sample_data/test_callers.json` | Test caller personas (fictional) |
| `.env.example` | Settings template |
