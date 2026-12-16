// npm install ws
const WebSocket = require('ws');
const wss = new WebSocket.Server({ port: 3000 });

const rooms = new Map();
let waitingPlayer = null; // Hızlı eşleşme kuyruğundaki oyuncu
const THEMES = ['cyber', 'desert', 'glacier'];

function randomWind() {
    return Math.floor(Math.random() * 11) - 5;
}

function broadcast(room, payload, excludeWs = null) {
    if (!room) return;
    const raw = JSON.stringify(payload);
    room.players.forEach((p) => {
        if (p.ws !== excludeWs && p.ws.readyState === WebSocket.OPEN) {
            p.ws.send(raw);
        }
    });
}

function startMatch(room) {
    room.started = true;
    room.turn = 'p1';
    const theme = THEMES[Math.floor(Math.random() * THEMES.length)];
    const seed1 = Math.random() * Math.PI * 2;
    const seed2 = Math.random() * Math.PI * 2;
    const wind = randomWind();

    broadcast(room, {
        type: 'match_start',
        theme,
        seed1,
        seed2,
        wind,
        turn: 'p1',
        players: room.players.map(p => ({ role: p.role, name: p.name }))
    });

    startTurnTimer(room);
}

function startTurnTimer(room) {
    clearInterval(room.timerInterval);
    room.timeLeft = 20;
    broadcast(room, { type: 'timer', timeLeft: room.timeLeft });

    room.timerInterval = setInterval(() => {
        if (!room.started) {
            clearInterval(room.timerInterval);
            return;
        }
        room.timeLeft -= 1;
        broadcast(room, { type: 'timer', timeLeft: room.timeLeft });

        if (room.timeLeft <= 0) {
            clearInterval(room.timerInterval);
            const nextPlayer = room.turn === 'p1' ? 'p2' : 'p1';
            advanceTurn(room, nextPlayer, true);
        }
    }, 1000);
}

function advanceTurn(room, nextPlayer, timedOut = false) {
    room.turn = nextPlayer;
    const wind = randomWind();
    const crate = Math.random() < 0.45 ? {
        id: Date.now(),
        x: Math.floor(260 + Math.random() * 680),
        kind: Math.random() < 0.5 ? 'heal' : 'energy'
    } : null;

    broadcast(room, {
        type: 'next_turn',
        turn: nextPlayer,
        wind,
        crate,
        timedOut
    });

    startTurnTimer(room);
}

function joinOrCreateRoom(ws, roomCode, name) {
    const code = roomCode.toUpperCase();
    if (!rooms.has(code)) {
        rooms.set(code, {
            code,
            players: [],
            started: false,
            turn: 'p1',
            timeLeft: 20,
            timerInterval: null
        });
    }

    const room = rooms.get(code);
    if (room.players.length >= 2) {
        ws.send(JSON.stringify({ type: 'error', message: 'Bu davet odası dolu!' }));
        return null;
    }

    const role = room.players.length === 0 ? 'p1' : 'p2';
    room.players.push({ ws, role, name: name || role.toUpperCase() });
    ws.roomCode = code;
    ws.role = role;

    ws.send(JSON.stringify({ type: 'waiting_room', room: code, role }));

    // 2. oyuncu odaya girdiği an maç otomatik başlar
    if (room.players.length === 2) {
        startMatch(room);
    }
    return room;
}

wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
        let msg;
        try { msg = JSON.parse(raw.toString()); } catch { return; }

        // 1. Davet Linki ile Odaya Katılma
        if (msg.type === 'join_room') {
            joinOrCreateRoom(ws, msg.room, msg.name);
        }

        // 2. Sitedeki Oyuncularla Otomatik Hızlı Eşleşme
        if (msg.type === 'quick_match') {
            if (waitingPlayer && waitingPlayer.ws.readyState === WebSocket.OPEN && waitingPlayer.ws !== ws) {
                const opponent = waitingPlayer;
                waitingPlayer = null;
                const autoRoomCode = 'QM-' + Math.random().toString(36).substring(2, 6).toUpperCase();
                joinOrCreateRoom(opponent.ws, autoRoomCode, opponent.name);
                joinOrCreateRoom(ws, autoRoomCode, msg.name);
            } else {
                waitingPlayer = { ws, name: msg.name || 'Oyuncu' };
                ws.send(JSON.stringify({ type: 'searching' }));
            }
        }

        if (msg.type === 'cancel_search') {
            if (waitingPlayer && waitingPlayer.ws === ws) waitingPlayer = null;
        }

        const room = rooms.get(ws.roomCode);
        if (!room) return;

        if (msg.type === 'sync_move') {
            broadcast(room, msg, ws);
        }

        if (msg.type === 'fire') {
            clearInterval(room.timerInterval);
            broadcast(room, msg, ws);
        }

        if (msg.type === 'turn_resolved') {
            if (msg.shooter === room.turn) {
                const nextPlayer = room.turn === 'p1' ? 'p2' : 'p1';
                advanceTurn(room, nextPlayer, false);
            }
        }

        if (msg.type === 'crate_collected') {
            broadcast(room, msg, ws);
        }

        if (msg.type === 'match_end') {
            room.started = false;
            clearInterval(room.timerInterval);
        }
    });

    ws.on('close', () => {
        if (waitingPlayer && waitingPlayer.ws === ws) {
            waitingPlayer = null;
        }
        if (ws.roomCode && rooms.has(ws.roomCode)) {
            const room = rooms.get(ws.roomCode);
            clearInterval(room.timerInterval);
            broadcast(room, { type: 'opponent_left' }, ws);
            rooms.delete(ws.roomCode);
        }
    });
});

console.log('STICK BLAST Sunucusu 3000 portunda hazır.');