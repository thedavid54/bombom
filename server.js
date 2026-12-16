​lastMatchSummary.streak + ' 🔥 ' + buildChallengeUrl();
try {
if (navigator.clipboard) await navigator.clipboard.writeText(challengeMsg);
feedback.innerText = 'Meydan okuma linki kopyalandı! Arkadaşına yapıştır.';
} catch {
feedback.innerText = buildChallengeUrl();
}
}
​function requestRematch() {
playSfx('ui_primary');
const feedback = document.getElementById('share-feedback');
const rematchBtn = document.getElementById('rematch-btn');
​if (gameMode === 'campaign') {
const playerWon = p1 && p1.hp > 0;
if (playerWon) {
const nextStage = Math.min(50, currentCampaignStage + 1);
startCampaignStage(nextStage);
} else {
startCampaignStage(currentCampaignStage);
}
return;
}
​if (gameMode === 'online') {
rematchRequestedByMe = true;
rematchBtn.disabled = true;
rematchBtn.innerText = '⏳ Rövanş Onayı Bekleniyor...';
feedback.innerText = 'Rakibe rövanş isteği gönderildi.';
sendNet({ type: 'rematch_request' });
return;
}
startNewMatchWithFreshWorld();
}
​function startNewMatchWithFreshWorld() {
rematchRequestedByMe = false;
const rematchBtn = document.getElementById('rematch-btn');
if (rematchBtn) {
rematchBtn.disabled = false;
rematchBtn.innerText = '🔄 Rövanş Oyna';
}
document.getElementById('share-feedback').innerText = '';
document.getElementById('gameover-modal').style.display = 'none';
​const themes = ['cyber', 'desert', 'glacier'];
const nextTheme = themes[Math.floor(Math.random() * themes.length)];
const n1 = p1 ? p1.name : getNickname();
const n2 = p2 ? p2.name : (gameMode === 'bot' ? 'BOT-X' : '2. Oyuncu');
setupMatch(nextTheme, Math.random() * Math.PI * 2, Math.random() * Math.PI * 2, Math.floor(Math.random() * 11) - 5, n1, n2);
}
​(function buildRulerTicks() {
const ticksEl = document.getElementById('ruler-ticks');
for (let i = 0; i <= 100; i++) {
const tick = document.createElement('div');
let cls = 'ruler-tick';
if (i % 10 === 0) cls += ' major';
else if (i % 5 === 0) cls += ' mid';
tick.className = cls;
ticksEl.appendChild(tick);
}
})();
​const WS_PROTOCOL = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
const WS_URL = window.location.port
? WS_PROTOCOL + '//' + (window.location.hostname || 'localhost') + ':' + window.location.port
: WS_PROTOCOL + '//' + (window.location.hostname || 'localhost');
​const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const angleCanvas = document.getElementById('angle-canvas');
const actx = angleCanvas.getContext('2d');
​const W = 1200;
const H = 680;
canvas.width = W;
canvas.height = H;
​const GRAVITY = 0.26;
const POWER_TO_SPEED = 0.27;
​const THEMES = {
cyber: {
skyTop: '#060a14',
skyMid: '#0f1c3f',
skyBot: '#1d356b',
ridgeFar: '#0b1530',
ridgeNear: '#13244b',
groundTop: '#24344d',
groundMid: '#152033',
groundBot: '#090f1d',
crust: '#38bdf8',
crustGlow: 'rgba(56, 189, 248, 0.7)',
strata: 'rgba(56, 189, 248, 0.14)',
particle: 'rgba(56, 189, 248, 0.55)'
},
desert: {
skyTop: '#160b14',
skyMid: '#3b1528',
skyBot: '#6b2737',
ridgeFar: '#27101d',
ridgeNear: '#471b2b',
groundTop: '#92400e',
groundMid: '#682c0b',
groundBot: '#381504',
crust: '#fbbf24',
crustGlow: 'rgba(251, 191, 36, 0.7)',
strata: 'rgba(251, 191, 36, 0.15)',
particle: 'rgba(251, 191, 36, 0.55)'
},
glacier: {
skyTop: '#051422',
skyMid: '#0f3952',
skyBot: '#1c6382',
ridgeFar: '#0a273b',
ridgeNear: '#144461',
groundTop: '#e0f2fe',
groundMid: '#38bdf8',
groundBot: '#0c4a6e',
crust: '#ffffff',
crustGlow: 'rgba(224, 242, 254, 0.85)',
strata: 'rgba(255, 255, 255, 0.22)',
particle: 'rgba(255, 255, 255, 0.72)'
}
};
let currentThemeKey = 'cyber';
let activeStageConfig = null;
​let wind = 0;
let previousWind = null;
let gameMode = 'bot';
let onlineRole = 'p1';
let turn = 'p1';
let lastShooter = 'p1';
let gameOver = true;
let turnTimer = 20;
let localTimerInterval = null;
​let shakeTime = 0;
let shakeIntensity = 0;
let lastShotPower = { p1: null, p2: null };
let lastShotAngle = { p1: null, p2: null };
​let rage = { p1: 0, p2: 0 };
let powerArmed = { p1: false, p2: false };
​const urlParams = new URLSearchParams(window.location.search);
const invitedRoomCode = urlParams.get('room');
const challengedByParam = urlParams.get('challenge');
const challengedStreakParam = urlParams.get('streak');
​window.addEventListener('DOMContentLoaded', () => {
syncInstallButtonVisibility();
syncMusicButtonUI();
const savedNick = localStorage.getItem('stick_nick');
if (savedNick) document.getElementById('nick-input').value = savedNick;
​if (invitedRoomCode) {
const cleanCode = invitedRoomCode.trim().toUpperCase();
document.getElementById('join-code-input').value = cleanCode;
document.getElementById('status-msg').innerText = 'Davet odası (' + cleanCode + ') algılandı, bağlanılıyor...';
setTimeout(() => joinInvitedRoom(cleanCode), 250);
} else if (challengedByParam) {
const stText = challengedStreakParam ? ' (' + challengedStreakParam + ' Seri 🔥)' : '';
document.getElementById('status-msg').innerText = challengedByParam + stText + ' sana meydan okudu! Kabul etmeye hazır mısın?';
}
​drawAngleDial(45, 1, null);
updateFuelUI(100);
updateRageAndPowerUI();
});
​function getNickname() {
const raw = document.getElementById('nick-input').value.trim();
const nick = raw || 'Oyuncu_' + Math.floor(100 + Math.random() * 899);
localStorage.setItem('stick_nick', nick);
return nick;
}
​function showReadyLobby(p1Name, p2Name, p1Ready, p2Ready, myReady, lobbyTimeLeft = 45) {
hideDanceLobby();
myLobbyReady = !!myReady;
document.getElementById('main-buttons').style.display = 'none';
document.getElementById('cancel-wait-btn').style.display = 'block';
document.getElementById('status-msg').innerText = 'İki oyuncu da "Hazırım" dediğinde 3-2-1 sayacıyla maç başlar!';
​const lobbyBox = document.getElementById('ready-lobby-box');
lobbyBox.style.display = 'flex';
document.getElementById('lobby-timer-label').innerText = lobbyTimeLeft + 's';
document.getElementById('lobby-p1-name').innerText = p1Name || 'Oyuncu 1';
document.getElementById('lobby-p2-name').innerText = p2Name || 'Oyuncu 2';
​const s1 = document.getElementById('lobby-p1-state');
const s2 = document.getElementById('lobby-p2-state');
s1.innerText = p1Ready ? '✅ Hazır' : '⏳ Bekleniyor';
s2.innerText = p2Ready ? '✅ Hazır' : '⏳ Bekleniyor';
s1.classList.toggle('ready', !!p1Ready);
s2.classList.toggle('ready', !!p2Ready);
​const readyBtn = document.getElementById('lobby-ready-btn');
readyBtn.disabled = false;
readyBtn.classList.toggle('cancel-ready', myLobbyReady);
readyBtn.innerText = myLobbyReady ? '↩️ Hazırı İptal Et' : '✅ Hazırım';
}
​function hideReadyLobby() {
myLobbyReady = false;
document.getElementById('ready-lobby-box').style.display = 'none';
}
​function toggleLobbyReady() {
playSfx(myLobbyReady ? 'ui_back' : 'ui_primary');
sendNet({ type: 'player_ready', ready: !myLobbyReady });
}
​function updateHpBarVisual(playerKey, hp, maxHp = 100) {
const clamped = Math.max(0, Math.round(hp));
const pct = Math.max(0, Math.min(100, (clamped / Math.max(1, maxHp)) * 100));
const valEl = document.getElementById(playerKey + '-hp-val');
const fillEl = document.getElementById(playerKey + '-hp-fill');
if (!valEl || !fillEl) return;
​valEl.innerText = clamped + ' HP';
fillEl.style.width = pct + '%';
​if (pct > 60) {
fillEl.style.background = 'linear-gradient(90deg, #16a34a, #22c55e)';
fillEl.style.boxShadow = '0 0 10px rgba(34, 197, 94, 0.55)';
valEl.style.color = '#4ade80';
} else if (pct > 30) {
fillEl.style.background = 'linear-gradient(90deg, #d97706, #fbbf24)';
fillEl.style.boxShadow = '0 0 10px rgba(251, 191, 36, 0.55)';
valEl.style.color = '#fbbf24';
} else {
fillEl.style.background = 'linear-gradient(90deg, #b91c1c, #ef4444)';
fillEl.style.boxShadow = '0 0 12px rgba(239, 68, 68, 0.7)';
valEl.style.color = '#fb7185';
}
}
​function updateFuelUI(fuelValue) {
const pct = Math.max(0, Math.min(100, Math.floor(fuelValue)));
const valEl = document.getElementById('fuel-val');
const barEl = document.getElementById('fuel-bar-fill');
valEl.innerText = pct + '%';
barEl.style.width = pct + '%';
​let color = '#34d399';
if (pct <= 25) color = '#ef4444';
else if (pct <= 60) color = '#fbbf24';
​valEl.style.color = color;
barEl.style.backgroundColor = color;
}
​function updateTimerDisplayUI(sec) {
const timerEl = document.getElementById('timer-display');
timerEl.innerText = sec + 's';
if (!gameOver && sec > 0 && sec <= 5) {
timerEl.classList.add('urgent');
playSfx('countdown_tick', (6 - sec) / 5);
} else {
timerEl.classList.remove('urgent');
}
}
​function drawAngleDial(angleDeg, facing, prevAngleDeg) {
const size = angleCanvas.width;
const cx = size / 2;
const cy = size / 2;
const r = 54;
​actx.clearRect(0, 0, size, size);
actx.strokeStyle = 'rgba(255,255,255,0.14)';
actx.lineWidth = 2;
actx.beginPath();
actx.arc(cx, cy, r, 0, Math.PI * 2);
actx.stroke();
​actx.strokeStyle = 'rgba(255,255,255,0.12)';
actx.lineWidth = 1;
actx.beginPath();
actx.moveTo(cx - r + 5, cy);
actx.lineTo(cx + r - 5, cy);
actx.stroke();
​for (let deg = 0; deg < 360; deg += 30) {
const rad = (deg * Math.PI) / 180;
const innerR = r - 7;
actx.strokeStyle = 'rgba(255,255,255,0.28)';
actx.lineWidth = 1.4;
actx.beginPath();
actx.moveTo(cx + Math.cos(rad) * innerR, cy - Math.sin(rad) * innerR);
actx.lineTo(cx + Math.cos(rad) * (r - 1), cy - Math.sin(rad) * (r - 1));
actx.stroke();
}
​if (prevAngleDeg !== null && prevAngleDeg !== undefined) {
const pDrawDeg = facing === 1 ? prevAngleDeg : (180 - prevAngleDeg);
const pRad = (pDrawDeg * Math.PI) / 180;
const gx = cx + Math.cos(pRad) * (r - 6);
const gy = cy - Math.sin(pRad) * (r - 6);
​actx.save();
actx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
actx.setLineDash([3, 3]);
actx.lineWidth = 1.6;
actx.beginPath();
actx.moveTo(cx, cy);
actx.lineTo(gx, gy);
actx.stroke();
actx.setLineDash([]);
actx.restore();
}
​const drawDeg = facing === 1 ? angleDeg : (180 - angleDeg);
const rad = (drawDeg * Math.PI) / 180;
const tipX = cx + Math.cos(rad) * (r - 5);
const tipY = cy - Math.sin(rad) * (r - 5);
​actx.strokeStyle = '#38bdf8';
actx.lineWidth = 2.6;
actx.lineCap = 'round';
actx.beginPath();
actx.moveTo(cx, cy);
actx.lineTo(tipX, tipY);
actx.stroke();
​actx.fillStyle = '#fbbf24';
actx.beginPath();
actx.arc(tipX, tipY, 4, 0, Math.PI * 2);
actx.fill();
​actx.font = '900 15px Inter, sans-serif';
actx.fillStyle = '#f8fafc';
actx.textAlign = 'center';
actx.fillText(angleDeg + '°', cx, cy + 23);
}
​let soundEnabled = true;
let musicEnabled = true;
const AudioCtx = window.AudioContext || window.webkitAudioContext;
let audioCtx = null;
let lastStepSoundTime = 0;
let lastChargeSoundTime = 0;
let lastFlightSoundTime = 0;
let bgmInterval = null;
let bgmStep = 0;
​function syncMusicButtonUI() {
const btn = document.getElementById('music-btn');
if (!btn) return;
const active = soundEnabled && musicEnabled;
btn.innerText = active ? '🎵' : '🎶';
btn.classList.toggle('music-off', !active);
}
​function initAudio() {
if (!audioCtx) audioCtx = new AudioCtx();
if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
if (soundEnabled && musicEnabled) startBattleMusic();
}
​function startBattleMusic() {
if (bgmInterval || !soundEnabled || !musicEnabled) return;
const bassPattern = [110, 110, 130.81, 110, 146.83, 130.81, 98, 110];
const leadPattern = [440, 0, 523.25, 493.88, 587.33, 0, 523.25, 659.25];
​bgmInterval = setInterval(() => {
if (!soundEnabled || !musicEnabled || !audioCtx || audioCtx.state !== 'running') return;
const now = audioCtx.currentTime;
const isTense = !gameOver && ((turnTimer <= 6) || (p1 && p1.hp <= 35) || (p2 && p2.hp <= 35));
const stepIdx = bgmStep % bassPattern.length;
bgmStep++;
​const bassOsc = audioCtx.createOscillator();
const bassGain = audioCtx.createGain();
bassOsc.type = 'triangle';
const bassFreq = bassPattern[stepIdx] * (isTense ? 1.06 : 1);
bassOsc.frequency.setValueAtTime(bassFreq, now);
bassOsc.frequency.exponentialRampToValueAtTime(bassFreq * 0.88, now + 0.22);
bassGain.gain.setValueAtTime(isTense ? 0.048 : 0.036, now);
bassGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
bassOsc.connect(bassGain);
bassGain.connect(audioCtx.destination);
bassOsc.start(now);
bassOsc.stop(now + 0.25);
​if (stepIdx % 2 === 0 || isTense) {
const percOsc = audioCtx.createOscillator();
const percGain = audioCtx.createGain();
percOsc.type = 'sawtooth';
percOsc.frequency.setValueAtTime(stepIdx % 4 === 0 ? 150 : 210, now);
percOsc.frequency.exponentialRampToValueAtTime(48, now + 0.07);
percGain.gain.setValueAtTime(0.022, now);
percGain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
percOsc.connect(percGain);
percGain.connect(audioCtx.destination);
percOsc.start(now);
percOsc.stop(now + 0.08);
}
​const leadNote = leadPattern[stepIdx];
if (leadNote > 0 && !gameOver) {
const leadOsc = audioCtx.createOscillator();
const leadGain = audioCtx.createGain();
leadOsc.type = 'sine';
leadOsc.frequency.setValueAtTime(leadNote, now);
leadGain.gain.setValueAtTime(0.018, now);
leadGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
leadOsc.connect(leadGain);
leadGain.connect(audioCtx.destination);
leadOsc.start(now);
leadOsc.stop(now + 0.27);
}
}, 290);
}
​function stopBattleMusic() {
if (bgmInterval) {
clearInterval(bgmInterval);
bgmInterval = null;
}
}
​function toggleMusic() {
musicEnabled = !musicEnabled;
if (musicEnabled && soundEnabled) {
initAudio();
startBattleMusic();
playSfx('ui_primary');
} else {
stopBattleMusic();
if (soundEnabled) playSfx('ui_back');
}
syncMusicButtonUI();
}
​function toggleSound() {
soundEnabled = !soundEnabled;
document.getElementById('sound-btn').innerText = soundEnabled ? '🔊' : '🔇';
if (soundEnabled) {
playSfx('sound_on');
if (musicEnabled) startBattleMusic();
} else {
stopBattleMusic();
}
syncMusicButtonUI();
}
​function playSfx(kind, ratioParam = 0) {
if (!soundEnabled) return;
initAudio();
if (!audioCtx) return;
​const now = audioCtx.currentTime;
const osc = audioCtx.createOscillator();
const gain = audioCtx.createGain();
osc.connect(gain);
gain.connect(audioCtx.destination);
​switch (kind) {
case 'victory_fanfare': {
const notes = [523.25, 659.25, 783.99, 1046.5];
notes.forEach((freq, idx) => {
const o = audioCtx.createOscillator();
const g = audioCtx.createGain();
o.connect(g);
g.connect(audioCtx.destination);
o.type = 'triangle';
const t = now + idx * 0.095;
o.frequency.setValueAtTime(freq, t);
g.gain.setValueAtTime(0.16, t);
g.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
o.start(t);
o.stop(t + 0.35);
});
break;
}
case 'turn_start': {
osc.type = 'triangle';
osc.frequency.setValueAtTime(520, now);
osc.frequency.exponentialRampToValueAtTime(780, now + 0.08);
gain.gain.setValueAtTime(0.14, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
osc.start(now); osc.stop(now + 0.09);
const osc2 = audioCtx.createOscillator();
const gain2 = audioCtx.createGain();
osc2.connect(gain2);
gain2.connect(audioCtx.destination);
osc2.type = 'sine';
osc2.frequency.setValueAtTime(780, now + 0.075);
osc2.frequency.exponentialRampToValueAtTime(1040, now + 0.17);
gain2.gain.setValueAtTime(0.15, now + 0.075);
gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
osc2.start(now + 0.075); osc2.stop(now + 0.18);
break;
}
case 'walk_step': {
osc.type = 'triangle';
osc.frequency.setValueAtTime(135 + Math.random() * 25, now);
osc.frequency.exponentialRampToValueAtTime(68, now + 0.065);
gain.gain.setValueAtTime(0.16, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
osc.start(now); osc.stop(now + 0.07);
break;
}
case 'flight_whistle': {
const r = Math.max(0.1, Math.min(1.4, ratioParam));
osc.type = 'triangle';
const base = 330 + r * 170;
osc.frequency.setValueAtTime(base, now);
osc.frequency.exponentialRampToValueAtTime(base * 1.18, now + 0.045);
osc.frequency.exponentialRampToValueAtTime(base * 0.86, now + 0.095);
gain.gain.setValueAtTime(0.07, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
osc.start(now); osc.stop(now + 0.1);
break;
}
case 'power_burst': {
osc.type = 'sawtooth';
osc.frequency.setValueAtTime(160, now);
osc.frequency.exponentialRampToValueAtTime(1180, now + 0.16);
osc.frequency.exponentialRampToValueAtTime(220, now + 0.34);
gain.gain.setValueAtTime(0.28, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
osc.start(now); osc.stop(now + 0.35);
break;
}
case 'dig_impact': {
osc.type = 'square';
osc.frequency.setValueAtTime(260, now);
osc.frequency.exponentialRampToValueAtTime(95, now + 0.11);
gain.gain.setValueAtTime(0.22, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
osc.start(now); osc.stop(now + 0.12);
const osc2 = audioCtx.createOscillator();
const gain2 = audioCtx.createGain();
osc2.connect(gain2);
gain2.connect(audioCtx.destination);
osc2.type = 'sawtooth';
osc2.frequency.setValueAtTime(175, now + 0.09);
osc2.frequency.exponentialRampToValueAtTime(62, now + 0.24);
gain2.gain.setValueAtTime(0.2, now + 0.09);
gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
osc2.start(now + 0.09); osc2.stop(now + 0.25);
break;
}
case 'countdown_tick': {
const r = Math.max(0, Math.min(1, ratioParam));
const freq = 660 + r * 360;
osc.type = 'square';
osc.frequency.setValueAtTime(freq, now);
osc.frequency.exponentialRampToValueAtTime(freq * 1.15, now + 0.09);
gain.gain.setValueAtTime(0.14 + r * 0.06, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
osc.start(now); osc.stop(now + 0.11);
break;
}
case 'charge_tick': {
const clamped = Math.max(0, Math.min(1, ratioParam));
osc.type = 'sawtooth';
osc.frequency.setValueAtTime(180 + clamped * 560, now);
osc.frequency.exponentialRampToValueAtTime(240 + clamped * 680, now + 0.065);
gain.gain.setValueAtTime(0.08 + clamped * 0.08, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
osc.start(now); osc.stop(now + 0.07);
break;
}
case 'digger_on':
osc.type = 'sawtooth';
osc.frequency.setValueAtTime(210, now);
osc.frequency.exponentialRampToValueAtTime(420, now + 0.12);
gain.gain.setValueAtTime(0.18, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
osc.start(now); osc.stop(now + 0.13);
break;
case 'ice_on':
osc.type = 'sine';
osc.frequency.setValueAtTime(1180, now);
osc.frequency.exponentialRampToValueAtTime(1760, now + 0.15);
gain.gain.setValueAtTime(0.18, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
osc.start(now); osc.stop(now + 0.16);
break;
case 'plane_on':
osc.type = 'triangle';
osc.frequency.setValueAtTime(280, now);
osc.frequency.exponentialRampToValueAtTime(640, now + 0.17);
gain.gain.setValueAtTime(0.18, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
osc.start(now); osc.stop(now + 0.18);
break;
case 'stealth_on':
osc.type = 'sine';
osc.frequency.setValueAtTime(740, now);
osc.frequency.exponentialRampToValueAtTime(260, now + 0.22);
gain.gain.setValueAtTime(0.18, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.23);
osc.start(now); osc.stop(now + 0.23);
break;
case 'heal_use':
osc.type = 'triangle';
osc.frequency.setValueAtTime(440, now);
osc.frequency.exponentialRampToValueAtTime(880, now + 0.24);
gain.gain.setValueAtTime(0.2, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
osc.start(now); osc.stop(now + 0.25);
break;
case 'angle_tick':
osc.type = 'sine';
osc.frequency.setValueAtTime(860, now);
osc.frequency.exponentialRampToValueAtTime(980, now + 0.04);
gain.gain.setValueAtTime(0.09, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
osc.start(now); osc.stop(now + 0.045);
break;
case 'fire_normal':
osc.type = 'sawtooth';
osc.frequency.setValueAtTime(340, now);
osc.frequency.exponentialRampToValueAtTime(110, now + 0.22);
gain.gain.setValueAtTime(0.22, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.23);
osc.start(now); osc.stop(now + 0.23);
break;
case 'fire_digger':
osc.type = 'square';
osc.frequency.setValueAtTime(190, now);
osc.frequency.exponentialRampToValueAtTime(75, now + 0.24);
gain.gain.setValueAtTime(0.18, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
osc.start(now); osc.stop(now + 0.25);
break;
case 'fire_ice':
osc.type = 'sine';
osc.frequency.setValueAtTime(1320, now);
osc.frequency.exponentialRampToValueAtTime(460, now + 0.22);
gain.gain.setValueAtTime(0.2, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.23);
osc.start(now); osc.stop(now + 0.23);
break;
case 'fire_plane':
osc.type = 'triangle';
osc.frequency.setValueAtTime(360, now);
osc.frequency.exponentialRampToValueAtTime(780, now + 0.24);
gain.gain.setValueAtTime(0.2, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
osc.start(now); osc.stop(now + 0.25);
break;
case 'ui_primary':
osc.type = 'triangle';
osc.frequency.setValueAtTime(520, now);
osc.frequency.exponentialRampToValueAtTime(780, now + 0.12);
gain.gain.setValueAtTime(0.16, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
osc.start(now); osc.stop(now + 0.13);
break;
case 'ui_invite':
osc.type = 'sine';
osc.frequency.setValueAtTime(587, now);
osc.frequency.exponentialRampToValueAtTime(880, now + 0.16);
gain.gain.setValueAtTime(0.16, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
osc.start(now); osc.stop(now + 0.17);
break;
case 'ui_mode':
osc.type = 'square';
osc.frequency.setValueAtTime(420, now);
osc.frequency.exponentialRampToValueAtTime(600, now + 0.1);
gain.gain.setValueAtTime(0.12, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
osc.start(now); osc.stop(now + 0.11);
break;
case 'ui_back':
case 'sound_on':
default:
osc.type = 'sine';
osc.frequency.setValueAtTime(640, now);
osc.frequency.exponentialRampToValueAtTime(480, now + 0.09);
gain.gain.setValueAtTime(0.14, now);
gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
osc.start(now); osc.stop(now + 0.1);
break;
}
}
​function playExplosionSound(isDigger = false) {
if (!soundEnabled) return;
if (isDigger) {
playSfx('dig_impact');
return;
}
initAudio();
if (!audioCtx) return;
​const bufferSize = audioCtx.sampleRate * 0.4;
const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
const data = buffer.getChannelData(0);
for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
const noise = audioCtx.createBufferSource();
noise.buffer = buffer;
const filter = audioCtx.createBiquadFilter();
filter.type = 'lowpass';
filter.frequency.setValueAtTime(420, audioCtx.currentTime);
filter.frequency.exponentialRampToValueAtTime(45, audioCtx.currentTime + 0.4);
const gain = audioCtx.createGain();
gain.gain.setValueAtTime(0.32, audioCtx.currentTime);
gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.4);
noise.connect(filter);
filter.connect(gain);
gain.connect(audioCtx.destination);
noise.start();
}
​const ambientParticles = Array.from({ length: 42 }, () => ({
x: Math.random() * W,
y: Math.random() * H,
r: Math.random() * 2.4 + 0.9,
speedY: Math.random() * 0.8 + 0.3
}));
​let terrain = [];
let ridgeFar = [];
let ridgeNear = [];
​function buildTerrain(seed1 = Math.random() * Math.PI * 2, seed2 = Math.random() * Math.PI * 2) {
for (let x = 0; x < W; x++) {
const h = 465 + Math.sin(x * 0.0065 + seed1) * 75 + Math.cos(x * 0.018 + seed2) * 32;
terrain[x] = Math.floor(h);
ridgeFar[x] = Math.floor(245 + Math.sin(x * 0.004 + seed2) * 58 + Math.cos(x * 0.011 + seed1) * 24);
ridgeNear[x] = Math.floor(330 + Math.cos(x * 0.0055 + seed1) * 48 + Math.sin(x * 0.015 + seed2) * 20);
}
}
​let particles = [];
let floatingTexts = [];
let damageBubbles = [];
let powerBursts = [];
let victoryWaves = [];
let projectiles = [];
let crates = [];
​function spawnParticles(x, y, color, count = 24) {
if (particles.length > 180) particles.splice(0, particles.length - 140);
for (let i = 0; i < count; i++) {
const angle = Math.random() * Math.PI * 2;
const speed = Math.random() * 5 + 1.5;
particles.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 1.5, r: Math.random() * 3.5 + 1.5, color, life: 1 });
}
}
​function spawnPowerBurst(x, y) {
powerBursts.push({ x, y, radius: 10, maxRadius: 118, alpha: 1 });
for (let i = 0; i < 38; i++) {
const angle = (Math.PI * 2 * i) / 38 + (Math.random() - 0.5) * 0.15;
const speed = 3.5 + Math.random() * 6.5;
particles.push({
x, y,
vx: Math.cos(angle) * speed,
vy: Math.sin(angle) * speed,
r: Math.random() * 4 + 2,
color: i % 2 === 0 ? '#fbbf24' : '#f43f5e',
life: 1.15
});
}
}
​function triggerVictoryFinishEffect(winnerUnit) {
const cx = winnerUnit ? winnerUnit.x : W / 2;
const cy = winnerUnit ? winnerUnit.y - 34 : H / 2;
victoryWaves.push({ x: cx, y: cy, radius: 14, maxRadius: 420, alpha: 1, color: '#fbbf24' });
victoryWaves.push({ x: cx, y: cy, radius: 6, maxRadius: 280, alpha: 0.9, color: '#38bdf8' });
​const colors = ['#fbbf24', '#38bdf8', '#34d399', '#fb7185', '#ffffff'];
for (let i = 0; i < 65; i++) {
const angle = Math.random() * Math.PI * 2;
const speed = 2.8 + Math.random() * 8.5;
particles.push({
x: cx, y: cy,
vx: Math.cos(angle) * speed,
vy: Math.sin(angle) * speed - 2.5,
r: Math.random() * 4.5 + 2,
color: colors[i % colors.length],
life: 1.4
});
}
shakeTime = 20;
shakeIntensity = 9;
playSfx('victory_fanfare');
}
​function addDamageBubble(x, y, dmg, isCritical = false) {
damageBubbles.push({ x, y, dmg, isCritical, scale: 0.25, vy: -1.4, life: 1.15 });
}
​function addFloatingText(x, y, text, color) {
floatingTexts.push({ x, y, text, color, life: 1 });
}
​function isHiddenFromMe(unit) {
if (!unit || !unit.isInvisible) return false;
if (gameMode === 'online') return unit.id !== onlineRole;
if (gameMode === 'bot' || gameMode === 'campaign') return unit.id === 'p2';
if (gameMode === 'local2p') {
const viewerId = turn === 'animating' ? lastShooter : turn;
return unit.id !== viewerId;
}
return false;
}
​class Stickman {
constructor(id, x, color, glow, name, options = {}) {
this.id = id;
this.x = x;
this.y = 0;
this.color = color;
this.glow = glow;
this.name = name;
this.maxHp = options.maxHp || 100;
this.hp = this.maxHp;
this.isMonster = !!options.isMonster;
this.isBoss = !!options.isBoss;
this.archetype = options.archetype || 'human';
this.angle = 45;
this.facing = id === 'p1' ? 1 : -1;
this.fuel = 100;
this.frozenTurns = 0;
this.invisibleTurns = 0;
this.walkPhase = 0;
this.isMoving = false;
}
​get isInvisible() {
return this.invisibleTurns > 0;
}
​update() {
this.x = Math.max(30, Math.min(W - 30, this.x));
const groundY = terrain[Math.floor(this.x)] || H;
this.y = groundY - 4;
this.walkPhase = this.isMoving ? this.walkPhase + 0.26 : 0;
​if (this.y > H - 15 && !gameOver) {
this.hp = 0;
syncUI();
}
}
​drawMonster(footY, hipY, shoulderY, headY, swing, drawAngle, rad, handX, handY) {
const scale = this.isBoss ? 1.24 : 1.06;
ctx.save();
ctx.translate(this.x, footY);
ctx.scale(scale, scale);
ctx.translate(-this.x, -footY);
​if (turn === this.id && !gameOver) {
ctx.strokeStyle = this.color;
ctx.lineWidth = 2.5;
ctx.beginPath();
ctx.ellipse(this.x, footY + 2, 26, 6, 0, 0, Math.PI * 2);
ctx.stroke();
}
​ctx.strokeStyle = '#020617';
ctx.lineWidth = 9;
ctx.lineCap = 'round';
ctx.beginPath();
ctx.moveTo(this.x - swing * 0.4, hipY - 6);
ctx.lineTo(this.x - swing, footY);
ctx.moveTo(this.x + swing * 0.4, hipY - 6);
ctx.lineTo(this.x + swing, footY);
ctx.moveTo(this.x, hipY);
ctx.lineTo(this.x, shoulderY);
ctx.stroke();
​ctx.strokeStyle = this.frozenTurns > 0 ? '#7dd3fc' : this.color;
ctx.lineWidth = 5.4;
ctx.beginPath();
ctx.moveTo(this.x - swing * 0.4, hipY - 6);
ctx.lineTo(this.x - swing, footY);
ctx.moveTo(this.x + swing * 0.4, hipY - 6);
ctx.lineTo(this.x + swing, footY);
ctx.moveTo(this.x, hipY);
ctx.lineTo(this.x, shoulderY);
ctx.stroke();
​ctx.fillStyle = '#0f172a';
ctx.strokeStyle = this.color;
ctx.lineWidth = 2.2;
ctx.beginPath();
ctx.moveTo(this.x - 16, shoulderY + 3);
ctx.lineTo(this.x - 23, shoulderY - 9);
ctx.lineTo(this.x - 7, shoulderY - 2);
ctx.moveTo(this.x + 16, shoulderY + 3);
ctx.lineTo(this.x + 23, shoulderY - 9);
ctx.lineTo(this.x + 7, shoulderY - 2);
ctx.fill();
ctx.stroke();
​ctx.strokeStyle = '#020617';
ctx.lineWidth = 8;
ctx.beginPath();
ctx.moveTo(this.x, shoulderY);
ctx.lineTo(handX, handY);
ctx.stroke();
​ctx.strokeStyle = '#f8fafc';
ctx.lineWidth = 4.5;
ctx.beginPath();
ctx.moveTo(this.x, shoulderY);
ctx.lineTo(handX, handY);
ctx.stroke();
​ctx.save();
ctx.translate(handX, handY);
ctx.rotate(-rad);
ctx.fillStyle = '#090d16';
ctx.strokeStyle = this.color;
ctx.lineWidth = 2.2;
ctx.beginPath();
ctx.roundRect(-6, -6, 20, 12, 4);
ctx.fill();
ctx.stroke();
ctx.fillStyle = '#fb7185';
ctx.fillRect(11, -3.5, 4, 7);
ctx.restore();
​ctx.fillStyle = '#090d16';
ctx.strokeStyle = this.color;
ctx.lineWidth = 3.6;
ctx.beginPath();
ctx.arc(this.x, headY, 12, 0, Math.PI * 2);
ctx.fill();
ctx.stroke();
​ctx.fillStyle = this.color;
ctx.beginPath();
ctx.moveTo(this.x - 9, headY - 7);
ctx.lineTo(this.x - 16, headY - 21);
ctx.lineTo(this.x - 3, headY - 11);
ctx.moveTo(this.x + 9, headY - 7);
ctx.lineTo(this.x + 16, headY - 21);
ctx.lineTo(this.x + 3, headY - 11);
ctx.fill();
​ctx.fillStyle = '#fb7185';
ctx.beginPath();
ctx.roundRect(this.x + (this.facing === 1 ? 1 : -10), headY - 4, 9, 5, 2);
ctx.fill();
​ctx.restore();
}
​draw() {
if (isHiddenFromMe(this)) return;
​ctx.save();
if (this.isInvisible) ctx.globalAlpha = 0.24;
​const footY = this.y;
const hipY = footY - 22;
const shoulderY = hipY - 22;
const headY = shoulderY - 14;
const swing = this.isMoving ? Math.sin(this.walkPhase) * 12 : 0;
const drawAngle = this.facing === 1 ? this.angle : (180 - this.angle);
const rad = (drawAngle * Math.PI) / 180;
const handX = this.x + Math.cos(rad) * 21;
const handY = shoulderY - Math.sin(rad) * 21;
​if (this.isMonster) {
this.drawMonster(footY, hipY, shoulderY, headY, swing, drawAngle, rad, handX, handY);
} else {
if (turn === this.id && !gameOver) {
ctx.strokeStyle = powerArmed[this.id] ? '#fbbf24' : this.color;
ctx.lineWidth = 2.4;
ctx.beginPath();
ctx.ellipse(this.x, footY + 2, 22, 5.5, 0, 0, Math.PI * 2);
ctx.stroke();
}
​ctx.fillStyle = this.color;
ctx.globalAlpha = this.isInvisible ? 0.16 : 0.72;
ctx.beginPath();
ctx.moveTo(this.x, shoulderY + 1);
ctx.lineTo(this.x - this.facing * (19 + Math.abs(swing) * 0.45), hipY + 7);
ctx.lineTo(this.x - this.facing * 5, hipY + 9);
ctx.closePath();
ctx.fill();
ctx.globalAlpha = this.isInvisible ? 0.24 : 1;
​ctx.strokeStyle = '#020617';
ctx.lineWidth = 7.6;
ctx.lineCap = 'round';
ctx.lineJoin = 'round';
ctx.beginPath();
ctx.moveTo(this.x - swing * 0.35, hipY - 8);
ctx.lineTo(this.x - swing, footY);
ctx.moveTo(this.x + swing * 0.35, hipY - 8);
ctx.lineTo(this.x + swing, footY);
ctx.moveTo(this.x, hipY);
ctx.lineTo(this.x, shoulderY);
ctx.stroke();
​ctx.strokeStyle = this.frozenTurns > 0 ? '#7dd3fc' : '#ffffff';
ctx.lineWidth = 4.4;
ctx.beginPath();
ctx.moveTo(this.x - swing * 0.35, hipY - 8);
ctx.lineTo(this.x - swing, footY);
ctx.moveTo(this.x + swing * 0.35, hipY - 8);
ctx.lineTo(this.x + swing, footY);
ctx.moveTo(this.x, hipY);
ctx.lineTo(this.x, shoulderY);
ctx.stroke();
​ctx.fillStyle = this.color;
ctx.beginPath();
ctx.arc(this.x, shoulderY, 3.6, 0, Math.PI * 2);
ctx.arc(this.x, hipY, 3.6, 0, Math.PI * 2);
ctx.fill();
​ctx.strokeStyle = '#020617';
ctx.lineWidth = 7.4;
ctx.beginPath();
ctx.moveTo(this.x, shoulderY);
ctx.lineTo(handX, handY);
ctx.stroke();
​ctx.strokeStyle = this.color;
ctx.lineWidth = 4.4;
ctx.beginPath();
ctx.moveTo(this.x, shoulderY);
ctx.lineTo(handX, handY);
ctx.stroke();
​ctx.save();
ctx.translate(handX, handY);
ctx.rotate(-rad);
ctx.fillStyle = '#0f172a';
ctx.strokeStyle = '#f8fafc';
ctx.lineWidth = 1.8;
ctx.beginPath();
ctx.roundRect(-5, -5, 19, 10, 3);
ctx.fill();
ctx.stroke();
ctx.fillStyle = powerArmed[this.id] ? '#fbbf24' : this.color;
ctx.fillRect(11, -3.5, 4, 7);
ctx.restore();
​ctx.beginPath();
ctx.arc(this.x, headY, 10.5, 0, Math.PI * 2);
ctx.fillStyle = '#090d16';
ctx.fill();
ctx.lineWidth = 3.6;
ctx.strokeStyle = powerArmed[this.id] ? '#fbbf24' : this.color;
ctx.stroke();
​ctx.fillStyle = powerArmed[this.id] ? '#fbbf24' : this.color;
ctx.beginPath();
ctx.roundRect(this.x + (this.facing === 1 ? 0 : -8.5), headY - 4, 8.5, 4.8, 2);
ctx.fill();
}
​ctx.font = '800 12.5px Inter, sans-serif';
ctx.textAlign = 'center';
const tags = [];
if (this.isInvisible) tags.push('Görünmez ' + this.invisibleTurns + 'T');
if (powerArmed[this.id]) tags.push('POWER +50%');
const label = this.name + (tags.length ? ' (' + tags.join(' • ') + ')' : '');
const labelY = headY - (this.isBoss ? 30 : 21);
const tw = ctx.measureText(label).width;
​ctx.fillStyle = 'rgba(2, 6, 23, 0.72)';
ctx.beginPath();
ctx.roundRect(this.x - tw / 2 - 7, labelY - 12, tw + 14, 17, 6);
ctx.fill();
​ctx.fillStyle = '#f8fafc';
ctx.fillText(label, this.x, labelY);
​if (this.frozenTurns > 0) {
ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
ctx.strokeStyle = '#bae6fd';
ctx.lineWidth = 2;
ctx.beginPath();
ctx.roundRect(this.x - 22, headY - 17, 44, 78, 9);
ctx.fill();
ctx.stroke();
}
​if (turn === this.id && !gameOver && this.frozenTurns === 0 && !this.isMonster) {
const aimEndX = handX + Math.cos(rad) * 86;
const aimEndY = handY - Math.sin(rad) * 86;
ctx.beginPath();
ctx.setLineDash([4, 6]);
ctx.moveTo(handX + Math.cos(rad) * 15, handY - Math.sin(rad) * 15);
ctx.lineTo(aimEndX, aimEndY);
ctx.strokeStyle = powerArmed[this.id] ? '#fbbf24' : 'rgba(251, 191, 36, 0.92)';
ctx.lineWidth = powerArmed[this.id] ? 2.8 : 2.2;
ctx.stroke();
​if (wind !== 0) {
ctx.beginPath();
ctx.moveTo(aimEndX, aimEndY);
ctx.lineTo(aimEndX + wind * 5.5, aimEndY + 6);
ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
ctx.lineWidth = 1.8;
ctx.stroke();
}
ctx.setLineDash([]);
}
ctx.restore();
}
​getMuzzle() {
const shoulderY = this.y - 44;
const drawAngle = this.facing === 1 ? this.angle : (180 - this.angle);
const rad = (drawAngle * Math.PI) / 180;
return { x: this.x + Math.cos(rad) * 26, y: shoulderY - Math.sin(rad) * 26, angle: drawAngle };
}
}
​class Shell {
constructor(x, y, angle, power, ammoType, ownerId, isPlane = false, hasPowerBoost = false, damageMult = 1.0) {
this.x = x;
this.y = y;
this.ownerId = ownerId;
this.ammoType = ammoType;
this.isPlane = isPlane;
this.hasPowerBoost = hasPowerBoost;
this.damageMult = damageMult;
​const rad = (angle * Math.PI) / 180;
const speed = power * POWER_TO_SPEED;
this.vx = Math.cos(rad) * speed;
this.vy = -Math.sin(rad) * speed;
this.radius = ammoType === 'digger' ? 8 : (hasPowerBoost ? 7.5 : 6);
this.trail = [];
}
​update() {
this.trail.push({ x: this.x, y: this.y });
if (this.trail.length > 16) this.trail.shift();
this.vx += wind * 0.0045;
this.vy += GRAVITY;
this.x += this.vx;
this.y += this.vy;
​const now = performance.now();
if (now - lastFlightSoundTime > 95) {
lastFlightSoundTime = now;
const spd = Math.hypot(this.vx, this.vy);
playSfx('flight_whistle', spd / 22);
}
}
​drawPlaneCraft() {
const heading = Math.atan2(this.vy, this.vx);
const flipY = Math.cos(heading) < 0 ? -1 : 1;
​ctx.save();
ctx.translate(this.x, this.y);
ctx.rotate(heading);
ctx.scale(1, flipY);
ctx.shadowColor = '#34d399';
ctx.shadowBlur = 18;
​ctx.fillStyle = '#059669';
ctx.beginPath();
ctx.moveTo(-20, 0);
ctx.lineTo(-27, -11);
ctx.lineTo(-14, -3);
ctx.closePath();
ctx.fill();
​ctx.fillStyle = '#f8fafc';
ctx.strokeStyle = '#10b981';
ctx.lineWidth = 2;
ctx.beginPath();
ctx.moveTo(24, 0);
ctx.quadraticCurveTo(8, -8, -22, -4);
ctx.lineTo(-24, 3);
ctx.quadraticCurveTo(6, 7, 24, 0);
ctx.closePath();
ctx.fill();
ctx.stroke();
​ctx.fillStyle = '#34d399';
ctx.beginPath();
ctx.moveTo(4, 1);
ctx.lineTo(-10, 14);
ctx.lineTo(-16, 12);
ctx.lineTo(-6, 1);
ctx.closePath();
ctx.fill();
​ctx.fillStyle = '#38bdf8';
ctx.beginPath();
ctx.ellipse(9, -2.5, 6, 2.6, 0, 0, Math.PI * 2);
ctx.fill();
ctx.restore();
}
​draw() {
const colorMap = { normal: '#fbbf24', digger: '#c084fc', ice: '#38bdf8' };
const c = this.hasPowerBoost ? '#f43f5e' : (this.isPlane ? '#34d399' : (colorMap[this.ammoType] || '#fbbf24'));
​for (let i = 0; i < this.trail.length; i++) {
const pt = this.trail[i];
const ratio = i / this.trail.length;
ctx.beginPath();
ctx.arc(pt.x, pt.y, (this.isPlane ? 4.5 : this.radius) * ratio * 0.85, 0, Math.PI * 2);
ctx.fillStyle = c;
ctx.globalAlpha = ratio * 0.48;
ctx.fill();
ctx.globalAlpha = 1;
}
​if (this.isPlane) {
this.drawPlaneCraft();
return;
}
​ctx.save();
ctx.shadowColor = c;
ctx.shadowBlur = this.hasPowerBoost ? 22 : 14;
ctx.beginPath();
ctx.arc(this.x, this.y, this.radius, 0, Math.PI * 2);
ctx.fillStyle = '#ffffff';
ctx.fill();
ctx.restore();
}
}
​function addRage(who, amount) {
if (!who) return;
rage[who] = Math.min(100, Math.max(0, (rage[who] || 0) + amount));
updateRageAndPowerUI();
}
​function updateRageAndPowerUI() {
const ctrlId = getCurrentControllerId();
const curRage = Math.round(rage[ctrlId] || 0);
const isArmed = !!powerArmed[ctrlId];
​const ringEl = document.getElementById('rage-ring');
const rageLabelEl = document.getElementById('rage-sub-label');
const powerBtn = document.getElementById('power-trigger-btn');
const powerPctEl = document.getElementById('power-btn-pct');
​const deg = Math.round((curRage / 100) * 360);
ringEl.style.setProperty('--rage-deg', deg + 'deg');
​if (isArmed) {
rageLabelEl.innerText = 'POWER +50%';
powerBtn.disabled = true;
powerBtn.classList.remove('ready');
powerBtn.classList.add('armed');
powerPctEl.innerText = 'AKTİF!';
} else if (curRage >= 50) {
rageLabelEl.innerText = 'KIZGIN ' + curRage + '%';
powerBtn.disabled = false;
powerBtn.classList.add('ready');
powerBtn.classList.remove('armed');
powerPctEl.innerText = curRage + '%';
} else {
rageLabelEl.innerText = 'KIZGIN ' + curRage + '%';
powerBtn.disabled = true;
powerBtn.classList.remove('ready', 'armed');
powerPctEl.innerText = curRage + '%';
}
}
​function activatePowerBoost() {
if (!canLocalControl()) return;
const ctrlId = getCurrentControllerId();
if ((rage[ctrlId] || 0) < 50 || powerArmed[ctrlId]) return;
​rage[ctrlId] = 0;
powerArmed[ctrlId] = true;
playSfx('power_burst');
shakeTime = 10;
shakeIntensity = 6;
​const unit = ctrlId === 'p1' ? p1 : p2;
if (unit && !isHiddenFromMe(unit)) {
spawnPowerBurst(unit.x, unit.y - 28);
addFloatingText(unit.x, unit.y - 72, '⚡ POWER +50% HASAR!', '#fbbf24');
}
​sendNet({ type: 'activate_power', player: ctrlId });
updateRageAndPowerUI();
syncUI();
}
​function detonate(shell) {
const { x, y, ammoType, ownerId, hasPowerBoost, damageMult } = shell;
const mult = (hasPowerBoost ? 1.5 : 1.0) * (damageMult || 1.0);
​playExplosionSound(ammoType === 'digger');
shakeTime = hasPowerBoost ? 18 : 13;
shakeIntensity = (ammoType === 'digger' ? 9 : 6) * (hasPowerBoost ? 1.35 : 1.0);
​const radius = ammoType === 'digger' ? 86 : (ammoType === 'ice' ? 48 : 52);
const pColor = hasPowerBoost ? '#f43f5e' : (ammoType === 'digger' ? '#c084fc' : (ammoType === 'ice' ? '#38bdf8' : '#fbbf24'));
if (hasPowerBoost) spawnPowerBurst(x, y);
else spawnParticles(x, y, pColor, ammoType === 'digger' ? 32 : 26);
​for (let i = Math.floor(x - radius); i <= Math.floor(x + radius); i++) {
if (i >= 0 && i < W) {
const dx = i - x;
const dy = Math.sqrt(Math.max(0, radius * radius - dx * dx));
if (terrain[i] < y + dy) terrain[i] = Math.max(terrain[i], Math.floor(y + dy));
}
}
​let hitAnyTarget = false;
[p1, p2].forEach(unit => {
const hitY = unit.y - 26;
const dist = Math.hypot(unit.x - x, hitY - y);
if (dist < radius + 24) {
const ratio = Math.max(0, 1 - dist / (radius + 24));
if (ammoType === 'ice') {
unit.frozenTurns = 1;
addFloatingText(unit.x, unit.y - 64, 'DONDU! ❄️', '#38bdf8');
addRage(unit.id, 15);
} else {
const baseDmg = ammoType === 'digger' ? 24 : 40;
const dmg = Math.round(ratio * baseDmg * mult);
if (dmg > 0) {
hitAnyTarget = true;
unit.hp = Math.max(0, unit.hp - dmg);
addRage(unit.id, Math.max(12, Math.round(dmg * 0.9)));
const isCrit = hasPowerBoost || dmg >= 28;
if (isCrit && ownerId) {
critCounterByPlayer[ownerId] = (critCounterByPlayer[ownerId] || 0) + 1;
}
addDamageBubble(unit.x, unit.y - 68, dmg, isCrit);
syncUI();
}
}
}
});
​if (ownerId) addRage(ownerId, hitAnyTarget ? 18 : 10);
}
​let p1, p2;
let selectedSpecialAmmo = null;
let planeSelectedThisTurn = false;
let healedThisTurn = { p1: false, p2: false };
let healUsedTotal = { p1: false, p2: false };
let iceCooldown = { p1: 0, p2: 0 };
let planeCooldown = { p1: 0, p2: 0 };
let stealthUsedTotal = { p1: false, p2: false };
let socket = null;
​function stopSearchTimer() {
if (searchTimerInterval) {
clearInterval(searchTimerInterval);
searchTimerInterval = null;
}
}
​function startSearchTimer(mode = 'quick') {
stopSearchTimer();
searchElapsedSec = 0;
const elapsedEl = document.getElementById('dance-elapsed-label');
if (elapsedEl) elapsedEl.innerText = '00:00';
document.getElementById('status-msg').innerText = mode === 'invite'
? 'Oda kuruldu! Arkadaşın katıldığında Hazırım lobisi açılır.'
: 'Rakip aranıyor... (0s)';
​searchTimerInterval = setInterval(() => {
searchElapsedSec++;
const mm = String(Math.floor(searchElapsedSec / 60)).padStart(2, '0');
const ss = String(searchElapsedSec % 60).padStart(2, '0');
if (elapsedEl) elapsedEl.innerText = mm + ':' + ss;
​if (mode === 'quick') {
document.getElementById('status-msg').innerText = 'Rakip aranıyor... (' + searchElapsedSec + 's) • Online arena aktif';
if (searchElapsedSec >= 30) {
const warmupBox = document.getElementById('bot-warmup-box');
if (warmupBox) warmupBox.style.display = 'flex';
}
}
}, 1000);
}
​function openMenu() {
stopSearchTimer();
hideDanceLobby();
hideReadyLobby();
sessionStorage.removeItem(RECONNECT_KEY);
if (socket) { socket.close(); socket = null; }
clearInterval(localTimerInterval);
if (vsCountdownInterval) { clearInterval(vsCountdownInterval); vsCountdownInterval = null; }
document.getElementById('vs-countdown-overlay').style.display = 'none';
gameOver = true;
rematchRequestedByMe = false;
activeStageConfig = null;
document.getElementById('stage-banner-tag').style.display = 'none';
document.getElementById('conn-badge').innerText = 'MENÜ';
document.getElementById('timer-display').classList.remove('urgent');
document.getElementById('gameover-modal').style.display = 'none';
document.getElementById('menu-modal').style.display = 'flex';
document.getElementById('main-buttons').style.display = 'flex';
document.getElementById('cancel-wait-btn').style.display = 'none';
document.getElementById('status-msg').innerText = '';
}
​function startOffline(mode) {
hideDanceLobby();
hideReadyLobby();
activeStageConfig = null;
gameMode = mode;
const myName = getNickname();
const oppName = mode === 'bot' ? 'BOT-X' : '2. Oyuncu';
document.getElementById('conn-badge').innerText = mode === 'bot' ? 'BOT VS' : '2 KİŞİ';
document.getElementById('menu-modal').style.display = 'none';
const themes = ['cyber', 'desert', 'glacier'];
const theme = themes[Math.floor(Math.random() * themes.length)];
setupMatch(theme, Math.random() * Math.PI * 2, Math.random() * Math.PI * 2, Math.floor(Math.random() * 11) - 5, myName, oppName);
}
​function startQuickMatch() {
activeStageConfig = null;
const myName = getNickname();
connectSocket((ws) => {
ws.send(JSON.stringify({
type: 'quick_match',
name: myName,
playerId: myIdentity.playerId,
recoveryCode: myIdentity.recoveryCode
}));
});
}
​function createInviteLink() {
activeStageConfig = null;
const myName = getNickname();
const code = generateInviteCode();
activeInviteRoomCode = code;
const inviteUrl = getInviteUrl();
​if (navigator.clipboard) {
navigator.clipboard.writeText(inviteUrl).catch(() => {});
}
​connectSocket((ws) => {
ws.send(JSON.stringify({
type: 'join_room',
room: code,
name: myName,
playerId: myIdentity.playerId,
recoveryCode: myIdentity.recoveryCode
}));
showDanceLobby('invite', code);
startSearchTimer('invite');
});
}
​function joinInvitedRoom(code) {
activeStageConfig = null;
const myName = getNickname();
connectSocket((ws) => {
ws.send(JSON.stringify({
type: 'join_room',
room: code,
name: myName,
playerId: myIdentity.playerId,
recoveryCode: myIdentity.recoveryCode
}));
});
}
​function cancelWaiting() {
stopSearchTimer();
hideDanceLobby();
hideReadyLobby();
if (socket) {
socket.send(JSON.stringify({ type: 'cancel_search' }));
socket.close();
socket = null;
}
document.getElementById('main-buttons').style.display = 'flex';
document.getElementById('cancel-wait-btn').style.display = 'none';
document.getElementById('status-msg').innerText = '';
}
​function connectSocket(onOpenCallback, isReconnect = false) {
if (socket) socket.close();
if (!isReconnect) {
document.getElementById('main-buttons').style.display = 'none';
document.getElementById('cancel-wait-btn').style.display = 'block';
document.getElementById('status-msg').innerText = 'Online sunucuya bağlanılıyor...';
}
​socket = new WebSocket(WS_URL);
socket.onopen = () => {
gameMode = 'online';
document.getElementById('conn-badge').innerText = 'ONLINE';
onOpenCallback(socket);
};
socket.onclose = () => {
const savedRec = sessionStorage.getItem(RECONNECT_KEY);
if (gameMode === 'online' && !gameOver && savedRec) {
document.getElementById('conn-badge').innerText = 'YENİDEN BAĞLANIYOR...';
setTimeout(() => {
try {
const info = JSON.parse(savedRec);
connectSocket((ws) => {
ws.send(JSON.stringify({
type: 'reconnect_match',
roomId: info.roomId,
token: info.token
}));
}, true);
} catch {}
}, 1200);
}
};
socket.onerror = () => {
stopSearchTimer();
hideDanceLobby();
hideReadyLobby();
if (!isReconnect) {
document.getElementById('status-msg').innerText = 'Online sunucuya ulaşılamadı. Bota karşı veya 50 Bölüm Macera oynayabilirsin.';
document.getElementById('main-buttons').style.display = 'flex';
document.getElementById('cancel-wait-btn').style.display = 'none';
}
};
socket.onmessage = (e) => {
const msg = JSON.parse(e.data);
if (msg.type === 'searching') {
showDanceLobby('quick');
startSearchTimer('quick');
} else if (msg.type === 'waiting_room') {
onlineRole = msg.role;
showDanceLobby('invite', msg.room || activeInviteRoomCode);
startSearchTimer('invite');
} else if (msg.type === 'lobby_state') {
stopSearchTimer();
hideDanceLobby();
onlineRole = msg.yourRole || onlineRole;
const p1Ready = !!msg.ready.p1;
const p2Ready = !!msg.ready.p2;
const myReady = onlineRole === 'p1' ? p1Ready : p2Ready;
showReadyLobby(msg.players.p1, msg.players.p2, p1Ready, p2Ready, myReady, msg.timeLeft ?? 45);
} else if (msg.type === 'lobby_timer') {
const lbl = document.getElementById('lobby-timer-label');
if (lbl) lbl.innerText = msg.timeLeft + 's';
} else if (msg.type === 'error') {
stopSearchTimer();
hideDanceLobby();
hideReadyLobby();
document.getElementById('status-msg').innerText = msg.message;
document.getElementById('main-buttons').style.display = 'flex';
document.getElementById('cancel-wait-btn').style.display = 'none';
} else if (msg.type === 'match_start') {
stopSearchTimer();
hideDanceLobby();
hideReadyLobby();
const p1Data = msg.players.find(p => p.role === 'p1');
const p2Data = msg.players.find(p => p.role === 'p2');
onlineRole = msg.yourRole || onlineRole;
if (msg.roomId && msg.reconnectToken) {
sessionStorage.setItem(RECONNECT_KEY, JSON.stringify({
roomId: msg.roomId,
token: msg.reconnectToken
}));
}
​document.getElementById('conn-badge').innerText = 'ONLINE VS';
document.getElementById('menu-modal').style.display = 'none';
setupMatch(msg.theme, msg.seed1, msg.seed2, msg.wind, p1Data.name, p2Data.name, null, { skipStart: true });
startVsCountdown(p1Data.name, p2Data.name, () => {
if ((gameMode === 'bot' || gameMode === 'campaign') && turn === 'p2') runAI();
startLocalTimerIfNeeded();
});
} else if (msg.type === 'reconnected') {
document.getElementById('conn-badge').innerText = 'ONLINE VS';
if (typeof msg.turn === 'string') { turn = msg.turn; updateTurnBanner(); }
if (typeof msg.wind === 'number') { wind = msg.wind; updateWindUI(); }
if (typeof msg.timeLeft === 'number') { updateTimerDisplayUI(msg.timeLeft); }
} else if (msg.type === 'opponent_reconnecting') {
document.getElementById('conn-badge').innerText = 'RAKİP BAĞLANIYOR...';
} else if (msg.type === 'opponent_reconnected') {
document.getElementById('conn-badge').innerText = 'ONLINE VS';
} else if (msg.type === 'timer') {
updateTimerDisplayUI(msg.timeLeft);
} else if (msg.type === 'sync_move') {
const target = msg.player === 'p1' ? p1 : p2;
target.x = msg.x;
target.angle = msg.angle;
target.facing = msg.facing;
target.fuel = msg.fuel;
syncUI();
} else if (msg.type === 'activate_stealth') {
const target = msg.player === 'p1' ? p1 : p2;
target.invisibleTurns = msg.invisibleTurns || 2;
playSfx('stealth_on');
if (!isHiddenFromMe(target)) {
spawnParticles(target.x, target.y - 25, '#94a3b8', 18);
addFloatingText(target.x, target.y - 60, 'GÖRÜNMEZ (' + target.invisibleTurns + 'T) 👻', '#cbd5e1');
}
refreshActionButtonsUI();
syncUI();
} else if (msg.type === 'activate_power') {
const who = msg.player;
rage[who] = 0;
powerArmed[who] = true;
playSfx('power_burst');
const unit = who === 'p1' ? p1 : p2;
if (unit && !isHiddenFromMe(unit)) {
spawnPowerBurst(unit.x, unit.y - 28);
addFloatingText(unit.x, unit.y - 72, '⚡ POWER +50% HASAR!', '#fbbf24');
}
updateRageAndPowerUI();
syncUI();
} else if (msg.type === 'use_heal') {
const target = msg.player === 'p1' ? p1 : p2;
const prevHp = target.hp;
target.hp = typeof msg.hp === 'number' ? msg.hp : Math.min(100, target.hp + 25);
if (typeof msg.fuel === 'number') target.fuel = msg.fuel;
healedThisTurn[msg.player] = true;
healUsedTotal[msg.player] = true;
const gained = Math.max(0, target.hp - prevHp);
playSfx('heal_use');
if (!isHiddenFromMe(target)) {
spawnParticles(target.x, target.y - 25, '#34d399', 22);
addFloatingText(target.x, target.y - 60, '+' + (gained || 25) + ' CAN', '#34d399');
}
refreshActionButtonsUI();
syncUI();
} else if (msg.type === 'fire') {
if (msg.powerBoost) {
powerArmed[msg.shooter] = true;
rage[msg.shooter] = 0;
}
launchShot(msg.shooter, msg.shotPower, msg.ammo, msg.isPlane, !!msg.powerBoost);
} else if (msg.type === 'next_turn') {
applyTurnTransition(msg.turn, msg.wind, msg.crate, msg.state, msg.combat);
} else if (msg.type === 'crate_collected') {
crates = crates.filter(c => c.id !== msg.crateId);
const u = msg.player === 'p1' ? p1 : p2;
if (msg.kind === 'heal') u.hp = Math.min(100, u.hp + 25);
else u.fuel = 100;
syncUI();
} else if (msg.type === 'leaderboard_updated') {
if (msg.winnerRole === onlineRole && msg.standing) {
winStreak = Number(msg.standing.best_streak || winStreak);
localStorage.setItem(STREAK_STORAGE_KEY, String(winStreak));
lastMatchSummary.streak = winStreak;
document.getElementById('stat-streak').innerText = '🔥 ' + winStreak;
document.getElementById('modal-sub').innerText =
'Liderlik tablosunda #' + msg.standing.rank + '. sıraya yerleştin! (' + msg.standing.wins + 'G • En İyi Seri 🔥' + msg.standing.best_streak + ')';
}
} else if (msg.type === 'rematch_request') {
const feedback = document.getElementById('share-feedback');
const btn = document.getElementById('rematch-btn');
if (rematchRequestedByMe) {
sendNet({ type: 'rematch_request' });
} else {
btn.disabled = false;
btn.innerText = '✅ Rövanşı Kabul Et';
feedback.innerText = 'Rakibin rövanş istiyor! Kabul etmek için bas.';
}
} else if (msg.type === 'rematch_start') {
rematchRequestedByMe = false;
const btn = document.getElementById('rematch-btn');
btn.disabled = false;
btn.innerText = '🔄 Rövanş Oyna';
document.getElementById('share-feedback').innerText = '';
document.getElementById('gameover-modal').style.display = 'none';
setupMatch(msg.theme, msg.seed1, msg.seed2, msg.wind, p1 ? p1.name : 'Oyuncu 1', p2 ? p2.name : 'Oyuncu 2');
} else if (msg.type === 'opponent_left') {
sessionStorage.removeItem(RECONNECT_KEY);
if (!gameOver) {
if (p1 && p2) {
if (onlineRole === 'p1') p2.hp = 0;
else p1.hp = 0;
syncUI();
}
} else {
alert('Rakip oyundan ayrıldı!');
openMenu();
}
}
};
}
​function sendNet(payload) {
if (gameMode === 'online' && socket && socket.readyState === WebSocket.OPEN) {
socket.send(JSON.stringify(payload));
}
}
​function getActiveUnit() {
return turn === 'p1' ? p1 : p2;
}
​function canLocalControl() {
if (gameOver || turn === 'animating') return false;
if (document.getElementById('vs-countdown-overlay').style.display === 'flex') return false;
const active = getActiveUnit();
if (active && active.frozenTurns > 0) return false;
if (gameMode === 'bot' || gameMode === 'campaign') return turn === 'p1';
if (gameMode === 'local2p') return true;
if (gameMode === 'online') return turn === onlineRole;
return false;
}
​function getCurrentControllerId() {
if (gameMode === 'online') return onlineRole;
if (gameMode === 'local2p') return turn === 'animating' ? lastShooter : turn;
return 'p1';
}
​function refreshActionButtonsUI() {
const ctrlId = getCurrentControllerId();
const ctrlUnit = ctrlId === 'p1' ? p1 : p2;
​const diggerBtn = document.getElementById('ammo-digger');
const iceBtn = document.getElementById('ammo-ice');
const planeBtn = document.getElementById('sk-plane');
const stealthBtn = document.getElementById('sk-stealth');
const healBtn = document.getElementById('sk-heal');
​const diggerBlockedByHeal = !!healedThisTurn[ctrlId];
diggerBtn.disabled = diggerBlockedByHeal;
diggerBtn.classList.toggle('ammo-digger-active', !diggerBlockedByHeal && selectedSpecialAmmo === 'digger');
​const iceCd = iceCooldown[ctrlId] || 0;
iceBtn.disabled = iceCd > 0;
iceBtn.innerText = iceCd > 0 ? '❄️ Buz (' + iceCd + 'T)' : '❄️ Buz (3T)';
iceBtn.classList.toggle('ammo-ice-active', iceCd === 0 && selectedSpecialAmmo === 'ice');
​const planeCd = planeCooldown[ctrlId] || 0;
planeBtn.disabled = planeCd > 0;
planeBtn.innerText = planeCd > 0 ? '✈️ Uçak (' + planeCd + 'T)' : '✈️ Uçak (3T)';
planeBtn.classList.toggle('active', planeCd === 0 && planeSelectedThisTurn);
​if (ctrlUnit && ctrlUnit.invisibleTurns > 0) {
stealthBtn.innerText = '👻 Görünmez (' + ctrlUnit.invisibleTurns + 'T)';
stealthBtn.classList.add('active');
stealthBtn.disabled = true;
} else if (stealthUsedTotal[ctrlId]) {
stealthBtn.innerText = '👻 Kullanıldı';
stealthBtn.classList.remove('active');
stealthBtn.disabled = true;
} else {
stealthBtn.innerText = '👻 Görünmez';
stealthBtn.classList.remove('active');
stealthBtn.disabled = false;
}
​if (healBtn) {
if (healUsedTotal[ctrlId]) {
healBtn.innerText = '✚ Kullanıldı';
healBtn.disabled = true;
} else {
healBtn.innerText = '✚ +25 Can';
healBtn.disabled = !ctrlUnit || ctrlUnit.hp >= 100 || ctrlUnit.fuel < 50;
}
}
​updateRageAndPowerUI();
}
​function toggleSpecialAmmo(type) {
if (!canLocalControl()) return;
const ctrlId = getCurrentControllerId();
if (type === 'digger' && healedThisTurn[ctrlId]) return;
if (type === 'ice' && (iceCooldown[ctrlId] || 0) > 0) return;
​if (selectedSpecialAmmo === type) {
selectedSpecialAmmo = null;
playSfx('ui_back');
} else {
selectedSpecialAmmo = type;
planeSelectedThisTurn = false;
playSfx(type === 'digger' ? 'digger_on' : 'ice_on');
}
refreshActionButtonsUI();
}
​function togglePlaneSkill() {
if (!canLocalControl()) return;
const ctrlId = getCurrentControllerId();
if ((planeCooldown[ctrlId] || 0) > 0) return;
​planeSelectedThisTurn = !planeSelectedThisTurn;
if (planeSelectedThisTurn) selectedSpecialAmmo = null;
playSfx(planeSelectedThisTurn ? 'plane_on' : 'ui_back');
refreshActionButtonsUI();
}
​function activateStealth() {
if (!canLocalControl()) return;
const ctrlId = getCurrentControllerId();
const unit = getActiveUnit();
if (stealthUsedTotal[ctrlId] || unit.invisibleTurns > 0) return;
​stealthUsedTotal[ctrlId] = true;
unit.invisibleTurns = 2;
playSfx('stealth_on');
spawnParticles(unit.x, unit.y - 25, '#94a3b8', 18);
addFloatingText(unit.x, unit.y - 60, 'GÖRÜNMEZ (2T) 👻', '#cbd5e1');
sendNet({ type: 'activate_stealth' });
refreshActionButtonsUI();
syncUI();
}
​function useHeal() {
if (!canLocalControl()) return;
const who = getCurrentControllerId();
if (healUsedTotal[who]) return;
​const unit = who === 'p1' ? p1 : p2;
if (!unit || unit.hp >= 100 || unit.fuel < 50) return;
​unit.fuel = Math.max(0, unit.fuel - 50);
healUsedTotal[who] = true;
healedThisTurn[who] = true;
if (selectedSpecialAmmo === 'digger') selectedSpecialAmmo = null;
​const amt = Math.min(25, 100 - unit.hp);
unit.hp += amt;
playSfx('heal_use');
spawnParticles(unit.x, unit.y - 25, '#34d399', 22);
addFloatingText(unit.x, unit.y - 60, '+' + amt + ' CAN (-50⚡)', '#34d399');
sendNet({ type: 'use_heal' });
refreshActionButtonsUI();
syncUI();
}
​function setupMatch(themeKey, seed1, seed2, initialWind, name1, name2, stageCfg = null, opts = {}) {
activeStageConfig = stageCfg;
currentThemeKey = THEMES[themeKey] ? themeKey : 'cyber';
buildTerrain(seed1, seed2);
​p1 = new Stickman('p1', 180, '#38bdf8', 'rgba(56, 189, 248, 0.55)', name1);
p2 = stageCfg
? new Stickman('p2', 1020, stageCfg.monsterColor, stageCfg.monsterGlow, name2, {
maxHp: stageCfg.monsterHp,
isMonster: true,
isBoss: stageCfg.isBoss,
archetype: stageCfg.archetype
})
: new Stickman('p2', 1020, '#fb7185', 'rgba(251, 113, 133, 0.55)', name2);
​const stageTag = document.getElementById('stage-banner-tag');
if (stageCfg) {
stageTag.style.display = 'block';
stageTag.innerText = stageCfg.isBoss ? '👑 BÖLÜM ' + stageCfg.stage + '/50 • BOSS' : '🐉 BÖLÜM ' + stageCfg.stage + '/50';
} else {
stageTag.style.display = 'none';
}
​document.getElementById('p1-label').innerText = name1;
document.getElementById('p2-label').innerText = name2;
document.getElementById('gameover-modal').style.display = 'none';
document.getElementById('share-feedback').innerText = '';
rematchRequestedByMe = false;
toggleQuickMenu(false);
​projectiles = [];
particles = [];
floatingTexts = [];
damageBubbles = [];
powerBursts = [];
victoryWaves = [];
crates = [];
critCounterByPlayer = { p1: 0, p2: 0 };
lastShotPower = { p1: null, p2: null };
lastShotAngle = { p1: null, p2: null };
​rage = { p1: 0, p2: 0 };
powerArmed = { p1: false, p2: false };
​selectedSpecialAmmo = null;
planeSelectedThisTurn = false;
healedThisTurn = { p1: false, p2: false };
healUsedTotal = { p1: false, p2: false };
iceCooldown = { p1: 0, p2: 0 };
planeCooldown = { p1: 0, p2: 0 };
stealthUsedTotal = { p1: false, p2: false };
​turn = 'p1';
lastShooter = 'p1';
gameOver = false;
previousWind = null;
wind = initialWind;
​refreshActionButtonsUI();
updateWindUI();
updateTurnBanner();
syncMyGhostMarker();
syncUI();
if (!opts.skipStart) {
startLocalTimerIfNeeded();
}
}
​function updateTurnBanner() {
const turnEl = document.getElementById('turn-text');
if (gameMode === 'online') {
const isMe = turn === onlineRole;
turnEl.innerText = isMe ? 'SIRA SENDE' : 'RAKİP SIRASI';
turnEl.style.color = isMe ? 'var(--accent-blue)' : 'var(--accent-red)';
} else if (gameMode === 'campaign') {
turnEl.innerText = turn === 'p1' ? 'SIRA SENDE' : 'CANAVAR SIRASI';
turnEl.style.color = turn === 'p1' ? 'var(--accent-blue)' : 'var(--accent-red)';
} else if (gameMode === 'bot') {
turnEl.innerText = turn === 'p1' ? 'SIRA SENDE' : 'BOT SIRASI';
turnEl.style.color = turn === 'p1' ? 'var(--accent-blue)' : 'var(--accent-red)';
} else {
turnEl.innerText = 'SIRA: ' + getActiveUnit().name;
turnEl.style.color = turn === 'p1' ? 'var(--accent-blue)' : 'var(--accent-red)';
}
}
​function getNextLocalWind() {
if (activeStageConfig) {
const mw = activeStageConfig.maxWind || 5;
return Math.floor(Math.random() * (mw * 2 + 1)) - mw;
}
return Math.floor(Math.random() * 11) - 5;
}
​function startLocalTimerIfNeeded() {
clearInterval(localTimerInterval);
if (gameMode === 'online') return;
turnTimer = 20;
updateTimerDisplayUI(turnTimer);
localTimerInterval = setInterval(() => {
if (gameOver || turn === 'animating') return;
turnTimer--;
updateTimerDisplayUI(turnTimer);
if (turnTimer <= 0) {
const next = turn === 'p1' ? 'p2' : 'p1';
const crate = Math.random() < 0.45 ? { id: Date.now(), x: Math.floor(260 + Math.random() * 680), kind: Math.random() < 0.5 ? 'heal' : 'energy' } : null;
applyTurnTransition(next, getNextLocalWind(), crate);
}
}, 1000);
}
​const keys = { left: false, right: false, up: false, down: false };
let isCharging = false;
let power = 0;
​function bindControl(id, key) {
const el = document.getElementById(id);
const on = (e) => {
e.preventDefault();
initAudio();
keys[key] = true;
if (canLocalControl()) {
const active = getActiveUnit();
if (key === 'left') { active.facing = -1; playSfx('walk_step'); syncUI(); }
else if (key === 'right') { active.facing = 1; playSfx('walk_step'); syncUI(); }
else if (key === 'up' || key === 'down') { playSfx('angle_tick'); }
}
};
const off = (e) => { e.preventDefault(); keys[key] = false; };
el.addEventListener('touchstart', on);
el.addEventListener('touchend', off);
el.addEventListener('mousedown', on);
el.addEventListener('mouseup', off);
el.addEventListener('mouseleave', off);
}
​bindControl('btn-left', 'left');
bindControl('btn-right', 'right');
bindControl('btn-up', 'up');
bindControl('btn-down', 'down');
​const fireBtn = document.getElementById('fire-btn');
function beginCharge(e) {
if (e) e.preventDefault();
initAudio();
if (canLocalControl() && !isCharging) {
isCharging = true;
power = 0;
lastChargeSoundTime = performance.now();
playSfx('charge_tick', 0);
}
}
​function endCharge(e) {
if (e) e.preventDefault();
if (isCharging) {
isCharging = false;
const finalPower = Math.max(12, Math.round(power));
const active = getActiveUnit();
​let shotAmmo = 'normal';
if (selectedSpecialAmmo === 'digger' && !healedThisTurn[active.id]) {
shotAmmo = 'digger';
} else if (selectedSpecialAmmo === 'ice' && (iceCooldown[active.id] || 0) === 0) {
shotAmmo = 'ice';
iceCooldown[active.id] = 3;
}
​const usePlane = planeSelectedThisTurn && (planeCooldown[active.id] || 0) === 0;
if (usePlane) planeCooldown[active.id] = 3;
const usePowerBoost = !!powerArmed[active.id];
​selectedSpecialAmmo = null;
planeSelectedThisTurn = false;
refreshActionButtonsUI();
​launchShot(active.id, finalPower, shotAmmo, usePlane, usePowerBoost);
sendNet({ type: 'fire', shooter: active.id, shotPower: finalPower, ammo: shotAmmo, isPlane: usePlane, powerBoost: usePowerBoost });
​power = 0;
document.getElementById('power-fill').style.width = '0%';
}
}
​fireBtn.addEventListener('touchstart', beginCharge);
fireBtn.addEventListener('touchend', endCharge);
fireBtn.addEventListener('mousedown', beginCharge);
fireBtn.addEventListener('mouseup', endCharge);
​window.addEventListener('keydown', (e) => {
if (e.code === 'ArrowLeft') { keys.left = true; if (canLocalControl()) getActiveUnit().facing = -1; }
if (e.code === 'ArrowRight') { keys.right = true; if (canLocalControl()) getActiveUnit().facing = 1; }
if (e.code === 'ArrowUp') keys.up = true;
if (e.code === 'ArrowDown') keys.down = true;
if (e.code === 'Space') beginCharge();
});
window.addEventListener('keyup', (e) => {
if (e.code === 'ArrowLeft') keys.left = false;
if (e.code === 'ArrowRight') keys.right = false;
if (e.code === 'ArrowUp') keys.up = false;
if (e.code === 'ArrowDown') keys.down = false;
if (e.code === 'Space') endCharge();
});
​function syncMyGhostMarker() {
const ghostFill = document.getElementById('ghost-power-fill');
const badge = document.getElementById('prev-power-badge');
​let ownerToShow = null;
if (gameMode === 'online') {
if (turn === onlineRole) ownerToShow = onlineRole;
} else if (gameMode === 'bot' || gameMode === 'campaign') {
if (turn === 'p1') ownerToShow = 'p1';
} else if (gameMode === 'local2p') {
if (turn === 'p1' || turn === 'p2') ownerToShow = turn;
}
​const prevVal = ownerToShow ? lastShotPower[ownerToShow] : null;
if (prevVal === null || prevVal === undefined) {
ghostFill.style.display = 'none';
badge.style.display = 'none';
return;
}
const clamped = Math.max(0, Math.min(100, prevVal));
ghostFill.style.display = 'block';
ghostFill.style.width = clamped + '%';
badge.style.display = 'block';
badge.style.left = Math.max(8, Math.min(92, clamped)) + '%';
badge.innerText = 'ÖNCEKİ ' + clamped;
}
​function launchShot(shooterId, shotPower, ammo = 'normal', isPlane = false, hasPowerBoost = false) {
const shooter = shooterId === 'p1' ? p1 : p2;
const boost = hasPowerBoost || !!powerArmed[shooterId];
powerArmed[shooterId] = false;
​lastShooter = shooterId;
lastShotPower[shooterId] = Math.round(shotPower);
lastShotAngle[shooterId] = shooter.angle;
syncMyGhostMarker();
updateRageAndPowerUI();
syncUI();
​turn = 'animating';
const muzzle = shooter.getMuzzle();
​if (boost) {
playSfx('power_burst');
shakeTime = 14;
shakeIntensity = 8;
if (!isHiddenFromMe(shooter)) spawnPowerBurst(muzzle.x, muzzle.y);
} else if (isPlane) playSfx('fire_plane');
else if (ammo === 'digger') playSfx('fire_digger');
else if (ammo === 'ice') playSfx('fire_ice');
else playSfx('fire_normal');
​const dmgMult = (gameMode === 'campaign' && shooterId === 'p2' && activeStageConfig)
? activeStageConfig.damageMult
: 1.0;
​lastFlightSoundTime = performance.now();
projectiles.push(new Shell(muzzle.x, muzzle.y, muzzle.angle, shotPower, ammo, shooterId, isPlane, boost, dmgMult));
}
​function formatWindLabel(val) {
return val === 0 ? 'Sakin (0)' : (val > 0 ? '→ ' + val : '← ' + Math.abs(val));
}
​function updateWindUI() {
document.getElementById('wind-display').innerText = 'Rüzgar: ' + formatWindLabel(wind);
const ghostEl = document.getElementById('prev-wind-ghost');
if (previousWind === null || previousWind === undefined) {
ghostEl.style.display = 'none';
} else {
ghostEl.style.display = 'block';
ghostEl.innerText = 'Önceki Rüzgar: ' + formatWindLabel(previousWind);
}
}
​function runAI() {
if (gameOver || (gameMode !== 'bot' && gameMode !== 'campaign')) return;
setTimeout(() => {
if (gameOver || turn !== 'p2') return;
const dx = p1.x - p2.x;
p2.facing = dx > 0 ? 1 : -1;
​const spread = (gameMode === 'campaign' && activeStageConfig) ? activeStageConfig.accuracySpread : 6;
const angleJitter = (Math.random() * 2 - 1) * Math.min(8, spread * 0.7);
p2.angle = Math.round(Math.max(25, Math.min(72, 48 + angleJitter)));
​const dist = Math.abs(dx);
const sin2Theta = Math.sin((p2.angle * 2 * Math.PI) / 180);
const basePower = Math.sqrt((dist * GRAVITY) / Math.max(0.35, sin2Theta)) / POWER_TO_SPEED;
const windComp = -wind * p2.facing * 1.65;
const powerJitter = (Math.random() * 2 - 1) * spread;
const finalPower = Math.round(Math.min(100, Math.max(20, basePower + windComp + powerJitter)));
​let aiAmmo = 'normal';
if (gameMode === 'campaign' && activeStageConfig && activeStageConfig.preferredAmmo !== 'normal' && Math.random() < 0.35) {
aiAmmo = activeStageConfig.preferredAmmo;
}
​let botBoost = false;
if (rage.p2 >= 50) { rage.p2 = 0; botBoost = true; }
launchShot('p2', finalPower, aiAmmo, false, botBoost);
}, 850);
}
​function onProjectilesFinished() {
if (gameOver) return;
if (gameMode === 'online') {
if (lastShooter === onlineRole) sendNet({ type: 'turn_resolved', shooter: onlineRole });
} else {
const next = lastShooter === 'p1' ? 'p2' : 'p1';
const crate = Math.random() < 0.45 ? { id: Date.now(), x: Math.floor(260 + Math.random() * 680), kind: Math.random() < 0.5 ? 'heal' : 'energy' } : null;
applyTurnTransition(next, getNextLocalWind(), crate);
}
}
​function applyTurnTransition(nextPlayer, newWind, crateData, serverState = null, combatData = null) {
if (gameOver) return;
previousWind = wind;
wind = newWind;
updateWindUI();
if (crateData) crates.push({ id: crateData.id, x: crateData.x, y: 40, kind: crateData.kind });
​if (combatData && combatData.p1 && combatData.p2) {
rage.p1 = combatData.p1.rage;
rage.p2 = combatData.p2.rage;
powerArmed.p1 = !!combatData.p1.powerArmed;
powerArmed.p2 = !!combatData.p2.powerArmed;
}
​const unit = nextPlayer === 'p1' ? p1 : p2;
if (serverState && typeof serverState.invisibleTurns === 'number') {
if (unit.invisibleTurns > 0 && serverState.invisibleTurns === 0 && !isHiddenFromMe(unit)) {
addFloatingText(unit.x, unit.y - 60, 'GÖRÜNÜRLÜK DÖNDÜ', '#94a3b8');
}
unit.invisibleTurns = serverState.invisibleTurns;
iceCooldown[nextPlayer] = serverState.iceCooldown || 0;
planeCooldown[nextPlayer] = serverState.planeCooldown || 0;
} else {
if (unit.invisibleTurns > 0) {
unit.invisibleTurns--;
if (unit.invisibleTurns === 0 && !isHiddenFromMe(unit)) {
addFloatingText(unit.x, unit.y - 60, 'GÖRÜNÜRLÜK DÖNDÜ', '#94a3b8');
}
}
if (iceCooldown[nextPlayer] > 0) iceCooldown[nextPlayer]--;
if (planeCooldown[nextPlayer] > 0) planeCooldown[nextPlayer]--;
}
​healedThisTurn[nextPlayer] = false;
selectedSpecialAmmo = null;
planeSelectedThisTurn = false;
​turn = nextPlayer;
unit.fuel = 100;
playSfx('turn_start');
syncMyGhostMarker();
updateTurnBanner();
refreshActionButtonsUI();
​if (unit.frozenTurns > 0) {
unit.frozenTurns = 0;
document.getElementById('turn-text').innerText = unit.name + ' BUZ ÇÖZÜYOR...';
setTimeout(() => { lastShooter = nextPlayer; onProjectilesFinished(); }, 950);
return;
}
​if ((gameMode === 'bot' || gameMode === 'campaign') && nextPlayer === 'p2') runAI();
startLocalTimerIfNeeded();
syncUI();
}
​function syncUI() {
if (!p1 || !p2) return;
updateHpBarVisual('p1', p1.hp, p1.maxHp || 100);
updateHpBarVisual('p2', p2.hp, p2.maxHp || 100);
​const viewUnit = gameMode === 'online' ? (onlineRole === 'p1' ? p1 : p2) : (turn === 'p2' && gameMode === 'local2p' ? p2 : p1);
updateFuelUI(viewUnit.fuel);
drawAngleDial(viewUnit.angle, viewUnit.facing, lastShotAngle[viewUnit.id]);
refreshActionButtonsUI();
​if ((p1.hp <= 0 || p2.hp <= 0) && !gameOver) {
gameOver = true;
clearInterval(localTimerInterval);
sessionStorage.removeItem(RECONNECT_KEY);
document.getElementById('timer-display').classList.remove('urgent');
​const p1Won = p1.hp > 0;
const winnerUnit = p1Won ? p1 : p2;
const localPlayerId = gameMode === 'online' ? onlineRole : 'p1';
const localWon = winnerUnit.id === localPlayerId;
​if (localWon) winStreak += 1;
else winStreak = 0;
localStorage.setItem(STREAK_STORAGE_KEY, String(winStreak));
​if (gameMode === 'online') {
sendNet({
type: 'match_end',
winnerRole: winnerUnit.id,
streak: Math.max(1, winStreak)
});
}
​const displayStreak = Math.max(1, winStreak);
const winnerCrits = critCounterByPlayer[winnerUnit.id] || 0;
​lastMatchSummary = {
winnerName: winnerUnit.name,
winnerId: winnerUnit.id,
remainingHp: winnerUnit.hp,
critCount: winnerCrits,
streak: displayStreak
};
​triggerVictoryFinishEffect(winnerUnit);
​document.getElementById('stat-hp').innerText = winnerUnit.hp + ' HP';
document.getElementById('stat-crit').innerText = String(winnerCrits);
document.getElementById('stat-streak').innerText = '🔥 ' + displayStreak;
​const modal = document.getElementById('gameover-modal');
const title = document.getElementById('modal-title');
const sub = document.getElementById('modal-sub');
const rematchBtn = document.getElementById('rematch-btn');
rematchBtn.disabled = false;
​if (gameMode === 'campaign') {
if (localWon) {
if (currentCampaignStage > maxClearedStage) {
maxClearedStage = currentCampaignStage;
localStorage.setItem(MAX_STAGE_KEY, String(maxClearedStage));
syncCampaignStageProgress(maxClearedStage);
}
title.innerText = 'BÖLÜM ' + currentCampaignStage + '/50 GEÇİLDİ!';
sub.innerText = currentCampaignStage < 50
? p2.name + ' alt edildi! Sıradaki bölüm kilidi açıldı.'
: 'Tebrikler! 50 bölümün tamamını fethetmeyi başardın!';
rematchBtn.innerText = currentCampaignStage < 50
? "➡️ Bölüm " + (currentCampaignStage + 1) + "'e Geç"
: '🏆 50. Bölümü Tekrar Oyna';
} else {
title.innerText = 'BÖLÜM ' + currentCampaignStage + ' KAYBEDİLDİ';
sub.innerText = p2.name + ' bu turda üstün geldi. Tekrar dene!';
rematchBtn.innerText = '🔄 Bölüm ' + currentCampaignStage + ' Tekrar Dene';
}
} else {
rematchBtn.innerText = '🔄 Rövanş Oyna';
title.innerText = winnerUnit.name.toUpperCase() + ' KAZANDI!';
sub.innerText = localWon
? (gameMode === 'online' ? 'Zaferin liderlik tablosuna işleniyor...' : 'Harika atış! Zafer senin.')
: 'Rövanşla geri dön ve skoru eşitle!';
}
​setTimeout(() => {
modal.style.display = 'flex';
}, 420);
}
}
​let lastSentMoveTime = 0;
​function drawModernArenaBackground(theme) {
const skyGrad = ctx.createLinearGradient(0, 0, 0, H);
skyGrad.addColorStop(0, theme.skyTop);
skyGrad.addColorStop(0.55, theme.skyMid);
skyGrad.addColorStop(1, theme.skyBot);
ctx.fillStyle = skyGrad;
ctx.fillRect(0, 0, W, H);
​const glowGrad = ctx.createRadialGradient(W * 0.5, H * 0.25, 20, W * 0.5, H * 0.25, 420);
glowGrad.addColorStop(0, 'rgba(255, 255, 255, 0.08)');
glowGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
ctx.fillStyle = glowGrad;
ctx.fillRect(0, 0, W, H);
​ctx.fillStyle = theme.ridgeFar;
ctx.beginPath();
ctx.moveTo(0, H);
for (let x = 0; x < W; x += 4) ctx.lineTo(x, ridgeFar[x] || 280);
ctx.lineTo(W, H);
ctx.closePath();
ctx.fill();
​ctx.fillStyle = theme.ridgeNear;
ctx.beginPath();
ctx.moveTo(0, H);
for (let x = 0; x < W; x += 4) ctx.lineTo(x, ridgeNear[x] || 350);
ctx.lineTo(W, H);
ctx.closePath();
ctx.fill();
​ctx.fillStyle = theme.particle;
ambientParticles.forEach(ap => {
ap.x += wind * 0.45;
ap.y += ap.speedY;
if (ap.x < 0) ap.x = W;
if (ap.x > W) ap.x = 0;
if (ap.y > H) ap.y = 0;
ctx.beginPath();
ctx.arc(ap.x, ap.y, ap.r, 0, Math.PI * 2);
ctx.fill();
});
}
​function drawModernTerrain(theme) {
const groundGrad = ctx.createLinearGradient(0, 340, 0, H);
groundGrad.addColorStop(0, theme.groundTop);
groundGrad.addColorStop(0.45, theme.groundMid);
groundGrad.addColorStop(1, theme.groundBot);
ctx.fillStyle = groundGrad;
ctx.beginPath();
ctx.moveTo(0, H);
for (let x = 0; x < W; x++) ctx.lineTo(x, terrain[x]);
ctx.lineTo(W, H);
ctx.closePath();
ctx.fill();
​ctx.save();
ctx.strokeStyle = theme.strata;
ctx.lineWidth = 2;
[34, 72, 118].forEach(offset => {
ctx.beginPath();
for (let x = 0; x < W; x += 6) {
const y = Math.min(H, terrain[x] + offset);
if (x === 0) ctx.moveTo(x, y);
else ctx.lineTo(x, y);
}
ctx.stroke();
});
ctx.restore();
​ctx.strokeStyle = 'rgba(2, 6, 23, 0.75)';
ctx.lineWidth = 7;
ctx.beginPath();
for (let x = 0; x < W; x++) {
if (x === 0) ctx.moveTo(x, terrain[x] + 3);
else ctx.lineTo(x, terrain[x] + 3);
}
ctx.stroke();
​ctx.save();
ctx.shadowColor = theme.crustGlow;
ctx.shadowBlur = 12;
ctx.strokeStyle = theme.crust;
ctx.lineWidth = 3.6;
ctx.beginPath();
for (let x = 0; x < W; x++) {
if (x === 0) ctx.moveTo(x, terrain[x]);
else ctx.lineTo(x, terrain[x]);
}
ctx.stroke();
ctx.restore();
}
​function loop() {
ctx.save();
if (shakeTime > 0) {
ctx.translate((Math.random() - 0.5) * shakeIntensity, (Math.random() - 0.5) * shakeIntensity);
shakeTime--;
}
​const theme = THEMES[currentThemeKey] || THEMES.cyber;
drawModernArenaBackground(theme);
​if (!p1 || !p2) {
ctx.restore();
requestAnimationFrame(loop);
return;
}
​p1.isMoving = false;
p2.isMoving = false;
​if (canLocalControl()) {
const active = gameMode === 'online' ? (onlineRole === 'p1' ? p1 : p2) : getActiveUnit();
let moved = false;
const now = performance.now();
​if (keys.left) {
if (active.facing !== -1) { active.facing = -1; moved = true; }
if (active.x > 30 && active.fuel > 0) {
active.x -= 2.2;
active.fuel = Math.max(0, active.fuel - 1.45);
active.isMoving = true;
moved = true;
if (now - lastStepSoundTime > 175) { lastStepSoundTime = now; playSfx('walk_step'); }
}
}
if (keys.right) {
if (active.facing !== 1) { active.facing = 1; moved = true; }
if (active.x < W - 30 && active.fuel > 0) {
active.x += 2.2;
active.fuel = Math.max(0, active.fuel - 1.45);
active.isMoving = true;
moved = true;
if (now - lastStepSoundTime > 175) { lastStepSoundTime = now; playSfx('walk_step'); }
}
}
if (keys.up && active.angle < 85) {
active.angle += 1;
moved = true;
if (now - lastStepSoundTime > 95) { lastStepSoundTime = now; playSfx('angle_tick'); }
}
if (keys.down && active.angle > 10) {
active.angle -= 1;
moved = true;
if (now - lastStepSoundTime > 95) { lastStepSoundTime = now; playSfx('angle_tick'); }
}
​if (moved) {
syncUI();
if (now - lastSentMoveTime > 60) {
lastSentMoveTime = now;
sendNet({ type: 'sync_move', player: active.id, x: active.x, angle: active.angle, facing: active.facing, fuel: active.fuel });
}
}
​if (isCharging) {
power = Math.min(100, power + 0.72);
document.getElementById('power-fill').style.width = power + '%';
if (now - lastChargeSoundTime > 95) {
lastChargeSoundTime = now;
playSfx('charge_tick', power / 100);
}
}
}
​drawModernTerrain(theme);
​for (let i = crates.length - 1; i >= 0; i--) {
const c = crates[i];
const groundY = terrain[Math.floor(c.x)] || H;
c.y = c.y < groundY - 12 ? c.y + 2.5 : groundY - 12;
​ctx.fillStyle = c.kind === 'heal' ? '#10b981' : '#f59e0b';
ctx.strokeStyle = '#ffffff';
ctx.lineWidth = 2.2;
ctx.beginPath();
ctx.roundRect(c.x - 12, c.y - 12, 24, 24, 6);
ctx.fill();
ctx.stroke();
​ctx.fillStyle = '#fff';
ctx.font = '900 13px Inter, sans-serif';
ctx.textAlign = 'center';
ctx.fillText(c.kind === 'heal' ? '+' : '⚡', c.x, c.y + 4.5);
​[p1, p2].forEach(u => {
if (Math.hypot(u.x - c.x, (u.y - 18) - c.y) < 30) {
if (c.kind === 'heal') { u.hp = Math.min(u.maxHp || 100, u.hp + 25); addFloatingText(u.x, u.y - 60, '+25 CAN', '#34d399'); }
else { u.fuel = 100; addFloatingText(u.x, u.y - 60, 'ENERJİ DOLDU', '#fbbf24'); }
playSfx('heal_use');
sendNet({ type: 'crate_collected', crateId: c.id, player: u.id, kind: c.kind });
crates.splice(i, 1);
syncUI();
}
});
}
​p1.update();
p2.update();
p1.draw();
p2.draw();
​for (let i = victoryWaves.length - 1; i >= 0; i--) {
const vw = victoryWaves[i];
vw.radius += (vw.maxRadius - vw.radius) * 0.14 + 6;
vw.alpha -= 0.022;
if (vw.alpha <= 0) { victoryWaves.splice(i, 1); continue; }
ctx.save();
ctx.globalAlpha = Math.max(0, vw.alpha);
ctx.strokeStyle = vw.color;
ctx.lineWidth = 5;
ctx.beginPath();
ctx.arc(vw.x, vw.y, vw.radius, 0, Math.PI * 2);
ctx.stroke();
ctx.restore();
}
​for (let i = powerBursts.length - 1; i >= 0; i--) {
const pb = powerBursts[i];
pb.radius += (pb.maxRadius - pb.radius) * 0.22 + 4;
pb.alpha -= 0.045;
if (pb.alpha <= 0) { powerBursts.splice(i, 1); continue; }
ctx.save();
ctx.globalAlpha = Math.max(0, pb.alpha);
const grad = ctx.createRadialGradient(pb.x, pb.y, 4, pb.x, pb.y, pb.radius);
grad.addColorStop(0, '#ffffff');
grad.addColorStop(0.45, '#fbbf24');
grad.addColorStop(0.8, '#f43f5e');
grad.addColorStop(1, 'rgba(244, 63, 94, 0)');
ctx.fillStyle = grad;
ctx.beginPath();
ctx.arc(pb.x, pb.y, pb.radius, 0, Math.PI * 2);
ctx.fill();
​ctx.strokeStyle = '#fde68a';
ctx.lineWidth = 3;
ctx.beginPath();
ctx.arc(pb.x, pb.y, pb.radius * 0.85, 0, Math.PI * 2);
ctx.stroke();
ctx.restore();
}
​if (projectiles.length > 0) {
for (let i = projectiles.length - 1; i >= 0; i--) {
const p = projectiles[i];
p.update();
p.draw();
​const hitGround = p.y >= (terrain[Math.floor(p.x)] || H);
const hitP2 = p.ownerId !== 'p2' && Math.hypot(p.x - p2.x, p.y - (p2.y - 26)) < 26;
const hitP1 = p.ownerId !== 'p1' && Math.hypot(p.x - p1.x, p.y - (p1.y - 26)) < 26;
​if (p.x < 0 || p.x > W || p.y > H) {
projectiles.splice(i, 1);
} else if (hitGround || hitP2 || hitP1) {
if (p.isPlane) {
const shooter = p.ownerId === 'p1' ? p1 : p2;
shooter.x = Math.max(35, Math.min(W - 35, p.x));
spawnParticles(shooter.x, shooter.y - 25, '#34d399', 25);
playSfx('plane_on');
} else {
detonate(p);
}
projectiles.splice(i, 1);
}
}
if (projectiles.length === 0) onProjectilesFinished();
}
​for (let i = particles.length - 1; i >= 0; i--) {
const pt = particles[i];
pt.x += pt.vx;
pt.y += pt.vy;
pt.vy += 0.15;
pt.life -= 0.03;
ctx.globalAlpha = Math.max(0, pt.life);
ctx.fillStyle = pt.color;
ctx.beginPath();
ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
ctx.fill();
ctx.globalAlpha = 1;
if (pt.life <= 0) particles.splice(i, 1);
}
​for (let i = damageBubbles.length - 1; i >= 0; i--) {
const db = damageBubbles[i];
db.scale += (1 - db.scale) * 0.35;
db.y += db.vy;
db.vy *= 0.94;
db.life -= 0.018;
if (db.life <= 0) { damageBubbles.splice(i, 1); continue; }
​ctx.save();
ctx.globalAlpha = Math.min(1, Math.max(0, db.life * 1.1));
ctx.translate(db.x, db.y);
ctx.scale(db.scale, db.scale);
​const label = db.isCritical ? 'KRİTİK! -' + db.dmg : '-' + db.dmg;
ctx.font = db.isCritical ? '900 16px Inter, sans-serif' : '800 15px Inter, sans-serif';
const textW = ctx.measureText(label).width;
const boxW = Math.max(52, textW + 22);
const boxH = db.isCritical ? 30 : 26;
​ctx.fillStyle = db.isCritical ? '#dc2626' : 'rgba(15, 23, 42, 0.92)';
ctx.strokeStyle = db.isCritical ? '#fca5a5' : '#fb7185';
ctx.lineWidth = db.isCritical ? 2.5 : 1.8;
ctx.beginPath();
ctx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, 99);
ctx.fill();
ctx.stroke();
​ctx.fillStyle = '#ffffff';
ctx.textAlign = 'center';
ctx.textBaseline = 'middle';
ctx.fillText(label, 0, 1);
ctx.restore();
}
​for (let i = floatingTexts.length - 1; i >= 0; i--) {
const ft = floatingTexts[i];
ft.y -= 1.1;
ft.life -= 0.02;
ctx.globalAlpha = Math.max(0, ft.life);
ctx.font = '800 19px Inter, sans-serif';
ctx.fillStyle = ft.color;
ctx.textAlign = 'center';
ctx.fillText(ft.text, ft.x, ft.y);
ctx.globalAlpha = 1;
if (ft.life <= 0) floatingTexts.splice(i, 1);
}
​ctx.restore();
requestAnimationFrame(loop);
}
​loop();
</script>
</body>
</html>`;
​const SW_CONTENT = `self.addEventListener('install', () => {
self.skipWaiting();
});
​self.addEventListener('activate', (event) => {
event.waitUntil(
caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).then(() => self.clients.claim())
);
});
​self.addEventListener('fetch', (event) => {
event.respondWith(fetch(event.request));
});
`;
​const server = http.createServer(async (req, res) => {
const parsedUrl = new URL(req.url || '/', 'http://' + (req.headers.host || 'localhost'));
const cleanUrl = parsedUrl.pathname;
​if (cleanUrl === '/api/leaderboard' && req.method === 'GET') {
try {
const mode = parsedUrl.searchParams.get('mode') === 'campaign' ? 'campaign' : 'vs';
const rows = await getAllLeaderboardRows(mode);
const playerId = parsedUrl.searchParams.get('playerId') || '';
const myIndex = playerId ? rows.findIndex((r) => r.player_id === playerId) : -1;
const me = myIndex >= 0
? {
rank: myIndex + 1,
wins: rows[myIndex].wins,
best_streak: rows[myIndex].best_streak,
max_stage: rows[myIndex].max_stage || 0
}
: null;
​res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
res.end(JSON.stringify({ top: rows.slice(0, 15), me }));
} catch (err) {
console.error('Leaderboard GET error:', err.message);
res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
res.end(JSON.stringify({ top: [], me: null }));
}
return;
}
​if (cleanUrl === '/api/stage-progress' && req.method === 'POST') {
try {
const body = await readJsonBody(req);
const saved = await recordCampaignStage({
playerId: body.playerId,
nickname: body.nickname,
recoveryCode: body.recoveryCode,
clearedStage: body.clearedStage
});
res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
res.end(JSON.stringify({ ok: true, account: saved }));
} catch (err) {
console.error('Stage progress POST error:', err.message);
res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
res.end(JSON.stringify({ ok: false }));
}
return;
}
​if (cleanUrl === '/api/recover' && req.method === 'POST') {
try {
const body = await readJsonBody(req);
const account = await findAccountByRecoveryCode(body.recoveryCode);
if (!account) {
res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
res.end(JSON.stringify({ error: 'Bu kurtarma koduna ait profil bulunamadı.' }));
return;
}
res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
res.end(JSON.stringify({ account }));
} catch (err) {
console.error('Recover POST error:', err.message);
res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
res.end(JSON.stringify({ error: 'Geçersiz istek.' }));
}
return;
}
​if (cleanUrl === '/sw.js') {
res.writeHead(200, {
'Content-Type': 'application/javascript; charset=utf-8',
'Cache-Control': 'no-cache, no-store, must-revalidate'
});
res.end(SW_CONTENT);
return;
}
​if (cleanUrl === '/manifest.webmanifest') {
const manifestFile = path.join(__dirname, 'manifest.webmanifest');
if (fs.existsSync(manifestFile) && fs.statSync(manifestFile).isFile()) {
res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
fs.createReadStream(manifestFile).pipe(res);
return;
}
}
​res.writeHead(200, {
'Content-Type': 'text/html; charset=utf-8',
'Cache-Control': 'no-cache, no-store, must-revalidate'
});
res.end(HTML_CONTENT);
});
​const wss = new WebSocket.Server({ server });
​let quickMatchQueue = null;
const rooms = new Map();
​function createPlayerState(ws, role, profile = {}) {
return {
ws,
role,
playerId: profile.playerId || '',
recoveryCode: profile.recoveryCode || '',
token: crypto.randomBytes(12).toString('hex'),
disconnectTimer: null,
name: profile.name || (role === 'p1' ? 'Oyuncu 1' : 'Oyuncu 2'),
ready: false,
hp: 100,
fuel: 100,
rage: 0,
powerArmed: false,
invisibleTurns: 0,
iceCooldown: 0,
planeCooldown: 0,
healedThisTurn: false,
healUsedTotal: false,
stealthUsedTotal: false,
rematchReady: false,
winRecorded: false
};
}
​function safeSend(ws, data) {
if (ws && ws.readyState === WebSocket.OPEN) {
ws.send(JSON.stringify(data));
}
}
​function broadcastMatch(match, data) {
safeSend(match.players.p1.ws, data);
safeSend(match.players.p2.ws, data);
}
​function sendLobbySnapshot(match) {
const payload = {
type: 'lobby_state',
roomId: match.id,
timeLeft: match.lobbyTimeLeft ?? LOBBY_TIMEOUT_SEC,
players: {
p1: match.players.p1.name,
p2: match.players.p2.name
},
ready: {
p1: !!match.players.p1.ready,
p2: !!match.players.p2.ready
}
};
safeSend(match.players.p1.ws, { ...payload, yourRole: 'p1' });
safeSend(match.players.p2.ws, { ...payload, yourRole: 'p2' });
}
​function startLobbyTimer(match) {
clearInterval(match.timer);
match.lobbyTimeLeft = LOBBY_TIMEOUT_SEC;
sendLobbySnapshot(match);
​match.timer = setInterval(() => {
const activeMatch = rooms.get(match.id);
if (!activeMatch || activeMatch.phase !== 'lobby') {
clearInterval(match.timer);
return;
}
activeMatch.lobbyTimeLeft -= 1;
broadcastMatch(activeMatch, { type: 'lobby_timer', timeLeft: activeMatch.lobbyTimeLeft });
​if (activeMatch.lobbyTimeLeft <= 0) {
clearInterval(match.timer);
const p1R = !!activeMatch.players.p1.ready;
const p2R = !!activeMatch.players.p2.ready;
if (p1R && !p2R) {
safeSend(activeMatch.players.p1.ws, { type: 'error', message: 'Rakip lobi süresinde hazır vermedi.' });
safeSend(activeMatch.players.p2.ws, { type: 'error', message: 'Lobi süresi doldu.' });
} else if (p2R && !p1R) {
safeSend(activeMatch.players.p2.ws, { type: 'error', message: 'Rakip lobi süresinde hazır vermedi.' });
safeSend(activeMatch.players.p1.ws, { type: 'error', message: 'Lobi süresi doldu.' });
} else {
broadcastMatch(activeMatch, { type: 'error', message: 'Lobi bekleme süresi doldu, tekrar eşleşebilirsin.' });
}
rooms.delete(activeMatch.id);
}
}, 1000);
}
​function beginActiveMatch(match) {
clearInterval(match.timer);
match.phase = 'playing';
match.turn = 'p1';
match.timeLeft = 20;
match.players.p1.winRecorded = false;
match.players.p2.winRecorded = false;
​const playersInfo = [
{ role: 'p1', name: match.players.p1.name },
{ role: 'p2', name: match.players.p2.name }
];
​safeSend(match.players.p1.ws, {
type: 'match_start',
roomId: match.id,
yourRole: 'p1',
reconnectToken: match.players.p1.token,
theme: match.theme,
seed1: match.seed1,
seed2: match.seed2,
wind: match.wind,
players: playersInfo
});
​safeSend(match.players.p2.ws, {
type: 'match_start',
roomId: match.id,
yourRole: 'p2',
reconnectToken: match.players.p2.token,
theme: match.theme,
seed1: match.seed1,
seed2: match.seed2,
wind: match.wind,
players: playersInfo
});
​startTurnTimer(match);
}
​function resetMatchForRematch(match) {
clearInterval(match.timer);
match.theme = THEMES[Math.floor(Math.random() * THEMES.length)];
match.seed1 = Number((Math.random() * Math.PI * 2).toFixed(4));
match.seed2 = Number((Math.random() * Math.PI * 2).toFixed(4));
match.wind = Math.floor(Math.random() * 11) - 5;
match.turn = 'p1';
match.timeLeft = 20;
match.phase = 'playing';
​['p1', 'p2'].forEach((role) => {
const p = match.players[role];
p.hp = 100;
p.fuel = 100;
p.rage = 0;
p.powerArmed = false;
p.invisibleTurns = 0;
p.iceCooldown = 0;
p.planeCooldown = 0;
p.healedThisTurn = false;
p.healUsedTotal = false;
p.stealthUsedTotal = false;
p.rematchReady = false;
p.winRecorded = false;
});
​broadcastMatch(match, {
type: 'rematch_start',
theme: match.theme,
seed1: match.seed1,
seed2: match.seed2,
wind: match.wind
});
​startTurnTimer(match);
}
​function createLobbyMatch(roomId, p1Profile, p2Profile) {
const p1 = createPlayerState(p1Profile.ws, 'p1', p1Profile);
const p2 = createPlayerState(p2Profile.ws, 'p2', p2Profile);
​const match = {
id: roomId,
phase: 'lobby',
lobbyTimeLeft: LOBBY_TIMEOUT_SEC,
theme: THEMES[Math.floor(Math.random() * THEMES.length)],
seed1: Number((Math.random() * Math.PI * 2).toFixed(4)),
seed2: Number((Math.random() * Math.PI * 2).toFixed(4)),
wind: Math.floor(Math.random() * 11) - 5,
turn: 'p1',
timeLeft: 20,
players: { p1, p2 },
timer: null
};
​p1.ws._matchId = roomId;
p1.ws._role = 'p1';
p2.ws._matchId = roomId;
p2.ws._role = 'p2';
​rooms.set(roomId, match);
startLobbyTimer(match);
}
​function advanceTurn(match, shooterRole) {
const nextRole = shooterRole === 'p1' ? 'p2' : 'p1';
match.turn = nextRole;
match.wind = Math.floor(Math.random() * 11) - 5;
match.timeLeft = 20;
​const nextPlayer = match.players[nextRole];
nextPlayer.fuel = 100;
nextPlayer.healedThisTurn = false;
if (nextPlayer.invisibleTurns > 0) nextPlayer.invisibleTurns -= 1;
if (nextPlayer.iceCooldown > 0) nextPlayer.iceCooldown -= 1;
if (nextPlayer.planeCooldown > 0) nextPlayer.planeCooldown -= 1;
​const crate = Math.random() < 0.45
? { id: Date.now(), x: Math.floor(260 + Math.random() * 680), kind: Math.random() < 0.5 ? 'heal' : 'energy' }
: null;
​broadcastMatch(match, {
type: 'next_turn',
turn: nextRole,
wind: match.wind,
crate,
state: {
invisibleTurns: nextPlayer.invisibleTurns,
iceCooldown: nextPlayer.iceCooldown,
planeCooldown: nextPlayer.planeCooldown
},
combat: {
p1: { rage: match.players.p1.rage, powerArmed: match.players.p1.powerArmed },
p2: { rage: match.players.p2.rage, powerArmed: match.players.p2.powerArmed }
}
});
}
​function startTurnTimer(match) {
clearInterval(match.timer);
match.timeLeft = 20;
​match.timer = setInterval(() => {
const activeMatch = rooms.get(match.id);
if (!activeMatch) {
clearInterval(match.timer);
return;
}
if (activeMatch.phase !== 'playing' || activeMatch.turn === 'animating') return;
​activeMatch.timeLeft -= 1;
broadcastMatch(activeMatch, { type: 'timer', timeLeft: activeMatch.timeLeft });
​if (activeMatch.timeLeft <= 0) {
advanceTurn(activeMatch, activeMatch.turn);
}
}, 1000);
}
​wss.on('connection', (ws) => {
ws.on('message', async (raw) => {
let msg;
try {
msg = JSON.parse(raw.toString());
} catch {
return;
}
​if (msg.type === 'quick_match') {
if (quickMatchQueue && quickMatchQueue.ws !== ws && quickMatchQueue.ws.readyState === WebSocket.OPEN) {
const waiting = quickMatchQueue;
quickMatchQueue = null;
const roomId = 'QM_' + generateInviteCode();
createLobbyMatch(roomId, waiting, {
ws,
name: msg.name,
playerId: msg.playerId,
recoveryCode: msg.recoveryCode
});
} else {
quickMatchQueue = {
ws,
name: msg.name,
playerId: msg.playerId,
recoveryCode: msg.recoveryCode
};
safeSend(ws, { type: 'searching' });
}
return;
}
​if (msg.type === 'join_room') {
const roomCode = String(msg.room || '').trim().toUpperCase();
if (!roomCode) return;
​const existing = rooms.get(roomCode);
if (!existing) {
const hostRoomId = 'INV_' + roomCode;
rooms.set(hostRoomId, {
id: hostRoomId,
inviteCode: roomCode,
phase: 'waiting_friend',
host: {
ws,
name: msg.name,
playerId: msg.playerId,
recoveryCode: msg.recoveryCode
}
});
ws._waitingRoomId = hostRoomId;
safeSend(ws, { type: 'waiting_room', role: 'p1', room: roomCode });
return;
}
​if (existing.phase === 'waiting_friend' && existing.host && existing.host.ws.readyState === WebSocket.OPEN) {
const hostData = existing.host;
rooms.delete(existing.id);
const activeRoomId = 'ROOM_' + roomCode;
createLobbyMatch(activeRoomId, hostData, {
ws,
name: msg.name,
playerId: msg.playerId,
recoveryCode: msg.recoveryCode
});
return;
}
​safeSend(ws, { type: 'error', message: 'Bu oda şu anda dolu veya kapandı.' });
return;
}
​if (msg.type === 'player_ready') {
const match = rooms.get(ws._matchId);
if (!match || match.phase !== 'lobby') return;
const role = ws._role;
if (!match.players[role]) return;
​match.players[role].ready = !!msg.ready;
sendLobbySnapshot(match);
​if (match.players.p1.ready && match.players.p2.ready) {
beginActiveMatch(match);
}
return;
}
​if (msg.type === 'cancel_search') {
if (quickMatchQueue && quickMatchQueue.ws === ws) quickMatchQueue = null;
if (ws._waitingRoomId) {
rooms.delete(ws._waitingRoomId);
ws._waitingRoomId = null;
}
return;
}
​if (msg.type === 'reconnect_match') {
const match = rooms.get(msg.roomId);
if (!match) {
safeSend(ws, { type: 'error', message: 'Eski oda artık aktif değil.' });
return;
}
const role = ['p1', 'p2'].find((r) => match.players[r] && match.players[r].token === msg.token);
if (!role) {
safeSend(ws, { type: 'error', message: 'Bağlantı anahtarı geçersiz.' });
return;
}
const p = match.players[role];
if (p.disconnectTimer) {
clearTimeout(p.disconnectTimer);
p.disconnectTimer = null;
}
p.ws = ws;
ws._matchId = match.id;
ws._role = role;
safeSend(ws, {
type: 'reconnected',
yourRole: role,
turn: match.turn,
wind: match.wind,
timeLeft: match.timeLeft
});
const otherRole = role === 'p1' ? 'p2' : 'p1';
safeSend(match.players[otherRole].ws, { type: 'opponent_reconnected' });
return;
}
​const match = rooms.get(ws._matchId);
if (!match) return;
​if (msg.type === 'update_profile') {
const p = match.players[ws._role];
if (p) {
if (msg.name) p.name = String(msg.name).slice(0, 14);
if (msg.playerId) p.playerId = String(msg.playerId);
if (msg.recoveryCode) p.recoveryCode = String(msg.recoveryCode);
}
return;
}
​if (msg.type === 'sync_move' || msg.type === 'activate_stealth' || msg.type === 'use_heal' || msg.type === 'activate_power') {
const p = match.players[ws._role];
if (p) {
if (msg.type === 'activate_stealth') {
p.stealthUsedTotal = true;
p.invisibleTurns = 2;
} else if (msg.type === 'use_heal') {
p.healUsedTotal = true;
p.healedThisTurn = true;
p.hp = Math.min(100, p.hp + 25);
p.fuel = Math.max(0, p.fuel - 50);
} else if (msg.type === 'activate_power') {
p.rage = 0;
p.powerArmed = true;
}
}
const otherRole = ws._role === 'p1' ? 'p2' : 'p1';
safeSend(match.players[otherRole].ws, msg);
return;
}
​if (msg.type === 'fire') {
match.turn = 'animating';
const shooter = match.players[ws._role];
const usedPowerBoost = !!(msg.powerBoost || (shooter && shooter.powerArmed));
if (shooter) shooter.powerArmed = false;
​const otherRole = ws._role === 'p1' ? 'p2' : 'p1';
safeSend(match.players[otherRole].ws, {
...msg,
shooter: ws._role,
powerBoost: usedPowerBoost
});
return;
}
​if (msg.type === 'turn_resolved') {
if (match.turn === 'animating') {
advanceTurn(match, msg.shooter || ws._role);
}
return;
}
​if (msg.type === 'crate_collected') {
const otherRole = ws._role === 'p1' ? 'p2' : 'p1';
safeSend(match.players[otherRole].ws, msg);
return;
}
​if (msg.type === 'match_end') {
const winnerRole = msg.winnerRole === 'p2' ? 'p2' : 'p1';
const winnerPlayer = match.players[winnerRole];
if (winnerPlayer && !winnerPlayer.winRecorded && winnerPlayer.playerId) {
winnerPlayer.winRecorded = true;
try {
const standing = await recordWinToLeaderboard({
playerId: winnerPlayer.playerId,
nickname: winnerPlayer.name,
recoveryCode: winnerPlayer.recoveryCode,
reportedStreak: msg.streak || 1
});
broadcastMatch(match, {
type: 'leaderboard_updated',
winnerRole,
standing
});
} catch (err) {
console.error('Leaderboard record error:', err.message);
}
}
return;
}
​if (msg.type === 'rematch_request') {
const me = match.players[ws._role];
const otherRole = ws._role === 'p1' ? 'p2' : 'p1';
const other = match.players[otherRole];
if (!me || !other) return;
​me.rematchReady = true;
if (other.rematchReady) {
resetMatchForRematch(match);
} else {
safeSend(other.ws, { type: 'rematch_request' });
}
}
});
​ws.on('close', () => {
if (quickMatchQueue && quickMatchQueue.ws === ws) quickMatchQueue = null;
if (ws._waitingRoomId) {
rooms.delete(ws._waitingRoomId);
ws._waitingRoomId = null;
}
​const match = rooms.get(ws._matchId);
if (!match || !ws._role) return;
​const role = ws._role;
const otherRole = role === 'p1' ? 'p2' : 'p1';
const disconnectedPlayer = match.players[role];
const otherPlayer = match.players[otherRole];
​if (match.phase === 'lobby') {
clearInterval(match.timer);
safeSend(otherPlayer && otherPlayer.ws, { type: 'error', message: 'Rakip lobiden ayrıldı.' });
rooms.delete(match.id);
return;
}
​safeSend(otherPlayer && otherPlayer.ws, { type: 'opponent_reconnecting' });
​if (disconnectedPlayer) {
disconnectedPlayer.disconnectTimer = setTimeout(() => {
clearInterval(match.timer);
safeSend(otherPlayer && otherPlayer.ws, { type: 'opponent_left' });
rooms.delete(match.id);
}, 15000);
}
});
});
​server.listen(PORT, () => {
console.log('STICK BLAST sunucusu ' + PORT + ' portu üzerinde çalışıyor.');
});