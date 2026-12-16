const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');

const PORT = process.env.PORT || 3000;
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const THEMES = ['cyber', 'desert', 'glacier'];
const LOBBY_TIMEOUT_SEC = 45;

const fallbackLeaderboard = new Map();

function hasSupabaseConfig() {
    return Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);
}

async function sbRequest(endpoint, options = {}) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${endpoint}`, {
        ...options,
        headers: {
            apikey: SUPABASE_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
            'Content-Type': 'application/json',
            ...(options.headers || {})
        }
    });
    if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`Supabase error ${res.status}: ${txt}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
}

function generateRecoveryCode() {
    const digits = Math.floor(1000 + Math.random() * 9000);
    const chars = crypto.randomBytes(2).toString('hex').toUpperCase();
    return `SB-${digits}-${chars}`;
}

async function getAllLeaderboardRows(mode = 'vs') {
    const isCampaign = mode === 'campaign';
    if (hasSupabaseConfig()) {
        const orderQuery = isCampaign
            ? 'max_stage.desc,wins.desc,updated_at.asc'
            : 'wins.desc,best_streak.desc,updated_at.asc';
        const data = await sbRequest(`leaderboard?select=player_id,nickname,wins,best_streak,max_stage,recovery_code,updated_at&order=${orderQuery}&limit=50`);
        const rows = Array.isArray(data) ? data : [];
        return isCampaign ? rows.filter((r) => Number(r.max_stage || 0) > 0) : rows.filter((r) => Number(r.wins || 0) > 0);
    }

    const arr = Array.from(fallbackLeaderboard.values());
    if (isCampaign) {
        return arr
            .filter((r) => Number(r.max_stage || 0) > 0)
            .sort((a, b) => {
                if ((b.max_stage || 0) !== (a.max_stage || 0)) return (b.max_stage || 0) - (a.max_stage || 0);
                if (b.wins !== a.wins) return b.wins - a.wins;
                return new Date(a.updated_at) - new Date(b.updated_at);
            });
    }
    return arr
        .filter((r) => Number(r.wins || 0) > 0)
        .sort((a, b) => {
            if (b.wins !== a.wins) return b.wins - a.wins;
            if (b.best_streak !== a.best_streak) return b.best_streak - a.best_streak;
            return new Date(a.updated_at) - new Date(b.updated_at);
        });
}

async function recordWinToLeaderboard({ playerId, nickname, recoveryCode, reportedStreak }) {
    const cleanId = String(playerId || '').trim();
    if (!cleanId) return null;
    const cleanNick = String(nickname || 'Oyuncu').trim().slice(0, 14) || 'Oyuncu';
    const cleanCode = String(recoveryCode || '').trim().toUpperCase() || generateRecoveryCode();
    const safeReportedStreak = Math.max(1, Math.min(999, Number(reportedStreak) || 1));
    const nowIso = new Date().toISOString();

    let savedRecord = null;

    if (hasSupabaseConfig()) {
        const existingRows = await sbRequest(`leaderboard?player_id=eq.${encodeURIComponent(cleanId)}&select=*`);
        const existing = Array.isArray(existingRows) && existingRows[0] ? existingRows[0] : null;

        if (existing) {
            const nextWins = Number(existing.wins || 0) + 1;
            const nextBestStreak = Math.max(Number(existing.best_streak || 0), safeReportedStreak);
            await sbRequest(`leaderboard?player_id=eq.${encodeURIComponent(cleanId)}`, {
                method: 'PATCH',
                headers: { Prefer: 'return=minimal' },
                body: JSON.stringify({
                    nickname: cleanNick,
                    wins: nextWins,
                    best_streak: nextBestStreak,
                    updated_at: nowIso
                })
            });
            savedRecord = { ...existing, nickname: cleanNick, wins: nextWins, best_streak: nextBestStreak };
        } else {
            const payload = {
                player_id: cleanId,
                nickname: cleanNick,
                wins: 1,
                best_streak: safeReportedStreak,
                max_stage: 0,
                recovery_code: cleanCode,
                updated_at: nowIso
            };
            await sbRequest('leaderboard', {
                method: 'POST',
                headers: { Prefer: 'return=minimal' },
                body: JSON.stringify(payload)
            });
            savedRecord = payload;
        }
    } else {
        const prev = fallbackLeaderboard.get(cleanId);
        savedRecord = {
            player_id: cleanId,
            nickname: cleanNick,
            wins: (prev ? prev.wins : 0) + 1,
            best_streak: Math.max(prev ? prev.best_streak : 0, safeReportedStreak),
            max_stage: prev ? (prev.max_stage || 0) : 0,
            recovery_code: prev ? prev.recovery_code : cleanCode,
            updated_at: nowIso
        };
        fallbackLeaderboard.set(cleanId, savedRecord);
    }

    const allRows = await getAllLeaderboardRows('vs');
    const idx = allRows.findIndex((r) => r.player_id === cleanId);
    return {
        ...savedRecord,
        rank: idx >= 0 ? idx + 1 : 1
    };
}

