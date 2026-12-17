(() => {
'use strict';
const $ = s => document.querySelector(s), app = $('#app');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sv = (p, extra = '') => `<svg viewBox="0 0 24 24" ${extra}>${p}</svg>`;
const I = {
  x: sv('<path d="M5 5l14 14M19 5L5 19"/>', 'fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"'),
  heart: sv('<path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>', 'fill="currentColor"'),
  back: sv('<path d="M15 5l-7 7 7 7"/>', 'fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"'),
  more: sv('<circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/>', 'fill="currentColor"'),
  cards: sv('<rect x="5" y="3" width="14" height="18" rx="3.5"/><path d="M9 8.5h6"/>', 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"'),
  chat: sv('<path d="M4 5.5h16v11H10.5L6 20v-3.5H4z"/>', 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"'),
  user: sv('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>', 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"'),
  plus: sv('<path d="M12 5v14M5 12h14"/>', 'fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"')
};

const state = { me: null, tab: 'discover', deck: [], deckLoaded: false, authTab: 'login', drawn: 0, busy: false, draft: null };
let poll = null, keyHandler = null, toastT;

// ---------- utils ----------
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2800); }
async function api(path, method = 'GET', body) {
  let r;
  try {
    r = await fetch(path, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch (e) { return { ok: false, status: 0, data: { error: 'Network error. Check your connection.' } }; }
  let data = {}; try { data = await r.json(); } catch (e) {}
  if (r.status === 401 && state.me && !path.startsWith('/api/admin')) { state.me = null; stopTimers(); route(); }
  return { ok: r.ok, status: r.status, data };
}
function stopTimers() { clearInterval(poll); poll = null; if (keyHandler) { removeEventListener('keydown', keyHandler); keyHandler = null; } }
function left(ms) { const l = Math.max(0, ms - Date.now()); return `${Math.floor(l / 36e5)}h ${Math.floor(l % 36e5 / 6e4)}m`; }

// ---------- routing ----------
async function boot() {
  const r = await api('/api/me');
  state.me = r.ok ? r.data : null;
  route();
}
function route() {
  stopTimers();
  if (location.hash === '#admin') return adminView();
  if (!state.me) return authView();
  if (!state.me.complete) return profileView(true);
  if (state.tab === 'matches') return matchesView();
  if (state.tab === 'profile') return profileView(false);
  discoverView();
}
addEventListener('hashchange', route);

function shell(tab, inner) {
  app.innerHTML = `<header class="top"><span class="logo">finder</span></header><main>${inner}</main>
  <nav class="tabs">${[['discover', 'Discover', I.cards], ['matches', 'Matches', I.chat], ['profile', 'Profile', I.user]]
    .map(([k, l, ic]) => `<button class="tab ${tab === k ? 'on' : ''}" data-tab="${k}" aria-label="${l}">${ic}<span>${l}</span></button>`).join('')}</nav>`;
  app.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { state.tab = b.dataset.tab; route(); });
}

// ---------- auth ----------
function authView() {
  const su = state.authTab === 'signup';
  app.innerHTML = `<div class="auth"><div class="logo">finder</div><h2>Find your person</h2><p class="mut">Real people only. Swipe, match, and chat for 72 hours.</p>
  <div class="seg"><button data-t="login" class="${su ? '' : 'on'}">Log in</button><button data-t="signup" class="${su ? 'on' : ''}">Create account</button></div>
  <form id="f" novalidate><label for="em">Email</label><input id="em" type="email" autocomplete="email" required>
  <label for="pw">Password</label><input id="pw" type="password" autocomplete="${su ? 'new-password' : 'current-password'}" required>
  ${su ? '<label class="chk"><input id="ag" type="checkbox"> I confirm I am 18 or older</label>' : ''}
  <div class="err" id="er"></div><button class="cta" id="go">${su ? 'Join Finder' : 'Log in'}</button></form>
  <p class="foot"><a href="#admin">Admin</a></p></div>`;
  app.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { state.authTab = b.dataset.t; authView(); });
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const er = $('#er'), em = $('#em').value.trim(), pw = $('#pw').value;
    if (!/^\S+@\S+\.\S+$/.test(em)) return er.textContent = 'Enter a valid email.';
    if (su && pw.length < 8) return er.textContent = 'Password needs 8+ characters.';
    if (su && !$('#ag').checked) return er.textContent = 'You must be 18 or older.';
    $('#go').disabled = true;
    const r = await api(su ? '/api/signup' : '/api/login', 'POST', su ? { email: em, password: pw, over18: true } : { email: em, password: pw });
    $('#go').disabled = false;
    if (!r.ok) return er.textContent = r.data.error || 'Something went wrong.';
    const me = await api('/api/me'); state.me = me.data; state.tab = 'discover'; state.deck = []; state.deckLoaded = false; route();
  };
}
async function logout() { await api('/api/logout', 'POST'); state.me = null; state.deck = []; state.deckLoaded = false; state.tab = 'discover'; route(); }

// ---------- profile ----------
function shrink(file) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 800 / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); res(c.toDataURL("image/jpeg", .72));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(); };
    img.src = url;
  });
}
function profileView(setup) {
  const p = state.me.profile || {};
  if (!state.draft) state.draft = (p.photos || []).slice();
  const max = new Date(); max.setFullYear(max.getFullYear() - 18);
  const form = `<div class="scroll"><h2>${setup ? 'Create your profile' : 'Your profile'}</h2><p class="mut">You must be 18 or older. Add up to 3 photos.</p>
  <label for="nm">Name</label><input id="nm" maxlength="40" value="${esc(p.name || '')}">
  <label for="db">Date of birth</label><input id="db" type="date" max="${max.toISOString().slice(0, 10)}" value="${esc(p.dob || '')}">
  <label for="gd">I am a</label><select id="gd"><option value="">Select</option><option value="f">Woman</option><option value="m">Man</option></select>
  <label for="hb">Hobbies (comma separated)</label><input id="hb" maxlength="150" value="${esc(p.hobbies || '')}">
  <label for="pf">What I am looking for</label><textarea id="pf" rows="3" maxlength="300">${esc(p.pref || '')}</textarea>
  <label>Photos</label><div class="photos" id="pv"></div><input id="fl" type="file" accept="image/*" multiple hidden>
  <div class="err" id="er"></div><button class="cta" id="sv">${setup ? 'Save and start swiping' : 'Save changes'}</button>
  ${setup ? '<p class="foot"><button class="linkbtn" id="lo">Log out</button></p>' : `<div class="sub"><button class="line" id="lo">Log out</button>
  <p class="foot"><button class="linkbtn" id="del">Delete my account</button></p></div>`}</div>`;
  if (setup) app.innerHTML = `<header class="top"><span class="logo">finder</span></header><main>${form}</main>`; else shell('profile', form);
  $('#gd').value = p.gender || '';
  const draw = () => {
    const d = state.draft;
    $('#pv').innerHTML = d.map((s, i) => `<div class="slot"><img src="${esc(s)}" alt="Photo ${i + 1}"><b data-i="${i}" role="button" aria-label="Remove photo">${I.x}</b></div>`).join('') +
      (d.length < 3 ? `<div class="slot add" id="ad" role="button" aria-label="Add photo">${I.plus}</div>` : '');
    app.querySelectorAll('[data-i]').forEach(b => b.onclick = () => { state.draft.splice(+b.dataset.i, 1); draw(); });
    const ad = $('#ad'); if (ad) ad.onclick = () => $('#fl').click();
  };
  draw();
  $('#fl').onchange = async e => {
    for (const f of e.target.files) {
      if (state.draft.length >= 3) { $('#er').textContent = 'Maximum 3 photos.'; break; }
      try { state.draft.push(await shrink(f)); } catch { $('#er').textContent = 'Could not read that image.'; }
    }
    e.target.value = ''; draw();
  };
  $('#lo').onclick = logout;
  const del = $('#del');
  if (del) del.onclick = async () => {
    const pw = prompt('Enter your password to permanently delete your account:');
    if (!pw) return;
    const r = await api('/api/me', 'DELETE', { password: pw });
    if (!r.ok) return toast(r.data.error || 'Could not delete account.');
    state.me = null; state.deck = []; state.deckLoaded = false; route();
  };
  $('#sv').onclick = async () => {
    const er = $('#er'), body = { name: $('#nm').value.trim(), dob: $('#db').value, gender: $('#gd').value, hobbies: $('#hb').value.trim(), pref: $('#pf').value.trim(), photos: state.draft };
    if (!body.name || !body.dob || !body.gender || !body.hobbies || !body.pref) return er.textContent = 'Please complete every field.';
    if (!body.photos.length) return er.textContent = 'Add at least one photo.';
    $('#sv').disabled = true;
    const r = await api('/api/profile', 'PUT', body);
    $('#sv').disabled = false;
    if (!r.ok) return er.textContent = r.data.error || 'Could not save.';
    state.me = r.data; state.draft = null; state.deck = []; state.deckLoaded = false;
    if (setup) state.tab = 'discover'; else toast('Profile saved');
    route();
  };
}

