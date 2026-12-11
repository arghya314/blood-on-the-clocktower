const fragmentName = 'seat';
const phases = ['lobby', 'night', 'day', 'ended'];
const snapshotError = 'Copy the full link from the original message, including the part after #seat=. If it still will not open, ask your Storyteller for a fresh private link.';

function validSeat(seat) {
  return seat && seat.v === 1 &&
    typeof seat.name === 'string' && seat.name.trim().length > 0 && seat.name.length <= 32 &&
    typeof seat.role === 'string' && seat.role.length <= 80 &&
    (typeof seat.alive === 'boolean' || seat.alive === null) &&
    phases.includes(seat.phase) && Number.isSafeInteger(seat.day) && seat.day >= 0 &&
    Number.isSafeInteger(seat.issued) && seat.issued > 0 && seat.issued <= 8640000000000000;
}

export function callSeatLink(hostView, player, pageUrl = location.href) {
  const seat = hostView?.players?.find(member => member.id === player?.id);
  if (!hostView?.me?.isHost || !seat) throw new Error('Choose a player at your table.');
  // Keep this allowlist separate from the Storyteller’s private player object.
  const snapshot = {
    v: 1,
    name: seat.name,
    role: seat.shownRole || seat.role || '',
    alive: hostView.phase === 'night' ? seat.publicAlive ?? null : seat.alive,
    phase: hostView.phase,
    day: hostView.day,
    issued: Date.now()
  };
  if (!validSeat(snapshot)) throw new Error('Refresh the table before copying a private seat link.');
  const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
  const encoded = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const url = new URL('./seat.html', pageUrl);
  url.hash = fragmentName + '=' + encoded;
  return url.href;
}

export function isCallSeatHash(hash) {
  return new URLSearchParams(hash.slice(1)).has(fragmentName);
}

export function readCallSeat(hash) {
  const encoded = new URLSearchParams(hash.slice(1)).get(fragmentName);
  if (!encoded || encoded.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error(snapshotError);
  try {
    const bytes = Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), ch => ch.charCodeAt(0));
    const seat = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
    if (validSeat(seat)) return seat;
  } catch { /* Show the same recovery instructions for damaged or outdated links. */ }
  throw new Error(snapshotError);
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function renderCallSeat(hash) {
  if (!document.getElementById('call-seat-styles')) {
    const stylesheet = document.createElement('link');
    stylesheet.id = 'call-seat-styles';
    stylesheet.rel = 'stylesheet';
    stylesheet.href = new URL('./call-seat.css', import.meta.url).href;
    document.head.append(stylesheet);
  }
  document.title = 'Private seat · Blood on the Clocktower';
  const nav = document.querySelector('.botc-header nav');
  if (nav) nav.hidden = true;
  const root = document.getElementById('private-seat') || document.getElementById('lobby');
  const card = element('article', null, 'call-seat-card');
  card.append(element('p', 'Private seat', 'call-seat-label'));
  root.replaceChildren(card);
  root.className = 'call-seat-page';
  let seat;
  try { seat = readCallSeat(hash); }
  catch {
    card.append(element('h1', 'Ask for a new seat link'), element('p', snapshotError));
    return;
  }

  const phaseLabel = {lobby: 'Gathering', night: 'Night ' + seat.day, day: 'Day ' + seat.day, ended: 'Game over'}[seat.phase];
  const lifeLabel = seat.alive === null ? 'Life status updates at dawn' : seat.alive ? 'Alive' : 'Dead';
  card.append(element('h1', seat.name), element('p', phaseLabel + ' · ' + lifeLabel, 'call-seat-status'));

  const character = element('div', null, 'call-seat-character');
  const role = element('p', null, 'call-seat-role');
  role.id = 'call-seat-role';
  role.hidden = true;
  const reveal = element('button', 'Reveal my character', 'botc-lobby-btn botc-lobby-btn-gold');
  reveal.type = 'button';
  reveal.setAttribute('aria-controls', role.id);
  reveal.setAttribute('aria-expanded', 'false');
  function setRevealed(show) {
    role.textContent = show ? seat.role || 'Your character has not been assigned yet.' : '';
    role.hidden = !show;
    reveal.textContent = show ? 'Hide my character' : 'Reveal my character';
    reveal.setAttribute('aria-expanded', String(show));
  }
  reveal.addEventListener('click', () => setRevealed(role.hidden));
  const hideWhenAway = () => { if (document.hidden) setRevealed(false); };
  document.addEventListener('visibilitychange', hideWhenAway);
  character.append(element('h2', 'Your character'), role, reveal);
  const stamp = new Date(seat.issued);
  const time = element('time', 'Shared ' + stamp.toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'}));
  time.dateTime = stamp.toISOString();
  card.append(character, element('p', 'This is a snapshot. Ask the Storyteller for a fresh link after a change. Nominate and vote on your group call.'), time);
  return () => document.removeEventListener('visibilitychange', hideWhenAway);
}
