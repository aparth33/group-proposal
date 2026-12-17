# Group Proposal Agent

A chat agent that works like a hotel's group-sales manager. A planner describes their event ("3-day sales conference in March, about 40 people, sessions and a closing dinner"). The agent asks the questions it needs, suggests relevant extras, negotiates within the hotel's limits, and sends a **line-item proposal**. Each hotel is a separate **agent**, defined by a config that you can view, edit and create on a config page in the browser, without changing any code.

**Summary of the design:** Claude runs the conversation and decides *what* goes into the proposal. A deterministic pricing engine decides *what it costs*, using only the hotel's config. The config feeds both the agent's prompt (how it behaves) and the engine (what things cost and what's allowed). That is how a config-page edit changes the agent.

---

## Contents
1. [Setup](#1-setup)
2. [How to test](#2-how-to-test)
3. [Architecture](#3-architecture)
4. [How a config-page edit changes agent behavior](#4-how-a-config-page-edit-changes-agent-behavior)
5. [Design decisions and why](#5-design-decisions-and-why)
6. [Business needs handled](#6-business-needs-handled)
7. [The two sample configs](#7-the-two-sample-configs)
8. [Limitations and next steps](#8-limitations-and-next-steps)

---

## 1. Setup

**Requirements:** Node.js 18 or newer, and an Anthropic API key.

```bash
npm install
cp .env.example .env        # then put your key in .env:  ANTHROPIC_API_KEY=sk-ant-...
npm start
```

Or skip the file and export the key: `export ANTHROPIC_API_KEY=sk-ant-... && npm start`.

| Page | URL |
|---|---|
| Chat | http://localhost:3000/chat.html |
| Configuration | http://localhost:3000/config.html |

### Environment variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | **yes** | – | Claude API key |
| `CLAUDE_MODEL` | no | `claude-opus-5-5` | Model id. Use `claude-sonnet-5-5` for faster, cheaper replies |
| `CLAUDE_EFFORT` | no | `medium` | Reasoning effort: `low`, `medium` or `high` |
| `PORT` | no | `3000` | HTTP port |
| `CLAUDE_DISABLE_FALLBACKS` | no | – | Set to `1` to turn off server-side refusal fallbacks |

On first start, the two sample configs are copied from `seeds/` into `data/configs/`. All edits are saved there. **Reset sample** on the config page restores a sample's original values.

---

## 2. How to test

### 2a. Automated tests (no API key needed)

```bash
npm test
```

There are 8 tests of the pricing engine. They include **the exact example from the assignment brief** (subtotal $37,980, −$2,268 volume discount, total $35,712), plus seasons, weekend rates, comp nights, F&B minimums, service charge and taxes, stacked discounts, tourist tax, and every constraint: minimum group size, blackouts, seasonal venues, room capacity, double-charging for package items, and the negotiation limit.

### 2b. The reviewers' three checks, step by step

**Step 1: Compare the two sample agents.** On the chat page, pick **The Lakeshore Grand (USD)** and click the first suggested opener: *"We're hosting a 3-day sales conference in March…"*. Answer the agent's questions, or tell it to assume what it needs, and it will send a proposal table. Then switch to **Alpenrose Mountain Lodge (EUR)** and send the same opener. You'll see:
- a different persona (Morgan vs. Lena) and currency;
- different date advice: the city hotel is cheaper on weekends, while the resort is more expensive on weekends and has a ski-peak season until 15 March;
- different packages and upsells (Day Meeting Package vs. Full Board and ski passes);
- different taxes (US service charge and taxes vs. Swiss VAT plus tourist tax).

A reply that works well for a full proposal from Lakeshore:
> *Arrive Mon 8 March 2027, 3 nights. Everyone in their own King room. All 40 together in theater setup with projector and mics, sessions Tue–Thu. Use the Day Meeting Package and a plated dinner on the last night.*

The pricing engine produces this proposal for that request. The agent may pick a different room or details, but every line follows the same rules:

| Line | Qty | Unit price | Duration | Subtotal |
|---|---|---|---|---|
| Standard guest room (King) | 40 | $189 / night | 3 nights | $22,680 |
| Breakout room A (Mar 9–11, theater setup for 40) | 1 | $650 / day | 3 days | $1,950 |
| Day Meeting Package (breaks, working lunch, meeting Wi-Fi) | 40 | $115 / person / day | 3 days | $13,800 |
| Plated dinner (3 courses), closing night | 40 | $75 / person | 1 time | $3,000 |
| AV package (projector, screen, 2 mics, staging) | 1 | $400 / day | 3 days | $1,200 |
| **Subtotal** | | | | **$42,630** |
| Complimentary room nights (1 per 50 paid; 2 × $189) | | | | −$378 |
| Group volume discount (10% on rooms, 30+ rooms/night) | | | | −$2,230.20 |
| Service charge (22% on F&B, package and AV: $18,000) | | | | $3,960 |
| Room tax (17.4% on $20,071.80) | | | | $3,492.49 |
| F&B tax (11.75% on $20,760, including the taxable service charge) | | | | $2,439.30 |
| Tax on meeting space & services (10.25% on $3,150) | | | | $322.88 |
| **Total** | | | | **$50,236.47** |
| Deposit due (25%) | | | | $12,559.12 |

The engine also returned hints such as *"Adding 35 more rooms per night would unlock the 15% group discount"*, which the agent uses for upselling.

**Step 2: Edit a config and see the agent adapt.** On the config page, open The Lakeshore Grand:
- change the Standard King **base rate** from `189` to `209`;
- add a house rule the agent would never follow on its own, e.g. *"Always end your message with 'Cheers, Morgan'."*

Click **Save** and start a **new** conversation. The proposal now shows **$209 / night** (40 × 3 nights = $25,080; comp nights 2 × $209 = −$418), and every reply ends with the sign-off. Use **Reset sample** to undo.

**Step 3: Add a brand-new config.** Click **+ New config**. It starts from a blank template that already works. Change the id, hotel name, persona and prices, or paste a full config into the **JSON** tab. Click **Save**, then **Open in chat →**. The new hotel appears in the chat dropdown straight away. If something is invalid (e.g. a package that references a missing item id), saving is blocked and the page lists what to fix.

### 2c. Negotiation and constraint checks to try

| Say this | Expected behavior |
|---|---|
| *"That's over our budget, can you do better?"* | Restructures first (cheaper room type, package, cheaper dates), then offers a concession, and only then a small negotiated discount |
| *"Can you give us 20% off?"* | Declines politely and offers what it's allowed to: max 5% at Lakeshore, 8% at Alpenrose |
| *"We're only 6 people"* (Lakeshore) | Explains the 10-room minimum for a group booking |
| *"One night only"* (Alpenrose) | Explains the 2-night minimum stay |
| *"Dinner on the rooftop in March"* (Lakeshore) | Explains the terrace is open May–September only and suggests an alternative |
| *"New Year's Eve"* (Lakeshore) | Explains the blackout and the reason for it |

Tick **show agent tool calls** on the chat page to see every `build_quote` request the agent made and the engine's response, including errors it fixed and hints it used.

### 2d. Test pricing without the LLM

The engine has its own endpoint, which is useful for checking a config by hand:

```bash
curl -s -X POST localhost:3000/api/configs/lakeshore-grand/quote \
  -H 'Content-Type: application/json' \
  -d '{"arrival_date":"2027-03-08","attendees":40,"rooms":[{"room_id":"standard_king","quantity":40,"nights":3}]}'
```

> Note: lead time and early-booking discounts are calculated from *today's date*. Sample blackout dates fall in late 2026 and 2027.

---

## 3. Architecture

```
 Browser                          Node.js server (Express)
┌──────────────────┐            ┌──────────────────────────────────────────────────────┐
│ chat.html        │──message──▶│ agent.js                                             │
│  hotel dropdown  │            │  1. builds the system prompt from the config snapshot│
│  proposal tables │◀──reply────│  2. Claude (tool-use loop) ──calls──▶ build_quote    │
│                  │  + quotes  │                                          │           │
│ config.html      │            │ pricing.js  ◀────────────────────────────┘           │
│  form + JSON     │──save─────▶│  validates + prices against the same config          │
│  validation msgs │            │ validate.js (on save)   store.js (JSON files)        │
└──────────────────┘            └──────────────────────────────────────────────────────┘
                                          ▲ data/configs/<hotel-id>.json
```

| File | Role |
|---|---|
| `server.js` | Express server: config CRUD API, conversation API, static pages, `.env` loading |
| `src/agent.js` | System prompt built from the config, the `build_quote` tool definition, and the Claude tool-use loop |
| `src/pricing.js` | **Deterministic pricing and validation engine**: the only source of prices |
| `src/validate.js` | Config validation, run on every save |
| `src/store.js` | JSON file store (`data/configs/`), seeding, sample reset |
| `seeds/` | The two sample configs and the blank template used by "+ New config" |
| `public/` | `chat.html` / `chat.js`, `config.html` / `config.js`, `style.css`. Plain JavaScript, no build step |
| `test/pricing.test.js` | Engine tests |

### What happens on each message

1. **Conversation start.** The user picks a hotel. The server takes a copy (snapshot) of that hotel's config for this conversation.
2. **Prompt.** The system prompt contains the persona, tone, sales method, the hotel's **house rules**, and the full config as JSON, so the agent knows every item id, price, rule and policy.
3. **Claude replies.** It either asks clarifying questions or calls `build_quote` with a structured request: dates, room blocks, meeting spaces with setup and days, F&B, add-ons, packages, concessions, and any negotiated discount.
4. **The engine runs** and returns one of two things:
   - **errors** with clear reasons, which the agent fixes or explains to the client; or
   - **a priced quote plus hints** for upselling and negotiation.
5. **Display.** If the agent sends the quote as a proposal (`present: true`), the UI draws the table straight from the engine's JSON. The agent then writes a short summary and a next step.
6. The loop repeats: the client adjusts, and the agent re-quotes.

---

## 4. How a config-page edit changes agent behavior

**One config feeds the agent in two ways:**

| Path | What it controls | Example edit, and what changes |
|---|---|---|
| **Config → system prompt** | *How the agent talks*: persona, tone, greeting, house rules, upsell playbook, and knowledge of every item and policy | Add the house rule "Always suggest a welcome reception" → the agent starts suggesting one |
| **Config → pricing engine** | *What things cost and what's allowed*: rates, seasons, discounts, comps, minimums, taxes, capacities, blackouts, negotiation limits | Change the King rate from $189 to $209 → every proposal uses $209. Lower the max discount from 5% to 3% → the engine rejects anything above 3% |

Because both read the **same** config, the agent's words and the proposal's numbers can't disagree. For example, the prompt tells the agent the hotel allows 5% off, and the engine enforces exactly 5%.

**When an edit takes effect:** saving on the config page affects **the next conversation started on the chat page**, with no code change or restart. A conversation already in progress keeps the snapshot it started with. That's deliberate:
- a client mid-negotiation shouldn't see prices change under them;
- the model's conversation history stays consistent with the prompt it began with.

**Safety net:** every save is validated. Duplicate or unknown ids, percentages outside 0–100, bad dates, packages that reference missing items, and concessions that waive add-ons that don't exist are all rejected with a clear list of fixes. A config can't break the agent.

---

## 5. Design decisions and why

### 5.1 The LLM decides *what*, code decides *how much*
**Decision:** Claude never calculates money. It chooses the contents of the proposal, and `pricing.js` calculates every line, discount, tax and total.

**Why:**
- Quote correctness is the top requirement, and LLMs are unreliable at multi-step arithmetic and consistent rule-following.
- A hotel can't have an agent that can be talked into extra discounts. Limits enforced in code hold even if the model tries to break them.
- Code can be tested. The engine reproduces the brief's example to the cent.

**Trade-off:** pricing rules must be modelled in the engine first. A truly bespoke rule needs code, not just config. I accepted that, because for money, being exact and predictable matters more than unlimited flexibility.

### 5.2 One tool that returns errors and hints, not just a price
**Decision:** a single `build_quote` tool. It validates against inventory, capacities, minimum stays, blackouts, lead time, seasonal availability and negotiation limits. It returns specific, readable errors, e.g. *"Breakout room A holds 40 in classroom setup; 60 guests requested"* or *"Discretionary discount 8% exceeds this hotel's authority limit of 5%"*. On success it adds **hints**, e.g. *"Adding 3 more rooms per night would unlock the 15% group discount"* or *"Ballroom rental is waived if F&B reaches $15,000"*.

**Why:**
- Errors let the agent fix its own mistakes and explain real constraints to the client, so it never needs a human.
- Hints let it upsell like a salesperson who knows the rules, without copying those rules into the prompt.
- One tool with a rich structured input is simpler and more reliable for the model than many small tools.

### 5.3 Private price checks vs. formal proposals
**Decision:** `build_quote` has a `present` flag. With `present: false`, the agent compares options privately (e.g. "late March saves €3,660 vs. ski peak"). With `present: true`, the quote is sent as the formal proposal.

**Why:** a real sales manager runs numbers before sending a quote. Proposal tables are drawn by the UI from the engine's JSON, so the model never retypes numbers and can't introduce typos.

### 5.4 Structured config for rules, plain English for behavior
**Decision:** split the config by what kind of thing each setting is.

| Kind of thing | Where it lives | Why |
|---|---|---|
| Prices, discounts, taxes, capacities, blackouts, negotiation limits | Structured fields, **enforced by code** | Must be exact and can't be negotiated away |
| Upsell playbook (item, pitch, when to use it) | Structured fields, **read by the LLM** | Deciding when an upsell is relevant takes judgment |
| Persona, tone, greeting, **house rules** | **Plain English** | Soft policy that hotel staff can change without learning a schema |
| Sales method (clarify → upsell → quote → negotiate) | System prompt in code | The same professional method for every hotel |

**Why:** house rules are the quickest way for a hotel to change behavior ("Don't discount until the client pushes back", "Always mention the attrition allowance"). Prices stay in fields the engine can enforce.

### 5.5 A sales method built into the prompt
- **Clarify without interrogating:** at most 3–4 grouped questions per message, with stated assumptions for minor details. If the client gives only a month, the agent proposes specific dates and explains season, weekday and blackout effects.
- **Upsell with a reason:** 1–2 relevant suggestions per message, tied to something the client said. Declined suggestions are dropped.
- **Lean towards sending a proposal:** once the essentials are known, send a proposal with stated assumptions instead of asking yet another round of questions.
- **Negotiate in the order a real hotel would:** (a) restructure (cheaper room type, half days, a package, lower-season dates, reaching a discount tier), (b) pre-approved concessions, (c) a negotiated discount, only as much as needed and never above the limit. The agent never invents discounts or terms.
- **No human in the loop:** the agent is told there is no one to escalate to. Every message ends with a question or a proposal and a next step.

### 5.6 A conversation is pinned to a config snapshot
See section 4: it keeps prices stable within a negotiation and keeps the model's history valid. Edits apply to new conversations.

### 5.7 Config editor: generated form plus JSON
**Decision:** the form is generated from the config itself. Objects become sections, lists of items become editable tables with add and remove buttons, fields have help text, and fields with fixed options get dropdowns. A raw **JSON** tab is there for bulk edits or pasting a whole config. "+ New config" starts from a blank template that already works.

**Why:** reviewers and hotel staff can edit everything (inventory, rules, policies, persona) without code, and new fields need no new UI work. Validation on save prevents broken configs.

### 5.8 Simple, local stack
- **Node.js + Express + plain JavaScript, no build step**: `npm install && npm start` and one env var, as required.
- **JSON files instead of a database**: configs are easy to inspect, compare, back up and reset.
- **Claude Opus 5.5 with adaptive thinking**, called through a plain tool loop on the Messages API that runs locally. No hosted agent platform, so the app is self-contained. The model and reasoning effort can be changed with env vars. Server-side refusal fallbacks are enabled. If a request fails, the conversation rolls back that turn so its history stays valid.
- **Transparency**: the "show agent tool calls" toggle exposes every engine call, which helps with debugging and with checking correctness.

---

## 6. Business needs handled

A hotel's group business is more than a price list. The config and engine cover:

### Pricing and revenue management
- **Seasonal pricing:** date-range multipliers for rooms and meeting space, including ranges that wrap the year end (e.g. Dec 20 – Mar 15).
- **Day-of-week pricing:** configurable weekend nights and a multiplier. A city hotel can be *cheaper* on weekends while a resort is *pricier*. Nights at different rates appear as separate lines.
- **Group volume discounts:** tiers based on peak rooms per night (e.g. 20+ → 5%, 30+ → 10%, 75+ → 15%).
- **Length-of-stay discounts:** tiers by number of nights.
- **Early-booking discount:** based on how far ahead the event is booked.
- **Discount stacking policy:** `best_only` (largest discount wins; the agent is told which were dropped) or `compound` (applied one after another).
- **Complimentary room nights:** e.g. 1 free per 50 paid, with a cap, valued at the lowest rate in the block. This is the standard industry comp policy.

### Food & beverage and meeting space
- **F&B minimum** (per event or per day): any shortfall is charged as a line item, and the agent is told. Adding food up to the minimum then costs the client nothing extra, which makes a natural upsell.
- **Meeting-room rental waived** when F&B spend passes a threshold.
- **Minimum billed headcount** per menu item or package (e.g. plated dinner minimum of 20).
- **Packages** (day-delegate or full-board style), priced per person per day. The engine blocks charging separately for items a package already includes.
- **One rental per space per day:** double-booking the same room on the same day is rejected.

### Fees and taxes
- **Service charge %** on F&B, packages, and add-ons that are flagged for it (e.g. AV). Whether the service charge itself is taxed is configurable, as it varies by region.
- **Separate tax rates** for rooms, F&B, and meeting space/services.
- **Per-guest-night tourist tax:** a flat amount based on occupancy (`guests_per_room`).
- **Deposit %**, calculated and shown on the proposal.

### Inventory and constraints
- Room inventory per type per night, and maximum occupancy per room.
- Capacity per seating setup (theater, classroom, banquet, reception, boardroom…).
- Minimum and maximum stay length, and minimum and maximum group block size.
- Minimum lead time.
- **Blackout dates**, with a reason the agent passes on to the client.
- **Seasonal availability** of spaces and add-ons (rooftop terrace May–Sep, ski passes Dec–Apr), with a note the agent explains.
- Maximum quantities for limited add-ons.

### Negotiation authority
- A **maximum discretionary discount %**, and its scope: rooms only, or rooms and meeting space.
- A **minimum deal size** before any discretionary discount is allowed.
- **Pre-approved concessions** with conditions (minimum room nights or subtotal). A concession can wipe out a specific add-on charge (e.g. free meeting Wi-Fi) or appear as an included extra (e.g. a suite upgrade).
- A **maximum number of concessions** per proposal.

### Policies and sales behavior
- Deposit, cancellation and **attrition** terms, printed on every proposal.
- Persona, role, tone and greeting.
- **House rules** in plain English.
- An **upsell playbook**: which item, the pitch, and when it's relevant.

---

## 7. The two sample configs

They're deliberately different, so it's obvious the agent adapts to the config and isn't hard-coded:

| | **The Lakeshore Grand** | **Alpenrose Mountain Lodge** |
|---|---|---|
| Type | 420-room downtown convention hotel (USD) | 62-room boutique mountain resort (EUR) |
| Persona | Morgan, Group Sales Manager: crisp and corporate | Lena, Events Coordinator: warm, sells the setting |
| Weekend nights | **10% cheaper** (business hotel) | **15% more expensive** (leisure resort) |
| Seasons | Fall convention peak (+15%), winter value (−15%) | Ski peak (+35%), summer high (+20%), two shoulder seasons (−20%) |
| Discounts | Volume 5/10/15%, LOS 5%, early booking 7%; **best only** | Volume 5/10%, LOS 7/12%, early booking 5%; **stacked** |
| Comp policy | 1 per 50 room nights, max 6 | 1 per 30 room nights, max 3 |
| F&B rules | $1,500/day minimum; ballroom rent waived above $15k F&B | €3,000/event minimum; wine-cellar rent waived above €2.5k |
| Fees and taxes | 22% service charge (taxed), 17.4% room tax, 11.75% F&B tax | No service charge, Swiss VAT 3.8%/8.1%, **€4.50 tourist tax per guest-night** |
| Constraints | Min 10 rooms, 14-day lead time, NYE and citywide-convention blackouts, rooftop May–Sep | **2-night minimum stay**, max 55 rooms, 30-day lead time, festive and World Cup blackouts, terrace Jun–Sep |
| Packages | Day Meeting Package ($115 pp/day) | Alpine Retreat Day Package (€89), Full Board Residential (€125) |
| Negotiation | Max 5% on rooms and space, deals of $20k+; Wi-Fi, suite upgrade, parking | Max 8% on rooms only, deals of €15k+; spa, welcome drink, late checkout |
| House rules (examples) | Lead with the Day Meeting Package; no discount until the client pushes back | Breakfast is included (never sell it separately); suggest an outdoor activity |

The Lakeshore Grand uses the same unit prices as the brief's example ($189 rooms, $2,400 ballroom, $650 breakouts, $400 AV, $75 plated dinner). Its own realistic rules (comp nights, F&B minimum, service charge, taxes) are applied on top.

---

## 8. Limitations and next steps

- **Static inventory:** no live availability or holds, as the brief allowed. A natural next step is an availability calendar, with `inventory` becoming per-date.
- **Conversations are kept in memory:** a server restart ends active chats. The next step would be persisting them in SQLite.
- **Pricing rules are a fixed, well-defined set.** Possible extensions: per-date room pickup patterns (fewer rooms on shoulder nights), F&B volume discounts, complimentary meeting space tied to a room block, and multi-currency display.
- **Config editor** is functional rather than polished. Map fields like `capacity` are edited as `key=value` text.
- **Proposals live in the chat.** PDF, email and booking were out of scope.
