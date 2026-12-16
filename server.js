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
const fallbackUsersByLower = new Map();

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

function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
    return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
    if (!storedHash || !storedHash.includes(':')) return false;
    const [salt, originalHex] = storedHash.split(':');
    const derivedBuf = crypto.scryptSync(String(password), salt, 64);
    const originalBuf = Buffer.from(originalHex, 'hex');
    if (derivedBuf.length !== originalBuf.length) return false;
    return crypto.timingSafeEqual(derivedBuf, originalBuf);
}

function generateInviteCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return code;
}

async function getAllLeaderboardRows(mode = 'vs') {
    const isCampaign = mode === 'campaign';
    if (hasSupabaseConfig()) {
        const orderQuery = isCampaign
            ? 'max_stage.desc,wins.desc,updated_at.asc'
            : 'wins.desc,best_streak.desc,updated_at.asc';
        const data = await sbRequest(`leaderboard?select=player_id,nickname,wins,best_streak,max_stage,updated_at&order=${orderQuery}&limit=50`);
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

async function ensureLeaderboardRow({ playerId, nickname, initialMaxStage = 0 }) {
    const cleanId = String(playerId || '').trim();
    if (!cleanId) return null;
    const cleanNick = String(nickname || 'Oyuncu').trim().slice(0, 12) || 'Oyuncu';
    const nowIso = new Date().toISOString();

    if (hasSupabaseConfig()) {
        const rows = await sbRequest(`leaderboard?player_id=eq.${encodeURIComponent(cleanId)}&select=*`);
        if (Array.isArray(rows) && rows[0]) {
            return rows[0];
        }
        const payload = {
            player_id: cleanId,
            nickname: cleanNick,
            wins: 0,
            best_streak: 0,
            max_stage: Math.max(0, Math.min(50, Number(initialMaxStage) || 0)),
            updated_at: nowIso
        };
        await sbRequest('leaderboard', {
            method: 'POST',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify(payload)
        }).catch(() => {});
        return payload;
    }

    if (!fallbackLeaderboard.has(cleanId)) {
        fallbackLeaderboard.set(cleanId, {
            player_id: cleanId,
            nickname: cleanNick,
            wins: 0,
            best_streak: 0,
            max_stage: Math.max(0, Math.min(50, Number(initialMaxStage) || 0)),
            updated_at: nowIso
        });
    }
    return fallbackLeaderboard.get(cleanId);
}

async function recordWinToLeaderboard({ playerId, nickname, reportedStreak }) {
    const cleanId = String(playerId || '').trim();
    if (!cleanId) return null;
    const cleanNick = String(nickname || 'Oyuncu').trim().slice(0, 12) || 'Oyuncu';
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
                updated_at: nowIso
            };
            await sbRequest('leaderboard', {
                method: 'POST',
                headers: { Prefer: 'return=minimal' },
                body: JSON.stringify(payload)
            });
            savedRecord = payload;
        }

        await sbRequest(`game_accounts?player_id=eq.${encodeURIComponent(cleanId)}`, {
            method: 'PATCH',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
                wins: savedRecord.wins,
                best_streak: savedRecord.best_streak,
                updated_at: nowIso
            })
        }).catch(() => {});
    } else {
        const prev = fallbackLeaderboard.get(cleanId);
        savedRecord = {
            player_id: cleanId,
            nickname: cleanNick,
            wins: (prev ? prev.wins : 0) + 1,
            best_streak: Math.max(prev ? prev.best_streak : 0, safeReportedStreak),
            max_stage: prev ? (prev.max_stage || 0) : 0,
            updated_at: nowIso
        };
        fallbackLeaderboard.set(cleanId, savedRecord);

        for (const acc of fallbackUsersByLower.values()) {
            if (acc.player_id === cleanId) {
                acc.wins = savedRecord.wins;
                acc.best_streak = savedRecord.best_streak;
            }
        }
    }

    const allRows = await getAllLeaderboardRows('vs');
    const idx = allRows.findIndex((r) => r.player_id === cleanId);
    return {
        ...savedRecord,
        rank: idx >= 0 ? idx + 1 : 1
    };
}

