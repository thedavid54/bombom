const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');
const { createClient } = require('@supabase/supabase-js');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.resolve(__dirname);

const SUPABASE_URL = String(process.env.SUPABASE_URL || '').trim();
const SUPABASE_SERVICE_KEY = String(
    process.env.SUPABASE_SERVICE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_KEY ||
    ''
).trim();

console.log('ENV KONTROL:', {
    hasUrl: Boolean(SUPABASE_URL),
    hasServiceKey: Boolean(process.env.SUPABASE_SERVICE_KEY),
    hasSecretKey: Boolean(process.env.SUPABASE_SECRET_KEY),
    hasGenericKey: Boolean(process.env.SUPABASE_KEY),
    urlPreview: SUPABASE_URL ? SUPABASE_URL.slice(0, 25) + '...' : 'BOS'
});

const supabase = (SUPABASE_URL && SUPABASE_SERVICE_KEY)
    ? createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false }
    })
    : null;

if (!supabase) {
    console.warn('UYARI: SUPABASE_URL veya SUPABASE_SERVICE_KEY tanimli degil; veriler kalici DB yerine yalnizca bellekte tutulacak.');
}

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon'
};

function sanitizeBio(rawBio) {
    return String(rawBio || '')
        .replace(/[\r\n]+/g, ' ')
        .trim()
        .slice(0, 70);
}

