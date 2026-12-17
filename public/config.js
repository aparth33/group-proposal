// Config editor: a form generated from the config object (plus a raw JSON view).
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let list = [];
let draft = null; // config being edited
let originalId = null; // null => unsaved new config
let view = 'form';

// ---------------------------------------------------------------- schema hints
const SECTIONS = {
  hotel: ['Hotel profile', 'Basic property info. Currency is used for every price in this config.'],
  agent: ['Agent persona & house rules', 'How the agent introduces itself and behaves. House rules are free-text instructions from hotel management that the agent follows (one per line) — the fastest way to change behavior without touching prices.'],
  rooms: ['Guest rooms', 'Room types offered to groups. base_rate is per night before seasonal/weekend multipliers; inventory is the max rooms per night released to groups.'],
  meeting_spaces: ['Meeting & event spaces', 'Rental rates per day/half-day. capacity lists supported setups (e.g. theater=200, banquet=120) — the engine rejects setups or headcounts a room can\'t hold. Optionally waive rental above an F&B spend, or restrict to certain months (outdoor venues).'],
  food_beverage: ['Food & beverage', 'Catering menu items. min_guests = minimum billed headcount for that item.'],
  add_ons: ['Add-ons & services', 'AV, transport, activities, amenities. unit: per_day, per_event, per_person or per_person_per_day. service_charge_applies adds the service charge (common for AV).'],
  packages: ['Packages', 'Per-person-per-day bundles (e.g. day delegate rate). includes_items lists item ids covered by the package — the engine blocks double-charging them separately.'],
  pricing_rules: ['Pricing rules', 'Seasons and weekend multipliers, group-volume / length-of-stay / early-booking discounts (best_only or compound), complimentary room nights, F&B minimum, service charge and taxes.'],
  constraints: ['Booking constraints', 'Hard business rules the engine enforces: stay length, group block size, lead time, blackout dates.'],
  negotiation: ['Negotiation authority', 'What the agent may give away when a client pushes back: a capped discretionary discount (with a minimum deal size) and pre-approved concessions.'],
  policies: ['Policies', 'Deposit, cancellation and attrition terms printed on every proposal.'],
  upsells: ['Upsell playbook', 'Items the agent should proactively suggest, with the pitch and when it is relevant.'],
};

