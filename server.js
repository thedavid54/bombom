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
            padding: 18px;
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
            max-height: 270px;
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

        .recovery-box {
            position: relative;
            background: rgba(2, 6, 23, 0.65);
            border: 1px solid rgba(255, 255, 255, 0.1);
            border-radius: 14px;
            padding: 10px;
            display: flex;
            flex-direction: column;
            gap: 8px;
            text-align: left;
        }

        .recovery-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 6px;
            font-size: 10.5px;
            font-weight: 800;
            color: #cbd5e1;
        }

        .info-trigger-wrap {
            position: relative;
            display: inline-flex;
            align-items: center;
        }

        .info-badge-btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 18px;
            height: 18px;
            border-radius: 50%;
            background: rgba(56, 189, 248, 0.18);
            border: 1px solid rgba(56, 189, 248, 0.55);
            color: #7dd3fc;
            font-size: 11px;
            font-weight: 900;
            font-style: italic;
            cursor: pointer;
            padding: 0;
        }

        .info-tooltip-box {
            display: none;
            position: absolute;
            bottom: 26px;
            right: 0;
            width: 255px;
            background: #020617;
            border: 1px solid rgba(56, 189, 248, 0.55);
            border-radius: 12px;
            padding: 9px 11px;
            font-size: 10.5px;
            font-weight: 600;
            line-height: 1.42;
            color: #e2e8f0;
            box-shadow: 0 12px 28px rgba(0, 0, 0, 0.8);
            z-index: 130;
        }

        .info-trigger-wrap:hover .info-tooltip-box,
        .info-trigger-wrap.open .info-tooltip-box {
            display: block;
        }

        .recovery-row {
            display: flex;
            gap: 6px;
        }

        .recovery-input {
            flex: 1;
            background: #020617;
            border: 1px solid rgba(255, 255, 255, 0.18);
            color: #f8fafc;
            border-radius: 9px;
            padding: 7px 9px;
            font-size: 11px;
            font-weight: 800;
            text-transform: uppercase;
            outline: none;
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
            padding: 20px;
            width: 100%;
            max-width: 370px;
            display: flex;
            flex-direction: column;
            gap: 10px;
            text-align: center;
        }

        .modal-card h1 {
            margin: 0;
            font-size: 24px;
            font-weight: 900;
            letter-spacing: 1px;
            background: linear-gradient(90deg, #38bdf8, #fb7185);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
        }

        #nick-input, #join-code-input {
            background: #020617;
            border: 1px solid rgba(255,255,255,0.18);
            color: #fff;
            padding: 11px 13px;
            border-radius: 12px;
            font-size: 14px;
            font-weight: 700;
            text-align: center;
            outline: none;
        }

        .join-code-row {
            display: flex;
            gap: 6px;
        }

        #join-code-input {
            flex: 1;
            text-transform: uppercase;
            letter-spacing: 2px;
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
            height: 112px;
            border-radius: 11px;
            background: linear-gradient(180deg, #070d1b 0%, #16233d 100%);
            border: 1px solid rgba(255, 255, 255, 0.1);
            display: block;
        }

        .invite-share-card {
            display: none;
            flex-direction: column;
            gap: 7px;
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

        .invite-btn-grid {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 6px;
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
            padding: 11px 14px;
            font-size: 13px;
            font-weight: 800;
            background: linear-gradient(135deg, #38bdf8, #0284c7);
            color: white;
            border: none;
            border-radius: 12px;
            cursor: pointer;
        }

        .campaign-btn {
            padding: 11px 14px;
            font-size: 13px;
            font-weight: 900;
            background: linear-gradient(135deg, #a855f7, #7c3aed);
            color: white;
            border: 1px solid rgba(255, 255, 255, 0.22);
            border-radius: 12px;
            cursor: pointer;
            box-shadow: 0 6px 18px rgba(124, 58, 237, 0.35);
        }

        .invite-btn {
            padding: 11px 14px;
            font-size: 13px;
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
            padding: 10px 14px;
            font-size: 12px;
            font-weight: 800;
            background: linear-gradient(135deg, rgba(251, 191, 36, 0.2), rgba(245, 158, 11, 0.12));
            color: #fde68a;
            border: 1px solid rgba(251, 191, 36, 0.42);
            border-radius: 12px;
            cursor: pointer;
        }

        .secondary-btn {
            padding: 10px 12px;
            font-size: 12px;
            font-weight: 700;
            background: rgba(255,255,255,0.07);
            color: #e2e8f0;
            border: 1px solid var(--panel-border);
            border-radius: 12px;
            cursor: pointer;
        }

        #status-msg {
            font-size: 11.5px;
            color: var(--accent-gold);
            min-height: 16px;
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
            <input type="text" id="nick-input" placeholder="Takma Adın (Nickname)" maxlength="12">
            <div id="status-msg"></div>

            <div class="dance-lobby-panel" id="dance-lobby-panel">
                <div style="display:flex; justify-content:space-between; align-items:center; font-size:11px; font-weight:800;">
                    <span id="dance-lobby-title" style="color:#38bdf8;">🎵 Rakip Aranıyor...</span>
                    <span id="dance-elapsed-label" style="color:#fbbf24;">00:00</span>
                </div>
                <canvas id="dance-lobby-canvas" width="340" height="112"></canvas>

                <div class="invite-share-card" id="invite-share-card">
                    <div style="font-size:9.5px; font-weight:800; color:#94a3b8;">ODA KODU</div>
                    <div class="invite-code-display" id="invite-room-code-text">-----</div>
                    <div class="invite-btn-grid">
                        <button type="button" class="secondary-btn" onclick="copyInviteRoomLink()">📋 Linki Kopyala</button>
                        <button type="button" class="invite-btn" style="padding:8px 10px; font-size:11px;" onclick="shareInviteRoom()">💬 Link / WP Gönder</button>
                    </div>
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
                <button class="invite-btn" onclick="playSfx('ui_invite'); createInviteLink()">🔗 Arkadaşını Davet Et (Oda Kur)</button>

                <div class="join-code-row">
                    <input type="text" id="join-code-input" placeholder="Oda Kodu (Örn: A7K9M)" maxlength="6">
                    <button type="button" class="primary-btn" style="padding:10px 14px;" onclick="playSfx('ui_primary'); joinByCodeInput()">Katıl</button>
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

            <div class="recovery-box">
                <div class="recovery-header">
                    <span>Kurtarma Kodun: <span id="my-recovery-code" style="color:#38bdf8;">----</span></span>
                    <div style="display:flex; align-items:center; gap:5px;">
                        <div class="info-trigger-wrap" id="recovery-info-wrap">
                            <button type="button" class="info-badge-btn" onclick="toggleInfoTooltip(event)" aria-label="Kurtarma kodu bilgisi">i</button>
                            <div class="info-tooltip-box" id="recovery-info-tooltip">
                                Sistemimizde klasik üyelik/şifre yoktur. Başka cihazda veya tarayıcıda bu kodu girerek aynı hesabına geçebilir, mevcut galibiyet, seri ve 50 bölüm ilerlemenle oyuna devam edebilirsin.
                            </div>
                        </div>
                        <button type="button" class="icon-btn" onclick="copyMyRecoveryCode()">Kopyala</button>
                    </div>
                </div>
                <div class="recovery-row">
                    <input type="text" class="recovery-input" id="recovery-code-input" placeholder="Başka cihazdan kod gir (SB-...)" maxlength="14">
                    <button type="button" class="primary-btn" style="padding:7px 11px; font-size:11px;" onclick="recoverAccountByCode()">Geri Yükle</button>
                </div>
                <div id="recovery-feedback" style="font-size:10.5px; color:#34d399; min-height:14px;"></div>
            </div>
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
const RECOVERY_CODE_KEY = 'stick_blast_recovery_code_v1';

function ensurePlayerIdentity() {
    let pid = localStorage.getItem(PLAYER_ID_KEY);
    if (!pid) {
        pid = 'ply_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
        localStorage.setItem(PLAYER_ID_KEY, pid);
    }
    let code = localStorage.getItem(RECOVERY_CODE_KEY);
    if (!code) {
        const part1 = Math.floor(1000 + Math.random() * 9000);
        const part2 = Math.random().toString(36).slice(2, 6).toUpperCase();
        code = 'SB-' + part1 + '-' + part2;
        localStorage.setItem(RECOVERY_CODE_KEY, code);
    }
    return { playerId: pid, recoveryCode: code };
}

const myIdentity = ensurePlayerIdentity();

let winStreak = Number(localStorage.getItem(STREAK_STORAGE_KEY) || '0');
let maxClearedStage = Math.max(0, Math.min(50, Number(localStorage.getItem(MAX_STAGE_KEY) || '0')));
let currentCampaignStage = 1;
let activeLeaderboardTab = 'vs';
let activeInviteRoomCode = '';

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

function showDanceLobby(mode, code = '') {
    initAudio();
    const panel = document.getElementById('dance-lobby-panel');
    const inviteCard = document.getElementById('invite-share-card');
    const botBox = document.getElementById('bot-warmup-box');
    const titleEl = document.getElementById('dance-lobby-title');

    panel.style.display = 'flex';
    botBox.style.display = 'none';

    if (mode === 'invite') {
        activeInviteRoomCode = code;
        titleEl.innerText = '🎵 Arkadaşın Odada Bekleniyor...';
        inviteCard.style.display = 'flex';
        document.getElementById('invite-room-code-text').innerText = code;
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
    try {
        if (navigator.clipboard) await navigator.clipboard.writeText(url);
        document.getElementById('status-msg').innerText = 'Davet bağlantısı kopyalandı! (Oda Kodu: ' + activeInviteRoomCode + ')';
    } catch {
        document.getElementById('status-msg').innerText = url;
    }
}

async function shareInviteRoom() {
    playSfx('ui_invite');
    const url = getInviteUrl();
    const text = "STICK BLAST'ta kapışalım! Oda Kodu: " + activeInviteRoomCode + ' — Tek tıkla katıl: ' + url;
    if (navigator.share) {
        try {
            await navigator.share({ title: 'STICK BLAST Daveti', text, url });
            return;
        } catch {}
    }
    window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
}

function joinByCodeInput() {
    const inp = document.getElementById('join-code-input');
    const code = (inp.value || '').trim().toUpperCase();
    if (code.length < 4) {
        document.getElementById('status-msg').innerText = 'Geçerli bir oda kodu gir (ör: A7K9M).';
        return;
    }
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

function toggleInfoTooltip(e) {
    if (e) e.stopPropagation();
    const wrap = document.getElementById('recovery-info-wrap');
    if (wrap) wrap.classList.toggle('open');
}

document.addEventListener('click', (e) => {
    const wrap = document.getElementById('recovery-info-wrap');
    if (wrap && !wrap.contains(e.target)) {
        wrap.classList.remove('open');
    }
});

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
    document.getElementById('my-recovery-code').innerText = myIdentity.recoveryCode;
    document.getElementById('recovery-feedback').innerText = '';
    document.getElementById('leaderboard-modal').style.display = 'flex';
    fetchLeaderboard();
}

function closeLeaderboard() {
    const wrap = document.getElementById('recovery-info-wrap');
    if (wrap) wrap.classList.remove('open');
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
                recoveryCode: myIdentity.recoveryCode,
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

async function copyMyRecoveryCode() {
    playSfx('ui_invite');
    const fb = document.getElementById('recovery-feedback');
    try {
        if (navigator.clipboard) await navigator.clipboard.writeText(myIdentity.recoveryCode);
        fb.style.color = '#34d399';
        fb.innerText = 'Kurtarma kodun kopyalandı: ' + myIdentity.recoveryCode;
    } catch {
        fb.innerText = myIdentity.recoveryCode;
    }
}

async function recoverAccountByCode() {
    playSfx('ui_primary');
    const input = document.getElementById('recovery-code-input');
    const fb = document.getElementById('recovery-feedback');
    const code = (input.value || '').trim().toUpperCase();
    if (!code) {
        fb.style.color = '#fb7185';
        fb.innerText = 'Lütfen geçerli bir kurtarma kodu gir.';
        return;
    }

    try {
        const res = await fetch('./api/recover', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ recoveryCode: code })
        });
        const data = await res.json();
        if (!res.ok || !data.account) {
            fb.style.color = '#fb7185';
            fb.innerText = data.error || 'Kod bulunamadı.';
            return;
        }

        localStorage.setItem(PLAYER_ID_KEY, data.account.player_id);
        localStorage.setItem(RECOVERY_CODE_KEY, data.account.recovery_code);
        localStorage.setItem('stick_nick', data.account.nickname);
        localStorage.setItem(STREAK_STORAGE_KEY, String(data.account.best_streak || 0));
        if (typeof data.account.max_stage === 'number') {
            maxClearedStage = Math.max(maxClearedStage, Math.min(50, data.account.max_stage));
            localStorage.setItem(MAX_STAGE_KEY, String(maxClearedStage));
        }

        myIdentity.playerId = data.account.player_id;
        myIdentity.recoveryCode = data.account.recovery_code;
        winStreak = Number(data.account.best_streak || 0);

        document.getElementById('nick-input').value = data.account.nickname;
        document.getElementById('my-recovery-code').innerText = myIdentity.recoveryCode;
        input.value = '';
        fb.style.color = '#34d399';
        fb.innerText = 'Hesap yüklendi: ' + data.account.nickname + ' (' + data.account.wins + 'G • B' + maxClearedStage + '/50)';

        if (gameMode === 'online' && socket && socket.readyState === WebSocket.OPEN) {
            sendNet({
                type: 'update_profile',
                name: data.account.nickname,
                playerId: myIdentity.playerId,
                recoveryCode: myIdentity.recoveryCode
            });
        }
        fetchLeaderboard();
    } catch {
        fb.style.color = '#fb7185';
        fb.innerText = 'Bağlantı hatası oluştu.';
    }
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
    const link = buildChallengeUrl();
    return name + " STICK BLAST'ta " + hp + ' canla ve ' + crits + ' kritik vuruşla maçı aldı! (Seri: ' + streak + ') Kazandım, gel sen de oyna ve beni yenmeye çalış! 🔥🎯 ' + link;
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

    cctx.font = '800 20px Inter, sans-serif';
    cctx.fillStyle = '#38bdf8';
    cctx.fillText('Gel sen de oyna: ' + buildChallengeUrl(), 600, 505);

    return new Promise((resolve) => {
        cardCanvas.toBlob((blob) => resolve(blob), 'image/png');
    });
}

async function shareVictoryCard() {
    playSfx('ui_invite');
    const feedback = document.getElementById('share-feedback');
    const text = buildShareCaption();
    const url = buildChallengeUrl();

    try {
        const blob = await createShareCardBlob();
        const file = blob ? new File([blob], 'stick-blast-zafer.png', { type: 'image/png' }) : null;

        if (navigator.share && file && navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({ title: 'STICK BLAST Zaferi!', text, url, files: [file] });
            feedback.innerText = 'Paylaşım penceresi açıldı!';
            return;
        }
        if (navigator.share) {
            await navigator.share({ title: 'STICK BLAST Zaferi!', text, url });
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
        if (navigator.clipboard) await navigator.clipboard.writeText(text);
        feedback.innerText = 'Görsel indirildi ve paylaşım metni kopyalandı!';
    } catch {
        if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
        feedback.innerText = 'Paylaşım metni ve link panoya kopyalandı!';
    }
}

async function copyChallengeLink() {
    playSfx('ui_invite');
    const feedback = document.getElementById('share-feedback');
    const challengeMsg = lastMatchSummary.winnerName + ' seni STICK BLAST düellosuna davet ediyor! Serisi: ' + lastMatchSummary.streak + ' 🔥 ' + buildChallengeUrl();
    try {
        if (navigator.clipboard) await navigator.clipboard.writeText(challengeMsg);
        feedback.innerText = 'Meydan okuma linki kopyalandı! Arkadaşına yapıştır.';
    } catch {
        feedback.innerText = buildChallengeUrl();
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
    const savedNick = localStorage.getItem('stick_nick');
    if (savedNick) document.getElementById('nick-input').value = savedNick;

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
    const raw = document.getElementById('nick-input').value.trim();
    const nick = raw || 'Oyuncu_' + Math.floor(100 + Math.random() * 899);
    localStorage.setItem('stick_nick', nick);
    return nick;
}

function showReadyLobby(p1Name, p2Name, p1Ready, p2Ready, myReady, lobbyTimeLeft = 45) {
    hideDanceLobby();
    myLobbyReady = !!myReady;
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
        const barW = Math.round(52 * scale);
        const barH = 6.5;
        const bx = this.x - barW / 2;
        const by = footY + 7;

        ctx.save();
        ctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.roundRect(bx - 1, by - 1, barW + 2, barH + 2, 99);
        ctx.fill();
        ctx.stroke();

        if (pct > 0) {
            const fillGrad = ctx.createLinearGradient(bx, by, bx + barW, by);
            fillGrad.addColorStop(0, palette.main);
            fillGrad.addColorStop(1, '#ffffff');
            ctx.fillStyle = palette.main;
            ctx.shadowColor = palette.glow;
            ctx.shadowBlur = 8;
            ctx.beginPath();
            ctx.roundRect(bx, by, Math.max(4, (barW * pct) / 100), barH, 99);
            ctx.fill();
        }
        ctx.restore();
    }

    drawMonster(footY, hipY, shoulderY, headY, swing, drawAngle, rad, handX, handY) {
        const scale = this.isBoss ? 1.24 : 1.06;
        ctx.save();
        ctx.translate(this.x, footY);
        ctx.scale(scale, scale);
        ctx.translate(-this.x, -footY);

        const bodyGrad = ctx.createLinearGradient(this.x - 16, shoulderY, this.x + 16, footY);
        bodyGrad.addColorStop(0, '#ffffff');
        bodyGrad.addColorStop(0.35, this.frozenTurns > 0 ? '#7dd3fc' : this.color);
        bodyGrad.addColorStop(1, '#1e1b4b');

        if (turn === this.id && !gameOver) {
            ctx.strokeStyle = this.color;
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.ellipse(this.x, footY + 2, 26, 6, 0, 0, Math.PI * 2);
            ctx.stroke();
        }

        ctx.strokeStyle = '#020617';
        ctx.lineWidth = 9.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(this.x - swing * 0.4, hipY - 6);
        ctx.lineTo(this.x - swing, footY);
        ctx.moveTo(this.x + swing * 0.4, hipY - 6);
        ctx.lineTo(this.x + swing, footY);
        ctx.moveTo(this.x, hipY);
        ctx.lineTo(this.x, shoulderY);
        ctx.stroke();

        ctx.strokeStyle = bodyGrad;
        ctx.lineWidth = 5.6;
        ctx.beginPath();
        ctx.moveTo(this.x - swing * 0.4, hipY - 6);
        ctx.lineTo(this.x - swing, footY);
        ctx.moveTo(this.x + swing * 0.4, hipY - 6);
        ctx.lineTo(this.x + swing, footY);
        ctx.moveTo(this.x, hipY);
        ctx.lineTo(this.x, shoulderY);
        ctx.stroke();

        ctx.fillStyle = '#0f172a';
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

        ctx.strokeStyle = '#020617';
        ctx.lineWidth = 8.2;
        ctx.beginPath();
        ctx.moveTo(this.x, shoulderY);
        ctx.lineTo(handX, handY);
        ctx.stroke();

        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = 4.6;
        ctx.beginPath();
        ctx.moveTo(this.x, shoulderY);
        ctx.lineTo(handX, handY);
        ctx.stroke();

        ctx.save();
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

        const headGrad = ctx.createRadialGradient(this.x - 3, headY - 4, 2, this.x, headY, 13);
        headGrad.addColorStop(0, '#334155');
        headGrad.addColorStop(1, '#090d16');
        ctx.fillStyle = headGrad;
        ctx.strokeStyle = this.color;
        ctx.lineWidth = 3.8;
        ctx.beginPath();
        ctx.arc(this.x, headY, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = this.color;
        ctx.beginPath();
        ctx.moveTo(this.x - 9, headY - 7);
        ctx.lineTo(this.x - 16, headY - 21);
        ctx.lineTo(this.x - 3, headY - 11);
        ctx.moveTo(this.x + 9, headY - 7);
        ctx.lineTo(this.x + 16, headY - 21);
        ctx.lineTo(this.x + 3, headY - 11);
        ctx.fill();

        ctx.fillStyle = '#fb7185';
        ctx.beginPath();
        ctx.roundRect(this.x + (this.facing === 1 ? 1 : -10), headY - 4, 9, 5, 2);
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
        const handX = this.x + Math.cos(rad) * 21;
        const handY = shoulderY - Math.sin(rad) * 21;

        this.drawFootHealthBar(footY, this.isMonster ? (this.isBoss ? 1.24 : 1.06) : 1);

        if (this.isMonster) {
            this.drawMonster(footY, hipY, shoulderY, headY, swing, drawAngle, rad, handX, handY);
        } else {
            const limb3DGrad = ctx.createLinearGradient(this.x - 10, shoulderY, this.x + 12, footY);
            limb3DGrad.addColorStop(0, '#ffffff');
            limb3DGrad.addColorStop(0.55, this.frozenTurns > 0 ? '#7dd3fc' : '#e2e8f0');
            limb3DGrad.addColorStop(1, this.color);

            if (turn === this.id && !gameOver) {
                ctx.strokeStyle = powerArmed[this.id] ? '#fbbf24' : this.color;
                ctx.lineWidth = 2.4;
                ctx.beginPath();
                ctx.ellipse(this.x, footY + 2, 22, 5.5, 0, 0, Math.PI * 2);
                ctx.stroke();
            }

            ctx.fillStyle = this.color;
            ctx.globalAlpha = this.isInvisible ? 0.16 : 0.72;
            ctx.beginPath();
            ctx.moveTo(this.x, shoulderY + 1);
            ctx.lineTo(this.x - this.facing * (19 + Math.abs(swing) * 0.45), hipY + 7);
            ctx.lineTo(this.x - this.facing * 5, hipY + 9);
            ctx.closePath();
            ctx.fill();
            ctx.globalAlpha = this.isInvisible ? 0.24 : 1;

            ctx.strokeStyle = '#020617';
            ctx.lineWidth = 8.2;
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

            ctx.strokeStyle = limb3DGrad;
            ctx.lineWidth = 4.8;
            ctx.beginPath();
            ctx.moveTo(this.x - swing * 0.35, hipY - 8);
            ctx.lineTo(this.x - swing, footY);
            ctx.moveTo(this.x + swing * 0.35, hipY - 8);
            ctx.lineTo(this.x + swing, footY);
            ctx.moveTo(this.x, hipY);
            ctx.lineTo(this.x, shoulderY);
            ctx.stroke();

            ctx.fillStyle = this.color;
            ctx.beginPath();
            ctx.arc(this.x, shoulderY, 3.8, 0, Math.PI * 2);
            ctx.arc(this.x, hipY, 3.8, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = '#020617';
            ctx.lineWidth = 7.8;
            ctx.beginPath();
            ctx.moveTo(this.x, shoulderY);
            ctx.lineTo(handX, handY);
            ctx.stroke();

            ctx.strokeStyle = this.color;
            ctx.lineWidth = 4.6;
            ctx.beginPath();
            ctx.moveTo(this.x, shoulderY);
            ctx.lineTo(handX, handY);
            ctx.stroke();

            ctx.save();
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

            const head3D = ctx.createRadialGradient(this.x - 3, headY - 3, 1.5, this.x, headY, 11);
            head3D.addColorStop(0, '#334155');
            head3D.addColorStop(1, '#090d16');
            ctx.beginPath();
            ctx.arc(this.x, headY, 10.5, 0, Math.PI * 2);
            ctx.fillStyle = head3D;
            ctx.fill();
            ctx.lineWidth = 3.8;
            ctx.strokeStyle = powerArmed[this.id] ? '#fbbf24' : this.color;
            ctx.stroke();

            ctx.fillStyle = powerArmed[this.id] ? '#fbbf24' : this.color;
            ctx.beginPath();
            ctx.roundRect(this.x + (this.facing === 1 ? 0 : -8.5), headY - 4, 8.5, 4.8, 2);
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
    document.getElementById('status-msg').innerText = mode === 'invite'
        ? 'Oda kuruldu! Davet bağlantısını paylaş, arkadaşın katıldığında Hazırım lobisi açılır.'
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

function startOffline(mode) {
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

function startQuickMatch() {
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

function createInviteLink() {
    activeStageConfig = null;
    const myName = getNickname();
    const code = generateInviteCode();
    activeInviteRoomCode = code;
    const inviteUrl = getInviteUrl();

    if (navigator.clipboard) {
        navigator.clipboard.writeText(inviteUrl).catch(() => {});
    }

    connectSocket((ws) => {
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

function joinInvitedRoom(code) {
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

function cancelWaiting() {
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
    ctx.lineWidth = 3.6;
    ctx.beginPath();
    for (let x = 0; x < W; x++) {
        if (x === 0) ctx.moveTo(x, terrain[x]);
        else ctx.lineTo(x, terrain[x]);
    }
    ctx.stroke();
    ctx.restore();
}

function loop(nowMs = 0) {
    const nowSec = nowMs / 1000;
    ctx.save();
    if (shakeTime > 0) {
        ctx.translate((Math.random() - 0.5) * shakeIntensity, (Math.random() - 0.5) * shakeIntensity);
        shakeTime--;
    }

    const theme = THEMES[currentThemeKey] || THEMES.cyber;
    drawModernArenaBackground(theme, nowSec);

    if (!p1 || !p2) {
        ctx.restore();
        requestAnimationFrame(loop);
        return;
    }

    p1.isMoving = false;
    p2.isMoving = false;

    if (canLocalControl()) {
        const active = gameMode === 'online' ? (onlineRole === 'p1' ? p1 : p2) : getActiveUnit();
        let moved = false;
        const now = performance.now();

        if (keys.left) {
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

        if (moved) {
            syncUI();
            if (now - lastSentMoveTime > 60) {
                lastSentMoveTime = now;
                sendNet({ type: 'sync_move', player: active.id, x: active.x, angle: active.angle, facing: active.facing, fuel: active.fuel });
            }
        }

        if (isCharging) {
            power = Math.min(100, power + 0.72);
            document.getElementById('power-fill').style.width = power + '%';
            if (now - lastChargeSoundTime > 95) {
                lastChargeSoundTime = now;
                playSfx('charge_tick', power / 100);
            }
        }
    }

    drawModernTerrain(theme);

    for (let i = crates.length - 1; i >= 0; i--) {
        const c = crates[i];
        const groundY = terrain[Math.floor(c.x)] || H;
        c.y = c.y < groundY - 12 ? c.y + 2.5 : groundY - 12;

        ctx.fillStyle = c.kind === 'heal' ? '#10b981' : '#f59e0b';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.roundRect(c.x - 12, c.y - 12, 24, 24, 6);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#fff';
        ctx.font = '900 13px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(c.kind === 'heal' ? '+' : '⚡', c.x, c.y + 4.5);

        [p1, p2].forEach(u => {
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

    p1.update();
    p2.update();
    p1.draw();
    p2.draw();

    for (let i = victoryWaves.length - 1; i >= 0; i--) {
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

    for (let i = powerBursts.length - 1; i >= 0; i--) {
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

        ctx.strokeStyle = '#fde68a';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(pb.x, pb.y, pb.radius * 0.85, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
    }

    if (projectiles.length > 0) {
        for (let i = projectiles.length - 1; i >= 0; i--) {
            const p = projectiles[i];
            p.update();
            p.draw();

            const hitGround = p.y >= (terrain[Math.floor(p.x)] || H);
            const hitP2 = p.ownerId !== 'p2' && Math.hypot(p.x - p2.x, p.y - (p2.y - 26)) < 26;
            const hitP1 = p.ownerId !== 'p1' && Math.hypot(p.x - p1.x, p.y - (p1.y - 26)) < 26;

            if (p.x < 0 || p.x > W || p.y > H) {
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

    for (let i = particles.length - 1; i >= 0; i--) {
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

    for (let i = damageBubbles.length - 1; i >= 0; i--) {
        const db = damageBubbles[i];
        db.scale += (1 - db.scale) * 0.35;
        db.y += db.vy;
        db.vy *= 0.94;
        db.life -= 0.018;
        if (db.life <= 0) { damageBubbles.splice(i, 1); continue; }

        ctx.save();
        ctx.globalAlpha = Math.min(1, Math.max(0, db.life * 1.1));
        ctx.translate(db.x, db.y);
        ctx.scale(db.scale, db.scale);

        const label = db.isCritical ? 'KRİTİK! -' + db.dmg : '-' + db.dmg;
        ctx.font = db.isCritical ? '900 16px Inter, sans-serif' : '800 15px Inter, sans-serif';
        const textW = ctx.measureText(label).width;
        const boxW = Math.max(52, textW + 22);
        const boxH = db.isCritical ? 30 : 26;

        ctx.fillStyle = db.isCritical ? '#dc2626' : 'rgba(15, 23, 42, 0.92)';
        ctx.strokeStyle = db.isCritical ? '#fca5a5' : '#fb7185';
        ctx.lineWidth = db.isCritical ? 2.5 : 1.8;
        ctx.beginPath();
        ctx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, 99);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, 0, 1);
        ctx.restore();
    }

    for (let i = floatingTexts.length - 1; i >= 0; i--) {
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

    ctx.restore();
    requestAnimationFrame(loop);
}

requestAnimationFrame(loop);
</script>
</body>
</html>`;

const SW_CONTENT = `self.addEventListener('install', () => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    event.respondWith(fetch(event.request));
});
`;

const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://' + (req.headers.host || 'localhost'));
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

    if (cleanUrl === '/sw.js') {
        res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Cache-Control': 'no-cache, no-store, must-revalidate'
        });
        res.end(SW_CONTENT);
        return;
    }

    if (cleanUrl === '/manifest.webmanifest') {
        const manifestFile = path.join(__dirname, 'manifest.webmanifest');
        if (fs.existsSync(manifestFile) && fs.statSync(manifestFile).isFile()) {
            res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
            fs.createReadStream(manifestFile).pipe(res);
            return;
        }
    }

    res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate'
    });
    res.end(HTML_CONTENT);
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
            clearInterval(match.timer);
            const p1R = !!activeMatch.players.p1.ready;
            const p2R = !!activeMatch.players.p2.ready;
            if (p1R && !p2R) {
                safeSend(activeMatch.players.p1.ws, { type: 'error', message: 'Rakip süre dolana kadar hazır olmadı.' });
                safeSend(activeMatch.players.p2.ws, { type: 'error', message: 'Hazır olmadığın için lobi kapatıldı.' });
                rooms.delete(activeMatch.id);
            } else if (!p1R && p2R) {
                safeSend(activeMatch.players.p2.ws, { type: 'error', message: 'Rakip süre dolana kadar hazır olmadı.' });
                safeSend(activeMatch.players.p1.ws, { type: 'error', message: 'Hazır olmadığın için lobi kapatıldı.' });
                rooms.delete(activeMatch.id);
            } else {
                safeSend(activeMatch.players.p1.ws, { type: 'error', message: 'Lobi bekleme süresi (45s) doldu.' });
                safeSend(activeMatch.players.p2.ws, { type: 'error', message: 'Lobi bekleme süresi (45s) doldu.' });
                rooms.delete(activeMatch.id);
            }
        }
    }, 1000);
}

function launchMatchFromLobby(match) {
    clearInterval(match.timer);
    match.phase = 'playing';
    match.turn = 'p1';
    match.timeLeft = 20;
    match.wind = Math.floor(Math.random() * 11) - 5;

    ['p1', 'p2'].forEach((r) => {
        const st = match.players[r];
        st.hp = 100;
        st.fuel = 100;
        st.rage = 0;
        st.powerArmed = false;
        st.invisibleTurns = 0;
        st.iceCooldown = 0;
        st.planeCooldown = 0;
        st.healedThisTurn = false;
        st.healUsedTotal = false;
        st.stealthUsedTotal = false;
        st.rematchReady = false;
        st.winRecorded = false;
    });

    const playersList = [
        { role: 'p1', name: match.players.p1.name },
        { role: 'p2', name: match.players.p2.name }
    ];

    ['p1', 'p2'].forEach((role) => {
        const st = match.players[role];
        safeSend(st.ws, {
            type: 'match_start',
            roomId: match.id,
            yourRole: role,
            reconnectToken: st.token,
            players: playersList,
            theme: match.theme,
            seed1: match.seed1,
            seed2: match.seed2,
            wind: match.wind
        });
    });

    startMatchTurnTimer(match);
}

function startMatchTurnTimer(match) {
    clearInterval(match.timer);
    match.timeLeft = 20;
    match.timer = setInterval(() => {
        const currentMatch = rooms.get(match.id);
        if (!currentMatch || currentMatch.phase !== 'playing') {
            clearInterval(match.timer);
            return;
        }
        if (currentMatch.turn === 'animating') return;

        currentMatch.timeLeft -= 1;
        broadcastMatch(currentMatch, { type: 'timer', timeLeft: currentMatch.timeLeft });

        if (currentMatch.timeLeft <= 0) {
            const nextPlayer = currentMatch.turn === 'p1' ? 'p2' : 'p1';
            advanceOnlineTurn(currentMatch, nextPlayer);
        }
    }, 1000);
}

function advanceOnlineTurn(match, nextPlayer) {
    match.turn = nextPlayer;
    match.wind = Math.floor(Math.random() * 11) - 5;
    match.timeLeft = 20;

    const unitState = match.players[nextPlayer];
    unitState.fuel = 100;
    unitState.healedThisTurn = false;

    if (unitState.invisibleTurns > 0) unitState.invisibleTurns -= 1;
    if (unitState.iceCooldown > 0) unitState.iceCooldown -= 1;
    if (unitState.planeCooldown > 0) unitState.planeCooldown -= 1;

    const crate = Math.random() < 0.45
        ? { id: Date.now() + Math.floor(Math.random() * 999), x: Math.floor(260 + Math.random() * 680), kind: Math.random() < 0.5 ? 'heal' : 'energy' }
        : null;

    broadcastMatch(match, {
        type: 'next_turn',
        turn: nextPlayer,
        wind: match.wind,
        crate,
        state: {
            invisibleTurns: unitState.invisibleTurns,
            iceCooldown: unitState.iceCooldown,
            planeCooldown: unitState.planeCooldown
        },
        combat: {
            p1: { rage: match.players.p1.rage, powerArmed: match.players.p1.powerArmed },
            p2: { rage: match.players.p2.rage, powerArmed: match.players.p2.powerArmed }
        }
    });
}

function createMatchRoom(roomId, p1State, p2State) {
    const match = {
        id: roomId,
        phase: 'lobby',
        players: { p1: p1State, p2: p2State },
        theme: THEMES[Math.floor(Math.random() * THEMES.length)],
        seed1: Math.random() * Math.PI * 2,
        seed2: Math.random() * Math.PI * 2,
        wind: Math.floor(Math.random() * 11) - 5,
        turn: 'p1',
        timeLeft: 20,
        lobbyTimeLeft: LOBBY_TIMEOUT_SEC,
        timer: null
    };
    p1State.roomId = roomId;
    p2State.roomId = roomId;
    rooms.set(roomId, match);
    startLobbyTimer(match);
    return match;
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
            const match = rooms.get(msg.roomId);
            if (!match) {
                safeSend(ws, { type: 'error', message: 'Aktif maç bulunamadı.' });
                return;
            }
            const role = ['p1', 'p2'].find((r) => match.players[r] && match.players[r].token === msg.token);
            if (!role) {
                safeSend(ws, { type: 'error', message: 'Bağlantı anahtarı geçersiz.' });
                return;
            }
            const pState = match.players[role];
            if (pState.disconnectTimer) {
                clearTimeout(pState.disconnectTimer);
                pState.disconnectTimer = null;
            }
            pState.ws = ws;
            ws.roomId = match.id;
            ws.role = role;

            const oppRole = role === 'p1' ? 'p2' : 'p1';
            safeSend(match.players[oppRole].ws, { type: 'opponent_reconnected' });
            safeSend(ws, {
                type: 'reconnected',
                turn: match.turn,
                wind: match.wind,
                timeLeft: match.timeLeft
            });
            return;
        }

        if (msg.type === 'quick_match') {
            if (quickMatchQueue && quickMatchQueue.ws !== ws && quickMatchQueue.ws.readyState === WebSocket.OPEN) {
                const waiting = quickMatchQueue;
                quickMatchQueue = null;
                waiting.ws.isQueued = false;

                const p1State = createPlayerState(waiting.ws, 'p1', {
                    name: waiting.name,
                    playerId: waiting.playerId,
                    recoveryCode: waiting.recoveryCode
                });
                const p2State = createPlayerState(ws, 'p2', {
                    name: msg.name,
                    playerId: msg.playerId,
                    recoveryCode: msg.recoveryCode
                });

                waiting.ws.role = 'p1';
                ws.role = 'p2';
                createMatchRoom('qm_' + Date.now().toString(36), p1State, p2State);
            } else {
                ws.isQueued = true;
                quickMatchQueue = {
                    ws,
                    name: msg.name || 'Oyuncu',
                    playerId: msg.playerId || '',
                    recoveryCode: msg.recoveryCode || ''
                };
                safeSend(ws, { type: 'searching' });
            }
            return;
        }

        if (msg.type === 'join_room') {
            const roomCode = String(msg.room || '').trim().toUpperCase();
            if (!roomCode) return;

            const existing = rooms.get(roomCode);
            if (!existing) {
                const hostState = createPlayerState(ws, 'p1', {
                    name: msg.name || 'Kurucu',
                    playerId: msg.playerId || '',
                    recoveryCode: msg.recoveryCode || ''
                });
                hostState.roomId = roomCode;
                ws.role = 'p1';
                ws.roomId = roomCode;
                rooms.set(roomCode, {
                    id: roomCode,
                    phase: 'waiting_guest',
                    players: { p1: hostState, p2: null },
                    timer: null
                });
                safeSend(ws, { type: 'waiting_room', role: 'p1', room: roomCode });
            } else if (existing.phase === 'waiting_guest' && !existing.players.p2) {
                const guestState = createPlayerState(ws, 'p2', {
                    name: msg.name || 'Misafir',
                    playerId: msg.playerId || '',
                    recoveryCode: msg.recoveryCode || ''
                });
                ws.role = 'p2';
                ws.roomId = roomCode;
                const match = createMatchRoom(roomCode, existing.players.p1, guestState);
                sendLobbySnapshot(match);
            } else {
                safeSend(ws, { type: 'error', message: 'Bu oda dolu veya mevcut değil.' });
            }
            return;
        }

        if (msg.type === 'player_ready') {
            const match = rooms.get(ws.roomId);
            if (!match || match.phase !== 'lobby' || !ws.role) return;
            const pState = match.players[ws.role];
            if (!pState) return;

            pState.ready = !!msg.ready;
            sendLobbySnapshot(match);

            if (match.players.p1.ready && match.players.p2.ready) {
                launchMatchFromLobby(match);
            }
            return;
        }

        if (msg.type === 'update_profile') {
            const match = rooms.get(ws.roomId);
            if (match && ws.role && match.players[ws.role]) {
                if (msg.name) match.players[ws.role].name = String(msg.name).slice(0, 14);
                if (msg.playerId) match.players[ws.role].playerId = String(msg.playerId);
                if (msg.recoveryCode) match.players[ws.role].recoveryCode = String(msg.recoveryCode);
            }
            return;
        }

        if (msg.type === 'cancel_search') {
            if (quickMatchQueue && quickMatchQueue.ws === ws) {
                quickMatchQueue = null;
            }
            ws.isQueued = false;
            if (ws.roomId) {
                const m = rooms.get(ws.roomId);
                if (m) {
                    clearInterval(m.timer);
                    const oppRole = ws.role === 'p1' ? 'p2' : 'p1';
                    if (m.players && m.players[oppRole] && m.players[oppRole].ws) {
                        safeSend(m.players[oppRole].ws, { type: 'opponent_left' });
                    }
                    rooms.delete(ws.roomId);
                }
            }
            return;
        }

        const match = rooms.get(ws.roomId);
        if (!match || !ws.role) return;
        const oppRole = ws.role === 'p1' ? 'p2' : 'p1';
        const oppSocket = match.players[oppRole] ? match.players[oppRole].ws : null;

        if (msg.type === 'sync_move' || msg.type === 'crate_collected') {
            safeSend(oppSocket, msg);
        } else if (msg.type === 'activate_stealth') {
            const uState = match.players[ws.role];
            if (!uState || uState.stealthUsedTotal || uState.invisibleTurns > 0) return;
            uState.stealthUsedTotal = true;
            uState.invisibleTurns = 2;
            const payload = { type: 'activate_stealth', player: ws.role, invisibleTurns: 2 };
            safeSend(ws, payload);
            safeSend(oppSocket, payload);
        } else if (msg.type === 'activate_power') {
            const uState = match.players[ws.role];
            if (!uState || uState.rage < 50 || uState.powerArmed) return;
            uState.rage = 0;
            uState.powerArmed = true;
            const payload = { type: 'activate_power', player: ws.role };
            safeSend(ws, payload);
            safeSend(oppSocket, payload);
        } else if (msg.type === 'use_heal') {
            const uState = match.players[ws.role];
            if (!uState || uState.healUsedTotal || uState.hp >= 100 || uState.fuel < 50) return;
            uState.fuel = Math.max(0, uState.fuel - 50);
            uState.healUsedTotal = true;
            uState.healedThisTurn = true;
            uState.hp = Math.min(100, uState.hp + 25);
            const payload = { type: 'use_heal', player: ws.role, hp: uState.hp, fuel: uState.fuel };
            safeSend(ws, payload);
            safeSend(oppSocket, payload);
        } else if (msg.type === 'fire') {
            const uState = match.players[ws.role];
            const boosted = !!(msg.powerBoost || (uState && uState.powerArmed));
            if (uState) uState.powerArmed = false;
            match.turn = 'animating';
            safeSend(oppSocket, { ...msg, powerBoost: boosted });
        } else if (msg.type === 'turn_resolved') {
            const nextPlayer = ws.role === 'p1' ? 'p2' : 'p1';
            advanceOnlineTurn(match, nextPlayer);
        } else if (msg.type === 'match_end') {
            const winnerRole = msg.winnerRole === 'p2' ? 'p2' : 'p1';
            const winnerState = match.players[winnerRole];
            if (winnerState && !winnerState.winRecorded && winnerState.playerId) {
                winnerState.winRecorded = true;
                try {
                    const standing = await recordWinToLeaderboard({
                        playerId: winnerState.playerId,
                        nickname: winnerState.name,
                        recoveryCode: winnerState.recoveryCode,
                        reportedStreak: msg.streak || 1
                    });
                    if (standing) {
                        broadcastMatch(match, {
                            type: 'leaderboard_updated',
                            winnerRole,
                            standing
                        });
                    }
                } catch (err) {
                    console.error('Leaderboard save error:', err.message);
                }
            }
        } else if (msg.type === 'rematch_request') {
            match.players[ws.role].rematchReady = true;
            if (match.players.p1.rematchReady && match.players.p2.rematchReady) {
                match.players.p1.rematchReady = false;
                match.players.p2.rematchReady = false;
                match.players.p1.winRecorded = false;
                match.players.p2.winRecorded = false;
                match.players.p1.rage = 0;
                match.players.p2.rage = 0;
                match.players.p1.powerArmed = false;
                match.players.p2.powerArmed = false;
                match.theme = THEMES[Math.floor(Math.random() * THEMES.length)];
                match.seed1 = Math.random() * Math.PI * 2;
                match.seed2 = Math.random() * Math.PI * 2;
                match.wind = Math.floor(Math.random() * 11) - 5;
                match.turn = 'p1';
                match.timeLeft = 20;
                broadcastMatch(match, {
                    type: 'rematch_start',
                    theme: match.theme,
                    seed1: match.seed1,
                    seed2: match.seed2,
                    wind: match.wind
                });
                startMatchTurnTimer(match);
            } else {
                safeSend(oppSocket, { type: 'rematch_request' });
            }
        }
    });

    ws.on('close', () => {
        if (quickMatchQueue && quickMatchQueue.ws === ws) {
            quickMatchQueue = null;
        }
        if (ws.roomId) {
            const match = rooms.get(ws.roomId);
            if (!match) return;

            if (match.phase === 'waiting_guest') {
                rooms.delete(ws.roomId);
                return;
            }

            if (match.phase === 'lobby') {
                clearInterval(match.timer);
                const oppRole = ws.role === 'p1' ? 'p2' : 'p1';
                if (match.players[oppRole] && match.players[oppRole].ws) {
                    safeSend(match.players[oppRole].ws, { type: 'opponent_left' });
                }
                rooms.delete(ws.roomId);
                return;
            }

            const pState = match.players[ws.role];
            const oppRole = ws.role === 'p1' ? 'p2' : 'p1';
            const oppState = match.players[oppRole];

            if (pState) {
                safeSend(oppState && oppState.ws, { type: 'opponent_reconnecting' });
                pState.disconnectTimer = setTimeout(() => {
                    clearInterval(match.timer);
                    if (oppState && oppState.ws) {
                        safeSend(oppState.ws, { type: 'opponent_left' });
                    }
                    rooms.delete(match.id);
                }, 12000);
            }
        }
    });
});

server.listen(PORT, () => {
    console.log('STICK BLAST sunucusu http://localhost:' + PORT + ' adresinde aktif!');
});