function safeTimestamp(val, fallback = Date.now()) {
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

let persistentState = {
    players: {},
    accountsByUsername: {},
    tokens: {}
};

// Sunucu taraflı aktif galibiyet serisi (client'tan gelen streak'e güvenmemek için)
const playerCurrentStreak = new Map();

async function loadPersistentState() {
    const nextState = {
        players: {},
        accountsByUsername: {},
        tokens: {}
    };

    if (!supabase) {
        persistentState = nextState;
        return;
    }

    try {
        const [{ data: accRows, error: accErr }, { data: lbRows, error: lbErr }] = await Promise.all([
            supabase.from('sb_accounts').select('*'),
            supabase.from('sb_leaderboard').select('*')
        ]);

        if (accErr) {
            console.error('sb_accounts okuma hatasi:', accErr.message);
        } else if (Array.isArray(accRows)) {
            for (const row of accRows) {
                if (!row || !row.username || !row.player_id) continue;
                const uKey = String(row.username).trim().toLocaleLowerCase('tr-TR');
                nextState.accountsByUsername[uKey] = {
                    player_id: String(row.player_id),
                    username: String(row.username),
                    bio: sanitizeBio(row.bio || ''),
                    salt: String(row.salt || ''),
                    passwordHash: String(row.password_hash || ''),
                    wins: Number(row.wins || 0),
                    best_streak: Number(row.best_streak || 0),
                    max_stage: Number(row.max_stage || 0),
                    created_at: safeTimestamp(row.created_at)
                };
            }
        }

        if (lbErr) {
            console.error('sb_leaderboard okuma hatasi:', lbErr.message);
        } else if (Array.isArray(lbRows)) {
            for (const row of lbRows) {
                if (!row || !row.player_id) continue;
                nextState.players[String(row.player_id)] = {
                    player_id: String(row.player_id),
                    nickname: String(row.nickname || 'Oyuncu').slice(0, 12) || 'Oyuncu',
                    bio: sanitizeBio(row.bio || ''),
                    wins: Number(row.wins || 0),
                    best_streak: Number(row.best_streak || 0),
                    max_stage: Number(row.max_stage || 0),
                    is_member: !!row.is_member,
                    updated_at: safeTimestamp(row.updated_at)
                };
            }
        }

        for (const acc of Object.values(nextState.accountsByUsername)) {
            const existing = nextState.players[acc.player_id];
            nextState.players[acc.player_id] = {
                player_id: acc.player_id,
                nickname: acc.username,
                bio: sanitizeBio(acc.bio || (existing && existing.bio) || ''),
                wins: Math.max(Number(acc.wins || 0), Number(existing && existing.wins || 0)),
                best_streak: Math.max(Number(acc.best_streak || 0), Number(existing && existing.best_streak || 0)),
                max_stage: Math.max(Number(acc.max_stage || 0), Number(existing && existing.max_stage || 0)),
                is_member: true,
                updated_at: safeTimestamp((existing && existing.updated_at) || acc.created_at)
            };
        }

        // Opsiyonel: sb_sessions tablosu varsa token'ları yükle
        const { data: sessionRows, error: sessErr } = await supabase
            .from('sb_sessions')
            .select('token, username_key, created_at');

        if (!sessErr && Array.isArray(sessionRows)) {
            for (const s of sessionRows) {
                if (!s || !s.token || !s.username_key) continue;
                nextState.tokens[String(s.token)] = {
                    usernameKey: String(s.username_key),
                    createdAt: safeTimestamp(s.created_at)
                };
            }
        }

        console.log(`Supabase yuklendi: ${Object.keys(nextState.accountsByUsername).length} uye, ${Object.keys(nextState.players).length} oyuncu.`);
    } catch (err) {
        console.error('Supabase baslangic okuma hatasi:', err);
    }

    persistentState = nextState;
}

async function persistAccountRow(account) {
    if (!supabase || !account || !account.player_id) return;
    const payload = {
        player_id: String(account.player_id),
        username: String(account.username),
        salt: String(account.salt || ''),
        password_hash: String(account.passwordHash || ''),
        bio: sanitizeBio(account.bio || ''),
        wins: Number(account.wins || 0),
        best_streak: Number(account.best_streak || 0),
        max_stage: Number(account.max_stage || 0),
        created_at: safeTimestamp(account.created_at)
    };
    const { error } = await supabase
        .from('sb_accounts')
        .upsert(payload, { onConflict: 'player_id' });
    if (error) {
        console.error('sb_accounts kayit hatasi:', error.message);
    }
}

async function persistLeaderboardRow(rec) {
    if (!supabase || !rec || !rec.player_id) return;
    const payload = {
        player_id: String(rec.player_id),
        nickname: String(rec.nickname || 'Oyuncu').slice(0, 12) || 'Oyuncu',
        bio: sanitizeBio(rec.bio || ''),
        wins: Number(rec.wins || 0),
        best_streak: Number(rec.best_streak || 0),
        max_stage: Number(rec.max_stage || 0),
        is_member: !!rec.is_member,
        updated_at: safeTimestamp(rec.updated_at)
    };
    const { error } = await supabase
        .from('sb_leaderboard')
        .upsert(payload, { onConflict: 'player_id' });
    if (error) {
        console.error('sb_leaderboard kayit hatasi:', error.message);
    }
}

async function persistSessionToken(token, usernameKey, createdAt) {
    if (!supabase || !token || !usernameKey) return;
    try {
        await supabase
            .from('sb_sessions')
            .upsert({ token, username_key: usernameKey, created_at: safeTimestamp(createdAt) }, { onConflict: 'token' });
    } catch {
        // Tablo yoksa sessizce bellek modunda devam et
    }
}

function hashPassword(password, salt) {
    return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

function createAuthToken(usernameKey) {
    const token = crypto.randomBytes(24).toString('hex');
    const createdAt = Date.now();
    persistentState.tokens[token] = { usernameKey, createdAt };
    persistSessionToken(token, usernameKey, createdAt);
    return token;
}

function resolveAccountFromRequest(req, bodyObj = null, { requireToken = true } = {}) {
    const authHeader = req.headers['authorization'] || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const token = bearerToken || (bodyObj && bodyObj.authToken ? String(bodyObj.authToken).trim() : '');

    if (token && persistentState.tokens[token]) {
        const uKey = persistentState.tokens[token].usernameKey;
        const acc = persistentState.accountsByUsername[uKey];
        if (acc) return { account: acc, token };
    }

    if (!requireToken) {
        const pid = bodyObj && bodyObj.playerId ? String(bodyObj.playerId).trim() : '';
        if (pid) {
            const found = Object.values(persistentState.accountsByUsername).find(a => a.player_id === pid);
            if (found) return { account: found, token: token || '' };
        }
    }

    return { account: null, token: '' };
}

function getOrCreatePlayerRecord(playerId, nickname = '') {
    if (!playerId) return null;
    if (!persistentState.players[playerId]) {
        persistentState.players[playerId] = {
            player_id: playerId,
            nickname: String(nickname || 'Oyuncu').slice(0, 12) || 'Oyuncu',
            bio: '',
            wins: 0,
            best_streak: 0,
            max_stage: 0,
            is_member: false,
            updated_at: Date.now()
        };
    } else if (nickname) {
        persistentState.players[playerId].nickname = String(nickname).slice(0, 12);
    }
    return persistentState.players[playerId];
}

function syncAccountToPlayerRecord(account) {
    if (!account || !account.player_id) return null;
    const rec = getOrCreatePlayerRecord(account.player_id, account.username);
    if (!rec) return null;
    rec.nickname = account.username;
    rec.bio = sanitizeBio(account.bio || rec.bio || '');
    rec.wins = Math.max(Number(rec.wins || 0), Number(account.wins || 0));
    rec.best_streak = Math.max(Number(rec.best_streak || 0), Number(account.best_streak || 0));
    rec.max_stage = Math.max(Number(rec.max_stage || 0), Number(account.max_stage || 0));
    rec.is_member = true;
    rec.updated_at = Date.now();
    account.wins = rec.wins;
    account.best_streak = rec.best_streak;
    account.max_stage = rec.max_stage;
    return rec;
}

function serializeAccount(account) {
    if (!account) return null;
    const rec = persistentState.players[account.player_id] || {};
    return {
        player_id: account.player_id,
        username: account.username,
        bio: sanitizeBio(account.bio !== undefined ? account.bio : (rec.bio || '')),
        wins: Number(account.wins || 0),
        best_streak: Number(account.best_streak || 0),
        max_stage: Number(account.max_stage || 0),
        created_at: account.created_at || Date.now()
    };
}

function getRankedPlayers(tab = 'online') {
    const list = Object.values(persistentState.players || {});
    if (tab === 'campaign') {
        return list
            .filter(p => Number(p.max_stage || 0) > 0)
            .sort((a, b) => {
                if ((b.max_stage || 0) !== (a.max_stage || 0)) return (b.max_stage || 0) - (a.max_stage || 0);
                if ((b.wins || 0) !== (a.wins || 0)) return (b.wins || 0) - (a.wins || 0);
                return (a.updated_at || 0) - (b.updated_at || 0);
            })
            .map((p, idx) => ({
                rank: idx + 1,
                player_id: p.player_id,
                nickname: p.nickname,
                bio: sanitizeBio(p.bio || ''),
                wins: Number(p.wins || 0),
                best_streak: Number(p.best_streak || 0),
                max_stage: Number(p.max_stage || 0),
                is_member: !!p.is_member
            }));
    }

    return list
        .filter(p => Number(p.wins || 0) > 0 || Number(p.best_streak || 0) > 0)
        .sort((a, b) => {
            if ((b.wins || 0) !== (a.wins || 0)) return (b.wins || 0) - (a.wins || 0);
            if ((b.best_streak || 0) !== (a.best_streak || 0)) return (b.best_streak || 0) - (a.best_streak || 0);
            return (a.updated_at || 0) - (b.updated_at || 0);
        })
        .map((p, idx) => ({
            rank: idx + 1,
            player_id: p.player_id,
            nickname: p.nickname,
            bio: sanitizeBio(p.bio || ''),
            wins: Number(p.wins || 0),
            best_streak: Number(p.best_streak || 0),
            max_stage: Number(p.max_stage || 0),
            is_member: !!p.is_member
        }));
}

async function recordMatchResult(winnerPlayerId, winnerNickname, loserPlayerId = '') {
    if (loserPlayerId) {
        playerCurrentStreak.set(loserPlayerId, 0);
    }
    if (!winnerPlayerId) return null;

    const nextStreak = (playerCurrentStreak.get(winnerPlayerId) || 0) + 1;
    playerCurrentStreak.set(winnerPlayerId, nextStreak);

    const rec = getOrCreatePlayerRecord(winnerPlayerId, winnerNickname);
    rec.wins = Number(rec.wins || 0) + 1;
    rec.best_streak = Math.max(Number(rec.best_streak || 0), nextStreak);
    rec.updated_at = Date.now();

    const acc = Object.values(persistentState.accountsByUsername).find(a => a.player_id === winnerPlayerId);
    if (acc) {
        acc.wins = rec.wins;
        acc.best_streak = rec.best_streak;
        rec.is_member = true;
        await persistAccountRow(acc);
    }
    await persistLeaderboardRow(rec);

    const ranked = getRankedPlayers('online');
    return ranked.find(r => r.player_id === winnerPlayerId) || {
        rank: ranked.length + 1,
        player_id: rec.player_id,
        nickname: rec.nickname,
        bio: sanitizeBio(rec.bio || ''),
        wins: rec.wins,
        best_streak: rec.best_streak,
        max_stage: rec.max_stage || 0,
        is_member: !!rec.is_member
    };
}

async function recordCampaignStage(playerId, nickname, maxStageVal) {
    if (!playerId) return null;
    const clampedStage = Math.max(0, Math.min(50, Math.floor(Number(maxStageVal || 0))));
    const rec = getOrCreatePlayerRecord(playerId, nickname);
    rec.max_stage = Math.max(Number(rec.max_stage || 0), clampedStage);
    rec.updated_at = Date.now();

    const acc = Object.values(persistentState.accountsByUsername).find(a => a.player_id === playerId);
    if (acc) {
        acc.max_stage = rec.max_stage;
        rec.is_member = true;
        await persistAccountRow(acc);
    }
    await persistLeaderboardRow(rec);

    return rec;
}

function parseJsonBody(req) {
    return new Promise((resolve, reject) => {
        let raw = '';
        let aborted = false;
        req.on('data', chunk => {
            if (aborted) return;
            raw += chunk;
            if (raw.length > 1024 * 64) {
                aborted = true;
                req.destroy();
                reject(new Error('Payload too large'));
            }
        });
        req.on('end', () => {
            if (aborted) return;
            try {
                resolve(raw ? JSON.parse(raw) : {});
            } catch {
                reject(new Error('Invalid JSON'));
            }
        });
        req.on('error', err => {
            if (!aborted) reject(err);
        });
    });
}

function sendJson(res, statusCode, data) {
    res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;

    if (pathname === '/api/auth/register' && req.method === 'POST') {
        try {
            const body = await parseJsonBody(req);
            const username = String(body.username || '').trim();
            const password = String(body.password || '');
            const bio = sanitizeBio(body.bio || '');

            if (username.length < 3 || username.length > 12) {
                return sendJson(res, 400, { error: 'Kullanici adi 3-12 karakter olmalidir.' });
            }
            if (password.length < 4) {
                return sendJson(res, 400, { error: 'Sifre en az 4 karakter olmalidir.' });
            }

            const uKey = username.toLocaleLowerCase('tr-TR');
            if (persistentState.accountsByUsername[uKey]) {
                return sendJson(res, 409, { error: 'Bu kullanici adi zaten alinmis.' });
            }

            const guestId = String(body.guestPlayerId || '').trim();
            const existingGuestRec = guestId && persistentState.players[guestId] ? persistentState.players[guestId] : null;
            const playerId = guestId && guestId.startsWith('ply_') ? guestId : ('ply_' + crypto.randomBytes(6).toString('hex'));

            const salt = crypto.randomBytes(16).toString('hex');
            const passwordHash = hashPassword(password, salt);

            const account = {
                player_id: playerId,
                username,
                bio: bio || sanitizeBio(existingGuestRec?.bio || ''),
                salt,
                passwordHash,
                wins: Number(existingGuestRec?.wins || 0),
                best_streak: Math.max(Number(existingGuestRec?.best_streak || 0), Number(body.clientStreak || 0)),
                max_stage: Math.max(Number(existingGuestRec?.max_stage || 0), Number(body.clientMaxStage || 0)),
                created_at: Date.now()
            };

            persistentState.accountsByUsername[uKey] = account;
            const rec = syncAccountToPlayerRecord(account);
            const token = createAuthToken(uKey);
            await persistAccountRow(account);
            if (rec) await persistLeaderboardRow(rec);

            return sendJson(res, 200, {
                account: serializeAccount(account),
                token
            });
        } catch {
            return sendJson(res, 400, { error: 'Gecersiz kayit istegi.' });
        }
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
        try {
            const body = await parseJsonBody(req);
            const username = String(body.username || '').trim();
            const password = String(body.password || '');
            const uKey = username.toLocaleLowerCase('tr-TR');
            const account = persistentState.accountsByUsername[uKey];

            if (!account) {
                return sendJson(res, 401, { error: 'Kullanici adi veya sifre hatali.' });
            }

            const candidateHash = hashPassword(password, account.salt);
            const hashBuf = Buffer.from(account.passwordHash, 'hex');
            const candBuf = Buffer.from(candidateHash, 'hex');
            if (hashBuf.length !== candBuf.length || !crypto.timingSafeEqual(hashBuf, candBuf)) {
                return sendJson(res, 401, { error: 'Kullanici adi veya sifre hatali.' });
            }

            const rec = syncAccountToPlayerRecord(account);
            const token = createAuthToken(uKey);
            await persistAccountRow(account);
            if (rec) await persistLeaderboardRow(rec);

            return sendJson(res, 200, {
                account: serializeAccount(account),
                token
            });
        } catch {
            return sendJson(res, 400, { error: 'Gecersiz giris istegi.' });
        }
    }

    if ((pathname === '/api/auth/profile' && req.method === 'POST') || (pathname === '/api/auth/me' && req.method === 'PATCH')) {
        try {
            const body = await parseJsonBody(req);
            const { account, token } = resolveAccountFromRequest(req, body, { requireToken: true });
            const cleanBio = sanitizeBio(body.bio);

            if (account) {
                account.bio = cleanBio;
                const rec = syncAccountToPlayerRecord(account);
                await persistAccountRow(account);
                if (rec) await persistLeaderboardRow(rec);
                return sendJson(res, 200, {
                    account: serializeAccount(account),
                    token
                });
            }

            // Üye olmayan misafir oyuncular kendi playerId'leri ile yalnızca bio güncelleyebilir
            const pid = String(body.playerId || '').trim();
            if (pid) {
                const isRegistered = Object.values(persistentState.accountsByUsername).some(a => a.player_id === pid);
                if (isRegistered) {
                    return sendJson(res, 401, { error: 'Bu hesabi guncellemek icin giris yapmalisiniz.' });
                }
                const rec = getOrCreatePlayerRecord(pid, body.username || '');
                if (rec) {
                    rec.bio = cleanBio;
                    rec.updated_at = Date.now();
                    await persistLeaderboardRow(rec);
                    return sendJson(res, 200, {
                        profile: {
                            player_id: rec.player_id,
                            username: rec.nickname,
                            bio: rec.bio,
                            wins: Number(rec.wins || 0),
                            best_streak: Number(rec.best_streak || 0),
                            max_stage: Number(rec.max_stage || 0)
                        }
                    });
                }
            }

            return sendJson(res, 401, { error: 'Profil guncellenemedi.' });
        } catch {
            return sendJson(res, 400, { error: 'Gecersiz profil istegi.' });
        }
    }

    if (pathname === '/api/auth/me' && req.method === 'GET') {
        const { account } = resolveAccountFromRequest(req, null, { requireToken: true });
        if (!account) {
            return sendJson(res, 200, { verified: false, account: null });
        }
        const rec = syncAccountToPlayerRecord(account);
        await persistAccountRow(account);
        if (rec) await persistLeaderboardRow(rec);
        return sendJson(res, 200, {
            verified: true,
            account: serializeAccount(account)
        });
    }

    if (pathname.startsWith('/api/profile/') && req.method === 'GET') {
        const targetId = decodeURIComponent(pathname.replace('/api/profile/', '')).trim();
        if (!targetId) {
            return sendJson(res, 400, { error: 'Gecersiz oyuncu kimligi.' });
        }

        const acc = Object.values(persistentState.accountsByUsername).find(a => a.player_id === targetId);
        const rec = persistentState.players[targetId];

        if (!acc && !rec) {
            return sendJson(res, 404, { error: 'Oyuncu profili bulunamadi.' });
        }

        const rankedOnline = getRankedPlayers('online');
        const onlineEntry = rankedOnline.find(r => r.player_id === targetId);

        const profile = {
            player_id: targetId,
            username: acc ? acc.username : rec.nickname,
            bio: sanitizeBio((acc && acc.bio) || (rec && rec.bio) || ''),
            wins: Number((acc && acc.wins) || (rec && rec.wins) || 0),
            best_streak: Number((acc && acc.best_streak) || (rec && rec.best_streak) || 0),
            max_stage: Number((acc && acc.max_stage) || (rec && rec.max_stage) || 0),
            is_member: !!acc || !!(rec && rec.is_member),
            online_rank: onlineEntry ? onlineEntry.rank : null
        };

        return sendJson(res, 200, { profile });
    }

    if (pathname === '/api/campaign/progress' && req.method === 'POST') {
        try {
            const body = await parseJsonBody(req);
            const playerId = String(body.playerId || '').trim();
            const nickname = String(body.nickname || '').trim().slice(0, 12);
            const maxStage = Number(body.maxStage || 0);
            if (!playerId) {
                return sendJson(res, 400, { error: 'playerId gerekli.' });
            }
            const rec = await recordCampaignStage(playerId, nickname, maxStage);
            const { account } = resolveAccountFromRequest(req, body, { requireToken: true });
            return sendJson(res, 200, {
                ok: true,
                max_stage: rec ? rec.max_stage : 0,
                account: account ? serializeAccount(account) : null
            });
        } catch {
            return sendJson(res, 400, { error: 'Gecersiz ilerleme istegi.' });
        }
    }

    if (pathname === '/api/leaderboard' && req.method === 'GET') {
        const tab = reqUrl.searchParams.get('tab') === 'campaign' ? 'campaign' : 'online';
        const playerId = reqUrl.searchParams.get('playerId') || '';
        const ranked = getRankedPlayers(tab);
        const top = ranked.slice(0, 15);
        const me = ranked.find(r => r.player_id === playerId) || null;
        return sendJson(res, 200, { tab, top, me });
    }

    let safePath = decodeURIComponent(pathname.split('?')[0]);
    if (safePath === '/' || safePath === '') {
        safePath = '/index.html';
    }
    const resolvedFile = path.resolve(PUBLIC_DIR, '.' + path.normalize(safePath));
    if (resolvedFile !== PUBLIC_DIR && !resolvedFile.startsWith(PUBLIC_DIR + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
    }

    fs.stat(resolvedFile, (err, stats) => {
        if (err || !stats.isFile()) {
            res.writeHead(404);
            res.end('Not Found');
            return;
        }
        const ext = path.extname(resolvedFile).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': mime });
        fs.createReadStream(resolvedFile).pipe(res);
    });
});

const wss = new WebSocket.Server({ server });

let waitingQuickPlayer = null;
const activeQuickLobbies = new Map();
const privateRooms = new Map();
const activeMatches = new Map();
const reconnectIndex = new Map();

// Periyodik temizlik (TTL): 20 dakikadan eski maçları/token'ları temizle
setInterval(() => {
    const now = Date.now();
    for (const [matchId, m] of activeMatches.entries()) {
        if (now - (m.lastActivityAt || now) > 20 * 60 * 1000) {
            destroyMatch(matchId);
        }
    }
}, 60 * 1000).unref();

function randomTheme() {
    const arr = ['cyber', 'desert', 'glacier'];
    return arr[Math.floor(Math.random() * arr.length)];
}

function randomWind() {
    return Math.floor(Math.random() * 11) - 5;
}

function safeSend(ws, obj) {
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(obj));
    }
}

