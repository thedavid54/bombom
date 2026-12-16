const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const THEMES = ['cyber', 'desert', 'glacier'];

// Basit HTTP sunucusu (index.html ve statik dosyaları sunar)
const server = http.createServer((req, res) => {
    const cleanUrl = req.url.split('?')[0];
    const filePath = path.join(__dirname, cleanUrl === '/' ? 'index.html' : cleanUrl);

    const extMap = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8'
    };

    const ext = path.extname(filePath);
    if (!extMap[ext]) {
        res.writeHead(404);
        return res.end('Not Found');
    }

    fs.readFile(filePath, (err, content) => {
        if (err) {
            res.writeHead(404);
            return res.end('Dosya bulunamadi');
        }
        res.writeHead(200, { 'Content-Type': extMap[ext] });
        res.end(content);
    });
});

const wss = new WebSocketServer({ server });

let quickMatchQueue = null; // { ws, name }
const rooms = new Map();    // roomCode -> roomState

function sendJson(ws, payload) {
    if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify(payload));
    }
}

function randomWind() {
    return Math.floor(Math.random() * 11) - 5; // -5 .. +5
}

function randomCrate() {
    if (Math.random() >= 0.45) return null;
    return {
        id: Date.now() + Math.floor(Math.random() * 1000),
        x: Math.floor(260 + Math.random() * 680),
        kind: Math.random() < 0.5 ? 'heal' : 'energy'
    };
}

function createInitialPlayerState(ws, role, name) {
    return {
        ws,
        role,
        name: (name || (role === 'p1' ? 'Oyuncu 1' : 'Oyuncu 2')).slice(0, 12),
        hp: 100,
        fuel: 100,
        iceCooldown: 0,
        planeCooldown: 0,
        invisibleTurns: 0,
        healUsedTotal: false,
        healedThisTurn: false,
        stealthUsedTotal: false
    };
}

function broadcastRoom(room, payload, excludeWs = null) {
    room.players.forEach((p) => {
        if (p.ws !== excludeWs) {
            sendJson(p.ws, payload);
        }
    });
}

function startTurnTimer(room) {
    clearInterval(room.timerInterval);
    if (room.finished) return;

    room.timeLeft = 20;
    broadcastRoom(room, { type: 'timer', timeLeft: room.timeLeft });

    room.timerInterval = setInterval(() => {
        if (room.finished || room.isAnimating) return;
        room.timeLeft--;
        broadcastRoom(room, { type: 'timer', timeLeft: room.timeLeft });

        if (room.timeLeft <= 0) {
            advanceTurn(room);
        }
    }, 1000);
}

function advanceTurn(room) {
    if (room.finished) return;

    const nextRole = room.turn === 'p1' ? 'p2' : 'p1';
    room.turn = nextRole;
    room.isAnimating = false;
    room.wind = randomWind();

    const nextPlayer = room.players.find((p) => p.role === nextRole);
    if (nextPlayer) {
        nextPlayer.fuel = 100;
        nextPlayer.healedThisTurn = false;
        if (nextPlayer.iceCooldown > 0) nextPlayer.iceCooldown--;
        if (nextPlayer.planeCooldown > 0) nextPlayer.planeCooldown--;
        if (nextPlayer.invisibleTurns > 0) nextPlayer.invisibleTurns--;
    }

    const crate = randomCrate();

    broadcastRoom(room, {
        type: 'next_turn',
        turn: nextRole,
        wind: room.wind,
        crate,
        state: {
            iceCooldown: nextPlayer ? nextPlayer.iceCooldown : 0,
            planeCooldown: nextPlayer ? nextPlayer.planeCooldown : 0,
            invisibleTurns: nextPlayer ? nextPlayer.invisibleTurns : 0
        }
    });

    startTurnTimer(room);
}