// ---------- discover ----------
async function loadDeck() {
  const r = await api('/api/deck');
  if (!r.ok) { if (r.status !== 401) toast(r.data.error || 'Could not load profiles.'); return; }
  const have = new Set(state.deck.map(u => u.id));
  r.data.users.forEach(u => { if (!have.has(u.id)) state.deck.push(u); });
  state.deckLoaded = true;
}
const cardHTML = (u, top) => `<div class="card ${top ? 'top' : 'back'}" data-id="${u.id}" data-p="0">
  <div class="bars">${u.photos.length > 1 ? u.photos.map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('') : ''}</div>
  <img class="photo" src="${esc(u.photos[0])}" alt="${esc(u.name)}" draggable="false">
  ${top ? '<div class="stamp like">LIKE</div><div class="stamp nope">NOPE</div>' : ''}
  <div class="shade"></div><div class="info"><h2>${esc(u.name)}<span>${u.age}</span></h2>
  <div class="chips">${u.hobbies.split(',').map(h => h.trim()).filter(Boolean).slice(0, 6).map(h => `<span class="chip">${esc(h)}</span>`).join('')}</div>
  <p>${esc(u.pref)}</p></div></div>`;

async function discoverView() {
  shell('discover', `<div class="stage" id="stage"></div><div class="actions" id="ac"><button class="rb nope" id="bn" aria-label="Pass">${I.x}</button><button class="rb like" id="bl" aria-label="Like">${I.heart}</button></div>`);
  $('#bn').onclick = () => decide(false); $('#bl').onclick = () => decide(true);
  keyHandler = e => { if (e.key === 'ArrowLeft') decide(false); else if (e.key === 'ArrowRight') decide(true); };
  addEventListener('keydown', keyHandler);
  if (!state.deckLoaded) { $('#stage').innerHTML = '<div class="empty"><p class="mut">Looking for people</p></div>'; $('#ac').classList.add('hide'); await loadDeck(); if (state.tab !== 'discover' || !$('#stage')) return; }
  drawDeck();
}
function drawDeck() {
  const st = $('#stage'); if (!st) return;
  const d = state.deck;
  state.drawn = Math.min(d.length, 2);
  $('#ac').classList.toggle('hide', !d.length);
  if (!d.length) {
    st.innerHTML = `<div class="empty"><div class="pulse">${I.user}</div><h2>No matches found</h2><p class="mut">There is nobody new to show right now. Check back later.</p><button class="line" id="rf">Refresh</button></div>`;
    $('#rf').onclick = async () => { $('#rf').disabled = true; await loadDeck(); drawDeck(); };
    return;
  }
  st.innerHTML = (d[1] ? cardHTML(d[1], false) : '') + cardHTML(d[0], true);
  attachDrag(st.querySelector('.card.top'));
}
function attachDrag(el) {
  let sx = 0, sy = 0, dx = 0, dy = 0, down = false, moved = false;
  const like = el.querySelector('.stamp.like'), nope = el.querySelector('.stamp.nope');
  el.onpointerdown = e => { if (state.busy) return; down = true; moved = false; sx = e.clientX; sy = e.clientY; dx = dy = 0; el.setPointerCapture(e.pointerId); el.style.transition = 'none'; };
  el.onpointermove = e => {
    if (!down) return;
    dx = e.clientX - sx; dy = e.clientY - sy;
    if (Math.abs(dx) + Math.abs(dy) > 8) moved = true;
    el.style.transform = `translate(${dx}px,${dy}px) rotate(${dx / 18}deg)`;
    like.style.opacity = Math.min(1, Math.max(0, dx / 110)); nope.style.opacity = Math.min(1, Math.max(0, -dx / 110));
  };
  el.onpointerup = e => {
    if (!down) return; down = false;
    if (!moved) { el.style.transform = ''; return cyclePhoto(el, e); }
    if (dx > 110) return decide(true); if (dx < -110) return decide(false);
    el.style.transition = 'transform .25s'; el.style.transform = ''; like.style.opacity = nope.style.opacity = 0;
  };
  el.onpointercancel = () => { down = false; el.style.transition = 'transform .25s'; el.style.transform = ''; like.style.opacity = nope.style.opacity = 0; };
}
function cyclePhoto(el, e) {
  const u = state.deck[0]; if (!u || u.photos.length < 2) return;
  const r = el.getBoundingClientRect(); let i = +el.dataset.p;
  i = e.clientX - r.left < r.width / 2 ? Math.max(0, i - 1) : Math.min(u.photos.length - 1, i + 1);
  el.dataset.p = i; el.querySelector('.photo').src = u.photos[i];
  el.querySelectorAll('.bars i').forEach((b, k) => b.classList.toggle('on', k === i));
}
async function decide(liked) {
  if (state.busy || !state.deck.length || !$('#stage')) return;
  state.busy = true;
  const u = state.deck[0], el = $('#stage .card.top');
  const stamp = el.querySelector(liked ? '.stamp.like' : '.stamp.nope'); stamp.style.opacity = 1;
  el.style.transition = 'transform .32s ease-in, opacity .32s';
  el.style.transform = `translate(${liked ? 1 : -1}px,-30px)`; void el.offsetWidth;
  el.style.transform = `translate(${(liked ? 1 : -1) * innerWidth}px,-40px) rotate(${liked ? 28 : -28}deg)`; el.style.opacity = 0;
  const req = api('/api/swipe', 'POST', { id: u.id, like: liked });
  await new Promise(r => setTimeout(r, 320));
  state.deck.shift(); state.busy = false;
  if ($('#stage')) drawDeck();
  const r = await req;
  if (!r.ok) toast(r.data.error || 'Could not save that swipe.');
  else if (r.data.match) showMatch(r.data.match);
  if (state.deck.length < 3) { await loadDeck(); if ($('#stage') && state.tab === 'discover' && Math.min(state.deck.length, 2) !== state.drawn && !state.busy) drawDeck(); }
}
function showMatch(m) {
  const o = document.createElement('div'); o.className = 'overlay';
  o.innerHTML = `<h1>It's a match</h1><p>You and ${esc(m.name)} liked each other.</p><img src="${esc(m.photo)}" alt="${esc(m.name)}"><button class="cta" id="mg">Send a message</button><button class="line" id="mk">Keep swiping</button>`;
  app.appendChild(o);
  $('#mk').onclick = () => o.remove();
  $('#mg').onclick = () => { o.remove(); chatView(m.id); };
}

