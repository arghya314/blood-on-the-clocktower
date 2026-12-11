import {sendMedia, subscribeMedia} from './transport.js'
import {iceConfiguration} from './ice.js'

const mediaKinds = ['audio', 'video']
const captureOptions = {
  audio: {echoCancellation: true, noiseSuppression: true, autoGainControl: true},
  video: {width: {ideal: 320, max: 480}, height: {ideal: 240, max: 360}, frameRate: {ideal: 12, max: 15}}
}

function el(tag, cls, text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}
function action(label, fn) {
  const button = el('button', 'wc-button', label)
  button.type = 'button'
  button.addEventListener('click', fn)
  return button
}
function deviceError(error, kind) {
  const device = kind === 'video' ? 'camera' : 'microphone'
  if (error.name === 'NotAllowedError') return 'Allow ' + device + ' access in your browser to turn it on.'
  if (error.name === 'NotFoundError') return 'No ' + device + ' was found on this device.'
  if (error.name === 'NotReadableError') return 'Your ' + device + ' is busy. Close other apps using it and try again.'
  return 'Could not start your ' + device + '. Check device access and try again.'
}

// One endpoint originates offers for the lifetime of the pair. Both media slots
// are negotiated upfront, so device toggles only replace tracks, including for
// a participant who initially chose to listen.
class MediaPair {
  constructor(offerer, configuration, callback) {
    this.offerer = offerer
    this.callback = callback
    this.pc = new RTCPeerConnection(configuration)
    this.slots = new Map()
    this.queue = Promise.resolve()
    this.pendingIce = []
    this.closed = false
    this.retries = 0
    this.timer = null
    this.watchdog = setTimeout(() => {
      if (!this.closed && this.pc.connectionState !== 'connected') this.callback.state('Could not connect')
    }, 25000)
    this.pc.onicecandidate = ({candidate}) => {
      if (candidate && !this.closed) this.publish({candidate: candidate.toJSON()})
    }
    this.pc.ontrack = ({track}) => callback.track(track)
    this.pc.onconnectionstatechange = () => this.stateChanged()
    if (offerer) {
      for (const kind of mediaKinds) {
        this.slots.set(kind, this.pc.addTransceiver(kind, {direction: 'sendrecv'}))
      }
      this.enqueue(() => this.offer(false))
    }
  }
  publish(signal) {
    return this.callback.send(signal).catch(() => {
      if (!this.closed) this.callback.state('Signaling interrupted')
    })
  }
  enqueue(task) {
    this.queue = this.queue.then(async () => { if (!this.closed) await task() }).catch(() => {
      if (!this.closed) this.callback.state('Could not connect')
    })
  }
  stateChanged() {
    if (this.closed) return
    const state = this.pc.connectionState
    clearTimeout(this.timer)
    if (state === 'connected') {
      clearTimeout(this.watchdog)
      this.retries = 0
      this.callback.state('Connected')
    } else if (state === 'failed' || state === 'disconnected') {
      this.callback.state(this.retries >= 2 ? 'Could not connect' : 'Connection interrupted')
      if (this.offerer && this.retries < 2) {
        this.timer = setTimeout(() => this.enqueue(() => this.offer(true)), state === 'failed' ? 300 : 7000)
      } else if (!this.offerer && state === 'failed') {
        this.callback.state('Could not connect')
      }
    }
  }
  async updateTracks() {
    for (const [kind, slot] of this.slots) {
      const track = this.callback.local(kind)
      if (slot.sender.track !== track) await slot.sender.replaceTrack(track)
      if (kind === 'video' && track && this.pc.signalingState === 'stable') {
        try {
          const params = slot.sender.getParameters()
          if (params.encodings?.length && params.encodings[0].maxBitrate !== 240000) {
            params.encodings[0].maxBitrate = 240000
            await slot.sender.setParameters(params)
          }
        } catch { /* Some mobile browsers only expose capture constraints. */ }
      }
    }
  }
  async offer(restart) {
    if (this.pc.signalingState !== 'stable') return
    if (restart) this.retries++
    await this.updateTracks()
    await this.pc.setLocalDescription(await this.pc.createOffer({iceRestart: restart}))
    await this.publish({description: this.pc.localDescription.toJSON()})
  }
  accept(signal) {
    this.enqueue(async () => {
      if (signal?.description) {
        const expected = this.offerer ? 'answer' : 'offer'
        if (signal.description.type !== expected) return
        await this.pc.setRemoteDescription(signal.description)
        if (!this.offerer) {
          for (const slot of this.pc.getTransceivers()) {
            slot.direction = 'sendrecv'
            this.slots.set(slot.receiver.track.kind, slot)
          }
          await this.updateTracks()
          await this.pc.setLocalDescription(await this.pc.createAnswer())
          await this.publish({description: this.pc.localDescription.toJSON()})
        }
        for (const candidate of this.pendingIce.splice(0)) {
          await this.pc.addIceCandidate(candidate).catch(() => {})
        }
        await this.updateTracks()
      } else if (signal?.candidate) {
        if (this.pc.remoteDescription) await this.pc.addIceCandidate(signal.candidate).catch(() => {})
        else if (this.pendingIce.length < 128) this.pendingIce.push(signal.candidate)
      }
    })
  }
  close() {
    this.closed = true
    clearTimeout(this.watchdog)
    clearTimeout(this.timer)
    this.pc.onicecandidate = this.pc.ontrack = this.pc.onconnectionstatechange = null
    this.pc.close()
  }
}

