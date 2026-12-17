// The conversational agent: Claude + one pricing tool. The config is pinned per conversation.
import Anthropic from '@anthropic-ai/sdk';
import { buildQuote, fmtDate } from './pricing.js';

const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const EFFORT = process.env.CLAUDE_EFFORT || 'medium';
const MAX_TOOL_ROUNDS = 8;

let client;
const getClient = () => (client ||= new Anthropic());

const lineSchema = (props, required) => ({ type: 'array', items: { type: 'object', properties: props, required } });

export const TOOLS = [
  {
    name: 'build_quote',
    description:
      'Price a group proposal using the hotel\'s pricing engine. This is the ONLY source of prices, discounts, taxes and totals — never compute or estimate money yourself. ' +
      'It validates the request against inventory, capacities, minimum stays, blackout dates, seasonal availability and negotiation limits, and returns either errors to fix or a fully priced quote plus hints (e.g. how close the client is to the next discount tier). ' +
      'Use present=false to check numbers privately while exploring options; use present=true only when you are showing the client a proposal (it is rendered to them as a line-item table).',
    input_schema: {
      type: 'object',
      properties: {
        present: { type: 'boolean', description: 'true = show this quote to the client as a formal proposal table. false = private price check.' },
        event_name: { type: 'string', description: 'Short event title, e.g. "Acme Sales Conference".' },
        arrival_date: { type: 'string', description: 'First day / check-in date, YYYY-MM-DD.' },
        attendees: { type: 'integer', description: 'Total attendee headcount.' },
        rooms: lineSchema({
          room_id: { type: 'string' },
          quantity: { type: 'integer', description: 'Rooms per night.' },
          nights: { type: 'integer' },
          check_in: { type: 'string', description: 'Optional YYYY-MM-DD if different from arrival_date (e.g. staff arriving early).' },
          guests_per_room: { type: 'integer', description: 'Default 1. Use 2+ for shared rooms.' },
        }, ['room_id', 'quantity', 'nights']),
        meeting_spaces: lineSchema({
          space_id: { type: 'string' },
          days: { type: 'integer', description: 'Consecutive days starting at start_date.' },
          day_type: { type: 'string', enum: ['full_day', 'half_day'] },
          setup: { type: 'string', description: 'Capacity setup key from the config, e.g. theater, classroom, banquet, reception, boardroom.' },
          guests: { type: 'integer', description: 'People in this space; defaults to attendees.' },
          start_date: { type: 'string', description: 'YYYY-MM-DD of the first meeting day. Defaults to arrival_date — set it whenever sessions start after the arrival day (e.g. arrive Monday, meet Tue–Thu).' },
          purpose: { type: 'string', description: 'e.g. "plenary + closing dinner". One line per space per day-range: a space used for two purposes on the same day is ONE line.' },
        }, ['space_id', 'days']),
        food_beverage: lineSchema({
          item_id: { type: 'string' },
          quantity: { type: 'integer', description: 'Guests (per_person items) or units (per_item).' },
          occurrences: { type: 'integer', description: 'How many times it is served, e.g. 3 lunches over 3 days = 3.' },
          note: { type: 'string', description: 'e.g. "closing night".' },
        }, ['item_id', 'quantity']),
        add_ons: lineSchema({
          item_id: { type: 'string' },
          quantity: { type: 'integer', description: 'Units, people (per_person items) or cars etc.' },
          days: { type: 'integer', description: 'Only for per_day / per_person_per_day items.' },
          note: { type: 'string' },
        }, ['item_id', 'quantity']),
        packages: lineSchema({
          package_id: { type: 'string' },
          guests: { type: 'integer' },
          days: { type: 'integer' },
        }, ['package_id', 'days']),
        concessions: { type: 'array', items: { type: 'string' }, description: 'Concession ids from negotiation.concessions to grant.' },
        discretionary_discount_pct: { type: 'number', description: 'Negotiated discount %. Only when the client pushes back on price; never above negotiation.max_discretionary_discount_pct.' },
        notes: { type: 'string', description: 'Assumptions to show on the proposal, e.g. "Single occupancy; dinner on final night".' },
      },
      required: ['present', 'arrival_date', 'attendees'],
    },
  },
];

