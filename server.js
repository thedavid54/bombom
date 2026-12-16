const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;

const HTML_CONTENT = `<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<title>BOMBOM Online — Topçu Savaşı</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; user-select: none; -webkit-user-select: none; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: #0f172a; font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; color: #f8fafc; }
  #gameCanvas { display: block; width: 100%; height: 100%; touch-action: none; }

  .overlay {
    position: fixed; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
    background: radial-gradient(circle at center, rgba(15,23,42,0.88) 0%, rgba(2,6,23,0.96) 100%);
    z-index: 20; padding: 16px; backdrop-filter: blur(6px);
  }
  .hidden { display: none !important; }

  .card {
    background: rgba(30, 41, 59, 0.92); border: 1px solid rgba(148, 163, 184, 0.25);
    border-radius: 20px; padding: 24px 20px; width: 100%; max-width: 420px;
    box-shadow: 0 20px 50px rgba(0,0,0,0.6); text-align: center;
  }

  h1.logo {
    font-size: 2.4rem; font-weight: 900; letter-spacing: 2px;
    background: linear-gradient(135deg, #fbbf24, #f97316, #ef4444);
    -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    margin-bottom: 4px; text-shadow: 0 4px 20px rgba(249,115,22,0.25);
  }
  .subtitle { font-size: 0.85rem; color: #94a3b8; margin-bottom: 18px; }

  .input-group { display: flex; gap: 8px; margin-bottom: 14px; }
  input[type="text"] {
    flex: 1; background: #0f172a; border: 1px solid #334155; border-radius: 12px;
    padding: 12px 14px; color: #fff; font-size: 0.95rem; outline: none; transition: border 0.2s;
  }
  input[type="text"]:focus { border-color: #f97316; }

  .btn {
    width: 100%; padding: 13px 16px; border: none; border-radius: 12px; font-size: 0.98rem;
    font-weight: 700; cursor: pointer; transition: transform 0.12s, filter 0.15s;
    display: flex; align-items: center; justify-content: center; gap: 8px; margin-bottom: 10px;
  }
  .btn:active { transform: scale(0.97); }
  .btn-primary { background: linear-gradient(135deg, #f97316, #ea580c); color: #fff; box-shadow: 0 4px 15px rgba(234,88,12,0.4); }
  .btn-blue { background: linear-gradient(135deg, #3b82f6, #2563eb); color: #fff; box-shadow: 0 4px 15px rgba(37,99,235,0.35); }
  .btn-green { background: linear-gradient(135deg, #10b981, #059669); color: #fff; box-shadow: 0 4px 15px rgba(5,150,105,0.35); }
  .btn-purple { background: linear-gradient(135deg, #8b5cf6, #7c3aed); color: #fff; }
  .btn-ghost { background: rgba(51, 65, 85, 0.7); color: #e2e8f0; border: 1px solid rgba(148,163,184,0.2); }
  .btn-danger { background: rgba(239, 68, 68, 0.18); color: #fca5a5; border: 1px solid rgba(239,68,68,0.4); }
  .btn-sm { padding: 9px 12px; font-size: 0.85rem; margin-bottom: 0; }

  .divider { display: flex; align-items: center; gap: 10px; color: #64748b; font-size: 0.78rem; margin: 12px 0; }
  .divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: #334155; }

  /* Lobi Animasyon Alanı */
  #lobbyCanvas {
    width: 100%; height: 150px; background: linear-gradient(180deg, #0b1120 0%, #1e293b 100%);
    border-radius: 14px; border: 1px solid #334155; margin-bottom: 14px; display: block;
  }

  .room-box {
    background: #0f172a; border: 1px dashed #475569; border-radius: 14px; padding: 12px; margin-bottom: 14px;
  }
  .room-code-big {
    font-size: 1.9rem; font-weight: 900; letter-spacing: 5px; color: #fbbf24; margin: 4px 0;
  }
  .share-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 8px; }

  .bot-offer {
    background: rgba(245, 158, 11, 0.12); border: 1px solid rgba(245, 158, 11, 0.4);
    border-radius: 12px; padding: 10px; margin-bottom: 12px; animation: pulseBorder 1.8s infinite;
  }
  @keyframes pulseBorder { 0%,100% { border-color: rgba(245,158,11,0.35); } 50% { border-color: rgba(245,158,11,0.9); } }

  /* HUD & Kontroller */
  #hud {
    position: fixed; top: 0; left: 0; right: 0; padding: 10px 14px;
    display: flex; justify-content: space-between; align-items: flex-start; pointer-events: none; z-index: 10;
  }
  .player-hud {
    background: rgba(15, 23, 42, 0.78); border: 1px solid rgba(148,163,184,0.2);
    border-radius: 12px; padding: 8px 12px; min-width: 125px; backdrop-filter: blur(4px);
  }
  .player-hud.active-turn { border-color: #fbbf24; box-shadow: 0 0 15px rgba(251,191,36,0.3); }
  .p-name { font-size: 0.8rem; font-weight: 700; margin-bottom: 4px; display: flex; justify-content: space-between; }
  .hp-bar { width: 100%; height: 8px; background: #334155; border-radius: 99px; overflow: hidden; }
  .hp-fill { height: 100%; transition: width 0.3s; }

  .center-hud {
    text-align: center; background: rgba(15,23,42,0.82); padding: 6px 14px;
    border-radius: 12px; border: 1px solid rgba(148,163,184,0.2); pointer-events: auto;
  }
  .wind-badge { font-size: 0.82rem; font-weight: 800; color: #38bdf8; }
  .turn-badge { font-size: 0.75rem; color: #fbbf24; margin-top: 2px; }

  #controls {
    position: fixed; bottom: 12px; left: 50%; transform: translateX(-50%);
    width: calc(100% - 24px); max-width: 540px;
    background: rgba(15, 23, 42, 0.88); border: 1px solid rgba(148,163,184,0.25);
    border-radius: 18px; padding: 12px 14px; z-index: 10; backdrop-filter: blur(6px);
  }
  .ctrl-row { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
  .ctrl-row:last-child { margin-bottom: 0; }
  .ctrl-label { font-size: 0.78rem; color: #94a3b8; width: 54px; font-weight: 700; }
  input[type="range"] { flex: 1; accent-color: #f97316; height: 6px; }
  .ctrl-val { font-size: 0.85rem; font-weight: 800; color: #fbbf24; width: 42px; text-align: right; }

  .sound-toggle {
    position: fixed; top: 12px; right: 12px; z-index: 30;
    background: rgba(30,41,59,0.85); border: 1px solid #475569; color: #fff;
    width: 38px; height: 38px; border-radius: 50%; font-size: 1.1rem; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
  }

  #countdownOverlay {
    position: fixed; inset: 0; z-index: 25; display: flex; flex-direction: column;
    align-items: center; justify-content: center; background: rgba(2,6,23,0.75);
    backdrop-filter: blur(4px); pointer-events: none;
  }
  .vs-text { font-size: 1.3rem; font-weight: 800; color: #fbbf24; margin-bottom: 8px; }
  .count-num { font-size: 4.5rem; font-weight: 900; color: #fff; text-shadow: 0 0 30px #f97316; }

  #toast {
    position: fixed; top: 64px; left: 50%; transform: translateX(-50%);
    background: #10b981; color: #fff; padding: 8px 16px; border-radius: 99px;
    font-size: 0.85rem; font-weight: 700; z-index: 50; opacity: 0; transition: opacity 0.25s; pointer-events: none;
  }
</style>
</head>
<body>

<button id="soundBtn" class="sound-toggle" title="Sesi Aç/Kapat">🔊</button>
<div id="toast">Kopyalandı!</div>

<!-- ANA MENÜ -->
<div id="menuOverlay" class="overlay">
  <div class="card">
    <h1 class="logo">BOMBOM</h1>
    <p class="subtitle">Rüzgarı hesapla, açını ayarla, rakibini indir!</p>

    <div class="input-group">
      <input type="text" id="playerNameInput" maxlength="14" placeholder="Oyuncu Adın (Örn: Komutan)">
    </div>

    <button id="btnQuickMatch" class="btn btn-primary">⚡ Hızlı Eşleşme (Online)</button>
    <button id="btnInviteFriend" class="btn btn-blue">🔗 Arkadaşını Davet Et (Oda Kur)</button>

    <div class="input-group" style="margin-top:4px;">
      <input type="text" id="joinCodeInput" maxlength="6" placeholder="Oda Kodu (Örn: A7K9M)" style="text-transform:uppercase; font-weight:700; letter-spacing:2px;">
      <button id="btnJoinCode" class="btn btn-green" style="width:auto; padding:0 18px; margin-bottom:0;">Katıl</button>
    </div>

    <div class="divider">ÇEVRİMDIŞI MODLAR</div>

    <button id="btnVsBot" class="btn btn-purple">🤖 Yapay Zekaya Karşı</button>
    <button id="btnLocal2P" class="btn btn-ghost">📱 Aynı Cihazda 2 Kişi</button>
  </div>
</div>

<!-- ORTAK LOBİ / BEKLEME EKRANI (DANS EDEN ÇÖP ADAMLAR) -->
<div id="lobbyOverlay" class="overlay hidden">
  <div class="card">
    <h2 id="lobbyTitle" style="font-size:1.25rem; margin-bottom:4px; color:#fbbf24;">Rakip Aranıyor...</h2>
    <p id="lobbySub" style="font-size:0.84rem; color:#94a3b8; margin-bottom:12px;">Bekleme Süresi: <span id="lobbyTimer">00:00</span></p>

    <canvas id="lobbyCanvas" width="380" height="150"></canvas>

    <!-- Arkadaş Davet Kutusu -->
    <div id="inviteBox" class="room-box hidden">
      <div style="font-size:0.75rem; color:#94a3b8;">ODA KODU</div>
      <div id="displayRoomCode" class="room-code-big">-----</div>
      <div style="font-size:0.75rem; color:#cbd5e1;">Kodu veya davet linkini arkadaşına gönder:</div>
      <div class="share-row">
        <button id="btnCopyInvite" class="btn btn-ghost btn-sm">📋 Linki Kopyala</button>
        <button id="btnShareWhatsapp" class="btn btn-green btn-sm">💬 Paylaş / WP</button>
      </div>
    </div>

    <!-- 30. Saniye Bot Teklifi -->
    <div id="botOfferBox" class="bot-offer hidden">
      <div style="font-size:0.82rem; color:#fde68a; margin-bottom:8px;">Şimdilik uygun rakip bulunamadı. Beklerken yapay zeka ile ısınmak ister misin?</div>
      <button id="btnAcceptBotWarmup" class="btn btn-primary btn-sm">🤖 Yapay Zeka ile Isın</button>
    </div>

    <button id="btnCancelLobby" class="btn btn-danger" style="margin-bottom:0;">✖ İptal Et ve Menüye Dön</button>
  </div>
</div>

<!-- 3-2-1 MAÇ BAŞLANGIÇ EKRANI -->
<div id="countdownOverlay" class="hidden">
  <div id="vsBanner" class="vs-text">Oyuncu 1 VS Oyuncu 2</div>
  <div id="countdownNum" class="count-num">3</div>
</div>

<!-- OYUN SONU EKRANI -->
<div id="gameOverOverlay" class="overlay hidden">
  <div class="card">
    <div id="winnerEmoji" style="font-size:3rem; margin-bottom:6px;">🏆</div>
    <h2 id="winnerTitle" style="font-size:1.5rem; margin-bottom:6px;">KAZANDIN!</h2>
    <p id="winnerDesc" style="font-size:0.88rem; color:#94a3b8; margin-bottom:18px;"></p>

    <button id="btnRematch" class="btn btn-primary">🔄 Rövanş İste</button>
    <button id="btnBackToMenu" class="btn btn-ghost" style="margin-bottom:0;">🏠 Ana Menüye Dön</button>
  </div>
</div>

<!-- HUD -->
<div id="hud" class="hidden">
  <div id="hudP1" class="player-hud">
    <div class="p-name"><span id="nameP1">Oyuncu 1</span><span id="hpTextP1">100</span></div>
    <div class="hp-bar"><div id="hpBarP1" class="hp-fill" style="width:100%; background:#3b82f6;"></div></div>
  </div>

  <div class="center-hud">
    <div id="windText" class="wind-badge">Rüzgar: 0</div>
    <div id="turnText" class="turn-badge">Sıra: Oyuncu 1</div>
  </div>

  <div id="hudP2" class="player-hud">
    <div class="p-name"><span id="nameP2">Oyuncu 2</span><span id="hpTextP2">100</span></div>
    <div class="hp-bar"><div id="hpBarP2" class="hp-fill" style="width:100%; background:#ef4444;"></div></div>
  </div>
</div>

<!-- KONTROL PANELİ -->
<div id="controls" class="hidden">
  <div class="ctrl-row">
    <span class="ctrl-label">AÇI</span>
    <input type="range" id="angleSlider" min="10" max="170" value="45">
    <span id="angleVal" class="ctrl-val">45°</span>
  </div>
  <div class="ctrl-row">
    <span class="ctrl-label">GÜÇ</span>
    <input type="range" id="powerSlider" min="15" max="100" value="55">
    <span id="powerVal" class="ctrl-val">55%</span>
  </div>
  <div class="ctrl-row" style="margin-top:6px;">
    <button id="btnMoveLeft" class="btn btn-ghost btn-sm" style="width:52px;">◀</button>
    <button id="btnFire" class="btn btn-primary btn-sm" style="flex:1; font-size:1rem; padding:11px;">🔥 ATEŞ ET</button>
    <button id="btnMoveRight" class="btn btn-ghost btn-sm" style="width:52px;">▶</button>
  </div>
</div>

<canvas id="gameCanvas"></canvas>

<script>
(() => {
  // --- SES MOTORU (Web Audio API - Harici Dosya Gerektirmez) ---
  let audioCtx = null;
  let soundEnabled = true;
  let musicInterval = null;
  let beatStep = 0;

  function initAudio() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  }

  function playTone(freq, duration, type = 'sine', vol = 0.08) {
    if (!soundEnabled) return;
    initAudio();
    if (!audioCtx) return;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    gain.gain.setValueAtTime(vol, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  }

  function playExplosionSound() {
    if (!soundEnabled) return;
    initAudio();
    if (!audioCtx) return;
    const bufferSize = audioCtx.sampleRate * 0.45;
    const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (audioCtx.sampleRate * 0.12));
    const noise = audioCtx.createBufferSource();
    noise.buffer = buffer;
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 320;
    const gain = audioCtx.createGain();
    gain.gain.value = 0.35;
    noise.connect(filter);
    filter.connect(gain);
    gain.connect(audioCtx.destination);
    noise.start();
  }

  function startLobbyMusic() {
    stopLobbyMusic();
    const notes = [261.63, 329.63, 392.00, 329.63, 293.66, 349.23, 440.00, 392.00];
    musicInterval = setInterval(() => {
      if (!soundEnabled) return;
      const note = notes[beatStep % notes.length];
      playTone(note, 0.22, 'triangle', 0.06);
      if (beatStep % 2 === 0) playTone(130.81, 0.15, 'sine', 0.07);
      beatStep++;
    }, 340);
  }

  function stopLobbyMusic() {
    if (musicInterval) { clearInterval(musicInterval); musicInterval = null; }
  }

  document.getElementById('soundBtn').addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    document.getElementById('soundBtn').textContent = soundEnabled ? '🔊' : '🔇';
    if (!soundEnabled) stopLobbyMusic();
    else if (!document.getElementById('lobbyOverlay').classList.contains('hidden')) startLobbyMusic();
  });

  // --- YARDIMCI UI FONKSİYONLARI ---
  function showToast(msg, bg = '#10b981') {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.style.background = bg;
    t.style.opacity = '1';
    setTimeout(() => { t.style.opacity = '0'; }, 2400);
  }

  function getPlayerName() {
    const val = document.getElementById('playerNameInput').value.trim();
    if (val) {
      localStorage.setItem('bombom_nick', val);
      return val;
    }
    return localStorage.getItem('bombom_nick') || 'Oyuncu_' + Math.floor(100 + Math.random() * 899);
  }

  const savedNick = localStorage.getItem('bombom_nick');
  if (savedNick) document.getElementById('playerNameInput').value = savedNick;

  // --- DANS EDEN ÇÖP ADAMLAR (LOBİ ANİMASYONU) ---
  const lobbyCanvas = document.getElementById('lobbyCanvas');
  const lctx = lobbyCanvas.getContext('2d');
  let lobbyAnimId = null;
  let lobbyStartTime = 0;
  let lobbyTimerInterval = null;

  function drawStickDancer(ctx, x, y, phase, color, scale = 1) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';

    const bounce = Math.abs(Math.sin(phase)) * 10;
    const sway = Math.cos(phase * 0.5) * 6;
    const hipY = -28 - bounce;
    const shoulderY = -56 - bounce;
    const headY = -70 - bounce;

    // Gölge
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.ellipse(0, 2, 16 - bounce * 0.4, 4, 0, 0, Math.PI * 2);
    ctx.fill();

    // Kafa
    ctx.beginPath();
    ctx.arc(sway * 1.2, headY, 10, 0, Math.PI * 2);
    ctx.stroke();

    // Gövde
    ctx.beginPath();
    ctx.moveTo(sway, shoulderY);
    ctx.lineTo(0, hipY);
    ctx.stroke();

    // Kollar (ritme göre yukarı-aşağı dans)
    const armWaveL = Math.sin(phase) * 18;
    const armWaveR = Math.cos(phase) * 18;
    ctx.beginPath();
    ctx.moveTo(sway, shoulderY + 4);
    ctx.lineTo(-16, shoulderY - 6 + armWaveL);
    ctx.lineTo(-24, shoulderY - 22 - armWaveL * 0.5);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(sway, shoulderY + 4);
    ctx.lineTo(16, shoulderY - 6 + armWaveR);
    ctx.lineTo(24, shoulderY - 22 - armWaveR * 0.5);
    ctx.stroke();

    // Bacaklar
    const legKick = Math.sin(phase) * 10;
    ctx.beginPath();
    ctx.moveTo(0, hipY);
    ctx.lineTo(-12 - legKick * 0.4, -14 - bounce * 0.5);
    ctx.lineTo(-16 - legKick, 0);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, hipY);
    ctx.lineTo(12 + legKick * 0.4, -14 - bounce * 0.5);
    ctx.lineTo(16 + legKick, 0);
    ctx.stroke();

    ctx.restore();
  }

  function renderLobbyAnimation(now) {
    const t = (now - lobbyStartTime) / 180;
    lctx.clearRect(0, 0, lobbyCanvas.width, lobbyCanvas.height);

    // Zemin çizgisi
    lctx.strokeStyle = '#334155';
    lctx.lineWidth = 2;
    lctx.beginPath();
    lctx.moveTo(20, 132);
    lctx.lineTo(360, 132);
    lctx.stroke();

    // Sahne ışıkları
    const grad = lctx.createRadialGradient(190, 20, 10, 190, 80, 170);
    grad.addColorStop(0, 'rgba(251, 191, 36, 0.16)');
    grad.addColorStop(1, 'rgba(15, 23, 42, 0)');
    lctx.fillStyle = grad;
    lctx.fillRect(0, 0, 380, 150);

    // 3 Dansçı Çöp Adam
    drawStickDancer(lctx, 105, 130, t, '#38bdf8', 0.92);
    drawStickDancer(lctx, 190, 130, t + 1.1, '#fbbf24', 1.05);
    drawStickDancer(lctx, 275, 130, t + 2.2, '#f472b6', 0.92);

    // Uçuşan Müzik Notaları
    lctx.fillStyle = '#fde68a';
    lctx.font = 'bold 16px sans-serif';
    const noteY1 = 35 - ((t * 8) % 25);
    const noteY2 = 42 - (((t + 2) * 8) % 25);
    lctx.globalAlpha = Math.max(0, 1 - ((t * 8) % 25) / 25);
    lctx.fillText('♪', 142 + Math.sin(t) * 6, noteY1);
    lctx.globalAlpha = Math.max(0, 1 - (((t + 2) * 8) % 25) / 25);
    lctx.fillText('♫', 232 + Math.cos(t) * 6, noteY2);
    lctx.globalAlpha = 1;

    lobbyAnimId = requestAnimationFrame(renderLobbyAnimation);
  }

  function openLobby(mode, roomCode = '') {
    initAudio();
    document.getElementById('menuOverlay').classList.add('hidden');
    document.getElementById('gameOverOverlay').classList.add('hidden');
    document.getElementById('lobbyOverlay').classList.remove('hidden');
    document.getElementById('botOfferBox').classList.add('hidden');

    const inviteBox = document.getElementById('inviteBox');
    if (mode === 'invite') {
      document.getElementById('lobbyTitle').textContent = 'Arkadaşın Bekleniyor...';
      inviteBox.classList.remove('hidden');
      document.getElementById('displayRoomCode').textContent = roomCode;
    } else {
      document.getElementById('lobbyTitle').textContent = 'Rakip Aranıyor...';
      inviteBox.classList.add('hidden');
    }

    lobbyStartTime = performance.now();
    if (lobbyAnimId) cancelAnimationFrame(lobbyAnimId);
    lobbyAnimId = requestAnimationFrame(renderLobbyAnimation);
    startLobbyMusic();

    let seconds = 0;
    document.getElementById('lobbyTimer').textContent = '00:00';
    if (lobbyTimerInterval) clearInterval(lobbyTimerInterval);
    lobbyTimerInterval = setInterval(() => {
      seconds++;
      const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
      const ss = String(seconds % 60).padStart(2, '0');
      document.getElementById('lobbyTimer').textContent = mm + ':' + ss;
      if (mode === 'quick' && seconds === 30) {
        document.getElementById('botOfferBox').classList.remove('hidden');
      }
    }, 1000);
  }

  function closeLobby() {
    document.getElementById('lobbyOverlay').classList.add('hidden');
    if (lobbyAnimId) { cancelAnimationFrame(lobbyAnimId); lobbyAnimId = null; }
    if (lobbyTimerInterval) { clearInterval(lobbyTimerInterval); lobbyTimerInterval = null; }
    stopLobbyMusic();
  }

  // --- WEBSOCKET ONLINE BAĞLANTI YÖNETİMİ ---
  let ws = null;
  let currentRoomCode = null;
  let myPlayerIndex = 0; // 0 = Sol (P1), 1 = Sağ (P2)
  let gameMode = 'bot'; // 'online' | 'bot' | 'local'

  function connectWS(onOpenCallback) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      onOpenCallback();
      return;
    }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(proto + '//' + location.host);

    ws.onopen = () => {
      if (onOpenCallback) onOpenCallback();
    };

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);

      if (msg.type === 'room_created') {
        currentRoomCode = msg.code;
        openLobby('invite', msg.code);
      }
      else if (msg.type === 'waiting_quick') {
        openLobby('quick');
      }
      else if (msg.type === 'error') {
        closeLobby();
        document.getElementById('menuOverlay').classList.remove('hidden');
        showToast(msg.message, '#ef4444');
      }
      else if (msg.type === 'match_start') {
        closeLobby();
        currentRoomCode = msg.code;
        myPlayerIndex = msg.playerIndex;
        gameMode = 'online';
        startMatchWithCountdown(msg.players[0], msg.players[1], msg.seed, msg.wind);
      }
      else if (msg.type === 'opponent_move') {
        if (gameState.players[msg.playerIndex]) {
          gameState.players[msg.playerIndex].x = msg.x;
          gameState.players[msg.playerIndex].angle = msg.angle;
        }
      }
      else if (msg.type === 'opponent_fire') {
        executeShot(msg.playerIndex, msg.x, msg.angle, msg.power, msg.nextWind);
      }
      else if (msg.type === 'rematch_requested') {
        showToast('Rakip rövanş istiyor! Kabul etmek için Rövanş İste\'ye bas.', '#3b82f6');
      }
      else if (msg.type === 'opponent_left') {
        if (!gameState.isOver && !document.getElementById('hud').classList.contains('hidden')) {
          endGame(myPlayerIndex, 'Rakip oyundan ayrıldı — Hükmen Kazandın!');
        } else {
          closeLobby();
          document.getElementById('menuOverlay').classList.remove('hidden');
          showToast('Rakip odadan ayrıldı.', '#ef4444');
        }
      }
    };

    ws.onclose = () => {
      // Kısa kopmalarda hemen düşürme; sadece aktif lobideyse uyar
      if (!document.getElementById('lobbyOverlay').classList.contains('hidden')) {
        closeLobby();
        document.getElementById('menuOverlay').classList.remove('hidden');
        showToast('Sunucu bağlantısı kesildi.', '#ef4444');
      }
    };
  }

  // URL parametresinden otomatik odaya giriş (?room=KOD)
  window.addEventListener('load', () => {
    const params = new URLSearchParams(window.location.search);
    const roomParam = params.get('room');
    if (roomParam) {
      const cleanCode = roomParam.trim().toUpperCase();
      document.getElementById('joinCodeInput').value = cleanCode;
      window.history.replaceState({}, document.title, window.location.pathname);
      setTimeout(() => {
        connectWS(() => {
          ws.send(JSON.stringify({ type: 'join_room', code: cleanCode, name: getPlayerName() }));
        });
      }, 300);
    }
  });

  // Menü Butonları
  document.getElementById('btnQuickMatch').addEventListener('click', () => {
    connectWS(() => {
      ws.send(JSON.stringify({ type: 'quick_match', name: getPlayerName() }));
    });
  });

  document.getElementById('btnInviteFriend').addEventListener('click', () => {
    connectWS(() => {
      ws.send(JSON.stringify({ type: 'create_room', name: getPlayerName() }));
    });
  });

  document.getElementById('btnJoinCode').addEventListener('click', () => {
    const code = document.getElementById('joinCodeInput').value.trim().toUpperCase();
    if (code.length < 4) { showToast('Geçerli bir oda kodu gir!', '#ef4444'); return; }
    connectWS(() => {
      ws.send(JSON.stringify({ type: 'join_room', code, name: getPlayerName() }));
    });
  });

  document.getElementById('btnCopyInvite').addEventListener('click', () => {
    const url = location.origin + '/?room=' + currentRoomCode;
    navigator.clipboard.writeText(url).then(() => showToast('Davet linki kopyalandı!'));
  });

  document.getElementById('btnShareWhatsapp').addEventListener('click', () => {
    const url = location.origin + '/?room=' + currentRoomCode;
    const text = 'BOMBOM Online\'da kapışalım! Oda Kodum: ' + currentRoomCode + ' — Hemen katıl: ' + url;
    if (navigator.share) {
      navigator.share({ title: 'BOMBOM Online Daveti', text, url }).catch(() => {});
    } else {
      window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
    }
  });

  document.getElementById('btnCancelLobby').addEventListener('click', () => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'leave_room' }));
    }
    currentRoomCode = null;
    closeLobby();
    document.getElementById('menuOverlay').classList.remove('hidden');
  });

  document.getElementById('btnAcceptBotWarmup').addEventListener('click', () => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'leave_room' }));
    closeLobby();
    gameMode = 'bot';
    myPlayerIndex = 0;
    startMatchWithCountdown(getPlayerName(), 'Yapay Zeka 🤖', Date.now(), Math.floor(Math.random() * 11) - 5);
  });

  document.getElementById('btnVsBot').addEventListener('click', () => {
    initAudio();
    gameMode = 'bot';
    myPlayerIndex = 0;
    startMatchWithCountdown(getPlayerName(), 'Yapay Zeka 🤖', Date.now(), Math.floor(Math.random() * 11) - 5);
  });

  document.getElementById('btnLocal2P').addEventListener('click', () => {
    initAudio();
    gameMode = 'local';
    myPlayerIndex = 0;
    startMatchWithCountdown('1. Oyuncu', '2. Oyuncu', Date.now(), Math.floor(Math.random() * 11) - 5);
  });

  // --- OYUN FİZİĞİ VE ÇİZİM MOTORU ---
  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');
  const W = 1200;
  const H = 650;
  canvas.width = W;
  canvas.height = H;

  const gameState = {
    terrain: new Float32Array(W),
    players: [],
    turn: 0,
    wind: 0,
    projectile: null,
    particles: [],
    isOver: false,
    locked: false
  };

  function mulberry32(a) {
    return function() {
      let t = a += 0x6D2B79F5;
      t = Math.imul(t ^ t >>> 15, t | 1);
      t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function generateTerrain(seed) {
    const rand = mulberry32(seed);
    const p1 = rand() * Math.PI * 2;
    const p2 = rand() * Math.PI * 2;
    const p3 = rand() * Math.PI * 2;
    for (let x = 0; x < W; x++) {
      const h = 420
        + Math.sin(x * 0.0045 + p1) * 75
        + Math.sin(x * 0.012 + p2) * 35
        + Math.cos(x * 0.025 + p3) * 14;
      gameState.terrain[x] = Math.max(230, Math.min(580, h));
    }
  }

  function startMatchWithCountdown(name1, name2, seed, initialWind) {
    document.getElementById('menuOverlay').classList.add('hidden');
    document.getElementById('gameOverOverlay').classList.add('hidden');
    document.getElementById('hud').classList.remove('hidden');
    document.getElementById('controls').classList.remove('hidden');

    generateTerrain(seed);
    gameState.players = [
      { name: name1, x: 180, hp: 100, angle: 45, power: 55, color: '#3b82f6' },
      { name: name2, x: W - 180, hp: 100, angle: 135, power: 55, color: '#ef4444' }
    ];
    gameState.turn = 0;
    gameState.wind = initialWind;
    gameState.projectile = null;
    gameState.particles = [];
    gameState.isOver = false;
    gameState.locked = true;

    document.getElementById('nameP1').textContent = name1;
    document.getElementById('nameP2').textContent = name2;
    updateHUD();
    syncControlsToTurn();

    // 3-2-1 Geri Sayım
    const cdOverlay = document.getElementById('countdownOverlay');
    const cdNum = document.getElementById('countdownNum');
    document.getElementById('vsBanner').textContent = name1 + '  ⚔️  ' + name2;
    cdOverlay.classList.remove('hidden');

    let count = 3;
    cdNum.textContent = count;
    playTone(523.25, 0.15);

    const cdTimer = setInterval(() => {
      count--;
      if (count > 0) {
        cdNum.textContent = count;
        playTone(523.25, 0.15);
      } else if (count === 0) {
        cdNum.textContent = 'BAŞLA!';
        playTone(783.99, 0.25);
      } else {
        clearInterval(cdTimer);
        cdOverlay.classList.add('hidden');
        gameState.locked = false;
        checkBotTurn();
      }
    }, 650);
  }

  function updateHUD() {
    const p1 = gameState.players[0];
    const p2 = gameState.players[1];
    document.getElementById('hpTextP1').textContent = Math.max(0, Math.round(p1.hp));
    document.getElementById('hpTextP2').textContent = Math.max(0, Math.round(p2.hp));
    document.getElementById('hpBarP1').style.width = Math.max(0, p1.hp) + '%';
    document.getElementById('hpBarP2').style.width = Math.max(0, p2.hp) + '%';

    document.getElementById('hudP1').classList.toggle('active-turn', gameState.turn === 0);
    document.getElementById('hudP2').classList.toggle('active-turn', gameState.turn === 1);

    const w = gameState.wind;
    const wArrow = w > 0 ? ' ➔'.repeat(Math.min(3, Math.ceil(w / 2))) : w < 0 ? ' ⬅'.repeat(Math.min(3, Math.ceil(Math.abs(w) / 2))) : ' •';
    document.getElementById('windText').textContent = 'Rüzgar: ' + w + wArrow;
    document.getElementById('turnText').textContent = 'Sıra: ' + gameState.players[gameState.turn].name;
  }

  function canControlCurrentTurn() {
    if (gameState.isOver || gameState.locked || gameState.projectile) return false;
    if (gameMode === 'local') return true;
    if (gameMode === 'bot') return gameState.turn === 0;
    if (gameMode === 'online') return gameState.turn === myPlayerIndex;
    return false;
  }

  function syncControlsToTurn() {
    const p = gameState.players[gameState.turn];
    if (!p) return;
    document.getElementById('angleSlider').value = p.angle;
    document.getElementById('angleVal').textContent = p.angle + '°';
    document.getElementById('powerSlider').value = p.power;
    document.getElementById('powerVal').textContent = p.power + '%';
  }

  // Kontrol Etkileşimleri
  const angleSlider = document.getElementById('angleSlider');
  const powerSlider = document.getElementById('powerSlider');

  angleSlider.addEventListener('input', () => {
    if (!canControlCurrentTurn()) return;
    const p = gameState.players[gameState.turn];
    p.angle = Number(angleSlider.value);
    document.getElementById('angleVal').textContent = p.angle + '°';
    if (gameMode === 'online' && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'player_move', x: p.x, angle: p.angle }));
    }
  });

  powerSlider.addEventListener('input', () => {
    if (!canControlCurrentTurn()) return;
    const p = gameState.players[gameState.turn];
    p.power = Number(powerSlider.value);
    document.getElementById('powerVal').textContent = p.power + '%';
  });

  function moveTank(dx) {
    if (!canControlCurrentTurn()) return;
    const p = gameState.players[gameState.turn];
    p.x = Math.max(50, Math.min(W - 50, p.x + dx));
    if (gameMode === 'online' && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'player_move', x: p.x, angle: p.angle }));
    }
  }

  document.getElementById('btnMoveLeft').addEventListener('click', () => moveTank(-18));
  document.getElementById('btnMoveRight').addEventListener('click', () => moveTank(18));

  document.getElementById('btnFire').addEventListener('click', () => {
    if (!canControlCurrentTurn()) return;
    const p = gameState.players[gameState.turn];
    const nextWind = Math.max(-6, Math.min(6, gameState.wind + (Math.floor(Math.random() * 5) - 2)));

    if (gameMode === 'online' && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: 'player_fire',
        x: p.x,
        angle: p.angle,
        power: p.power,
        nextWind
      }));
    }
    executeShot(gameState.turn, p.x, p.angle, p.power, nextWind);
  });

  function executeShot(playerIdx, x, angle, power, nextWind) {
    const p = gameState.players[playerIdx];
    p.x = x;
    p.angle = angle;
    p.power = power;
    gameState.locked = true;
    gameState.pendingWind = nextWind;

    const rad = (angle * Math.PI) / 180;
    const speed = power * 0.24;
    const startY = gameState.terrain[Math.round(p.x)] - 18;

    gameState.projectile = {
      owner: playerIdx,
      x: p.x + Math.cos(rad) * 22,
      y: startY - Math.sin(rad) * 22,
      vx: Math.cos(rad) * speed,
      vy: -Math.sin(rad) * speed
    };
    playTone(220, 0.18, 'sawtooth', 0.12);
  }

  function explodeAt(ex, ey) {
    playExplosionSound();
    const radius = 52;

    // Patlama partikülleri
    for (let i = 0; i < 36; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 1.5 + Math.random() * 6;
      gameState.particles.push({
        x: ex, y: ey,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 2,
        life: 1,
        color: i % 2 === 0 ? '#fbbf24' : '#ef4444'
      });
    }

    // Araziyi oy
    for (let x = Math.max(0, Math.floor(ex - radius)); x < Math.min(W, Math.ceil(ex + radius)); x++) {
      const dx = x - ex;
      const dy = Math.sqrt(Math.max(0, radius * radius - dx * dx));
      if (gameState.terrain[x] < ey + dy) {
        gameState.terrain[x] = Math.min(H - 15, Math.max(gameState.terrain[x], ey + dy * 0.85));
      }
    }

    // Hasar hesapla
    gameState.players.forEach((pl) => {
      const py = gameState.terrain[Math.round(pl.x)] - 12;
      const dist = Math.hypot(pl.x - ex, py - ey);
      if (dist < radius + 24) {
        const dmg = Math.round((1 - dist / (radius + 24)) * 46);
        pl.hp = Math.max(0, pl.hp - dmg);
      }
    });

    updateHUD();

    // Kazanan kontrolü
    if (gameState.players[0].hp <= 0 || gameState.players[1].hp <= 0) {
      const winnerIdx = gameState.players[0].hp <= 0 ? 1 : 0;
      setTimeout(() => {
        endGame(winnerIdx, gameState.players[winnerIdx].name + ' rakibini yok etti!');
      }, 600);
      return;
    }

    // Sıra değişimi
    gameState.turn = gameState.turn === 0 ? 1 : 0;
    gameState.wind = gameState.pendingWind;
    gameState.locked = false;
    updateHUD();
    syncControlsToTurn();
    checkBotTurn();
  }

  function checkBotTurn() {
    if (gameMode === 'bot' && gameState.turn === 1 && !gameState.isOver) {
      gameState.locked = true;
      setTimeout(() => {
        if (gameState.isOver) return;
        const bot = gameState.players[1];
        const target = gameState.players[0];
        const dist = bot.x - target.x;
        const angle = Math.round(118 + Math.random() * 24);
        const rad = ((180 - angle) * Math.PI) / 180;
        const g = 0.28;
        let estSpeed = Math.sqrt((dist * g) / Math.sin(2 * rad));
        estSpeed += gameState.wind * 0.55 + (Math.random() * 2.2 - 1.1);
        const power = Math.max(25, Math.min(98, Math.round(estSpeed / 0.24)));

        bot.angle = angle;
        bot.power = power;
        syncControlsToTurn();
        const nextWind = Math.max(-6, Math.min(6, gameState.wind + (Math.floor(Math.random() * 5) - 2)));
        executeShot(1, bot.x, angle, power, nextWind);
      }, 1100);
    }
  }

  function endGame(winnerIdx, desc) {
    gameState.isOver = true;
    document.getElementById('controls').classList.add('hidden');
    document.getElementById('gameOverOverlay').classList.remove('hidden');

    const isMeWinner = (gameMode === 'local') ? true : (winnerIdx === myPlayerIndex);
    document.getElementById('winnerEmoji').textContent = isMeWinner ? '🏆' : '💥';
    document.getElementById('winnerTitle').textContent = gameMode === 'local'
      ? (gameState.players[winnerIdx].name + ' KAZANDI!')
      : (isMeWinner ? 'ZAFER SENİN!' : 'YENİLDİN!');
    document.getElementById('winnerDesc').textContent = desc;
  }

  document.getElementById('btnRematch').addEventListener('click', () => {
    if (gameMode === 'online' && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'request_rematch' }));
      showToast('Rövanş isteği gönderildi, rakip bekleniyor...', '#3b82f6');
    } else if (gameMode === 'bot') {
      startMatchWithCountdown(getPlayerName(), 'Yapay Zeka 🤖', Date.now(), Math.floor(Math.random() * 11) - 5);
    } else {
      startMatchWithCountdown('1. Oyuncu', '2. Oyuncu', Date.now(), Math.floor(Math.random() * 11) - 5);
    }
  });

  document.getElementById('btnBackToMenu').addEventListener('click', () => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'leave_room' }));
    currentRoomCode = null;
    document.getElementById('gameOverOverlay').classList.add('hidden');
    document.getElementById('hud').classList.add('hidden');
    document.getElementById('controls').classList.add('hidden');
    document.getElementById('menuOverlay').classList.remove('hidden');
  });

  // --- ANA OYUN DÖNGÜSÜ ---
  function gameLoop() {
    // Gökyüzü
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#020617');
    sky.addColorStop(0.6, '#0f172a');
    sky.addColorStop(1, '#1e293b');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Arazi
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let x = 0; x < W; x += 2) ctx.lineTo(x, gameState.terrain[x]);
    ctx.lineTo(W, H);
    ctx.closePath();
    const groundGrad = ctx.createLinearGradient(0, 260, 0, H);
    groundGrad.addColorStop(0, '#10b981');
    groundGrad.addColorStop(0.15, '#065f46');
    groundGrad.addColorStop(1, '#022c22');
    ctx.fillStyle = groundGrad;
    ctx.fill();

    // Tanklar
    gameState.players.forEach((p, idx) => {
      const tx = Math.round(p.x);
      const ty = gameState.terrain[tx];
      const rad = (p.angle * Math.PI) / 180;

      // Namlu
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tx, ty - 14);
      ctx.lineTo(tx + Math.cos(rad) * 26, ty - 14 - Math.sin(rad) * 26);
      ctx.stroke();

      // Gövde
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.roundRect(tx - 18, ty - 16, 36, 16, 6);
      ctx.fill();

      // Kule
      ctx.beginPath();
      ctx.arc(tx, ty - 16, 10, Math.PI, 0);
      ctx.fill();

      // Sıra göstergesi oku
      if (!gameState.isOver && gameState.turn === idx && !gameState.projectile) {
        const bob = Math.sin(performance.now() / 180) * 4;
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.moveTo(tx, ty - 38 + bob);
        ctx.lineTo(tx - 7, ty - 48 + bob);
        ctx.lineTo(tx + 7, ty - 48 + bob);
        ctx.closePath();
        ctx.fill();
      }
    });

    // Mermi Fiziği
    const proj = gameState.projectile;
    if (proj) {
      proj.vx += gameState.wind * 0.008;
      proj.vy += 0.28;
      proj.x += proj.vx;
      proj.y += proj.vy;

      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      ctx.arc(proj.x, proj.y, 6, 0, Math.PI * 2);
      ctx.fill();

      const ix = Math.round(proj.x);
      if (ix < 0 || ix >= W || proj.y > H) {
        gameState.projectile = null;
        gameState.turn = gameState.turn === 0 ? 1 : 0;
        gameState.wind = gameState.pendingWind;
        gameState.locked = false;
        updateHUD();
        syncControlsToTurn();
        checkBotTurn();
      } else if (proj.y >= gameState.terrain[ix]) {
        const hitX = proj.x;
        const hitY = proj.y;
        gameState.projectile = null;
        explodeAt(hitX, hitY);
      }
    }

    // Partiküller
    for (let i = gameState.particles.length - 1; i >= 0; i--) {
      const pt = gameState.particles[i];
      pt.x += pt.vx;
      pt.y += pt.vy;
      pt.vy += 0.15;
      pt.life -= 0.03;
      if (pt.life <= 0) {
        gameState.particles.splice(i, 1);
      } else {
        ctx.globalAlpha = pt.life;
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }

    requestAnimationFrame(gameLoop);
  }

  requestAnimationFrame(gameLoop);
})();
</script>
</body>
</html>`;

