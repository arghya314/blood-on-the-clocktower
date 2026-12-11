import { isCallSeatHash, renderCallSeat } from './call-seat.js';
import { isRoomCode, tableFetch } from './transport.js';
import { loadRelay, saveRelay } from './ice.js';

const storageScope = 'blood-on-the-clocktower:' + new URL('./', location.href).pathname;
const legacySessionKey = storageScope + ':session';
const legacySeatsKey = storageScope + ':seats';
const tabSeatKey = storageScope + ':active-seat';
const recoveryPrefix = storageScope + ':recovery:';
const pauseKey = storageScope + ':lobby';
const dialog = document.getElementById('botc-dialog');
const content = document.getElementById('botc-dialog-content');
const status = document.getElementById('botc-status');
const resume = document.getElementById('botc-resume');
const resumeButton = document.getElementById('botc-resume-button');
const seatSelect = document.createElement('select');
seatSelect.id = 'botc-saved-seat';
seatSelect.setAttribute('aria-label','Saved seat to resume');
seatSelect.hidden = true;
resumeButton.before(seatSelect);
let memorySession = null;
let displayedSeats = [];
let inviteSeats = [];
let pending = false;
let statusTimer = null;
let visit = 0;

function read(key, tab = false) {
  try { return JSON.parse((tab ? sessionStorage : localStorage).getItem(key)); }
  catch { return null; }
}
function write(key, value, tab = false) {
  try {
    const storage = tab ? sessionStorage : localStorage;
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
    return true;
  } catch { return false; }
}
function validSeat(seat) {
  return seat && typeof seat.token === 'string' && isRoomCode(seat.code);
}
function activeSeat() {
  const seat = memorySession || read(tabSeatKey, true);
  return validSeat(seat) ? seat : null;
}
function recoveryKey(seat) {
  return recoveryPrefix + seat.code + ':' + seat.id;
}
function legacySeat(seat) {
  if (!validSeat(seat)) return null;
  // Older versions saved just a code and token. Label their existing host seat
  // using the matching local host record without opening a second host session.
  const hostKey = 'blood-on-the-clocktower.p2p.v1:' + new URL('./', location.href).pathname + ':host:' + seat.code;
  const room = read(hostKey)?.room;
  if (room?.host?.token === seat.token) return { ...seat, id: 'host', name: room.host.name, title: room.title, isHost: true };
  return seat;
}
function savedSeats(code = '') {
  const byToken = new Map();
  function add(seat) {
    if (validSeat(seat) && (!code || seat.code === code)) byToken.set(seat.token, seat);
  }
  const old = read(legacySeatsKey) || {};
  for (const seat of [read(legacySessionKey), ...Object.values(old)]) {
    if (validSeat(seat) && (!code || seat.code === code)) add(legacySeat(seat));
  }
  try {
    const prefix = recoveryPrefix + (code ? code + ':' : '');
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) add(read(key));
    }
  } catch { /* The tab-local copy still works when storage is restricted. */ }
  add(activeSeat());
  return Array.from(byToken.values()).sort((a,b) => (b.at || 0) - (a.at || 0));
}
function remember(session) {
  const me = session.view.me;
  memorySession = {code:session.code, token:session.token, id:me.id, name:me.name, isHost:me.isHost,
    title:session.view.title, viaRelay:session.viaRelay, at:Date.now()};
  const tabSaved = write(tabSeatKey, memorySession, true);
  const durable = write(recoveryKey(memorySession), memorySession);
  return tabSaved || durable;
}
function forget(seat) {
  if (seat.id) write(recoveryKey(seat), null);
  const old = read(legacySeatsKey) || {};
  if (old[seat.code]?.token === seat.token) {
    delete old[seat.code];
    write(legacySeatsKey, old);
  }
  if (read(legacySessionKey)?.token === seat.token) write(legacySessionKey, null);
  if (read(tabSeatKey, true)?.token === seat.token) write(tabSeatKey, null, true);
  if (memorySession?.token === seat.token) memorySession = null;
}
function resumeLabel(seat) {
  return seat?.isHost ? 'Resume as Storyteller' : seat?.name ? 'Resume as ' + seat.name : 'Resume saved seat';
}
function announce(text) {
  clearTimeout(statusTimer);
  status.textContent = text;
  status.hidden = false;
  statusTimer = setTimeout(() => { status.hidden = true; }, 6000);
}
function clearLaunchParams() {
  const url = new URL(location.href);
  for (const key of ['room','create','voice','discord','relay']) url.searchParams.delete(key);
  const fragment = new URLSearchParams(url.hash.slice(1));
  if (fragment.has('key')) {
    fragment.delete('key');
    url.hash = fragment.toString();
  }
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}
function refreshResume(preferCurrent = false) {
  const previous = (preferCurrent && activeSeat()?.token) || displayedSeats[seatSelect.selectedIndex]?.token || activeSeat()?.token;
  displayedSeats = savedSeats();
  resume.hidden = !displayedSeats.length;
  seatSelect.replaceChildren();
  if (!displayedSeats.length) return;
  for (const [index, seat] of displayedSeats.entries()) {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = (seat.title || 'Table') + ' · ' + seat.code + ' · ' + (seat.isHost ? 'Storyteller' : seat.name || 'Saved seat');
    seatSelect.append(option);
  }
  const index = displayedSeats.findIndex(s => s.token === previous);
  seatSelect.selectedIndex = index < 0 ? 0 : index;
  seatSelect.hidden = displayedSeats.length < 2;
  updateResumeLabel();
}
function updateResumeLabel() {
  const selected = displayedSeats[seatSelect.selectedIndex];
  if (!selected) return;
  document.getElementById('botc-resume-text').textContent = displayedSeats.length === 1
    ? (selected.title || 'Saved table') + ' · ' + selected.code : 'Saved seats on this browser';
  resumeButton.textContent = resumeLabel(selected);
}
function showInviteSeats(code) {
  const group = content.querySelector('.botc-invite-seats');
  if (!group) return;
  inviteSeats = isRoomCode(code) ? savedSeats(code) : [];
  group.replaceChildren();
  group.hidden = !inviteSeats.length;
  if (!inviteSeats.length) return;
  const title = document.createElement('p');
  title.textContent = 'Already have a seat?';
  group.append(title);
  for (const [index, seat] of inviteSeats.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'botc-help-link';
    button.dataset.resumeSeat = String(index);
    button.textContent = resumeLabel(seat);
    group.append(button);
  }
}
async function request(path, options) {
  let response;
  try { response = await tableFetch(path, options); }
  catch { throw new Error('The table could not be reached. Check your connection and try again.'); }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error || 'The table could not be reached. Try again shortly.');
    error.status = response.status;
    throw error;
  }
  if (!body.view) throw new Error('The table returned an incomplete response. Please try again.');
  return body;
}
async function enter(session) {
  const { startRoom } = await import('./room.js');
  const persisted = remember(session);
  write(pauseKey, null, true);
  clearLaunchParams();
  if (dialog.open) dialog.close();
  status.hidden = true;
  startRoom(session);
  window.scrollTo(0, 0);
  if (!persisted) announce('Your browser could not save this seat. Keep this tab open during the game.');
}
async function restore(saved, attempt, viaRelay) {
  const data = await request('/api/rooms/' + saved.code, {
    headers: { Authorization: 'Bearer ' + saved.token },
    ...(typeof viaRelay === 'boolean' ? { relayTable: viaRelay } : {})
  });
  if (attempt !== visit) return;
  await enter({ ...saved, viaRelay, view: data.view });
}
async function resumeSeat(saved, viaRelay=saved.viaRelay) {
  if (pending) return;
  const attempt = ++visit;
  pending = true;
  resumeButton.disabled = true;
  try { await restore(saved, attempt, viaRelay); }
  catch (error) {
    if (attempt !== visit) return;
    if ([401, 403].includes(error.status)) {
      forget(saved);
      showInviteSeats(saved.code);
    }
    const errorBox = dialog.open && content.querySelector('[role="alert"]');
    if (errorBox) { errorBox.textContent = error.message; errorBox.hidden = false; }
    else announce(error.message);
    refreshResume();
  } finally { pending = false; resumeButton.disabled = false; }
}
const fieldName = '<label>Your name<input id="botc-name" name="name" maxlength="32" autocomplete="nickname" placeholder="Name at the table" required></label>';
const formError = '<p class="botc-form-error" role="alert" hidden></p>';
const forms = {
  create: '<h2 id="botc-lobby-dialog-title">Create a table</h2><p>Your browser hosts this table. Keep this tab open and your device awake while your friends play.</p><form data-mode="create">'+
    fieldName+'<label>Table name<input name="title" maxlength="64" placeholder="Town Square"></label>'+
    '<label><span class="botc-field-label">Discord link <small>(optional)</small></span><input name="discordUrl" type="url" maxlength="180" autocomplete="off" placeholder="Invite or voice channel link"></label>'+
    '<label class="botc-call-option"><input type="checkbox" name="relayTable" aria-label="Use a free relay for live code joins"><span>Use a free relay for live code joins<small>Get a code starting with 1. Friends enter the code and their name to play through a public relay.</small></span></label>'+
    '<label class="botc-call-option"><input type="checkbox" name="callOnlyTable"><span>Seat everyone by group call<small>Send private character links and count votes for players on your call.</small></span></label>'+
    formError+'<button class="botc-lobby-btn botc-lobby-btn-gold botc-form-button" type="submit">Create table</button></form>',
  join: '<h2 id="botc-lobby-dialog-title">Join a live table</h2><p>Enter the six-character room code from your Storyteller and your name.</p><form data-mode="join">'+
    '<label>Room code<input id="botc-code" name="code" minlength="6" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Room code" required></label>'+
    fieldName+'<p class="botc-relay-notice" data-code-relay hidden>Codes starting with 1 connect through a free public relay when you join.</p>'+
    '<label class="botc-call-option" data-join-relay><input type="checkbox" name="relayTable" aria-label="Use the free relay"><span>Use the free relay<small>Choose this if your Storyteller enabled relay joins for this table.</small></span></label>'+
    formError+'<button class="botc-lobby-btn botc-lobby-btn-rose botc-form-button" type="submit">Join table</button>'+
    '<button class="botc-help-link botc-relay-retry" type="button" data-retry-relay hidden>Retry through free relay</button></form><div class="botc-invite-seats" hidden></div>',
  guide: '<h2 id="botc-lobby-dialog-title">How to play</h2>'+
    '<ol class="botc-help-steps"><li><strong>Gather your group.</strong> One friend creates a table as Storyteller. Friends select <em>Join with code</em> and enter the room code and their name. They can also open the live invite. To try a player seat yourself, open the invite in a second tab.</li>'+
    '<li><strong>Prepare the night.</strong> The Storyteller brings a script, deals characters, and sends private information. Each player can reveal their own character at their seat.</li>'+
    '<li><strong>Meet in the square.</strong> Talk with your group on Discord. Use the table to nominate and vote. The Storyteller runs character abilities and announces the outcome.</li></ol>'+
    '<p><strong>Returning to a seat?</strong> Reopen the table in the same browser on the same device. The Storyteller’s browser keeps the game record. Clearing its site data removes that copy.</p>'+
    '<p class="botc-setup-links"><a href="https://script.bloodontheclocktower.com/" target="_blank" rel="noopener noreferrer">Build or export a script in the official Blood on the Clocktower script tool</a></p>'+
    '<div class="botc-help-links"><button class="botc-help-link" type="button" data-open="voice">Discord voice and video</button><button class="botc-help-link" type="button" data-open="relay">Connection settings</button></div>',
  voice: '<h2 id="botc-lobby-dialog-title">Discord voice and video</h2>'+
    '<p>Gather in a Discord voice channel for game chat. You can turn on your camera in Discord and keep the tabletop open in your browser.</p>'+
    '<h3>Link your channel</h3><p>The Storyteller can paste a Discord channel link or server invite when creating the table or later in <em>Table settings</em>. Players can then select <em>Open Discord</em> from the table.</p>',
  relay: '<h2 id="botc-lobby-dialog-title">Connection settings</h2>'+
    '<p>For a direct table connection, you can enter your own TURN relay here. The free relay option in Create table and Join with code works without TURN credentials.</p>'+
    '<form data-mode="relay" autocomplete="off"><label>TURN server address<input name="url" type="text" placeholder="turns:relay.example.org:5349" required autocapitalize="none" spellcheck="false"></label>'+
    '<label>Relay username<input name="username" type="text" autocapitalize="none" spellcheck="false"></label>'+
    '<label>Relay password<input name="credential" type="password" autocomplete="off"></label>'+formError+
    '<button class="botc-lobby-btn botc-lobby-btn-gold botc-form-button" type="submit">Save settings</button>'+
    '<button class="botc-help-link botc-clear-relay" type="submit" value="clear" formnovalidate hidden>Clear saved relay</button></form>'
};
function usesJoinRelay(form) {
  return form.elements.code.value.trim().startsWith('1') || form.elements.relayTable.checked;
}
function displayJoinMode(form) {
  const byCode=form.elements.code.value.trim().startsWith('1');
  form.querySelector('[data-code-relay]').hidden=!byCode;
  form.querySelector('[data-join-relay]').hidden=byCode;
  form.elements.relayTable.disabled=byCode;
  form.querySelector('button[type="submit"]').textContent=!byCode && form.elements.relayTable.checked ? 'Join through free relay' : 'Join table';
  form.querySelector('[data-retry-relay]').hidden=true;
}
function showDialog(mode, { code = '', voice = '', relay = false } = {}) {
  if (!forms[mode] || pending) return;
  visit++;
  content.innerHTML = forms[mode];
  if (mode === 'relay') {
    const saved = loadRelay();
    if (saved) {
      const fields = content.querySelector('form').elements;
      fields.url.value = saved.url;
      fields.username.value = saved.username;
      fields.credential.value = saved.credential;
      content.querySelector('.botc-clear-relay').hidden = false;
    }
  }
  if (mode === 'create') {
    const form=content.querySelector('form');
    form.addEventListener('change', event => {
      if (!event.target.checked) return;
      if (event.target === form.elements.callOnlyTable) form.elements.relayTable.checked=false;
      if (event.target === form.elements.relayTable) form.elements.callOnlyTable.checked=false;
    });
  }
  const codeInput = content.querySelector('[name="code"]');
  if (codeInput) {
    const form=codeInput.form;
    codeInput.value = code;
    form.elements.relayTable.checked=relay;
    displayJoinMode(form);
    form.elements.relayTable.addEventListener('change',()=>displayJoinMode(form));
    codeInput.addEventListener('paste',e=>{
      const pasted=e.clipboardData?.getData('text')?.trim().toUpperCase();
      if(!pasted || !isRoomCode(pasted)) return;
      e.preventDefault(); codeInput.value=pasted; codeInput.dispatchEvent(new Event('input',{bubbles:true}));
    });
    form.querySelector('[data-retry-relay]').addEventListener('click',()=>{
      form.elements.relayTable.checked=true; displayJoinMode(form); form.requestSubmit();
    });
    showInviteSeats(code);
    codeInput.addEventListener('input', () => {
      codeInput.value = codeInput.value.toUpperCase();
      codeInput.setCustomValidity('');
      displayJoinMode(form);
      showInviteSeats(codeInput.value.trim());
    });
  }
  const discord = content.querySelector('[name="discordUrl"]');
  if (discord && voice) discord.value = voice;
  if (!dialog.open) dialog.showModal();
  const focus = codeInput && !code ? codeInput : content.querySelector('input[name="name"], input[name="url"]');
  if (focus) focus.focus({ preventScroll: true });
}
document.addEventListener('click', event => {
  const target = event.target.closest('[data-open]');
  if (target) showDialog(target.dataset.open);
});
document.getElementById('botc-close').addEventListener('click', () => { if (!pending) dialog.close(); });
dialog.addEventListener('close', () => {
  if (!dialog.open && content.querySelector('form[data-mode="relay"]')) content.replaceChildren();
});
dialog.addEventListener('cancel', event => { if (pending) event.preventDefault(); });
dialog.addEventListener('click', event => {
  if (event.target !== dialog || pending) return;
  const rect = dialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
});
content.addEventListener('submit', async event => {
  event.preventDefault();
  if (pending) return;
  const form = event.target;
  const submit = form.querySelector('button[type="submit"]');
  const errorBox = form.querySelector('[role="alert"]');
  const data = new FormData(form);
  if (form.dataset.mode === 'relay') {
    const clear = event.submitter?.value === 'clear';
    try {
      saveRelay(clear ? null : {
        url: data.get('url').trim(),
        username: data.get('username'),
        credential: data.get('credential')
      });
      dialog.close();
      announce((clear ? 'Relay cleared.' : 'Relay saved for this tab.') + ' New connections use these settings. You may need to reload your current table.');
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    }
    return;
  }
  const name = data.get('name').trim();
  const code = String(data.get('code') || '').trim().toUpperCase();
  const create = form.dataset.mode === 'create';
  const viaRelay = create ? data.has('relayTable') && !data.has('callOnlyTable') : usesJoinRelay(form);
  if (!create && !isRoomCode(code)) {
    form.elements.code.setCustomValidity('Enter a six-character room code from your Storyteller.');
    form.elements.code.reportValidity();
    return;
  }
  const label = submit.textContent;
  submit.textContent = create ? 'Opening table…' : 'Joining table…';
  submit.disabled = pending = true;
  errorBox.hidden = true;
  try {
    const session = await request(create ? '/api/rooms' : '/api/rooms/' + code + '/join', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(create ? { name, title: data.get('title').trim(), discordUrl: data.get('discordUrl').trim(), callOnlyTable: data.has('callOnlyTable'), relayTable:viaRelay } : { name, relayTable:viaRelay })
    });
    await enter({ ...session, viaRelay });
  } catch (error) {
    let message = error.message;
    if (create && error.status === 503 && !data.has('callOnlyTable')) {
      message += viaRelay ? ' You can also host with “Seat everyone by group call”.' : ' You can also select “Use a free relay for live code joins” or seat everyone by group call.';
    }
    if (!create && !viaRelay && (error.status >= 500 || error.status === 404)) {
      form.querySelector('[data-retry-relay]').hidden=false;
      message += ' If the Storyteller enabled the free relay, you can retry here.';
    }
    errorBox.textContent = message;
    errorBox.hidden = false;
  } finally {
    submit.textContent = label;
    submit.disabled = pending = false;
  }
});
seatSelect.addEventListener('change', updateResumeLabel);
resumeButton.addEventListener('click', () => {
  const saved = displayedSeats[seatSelect.selectedIndex];
  if (saved && !pending) resumeSeat(saved);
});
content.addEventListener('click', event => {
  const choice = event.target.closest('[data-resume-seat]');
  const saved = choice && inviteSeats[Number(choice.dataset.resumeSeat)];
  if (saved && !pending) resumeSeat(saved, usesJoinRelay(content.querySelector('form[data-mode="join"]')));
});
window.addEventListener('storage', event => {
  if (isCallSeatHash(location.hash)) return;
  if (!event.key || event.key.startsWith(recoveryPrefix)) {
    refreshResume();
    const code = content.querySelector('input[name="code"]')?.value;
    if (code) showInviteSeats(code);
  }
});
window.addEventListener('blood-on-the-clocktower:leave', () => {
  visit++;
  clearLaunchParams();
  write(pauseKey, activeSeat()?.code || null, true);
  document.title = 'Blood on the Clocktower · The town square';
  refreshResume(true);
  window.scrollTo(0, 0);
  resumeButton.focus({ preventScroll: true });
});
function boot() {
  if (isCallSeatHash(location.hash)) {
    renderCallSeat(location.hash);
    return;
  }
  refreshResume();
  const params = new URLSearchParams(location.search);
  const invite = params.get('room');
  const create = params.get('create') === '1';
  if (create && invite === null) clearLaunchParams();
  if (invite !== null) {
    const code = invite.trim().toUpperCase();
    showDialog('join', { code: isRoomCode(code) ? code : '', relay: params.get('relay') === '1' });
  } else if (create) {
    showDialog('create', { voice: params.get('voice') || params.get('discord') || '' });
  } else {
    const saved = activeSeat();
    // New tabs can inherit an opener's sessionStorage. Only an actual reload
    // restores a seat automatically. A new navigation offers explicit recovery.
    const reload = performance.getEntriesByType('navigation')[0]?.type === 'reload';
    if (reload && saved && read(pauseKey, true) !== saved.code) resumeSeat(saved);
  }
}
window.addEventListener('hashchange', event => {
  if (isCallSeatHash(new URL(event.oldURL).hash) || isCallSeatHash(new URL(event.newURL).hash)) location.reload();
});
boot();