async function recordCampaignStage({ playerId, nickname, clearedStage }) {
    const cleanId = String(playerId || '').trim();
    const safeStage = Math.max(1, Math.min(50, Math.floor(Number(clearedStage) || 0)));
    if (!cleanId || !safeStage) return null;

    const cleanNick = String(nickname || 'Oyuncu').trim().slice(0, 12) || 'Oyuncu';
    const nowIso = new Date().toISOString();

    if (hasSupabaseConfig()) {
        const existingRows = await sbRequest(`leaderboard?player_id=eq.${encodeURIComponent(cleanId)}&select=*`);
        const existing = Array.isArray(existingRows) && existingRows[0] ? existingRows[0] : null;
        let nextStage = safeStage;

        if (existing) {
            nextStage = Math.max(Number(existing.max_stage || 0), safeStage);
            await sbRequest(`leaderboard?player_id=eq.${encodeURIComponent(cleanId)}`, {
                method: 'PATCH',
                headers: { Prefer: 'return=minimal' },
                body: JSON.stringify({
                    nickname: cleanNick,
                    max_stage: nextStage,
                    updated_at: nowIso
                })
            });
        } else {
            await sbRequest('leaderboard', {
                method: 'POST',
                headers: { Prefer: 'return=minimal' },
                body: JSON.stringify({
                    player_id: cleanId,
                    nickname: cleanNick,
                    wins: 0,
                    best_streak: 0,
                    max_stage: nextStage,
                    updated_at: nowIso
                })
            });
        }

        await sbRequest(`game_accounts?player_id=eq.${encodeURIComponent(cleanId)}`, {
            method: 'PATCH',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
                max_stage: nextStage,
                updated_at: nowIso
            })
        }).catch(() => {});

        return { player_id: cleanId, nickname: cleanNick, max_stage: nextStage };
    }

    const prev = fallbackLeaderboard.get(cleanId);
    const nextStage = Math.max(prev ? (prev.max_stage || 0) : 0, safeStage);
    const record = {
        player_id: cleanId,
        nickname: cleanNick,
        wins: prev ? prev.wins : 0,
        best_streak: prev ? prev.best_streak : 0,
        max_stage: nextStage,
        updated_at: nowIso
    };
    fallbackLeaderboard.set(cleanId, record);

    for (const acc of fallbackUsersByLower.values()) {
        if (acc.player_id === cleanId) {
            acc.max_stage = nextStage;
        }
    }
    return record;
}

async function registerMember({ username, password, guestPlayerId, clientWins = 0, clientStreak = 0, clientMaxStage = 0 }) {
    const cleanUser = String(username || '').trim().slice(0, 12);
    const cleanPass = String(password || '');
    if (cleanUser.length < 3) {
        return { error: 'Kullanıcı adı en az 3 karakter olmalıdır.' };
    }
    if (cleanPass.length < 4) {
        return { error: 'Şifre en az 4 karakter olmalıdır.' };
    }

    const lower = cleanUser.toLocaleLowerCase('tr-TR');
    const passwordHash = hashPassword(cleanPass);
    const nowIso = new Date().toISOString();

    if (hasSupabaseConfig()) {
        const existing = await sbRequest(`game_accounts?username_lower=eq.${encodeURIComponent(lower)}&select=player_id&limit=1`).catch(() => null);
        if (Array.isArray(existing) && existing.length > 0) {
            return { error: 'Bu kullanıcı adı zaten alınmış.' };
        }

        const playerId = (guestPlayerId && String(guestPlayerId).trim())
            ? String(guestPlayerId).trim()
            : 'usr_' + crypto.randomBytes(6).toString('hex');

        const lbRows = await sbRequest(`leaderboard?player_id=eq.${encodeURIComponent(playerId)}&select=*`).catch(() => []);
        const lb = Array.isArray(lbRows) && lbRows[0] ? lbRows[0] : null;
        const wins = Math.max(Number(lb?.wins || 0), Number(clientWins) || 0);
        const bestStreak = Math.max(Number(lb?.best_streak || 0), Number(clientStreak) || 0);
        const maxStage = Math.max(Number(lb?.max_stage || 0), Number(clientMaxStage) || 0);

        await sbRequest('game_accounts', {
            method: 'POST',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
                player_id: playerId,
                username: cleanUser,
                username_lower: lower,
                password_hash: passwordHash,
                wins,
                best_streak: bestStreak,
                max_stage: maxStage,
                created_at: nowIso,
                updated_at: nowIso
            })
        });

        await ensureLeaderboardRow({ playerId, nickname: cleanUser, initialMaxStage: maxStage });
        if (wins > 0 || bestStreak > 0 || maxStage > 0) {
            await sbRequest(`leaderboard?player_id=eq.${encodeURIComponent(playerId)}`, {
                method: 'PATCH',
                headers: { Prefer: 'return=minimal' },
                body: JSON.stringify({ nickname: cleanUser, wins, best_streak: bestStreak, max_stage: maxStage, updated_at: nowIso })
            }).catch(() => {});
        }

        return {
            account: {
                player_id: playerId,
                username: cleanUser,
                wins,
                best_streak: bestStreak,
                max_stage: maxStage
            }
        };
    }

    if (fallbackUsersByLower.has(lower)) {
        return { error: 'Bu kullanıcı adı zaten alınmış.' };
    }

    const playerId = (guestPlayerId && String(guestPlayerId).trim())
        ? String(guestPlayerId).trim()
        : 'usr_' + crypto.randomBytes(6).toString('hex');

    const prevLb = fallbackLeaderboard.get(playerId);
    const wins = Math.max(Number(prevLb?.wins || 0), Number(clientWins) || 0);
    const bestStreak = Math.max(Number(prevLb?.best_streak || 0), Number(clientStreak) || 0);
    const maxStage = Math.max(Number(prevLb?.max_stage || 0), Number(clientMaxStage) || 0);

    const record = {
        player_id: playerId,
        username: cleanUser,
        username_lower: lower,
        password_hash: passwordHash,
        wins,
        best_streak: bestStreak,
        max_stage: maxStage,
        updated_at: nowIso
    };
    fallbackUsersByLower.set(lower, record);
    fallbackLeaderboard.set(playerId, {
        player_id: playerId,
        nickname: cleanUser,
        wins,
        best_streak: bestStreak,
        max_stage: maxStage,
        updated_at: nowIso
    });

    return {
        account: {
            player_id: playerId,
            username: cleanUser,
            wins,
            best_streak: bestStreak,
            max_stage: maxStage
        }
    };
}