// ---------- matches ----------
async function matchesView() {
  shell('matches', '<div class="scroll" id="ml"><p class="mut">Loading</p></div>');
  const r = await api('/api/matches'); if (!$('#ml')) return;
  if (!r.ok) return $('#ml').innerHTML = '<p class="mut">Could not load matches.</p>';
  const L = r.data.matches;
  $('#ml').innerHTML = L.length ? `<div class="sect">Your matches</div>` + L.map(m => `<button class="row" data-id="${m.id}"><img class="av" src="${esc(m.photo)}" alt=""><div class="grow"><b>${esc(m.name)}</b><div class="mut">${m.last ? (m.last.mine ? 'You: ' : '') + esc(m.last.body) : 'Say hello'}</div></div><span class="pill">${left(m.expires)}</span></button>`).join('')
    : `<div class="empty" style="position:static;min-height:60%"><div class="pulse">${I.chat}</div><h2>No matches yet</h2><p class="mut">When you and someone else like each other, you will see them here.</p></div>`;
  app.querySelectorAll('.row').forEach(b => b.onclick = () => chatView(+b.dataset.id));
}

// ---------- chat ----------
async function chatView(id) {
  stopTimers(); state.tab = 'matches';
  const r = await api('/api/matches/' + id);
  if (!r.ok) { toast(r.data.error || 'Could not open chat.'); return matchesView(); }
  let d = r.data, shown = '';
  app.innerHTML = `<header class="top chathead"><button class="ib" id="bk" aria-label="Back">${I.back}</button><img class="av" src="${esc(d.other.photos[0])}" alt=""><div class="grow"><b>${esc(d.other.name)}</b><div class="mut" id="tm"></div></div><button class="ib" id="mn" aria-label="More">${I.more}</button></header>
  <div class="chat"><div class="mut cnt" id="ct"></div><div id="log"></div><form class="send" id="sf"><input id="tx" maxlength="500" placeholder="Type a message" autocomplete="off"><button id="sd">Send</button></form></div>`;
  const draw = () => {
    const key = d.messages.length + ':' + (d.messages.at(-1)?.id || 0); if (key === shown) return; shown = key;
    const L = $('#log'), near = L.scrollHeight - L.scrollTop - L.clientHeight < 80 || !L.children.length;
    L.innerHTML = d.messages.map(x => `<div class="m${x.mine ? ' me' : ''}">${esc(x.body)}</div>`).join('') || '<span class="mut cnt">No messages yet. Say hello.</span>';
    if (near) L.scrollTop = L.scrollHeight;
    $('#ct').textContent = `${d.messages.length}/${d.max} messages used`; $('#sd').disabled = d.messages.length >= d.max;
  };
  const tick = () => { $('#tm').textContent = `Disappears in ${left(d.expires)}`; if (Date.now() >= d.expires) { stopTimers(); toast('This chat has ended.'); matchesView(); } };
  draw(); tick();
  poll = setInterval(async () => {
    tick(); const x = await api('/api/matches/' + id);
    if (x.status === 404) { stopTimers(); toast('This chat has ended.'); return matchesView(); }
    if (x.ok && $('#log')) { d = x.data; draw(); }
  }, 3000);
  $('#bk').onclick = () => { stopTimers(); matchesView(); };
  $('#sf').onsubmit = async e => {
    e.preventDefault(); const t = $('#tx').value.trim(); if (!t || d.messages.length >= d.max) return;
    $('#sd').disabled = true; const s = await api(`/api/matches/${id}/messages`, 'POST', { body: t });
    if (!s.ok) { $('#sd').disabled = false; return toast(s.data.error || 'Could not send.'); }
    $('#tx').value = ''; d.messages.push(s.data); draw();
  };
  $('#mn').onclick = e => {
    e.stopPropagation(); if ($('.menu')) return $('.menu').remove();
    const m = document.createElement('div'); m.className = 'menu';
    m.innerHTML = '<button id="um">Unmatch</button><button id="rp" class="danger">Report</button>'; app.appendChild(m);
    const close = () => { m.remove(); removeEventListener('click', close); }; setTimeout(() => addEventListener('click', close), 0);
    $('#um').onclick = async () => { if (!confirm(`Unmatch with ${d.other.name}? The chat will be deleted.`)) return; await api('/api/matches/' + id, 'DELETE'); stopTimers(); matchesView(); };
    $('#rp').onclick = async () => {
      const why = prompt(`Report ${d.other.name}. What happened?`); if (why === null) return;
      const x = await api('/api/report', 'POST', { id: d.other.id, reason: why }); toast(x.ok ? 'Reported. You will not see this person again.' : (x.data.error || 'Could not report.')); if (x.ok) { stopTimers(); matchesView(); }
    };
  };
}

