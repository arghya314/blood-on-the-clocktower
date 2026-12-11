import {applyAction, createRoom, getView, joinRoom, GameError} from './game.mjs';
import {iceConfiguration} from './ice.js';

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const codePattern = /^[A-Z2-9]{6}$/;
const tokenPattern = /^[a-f0-9]{64}$/;
const noncePattern = /^[a-zA-Z0-9_-]{16,96}$/;
const encoder = new TextEncoder();
const PROTOCOL = 'blood-on-the-clocktower-v1';
const connectionMessages = {
  'host-offline': 'The connection service could not find this table. Ask the Storyteller to reopen the original table, keep its tab open, and copy its invite again.',
  'signaling-offline': 'This browser could not reach the PeerJS connection service. Check your internet connection, then try again. Switching Wi-Fi or using a personal hotspot may help.',
  'direct-connection': 'The browsers could not open a direct connection. Try switching one device between Wi-Fi and mobile data, or use a personal hotspot. For a restricted network, use a TURN relay in Connection settings, or ask the Storyteller to select “Add a player on Discord” and take your seat over the call.',
  'host-unresponsive': 'The connection opened, but the Storyteller’s tab did not answer. Ask them to bring the original table back to the foreground and try again.',
  'session-interrupted': 'The table connection was interrupted. Bring the Storyteller’s tab to the foreground and reconnect. Check the table before repeating your last action.'
};
function connectionError(reason) {
  const error = new TableError(503,connectionMessages[reason]);
  error.reason = reason;
  return error;
}
class TableError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function fail(status, message) { throw new TableError(status, message); }
function response(status, body) {
  return Response.json(body, {status, headers: {'Cache-Control':'no-store'}});
}
function publicError(error) {
  return error instanceof TableError || error instanceof GameError
    ? {status:error.status, error:error.message}
    : {status:503,error:'The room connection failed. Please try again.'};
}
function base64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function from64(text) {
  return Uint8Array.from(atob(text.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0));
}
const nonce = () => base64(crypto.getRandomValues(new Uint8Array(24)));
const code = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), n=>alphabet[n%32]).join('');
const digest = async bytes => base64(await crypto.subtle.digest('SHA-256',bytes));
const algorithm = {name:'ECDSA',namedCurve:'P-256'};
const signature = {name:'ECDSA',hash:'SHA-256'};
function withTimeout(promise, ms, message, cleanup) {
  let timer;
  const timeout = new Promise((_,reject)=>{
    timer = setTimeout(()=>{
      const error = typeof message === 'function' ? message() : new TableError(503,message);
      reject(error); cleanup?.(error);
    },ms);
  });
  return Promise.race([promise,timeout]).finally(()=>clearTimeout(timer));
}
function normalizedSignal(input) {
  if (!input || typeof input !== 'object') fail(400,'Invalid camera signal.');
  if ('description' in input) {
    const d = input.description;
    if (!['offer','answer'].includes(d?.type) || typeof d.sdp !== 'string' || d.sdp.length > 65536) fail(400,'Invalid media description.');
    return {description:{type:d.type,sdp:d.sdp}};
  }
  if (!('candidate' in input)) fail(400,'Invalid camera signal.');
  const c = input.candidate;
  if (c === null) return {candidate:null};
  if (!c || typeof c.candidate !== 'string' || c.candidate.length > 4096) fail(400,'Invalid ICE candidate.');
  const out = {candidate:c.candidate};
  for (const key of ['sdpMid','usernameFragment']) {
    if (c[key] != null) {
      if (typeof c[key] !== 'string' || c[key].length > 256) fail(400,'Invalid ICE candidate.');
      out[key] = c[key];
    }
  }
  if (c.sdpMLineIndex != null) {
    if (!Number.isInteger(c.sdpMLineIndex) || c.sdpMLineIndex<0 || c.sdpMLineIndex>65535) fail(400,'Invalid ICE candidate.');
    out.sdpMLineIndex = c.sdpMLineIndex;
  }
  return {candidate:out};
}