async function loginMember({ username, password }) {
    const cleanUser = String(username || '').trim();
    const cleanPass = String(password || '');
    if (!cleanUser || !cleanPass) {
        return { error: 'Kullanıcı adı ve şifre zorunludur.' };
    }
    const lower = cleanUser.toLocaleLowerCase('tr-TR');

    if (hasSupabaseConfig()) {
        const rows = await sbRequest(`game_accounts?username_lower=eq.${encodeURIComponent(lower)}&select=*&limit=1`);
        const acc = Array.isArray(rows) && rows[0] ? rows[0] : null;
        if (!acc || !verifyPassword(cleanPass, acc.password_hash)) {
            return { error: 'Kullanıcı adı veya şifre hatalı.' };
        }
        const lbRows = await sbRequest(`leaderboard?player_id=eq.${encodeURIComponent(acc.player_id)}&select=*&limit=1`).catch(() => []);
        const lb = Array.isArray(lbRows) && lbRows[0] ? lbRows[0] : null;
        return {
            account: {
                player_id: acc.player_id,
                username: acc.username,
                wins: Math.max(Number(acc.wins || 0), Number(lb?.wins || 0)),
                best_streak: Math.max(Number(acc.best_streak || 0), Number(lb?.best_streak || 0)),
                max_stage: Math.max(Number(acc.max_stage || 0), Number(lb?.max_stage || 0))
            }
        };
    }

    const acc = fallbackUsersByLower.get(lower);
    if (!acc || !verifyPassword(cleanPass, acc.password_hash)) {
        return { error: 'Kullanıcı adı veya şifre hatalı.' };
    }
    const lb = fallbackLeaderboard.get(acc.player_id);
    return {
        account: {
            player_id: acc.player_id,
            username: acc.username,
            wins: Math.max(Number(acc.wins || 0), Number(lb?.wins || 0)),
            best_streak: Math.max(Number(acc.best_streak || 0), Number(lb?.best_streak || 0)),
            max_stage: Math.max(Number(acc.max_stage || 0), Number(lb?.max_stage || 0))
        }
    };
}

