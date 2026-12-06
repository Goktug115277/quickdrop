const DEFAULT_WS_URL = "ws://localhost:8765";
const CHUNK_SIZE = 65536;
const HIGH_WATERMARK = 1048576;
const LOW_WATERMARK = 262144;
const ICE_CONFIG = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" }
  ]
};

const els = {
  brandHomeBtn: document.getElementById("brandHomeBtn"),
  connDot: document.getElementById("connDot"),
  settingsToggleBtn: document.getElementById("settingsToggleBtn"),
  settingsDrawer: document.getElementById("settingsDrawer"),
  wsUrlInput: document.getElementById("wsUrlInput"),
  saveWsBtn: document.getElementById("saveWsBtn"),
  resetWsBtn: document.getElementById("resetWsBtn"),
  homeView: document.getElementById("homeView"),
  roomView: document.getElementById("roomView"),
  chooseHostBtn: document.getElementById("chooseHostBtn"),
  chooseReceiverBtn: document.getElementById("chooseReceiverBtn"),
  backHomeBtn: document.getElementById("backHomeBtn"),
  statusPill: document.getElementById("statusPill"),
  hostSetupCard: document.getElementById("hostSetupCard"),
  qrBox: document.getElementById("qrBox"),
  hostRoomCode: document.getElementById("hostRoomCode"),
  copyCodeBtn: document.getElementById("copyCodeBtn"),
  copyLinkBtn: document.getElementById("copyLinkBtn"),
  newRoomBtn: document.getElementById("newRoomBtn"),
  hostWaitHint: document.getElementById("hostWaitHint"),
  receiverJoinCard: document.getElementById("receiverJoinCard"),
  joinCodeInput: document.getElementById("joinCodeInput"),
  joinRoomBtn: document.getElementById("joinRoomBtn"),
  joinHint: document.getElementById("joinHint"),
  transferWorkspace: document.getElementById("transferWorkspace"),
  dropzone: document.getElementById("dropzone"),
  fileInput: document.getElementById("fileInput"),
  sendProgressWrap: document.getElementById("sendProgressWrap"),
  sendProgressName: document.getElementById("sendProgressName"),
  sendProgressStats: document.getElementById("sendProgressStats"),
  sendProgressBar: document.getElementById("sendProgressBar"),
  clipboardInput: document.getElementById("clipboardInput"),
  pasteSendBtn: document.getElementById("pasteSendBtn"),
  sendTextBtn: document.getElementById("sendTextBtn"),
  autoDownloadToggle: document.getElementById("autoDownloadToggle"),
  recvProgressWrap: document.getElementById("recvProgressWrap"),
  recvProgressName: document.getElementById("recvProgressName"),
  recvProgressStats: document.getElementById("recvProgressStats"),
  recvProgressBar: document.getElementById("recvProgressBar"),
  zipBar: document.getElementById("zipBar"),
  zipSummary: document.getElementById("zipSummary"),
  downloadZipBtn: document.getElementById("downloadZipBtn"),
  incomingFeed: document.getElementById("incomingFeed"),
  emptyIncoming: document.getElementById("emptyIncoming"),
  toast: document.getElementById("toast")
};

const state = {
  role: null,
  room: null,
  ws: null,
  pc: null,
  dc: null,
  pendingCandidates: [],
  sendQueue: [],
  isSending: false,
  activeRecv: null,
  receivedFiles: [],
  toastTimer: null
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function buildZipBlob(entries) {
  const encoder = new TextEncoder();
  const parts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = new Uint8Array(await entry.blob.arrayBuffer());
    const crc = crc32(data);
    const size = data.length;

    const localHeader = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(localHeader);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    new Uint8Array(localHeader, 30).set(nameBytes);

    parts.push(localHeader, data);

    const centralHeader = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(centralHeader);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    new Uint8Array(centralHeader, 46).set(nameBytes);

    centralParts.push(centralHeader);
    offset += 30 + nameBytes.length + size;
  }

  let centralSize = 0;
  for (const cp of centralParts) {
    centralSize += cp.byteLength;
    parts.push(cp);
  }

  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);
  parts.push(eocd);

  return new Blob(parts, { type: "application/zip" });
}