const NUM = new Set(['base_rate', 'inventory', 'max_occupancy', 'full_day_rate', 'half_day_rate', 'price', 'min_guests', 'max_guests', 'max_quantity', 'rental_waived_if_fnb_over', 'room_multiplier', 'space_multiplier', 'weekend_room_multiplier', 'min_rooms_per_night', 'pct', 'min_nights', 'days_in_advance', 'one_per_room_nights', 'max_comp_nights', 'amount', 'service_charge_pct', 'rooms_pct', 'fnb_pct', 'other_pct', 'per_guest_night_fee', 'max_nights', 'max_rooms_per_night', 'min_lead_time_days', 'max_discretionary_discount_pct', 'discretionary_min_subtotal', 'max_concessions', 'min_room_nights', 'min_subtotal', 'deposit_pct']);
const BOOL = new Set(['service_charge_applies', 'counts_toward_fnb_minimum', 'service_charge_taxable']);
const STR_LIST = new Set(['house_rules', 'includes', 'includes_items', 'weekend_nights']);
const NUM_LIST = new Set(['available_months']);
const MAP = new Set(['capacity']);
const LONG = new Set(['description', 'pitch', 'when', 'reason', 'tone', 'greeting', 'deposit_terms', 'cancellation', 'attrition', 'other', 'availability_note', 'name']);
const ENUMS = {
  'food_beverage.unit': ['per_person', 'per_item'],
  'add_ons.unit': ['per_day', 'per_event', 'per_person', 'per_person_per_day'],
  'packages.tax_category': ['fnb', 'other'],
  'pricing_rules.discount_stacking': ['best_only', 'compound'],
  'pricing_rules.fnb_minimum.basis': ['per_event', 'per_day'],
  'negotiation.discretionary_applies_to': ['rooms', 'rooms_and_spaces'],
};
const EXTRA_COLS = {
  rooms: ['description', 'base_rate', 'inventory', 'max_occupancy', 'available_months'],
  meeting_spaces: ['description', 'full_day_rate', 'half_day_rate', 'capacity', 'rental_waived_if_fnb_over', 'available_months', 'availability_note'],
  food_beverage: ['category', 'unit', 'price', 'min_guests'],
  add_ons: ['category', 'unit', 'price', 'service_charge_applies', 'max_quantity', 'available_months', 'availability_note'],
  packages: ['description', 'price', 'includes', 'includes_items', 'min_guests', 'max_guests', 'tax_category', 'service_charge_applies', 'counts_toward_fnb_minimum'],
  'negotiation.concessions': ['description', 'waives_add_on_id', 'min_room_nights', 'min_subtotal'],
  'pricing_rules.seasons': ['name', 'start', 'end', 'room_multiplier', 'space_multiplier'],
  'constraints.blackout_dates': ['start', 'end', 'reason'],
  upsells: ['item_id', 'pitch', 'when'],
  'pricing_rules.group_room_discounts': ['min_rooms_per_night', 'pct'],
  'pricing_rules.length_of_stay_discounts': ['min_nights', 'pct'],
};
const HELP = {
  id: 'Unique id (lowercase, digits, dashes). Used in URLs.',
  currency: 'ISO code, e.g. USD, EUR, GBP.',
  house_rules: 'One instruction per line. The agent treats these as directives from management.',
  weekend_nights: 'Nights (by day of week) that get the weekend multiplier, e.g. Fri, Sat.',
  weekend_room_multiplier: '1 = no change; 0.9 = 10% cheaper on weekend nights; 1.15 = 15% more.',
  discount_stacking: 'best_only: apply only the largest eligible room discount. compound: apply all eligible ones sequentially.',
  comp_rooms: 'Industry-standard comp policy: 1 free room night per N paid room nights (valued at the lowest nightly rate in the block).',
  one_per_room_nights: '1 complimentary room night per this many paid room nights.',
  fnb_minimum: 'Minimum F&B spend. If the order is below it, the shortfall is charged (taxed and service-charged as F&B).',
  service_charge_pct: 'Applied to F&B, packages and add-ons marked service_charge_applies.',
  service_charge_taxable: 'If on, the service charge is taxed at the F&B rate (as in many US states).',
  per_guest_night_fee: 'Flat tourist/city tax per guest per night (uses guests_per_room).',
  min_rooms_per_night: 'Minimum peak-night rooms to qualify as a group block.',
  max_rooms_per_night: 'Maximum rooms per night the hotel releases to one group.',
  min_lead_time_days: 'Minimum days between today and arrival.',
  max_discretionary_discount_pct: 'Ceiling on any negotiated discount. The pricing engine rejects anything above it.',
  discretionary_min_subtotal: 'Negotiated discounts only on deals at least this large.',
  max_concessions: 'Max number of concessions granted in one proposal.',
  deposit_pct: 'Deposit % of the total, shown on the proposal.',
  available_months: 'Month numbers (1–12), comma-separated. Empty = all year.',
  capacity: 'setup=capacity pairs, e.g. theater=200, banquet=120.',
  includes_items: 'Item ids included in the package (comma-separated).',
  waives_add_on_id: 'If set, this concession credits that add-on\'s charge when it is in the quote.',
  rental_waived_if_fnb_over: 'Rental is waived when total F&B spend reaches this amount.',
  inventory: 'Max rooms of this type per night for groups.',
  start: 'MM-DD for seasons, YYYY-MM-DD for blackout dates.',
  end: 'MM-DD for seasons, YYYY-MM-DD for blackout dates.',
  min_guests: 'Minimum billed headcount.',
};

const norm = (path) => path.filter((p) => typeof p === 'string').join('.');
const last = (path) => [...path].reverse().find((p) => typeof p === 'string');
const pretty = (k) => k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

function kindOf(path, value) {
  const k = last(path);
  if (ENUMS[norm(path)]) return 'enum';
  if (MAP.has(k)) return 'map';
  if (NUM_LIST.has(k)) return 'numlist';
  if (STR_LIST.has(k)) return 'strlist';
  if (BOOL.has(k) || typeof value === 'boolean') return 'bool';
  if (NUM.has(k) || typeof value === 'number') return 'num';
  if (Array.isArray(value)) return EXTRA_COLS[norm(path)] || (value.length && typeof value[0] === 'object') ? 'table' : 'strlist';
  if (value && typeof value === 'object') return 'object';
  return 'str';
}