// Dependency injection lets independent browser instances share a test signaling network.
export function createTableTransport(runtime = globalThis) {
  const location = runtime.location?.href ?? 'https://localhost/';
  const base = new URL('./',location);
  const ns = 'blood-on-the-clocktower.p2p.v1:' + base.pathname + ':';
  const here = new URL(location);
  const invitedCode = (here.searchParams.get('room') || '').toUpperCase();
  const invitedKey = new URLSearchParams(here.hash.slice(1)).get('key');
  const memories = new Map(), hosts = new Map(), guests = new Map();
  const starting = new Map(), listeners = new Map(), cooldowns = new Map(), joinTickets = new Map();
  const reloaded = runtime.performance?.getEntriesByType?.('navigation')?.[0]?.type === 'reload';
  if (!reloaded) {
    // A new or duplicated tab can inherit its opener's sessionStorage.
    // Drop copied pending-admission capabilities before this tab can be reloaded.
    try {
      const tabStorage = runtime.sessionStorage;
      for (let i=(tabStorage?.length || 0)-1; i>=0; i--) {
        const key=tabStorage.key(i);
        if (key?.startsWith(ns+'pending-join:')) tabStorage.removeItem(key);
      }
    } catch {}
  }
  let namespaceDigest;
  function saved(key) {
    try { return runtime.localStorage?.getItem(ns+key) ?? memories.get(key); }
    catch { return memories.get(key); }
  }
  function save(key,value,required = false) {
    try {
      if (!runtime.localStorage) throw Error();
      runtime.localStorage.setItem(ns+key,value);
    } catch { if (required) fail(507,'Allow this site to save data, or free some browser storage, before hosting.'); }
    memories.set(key,value);
  }
  function savedHost(c) {
    const data = saved('host:'+c);
    if (!data) return null;
    try { return JSON.parse(data); } catch { fail(500,'This browser’s saved table could not be read.'); }
  }
  const roomId = async c => {
    namespaceDigest ||= crypto.subtle.digest('SHA-256',encoder.encode(base.href)).then(bytes =>
      Array.from(new Uint8Array(bytes).slice(0,8),n=>n.toString(16).padStart(2,'0')).join(''));
    return 'botc1-'+(await namespaceDigest).slice(0,16)+'-'+c;
  };
  function inviteUrl(c) {
    if ((hosts.get(c)?.record || savedHost(c))?.callOnlyTable) return '';
    const link = new URL(base);
    link.searchParams.set('room',c);
    const pin = saved('pin:'+c) || (c===invitedCode && invitedKey);
    if (pin) link.hash = 'key='+encodeURIComponent(pin);
    return link.href;
  }
  function fire(key,event) {
    for (const fn of listeners.get(key) || []) {
      try { fn(event); } catch { /* Each media subscriber is isolated. */ }
    }
  }
  function subscribeMedia(session,fn) {
    const key = session.code+':'+session.token;
    if (typeof fn !== 'function') throw new TypeError('Expected a media listener.');
    if (!listeners.has(key)) listeners.set(key,new Set());
    listeners.get(key).add(fn);
    return () => {
      const callbacks = listeners.get(key);
      callbacks?.delete(fn);
      if (!callbacks?.size) listeners.delete(key);
    };
  }

  function makePeer(id) {
    const Peer = runtime.Peer;
    if (!Peer) fail(503,'The peer connection library could not load. Reload this page.');
    let peer;
    try { peer = new Peer(id,{debug:0,config:iceConfiguration()}); }
    catch { fail(503,'WebRTC is unavailable in this browser. Open the HTTPS page in a current browser.'); }
    const ready = new Promise((resolve,reject)=>{
      peer.on('open',()=>resolve(peer));
      peer.on('error',error=>{
        if (error?.type === 'unavailable-id') reject(new TableError(409,'This room address is already in use.'));
        else reject(connectionError('signaling-offline'));
      });
    });
    return withTimeout(ready,15000,()=>connectionError('signaling-offline'),()=>peer.destroy())
      .catch(error=>{peer.destroy();throw error;});
  }
  async function identity() {
    const pair = await crypto.subtle.generateKey(algorithm,true,['sign','verify']);
    const raw = await crypto.subtle.exportKey('raw',pair.publicKey);
    return {key:await crypto.subtle.exportKey('jwk',pair.privateKey),pub:base64(raw),pin:await digest(raw)};
  }
  const challenge = (c,remote,challengeNonce,pub) => encoder.encode(
    JSON.stringify([PROTOCOL,base.href,c,remote,challengeNonce,pub])
  );

  function monitorSignaling(peer,onClose) {
    let retry, hiddenAt = 0;
    function reconnect() {
      clearTimeout(retry);
      if (peer.destroyed || !peer.disconnected) return;
      try { peer.reconnect(); } catch { /* A later attempt can recover signaling. */ }
      if (peer.disconnected) retry = setTimeout(reconnect,4000);
    }
    function scheduleReconnect() {
      clearTimeout(retry);
      retry = setTimeout(reconnect,900);
    }
    function resumeSignaling() {
      if (peer.destroyed) return;
      // A suspended device may wake up with an apparently open, stale socket.
      // PeerJS disconnects signaling separately from established data/media.
      if (peer.open && !peer.disconnected) peer.disconnect();
      if (peer.disconnected) reconnect();
    }
    function onVisibility() {
      if (runtime.document?.hidden) hiddenAt = Date.now();
      else if (hiddenAt) {
        if (Date.now()-hiddenAt > 30000) resumeSignaling();
        else if (peer.disconnected) reconnect();
        hiddenAt = 0;
      }
    }
    function onPageShow(event) { if (event.persisted) resumeSignaling(); }
    runtime.addEventListener?.('online',resumeSignaling);
    runtime.addEventListener?.('pageshow',onPageShow);
    runtime.document?.addEventListener?.('visibilitychange',onVisibility);
    peer.on('disconnected',scheduleReconnect);
    peer.on('open',()=>clearTimeout(retry));
    peer.on('close',()=>{
      clearTimeout(retry);
      runtime.removeEventListener?.('online',resumeSignaling);
      runtime.removeEventListener?.('pageshow',onPageShow);
      runtime.document?.removeEventListener?.('visibilitychange',onVisibility);
      onClose();
    });
  }
  function recordView(record,token) {
    const view = getView(record.room,token);
    if (record.callOnlyTable && view.me.isHost) view.callOnlyTable = true;
    return view;
  }
  function activate(c,record,peer,privateKey,release) {
    const host = {record,peer,local:{},members:new Map(),channels:new Set(),privateKey};
    hosts.set(c,host);
    function closeHost() {
      if (hosts.get(c)!==host) return;
      hosts.delete(c);
      for (const member of host.members.values()) {
        try { member.send({type:'media:disconnect'}); } catch {}
      }
      host.members.clear();
      for (const ch of host.channels) ch.close();
      release();
    }
    if (peer) monitorSignaling(peer,closeHost);
    else runtime.addEventListener?.('pagehide',closeHost,{once:true});
    function emitPresence() {
      const participants = Array.from(host.members.values(),m=>({id:m.id,name:m.name,epoch:m.epoch,camera:m.camera,mic:m.mic}));
      for (const m of host.members.values()) {
        try { m.send({type:'media:presence',participants}); } catch {}
      }
    }
    function dropChannel(ch) {
      for (const [id,m] of host.members) {
        if (m.owner===ch) {host.members.delete(id); emitPresence(); break;}
      }
    }
    function media(me,event,owner,send) {
      if (!event || !noncePattern.test(event.epoch || '')) fail(400,'Invalid call session.');
      const current = host.members.get(me.id);
      if (event.type==='media:join' || event.type==='media:status') {
        if (typeof event.camera !== 'boolean' || typeof event.mic !== 'boolean') fail(400,'Invalid media status.');
        if (event.type==='media:status' && (!current || current.owner!==owner || current.epoch!==event.epoch)) fail(409,'Rejoin the call.');
        if (event.type==='media:join' && current && current.owner!==owner) {
          try { current.send({type:'media:disconnect'}); } catch {}
        }
        host.members.set(me.id,{id:me.id,name:me.name,owner,send,epoch:event.epoch,camera:event.camera,mic:event.mic});
        emitPresence();
        return;
      }
      if (event.type==='media:leave') {
        if (current && current.owner===owner && current.epoch===event.epoch) {host.members.delete(me.id);emitPresence();}
        return;
      }
      if (event.type!=='media:signal') fail(400,'Unknown media action.');
      const to = host.members.get(event.to);
      if (!current || current.owner!==owner || current.epoch!==event.epoch || !to || to.id===me.id || to.epoch!==event.toEpoch) {
        fail(409,'The other person is no longer in this call session.');
      }
      to.send({type:'media:signal',from:me.id,epoch:current.epoch,toEpoch:to.epoch,signal:normalizedSignal(event.signal)});
    }
    host.run = (op,body,token,owner,send,joinKey) => {
      const old = host.record;
      if (old.callOnlyTable && (op==='join' || op==='media')) {
        fail(409,'This is a call-only table. Join your group call so the Storyteller can manage your seat.');
      }
      if (op==='join') {
        if (!noncePattern.test(joinKey || '')) fail(400,'Invalid join request.');
        const retryToken = old.joins[joinKey];
        if (retryToken && old.room.players.some(p=>p.token===retryToken)) {
          return {code:c,token:retryToken,view:getView(old.room,retryToken)};
        }
        const next = structuredClone(old);
        const joined = joinRoom(next.room,{name:body?.name});
        next.joins[joinKey] = joined.token;
        save('host:'+c,JSON.stringify(next),true);
        host.record = next;
        return {code:c,token:joined.token,view:getView(next.room,joined.token)};
      }
      if (!tokenPattern.test(token||'')) fail(401,'Rejoin the table to continue.');
      const view = recordView(old,token);
      if (owner!==host.local && view.me.isHost) fail(403,'The Storyteller uses the browser hosting this table.');
      if (op==='get') return {view};
      if (op==='media') { media(view.me,body,owner,send); return {}; }
      if (op!=='action') fail(400,'Unknown table action.');
      const next = structuredClone(old);
      applyAction(next.room,token,body);
      if (body.type==='remove') {
        const seats = new Set(next.room.players.map(p=>p.token));
        for (const key of Object.keys(next.joins)) if (!seats.has(next.joins[key])) delete next.joins[key];
      }
      save('host:'+c,JSON.stringify(next),true);
      host.record = next;
      if (body.type==='remove' && host.members.has(body.playerId)) {
        const removed = host.members.get(body.playerId);
        host.members.delete(body.playerId);
        try { removed.send({type:'media:disconnect'}); } catch {}
        emitPresence();
      }
      return {view:recordView(next,token)};
    };
    if (!peer) return host;
    peer.on('connection', ch=>{
      host.channels.add(ch);
      let proven = false, seat = null, closed = false;
      const timer = setTimeout(()=>{ if (!seat) ch.close(); },30000);
      const cleanup = ()=>{
        if (closed) return;
        closed = true;clearTimeout(timer);host.channels.delete(ch);dropChannel(ch);
      };
      ch.on('close',cleanup);
      ch.on('error',cleanup);
      ch.on('data',async msg=>{
        if (closed || !msg || typeof msg!=='object') return;
        try {
          if (msg.kind==='hello' && !proven && noncePattern.test(msg.nonce || '')) {
            proven = true;
            const proof = await crypto.subtle.sign(signature,privateKey,challenge(c,ch.peer,msg.nonce,host.record.identity.pub));
            if (ch.open) ch.send({kind:'proof',pub:host.record.identity.pub,sig:base64(proof)});
            return;
          }
          if (!proven || msg.kind!=='rpc' || !noncePattern.test(msg.id || '')) return;
          if (JSON.stringify(msg).length > 150000) fail(413,'The table request is too large.');
          if (seat && (msg.op==='join' || msg.token!==seat)) fail(403,'This connection already belongs to a different seat.');
          const data = host.run(msg.op,msg.body,msg.token,ch,e=>ch.send({kind:'event',event:e}),msg.joinKey);
          seat = msg.op==='join' ? data.token : msg.token;
          clearTimeout(timer);
          ch.send({kind:'reply',id:msg.id,status:msg.op==='join'?201:200,body:data});
        } catch (error) {
          const e = publicError(error);
          if (ch.open && msg.kind==='rpc') ch.send({kind:'reply',id:msg.id,status:e.status,body:{error:e.error}});
        }
      });
    });
    return host;
  }

  async function startHost(c,record,isNew) {
    if (hosts.has(c)) return hosts.get(c);
    if (starting.has(c)) return starting.get(c);
    let release = ()=>{}, peer;
    const locks = runtime.navigator?.locks;
    const task = (async()=>{
      if (locks) {
        let announce;
        const acquired = new Promise(resolve=>{announce=resolve;});
        const keep = new Promise(resolve=>{release=resolve;});
        locks.request(ns+'host:'+c,{ifAvailable:true},async lock=>{
          announce(!!lock);
          if (lock) await keep;
        }).catch(()=>announce(false));
        if (!await acquired) fail(409,'This table is already hosted in another tab. Return to that tab.');
      }
      try {
        // Re-read after acquiring the ownership lock, in case the previous tab just closed.
        if (!isNew) record = savedHost(c) || record;
        let key;
        if (!record.callOnlyTable) {
          key = await crypto.subtle.importKey('jwk',record.identity.key,algorithm,false,['sign']);
          peer = await makePeer(await roomId(c));
        }
        if (isNew) save('host:'+c,JSON.stringify(record),true);
        if (!record.callOnlyTable) save('pin:'+c,record.identity.pin,true);
        return activate(c,record,peer,key,release);
      } catch (error) {peer?.destroy(); release(); throw error;}
    })();
    starting.set(c,task);
    try { return await task; } finally { starting.delete(c); }
  }

  function expectedPin(c,restoring) {
    const old = saved('pin:'+c);
    const link = c===invitedCode ? invitedKey : null;
    if (link && (!/^[a-zA-Z0-9_-]{43}$/.test(link) || (old && old!==link))) {
      fail(409,'This invite does not match the Storyteller previously saved for this code. Check the link with your friend.');
    }
    if (restoring && !old && !link) fail(409,'Open the original invite link to verify this table before restoring your seat.');
    return link || old;
  }
  async function openGuest(c,key,restoring) {
    const pin = expectedPin(c,restoring);
    let peer,ch;
    const pending = new Map();
    const client = {token:null,dead:false};
    let rejectReady;
    function close(error = connectionError('session-interrupted')) {
      if (client.dead) return;
      client.dead=true;
      if (error.status===503) cooldowns.set(key,{until:Date.now()+1500,error});
      if (client.token) fire(c+':'+client.token,{type:'media:disconnect'});
      for (const p of pending.values()) p.reject(error);
      pending.clear();
      rejectReady?.(error);
      try { ch?.close(); } catch {}
      try { peer?.destroy(); } catch {}
    }
    try {
      // An explicit random ID avoids an additional HTTP /id request to PeerServer.
      peer = await makePeer('guest-'+crypto.randomUUID());
      const target = await roomId(c);
      ch = peer.connect(target,{reliable:true,serialization:'binary'});
      const hello = nonce();
      const ready = new Promise((resolve,reject)=>{
        rejectReady = reject;
        let verified=false,checking=false;
        peer.on('error',error=>{
          if (error?.type==='peer-unavailable') close(connectionError('host-offline'));
          else if (!ch.open) close(connectionError(error?.type==='webrtc' ? 'direct-connection' : 'signaling-offline'));
        });
        ch.on('open',()=>ch.send({kind:'hello',nonce:hello}));
        ch.on('error',()=>close(connectionError(verified ? 'session-interrupted' : 'direct-connection')));
        ch.on('close',()=>close(connectionError(verified ? 'session-interrupted' : 'direct-connection')));
        ch.on('data',async msg=>{
          if (!msg || client.dead) return;
          if (!verified && msg.kind==='proof' && !checking) {
            checking=true;
            try {
              if (typeof msg.pub!=='string' || msg.pub.length!==87 || typeof msg.sig!=='string' || msg.sig.length!==86) throw Error();
              const pub = from64(msg.pub);
              const fingerprint = await digest(pub);
              if (pin && pin!==fingerprint) fail(409,'This peer is not the saved Storyteller. Check the invite with your friend.');
              const pubKey = await crypto.subtle.importKey('raw',pub,algorithm,false,['verify']);
              if (!await crypto.subtle.verify(signature,pubKey,from64(msg.sig),challenge(c,peer.id,hello,msg.pub))) throw Error();
              if (client.dead) return;
              save('pin:'+c,fingerprint);
              verified=true;resolve();
            } catch (error) {reject(error instanceof TableError?error:new TableError(409,'Could not verify the Storyteller’s identity.'));}
            return;
          }
          if (!verified) return;
          if (msg.kind==='event' && client.token && msg.event) fire(c+':'+client.token,msg.event);
          if (msg.kind==='reply' && pending.has(msg.id)) {
            const p=pending.get(msg.id);
            pending.delete(msg.id);
            if (!Number.isInteger(msg.status) || msg.status<200 || msg.status>599) p.reject(connectionError('session-interrupted'));
            else p.resolve({status:msg.status,body:msg.body});
          }
        });
      });
      await withTimeout(ready,24000,()=>connectionError(ch.open ? 'host-unresponsive' : 'direct-connection'),close);
      cooldowns.delete(key);
      client.rpc = (op,body,token,joinKey) => {
        if (client.dead || !ch.open) throw connectionError('session-interrupted');
        const id = nonce();
        const wait = new Promise((resolve,reject)=>{
          pending.set(id,{resolve,reject});
          try {ch.send({kind:'rpc',id,op,body,token,joinKey});}
          catch {close();}
        });
        return withTimeout(wait,14000,()=>connectionError('session-interrupted'),close).finally(()=>pending.delete(id));
      };
      return client;
    } catch (error) {close(error);throw error;}
  }
  async function guest(c,key,restoring) {
    let attempt = guests.get(key);
    if (attempt) {
      const active = await attempt;
      if (!active.dead) return active;
      if (guests.get(key)===attempt) guests.delete(key);
      return guest(c,key,restoring);
    }
    const cached = cooldowns.get(key);
    if (cached?.until > Date.now()) throw cached.error;
    attempt = (async()=>{
      try { return await openGuest(c,key,restoring); }
      catch (error) {
        // The host can be registering its room after wake/reload. Retry only
        // discovery, before any application RPC or private bearer is sent.
        if (error.reason!=='host-offline') throw error;
        await new Promise(resolve=>setTimeout(resolve,900));
        return openGuest(c,key,restoring);
      }
    })();
    guests.set(key,attempt);
    try {return await attempt;}
    catch (error) {if (guests.get(key)===attempt) guests.delete(key);throw error;}
  }
  function ticketKey(c,name) { return ns+'pending-join:'+c+':'+String(name).trim().toLowerCase(); }
  function joinId(c,name) {
    const key = ticketKey(c,name);
    let ticket = joinTickets.get(key);
    // Duplicating/opening a tab may copy sessionStorage. Only a real reload
    // resumes an unfinished join; a fresh tab starts with its own identity.
    if (!ticket && reloaded) {
      try { ticket = runtime.sessionStorage?.getItem(key); } catch {}
    }
    if (!noncePattern.test(ticket||'')) ticket=nonce();
    joinTickets.set(key,ticket);
    try { runtime.sessionStorage?.setItem(key,ticket); } catch {}
    return ticket;
  }
  function finishJoin(c,name) {
    const key = ticketKey(c,name);
    joinTickets.delete(key);
    try { runtime.sessionStorage?.removeItem(key); } catch {}
  }
  async function run(c,op,body,token) {
    if (op!=='join' && !tokenPattern.test(token||'')) fail(401,'Rejoin the table to continue.');
    const local = hosts.get(c)?.record || savedHost(c);
    if (op!=='join' && local && local.room.host.token===token) {
      if (!local.callOnlyTable) expectedPin(c,true);
      const host = await startHost(c,local,false);
      const data = host.run(op,body,token,host.local,e=>fire(c+':'+token,e));
      return {status:200,body:data};
    }
    if (local?.callOnlyTable && !(invitedCode===c && invitedKey)) {
      fail(409,'This is a call-only table. Join the group call and ask the Storyteller to add your seat.');
    }
    const joining = op==='join';
    const ticket = joining ? joinId(c,body?.name) : null;
    const key = c+':'+(token || ticket);
    const client = await guest(c,key,!joining);
    if (token) client.token=token;
    const result = await client.rpc(op,body,token,ticket);
    if (joining && result.status===201) {
      finishJoin(c,body?.name);
      client.token=result.body.token;
      guests.set(c+':'+client.token,Promise.resolve(client));
      guests.delete(key);
    }
    return result;
  }
  async function sendMedia(session,event) {
    const result = await run(session.code,'media',event,session.token);
    if (result.status>=400) fail(result.status,result.body?.error || 'Call connection failed.');
  }
  async function tableFetch(path,options={}) {
    try {
      const url=new URL(path,base);
      if (url.origin!==base.origin) fail(404,'Unknown table endpoint.');
      const method=(options.method||'GET').toUpperCase();
      let body;
      if (method==='POST') {
        if (typeof options.body!=='string' || options.body.length>50000) fail(400,'Send a JSON table request.');
        try {body=JSON.parse(options.body);} catch {fail(400,'Invalid table request.');}
        if (!body || Array.isArray(body) || typeof body!=='object') fail(400,'Invalid table request.');
      }
      if (url.pathname==='/api/rooms' && method==='POST') {
        const callOnlyTable=body.callOnlyTable===true;
        const ident=callOnlyTable ? null : await identity();
        for (let i=0;i<6;i++) {
          const c=code();
          if (saved('host:'+c) || saved('pin:'+c)) continue;
          const {room,token}=createRoom({code:c,name:body.name,title:body.title,discordUrl:body.discordUrl});
          const record={room,identity:ident,joins:{},callOnlyTable};
          try {await startHost(c,record,true);}
          catch (error) {if (error.status===409) continue;throw error;}
          return response(201,{code:c,token,view:recordView(record,token)});
        }
        fail(503,'Could not reserve a room code. Try again.');
      }
      const match=/^\/api\/rooms\/([a-zA-Z0-9]{6})(?:\/(join|action))?$/.exec(url.pathname);
      if (!match || !codePattern.test(match[1].toUpperCase())) fail(404,'Unknown table endpoint.');
      const op=match[2]||'get';
      if (method!==(op==='get'?'GET':'POST')) fail(405,'Unsupported table method.');
      const token = /^Bearer (.+)$/i.exec(new Headers(options.headers).get('Authorization') || '')?.[1];
      const result=await run(match[1].toUpperCase(),op,body,token);
      return response(result.status,result.body);
    } catch (error) {
      const e=publicError(error);
      return response(e.status,{error:e.error});
    }
  }
  return {tableFetch,inviteUrl,subscribeMedia,sendMedia};
}
export const {tableFetch,inviteUrl,subscribeMedia,sendMedia} = createTableTransport();