function makeId() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function getDefaultWsUrl() {
  const params = new URLSearchParams(window.location.search);
  const queryWs = params.get("ws");
  if (queryWs) {
    localStorage.setItem("quickdrop_ws_url", queryWs);
    return queryWs;
  }
  const saved = localStorage.getItem("quickdrop_ws_url");
  if (saved) {
    return saved;
  }
  const host = window.location.hostname;
  if (DEFAULT_WS_URL === "ws://localhost:8765" && host && host !== "localhost" && host !== "127.0.0.1") {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${host}:8765`;
  }
  return DEFAULT_WS_URL;
}

function getShareLink(roomCode) {
  const base = window.location.href.split("?")[0].split("#")[0];
  const url = new URL(base);
  url.searchParams.set("room", roomCode);
  const wsUrl = els.wsUrlInput.value.trim();
  if (wsUrl && wsUrl !== DEFAULT_WS_URL) {
    url.searchParams.set("ws", wsUrl);
  }
  return url.toString();
}

function showToast(text) {
  els.toast.textContent = text;
  els.toast.classList.remove("hidden");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toast.classList.add("hidden");
  }, 2600);
}

function setStatus(text, mode) {
  els.statusPill.textContent = text;
  els.statusPill.className = "status-pill";
  els.connDot.className = "brand-dot";
  if (mode === "connected") {
    els.statusPill.classList.add("connected");
    els.connDot.classList.add("online");
  } else if (mode === "connecting") {
    els.connDot.classList.add("connecting");
  } else if (mode === "error") {
    els.statusPill.classList.add("error");
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(2)} MB`;
  return `${(bytes / 1073741824).toFixed(2)} GB`;
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {}
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (_) {}
  ta.remove();
  return ok;
}

function renderQr(link) {
  els.qrBox.innerHTML = "";
  if (typeof window.qrcode !== "function") {
    const fallback = document.createElement("div");
    fallback.className = "qr-placeholder";
    fallback.textContent = "QR kütüphanesi yüklenemedi";
    els.qrBox.appendChild(fallback);
    return;
  }
  const qr = window.qrcode(0, "M");
  qr.addData(link);
  qr.make();
  els.qrBox.innerHTML = qr.createSvgTag({ scalable: true, margin: 2 });
}

function closePeerConnection() {
  if (state.dc) {
    try {
      state.dc.close();
    } catch (_) {}
    state.dc = null;
  }
  if (state.pc) {
    try {
      state.pc.close();
    } catch (_) {}
    state.pc = null;
  }
  state.pendingCandidates = [];
  state.activeRecv = null;
  els.transferWorkspace.classList.add("hidden");
  els.sendProgressWrap.classList.add("hidden");
  els.recvProgressWrap.classList.add("hidden");
}

function closeAllConnections() {
  closePeerConnection();
  if (state.ws) {
    try {
      state.ws.close();
    } catch (_) {}
    state.ws = null;
  }
  state.room = null;
  state.sendQueue = [];
  state.isSending = false;
}

function resetFeed() {
  for (const item of state.receivedFiles) {
    if (item.url) {
      URL.revokeObjectURL(item.url);
    }
  }
  state.receivedFiles = [];
  els.zipBar.classList.add("hidden");
  els.incomingFeed.innerHTML = "";
  els.incomingFeed.appendChild(els.emptyIncoming);
  els.emptyIncoming.classList.remove("hidden");
}

function openHome() {
  closeAllConnections();
  resetFeed();
  state.role = null;
  els.roomView.classList.add("hidden");
  els.homeView.classList.remove("hidden");
  setStatus("Hazır", "");
}

function sendSignal(payload) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
  }
}

function connectSignaling(onOpen) {
  const url = els.wsUrlInput.value.trim();
  if (!url) {
    showToast("Geçerli bir WebSocket adresi girin.");
    return;
  }
  if (state.ws) {
    try {
      state.ws.close();
    } catch (_) {}
  }
  setStatus("Signaling sunucusuna bağlanılıyor...", "connecting");
  const ws = new WebSocket(url);
  state.ws = ws;

  ws.onopen = () => {
    onOpen(ws);
  };

  ws.onmessage = async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch (_) {
      return;
    }
    await handleSignalMessage(msg);
  };

  ws.onerror = () => {
    setStatus("Sunucu bağlantı hatası", "error");
    showToast("Signaling sunucusuna bağlanılamadı.");
  };

  ws.onclose = () => {
    if (state.ws === ws && state.role) {
      setStatus("Signaling bağlantısı kapandı", "error");
    }
  };
}

