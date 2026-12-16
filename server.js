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

const HTML_CONTENT = `<!DOCTYPE html>
<html lang="tr">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
    <meta name="theme-color" content="#090d16">
    <meta name="mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
    <link rel="manifest" href="./manifest.webmanifest">
    <title>STICK BLAST</title>
    <style>
        :root {
            --bg-dark: #090d16;
            --panel-bg: #0f172a;
            --glass: rgba(15, 23, 42, 0.78);
            --panel-border: rgba(255, 255, 255, 0.14);
            --accent-blue: #38bdf8;
            --accent-red: #fb7185;
            --accent-gold: #fbbf24;
            --accent-green: #34d399;
            --accent-purple: #c084fc;
        }

        * {
            box-sizing: border-box;
            user-select: none;
            -webkit-user-select: none;
            touch-action: manipulation;
        }

        body, html {
            margin: 0;
            padding: 0;
            width: 100%;
            height: 100%;
            background-color: var(--bg-dark);
            color: #f8fafc;
            font-family: 'Inter', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            overflow: hidden;
        }

        #app {
            display: flex;
            flex-direction: column;
            width: 100%;
            height: 100%;
        }

        #pwa-install-btn {
            position: fixed;
            top: 8px;
            right: 10px;
            z-index: 120;
            display: none;
            align-items: center;
            gap: 5px;
            background: linear-gradient(135deg, #38bdf8, #0284c7);
            color: #ffffff;
            border: 1px solid rgba(255, 255, 255, 0.32);
            border-radius: 10px;
            padding: 6px 11px;
            font-size: 11px;
            font-weight: 900;
            box-shadow: 0 6px 18px rgba(2, 132, 199, 0.5);
            cursor: pointer;
        }

        #top-hud {
            flex-shrink: 0;
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 6px;
            padding: 7px 9px;
            background: var(--panel-bg);
            border-bottom: 1px solid var(--panel-border);
            z-index: 20;
        }

        .player-box {
            width: 38%;
            max-width: 235px;
            display: flex;
            flex-direction: column;
            gap: 4px;
        }

        .player-meta {
            display: flex;
            justify-content: space-between;
            align-items: center;
            font-size: 11.5px;
            font-weight: 900;
        }

        .p-name {
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            max-width: 68%;
        }

        .hp-badge {
            font-size: 11.5px;
            font-weight: 900;
            padding: 1px 6px;
            border-radius: 6px;
            background: rgba(255, 255, 255, 0.08);
            color: #22c55e;
            transition: color 0.25s ease, background 0.25s ease;
        }

        .hp-track {
            width: 100%;
            height: 11px;
            background: rgba(2, 6, 23, 0.85);
            border: 1px solid rgba(255, 255, 255, 0.16);
            border-radius: 99px;
            overflow: hidden;
            box-shadow: inset 0 1px 4px rgba(0, 0, 0, 0.65);
        }

        .hp-fill {
            height: 100%;
            border-radius: 99px;
            background: linear-gradient(90deg, #16a34a, #22c55e);
            box-shadow: 0 0 10px rgba(34, 197, 94, 0.55);
            transition: width 0.3s ease, background 0.3s ease, box-shadow 0.3s ease;
            width: 100%;
        }

        .top-center-actions {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 2px;
        }

        #conn-badge {
            font-size: 8.5px;
            font-weight: 800;
            letter-spacing: 0.4px;
            color: #94a3b8;
            white-space: nowrap;
        }

        .sys-btns {
            display: flex;
            gap: 4px;
        }

        .icon-btn {
            background: rgba(255,255,255,0.08);
            border: 1px solid var(--panel-border);
            color: #e2e8f0;
            border-radius: 8px;
            padding: 3px 7px;
            font-size: 11.5px;
            cursor: pointer;
            transition: opacity 0.2s ease, border-color 0.2s ease, background 0.2s ease;
        }

        .icon-btn.music-off {
            opacity: 0.48;
            border-color: rgba(251, 113, 133, 0.35);
            background: rgba(251, 113, 133, 0.1);
        }

        #arena-wrapper {
            flex: 1;
            position: relative;
            width: 100%;
            min-height: 0;
            background: #090d16;
        }

        canvas {
            display: block;
            width: 100%;
            height: 100%;
        }

        #env-pill {
            position: absolute;
            top: 8px;
            left: 50%;
            transform: translateX(-50%);
            background: var(--glass);
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            border: 1px solid rgba(255,255,255,0.18);
            border-radius: 15px;
            padding: 5px 14px 6px 14px;
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 2px;
            box-shadow: 0 8px 24px rgba(0,0,0,0.45);
            pointer-events: none;
            z-index: 15;
            min-width: 195px;
        }

        #stage-banner-tag {
            font-size: 9px;
            font-weight: 900;
            letter-spacing: 0.5px;
            color: #c084fc;
            display: none;
            white-space: nowrap;
        }

        #turn-text {
            font-size: 11px;
            font-weight: 900;
            letter-spacing: 0.7px;
            color: var(--accent-blue);
            text-transform: uppercase;
            white-space: nowrap;
        }

        #prev-wind-ghost {
            font-size: 9.5px;
            font-weight: 800;
            color: rgba(226, 232, 240, 0.48);
            letter-spacing: 0.3px;
            white-space: nowrap;
            display: none;
        }

        .env-bottom-row {
            display: flex;
            align-items: center;
            gap: 10px;
        }

        #wind-display {
            font-size: 13.5px;
            font-weight: 900;
            letter-spacing: 0.3px;
            color: #f8fafc;
            white-space: nowrap;
        }

        .env-divider {
            width: 1px;
            height: 15px;
            background: rgba(255,255,255,0.18);
        }

        #timer-display {
            font-size: 12.5px;
            font-weight: 900;
            color: var(--accent-gold);
            white-space: nowrap;
        }

        #timer-display.urgent {
            color: #fb7185;
            animation: urgentPulse 0.45s infinite alternate;
        }

        @keyframes urgentPulse {
            0% { transform: scale(1); }
            100% { transform: scale(1.14); }
        }

        #control-deck {
            flex-shrink: 0;
            background: var(--panel-bg);
            border-top: 1px solid var(--panel-border);
            padding: 7px 8px 10px 8px;
            display: flex;
            flex-direction: column;
            gap: 7px;
        }

        .speed-ruler-box {
            display: flex;
            flex-direction: column;
            gap: 2px;
        }

        .ruler-numbers {
            display: flex;
            justify-content: space-between;
            padding: 0 2px;
            font-size: 8.5px;
            font-weight: 800;
            color: rgba(226, 232, 240, 0.72);
            line-height: 1;
        }

        .ruler-numbers span:nth-child(even) {
            font-size: 9.5px;
            color: rgba(255, 255, 255, 0.9);
        }

        .power-wrapper {
            position: relative;
            width: 100%;
            height: 22px;
            background: #020617;
            border: 1px solid rgba(255,255,255,0.2);
            border-radius: 9px;
            overflow: hidden;
        }

        #ghost-power-fill {
            position: absolute;
            top: 0;
            bottom: 0;
            left: 0;
            width: 0%;
            background: rgba(56, 189, 248, 0.22);
            border-right: 2px dashed rgba(125, 211, 252, 0.78);
            display: none;
            z-index: 2;
            pointer-events: none;
        }

        #power-fill {
            position: relative;
            height: 100%;
            width: 0%;
            background: linear-gradient(90deg, #38bdf8, #fbbf24, #fb7185);
            border-radius: 8px;
            z-index: 3;
        }

        .ruler-ticks {
            position: absolute;
            inset: 0;
            display: flex;
            justify-content: space-between;
            align-items: flex-end;
            pointer-events: none;
            z-index: 4;
        }

        .ruler-tick {
            width: 1px;
            height: 36%;
            background: rgba(255, 255, 255, 0.14);
        }

        .ruler-tick.mid {
            height: 62%;
            background: rgba(255, 255, 255, 0.26);
        }

        .ruler-tick.major {
            width: 1.5px;
            height: 100%;
            background: rgba(255, 255, 255, 0.38);
        }

        #prev-power-badge {
            position: absolute;
            top: 2px;
            transform: translateX(-50%);
            font-size: 8px;
            font-weight: 900;
            color: rgba(224, 242, 254, 0.85);
            text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85);
            display: none;
            z-index: 5;
            pointer-events: none;
        }

        .groups-grid {
            display: grid;
            grid-template-columns: 0.88fr 1.12fr;
            gap: 6px;
        }

        .group-card {
            background: rgba(2, 6, 23, 0.58);
            border: 1px solid rgba(255,255,255,0.08);
            border-radius: 10px;
            padding: 5px 6px;
            display: flex;
            flex-direction: column;
            gap: 4px;
        }

        .group-title {
            font-size: 8.5px;
            font-weight: 800;
            letter-spacing: 0.5px;
            color: #94a3b8;
            text-transform: uppercase;
            padding-left: 2px;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }

        .chip-row-2 {
            display: grid;
            grid-template-columns: repeat(2, 1fr);
            gap: 4px;
        }

        .chip-row-3 {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 4px;
        }

        .chip {
            background: rgba(30, 41, 59, 0.92);
            border: 1px solid var(--panel-border);
            color: #e2e8f0;
            padding: 5px 3px;
            border-radius: 7px;
            font-size: 9px;
            font-weight: 700;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            text-align: center;
            cursor: pointer;
        }

        .chip.ammo-digger-active {
            background: rgba(192, 132, 252, 0.25);
            border-color: var(--accent-purple);
            color: #f3e8ff;
        }

        .chip.ammo-ice-active {
            background: rgba(56, 189, 248, 0.25);
            border-color: var(--accent-blue);
            color: #e0f2fe;
        }

        .chip.active {
            background: rgba(52, 211, 153, 0.24);
            border-color: var(--accent-green);
            color: #ffffff;
        }

        .chip.heal-chip {
            background: rgba(16, 185, 129, 0.18);
            border-color: rgba(52, 211, 153, 0.45);
            color: #6ee7b7;
        }

        .chip:disabled {
            opacity: 0.32;
            pointer-events: none;
        }

        .bottom-controls {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 5px;
            width: 100%;
        }

        .dpad {
            display: grid;
            grid-template-columns: repeat(3, 42px);
            grid-template-rows: repeat(2, 38px);
            gap: 4px;
            flex-shrink: 0;
        }

        .pad-btn {
            background: #1e293b;
            border: 1px solid rgba(255,255,255,0.14);
            color: #f8fafc;
            border-radius: 10px;
            font-size: 14px;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
        }

        .pad-btn:active {
            background: rgba(56, 189, 248, 0.35);
            border-color: var(--accent-blue);
            transform: scale(0.94);
        }

        #btn-up { grid-column: 2; grid-row: 1; }
        #btn-left { grid-column: 1; grid-row: 2; }
        #btn-down { grid-column: 2; grid-row: 2; }
        #btn-right { grid-column: 3; grid-row: 2; }

        .angle-dial-box {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 2px;
            flex-shrink: 0;
        }

        #angle-canvas {
            width: 64px;
            height: 64px;
            border-radius: 50%;
            background: radial-gradient(circle, #0f172a 60%, #020617 100%);
            border: 1.5px solid rgba(255,255,255,0.18);
            box-shadow: inset 0 0 10px rgba(0,0,0,0.6);
        }

        .dial-sub {
            font-size: 9px;
            font-weight: 800;
            color: #cbd5e1;
            display: flex;
            align-items: center;
            gap: 4px;
        }

        .fuel-bar-track {
            width: 66px;
            height: 6px;
            background: rgba(255, 255, 255, 0.12);
            border-radius: 99px;
            overflow: hidden;
            border: 1px solid rgba(255, 255, 255, 0.1);
        }

        #fuel-bar-fill {
            height: 100%;
            width: 100%;
            background: #34d399;
            border-radius: 99px;
            transition: width 0.12s linear, background-color 0.2s ease;
        }

        .fire-cluster {
            display: flex;
            align-items: center;
            gap: 6px;
            flex-shrink: 0;
        }

        .power-side-btn {
            background: rgba(251, 191, 36, 0.12);
            border: 1.5px solid rgba(251, 191, 36, 0.4);
            color: #fde68a;
            border-radius: 12px;
            padding: 8px 7px;
            font-size: 9.5px;
            font-weight: 900;
            line-height: 1.15;
            text-align: center;
            cursor: pointer;
            transition: transform 0.15s ease, background 0.2s ease;
        }

        .power-side-btn.ready {
            background: linear-gradient(135deg, #f59e0b 0%, #ef4444 100%);
            border: 2px solid #ffffff;
            color: #ffffff;
            text-shadow: 0 1px 4px rgba(0, 0, 0, 0.65);
            animation: powerBeacon 0.55s infinite alternate;
        }

        .power-side-btn.armed {
            background: linear-gradient(135deg, #fde047 0%, #f97316 100%);
            border: 2px solid #ffffff;
            color: #090d16;
            box-shadow: 0 0 22px #fbbf24, 0 0 38px rgba(244, 63, 94, 0.9);
            animation: powerArmedFlash 0.35s infinite alternate;
        }

        .power-side-btn:disabled {
            opacity: 0.3;
            pointer-events: none;
            animation: none;
        }

        @keyframes powerBeacon {
            0% { transform: scale(0.97); filter: brightness(0.92); box-shadow: 0 0 8px rgba(251, 191, 36, 0.65); }
            100% { transform: scale(1.1); filter: brightness(1.32); box-shadow: 0 0 20px #fbbf24, 0 0 34px rgba(244, 63, 94, 0.95); }
        }

        @keyframes powerArmedFlash {
            0% { transform: scale(1.02); filter: brightness(1); }
            100% { transform: scale(1.12); filter: brightness(1.35); }
        }

        .fire-wrap {
            position: relative;
            width: 82px;
            height: 82px;
            display: flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }

        #rage-ring {
            position: absolute;
            inset: 0;
            border-radius: 50%;
            background: conic-gradient(
                #fb923c 0deg,
                #f43f5e var(--rage-deg, 0deg),
                rgba(255, 255, 255, 0.1) var(--rage-deg, 0deg) 360deg
            );
            -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 6px), #000 calc(100% - 5.5px));
            mask: radial-gradient(farthest-side, transparent calc(100% - 6px), #000 calc(100% - 5.5px));
            pointer-events: none;
        }

        #fire-btn {
            position: relative;
            z-index: 2;
            width: 68px;
            height: 68px;
            border-radius: 50%;
            background: linear-gradient(135deg, #f43f5e 0%, #be123c 100%);
            border: 2px solid rgba(255, 255, 255, 0.32);
            color: white;
            font-weight: 900;
            font-size: 12px;
            letter-spacing: 0.8px;
            box-shadow: 0 5px 16px rgba(244, 63, 94, 0.45);
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            line-height: 1.1;
            cursor: pointer;
        }

        #fire-btn:active {
            transform: scale(0.93);
        }

        #rage-sub-label {
            font-size: 7.5px;
            font-weight: 800;
            color: #fde68a;
            margin-top: 2px;
        }

        .quick-modal {
            display: none;
            position: fixed;
            inset: 0;
            background: rgba(9, 13, 22, 0.55);
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            z-index: 95;
            align-items: center;
            justify-content: center;
            padding: 20px;
        }

        .quick-card {
            position: relative;
            background: rgba(15, 23, 42, 0.88);
            border: 1px solid rgba(255, 255, 255, 0.18);
            border-radius: 20px;
            padding: 22px 20px 20px 20px;
            width: 100%;
            max-width: 320px;
            display: flex;
            flex-direction: column;
            gap: 12px;
            text-align: center;
            box-shadow: 0 18px 40px rgba(0, 0, 0, 0.55);
        }

        .close-x-btn {
            position: absolute;
            top: 10px;
            right: 12px;
            background: rgba(255, 255, 255, 0.08);
            border: 1px solid rgba(255, 255, 255, 0.16);
            color: #f8fafc;
            width: 30px;
            height: 30px;
            border-radius: 9px;
            font-size: 14px;
            font-weight: 900;
            cursor: pointer;
        }

        .overlay-modal {
            display: none;
            position: fixed;
            inset: 0;
            background: rgba(6, 10, 19, 0.9);
            backdrop-filter: blur(12px);
            z-index: 100;
            align-items: center;
            justify-content: center;
            padding: 16px;
            overflow-y: auto;
        }

        .stage-modal {
            display: none;
            position: fixed;
            inset: 0;
            background: rgba(6, 10, 19, 0.86);
            backdrop-filter: blur(12px);
            z-index: 112;
            align-items: center;
            justify-content: center;
            padding: 16px;
        }

        .stage-card {
            position: relative;
            background: #0f172a;
            border: 1px solid rgba(192, 132, 252, 0.42);
            border-radius: 22px;
            padding: 20px 16px;
            width: 100%;
            max-width: 400px;
            max-height: 86vh;
            display: flex;
            flex-direction: column;
            gap: 10px;
            box-shadow: 0 24px 60px rgba(0, 0, 0, 0.78);
        }

        .stage-grid {
            display: grid;
            grid-template-columns: repeat(5, 1fr);
            gap: 6px;
            overflow-y: auto;
            max-height: 320px;
            padding-right: 2px;
        }

        .stage-tile {
            background: rgba(2, 6, 23, 0.8);
            border: 1px solid rgba(255, 255, 255, 0.14);
            color: #e2e8f0;
            border-radius: 10px;
            padding: 8px 4px;
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 2px;
            font-size: 11px;
            font-weight: 900;
            cursor: pointer;
        }

        .stage-tile.cleared {
            border-color: rgba(52, 211, 153, 0.55);
            background: rgba(16, 185, 129, 0.16);
            color: #6ee7b7;
        }

        .stage-tile.current {
            border-color: #c084fc;
            background: rgba(192, 132, 252, 0.24);
            color: #ffffff;
            box-shadow: 0 0 12px rgba(192, 132, 252, 0.4);
        }

        .stage-tile.boss {
            border-color: rgba(251, 191, 36, 0.55);
        }

        .stage-tile.locked {
            opacity: 0.35;
            pointer-events: none;
        }

        .leaderboard-modal {
            display: none;
            position: fixed;
            inset: 0;
            background: rgba(6, 10, 19, 0.78);
            backdrop-filter: blur(10px);
            z-index: 115;
            align-items: center;
            justify-content: center;
            padding: 16px;
        }

        .leaderboard-card {
            position: relative;
            background: #0f172a;
            border: 1px solid rgba(251, 191, 36, 0.35);
            border-radius: 22px;
            padding: 20px 16px;
            width: 100%;
            max-width: 390px;
            max-height: 86vh;
            display: flex;
            flex-direction: column;
            gap: 11px;
            box-shadow: 0 24px 60px rgba(0, 0, 0, 0.75);
        }

        .lb-tabs {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 6px;
        }

        .lb-tab-btn {
            background: rgba(2, 6, 23, 0.75);
            border: 1px solid rgba(255, 255, 255, 0.14);
            color: #94a3b8;
            border-radius: 10px;
            padding: 8px 6px;
            font-size: 11px;
            font-weight: 900;
            cursor: pointer;
        }

        .lb-tab-btn.active {
            background: rgba(251, 191, 36, 0.2);
            border-color: rgba(251, 191, 36, 0.6);
            color: #fde68a;
        }

        .lb-list {
            display: flex;
            flex-direction: column;
            gap: 6px;
            overflow-y: auto;
            max-height: 290px;
            padding-right: 2px;
        }

        .lb-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            background: rgba(2, 6, 23, 0.72);
            border: 1px solid rgba(255, 255, 255, 0.08);
            border-radius: 11px;
            padding: 8px 10px;
            font-size: 12px;
            font-weight: 800;
        }

        .lb-row.me {
            border-color: rgba(56, 189, 248, 0.65);
            background: rgba(56, 189, 248, 0.14);
        }

        .lb-rank {
            width: 24px;
            text-align: center;
            color: #fbbf24;
            font-weight: 900;
        }

        .lb-name {
            flex: 1;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            text-align: left;
        }

        .lb-metrics {
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 11px;
            white-space: nowrap;
        }

        .gameover-transparent-modal {
            display: none;
            position: fixed;
            inset: 0;
            background: rgba(6, 10, 19, 0.42);
            backdrop-filter: blur(5px);
            -webkit-backdrop-filter: blur(5px);
            z-index: 105;
            align-items: center;
            justify-content: center;
            padding: 16px;
            animation: backdropReveal 0.45s ease forwards;
        }

        .gameover-glass-card {
            background: rgba(15, 23, 42, 0.86);
            border: 1px solid rgba(255, 255, 255, 0.24);
            border-radius: 22px;
            padding: 20px 18px;
            width: 100%;
            max-width: 370px;
            display: flex;
            flex-direction: column;
            gap: 10px;
            text-align: center;
            box-shadow: 0 24px 60px rgba(0, 0, 0, 0.72), 0 0 36px rgba(251, 191, 36, 0.22);
            animation: victoryCardEntrance 0.55s cubic-bezier(0.16, 1, 0.3, 1) forwards;
        }

        @keyframes backdropReveal {
            from { opacity: 0; backdrop-filter: blur(0px); }
            to { opacity: 1; backdrop-filter: blur(5px); }
        }

        @keyframes victoryCardEntrance {
            0% { opacity: 0; transform: scale(0.72) translateY(34px); filter: brightness(1.6); }
            65% { opacity: 1; transform: scale(1.03) translateY(-4px); filter: brightness(1.12); }
            100% { opacity: 1; transform: scale(1) translateY(0); filter: brightness(1); }
        }

        .stats-grid {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 8px;
        }

        .stat-box {
            background: rgba(2, 6, 23, 0.65);
            border: 1px solid rgba(255, 255, 255, 0.1);
            border-radius: 12px;
            padding: 8px 6px;
            display: flex;
            flex-direction: column;
            gap: 2px;
        }

        .stat-label {
            font-size: 9px;
            font-weight: 800;
            color: #94a3b8;
            text-transform: uppercase;
        }

        .stat-value {
            font-size: 14px;
            font-weight: 900;
            color: #f8fafc;
        }

        .share-row-2 {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 8px;
        }

        .share-btn {
            padding: 11px 10px;
            font-size: 12px;
            font-weight: 800;
            background: linear-gradient(135deg, #f43f5e, #e11d48);
            color: #ffffff;
            border: none;
            border-radius: 12px;
            cursor: pointer;
            box-shadow: 0 6px 18px rgba(244, 63, 94, 0.35);
        }

        .challenge-btn {
            padding: 11px 10px;
            font-size: 12px;
            font-weight: 800;
            background: linear-gradient(135deg, #8b5cf6, #6d28d9);
            color: #ffffff;
            border: none;
            border-radius: 12px;
            cursor: pointer;
        }

        .rematch-btn {
            padding: 12px 14px;
            font-size: 13px;
            font-weight: 900;
            background: linear-gradient(135deg, #10b981, #059669);
            color: #ffffff;
            border: none;
            border-radius: 12px;
            cursor: pointer;
        }

        .share-feedback {
            font-size: 11px;
            font-weight: 700;
            color: #fde68a;
            min-height: 15px;
        }

        .modal-card {
            background: #0f172a;
            border: 1px solid var(--panel-border);
            border-radius: 22px;
            padding: 18px;
            width: 100%;
            max-width: 375px;
            display: flex;
            flex-direction: column;
            gap: 9px;
            text-align: center;
        }

        .modal-card h1 {
            margin: 0;
            font-size: 23px;
            font-weight: 900;
            letter-spacing: 1px;
            background: linear-gradient(90deg, #38bdf8, #fb7185);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
        }

        .auth-strip {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 6px;
            background: rgba(2, 6, 23, 0.72);
            border: 1px solid rgba(255, 255, 255, 0.11);
            border-radius: 12px;
            padding: 7px 10px;
            font-size: 11px;
            font-weight: 800;
        }

        .auth-panel {
            display: none;
            flex-direction: column;
            gap: 8px;
            background: rgba(2, 6, 23, 0.85);
            border: 1px solid rgba(56, 189, 248, 0.35);
            border-radius: 14px;
            padding: 11px;
        }

        .auth-tabs {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 6px;
        }

        .auth-tab {
            padding: 7px;
            font-size: 11px;
            font-weight: 900;
            border-radius: 9px;
            border: 1px solid rgba(255, 255, 255, 0.14);
            background: rgba(15, 23, 42, 0.8);
            color: #94a3b8;
            cursor: pointer;
        }

        .auth-tab.active {
            background: rgba(56, 189, 248, 0.22);
            border-color: #38bdf8;
            color: #ffffff;
        }

        .auth-input, #nick-input, #join-code-input {
            width: 100%;
            background: #020617;
            border: 1px solid rgba(255,255,255,0.18);
            color: #fff;
            padding: 9px 11px;
            border-radius: 11px;
            font-size: 13px;
            font-weight: 700;
            text-align: center;
            outline: none;
        }

        .room-actions-row {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 7px;
        }

        .visibility-toggle-row {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 6px;
        }

        .vis-btn {
            padding: 7px 8px;
            font-size: 11px;
            font-weight: 800;
            border-radius: 9px;
            border: 1px solid rgba(255, 255, 255, 0.14);
            background: rgba(15, 23, 42, 0.85);
            color: #cbd5e1;
            cursor: pointer;
        }

        .vis-btn.selected {
            background: rgba(52, 211, 153, 0.22);
            border-color: #34d399;
            color: #ffffff;
        }

        .join-room-panel {
            display: none;
            flex-direction: column;
            gap: 8px;
            background: rgba(2, 6, 23, 0.78);
            border: 1px solid rgba(56, 189, 248, 0.35);
            border-radius: 14px;
            padding: 10px;
            text-align: left;
        }

        .join-code-row {
            display: flex;
            gap: 6px;
        }

        #join-code-input {
            width: auto;
            flex: 1;
            text-transform: uppercase;
            letter-spacing: 2px;
        }

        .open-rooms-list {
            display: flex;
            flex-direction: column;
            gap: 5px;
            max-height: 125px;
            overflow-y: auto;
        }

        .open-room-item {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 8px;
            background: rgba(15, 23, 42, 0.9);
            border: 1px solid rgba(255, 255, 255, 0.12);
            border-radius: 9px;
            padding: 6px 8px;
            font-size: 11px;
            font-weight: 800;
        }

        .room-badge-public {
            font-size: 9px;
            font-weight: 900;
            color: #34d399;
            background: rgba(16, 185, 129, 0.16);
            border: 1px solid rgba(52, 211, 153, 0.4);
            border-radius: 99px;
            padding: 2px 7px;
        }

        .room-badge-private {
            font-size: 9px;
            font-weight: 900;
            color: #fbbf24;
            background: rgba(245, 158, 11, 0.16);
            border: 1px solid rgba(251, 191, 36, 0.4);
            border-radius: 99px;
            padding: 2px 7px;
        }

        .dance-lobby-panel {
            display: none;
            flex-direction: column;
            gap: 9px;
            background: rgba(2, 6, 23, 0.76);
            border: 1px solid rgba(56, 189, 248, 0.35);
            border-radius: 15px;
            padding: 11px;
        }

        #dance-lobby-canvas {
            width: 100%;
            height: 108px;
            border-radius: 11px;
            background: linear-gradient(180deg, #070d1b 0%, #16233d 100%);
            border: 1px solid rgba(255, 255, 255, 0.1);
            display: block;
        }

        .invite-share-card {
            display: none;
            flex-direction: column;
            gap: 6px;
            background: rgba(15, 23, 42, 0.92);
            border: 1px dashed rgba(251, 191, 36, 0.55);
            border-radius: 12px;
            padding: 9px;
        }

        .invite-code-display {
            font-size: 20px;
            font-weight: 900;
            letter-spacing: 4px;
            color: #fbbf24;
        }

        .invite-link-preview {
            font-size: 10px;
            color: #cbd5e1;
            word-break: break-all;
            background: rgba(2, 6, 23, 0.75);
            border-radius: 7px;
            padding: 5px 7px;
        }

        .bot-warmup-box {
            display: none;
            flex-direction: column;
            gap: 6px;
            background: rgba(245, 158, 11, 0.14);
            border: 1px solid rgba(251, 191, 36, 0.45);
            border-radius: 11px;
            padding: 8px;
            font-size: 11px;
            color: #fde68a;
        }

        .lobby-box {
            display: none;
            flex-direction: column;
            gap: 10px;
            background: rgba(2, 6, 23, 0.72);
            border: 1px solid rgba(56, 189, 248, 0.35);
            border-radius: 14px;
            padding: 12px;
        }

        .lobby-top-row {
            display: flex;
            justify-content: space-between;
            align-items: center;
            font-size: 11px;
            font-weight: 900;
        }

        .lobby-players {
            display: grid;
            grid-template-columns: 1fr auto 1fr;
            align-items: center;
            gap: 6px;
            font-size: 12px;
            font-weight: 800;
        }

        .lobby-slot {
            background: rgba(15, 23, 42, 0.9);
            border: 1px solid rgba(255, 255, 255, 0.12);
            border-radius: 10px;
            padding: 8px 6px;
            display: flex;
            flex-direction: column;
            gap: 3px;
        }

        .lobby-status-tag {
            font-size: 10px;
            font-weight: 900;
            color: #fbbf24;
        }

        .lobby-status-tag.ready {
            color: #34d399;
        }

        .btn-stack {
            display: flex;
            flex-direction: column;
            gap: 7px;
        }

        .primary-btn {
            padding: 10px 13px;
            font-size: 12.5px;
            font-weight: 800;
            background: linear-gradient(135deg, #38bdf8, #0284c7);
            color: white;
            border: none;
            border-radius: 12px;
            cursor: pointer;
        }

        .campaign-btn {
            padding: 10px 13px;
            font-size: 12.5px;
            font-weight: 900;
            background: linear-gradient(135deg, #a855f7, #7c3aed);
            color: white;
            border: 1px solid rgba(255, 255, 255, 0.22);
            border-radius: 12px;
            cursor: pointer;
            box-shadow: 0 6px 18px rgba(124, 58, 237, 0.35);
        }

        .invite-btn {
            padding: 10px 12px;
            font-size: 12px;
            font-weight: 800;
            background: linear-gradient(135deg, #10b981, #059669);
            color: white;
            border: none;
            border-radius: 12px;
            cursor: pointer;
        }

        .invite-btn.cancel-ready {
            background: linear-gradient(135deg, #f59e0b, #d97706);
        }

        .lb-open-btn {
            padding: 9px 13px;
            font-size: 12px;
            font-weight: 800;
            background: linear-gradient(135deg, rgba(251, 191, 36, 0.2), rgba(245, 158, 11, 0.12));
            color: #fde68a;
            border: 1px solid rgba(251, 191, 36, 0.42);
            border-radius: 12px;
            cursor: pointer;
        }

        .secondary-btn {
            padding: 9px 12px;
            font-size: 12px;
            font-weight: 700;
            background: rgba(255,255,255,0.07);
            color: #e2e8f0;
            border: 1px solid var(--panel-border);
            border-radius: 12px;
            cursor: pointer;
        }

        #status-msg {
            font-size: 11px;
            color: var(--accent-gold);
            min-height: 15px;
            font-weight: 700;
        }

        #vs-countdown-overlay {
            display: none;
            position: fixed;
            inset: 0;
            background: rgba(2, 6, 23, 0.72);
            backdrop-filter: blur(5px);
            z-index: 118;
            align-items: center;
            justify-content: center;
            flex-direction: column;
            gap: 6px;
            pointer-events: none;
        }

        #vs-countdown-banner {
            font-size: 16px;
            font-weight: 900;
            color: #fbbf24;
            letter-spacing: 0.6px;
        }

        #vs-countdown-digit {
            font-size: 56px;
            font-weight: 900;
            color: #ffffff;
            text-shadow: 0 0 28px rgba(56, 189, 248, 0.85);
        }
    </style>
</head>
<body>

<button id="pwa-install-btn" onclick="triggerInstallPrompt()">📲 Uygulamayı İndir</button>

<div id="vs-countdown-overlay">
    <div id="vs-countdown-banner">DÜELLO BAŞLIYOR</div>
    <div id="vs-countdown-digit">3</div>
</div>

<div id="app">
    <div id="top-hud">
        <div class="player-box">
            <div class="player-meta">
                <span class="p-name" style="color:var(--accent-blue);" id="p1-label">P1</span>
                <span class="hp-badge" id="p1-hp-val">100 HP</span>
            </div>
            <div class="hp-track"><div id="p1-hp-fill" class="hp-fill"></div></div>
        </div>

        <div class="top-center-actions">
            <div id="conn-badge">ARENA</div>
            <div class="sys-btns">
                <button class="icon-btn" id="sound-btn" onclick="toggleSound()" title="Ses Efektleri">🔊</button>
                <button class="icon-btn" id="music-btn" onclick="toggleMusic()" title="Fon Müziği">🎵</button>
                <button class="icon-btn" onclick="playSfx('ui_primary'); toggleQuickMenu(true)" title="Menü">☰</button>
            </div>
        </div>

        <div class="player-box">
            <div class="player-meta">
                <span class="hp-badge" id="p2-hp-val">100 HP</span>
                <span class="p-name" style="color:var(--accent-red);" id="p2-label">P2</span>
            </div>
            <div class="hp-track"><div id="p2-hp-fill" class="hp-fill"></div></div>
        </div>
    </div>

    <div id="arena-wrapper">
        <div id="env-pill">
            <div id="stage-banner-tag">BÖLÜM 1/50</div>
            <div id="turn-text">HAZIR</div>
            <div id="prev-wind-ghost">Önceki Rüzgar: 0</div>
            <div class="env-bottom-row">
                <span id="wind-display">Rüzgar: 0</span>
                <div class="env-divider"></div>
                <span id="timer-display">20s</span>
            </div>
        </div>
        <canvas id="canvas"></canvas>
    </div>

    <div id="control-deck">
        <div class="speed-ruler-box">
            <div class="ruler-numbers">
                <span>0</span><span>10</span><span>20</span><span>30</span><span>40</span><span>50</span><span>60</span><span>70</span><span>80</span><span>90</span><span>100</span>
            </div>
            <div class="power-wrapper">
                <div class="ruler-ticks" id="ruler-ticks"></div>
                <div id="ghost-power-fill"></div>
                <div id="prev-power-badge">ÖNCEKİ 0</div>
                <div id="power-fill"></div>
            </div>
        </div>

        <div class="groups-grid">
            <div class="group-card">
                <div class="group-title">ÖZEL MÜHİMMAT</div>
                <div class="chip-row-2">
                    <button class="chip" id="ammo-digger" onclick="toggleSpecialAmmo('digger')">⛏️ Kazıcı</button>
                    <button class="chip" id="ammo-ice" onclick="toggleSpecialAmmo('ice')">❄️ Buz (3T)</button>
                </div>
            </div>

            <div class="group-card">
                <div class="group-title">YETENEKLER</div>
                <div class="chip-row-3">
                    <button class="chip" id="sk-plane" onclick="togglePlaneSkill()">✈️ Uçak (3T)</button>
                    <button class="chip" id="sk-stealth" onclick="activateStealth()">👻 Görünmez</button>
                    <button class="chip heal-chip" id="sk-heal" onclick="useHeal()">✚ +25 Can</button>
                </div>
            </div>
        </div>

        <div class="bottom-controls">
            <div class="dpad">
                <button class="pad-btn" id="btn-up">▲</button>
                <button class="pad-btn" id="btn-left">◀</button>
                <button class="pad-btn" id="btn-down">▼</button>
                <button class="pad-btn" id="btn-right">▶</button>
            </div>

            <div class="angle-dial-box">
                <canvas id="angle-canvas" width="128" height="128"></canvas>
                <div class="dial-sub">ENERJİ <span id="fuel-val" style="color:#34d399;">100%</span></div>
                <div class="fuel-bar-track">
                    <div id="fuel-bar-fill"></div>
                </div>
            </div>

            <div class="fire-cluster">
                <button class="power-side-btn" id="power-trigger-btn" onclick="activatePowerBoost()" disabled>
                    🔥<br>POWER<br><span id="power-btn-pct">0%</span>
                </button>
                <div class="fire-wrap">
                    <div id="rage-ring"></div>
                    <button id="fire-btn">
                        <span>ATEŞ</span>
                        <span id="rage-sub-label">KIZGIN 0%</span>
                    </button>
                </div>
            </div>
        </div>
    </div>

    <div class="quick-modal" id="quick-menu-modal">
        <div class="quick-card">
            <button class="close-x-btn" onclick="playSfx('ui_back'); toggleQuickMenu(false)">✕</button>
            <h2 style="margin:0; font-size:17px; font-weight:900; color:#38bdf8;">OYUN MENÜSÜ</h2>
            <p style="margin:0; font-size:12px; color:#cbd5e1;">Online maç arka planda aktif kalır.</p>
            <button class="primary-btn" onclick="playSfx('ui_primary'); toggleQuickMenu(false)">▶ Oyuna Devam Et</button>
            <button class="campaign-btn" onclick="playSfx('ui_primary'); toggleQuickMenu(false); openStageSelect()">🐉 50 Bölüm Haritası</button>
            <button class="lb-open-btn" onclick="playSfx('ui_primary'); openLeaderboard()">🏆 Liderlik Tablosu</button>
            <button class="secondary-btn" onclick="playSfx('ui_back'); exitToMainMenu()">🏠 Ana Menüye Dön</button>
        </div>
    </div>

    <div class="overlay-modal" id="menu-modal" style="display:flex;">
        <div class="modal-card">
            <h1>STICK BLAST</h1>

            <div class="auth-strip" id="auth-strip">
                <span id="auth-badge-text" style="color:#cbd5e1;">👤 Misafir Modu</span>
                <button type="button" class="icon-btn" id="auth-open-btn" onclick="playSfx('ui_primary'); toggleAuthPanel(true)">🔐 Giriş / Kayıt</button>
            </div>

            <div class="auth-panel" id="auth-panel">
                <div class="auth-tabs">
                    <button type="button" class="auth-tab active" id="tab-login" onclick="switchAuthTab('login')">Giriş Yap</button>
                    <button type="button" class="auth-tab" id="tab-register" onclick="switchAuthTab('register')">Üye Ol</button>
                </div>
                <input type="text" class="auth-input" id="auth-username" placeholder="Kullanıcı Adı (en az 3 harf)" maxlength="12">
                <input type="password" class="auth-input" id="auth-password" placeholder="Şifre (en az 4 karakter)" maxlength="32">
                <div style="display:grid; grid-template-columns:1fr auto; gap:6px;">
                    <button type="button" class="primary-btn" style="padding:8px 10px;" id="auth-submit-btn" onclick="submitAuthForm()">Giriş Yap</button>
                    <button type="button" class="secondary-btn" style="padding:8px 10px;" onclick="toggleAuthPanel(false)">✕</button>
                </div>
                <div id="auth-feedback" style="font-size:10.5px; font-weight:700; color:#fbbf24; min-height:14px;"></div>
            </div>

            <input type="text" id="nick-input" placeholder="Takma Adın (Nickname)" maxlength="12">
            <div id="status-msg"></div>

            <div class="join-room-panel" id="join-room-panel">
                <div style="display:flex; justify-content:space-between; align-items:center;">
                    <span style="font-size:11px; font-weight:900; color:#38bdf8;">ODAYA GİR</span>
                    <button type="button" class="icon-btn" onclick="closeJoinRoomPanel()">✕</button>
                </div>
                <div class="join-code-row">
                    <input type="text" id="join-code-input" placeholder="Oda kodu (Örn: A7K9M)" maxlength="6">
                    <button type="button" class="secondary-btn" style="padding:8px 9px;" onclick="pasteJoinCode()">📋</button>
                    <button type="button" class="primary-btn" style="padding:8px 12px;" onclick="playSfx('ui_primary'); joinByCodeInput()">Gir</button>
                </div>
                <div style="font-size:10px; font-weight:800; color:#94a3b8;">AÇIK ODALAR (HERKESE AÇIK)</div>
                <div class="open-rooms-list" id="open-rooms-list">
                    <div style="font-size:10.5px; color:#94a3b8; text-align:center; padding:6px;">Açık odalar yükleniyor...</div>
                </div>
            </div>

            <div class="dance-lobby-panel" id="dance-lobby-panel">
                <div style="display:flex; justify-content:space-between; align-items:center; font-size:11px; font-weight:800;">
                    <span id="dance-lobby-title" style="color:#38bdf8;">🎵 Rakip Aranıyor...</span>
                    <span id="dance-elapsed-label" style="color:#fbbf24;">00:00</span>
                </div>
                <canvas id="dance-lobby-canvas" width="340" height="108"></canvas>

                <div class="invite-share-card" id="invite-share-card">
                    <div style="display:flex; justify-content:space-between; align-items:center;">
                        <span style="font-size:9.5px; font-weight:800; color:#94a3b8;">ODA KODU</span>
                        <span id="lobby-visibility-badge" class="room-badge-public">🌐 HERKESE AÇIK</span>
                    </div>
                    <div class="invite-code-display" id="invite-room-code-text">-----</div>
                    <div class="invite-link-preview" id="invite-room-link-text"></div>
                    <button type="button" class="secondary-btn" style="padding:7px 10px; font-size:11px;" onclick="copyInviteRoomLink()">📋 Kod ve Linki Kopyala</button>
                </div>

                <div class="bot-warmup-box" id="bot-warmup-box">
                    <span>Şimdilik çevrimiçi rakip bulunamadı. Beklerken botla ısınmak ister misin?</span>
                    <button type="button" class="primary-btn" style="padding:8px 10px; font-size:11.5px;" onclick="acceptBotWarmup()">🤖 Botla Isın</button>
                </div>
            </div>

            <div class="lobby-box" id="ready-lobby-box">
                <div class="lobby-top-row">
                    <span style="color:#38bdf8; letter-spacing:0.6px;">DÜELLO LOBİSİ</span>
                    <span style="color:#fbbf24;" id="lobby-timer-label">45s</span>
                </div>
                <div class="lobby-players">
                    <div class="lobby-slot">
                        <span id="lobby-p1-name">Oyuncu 1</span>
                        <span class="lobby-status-tag" id="lobby-p1-state">Bekleniyor</span>
                    </div>
                    <span style="font-size:11px; color:#94a3b8;">VS</span>
                    <div class="lobby-slot">
                        <span id="lobby-p2-name">Oyuncu 2</span>
                        <span class="lobby-status-tag" id="lobby-p2-state">Bekleniyor</span>
                    </div>
                </div>
                <button class="invite-btn" id="lobby-ready-btn" onclick="toggleLobbyReady()">✅ Hazırım</button>
            </div>

            <div class="btn-stack" id="main-buttons">
                <button class="primary-btn" onclick="playSfx('ui_primary'); startQuickMatch()">⚡ Hızlı Eşleşme (Online)</button>

                <div class="visibility-toggle-row">
                    <button type="button" class="vis-btn selected" id="vis-public-btn" onclick="selectRoomVisibility(true)">🌐 Herkese Açık Oda</button>
                    <button type="button" class="vis-btn" id="vis-private-btn" onclick="selectRoomVisibility(false)">🔒 Özel Oda</button>
                </div>

                <div class="room-actions-row">
                    <button type="button" class="invite-btn" onclick="playSfx('ui_invite'); createRoom()">🏠 Oda Kur</button>
                    <button type="button" class="primary-btn" onclick="playSfx('ui_primary'); openJoinRoomPanel()">🚪 Odaya Gir</button>
                </div>

                <button class="campaign-btn" onclick="playSfx('ui_primary'); openStageSelect()">🐉 50 Bölüm Macera (Canavar Avı)</button>
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:7px;">
                    <button class="secondary-btn" onclick="playSfx('ui_mode'); startOffline('bot')">🤖 Bota Karşı</button>
                    <button class="secondary-btn" onclick="playSfx('ui_mode'); startOffline('local2p')">📱 Aynı Cihazda 2 Kişi</button>
                </div>
                <button class="lb-open-btn" onclick="playSfx('ui_primary'); openLeaderboard()">🏆 Liderlik Tablosu</button>
            </div>

            <button class="secondary-btn" id="cancel-wait-btn" style="display:none;" onclick="playSfx('ui_back'); cancelWaiting()">İptal Et</button>
        </div>
    </div>

    <div class="stage-modal" id="stage-select-modal">
        <div class="stage-card">
            <button class="close-x-btn" onclick="playSfx('ui_back'); closeStageSelect()">✕</button>
            <h2 style="margin:0; font-size:18px; font-weight:900; color:#c084fc; text-align:center;">🐉 50 BÖLÜM MACERA</h2>
            <div style="font-size:11px; color:#cbd5e1; text-align:center;" id="stage-progress-summary">Geçilen Bölüm: 0 / 50</div>
            <div class="stage-grid" id="stage-grid-container"></div>
            <button class="campaign-btn" id="play-next-stage-btn" onclick="playSfx('ui_primary'); startNextUnlockedStage()">▶ Sıradaki Bölümü Oyna</button>
        </div>
    </div>

    <div class="leaderboard-modal" id="leaderboard-modal">
        <div class="leaderboard-card">
            <button class="close-x-btn" onclick="playSfx('ui_back'); closeLeaderboard()">✕</button>
            <h2 style="margin:0; font-size:18px; font-weight:900; color:#fbbf24; text-align:center;">🏆 LİDERLİK TABLOSU</h2>

            <div class="lb-tabs">
                <button type="button" class="lb-tab-btn active" id="lb-tab-vs" onclick="switchLeaderboardTab('vs')">⚔️ Online VS</button>
                <button type="button" class="lb-tab-btn" id="lb-tab-campaign" onclick="switchLeaderboardTab('campaign')">🐉 50 Bölüm</button>
            </div>

            <div style="font-size:11px; color:#94a3b8; text-align:center;" id="lb-my-rank-banner">Sıralama yükleniyor...</div>

            <div class="lb-list" id="lb-list-container"></div>
        </div>
    </div>

    <div class="gameover-transparent-modal" id="gameover-modal">
        <div class="gameover-glass-card">
            <h1 id="modal-title" style="margin:0; font-size:22px; font-weight:900; background:linear-gradient(90deg,#fbbf24,#fb7185); -webkit-background-clip:text; -webkit-text-fill-color:transparent;">ZAFER!</h1>
            <p id="modal-sub" style="margin:0; color:#e2e8f0; font-size:12px; font-weight:600;"></p>

            <div class="stats-grid">
                <div class="stat-box">
                    <span class="stat-label">Kalan Can</span>
                    <span class="stat-value" style="color:#34d399;" id="stat-hp">100</span>
                </div>
                <div class="stat-box">
                    <span class="stat-label">Kritik Vuruş</span>
                    <span class="stat-value" style="color:#fb7185;" id="stat-crit">0</span>
                </div>
                <div class="stat-box">
                    <span class="stat-label">Galibiyet Serisi</span>
                    <span class="stat-value" style="color:#fbbf24;" id="stat-streak">🔥 1</span>
                </div>
            </div>

            <div class="share-row-2">
                <button class="share-btn" onclick="shareVictoryCard()">📣 Sosyal Medyada Paylaş</button>
                <button class="challenge-btn" onclick="copyChallengeLink()">⚔️ Meydan Oku</button>
            </div>

            <div class="share-feedback" id="share-feedback"></div>

            <button class="lb-open-btn" onclick="playSfx('ui_primary'); openLeaderboard()">🏆 Liderlik Tablosu</button>
            <button class="rematch-btn" id="rematch-btn" onclick="requestRematch()">🔄 Rövanş Oyna</button>
            <button class="secondary-btn" onclick="playSfx('ui_back'); exitToMainMenu()">🏠 Ana Menüye Dön</button>
        </div>
    </div>
</div>

<script>
let deferredPrompt = null;
const PWA_STORAGE_KEY = 'stick_blast_pwa_installed_v1';
const STREAK_STORAGE_KEY = 'stick_blast_win_streak_v1';
const MAX_STAGE_KEY = 'stick_blast_max_stage_v1';
const RECONNECT_KEY = 'stick_blast_reconnect_v1';
const PLAYER_ID_KEY = 'stick_blast_player_id_v1';
const AUTH_USER_KEY = 'stick_blast_auth_user_v1';

function ensureGuestId() {
    let pid = localStorage.getItem(PLAYER_ID_KEY);
    if (!pid) {
        pid = 'gst_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
        localStorage.setItem(PLAYER_ID_KEY, pid);
    }
    return pid;
}

const myIdentity = {
    playerId: ensureGuestId(),
    username: localStorage.getItem(AUTH_USER_KEY) || '',
    isLoggedIn: false
};

let authModeTab = 'login';
let isPublicRoomChoice = true;
let activeRoomIsPublic = true;

let winStreak = Number(localStorage.getItem(STREAK_STORAGE_KEY) || '0');
let maxClearedStage = Math.max(0, Math.min(50, Number(localStorage.getItem(MAX_STAGE_KEY) || '0')));
let currentCampaignStage = 1;
let activeLeaderboardTab = 'vs';
let activeInviteRoomCode = '';
let openRoomsPollInterval = null;

let lastMatchSummary = {
    winnerName: '',
    winnerId: 'p1',
    remainingHp: 0,
    critCount: 0,
    streak: 0
};
let critCounterByPlayer = { p1: 0, p2: 0 };
let rematchRequestedByMe = false;
let searchTimerInterval = null;
let searchElapsedSec = 0;
let myLobbyReady = false;
let danceLobbyAnimId = null;
let danceLobbyStart = 0;
let vsCountdownInterval = null;

function syncAuthUI() {
    const badge = document.getElementById('auth-badge-text');
    const openBtn = document.getElementById('auth-open-btn');
    const nickInp = document.getElementById('nick-input');
    if (!badge || !openBtn) return;

    if (myIdentity.isLoggedIn && myIdentity.username) {
        badge.style.color = '#34d399';
        badge.innerText = '✅ Üye: ' + myIdentity.username;
        openBtn.innerText = 'Çıkış';
        if (nickInp) {
            nickInp.value = myIdentity.username;
            nickInp.readOnly = true;
            nickInp.style.opacity = '0.8';
        }
    } else {
        badge.style.color = '#cbd5e1';
        badge.innerText = '👤 Misafir Modu';
        openBtn.innerText = '🔐 Giriş / Kayıt';
        if (nickInp) {
            nickInp.readOnly = false;
            nickInp.style.opacity = '1';
        }
    }
}

function toggleAuthPanel(show) {
    if (myIdentity.isLoggedIn && show) {
        myIdentity.isLoggedIn = false;
        myIdentity.username = '';
        localStorage.removeItem(AUTH_USER_KEY);
        const guestId = 'gst_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
        localStorage.setItem(PLAYER_ID_KEY, guestId);
        myIdentity.playerId = guestId;
        syncAuthUI();
        document.getElementById('status-msg').innerText = 'Üyelik çıkış yapıldı, misafir moduna geçildi.';
        return;
    }
    const panel = document.getElementById('auth-panel');
    if (!panel) return;
    panel.style.display = show ? 'flex' : 'none';
    document.getElementById('auth-feedback').innerText = '';
    if (show) {
        document.getElementById('auth-username').focus();
    }
}

function switchAuthTab(tab) {
    authModeTab = tab === 'register' ? 'register' : 'login';
    document.getElementById('tab-login').classList.toggle('active', authModeTab === 'login');
    document.getElementById('tab-register').classList.toggle('active', authModeTab === 'register');
    document.getElementById('auth-submit-btn').innerText = authModeTab === 'login' ? 'Giriş Yap' : 'Üye Ol';
    document.getElementById('auth-feedback').innerText = '';
}

async function submitAuthForm() {
    playSfx('ui_primary');
    const uInp = document.getElementById('auth-username');
    const pInp = document.getElementById('auth-password');
    const fb = document.getElementById('auth-feedback');

    const username = (uInp.value || '').trim();
    const password = (pInp.value || '').trim();
    if (!username || !password) {
        fb.style.color = '#fb7185';
        fb.innerText = 'Kullanıcı adı ve şifre gir.';
        return;
    }

    const endpoint = authModeTab === 'login' ? './api/auth/login' : './api/auth/register';
    try {
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username,
                password,
                guestPlayerId: myIdentity.playerId,
                clientWins: 0,
                clientStreak: winStreak,
                clientMaxStage: maxClearedStage
            })
        });
        const data = await res.json();
        if (!res.ok || !data.account) {
            fb.style.color = '#fb7185';
            fb.innerText = data.error || 'İşlem başarısız.';
            return;
        }

        myIdentity.playerId = data.account.player_id;
        myIdentity.username = data.account.username;
        myIdentity.isLoggedIn = true;

        localStorage.setItem(PLAYER_ID_KEY, data.account.player_id);
        localStorage.setItem(AUTH_USER_KEY, data.account.username);
        localStorage.setItem('stick_nick', data.account.username);

        winStreak = Math.max(winStreak, Number(data.account.best_streak || 0));
        localStorage.setItem(STREAK_STORAGE_KEY, String(winStreak));

        maxClearedStage = Math.max(maxClearedStage, Math.min(50, Number(data.account.max_stage || 0)));
        localStorage.setItem(MAX_STAGE_KEY, String(maxClearedStage));

        pInp.value = '';
        syncAuthUI();
        toggleAuthPanel(false);
        document.getElementById('status-msg').innerText = 'Hoş geldin ' + data.account.username + '! İlerlemen hesabına bağlı.';

        if (gameMode === 'online' && socket && socket.readyState === WebSocket.OPEN) {
            sendNet({
                type: 'update_profile',
                name: data.account.username,
                playerId: myIdentity.playerId
            });
        }
    } catch {
        fb.style.color = '#fb7185';
        fb.innerText = 'Sunucu bağlantı hatası.';
    }
}

function selectRoomVisibility(isPublic) {
    playSfx('ui_mode');
    isPublicRoomChoice = !!isPublic;
    document.getElementById('vis-public-btn').classList.toggle('selected', isPublicRoomChoice);
    document.getElementById('vis-private-btn').classList.toggle('selected', !isPublicRoomChoice);
}

const MONSTER_ARCHETYPES = [
    { key: 'scout', title: 'Gölge İzcisi', color: '#34d399', glow: 'rgba(52, 211, 153, 0.55)', ammo: 'normal' },
    { key: 'golem', title: 'Kaya Golemi', color: '#f59e0b', glow: 'rgba(245, 158, 11, 0.55)', ammo: 'digger' },
    { key: 'frost', title: 'Buz Muhafızı', color: '#38bdf8', glow: 'rgba(56, 189, 248, 0.6)', ammo: 'ice' },
    { key: 'plasma', title: 'Plazma Avcısı', color: '#fb7185', glow: 'rgba(251, 113, 133, 0.6)', ammo: 'normal' },
    { key: 'cyber', title: 'Siber Topçu', color: '#c084fc', glow: 'rgba(192, 132, 252, 0.6)', ammo: 'digger' }
];

function getCampaignStageConfig(stageNum) {
    const s = Math.max(1, Math.min(50, Math.floor(stageNum)));
    const themeOrder = ['cyber', 'desert', 'glacier'];
    const theme = themeOrder[(s - 1) % themeOrder.length];
    const isBoss = s % 10 === 0;
    const arch = MONSTER_ARCHETYPES[(s * 3 + Math.floor(s / 5)) % MONSTER_ARCHETYPES.length];

    const seed1 = Number((((s * 1.37) % (Math.PI * 2))).toFixed(4));
    const seed2 = Number((((s * 2.71 + 0.9) % (Math.PI * 2))).toFixed(4));
    const maxWind = Math.min(8, 2 + Math.floor(s / 8));
    const initialWind = ((s * 5) % (maxWind * 2 + 1)) - maxWind;

    const monsterHp = isBoss ? (140 + s * 2) : (85 + Math.floor(s * 1.8));
    const damageMult = Number((0.78 + s * 0.014 + (isBoss ? 0.16 : 0)).toFixed(2));
    const accuracySpread = Math.max(0.8, Number((11.5 - s * 0.21).toFixed(2)));
    const monsterName = isBoss
        ? '👑 BOSS ' + arch.title.toUpperCase() + ' (B' + s + ')'
        : arch.title + ' (B' + s + ')';

    return {
        stage: s,
        theme,
        isBoss,
        archetype: arch.key,
        monsterName,
        monsterColor: isBoss ? '#fbbf24' : arch.color,
        monsterGlow: isBoss ? 'rgba(251, 191, 36, 0.7)' : arch.glow,
        preferredAmmo: arch.ammo,
        seed1,
        seed2,
        maxWind,
        initialWind,
        monsterHp,
        damageMult,
        accuracySpread
    };
}

function drawDancingStickman(ctx, x, y, phase, color, scale = 1) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);

    const hop = Math.abs(Math.sin(phase)) * 8;
    const sway = Math.cos(phase * 0.5) * 4.5;
    const hipY = -20 - hop;
    const shoulderY = -41 - hop;
    const headY = -52 - hop;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.beginPath();
    ctx.ellipse(0, 2, 13 - hop * 0.3, 3.5, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#020617';
    ctx.lineWidth = 6.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(sway, shoulderY);
    ctx.lineTo(0, hipY);
    ctx.moveTo(0, hipY);
    ctx.lineTo(-10 - Math.sin(phase) * 7, 0);
    ctx.moveTo(0, hipY);
    ctx.lineTo(10 + Math.sin(phase) * 7, 0);
    ctx.moveTo(sway, shoulderY + 3);
    ctx.lineTo(-15, shoulderY - 6 + Math.sin(phase) * 13);
    ctx.moveTo(sway, shoulderY + 3);
    ctx.lineTo(15, shoulderY - 6 + Math.cos(phase) * 13);
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(sway, shoulderY);
    ctx.lineTo(0, hipY);
    ctx.moveTo(0, hipY);
    ctx.lineTo(-10 - Math.sin(phase) * 7, 0);
    ctx.moveTo(0, hipY);
    ctx.lineTo(10 + Math.sin(phase) * 7, 0);
    ctx.moveTo(sway, shoulderY + 3);
    ctx.lineTo(-15, shoulderY - 6 + Math.sin(phase) * 13);
    ctx.moveTo(sway, shoulderY + 3);
    ctx.lineTo(15, shoulderY - 6 + Math.cos(phase) * 13);
    ctx.stroke();

    ctx.fillStyle = '#090d16';
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(sway * 1.1, headY, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.restore();
}

function renderDanceLobbyLoop(now) {
    const dCanvas = document.getElementById('dance-lobby-canvas');
    if (!dCanvas || document.getElementById('dance-lobby-panel').style.display === 'none') {
        danceLobbyAnimId = null;
        return;
    }
    const dctx = dCanvas.getContext('2d');
    const t = (now - danceLobbyStart) / 175;
    const w = dCanvas.width;
    const h = dCanvas.height;

    dctx.clearRect(0, 0, w, h);

    const spot = dctx.createRadialGradient(w * 0.5, 14, 6, w * 0.5, 55, 130);
    spot.addColorStop(0, 'rgba(251, 191, 36, 0.2)');
    spot.addColorStop(1, 'rgba(15, 23, 42, 0)');
    dctx.fillStyle = spot;
    dctx.fillRect(0, 0, w, h);

    dctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    dctx.lineWidth = 2;
    dctx.beginPath();
    dctx.moveTo(16, h - 14);
    dctx.lineTo(w - 16, h - 14);
    dctx.stroke();

    drawDancingStickman(dctx, w * 0.26, h - 16, t, '#38bdf8', 0.95);
    drawDancingStickman(dctx, w * 0.5, h - 16, t + 1.15, '#fbbf24', 1.08);
    drawDancingStickman(dctx, w * 0.74, h - 16, t + 2.3, '#fb7185', 0.95);

    dctx.fillStyle = '#fde68a';
    dctx.font = 'bold 14px sans-serif';
    const p1 = (t * 7) % 24;
    const p2 = ((t + 2.1) * 7) % 24;
    dctx.globalAlpha = Math.max(0, 1 - p1 / 24);
    dctx.fillText('♪', w * 0.38 + Math.sin(t) * 5, 34 - p1);
    dctx.globalAlpha = Math.max(0, 1 - p2 / 24);
    dctx.fillText('♫', w * 0.62 + Math.cos(t) * 5, 38 - p2);
    dctx.globalAlpha = 1;

    danceLobbyAnimId = requestAnimationFrame(renderDanceLobbyLoop);
}

function showDanceLobby(mode, code = '', isPublic = true) {
    initAudio();
    const panel = document.getElementById('dance-lobby-panel');
    const inviteCard = document.getElementById('invite-share-card');
    const botBox = document.getElementById('bot-warmup-box');
    const titleEl = document.getElementById('dance-lobby-title');
    const visBadge = document.getElementById('lobby-visibility-badge');

    panel.style.display = 'flex';
    botBox.style.display = 'none';

    if (mode === 'room') {
        activeInviteRoomCode = code;
        activeRoomIsPublic = !!isPublic;
        titleEl.innerText = '🎵 Oda Hazır • Rakip Bekleniyor';
        inviteCard.style.display = 'flex';
        if (visBadge) {
            visBadge.className = activeRoomIsPublic ? 'room-badge-public' : 'room-badge-private';
            visBadge.innerText = activeRoomIsPublic ? '🌐 HERKESE AÇIK' : '🔒 ÖZEL ODA';
        }
        document.getElementById('invite-room-code-text').innerText = code;
        document.getElementById('invite-room-link-text').innerText = getInviteUrl();
    } else {
        activeInviteRoomCode = '';
        titleEl.innerText = '🎵 Rakip Aranıyor...';
        inviteCard.style.display = 'none';
    }

    danceLobbyStart = performance.now();
    if (danceLobbyAnimId) cancelAnimationFrame(danceLobbyAnimId);
    danceLobbyAnimId = requestAnimationFrame(renderDanceLobbyLoop);
    if (soundEnabled && musicEnabled) startBattleMusic();
}

function hideDanceLobby() {
    const panel = document.getElementById('dance-lobby-panel');
    if (panel) panel.style.display = 'none';
    if (danceLobbyAnimId) {
        cancelAnimationFrame(danceLobbyAnimId);
        danceLobbyAnimId = null;
    }
}

function getInviteUrl() {
    return window.location.origin + window.location.pathname + '?room=' + encodeURIComponent(activeInviteRoomCode);
}

async function copyInviteRoomLink() {
    playSfx('ui_invite');
    const url = getInviteUrl();
    const copyPayload = 'Oda Kodu: ' + activeInviteRoomCode + ' | Bağlantı: ' + url;
    try {
        if (navigator.clipboard) await navigator.clipboard.writeText(copyPayload);
        document.getElementById('status-msg').innerText = 'Oda kodu ve bağlantı kopyalandı!';
    } catch {
        document.getElementById('status-msg').innerText = copyPayload;
    }
}

function openJoinRoomPanel() {
    document.getElementById('main-buttons').style.display = 'none';
    document.getElementById('join-room-panel').style.display = 'flex';
    document.getElementById('status-msg').innerText = '';
    fetchOpenRooms();
    stopOpenRoomsPoll();
    openRoomsPollInterval = setInterval(fetchOpenRooms, 3000);
}

function closeJoinRoomPanel() {
    stopOpenRoomsPoll();
    document.getElementById('join-room-panel').style.display = 'none';
    document.getElementById('main-buttons').style.display = 'flex';
    document.getElementById('status-msg').innerText = '';
}

function stopOpenRoomsPoll() {
    if (openRoomsPollInterval) {
        clearInterval(openRoomsPollInterval);
        openRoomsPollInterval = null;
    }
}

async function fetchOpenRooms() {
    const listEl = document.getElementById('open-rooms-list');
    if (!listEl) return;
    try {
        const res = await fetch('./api/rooms');
        const data = await res.json();
        const roomsList = Array.isArray(data.rooms) ? data.rooms : [];
        if (roomsList.length === 0) {
            listEl.innerHTML = '<div style="font-size:10.5px; color:#94a3b8; text-align:center; padding:6px;">Şu an bekleyen herkese açık oda yok. Kodla girebilir veya Oda Kurabilirsin.</div>';
            return;
        }
        listEl.innerHTML = roomsList.map((r) => (
            '<div class="open-room-item">' +
                '<span>🌐 <b>' + escapeHtml(r.code) + '</b> • ' + escapeHtml(r.hostName) + '</span>' +
                '<button type="button" class="primary-btn" style="padding:4px 9px; font-size:10.5px;" onclick="joinInvitedRoom(\'' + escapeHtml(r.code) + '\')">Katıl</button>' +
            '</div>'
        )).join('');
    } catch {
        listEl.innerHTML = '<div style="font-size:10.5px; color:#94a3b8; text-align:center; padding:6px;">Açık odalar listelenemedi.</div>';
    }
}

async function pasteJoinCode() {
    playSfx('ui_primary');
    const inp = document.getElementById('join-code-input');
    try {
        if (navigator.clipboard && navigator.clipboard.readText) {
            const clip = (await navigator.clipboard.readText()).trim();
            const match = clip.match(/[A-HJ-NP-Z2-9]{4,6}/i);
            inp.value = (match ? match[0] : clip).replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6);
            document.getElementById('status-msg').innerText = 'Kod yapıştırıldı.';
        }
    } catch {
        inp.focus();
    }
}

function joinByCodeInput() {
    const inp = document.getElementById('join-code-input');
    const code = (inp.value || '').trim().toUpperCase();
    if (code.length < 4) {
        document.getElementById('status-msg').innerText = 'Geçerli bir oda kodu gir (ör: A7K9M).';
        return;
    }
    stopOpenRoomsPoll();
    document.getElementById('join-room-panel').style.display = 'none';
    joinInvitedRoom(code);
}

function acceptBotWarmup() {
    playSfx('ui_mode');
    stopSearchTimer();
    hideDanceLobby();
    hideReadyLobby();
    if (socket) {
        socket.send(JSON.stringify({ type: 'cancel_search' }));
        socket.close();
        socket = null;
    }
    document.getElementById('cancel-wait-btn').style.display = 'none';
    startOffline('bot');
}

function startVsCountdown(p1Name, p2Name, onDone) {
    if (vsCountdownInterval) {
        clearInterval(vsCountdownInterval);
        vsCountdownInterval = null;
    }
    const overlay = document.getElementById('vs-countdown-overlay');
    const banner = document.getElementById('vs-countdown-banner');
    const digit = document.getElementById('vs-countdown-digit');

    banner.innerText = p1Name + '  ⚔️  ' + p2Name;
    overlay.style.display = 'flex';
    let step = 3;
    digit.innerText = String(step);
    playSfx('angle_tick');

    vsCountdownInterval = setInterval(() => {
        step--;
        if (step > 0) {
            digit.innerText = String(step);
            playSfx('angle_tick');
        } else if (step === 0) {
            digit.innerText = 'BAŞLA!';
            playSfx('turn_start');
        } else {
            clearInterval(vsCountdownInterval);
            vsCountdownInterval = null;
            overlay.style.display = 'none';
            if (typeof onDone === 'function') onDone();
        }
    }, 620);
}

function isStandaloneMode() {
    return window.matchMedia('(display-mode: standalone)').matches ||
        window.navigator.standalone === true ||
        localStorage.getItem(PWA_STORAGE_KEY) === 'true';
}

function syncInstallButtonVisibility() {
    const btn = document.getElementById('pwa-install-btn');
    if (!btn) return;
    if (isStandaloneMode()) {
        btn.style.display = 'none';
        return;
    }
    btn.style.display = deferredPrompt ? 'flex' : 'none';
}

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
}

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    syncInstallButtonVisibility();
});

window.addEventListener('appinstalled', () => {
    localStorage.setItem(PWA_STORAGE_KEY, 'true');
    deferredPrompt = null;
    syncInstallButtonVisibility();
});

async function triggerInstallPrompt() {
    playSfx('ui_invite');
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    if (choice && choice.outcome === 'accepted') {
        localStorage.setItem(PWA_STORAGE_KEY, 'true');
    }
    deferredPrompt = null;
    syncInstallButtonVisibility();
}

function toggleQuickMenu(show) {
    const qm = document.getElementById('quick-menu-modal');
    if (!qm) return;
    qm.style.display = show ? 'flex' : 'none';
}

function exitToMainMenu() {
    toggleQuickMenu(false);
    openMenu();
}

function openStageSelect() {
    const grid = document.getElementById('stage-grid-container');
    const summary = document.getElementById('stage-progress-summary');
    const nextBtn = document.getElementById('play-next-stage-btn');
    const nextStage = Math.min(50, maxClearedStage + 1);

    summary.innerText = 'Geçilen Bölüm: ' + maxClearedStage + ' / 50 • Sıradaki: Bölüm ' + nextStage;
    nextBtn.innerText = maxClearedStage >= 50 ? '🏆 50. Bölümü Tekrar Oyna' : '▶ Bölüm ' + nextStage + ' Başlat';

    let html = '';
    for (let s = 1; s <= 50; s++) {
        const cleared = s <= maxClearedStage;
        const unlocked = s <= maxClearedStage + 1;
        const isCurrent = s === nextStage;
        const isBoss = s % 10 === 0;
        const cls = ['stage-tile'];
        if (cleared) cls.push('cleared');
        if (isCurrent) cls.push('current');
        if (isBoss) cls.push('boss');
        if (!unlocked) cls.push('locked');

        const badge = isBoss ? '👑' : (cleared ? '✅' : (unlocked ? '⚔️' : '🔒'));
        html += '<button type="button" class="' + cls.join(' ') + '" onclick="startCampaignStage(' + s + ')"><span>' + badge + '</span><span>B' + s + '</span></button>';
    }
    grid.innerHTML = html;
    document.getElementById('stage-select-modal').style.display = 'flex';
}

function closeStageSelect() {
    document.getElementById('stage-select-modal').style.display = 'none';
}

function startNextUnlockedStage() {
    const nextStage = Math.min(50, maxClearedStage + 1);
    startCampaignStage(nextStage);
}

function startCampaignStage(stageNum) {
    playSfx('ui_primary');
    closeStageSelect();
    hideDanceLobby();
    hideReadyLobby();
    gameMode = 'campaign';
    currentCampaignStage = Math.max(1, Math.min(50, stageNum));
    const cfg = getCampaignStageConfig(currentCampaignStage);
    const myName = getNickname();

    document.getElementById('conn-badge').innerText = 'BÖLÜM ' + cfg.stage + '/50';
    document.getElementById('menu-modal').style.display = 'none';
    setupMatch(cfg.theme, cfg.seed1, cfg.seed2, cfg.initialWind, myName, cfg.monsterName, cfg);
}

function switchLeaderboardTab(tab) {
    activeLeaderboardTab = tab === 'campaign' ? 'campaign' : 'vs';
    document.getElementById('lb-tab-vs').classList.toggle('active', activeLeaderboardTab === 'vs');
    document.getElementById('lb-tab-campaign').classList.toggle('active', activeLeaderboardTab === 'campaign');
    fetchLeaderboard();
}

function openLeaderboard(defaultTab = null) {
    if (defaultTab) {
        activeLeaderboardTab = defaultTab === 'campaign' ? 'campaign' : 'vs';
    } else if (gameMode === 'campaign') {
        activeLeaderboardTab = 'campaign';
    }
    document.getElementById('lb-tab-vs').classList.toggle('active', activeLeaderboardTab === 'vs');
    document.getElementById('lb-tab-campaign').classList.toggle('active', activeLeaderboardTab === 'campaign');
    document.getElementById('leaderboard-modal').style.display = 'flex';
    fetchLeaderboard();
}

function closeLeaderboard() {
    document.getElementById('leaderboard-modal').style.display = 'none';
}

async function fetchLeaderboard() {
    const listEl = document.getElementById('lb-list-container');
    const bannerEl = document.getElementById('lb-my-rank-banner');
    listEl.innerHTML = '<div style="font-size:11px; color:#94a3b8; text-align:center; padding:12px;">Yükleniyor...</div>';

    try {
        const res = await fetch('./api/leaderboard?playerId=' + encodeURIComponent(myIdentity.playerId) + '&mode=' + encodeURIComponent(activeLeaderboardTab));
        const data = await res.json();
        const rows = Array.isArray(data.top) ? data.top : [];

        if (activeLeaderboardTab === 'campaign') {
            if (data.me && data.me.rank) {
                bannerEl.innerText = 'Senin Sıran: #' + data.me.rank + ' • Bölüm ' + data.me.max_stage + '/50 • ' + data.me.wins + ' Galibiyet';
            } else {
                bannerEl.innerText = 'Yerel İlerlemen: ' + maxClearedStage + '/50 • İlk bölüm zaferinle tabloya gir!';
            }
        } else {
            if (data.me && data.me.rank) {
                bannerEl.innerText = 'Senin Sıran: #' + data.me.rank + ' • ' + data.me.wins + ' Galibiyet • En İyi Seri 🔥 ' + data.me.best_streak;
            } else {
                bannerEl.innerText = 'İlk online galibiyetinle tabloya gir!';
            }
        }

        if (rows.length === 0) {
            listEl.innerHTML = '<div style="font-size:11px; color:#94a3b8; text-align:center; padding:12px;">Henüz kayıt yok. İlk zaferi sen al!</div>';
            return;
        }

        listEl.innerHTML = rows.map((item, idx) => {
            const isMe = item.player_id === myIdentity.playerId;
            const medal = idx === 0 ? '🥇' : (idx === 1 ? '🥈' : (idx === 2 ? '🥉' : '#' + (idx + 1)));
            const metricsHtml = activeLeaderboardTab === 'campaign'
                ? '<span style="color:#c084fc;">B' + (item.max_stage || 0) + '/50</span><span style="color:#34d399;">' + item.wins + 'G</span>'
                : '<span style="color:#34d399;">' + item.wins + 'G</span><span style="color:#fbbf24;">🔥' + item.best_streak + '</span>';
            return (
                '<div class="lb-row ' + (isMe ? 'me' : '') + '">' +
                    '<span class="lb-rank">' + medal + '</span>' +
                    '<span class="lb-name">' + escapeHtml(item.nickname) + (isMe ? ' (Sen)' : '') + '</span>' +
                    '<span class="lb-metrics">' + metricsHtml + '</span>' +
                '</div>'
            );
        }).join('');
    } catch {
        bannerEl.innerText = 'Liderlik tablosuna şu an ulaşılamıyor.';
        listEl.innerHTML = '';
    }
}

async function syncCampaignStageProgress(clearedStage) {
    try {
        await fetch('./api/stage-progress', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                playerId: myIdentity.playerId,
                nickname: getNickname(),
                clearedStage
            })
        });
    } catch {}
}

function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
}

function buildChallengeUrl() {
    const base = window.location.origin + window.location.pathname;
    const challenger = encodeURIComponent(lastMatchSummary.winnerName || getNickname());
    const streakParam = encodeURIComponent(String(lastMatchSummary.streak || 1));
    return base + '?challenge=' + challenger + '&streak=' + streakParam;
}

function buildShareCaption() {
    const name = lastMatchSummary.winnerName || 'Ben';
    const hp = lastMatchSummary.remainingHp;
    const crits = lastMatchSummary.critCount;
    const streak = lastMatchSummary.streak;
    return name + " STICK BLAST'ta " + hp + ' canla ve ' + crits + ' kritik vuruşla maçı aldı! (Seri: ' + streak + ') Kazandım, gel sen de oyna ve beni yenmeye çalış! 🔥🎯';
}

async function createShareCardBlob() {
    const cardCanvas = document.createElement('canvas');
    cardCanvas.width = 1200;
    cardCanvas.height = 680;
    const cctx = cardCanvas.getContext('2d');

    cctx.drawImage(canvas, 0, 0, 1200, 680);
    cctx.fillStyle = 'rgba(6, 10, 19, 0.56)';
    cctx.fillRect(0, 0, 1200, 680);

    cctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    cctx.strokeStyle = 'rgba(251, 191, 36, 0.65)';
    cctx.lineWidth = 3;
    cctx.beginPath();
    cctx.roundRect(140, 115, 920, 440, 28);
    cctx.fill();
    cctx.stroke();

    cctx.textAlign = 'center';
    cctx.font = '900 22px Inter, sans-serif';
    cctx.fillStyle = '#fbbf24';
    cctx.fillText('STICK BLAST • MEYDAN OKUMA KARTI', 600, 168);

    cctx.font = '900 52px Inter, sans-serif';
    cctx.fillStyle = '#ffffff';
    cctx.fillText(lastMatchSummary.winnerName + ' KAZANDI!', 600, 235);

    cctx.font = '700 24px Inter, sans-serif';
    cctx.fillStyle = '#e2e8f0';
    cctx.fillText('Rüzgarı okudum, açıyı vurdum, zaferi aldım. Sıra sende!', 600, 282);

    const boxes = [
        { label: 'KALAN CAN', val: lastMatchSummary.remainingHp + ' HP', color: '#34d399' },
        { label: 'KRİTİK VURUŞ', val: String(lastMatchSummary.critCount), color: '#fb7185' },
        { label: 'SERİ', val: '🔥 ' + lastMatchSummary.streak, color: '#fbbf24' }
    ];
    boxes.forEach((b, idx) => {
        const bx = 215 + idx * 270;
        const by = 320;
        cctx.fillStyle = 'rgba(2, 6, 23, 0.82)';
        cctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
        cctx.lineWidth = 2;
        cctx.beginPath();
        cctx.roundRect(bx, by, 230, 115, 16);
        cctx.fill();
        cctx.stroke();

        cctx.font = '800 15px Inter, sans-serif';
        cctx.fillStyle = '#94a3b8';
        cctx.fillText(b.label, bx + 115, by + 36);

        cctx.font = '900 32px Inter, sans-serif';
        cctx.fillStyle = b.color;
        cctx.fillText(b.val, bx + 115, by + 84);
    });

    cctx.font = '800 19px Inter, sans-serif';
    cctx.fillStyle = '#38bdf8';
    cctx.fillText(buildChallengeUrl(), 600, 505);

    return new Promise((resolve) => {
        cardCanvas.toBlob((blob) => resolve(blob), 'image/png');
    });
}

async function shareVictoryCard() {
    playSfx('ui_invite');
    const feedback = document.getElementById('share-feedback');
    const caption = buildShareCaption();
    const url = buildChallengeUrl();
    const singlePostText = caption + ' ' + url;

    try {
        const blob = await createShareCardBlob();
        const file = blob ? new File([blob], 'stick-blast-zafer.png', { type: 'image/png' }) : null;

        if (navigator.share && file && navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({ text: singlePostText, files: [file] });
            feedback.innerText = 'Paylaşım penceresi açıldı!';
            return;
        }
        if (navigator.share) {
            await navigator.share({ text: singlePostText });
            feedback.innerText = 'Paylaşım bağlantısı gönderildi!';
            return;
        }
        if (blob) {
            const dlUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = dlUrl;
            a.download = 'stick-blast-zafer.png';
            a.click();
            setTimeout(() => URL.revokeObjectURL(dlUrl), 1500);
        }
        if (navigator.clipboard) await navigator.clipboard.writeText(singlePostText);
        feedback.innerText = 'Görsel indirildi ve tek linkli paylaşım metni kopyalandı!';
    } catch {
        if (navigator.clipboard) navigator.clipboard.writeText(singlePostText).catch(() => {});
        feedback.innerText = 'Tek linkli paylaşım metni panoya kopyalandı!';
    }
}

async function copyChallengeLink() {
    playSfx('ui_invite');
    const feedback = document.getElementById('share-feedback');
    const url = buildChallengeUrl();
    const challengeMsg = lastMatchSummary.winnerName + ' seni STICK BLAST düellosuna davet ediyor! Serisi: ' + lastMatchSummary.streak + ' 🔥 ' + url;
    try {
        if (navigator.clipboard) await navigator.clipboard.writeText(challengeMsg);
        feedback.innerText = 'Meydan okuma linki kopyalandı!';
    } catch {
        feedback.innerText = url;
    }
}

function requestRematch() {
    playSfx('ui_primary');
    const feedback = document.getElementById('share-feedback');
    const rematchBtn = document.getElementById('rematch-btn');

    if (gameMode === 'campaign') {
        const playerWon = p1 && p1.hp > 0;
        if (playerWon) {
            const nextStage = Math.min(50, currentCampaignStage + 1);
            startCampaignStage(nextStage);
        } else {
            startCampaignStage(currentCampaignStage);
        }
        return;
    }

    if (gameMode === 'online') {
        rematchRequestedByMe = true;
        rematchBtn.disabled = true;
        rematchBtn.innerText = '⏳ Rövanş Onayı Bekleniyor...';
        feedback.innerText = 'Rakibe rövanş isteği gönderildi.';
        sendNet({ type: 'rematch_request' });
        return;
    }
    startNewMatchWithFreshWorld();
}

function startNewMatchWithFreshWorld() {
    rematchRequestedByMe = false;
    const rematchBtn = document.getElementById('rematch-btn');
    if (rematchBtn) {
        rematchBtn.disabled = false;
        rematchBtn.innerText = '🔄 Rövanş Oyna';
    }
    document.getElementById('share-feedback').innerText = '';
    document.getElementById('gameover-modal').style.display = 'none';

    const themes = ['cyber', 'desert', 'glacier'];
    const nextTheme = themes[Math.floor(Math.random() * themes.length)];
    const n1 = p1 ? p1.name : getNickname();
    const n2 = p2 ? p2.name : (gameMode === 'bot' ? 'BOT-X' : '2. Oyuncu');
    setupMatch(nextTheme, Math.random() * Math.PI * 2, Math.random() * Math.PI * 2, Math.floor(Math.random() * 11) - 5, n1, n2);
}

(function buildRulerTicks() {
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

const WS_PROTOCOL = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
const WS_URL = window.location.port
    ? WS_PROTOCOL + '//' + (window.location.hostname || 'localhost') + ':' + window.location.port
    : WS_PROTOCOL + '//' + (window.location.hostname || 'localhost');

const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const angleCanvas = document.getElementById('angle-canvas');
const actx = angleCanvas.getContext('2d');

const W = 1200;
const H = 680;
canvas.width = W;
canvas.height = H;

const GRAVITY = 0.26;
const POWER_TO_SPEED = 0.27;

const THEMES = {
    cyber: {
        skyTop: '#050814',
        skyMid: '#0e1d42',
        skyBot: '#1b3b78',
        ridgeFar: '#0a1430',
        ridgeNear: '#122552',
        groundTop: '#243b5e',
        groundMid: '#142238',
        groundBot: '#080e1c',
        crust: '#38bdf8',
        crustGlow: 'rgba(56, 189, 248, 0.75)',
        strata: 'rgba(56, 189, 248, 0.16)',
        particle: 'rgba(125, 211, 252, 0.65)',
        style: 'cyber'
    },
    desert: {
        skyTop: '#160914',
        skyMid: '#46172b',
        skyBot: '#8b2e3c',
        ridgeFar: '#2c0f1d',
        ridgeNear: '#4d1b2d',
        groundTop: '#b45309',
        groundMid: '#78350f',
        groundBot: '#3b1506',
        crust: '#fbbf24',
        crustGlow: 'rgba(251, 191, 36, 0.75)',
        strata: 'rgba(251, 191, 36, 0.18)',
        particle: 'rgba(253, 224, 71, 0.6)',
        style: 'desert'
    },
    glacier: {
        skyTop: '#041220',
        skyMid: '#0c3552',
        skyBot: '#176287',
        ridgeFar: '#092438',
        ridgeNear: '#114161',
        groundTop: '#e0f2fe',
        groundMid: '#38bdf8',
        groundBot: '#083358',
        crust: '#ffffff',
        crustGlow: 'rgba(224, 242, 254, 0.88)',
        strata: 'rgba(255, 255, 255, 0.25)',
        particle: 'rgba(255, 255, 255, 0.82)',
        style: 'glacier'
    }
};
let currentThemeKey = 'cyber';
let activeStageConfig = null;

let wind = 0;
let previousWind = null;
let gameMode = 'bot';
let onlineRole = 'p1';
let turn = 'p1';
let lastShooter = 'p1';
let gameOver = true;
let turnTimer = 20;
let localTimerInterval = null;

let shakeTime = 0;
let shakeIntensity = 0;
let lastShotPower = { p1: null, p2: null };
let lastShotAngle = { p1: null, p2: null };

let rage = { p1: 0, p2: 0 };
let powerArmed = { p1: false, p2: false };

const urlParams = new URLSearchParams(window.location.search);
const invitedRoomCode = urlParams.get('room');
const challengedByParam = urlParams.get('challenge');
const challengedStreakParam = urlParams.get('streak');

window.addEventListener('DOMContentLoaded', () => {
    syncInstallButtonVisibility();
    syncMusicButtonUI();
    syncAuthUI();
    const savedNick = localStorage.getItem('stick_nick');
    if (savedNick) document.getElementById('nick-input').value = myIdentity.username || savedNick;

    if (invitedRoomCode) {
        const cleanCode = invitedRoomCode.trim().toUpperCase();
        document.getElementById('join-code-input').value = cleanCode;
        document.getElementById('status-msg').innerText = 'Davet odası (' + cleanCode + ') algılandı, bağlanılıyor...';
        setTimeout(() => joinInvitedRoom(cleanCode), 250);
    } else if (challengedByParam) {
        const stText = challengedStreakParam ? ' (' + challengedStreakParam + ' Seri 🔥)' : '';
        document.getElementById('status-msg').innerText = challengedByParam + stText + ' sana meydan okudu! Kabul etmeye hazır mısın?';
    }

    drawAngleDial(45, 1, null);
    updateFuelUI(100);
    updateRageAndPowerUI();
});

function getNickname() {
    if (myIdentity.isLoggedIn && myIdentity.username) {
        return myIdentity.username;
    }
    const raw = document.getElementById('nick-input').value.trim();
    const nick = raw || 'Oyuncu_' + Math.floor(100 + Math.random() * 899);
    localStorage.setItem('stick_nick', nick);
    return nick;
}

function showReadyLobby(p1Name, p2Name, p1Ready, p2Ready, myReady, lobbyTimeLeft = 45) {
    hideDanceLobby();
    myLobbyReady = !!myReady;
    document.getElementById('join-room-panel').style.display = 'none';
    document.getElementById('main-buttons').style.display = 'none';
    document.getElementById('cancel-wait-btn').style.display = 'block';
    document.getElementById('status-msg').innerText = 'İki oyuncu da "Hazırım" dediğinde 3-2-1 sayacıyla maç başlar!';

    const lobbyBox = document.getElementById('ready-lobby-box');
    lobbyBox.style.display = 'flex';
    document.getElementById('lobby-timer-label').innerText = lobbyTimeLeft + 's';
    document.getElementById('lobby-p1-name').innerText = p1Name || 'Oyuncu 1';
    document.getElementById('lobby-p2-name').innerText = p2Name || 'Oyuncu 2';

    const s1 = document.getElementById('lobby-p1-state');
    const s2 = document.getElementById('lobby-p2-state');
    s1.innerText = p1Ready ? '✅ Hazır' : '⏳ Bekleniyor';
    s2.innerText = p2Ready ? '✅ Hazır' : '⏳ Bekleniyor';
    s1.classList.toggle('ready', !!p1Ready);
    s2.classList.toggle('ready', !!p2Ready);

    const readyBtn = document.getElementById('lobby-ready-btn');
    readyBtn.disabled = false;
    readyBtn.classList.toggle('cancel-ready', myLobbyReady);
    readyBtn.innerText = myLobbyReady ? '↩️ Hazırı İptal Et' : '✅ Hazırım';
}

function hideReadyLobby() {
    myLobbyReady = false;
    document.getElementById('ready-lobby-box').style.display = 'none';
}

function toggleLobbyReady() {
    playSfx(myLobbyReady ? 'ui_back' : 'ui_primary');
    sendNet({ type: 'player_ready', ready: !myLobbyReady });
}

function getHpColorSet(pct) {
    if (pct > 60) {
        return {
            main: '#22c55e',
            grad: 'linear-gradient(90deg, #16a34a, #22c55e)',
            glow: 'rgba(34, 197, 94, 0.55)',
            text: '#4ade80'
        };
    }
    if (pct > 30) {
        return {
            main: '#eab308',
            grad: 'linear-gradient(90deg, #d97706, #eab308)',
            glow: 'rgba(234, 179, 8, 0.6)',
            text: '#facc15'
        };
    }
    return {
        main: '#ef4444',
        grad: 'linear-gradient(90deg, #b91c1c, #ef4444)',
        glow: 'rgba(239, 68, 68, 0.72)',
        text: '#fb7185'
    };
}

function updateHpBarVisual(playerKey, hp, maxHp = 100) {
    const clamped = Math.max(0, Math.round(hp));
    const pct = Math.max(0, Math.min(100, (clamped / Math.max(1, maxHp)) * 100));
    const valEl = document.getElementById(playerKey + '-hp-val');
    const fillEl = document.getElementById(playerKey + '-hp-fill');
    if (!valEl || !fillEl) return;

    const palette = getHpColorSet(pct);
    valEl.innerText = clamped + ' HP';
    fillEl.style.width = pct + '%';
    fillEl.style.background = palette.grad;
    fillEl.style.boxShadow = '0 0 10px ' + palette.glow;
    valEl.style.color = palette.text;
}

function updateFuelUI(fuelValue) {
    const pct = Math.max(0, Math.min(100, Math.floor(fuelValue)));
    const valEl = document.getElementById('fuel-val');
    const barEl = document.getElementById('fuel-bar-fill');
    valEl.innerText = pct + '%';
    barEl.style.width = pct + '%';

    let color = '#34d399';
    if (pct <= 25) color = '#ef4444';
    else if (pct <= 60) color = '#fbbf24';

    valEl.style.color = color;
    barEl.style.backgroundColor = color;
}

function updateTimerDisplayUI(sec) {
    const timerEl = document.getElementById('timer-display');
    timerEl.innerText = sec + 's';
    if (!gameOver && sec > 0 && sec <= 5) {
        timerEl.classList.add('urgent');
        playSfx('countdown_tick', (6 - sec) / 5);
    } else {
        timerEl.classList.remove('urgent');
    }
}

function drawAngleDial(angleDeg, facing, prevAngleDeg) {
    const size = angleCanvas.width;
    const cx = size / 2;
    const cy = size / 2;
    const r = 54;

    actx.clearRect(0, 0, size, size);
    actx.strokeStyle = 'rgba(255,255,255,0.14)';
    actx.lineWidth = 2;
    actx.beginPath();
    actx.arc(cx, cy, r, 0, Math.PI * 2);
    actx.stroke();

    actx.strokeStyle = 'rgba(255,255,255,0.12)';
    actx.lineWidth = 1;
    actx.beginPath();
    actx.moveTo(cx - r + 5, cy);
    actx.lineTo(cx + r - 5, cy);
    actx.stroke();

    for (let deg = 0; deg < 360; deg += 30) {
        const rad = (deg * Math.PI) / 180;
        const innerR = r - 7;
        actx.strokeStyle = 'rgba(255,255,255,0.28)';
        actx.lineWidth = 1.4;
        actx.beginPath();
        actx.moveTo(cx + Math.cos(rad) * innerR, cy - Math.sin(rad) * innerR);
        actx.lineTo(cx + Math.cos(rad) * (r - 1), cy - Math.sin(rad) * (r - 1));
        actx.stroke();
    }

    if (prevAngleDeg !== null && prevAngleDeg !== undefined) {
        const pDrawDeg = facing === 1 ? prevAngleDeg : (180 - prevAngleDeg);
        const pRad = (pDrawDeg * Math.PI) / 180;
        const gx = cx + Math.cos(pRad) * (r - 6);
        const gy = cy - Math.sin(pRad) * (r - 6);

        actx.save();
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

    const drawDeg = facing === 1 ? angleDeg : (180 - angleDeg);
    const rad = (drawDeg * Math.PI) / 180;
    const tipX = cx + Math.cos(rad) * (r - 5);
    const tipY = cy - Math.sin(rad) * (r - 5);

    actx.strokeStyle = '#38bdf8';
    actx.lineWidth = 2.6;
    actx.lineCap = 'round';
    actx.beginPath();
    actx.moveTo(cx, cy);
    actx.lineTo(tipX, tipY);
    actx.stroke();

    actx.fillStyle = '#fbbf24';
    actx.beginPath();
    actx.arc(tipX, tipY, 4, 0, Math.PI * 2);
    actx.fill();

    actx.font = '900 15px Inter, sans-serif';
    actx.fillStyle = '#f8fafc';
    actx.textAlign = 'center';
    actx.fillText(angleDeg + '°', cx, cy + 23);
}

let soundEnabled = true;
let musicEnabled = true;
const AudioCtx = window.AudioContext || window.webkitAudioContext;
let audioCtx = null;
let lastStepSoundTime = 0;
let lastChargeSoundTime = 0;
let lastFlightSoundTime = 0;
let bgmInterval = null;
let bgmStep = 0;

function syncMusicButtonUI() {
    const btn = document.getElementById('music-btn');
    if (!btn) return;
    const active = soundEnabled && musicEnabled;
    btn.innerText = active ? '🎵' : '🎶';
    btn.classList.toggle('music-off', !active);
}

function initAudio() {
    if (!audioCtx) audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    if (soundEnabled && musicEnabled) startBattleMusic();
}

function startBattleMusic() {
    if (bgmInterval || !soundEnabled || !musicEnabled) return;
    const bassPattern = [110, 110, 130.81, 110, 146.83, 130.81, 98, 110];
    const leadPattern = [440, 0, 523.25, 493.88, 587.33, 0, 523.25, 659.25];

    bgmInterval = setInterval(() => {
        if (!soundEnabled || !musicEnabled || !audioCtx || audioCtx.state !== 'running') return;
        const now = audioCtx.currentTime;
        const isTense = !gameOver && ((turnTimer <= 6) || (p1 && p1.hp <= 35) || (p2 && p2.hp <= 35));
        const stepIdx = bgmStep % bassPattern.length;
        bgmStep++;

        const bassOsc = audioCtx.createOscillator();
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

        if (stepIdx % 2 === 0 || isTense) {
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

        const leadNote = leadPattern[stepIdx];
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

function stopBattleMusic() {
    if (bgmInterval) {
        clearInterval(bgmInterval);
        bgmInterval = null;
    }
}

function toggleMusic() {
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

function toggleSound() {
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

function playSfx(kind, ratioParam = 0) {
    if (!soundEnabled) return;
    initAudio();
    if (!audioCtx) return;

    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);

    switch (kind) {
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

function playExplosionSound(isDigger = false) {
    if (!soundEnabled) return;
    if (isDigger) {
        playSfx('dig_impact');
        return;
    }
    initAudio();
    if (!audioCtx) return;

    const bufferSize = audioCtx.sampleRate * 0.4;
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

const ambientParticles = Array.from({ length: 48 }, () => ({
    x: Math.random() * W,
    y: Math.random() * H,
    r: Math.random() * 2.5 + 0.9,
    speedY: Math.random() * 0.9 + 0.35
}));

const skyStars = Array.from({ length: 36 }, (_, i) => ({
    x: ((i * 197) % W) + 12,
    y: ((i * 83) % 210) + 18,
    r: (i % 3) * 0.7 + 1,
    phase: i * 0.7
}));

let terrain = [];
let ridgeFar = [];
let ridgeNear = [];

function buildTerrain(seed1 = Math.random() * Math.PI * 2, seed2 = Math.random() * Math.PI * 2) {
    for (let x = 0; x < W; x++) {
        const h = 465 + Math.sin(x * 0.0065 + seed1) * 75 + Math.cos(x * 0.018 + seed2) * 32;
        terrain[x] = Math.floor(h);
        ridgeFar[x] = Math.floor(245 + Math.sin(x * 0.004 + seed2) * 58 + Math.cos(x * 0.011 + seed1) * 24);
        ridgeNear[x] = Math.floor(330 + Math.cos(x * 0.0055 + seed1) * 48 + Math.sin(x * 0.015 + seed2) * 20);
    }
}

let particles = [];
let floatingTexts = [];
let damageBubbles = [];
let powerBursts = [];
let victoryWaves = [];
let projectiles = [];
let crates = [];

function spawnParticles(x, y, color, count = 24) {
    if (particles.length > 180) particles.splice(0, particles.length - 140);
    for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = Math.random() * 5 + 1.5;
        particles.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 1.5, r: Math.random() * 3.5 + 1.5, color, life: 1 });
    }
}

function spawnPowerBurst(x, y) {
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

function triggerVictoryFinishEffect(winnerUnit) {
    const cx = winnerUnit ? winnerUnit.x : W / 2;
    const cy = winnerUnit ? winnerUnit.y - 34 : H / 2;
    victoryWaves.push({ x: cx, y: cy, radius: 14, maxRadius: 420, alpha: 1, color: '#fbbf24' });
    victoryWaves.push({ x: cx, y: cy, radius: 6, maxRadius: 280, alpha: 0.9, color: '#38bdf8' });

    const colors = ['#fbbf24', '#38bdf8', '#34d399', '#fb7185', '#ffffff'];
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

function addDamageBubble(x, y, dmg, isCritical = false) {
    damageBubbles.push({ x, y, dmg, isCritical, scale: 0.25, vy: -1.4, life: 1.15 });
}

function addFloatingText(x, y, text, color) {
    floatingTexts.push({ x, y, text, color, life: 1 });
}

function isHiddenFromMe(unit) {
    if (!unit || !unit.isInvisible) return false;
    if (gameMode === 'online') return unit.id !== onlineRole;
    if (gameMode === 'bot' || gameMode === 'campaign') return unit.id === 'p2';
    if (gameMode === 'local2p') {
        const viewerId = turn === 'animating' ? lastShooter : turn;
        return unit.id !== viewerId;
    }
    return false;
}

class Stickman {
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

    get isInvisible() {
        return this.invisibleTurns > 0;
    }

    update() {
        this.x = Math.max(30, Math.min(W - 30, this.x));
        const groundY = terrain[Math.floor(this.x)] || H;
        this.y = groundY - 4;
        this.walkPhase = this.isMoving ? this.walkPhase + 0.26 : 0;

        if (this.y > H - 15 && !gameOver) {
            this.hp = 0;
            syncUI();
        }
    }

    drawFootHealthBar(footY, scale = 1) {
        const pct = Math.max(0, Math.min(100, (this.hp / Math.max(1, this.maxHp)) * 100));
        const palette = getHpColorSet(pct);
        const barW = Math.round(54 * scale);
        const barH = 7;
        const bx = this.x - barW / 2;
        const by = footY + 7;

        ctx.save();
        ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.roundRect(bx - 1, by - 1, barW + 2, barH + 2, 99);
        ctx.fill();
        ctx.stroke();

        if (pct > 0) {
            ctx.fillStyle = palette.main;
            ctx.shadowColor = palette.glow;
            ctx.shadowBlur = 9;
            ctx.beginPath();
            ctx.roundRect(bx, by, Math.max(4, (barW * pct) / 100), barH, 99);
            ctx.fill();
        }
        ctx.restore();
    }

    draw3DLimbSegment(x1, y1, x2, y2, thickness, fillStyle, outlineStyle = '#020617') {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        ctx.strokeStyle = outlineStyle;
        ctx.lineWidth = thickness + 4.6;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        ctx.strokeStyle = fillStyle;
        ctx.lineWidth = thickness;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.48)';
        ctx.lineWidth = Math.max(1.3, thickness * 0.3);
        ctx.beginPath();
        ctx.moveTo(x1 - 1.3, y1 - 1.3);
        ctx.lineTo(x2 - 1.3, y2 - 1.3);
        ctx.stroke();
        ctx.restore();
    }

    drawMonster(footY, hipY, shoulderY, headY, swing, drawAngle, rad, handX, handY) {
        const scale = this.isBoss ? 1.28 : 1.1;
        ctx.save();
        ctx.translate(this.x, footY);
        ctx.scale(scale, scale);
        ctx.translate(-this.x, -footY);

        const bodyGrad = ctx.createLinearGradient(this.x - 18, shoulderY, this.x + 18, footY);
        bodyGrad.addColorStop(0, '#ffffff');
        bodyGrad.addColorStop(0.32, this.frozenTurns > 0 ? '#7dd3fc' : this.color);
        bodyGrad.addColorStop(1, '#1e1b4b');

        if (turn === this.id && !gameOver) {
            ctx.strokeStyle = this.color;
            ctx.lineWidth = 2.6;
            ctx.beginPath();
            ctx.ellipse(this.x, footY + 2, 28, 6.5, 0, 0, Math.PI * 2);
            ctx.stroke();
        }

        const backLegX = this.x - swing * 0.95;
        const backKneeX = this.x - swing * 0.45;
        const backKneeY = (hipY + footY) * 0.5 - 3;
        this.draw3DLimbSegment(this.x, hipY, backKneeX, backKneeY, 6.4, '#312e81');
        this.draw3DLimbSegment(backKneeX, backKneeY, backLegX, footY, 5.8, '#312e81');

        this.draw3DLimbSegment(this.x, hipY, this.x, shoulderY, 8.2, bodyGrad);

        const frontLegX = this.x + swing * 0.95;
        const frontKneeX = this.x + swing * 0.45;
        const frontKneeY = (hipY + footY) * 0.5 - 3;
        this.draw3DLimbSegment(this.x, hipY, frontKneeX, frontKneeY, 6.8, bodyGrad);
        this.draw3DLimbSegment(frontKneeX, frontKneeY, frontLegX, footY, 6.0, bodyGrad);

        ctx.fillStyle = '#0f172a';
        ctx.strokeStyle = this.color;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(this.x - 16, shoulderY + 3);
        ctx.lineTo(this.x - 27, shoulderY - 12);
        ctx.lineTo(this.x - 6, shoulderY - 2);
        ctx.moveTo(this.x + 16, shoulderY + 3);
        ctx.lineTo(this.x + 27, shoulderY - 12);
        ctx.lineTo(this.x + 6, shoulderY - 2);
        ctx.fill();
        ctx.stroke();

        const elbowX = (this.x + handX) * 0.5 - this.facing * 4;
        const elbowY = (shoulderY + handY) * 0.5 + 4;
        this.draw3DLimbSegment(this.x, shoulderY, elbowX, elbowY, 5.6, '#f8fafc');
        this.draw3DLimbSegment(elbowX, elbowY, handX, handY, 5.2, '#e2e8f0');

        ctx.save();
        ctx.translate(handX, handY);
        ctx.rotate(-rad);
        ctx.fillStyle = '#090d16';
        ctx.strokeStyle = this.color;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.roundRect(-6, -6.5, 23, 13, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fb7185';
        ctx.fillRect(13, -3.5, 5, 7);
        ctx.restore();

        const headGrad = ctx.createRadialGradient(this.x - 4, headY - 5, 2, this.x, headY, 14);
        headGrad.addColorStop(0, '#475569');
        headGrad.addColorStop(0.6, '#0f172a');
        headGrad.addColorStop(1, '#020617');
        ctx.fillStyle = headGrad;
        ctx.strokeStyle = this.color;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(this.x, headY, 12.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = this.color;
        ctx.beginPath();
        ctx.moveTo(this.x - 9, headY - 7);
        ctx.lineTo(this.x - 17, headY - 22);
        ctx.lineTo(this.x - 3, headY - 11);
        ctx.moveTo(this.x + 9, headY - 7);
        ctx.lineTo(this.x + 17, headY - 22);
        ctx.lineTo(this.x + 3, headY - 11);
        ctx.fill();

        ctx.fillStyle = '#fb7185';
        ctx.beginPath();
        ctx.roundRect(this.x + (this.facing === 1 ? 1 : -10), headY - 4, 9.5, 5.2, 2);
        ctx.fill();

        ctx.restore();
    }

    draw() {
        if (isHiddenFromMe(this)) return;

        ctx.save();
        if (this.isInvisible) ctx.globalAlpha = 0.24;

        const footY = this.y;
        const hipY = footY - 22;
        const shoulderY = hipY - 22;
        const headY = shoulderY - 14;
        const swing = this.isMoving ? Math.sin(this.walkPhase) * 12 : 0;
        const drawAngle = this.facing === 1 ? this.angle : (180 - this.angle);
        const rad = (drawAngle * Math.PI) / 180;
        const handX = this.x + Math.cos(rad) * 22;
        const handY = shoulderY - Math.sin(rad) * 22;

        this.drawFootHealthBar(footY, this.isMonster ? (this.isBoss ? 1.28 : 1.1) : 1);

        if (this.isMonster) {
            this.drawMonster(footY, hipY, shoulderY, headY, swing, drawAngle, rad, handX, handY);
        } else {
            const limb3DGrad = ctx.createLinearGradient(this.x - 12, shoulderY, this.x + 14, footY);
            limb3DGrad.addColorStop(0, '#ffffff');
            limb3DGrad.addColorStop(0.5, this.frozenTurns > 0 ? '#7dd3fc' : '#f1f5f9');
            limb3DGrad.addColorStop(1, this.color);

            if (turn === this.id && !gameOver) {
                ctx.strokeStyle = powerArmed[this.id] ? '#fbbf24' : this.color;
                ctx.lineWidth = 2.6;
                ctx.beginPath();
                ctx.ellipse(this.x, footY + 2, 25, 6.2, 0, 0, Math.PI * 2);
                ctx.stroke();
            }

            ctx.fillStyle = this.color;
            ctx.globalAlpha = this.isInvisible ? 0.16 : 0.82;
            ctx.beginPath();
            ctx.moveTo(this.x, shoulderY + 1);
            ctx.lineTo(this.x - this.facing * (22 + Math.abs(swing) * 0.45), hipY + 8);
            ctx.lineTo(this.x - this.facing * 5, hipY + 9);
            ctx.closePath();
            ctx.fill();
            ctx.globalAlpha = this.isInvisible ? 0.24 : 1;

            const backLegX = this.x - swing * 0.9;
            const backKneeX = this.x - swing * 0.45;
            const backKneeY = (hipY + footY) * 0.5 - 2;
            this.draw3DLimbSegment(this.x, hipY, backKneeX, backKneeY, 5.6, this.color);
            this.draw3DLimbSegment(backKneeX, backKneeY, backLegX, footY, 5.0, this.color);

            this.draw3DLimbSegment(this.x, hipY, this.x, shoulderY, 7.2, limb3DGrad);

            const frontLegX = this.x + swing * 0.9;
            const frontKneeX = this.x + swing * 0.45;
            const frontKneeY = (hipY + footY) * 0.5 - 2;
            this.draw3DLimbSegment(this.x, hipY, frontKneeX, frontKneeY, 6.0, limb3DGrad);
            this.draw3DLimbSegment(frontKneeX, frontKneeY, frontLegX, footY, 5.4, limb3DGrad);

            ctx.fillStyle = '#0f172a';
            ctx.strokeStyle = this.color;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.roundRect(this.x - 8.5, shoulderY + 3, 17, 11, 4);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = this.color;
            ctx.beginPath();
            ctx.arc(this.x - this.facing * 7, shoulderY + 2, 5.2, 0, Math.PI * 2);
            ctx.arc(this.x + this.facing * 7, shoulderY + 2, 5.2, 0, Math.PI * 2);
            ctx.fill();

            const elbowX = (this.x + handX) * 0.5 - this.facing * 3.5;
            const elbowY = (shoulderY + handY) * 0.5 + 3.5;
            this.draw3DLimbSegment(this.x, shoulderY, elbowX, elbowY, 5.4, limb3DGrad);
            this.draw3DLimbSegment(elbowX, elbowY, handX, handY, 5.0, this.color);

            ctx.fillStyle = '#ffffff';
            ctx.strokeStyle = '#020617';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(this.x, shoulderY, 4.4, 0, Math.PI * 2);
            ctx.arc(this.x, hipY, 4.4, 0, Math.PI * 2);
            ctx.arc(elbowX, elbowY, 3.6, 0, Math.PI * 2);
            ctx.arc(frontKneeX, frontKneeY, 3.8, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            ctx.save();
            ctx.translate(handX, handY);
            ctx.rotate(-rad);
            ctx.fillStyle = '#0f172a';
            ctx.strokeStyle = '#f8fafc';
            ctx.lineWidth = 2.2;
            ctx.beginPath();
            ctx.roundRect(-5, -5.8, 21, 11.6, 3.5);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = powerArmed[this.id] ? '#fbbf24' : this.color;
            ctx.fillRect(12, -3.5, 5.5, 7);
            ctx.restore();

            const head3D = ctx.createRadialGradient(this.x - 4, headY - 4, 1.5, this.x, headY, 13);
            head3D.addColorStop(0, '#475569');
            head3D.addColorStop(0.65, '#0f172a');
            head3D.addColorStop(1, '#020617');
            ctx.beginPath();
            ctx.arc(this.x, headY, 12, 0, Math.PI * 2);
            ctx.fillStyle = head3D;
            ctx.fill();
            ctx.lineWidth = 4.2;
            ctx.strokeStyle = powerArmed[this.id] ? '#fbbf24' : this.color;
            ctx.stroke();

            ctx.fillStyle = powerArmed[this.id] ? '#fbbf24' : this.color;
            ctx.beginPath();
            ctx.roundRect(this.x + (this.facing === 1 ? 0 : -9.5), headY - 4.4, 9.5, 5.6, 2.2);
            ctx.fill();
        }

        ctx.font = '800 12.5px Inter, sans-serif';
        ctx.textAlign = 'center';
        const tags = [];
        if (this.isInvisible) tags.push('Görünmez ' + this.invisibleTurns + 'T');
        if (powerArmed[this.id]) tags.push('POWER +50%');
        const label = this.name + (tags.length ? ' (' + tags.join(' • ') + ')' : '');
        const labelY = headY - (this.isBoss ? 30 : 21);
        const tw = ctx.measureText(label).width;

        ctx.fillStyle = 'rgba(2, 6, 23, 0.72)';
        ctx.beginPath();
        ctx.roundRect(this.x - tw / 2 - 7, labelY - 12, tw + 14, 17, 6);
        ctx.fill();

        ctx.fillStyle = '#f8fafc';
        ctx.fillText(label, this.x, labelY);

        if (this.frozenTurns > 0) {
            ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
            ctx.strokeStyle = '#bae6fd';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.roundRect(this.x - 22, headY - 17, 44, 78, 9);
            ctx.fill();
            ctx.stroke();
        }

        if (turn === this.id && !gameOver && this.frozenTurns === 0 && !this.isMonster) {
            const aimEndX = handX + Math.cos(rad) * 86;
            const aimEndY = handY - Math.sin(rad) * 86;
            ctx.beginPath();
            ctx.setLineDash([4, 6]);
            ctx.moveTo(handX + Math.cos(rad) * 15, handY - Math.sin(rad) * 15);
            ctx.lineTo(aimEndX, aimEndY);
            ctx.strokeStyle = powerArmed[this.id] ? '#fbbf24' : 'rgba(251, 191, 36, 0.92)';
            ctx.lineWidth = powerArmed[this.id] ? 2.8 : 2.2;
            ctx.stroke();

            if (wind !== 0) {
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

    getMuzzle() {
        const shoulderY = this.y - 44;
        const drawAngle = this.facing === 1 ? this.angle : (180 - this.angle);
        const rad = (drawAngle * Math.PI) / 180;
        return { x: this.x + Math.cos(rad) * 26, y: shoulderY - Math.sin(rad) * 26, angle: drawAngle };
    }
}

class Shell {
    constructor(x, y, angle, power, ammoType, ownerId, isPlane = false, hasPowerBoost = false, damageMult = 1.0) {
        this.x = x;
        this.y = y;
        this.ownerId = ownerId;
        this.ammoType = ammoType;
        this.isPlane = isPlane;
        this.hasPowerBoost = hasPowerBoost;
        this.damageMult = damageMult;

        const rad = (angle * Math.PI) / 180;
        const speed = power * POWER_TO_SPEED;
        this.vx = Math.cos(rad) * speed;
        this.vy = -Math.sin(rad) * speed;
        this.radius = ammoType === 'digger' ? 8 : (hasPowerBoost ? 7.5 : 6);
        this.trail = [];
    }

    update() {
        this.trail.push({ x: this.x, y: this.y });
        if (this.trail.length > 16) this.trail.shift();
        this.vx += wind * 0.0045;
        this.vy += GRAVITY;
        this.x += this.vx;
        this.y += this.vy;

        const now = performance.now();
        if (now - lastFlightSoundTime > 95) {
            lastFlightSoundTime = now;
            const spd = Math.hypot(this.vx, this.vy);
            playSfx('flight_whistle', spd / 22);
        }
    }

    drawPlaneCraft() {
        const heading = Math.atan2(this.vy, this.vx);
        const flipY = Math.cos(heading) < 0 ? -1 : 1;

        ctx.save();
        ctx.translate(this.x, this.y);
        ctx.rotate(heading);
        ctx.scale(1, flipY);
        ctx.shadowColor = '#34d399';
        ctx.shadowBlur = 18;

        ctx.fillStyle = '#059669';
        ctx.beginPath();
        ctx.moveTo(-20, 0);
        ctx.lineTo(-27, -11);
        ctx.lineTo(-14, -3);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = '#f8fafc';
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

        ctx.fillStyle = '#34d399';
        ctx.beginPath();
        ctx.moveTo(4, 1);
        ctx.lineTo(-10, 14);
        ctx.lineTo(-16, 12);
        ctx.lineTo(-6, 1);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.ellipse(9, -2.5, 6, 2.6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    }

    draw() {
        const colorMap = { normal: '#fbbf24', digger: '#c084fc', ice: '#38bdf8' };
        const c = this.hasPowerBoost ? '#f43f5e' : (this.isPlane ? '#34d399' : (colorMap[this.ammoType] || '#fbbf24'));

        for (let i = 0; i < this.trail.length; i++) {
            const pt = this.trail[i];
            const ratio = i / this.trail.length;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, (this.isPlane ? 4.5 : this.radius) * ratio * 0.85, 0, Math.PI * 2);
            ctx.fillStyle = c;
            ctx.globalAlpha = ratio * 0.48;
            ctx.fill();
            ctx.globalAlpha = 1;
        }

        if (this.isPlane) {
            this.drawPlaneCraft();
            return;
        }

        ctx.save();
        ctx.shadowColor = c;
        ctx.shadowBlur = this.hasPowerBoost ? 22 : 14;
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.radius, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.restore();
    }
}

function addRage(who, amount) {
    if (!who) return;
    rage[who] = Math.min(100, Math.max(0, (rage[who] || 0) + amount));
    updateRageAndPowerUI();
}

function updateRageAndPowerUI() {
    const ctrlId = getCurrentControllerId();
    const curRage = Math.round(rage[ctrlId] || 0);
    const isArmed = !!powerArmed[ctrlId];

    const ringEl = document.getElementById('rage-ring');
    const rageLabelEl = document.getElementById('rage-sub-label');
    const powerBtn = document.getElementById('power-trigger-btn');
    const powerPctEl = document.getElementById('power-btn-pct');

    const deg = Math.round((curRage / 100) * 360);
    ringEl.style.setProperty('--rage-deg', deg + 'deg');

    if (isArmed) {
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

function activatePowerBoost() {
    if (!canLocalControl()) return;
    const ctrlId = getCurrentControllerId();
    if ((rage[ctrlId] || 0) < 50 || powerArmed[ctrlId]) return;

    rage[ctrlId] = 0;
    powerArmed[ctrlId] = true;
    playSfx('power_burst');
    shakeTime = 10;
    shakeIntensity = 6;

    const unit = ctrlId === 'p1' ? p1 : p2;
    if (unit && !isHiddenFromMe(unit)) {
        spawnPowerBurst(unit.x, unit.y - 28);
        addFloatingText(unit.x, unit.y - 72, '⚡ POWER +50% HASAR!', '#fbbf24');
    }

    sendNet({ type: 'activate_power', player: ctrlId });
    updateRageAndPowerUI();
    syncUI();
}

function detonate(shell) {
    const { x, y, ammoType, ownerId, hasPowerBoost, damageMult } = shell;
    const mult = (hasPowerBoost ? 1.5 : 1.0) * (damageMult || 1.0);

    playExplosionSound(ammoType === 'digger');
    shakeTime = hasPowerBoost ? 18 : 13;
    shakeIntensity = (ammoType === 'digger' ? 9 : 6) * (hasPowerBoost ? 1.35 : 1.0);

    const radius = ammoType === 'digger' ? 86 : (ammoType === 'ice' ? 48 : 52);
    const pColor = hasPowerBoost ? '#f43f5e' : (ammoType === 'digger' ? '#c084fc' : (ammoType === 'ice' ? '#38bdf8' : '#fbbf24'));
    if (hasPowerBoost) spawnPowerBurst(x, y);
    else spawnParticles(x, y, pColor, ammoType === 'digger' ? 32 : 26);

    for (let i = Math.floor(x - radius); i <= Math.floor(x + radius); i++) {
        if (i >= 0 && i < W) {
            const dx = i - x;
            const dy = Math.sqrt(Math.max(0, radius * radius - dx * dx));
            if (terrain[i] < y + dy) terrain[i] = Math.max(terrain[i], Math.floor(y + dy));
        }
    }

    let hitAnyTarget = false;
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

    if (ownerId) addRage(ownerId, hitAnyTarget ? 18 : 10);
}

let p1, p2;
let selectedSpecialAmmo = null;
let planeSelectedThisTurn = false;
let healedThisTurn = { p1: false, p2: false };
let healUsedTotal = { p1: false, p2: false };
let iceCooldown = { p1: 0, p2: 0 };
let planeCooldown = { p1: 0, p2: 0 };
let stealthUsedTotal = { p1: false, p2: false };
let socket = null;

function stopSearchTimer() {
    if (searchTimerInterval) {
        clearInterval(searchTimerInterval);
        searchTimerInterval = null;
    }
}

function startSearchTimer(mode = 'quick') {
    stopSearchTimer();
    searchElapsedSec = 0;
    const elapsedEl = document.getElementById('dance-elapsed-label');
    if (elapsedEl) elapsedEl.innerText = '00:00';
    document.getElementById('status-msg').innerText = mode === 'room'
        ? (activeRoomIsPublic
            ? 'Herkese açık oda kuruldu! Açık odalar listesinden veya kodla girilebilir.'
            : 'Özel oda kuruldu! Kod veya bağlantı ile arkadaşını davet edebilirsin.')
        : 'Rakip aranıyor... (0s)';

    searchTimerInterval = setInterval(() => {
        searchElapsedSec++;
        const mm = String(Math.floor(searchElapsedSec / 60)).padStart(2, '0');
        const ss = String(searchElapsedSec % 60).padStart(2, '0');
        if (elapsedEl) elapsedEl.innerText = mm + ':' + ss;

        if (mode === 'quick') {
            document.getElementById('status-msg').innerText = 'Rakip aranıyor... (' + searchElapsedSec + 's) • Online arena aktif';
            if (searchElapsedSec >= 30) {
                const warmupBox = document.getElementById('bot-warmup-box');
                if (warmupBox) warmupBox.style.display = 'flex';
            }
        }
    }, 1000);
}

function openMenu() {
    stopSearchTimer();
    stopOpenRoomsPoll();
    hideDanceLobby();
    hideReadyLobby();
    document.getElementById('join-room-panel').style.display = 'none';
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
    syncAuthUI();
}

function startOffline(mode) {
    stopOpenRoomsPoll();
    toggleAuthPanel(false);
    hideDanceLobby();
    hideReadyLobby();
    document.getElementById('join-room-panel').style.display = 'none';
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

function startQuickMatch() {
    stopOpenRoomsPoll();
    toggleAuthPanel(false);
    activeStageConfig = null;
    const myName = getNickname();
    connectSocket((ws) => {
        ws.send(JSON.stringify({
            type: 'quick_match',
            name: myName,
            playerId: myIdentity.playerId
        }));
    });
}

function createRoom() {
    stopOpenRoomsPoll();
    toggleAuthPanel(false);
    activeStageConfig = null;
    const myName = getNickname();
    const code = generateInviteCode();
    activeInviteRoomCode = code;
    activeRoomIsPublic = isPublicRoomChoice;

    connectSocket((ws) => {
        ws.send(JSON.stringify({
            type: 'join_room',
            room: code,
            name: myName,
            isPublic: activeRoomIsPublic,
            playerId: myIdentity.playerId
        }));
        showDanceLobby('room', code, activeRoomIsPublic);
        startSearchTimer('room');
    });
}

function joinInvitedRoom(code) {
    stopOpenRoomsPoll();
    toggleAuthPanel(false);
    document.getElementById('join-room-panel').style.display = 'none';
    activeStageConfig = null;
    const myName = getNickname();
    connectSocket((ws) => {
        ws.send(JSON.stringify({
            type: 'join_room',
            room: code,
            name: myName,
            playerId: myIdentity.playerId
        }));
    });
}

function cancelWaiting() {
    stopSearchTimer();
    stopOpenRoomsPoll();
    hideDanceLobby();
    hideReadyLobby();
    document.getElementById('join-room-panel').style.display = 'none';
    if (socket) {
        socket.send(JSON.stringify({ type: 'cancel_search' }));
        socket.close();
        socket = null;
    }
    document.getElementById('main-buttons').style.display = 'flex';
    document.getElementById('cancel-wait-btn').style.display = 'none';
    document.getElementById('status-msg').innerText = '';
}

function connectSocket(onOpenCallback, isReconnect = false) {
    if (socket) socket.close();
    if (!isReconnect) {
        document.getElementById('main-buttons').style.display = 'none';
        document.getElementById('cancel-wait-btn').style.display = 'block';
        document.getElementById('status-msg').innerText = 'Online sunucuya bağlanılıyor...';
    }

    socket = new WebSocket(WS_URL);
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
            showDanceLobby('room', msg.room || activeInviteRoomCode, msg.isPublic !== false);
            startSearchTimer('room');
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

            document.getElementById('conn-badge').innerText = 'ONLINE VS';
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

function sendNet(payload) {
    if (gameMode === 'online' && socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(payload));
    }
}

function getActiveUnit() {
    return turn === 'p1' ? p1 : p2;
}

function canLocalControl() {
    if (gameOver || turn === 'animating') return false;
    if (document.getElementById('vs-countdown-overlay').style.display === 'flex') return false;
    const active = getActiveUnit();
    if (active && active.frozenTurns > 0) return false;
    if (gameMode === 'bot' || gameMode === 'campaign') return turn === 'p1';
    if (gameMode === 'local2p') return true;
    if (gameMode === 'online') return turn === onlineRole;
    return false;
}

function getCurrentControllerId() {
    if (gameMode === 'online') return onlineRole;
    if (gameMode === 'local2p') return turn === 'animating' ? lastShooter : turn;
    return 'p1';
}

function refreshActionButtonsUI() {
    const ctrlId = getCurrentControllerId();
    const ctrlUnit = ctrlId === 'p1' ? p1 : p2;

    const diggerBtn = document.getElementById('ammo-digger');
    const iceBtn = document.getElementById('ammo-ice');
    const planeBtn = document.getElementById('sk-plane');
    const stealthBtn = document.getElementById('sk-stealth');
    const healBtn = document.getElementById('sk-heal');

    const diggerBlockedByHeal = !!healedThisTurn[ctrlId];
    diggerBtn.disabled = diggerBlockedByHeal;
    diggerBtn.classList.toggle('ammo-digger-active', !diggerBlockedByHeal && selectedSpecialAmmo === 'digger');

    const iceCd = iceCooldown[ctrlId] || 0;
    iceBtn.disabled = iceCd > 0;
    iceBtn.innerText = iceCd > 0 ? '❄️ Buz (' + iceCd + 'T)' : '❄️ Buz (3T)';
    iceBtn.classList.toggle('ammo-ice-active', iceCd === 0 && selectedSpecialAmmo === 'ice');

    const planeCd = planeCooldown[ctrlId] || 0;
    planeBtn.disabled = planeCd > 0;
    planeBtn.innerText = planeCd > 0 ? '✈️ Uçak (' + planeCd + 'T)' : '✈️ Uçak (3T)';
    planeBtn.classList.toggle('active', planeCd === 0 && planeSelectedThisTurn);

    if (ctrlUnit && ctrlUnit.invisibleTurns > 0) {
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

    if (healBtn) {
        if (healUsedTotal[ctrlId]) {
            healBtn.innerText = '✚ Kullanıldı';
            healBtn.disabled = true;
        } else {
            healBtn.innerText = '✚ +25 Can';
            healBtn.disabled = !ctrlUnit || ctrlUnit.hp >= 100 || ctrlUnit.fuel < 50;
        }
    }

    updateRageAndPowerUI();
}

function toggleSpecialAmmo(type) {
    if (!canLocalControl()) return;
    const ctrlId = getCurrentControllerId();
    if (type === 'digger' && healedThisTurn[ctrlId]) return;
    if (type === 'ice' && (iceCooldown[ctrlId] || 0) > 0) return;

    if (selectedSpecialAmmo === type) {
        selectedSpecialAmmo = null;
        playSfx('ui_back');
    } else {
        selectedSpecialAmmo = type;
        planeSelectedThisTurn = false;
        playSfx(type === 'digger' ? 'digger_on' : 'ice_on');
    }
    refreshActionButtonsUI();
}

function togglePlaneSkill() {
    if (!canLocalControl()) return;
    const ctrlId = getCurrentControllerId();
    if ((planeCooldown[ctrlId] || 0) > 0) return;

    planeSelectedThisTurn = !planeSelectedThisTurn;
    if (planeSelectedThisTurn) selectedSpecialAmmo = null;
    playSfx(planeSelectedThisTurn ? 'plane_on' : 'ui_back');
    refreshActionButtonsUI();
}

function activateStealth() {
    if (!canLocalControl()) return;
    const ctrlId = getCurrentControllerId();
    const unit = getActiveUnit();
    if (stealthUsedTotal[ctrlId] || unit.invisibleTurns > 0) return;

    stealthUsedTotal[ctrlId] = true;
    unit.invisibleTurns = 2;
    playSfx('stealth_on');
    spawnParticles(unit.x, unit.y - 25, '#94a3b8', 18);
    addFloatingText(unit.x, unit.y - 60, 'GÖRÜNMEZ (2T) 👻', '#cbd5e1');
    sendNet({ type: 'activate_stealth' });
    refreshActionButtonsUI();
    syncUI();
}

function useHeal() {
    if (!canLocalControl()) return;
    const who = getCurrentControllerId();
    if (healUsedTotal[who]) return;

    const unit = who === 'p1' ? p1 : p2;
    if (!unit || unit.hp >= 100 || unit.fuel < 50) return;

    unit.fuel = Math.max(0, unit.fuel - 50);
    healUsedTotal[who] = true;
    healedThisTurn[who] = true;
    if (selectedSpecialAmmo === 'digger') selectedSpecialAmmo = null;

    const amt = Math.min(25, 100 - unit.hp);
    unit.hp += amt;
    playSfx('heal_use');
    spawnParticles(unit.x, unit.y - 25, '#34d399', 22);
    addFloatingText(unit.x, unit.y - 60, '+' + amt + ' CAN (-50⚡)', '#34d399');
    sendNet({ type: 'use_heal' });
    refreshActionButtonsUI();
    syncUI();
}

function setupMatch(themeKey, seed1, seed2, initialWind, name1, name2, stageCfg = null, opts = {}) {
    activeStageConfig = stageCfg;
    currentThemeKey = THEMES[themeKey] ? themeKey : 'cyber';
    buildTerrain(seed1, seed2);

    p1 = new Stickman('p1', 180, '#38bdf8', 'rgba(56, 189, 248, 0.55)', name1);
    p2 = stageCfg
        ? new Stickman('p2', 1020, stageCfg.monsterColor, stageCfg.monsterGlow, name2, {
            maxHp: stageCfg.monsterHp,
            isMonster: true,
            isBoss: stageCfg.isBoss,
            archetype: stageCfg.archetype
        })
        : new Stickman('p2', 1020, '#fb7185', 'rgba(251, 113, 133, 0.55)', name2);

    const stageTag = document.getElementById('stage-banner-tag');
    if (stageCfg) {
        stageTag.style.display = 'block';
        stageTag.innerText = stageCfg.isBoss ? '👑 BÖLÜM ' + stageCfg.stage + '/50 • BOSS' : '🐉 BÖLÜM ' + stageCfg.stage + '/50';
    } else {
        stageTag.style.display = 'none';
    }

    document.getElementById('p1-label').innerText = name1;
    document.getElementById('p2-label').innerText = name2;
    document.getElementById('gameover-modal').style.display = 'none';
    document.getElementById('share-feedback').innerText = '';
    rematchRequestedByMe = false;
    toggleQuickMenu(false);

    projectiles = [];
    particles = [];
    floatingTexts = [];
    damageBubbles = [];
    powerBursts = [];
    victoryWaves = [];
    crates = [];
    critCounterByPlayer = { p1: 0, p2: 0 };
    lastShotPower = { p1: null, p2: null };
    lastShotAngle = { p1: null, p2: null };

    rage = { p1: 0, p2: 0 };
    powerArmed = { p1: false, p2: false };

    selectedSpecialAmmo = null;
    planeSelectedThisTurn = false;
    healedThisTurn = { p1: false, p2: false };
    healUsedTotal = { p1: false, p2: false };
    iceCooldown = { p1: 0, p2: 0 };
    planeCooldown = { p1: 0, p2: 0 };
    stealthUsedTotal = { p1: false, p2: false };

    turn = 'p1';
    lastShooter = 'p1';
    gameOver = false;
    previousWind = null;
    wind = initialWind;

    refreshActionButtonsUI();
    updateWindUI();
    updateTurnBanner();
    syncMyGhostMarker();
    syncUI();
    if (!opts.skipStart) {
        startLocalTimerIfNeeded();
    }
}

function updateTurnBanner() {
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

function getNextLocalWind() {
    if (activeStageConfig) {
        const mw = activeStageConfig.maxWind || 5;
        return Math.floor(Math.random() * (mw * 2 + 1)) - mw;
    }
    return Math.floor(Math.random() * 11) - 5;
}

function startLocalTimerIfNeeded() {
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

const keys = { left: false, right: false, up: false, down: false };
let isCharging = false;
let power = 0;

function bindControl(id, key) {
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

bindControl('btn-left', 'left');
bindControl('btn-right', 'right');
bindControl('btn-up', 'up');
bindControl('btn-down', 'down');

const fireBtn = document.getElementById('fire-btn');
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

function endCharge(e) {
    if (e) e.preventDefault();
    if (isCharging) {
        isCharging = false;
        const finalPower = Math.max(12, Math.round(power));
        const active = getActiveUnit();

        let shotAmmo = 'normal';
        if (selectedSpecialAmmo === 'digger' && !healedThisTurn[active.id]) {
            shotAmmo = 'digger';
        } else if (selectedSpecialAmmo === 'ice' && (iceCooldown[active.id] || 0) === 0) {
            shotAmmo = 'ice';
            iceCooldown[active.id] = 3;
        }

        const usePlane = planeSelectedThisTurn && (planeCooldown[active.id] || 0) === 0;
        if (usePlane) planeCooldown[active.id] = 3;
        const usePowerBoost = !!powerArmed[active.id];

        selectedSpecialAmmo = null;
        planeSelectedThisTurn = false;
        refreshActionButtonsUI();

        launchShot(active.id, finalPower, shotAmmo, usePlane, usePowerBoost);
        sendNet({ type: 'fire', shooter: active.id, shotPower: finalPower, ammo: shotAmmo, isPlane: usePlane, powerBoost: usePowerBoost });

        power = 0;
        document.getElementById('power-fill').style.width = '0%';
    }
}

fireBtn.addEventListener('touchstart', beginCharge);
fireBtn.addEventListener('touchend', endCharge);
fireBtn.addEventListener('mousedown', beginCharge);
fireBtn.addEventListener('mouseup', endCharge);

window.addEventListener('keydown', (e) => {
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

function syncMyGhostMarker() {
    const ghostFill = document.getElementById('ghost-power-fill');
    const badge = document.getElementById('prev-power-badge');

    let ownerToShow = null;
    if (gameMode === 'online') {
        if (turn === onlineRole) ownerToShow = onlineRole;
    } else if (gameMode === 'bot' || gameMode === 'campaign') {
        if (turn === 'p1') ownerToShow = 'p1';
    } else if (gameMode === 'local2p') {
        if (turn === 'p1' || turn === 'p2') ownerToShow = turn;
    }

    const prevVal = ownerToShow ? lastShotPower[ownerToShow] : null;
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

function launchShot(shooterId, shotPower, ammo = 'normal', isPlane = false, hasPowerBoost = false) {
    const shooter = shooterId === 'p1' ? p1 : p2;
    const boost = hasPowerBoost || !!powerArmed[shooterId];
    powerArmed[shooterId] = false;

    lastShooter = shooterId;
    lastShotPower[shooterId] = Math.round(shotPower);
    lastShotAngle[shooterId] = shooter.angle;
    syncMyGhostMarker();
    updateRageAndPowerUI();
    syncUI();

    turn = 'animating';
    const muzzle = shooter.getMuzzle();

    if (boost) {
        playSfx('power_burst');
        shakeTime = 14;
        shakeIntensity = 8;
        if (!isHiddenFromMe(shooter)) spawnPowerBurst(muzzle.x, muzzle.y);
    } else if (isPlane) playSfx('fire_plane');
    else if (ammo === 'digger') playSfx('fire_digger');
    else if (ammo === 'ice') playSfx('fire_ice');
    else playSfx('fire_normal');

    const dmgMult = (gameMode === 'campaign' && shooterId === 'p2' && activeStageConfig)
        ? activeStageConfig.damageMult
        : 1.0;

    lastFlightSoundTime = performance.now();
    projectiles.push(new Shell(muzzle.x, muzzle.y, muzzle.angle, shotPower, ammo, shooterId, isPlane, boost, dmgMult));
}

function formatWindLabel(val) {
    return val === 0 ? 'Sakin (0)' : (val > 0 ? '→ ' + val : '← ' + Math.abs(val));
}

function updateWindUI() {
    document.getElementById('wind-display').innerText = 'Rüzgar: ' + formatWindLabel(wind);
    const ghostEl = document.getElementById('prev-wind-ghost');
    if (previousWind === null || previousWind === undefined) {
        ghostEl.style.display = 'none';
    } else {
        ghostEl.style.display = 'block';
        ghostEl.innerText = 'Önceki Rüzgar: ' + formatWindLabel(previousWind);
    }
}

function runAI() {
    if (gameOver || (gameMode !== 'bot' && gameMode !== 'campaign')) return;
    setTimeout(() => {
        if (gameOver || turn !== 'p2') return;
        const dx = p1.x - p2.x;
        p2.facing = dx > 0 ? 1 : -1;

        const spread = (gameMode === 'campaign' && activeStageConfig) ? activeStageConfig.accuracySpread : 6;
        const angleJitter = (Math.random() * 2 - 1) * Math.min(8, spread * 0.7);
        p2.angle = Math.round(Math.max(25, Math.min(72, 48 + angleJitter)));

        const dist = Math.abs(dx);
        const sin2Theta = Math.sin((p2.angle * 2 * Math.PI) / 180);
        const basePower = Math.sqrt((dist * GRAVITY) / Math.max(0.35, sin2Theta)) / POWER_TO_SPEED;
        const windComp = -wind * p2.facing * 1.65;
        const powerJitter = (Math.random() * 2 - 1) * spread;
        const finalPower = Math.round(Math.min(100, Math.max(20, basePower + windComp + powerJitter)));

        let aiAmmo = 'normal';
        if (gameMode === 'campaign' && activeStageConfig && activeStageConfig.preferredAmmo !== 'normal' && Math.random() < 0.35) {
            aiAmmo = activeStageConfig.preferredAmmo;
        }

        let botBoost = false;
        if (rage.p2 >= 50) { rage.p2 = 0; botBoost = true; }
        launchShot('p2', finalPower, aiAmmo, false, botBoost);
    }, 850);
}

function onProjectilesFinished() {
    if (gameOver) return;
    if (gameMode === 'online') {
        if (lastShooter === onlineRole) sendNet({ type: 'turn_resolved', shooter: onlineRole });
    } else {
        const next = lastShooter === 'p1' ? 'p2' : 'p1';
        const crate = Math.random() < 0.45 ? { id: Date.now(), x: Math.floor(260 + Math.random() * 680), kind: Math.random() < 0.5 ? 'heal' : 'energy' } : null;
        applyTurnTransition(next, getNextLocalWind(), crate);
    }
}

function applyTurnTransition(nextPlayer, newWind, crateData, serverState = null, combatData = null) {
    if (gameOver) return;
    previousWind = wind;
    wind = newWind;
    updateWindUI();
    if (crateData) crates.push({ id: crateData.id, x: crateData.x, y: 40, kind: crateData.kind });

    if (combatData && combatData.p1 && combatData.p2) {
        rage.p1 = combatData.p1.rage;
        rage.p2 = combatData.p2.rage;
        powerArmed.p1 = !!combatData.p1.powerArmed;
        powerArmed.p2 = !!combatData.p2.powerArmed;
    }

    const unit = nextPlayer === 'p1' ? p1 : p2;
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

    healedThisTurn[nextPlayer] = false;
    selectedSpecialAmmo = null;
    planeSelectedThisTurn = false;

    turn = nextPlayer;
    unit.fuel = 100;
    playSfx('turn_start');
    syncMyGhostMarker();
    updateTurnBanner();
    refreshActionButtonsUI();

    if (unit.frozenTurns > 0) {
        unit.frozenTurns = 0;
        document.getElementById('turn-text').innerText = unit.name + ' BUZ ÇÖZÜYOR...';
        setTimeout(() => { lastShooter = nextPlayer; onProjectilesFinished(); }, 950);
        return;
    }

    if ((gameMode === 'bot' || gameMode === 'campaign') && nextPlayer === 'p2') runAI();
    startLocalTimerIfNeeded();
    syncUI();
}

function syncUI() {
    if (!p1 || !p2) return;
    updateHpBarVisual('p1', p1.hp, p1.maxHp || 100);
    updateHpBarVisual('p2', p2.hp, p2.maxHp || 100);

    const viewUnit = gameMode === 'online' ? (onlineRole === 'p1' ? p1 : p2) : (turn === 'p2' && gameMode === 'local2p' ? p2 : p1);
    updateFuelUI(viewUnit.fuel);
    drawAngleDial(viewUnit.angle, viewUnit.facing, lastShotAngle[viewUnit.id]);
    refreshActionButtonsUI();

    if ((p1.hp <= 0 || p2.hp <= 0) && !gameOver) {
        gameOver = true;
        clearInterval(localTimerInterval);
        sessionStorage.removeItem(RECONNECT_KEY);
        document.getElementById('timer-display').classList.remove('urgent');

        const p1Won = p1.hp > 0;
        const winnerUnit = p1Won ? p1 : p2;
        const localPlayerId = gameMode === 'online' ? onlineRole : 'p1';
        const localWon = winnerUnit.id === localPlayerId;

        if (localWon) winStreak += 1;
        else winStreak = 0;
        localStorage.setItem(STREAK_STORAGE_KEY, String(winStreak));

        if (gameMode === 'online') {
            sendNet({
                type: 'match_end',
                winnerRole: winnerUnit.id,
                streak: Math.max(1, winStreak)
            });
        }

        const displayStreak = Math.max(1, winStreak);
        const winnerCrits = critCounterByPlayer[winnerUnit.id] || 0;

        lastMatchSummary = {
            winnerName: winnerUnit.name,
            winnerId: winnerUnit.id,
            remainingHp: winnerUnit.hp,
            critCount: winnerCrits,
            streak: displayStreak
        };

        triggerVictoryFinishEffect(winnerUnit);

        document.getElementById('stat-hp').innerText = winnerUnit.hp + ' HP';
        document.getElementById('stat-crit').innerText = String(winnerCrits);
        document.getElementById('stat-streak').innerText = '🔥 ' + displayStreak;

        const modal = document.getElementById('gameover-modal');
        const title = document.getElementById('modal-title');
        const sub = document.getElementById('modal-sub');
        const rematchBtn = document.getElementById('rematch-btn');
        rematchBtn.disabled = false;

        if (gameMode === 'campaign') {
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

        setTimeout(() => {
            modal.style.display = 'flex';
        }, 420);
    }
}

let lastSentMoveTime = 0;

function drawModernArenaBackground(theme, nowSec) {
    const skyGrad = ctx.createLinearGradient(0, 0, 0, H);
    skyGrad.addColorStop(0, theme.skyTop);
    skyGrad.addColorStop(0.55, theme.skyMid);
    skyGrad.addColorStop(1, theme.skyBot);
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, W, H);

    skyStars.forEach((st) => {
        const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(nowSec * 1.8 + st.phase));
        ctx.fillStyle = theme.style === 'desert' ? 'rgba(253, 224, 71, ' + twinkle + ')' : 'rgba(255, 255, 255, ' + twinkle + ')';
        ctx.beginPath();
        ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
        ctx.fill();
    });

    const sunX = theme.style === 'desert' ? W * 0.76 : (theme.style === 'glacier' ? W * 0.22 : W * 0.5);
    const sunY = theme.style === 'desert' ? 145 : 115;
    const sunGrad = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, 175);
    if (theme.style === 'desert') {
        sunGrad.addColorStop(0, 'rgba(251, 191, 36, 0.38)');
        sunGrad.addColorStop(1, 'rgba(251, 191, 36, 0)');
    } else if (theme.style === 'glacier') {
        sunGrad.addColorStop(0, 'rgba(186, 230, 253, 0.32)');
        sunGrad.addColorStop(1, 'rgba(186, 230, 253, 0)');
    } else {
        sunGrad.addColorStop(0, 'rgba(56, 189, 248, 0.24)');
        sunGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
    }
    ctx.fillStyle = sunGrad;
    ctx.beginPath();
    ctx.arc(sunX, sunY, 175, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = theme.ridgeFar;
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let x = 0; x < W; x += 4) ctx.lineTo(x, ridgeFar[x] || 280);
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = theme.ridgeNear;
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let x = 0; x < W; x += 4) ctx.lineTo(x, ridgeNear[x] || 350);
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = theme.particle;
    ambientParticles.forEach(ap => {
        ap.x += wind * 0.5 + (theme.style === 'desert' ? 0.4 : 0);
        ap.y += theme.style === 'glacier' ? ap.speedY * 1.15 : ap.speedY;
        if (ap.x < 0) ap.x = W;
        if (ap.x > W) ap.x = 0;
        if (ap.y > H) ap.y = 0;
        ctx.beginPath();
        ctx.arc(ap.x, ap.y, ap.r, 0, Math.PI * 2);
        ctx.fill();
    });
}

function drawModernTerrain(theme) {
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

    ctx.save();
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

    ctx.strokeStyle = 'rgba(2, 6, 23, 0.75)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    for (let x = 0; x < W; x++) {
        if (x === 0) ctx.moveTo(x, terrain[x] + 3);
        else ctx.lineTo(x, terrain[x] + 3);
    }
    ctx.stroke();

    ctx.save();
    ctx.shadowColor = theme.crustGlow;
    ctx.shadowBlur = 12;
    ctx.strokeStyle = theme.crust;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    for (let x = 0; x < W; x++) {
        if (x === 0) ctx.moveTo(x, terrain[x]);
        else ctx.lineTo(x, terrain[x]);
    }
    ctx.stroke();
    ctx.restore();
}

function loop(now = 0) {
    const theme = THEMES[currentThemeKey] || THEMES.cyber;
    drawModernArenaBackground(theme, now / 1000);

    ctx.save();
    if (shakeTime > 0) {
        ctx.translate((Math.random() - 0.5) * shakeIntensity * 2, (Math.random() - 0.5) * shakeIntensity * 2);
        shakeTime--;
    }

    if (terrain.length > 0) drawModernTerrain(theme);

    if (!gameOver && p1 && p2) {
        const active = getActiveUnit();
        active.isMoving = false;

        if (canLocalControl()) {
            let moved = false;
            if ((keys.left || keys.right) && active.fuel > 0) {
                const dir = keys.left ? -1 : 1;
                active.facing = dir;
                active.x += dir * 2.5;
                active.fuel = Math.max(0, active.fuel - 0.65);
                active.isMoving = true;
                moved = true;
                updateFuelUI(active.fuel);
                refreshActionButtonsUI();
                const nowMs = performance.now();
                if (nowMs - lastStepSoundTime > 175) {
                    lastStepSoundTime = nowMs;
                    playSfx('walk_step');
                }
            }
            if (keys.up) { active.angle = Math.min(85, active.angle + 1); moved = true; }
            if (keys.down) { active.angle = Math.max(5, active.angle - 1); moved = true; }

            if (moved) {
                drawAngleDial(active.angle, active.facing, lastShotAngle[active.id]);
                const nowMs = performance.now();
                if (nowMs - lastSentMoveTime > 55) {
                    lastSentMoveTime = nowMs;
                    sendNet({ type: 'sync_move', x: active.x, angle: active.angle, facing: active.facing, fuel: active.fuel });
                }
            }
        }

        if (isCharging && canLocalControl()) {
            power = Math.min(100, power + 1.55);
            document.getElementById('power-fill').style.width = power + '%';
            const nowMs = performance.now();
            if (nowMs - lastChargeSoundTime > 110) {
                lastChargeSoundTime = nowMs;
                playSfx('charge_tick', power / 100);
            }
        }

        p1.update();
        p2.update();
        p1.draw();
        p2.draw();

        for (let i = crates.length - 1; i >= 0; i--) {
            const c = crates[i];
            const gY = (terrain[Math.floor(c.x)] || H) - 14;
            if (c.y < gY) c.y += 4;
            else c.y = gY;

            ctx.fillStyle = c.kind === 'heal' ? '#10b981' : '#38bdf8';
            ctx.beginPath();
            ctx.roundRect(c.x - 13, c.y - 13, 26, 26, 6);
            ctx.fill();
            ctx.fillStyle = '#090d16';
            ctx.font = 'bold 14px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(c.kind === 'heal' ? '+' : '⚡', c.x, c.y + 5);

            [p1, p2].forEach(u => {
                if (Math.hypot(u.x - c.x, (u.y - 20) - c.y) < 32) {
                    if (c.kind === 'heal') u.hp = Math.min(100, u.hp + 25);
                    else u.fuel = 100;
                    addFloatingText(u.x, u.y - 55, c.kind === 'heal' ? '+25 CAN' : '+100 ENERJİ', '#34d399');
                    if (gameMode === 'online' && u.id === onlineRole) {
                        sendNet({ type: 'collect_crate', crateId: c.id, kind: c.kind });
                    }
                    crates.splice(i, 1);
                    syncUI();
                }
            });
        }
    }

    for (let i = projectiles.length - 1; i >= 0; i--) {
        const s = projectiles[i];
        s.update();
        s.draw();
        const groundY = terrain[Math.floor(s.x)] || H;
        let hitTarget = false;
        [p1, p2].forEach(u => {
            if (Math.hypot(u.x - s.x, (u.y - 26) - s.y) < 25) hitTarget = true;
        });

        if (hitTarget || s.y >= groundY) {
            if (s.isPlane) {
                const impactX = Math.max(80, Math.min(W - 80, s.x));
                for (let k = -2; k <= 2; k++) {
                    const bx = impactX + k * 42;
                    const by = (terrain[Math.floor(bx)] || groundY) - 10;
                    detonate(new Shell(bx, by, 90, 0, 'normal', s.ownerId, false, s.hasPowerBoost, s.damageMult));
                }
            } else {
                detonate(s);
            }
            projectiles.splice(i, 1);
            if (projectiles.length === 0 && !gameOver) onProjectilesFinished();
        } else if (s.x < -60 || s.x > W + 60 || s.y > H + 60) {
            projectiles.splice(i, 1);
            if (projectiles.length === 0 && !gameOver) onProjectilesFinished();
        }
    }

    for (let i = powerBursts.length - 1; i >= 0; i--) {
        const pb = powerBursts[i];
        pb.radius += (pb.maxRadius - pb.radius) * 0.22;
        pb.alpha -= 0.055;
        if (pb.alpha <= 0) { powerBursts.splice(i, 1); continue; }
        ctx.save();
        ctx.globalAlpha = Math.max(0, pb.alpha);
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(pb.x, pb.y, pb.radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = '#f43f5e';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(pb.x, pb.y, pb.radius * 0.72, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
    }

    for (let i = victoryWaves.length - 1; i >= 0; i--) {
        const vw = victoryWaves[i];
        vw.radius += (vw.maxRadius - vw.radius) * 0.14;
        vw.alpha -= 0.032;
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

    for (let i = particles.length - 1; i >= 0; i--) {
        const pt = particles[i];
        pt.x += pt.vx; pt.y += pt.vy; pt.vy += 0.14; pt.life -= 0.025;
        if (pt.life <= 0) { particles.splice(i, 1); continue; }
        ctx.globalAlpha = Math.max(0, pt.life);
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
    }

    for (let i = damageBubbles.length - 1; i >= 0; i--) {
        const db = damageBubbles[i];
        db.y += db.vy;
        db.vy *= 0.94;
        db.scale += (1 - db.scale) * 0.28;
        db.life -= 0.022;
        if (db.life <= 0) { damageBubbles.splice(i, 1); continue; }

        ctx.save();
        ctx.globalAlpha = Math.min(1, db.life * 1.3);
        ctx.translate(db.x, db.y);
        ctx.scale(db.scale, db.scale);

        const label = db.isCritical ? ('KRİTİK -' + db.dmg + '!') : ('-' + db.dmg);
        ctx.font = db.isCritical ? '900 18px Inter, sans-serif' : '900 16px Inter, sans-serif';
        const w = ctx.measureText(label).width + 20;
        const h = 28;

        ctx.fillStyle = db.isCritical ? 'rgba(225, 29, 72, 0.92)' : 'rgba(15, 23, 42, 0.9)';
        ctx.strokeStyle = db.isCritical ? '#fde047' : '#fb7185';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(-w / 2, -h / 2, w, h, 99);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.fillText(label, 0, 5);
        ctx.restore();
    }

    for (let i = floatingTexts.length - 1; i >= 0; i--) {
        const ft = floatingTexts[i];
        ft.y -= 1.1; ft.life -= 0.02;
        if (ft.life <= 0) { floatingTexts.splice(i, 1); continue; }
        ctx.globalAlpha = Math.max(0, ft.life);
        ctx.font = 'bold 14px Inter, sans-serif';
        ctx.fillStyle = ft.color;
        ctx.textAlign = 'center';
        ctx.fillText(ft.text, ft.x, ft.y);
        ctx.globalAlpha = 1;
    }

    ctx.restore();
    requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
</script>
</body>
</html>`;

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

const SW_JS = `const CACHE_NAME = 'stick-blast-v3';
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
    if (event.request.method !== 'GET') return;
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
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(HTML_CONTENT);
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