function cleanupWaitingPlayer(ws) {
    if (waitingQuickPlayer && waitingQuickPlayer.ws === ws) {
        waitingQuickPlayer = null;
    }
    if (ws.quickLobbyId && activeQuickLobbies.has(ws.quickLobbyId)) {
        const lobby = activeQuickLobbies.get(ws.quickLobbyId);
        if (lobby.p1 && lobby.p1.ws === ws) lobby.p1 = null;
        if (lobby.p2 && lobby.p2.ws === ws) lobby.p2 = null;
        if (!lobby.p1 && !lobby.p2) {
            if (lobby.lobbyInterval) clearInterval(lobby.lobbyInterval);
            lobby.lobbyActive = false;
            activeQuickLobbies.delete(ws.quickLobbyId);
        } else if (lobby.lobbyActive) {
            broadcastLobbyState(lobby, true);
        }
        ws.quickLobbyId = null;
    }
}

function cleanupPrivateRoomForSocket(ws) {
    const code = ws.roomCode;
    if (!code || !privateRooms.has(code)) return;
    const room = privateRooms.get(code);
    if (room.p1 && room.p1.ws === ws) room.p1 = null;
    if (room.p2 && room.p2.ws === ws) room.p2 = null;
    if (!room.p1 && !room.p2) {
        if (room.lobbyInterval) clearInterval(room.lobbyInterval);
        privateRooms.delete(code);
    } else if (room.lobbyActive) {
        broadcastLobbyState(room, true);
    }
    ws.roomCode = null;
}