function createPeerConnection(isInitiator) {
  closePeerConnection();
  const pc = new RTCPeerConnection(ICE_CONFIG);
  state.pc = pc;

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      sendSignal({
        type: "ice",
        candidate: event.candidate.toJSON ? event.candidate.toJSON() : event.candidate
      });
    }
  };

  pc.onconnectionstatechange = () => {
    const s = pc.connectionState;
    if (s === "connected") {
      setStatus("P2P Bağlantı Aktif", "connected");
    } else if (s === "disconnected" || s === "failed") {
      setStatus("P2P bağlantı kesildi", "error");
    }
  };

  if (isInitiator) {
    const dc = pc.createDataChannel("quickdrop", { ordered: true });
    attachDataChannel(dc);
  } else {
    pc.ondatachannel = (event) => {
      attachDataChannel(event.channel);
    };
  }

  return pc;
}

function attachDataChannel(dc) {
  state.dc = dc;
  dc.binaryType = "arraybuffer";
  dc.bufferedAmountLowThreshold = LOW_WATERMARK;

  const handleOpen = () => {
    setStatus("P2P Bağlantı Hazır", "connected");
    els.transferWorkspace.classList.remove("hidden");
    if (state.role === "host") {
      els.hostWaitHint.textContent = "Cihaz bağlandı. Dosya ve metin gönderebilirsiniz.";
    } else {
      els.receiverJoinCard.classList.add("hidden");
    }
    showToast("P2P veri kanalı açıldı.");
  };

  dc.onopen = handleOpen;
  if (dc.readyState === "open") {
    handleOpen();
  }

  dc.onclose = () => {
    if (state.dc === dc) {
      els.transferWorkspace.classList.add("hidden");
      setStatus("Veri kanalı kapandı", "error");
    }
  };

  dc.onmessage = (event) => {
    if (typeof event.data === "string") {
      handleControlMessage(event.data);
    } else if (event.data instanceof ArrayBuffer) {
      handleBinaryChunk(event.data);
    } else if (event.data instanceof Blob) {
      event.data.arrayBuffer().then(handleBinaryChunk);
    }
  };
}

async function flushPendingCandidates() {
  if (!state.pc || !state.pc.remoteDescription) {
    return;
  }
  while (state.pendingCandidates.length > 0) {
    const cand = state.pendingCandidates.shift();
    try {
      await state.pc.addIceCandidate(cand);
    } catch (_) {}
  }
}

async function handleSignalMessage(msg) {
  if (msg.type === "created") {
    state.room = msg.room;
    els.hostRoomCode.textContent = msg.room;
    renderQr(getShareLink(msg.room));
    setStatus(`Oda Açık: ${msg.room}`, "connecting");
    els.hostWaitHint.textContent = "Alıcının QR kodu okutması veya kodu girmesi bekleniyor.";
    return;
  }

  if (msg.type === "joined") {
    state.room = msg.room;
    setStatus(`Odaya katılındı (${msg.room}), P2P kuruluyor...`, "connecting");
    createPeerConnection(false);
    return;
  }

  if (msg.type === "peer-joined") {
    setStatus("Eşleşme sağlandı, P2P kuruluyor...", "connecting");
    const pc = createPeerConnection(true);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    sendSignal({ type: "offer", sdp: pc.localDescription.sdp, sdpType: pc.localDescription.type });
    return;
  }

  if (msg.type === "offer") {
    const pc = state.pc || createPeerConnection(false);
    await pc.setRemoteDescription({ type: msg.sdpType || "offer", sdp: msg.sdp });
    await flushPendingCandidates();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    sendSignal({ type: "answer", sdp: pc.localDescription.sdp, sdpType: pc.localDescription.type });
    return;
  }

  if (msg.type === "answer") {
    if (!state.pc) return;
    await state.pc.setRemoteDescription({ type: msg.sdpType || "answer", sdp: msg.sdp });
    await flushPendingCandidates();
    return;
  }

  if (msg.type === "ice") {
    if (!msg.candidate) return;
    if (state.pc && state.pc.remoteDescription) {
      try {
        await state.pc.addIceCandidate(msg.candidate);
      } catch (_) {}
    } else {
      state.pendingCandidates.push(msg.candidate);
    }
    return;
  }

  if (msg.type === "peer-left") {
    closePeerConnection();
    if (state.role === "host") {
      setStatus(`Oda Açık: ${state.room}`, "connecting");
      els.hostWaitHint.textContent = "Karşı cihaz ayrıldı. Aynı oda yeni bağlantı bekliyor.";
      showToast("Karşı cihaz odadan ayrıldı.");
    } else {
      setStatus("Host bağlantıyı kapattı", "error");
      els.receiverJoinCard.classList.remove("hidden");
      showToast("Host odadan ayrıldı.");
    }
    return;
  }

  if (msg.type === "error") {
    setStatus(msg.message || "Hata", "error");
    showToast(msg.message || "Bir hata oluştu.");
  }
}

