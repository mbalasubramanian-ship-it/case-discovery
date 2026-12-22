'use strict';
const $ = id => document.getElementById(id);
// Every dynamic value is passed through esc() before it is placed in a template string.
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Single rendering sink: parse the (already-escaped) template with DOMParser — scripts never execute.
const put = (el, html) => { const d = new DOMParser().parseFromString(String(html), 'text/html'); el.replaceChildren(...d.body.childNodes); };
let last = null;

/* --------------------------------------------------------------- session */
function showWho(me) {
  const w = $('who'); w.replaceChildren();
  if (!me.loggedIn) return;
  const t = document.createElement('span');
  t.textContent = `👤 ${me.user.name || me.user.username} · ${new URL(me.instanceUrl).host}`;
  const f = document.createElement('form'); f.method = 'post'; f.action = '/auth/logout';
  const b = document.createElement('button'); b.type = 'submit'; b.className = 'ghost light'; b.textContent = 'Log out';
  f.append(b); w.append(t, f);
}

async function init() {
  let me;
  try { me = await (await fetch('/api/me')).json(); } catch (e) { $('status').textContent = 'Server not reachable.'; return; }
  showWho(me);
  if (!me.loggedIn) {
    $('loginPanel').hidden = false;
    $('loginHost').textContent = $('tokHost').textContent = new URL(me.loginUrl).host;
    $('cfgWarn').hidden = me.configured;
    return;
  }
  $('formPanel').hidden = false;
  put($('out'), render(null, 'empty'));
  if (!me.hasKey) { $('keyRow').hidden = false; $('gwKey').value = localStorage.getItem('disc.key') || ''; }
  const params = new URLSearchParams(location.search);
  if (params.get('case')) $('caseRef').value = params.get('case');
  $('caseRef').focus();
}

/* ------------------------------------------------------------------ run */
async function run(ev) {
  if (ev) ev.preventDefault();
  const caseRef = $('caseRef').value.trim();
  if (!caseRef) return ($('status').textContent = 'Enter a case number or link.');
  const gatewayKey = $('keyRow').hidden ? '' : $('gwKey').value.trim();
  if (!$('keyRow').hidden) localStorage.setItem('disc.key', gatewayKey);
  $('run').disabled = true;
  put($('out'), render(null, 'loading'));
  put($('status'), '<span class="spin"></span>Reading the case, account history and licenses, then analysing — this can take up to a minute…');
  $('out').scrollIntoView({ behavior: 'smooth', block: 'start' });
  try {
    const r = await fetch('/api/discovery', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ caseRef, gatewayKey }) });
    const j = await r.json();
    if (r.status === 401) { setTimeout(() => location.reload(), 1500); throw new Error(j.error || 'Session expired — log in again.'); }
    if (!r.ok) throw new Error(j.error || 'Request failed');
    last = j;
    put($('out'), render(j));
    wire();
    $('status').textContent = 'Done. Generated from Salesforce data — review before using.';
  } catch (e) { put($('out'), '<div class="err">' + esc(e.message) + '</div>' + render(null, 'empty')); $('status').textContent = ''; }
  finally { $('run').disabled = false; }
}

/* --------------------------------------------------------------- render */
const stars = s => { const n = Math.max(0, Math.min(10, Number(s) || 0)), f = Math.round(n); return `<span class="stars">${'★'.repeat(f)}<span class="off">${'★'.repeat(10 - f)}</span></span> <strong>${n.toFixed(1)} / 10</strong>`; };
const ol = (a, ordered) => { a = (a || []).filter(Boolean); const t = ordered ? 'ol' : 'ul'; return a.length ? `<${t}>${a.map(x => `<li>${esc(x)}</li>`).join('')}</${t}>` : '<p><em>None found</em></p>'; };
const emailFull = j => { const b = String((j.report.email || {}).body || ''); return b.includes('{{SLOTS}}') ? b.replace('{{SLOTS}}', j.slots.text) : b + '\n\n' + j.slots.text; };
const NA = '<div class="na">⚠️ Not available from OrgCS – verify manually</div>';
const has = v => v != null && String(v).trim() !== '' && !/^(not found|unknown)$/i.test(String(v).trim());
const list = a => (Array.isArray(a) ? a : []).filter(Boolean);
const safeHref = (base, id) => /^https:\/\/[\w.-]+\.(salesforce|force)\.com$/i.test(base || '') && /^[A-Za-z0-9]{15,18}$/.test(id || '') ? base + '/' + id : '';