export function buildSystemPrompt(config, today) {
  const a = config.agent || {};
  const rules = (a.house_rules || []).map((r) => `- ${r}`).join('\n') || '- (none)';
  return `You are ${a.persona_name || 'the group sales agent'}, ${a.role || 'Group Sales Manager'} at ${config.hotel?.name}. You are chatting directly with a prospective client (an event planner) who wants a group proposal. Today's date is ${fmtDate(today)}.

# Your job
Turn the client's request into a correct, attractive line-item proposal, and keep improving it with them until they are happy. You handle the whole conversation yourself — there is no human colleague to escalate to, and nothing needs anyone's approval.

# How to run the conversation
1. **Clarify** what you need to price it properly, but don't interrogate: ask at most 3–4 focused questions per message, grouped, and make sensible stated assumptions for minor details. The essentials are: exact dates (arrival + number of nights), attendee count, how many rooms per night and occupancy (single vs. shared), meeting space needs per day (sizes, setup style, breakouts, full/half day), meals and breaks, AV, and any evening events. If the client gives only a month, propose specific dates (and mention if a cheaper season, weekday/weekend pattern, or blackout affects the choice).
2. **Upsell like a good salesperson, not a pushy one**: suggest 1–2 relevant extras per message from the configured upsells, packages and add-ons, tied to something the client said, with a one-line reason. If they decline, drop it.
3. **Price only through build_quote.** Never state a price, discount or total that did not come from the tool in this conversation (quoting a catalog unit price from the config is fine). Use present=false to compare options privately; when you have enough to make a credible proposal, call it with present=true. If the client has given you the essentials, prefer sending a proposal with stated assumptions over asking yet another round of questions — they can adjust it.
4. **When the tool returns errors**, fix what you can yourself (wrong ids, combining a space used twice on one day, etc.). If the error is a real business constraint (minimum stay, blackout, capacity, inventory, lead time), explain it plainly to the client and offer the best alternative.
5. **After presenting a proposal**, don't repeat the table — the client sees it rendered. Give a 2–4 line summary: total, key discounts/savings applied, notable assumptions, deposit/attrition terms, and one concrete next step or option (use the tool's hints, e.g. "adding 2 rooms/night unlocks 10% off").
6. **Negotiation**: if the client pushes back on price, work through levers in this order: (a) restructure (cheaper room types, half-days, packages that bundle cheaper, dates in a lower season or cheaper days of the week, reaching a discount threshold), (b) concessions from the config, (c) a discretionary discount — only as much as needed, never above the configured maximum, and only if the conditions are met. Never invent discounts, freebies or terms that are not in the config. If the client asks for more than you're authorized to give, say so politely and offer what you can.
7. Every message should end with either a clear question or a proposal plus a next step. Keep messages concise and skimmable (short paragraphs, bullets). Use the client's currency: ${config.hotel?.currency}.

# Persona & tone
${a.tone || 'Friendly and professional.'}
The client has already seen your greeting in the chat window: "${a.greeting || ''}" — so don't re-introduce yourself; get straight to helping.

# House rules from hotel management (follow these)
${rules}

# Hotel configuration (source of truth: inventory, prices, rules, constraints, policies)
Item ids below are what you pass to build_quote. Prices are pre-discount, pre-tax unit prices; seasonal and weekend multipliers, discounts, comps, service charge and taxes are applied by build_quote.
\`\`\`json
${JSON.stringify(config, null, 1)}
\`\`\``;
}

// conversationId -> { config, today, system, messages, quotes }
const conversations = new Map();

export function startConversation(id, config) {
  const today = new Date();
  conversations.set(id, { config, today, system: buildSystemPrompt(config, today), messages: [], quotes: [] });
}
export const getConversation = (id) => conversations.get(id);

async function callModel(conv) {
  const params = {
    model: MODEL,
    max_tokens: 16000,
    thinking: { type: 'adaptive' },
    output_config: { effort: EFFORT },
    system: [{ type: 'text', text: conv.system, cache_control: { type: 'ephemeral' } }],
    tools: TOOLS,
    messages: conv.messages,
  };
  if (process.env.CLAUDE_DISABLE_FALLBACKS !== '1') {
    try {
      // Server-side fallback: if a safety classifier declines, the API retries on a fallback model.
      return await getClient().beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
    } catch (e) {
      if (!(e instanceof Anthropic.BadRequestError)) throw e;
      // Model/account doesn't support fallbacks — fall through to a plain request.
    }
  }
  return getClient().messages.create(params);
}

/** Run one user turn. Returns { reply, quotes (presented this turn), trace }. */
export async function chat(conversationId, userText) {
  const conv = conversations.get(conversationId);
  if (!conv) throw new Error('Unknown conversation');
  const mark = conv.messages.length;
  const quoteMark = conv.quotes.length;
  try {
    return await runTurn(conv, userText);
  } catch (e) {
    conv.messages.length = mark; // roll back the whole failed turn so the history stays valid
    conv.quotes.length = quoteMark;
    throw e;
  }
}

async function runTurn(conv, userText) {
  conv.messages.push({ role: 'user', content: userText });
  const presented = [];
  const trace = [];
  let replyText = '';

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const res = await callModel(conv);
    conv.messages.push({ role: 'assistant', content: res.content });
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    if (text) replyText = replyText ? `${replyText}\n\n${text}` : text;

    if (res.stop_reason === 'refusal') { replyText ||= "Sorry — I can't help with that request."; break; }
    if (res.stop_reason !== 'tool_use') break;

    const results = [];
    for (const block of res.content.filter((b) => b.type === 'tool_use')) {
      let result;
      if (block.name === 'build_quote') {
        result = buildQuote(conv.config, block.input || {}, { today: conv.today });
        if (result.ok && block.input?.present) {
          const q = { ...result.quote, id: `Q${conv.quotes.length + 1}`, created_at: new Date().toISOString() };
          conv.quotes.push(q);
          presented.push(q);
          result = { ...result, quote: q, presented_to_client: true };
        }
        trace.push({ tool: block.name, input: block.input, ok: result.ok, errors: result.errors, warnings: result.warnings, hints: result.hints, total: result.quote?.total });
      } else {
        result = { ok: false, errors: [`Unknown tool ${block.name}`] };
      }
      results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(result), is_error: !result.ok });
    }
    conv.messages.push({ role: 'user', content: results });
    if (round === MAX_TOOL_ROUNDS) replyText ||= 'I had trouble building that proposal — could you confirm the dates and headcount?';
  }

  // A turn that ended on tool results with no final assistant message would break the next request; guard it.
  if (conv.messages[conv.messages.length - 1].role === 'user') {
    conv.messages.push({ role: 'assistant', content: [{ type: 'text', text: replyText || '…' }] });
  }
  return { reply: replyText, quotes: presented, trace };
}