function createLobbyController(container, onBothReady) {
    container.lobbyActive = true;
    container.ready = { p1: false, p2: false };
    container.lobbyTimeLeft = 45;

    if (container.lobbyInterval) {
        clearInterval(container.lobbyInterval);
    }

    container.lobbyInterval = setInterval(() => {
        if (!container.lobbyActive) {
            clearInterval(container.lobbyInterval);
            return;
        }
        container.lobbyTimeLeft--;
        const p1Ws = container.p1 && container.p1.ws;
        const p2Ws = container.p2 && container.p2.ws;

        if (container.lobbyTimeLeft <= 0) {
            clearInterval(container.lobbyInterval);
            container.lobbyActive = false;
            if (!container.ready.p1 && p1Ws) {
                safeSend(p1Ws, { type: 'error', message: 'Hazir olma suresi doldu.' });
                if (container.p1) container.p1.inLobby = false;
            }
            if (!container.ready.p2 && p2Ws) {
                safeSend(p2Ws, { type: 'error', message: 'Hazir olma suresi doldu.' });
                if (container.p2) container.p2.inLobby = false;
            }
            return;
        }

        safeSend(p1Ws, { type: 'lobby_timer', timeLeft: container.lobbyTimeLeft });
        safeSend(p2Ws, { type: 'lobby_timer', timeLeft: container.lobbyTimeLeft });
    }, 1000);

    broadcastLobbyState(container, false);
    container.onBothReady = onBothReady;
}

