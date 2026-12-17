import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildQuote, seasonFor, parseDate } from '../src/pricing.js';
import { validateConfig } from '../src/validate.js';

const load = (f) => JSON.parse(fs.readFileSync(new URL(`../seeds/${f}.json`, import.meta.url)));
const TODAY = new Date('2026-12-18T00:00:00Z');

// A stripped config that mirrors the assignment's example exactly.
const exampleConfig = {
  id: 'example', hotel: { name: 'Example', currency: 'USD' },
  rooms: [{ id: 'standard', name: 'Standard guest rooms', base_rate: 189, inventory: 100, max_occupancy: 2 }],
  meeting_spaces: [
    { id: 'ballroom', name: 'Grand Ballroom', full_day_rate: 2400, half_day_rate: 1500, capacity: { banquet: 300, theater: 400 } },
    { id: 'breakout_a', name: 'Breakout room A', full_day_rate: 650, half_day_rate: 400, capacity: { classroom: 40 } },
    { id: 'breakout_b', name: 'Breakout room B', full_day_rate: 650, half_day_rate: 400, capacity: { classroom: 40 } },
  ],
  food_beverage: [{ id: 'plated_dinner', name: 'Closing dinner (plated)', unit: 'per_person', price: 75 }],
  add_ons: [{ id: 'av', name: 'AV package', unit: 'per_day', price: 400 }],
  pricing_rules: { group_room_discounts: [{ min_rooms_per_night: 30, pct: 10 }] },
};

test('reproduces the assignment example: $37,980 subtotal, −$2,268, $35,712 total', () => {
  const r = buildQuote(exampleConfig, {
    arrival_date: '2027-03-09', attendees: 40,
    rooms: [{ room_id: 'standard', quantity: 40, nights: 3 }],
    meeting_spaces: [
      { space_id: 'ballroom', days: 3, setup: 'theater', purpose: 'plenary + closing dinner' },
      { space_id: 'breakout_a', days: 3, setup: 'classroom' },
      { space_id: 'breakout_b', days: 3, setup: 'classroom' },
    ],
    add_ons: [{ item_id: 'av', quantity: 1, days: 3 }],
    food_beverage: [{ item_id: 'plated_dinner', quantity: 40, occurrences: 1 }],
  }, { today: TODAY });
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.quote.subtotal, 37980);
  assert.deepEqual(r.quote.adjustments.map((a) => a.amount), [-2268]);
  assert.equal(r.quote.total, 35712);
});

test('sample configs pass validation', () => {
  for (const f of ['lakeshore-grand', 'alpenrose-lodge', '_template']) {
    const { errors } = validateConfig(load(f));
    assert.deepEqual(errors, [], f);
  }
});

test('Lakeshore: weekday March conference applies volume tier, comps, F&B rules, service charge and taxes', () => {
  const c = load('lakeshore-grand');
  const r = buildQuote(c, {
    arrival_date: '2027-03-09', attendees: 40, // Tue → nights Tue, Wed, Thu (no weekend)
    rooms: [{ room_id: 'standard_king', quantity: 40, nights: 3 }],
    meeting_spaces: [{ space_id: 'grand_ballroom', days: 3, setup: 'theater' }],
    food_beverage: [{ item_id: 'plated_dinner', quantity: 40, occurrences: 1 }],
    add_ons: [{ item_id: 'av_package', quantity: 1, days: 3 }],
  }, { today: TODAY });
  assert.equal(r.ok, true, r.errors.join('; '));
  const q = r.quote;
  assert.equal(q.lines[0].unit_price, 189);
  assert.equal(q.subtotal, 22680 + 7200 + 3000 + 1200);
  // 120 room nights / 50 = 2 comp nights at $189 = 378; then 10% on 22302
  const amounts = Object.fromEntries(q.adjustments.map((a) => [a.label.split(' (')[0], a.amount]));
  assert.equal(amounts['Complimentary room nights'], -378);
  assert.equal(amounts['Group volume discount'], -2230.2);
  // F&B minimum 1500/day × 3 days = 4500; ordered 3000 → shortfall 1500
  assert.equal(amounts['F&B minimum shortfall'], 1500);
  // service charge 22% on dinner 3000 + shortfall 1500 + AV 1200 = 5700 → 1254
  assert.equal(q.service_charge.amount, 1254);
  assert.ok(r.hints.length > 0);
});