function setPath(path, v) {
  let o = draft;
  for (let i = 0; i < path.length - 1; i++) o = o[path[i]] ??= typeof path[i + 1] === 'number' ? [] : {};
  const k = path[path.length - 1];
  if (v === undefined) delete o[k]; else o[k] = v;
}

// ---------------------------------------------------------------- input builders
function input(path, value, { inTable } = {}) {
  const kind = kindOf(path, value);
  const k = last(path);
  let el;
  if (kind === 'bool') {
    el = document.createElement('input'); el.type = 'checkbox'; el.checked = !!value;
    el.onchange = () => setPath(path, el.checked);
  } else if (kind === 'enum') {
    el = document.createElement('select');
    el.innerHTML = `<option value=""></option>` + ENUMS[norm(path)].map((o) => `<option ${o === value ? 'selected' : ''}>${o}</option>`).join('');
    el.onchange = () => setPath(path, el.value || undefined);
  } else if (kind === 'num') {
    el = document.createElement('input'); el.type = 'number'; el.step = 'any'; el.value = value ?? '';
    el.oninput = () => setPath(path, el.value === '' ? undefined : Number(el.value));
  } else if (kind === 'map') {
    el = document.createElement('input'); el.type = 'text'; el.className = 'wide';
    el.value = Object.entries(value || {}).map(([a, b]) => `${a}=${b}`).join(', ');
    el.oninput = () => {
      const m = {};
      for (const part of el.value.split(',')) { const [a, b] = part.split('=').map((s) => s?.trim()); if (a) m[a] = Number(b) || 0; }
      setPath(path, m);
    };
  } else if (kind === 'numlist') {
    el = document.createElement('input'); el.type = 'text'; el.value = (value || []).join(', ');
    el.oninput = () => { const arr = el.value.split(',').map((s) => s.trim()).filter(Boolean).map(Number); setPath(path, arr.length ? arr : undefined); };
  } else if (kind === 'strlist') {
    if (inTable) {
      el = document.createElement('input'); el.type = 'text'; el.className = 'wide'; el.value = (value || []).join(', ');
      el.oninput = () => setPath(path, el.value.split(',').map((s) => s.trim()).filter(Boolean));
    } else {
      el = document.createElement('textarea'); el.rows = Math.max(3, (value || []).length + 1); el.value = (value || []).join('\n');
      el.placeholder = 'One per line';
      el.oninput = () => setPath(path, el.value.split('\n').map((s) => s.trim()).filter(Boolean));
    }
  } else {
    if (!inTable && ['tone', 'greeting', 'description', 'cancellation', 'deposit_terms', 'attrition', 'other'].includes(k)) {
      el = document.createElement('textarea'); el.rows = 2;
    } else { el = document.createElement('input'); el.type = 'text'; if (inTable && LONG.has(k)) el.className = 'wide'; if (inTable && k === 'id') el.className = 'idcol'; }
    el.value = value ?? '';
    el.oninput = () => setPath(path, el.value);
  }
  if (HELP[k]) el.title = HELP[k];
  return el;
}

function field(path, value) {
  const kind = kindOf(path, value);
  const k = last(path);
  if (kind === 'object') return objectFieldset(path, value, 'sub', pretty(k));
  if (kind === 'table') return tableBlock(path, value, pretty(k));
  const wrap = document.createElement('div'); wrap.className = 'field';
  const label = document.createElement('label'); label.textContent = pretty(k);
  wrap.append(label, input(path, value));
  if (HELP[k]) { const h = document.createElement('div'); h.className = 'help'; h.textContent = HELP[k]; wrap.append(h); }
  return wrap;
}

function objectFieldset(path, obj, cls, title, help) {
  const fs = document.createElement('fieldset'); fs.className = cls;
  fs.innerHTML = `<legend>${esc(title)}</legend>${help ? `<div class="sec-help">${esc(help)}</div>` : ''}`;
  for (const [k, v] of Object.entries(obj || {})) fs.append(field([...path, k], v));
  return fs;
}