function participantTile(id, own, replay) {
  const root = el('div', 'wc-tile')
  const video = el('video')
  video.autoplay = true
  video.playsInline = true
  video.muted = own
  const avatar = el('span', 'wc-avatar')
  avatar.setAttribute('aria-hidden', 'true')
  const identity = el('span', 'wc-identity')
  const name = el('strong')
  const caption = el('span', 'wc-caption')
  identity.append(name, caption)
  const stream = new MediaStream()
  video.srcObject = stream
  const play = () => {
    if (stream.active) video.play().catch(error => { if (!own && error.name === 'NotAllowedError') replay() })
  }
  video.addEventListener('loadedmetadata', play)
  root.append(video, avatar, identity)
  return {
    id, root, video, stream, play, state: own ? 'Connected' : 'Connecting…',
    update(person) {
      name.textContent = person.name + (own ? ' (you)' : '')
      avatar.textContent = (Array.from(person.name.trim())[0] || '•').toUpperCase()
      caption.textContent = this.state === 'Connected'
        ? [person.mic ? 'Mic on' : 'Mic off', person.camera ? 'Camera on' : 'Camera off'].join(' · ')
        : this.state
      const track = stream.getVideoTracks()[0]
      root.classList.toggle('wc-has-video', !!person.camera && !!track && !track.muted && track.readyState === 'live')
    }
  }
}