async function recordCampaignStage({ playerId, nickname, recoveryCode, clearedStage }) {
    const cleanId = String(playerId || '').trim();
    const safeStage = Math.max(1, Math.min(50, Math.floor(Number(clearedStage) || 0)));
    if (!cleanId || !safeStage) return null;

    const cleanNick = String(nickname || 'Oyuncu').trim().slice(0, 14) || 'Oyuncu';
    const cleanCode = String(recoveryCode || '').trim().toUpperCase() || generateRecoveryCode();
    const nowIso = new Date().toISOString();

    if (hasSupabaseConfig()) {
        const existingRows = await sbRequest(`leaderboard?player_id=eq.${encodeURIComponent(cleanId)}&select=*`);
        const existing = Array.isArray(existingRows) && existingRows[0] ? existingRows[0] : null;

        if (existing) {
            const nextStage = Math.max(Number(existing.max_stage || 0), safeStage);
            await sbRequest(`leaderboard?player_id=eq.${encodeURIComponent(cleanId)}`, {
                method: 'PATCH',
                headers: { Prefer: 'return=minimal' },
                body: JSON.stringify({
                    nickname: cleanNick,
                    max_stage: nextStage,
                    updated_at: nowIso
                })
            });
            return { ...existing, nickname: cleanNick, max_stage: nextStage };
        } else {
            const payload = {
                player_id: cleanId,
                nickname: cleanNick,
                wins: 0,
                best_streak: 0,
                max_stage: safeStage,
                recovery_code: cleanCode,
                updated_at: nowIso
            };
            await sbRequest('leaderboard', {
                method: 'POST',
                headers: { Prefer: 'return=minimal' },
                body: JSON.stringify(payload)
            });
            return payload;
        }
    } else {
        const prev = fallbackLeaderboard.get(cleanId);
        const record = {
            player_id: cleanId,
            nickname: cleanNick,
            wins: prev ? prev.wins : 0,
            best_streak: prev ? prev.best_streak : 0,
            max_stage: Math.max(prev ? (prev.max_stage || 0) : 0, safeStage),
            recovery_code: prev ? prev.recovery_code : cleanCode,
            updated_at: nowIso
        };
        fallbackLeaderboard.set(cleanId, record);
        return record;
    }
}

async function findAccountByRecoveryCode(code) {
    const cleanCode = String(code || '').trim().toUpperCase();
    if (!cleanCode) return null;

    if (hasSupabaseConfig()) {
        const rows = await sbRequest(`leaderboard?recovery_code=eq.${encodeURIComponent(cleanCode)}&select=player_id,nickname,wins,best_streak,max_stage,recovery_code&limit=1`);
        return Array.isArray(rows) && rows[0] ? rows[0] : null;
    }
    return Array.from(fallbackLeaderboard.values()).find((r) => r.recovery_code === cleanCode) || null;
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        let body = '';
        req.on('data', (chunk) => {
            body += chunk.toString();
            if (body.length > 16384) reject(new Error('Body too large'));
        });
        req.on('end', () => {
            try {
                resolve(body ? JSON.parse(body) : {});
            } catch (err) {
                reject(err);
            }
        });
        req.on('error', reject);
    });
}

