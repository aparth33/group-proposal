// Config validation: catches the mistakes that would make the agent quote wrong prices.
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const MMDD = /^\d{2}-\d{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ITEM_ID = /^[a-z0-9_]+$/;

export function validateConfig(c) {
  const errors = [];
  const warnings = [];
  const err = (m) => errors.push(m);

  if (!c.hotel?.name) err('hotel.name is required.');
  if (!c.hotel?.currency) err('hotel.currency is required (e.g. USD, EUR).');

  const allIds = new Map();
  const checkList = (key, fields) => {
    const list = c[key];
    if (list == null) return [];
    if (!Array.isArray(list)) { err(`${key} must be a list.`); return []; }
    list.forEach((it, i) => {
      const where = `${key}[${i}]${it?.name ? ' "' + it.name + '"' : ''}`;
      if (!it || typeof it !== 'object') return err(`${where} must be an object.`);
      if (!ITEM_ID.test(it.id || '')) err(`${where}: id is required (lowercase letters, digits, underscores).`);
      else if (allIds.has(it.id)) err(`${where}: id "${it.id}" is already used in ${allIds.get(it.id)} — ids must be unique across the whole config.`);
      else allIds.set(it.id, key);
      if (!it.name) err(`${where}: name is required.`);
      for (const f of fields) {
        if (it[f] == null || it[f] === '') { err(`${where}: ${f} is required.`); continue; }
        if (!isNum(it[f]) || it[f] < 0) err(`${where}: ${f} must be a non-negative number.`);
      }
      if (it.available_months != null && (!Array.isArray(it.available_months) || it.available_months.some((m) => !Number.isInteger(m) || m < 1 || m > 12)))
        err(`${where}: available_months must be a list of month numbers 1–12.`);
    });
    return list;
  };

  const rooms = checkList('rooms', ['base_rate', 'inventory', 'max_occupancy']);
  const spaces = checkList('meeting_spaces', ['full_day_rate', 'half_day_rate']);
  const fnb = checkList('food_beverage', ['price']);
  const addOns = checkList('add_ons', ['price']);
  const pkgs = checkList('packages', ['price']);
  if (!rooms.length && !spaces.length) err('A config needs at least one room type or meeting space.');

  spaces.forEach((s) => {
    const cap = s.capacity || {};
    if (!Object.keys(cap).length) err(`Meeting space "${s.name}": define at least one capacity setup (e.g. theater: 100).`);
    for (const [k, v] of Object.entries(cap)) if (!isNum(v) || v <= 0) err(`Meeting space "${s.name}": capacity.${k} must be a positive number.`);
  });
  fnb.forEach((f) => { if (!['per_person', 'per_item'].includes(f.unit)) err(`F&B "${f.name}": unit must be per_person or per_item.`); });
  addOns.forEach((a) => { if (!['per_day', 'per_event', 'per_person', 'per_person_per_day'].includes(a.unit)) err(`Add-on "${a.name}": unit must be per_day, per_event, per_person or per_person_per_day.`); });
  pkgs.forEach((p) => {
    for (const inc of p.includes_items || []) if (!allIds.has(inc)) err(`Package "${p.name}": includes_items references unknown id "${inc}".`);
    if (p.tax_category && !['fnb', 'other'].includes(p.tax_category)) err(`Package "${p.name}": tax_category must be fnb or other.`);
  });

  const pr = c.pricing_rules || {};
  (pr.seasons || []).forEach((s, i) => {
    if (!MMDD.test(s.start || '') || !MMDD.test(s.end || '')) err(`pricing_rules.seasons[${i}] "${s.name}": start/end must be MM-DD.`);
    for (const f of ['room_multiplier', 'space_multiplier']) if (s[f] != null && (!isNum(s[f]) || s[f] <= 0)) err(`Season "${s.name}": ${f} must be a positive number (1 = no change).`);
  });
  const pctOk = (v) => isNum(v) && v >= 0 && v <= 100;
  (pr.group_room_discounts || []).forEach((t, i) => { if (!isNum(t.min_rooms_per_night) || !pctOk(t.pct)) err(`pricing_rules.group_room_discounts[${i}] needs min_rooms_per_night and pct (0–100).`); });
  (pr.length_of_stay_discounts || []).forEach((t, i) => { if (!isNum(t.min_nights) || !pctOk(t.pct)) err(`pricing_rules.length_of_stay_discounts[${i}] needs min_nights and pct (0–100).`); });
  if (pr.discount_stacking && !['best_only', 'compound'].includes(pr.discount_stacking)) err('pricing_rules.discount_stacking must be best_only or compound.');
  if (pr.service_charge_pct != null && !pctOk(pr.service_charge_pct)) err('pricing_rules.service_charge_pct must be 0–100.');
  for (const [k, v] of Object.entries(pr.taxes || {})) if (k.endsWith('_pct') && !pctOk(v)) err(`pricing_rules.taxes.${k} must be 0–100.`);
  if (pr.fnb_minimum?.basis && !['per_day', 'per_event'].includes(pr.fnb_minimum.basis)) err('pricing_rules.fnb_minimum.basis must be per_day or per_event.');

  const cons = c.constraints || {};
  (cons.blackout_dates || []).forEach((b, i) => {
    if (!DATE.test(b.start || '') || !DATE.test(b.end || '')) err(`constraints.blackout_dates[${i}]: start/end must be YYYY-MM-DD.`);
    else if (b.start > b.end) err(`constraints.blackout_dates[${i}]: start is after end.`);
  });
  if (isNum(cons.min_nights) && isNum(cons.max_nights) && cons.min_nights > cons.max_nights) err('constraints.min_nights is greater than max_nights.');

  const neg = c.negotiation || {};
  if (neg.max_discretionary_discount_pct != null && !pctOk(neg.max_discretionary_discount_pct)) err('negotiation.max_discretionary_discount_pct must be 0–100.');
  if (neg.discretionary_applies_to && !['rooms', 'rooms_and_spaces'].includes(neg.discretionary_applies_to)) err('negotiation.discretionary_applies_to must be rooms or rooms_and_spaces.');
  const addOnIds = new Set(addOns.map((a) => a.id));
  (neg.concessions || []).forEach((x, i) => {
    if (!ITEM_ID.test(x.id || '')) err(`negotiation.concessions[${i}]: id is required.`);
    if (!x.name) err(`negotiation.concessions[${i}]: name is required.`);
    if (x.waives_add_on_id && !addOnIds.has(x.waives_add_on_id)) err(`Concession "${x.name}": waives_add_on_id "${x.waives_add_on_id}" is not an add-on id.`);
  });
  (c.upsells || []).forEach((u, i) => { if (u.item_id && !allIds.has(u.item_id)) warnings.push(`upsells[${i}] references unknown item "${u.item_id}".`); });
  if (!c.agent?.persona_name) warnings.push('agent.persona_name is empty — the agent will introduce itself generically.');

  return { errors, warnings };
}