test('Lakeshore: weekend nights are 10% cheaper and split into separate lines', () => {
  const c = load('lakeshore-grand');
  const r = buildQuote(c, { arrival_date: '2027-03-11', attendees: 20, rooms: [{ room_id: 'standard_king', quantity: 20, nights: 3 }] }, { today: TODAY });
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.deepEqual(r.quote.lines.map((l) => [l.unit_price, l.duration]), [[189, 1], [170.1, 2]]); // Thu, then Fri+Sat
});

test('Lakeshore: constraints — min block, blackout, rooftop seasonality, capacity, package double-charging', () => {
  const c = load('lakeshore-grand');
  const r1 = buildQuote(c, { arrival_date: '2027-03-09', attendees: 5, rooms: [{ room_id: 'standard_king', quantity: 5, nights: 2 }] }, { today: TODAY });
  assert.match(r1.errors.join(), /at least 10 rooms/);
  const r2 = buildQuote(c, { arrival_date: '2027-08-10', attendees: 40, rooms: [{ room_id: 'standard_king', quantity: 40, nights: 1 }] }, { today: TODAY });
  assert.match(r2.errors.join(), /blackout/);
  const r3 = buildQuote(c, { arrival_date: '2027-03-09', attendees: 40, meeting_spaces: [{ space_id: 'rooftop_terrace', days: 1, setup: 'reception' }] }, { today: TODAY });
  assert.match(r3.errors.join(), /only available in months/);
  const r4 = buildQuote(c, { arrival_date: '2027-03-09', attendees: 80, meeting_spaces: [{ space_id: 'breakout_a', days: 1, setup: 'classroom' }] }, { today: TODAY });
  assert.match(r4.errors.join(), /holds 40/);
  const r5 = buildQuote(c, { arrival_date: '2027-03-09', attendees: 30, packages: [{ package_id: 'day_meeting_package', guests: 30, days: 1 }], food_beverage: [{ item_id: 'working_lunch', quantity: 30 }] }, { today: TODAY });
  assert.match(r5.errors.join(), /already included/);
});

test('Lakeshore: negotiation authority is enforced', () => {
  const c = load('lakeshore-grand');
  const base = { arrival_date: '2027-03-09', attendees: 60, rooms: [{ room_id: 'standard_king', quantity: 60, nights: 3 }], meeting_spaces: [{ space_id: 'grand_ballroom', days: 3, setup: 'theater' }] };
  assert.match(buildQuote(c, { ...base, discretionary_discount_pct: 8 }, { today: TODAY }).errors.join(), /authority limit of 5%/);
  const ok = buildQuote(c, { ...base, discretionary_discount_pct: 5, concessions: ['suite_upgrade'] }, { today: TODAY });
  assert.equal(ok.ok, true, ok.errors.join('; '));
  assert.ok(ok.quote.adjustments.some((a) => a.label.startsWith('Negotiated discount (5% on meeting space)')));
  assert.deepEqual(ok.quote.included_concessions, ['One complimentary suite upgrade for the event organizer']);
});

test('Alpenrose: winter peak + weekend uplift, compounding discounts, tourist tax, 2-night minimum', () => {
  const c = load('alpenrose-lodge');
  assert.equal(seasonFor(c, parseDate('2027-01-20')).name, 'Festive & ski peak');
  const short = buildQuote(c, { arrival_date: '2027-03-02', attendees: 20, rooms: [{ room_id: 'classic_double', quantity: 20, nights: 1 }] }, { today: TODAY });
  assert.match(short.errors.join(), /Minimum stay is 2 nights/);

  const r = buildQuote(c, {
    arrival_date: '2027-03-01', attendees: 26, // Mon; Mar 1-3 are peak
    rooms: [{ room_id: 'classic_double', quantity: 26, nights: 3 }],
    packages: [{ package_id: 'full_board', guests: 26, days: 3 }],
  }, { today: TODAY });
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.quote.lines[0].unit_price, 222.75); // 165 × 1.35
  const labels = r.quote.adjustments.map((a) => a.label);
  assert.ok(labels.some((l) => l.startsWith('Group volume discount (10%')));
  assert.ok(labels.some((l) => l.startsWith('Length-of-stay discount (7%')));
  assert.ok(r.quote.taxes.some((t) => t.label.startsWith('Engelberg tourist tax (4.5 × 78')));
  assert.equal(r.quote.service_charge, null);
});

test('rejects unknown ids and past dates with actionable messages', () => {
  const c = load('alpenrose-lodge');
  const r = buildQuote(c, { arrival_date: '2026-01-01', attendees: 10, rooms: [{ room_id: 'penthouse', quantity: 10, nights: 2 }] }, { today: TODAY });
  assert.match(r.errors.join(), /in the past/);
  assert.match(r.errors.join(), /Unknown room_id "penthouse". Valid: classic_double/);
});
