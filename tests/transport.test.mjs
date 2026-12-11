import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createTableTransport} from '../docs/transport.js';

const base = 'https://example.github.io/blood-on-the-clocktower/';
function storage() {
  const data = new Map();
  return { getItem:k=>data.get(k) ?? null, setItem:(k,v)=>data.set(k,v), data };
}

// Model an ordered WebRTC data channel. Messages cross an explicit clone boundary.
function network() {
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
      queueMicrotask(()=>{
        if (peers.has(this.id)) this.emit('error',{type:'unavailable-id'});
        else {peers.set(this.id,this);this.emit('open',this.id);}
      });
    }
    connect(id) {
      const target=peers.get(id);
      const a=new Channel(id),b=new Channel(this.id);
      a.other=b;b.other=a;
      if (!target) {queueMicrotask(()=>this.emit('error',{type:'peer-unavailable'}));return a;}
      this.channels.push(a);target.channels.push(b);
      queueMicrotask(()=>{
        target.emit('connection',b);
        a.open=true;b.open=true;
        a.emit('open');b.emit('open');
      });
      return a;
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
function device(net,url=base,disk=storage()) {
  return {transport:createTableTransport({Peer:net.Peer,location:{href:url},localStorage:disk}),disk};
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
  assert.equal((await join(device(net,link,pd.disk),h.code,'One')).token,p.token);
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
