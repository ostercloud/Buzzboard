/* Buzzboard: a quiz-board party game powered by a Google Sheet.
   Host screen (TV/laptop) holds all game state. Phones connect to it
   peer-to-peer with PeerJS and send buzzes, wagers and final answers. */
{
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const params = new URLSearchParams(location.search);
const PREFIX = 'buzzboard-v1-';
const COLORS = ['#ff5a4e','#3ddc97','#ffc94a','#5ab4ff','#c77dff','#ff9f43','#2ee6d6','#ff6fb5','#b5e655','#ffffff'];
// Set this to your own copy of the template sheet if you like.
const TEMPLATE_URL = window.BUZZBOARD_TEMPLATE || 'https://docs.google.com/spreadsheets/d/1aY2mj92ckuKL_svbuJ8qQEOBwRH2qrBlvb2ZFSShksg/copy';
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const rid = (n = 8) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[b % 24]).join('');
const fmt = n => (n < 0 ? '−' : '') + Math.abs(n).toLocaleString();
function peerOpts() {
  const h = params.get('peerhost');
  if (!h) return { debug: 1 };
  const [host, port] = h.split(':');
  return { host, port: +port || 9000, path: '/', secure: false, debug: 1 };
}
function show(id) { for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id; }
function joinUrl(code) {
  const u = new URL(location.href);
  u.search = ''; u.hash = '';
  u.searchParams.set('join', code);
  if (params.get('peerhost')) u.searchParams.set('peerhost', params.get('peerhost'));
  return u.toString();
}
function qrImg(text, cell = 6) {
  try { const q = qrcode(0, 'M'); q.addData(text); q.make(); return `<img alt="QR code to join" src="${q.createDataURL(cell, 2)}">`; }
  catch { return ''; }
}

/* ---------- sound ---------- */
let actx;
function beep(f = 660, d = .18, type = 'square', vol = .15) {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = type; o.frequency.value = f; g.gain.value = vol;
    o.connect(g); g.connect(actx.destination);
    o.start(); g.gain.exponentialRampToValueAtTime(.0001, actx.currentTime + d); o.stop(actx.currentTime + d);
  } catch {}
}