async function getMemberByPlayerId(playerId) {
    const cleanId = String(playerId || '').trim();
    if (!cleanId) return null;

    if (hasSupabaseConfig()) {
        const rows = await sbRequest(`game_accounts?player_id=eq.${encodeURIComponent(cleanId)}&select=player_id,username,wins,best_streak,max_stage&limit=1`).catch(() => []);
        const acc = Array.isArray(rows) && rows[0] ? rows[0] : null;
        if (!acc) return null;
        const lbRows = await sbRequest(`leaderboard?player_id=eq.${encodeURIComponent(cleanId)}&select=wins,best_streak,max_stage&limit=1`).catch(() => []);
        const lb = Array.isArray(lbRows) && lbRows[0] ? lbRows[0] : null;
        return {
            player_id: acc.player_id,
            username: acc.username,
            wins: Math.max(Number(acc.wins || 0), Number(lb?.wins || 0)),
            best_streak: Math.max(Number(acc.best_streak || 0), Number(lb?.best_streak || 0)),
            max_stage: Math.max(Number(acc.max_stage || 0), Number(lb?.max_stage || 0))
        };
    }

    for (const acc of fallbackUsersByLower.values()) {
        if (acc.player_id === cleanId) {
            const lb = fallbackLeaderboard.get(cleanId);
            return {
                player_id: acc.player_id,
                username: acc.username,
                wins: Math.max(Number(acc.wins || 0), Number(lb?.wins || 0)),
                best_streak: Math.max(Number(acc.best_streak || 0), Number(lb?.best_streak || 0)),
                max_stage: Math.max(Number(acc.max_stage || 0), Number(lb?.max_stage || 0))
            };
        }
    }
    return null;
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

const MANIFEST_JSON = JSON.stringify({
    name: 'STICK BLAST',
    short_name: 'STICK BLAST',
    description: 'Gerçek zamanlı çöp adam topçu arenası, 50 bölüm macera ve üyelik sistemi.',
    start_url: './',
    scope: './',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#090d16',
    theme_color: '#090d16',
    icons: [
        {
            src: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><rect width="192" height="192" rx="40" fill="#090d16"/><circle cx="96" cy="58" r="24" fill="none" stroke="#38bdf8" stroke-width="10"/><line x1="96" y1="82" x2="96" y2="132" stroke="#f8fafc" stroke-width="10" stroke-linecap="round"/><line x1="96" y1="98" x2="142" y2="76" stroke="#fbbf24" stroke-width="10" stroke-linecap="round"/><line x1="96" y1="132" x2="66" y2="166" stroke="#38bdf8" stroke-width="10" stroke-linecap="round"/><line x1="96" y1="132" x2="126" y2="166" stroke="#fb7185" stroke-width="10" stroke-linecap="round"/></svg>'),
            sizes: '192x192',
            type: 'image/svg+xml',
            purpose: 'any'
        }
    ]
}, null, 2);

const SW_JS = `const CACHE_NAME = 'stick-blast-v4';
const ASSETS = ['./', './index.html', './manifest.webmanifest'];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    if (event.request.method !== 'GET' || event.request.url.includes('/api/')) return;
    event.respondWith(
        fetch(event.request)
            .then((res) => {
                const copy = res.clone();
                caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
                return res;
            })
            .catch(() => caches.match(event.request))
    );
});
`;

const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;

    if (pathname === '/api/auth/register' && req.method === 'POST') {
        try {
            const body = await readJsonBody(req);
            const result = await registerMember(body);
            if (result.error) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ error: result.error }));
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ account: result.account }));
        } catch {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'Kayıt işlemi sırasında hata oluştu.' }));
        }
        return;
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
        try {
            const body = await readJsonBody(req);
            const result = await loginMember(body);
            if (result.error) {
                res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ error: result.error }));
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ account: result.account }));
        } catch {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'Giriş işlemi sırasında hata oluştu.' }));
        }
        return;
    }

    if (pathname === '/api/auth/me' && req.method === 'GET') {
        const playerId = (reqUrl.searchParams.get('playerId') || '').trim();
        try {
            const account = await getMemberByPlayerId(playerId);
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ account }));
        } catch {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ account: null }));
        }
        return;
    }

    if (pathname === '/api/rooms' && req.method === 'GET') {
        const publicRooms = [];
        for (const [code, room] of rooms.entries()) {
            if (room.isPublic && room.players.length === 1 && !room.match) {
                publicRooms.push({
                    code,
                    hostName: room.players[0].name || 'Oyuncu',
                    isPublic: true
                });
            }
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ rooms: publicRooms.slice(0, 20) }));
        return;
    }

    if (pathname === '/api/leaderboard' && req.method === 'GET') {
        const playerId = (reqUrl.searchParams.get('playerId') || '').trim();
        const mode = (reqUrl.searchParams.get('mode') || 'vs').trim();
        try {
            const rows = await getAllLeaderboardRows(mode);
            const top = rows.slice(0, 15).map((r) => ({
                player_id: r.player_id,
                nickname: r.nickname,
                wins: Number(r.wins || 0),
                best_streak: Number(r.best_streak || 0),
                max_stage: Number(r.max_stage || 0)
            }));
            let me = null;
            if (playerId) {
                const idx = rows.findIndex((r) => r.player_id === playerId);
                if (idx >= 0) {
                    me = {
                        rank: idx + 1,
                        nickname: rows[idx].nickname,
                        wins: Number(rows[idx].wins || 0),
                        best_streak: Number(rows[idx].best_streak || 0),
                        max_stage: Number(rows[idx].max_stage || 0)
                    };
                }
            }
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ top, me }));
        } catch {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ top: [], me: null }));
        }
        return;
    }

    if (pathname === '/api/stage-progress' && req.method === 'POST') {
        try {
            const body = await readJsonBody(req);
            const saved = await recordCampaignStage({
                playerId: body.playerId,
                nickname: body.nickname,
                clearedStage: body.clearedStage
            });
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: true, record: saved }));
        } catch {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false }));
        }
        return;
    }

    if (pathname === '/manifest.webmanifest') {
        res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
        res.end(MANIFEST_JSON);
        return;
    }

    if (pathname === '/sw.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(SW_JS);
        return;
    }

    const indexPath = path.join(__dirname, 'index.html');
    if (fs.existsSync(indexPath)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        fs.createReadStream(indexPath).pipe(res);
    } else {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('index.html bulunamadi.');
    }
});

