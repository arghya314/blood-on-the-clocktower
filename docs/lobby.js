import { tableFetch } from './transport.js';
import { loadRelay, saveRelay } from './ice.js';

const storageScope = 'blood-on-the-clocktower:' + new URL('./', location.href).pathname;
const sessionKey = storageScope + ':session';
const seatsKey = storageScope + ':seats';
const pauseKey = storageScope + ':lobby';
const roomCode = /^[A-HJ-NP-Z2-9]{6}$/;
const dialog = document.getElementById('botc-dialog');
const content = document.getElementById('botc-dialog-content');
const status = document.getElementById('botc-status');
const resume = document.getElementById('botc-resume');
const resumeButton = document.getElementById('botc-resume-button');
let memorySession = null;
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
function savedSeat(code) {
  const seat = code ? read(seatsKey)?.[code] : null;
  const saved = seat || memorySession || read(sessionKey);
  return saved?.token && roomCode.test(saved.code) && (!code || saved.code === code) ? saved : null;
}
function remember(session) {
  memorySession = { code: session.code, token: session.token };
  const seats = read(seatsKey) || {};
  seats[session.code] = memorySession;
  write(seatsKey, seats);
  return write(sessionKey, memorySession);
}
function forget(code) {
  const seats = read(seatsKey) || {};
  delete seats[code];
  write(seatsKey, seats);
  if (read(sessionKey)?.code === code) write(sessionKey, null);
  if (memorySession?.code === code) memorySession = null;
}
function announce(text) {
  clearTimeout(statusTimer);
  status.textContent = text;
  status.hidden = false;
  statusTimer = setTimeout(() => { status.hidden = true; }, 6000);
}
function clearLaunchParams() {
  const url = new URL(location.href);
  for (const key of ['room','create','voice','discord']) url.searchParams.delete(key);
  const fragment = new URLSearchParams(url.hash.slice(1));
  if (fragment.has('key')) {
    fragment.delete('key');
    url.hash = fragment.toString();
  }
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}
function refreshResume() {
  const saved = savedSeat();
  resume.hidden = !saved;
  document.getElementById('botc-resume-text').textContent = saved ? 'Your last table · ' + saved.code : '';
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
async function restore(saved, attempt) {
  const data = await request('/api/rooms/' + saved.code, { headers: { Authorization: 'Bearer ' + saved.token } });
  if (attempt !== visit) return;
  await enter({ ...saved, view: data.view });
}
async function resumeSeat(saved, invited = false) {
  const attempt = ++visit;
  resumeButton.disabled = true;
  try { await restore(saved, attempt); }
  catch (error) {
    if (attempt !== visit) return;
    if ([401, 403].includes(error.status)) {
      forget(saved.code);
      if (invited) showDialog('join', { code: saved.code });
    }
    announce(error.message);
    refreshResume();
  } finally { resumeButton.disabled = false; }
}
const fieldName = '<label>Your name<input id="botc-name" name="name" maxlength="32" autocomplete="nickname" placeholder="Name at the table" required></label>';
const formError = '<p class="botc-form-error" role="alert" hidden></p>';
const forms = {
  create: '<h2 id="botc-lobby-dialog-title">Create a table</h2><p>Your browser hosts this table. Keep the tab open while your friends play. You’ll get an invite to share.</p><form data-mode="create">'+
    fieldName+'<label>Table name<input name="title" maxlength="64" placeholder="Town Square"></label>'+
    '<label><span class="botc-field-label">Discord link <small>(optional)</small></span><input name="discordUrl" type="url" maxlength="180" autocomplete="off" placeholder="Invite or voice channel link"></label>'+
    formError+'<button class="botc-lobby-btn botc-lobby-btn-gold botc-form-button" type="submit">Create table</button></form>',
  join: '<h2 id="botc-lobby-dialog-title">Join a table</h2><p>Enter the six-character code while your Storyteller has the table open.</p><form data-mode="join">'+
    '<label>Room code<input id="botc-code" name="code" minlength="6" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Room code" required></label>'+
    fieldName+formError+'<button class="botc-lobby-btn botc-lobby-btn-rose botc-form-button" type="submit">Join table</button></form>',
  guide: '<h2 id="botc-lobby-dialog-title">How to play</h2>'+
    '<ol class="botc-help-steps"><li><strong>Gather your group.</strong> One friend creates a table as Storyteller and shares the invite. Everyone else joins from their own browser.</li>'+
    '<li><strong>Prepare the night.</strong> The Storyteller brings a script, deals characters, and sends private information. Each player can reveal their own character at their seat.</li>'+
    '<li><strong>Meet in the square.</strong> Join the table’s voice or video call, make nominations, and vote. The Storyteller runs character abilities and announces the outcome.</li></ol>'+
    '<p><strong>Returning to a seat?</strong> Reopen the table in the same browser on the same device. The Storyteller’s browser keeps the game record. Clearing its site data removes that copy.</p>'+
    '<p class="botc-setup-links"><a href="https://script.bloodontheclocktower.com/" target="_blank" rel="noopener noreferrer">Build or export a script in the official Blood on the Clocktower script tool</a></p>'+
    '<div class="botc-help-links"><button class="botc-help-link" type="button" data-open="voice">Voice and video</button><button class="botc-help-link" type="button" data-open="relay">Connection settings</button></div>',
  voice: '<h2 id="botc-lobby-dialog-title">Voice and video</h2>'+
    '<h3>Call at the table</h3><p>Join the call inside your table and allow access to your microphone when prompted. Turn on your camera if you want the group to see you.</p>'+
    '<h3>Use Discord</h3><p>The Storyteller can add a Discord channel link or server invite when creating the table. Use <em>Open Discord</em> from the table and join your group’s call there.</p>',
  relay: '<h2 id="botc-lobby-dialog-title">Connection settings</h2>'+
    '<p>Most tables connect automatically. If your network blocks direct connections and you have your own TURN relay, enter its settings for this tab.</p>'+
    '<form data-mode="relay" autocomplete="off"><label>TURN server address<input name="url" type="text" placeholder="turns:relay.example.org:5349" required autocapitalize="none" spellcheck="false"></label>'+
    '<label>Relay username<input name="username" type="text" autocapitalize="none" spellcheck="false"></label>'+
    '<label>Relay password<input name="credential" type="password" autocomplete="off"></label>'+formError+
    '<button class="botc-lobby-btn botc-lobby-btn-gold botc-form-button" type="submit">Save settings</button>'+
    '<button class="botc-help-link botc-clear-relay" type="submit" value="clear" formnovalidate hidden>Clear saved relay</button></form>'
};
function showDialog(mode, { code = '', voice = '' } = {}) {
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
  const codeInput = content.querySelector('[name="code"]');
  if (codeInput) {
    codeInput.value = code;
    codeInput.addEventListener('input', () => { codeInput.value = codeInput.value.toUpperCase(); codeInput.setCustomValidity(''); });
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
  if (!create && !roomCode.test(code)) {
    form.elements.code.setCustomValidity('Enter a six-character room code from your Storyteller.');
    form.elements.code.reportValidity();
    return;
  }
  const label = submit.textContent;
  submit.textContent = create ? 'Opening table…' : 'Joining table…';
  submit.disabled = pending = true;
  errorBox.hidden = true;
  try {
    const existing = !create && savedSeat(code);
    if (existing) {
      try { await restore(existing, visit); return; }
      catch (error) {
        if (![401,403].includes(error.status)) throw error;
        forget(code);
      }
    }
    const session = await request(create ? '/api/rooms' : '/api/rooms/' + code + '/join', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(create ? { name, title: data.get('title').trim(), discordUrl: data.get('discordUrl').trim() } : { name })
    });
    await enter(session);
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    submit.textContent = label;
    submit.disabled = pending = false;
  }
});
resumeButton.addEventListener('click', () => {
  const saved = savedSeat();
  if (saved) resumeSeat(saved);
});
window.addEventListener('blood-on-the-clocktower:leave', () => {
  visit++;
  clearLaunchParams();
  write(pauseKey, savedSeat()?.code || null, true);
  document.title = 'Blood on the Clocktower · The town square';
  refreshResume();
  window.scrollTo(0, 0);
  resumeButton.focus({ preventScroll: true });
});
function boot() {
  refreshResume();
  const params = new URLSearchParams(location.search);
  const invite = params.get('room');
  const create = params.get('create') === '1';
  if (invite !== null || create) clearLaunchParams();
  if (invite !== null) {
    const code = invite.trim().toUpperCase();
    const saved = roomCode.test(code) ? savedSeat(code) : null;
    if (saved) resumeSeat(saved, true);
    else showDialog('join', { code: roomCode.test(code) ? code : '' });
  } else if (create) {
    showDialog('create', { voice: params.get('voice') || params.get('discord') || '' });
  } else {
    const saved = savedSeat();
    if (saved && read(pauseKey, true) !== saved.code) resumeSeat(saved);
  }
}
boot();
