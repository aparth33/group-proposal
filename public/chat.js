const $ = (s) => document.querySelector(s);
const els = { select: $('#agentSelect'), msgs: $('#messages'), input: $('#input'), send: $('#sendBtn'), info: $('#agentInfo'), chips: $('#chips'), trace: $('#showTrace') };
let conv = null; // {id, persona, hotel, currency}
let configs = [];
let busy = false;

const OPENERS = [
  "We're hosting a 3-day sales conference in March. We'll need rooms for about 40 attendees, plus space for sessions and a closing dinner.",
  'Leadership offsite for 18 people, 3 nights in late January, with a meeting room and some team activities.',
  'Can you quote a one-day workshop for 25 people next month? No hotel rooms needed.',
];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Tiny, safe markdown: escape first, then bold/italic/code, bullets, numbered lists, paragraphs.
function md(text) {
  const blocks = esc(text).split(/\n{2,}/);
  return blocks.map((b) => {
    const inline = (s) => s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\W)\*(?!\s)(.+?)\*(?=\W|$)/g, '$1<i>$2</i>').replace(/`([^`]+)`/g, '<code>$1</code>');
    const lines = b.split('\n');
    if (lines.every((l) => /^\s*[-*•] /.test(l))) return '<ul>' + lines.map((l) => `<li>${inline(l.replace(/^\s*[-*•] /, ''))}</li>`).join('') + '</ul>';
    if (lines.every((l) => /^\s*\d+[.)] /.test(l))) return '<ol>' + lines.map((l) => `<li>${inline(l.replace(/^\s*\d+[.)] /, ''))}</li>`).join('') + '</ol>';
    if (/^#{1,4} /.test(b)) return `<p><b>${inline(b.replace(/^#{1,4} /, ''))}</b></p>`;
    return `<p>${inline(lines.join('<br>'))}</p>`;
  }).join('');
}

function money(n, cur) {
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur || 'USD', minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }).format(n); }
  catch { return `${cur} ${n}`; }
}

function addMsg(role, html, who) {
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  div.innerHTML = `<div class="bubble">${who ? `<div class="who">${esc(who)}</div>` : ''}${html}</div>`;
  els.msgs.appendChild(div);
  els.msgs.scrollTop = els.msgs.scrollHeight;
  return div;
}

function renderQuote(q) {
  const m = (n) => money(n, q.currency);
  const rows = q.lines.map((l) => `
    <tr><td>${esc(l.description)}${l.detail ? `<div class="detail">${esc(l.detail)}</div>` : ''}</td>
    <td class="num">${l.quantity}</td>
    <td class="num">${m(l.unit_price)} / ${esc(l.unit)}</td>
    <td class="num">${l.duration_unit ? `${l.duration} ${esc(l.duration_unit)}` : '—'}</td>
    <td class="num">${m(l.subtotal)}</td></tr>`).join('');
  const adj = q.adjustments.map((a) => `<tr class="adj ${a.amount > 0 ? 'pos' : ''}"><td colspan="4">${esc(a.label)}</td><td class="num">${a.amount < 0 ? '−' : '+'}${m(Math.abs(a.amount))}</td></tr>`).join('');
  const sc = q.service_charge ? `<tr><td colspan="4">${esc(q.service_charge.label)}</td><td class="num">${m(q.service_charge.amount)}</td></tr>` : '';
  const tx = q.taxes.map((t) => `<tr><td colspan="4">${esc(t.label)}</td><td class="num">${m(t.amount)}</td></tr>`).join('');
  const p = q.policies || {};
  return `<div class="quote">
    <div class="qhead"><div><b>${esc(q.event_name)}</b><div class="small muted">${esc(q.hotel)} · Proposal ${esc(q.id)} · arrival ${esc(q.arrival_date)} · ${q.attendees} attendees</div></div>
      <div style="text-align:right"><div class="small muted">Total</div><b>${m(q.total)}</b></div></div>
    <table>
      <thead><tr><th>Line</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Duration</th><th class="num">Subtotal</th></tr></thead>
      <tbody>${rows}
        <tr class="sum"><td colspan="4">Subtotal</td><td class="num">${m(q.subtotal)}</td></tr>
        ${adj}
        ${q.adjustments.length ? `<tr class="sum"><td colspan="4">Net before service charge & taxes</td><td class="num">${m(q.net_before_tax)}</td></tr>` : ''}
        ${sc}${tx}
        <tr class="total"><td colspan="4">Total</td><td class="num">${m(q.total)}</td></tr>
        ${q.deposit ? `<tr><td colspan="4" class="muted">Deposit due (${q.deposit.pct}%)</td><td class="num muted">${m(q.deposit.amount)}</td></tr>` : ''}
      </tbody>
    </table>
    <div class="qfoot">
      ${q.included_concessions?.length ? `<div><b>Included at no charge:</b> ${q.included_concessions.map(esc).join('; ')}</div>` : ''}
      ${q.notes ? `<div><b>Assumptions:</b> ${esc(q.notes)}</div>` : ''}
      ${p.deposit_terms ? `<div><b>Deposit:</b> ${esc(p.deposit_terms)}</div>` : ''}
      ${p.cancellation ? `<div><b>Cancellation:</b> ${esc(p.cancellation)}</div>` : ''}
      ${p.attrition ? `<div><b>Attrition:</b> ${esc(p.attrition)}</div>` : ''}
      ${p.other ? `<div>${esc(p.other)}</div>` : ''}
    </div></div>`;
}

