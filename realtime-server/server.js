'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');

const PORT = Number(process.env.PORT || 3001);
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const SERVE_STATIC = process.env.SERVE_STATIC === 'true';

// Optional shared DB helper when ../api/db.js exists or DATABASE_URL is configured
let db = null;
try {
    if (process.env.DISABLE_DB !== 'true') {
        const apiDbPath = path.join(__dirname, '..', 'api', 'db.js');
        if (fs.existsSync(apiDbPath)) {
            db = require(apiDbPath);
        } else if (process.env.DATABASE_URL) {
            const { Pool } = require('pg');
            const pool = new Pool({
                connectionString: process.env.DATABASE_URL,
                max: Number(process.env.PG_POOL_MAX || 4),
                idleTimeoutMillis: 10_000,
                connectionTimeoutMillis: 5_000,
            });
            db = { query: (text, params) => pool.query(text, params) };
        }
    }
} catch (err) {
    console.warn('Optional DB module not loaded:', err.message);
}

const ALLOWED_ORIGINS = CORS_ORIGIN === '*'
    ? '*'
    : CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean);

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.wasm': 'application/wasm',
};

// ─── IN-MEMORY ROOM & LIVE LEADERBOARD STATE ───────────────────────────────────
// Designed for 500-2,000+ concurrent sockets on a single Node instance.
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_GRACE_MS = 30_000; // keep room alive 30s on brief host reconnect
const MAX_CONTROL_HZ = 60;
const CONTROL_WINDOW_MS = 1000;

const rooms = new Map(); // roomId -> { hostSocketId, controllerSocketId, cleanupTimer, createdAt }
const liveLeaderboard = new Map(); // driverKey -> { driverKey, name, bestDistance, topSpeed, updatedAt }
let topLeaderboardCache = [];
let leaderboardDirty = false;

function generateRoomId() {
    for (let attempt = 0; attempt < 10; attempt++) {
        let code = '';
        const bytes = crypto.randomBytes(6);
        for (let i = 0; i < 6; i++) {
            code += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
        }
        if (!rooms.has(code)) return code;
    }
    return crypto.randomBytes(4).toString('hex').toUpperCase();
}

function getTopLeaderboard(limit = 20) {
    return Array.from(liveLeaderboard.values())
        .sort((a, b) => b.bestDistance - a.bestDistance)
        .slice(0, limit);
}

async function hydrateLeaderboardFromDB() {
    if (!db) return;
    try {
        const res = await db.query(
            `SELECT driver_key, driver_name, best_distance, top_speed, updated_at
             FROM leaderboard
             ORDER BY best_distance DESC
             LIMIT 50`
        );
        for (const row of res.rows) {
            liveLeaderboard.set(row.driver_key, {
                driverKey: row.driver_key,
                name: row.driver_name,
                bestDistance: Number(row.best_distance) || 0,
                topSpeed: Number(row.top_speed) || 0,
                updatedAt: row.updated_at ? new Date(row.updated_at).getTime() : Date.now(),
            });
        }
        topLeaderboardCache = getTopLeaderboard(20);
    } catch (err) {
        console.warn('Leaderboard hydration skipped:', err.message);
    }
}

