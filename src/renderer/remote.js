// Both ends of a screen-sharing session. The video and input travel straight between
// the two PCs (WebRTC, encrypted); the hub only passes the connection set-up along.
const api = window.clip;
const $ = (id) => document.getElementById(id);

let info = null;
let channel = null;
let control = false;
// no outside servers by default; your own relay's TURN server is added at start if set up
const pc = new RTCPeerConnection({ iceServers: [] });
const early = []; // candidates that arrive before the description
let signals = Promise.resolve();

const status = (text) => { $('status').textContent = text; };

function title() {
  if (info.role === 'sharer') {
    $('title').textContent = (control ? `● ${info.peer} can control this PC` : `● ${info.peer} is viewing your screen`)
      + (info.unattended ? ' (anytime access)' : '');
  } else {
    $('title').textContent = control ? `Controlling ${info.peer}'s PC` : `Viewing ${info.peer}'s screen (view only)`;
  }
}

async function handle(data) {
  if (data.sdp) {
    await pc.setRemoteDescription(data.sdp);
    for (const c of early.splice(0)) await pc.addIceCandidate(c);
    if (data.sdp.type === 'offer') {
      await pc.setLocalDescription(await pc.createAnswer());
      api.remoteSend({ sdp: pc.localDescription.toJSON() });
    }
  } else if (data.candidate) {
    if (pc.remoteDescription) await pc.addIceCandidate(data.candidate); else early.push(data.candidate);
  }
}

// used by automated tests instead of the real screen
function testStream() {
  const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 360 });
  const g = canvas.getContext('2d');
  let n = 0;
  setInterval(() => {
    g.fillStyle = '#2f6bff'; g.fillRect(0, 0, 640, 360);
    g.fillStyle = '#fff'; g.font = '28px sans-serif'; g.fillText(`Test screen ${n++}`, 40, 60);
  }, 100);
  return canvas.captureStream(10);
}

// ---------- the PC being shown ----------
let sender = null;
let monitor = 0;
const tell = (message) => { if (channel?.readyState === 'open') channel.send(JSON.stringify(message)); };

// called by the main process: once to start, and again after switching monitors
async function startCapture() {
  const stream = info.fake ? testStream() : await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { max: 15 } }, audio: false });
  const [track] = stream.getVideoTracks();
  track.onended = () => api.remoteEnd('Screen capture stopped.');
  if (sender) {
    const old = sender.track;
    old.onended = null;
    await sender.replaceTrack(track);
    old.stop();
    tell({ type: 'monitors', count: info.monitors, index: monitor });
    return;
  }
  sender = pc.addTrack(track, stream);
  channel = pc.createDataChannel('input');
  channel.onopen = () => tell({ type: 'monitors', count: info.monitors, index: monitor });
  channel.onmessage = async (e) => {
    let message;
    try { message = JSON.parse(e.data); } catch { return; }
    if (message?.type === 'monitor') {
      const index = message.index;
      const before = monitor;
      monitor = index;
      if (!(await api.remoteMonitor(index))) monitor = before;
    } else if (control) api.remoteInput(message);
  };
  await pc.setLocalDescription(await pc.createOffer());
  api.remoteSend({ sdp: pc.localDescription.toJSON() });
}

function share() {
  document.body.classList.add('sharer');
  $('end').textContent = 'Stop sharing';
  $('revoke').hidden = !control;
  $('elevate').hidden = !control || !info.canElevate;
  status(`Stop any time here or with ${info.stopKeys}`);
}

$('revoke').onclick = async () => {
  control = false;
  await api.remoteRevoke();
  $('revoke').hidden = true;
  $('elevate').hidden = true;
  title();
  tell({ type: 'control', allowed: false });
};

$('elevate').onclick = async () => {
  $('elevate').disabled = true;
  status('Waiting for the Windows administrator prompt…');
  const r = await api.remoteElevate();
  $('elevate').disabled = false;
  if (!r || !r.ok) { status(r?.error || 'Not approved.'); return; }
  $('elevate').hidden = true;
  status('Administrator programs can now be controlled.');
  tell({ type: 'elevated' });
};

