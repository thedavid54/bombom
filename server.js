const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');

const PORT = process.env.PORT || 3000;
const THEMES = ['cyber', 'desert', 'glacier'];

const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    let filePath = path.join(__dirname, 'index.html');

    if (cleanUrl !== '/' && cleanUrl !== '/index.html') {
        const candidate = path.join(__dirname, cleanUrl);
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            filePath = candidate;
        }
    }

    const ext = path.extname(filePath).toLowerCase();
    const mimeTypes = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.webmanifest': 'application/manifest+json; charset=utf-8',
        '.png': 'image/png',
        '.svg': 'image/svg+xml'
    };

    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
});

const wss = new WebSocket.Server({ server });

let quickMatchQueue = null;
const rooms = new Map();

function createPlayerState(ws, role, name) {
    return {
        ws,
        role,
        token: crypto.randomBytes(12).toString('hex'),
        disconnectTimer: null,
        name: name || (role === 'p1' ? 'Oyuncu 1' : 'Oyuncu 2'),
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
        rematchReady: false
    };
}

function resetMatchForRematch(match) {
    clearInterval(match.timer);
    match.theme = THEMES[Math.floor(Math.random() * THEMES.length)];
    match.seed1 = Number((Math.random() * Math.PI * 2).toFixed(4));
    match.seed2 = Number((Math.random() * Math.PI * 2).toFixed(4));
    match.wind = Math.floor(Math.random() * 11) - 5;
    match.turn = 'p1';
    match.timeLeft = 20;

    ['p1', 'p2'].forEach((role) => {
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
    });

    broadcastMatch(match, {
        type: 'rematch_start',
        theme: match.theme,
        seed1: match.seed1,
        seed2: match.seed2,
        wind: match.wind
    });

    startTurnTimer(match);
}

function createMatch(roomId, p1Socket, p1Name, p2Socket, p2Name) {
    const p1 = createPlayerState(p1Socket, 'p1', p1Name);
    const p2 = createPlayerState(p2Socket, 'p2', p2Name);

    const match = {
        id: roomId,
        theme: THEMES[Math.floor(Math.random() * THEMES.length)],
        seed1: Number((Math.random() * Math.PI * 2).toFixed(4)),
        seed2: Number((Math.random() * Math.PI * 2).toFixed(4)),
        wind: Math.floor(Math.random() * 11) - 5,
        turn: 'p1',
        timeLeft: 20,
        timer: null,
        players: { p1, p2 }
    };

    p1Socket.matchId = roomId;
    p1Socket.role = 'p1';
    p2Socket.matchId = roomId;
    p2Socket.role = 'p2';

    rooms.set(roomId, match);

    const playersInfo = [
        { role: 'p1', name: p1.name },
        { role: 'p2', name: p2.name }
    ];

    safeSend(p1.ws, {
        type: 'match_start',
        roomId,
        yourRole: 'p1',
        reconnectToken: p1.token,
        theme: match.theme,
        seed1: match.seed1,
        seed2: match.seed2,
        wind: match.wind,
        players: playersInfo
    });

    safeSend(p2.ws, {
        type: 'match_start',
        roomId,
        yourRole: 'p2',
        reconnectToken: p2.token,
        theme: match.theme,
        seed1: match.seed1,
        seed2: match.seed2,
        wind: match.wind,
        players: playersInfo
    });

    startTurnTimer(match);
}

function safeSend(ws, data) {
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(data));
    }
}

function broadcastMatch(match, data) {
    safeSend(match.players.p1.ws, data);
    safeSend(match.players.p2.ws, data);
}

function startTurnTimer(match) {
    clearInterval(match.timer);
    match.timeLeft = 20;
    broadcastMatch(match, { type: 'timer', timeLeft: match.timeLeft });

    match.timer = setInterval(() => {
        const activeMatch = rooms.get(match.id);
        if (!activeMatch) {
            clearInterval(match.timer);
            return;
        }
        activeMatch.timeLeft -= 1;
        broadcastMatch(activeMatch, { type: 'timer', timeLeft: activeMatch.timeLeft });

        if (activeMatch.timeLeft <= 0) {
            clearInterval(activeMatch.timer);
            advanceTurn(activeMatch);
        }
    }, 1000);
}

