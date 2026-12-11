import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createTableTransport} from '../docs/transport.js';

const base = 'https://example.github.io/blood-on-the-clocktower/';
function storage() {
  const data = new Map();
  return { getItem:k=>data.get(k) ?? null, setItem:(k,v)=>data.set(k,v), removeItem:k=>data.delete(k), key:i=>[...data.keys()][i], get length(){return data.size;}, data };
}

// Model an ordered WebRTC data channel. Messages cross an explicit clone boundary.
function network(options={}) {
  const peers = new Map(), packets=[];
  let next=0;
  class Channel extends EventEmitter {
    constructor(peer) {super();this.peer=peer;this.open=false;}
    send(payload) {
      if (!this.open) throw Error('closed');
      packets.push({to:this.peer,payload:structuredClone(payload)});
      const other=this.other, copy=structuredClone(payload);
      queueMicrotask(()=>{if (other.open) other.emit('data',copy);});
    }
    close() {
      for (const ch of [this,this.other]) {
        if (ch?.open) {ch.open=false;queueMicrotask(()=>ch.emit('close'));}
      }
    }
  }
  class Peer extends EventEmitter {
    constructor(id) {
      super();this.id=id || 'guest-'+(++next);this.channels=[];
      options.register?.(id);
      queueMicrotask(()=>{
        if (options.signalFailure) this.emit('error',{type:'server-error'});
        else if (peers.has(this.id)) this.emit('error',{type:'unavailable-id'});
        else {this.open=true;peers.set(this.id,this);this.emit('open',this.id);}
      });
    }
    connect(id) {
      const target=peers.get(id);
      const a=new Channel(id),b=new Channel(this.id);
      a.other=b;b.other=a;
      if (options.connectFailure) {
        const type=options.connectFailure();
        if (type) { queueMicrotask(()=>this.emit('error',{type}));return a; }
      }
      if (!target) {queueMicrotask(()=>this.emit('error',{type:'peer-unavailable'}));return a;}
      this.channels.push(a);target.channels.push(b);
      queueMicrotask(()=>{
        target.emit('connection',b);
        a.open=true;b.open=true;
        a.emit('open');b.emit('open');
      });
      return a;
    }
    disconnect() {
      this.open=false;this.disconnected=true;peers.delete(this.id);this.emit('disconnected');
    }
    reconnect() {
      this.disconnected=false;this.open=true;peers.set(this.id,this);this.emit('open',this.id);
    }
    destroy() {
      if (this.destroyed) return;
      this.destroyed=true;
      if (peers.get(this.id)===this) peers.delete(this.id);
      for (const ch of this.channels) ch.close();
      this.emit('close');
    }
  }
  return {Peer,peers,packets};
}
function device(net,url=base,disk=storage(),tab=storage(),extra={}) {
  return {transport:createTableTransport({Peer:net.Peer,location:{href:url},localStorage:disk,sessionStorage:tab,...extra}),disk,tab};
}
async function call(t,path,body,token) {
  const result=await t.tableFetch(path, {method:body===undefined?'GET':'POST',
    headers:token?{Authorization:'Bearer '+token}:{},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:result.status,...await result.json()};
}
const mk = (d,name) => call(d.transport,'/api/rooms',{name,title:'Friends'});
const join = (d,c,name) => call(d.transport,'/api/rooms/'+c+'/join',{name});
const op = (d,s,action) => call(d.transport,'/api/rooms/'+s.code+(action?'/action':''),action,s.token);
const tick=()=>new Promise(r=>setImmediate(r));
function shutdown(net) {for(const peer of [...net.peers.values()]) peer.destroy();}

test('private views, concurrent play and restoring the host after reload',async t=>{
  const net=network(); t.after(()=>shutdown(net));
  const hd=device(net), h=await mk(hd,'Guide');
  assert.equal(h.status,201);
  const link=hd.transport.inviteUrl(h.code);
  assert.ok(link.startsWith(base+'?room='+h.code+'#key='));
  const pd=device(net,link), qd=device(net);
  const [p,q]=await Promise.all([join(pd,h.code,'One'),join(qd,h.code,'Two')]);
  assert.equal(p.status,201);assert.equal(q.status,201);
  assert.equal(pd.transport.inviteUrl(h.code),link);
  assert.equal((await op(hd,h)).view.players.length,2);
  await op(hd,h,{type:'assign',playerId:p.view.me.id,role:'Hidden Lamp',shownRole:'Green Light',notes:'only the host'});
  assert.equal((await op(pd,p)).view.me.role,'Green Light');
  const other=JSON.stringify((await op(qd,q)).view);
  assert.doesNotMatch(other,/Hidden Lamp|Green Light|only the host/);
  const guestPayloads=JSON.stringify(net.packets.filter(p=>p.to.startsWith('guest-')));
  assert.doesNotMatch(guestPayloads,/Hidden Lamp|only the host/);
  for (const data of [pd.disk,qd.disk]) {
    assert.ok(![...data.data.values()].some(s=>s.includes('Hidden Lamp')));
  }
  assert.equal((await op(qd,q,{type:'end',outcome:'Ended'})).status,403);
  const hostPeer=[...net.peers.values()].find(peer=>peer.id.startsWith('botc1-'));
  hostPeer.destroy();
  await tick();
  const reload=device(net,base,hd.disk);
  const restored=await op(reload,h);
  assert.equal(restored.status,200);
  assert.equal(restored.view.players.find(s=>s.id===p.view.me.id).notes,'only the host');
  const guestReload=device(net,base,pd.disk);
  assert.equal((await op(guestReload,p)).view.me.role,'Green Light');
  const freshTab=await join(device(net,link,pd.disk),h.code,'One');
  assert.equal(freshTab.status,409);
  assert.equal(freshTab.token,undefined);
  assert.ok(![...pd.tab.data.keys()].some(k=>k.includes('pending-join')));
});

test('invalid host fingerprint does not receive the saved bearer; missing host is retriable',async t=>{
  const net=network(); t.after(()=>shutdown(net));
  const host=device(net),h=await mk(host,'Keeper');
  const link=new URL(host.transport.inviteUrl(h.code));
  link.hash='key='+'A'.repeat(43);
  const wrong=device(net,link.href);
  const token='f'.repeat(64);
  const rejected=await op(wrong,{code:h.code,token});
  assert.equal(rejected.status,409);
  assert.ok(!JSON.stringify(net.packets).includes(token));
  const missing=await join(device(net),'WWW777','Ghost');
  assert.equal(missing.status,503);
  assert.match(missing.error,/reopen the original table.*copy its invite/i);
});

test('media consent, room isolation, authenticated sender identity and seat removal',async t=>{
  const net=network(); t.after(()=>shutdown(net));
  const hd=device(net),h=await mk(hd,'Guide'),link=hd.transport.inviteUrl(h.code);
  const a=device(net,link), b=device(net,link), c=device(net,link);
  const [sa,sb,sc]=await Promise.all([join(a,h.code,'A'),join(b,h.code,'B'),join(c,h.code,'C')]);
  const events=[[],[],[],[]];
  for (const [i,d,s] of [[0,hd,h],[1,a,sa],[2,b,sb],[3,c,sc]]) d.transport.subscribeMedia(s,e=>events[i].push(e));
  const epochs = Array.from({length:4},()=>crypto.randomUUID());
  const joinCall=(d,s,i)=>d.transport.sendMedia(s,{type:'media:join',epoch:epochs[i],camera:false,mic:false});
  await joinCall(hd,h,0);await joinCall(a,sa,1);
  assert.equal(events[2].length,0);assert.equal(events[3].length,0);
  await joinCall(b,sb,2);
  const signal={type:'media:signal',epoch:epochs[1],to:sb.view.me.id,toEpoch:epochs[2],from:sc.view.me.id,signal:{description:{type:'offer',sdp:'v=0'}}};
  await a.transport.sendMedia(sa,signal);await tick();
  const actual=events[2].find(e=>e.type==='media:signal');
  assert.equal(actual.from,sa.view.me.id);
  assert.ok(!events[0].some(e=>e.type==='media:signal'));
  await assert.rejects(c.transport.sendMedia(sc,{...signal,epoch:epochs[3]}),/call session/);
  await assert.rejects(a.transport.sendMedia(sa,{...signal,toEpoch:epochs[3]}),/call session/);
  const elsewhere=device(net),h2=await mk(elsewhere,'Other host');
  const outsider=device(net,elsewhere.transport.inviteUrl(h2.code)), s2=await join(outsider,h2.code,'Elsewhere');
  await joinCall(outsider,s2,3);
  await assert.rejects(outsider.transport.sendMedia(s2,{...signal,epoch:epochs[3]}),/call session/);
  await op(hd,h,{type:'remove',playerId:sb.view.me.id});
  await tick();
  assert.ok(events[2].some(e=>e.type==='media:disconnect'));
  await assert.rejects(a.transport.sendMedia(sa,signal),/call session/);
  assert.equal(events[3].length,0);
});

test('separates discovery and direct connection errors, and gives guest peers explicit IDs',async t=>{
  const ids=[];
  const options={register:id=>ids.push(id)};
  const net=network(options); t.after(()=>shutdown(net));
  const hd=device(net), h=await mk(hd,'Guide'), link=hd.transport.inviteUrl(h.code);
  options.signalFailure=true;
  const out=await join(device(net,link),h.code,'Signal');
  assert.equal(out.status,503);
  assert.match(out.error,/PeerJS connection service/);
  options.signalFailure=false;
  options.connectFailure=()=>'webrtc';
  const blocked=await join(device(net,link),h.code,'Blocked');
  assert.equal(blocked.status,503);
  assert.match(blocked.error,/direct connection.*Wi-Fi.*personal hotspot.*TURN/i);
  let attempts=0;
  options.connectFailure=()=>++attempts===1?'peer-unavailable':null;
  const afterWake=await join(device(net,link),h.code,'Arrived');
  assert.equal(afterWake.status,201);
  assert.equal(attempts,2);
  assert.equal(net.packets.filter(p=>p.payload.kind==='rpc' && p.payload.op==='join').length,1);
  for(const id of ids.slice(1)) assert.match(id,/^guest-[0-9a-f-]{36}$/);
});

test('host refreshes its signaling registration when its device comes online',async t=>{
  const net=network(); t.after(()=>shutdown(net));
  const windowEvents=new EventTarget();
  const hd=device(net,base,storage(),storage(),{
    addEventListener:windowEvents.addEventListener.bind(windowEvents),removeEventListener:windowEvents.removeEventListener.bind(windowEvents)
  });
  const h=await mk(hd,'Host');
  const entry=[...net.peers.values()].find(p=>p.id.startsWith('botc1-'));
  entry.disconnect();
  assert.ok(!net.peers.has(entry.id));
  windowEvents.dispatchEvent(new Event('online'));
  assert.ok(net.peers.has(entry.id));
  assert.equal((await join(device(net,hd.transport.inviteUrl(h.code)),h.code,'First')).status,201);
});

test('call-only Storyteller runs and restores a full game without connecting to PeerJS',async()=>{
  const names=['Alex','Bo','Cam'];
  const disk=storage(), activeLocks=new Set();
  let peerAttempts=0;
  class BlockedPeer {
    constructor() {peerAttempts++;throw Error('PeerJS blocked');}
  }
  function localBrowser() {
    const events=new EventTarget();
    const locks={
      async request(name,opts,callback) {
        assert.equal(opts.ifAvailable,true);
        if (activeLocks.has(name)) return callback(null);
        activeLocks.add(name);
        try {return await callback({name});}
        finally {activeLocks.delete(name);}
      }
    };
    return {
      events, transport:createTableTransport({
        location:{href:base}, Peer:BlockedPeer, localStorage:disk, sessionStorage:storage(), navigator:{locks},
        addEventListener:events.addEventListener.bind(events)
      })
    };
  }
  const host=localBrowser();
  const h=await call(host.transport,'/api/rooms',{name:'Storyteller',title:'Discord night',callOnlyTable:true});
  assert.equal(h.status,201);assert.equal(h.view.callOnlyTable,true);
  assert.equal(host.transport.inviteUrl(h.code),'');
  for (const name of names) {
    const state=await op(host,h,{type:'addCallSeat',name});
    assert.equal(state.status,200);assert.equal(state.view.callOnlyTable,true);
  }
  let current=(await op(host,h)).view;
  assert.deepEqual(current.players.map(p=>p.callOnly),[true,true,true]);
  const [alex,bo]=current.players;
  await op(host,h,{type:'deal',roles:['Lantern','Bell','Clock']});
  await op(host,h,{type:'phase',phase:'night'});
  await op(host,h,{type:'phase',phase:'day'});
  current=(await op(host,h,{type:'nominate',nominatorId:alex.id,playerId:bo.id})).view;
  const ballotId=current.ballot.id;
  for (const voter of [alex,bo]) {
    assert.equal((await op(host,h,{type:'callVote',ballotId,playerId:voter.id,yes:true})).status,200);
  }
  assert.equal((await op(host,h,{type:'closeBallot',ballotId})).view.blockId,bo.id);
  assert.equal((await op(host,h,{type:'resolve',execute:true})).view.phase,'night');
  assert.equal((await join(host,h.code,'Cannot join a disconnected table')).status,409);
  await assert.rejects(host.transport.sendMedia(h,{type:'media:join',epoch:crypto.randomUUID(),camera:false,mic:false}),/call-only/);
  const restored=localBrowser();
  assert.equal((await op(restored,h)).status,409); // Original tab still owns the lock.
  host.events.dispatchEvent(new Event('pagehide'));
  await tick();
  const resumed=await op(restored,h);
  assert.equal(resumed.status,200);assert.equal(resumed.view.callOnlyTable,true);
  assert.equal(resumed.view.players.find(p=>p.id===bo.id).alive,false);
  assert.equal((await op(restored,h,{type:'end',outcome:'Town won'})).view.phase,'ended');
  assert.equal((await op(restored,h,{type:'reset'})).view.callOnlyTable,true);
  assert.equal(peerAttempts,0);
  // Ordinary hosting still reports its connection failure instead of switching mode.
  assert.equal((await mk(restored,'Regular host')).status,503);
  assert.equal(peerAttempts,1);
  restored.events.dispatchEvent(new Event('pagehide'));
});