function handleControlMessage(raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch (_) {
    return;
  }

  if (msg.type === "text") {
    appendIncomingText(msg.content || "");
    return;
  }

  if (msg.type === "file-start") {
    state.activeRecv = {
      id: msg.id,
      name: msg.name || "dosya",
      size: Number(msg.size) || 0,
      mime: msg.mime || "application/octet-stream",
      batchTotal: Number(msg.batchTotal) || 1,
      received: 0,
      chunks: [],
      startedAt: performance.now()
    };
    els.recvProgressWrap.classList.remove("hidden");
    els.recvProgressName.textContent = state.activeRecv.name;
    els.recvProgressBar.style.width = "0%";
    els.recvProgressStats.textContent = "0% · 0.00 MB/s";
    return;
  }

  if (msg.type === "file-end") {
    const rec = state.activeRecv;
    if (!rec) return;
    state.activeRecv = null;
    const blob = new Blob(rec.chunks, { type: rec.mime });
    rec.chunks = [];
    els.recvProgressWrap.classList.add("hidden");
    finalizeIncomingFile(rec.name, rec.size || blob.size, rec.batchTotal, blob);
  }
}

function handleBinaryChunk(arrayBuffer) {
  const rec = state.activeRecv;
  if (!rec) return;
  const chunk = new Uint8Array(arrayBuffer);
  rec.chunks.push(chunk);
  rec.received += chunk.byteLength;

  const pct = rec.size > 0 ? Math.min(100, Math.round((rec.received / rec.size) * 100)) : 100;
  const elapsedSec = Math.max(0.05, (performance.now() - rec.startedAt) / 1000);
  const mbps = (rec.received / 1048576 / elapsedSec).toFixed(2);
  els.recvProgressBar.style.width = `${pct}%`;
  els.recvProgressStats.textContent = `${pct}% · ${mbps} MB/s`;
}

function triggerDownload(url, filename) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function finalizeIncomingFile(name, size, batchTotal, blob) {
  const url = URL.createObjectURL(blob);
  state.receivedFiles.push({ name, size, blob, url });
  els.emptyIncoming.classList.add("hidden");

  const card = document.createElement("div");
  card.className = "feed-item";

  const top = document.createElement("div");
  top.className = "feed-item-top";

  const info = document.createElement("div");
  const title = document.createElement("div");
  title.className = "feed-title";
  title.textContent = name;
  const meta = document.createElement("div");
  meta.className = "feed-meta";
  meta.textContent = formatBytes(size);
  info.append(title, meta);

  const btn = document.createElement("button");
  btn.className = "btn btn-secondary";
  btn.type = "button";
  btn.textContent = "İndir";
  btn.addEventListener("click", () => triggerDownload(url, name));

  top.append(info, btn);
  card.appendChild(top);
  els.incomingFeed.prepend(card);

  if (state.receivedFiles.length >= 2) {
    els.zipBar.classList.remove("hidden");
    els.zipSummary.textContent = `${state.receivedFiles.length} dosya alındı`;
  }

  if (els.autoDownloadToggle.checked && batchTotal <= 1) {
    triggerDownload(url, name);
  }
}

function appendIncomingText(content) {
  els.emptyIncoming.classList.add("hidden");

  const card = document.createElement("div");
  card.className = "feed-item";

  const top = document.createElement("div");
  top.className = "feed-item-top";

  const title = document.createElement("span");
  title.className = "feed-meta";
  title.textContent = "Pano Metni";

  const copyBtn = document.createElement("button");
  copyBtn.className = "btn btn-secondary";
  copyBtn.type = "button";
  copyBtn.textContent = "Tek Tıkla Kopyala";
  copyBtn.addEventListener("click", async () => {
    const ok = await copyText(content);
    showToast(ok ? "Metin panoya kopyalandı." : "Kopyalama izni reddedildi.");
  });

  top.append(title, copyBtn);

  const body = document.createElement("div");
  body.className = "feed-text-body";
  body.textContent = content;

  card.append(top, body);
  els.incomingFeed.prepend(card);
}