function broadcastLobbyState(container, resetTimer = false) {
    if (!container || !container.lobbyActive) return;
    if (resetTimer) container.lobbyTimeLeft = 45;

    const p1Name = (container.p1 && container.p1.name) || 'Oyuncu 1';
    const p2Name = (container.p2 && container.p2.name) || 'Oyuncu 2';
    const p1Pid = (container.p1 && container.p1.playerId) || '';
    const p2Pid = (container.p2 && container.p2.playerId) || '';
    const p1Bio = sanitizeBio((container.p1 && container.p1.bio) || '');
    const p2Bio = sanitizeBio((container.p2 && container.p2.bio) || '');

    const payloadBase = {
        type: 'lobby_state',
        players: { p1: p1Name, p2: p2Name },
        playersMeta: {
            p1: { name: p1Name, playerId: p1Pid, bio: p1Bio },
            p2: { name: p2Name, playerId: p2Pid, bio: p2Bio }
        },
        ready: {
            p1: !!(container.ready && container.ready.p1),
            p2: !!(container.ready && container.ready.p2)
        },
        timeLeft: container.lobbyTimeLeft
    };

    if (container.p1 && container.p1.ws) {
        safeSend(container.p1.ws, { ...payloadBase, yourRole: 'p1' });
    }
    if (container.p2 && container.p2.ws) {
        safeSend(container.p2.ws, { ...payloadBase, yourRole: 'p2' });
    }
}

function startMatchFromParticipants(p1Client, p2Client, roomCode = '') {
    if (p1Client.lobbyInterval) {
        clearInterval(p1Client.lobbyInterval);
        p1Client.lobbyInterval = null;
    }
    p1Client.lobbyActive = false;
    p2Client.lobbyActive = false;
    p1Client.inLobby = false;
    p2Client.inLobby = false;

    const matchId = 'm_' + crypto.randomBytes(6).toString('hex');
    const p1Token = crypto.randomBytes(12).toString('hex');
    const p2Token = crypto.randomBytes(12).toString('hex');

    const matchState = {
        matchId,
        roomCode,
        theme: randomTheme(),
        seed1: Number((Math.random() * Math.PI * 2).toFixed(4)),
        seed2: Number((Math.random() * Math.PI * 2).toFixed(4)),
        wind: randomWind(),
        turn: 'p1',
        timeLeft: 20,
        lastActivityAt: Date.now(),
        timerInterval: null,
        rematchVotes: { p1: false, p2: false },
        scoredWinner: false,
        state: {
            p1: { invisibleTurns: 0, iceCooldown: 0, planeCooldown: 0, rage: 0, powerArmed: false },
            p2: { invisibleTurns: 0, iceCooldown: 0, planeCooldown: 0, rage: 0, powerArmed: false }
        },
        players: {
            p1: {
                role: 'p1',
                ws: p1Client.ws,
                name: p1Client.name,
                playerId: p1Client.playerId,
                bio: sanitizeBio(p1Client.bio || ''),
                token: p1Token,
                disconnectTimer: null
            },
            p2: {
                role: 'p2',
                ws: p2Client.ws,
                name: p2Client.name,
                playerId: p2Client.playerId,
                bio: sanitizeBio(p2Client.bio || ''),
                token: p2Token,
                disconnectTimer: null
            }
        }
    };

    p1Client.ws.matchId = matchId;
    p1Client.ws.matchRole = 'p1';
    p2Client.ws.matchId = matchId;
    p2Client.ws.matchRole = 'p2';

    reconnectIndex.set(p1Token, { matchId, role: 'p1' });
    reconnectIndex.set(p2Token, { matchId, role: 'p2' });
    activeMatches.set(matchId, matchState);

    const playersList = [
        { role: 'p1', name: p1Client.name, playerId: p1Client.playerId, bio: sanitizeBio(p1Client.bio || '') },
        { role: 'p2', name: p2Client.name, playerId: p2Client.playerId, bio: sanitizeBio(p2Client.bio || '') }
    ];

    safeSend(p1Client.ws, {
        type: 'match_start',
        roomId: matchId,
        reconnectToken: p1Token,
        yourRole: 'p1',
        theme: matchState.theme,
        seed1: matchState.seed1,
        seed2: matchState.seed2,
        wind: matchState.wind,
        players: playersList
    });

    safeSend(p2Client.ws, {
        type: 'match_start',
        roomId: matchId,
        reconnectToken: p2Token,
        yourRole: 'p2',
        theme: matchState.theme,
        seed1: matchState.seed1,
        seed2: matchState.seed2,
        wind: matchState.wind,
        players: playersList
    });

    startMatchTurnTimer(matchState);
}