const pendingDbUpserts = new Map();
async function flushPendingScores() {
    if (!db || pendingDbUpserts.size === 0) return;
    const batch = Array.from(pendingDbUpserts.values());
    pendingDbUpserts.clear();

    try {
        const values = [];
        const placeholders = batch.map((entry, idx) => {
            const base = idx * 4;
            values.push(entry.driverKey, entry.name, entry.bestDistance, entry.topSpeed);
            return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4})`;
        });
        await db.query(
            `INSERT INTO leaderboard (driver_key, driver_name, best_distance, top_speed)
             VALUES ${placeholders.join(', ')}
             ON CONFLICT (driver_key) DO UPDATE SET
               driver_name = EXCLUDED.driver_name,
               best_distance = GREATEST(leaderboard.best_distance, EXCLUDED.best_distance),
               top_speed = GREATEST(leaderboard.top_speed, EXCLUDED.top_speed),
               updated_at = CURRENT_TIMESTAMP`,
            values
        );
    } catch (err) {
        console.warn('Batch score flush failed:', err.message);
    }
}

// ─── HTTP SERVER (HEALTH + OPTIONAL STATIC/API MODE) ───────────────────────────
function setCorsHeaders(req, res) {
    const origin = req.headers.origin;
    if (ALLOWED_ORIGINS === '*') {
        res.setHeader('Access-Control-Allow-Origin', '*');
    } else if (origin && ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        let raw = '';
        req.on('data', (chunk) => {
            raw += chunk;
            if (raw.length > 64 * 1024) {
                reject(new Error('Payload too large'));
                req.destroy();
            }
        });
        req.on('end', () => {
            if (!raw) return resolve({});
            try {
                resolve(JSON.parse(raw));
            } catch {
                reject(new Error('Invalid JSON'));
            }
        });
        req.on('error', reject);
    });
}

function createJsonRes(res) {
    return {
        status(code) {
            res.statusCode = code;
            return this;
        },
        setHeader(k, v) {
            res.setHeader(k, v);
            return this;
        },
        json(payload) {
            if (!res.headersSent) {
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
            }
            res.end(JSON.stringify(payload));
            return this;
        },
    };
}

const staticDirCandidates = [
    path.resolve(__dirname, '..', 'build', 'web'),
    path.resolve(__dirname, '..', 'web'),
];
const staticRoot = staticDirCandidates.find((dir) => fs.existsSync(dir)) || null;
const apiRoot = path.resolve(__dirname, '..', 'api');

const httpServer = http.createServer(async (req, res) => {
    setCorsHeaders(req, res);

    if (req.method === 'OPTIONS') {
        res.statusCode = 204;
        return res.end();
    }

    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (pathname === '/health') {
        let hosts = 0;
        let controllers = 0;
        for (const r of rooms.values()) {
            if (r.hostSocketId) hosts++;
            if (r.controllerSocketId) controllers++;
        }
        const memoryMB = Math.round(process.memoryUsage().rss / (1024 * 1024));
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.end(JSON.stringify({
            ok: true,
            uptimeSec: Math.round(process.uptime()),
            sockets: io.engine.clientsCount,
            rooms: rooms.size,
            hosts,
            controllers,
            memoryMB,
        }));
    }

    if (pathname === '/api/config' && req.method === 'GET') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=10');
        return res.end(JSON.stringify({
            realtimeUrl: process.env.PUBLIC_REALTIME_URL || '',
            mode: 'socketio',
            selfHosted: SERVE_STATIC,
        }));
    }

    if (pathname === '/api/leaderboard' && req.method === 'GET') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=2');
        return res.end(JSON.stringify({ leaderboard: topLeaderboardCache }));
    }

    if (SERVE_STATIC && pathname.startsWith('/api/')) {
        const apiSubPath = pathname.slice('/api/'.length).replace(/^\/+/, '');
        const apiHandlerPath = path.resolve(apiRoot, `${apiSubPath}.js`);
        if (apiHandlerPath.startsWith(apiRoot + path.sep) && fs.existsSync(apiHandlerPath)) {
            try {
                req.body = req.method === 'POST' ? await readJsonBody(req) : {};
                const handler = require(apiHandlerPath);
                return await handler(req, createJsonRes(res));
            } catch (err) {
                res.statusCode = 400;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                return res.end(JSON.stringify({ error: err.message || 'Bad request' }));
            }
        }
    }

    if (SERVE_STATIC && staticRoot) {
        const cleanPath = (pathname === '/' ? '/game.html' : pathname).replace(/^\/+/, '');
        const resolved = path.resolve(staticRoot, cleanPath);
        if (resolved.startsWith(staticRoot + path.sep) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
            const ext = path.extname(resolved).toLowerCase();
            res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
            return fs.createReadStream(resolved).pipe(res);
        }
    }

    res.statusCode = pathname === '/' ? 200 : 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(pathname === '/' ? { service: 'vistara-realtime-server', status: 'running' } : { error: 'Not found' }));
});

// ─── SOCKET.IO SERVER ──────────────────────────────────────────────────────────
const io = new Server(httpServer, {
    cors: {
        origin: ALLOWED_ORIGINS,
        methods: ['GET', 'POST'],
    },
    transports: ['websocket', 'polling'],
    pingInterval: 10000,
    pingTimeout: 5000,
    maxHttpBufferSize: 1e4, // 10 KB cap protects memory under high load
    perMessageDeflate: false, // Skip zlib compression for tiny low-latency frames
});

let lastBroadcastOnline = -1;

function broadcastStats(force = false) {
    const online = io.engine.clientsCount;
    if (!force && online === lastBroadcastOnline) return;
    lastBroadcastOnline = online;
    io.emit('stats:online', {
        online,
        rooms: rooms.size,
    });
}

io.on('connection', (socket) => {
    socket.data.role = null;
    socket.data.roomId = null;
    socket.data.msgWindowStart = Date.now();
    socket.data.msgCount = 0;

    // Host desktop/game joins or creates a room
    socket.on('host:join', (payload = {}, ack) => {
        const requested = typeof payload.roomId === 'string'
            ? payload.roomId.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12)
            : '';

        const roomId = requested || generateRoomId();
        let room = rooms.get(roomId);
        if (!room) {
            room = {
                hostSocketId: socket.id,
                controllerSocketId: null,
                cleanupTimer: null,
                createdAt: Date.now(),
            };
            rooms.set(roomId, room);
        } else {
            if (room.cleanupTimer) {
                clearTimeout(room.cleanupTimer);
                room.cleanupTimer = null;
            }
            room.hostSocketId = socket.id;
        }

        socket.join(`room:${roomId}`);
        socket.data.role = 'host';
        socket.data.roomId = roomId;

        const controllerConnected = Boolean(room.controllerSocketId && io.sockets.sockets.has(room.controllerSocketId));
        if (typeof ack === 'function') {
            ack({ ok: true, roomId, controllerConnected });
        }
        if (controllerConnected) {
            io.to(room.controllerSocketId).emit('host:reconnected', { roomId });
        }
        socket.emit('stats:online', { online: io.engine.clientsCount, rooms: rooms.size });
        if (topLeaderboardCache.length > 0) {
            socket.emit('leaderboard:update', { leaderboard: topLeaderboardCache });
        }
    });

    // Mobile controller joins an existing host room
    socket.on('controller:join', (payload = {}, ack) => {
        const roomId = typeof payload.roomId === 'string'
            ? payload.roomId.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12)
            : '';

        if (!roomId) {
            if (typeof ack === 'function') ack({ ok: false, error: 'Missing room ID' });
            return;
        }

        const room = rooms.get(roomId);
        if (!room) {
            if (typeof ack === 'function') ack({ ok: false, error: 'Room not found or expired. Rescan QR code.' });
            return;
        }

        // Replace stale controller if a new scan happens on the same host
        if (room.controllerSocketId && room.controllerSocketId !== socket.id) {
            const prevCtrl = io.sockets.sockets.get(room.controllerSocketId);
            if (prevCtrl) {
                prevCtrl.emit('controller:replaced');
                prevCtrl.leave(`room:${roomId}`);
            }
        }

        room.controllerSocketId = socket.id;
        socket.join(`room:${roomId}`);
        socket.data.role = 'controller';
        socket.data.roomId = roomId;

        const hostConnected = Boolean(room.hostSocketId && io.sockets.sockets.has(room.hostSocketId));
        if (hostConnected) {
            io.to(room.hostSocketId).emit('controller:connected', { roomId });
        }

        if (typeof ack === 'function') {
            ack({ ok: true, roomId, hostConnected });
        }
    });

    // High-frequency steering & gear stream (mobile -> host)
    socket.on('control', (payload) => {
        if (socket.data.role !== 'controller' || !socket.data.roomId) return;

        // Per-socket rate guard
        const now = Date.now();
        if (now - socket.data.msgWindowStart > CONTROL_WINDOW_MS) {
            socket.data.msgWindowStart = now;
            socket.data.msgCount = 0;
        }
        socket.data.msgCount++;
        if (socket.data.msgCount > MAX_CONTROL_HZ) return;

        const room = rooms.get(socket.data.roomId);
        if (!room || !room.hostSocketId || room.controllerSocketId !== socket.id) return;

        const rawSteer = Number(payload && (payload.s !== undefined ? payload.s : payload.steer));
        const rawGear = Number(payload && (payload.g !== undefined ? payload.g : payload.gear));
        const steer = Number.isFinite(rawSteer) ? Math.max(-1, Math.min(1, rawSteer)) : 0;
        const gear = Number.isFinite(rawGear) ? Math.max(0, Math.min(3, Math.trunc(rawGear))) : 0;

        // Volatile emit drops stale packets under network congestion instead of building input lag
        io.to(room.hostSocketId).volatile.emit('control', { steer, gear });
    });

    // Throttled live score updates for real-time leaderboard
    socket.on('score:update', (payload = {}) => {
        const now = Date.now();
        if (socket.data.lastScoreAt && now - socket.data.lastScoreAt < 2500) return;
        socket.data.lastScoreAt = now;

        const distance = Number(payload.distance);
        const topSpeed = Number(payload.topSpeed || 0);
        if (!Number.isFinite(distance) || distance < 10 || distance > 10_000_000) return;

        const cleanName = String(payload.name || 'Guest Driver').trim().slice(0, 40) || 'Guest Driver';
        const driverKey = payload.userId
            ? `user:${String(payload.userId).slice(0, 40)}`
            : `guest:${String(payload.guestId || socket.id).slice(0, 48)}`;

        const existing = liveLeaderboard.get(driverKey);
        const cleanDist = Math.round(distance);
        const cleanSpeed = Number.isFinite(topSpeed) ? Math.max(0, Math.min(500, Math.round(topSpeed))) : 0;

        if (!existing || cleanDist > existing.bestDistance || cleanSpeed > existing.topSpeed) {
            const entry = {
                driverKey,
                name: cleanName,
                bestDistance: existing ? Math.max(existing.bestDistance, cleanDist) : cleanDist,
                topSpeed: existing ? Math.max(existing.topSpeed, cleanSpeed) : cleanSpeed,
                updatedAt: now,
            };
            liveLeaderboard.set(driverKey, entry);
            pendingDbUpserts.set(driverKey, entry);
            leaderboardDirty = true;
        }
    });

    socket.on('disconnect', () => {
        const { role, roomId } = socket.data;
        if (!roomId) return;
        const room = rooms.get(roomId);
        if (!room) return;

        if (role === 'controller' && room.controllerSocketId === socket.id) {
            room.controllerSocketId = null;
            if (room.hostSocketId) {
                io.to(room.hostSocketId).emit('controller:disconnected', { roomId });
            }
        } else if (role === 'host' && room.hostSocketId === socket.id) {
            room.hostSocketId = null;
            if (room.controllerSocketId) {
                io.to(room.controllerSocketId).emit('host:disconnected', { roomId });
            }
            // Keep room for brief reconnect window before deleting
            room.cleanupTimer = setTimeout(() => {
                const current = rooms.get(roomId);
                if (current && !current.hostSocketId) {
                    rooms.delete(roomId);
                }
            }, ROOM_GRACE_MS);
        }
    });
});

// Periodic lightweight broadcast & DB flush (prevents N^2 broadcasts under 500+ users)
const statsInterval = setInterval(() => broadcastStats(false), 3000);
const leaderboardInterval = setInterval(() => {
    if (leaderboardDirty) {
        leaderboardDirty = false;
        topLeaderboardCache = getTopLeaderboard(20);
        io.emit('leaderboard:update', { leaderboard: topLeaderboardCache });
    }
    flushPendingScores();
}, 4000);

function startServer(port = PORT) {
    hydrateLeaderboardFromDB();
    return new Promise((resolve) => {
        httpServer.listen(port, () => {
            const addr = httpServer.address();
            console.log(`Vistara Real-Time Socket.IO Server listening on port ${addr.port}`);
            resolve(httpServer);
        });
    });
}

function stopServer() {
    clearInterval(statsInterval);
    clearInterval(leaderboardInterval);
    return new Promise((resolve) => {
        io.close(() => httpServer.close(resolve));
    });
}

if (require.main === module) {
    startServer(PORT);
}

module.exports = { app: httpServer, io, startServer, stopServer, rooms };