const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const cleanUrl = parsedUrl.pathname;

    if (cleanUrl === '/api/leaderboard' && req.method === 'GET') {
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

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ top: rows.slice(0, 15), me }));
        } catch (err) {
            console.error('Leaderboard GET error:', err.message);
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ top: [], me: null }));
        }
        return;
    }

    if (cleanUrl === '/api/stage-progress' && req.method === 'POST') {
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

    if (cleanUrl === '/api/recover' && req.method === 'POST') {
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

function createPlayerState(ws, role, profile = {}) {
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

function safeSend(ws, data) {
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(data));
    }
}

function broadcastMatch(match, data) {
    safeSend(match.players.p1.ws, data);
    safeSend(match.players.p2.ws, data);
}

function sendLobbySnapshot(match) {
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

function startLobbyTimer(match) {
    clearInterval(match.timer);
    match.lobbyTimeLeft = LOBBY_TIMEOUT_SEC;
    sendLobbySnapshot(match);

    match.timer = setInterval(() => {
        const activeMatch = rooms.get(match.id);
        if (!activeMatch || activeMatch.phase !== 'lobby') {
            clearInterval(match.timer);
            return;
        }
        activeMatch.lobbyTimeLeft -= 1;
        broadcastMatch(activeMatch, { type: 'lobby_timer', timeLeft: activeMatch.lobbyTimeLeft });

        if (activeMatch.lobbyTimeLeft <= 0) {
            clearInterval(activeMatch.timer);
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

function beginActiveMatch(match) {
    clearInterval(match.timer);
    match.phase = 'playing';
    match.turn = 'p1';
    match.timeLeft = 20;
    match.players.p1.winRecorded = false;
    match.players.p2.winRecorded = false;

    const playersInfo = [
        { role: 'p1', name: match.players.p1.name },
        { role: 'p2', name: match.players.p2.name }
    ];

    safeSend(match.players.p1.ws, {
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

    safeSend(match.players.p2.ws, {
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

    startTurnTimer(match);
}

function resetMatchForRematch(match) {
    clearInterval(match.timer);
    match.theme = THEMES[Math.floor(Math.random() * THEMES.length)];
    match.seed1 = Number((Math.random() * Math.PI * 2).toFixed(4));
    match.seed2 = Number((Math.random() * Math.PI * 2).toFixed(4));
    match.wind = Math.floor(Math.random() * 11) - 5;
    match.turn = 'p1';
    match.timeLeft = 20;
    match.phase = 'playing';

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
        p.winRecorded = false;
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

function createLobbyMatch(roomId, p1Profile, p2Profile) {
    const p1 = createPlayerState(p1Profile.ws, 'p1', p1Profile);
    const p2 = createPlayerState(p2Profile.ws, 'p2', p2Profile);

    const match = {
        id: roomId,
        phase: 'lobby',
        lobbyTimeLeft: LOBBY_TIMEOUT_SEC,
        theme: THEMES[Math.floor(Math.random() * THEMES.length)],
        seed1: Number((Math.random() * Math.PI * 2).toFixed(4)),
        seed2: Number((Math.random() * Math.PI * 2).toFixed(4)),
        wind: Math.floor(Math.random() * 11) - 5,
        turn: 'p1',
        timeLeft: 20,
        timer: null,
        players: { p1, p2 }
    };

    p1.ws.matchId = roomId;
    p1.ws.role = 'p1';
    p2.ws.matchId = roomId;
    p2.ws.role = 'p2';

    rooms.set(roomId, match);
    startLobbyTimer(match);
}

function startTurnTimer(match) {
    clearInterval(match.timer);
    match.timeLeft = 20;
    broadcastMatch(match, { type: 'timer', timeLeft: match.timeLeft });

    match.timer = setInterval(() => {
        const activeMatch = rooms.get(match.id);
        if (!activeMatch || activeMatch.phase !== 'playing') {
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

    if (nextPlayer.invisibleTurns > 0) nextPlayer.invisibleTurns -= 1;
    if (nextPlayer.iceCooldown > 0) nextPlayer.iceCooldown -= 1;
    if (nextPlayer.planeCooldown > 0) nextPlayer.planeCooldown -= 1;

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

            if (room.phase === 'lobby') {
                clearInterval(room.timer);
                safeSend(otherPlayer.ws, { type: 'opponent_left' });
                rooms.delete(roomId);
                continue;
            }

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
    ws.on('message', async (raw) => {
        let msg;
        try {
            msg = JSON.parse(raw.toString());
        } catch {
            return;
        }

        if (msg.type === 'reconnect_match') {
            const match = rooms.get(String(msg.roomId || ''));
            if (!match || match.waitingOnly || match.phase !== 'playing') return;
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
            const profile = {
                ws,
                name: (msg.name || '').trim() || 'Oyuncu',
                playerId: String(msg.playerId || '').trim(),
                recoveryCode: String(msg.recoveryCode || '').trim().toUpperCase()
            };
            if (quickMatchQueue && quickMatchQueue.ws !== ws && quickMatchQueue.ws.readyState === WebSocket.OPEN) {
                const waiting = quickMatchQueue;
                quickMatchQueue = null;
                const roomId = `qm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
                createLobbyMatch(roomId, waiting, profile);
            } else {
                quickMatchQueue = profile;
                safeSend(ws, { type: 'searching' });
            }
            return;
        }

        if (msg.type === 'cancel_search') {
            if (quickMatchQueue && quickMatchQueue.ws === ws) {
                quickMatchQueue = null;
            }
            if (ws.matchId) {
                const room = rooms.get(ws.matchId);
                if (room) {
                    if (room.waitingOnly) {
                        rooms.delete(ws.matchId);
                    } else if (room.players) {
                        const other = ws.role === 'p1' ? room.players.p2 : room.players.p1;
                        clearInterval(room.timer);
                        safeSend(other.ws, { type: 'opponent_left' });
                        rooms.delete(ws.matchId);
                    }
                }
            }
            return;
        }

        if (msg.type === 'join_room') {
            const code = String(msg.room || '').trim().toUpperCase();
            const profile = {
                ws,
                name: (msg.name || '').trim() || 'Oyuncu',
                playerId: String(msg.playerId || '').trim(),
                recoveryCode: String(msg.recoveryCode || '').trim().toUpperCase()
            };
            if (!code) {
                safeSend(ws, { type: 'error', message: 'Geçersiz oda kodu.' });
                return;
            }

            const existing = rooms.get(code);
            if (!existing) {
                rooms.set(code, {
                    id: code,
                    waitingOnly: true,
                    host: profile
                });
                ws.matchId = code;
                ws.role = 'p1';
                safeSend(ws, { type: 'waiting_room', room: code, role: 'p1' });
            } else if (existing.waitingOnly && existing.host.ws !== ws && existing.host.ws.readyState === WebSocket.OPEN) {
                rooms.delete(code);
                createLobbyMatch(code, existing.host, profile);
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

        if (msg.type === 'update_profile') {
            if (msg.name) sender.name = String(msg.name).trim().slice(0, 14) || sender.name;
            if (msg.playerId) sender.playerId = String(msg.playerId).trim();
            if (msg.recoveryCode) sender.recoveryCode = String(msg.recoveryCode).trim().toUpperCase();
            if (match.phase === 'lobby') sendLobbySnapshot(match);
            return;
        }

        if (msg.type === 'player_ready') {
            if (match.phase !== 'lobby') return;
            sender.ready = typeof msg.ready === 'boolean' ? msg.ready : true;
            sendLobbySnapshot(match);
            if (match.players.p1.ready && match.players.p2.ready) {
                beginActiveMatch(match);
            }
            return;
        }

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
            safeSend(opponent.ws, { type: 'activate_power', player: senderRole });
        } else if (msg.type === 'activate_stealth') {
            if (sender.stealthUsedTotal) return;
            sender.stealthUsedTotal = true;
            sender.invisibleTurns = 2;
            safeSend(opponent.ws, { type: 'activate_stealth', player: senderRole, invisibleTurns: 2 });
        } else if (msg.type === 'use_heal') {
            if (sender.healUsedTotal || sender.fuel < 50 || sender.hp >= 100) return;
            const gained = Math.min(25, 100 - sender.hp);
            sender.hp += gained;
            sender.fuel = Math.max(0, sender.fuel - 50);
            sender.healUsedTotal = true;
            sender.healedThisTurn = true;
            safeSend(opponent.ws, { type: 'use_heal', player: senderRole, hp: sender.hp, fuel: sender.fuel });
        } else if (msg.type === 'fire') {
            clearInterval(match.timer);
            const hasBoost = !!(msg.powerBoost || sender.powerArmed);
            if (msg.ammo === 'ice' && sender.iceCooldown === 0) sender.iceCooldown = 3;
            if (msg.isPlane && sender.planeCooldown === 0) sender.planeCooldown = 3;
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
            if (match.turn === senderRole) advanceTurn(match);
        } else if (msg.type === 'crate_collected') {
            if (msg.kind === 'heal') sender.hp = Math.min(100, sender.hp + 25);
            else sender.fuel = 100;
            safeSend(opponent.ws, {
                type: 'crate_collected',
                crateId: msg.crateId,
                player: senderRole,
                kind: msg.kind
            });
        } else if (msg.type === 'rematch_request') {
            sender.rematchReady = true;
            if (opponent.rematchReady) resetMatchForRematch(match);
            else safeSend(opponent.ws, { type: 'rematch_request', from: senderRole });
        } else if (msg.type === 'match_end') {
            if (match.phase !== 'playing') return;
            clearInterval(match.timer);
            match.phase = 'finished';

            const winnerRole = msg.winnerRole === 'p2' ? 'p2' : 'p1';
            const winner = match.players[winnerRole];
            if (winner && !winner.winRecorded && winner.playerId) {
                winner.winRecorded = true;
                recordWinToLeaderboard({
                    playerId: winner.playerId,
                    nickname: winner.name,
                    recoveryCode: winner.recoveryCode,
                    reportedStreak: msg.streak || 1
                }).then((standing) => {
                    if (standing) {
                        broadcastMatch(match, {
                            type: 'leaderboard_updated',
                            winnerRole,
                            standing: {
                                rank: standing.rank,
                                wins: standing.wins,
                                best_streak: standing.best_streak
                            }
                        });
                    }
                }).catch((err) => console.error('Leaderboard save error:', err.message));
            }
        }
    });

    ws.on('close', () => cleanupSocket(ws));
    ws.on('error', () => cleanupSocket(ws));
});

server.listen(PORT, () => {
    console.log(`STICK BLAST server running on http://localhost:${PORT}`);
});