/* ---------- sheet loading ---------- */
function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim() !== ''));
}
function buildGame(rows) {
  if (rows.length < 2) throw Error('The sheet looks empty.');
  const H = rows[0].map(h => h.trim().toLowerCase());
  const col = (...names) => H.findIndex(h => names.some(n => h.startsWith(n)));
  const ci = { round: col('round'), cat: col('category', 'cat', 'topic'), val: col('value', 'points', 'pts', '$'),
    q: col('clue', 'question', 'prompt'), a: col('answer', 'response'), dd: col('wager', 'double', 'dd', 'bonus') };
  if (ci.cat < 0 || ci.q < 0 || ci.a < 0) throw Error('The first row needs columns named Category, Clue and Answer.');
  const rounds = [], rmap = {}; let final = null;
  for (const r of rows.slice(1)) {
    const g = i => i < 0 ? '' : (r[i] ?? '').trim();
    const cat = g(ci.cat), q = g(ci.q), a = g(ci.a);
    if (!cat || !q) continue;
    const rn = g(ci.round) || '1';
    if (/final/i.test(rn)) { final = { cat, q, a }; continue; }
    let R = rmap[rn];
    if (!R) { R = rmap[rn] = { name: /^\d+$/.test(rn) ? 'Round ' + rn : rn, cats: [], cmap: {} }; rounds.push(R); }
    let C = R.cmap[cat];
    if (!C) { C = R.cmap[cat] = { name: cat, clues: [] }; R.cats.push(C); }
    const v = parseInt(g(ci.val).replace(/[^\d-]/g, ''), 10);
    C.clues.push({ v: isNaN(v) ? null : v, q, a, dd: /^(y|yes|x|true|1|✓)$/i.test(g(ci.dd)), used: false });
  }
  rounds.forEach((R, ri) => {
    delete R.cmap;
    for (const C of R.cats) {
      C.clues.forEach((c, i) => { if (c.v == null) c.v = (i + 1) * 100 * (ri + 1); });
      C.clues.sort((a, b) => a.v - b.v);
    }
  });
  if (!rounds.length) throw Error('No clues found. Each row needs a Category and a Clue.');
  return { rounds, final };
}
function sheetUrls(u) {
  u = u.trim();
  const pub = u.match(/\/spreadsheets\/d\/e\/([\w-]+)/);
  const gid = (u.match(/[#&?]gid=(\d+)/) || [])[1];
  if (pub) return [`https://docs.google.com/spreadsheets/d/e/${pub[1]}/pub?output=csv${gid ? '&gid=' + gid : ''}`];
  const m = u.match(/\/spreadsheets\/d\/([\w-]+)/) || u.match(/^([\w-]{30,})$/);
  if (!m) throw Error("That doesn't look like a Google Sheets link.");
  return [
    `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv${gid ? '&gid=' + gid : ''}`,
    `https://docs.google.com/spreadsheets/d/${m[1]}/gviz/tq?tqx=out:csv${gid ? '&gid=' + gid : ''}`,
  ];
}
async function loadSheet(u) {
  let last;
  for (const url of sheetUrls(u)) {
    try {
      const r = await fetch(url, { credentials: 'omit' });
      if (!r.ok) throw Error('HTTP ' + r.status);
      const t = await r.text();
      if (/^\s*<!DOCTYPE|<html/i.test(t)) throw Error('not shared');
      return buildGame(parseCSV(t));
    } catch (e) { last = e; if (/first row|No clues|empty/.test(e.message)) throw e; }
  }
  throw Error('Could not read that sheet. In Google Sheets, click Share and set General access to "Anyone with the link" (Viewer), then try again.' + (last ? ` (${last.message})` : ''));
}

const SAMPLE = `Round,Category,Value,Clue,Answer,Wager
1,Space,100,This planet is known as the Red Planet,Mars,
1,Space,200,The closest star to Earth,The Sun,
1,Space,300,This 1969 mission first put people on the Moon,Apollo 11,
1,Space,400,The largest planet in our solar system,Jupiter,
1,Space,500,This dwarf planet was reclassified in 2006,Pluto,
1,Food & Drink,100,"Guacamole is mostly made from this fruit",Avocado,
1,Food & Drink,200,The Italian name for a small cup of strong coffee,Espresso,
1,Food & Drink,300,This grain is the main ingredient in sushi rice dishes,Rice,
1,Food & Drink,400,This country is the home of the croissant's ancestor the kipferl,Austria,yes
1,Food & Drink,500,The spice that gives curry powder its yellow color,Turmeric,
1,Animals,100,The only mammal that can truly fly,Bat,
1,Animals,200,A group of these birds is called a murder,Crows,
1,Animals,300,The fastest land animal,Cheetah,
1,Animals,400,This animal's fingerprints are nearly identical to a human's,Koala,
1,Animals,500,The number of hearts an octopus has,Three,
1,Music,100,This instrument has 88 keys,Piano,
1,Music,200,The number of strings on a standard guitar,Six,
1,Music,300,"This composer wrote the ""Moonlight Sonata""",Beethoven,
1,Music,400,The Italian term for gradually getting louder,Crescendo,
1,Music,500,This city is the birthplace of jazz,New Orleans,
1,Geography,100,The longest river in South America,The Amazon,
1,Geography,200,This country has the most people in the world,India,
1,Geography,300,The capital of Canada,Ottawa,
1,Geography,400,The smallest country in the world,Vatican City,
1,Geography,500,This desert is the largest hot desert on Earth,The Sahara,
1,Words,100,A word that reads the same forwards and backwards,Palindrome,
1,Words,200,The opposite of a synonym,Antonym,
1,Words,300,The most common letter in English,E,
1,Words,400,"A word formed from the first letters of other words, like NASA",Acronym,
1,Words,500,The longest word you can type using only the top row of a keyboard (10 letters),Typewriter,
Final,Inventions,,This inventor held over 1000 US patents including one for the phonograph,Thomas Edison,`;

/* ---------- landing ---------- */
$('#goHost').onclick = () => { history.replaceState(null, '', location.pathname + (params.get('peerhost') ? '?host=1&peerhost=' + params.get('peerhost') : '?host=1')); startHost(); };
$('#goJoin').onclick = () => startPlayer(null);

/* =====================================================================
   HOST
   ===================================================================== */
let S, peer, hostRetries = 0;
const conns = new Map(); // DataConnection -> pid
const root = () => $('#host');
let saveT;
function save() { clearTimeout(saveT); saveT = setTimeout(() => store.set('bb-host', S), 150); }
function fresh() {
  return { code: newCode(), mode: 'solo', sheetUrl: store.get('bb-sheet', ''), game: null, ri: 0,
    teams: [], players: {}, control: null, cur: null, fin: null, phase: 'setup', podium: false };
}
function startHost() {
  show('host');
  const saved = store.get('bb-host', null);
  if (saved && saved.game && !S) {
    root().innerHTML = `<div class="hero"><h2>Pick up where you left off?</h2>
      <p>There's a saved game with code <b class="code" style="font-size:inherit">${esc(saved.code)}</b> (${saved.teams.length} ${saved.mode === 'teams' ? 'teams' : 'players'}).</p>
      <div class="row"><button class="big" id="resume">Resume game</button><button class="big alt" id="fresh">Start a new game</button></div></div>`;
    $('#resume').onclick = () => { S = saved; bootHost(); };
    $('#fresh').onclick = () => { S = fresh(); bootHost(); };
    return;
  }
  S = S || fresh();
  bootHost();
}
function bootHost() {
  save(); hostPeer(); render();
  document.addEventListener('keydown', hostKeys);
  root().addEventListener('click', hostClick);
  root().addEventListener('input', hostInput);
  root().addEventListener('change', hostChange);
}
let net = 'connecting';
function hostPeer() {
  if (peer) try { peer.destroy(); } catch {}
  net = 'connecting';
  peer = new Peer(PREFIX + S.code, peerOpts());
  peer.on('open', () => { net = 'online'; hostRetries = 0; render(); });
  peer.on('connection', conn => {
    conn.on('data', d => onMsg(conn, d));
    conn.on('close', () => { conns.delete(conn); renderLive(); });
    conn.on('error', () => { conns.delete(conn); renderLive(); });
  });
  peer.on('disconnected', () => { net = 'reconnecting'; renderLive(); setTimeout(() => { if (!peer.destroyed) peer.reconnect(); }, 1500); });
  peer.on('error', e => {
    if (e.type === 'unavailable-id') {
      // a refresh can leave the old connection registered for a few seconds
      net = 'reclaiming code'; renderLive();
      if (++hostRetries < 15) setTimeout(hostPeer, 3000);
      else { S.code = newCode(); save(); hostRetries = 0; hostPeer(); }
    } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(e.type)) {
      net = 'reconnecting'; renderLive(); setTimeout(hostPeer, 3000);
    }
  });
}
const connected = () => new Set(conns.values());
const team = id => S.teams.find(t => t.id === id);
const teamOf = pid => { const p = S.players[pid]; return p ? team(p.teamId) : team(pid); };
const pname = pid => S.players[pid]?.name || team(pid)?.name || '?';
const round = () => S.game.rounds[S.ri];
const clueOf = c => round().cats[c.ci].clues[c.i];

function onMsg(conn, d) {
  if (!d || typeof d !== 'object') return;
  if (d.t === 'hello') {
    const pid = String(d.pid || '').slice(0, 24), name = String(d.name || '').trim().slice(0, 24) || 'Player';
    if (!pid) return;
    for (const [c, p] of conns) if (p === pid && c !== conn) { conns.delete(c); try { c.close(); } catch {} }
    conns.set(conn, pid);
    let p = S.players[pid];
    if (!p) p = S.players[pid] = { name, teamId: null };
    p.name = name;
    if (S.mode === 'solo') {
      if (!team(p.teamId)) { S.teams.push({ id: pid, name, score: 0, color: COLORS[S.teams.length % COLORS.length] }); p.teamId = pid; }
      if (p.teamId === pid) team(pid).name = name;
    } else if (!team(p.teamId)) p.teamId = null;
    save(); render(); return;
  }
  const pid = conns.get(conn);
  if (!pid) return;
  const p = S.players[pid], t = teamOf(pid);
  if (d.t === 'team' && S.mode === 'teams' && team(d.teamId)) { p.teamId = d.teamId; save(); render(); }
  else if (d.t === 'buzz') buzz(pid);
  else if (d.t === 'wager' && t && S.fin?.stage === 'cat') {
    const max = Math.max(t.score, 0);
    S.fin.wagers[t.id] = Math.max(0, Math.min(max, parseInt(d.amount, 10) || 0));
    S.fin.from[t.id] = 'phone'; save(); render();
  } else if (d.t === 'final' && t && S.fin?.stage === 'clue') {
    S.fin.answers[t.id] = String(d.text || '').slice(0, 200); save(); render();
  }
}
function buzz(pid) {
  const c = S.cur;
  if (!c || c.dd || !['open', 'buzzed'].includes(c.stage)) return;
  const t = teamOf(pid);
  if (!t || c.locked.includes(t.id) || c.queue.some(q => teamOf(q)?.id === t.id)) return;
  c.queue.push(pid);
  if (c.stage === 'open') { c.stage = 'buzzed'; beep(880, .25); }
  save(); render();
}

/* player view, sent to each phone */
function playerView(pid) {
  const p = S.players[pid], t = teamOf(pid);
  const v = { t: 'state', mode: S.mode, name: p?.name, team: t ? { name: t.name, score: t.score, color: t.color } : null, view: 'wait', msg: '' };
  if (!t) { v.view = 'pickteam'; v.teams = S.teams.map(({ id, name, color }) => ({ id, name, color })); return v; }
  if (S.phase === 'setup' || !S.game) { v.msg = 'You\'re in! Waiting for the host to start the game.'; return v; }
  if (S.podium) { const r = [...S.teams].sort((a, b) => b.score - a.score); v.msg = `Game over! ${r[0].name} wins with ${fmt(r[0].score)}.`; v.rank = r.findIndex(x => x.id === t.id) + 1; return v; }
  if (S.fin) {
    const f = S.fin, F = S.game.final;
    v.cat = F.cat;
    if (f.stage === 'cat') { v.view = 'wager'; v.max = Math.max(t.score, 0); v.current = f.wagers[t.id] ?? null; }
    else if (f.stage === 'clue') { v.view = 'final'; v.clue = F.q; v.current = f.answers[t.id] ?? ''; }
    else v.msg = f.showAns ? `Answer: ${F.a}` : 'Answers are locked. Eyes on the screen!';
    return v;
  }
  const c = S.cur;
  if (!c) { v.view = 'buzz'; v.state = 'idle'; v.msg = S.control === t.id ? 'Your pick! Choose the next clue.' : 'Waiting for the next clue…'; return v; }
  const cl = clueOf(c);
  v.cat = round().cats[c.ci].name; v.value = c.dd ? null : cl.v; v.clue = c.stage === 'wager' ? '' : cl.q;
  if (c.dd) {
    const ddt = team(c.dd.teamId);
    v.msg = c.dd.teamId === t.id ? 'Wager clue! This one is all yours. Answer out loud.' : `Wager clue for ${ddt?.name || '…'}. Sit tight.`;
    if (c.showAns) v.msg = `Answer: ${cl.a}`;
    return v;
  }
  v.view = 'buzz';
  const out = c.locked.includes(t.id);
  if (c.stage === 'reading') { v.state = out ? 'out' : 'locked'; v.msg = out ? 'You already answered this one.' : 'Get ready… buzzers open soon.'; }
  else if (c.stage === 'open') { v.state = out ? 'out' : 'armed'; v.msg = out ? 'Locked out on this clue.' : 'BUZZ NOW!'; }
  else if (c.stage === 'buzzed') {
    const w = c.queue[0], wt = teamOf(w);
    if (w === pid) { v.state = 'won'; v.msg = "You're first! Answer out loud."; }
    else if (wt?.id === t.id) { v.state = 'won'; v.msg = `${pname(w)} buzzed for your team!`; }
    else { v.state = out ? 'out' : 'locked'; const pos = c.queue.indexOf(pid); v.msg = `${pname(w)} buzzed first.` + (pos > 0 ? ` You were #${pos + 1}.` : ''); }
  } else { v.state = 'locked'; v.msg = c.showAns ? `Answer: ${cl.a}` : ''; }
  return v;
}
function broadcast() {
  for (const [conn, pid] of conns) { try { if (conn.open) conn.send(playerView(pid)); } catch {} }
}

/* ---------- host actions ---------- */
function markUsed() { const c = S.cur; if (c) clueOf(c).used = true; }
function act(a, el) {
  const c = S.cur, ds = el?.dataset || {};
  switch (a) {
    case 'mode': if (S.mode === ds.m) return; S.mode = ds.m; S.control = null;
      if (S.mode === 'teams') {
        S.teams = [{ id: 't' + rid(4), name: 'Team 1', score: 0, color: COLORS[0] }, { id: 't' + rid(4), name: 'Team 2', score: 0, color: COLORS[1] }];
        for (const p of Object.values(S.players)) p.teamId = null;
      } else {
        S.teams = []; for (const [pid, p] of Object.entries(S.players)) { if (connected().has(pid)) { S.teams.push({ id: pid, name: p.name, score: 0, color: COLORS[S.teams.length % COLORS.length] }); p.teamId = pid; } else delete S.players[pid]; }
      } break;
    case 'addteam': S.teams.push({ id: (S.mode === 'teams' ? 't' : 'm') + rid(4), name: S.mode === 'teams' ? 'Team ' + (S.teams.length + 1) : 'Player ' + (S.teams.length + 1), score: 0, color: COLORS[S.teams.length % COLORS.length] }); break;
    case 'delteam': S.teams = S.teams.filter(t => t.id !== ds.t); for (const p of Object.values(S.players)) if (p.teamId === ds.t) p.teamId = null; if (S.control === ds.t) S.control = null; break;
    case 'sample': S.game = buildGame(parseCSV(SAMPLE)); S.ri = 0; S.cur = null; S.fin = null; S.loadMsg = 'Loaded the sample game.'; break;
    case 'load': loadFromSheet(); return;
    case 'start':
      if (!S.game) { S.loadMsg = 'Load your questions first.'; break; }
      if (!S.teams.length) { S.loadMsg = S.mode === 'teams' ? 'Add at least one team.' : 'Wait for at least one player to join, or add a player without a phone.'; break; }
      S.phase = 'play'; S.podium = false; beep(523, .12, 'triangle'); break;
    case 'setup': S.phase = 'setup'; break;
    case 'newgame': if (el && !el.dataset.sure) { el.dataset.sure = 1; el.textContent = 'Tap again to reset scores'; return; }
      for (const t of S.teams) t.score = 0;
      if (S.game) for (const R of S.game.rounds) for (const C of R.cats) for (const cl of C.clues) cl.used = false;
      S.ri = 0; S.cur = null; S.fin = null; S.control = null; S.podium = false; S.phase = 'setup'; break;
    case 'pick': {
      const cl = round().cats[+ds.ci].clues[+ds.i];
      if (!cl || cl.used) return;
      S.cur = { ci: +ds.ci, i: +ds.i, stage: cl.dd ? 'wager' : 'reading', queue: [], locked: [], showAns: false, peek: false,
        dd: cl.dd ? { teamId: S.control || S.teams[0]?.id, wager: '' } : null };
      if (cl.dd) beep(392, .5, 'triangle');
      break;
    }
    case 'ddgo': {
      const tid = $('#ddTeam').value, t = team(tid);
      const max = Math.max(t?.score || 0, Math.max(...round().cats.flatMap(x => x.clues.map(y => y.v))));
      const w = Math.max(0, Math.min(max, parseInt($('#ddWager').value, 10) || 0));
      delete c.ddDraft;
      c.dd = { teamId: tid, wager: w }; c.stage = 'reading'; break;
    }
    case 'hbuzz': if (c && !c.dd && c.stage === 'reading') c.stage = 'open'; buzz(ds.t); return;
    case 'open': if (c && c.stage === 'reading' && !c.dd) { c.stage = 'open'; c.queue = []; beep(1046, .08, 'sine'); } break;
    case 'right': case 'wrong': {
      if (!c) return;
      const cl = clueOf(c), sign = a === 'right' ? 1 : -1;
      let t, val;
      if (c.dd) { t = team(c.dd.teamId); val = c.dd.wager; }
      else { if (c.stage !== 'buzzed') return; t = teamOf(c.queue[0]); val = cl.v; }
      if (t) t.score += sign * val;
      if (a === 'right' || c.dd) { if (t && a === 'right') S.control = t.id; c.stage = 'shown'; c.showAns = true; markUsed(); beep(a === 'right' ? 784 : 196, .3, 'triangle'); }
      else { if (t) c.locked.push(t.id); c.queue = []; beep(196, .3, 'sawtooth', .08);
        const live = S.teams.filter(x => !c.locked.includes(x.id) && Object.entries(S.players).some(([pid, p]) => p.teamId === x.id && connected().has(pid)));
        if (live.length) c.stage = 'open'; else { c.stage = 'shown'; c.showAns = true; markUsed(); } }
      break;
    }
    case 'reveal': if (c) { c.stage = 'shown'; c.showAns = true; markUsed(); } break;
    case 'peek': if (c) c.peek = !c.peek; break;
    case 'cancel': S.cur = null; break;
    case 'board': if (c && c.stage === 'shown') markUsed(); S.cur = null; break;
    case 'round': S.ri = +ds.r; S.cur = null; break;
    case 'adj': { const t = team(ds.t); if (t) t.score += (+ds.d) * (c ? (c.dd ? c.dd.wager || 100 : clueOf(c).v) : 100); break; }
    case 'ctl': S.control = ds.t; break;
    case 'edit': S.editing = ds.t; break;
    case 'editsave': { const t = team(S.editing); const v = parseInt($('#editScore').value.replace(/[^\d-]/g, ''), 10); if (t && !isNaN(v)) t.score = v; const n = $('#editName').value.trim(); if (t && n) t.name = n.slice(0, 24); S.editing = null; break; }
    case 'editclose': S.editing = null; break;
    case 'final': if (!S.game.final) return; S.cur = null; S.fin = { stage: 'cat', wagers: {}, answers: {}, from: {}, marked: {}, base: null, showAns: false }; beep(330, .4, 'triangle'); break;
    case 'finalclue': S.fin.stage = 'clue'; break;
    case 'finalreveal': S.fin.stage = 'reveal'; S.fin.base = Object.fromEntries(S.teams.map(t => [t.id, t.score])); break;
    case 'fmark': { const f = S.fin; f.marked[ds.t] = f.marked[ds.t] === ds.m ? undefined : ds.m;
      for (const t of S.teams) { const w = f.wagers[t.id] || 0, m = f.marked[t.id]; t.score = (f.base[t.id] ?? t.score) + (m === 'ok' ? w : m === 'bad' ? -w : 0); } break; }
    case 'fans': S.fin.showAns = !S.fin.showAns; break;
    case 'podium': S.podium = true; beep(523, .15, 'triangle'); setTimeout(() => beep(659, .15, 'triangle'), 160); setTimeout(() => beep(784, .4, 'triangle'), 320); break;
    case 'unpodium': S.podium = false; break;
    case 'exitfinal': S.fin = null; break;
    default: return;
  }
  save(); render();
}
async function loadFromSheet() {
  const u = $('#sheetUrl')?.value || S.sheetUrl;
  S.sheetUrl = u; store.set('bb-sheet', u);
  S.loadMsg = 'Loading…'; render();
  try {
    S.game = await loadSheet(u); S.ri = 0; S.cur = null; S.fin = null;
    const n = S.game.rounds.reduce((a, R) => a + R.cats.reduce((b, C) => b + C.clues.length, 0), 0);
    S.loadMsg = `Loaded ${S.game.rounds.length} round${S.game.rounds.length > 1 ? 's' : ''}, ${n} clues${S.game.final ? ', plus a final round' : ''}.`;
  } catch (e) { S.loadMsg = '⚠ ' + e.message; }
  save(); render();
}
function hostClick(e) { const b = e.target.closest('[data-act]'); if (b && !b.disabled) act(b.dataset.act, b); }
function hostInput(e) {
  const el = e.target;
  if (el.id === 'sheetUrl') { S.sheetUrl = el.value; save(); }
  else if (el.id === 'ddWager' && S.cur) S.cur.ddDraft = el.value;
  else if (el.id === 'ddTeam' && S.cur?.dd) S.cur.dd.teamId = el.value;
  else if (el.dataset.tname) { const t = team(el.dataset.tname); if (t) { t.name = el.value.slice(0, 24); save(); broadcast(); renderLive(); } }
  else if (el.dataset.fw) { const t = team(el.dataset.fw); S.fin.wagers[el.dataset.fw] = Math.max(0, Math.min(Math.max(t?.score || 0, 0), parseInt(el.value, 10) || 0)); S.fin.from[el.dataset.fw] = 'host'; save(); }
}
function hostChange(e) {
  if (e.target.id === 'roundSel') act('round', { dataset: { r: e.target.value } });
  else if (e.target.id === 'ddTeam' && S.cur?.dd) { S.cur.dd.teamId = e.target.value; save(); }
}
function hostKeys(e) {
  if (root().hidden || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) return;
  const c = S.cur, k = e.key.toLowerCase();
  if (k === ' ' && c?.stage === 'reading' && !c.dd) { e.preventDefault(); act('open'); }
  else if (k === 'c' || k === 'y') act('right');
  else if (k === 'w' || k === 'n') act('wrong');
  else if (k === 'r') act('reveal');
  else if (k === 'p') act('peek');
  else if (k === 'escape' || k === 'b') { if (c?.stage === 'shown') act('board'); else if (S.editing) act('editclose'); }
}

/* ---------- host rendering ---------- */
function render() {
  if (!S) return;
  const r = root();
  // keep what the host is typing when phones join mid-edit
  const a = document.activeElement, keep = {};
  for (const id of ['editName', 'editScore', 'ddWager']) { const e = document.getElementById(id); if (e) keep[id] = e.value; }
  const fsel = a && r.contains(a) && a.tagName === 'INPUT' ? (a.id ? '#' + a.id : a.dataset.tname ? `[data-tname="${a.dataset.tname}"]` : a.dataset.fw ? `[data-fw="${a.dataset.fw}"]` : null) : null;
  const caret = fsel ? a.selectionStart : null;
  r.innerHTML = S.phase === 'setup' ? setupHTML() : gameHTML();
  for (const id in keep) { const e = document.getElementById(id); if (e) e.value = keep[id]; }
  if (fsel) { const e = r.querySelector(fsel); if (e) { e.focus(); try { e.setSelectionRange(caret, caret); } catch {} } }
  broadcast();
  if (S.phase === 'setup') renderLive();
}
function renderLive() {
  // pieces that change as phones come and go, without disturbing what the host is typing
  const j = $('#joined');
  if (j) j.innerHTML = joinedHTML();
  const n = $('#netState');
  if (n) n.innerHTML = netHTML();
  if (S?.phase === 'play' && !S.editing) { const sc = $('#scores'); if (sc) sc.innerHTML = scoresHTML(); }
  broadcast();
}
const netHTML = () => `<span class="dot ${net === 'online' ? '' : 'off'}"></span>${net === 'online' ? 'Ready for phones' : esc(net) + '…'}`;
function joinedHTML() {
  const live = connected();
  const ps = Object.entries(S.players);
  if (!ps.length) return '<p class="muted small">No one has joined yet.</p>';
  return ps.map(([pid, p]) => `<div class="small"><span class="dot ${live.has(pid) ? '' : 'off'}"></span>${esc(p.name)}${S.mode === 'teams' ? ` <span class="muted">· ${esc(team(p.teamId)?.name || 'choosing a team')}</span>` : ''}</div>`).join('');
}
function setupHTML() {
  const url = joinUrl(S.code);
  const teams = S.teams.map(t => `<div class="row"><span class="dot" style="background:${t.color}"></span>
      <input data-tname="${esc(t.id)}" value="${esc(t.name)}" aria-label="Name">
      ${S.mode === 'teams' || !S.players[t.id] ? `<button class="ghost" data-act="delteam" data-t="${esc(t.id)}" aria-label="Remove">✕</button>` : ''}</div>`).join('');
  return `<div class="wrap">
  <div class="row" style="justify-content:space-between"><h2 style="margin:0">Set up your game</h2>
    ${S.game ? `<button class="big" data-act="start">${S.teams.some(t => t.score) ? 'Back to the game' : 'Start the game'}</button>` : ''}</div>
  <div class="setup" style="margin-top:16px">
    <div class="card" style="margin:0;max-width:none">
      <h3>1. Questions</h3>
      <label for="sheetUrl">Google Sheet link</label>
      <div class="row" style="flex-wrap:nowrap"><input id="sheetUrl" placeholder="https://docs.google.com/spreadsheets/d/…" value="${esc(S.sheetUrl)}"><button data-act="load">Load</button></div>
      <p class="small ${/^⚠/.test(S.loadMsg || '') ? 'err' : 'muted'}">${esc(S.loadMsg || 'The sheet must be shared as "Anyone with the link can view".')}</p>
      <p class="small"><button class="ghost" data-act="sample">Use the sample game</button>
      ${TEMPLATE_URL ? ` <a href="${esc(TEMPLATE_URL)}" target="_blank" rel="noopener">Open the template sheet</a> and make your own copy` : ''}</p>
      <details class="small"><summary>How to lay out your sheet</summary>
        <p>One row per clue. First row is headings: <b>Round</b>, <b>Category</b>, <b>Value</b>, <b>Clue</b>, <b>Answer</b>, <b>Wager</b>. Only Category, Clue and Answer are required.</p>
        <ul><li>Round: 1, 2… each makes its own board. Put <b>Final</b> for the one final-round clue.</li>
        <li>Value: points. Left blank, clues count 100, 200, 300… in order (doubled in round 2).</li>
        <li>Wager: put <b>yes</b> to make that tile a wager clue for whoever has control.</li>
        <li>Use the first tab, or paste a link that points at a specific tab.</li></ul>
        <pre class="sample">Round,Category,Value,Clue,Answer,Wager
1,Space,100,This planet is the Red Planet,Mars,
1,Space,200,The closest star to Earth,The Sun,yes
Final,Inventions,,He patented the phonograph,Thomas Edison,</pre>
      </details>
      <h3 style="margin-top:20px">2. Who's playing</h3>
      <div class="seg" role="group" aria-label="Play as">
        <button data-act="mode" data-m="solo" aria-pressed="${S.mode === 'solo'}">Individuals</button>
        <button data-act="mode" data-m="teams" aria-pressed="${S.mode === 'teams'}">Teams</button></div>
      <p class="small muted">${S.mode === 'teams' ? 'Name your teams. Each person joins on their phone and picks a team; anyone on a team can buzz for it.' : 'Everyone who joins on their phone plays for themselves. Add players without a phone here and score them by hand.'}</p>
      <div class="teamlist">${teams}</div>
      <button class="ghost" data-act="addteam">${S.mode === 'teams' ? '+ Add a team' : '+ Add a player without a phone'}</button>
    </div>
    <div class="card" style="margin:0;max-width:none;text-align:center">
      <h3>3. Join on your phone</h3>
      <div class="qr">${qrImg(url)}</div>
      <p class="muted small" style="margin:10px 0 0">Scan, or go to the link and enter</p>
      <div class="code">${esc(S.code)}</div>
      <p class="small" style="overflow-wrap:anywhere"><a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a></p>
      <p class="small" id="netState">${netHTML()}</p>
      <div id="joined" style="text-align:left"></div>
      ${S.game && S.teams.some(t => t.score) ? '<p style="margin-top:16px"><button class="ghost" data-act="newgame">Reset scores and board</button></p>' : ''}
    </div>
  </div></div>`;
}
function scoresHTML() {
  const live = connected();
  return S.teams.map(t => {
    const ps = Object.entries(S.players).filter(([, p]) => p.teamId === t.id);
    const pl = S.mode === 'teams' ? ps.map(([pid, p]) => `<span class="dot ${live.has(pid) ? '' : 'off'}"></span>${esc(p.name)}`).join(' ') :
      (ps.length ? `<span class="dot ${ps.some(([pid]) => live.has(pid)) ? '' : 'off'}"></span>${live.has(t.id) ? 'on phone' : 'phone offline'}` : 'no phone');
    return `<div class="team ${S.control === t.id ? 'control' : ''}" style="--c:${t.color}">
      <div class="nm">${esc(t.name)}</div><div class="pl">${pl}</div>
      <div class="sc ${t.score < 0 ? 'neg' : ''}">${fmt(t.score)}</div>
      <div class="adj"><button class="ghost" data-act="adj" data-t="${esc(t.id)}" data-d="-1" aria-label="Subtract points">−</button>
      <button class="ghost" data-act="edit" data-t="${esc(t.id)}" aria-label="Edit">✎</button>
      <button class="ghost" data-act="ctl" data-t="${esc(t.id)}" title="Give control" aria-label="Give control">★</button>
      ${S.cur && !S.cur.dd && ['reading', 'open'].includes(S.cur.stage) && !ps.some(([pid]) => live.has(pid)) ? `<button class="ghost" data-act="hbuzz" data-t="${esc(t.id)}" title="Buzz in for them">Buzz</button>` : ''}
      <button class="ghost" data-act="adj" data-t="${esc(t.id)}" data-d="1" aria-label="Add points">+</button></div></div>`;
  }).join('');
}
function gameHTML() {
  const R = S.game.rounds;
  const url = joinUrl(S.code);
  let stage;
  if (S.podium) stage = podiumHTML();
  else if (S.fin) stage = finalHTML();
  else stage = boardHTML() + (S.cur ? clueHTML() : '');
  const ed = S.editing && team(S.editing);
  return `<div class="game">
  <div class="topbar">
    <b style="font-family:'Archivo Black';color:var(--gold);font-size:22px">Buzzboard</b>
    ${R.length > 1 ? `<select id="roundSel" aria-label="Round" style="width:auto">${R.map((x, i) => `<option value="${i}" ${i === S.ri ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}
    <span class="grow"></span>
    ${S.game.final && !S.fin ? '<button class="ghost" data-act="final">Final round</button>' : ''}
    ${S.fin && !S.podium ? '<button class="ghost" data-act="exitfinal">Back to board</button>' : ''}
    ${S.podium ? '<button class="ghost" data-act="unpodium">Back</button>' : '<button class="ghost" data-act="podium">Standings</button>'}
    <button class="ghost" data-act="setup">Setup</button>
    <span class="joininfo"><span class="qr">${qrImg(url, 3)}</span><span>Join<br><b>${esc(S.code)}</b></span><span id="netState" class="small">${net === 'online' ? '' : netHTML()}</span></span>
  </div>
  <div class="stage">${stage}</div>
  <div class="scores" id="scores">${scoresHTML()}</div>
  </div>
  ${ed ? `<div class="modal"><div class="card"><h3>Edit ${esc(ed.name)}</h3>
    <label for="editName">Name</label><input id="editName" value="${esc(ed.name)}">
    <label for="editScore">Score</label><input id="editScore" inputmode="numeric" value="${ed.score}">
    <div class="row" style="margin-top:14px"><button data-act="editsave">Save</button><button class="alt" data-act="editclose">Cancel</button></div></div></div>` : ''}`;
}
function boardHTML() {
  const R = round(), n = R.cats.length, rows = Math.max(...R.cats.map(c => c.clues.length));
  const done = R.cats.every(C => C.clues.every(c => c.used));
  if (done && !S.cur) {
    const next = S.game.rounds[S.ri + 1];
    return `<div class="board" style="place-items:center;display:grid"><div style="text-align:center"><h2>${esc(R.name)} complete!</h2>
      <div class="row" style="justify-content:center">${next ? `<button class="big" data-act="round" data-r="${S.ri + 1}">On to ${esc(next.name)}</button>` : ''}
      ${S.game.final ? `<button class="big ${next ? 'alt' : ''}" data-act="final">Final round</button>` : ''}
      <button class="big alt" data-act="podium">Standings</button></div></div></div>`;
  }
  let h = `<div class="board" style="grid-template-columns:repeat(${n},minmax(0,1fr));grid-template-rows:minmax(0,.75fr) repeat(${rows},minmax(0,1fr))">`;
  h += R.cats.map(c => `<div class="cat">${esc(c.name)}</div>`).join('');
  for (let i = 0; i < rows; i++) for (let ci = 0; ci < n; ci++) {
    const cl = R.cats[ci].clues[i];
    h += !cl || cl.used ? '<div class="tile used"></div>' : `<button class="tile" data-act="pick" data-ci="${ci}" data-i="${i}">${cl.v}</button>`;
  }
  return h + '</div>';
}
function clueHTML() {
  const c = S.cur, cl = clueOf(c), cat = round().cats[c.ci].name;
  if (c.stage === 'wager') {
    const opts = S.teams.map(t => `<option value="${esc(t.id)}" ${t.id === c.dd.teamId ? 'selected' : ''}>${esc(t.name)} (${fmt(t.score)})</option>`).join('');
    const max = Math.max(...round().cats.flatMap(x => x.clues.map(y => y.v)));
    return `<div class="clue"><div class="meta"><span>${esc(cat)}</span><b>Wager clue</b></div>
      <div class="text" style="flex-direction:column;gap:16px"><div style="color:var(--gold)">Wager clue!</div>
      <div class="card" style="font-family:Archivo;text-transform:none;font-size:17px;text-align:left;width:min(440px,100%)">
        <label for="ddTeam">Who's playing it</label><select id="ddTeam">${opts}</select>
        <label for="ddWager">Their wager (up to their score, or ${fmt(max)})</label><input id="ddWager" inputmode="numeric" placeholder="e.g. 500" value="${esc(c.ddDraft || '')}">
        <div class="row" style="margin-top:14px"><button data-act="ddgo">Show the clue</button><button class="alt" data-act="cancel">Cancel</button></div></div></div></div>`;
  }
  const ddt = c.dd && team(c.dd.teamId);
  let status = '', controls = '';
  if (c.dd) {
    status = `<div class="status">${esc(ddt?.name)} wagered ${fmt(c.dd.wager)}</div>`;
    controls = c.stage === 'shown' ? '<button class="big" data-act="board">Back to board</button>' :
      `<button class="ok big" data-act="right">Correct</button><button class="bad big" data-act="wrong">Wrong</button><button class="ghost" data-act="peek">${c.peek ? 'Hide' : 'Peek at'} answer</button>`;
  } else if (c.stage === 'reading') {
    status = `<div class="status">Read the clue, then open the buzzers (Space)</div>`;
    controls = `<button class="big" data-act="open">Open buzzers</button><button class="ghost" data-act="reveal">Reveal answer</button><button class="ghost" data-act="peek">${c.peek ? 'Hide' : 'Peek at'} answer</button><button class="ghost" data-act="cancel">Cancel</button>`;
  } else if (c.stage === 'open') {
    status = `<div class="status armed">Buzzers open!${c.locked.length ? ` (${c.locked.map(id => esc(team(id)?.name)).join(', ')} locked out)` : ''}</div>`;
    controls = `<button class="ghost" data-act="reveal">Nobody knows: reveal answer</button><button class="ghost" data-act="peek">${c.peek ? 'Hide' : 'Peek at'} answer</button>`;
  } else if (c.stage === 'buzzed') {
    const w = c.queue[0], wt = teamOf(w);
    status = `<div class="buzzer" style="background:${wt?.color || 'var(--hot)'};color:#111">${esc(pname(w))}${S.mode === 'teams' && S.players[w] ? `<small>${esc(wt?.name)}</small>` : ''}</div>
      ${c.queue.length > 1 ? `<div class="queue">Then: ${c.queue.slice(1).map(p => esc(pname(p))).join(', ')}</div>` : ''}`;
    controls = `<button class="ok big" data-act="right">Correct (C)</button><button class="bad big" data-act="wrong">Wrong (W)</button><button class="ghost" data-act="peek">${c.peek ? 'Hide' : 'Peek at'} answer</button>`;
  } else {
    controls = '<button class="big" data-act="board">Back to board</button>';
  }
  return `<div class="clue"><div class="meta"><span>${esc(cat)}</span><b>${c.dd ? 'Wager ' + fmt(c.dd.wager) : fmt(cl.v)}</b></div>
    <div class="text">${esc(cl.q)}</div>
    ${c.showAns ? `<div class="answer">${esc(cl.a)}</div>` : c.peek ? `<div class="peek">Answer: ${esc(cl.a)}</div>` : ''}
    ${status}<div class="controls">${controls}</div></div>`;
}
function finalHTML() {
  const f = S.fin, F = S.game.final;
  let body = '';
  if (f.stage === 'cat') {
    body = `<p class="muted">Category</p><h1 style="font-size:clamp(32px,6vw,72px);text-transform:uppercase">${esc(F.cat)}</h1>
      <p class="muted">Everyone wagers on their phone, up to their score. You can type a wager here for anyone without a phone.</p>
      <table class="ftable"><tr><th>${S.mode === 'teams' ? 'Team' : 'Player'}</th><th>Score</th><th>Wager</th><th></th></tr>
      ${S.teams.map(t => `<tr><td>${esc(t.name)}</td><td>${fmt(t.score)}</td><td><input data-fw="${esc(t.id)}" inputmode="numeric" value="${f.wagers[t.id] ?? ''}" ${t.score <= 0 ? 'disabled placeholder="0"' : ''} aria-label="Wager for ${esc(t.name)}"></td>
        <td class="small muted">${f.from[t.id] === 'phone' ? '✓ from phone' : ''}</td></tr>`).join('')}</table>
      <p><button class="big" data-act="finalclue">Show the clue</button></p>`;
  } else if (f.stage === 'clue') {
    body = `<p class="muted">${esc(F.cat)}</p><div class="clue" style="position:static;padding:0;background:none"><div class="text" style="min-height:30vh">${esc(F.q)}</div></div>
      <p class="muted">Players type their answers on their phones.</p>
      <p>${S.teams.map(t => `<span style="margin-right:14px">${f.answers[t.id] ? '✓' : '…'} ${esc(t.name)}</span>`).join('')}</p>
      <p><button class="big" data-act="finalreveal">Lock answers and reveal</button></p>`;
  } else {
    body = `<p class="muted">${esc(F.cat)}: ${esc(F.q)}</p>
      ${f.showAns ? `<h2 style="color:var(--gold)">${esc(F.a)}</h2>` : ''}
      <table class="ftable"><tr><th>${S.mode === 'teams' ? 'Team' : 'Player'}</th><th>Answer</th><th>Wager</th><th>Score</th><th></th></tr>
      ${S.teams.map(t => `<tr><td>${esc(t.name)}</td><td><b>${esc(f.answers[t.id] || '—')}</b></td><td>${fmt(f.wagers[t.id] || 0)}</td><td>${fmt(t.score)}</td>
        <td><div class="row" style="flex-wrap:nowrap"><button class="${f.marked[t.id] === 'ok' ? 'ok' : 'ghost'}" data-act="fmark" data-t="${esc(t.id)}" data-m="ok" aria-label="Correct">✓</button>
        <button class="${f.marked[t.id] === 'bad' ? 'bad' : 'ghost'}" data-act="fmark" data-t="${esc(t.id)}" data-m="bad" aria-label="Wrong">✕</button></div></td></tr>`).join('')}</table>
      <div class="row" style="margin-top:14px"><button class="alt" data-act="fans">${f.showAns ? 'Hide' : 'Show'} correct answer</button><button class="big" data-act="podium">Final standings</button></div>`;
  }
  return `<div class="final"><h2>Final round</h2>${body}</div>`;
}
function podiumHTML() {
  const r = [...S.teams].sort((a, b) => b.score - a.score);
  return `<div class="final" style="text-align:center"><h2>Standings</h2>
    ${r.map((t, i) => `<div style="display:flex;justify-content:space-between;gap:16px;max-width:640px;margin:0 auto;padding:12px 16px;border-radius:12px;margin-bottom:8px;background:${i === 0 ? 'var(--gold)' : 'var(--tile2)'};color:${i === 0 ? '#1b1404' : 'var(--ink)'};font-size:${i === 0 ? 32 : 22}px;font-family:'Archivo Black'">
      <span>${i + 1}. ${esc(t.name)}</span><span>${fmt(t.score)}</span></div>`).join('')}
    <p><button class="ghost" data-act="newgame">Play again (reset scores and board)</button></p></div>`;
}

/* =====================================================================
   PLAYER
   ===================================================================== */
let P = null;
function startPlayer(code) {
  show('join');
  const r = $('#join');
  const pid = store.get('bb-pid', null) || rid(10); store.set('bb-pid', pid);
  const name = store.get('bb-name', '');
  r.innerHTML = `<div class="player"><div class="pform">
    <h1 style="font-size:48px">Buzzboard</h1>
    <form id="jform"><label for="jcode">Game code</label><input id="jcode" autocapitalize="characters" autocomplete="off" maxlength="4" value="${esc(code || '')}" placeholder="ABCD" style="text-transform:uppercase;font-size:24px;letter-spacing:.15em">
    <label for="jname">Your name</label><input id="jname" maxlength="24" autocomplete="nickname" value="${esc(name)}" placeholder="Name">
    <p><button class="big" style="width:100%">Join game</button></p><p class="err" id="jerr"></p></form></div></div>`;
  $('#jform').onsubmit = e => {
    e.preventDefault();
    const c = $('#jcode').value.trim().toUpperCase(), n = $('#jname').value.trim();
    if (!/^[A-Z]{4}$/.test(c)) { $('#jerr').textContent = 'Enter the 4-letter code shown on the big screen.'; return; }
    if (!n) { $('#jerr').textContent = 'Enter your name.'; return; }
    store.set('bb-name', n);
    connectPlayer(c, n, pid);
  };
  if (code && name) connectPlayer(code, name, pid);
}
function connectPlayer(code, name, pid) {
  if (P?.peer) try { P.peer.destroy(); } catch {}
  P = { code, name, pid, v: null, net: 'Connecting…', peer: null, conn: null, last: '' };
  const r = $('#join');
  r.innerHTML = `<div class="player"><div class="head"><div><div class="nm" id="pName"></div><div class="tm" id="pTeam"></div></div><div class="sc" id="pScore"></div></div>
    <div id="pBody" style="flex:1;display:flex;flex-direction:column"></div>
    <div class="small muted" style="display:flex;justify-content:space-between"><span id="pNet"></span><a href="#" id="pLeave">Change name or game</a></div></div>`;
  $('#pLeave').onclick = e => { e.preventDefault(); try { P.peer.destroy(); } catch {} P = null; startPlayer(code); };
  r.onpointerdown = e => { if (e.target.closest('.bigbuzz.armed')) { sendBuzz(); e.preventDefault(); } };
  r.onclick = e => {
    const b = e.target.closest('[data-team]');
    if (b) P.conn?.send({ t: 'team', teamId: b.dataset.team });
  };
  r.onsubmit = e => {
    e.preventDefault();
    if (e.target.id === 'wform') { const max = P.v?.max || 0, w = Math.max(0, Math.min(max, parseInt($('#wamt').value, 10) || 0)); $('#wamt').value = w; P.conn?.send({ t: 'wager', amount: w }); $('#wnote').textContent = `Wager locked in: ${fmt(w)}. You can change it until the clue appears.`; }
    if (e.target.id === 'fform') { P.conn?.send({ t: 'final', text: $('#fans').value }); $('#fnote').textContent = 'Answer sent. You can change it until time is up.'; }
  };
  renderP();
  const peer = P.peer = new Peer(undefined, peerOpts());
  const dial = () => {
    if (!P || P.peer !== peer || peer.destroyed) return;
    if (peer.disconnected) { peer.reconnect(); return; }
    const conn = peer.connect(PREFIX + code, { reliable: true });
    P.conn = conn;
    conn.on('open', () => { P.net = 'Connected'; conn.send({ t: 'hello', pid, name }); renderP(); });
    conn.on('data', d => { if (d?.t === 'state') { const prev = P.v; P.v = d; if (d.view === 'buzz' && d.state === 'armed' && prev?.state !== 'armed') try { navigator.vibrate?.(30); } catch {} renderP(); } });
    conn.on('close', () => { if (P?.conn === conn) { P.net = 'Reconnecting…'; renderP(); setTimeout(dial, 1500); } });
  };
  peer.on('open', dial);
  peer.on('disconnected', () => { P && (P.net = 'Reconnecting…') && renderP(); setTimeout(() => { if (!peer.destroyed) peer.reconnect(); }, 1500); });
  peer.on('error', e => {
    if (!P || P.peer !== peer) return;
    if (e.type === 'peer-unavailable') { P.net = `Looking for game ${code}… (check the code on the big screen)`; renderP(); setTimeout(dial, 3000); }
    else if (['network', 'server-error', 'socket-error', 'socket-closed', 'disconnected'].includes(e.type)) { P.net = 'Reconnecting…'; renderP(); setTimeout(() => connectPlayer(code, name, pid), 3000); }
  });
  document.onkeydown = e => { if (e.key === ' ' && P?.v?.state === 'armed' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) { e.preventDefault(); sendBuzz(); } };
}
function sendBuzz() {
  if (!P?.conn?.open) return;
  P.conn.send({ t: 'buzz' });
  try { navigator.vibrate?.(80); } catch {}
  const b = $('.bigbuzz'); if (b) { b.className = 'bigbuzz'; b.textContent = '…'; }
  P.last = ''; setTimeout(() => { if (P) { P.last = ''; renderP(); } }, 1200);
}
function renderP() {
  if (!P) return;
  const v = P.v;
  $('#pName').textContent = P.name;
  $('#pTeam').textContent = v?.team && v.mode === 'teams' ? v.team.name : '';
  $('#pScore').textContent = v?.team ? fmt(v.team.score) : '';
  $('#pNet').innerHTML = `<span class="dot ${P.net === 'Connected' ? '' : 'off'}"></span>${esc(P.net)}`;
  const body = $('#pBody');
  if (!v) { body.innerHTML = `<div class="info" style="margin:auto">Joining game <b>${esc(P.code)}</b>…</div>`; P.last = ''; return; }
  const key = v.view === 'wager' || v.view === 'final' ? v.view : JSON.stringify(v);
  if (key === P.last) return;
  P.last = key;
  if (v.view === 'pickteam') {
    body.innerHTML = `<h2 style="margin-top:20px">Pick your team</h2><div class="teampick">${v.teams.map(t => `<button data-team="${esc(t.id)}" style="background:${t.color};color:#111">${esc(t.name)}</button>`).join('')}</div>`;
  } else if (v.view === 'wager') {
    body.innerHTML = `<div class="pform"><h2>Final round</h2><p class="info" style="text-align:left">Category: <b>${esc(v.cat)}</b></p>
      <form id="wform" novalidate><label for="wamt">Your wager (0 to ${fmt(v.max)})</label><input id="wamt" type="number" min="0" inputmode="numeric" value="${v.current ?? ''}" ${v.max <= 0 ? 'disabled value="0"' : ''}>
      <p><button class="big" style="width:100%" ${v.max <= 0 ? 'disabled' : ''}>Lock in wager</button></p><p class="small muted" id="wnote">${v.max <= 0 ? 'You need a score above zero to wager, but you can still answer.' : v.current != null ? `Current wager: ${fmt(v.current)}` : ''}</p></form></div>`;
  } else if (v.view === 'final') {
    body.innerHTML = `<div class="pform"><p class="info" style="text-align:left">${esc(v.cat)}</p><h2 style="font-size:22px">${esc(v.clue)}</h2>
      <form id="fform"><label for="fans">Your answer</label><input id="fans" maxlength="200" autocomplete="off" value="${esc(v.current)}">
      <p><button class="big" style="width:100%">Send answer</button></p><p class="small muted" id="fnote">${v.current ? 'Answer sent. You can change it until time is up.' : ''}</p></form></div>`;
  } else if (v.view === 'buzz') {
    const label = { armed: 'BUZZ', won: "YOU'RE UP", out: 'LOCKED', locked: 'WAIT', idle: 'WAIT' }[v.state] || 'WAIT';
    body.innerHTML = `<div class="info">${v.cat ? `<b>${esc(v.cat)}</b>${v.value ? ' · ' + fmt(v.value) : ''}<br>${esc(v.clue)}` : ''}</div>
      <button class="bigbuzz ${v.state === 'armed' ? 'armed' : v.state === 'won' ? 'won' : v.state === 'out' ? 'out' : ''}" ${v.state === 'armed' ? '' : 'aria-disabled="true"'}>${label}</button>
      <div class="info" style="font-size:18px;color:var(--ink)">${esc(v.msg)}</div>`;
  } else {
    body.innerHTML = `<div class="info" style="margin:auto;font-size:20px;color:var(--ink)">${v.cat && v.clue ? `<p class="muted" style="font-size:16px"><b>${esc(v.cat)}</b><br>${esc(v.clue)}</p>` : ''}${esc(v.msg)}${v.rank ? `<p class="code">#${v.rank}</p>` : ''}</div>`;
  }
}

/* ---------- route ---------- */
if (params.get('join') != null) startPlayer(params.get('join').toUpperCase().slice(0, 4));
else if (params.get('host') != null) startHost();
}