function renderTrace(trace) {
  if (!trace?.length) return '';
  return `<details class="trace" ${els.trace.checked ? '' : 'hidden'}><summary>${trace.length} pricing-engine call(s)</summary><pre>${esc(JSON.stringify(trace, null, 2))}</pre></details>`;
}

function renderChips() {
  els.chips.innerHTML = '';
  for (const o of OPENERS) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = o.length > 70 ? o.slice(0, 68) + '…' : o;
    b.title = o;
    b.onclick = () => { els.input.value = o; els.input.focus(); };
    els.chips.appendChild(b);
  }
}

async function loadConfigs() {
  configs = await (await fetch('/api/configs')).json();
  const want = new URLSearchParams(location.search).get('config') || localStorage.getItem('configId');
  els.select.innerHTML = configs.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} — ${esc(c.persona || 'agent')} (${esc(c.currency)})</option>`).join('');
  if (want && configs.some((c) => c.id === want)) els.select.value = want;
}

async function newConversation() {
  const id = els.select.value;
  if (!id) return;
  localStorage.setItem('configId', id);
  els.msgs.innerHTML = '';
  const res = await fetch('/api/conversations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config_id: id }) });
  const data = await res.json();
  if (!res.ok) { addMsg('agent', `<div class="error-box">${esc(data.error)}</div>`); return; }
  const c = configs.find((x) => x.id === id);
  conv = { id: data.conversation_id, persona: data.persona, hotel: data.hotel, currency: c?.currency };
  els.info.textContent = `Talking to ${data.persona || 'agent'} at ${data.hotel}. Config is pinned for this conversation.`;
  addMsg('agent', md(data.greeting || 'Hello! How can I help with your event?'), `${data.persona || 'Agent'} · ${data.hotel}`);
  renderChips();
  els.chips.style.display = '';
  els.input.focus();
}

async function send() {
  const text = els.input.value.trim();
  if (!text || busy || !conv) return;
  busy = true; els.send.disabled = true;
  els.input.value = '';
  els.chips.style.display = 'none';
  addMsg('user', md(text));
  const typing = addMsg('agent', `<span class="typing">${esc(conv.persona || 'Agent')} is working on it…</span>`);
  try {
    const res = await fetch(`/api/conversations/${conv.id}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: text }) });
    const data = await res.json();
    typing.remove();
    if (!res.ok) { addMsg('agent', `<div class="error-box">${esc(data.error)}</div>`); els.input.value = text; return; }
    const who = `${conv.persona || 'Agent'} · ${conv.hotel}`;
    for (const q of data.quotes || []) addMsg('agent quote-msg', renderQuote(q), `${who} · proposal`);
    addMsg('agent', md(data.reply || '') + renderTrace(data.trace), who);
  } catch (e) {
    typing.remove();
    addMsg('agent', `<div class="error-box">Network error: ${esc(e.message)}</div>`);
  } finally {
    busy = false; els.send.disabled = false; els.input.focus();
  }
}

els.send.onclick = send;
els.input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
els.select.onchange = newConversation;
$('#newBtn').onclick = newConversation;
els.trace.onchange = () => document.querySelectorAll('details.trace').forEach((d) => (d.hidden = !els.trace.checked));

loadConfigs().then(newConversation);