function advanceMatchTurn(matchState, shooterRole) {
    if (!matchState || matchState.turn === 'ended') return;
    const nextRole = shooterRole === 'p1' ? 'p2' : 'p1';
    matchState.turn = nextRole;
    matchState.wind = randomWind();
    matchState.timeLeft = 20;
    matchState.lastActivityAt = Date.now();

    const nextPlayerState = matchState.state[nextRole];
    if (nextPlayerState.invisibleTurns > 0) nextPlayerState.invisibleTurns--;
    if (nextPlayerState.iceCooldown > 0) nextPlayerState.iceCooldown--;
    if (nextPlayerState.planeCooldown > 0) nextPlayerState.planeCooldown--;

    const crate = Math.random() < 0.45
        ? {
            id: Date.now() + Math.floor(Math.random() * 1000),
            x: Math.floor(260 + Math.random() * 680),
            kind: Math.random() < 0.5 ? 'heal' : 'energy'
        }
        : null;

    const payload = {
        type: 'next_turn',
        turn: nextRole,
        wind: matchState.wind,
        crate,
        state: {
            invisibleTurns: nextPlayerState.invisibleTurns,
            iceCooldown: nextPlayerState.iceCooldown,
            planeCooldown: nextPlayerState.planeCooldown
        },
        combat: {
            p1: { rage: matchState.state.p1.rage, powerArmed: matchState.state.p1.powerArmed },
            p2: { rage: matchState.state.p2.rage, powerArmed: matchState.state.p2.powerArmed }
        }
    };

    safeSend(matchState.players.p1.ws, payload);
    safeSend(matchState.players.p2.ws, payload);
    startMatchTurnTimer(matchState);
}

function startMatchTurnTimer(matchState) {
    if (matchState.timerInterval) {
        clearInterval(matchState.timerInterval);
    }
    if (matchState.turn === 'ended') return;
    matchState.timeLeft = 20;

    matchState.timerInterval = setInterval(() => {
        if (!activeMatches.has(matchState.matchId) || matchState.turn === 'ended') {
            clearInterval(matchState.timerInterval);
            return;
        }
        matchState.timeLeft--;
        const tMsg = { type: 'timer', timeLeft: Math.max(0, matchState.timeLeft) };
        safeSend(matchState.players.p1.ws, tMsg);
        safeSend(matchState.players.p2.ws, tMsg);

        if (matchState.timeLeft <= 0) {
            clearInterval(matchState.timerInterval);
            const timedOutRole = matchState.turn === 'animating' ? 'p1' : matchState.turn;
            advanceMatchTurn(matchState, timedOutRole);
        }
    }, 1000);
}

function destroyMatch(matchId) {
    const m = activeMatches.get(matchId);
    if (!m) return;
    if (m.timerInterval) clearInterval(m.timerInterval);
    if (m.players.p1.disconnectTimer) clearTimeout(m.players.p1.disconnectTimer);
    if (m.players.p2.disconnectTimer) clearTimeout(m.players.p2.disconnectTimer);
    reconnectIndex.delete(m.players.p1.token);
    reconnectIndex.delete(m.players.p2.token);
    activeMatches.delete(matchId);
}

