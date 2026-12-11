import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRoom, getView, applyAction, joinRoom } from '../docs/game.mjs';
import { callSeatLink, readCallSeat, isCallSeatHash, renderCallSeat } from '../docs/call-seat.js';

const page = 'https://example.github.io/table/index.html?room=ABC234#key=private-host-key';
function game() {
  const {room, token} = createRoom({name:'Storyteller', title:'Private game', code:'ABC234'});
  const guest = joinRoom(room, {name:'अदिति ♢'});
  const id = getView(room, guest.token).me.id;
  const act = action => applyAction(room, token, action);
  act({type:'assign', playerId:id, role:'Hidden character', shownRole:'Displayed character', notes:'Storyteller secret'});
  const host = () => getView(room, token);
  const link = () => new URL(callSeatLink(host(), host().players[0], page));
  return {room,token,guest,id,act,host,link};
}

test('seat link uses a fragment and carries only the intended player-visible fields', () => {
  const {link, room, token, guest, id, act, host} = game();
  joinRoom(room, {name:'Other player'});
  const other = host().players[1];
  act({type:'assign', playerId:other.id, role:'Other character'});
  const url = link();
  assert.equal(url.origin+url.pathname, 'https://example.github.io/table/seat.html');
  assert.equal(url.search, '');
  assert.ok(isCallSeatHash(url.hash));
  const encoded = new URLSearchParams(url.hash.slice(1)).get('seat');
  const raw = Buffer.from(encoded, 'base64url').toString('utf8');
  const payload = JSON.parse(raw);
  assert.deepEqual(Object.keys(payload).sort(), ['alive','day','issued','name','phase','role','v']);
  assert.equal(payload.name, 'अदिति ♢');
  assert.equal(payload.role, getView(room, guest.token).me.role);
  assert.equal(payload.role, 'Displayed character');
  for (const secret of [token, guest.token, id, 'ABC234','private-host-key','Other character','Hidden character','Other player','Storyteller secret']) {
    assert.ok(!raw.includes(secret));
  }
  act({type:'assign', playerId:id, role:'New visible character'});
  assert.equal(readCallSeat(link().hash).role, 'New visible character');
  assert.equal(readCallSeat(url.hash).role, 'Displayed character');
});

test('night life changes remain private until dawn in seat links', () => {
  const {act, link, id} = game();
  act({type:'phase', phase:'night'});
  act({type:'life', playerId:id, alive:false});
  assert.equal(readCallSeat(link().hash).alive, true);
  act({type:'phase', phase:'day'});
  const view = readCallSeat(link().hash);
  assert.equal(view.phase, 'day');
  assert.equal(view.day, 1);
  assert.equal(view.alive, false);
});

test('damaged snapshot opens its recovery message without treating it as a live invite', () => {
  assert.ok(!isCallSeatHash('#key=abc'));
  for (const hash of ['#seat=', '#seat=invalid', '#seat='+'A'.repeat(4000)]) {
    assert.ok(isCallSeatHash(hash));
    assert.throws(() => readCallSeat(hash), /fresh private link/);
  }
});

test('private seat page stays on its recovery screen when a chat strips the fragment', () => {
  const html = readFileSync(new URL('../docs/seat.html', import.meta.url), 'utf8');
  assert.match(html, /id="private-seat"/);
  assert.match(html, /Copy the entire private link/);
  assert.match(html, /src="\.\/seat-page\.js"/);
  assert.doesNotMatch(html, /lobby\.js|room\.js|peerjs/);
  const missing = new URL(game().link());
  missing.hash = '';
  assert.equal(missing.pathname, '/table/seat.html');
  assert.throws(() => readCallSeat(missing.hash), /full link/);
});

test('previous root-path private links still use the same fragment and character', () => {
  const oldLink = new URL('./', page);
  oldLink.hash = game().link().hash;
  assert.equal(oldLink.pathname, '/table/');
  assert.ok(isCallSeatHash(oldLink.hash));
  assert.equal(readCallSeat(oldLink.hash).role, 'Displayed character');
});

test('the role is concealed when opened, on request, and on switching away', () => {
  const {link} = game();
  const elements = [];
  function element(tag) {
    const el = {tag, events:{}, children:[], attrs:{}, textContent:'',
      append(...items){this.children.push(...items);}, replaceChildren(...items){this.children=items;},
      addEventListener(name, fn){this.events[name]=fn;}, setAttribute(name, text){this.attrs[name]=text;}};
    elements.push(el);
    return el;
  }
  const doc = element('document');
  const lobby = element('main'), nav = element('nav');
  Object.assign(doc, {head:element('head'), hidden:false, createElement:element, querySelector:()=>nav, getElementById:()=>lobby});
  const previous = globalThis.document;
  try {
    globalThis.document=doc;
    renderCallSeat(link().hash);
    const btn = elements.find(el => el.tag==='button'), role=elements.find(el=>el.id==='call-seat-role');
    assert.equal(role.textContent, '');
    assert.equal(role.hidden, true);
    btn.events.click();
    assert.equal(role.textContent, 'Displayed character');
    btn.events.click();
    assert.equal(role.hidden, true);
    btn.events.click();
    doc.hidden=true;
    doc.events.visibilitychange();
    assert.equal(role.textContent, '');
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});