// --- HTTP SUNUCUSU ---
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(HTML_CONTENT);
});

// --- WEBSOCKET ODA VE EŞLEŞME SUNUCUSU ---
const wss = new WebSocketServer({ server });
const rooms = new Map();
let quickQueue = null;

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(code) ? generateRoomCode() : code;
}

function startRoomMatch(room) {
  const seed = Math.floor(Math.random() * 1000000);
  const wind = Math.floor(Math.random() * 11) - 5;
  const names = [room.players[0].name, room.players[1].name];
  room.rematchVotes = new Set();

  room.players.forEach((p, idx) => {
    if (p.ws.readyState === 1) {
      p.ws.send(JSON.stringify({
        type: 'match_start',
        code: room.code,
        playerIndex: idx,
        players: names,
        seed,
        wind
      }));
    }
  });
}

function cleanupPlayer(ws) {
  if (quickQueue && quickQueue.ws === ws) quickQueue = null;
  if (!ws.roomCode) return;

  const room = rooms.get(ws.roomCode);
  ws.roomCode = null;
  if (!room) return;

  room.players.forEach((p) => {
    if (p.ws !== ws && p.ws.readyState === 1) {
      p.ws.roomCode = null;
      p.ws.send(JSON.stringify({ type: 'opponent_left' }));
    }
  });
  rooms.delete(room.code);
}

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'create_room') {
      cleanupPlayer(ws);
      const code = generateRoomCode();
      const room = { code, players: [{ ws, name: msg.name || 'Oyuncu 1' }], rematchVotes: new Set() };
      rooms.set(code, room);
      ws.roomCode = code;
      ws.send(JSON.stringify({ type: 'room_created', code }));
    }
    else if (msg.type === 'join_room') {
      cleanupPlayer(ws);
      const code = (msg.code || '').toUpperCase().trim();
      const room = rooms.get(code);
      if (!room) {
        ws.send(JSON.stringify({ type: 'error', message: 'Oda bulunamadı veya kapatılmış!' }));
        return;
      }
      if (room.players.length >= 2) {
        ws.send(JSON.stringify({ type: 'error', message: 'Bu oda şu an dolu!' }));
        return;
      }
      room.players.push({ ws, name: msg.name || 'Oyuncu 2' });
      ws.roomCode = code;
      startRoomMatch(room);
    }
    else if (msg.type === 'quick_match') {
      cleanupPlayer(ws);
      if (quickQueue && quickQueue.ws.readyState === 1 && quickQueue.ws !== ws) {
        const opponent = quickQueue;
        quickQueue = null;
        const code = generateRoomCode();
        const room = {
          code,
          players: [opponent, { ws, name: msg.name || 'Oyuncu 2' }],
          rematchVotes: new Set()
        };
        rooms.set(code, room);
        opponent.ws.roomCode = code;
        ws.roomCode = code;
        startRoomMatch(room);
      } else {
        quickQueue = { ws, name: msg.name || 'Oyuncu 1' };
        ws.send(JSON.stringify({ type: 'waiting_quick' }));
      }
    }
    else if (msg.type === 'player_move' || msg.type === 'player_fire') {
      const room = rooms.get(ws.roomCode);
      if (!room) return;
      const idx = room.players.findIndex((p) => p.ws === ws);
      const relayType = msg.type === 'player_move' ? 'opponent_move' : 'opponent_fire';
      room.players.forEach((p) => {
        if (p.ws !== ws && p.ws.readyState === 1) {
          p.ws.send(JSON.stringify({ ...msg, type: relayType, playerIndex: idx }));
        }
      });
    }
    else if (msg.type === 'request_rematch') {
      const room = rooms.get(ws.roomCode);
      if (!room || room.players.length < 2) return;
      room.rematchVotes.add(ws);
      if (room.rematchVotes.size >= 2) {
        startRoomMatch(room);
      } else {
        room.players.forEach((p) => {
          if (p.ws !== ws && p.ws.readyState === 1) {
            p.ws.send(JSON.stringify({ type: 'rematch_requested' }));
          }
        });
      }
    }
    else if (msg.type === 'leave_room') {
      cleanupPlayer(ws);
    }
  });

  ws.on('close', () => cleanupPlayer(ws));
});

server.listen(PORT, () => {
  console.log('BOMBOM sunucusu aktif: http://localhost:' + PORT);
});