// ---------- the admin watching ----------
function view() {
  const video = $('video');
  video.hidden = false;
  $('end').textContent = 'Disconnect';
  video.classList.toggle('control', control);
  pc.ontrack = (e) => { video.srcObject = e.streams[0]; video.focus(); };
  pc.ondatachannel = (e) => {
    channel = e.channel;
    channel.onmessage = (m) => {
      const message = JSON.parse(m.data);
      if (message.type === 'control' && !message.allowed) { control = false; video.classList.remove('control'); title(); }
      if (message.type === 'elevated') status('Administrator programs can be controlled.');
      if (message.type === 'monitors' && message.count > 1) {
        const select = $('monitor');
        select.replaceChildren(...Array.from({ length: Math.min(message.count, 8) }, (_, i) => new Option(`Monitor ${i + 1}`, i)));
        select.value = message.index;
        select.hidden = false;
      }
    };
  };

  const send = (message) => { if (control) tell(message); };
  $('monitor').onchange = () => { tell({ type: 'monitor', index: +$('monitor').value }); video.focus(); };

  // position inside the picture (it is letterboxed inside the element), 0..1
  function point(e) {
    const box = video.getBoundingClientRect();
    const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
    if (!Number.isFinite(scale)) return null;
    const w = video.videoWidth * scale; const h = video.videoHeight * scale;
    const x = (e.clientX - box.left - (box.width - w) / 2) / w;
    const y = (e.clientY - box.top - (box.height - h) / 2) / h;
    return x < 0 || x > 1 || y < 0 || y > 1 ? null : { x, y };
  }
  // at most one move every 30 ms, but the last position is always sent, so the
  // other PC's pointer ends up exactly where yours stopped
  let nextMove = null;
  let moveTimer = null;
  const flushMove = () => {
    moveTimer = null;
    if (!nextMove) return;
    send(nextMove);
    nextMove = null;
    moveTimer = setTimeout(flushMove, 30);
  };
  video.addEventListener('mousemove', (e) => {
    const p = point(e);
    if (!p) return;
    nextMove = { type: 'move', ...p };
    if (!moveTimer) flushMove();
  });
  for (const [event, type] of [['mousedown', 'down'], ['mouseup', 'up']]) {
    video.addEventListener(event, (e) => {
      const p = point(e);
      e.preventDefault();
      video.focus();
      if (p) {
        nextMove = null; // a click carries its own position; an older move must not follow it
        send({ type, ...p, button: e.button });
      }
    });
  }
  video.addEventListener('contextmenu', (e) => e.preventDefault());
  video.addEventListener('wheel', (e) => {
    e.preventDefault();
    send({ type: 'wheel', steps: Math.sign(e.deltaY) * Math.max(1, Math.round(Math.abs(e.deltaY) / 100)) });
  }, { passive: false });

  const held = new Set();
  const releaseKeys = () => { held.forEach((code) => send({ type: 'keyup', code })); held.clear(); };
  video.addEventListener('keydown', (e) => {
    e.preventDefault();
    if (e.ctrlKey && e.altKey && e.code === 'KeyF') return; // ours, handled below
    held.add(e.code);
    send({ type: 'keydown', code: e.code });
  });
  video.addEventListener('keyup', (e) => {
    e.preventDefault();
    if (held.delete(e.code)) send({ type: 'keyup', code: e.code });
  });
  video.addEventListener('blur', releaseKeys);

  const toggleFull = async () => {
    releaseKeys(); // Ctrl and Alt must not stay pressed on the other PC
    const full = await api.remoteFullScreen();
    $('full').textContent = full ? 'Exit full screen' : 'Full screen';
    video.focus();
  };
  $('full').hidden = false;
  $('full').onclick = toggleFull;
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.altKey && e.code === 'KeyF') { e.preventDefault(); toggleFull(); }
  });
}

// ---------- start ----------
let lost = null;
pc.onicecandidate = (e) => { if (e.candidate) api.remoteSend({ candidate: e.candidate.toJSON() }); };
pc.onconnectionstatechange = () => {
  clearTimeout(lost);
  const s = pc.connectionState;
  if (s === 'connected') status(info.role === 'sharer' ? `Stop any time here or with ${info.stopKeys}` : 'Connected');
  else if (s === 'failed') api.remoteEnd('Could not connect the two PCs. Check the firewall on both.');
  else if (s === 'disconnected') { status('Connection interrupted…'); lost = setTimeout(() => api.remoteEnd('The connection was lost.'), 12_000); }
};
api.onRemoteSignal((data) => { signals = signals.then(() => handle(data)).catch((e) => console.error('signal failed', e.message)); });
$('end').onclick = () => api.remoteEnd();
setTimeout(() => { if (pc.connectionState !== 'connected') api.remoteEnd('Could not connect the two PCs. Check the firewall on both.'); }, 30_000);

(async () => {
  info = await api.remoteInfo();
  if (!info) return;
  control = info.control;
  title();
  try {
    if (info.iceServers?.length) pc.setConfiguration({ iceServers: info.iceServers });
    if (info.role === 'sharer') share(); else view();
    await api.remoteReady();
  } catch (e) {
    api.remoteEnd('Screen sharing could not start: ' + e.message);
  }
})();
