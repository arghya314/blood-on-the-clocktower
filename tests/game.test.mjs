import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRoom, joinRoom, getView, applyAction } from '../docs/game.mjs';

function setup(names = ['Ari', 'Bea', 'Cy', 'Dee']) {
  const { room, token } = createRoom({ code: 'EXAMPLE', name: 'Storyteller', title: 'Friday' });
  const people = names.map(name => {
    const session = joinRoom(room, { name });
    return { name, token: session.token, id: getView(room, session.token).me.id };
  });
  const host = action => applyAction(room, token, action);
  const act = (seat, action) => applyAction(room, seat.token, action);
  const view = seat => getView(room, seat?.token || token);
  const start = () => {
    host({ type: 'phase', phase: 'night' });
    host({ type: 'phase', phase: 'day' });
  };
  return { room, token, people, host, act, view, start };
}

test('role overrides, storyteller notes, tokens and whispers never leak to another seat', () => {
  const { people: [a, b], host, act, token, view } = setup();
  host({ type: 'assign', playerId: a.id, role: 'True A', shownRole: 'Shown A', notes: 'Reminder A' });
  host({ type: 'message', playerId: a.id, text: 'A private cue' });
  act(a, { type: 'message', playerId: b.id, text: 'A replies' });
  assert.equal(view(a).me.role, 'Shown A');
  assert.equal(view(a).messages.length, 2);
  assert.equal(view(a).me.notes, '');
  assert.equal(view().players[0].role, 'True A');
  assert.equal(view().messages[1].playerId, a.id);
  for (const hidden of ['True A', 'Reminder A', token, a.token, b.token]) {
    assert.ok(!JSON.stringify(view(a)).includes(hidden));
  }
  for (const hidden of ['Shown A', 'A private cue', 'A replies']) {
    assert.ok(!JSON.stringify(view(b)).includes(hidden));
  }
  assert.throws(() => act(a, { type: 'assign', playerId: a.id, role: 'X' }), { status: 403 });
});

test('joining, dealing, arranging and removing preserve seat identity', () => {
  const { room, host, people, view } = setup(['Ari', 'Bea']);
  assert.throws(() => joinRoom(room, { name: ' aRI ' }));
  assert.throws(() => getView(room, 'invalid'), { status: 401 });
  assert.throws(() => host({ type: 'deal', roles: ['X'] }));
  host({ type: 'deal', roles: ['X', 'Y'] });
  assert.deepEqual(view().players.map(seat => seat.role).sort(), ['X', 'Y']);
  const original = view(people[0]).me.role;
  host({ type: 'reorder', order: [people[1].id, people[0].id] });
  assert.equal(view().players[0].id, people[1].id);
  assert.equal(view(people[0]).me.role, original);
  host({ type: 'remove', playerId: people[1].id });
  assert.throws(() => view(people[1]), { status: 401 });
  host({ type: 'phase', phase: 'night' });
  assert.throws(() => joinRoom(room, { name: 'Dee' }), { status: 409 });
});

test('night life changes remain hidden until dawn', () => {
  const { host, view, people: [a, b] } = setup();
  host({ type: 'phase', phase: 'night' });
  host({ type: 'life', playerId: a.id, alive: false });
  assert.equal(view().players[0].alive, false);
  assert.equal(view(b).players[0].alive, true);
  assert.ok(!view(b).log.some(line => line.text.includes('dead')));
  host({ type: 'phase', phase: 'day' });
  assert.equal(view(b).players[0].alive, false);
  assert.ok(view(b).log.some(line => line.text === 'Ari is now dead.'));
});