function advanceTurn(match) {
    clearInterval(match.timer);
    const nextRole = match.turn === 'p1' ? 'p2' : 'p1';
    const nextPlayer = match.players[nextRole];

    if (nextPlayer.invisibleTurns > 0) {
        nextPlayer.invisibleTurns -= 1;
    }
    if (nextPlayer.iceCooldown > 0) {
        nextPlayer.iceCooldown -= 1;
    }
    if (nextPlayer.planeCooldown > 0) {
        nextPlayer.planeCooldown -= 1;
    }

    nextPlayer.healedThisTurn = false;
    nextPlayer.fuel = 100;
    match.turn = nextRole;
    match.wind = Math.floor(Math.random() * 11) - 5;

    const crate = Math.random() < 0.45
        ? {
            id: Date.now() + Math.floor(Math.random() * 1000),
            x: Math.floor(260 + Math.random() * 680),
            kind: Math.random() < 0.5 ? 'heal' : 'energy'
        }
        : null;

    broadcastMatch(match, {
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

    startTurnTimer(match);
}

function cleanupSocket(ws) {
    if (quickMatchQueue && quickMatchQueue.ws === ws) {
        quickMatchQueue = null;
    }

    for (const [roomId, room] of rooms.entries()) {
        if (room.waitingOnly) {
            if (room.host.ws === ws) {
                rooms.delete(roomId);
            }
            continue;
        }

        const isP1 = room.players.p1.ws === ws;
        const isP2 = room.players.p2.ws === ws;
        if (isP1 || isP2) {
            const droppedPlayer = isP1 ? room.players.p1 : room.players.p2;
            const otherPlayer = isP1 ? room.players.p2 : room.players.p1;
            safeSend(otherPlayer.ws, { type: 'opponent_reconnecting' });

            clearTimeout(droppedPlayer.disconnectTimer);
            droppedPlayer.disconnectTimer = setTimeout(() => {
                const stillRoom = rooms.get(roomId);
                if (!stillRoom) return;
                if (droppedPlayer.ws === ws || droppedPlayer.ws.readyState !== WebSocket.OPEN) {
                    clearInterval(stillRoom.timer);
                    safeSend(otherPlayer.ws, { type: 'opponent_left' });
                    rooms.delete(roomId);
                }
            }, 8000);
        }
    }
}

wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
        let msg;
        try {
            msg = JSON.parse(raw.toString());
        } catch {
            return;
        }

        if (msg.type === 'reconnect_match') {
            const match = rooms.get(String(msg.roomId || ''));
            if (!match || match.waitingOnly) return;
            const role = ['p1', 'p2'].find((r) => match.players[r].token === msg.token);
            if (!role) return;

            const player = match.players[role];
            const opponent = match.players[role === 'p1' ? 'p2' : 'p1'];
            clearTimeout(player.disconnectTimer);
            player.ws = ws;
            ws.matchId = match.id;
            ws.role = role;

            safeSend(ws, {
                type: 'reconnected',
                turn: match.turn,
                wind: match.wind,
                timeLeft: match.timeLeft
            });
            safeSend(opponent.ws, { type: 'opponent_reconnected' });
            return;
        }

        if (msg.type === 'quick_match') {
            const name = (msg.name || '').trim() || 'Oyuncu';
            if (quickMatchQueue && quickMatchQueue.ws !== ws && quickMatchQueue.ws.readyState === WebSocket.OPEN) {
                const waiting = quickMatchQueue;
                quickMatchQueue = null;
                const roomId = `qm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
                createMatch(roomId, waiting.ws, waiting.name, ws, name);
            } else {
                quickMatchQueue = { ws, name };
                safeSend(ws, { type: 'searching' });
            }
            return;
        }

        if (msg.type === 'cancel_search') {
            if (quickMatchQueue && quickMatchQueue.ws === ws) {
                quickMatchQueue = null;
            }
            return;
        }

        if (msg.type === 'join_room') {
            const code = String(msg.room || '').trim().toUpperCase();
            const name = (msg.name || '').trim() || 'Oyuncu';
            if (!code) {
                safeSend(ws, { type: 'error', message: 'Geçersiz oda kodu.' });
                return;
            }

            const existing = rooms.get(code);
            if (!existing) {
                rooms.set(code, {
                    id: code,
                    waitingOnly: true,
                    host: { ws, name }
                });
                ws.matchId = code;
                ws.role = 'p1';
                safeSend(ws, { type: 'waiting_room', room: code, role: 'p1' });
            } else if (existing.waitingOnly && existing.host.ws !== ws && existing.host.ws.readyState === WebSocket.OPEN) {
                rooms.delete(code);
                createMatch(code, existing.host.ws, existing.host.name, ws, name);
            } else {
                safeSend(ws, { type: 'error', message: 'Bu davet odası şu an dolu veya kullanılamıyor.' });
            }
            return;
        }

        const match = rooms.get(ws.matchId);
        if (!match || match.waitingOnly) return;

        const senderRole = ws.role;
        const sender = match.players[senderRole];
        const opponent = match.players[senderRole === 'p1' ? 'p2' : 'p1'];
        if (!sender || !opponent) return;

        if (msg.type === 'sync_move') {
            safeSend(opponent.ws, {
                type: 'sync_move',
                player: senderRole,
                x: msg.x,
                angle: msg.angle,
                facing: msg.facing,
                fuel: msg.fuel
            });
        } else if (msg.type === 'activate_power') {
            sender.rage = 0;
            sender.powerArmed = true;
            safeSend(opponent.ws, {
                type: 'activate_power',
                player: senderRole
            });
        } else if (msg.type === 'activate_stealth') {
            if (sender.stealthUsedTotal) return;
            sender.stealthUsedTotal = true;
            sender.invisibleTurns = 2;
            safeSend(opponent.ws, {
                type: 'activate_stealth',
                player: senderRole,
                invisibleTurns: 2
            });
        } else if (msg.type === 'use_heal') {
            if (sender.healUsedTotal || sender.fuel < 50 || sender.hp >= 100) return;
            const gained = Math.min(25, 100 - sender.hp);
            sender.hp += gained;
            sender.fuel = Math.max(0, sender.fuel - 50);
            sender.healUsedTotal = true;
            sender.healedThisTurn = true;
            safeSend(opponent.ws, {
                type: 'use_heal',
                player: senderRole,
                hp: sender.hp,
                fuel: sender.fuel
            });
        } else if (msg.type === 'fire') {
            clearInterval(match.timer);
            const hasBoost = !!(msg.powerBoost || sender.powerArmed);
            if (msg.ammo === 'ice' && sender.iceCooldown === 0) {
                sender.iceCooldown = 3;
            }
            if (msg.isPlane && sender.planeCooldown === 0) {
                sender.planeCooldown = 3;
            }
            sender.rage = Math.min(100, sender.rage + 14);
            opponent.rage = Math.min(100, opponent.rage + 12);
            sender.powerArmed = false;

            safeSend(opponent.ws, {
                type: 'fire',
                shooter: senderRole,
                shotPower: msg.shotPower,
                ammo: msg.ammo,
                isPlane: !!msg.isPlane,
                powerBoost: hasBoost
            });
        } else if (msg.type === 'turn_resolved') {
            if (match.turn === senderRole) {
                advanceTurn(match);
            }
        } else if (msg.type === 'crate_collected') {
            if (msg.kind === 'heal') {
                sender.hp = Math.min(100, sender.hp + 25);
            } else {
                sender.fuel = 100;
            }
            safeSend(opponent.ws, {
                type: 'crate_collected',
                crateId: msg.crateId,
                player: senderRole,
                kind: msg.kind
            });
        } else if (msg.type === 'rematch_request') {
            sender.rematchReady = true;
            if (opponent.rematchReady) {
                resetMatchForRematch(match);
            } else {
                safeSend(opponent.ws, { type: 'rematch_request', from: senderRole });
            }
        } else if (msg.type === 'match_end') {
            clearInterval(match.timer);
        }
    });

    ws.on('close', () => cleanupSocket(ws));
    ws.on('error', () => cleanupSocket(ws));
});

server.listen(PORT, () => {
    console.log(`STICK BLAST server running on http://localhost:${PORT}`);
}); 