function tableBlock(path, rows, title, help) {
  rows = rows || [];
  const key = norm(path);
  const cols = [];
  const add = (c) => { if (!cols.includes(c)) cols.push(c); };
  if (rows.some((r) => 'id' in r) || ['rooms', 'meeting_spaces', 'food_beverage', 'add_ons', 'packages', 'negotiation.concessions'].includes(key)) { add('id'); add('name'); }
  rows.forEach((r) => Object.keys(r).forEach(add));
  (EXTRA_COLS[key] || []).forEach(add);

  const block = document.createElement(path.length === 1 ? 'fieldset' : 'div');
  if (path.length === 1) { block.className = 'sec'; block.innerHTML = `<legend>${esc(title)}</legend>${help ? `<div class="sec-help">${esc(help)}</div>` : ''}`; }
  else block.innerHTML = `<div style="font-weight:600;margin:10px 0 4px">${esc(title)}</div>${HELP[last(path)] ? `<div class="sec-help">${esc(HELP[last(path)])}</div>` : ''}`;
  const wrap = document.createElement('div'); wrap.className = 'tbl-wrap';
  const t = document.createElement('table'); t.className = 'grid';
  t.innerHTML = `<thead><tr>${cols.map((c) => `<th title="${esc(HELP[c] || '')}">${esc(pretty(c))}</th>`).join('')}<th></th></tr></thead>`;
  const tb = document.createElement('tbody');
  rows.forEach((r, i) => {
    const tr = document.createElement('tr');
    for (const c of cols) { const td = document.createElement('td'); td.append(input([...path, i, c], r[c], { inTable: true })); tr.append(td); }
    const td = document.createElement('td'); td.className = 'x';
    const del = document.createElement('button'); del.textContent = '×'; del.title = 'Remove row';
    del.onclick = () => { rows.splice(i, 1); setPath(path, rows); render(); };
    td.append(del); tr.append(td); tb.append(tr);
  });
  t.append(tb); wrap.append(t); block.append(wrap);
  const addBtn = document.createElement('button'); addBtn.textContent = '+ Add row'; addBtn.style.marginTop = '6px';
  addBtn.onclick = () => {
    const blank = {};
    for (const c of cols) { const kd = kindOf([...path, 0, c], rows[0]?.[c]); if (kd === 'str' || kd === 'enum') blank[c] = ''; else if (kd === 'bool') blank[c] = false; else if (kd === 'map') blank[c] = {}; }
    rows.push(blank); setPath(path, rows); render();
  };
  block.append(addBtn);
  return block;
}

// ---------------------------------------------------------------- page
function render() {
  const root = $('#formView');
  root.innerHTML = '';
  if (!draft) return;
  const gen = document.createElement('fieldset'); gen.className = 'sec';
  gen.innerHTML = `<legend>Config ${originalId ? '' : '(new, unsaved)'}</legend>`;
  gen.append(field(['id'], draft.id));
  root.append(gen);
  const keys = [...Object.keys(SECTIONS), ...Object.keys(draft).filter((k) => k !== 'id' && !SECTIONS[k])];
  for (const k of keys) {
    const [title, help] = SECTIONS[k] || [pretty(k), ''];
    let v = draft[k];
    if (v === undefined) { v = ['rooms', 'meeting_spaces', 'food_beverage', 'add_ons', 'packages', 'upsells'].includes(k) ? [] : {}; draft[k] = v; }
    if (Array.isArray(v)) root.append(tableBlock([k], v, title, help));
    else root.append(objectFieldset([k], v, 'sec', title, help));
  }
}

