// Deterministic pricing engine. The LLM decides WHAT goes into a proposal;
// this module decides WHAT IT COSTS, using only the hotel config.
// Every number shown to the client comes from here.

const DAY_MS = 86400000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

export function parseDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  return isNaN(d) ? null : d;
}
export const fmtDate = (d) => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.getTime() + n * DAY_MS);
const mmdd = (d) => fmtDate(d).slice(5);
const shortDate = (d) =>
  d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** Returns the first season whose MM-DD window contains date (supports windows that wrap the year end). */
export function seasonFor(config, date) {
  const md = mmdd(date);
  for (const s of config.pricing_rules?.seasons || []) {
    if (!s.start || !s.end) continue;
    const inSeason = s.start <= s.end ? md >= s.start && md <= s.end : md >= s.start || md <= s.end;
    if (inSeason) return s;
  }
  return null;
}

function blackoutFor(config, date) {
  const ds = fmtDate(date);
  return (config.constraints?.blackout_dates || []).find((b) => ds >= b.start && ds <= b.end) || null;
}

function monthAllowed(item, date) {
  const months = item.available_months;
  if (!Array.isArray(months) || months.length === 0) return true;
  return months.includes(date.getUTCMonth() + 1);
}

/** Groups consecutive dates with identical rate into segments: [{from, to, count, rate, note}] */
function segment(dated) {
  const segs = [];
  for (const d of dated) {
    const last = segs[segs.length - 1];
    if (last && last.rate === d.rate && last.note === d.note) {
      last.to = d.date;
      last.count++;
    } else segs.push({ from: d.date, to: d.date, count: 1, rate: d.rate, note: d.note });
  }
  return segs;
}

const pct = (n) => `${round2(n)}%`;

/**
 * Build a quote.
 * @param {object} config hotel config
 * @param {object} req    what the agent wants priced (see tool schema in agent.js)
 * @param {object} opts   { today: Date }
 * @returns {{ok:boolean, errors:string[], warnings:string[], quote:object|null}}
 */