// ---------- admin ----------
async function adminView() {
  const r = await api('/api/admin/summary');
  if (r.ok) return adminDash(r.data);
  app.innerHTML = `<header class="top"><button class="ib" id="bk" aria-label="Back">${I.back}</button><span class="logo">finder</span><span class="ib"></span></header><div class="scroll"><h2>Admin access</h2><p class="mut">Restricted area.</p>
  <form id="af"><label for="ap">Admin password</label><input id="ap" type="password" autocomplete="off"><div class="err" id="er"></div><button class="cta">Unlock</button></form></div>`;
  $('#bk').onclick = () => { location.hash = ''; };
  $('#af').onsubmit = async e => {
    e.preventDefault(); const x = await api('/api/admin/login', 'POST', { password: $('#ap').value });
    if (!x.ok) { $('#er').textContent = x.data.error || 'Incorrect password.'; $('#ap').value = ''; return; }
    adminView();
  };
}
function adminDash({ stats: s, couples, reports }) {
  const fmt = t => new Date(t).toLocaleString();
  app.innerHTML = `<header class="top"><button class="ib" id="bk" aria-label="Back">${I.back}</button><span class="logo">finder</span><span class="ib"></span></header><div class="scroll">
  <div style="display:flex;justify-content:space-between;align-items:center"><h2>Admin dashboard</h2><button class="tiny" id="lk">Lock</button></div>
  <div class="stats">${[['Couples found', s.couples], ['Active chats', s.active], ['Ended chats', s.ended], ['Profiles', s.profiles], ['Accounts', s.accounts], ['Live messages', s.messages], ['Reports', s.reports]].map(([l, n]) => `<div class="stat"><b>${n}</b>${l}</div>`).join('')}</div>
  <h3>Couples</h3><table><tr><th>Couple</th><th>Matched</th><th>Status</th></tr>${couples.map(c => `<tr><td>${esc(c.an)} + ${esc(c.bn)}</td><td>${fmt(c.t)}</td><td>${c.ended ? 'Ended' : 'Active'}</td></tr>`).join('') || '<tr><td colspan="3" class="mut">No couples yet.</td></tr>'}</table>
  <h3 style="margin-top:22px">Reports</h3><table><tr><th>Reported</th><th>Reason</th><th></th></tr>${reports.map(x => `<tr><td>${esc(x.tn || '?')}<div class="mut">by ${esc(x.rn || '?')}</div></td><td>${esc(x.reason || '')}</td><td>${x.tb ? 'Banned' : `<button class="tiny" data-ban="${x.target}">Ban</button>`}</td></tr>`).join('') || '<tr><td colspan="3" class="mut">No reports.</td></tr>'}</table></div>`;
  $('#bk').onclick = () => { location.hash = ''; };
  $('#lk').onclick = async () => { await api('/api/admin/logout', 'POST'); location.hash = ''; route(); };
  app.querySelectorAll('[data-ban]').forEach(b => b.onclick = async () => { if (!confirm('Ban this user and end their chats?')) return; await api('/api/admin/ban', 'POST', { id: +b.dataset.ban }); adminView(); });
}

boot();
})();