function showMsgs(errors = [], warnings = [], ok) {
  $('#msgs').innerHTML =
    (ok ? `<div class="ok-box">${esc(ok)}</div>` : '') +
    (errors.length ? `<div class="error-box"><b>Not saved — please fix:</b><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '') +
    (warnings.length ? `<div class="warn-box"><ul>${warnings.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '');
}

function syncFromJson() {
  if (view !== 'json') return true;
  try { draft = JSON.parse($('#jsonArea').value); return true; }
  catch (e) { showMsgs([`Invalid JSON: ${e.message}`]); return false; }
}

function setView(v) {
  if (v === view) return;
  if (view === 'json' && !syncFromJson()) return;
  view = v;
  $('#tabForm').classList.toggle('active', v === 'form');
  $('#tabJson').classList.toggle('active', v === 'json');
  $('#formView').hidden = v !== 'form';
  $('#jsonView').hidden = v !== 'json';
  if (v === 'json') $('#jsonArea').value = JSON.stringify(draft, null, 2); else render();
}

async function loadList(selectId) {
  list = await (await fetch('/api/configs')).json();
  const sel = selectId ?? originalId;
  $('#list').innerHTML = list.map((c) => `<div class="item ${c.id === sel ? 'active' : ''}" data-id="${esc(c.id)}"><div><b>${esc(c.name)}</b></div><div class="sub">${esc(c.id)} · ${esc(c.currency)}${c.is_sample ? ' · sample' : ''}</div></div>`).join('');
  document.querySelectorAll('#list .item').forEach((el) => (el.onclick = () => openConfig(el.dataset.id)));
}

async function openConfig(id) {
  const res = await fetch(`/api/configs/${encodeURIComponent(id)}`);
  if (!res.ok) return showMsgs(['Config not found']);
  draft = await res.json();
  originalId = id;
  history.replaceState(null, '', `?id=${encodeURIComponent(id)}`);
  showMsgs();
  afterLoad();
}

function afterLoad() {
  const c = list.find((x) => x.id === originalId);
  $('#resetBtn').hidden = !c?.is_sample;
  $('#delBtn').hidden = !originalId;
  $('#chatBtn').disabled = !originalId;
  $('#status').textContent = originalId ? `Editing ${originalId}` : 'New config — not saved yet';
  document.querySelectorAll('#list .item').forEach((el) => el.classList.toggle('active', el.dataset.id === originalId));
  if (view === 'json') $('#jsonArea').value = JSON.stringify(draft, null, 2); else render();
}

$('#tabForm').onclick = () => setView('form');
$('#tabJson').onclick = () => setView('json');
$('#newBtn').onclick = async () => {
  draft = await (await fetch('/api/configs/_template')).json();
  draft.id = `new-hotel-${Date.now().toString(36).slice(-4)}`;
  originalId = null; showMsgs([], [], null); afterLoad();
};
$('#dupBtn').onclick = () => {
  if (!draft || !syncFromJson()) return;
  draft = structuredClone(draft);
  draft.id = `${draft.id}-copy`;
  draft.hotel = { ...draft.hotel, name: `${draft.hotel?.name || 'Hotel'} (copy)` };
  originalId = null; showMsgs(); afterLoad();
};
$('#saveBtn').onclick = async () => {
  if (!syncFromJson()) return;
  const res = await fetch(originalId ? `/api/configs/${encodeURIComponent(originalId)}` : '/api/configs', {
    method: originalId ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft),
  });
  const r = await res.json();
  if (!r.ok) return showMsgs(r.errors || ['Save failed'], r.warnings || []);
  originalId = r.config.id;
  await loadList(originalId);
  history.replaceState(null, '', `?id=${encodeURIComponent(originalId)}`);
  showMsgs([], r.warnings || [], `Saved. New conversations with this agent will use these settings.`);
  afterLoad();
};
$('#delBtn').onclick = async () => {
  if (!originalId || !confirm(`Delete config "${originalId}"?`)) return;
  await fetch(`/api/configs/${encodeURIComponent(originalId)}`, { method: 'DELETE' });
  originalId = null; draft = null; await loadList();
  if (list[0]) openConfig(list[0].id); else { render(); showMsgs([], [], 'Deleted.'); }
};
$('#resetBtn').onclick = async () => {
  if (!originalId || !confirm('Restore this sample config to its shipped values?')) return;
  const r = await (await fetch(`/api/configs/${encodeURIComponent(originalId)}/reset`, { method: 'POST' })).json();
  if (r.ok) { draft = r.config; showMsgs([], [], 'Sample restored.'); afterLoad(); }
};
$('#chatBtn').onclick = () => { if (originalId) location.href = `chat.html?config=${encodeURIComponent(originalId)}`; };

loadList().then(() => {
  const want = new URLSearchParams(location.search).get('id');
  const id = list.some((c) => c.id === want) ? want : list[0]?.id;
  if (id) openConfig(id);
});
