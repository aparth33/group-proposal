import express from 'express';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { initStore, listConfigs, getConfig, getTemplate, saveConfig, deleteConfig, resetSample } from './src/store.js';
import { startConversation, getConversation, chat } from './src/agent.js';
import { buildQuote } from './src/pricing.js';

// Minimal .env support so `npm start` works with a .env file (no extra dependency).
if (fs.existsSync('.env')) {
  for (const line of fs.readFileSync('.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}

initStore();
const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static('public'));

app.get('/', (_req, res) => res.redirect('/chat.html'));

// ---- configs
app.get('/api/configs', (_req, res) => res.json(listConfigs()));
app.get('/api/configs/_template', (_req, res) => res.json(getTemplate()));
app.get('/api/configs/:id', (req, res) => {
  const c = getConfig(req.params.id);
  c ? res.json(c) : res.status(404).json({ error: 'Not found' });
});
app.post('/api/configs', (req, res) => {
  const r = saveConfig(req.body, { isNew: true });
  res.status(r.ok ? 201 : 400).json(r);
});
app.put('/api/configs/:id', (req, res) => {
  if (!getConfig(req.params.id)) return res.status(404).json({ ok: false, errors: ['Not found'] });
  const r = saveConfig(req.body, { originalId: req.params.id });
  res.status(r.ok ? 200 : 400).json(r);
});
app.delete('/api/configs/:id', (req, res) => res.json({ ok: deleteConfig(req.params.id) }));
app.post('/api/configs/:id/reset', (req, res) => {
  const c = resetSample(req.params.id);
  c ? res.json({ ok: true, config: c }) : res.status(404).json({ ok: false, errors: ['Not a sample config'] });
});
// Price a request directly against a config (handy for testing configs without the LLM).
app.post('/api/configs/:id/quote', (req, res) => {
  const c = getConfig(req.params.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  res.json(buildQuote(c, req.body || {}));
});

// ---- chat
app.post('/api/conversations', (req, res) => {
  const config = getConfig(req.body?.config_id);
  if (!config) return res.status(404).json({ error: 'Unknown config' });
  const id = randomUUID();
  startConversation(id, config); // snapshot: later config edits apply to new conversations
  res.json({ conversation_id: id, greeting: config.agent?.greeting, persona: config.agent?.persona_name, hotel: config.hotel?.name });
});
app.post('/api/conversations/:id/messages', async (req, res) => {
  const conv = getConversation(req.params.id);
  if (!conv) return res.status(404).json({ error: 'Conversation not found (the server may have restarted) — start a new one.' });
  const text = String(req.body?.message || '').trim();
  if (!text) return res.status(400).json({ error: 'Empty message' });
  try {
    res.json(await chat(req.params.id, text));
  } catch (e) {
    console.error(e);
    const auth = e?.status === 401 || /api[_ ]?key|credentials/i.test(e?.message || '');
    res.status(500).json({ error: auth ? 'Anthropic API key missing or invalid — set ANTHROPIC_API_KEY and restart.' : `Agent error: ${e?.message || e}` });
  }
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => {
  console.log(`Group proposal agent running:\n  Chat:   http://localhost:${port}/chat.html\n  Config: http://localhost:${port}/config.html`);
  if (!process.env.ANTHROPIC_API_KEY) console.warn('  ⚠ ANTHROPIC_API_KEY is not set — the config page works, chat will fail until you set it.');
});