function waitForBufferDrain(dc) {
  return new Promise((resolve) => {
    if (dc.bufferedAmount <= LOW_WATERMARK || dc.readyState !== "open") {
      resolve();
      return;
    }
    const onLow = () => {
      dc.removeEventListener("bufferedamountlow", onLow);
      resolve();
    };
    dc.addEventListener("bufferedamountlow", onLow);
    setTimeout(() => {
      dc.removeEventListener("bufferedamountlow", onLow);
      resolve();
    }, 100);
  });
}

function queueFiles(fileList) {
  if (!state.dc || state.dc.readyState !== "open") {
    showToast("Önce P2P bağlantısının kurulmasını bekleyin.");
    return;
  }
  const files = Array.from(fileList);
  if (files.length === 0) return;
  const total = files.length;
  for (let i = 0; i < files.length; i++) {
    state.sendQueue.push({ file: files[i], batchTotal: total, batchIndex: i });
  }
  if (!state.isSending) {
    processSendQueue();
  }
}

async function processSendQueue() {
  state.isSending = true;
  els.sendProgressWrap.classList.remove("hidden");

  while (state.sendQueue.length > 0) {
    const item = state.sendQueue.shift();
    const file = item.file;
    const dc = state.dc;
    if (!dc || dc.readyState !== "open") {
      break;
    }

    const fileId = makeId();
    dc.send(JSON.stringify({
      type: "file-start",
      id: fileId,
      name: file.name,
      size: file.size,
      mime: file.type || "application/octet-stream",
      batchTotal: item.batchTotal,
      batchIndex: item.batchIndex
    }));

    els.sendProgressName.textContent = file.name;
    els.sendProgressBar.style.width = "0%";
    const startedAt = performance.now();
    let offset = 0;

    while (offset < file.size) {
      if (!state.dc || state.dc.readyState !== "open") {
        break;
      }
      if (state.dc.bufferedAmount > HIGH_WATERMARK) {
        await waitForBufferDrain(state.dc);
      }
      const slice = file.slice(offset, offset + CHUNK_SIZE);
      const buf = await slice.arrayBuffer();
      state.dc.send(buf);
      offset += buf.byteLength;

      const pct = file.size > 0 ? Math.min(100, Math.round((offset / file.size) * 100)) : 100;
      const elapsedSec = Math.max(0.05, (performance.now() - startedAt) / 1000);
      const mbps = (offset / 1048576 / elapsedSec).toFixed(2);
      els.sendProgressBar.style.width = `${pct}%`;
      els.sendProgressStats.textContent = `${pct}% · ${mbps} MB/s`;
    }

    if (state.dc && state.dc.readyState === "open") {
      state.dc.send(JSON.stringify({ type: "file-end", id: fileId }));
    }
  }

  state.isSending = false;
  els.sendProgressWrap.classList.add("hidden");
  showToast("Dosya gönderimi tamamlandı.");
}

function sendTextMessage() {
  const text = els.clipboardInput.value;
  if (!text.trim()) {
    showToast("Gönderilecek metin boş.");
    return;
  }
  if (!state.dc || state.dc.readyState !== "open") {
    showToast("P2P bağlantı henüz açık değil.");
    return;
  }
  state.dc.send(JSON.stringify({
    type: "text",
    id: makeId(),
    content: text
  }));
  els.clipboardInput.value = "";
  showToast("Metin gönderildi.");
}

function startHostMode() {
  closeAllConnections();
  resetFeed();
  state.role = "host";
  els.homeView.classList.add("hidden");
  els.roomView.classList.remove("hidden");
  els.hostSetupCard.classList.remove("hidden");
  els.receiverJoinCard.classList.add("hidden");
  els.hostRoomCode.textContent = "------";
  els.qrBox.innerHTML = '<div class="qr-placeholder">QR hazırlanıyor...</div>';

  connectSignaling(() => {
    sendSignal({ type: "create" });
  });
}