export function mountVideo(container, session, {discordUrl} = {}) {
  const me = session.view.me
  let epoch = '', disposed = false, joining = false, sequence = 0
  const busy = new Set()
  const tracks = new Map()
  const members = new Map()
  const tiles = new Map()
  const pairs = new Map()
  const earlySignals = new Map()
  const panel = el('section', 'wc-panel')
  panel.setAttribute('aria-label', 'Table call')
  const head = el('div', 'wc-head')
  const titleRow = el('div', 'wc-title')
  const icon = el('span', 'wc-icon')
  icon.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 6-3v10l-6-3z"/></svg>'
  const words = el('div')
  const title = el('h2', '', 'Table call')
  const summary = el('p', 'wc-summary')
  words.append(title, summary)
  titleRow.append(icon, words)
  const controls = el('div', 'wc-controls')
  const join = action('Join with mic', () => enter(true))
  join.classList.add('wc-primary')
  const listen = action('Listen only', () => enter(false))
  const mic = action('Turn on mic', () => toggle('audio'))
  const camera = action('Turn on camera', () => toggle('video'))
  const leave = action('Leave call', () => exitCall())
  const discord = el('a', 'wc-link', 'Open Discord')
  discord.target = '_blank'
  discord.rel = 'noopener noreferrer'
  controls.append(join, listen, mic, camera, leave, discord)
  head.append(titleRow, controls)
  const message = el('p', 'wc-message')
  message.setAttribute('role', 'status')
  const playButton = action('Play call audio', () => {
    playButton.hidden = true
    for (const tile of tiles.values()) tile.play()
  })
  playButton.hidden = true
  const grid = el('div', 'wc-grid')
  panel.append(head, message, playButton, grid)
  container.append(panel)

  function notify(text) { message.textContent = text; message.hidden = !text }
  const available = typeof RTCPeerConnection === 'function' && typeof MediaStream === 'function'
  function paint() {
    join.hidden = listen.hidden = !!epoch
    join.disabled = listen.disabled = joining || !available
    mic.hidden = camera.hidden = !epoch
    leave.hidden = !epoch && !joining
    leave.textContent = joining ? 'Cancel' : 'Leave call'
    mic.disabled = busy.has('audio') || joining
    camera.disabled = busy.has('video') || joining
    mic.textContent = tracks.has('audio') ? 'Mute mic' : 'Turn on mic'
    mic.setAttribute('aria-pressed', String(tracks.has('audio')))
    camera.textContent = tracks.has('video') ? 'Turn off camera' : 'Turn on camera'
    camera.setAttribute('aria-pressed', String(tracks.has('video')))
    summary.textContent = joining ? 'Joining call…' : epoch
      ? (members.size || 1) + ((members.size || 1) === 1 ? ' person in the call' : ' people in the call')
      : 'Join voice or video with the people at this table.'
    for (const [id, tile] of tiles) {
      const person = members.get(id)
      if (person) tile.update(id === me.id ? {...person, mic: tracks.has('audio'), camera: tracks.has('video')} : person)
    }
  }
  function send(type, values = {}, localEpoch = epoch) {
    return sendMedia(session, {type: 'media:' + type, epoch: localEpoch, ...values})
  }
  function remove(id) {
    pairs.get(id)?.close()
    pairs.delete(id)
    const tile = tiles.get(id)
    if (tile) {
      tile.video.srcObject = null
      tile.root.remove()
      tiles.delete(id)
    }
    members.delete(id)
  }
  function attach(tile, track) {
    for (const previous of tile.stream.getTracks()) {
      if (previous.kind === track.kind && previous !== track) tile.stream.removeTrack(previous)
    }
    if (!tile.stream.getTracks().includes(track)) tile.stream.addTrack(track)
    track.addEventListener('unmute', () => { tile.play(); paint() }, {once: true})
    tile.play()
    paint()
  }
  function roster(list) {
    const own = list.find(p => p.id === me.id && p.epoch === epoch)
    if (!own) return
    const present = new Map(list.map(p => [p.id, p]))
    for (const [id, old] of members) if (present.get(id)?.epoch !== old.epoch) remove(id)
    for (const person of list) {
      const local = person.id === me.id
      const exists = tiles.has(person.id)
      members.set(person.id, person)
      if (exists) continue
      const tile = participantTile(person.id, local, () => { if (!disposed && epoch) playButton.hidden = false })
      tiles.set(person.id, tile)
      if (local) {
        grid.prepend(tile.root)
        for (const track of tracks.values()) attach(tile, track)
      } else {
        grid.append(tile.root)
        const localEpoch = epoch
        const pair = new MediaPair(me.id < person.id, iceConfiguration(), {
          send: signal => {
            if (epoch !== localEpoch || members.get(person.id)?.epoch !== person.epoch) return Promise.resolve()
            return send('signal', {to: person.id, toEpoch: person.epoch, signal}, localEpoch)
          },
          state: state => {
            tile.state = state
            if (state === 'Could not connect' && !disposed && epoch === localEpoch) {
              notify('Could not reach ' + person.name + '. Leave and rejoin the call, or try Discord. A restricted network may need a TURN relay in Help.')
            }
            paint()
          },
          local: kind => tracks.get(kind) || null,
          track: track => attach(tile, track)
        })
        pairs.set(person.id, pair)
        const early = earlySignals.get(person.id)
        earlySignals.delete(person.id)
        if (early?.epoch === person.epoch) for (const signal of early.signals) pair.accept(signal)
      }
    }
    paint()
  }
  const unsubscribe = subscribeMedia(session, event => {
    if (!epoch || disposed) return
    if (event.type === 'media:presence') roster(event.participants)
    if (event.type === 'media:signal' && event.toEpoch === epoch && event.from !== me.id) {
      if (members.get(event.from)?.epoch === event.epoch) {
        pairs.get(event.from)?.accept(event.signal)
      } else {
        // The first offer can arrive before its roster broadcast. It cannot
        // start media until a matching, host-authenticated presence arrives.
        let early = earlySignals.get(event.from)
        if (early?.epoch !== event.epoch) {
          if (earlySignals.size >= 32) return
          early = {epoch: event.epoch, signals: []}
          earlySignals.set(event.from, early)
        }
        if (early.signals.length < 64) early.signals.push(event.signal)
      }
    }
    if (event.type === 'media:disconnect') {
      exitCall(false)
      notify('You left the call when the table connection was lost. Rejoin once the table reconnects.')
    }
  })
  async function acquire(kind, attempt) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('device access unavailable')
    const stream = await navigator.mediaDevices.getUserMedia({[kind]: captureOptions[kind]})
    const [track] = stream.getTracks()
    if (sequence !== attempt || disposed || !track) {
      stream.getTracks().forEach(t => t.stop())
      return false
    }
    tracks.set(kind, track)
    track.addEventListener('ended', () => {
      if (tracks.get(kind) === track) {
        dropTrack(kind)
        if (epoch) reportDevices()
        notify('Your ' + (kind === 'audio' ? 'microphone' : 'camera') + ' disconnected.')
        paint()
      }
    }, {once: true})
    if (tiles.has(me.id)) attach(tiles.get(me.id), track)
    return true
  }
  function dropTrack(kind) {
    const track = tracks.get(kind)
    if (!track) return
    tracks.delete(kind)
    track.stop()
    tiles.get(me.id)?.stream.removeTrack(track)
  }
  function reportDevices() {
    for (const pair of pairs.values()) pair.enqueue(() => pair.updateTracks())
    return send('status', {mic: tracks.has('audio'), camera: tracks.has('video')}).catch(() => {
      if (epoch) notify('The table connection was interrupted. Rejoin the call if it persists.')
    })
  }
  async function toggle(kind) {
    if (!epoch || busy.has(kind)) return
    const attempt = sequence
    busy.add(kind)
    notify('')
    paint()
    try {
      if (tracks.has(kind)) dropTrack(kind)
      else if (!await acquire(kind, attempt)) return
      if (attempt === sequence) await reportDevices()
    } catch (error) {
      if (attempt === sequence) notify(deviceError(error, kind))
    } finally {
      if (attempt === sequence) {busy.delete(kind); paint()}
    }
  }
  async function enter(withMic) {
    if (epoch || joining || !available) return
    const attempt = ++sequence
    joining = true
    notify('')
    paint()
    try {
      if (withMic) {
        try { if (!await acquire('audio', attempt)) return }
        catch (error) {
          if (attempt === sequence) notify(deviceError(error, 'audio') + ' You can still choose Listen only.')
          return
        }
      }
      if (disposed || sequence !== attempt) return
      epoch = crypto.randomUUID()
      await send('join', {mic: tracks.has('audio'), camera: false})
    } catch {
      if (attempt === sequence) {
        exitCall()
        notify('Could not join the call. Check your table connection and try again.')
      }
    } finally {
      if (attempt === sequence) {joining = false; paint()}
    }
  }
  function exitCall(announce = true) {
    const previous = epoch
    epoch = ''
    sequence++
    joining = false
    busy.clear()
    earlySignals.clear()
    for (const kind of mediaKinds) dropTrack(kind)
    for (const id of [...members.keys()]) remove(id)
    if (announce && previous) send('leave', {}, previous).catch(() => {})
    playButton.hidden = true
    notify('')
    paint()
  }
  function updateDiscord(value) {
    discord.hidden = true
    discord.removeAttribute('href')
    try {
      const link = new URL(value)
      if (link.protocol === 'https:' && ['discord.gg','discord.com','www.discord.com'].includes(link.hostname) && !link.username && !link.password) {
        discord.href = link.href
        discord.hidden = false
      }
    } catch { /* A table may have no voice link. */ }
  }
  function cleanup() {
    if (disposed) return
    disposed = true
    exitCall()
    unsubscribe()
    window.removeEventListener('pagehide', pagehide)
    panel.remove()
  }
  function pagehide() { exitCall() }
  window.addEventListener('pagehide', pagehide)
  cleanup.updateDiscord = updateDiscord
  updateDiscord(discordUrl)
  notify(available ? '' : 'This browser does not support table calls. Open the table in a current browser or use Discord.')
  paint()
  return cleanup
}
