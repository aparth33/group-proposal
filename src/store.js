// File-backed config store: data/configs/<id>.json. Seeds are copied in on first run.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfig } from './validate.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEEDS = path.join(root, 'seeds');
const DIR = path.join(root, 'data', 'configs');

const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const file = (id) => path.join(DIR, `${id}.json`);

export function initStore() {
  fs.mkdirSync(DIR, { recursive: true });
  const existing = fs.readdirSync(DIR).filter((f) => f.endsWith('.json'));
  if (existing.length === 0) {
    for (const f of fs.readdirSync(SEEDS)) {
      if (f.endsWith('.json') && !f.startsWith('_')) fs.copyFileSync(path.join(SEEDS, f), path.join(DIR, f));
    }
  }
}

export function listConfigs() {
  return fs.readdirSync(DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')))
    .map((c) => ({ id: c.id, name: c.hotel?.name, location: c.hotel?.location, currency: c.hotel?.currency, persona: c.agent?.persona_name, greeting: c.agent?.greeting, is_sample: fs.existsSync(path.join(SEEDS, `${c.id}.json`)) }))
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
}

export function getConfig(id) {
  if (!ID_RE.test(id || '') || !fs.existsSync(file(id))) return null;
  return JSON.parse(fs.readFileSync(file(id), 'utf8'));
}

export function getTemplate() {
  return JSON.parse(fs.readFileSync(path.join(SEEDS, '_template.json'), 'utf8'));
}

/** Save (create or update). Returns {ok, errors, warnings, config}. */
export function saveConfig(config, { originalId, isNew } = {}) {
  if (!config || typeof config !== 'object') return { ok: false, errors: ['Body must be a JSON config object.'] };
  if (!ID_RE.test(config.id || '')) return { ok: false, errors: ['id must be lowercase letters, digits and dashes (e.g. "seaside-resort").'] };
  const { errors, warnings } = validateConfig(config);
  if (errors.length) return { ok: false, errors, warnings };
  if (isNew && fs.existsSync(file(config.id))) return { ok: false, errors: [`A config with id "${config.id}" already exists.`] };
  if (!isNew && originalId && originalId !== config.id) {
    if (fs.existsSync(file(config.id))) return { ok: false, errors: [`A config with id "${config.id}" already exists.`] };
    fs.rmSync(file(originalId), { force: true });
  }
  fs.writeFileSync(file(config.id), JSON.stringify(config, null, 2));
  return { ok: true, errors: [], warnings, config };
}

export function deleteConfig(id) {
  if (!ID_RE.test(id || '') || !fs.existsSync(file(id))) return false;
  fs.rmSync(file(id));
  return true;
}

/** Restore a sample config from seeds/ (only for ids that ship as samples). */
export function resetSample(id) {
  const seed = path.join(SEEDS, `${id}.json`);
  if (!ID_RE.test(id || '') || !fs.existsSync(seed)) return null;
  fs.copyFileSync(seed, file(id));
  return getConfig(id);
}