const wss = new WebSocket.Server({ server });

let waitingQueue = [];
const rooms = new Map();
const matches = new Map();

function send(ws, payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
    }
}

function removeFromQueue(ws) {
    waitingQueue = waitingQueue.filter((item) => item.ws !== ws);
}

function cleanupRoomPlayer(ws) {
    for (const [code, room] of rooms.entries()) {
        const idx = room.players.findIndex((p) => p.ws === ws);
        if (idx !== -1) {
            if (room.lobbyInterval) {
                clearInterval(room.lobbyInterval);
                room.lobbyInterval = null;
            }
            room.players.splice(idx, 1);
            if (room.players.length === 0) {
                rooms.delete(code);
            } else {
                room.players[0].role = 'p1';
                room.players[0].ready = false;
                room.lobbyTimeLeft = LOBBY_TIMEOUT_SEC;
                send(room.players[0].ws, {
                    type: 'waiting_room',
                    room: code,
                    role: 'p1',
                    isPublic: room.isPublic !== false
                });
            }
        }
    }
}

function createPlayerCombatState() {
    return {
        rage: 0,
        powerArmed: false,
        invisibleTurns: 0,
        iceCooldown: 0,
        planeCooldown: 0,
        healedThisTurn: false,
        healUsedTotal: false
    };
}

function createMatch(p1Entry, p2Entry, roomCode = null) {
    const matchId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    const wind = Math.floor(Math.random() * 11) - 5;
    const theme = THEMES[Math.floor(Math.random() * THEMES.length)];
    const seed1 = Number((Math.random() * Math.PI * 2).toFixed(4));
    const seed2 = Number((Math.random() * Math.PI * 2).toFixed(4));

    const p1Token = crypto.randomBytes(12).toString('hex');
    const p2Token = crypto.randomBytes(12).toString('hex');

    const match = {
        id: matchId,
        roomCode,
        p1: {
            ws: p1Entry.ws,
            name: p1Entry.name,
            playerId: p1Entry.playerId || null,
            token: p1Token,
            disconnectedAt: null
        },
        p2: {
            ws: p2Entry.ws,
            name: p2Entry.name,
            playerId: p2Entry.playerId || null,
            token: p2Token,
            disconnectedAt: null
        },
        turn: 'p1',
        wind,
        theme,
        seed1,
        seed2,
        timeLeft: 20,
        rematchVotes: new Set(),
        leaderboardRecorded: false,
        combat: {
            p1: createPlayerCombatState(),
            p2: createPlayerCombatState()
        },
        timerInterval: null
    };

    match.p1.ws.matchId = matchId;
    match.p1.ws.role = 'p1';
    match.p2.ws.matchId = matchId;
    match.p2.ws.role = 'p2';

    ensureLeaderboardRow({ playerId: match.p1.playerId, nickname: match.p1.name }).catch(() => {});
    ensureLeaderboardRow({ playerId: match.p2.playerId, nickname: match.p2.name }).catch(() => {});

    matches.set(matchId, match);

    const playersInfo = [
        { role: 'p1', name: match.p1.name },
        { role: 'p2', name: match.p2.name }
    ];

    send(match.p1.ws, {
        type: 'match_start',
        matchId,
        roomId: matchId,
        reconnectToken: p1Token,
        yourRole: 'p1',
        players: playersInfo,
        theme,
        seed1,
        seed2,
        wind
    });
    send(match.p2.ws, {
        type: 'match_start',
        matchId,
        roomId: matchId,
        reconnectToken: p2Token,
        yourRole: 'p2',
        players: playersInfo,
        theme,
        seed1,
        seed2,
        wind
    });

    startTurnTimer(match);
}

function startReadyLobby(roomCode, room) {
    if (room.lobbyInterval) {
        clearInterval(room.lobbyInterval);
        room.lobbyInterval = null;
    }
    room.lobbyTimeLeft = LOBBY_TIMEOUT_SEC;
    room.players.forEach((p) => { p.ready = false; });

    const broadcastLobby = () => {
        const p1Obj = room.players[0];
        const p2Obj = room.players[1];
        if (!p1Obj || !p2Obj) return;
        const payload = {
            type: 'lobby_state',
            room: roomCode,
            players: { p1: p1Obj.name, p2: p2Obj.name },
            ready: { p1: !!p1Obj.ready, p2: !!p2Obj.ready },
            timeLeft: room.lobbyTimeLeft
        };
        send(p1Obj.ws, { ...payload, yourRole: 'p1' });
        send(p2Obj.ws, { ...payload, yourRole: 'p2' });
    };

    broadcastLobby();

    room.lobbyInterval = setInterval(() => {
        room.lobbyTimeLeft--;
        if (room.lobbyTimeLeft <= 0) {
            clearInterval(room.lobbyInterval);
            room.lobbyInterval = null;
            const p1Obj = room.players[0];
            const p2Obj = room.players[1];
            rooms.delete(roomCode);
            if (p1Obj) send(p1Obj.ws, { type: 'error', message: 'Lobi süresi doldu, maç başlatılamadı.' });
            if (p2Obj) send(p2Obj.ws, { type: 'error', message: 'Lobi süresi doldu, maç başlatılamadı.' });
            return;
        }
        room.players.forEach((p) => send(p.ws, { type: 'lobby_timer', timeLeft: room.lobbyTimeLeft }));
    }, 1000);
}