test('vote clock, thresholds, ties, ghost votes and next-day nominations', () => {
  const { host, act, view, start, people: [a, b, c, d] } = setup();
  start();
  host({ type: 'life', playerId: d.id, alive: false });
  act(a, { type: 'nominate', playerId: b.id });
  assert.deepEqual(view().ballot.order, [c.id, d.id, a.id, b.id]);
  assert.equal(view().ballot.threshold, 2);
  act(c, { type: 'vote', yes: true });
  act(d, { type: 'vote', yes: true });
  const ballotId = view().ballot.id;
  host({ type: 'advanceVote', ballotId, currentId: c.id });
  assert.throws(() => host({ type: 'advanceVote', ballotId, currentId: c.id }), { status: 409 });
  assert.throws(() => act(c, { type: 'vote', yes: false }), { status: 409 });
  assert.equal(view().ballot.currentId, d.id);
  host({ type: 'closeBallot' });
  assert.equal(view().players[3].ghostVote, false);
  assert.equal(view().blockId, b.id);
  assert.throws(() => act(a, { type: 'nominate', playerId: d.id }));
  assert.throws(() => act(b, { type: 'nominate', playerId: b.id }));
  act(b, { type: 'nominate', playerId: d.id });
  assert.throws(() => act(a, { type: 'vote', yes: true, ballotId }), { status: 409 });
  assert.throws(() => act(d, { type: 'vote', yes: true }));
  act(a, { type: 'vote', yes: true });
  act(c, { type: 'vote', yes: true });
  host({ type: 'closeBallot' });
  assert.equal(view().blockId, null);
  assert.equal(view().highVotes, 2);
  assert.throws(() => host({ type: 'resolve', execute: true }));
  host({ type: 'nominate', nominatorId: c.id, playerId: a.id });
  for (const seat of [a, b, c]) act(seat, { type: 'vote', yes: true });
  for (let i = 0; i < 4; i++) host({ type: 'advanceVote' });
  assert.equal(view().ballot, null);
  assert.equal(view().blockId, a.id);
  host({ type: 'resolve', execute: true });
  assert.equal(view().day, 2);
  assert.equal(view().phase, 'night');
  assert.equal(view().players[0].alive, false);
  host({ type: 'phase', phase: 'day' });
  act(b, { type: 'nominate', playerId: a.id });
  assert.equal(view().ballot.nomineeId, a.id);
});

test('game result and new game preserve seats and wipe previous private state', () => {
  const { host, view, people: [a] } = setup();
  host({ type: 'assign', playerId: a.id, role: 'Test' });
  host({ type: 'message', playerId: a.id, text: 'Secret' });
  host({ type: 'end', outcome: 'Town wins' });
  assert.equal(view(a).outcome, 'Town wins');
  host({ type: 'reset' });
  assert.equal(view(a).phase, 'lobby');
  assert.equal(view(a).me.id, a.id);
  assert.equal(view(a).me.role, '');
  assert.deepEqual(view(a).messages, []);
});

test('voice links must point to Discord and errors leave state untouched', () => {
  const { host, room, people: [a], view } = setup();
  host({ type: 'discord', url: 'https://discord.gg/meet-123' });
  assert.equal(view(a).discordUrl, 'https://discord.gg/meet-123');
  const before = structuredClone(room);
  assert.throws(() => host({ type: 'discord', url: 'https://example.test' }));
  assert.throws(() => host({ type: 'assign', playerId: a.id, role: 'New', notes: 'x'.repeat(600) }));
  assert.deepEqual(before, room);
});

test('public reference stays independent from the private deal', () => {
  const { room, host, act, view, people: [a, b] } = setup(['Ari', 'Bea']);
  delete room.script; // Earlier rooms have no public reference field.
  assert.deepEqual(view(a).script, []);
  const characters = [{name: 'Bell', ability: 'Hear a number.'}, {name: 'Thorn'}, {name: 'Dune'}];
  host({ type: 'script', characters });
  const reference = view(b).script;
  assert.equal(reference.length, 3);
  assert.equal(reference[0].ability, 'Hear a number.');
  assert.deepEqual(reference[1], { name: 'Thorn', ability: '' });
  host({ type: 'deal', roles: ['Bell', 'Thorn'] });
  host({ type: 'assign', playerId: a.id, role: 'Secret role outside the script' });
  assert.deepEqual(view(a).script, reference);
  assert.deepEqual(view(b).script, reference);
  assert.ok(!JSON.stringify(view(b)).includes('Secret role outside the script'));
  assert.throws(() => act(b, { type: 'script', characters: [] }), { status: 403 });
  assert.throws(() => host({ type: 'script', characters: [{name: 'Bell'}, {name: 'bELL'}] }));
  host({ type: 'phase', phase: 'night' });
  assert.throws(() => host({ type: 'script', characters: [] }), { status: 409 });
  host({ type: 'end', outcome: 'Completed' });
  host({ type: 'reset' });
  assert.deepEqual(view(a).script, reference);
});