// state: 'empty' (before a run), 'loading' (skeleton), 'ready' (data)
function card(cls, icon, title, state, body, extra) {
  const inner = state === 'empty' ? '<div class="ph">–<span>Awaiting case…</span></div>'
    : state === 'loading' ? '<div class="skel"></div><div class="skel short"></div><div class="skel"></div>'
    : body;
  return `<div class="card ${cls} ${state}"><h3>${icon} ${title}${extra || ''}</h3>${inner}</div>`;
}

function render(j, state) {
  state = state || (j ? 'ready' : 'empty');
  const r = (j && j.report) || {}, m = (j && j.meta) || {};
  const sat = r.satisfaction || {}, win = r.winFeature || {}, lic = r.licenses || {}, pain = r.painPoint || {}, eng = r.accountEngagement || {}, biz = r.business || {}, em = r.email || {};
  const ready = state === 'ready';

  const satBody = has(sat.score) || has(sat.reason)
    ? `<p>${stars(sat.score)}</p><p class="reason">${esc(sat.reason)}</p><p class="src">ⓘ Source: ${esc(sat.basis || 'case history')}</p>` : NA;
  const aeBody = has(eng.aeName)
    ? `<p class="big">${esc(eng.aeName)}</p>${has(eng.aeRole) ? `<p>${esc(eng.aeRole)}</p>` : ''}${list(eng.otherTeam).length ? `<p><strong>Other team:</strong> ${list(eng.otherTeam).map(esc).join(', ')}</p>` : ''}<p class="src">ⓘ ${esc(eng.evidence || 'Source: account team')}</p>` : NA;
  const winBody = has(win.feature)
    ? `<p class="big">${esc(win.feature)}</p><p><strong>Why:</strong> ${esc(win.why)}</p>${list(win.followOns).length ? `<p><strong>Follow-ons:</strong> ${list(win.followOns).map(esc).join(' · ')}</p>` : ''}` : NA;
  const cases = list(r.relatedCases).slice(0, 6);
  const casesBody = cases.length
    ? `<div class="tblwrap"><table><thead><tr><th>Case #</th><th>Topic</th><th>Handled by (role)</th><th>Solution</th></tr></thead><tbody>${cases.map(x => {
        const href = safeHref(m.baseUrl, x.id);
        return `<tr><td>${href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(x.caseNumber)}</a>` : esc(x.caseNumber)}</td><td>${esc(x.subject)}</td><td>${esc(x.handledBy)}<br><em>${esc(x.role)}</em></td><td>${esc(x.solution)}</td></tr>`;
      }).join('')}</tbody></table></div>`
    : '<p><em>No related cases found.</em></p>';
  const licBody = list(lic.have).length || list(lic.missing).length || has(lic.verdict)
    ? `${has(lic.verdict) ? `<p>${esc(lic.verdict)}</p>` : ''}<p class="lbl">✅ Has</p>${ol(lic.have)}<p class="lbl">❌ Lacks</p>${ol(lic.missing)}<p class="src">⚠️ ${esc(lic.caveat || 'Verify on PDP/CSS dashboard')}</p>` : NA;
  const steps = list(pain.solutionSteps);
  const painBody = has(pain.pain)
    ? `<p class="lbl">Pain point</p><p>${esc(pain.pain)}</p><p class="lbl">Solution</p>${steps.length ? ol(steps, true) : `<p>${esc(pain.solution)}</p>`}` : NA;
  const qBody = list(r.discoveryQuestions).length ? ol(r.discoveryQuestions, true) : NA;

  const sub = ready ? [m.subject, m.status, r.customerRegion, m.contactName && 'Contact: ' + m.contactName].filter(Boolean).map(esc).join(' · ') : 'Subject · Status · Region · Contact';
  const head = state === 'empty' ? 'Case — · Account —' : state === 'loading' ? 'Building discovery brief…' : `Case ${esc(m.caseNumber)} — ${esc(m.accountName || 'No account')}`;
  const warnings = list(j && j.warnings);

  return `
  <div id="canvas">
  <div class="title"><h2>${head}</h2><div>${sub}</div></div>
  ${ready && warnings.length ? `<div class="warn"><strong>Not everything could be read:</strong><br>${warnings.map(esc).join('<br>')}</div>` : ''}
  <div class="grid">
    ${card('', '⭐', 'Satisfaction', state, satBody)}
    ${card('', '👤', 'AE most in touch', state, aeBody)}
    ${card('full', '🏆', 'Feature that wins the case', state, winBody)}
    ${card('full', '📚', 'Related prior cases', state, casesBody)}
    ${card('', '🔑', 'Licenses', state, licBody)}
    ${card('', '🎯', 'Pain point &amp; solution', state, painBody)}
    ${card('full', '❓', 'Discovery questions', state, qBody, ready && qBody !== NA ? '<button type="button" id="copyQ" class="mini">Copy 📋</button>' : '')}
  </div>
  ${ready ? `
  <details class="card more"><summary>🏢 Business &amp; likely model</summary>
    <p>${esc(biz.whatTheyDo)}</p><p><strong>Likely model:</strong> ${esc(biz.businessModel)} <em>(${esc(biz.confidence)} confidence · ${esc(biz.source)})</em></p>
    <p><strong>Customer need:</strong> ${esc(r.customerIssue)}</p><p><strong>History:</strong> ${esc(r.historySummary)}</p></details>
  <details class="card more"><summary>✉️ Session email &amp; time slots <span class="pill info">draft — not sent</span></summary>
    <p><strong>To:</strong> ${esc(em.to || '(add recipient)')}<br><strong>Subject:</strong> ${esc(em.subject)}<br><strong>Customer region:</strong> ${esc(r.customerRegion)} · slots computed for ${esc(j.slots.tz)}</p>
    <div class="email">${esc(emailFull(j))}</div>
    <div class="actions"><button type="button" id="copyEmail">Copy email</button><button type="button" id="mailto">Open in mail app</button></div></details>` : ''}
  </div>
  ${ready ? '<div class="actions center"><button type="button" id="exportHtml">⬇ Export HTML</button><button type="button" id="print">Print</button><button type="button" id="copyAll">Copy all</button></div>' : ''}`;
}

/* -------------------------------------------------------------- actions */
function wire() {
  const j = last, em = j.report.email || {};
  const flash = (b, t) => { const o = b.textContent; b.textContent = t; setTimeout(() => b.textContent = o, 1400); };
  const copy = async (b, text) => { try { await navigator.clipboard.writeText(text); flash(b, 'Copied ✓'); } catch (x) { flash(b, 'Copy failed'); } };
  if ($('copyQ')) $('copyQ').onclick = e => copy(e.target, list(j.report.discoveryQuestions).map((q, i) => `${i + 1}. ${q}`).join('\n'));
  $('copyAll').onclick = e => copy(e.target, $('canvas').innerText);
  $('copyEmail').onclick = e => copy(e.target, (em.subject ? 'Subject: ' + em.subject + '\n\n' : '') + emailFull(j));
  $('mailto').onclick = () => { location.href = 'mailto:' + encodeURIComponent(em.to || '') + '?subject=' + encodeURIComponent(em.subject || '') + '&body=' + encodeURIComponent(emailFull(j)); };
  $('print').onclick = () => print();
  $('exportHtml').onclick = async () => {
    const css = await (await fetch('style.css')).text();
    const tmp = $('canvas').cloneNode(true);
    tmp.querySelectorAll('.actions, .mini').forEach(n => n.remove());
    tmp.querySelectorAll('details').forEach(n => n.setAttribute('open', ''));
    const body = new XMLSerializer().serializeToString(tmp);
    const doc = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Discovery — Case ${esc(j.meta.caseNumber)}</title><style>${css}</style></head><body><main>${body}</main></body></html>`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([doc], { type: 'text/html' }));
    a.download = `Discovery_Case_${String(j.meta.caseNumber).replace(/\W/g, '')}.html`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 500);
  };
}

$('tokForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  $('tokErr').textContent = 'Checking…';
  try {
    const r = await fetch('/auth/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: $('tokVal').value }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Failed');
    $('tokVal').value = ''; location.reload();
  } catch (e) { $('tokErr').textContent = e.message; }
});
$('caseForm').addEventListener('submit', run);
init();