wss.on('connection', (ws) => {
    ws._rateWindowStart = Date.now();
    ws._rateCount = 0;

    ws.on('message', async (raw) => {
        // Basit rate limit: saniyede en fazla 30 mesaj
        const now = Date.now();
        if (now - ws._rateWindowStart > 1000) {
            ws._rateWindowStart = now;
            ws._rateCount = 0;
        }
        ws._rateCount++;
        if (ws._rateCount > 30) return;

        let msg;
        try {
            msg = JSON.parse(String(raw));
        } catch {
            return;
        }

        if (msg.type === 'update_profile') {
            ws.playerName = String(msg.name || ws.playerName || 'Oyuncu').slice(0, 12);
            if (msg.playerId) ws.playerId = String(msg.playerId);
            if (typeof msg.bio === 'string') {
                ws.playerBio = sanitizeBio(msg.bio);
                if (ws.playerId) {
                    const rec = getOrCreatePlayerRecord(ws.playerId, ws.playerName);
                    if (rec) {
                        rec.bio = ws.playerBio;
                        rec.updated_at = Date.now();
                        await persistLeaderboardRow(rec);
                    }
                    const acc = Object.values(persistentState.accountsByUsername).find(a => a.player_id === ws.playerId);
                    if (acc) {
                        acc.bio = ws.playerBio;
                        acc.username = ws.playerName;
                        await persistAccountRow(acc);
                    }
                }
            }
            if (ws.matchId && activeMatches.has(ws.matchId)) {
                const m = activeMatches.get(ws.matchId);
                m.lastActivityAt = Date.now();
                if (m.players[ws.matchRole]) {
                    m.players[ws.matchRole].name = ws.playerName;
                    if (typeof msg.bio === 'string') m.players[ws.matchRole].bio = ws.playerBio;
                }
            }
            return;
        }

        if (msg.type === 'quick_match') {
            cleanupWaitingPlayer(ws);
            const name = String(msg.name || 'Oyuncu').slice(0, 12);
            const playerId = String(msg.playerId || '');
            const bio = sanitizeBio(msg.bio || (playerId && persistentState.players[playerId]?.bio) || '');
            ws.playerName = name;
            ws.playerId = playerId;
            ws.playerBio = bio;

            if (!waitingQuickPlayer || waitingQuickPlayer.ws === ws) {
                waitingQuickPlayer = {
                    ws,
                    name,
                    playerId,
                    bio,
                    ready: { p1: false, p2: false },
                    lobbyActive: false,
                    lobbyTimeLeft: 45,
                    lobbyInterval: null,
                    p1: null,
                    p2: null
                };
                safeSend(ws, { type: 'searching' });
            } else {
                const p1Client = {
                    ws: waitingQuickPlayer.ws,
                    name: waitingQuickPlayer.name,
                    playerId: waitingQuickPlayer.playerId,
                    bio: waitingQuickPlayer.bio
                };
                const p2Client = { ws, name, playerId, bio };

                const lobbyId = 'ql_' + crypto.randomBytes(6).toString('hex');
                const lobbyObj = waitingQuickPlayer;
                waitingQuickPlayer = null;
                lobbyObj.lobbyId = lobbyId;
                lobbyObj.p1 = p1Client;
                lobbyObj.p2 = p2Client;
                p1Client.ws.quickLobbyId = lobbyId;
                p2Client.ws.quickLobbyId = lobbyId;
                activeQuickLobbies.set(lobbyId, lobbyObj);

                createLobbyController(lobbyObj, () => {
                    if (lobbyObj.lobbyInterval) clearInterval(lobbyObj.lobbyInterval);
                    lobbyObj.lobbyActive = false;
                    activeQuickLobbies.delete(lobbyId);
                    p1Client.ws.quickLobbyId = null;
                    p2Client.ws.quickLobbyId = null;
                    startMatchFromParticipants(p1Client, p2Client, '');
                });
            }
            return;
        }

        if (msg.type === 'cancel_search') {
            cleanupWaitingPlayer(ws);
            cleanupPrivateRoomForSocket(ws);
            return;
        }

        if (msg.type === 'join_room') {
            const code = String(msg.room || '').trim().toUpperCase();
            if (!code) return;
            const name = String(msg.name || 'Oyuncu').slice(0, 12);
            const playerId = String(msg.playerId || '');
            const bio = sanitizeBio(msg.bio || (playerId && persistentState.players[playerId]?.bio) || '');
            ws.playerName = name;
            ws.playerId = playerId;
            ws.playerBio = bio;
            ws.roomCode = code;

            let room = privateRooms.get(code);
            if (!room) {
                room = {
                    code,
                    p1: { ws, name, playerId, bio },
                    p2: null,
                    ready: { p1: false, p2: false },
                    lobbyActive: false,
                    lobbyTimeLeft: 45,
                    lobbyInterval: null
                };
                privateRooms.set(code, room);
                safeSend(ws, { type: 'waiting_room', role: 'p1', room: code });
            } else if (!room.p1) {
                room.p1 = { ws, name, playerId, bio };
                if (room.p2) {
                    createLobbyController(room, () => {
                        startMatchFromParticipants(room.p1, room.p2, code);
                        privateRooms.delete(code);
                    });
                }
            } else if (!room.p2 && room.p1.ws !== ws) {
                room.p2 = { ws, name, playerId, bio };
                createLobbyController(room, () => {
                    startMatchFromParticipants(room.p1, room.p2, code);
                    privateRooms.delete(code);
                });
            } else {
                safeSend(ws, { type: 'error', message: 'Bu davet odasi dolu.' });
            }
            return;
        }

        if (msg.type === 'player_ready') {
            const isReady = !!msg.ready;
            const quickLobby = ws.quickLobbyId ? activeQuickLobbies.get(ws.quickLobbyId) : null;
            if (quickLobby && (quickLobby.p1?.ws === ws || quickLobby.p2?.ws === ws)) {
                const role = quickLobby.p1?.ws === ws ? 'p1' : 'p2';
                quickLobby.ready[role] = isReady;
                broadcastLobbyState(quickLobby, false);
                if (quickLobby.ready.p1 && quickLobby.ready.p2) {
                    const cb = quickLobby.onBothReady;
                    if (cb) cb();
                }
                return;
            }

            if (ws.roomCode && privateRooms.has(ws.roomCode)) {
                const room = privateRooms.get(ws.roomCode);
                if (room.p1?.ws === ws || room.p2?.ws === ws) {
                    const role = room.p1?.ws === ws ? 'p1' : 'p2';
                    room.ready[role] = isReady;
                    broadcastLobbyState(room, false);
                    if (room.ready.p1 && room.ready.p2) {
                        const p1c = room.p1;
                        const p2c = room.p2;
                        if (room.lobbyInterval) clearInterval(room.lobbyInterval);
                        room.lobbyActive = false;
                        privateRooms.delete(ws.roomCode);
                        startMatchFromParticipants(p1c, p2c, ws.roomCode);
                    }
                    return;
                }
            }
            return;
        }

        if (msg.type === 'reconnect_match') {
            const rec = reconnectIndex.get(msg.token);
            if (!rec) {
                safeSend(ws, { type: 'error', message: 'Yeniden baglanti suresi doldu.' });
                return;
            }
            const m = activeMatches.get(rec.matchId);
            if (!m) {
                safeSend(ws, { type: 'error', message: 'Mac sona erdi.' });
                return;
            }
            const pSlot = m.players[rec.role];
            if (pSlot.disconnectTimer) {
                clearTimeout(pSlot.disconnectTimer);
                pSlot.disconnectTimer = null;
            }
            pSlot.ws = ws;
            ws.matchId = m.matchId;
            ws.matchRole = rec.role;
            m.lastActivityAt = Date.now();
            safeSend(ws, {
                type: 'reconnected',
                turn: m.turn,
                wind: m.wind,
                timeLeft: m.timeLeft
            });
            const oppRole = rec.role === 'p1' ? 'p2' : 'p1';
            safeSend(m.players[oppRole].ws, { type: 'opponent_reconnected' });
            return;
        }

        if (!ws.matchId || !activeMatches.has(ws.matchId)) return;
        const m = activeMatches.get(ws.matchId);
        m.lastActivityAt = Date.now();
        const oppRole = ws.matchRole === 'p1' ? 'p2' : 'p1';
        const oppWs = m.players[oppRole] && m.players[oppRole].ws;

        if (msg.type === 'sync_move') {
            safeSend(oppWs, { ...msg, player: ws.matchRole });
        } else if (msg.type === 'activate_stealth') {
            m.state[ws.matchRole].invisibleTurns = 2;
            safeSend(oppWs, { type: 'activate_stealth', player: ws.matchRole, invisibleTurns: 2 });
        } else if (msg.type === 'activate_power') {
            m.state[ws.matchRole].rage = 0;
            m.state[ws.matchRole].powerArmed = true;
            safeSend(oppWs, { type: 'activate_power', player: ws.matchRole });
        } else if (msg.type === 'use_heal') {
            safeSend(oppWs, { type: 'use_heal', player: ws.matchRole });
        } else if (msg.type === 'fire') {
            m.turn = 'animating';
            if (msg.ammo === 'ice') m.state[ws.matchRole].iceCooldown = 3;
            if (msg.isPlane) m.state[ws.matchRole].planeCooldown = 3;
            if (msg.powerBoost) {
                m.state[ws.matchRole].powerArmed = true;
                m.state[ws.matchRole].rage = 0;
            } else {
                m.state[ws.matchRole].powerArmed = false;
            }
            safeSend(oppWs, { ...msg, shooter: ws.matchRole });
        } else if (msg.type === 'turn_resolved') {
            if (m.turn === 'animating') {
                advanceMatchTurn(m, ws.matchRole);
            }
        } else if (msg.type === 'crate_collected') {
            safeSend(oppWs, { ...msg, player: ws.matchRole });
        } else if (msg.type === 'match_end') {
            if (m.turn === 'ended') return;

            const validWinner = (msg.winnerRole === 'p1' || msg.winnerRole === 'p2') ? msg.winnerRole : null;
            if (m.timerInterval) {
                clearInterval(m.timerInterval);
                m.timerInterval = null;
            }
            m.turn = 'ended';

            let standing = null;
            if (!m.scoredWinner && validWinner && m.players[validWinner]) {
                m.scoredWinner = true;
                const loserRole = validWinner === 'p1' ? 'p2' : 'p1';
                const wPlayer = m.players[validWinner];
                const lPlayer = m.players[loserRole];
                standing = await recordMatchResult(wPlayer.playerId, wPlayer.name, lPlayer ? lPlayer.playerId : '');
            }

            for (const roleKey of ['p1', 'p2']) {
                const slotWs = m.players[roleKey] && m.players[roleKey].ws;
                const wonForSlot = validWinner ? (validWinner === roleKey) : null;
                safeSend(slotWs, {
                    type: 'match_end',
                    winnerRole: validWinner,
                    yourRole: roleKey,
                    youWon: wonForSlot,
                    outcome: wonForSlot === null ? 'draw' : (wonForSlot ? 'win' : 'lose'),
                    reason: msg.reason || 'ko',
                    standing
                });
            }

            if (standing && validWinner && m.players[validWinner]?.ws) {
                safeSend(m.players[validWinner].ws, {
                    type: 'leaderboard_updated',
                    winnerRole: validWinner,
                    standing
                });
            }
        } else if (msg.type === 'rematch_request') {
            m.rematchVotes[ws.matchRole] = true;
            if (m.rematchVotes.p1 && m.rematchVotes.p2) {
                m.rematchVotes = { p1: false, p2: false };
                m.scoredWinner = false;
                m.theme = randomTheme();
                m.seed1 = Number((Math.random() * Math.PI * 2).toFixed(4));
                m.seed2 = Number((Math.random() * Math.PI * 2).toFixed(4));
                m.wind = randomWind();
                m.turn = 'p1';
                m.state = {
                    p1: { invisibleTurns: 0, iceCooldown: 0, planeCooldown: 0, rage: 0, powerArmed: false },
                    p2: { invisibleTurns: 0, iceCooldown: 0, planeCooldown: 0, rage: 0, powerArmed: false }
                };
                const startPayload = {
                    type: 'rematch_start',
                    turn: m.turn,
                    theme: m.theme,
                    seed1: m.seed1,
                    seed2: m.seed2,
                    wind: m.wind
                };
                safeSend(m.players.p1.ws, startPayload);
                safeSend(m.players.p2.ws, startPayload);
                startMatchTurnTimer(m);
            } else {
                safeSend(oppWs, {
                    type: 'rematch_request',
                    fromRole: ws.matchRole,
                    prompt: 'accept_rematch',
                    message: 'Rakibin rövanş istiyor, kabul et!'
                });
            }
        }
    });

    ws.on('close', () => {
        cleanupWaitingPlayer(ws);
        cleanupPrivateRoomForSocket(ws);

        if (ws.matchId && activeMatches.has(ws.matchId)) {
            const m = activeMatches.get(ws.matchId);
            if (m.turn === 'ended') {
                destroyMatch(m.matchId);
                return;
            }
            const role = ws.matchRole;
            const oppRole = role === 'p1' ? 'p2' : 'p1';
            const slot = m.players[role];
            if (slot && slot.ws === ws) {
                slot.ws = null;
                safeSend(m.players[oppRole].ws, { type: 'opponent_reconnecting' });
                slot.disconnectTimer = setTimeout(() => {
                    if (activeMatches.has(m.matchId)) {
                        safeSend(m.players[oppRole].ws, { type: 'opponent_left' });
                        destroyMatch(m.matchId);
                    }
                }, 12000);
            }
        }
    });
});

loadPersistentState().then(() => {
    server.listen(PORT, () => {
        console.log(`STICK BLAST sunucusu http://localhost:${PORT} adresinde calisiyor.`);
    });
});