function startMatch(roomCode, p1Entry, p2Entry) {
    const theme = THEMES[Math.floor(Math.random() * THEMES.length)];
    const seed1 = Math.random() * Math.PI * 2;
    const seed2 = Math.random() * Math.PI * 2;
    const wind = randomWind();

    const p1 = createInitialPlayerState(p1Entry.ws, 'p1', p1Entry.name);
    const p2 = createInitialPlayerState(p2Entry.ws, 'p2', p2Entry.name);

    const room = {
        code: roomCode,
        players: [p1, p2],
        turn: 'p1',
        wind,
        isAnimating: false,
        finished: false,
        timeLeft: 20,
        timerInterval: null
    };

    rooms.set(roomCode, room);
    p1.ws.roomCode = roomCode;
    p1.ws.role = 'p1';
    p2.ws.roomCode = roomCode;
    p2.ws.role = 'p2';

    const matchPayload = {
        type: 'match_start',
        room: roomCode,
        theme,
        seed1,
        seed2,
        wind,
        players: [
            { role: 'p1', name: p1.name },
            { role: 'p2', name: p2.name }
        ]
    };

    sendJson(p1.ws, { ...matchPayload, yourRole: 'p1' });
    sendJson(p2.ws, { ...matchPayload, yourRole: 'p2' });

    startTurnTimer(room);
}

function cleanupClient(ws) {
    if (quickMatchQueue && quickMatchQueue.ws === ws) {
        quickMatchQueue = null;
    }

    const code = ws.roomCode;
    if (!code || !rooms.has(code)) return;

    const room = rooms.get(code);
    clearInterval(room.timerInterval);
    room.finished = true;

    broadcastRoom(room, { type: 'opponent_left' }, ws);
    rooms.delete(code);
}

wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
        let msg;
        try {
            msg = JSON.parse(raw);
        } catch {
            return;
        }

        // 1. Hızlı Eşleşme
        if (msg.type === 'quick_match') {
            cleanupClient(ws);
            const playerName = (msg.name || 'Oyuncu').trim();

            if (quickMatchQueue && quickMatchQueue.ws.readyState === 1 && quickMatchQueue.ws !== ws) {
                const opponent = quickMatchQueue;
                quickMatchQueue = null;
                const roomCode = 'QM_' + Math.random().toString(36).substring(2, 7).toUpperCase();
                startMatch(roomCode, opponent, { ws, name: playerName });
            } else {
                quickMatchQueue = { ws, name: playerName };
                sendJson(ws, { type: 'searching' });
            }
            return;
        }

        // 2. Özel Davet Odası Kur / Katıl
        if (msg.type === 'join_room') {
            cleanupClient(ws);
            const code = String(msg.room || '').trim().toUpperCase();
            if (!code) {
                return sendJson(ws, { type: 'error', message: 'Geçersiz oda kodu.' });
            }

            const playerName = (msg.name || 'Oyuncu').trim();
            const existing = rooms.get(code);

            if (!existing) {
                const pendingRoom = {
                    code,
                    waitingPlayer: { ws, name: playerName },
                    players: [],
                    finished: false
                };
                rooms.set(code, pendingRoom);
                ws.roomCode = code;
                ws.role = 'p1';
                sendJson(ws, { type: 'waiting_room', room: code, role: 'p1' });
            } else if (existing.waitingPlayer && existing.waitingPlayer.ws.readyState === 1) {
                const host = existing.waitingPlayer;
                rooms.delete(code);
                startMatch(code, host, { ws, name: playerName });
            } else {
                sendJson(ws, { type: 'error', message: 'Bu oda dolu veya sona ermiş.' });
            }
            return;
        }

        // 3. Arama İptal
        if (msg.type === 'cancel_search') {
            cleanupClient(ws);
            return;
        }

        // Oyun içi aksiyonlar için aktif odayı bul
        const room = rooms.get(ws.roomCode);
        if (!room || room.finished || !room.players.length) return;

        const sender = room.players.find((p) => p.ws === ws);
        if (!sender) return;

        // 4. Hareket ve Açı Senkronizasyonu
        if (msg.type === 'sync_move') {
            if (room.turn !== sender.role || room.isAnimating) return;
            sender.fuel = Math.max(0, Math.min(100, Number(msg.fuel) || 0));
            broadcastRoom(room, {
                type: 'sync_move',
                player: sender.role,
                x: Number(msg.x),
                angle: Number(msg.angle),
                facing: msg.facing === -1 ? -1 : 1,
                fuel: sender.fuel
            }, ws);
            return;
        }

        // 5. Görünmezlik (2 Tur)
        if (msg.type === 'activate_stealth') {
            if (room.turn !== sender.role || room.isAnimating) return;
            if (sender.stealthUsedTotal || sender.invisibleTurns > 0) return;

            sender.stealthUsedTotal = true;
            sender.invisibleTurns = 2;

            broadcastRoom(room, {
                type: 'activate_stealth',
                player: sender.role,
                invisibleTurns: 2
            }, ws);
            return;
        }

        // 6. Can Basma (-50 Enerji ve o tur Kazıcı kilitli)
        if (msg.type === 'use_heal') {
            if (room.turn !== sender.role || room.isAnimating) return;
            if (sender.healUsedTotal || sender.fuel < 50 || sender.hp >= 100) return;

            sender.fuel = Math.max(0, sender.fuel - 50);
            sender.healUsedTotal = true;
            sender.healedThisTurn = true;
            sender.hp = Math.min(100, sender.hp + 25);

            broadcastRoom(room, {
                type: 'use_heal',
                player: sender.role,
                hp: sender.hp,
                fuel: sender.fuel
            }, ws);
            return;
        }

        // 7. Ateş Etme (Normal varsayılan, Kazıcı, Buz [3T], Uçak [3T])
        if (msg.type === 'fire') {
            if (room.turn !== sender.role || room.isAnimating) return;

            let validAmmo = 'normal';
            if (msg.ammo === 'digger' && !sender.healedThisTurn) {
                validAmmo = 'digger';
            } else if (msg.ammo === 'ice' && sender.iceCooldown === 0) {
                validAmmo = 'ice';
                sender.iceCooldown = 3;
            }

            let validPlane = false;
            if (msg.isPlane && sender.planeCooldown === 0) {
                validPlane = true;
                sender.planeCooldown = 3;
            }

            room.isAnimating = true;
            clearInterval(room.timerInterval);

            const shotPower = Math.max(12, Math.min(100, Math.round(Number(msg.shotPower) || 50)));

            broadcastRoom(room, {
                type: 'fire',
                shooter: sender.role,
                shotPower,
                ammo: validAmmo,
                isPlane: validPlane
            }, ws);
            return;
        }

        // 8. Mermi Animasyonu Bitti -> Sıra Geçişi
        if (msg.type === 'turn_resolved') {
            if (room.turn !== sender.role || !room.isAnimating) return;
            advanceTurn(room);
            return;
        }

        // 9. Sandık Toplama
        if (msg.type === 'crate_collected') {
            const target = room.players.find((p) => p.role === msg.player);
            if (target) {
                if (msg.kind === 'heal') target.hp = Math.min(100, target.hp + 25);
                else target.fuel = 100;
            }
            broadcastRoom(room, {
                type: 'crate_collected',
                crateId: msg.crateId,
                player: msg.player,
                kind: msg.kind
            }, ws);
            return;
        }

        // 10. Maç Sonu
        if (msg.type === 'match_end') {
            clearInterval(room.timerInterval);
            room.finished = true;
            rooms.delete(room.code);
        }
    });

    ws.on('close', () => cleanupClient(ws));
    ws.on('error', () => cleanupClient(ws));
});

server.listen(PORT, () => {
    console.log(`STICK BLAST sunucusu http://localhost:${PORT} adresinde aktif.`);
});