function startTurnTimer(match) {
    if (match.timerInterval) clearInterval(match.timerInterval);
    match.timeLeft = 20;

    match.timerInterval = setInterval(() => {
        if (!matches.has(match.id)) {
            clearInterval(match.timerInterval);
            return;
        }
        match.timeLeft--;
        send(match.p1.ws, { type: 'timer', timeLeft: match.timeLeft });
        send(match.p2.ws, { type: 'timer', timeLeft: match.timeLeft });

        if (match.timeLeft <= 0) {
            advanceTurn(match, match.turn);
        }
    }, 1000);
}

function advanceTurn(match, shooterRole) {
    const nextTurn = shooterRole === 'p1' ? 'p2' : 'p1';
    match.turn = nextTurn;
    match.wind = Math.floor(Math.random() * 11) - 5;

    const nextCombat = match.combat[nextTurn];
    if (nextCombat.invisibleTurns > 0) nextCombat.invisibleTurns--;
    if (nextCombat.iceCooldown > 0) nextCombat.iceCooldown--;
    if (nextCombat.planeCooldown > 0) nextCombat.planeCooldown--;
    nextCombat.healedThisTurn = false;

    const crate = Math.random() < 0.45
        ? {
            id: Date.now() + '_' + Math.random().toString(36).slice(2, 6),
            x: Math.floor(260 + Math.random() * 680),
            kind: Math.random() < 0.5 ? 'heal' : 'energy'
        }
        : null;

    const turnPayload = {
        type: 'next_turn',
        turn: nextTurn,
        wind: match.wind,
        crate,
        state: {
            invisibleTurns: nextCombat.invisibleTurns,
            iceCooldown: nextCombat.iceCooldown,
            planeCooldown: nextCombat.planeCooldown
        },
        combat: {
            p1: { rage: match.combat.p1.rage, powerArmed: match.combat.p1.powerArmed },
            p2: { rage: match.combat.p2.rage, powerArmed: match.combat.p2.powerArmed }
        }
    };

    send(match.p1.ws, turnPayload);
    send(match.p2.ws, turnPayload);
    startTurnTimer(match);
}

function cleanupMatch(matchId) {
    const match = matches.get(matchId);
    if (!match) return;
    if (match.timerInterval) clearInterval(match.timerInterval);
    if (match.p1 && match.p1.ws) {
        match.p1.ws.matchId = null;
        match.p1.ws.role = null;
    }
    if (match.p2 && match.p2.ws) {
        match.p2.ws.matchId = null;
        match.p2.ws.role = null;
    }
    matches.delete(matchId);
}

wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
        let msg;
        try {
            msg = JSON.parse(raw.toString());
        } catch {
            return;
        }

        if (msg.type === 'update_profile') {
            const cleanName = (msg.name || '').trim().slice(0, 12) || 'Oyuncu';
            const cleanPid = (msg.playerId || '').trim() || null;
            if (ws.matchId && matches.has(ws.matchId)) {
                const m = matches.get(ws.matchId);
                const slot = ws.role === 'p1' ? m.p1 : m.p2;
                if (slot) {
                    slot.name = cleanName;
                    if (cleanPid) slot.playerId = cleanPid;
                    ensureLeaderboardRow({ playerId: slot.playerId, nickname: slot.name }).catch(() => {});
                }
            }
            return;
        }

        if (msg.type === 'reconnect_match') {
            const targetMatch = matches.get(msg.roomId);
            if (!targetMatch) {
                send(ws, { type: 'error', message: 'Aktif maç bulunamadı veya sona erdi.' });
                return;
            }
            let slotRole = null;
            if (targetMatch.p1.token === msg.token) slotRole = 'p1';
            else if (targetMatch.p2.token === msg.token) slotRole = 'p2';
            if (!slotRole) {
                send(ws, { type: 'error', message: 'Bağlantı anahtarı geçersiz.' });
                return;
            }
            const slot = targetMatch[slotRole];
            const other = slotRole === 'p1' ? targetMatch.p2 : targetMatch.p1;
            slot.ws = ws;
            slot.disconnectedAt = null;
            ws.matchId = targetMatch.id;
            ws.role = slotRole;

            send(ws, {
                type: 'reconnected',
                matchId: targetMatch.id,
                yourRole: slotRole,
                turn: targetMatch.turn,
                wind: targetMatch.wind,
                timeLeft: targetMatch.timeLeft
            });
            send(other.ws, { type: 'opponent_reconnected' });
            return;
        }

        if (msg.type === 'quick_match') {
            removeFromQueue(ws);
            cleanupRoomPlayer(ws);
            const name = (msg.name || '').trim().slice(0, 12) || 'Oyuncu';
            const playerId = (msg.playerId || '').trim() || null;

            waitingQueue = waitingQueue.filter((item) => item.ws.readyState === WebSocket.OPEN);

            if (waitingQueue.length > 0) {
                const opponent = waitingQueue.shift();
                createMatch(opponent, { ws, name, playerId });
            } else {
                waitingQueue.push({ ws, name, playerId });
                send(ws, { type: 'searching' });
            }
            return;
        }

        if (msg.type === 'join_room') {
            removeFromQueue(ws);
            cleanupRoomPlayer(ws);
            const code = (msg.room || '').trim().toUpperCase().slice(0, 6);
            const name = (msg.name || '').trim().slice(0, 12) || 'Oyuncu';
            const playerId = (msg.playerId || '').trim() || null;
            if (!code) {
                send(ws, { type: 'error', message: 'Geçerli bir oda kodu gir.' });
                return;
            }

            let room = rooms.get(code);
            if (!room) {
                room = {
                    players: [{ ws, name, playerId, role: 'p1', ready: false }],
                    isPublic: msg.isPublic !== false,
                    lobbyTimeLeft: LOBBY_TIMEOUT_SEC,
                    lobbyInterval: null
                };
                rooms.set(code, room);
                send(ws, { type: 'waiting_room', room: code, role: 'p1', isPublic: room.isPublic });
            } else if (room.players.length === 1) {
                room.players.push({ ws, name, playerId, role: 'p2', ready: false });
                startReadyLobby(code, room);
            } else {
                send(ws, { type: 'error', message: 'Bu oda şu an dolu.' });
            }
            return;
        }

        if (msg.type === 'player_ready') {
            for (const [code, room] of rooms.entries()) {
                const playerEntry = room.players.find((p) => p.ws === ws);
                if (playerEntry && room.players.length === 2) {
                    playerEntry.ready = !!msg.ready;
                    const p1Obj = room.players[0];
                    const p2Obj = room.players[1];

                    const payload = {
                        type: 'lobby_state',
                        room: code,
                        players: { p1: p1Obj.name, p2: p2Obj.name },
                        ready: { p1: !!p1Obj.ready, p2: !!p2Obj.ready },
                        timeLeft: room.lobbyTimeLeft
                    };
                    send(p1Obj.ws, { ...payload, yourRole: 'p1' });
                    send(p2Obj.ws, { ...payload, yourRole: 'p2' });

                    if (p1Obj.ready && p2Obj.ready) {
                        if (room.lobbyInterval) {
                            clearInterval(room.lobbyInterval);
                            room.lobbyInterval = null;
                        }
                        rooms.delete(code);
                        createMatch(p1Obj, p2Obj, code);
                    }
                    break;
                }
            }
            return;
        }

        if (msg.type === 'cancel_search') {
            removeFromQueue(ws);
            cleanupRoomPlayer(ws);
            return;
        }

        const match = ws.matchId ? matches.get(ws.matchId) : null;
        if (!match) return;
        const otherWs = ws.role === 'p1' ? match.p2.ws : match.p1.ws;

        if (msg.type === 'sync_move') {
            send(otherWs, {
                type: 'sync_move',
                player: ws.role,
                x: msg.x,
                angle: msg.angle,
                facing: msg.facing,
                fuel: msg.fuel
            });
        } else if (msg.type === 'activate_stealth') {
            const cState = match.combat[ws.role];
            if (cState && cState.invisibleTurns === 0) {
                cState.invisibleTurns = 2;
                send(otherWs, { type: 'activate_stealth', player: ws.role, invisibleTurns: 2 });
            }
        } else if (msg.type === 'activate_power') {
            const cState = match.combat[ws.role];
            if (cState) {
                cState.rage = 0;
                cState.powerArmed = true;
                send(otherWs, { type: 'activate_power', player: ws.role });
            }
        } else if (msg.type === 'use_heal') {
            const cState = match.combat[ws.role];
            if (cState && !cState.healUsedTotal) {
                cState.healUsedTotal = true;
                cState.healedThisTurn = true;
                send(otherWs, { type: 'use_heal', player: ws.role });
            }
        } else if (msg.type === 'fire') {
            const cState = match.combat[ws.role];
            if (msg.ammo === 'ice' && cState) cState.iceCooldown = 3;
            if (msg.isPlane && cState) cState.planeCooldown = 3;
            const boost = Boolean(msg.powerBoost || (cState && cState.powerArmed));
            if (cState) {
                cState.powerArmed = false;
                cState.rage = Math.min(100, cState.rage + 14);
            }
            send(otherWs, {
                type: 'fire',
                shooter: ws.role,
                shotPower: msg.shotPower,
                ammo: msg.ammo,
                isPlane: msg.isPlane,
                powerBoost: boost
            });
        } else if (msg.type === 'turn_resolved') {
            if (match.turn === 'p1' || match.turn === 'p2') {
                advanceTurn(match, msg.shooter || ws.role);
            }
        } else if (msg.type === 'collect_crate') {
            send(otherWs, {
                type: 'crate_collected',
                player: ws.role,
                crateId: msg.crateId,
                kind: msg.kind
            });
        } else if (msg.type === 'match_end') {
            if (match.timerInterval) {
                clearInterval(match.timerInterval);
                match.timerInterval = null;
            }
            const winnerRole = msg.winnerRole === 'p2' ? 'p2' : 'p1';
            if (ws.role === winnerRole && !match.leaderboardRecorded) {
                match.leaderboardRecorded = true;
                const winnerSlot = winnerRole === 'p1' ? match.p1 : match.p2;
                const loserSlot = winnerRole === 'p1' ? match.p2 : match.p1;
                if (loserSlot && loserSlot.playerId) {
                    ensureLeaderboardRow({ playerId: loserSlot.playerId, nickname: loserSlot.name }).catch(() => {});
                }
                if (winnerSlot && winnerSlot.playerId) {
                    recordWinToLeaderboard({
                        playerId: winnerSlot.playerId,
                        nickname: winnerSlot.name,
                        reportedStreak: msg.streak || 1
                    }).then((standing) => {
                        const notifyPayload = {
                            type: 'leaderboard_updated',
                            winnerRole,
                            standing
                        };
                        send(match.p1.ws, notifyPayload);
                        send(match.p2.ws, notifyPayload);
                    }).catch(() => {});
                }
            }
        } else if (msg.type === 'rematch_request') {
            match.rematchVotes.add(ws.role);
            if (match.rematchVotes.size >= 2) {
                match.rematchVotes.clear();
                match.leaderboardRecorded = false;
                match.turn = 'p1';
                match.wind = Math.floor(Math.random() * 11) - 5;
                match.theme = THEMES[Math.floor(Math.random() * THEMES.length)];
                match.seed1 = Number((Math.random() * Math.PI * 2).toFixed(4));
                match.seed2 = Number((Math.random() * Math.PI * 2).toFixed(4));
                match.combat = {
                    p1: createPlayerCombatState(),
                    p2: createPlayerCombatState()
                };

                const rematchPayload = {
                    type: 'rematch_start',
                    theme: match.theme,
                    seed1: match.seed1,
                    seed2: match.seed2,
                    wind: match.wind
                };
                send(match.p1.ws, rematchPayload);
                send(match.p2.ws, rematchPayload);
                startTurnTimer(match);
            } else {
                send(otherWs, { type: 'rematch_request' });
            }
        }
    });

    ws.on('close', () => {
        removeFromQueue(ws);
        cleanupRoomPlayer(ws);
        if (ws.matchId && matches.has(ws.matchId)) {
            const match = matches.get(ws.matchId);
            const isP1 = match.p1.ws === ws;
            const mySlot = isP1 ? match.p1 : match.p2;
            const otherSlot = isP1 ? match.p2 : match.p1;
            mySlot.disconnectedAt = Date.now();

            if (otherSlot && otherSlot.ws && otherSlot.ws.readyState === WebSocket.OPEN) {
                send(otherSlot.ws, { type: 'opponent_reconnecting' });
            }

            setTimeout(() => {
                if (!matches.has(match.id)) return;
                const currentSlot = isP1 ? match.p1 : match.p2;
                if (currentSlot.disconnectedAt && (Date.now() - currentSlot.disconnectedAt >= 12000)) {
                    if (otherSlot && otherSlot.ws && otherSlot.ws.readyState === WebSocket.OPEN) {
                        send(otherSlot.ws, { type: 'opponent_left' });
                    }
                    cleanupMatch(match.id);
                }
            }, 12500);
        }
    });
});

server.listen(PORT, () => {
    console.log(`STICK BLAST sunucusu http://localhost:${PORT} adresinde calisiyor`);
});