export function buildQuote(config, req, opts = {}) {
  const today = opts.today ? new Date(fmtDate(opts.today) + 'T00:00:00Z') : new Date(fmtDate(new Date()) + 'T00:00:00Z');
  const errors = [];
  const warnings = [];
  const pr = config.pricing_rules || {};
  const cons = config.constraints || {};
  const neg = config.negotiation || {};
  const currency = config.hotel?.currency || 'USD';

  const arrival = parseDate(req.arrival_date);
  if (!arrival) {
    return { ok: false, errors: ['arrival_date is required in YYYY-MM-DD format.'], warnings, quote: null };
  }
  const attendees = Number(req.attendees) || 0;
  if (attendees <= 0) errors.push('attendees must be a positive number.');

  const leadDays = Math.round((arrival - today) / DAY_MS);
  if (leadDays < 0) errors.push(`arrival_date ${req.arrival_date} is in the past (today is ${fmtDate(today)}).`);
  else if (cons.min_lead_time_days && leadDays < cons.min_lead_time_days)
    errors.push(`Arrival is ${leadDays} days away; this hotel requires at least ${cons.min_lead_time_days} days' notice for group bookings.`);

  const lines = [];
  const byId = (list, id) => (config[list] || []).find((x) => x.id === id);
  const idsOf = (list) => (config[list] || []).map((x) => x.id).join(', ');
  const usedDates = new Set(); // every calendar date the event touches
  const checkBlackout = (date, what) => {
    const b = blackoutFor(config, date);
    if (b) errors.push(`${what} on ${fmtDate(date)} falls in a blackout period (${b.start} to ${b.end}${b.reason ? ': ' + b.reason : ''}).`);
  };

  // ---------------------------------------------------------------- rooms
  const weekendNights = pr.weekend_nights || ['Fri', 'Sat'];
  const weekendMult = Number(pr.weekend_room_multiplier) || 1;
  const roomsPerDate = {}; // date -> total rooms
  const roomsPerTypeDate = {}; // type|date -> rooms
  let roomNights = 0;
  let guestNights = 0;
  let maxNights = 0;
  let lowestNightly = Infinity;
  let sleepCapacity = 0;

  for (const r of req.rooms || []) {
    const room = byId('rooms', r.room_id);
    if (!room) { errors.push(`Unknown room_id "${r.room_id}". Valid: ${idsOf('rooms')}.`); continue; }
    const qty = Math.floor(Number(r.quantity) || 0);
    const nights = Math.floor(Number(r.nights) || 0);
    if (qty <= 0 || nights <= 0) { errors.push(`${room.name}: quantity and nights must be positive.`); continue; }
    const checkIn = r.check_in ? parseDate(r.check_in) : arrival;
    if (!checkIn) { errors.push(`${room.name}: check_in must be YYYY-MM-DD.`); continue; }
    const gpr = Math.max(1, Math.floor(Number(r.guests_per_room) || 1));
    if (room.max_occupancy && gpr > room.max_occupancy)
      errors.push(`${room.name} sleeps at most ${room.max_occupancy}; requested ${gpr} guests per room.`);
    if (cons.min_nights && nights < cons.min_nights)
      errors.push(`Minimum stay is ${cons.min_nights} nights; ${room.name} requested for ${nights}.`);
    if (cons.max_nights && nights > cons.max_nights)
      errors.push(`Maximum group stay is ${cons.max_nights} nights; ${room.name} requested for ${nights}.`);

    const dated = [];
    for (let i = 0; i < nights; i++) {
      const date = addDays(checkIn, i);
      checkBlackout(date, `${room.name} night`);
      if (!monthAllowed(room, date)) errors.push(`${room.name} is not available in ${date.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' })}.`);
      const season = seasonFor(config, date);
      const weekend = weekendNights.includes(WEEKDAYS[date.getUTCDay()]);
      let rate = Number(room.base_rate) * (season ? Number(season.room_multiplier ?? 1) : 1) * (weekend ? weekendMult : 1);
      rate = round2(rate);
      const notes = [];
      if (season && Number(season.room_multiplier ?? 1) !== 1) notes.push(season.name);
      if (weekend && weekendMult !== 1) notes.push('weekend rate');
      dated.push({ date, rate, note: notes.join(', ') });
      const k = fmtDate(date);
      usedDates.add(k);
      roomsPerDate[k] = (roomsPerDate[k] || 0) + qty;
      roomsPerTypeDate[room.id + '|' + k] = (roomsPerTypeDate[room.id + '|' + k] || 0) + qty;
      lowestNightly = Math.min(lowestNightly, rate);
    }
    roomNights += qty * nights;
    guestNights += qty * nights * gpr;
    maxNights = Math.max(maxNights, nights);
    sleepCapacity += qty * (room.max_occupancy || 1);

    for (const s of segment(dated)) {
      const range = s.count === nights ? '' : ` (${shortDate(s.from)}${s.count > 1 ? '–' + shortDate(s.to) : ''})`;
      lines.push({
        category: 'rooms', item_id: room.id,
        description: `${room.name}${range}${s.note ? ' — ' + s.note : ''}`,
        quantity: qty, unit_price: s.rate, unit: 'night',
        duration: s.count, duration_unit: s.count === 1 ? 'night' : 'nights',
        subtotal: round2(qty * s.rate * s.count),
      });
    }
  }
  // inventory per room type per night
  for (const [key, n] of Object.entries(roomsPerTypeDate)) {
    const [id, date] = key.split('|');
    const room = byId('rooms', id);
    if (room?.inventory != null && n > room.inventory)
      errors.push(`Only ${room.inventory} ${room.name} rooms are available for groups; ${n} requested on ${date}.`);
  }
  const peakRooms = Math.max(0, ...Object.values(roomsPerDate));
  if (peakRooms > 0) {
    if (cons.min_rooms_per_night && peakRooms < cons.min_rooms_per_night)
      errors.push(`Group blocks require at least ${cons.min_rooms_per_night} rooms on peak night; ${peakRooms} requested.`);
    if (cons.max_rooms_per_night && peakRooms > cons.max_rooms_per_night)
      errors.push(`The maximum group block is ${cons.max_rooms_per_night} rooms per night; ${peakRooms} requested.`);
  }
  if (peakRooms > 0 && sleepCapacity < attendees)
    warnings.push(`Room block sleeps at most ${sleepCapacity} but there are ${attendees} attendees — confirm some attendees are local or sharing.`);

  // ---------------------------------------------------------------- meeting spaces
  const spaceDays = new Set(); // space|date to prevent double-booking
  const spaceTotals = {}; // space_id -> gross
  let eventDays = 0;
  for (const m of req.meeting_spaces || []) {
    const space = byId('meeting_spaces', m.space_id);
    if (!space) { errors.push(`Unknown space_id "${m.space_id}". Valid: ${idsOf('meeting_spaces')}.`); continue; }
    const days = Math.floor(Number(m.days) || 0);
    if (days <= 0) { errors.push(`${space.name}: days must be positive.`); continue; }
    const half = m.day_type === 'half_day';
    const base = Number(half ? space.half_day_rate : space.full_day_rate);
    if (!base && base !== 0) { errors.push(`${space.name} has no ${half ? 'half-day' : 'full-day'} rate configured.`); continue; }
    const setup = m.setup || Object.keys(space.capacity || {})[0];
    const cap = space.capacity?.[setup];
    const guests = Number(m.guests) || attendees;
    if (!cap) errors.push(`${space.name} does not support a "${setup}" setup. Supported: ${Object.keys(space.capacity || {}).join(', ')}.`);
    else if (guests > cap) errors.push(`${space.name} holds ${cap} in ${setup} setup; ${guests} guests requested.`);
    const start = m.start_date ? parseDate(m.start_date) : arrival;
    if (!start) { errors.push(`${space.name}: start_date must be YYYY-MM-DD.`); continue; }

    const dated = [];
    for (let i = 0; i < days; i++) {
      const date = addDays(start, i);
      const k = space.id + '|' + fmtDate(date);
      if (spaceDays.has(k)) errors.push(`${space.name} is listed twice on ${fmtDate(date)} — combine uses of the same space on the same day into one line (one rental covers the day).`);
      spaceDays.add(k);
      usedDates.add(fmtDate(date));
      checkBlackout(date, space.name);
      if (!monthAllowed(space, date))
        errors.push(`${space.name} is only available in months ${space.available_months.join(', ')}${space.availability_note ? ' (' + space.availability_note + ')' : ''}.`);
      const season = seasonFor(config, date);
      const mult = season ? Number(season.space_multiplier ?? 1) : 1;
      dated.push({ date, rate: round2(base * mult), note: mult !== 1 ? season.name : '' });
    }
    eventDays = Math.max(eventDays, days);
    for (const s of segment(dated)) {
      const sub = round2(s.rate * s.count);
      spaceTotals[space.id] = (spaceTotals[space.id] || 0) + sub;
      lines.push({
        category: 'meeting_space', item_id: space.id,
        description: `${space.name}${m.purpose ? ' (' + m.purpose + ')' : ''}${half ? ' — half day' : ''}${s.note ? ' — ' + s.note : ''}`,
        quantity: 1, unit_price: s.rate, unit: half ? 'half day' : 'day',
        duration: s.count, duration_unit: s.count === 1 ? 'day' : 'days',
        subtotal: sub, detail: `${shortDate(s.from)}${s.count > 1 ? '–' + shortDate(s.to) : ''} · ${setup} setup for ${guests}`,
      });
    }
  }

  // ---------------------------------------------------------------- packages
  const packageIncluded = new Map(); // item id -> package name
  for (const p of req.packages || []) {
    const pkg = byId('packages', p.package_id);
    if (!pkg) { errors.push(`Unknown package_id "${p.package_id}". Valid: ${idsOf('packages')}.`); continue; }
    let guests = Math.floor(Number(p.guests) || attendees);
    const days = Math.floor(Number(p.days) || 0);
    if (days <= 0 || guests <= 0) { errors.push(`${pkg.name}: guests and days must be positive.`); continue; }
    if (pkg.max_guests && guests > pkg.max_guests) errors.push(`${pkg.name} is available for up to ${pkg.max_guests} guests.`);
    let note = '';
    if (pkg.min_guests && guests < pkg.min_guests) {
      warnings.push(`${pkg.name} has a ${pkg.min_guests}-guest minimum; charged for ${pkg.min_guests}.`);
      note = ` (minimum ${pkg.min_guests} charged)`;
      guests = pkg.min_guests;
    }
    for (const inc of pkg.includes_items || []) packageIncluded.set(inc, pkg.name);
    const price = Number(pkg.price);
    lines.push({
      category: 'package', item_id: pkg.id,
      description: `${pkg.name}${note}`,
      quantity: guests, unit_price: price, unit: 'person / day',
      duration: days, duration_unit: days === 1 ? 'day' : 'days',
      subtotal: round2(price * guests * days),
      detail: (pkg.includes || []).join(', '),
      tax_category: pkg.tax_category || 'fnb',
      service_charge: pkg.service_charge_applies !== false,
      counts_toward_fnb_minimum: pkg.counts_toward_fnb_minimum !== false,
    });
    eventDays = Math.max(eventDays, days);
  }

  // ---------------------------------------------------------------- food & beverage
  for (const f of req.food_beverage || []) {
    const item = byId('food_beverage', f.item_id);
    if (!item) { errors.push(`Unknown food_beverage item_id "${f.item_id}". Valid: ${idsOf('food_beverage')}.`); continue; }
    if (packageIncluded.has(item.id)) errors.push(`${item.name} is already included in ${packageIncluded.get(item.id)} — remove one to avoid double-charging.`);
    let qty = Math.floor(Number(f.quantity) || 0);
    const occ = Math.floor(Number(f.occurrences) || 1);
    if (qty <= 0) { errors.push(`${item.name}: quantity must be positive.`); continue; }
    let note = '';
    if (item.min_guests && item.unit === 'per_person' && qty < item.min_guests) {
      warnings.push(`${item.name} has a ${item.min_guests}-guest minimum; charged for ${item.min_guests}.`);
      note = ` (minimum ${item.min_guests} charged)`;
      qty = item.min_guests;
    }
    const price = Number(item.price);
    lines.push({
      category: 'fnb', item_id: item.id,
      description: `${item.name}${f.note ? ' — ' + f.note : ''}${note}`,
      quantity: qty, unit_price: price, unit: item.unit === 'per_person' ? 'person' : 'item',
      duration: occ, duration_unit: occ === 1 ? 'time' : 'times',
      subtotal: round2(price * qty * occ),
    });
  }

  // ---------------------------------------------------------------- add-ons
  for (const a of req.add_ons || []) {
    const item = byId('add_ons', a.item_id);
    if (!item) { errors.push(`Unknown add_on item_id "${a.item_id}". Valid: ${idsOf('add_ons')}.`); continue; }
    if (packageIncluded.has(item.id)) errors.push(`${item.name} is already included in ${packageIncluded.get(item.id)} — remove one to avoid double-charging.`);
    const qty = Math.floor(Number(a.quantity) || 0);
    if (qty <= 0) { errors.push(`${item.name}: quantity must be positive.`); continue; }
    if (item.max_quantity && qty > item.max_quantity) errors.push(`Only ${item.max_quantity} × ${item.name} available.`);
    const perDay = item.unit === 'per_day' || item.unit === 'per_person_per_day';
    const days = perDay ? Math.floor(Number(a.days) || 1) : 1;
    if (!monthAllowed(item, arrival))
      errors.push(`${item.name} is only available in months ${item.available_months.join(', ')}${item.availability_note ? ' (' + item.availability_note + ')' : ''}.`);
    const unitLabel = { per_day: 'day', per_event: 'event', per_person: 'person', per_person_per_day: 'person / day' }[item.unit] || 'item';
    const price = Number(item.price);
    lines.push({
      category: 'add_on', item_id: item.id,
      description: `${item.name}${a.note ? ' — ' + a.note : ''}`,
      quantity: qty, unit_price: price, unit: unitLabel,
      duration: days, duration_unit: perDay ? (days === 1 ? 'day' : 'days') : '',
      subtotal: round2(price * qty * days),
      service_charge: !!item.service_charge_applies,
    });
  }

  if (lines.length === 0) errors.push('The quote has no line items.');

  // ---------------------------------------------------------------- adjustments
  const sum = (arr) => round2(arr.reduce((s, l) => s + l.subtotal, 0));
  const roomsGross = sum(lines.filter((l) => l.category === 'rooms'));
  const spacesGross = sum(lines.filter((l) => l.category === 'meeting_space'));
  const fnbItemsGross = sum(lines.filter((l) => l.category === 'fnb'));
  const pkgLines = lines.filter((l) => l.category === 'package');
  const addOnGross = sum(lines.filter((l) => l.category === 'add_on'));
  const subtotal = sum(lines);
  const adjustments = []; // {label, amount (signed), category}

  // 1) complimentary room nights
  let roomsNet = roomsGross;
  const comp = pr.comp_rooms;
  if (comp?.one_per_room_nights > 0 && roomNights > 0) {
    let n = Math.floor(roomNights / comp.one_per_room_nights);
    if (comp.max_comp_nights != null) n = Math.min(n, comp.max_comp_nights);
    if (n > 0) {
      const amt = round2(n * lowestNightly);
      adjustments.push({ label: `Complimentary room nights (1 per ${comp.one_per_room_nights} paid; ${n} × ${lowestNightly})`, amount: -amt, category: 'rooms' });
      roomsNet = round2(roomsNet - amt);
    }
  }

  // 2) percentage room discounts
  const candidates = [];
  const tier = [...(pr.group_room_discounts || [])]
    .filter((t) => peakRooms >= t.min_rooms_per_night && t.pct > 0)
    .sort((a, b) => b.min_rooms_per_night - a.min_rooms_per_night)[0];
  if (tier) candidates.push({ label: `Group volume discount (${pct(tier.pct)} on rooms, ${tier.min_rooms_per_night}+ rooms/night)`, pct: tier.pct });
  const los = [...(pr.length_of_stay_discounts || [])]
    .filter((t) => maxNights >= t.min_nights && t.pct > 0)
    .sort((a, b) => b.min_nights - a.min_nights)[0];
  if (los) candidates.push({ label: `Length-of-stay discount (${pct(los.pct)} on rooms, ${los.min_nights}+ nights)`, pct: los.pct });
  const eb = pr.early_booking;
  if (eb?.pct > 0 && eb.days_in_advance && leadDays >= eb.days_in_advance)
    candidates.push({ label: `Early booking discount (${pct(eb.pct)} on rooms, booked ${eb.days_in_advance}+ days ahead)`, pct: eb.pct });

  let applied = candidates;
  if (pr.discount_stacking !== 'compound' && candidates.length > 1) {
    const best = candidates.reduce((a, b) => (b.pct > a.pct ? b : a));
    applied = [best];
    for (const c of candidates) if (c !== best) warnings.push(`Also eligible for "${c.label}", but discounts don't stack at this hotel — the best one was applied.`);
  }
  if (roomsNet > 0) {
    for (const c of applied) {
      const amt = round2(roomsNet * c.pct / 100);
      adjustments.push({ label: c.label, amount: -amt, category: 'rooms' });
      roomsNet = round2(roomsNet - amt);
    }
  }

  // 3) meeting space rental waived by F&B spend
  const fnbForMinimum = round2(fnbItemsGross + sum(pkgLines.filter((l) => l.counts_toward_fnb_minimum && l.tax_category === 'fnb')));
  let spacesNet = spacesGross;
  for (const [id, gross] of Object.entries(spaceTotals)) {
    const space = byId('meeting_spaces', id);
    if (space.rental_waived_if_fnb_over && fnbForMinimum >= space.rental_waived_if_fnb_over) {
      adjustments.push({ label: `${space.name} rental waived (F&B spend ≥ ${space.rental_waived_if_fnb_over})`, amount: -gross, category: 'meeting_space' });
      spacesNet = round2(spacesNet - gross);
    }
  }

  // 4) F&B minimum
  let fnbShortfall = 0;
  const fm = pr.fnb_minimum;
  if (fm?.amount > 0 && (fnbForMinimum > 0 || spacesGross > 0)) {
    const days = Math.max(1, eventDays || usedDates.size || 1);
    const required = round2(fm.basis === 'per_day' ? fm.amount * days : fm.amount);
    if (fnbForMinimum < required) {
      fnbShortfall = round2(required - fnbForMinimum);
      adjustments.push({ label: `F&B minimum shortfall (minimum ${required}${fm.basis === 'per_day' ? ` = ${fm.amount}/day × ${days}` : ''}; ordered ${fnbForMinimum})`, amount: fnbShortfall, category: 'fnb' });
      warnings.push(`F&B is ${fnbShortfall} below the ${required} minimum — the shortfall is charged. Adding meals/breaks up to that amount costs the client nothing extra.`);
    }
  }

  // 5) concessions
  let addOnNet = addOnGross;
  let waivedServiceChargeable = 0;
  const conc = [];
  for (const cid of req.concessions || []) {
    const c = (neg.concessions || []).find((x) => x.id === cid);
    if (!c) { errors.push(`Unknown concession "${cid}". Valid: ${(neg.concessions || []).map((x) => x.id).join(', ')}.`); continue; }
    if (c.min_room_nights && roomNights < c.min_room_nights) { errors.push(`Concession "${c.name}" requires at least ${c.min_room_nights} room nights (quote has ${roomNights}).`); continue; }
    if (c.min_subtotal && subtotal < c.min_subtotal) { errors.push(`Concession "${c.name}" requires a subtotal of at least ${c.min_subtotal}.`); continue; }
    if (c.waives_add_on_id) {
      const waived = sum(lines.filter((l) => l.category === 'add_on' && l.item_id === c.waives_add_on_id));
      if (waived > 0) {
        adjustments.push({ label: `Concession: ${c.name}`, amount: -waived, category: 'add_on' });
        if (byId('add_ons', c.waives_add_on_id)?.service_charge_applies) waivedServiceChargeable += waived;
        addOnNet = round2(addOnNet - waived);
        continue;
      }
    }
    conc.push(c.name);
  }
  if (neg.max_concessions != null && (req.concessions || []).length > neg.max_concessions)
    errors.push(`At most ${neg.max_concessions} concession(s) may be granted per proposal.`);

  // 6) discretionary (negotiated) discount
  const dd = Number(req.discretionary_discount_pct) || 0;
  if (dd > 0) {
    const max = Number(neg.max_discretionary_discount_pct) || 0;
    const scope = neg.discretionary_applies_to || 'rooms';
    if (dd > max) errors.push(`Discretionary discount ${dd}% exceeds this hotel's authority limit of ${max}%.`);
    else if (neg.discretionary_min_subtotal && subtotal < neg.discretionary_min_subtotal)
      errors.push(`A discretionary discount is only available on proposals with a subtotal of at least ${neg.discretionary_min_subtotal} (this one is ${subtotal}).`);
    else {
      const ra = round2(roomsNet * dd / 100);
      if (ra > 0) { adjustments.push({ label: `Negotiated discount (${pct(dd)} on rooms)`, amount: -ra, category: 'rooms' }); roomsNet = round2(roomsNet - ra); }
      if (scope === 'rooms_and_spaces') {
        const sa = round2(spacesNet * dd / 100);
        if (sa > 0) { adjustments.push({ label: `Negotiated discount (${pct(dd)} on meeting space)`, amount: -sa, category: 'meeting_space' }); spacesNet = round2(spacesNet - sa); }
      }
    }
  }

  // ---------------------------------------------------------------- service charge & taxes
  const taxes = pr.taxes || {};
  const pkgFnb = sum(pkgLines.filter((l) => l.tax_category === 'fnb'));
  const pkgOther = sum(pkgLines.filter((l) => l.tax_category !== 'fnb'));
  const fnbNet = round2(fnbItemsGross + pkgFnb + fnbShortfall);
  const otherNet = round2(spacesNet + addOnNet + pkgOther);

  const scBase = round2(
    fnbItemsGross + fnbShortfall +
    sum(pkgLines.filter((l) => l.service_charge)) +
    sum(lines.filter((l) => l.category === 'add_on' && l.service_charge)) - waivedServiceChargeable
  );
  const scPct = Number(pr.service_charge_pct) || 0;
  const serviceCharge = round2(scBase * scPct / 100);

  const taxLines = [];
  const addTax = (label, base, p) => { if (p > 0 && base > 0) taxLines.push({ label: `${label} (${pct(p)} on ${round2(base)})`, amount: round2(base * p / 100) }); };
  addTax('Room tax', roomsNet, Number(taxes.rooms_pct) || 0);
  addTax('F&B tax', fnbNet + (taxes.service_charge_taxable ? serviceCharge : 0), Number(taxes.fnb_pct) || 0);
  addTax('Tax on meeting space & services', otherNet, Number(taxes.other_pct) || 0);
  if (taxes.per_guest_night_fee > 0 && guestNights > 0)
    taxLines.push({ label: `${taxes.per_guest_night_label || 'Tourist tax'} (${taxes.per_guest_night_fee} × ${guestNights} guest nights)`, amount: round2(taxes.per_guest_night_fee * guestNights) });

  const adjTotal = round2(adjustments.reduce((s, a) => s + a.amount, 0));
  const netBeforeTax = round2(subtotal + adjTotal);
  const taxTotal = round2(taxLines.reduce((s, t) => s + t.amount, 0));
  const total = round2(netBeforeTax + serviceCharge + taxTotal);
  const depositPct = Number(config.policies?.deposit_pct) || 0;

  if (errors.length) return { ok: false, errors, warnings, quote: null };

  // hints the agent can use to upsell / negotiate
  const hints = [];
  const nextTier = [...(pr.group_room_discounts || [])]
    .filter((t) => t.min_rooms_per_night > peakRooms && t.pct > (tier?.pct || 0))
    .sort((a, b) => a.min_rooms_per_night - b.min_rooms_per_night)[0];
  if (nextTier && peakRooms > 0) hints.push(`Adding ${nextTier.min_rooms_per_night - peakRooms} more room(s) per night would unlock the ${nextTier.pct}% group discount.`);
  const nextLos = [...(pr.length_of_stay_discounts || [])].filter((t) => t.min_nights > maxNights).sort((a, b) => a.min_nights - b.min_nights)[0];
  if (nextLos && maxNights > 0) hints.push(`Staying ${nextLos.min_nights} nights would qualify for the ${nextLos.pct}% length-of-stay discount.`);
  if (comp?.one_per_room_nights && roomNights > 0) {
    const toNext = comp.one_per_room_nights - (roomNights % comp.one_per_room_nights);
    if (comp.max_comp_nights == null || Math.floor(roomNights / comp.one_per_room_nights) < comp.max_comp_nights)
      hints.push(`${toNext} more room night(s) earns another complimentary room night.`);
  }
  for (const [id] of Object.entries(spaceTotals)) {
    const space = byId('meeting_spaces', id);
    if (space.rental_waived_if_fnb_over && fnbForMinimum < space.rental_waived_if_fnb_over)
      hints.push(`${space.name} rental is waived if F&B spend reaches ${space.rental_waived_if_fnb_over} (currently ${fnbForMinimum}).`);
  }

  return {
    ok: true,
    errors: [],
    warnings,
    hints,
    quote: {
      hotel: config.hotel?.name,
      config_id: config.id,
      currency,
      event_name: req.event_name || 'Group proposal',
      arrival_date: req.arrival_date,
      attendees,
      lines: lines.map(({ tax_category, service_charge, counts_toward_fnb_minimum, ...l }) => l),
      subtotal,
      adjustments,
      net_before_tax: netBeforeTax,
      service_charge: scPct > 0 ? { label: `Service charge (${pct(scPct)} on ${scBase})`, amount: serviceCharge } : null,
      taxes: taxLines,
      total,
      deposit: depositPct > 0 ? { pct: depositPct, amount: round2(total * depositPct / 100) } : null,
      included_concessions: conc,
      stats: { peak_rooms_per_night: peakRooms, room_nights: roomNights, guest_nights: guestNights, booking_lead_days: leadDays },
      policies: config.policies || {},
      notes: req.notes || '',
    },
  };
}