function startReceiverMode(prefillCode) {
  closeAllConnections();
  resetFeed();
  state.role = "receiver";
  els.homeView.classList.add("hidden");
  els.roomView.classList.remove("hidden");
  els.hostSetupCard.classList.add("hidden");
  els.receiverJoinCard.classList.remove("hidden");
  els.joinCodeInput.value = prefillCode || "";
  setStatus("Oda kodu bekleniyor", "");

  if (prefillCode && /^\d{6}$/.test(prefillCode)) {
    joinRoom(prefillCode);
  } else {
    els.joinCodeInput.focus();
  }
}

function joinRoom(code) {
  const clean = code.replace(/\D/g, "").slice(0, 6);
  if (clean.length !== 6) {
    showToast("6 haneli sayısal oda kodunu girin.");
    return;
  }
  connectSignaling(() => {
    sendSignal({ type: "join", room: clean });
  });
}

function bindEvents() {
  els.wsUrlInput.value = getDefaultWsUrl();

  els.settingsToggleBtn.addEventListener("click", () => {
    els.settingsDrawer.classList.toggle("hidden");
  });

  els.saveWsBtn.addEventListener("click", () => {
    const val = els.wsUrlInput.value.trim();
    if (!val) return;
    localStorage.setItem("quickdrop_ws_url", val);
    els.settingsDrawer.classList.add("hidden");
    showToast("Signaling sunucu adresi kaydedildi.");
  });

  els.resetWsBtn.addEventListener("click", () => {
    localStorage.removeItem("quickdrop_ws_url");
    els.wsUrlInput.value = getDefaultWsUrl();
    els.settingsDrawer.classList.add("hidden");
    showToast("Varsayılan sunucu ayarına dönüldü.");
  });

  els.brandHomeBtn.addEventListener("click", openHome);
  els.backHomeBtn.addEventListener("click", openHome);
  els.chooseHostBtn.addEventListener("click", startHostMode);
  els.chooseReceiverBtn.addEventListener("click", () => startReceiverMode(""));
  els.newRoomBtn.addEventListener("click", startHostMode);

  els.copyCodeBtn.addEventListener("click", async () => {
    if (!state.room) return;
    const ok = await copyText(state.room);
    showToast(ok ? "Oda kodu kopyalandı." : "Kopyalanamadı.");
  });

  els.copyLinkBtn.addEventListener("click", async () => {
    if (!state.room) return;
    const ok = await copyText(getShareLink(state.room));
    showToast(ok ? "Alıcı linki kopyalandı." : "Kopyalanamadı.");
  });

  els.joinRoomBtn.addEventListener("click", () => {
    joinRoom(els.joinCodeInput.value);
  });

  els.joinCodeInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      joinRoom(els.joinCodeInput.value);
    }
  });

  els.dropzone.addEventListener("click", () => els.fileInput.click());
  els.fileInput.addEventListener("change", () => {
    queueFiles(els.fileInput.files);
    els.fileInput.value = "";
  });

  els.dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    els.dropzone.classList.add("dragover");
  });

  els.dropzone.addEventListener("dragleave", () => {
    els.dropzone.classList.remove("dragover");
  });

  els.dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    els.dropzone.classList.remove("dragover");
    if (e.dataTransfer && e.dataTransfer.files) {
      queueFiles(e.dataTransfer.files);
    }
  });

  els.sendTextBtn.addEventListener("click", sendTextMessage);

  els.pasteSendBtn.addEventListener("click", async () => {
    try {
      const txt = await navigator.clipboard.readText();
      els.clipboardInput.value = txt;
      showToast("Panodan yapıştırıldı.");
    } catch (_) {
      showToast("Tarayıcı pano okuma izni vermedi; kutuya elle yapıştırın.");
    }
  });

  els.downloadZipBtn.addEventListener("click", async () => {
    if (state.receivedFiles.length === 0) return;
    els.downloadZipBtn.disabled = true;
    els.downloadZipBtn.textContent = "Hazırlanıyor...";
    try {
      const zipBlob = await buildZipBlob(state.receivedFiles);
      const url = URL.createObjectURL(zipBlob);
      const stamp = new Date().toISOString().replace(/[:T.-]/g, "").slice(0, 14);
      triggerDownload(url, `QuickDrop_${stamp}.zip`);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } finally {
      els.downloadZipBtn.disabled = false;
      els.downloadZipBtn.textContent = "Tümünü ZIP İndir";
    }
  });

  const params = new URLSearchParams(window.location.search);
  const autoRoom = params.get("room");
  if (autoRoom && /^\d{6}$/.test(autoRoom)) {
    startReceiverMode(autoRoom);
  }
}

bindEvents();
