// npm install ws
const WebSocket = require('ws');
const wss = new WebSocket.Server({ port: 3000 });

const rooms = new Map();
const THEMES = ['cyber', 'desert', 'glacier'];

function randomWind() {
    return Math.floor(Math.random() * 11) - 5; // -5 ile +5 arası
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
    // %45 ihtimalle haritada yeni bir ikmal sandığı düşür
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

wss.on('connection', (ws) => {
    let currentRoomCode = null;
    let myRole = null;

    ws.on('message', (raw) => {
        let msg;
        try {
            msg = JSON.parse(raw.toString());
        } catch {
            return;
        }

        if (msg.type === 'join') {
            const code = (msg.room || 'ODA-01').toUpperCase();
            currentRoomCode = code;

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
                ws.send(JSON.stringify({ type: 'error', message: 'Bu oda dolu!' }));
                return;
            }

            myRole = room.players.length === 0 ? 'p1' : 'p2';
            const playerObj = {
                ws,
                role: myRole,
                ready: false,
                profile: msg.profile || { name: myRole.toUpperCase(), hat: 'visor', weapon: 'launcher', cape: true }
            };
            room.players.push(playerObj);

            ws.send(JSON.stringify({
                type: 'joined',
                role: myRole,
                room: code,
                players: room.players.map(p => ({ role: p.role, ready: p.ready, profile: p.profile }))
            }));

            broadcast(room, {
                type: 'lobby_update',
                players: room.players.map(p => ({ role: p.role, ready: p.ready, profile: p.profile }))
            });
        }

        const room = rooms.get(currentRoomCode);
        if (!room) return;

        if (msg.type === 'ready') {
            const me = room.players.find(p => p.ws === ws);
            if (!me) return;
            me.ready = !me.ready;
            if (msg.profile) me.profile = msg.profile;

            broadcast(room, {
                type: 'lobby_update',
                players: room.players.map(p => ({ role: p.role, ready: p.ready, profile: p.profile }))
            });

            if (room.players.length === 2 && room.players.every(p => p.ready)) {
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
                    players: room.players.map(p => ({ role: p.role, profile: p.profile }))
                });
                startTurnTimer(room);
            }
        }

        if (msg.type === 'sync_move') {
            broadcast(room, msg, ws);
        }

        if (msg.type === 'fire') {
            clearInterval(room.timerInterval);
            broadcast(room, msg, ws);
        }

        if (msg.type === 'turn_resolved') {
            // Sadece sırası biten atıcının istemcisi tur sonunu bildirir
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
            room.players.forEach(p => p.ready = false);
        }
    });

    ws.on('close', () => {
        if (!currentRoomCode || !rooms.has(currentRoomCode)) return;
        const room = rooms.get(currentRoomCode);
        room.players = room.players.filter(p => p.ws !== ws);
        clearInterval(room.timerInterval);
        room.started = false;

        if (room.players.length === 0) {
            rooms.delete(currentRoomCode);
        } else {
            room.players[0].role = 'p1';
            room.players[0].ready = false;
            room.players[0].ws.send(JSON.stringify({
                type: 'opponent_left',
                role: 'p1',
                players: room.players.map(p => ({ role: p.role, ready: p.ready, profile: p.profile }))
            }));
        }
    });
});

console.log('STICK BLAST Sunucusu 3000 portunda aktif.');