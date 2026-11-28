'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

process.env.DISABLE_DB = 'true';

// Resolve dependencies from root and realtime-server
const { io: Client } = require(path.join(__dirname, '..', 'realtime-server', 'node_modules', 'socket.io-client'));
const { startServer, stopServer, rooms } = require(path.join(__dirname, '..', 'realtime-server', 'server.js'));

function mockRes() {
    const headers = {};
    const res = {
        statusCode: 200,
        headers,
        body: null,
        setHeader(k, v) { headers[k.toLowerCase()] = v; return this; },
        status(code) { this.statusCode = code; return this; },
        json(data) { this.body = data; return this; },
    };
    return res;
}

async function testSyntaxAllJsFiles() {
    const files = [
        'api/db.js',
        'api/config.js',
        'api/leaderboard.js',
        'api/auth/signin.js',
        'api/auth/signup.js',
        'realtime-server/server.js',
        'web/game.js',
        'web/mobile.js',
    ];
    for (const rel of files) {
        const full = path.join(__dirname, '..', rel);
        const src = fs.readFileSync(full, 'utf8');
        // Compile check via node -c
        execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
        assert.ok(src.length > 0, `${rel} should be non-empty`);
    }
    console.log('✓ Syntax check passed for all JS files');
}

async function testVercelAndHTMLContracts() {
    const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
    assert.ok(vercel.buildCommand.includes('web/mobile.html'), 'vercel buildCommand must copy mobile.html');
    assert.ok(vercel.buildCommand.includes('web/mobile.js'), 'vercel buildCommand must copy mobile.js');

    const catchAll = vercel.rewrites.find((r) => r.destination === '/index.html');
    assert.ok(catchAll && catchAll.source.includes('mobile\\.js'), 'vercel rewrite must exclude mobile.js');
    assert.ok(catchAll && catchAll.source.includes('game\\.js'), 'vercel rewrite must exclude game.js');

    const gameHtml = fs.readFileSync(path.join(__dirname, '..', 'web', 'game.html'), 'utf8');
    assert.ok(gameHtml.includes('#game-canvas {'), 'game.html must scope full-viewport CSS to #game-canvas, not all <canvas> tags');

    const gameJs = fs.readFileSync(path.join(__dirname, '..', 'web', 'game.js'), 'utf8');
    assert.ok(!gameJs.includes('5000);'), 'Artificial 5s loading timeout should be removed');
    assert.ok(gameJs.includes('startSocketIOHost') && gameJs.includes('startPeerJSHost'), 'Both Socket.IO and PeerJS fallback should exist');
    assert.ok(gameJs.includes('frontWheelPivots') && gameJs.includes('lerpVectors(v.prevPos, v.pos, alpha)'), 'Physics interpolation and front wheel steering should be present');
    assert.ok(!gameJs.includes('new THREE.PointLight(0xFFEE88'), 'Lampposts must not spawn dynamic PointLights');
    assert.ok(gameJs.includes('handTracking.steerValue = (dy / Math.max(dx, 0.1)) * 15.0;'), 'Two-hand steering up/down should be inverted to match wheel tilt');
    assert.ok(gameJs.includes('buildVehicle') && gameJs.includes('extrudeSideProfile'), 'Sculpted car builder should exist');
    assert.ok(gameJs.includes('setWorldTheme') && gameJs.includes('createCheckpointGate') && gameJs.includes('createBoostPad'), 'Playable gaming themes and road interactives should exist');

    console.log('✓ Vercel config & frontend contract checks passed');
}

async function testApiHandlers() {
    // 1. /api/config
    const configHandler = require(path.join(__dirname, '..', 'api', 'config.js'));
    process.env.REALTIME_SERVER_URL = 'https://rt.example.com/';
    const cfgRes = mockRes();
    configHandler({ method: 'GET' }, cfgRes);
    assert.strictEqual(cfgRes.statusCode, 200);
    assert.strictEqual(cfgRes.body.realtimeUrl, 'https://rt.example.com');
    assert.strictEqual(cfgRes.body.mode, 'socketio');
    assert.ok(cfgRes.headers['cache-control'].includes('s-maxage=60'));
    delete process.env.REALTIME_SERVER_URL;

    // 2. Mock api/db for unit testing signup, signin, leaderboard without mutating prod DB
    const dbPath = require.resolve(path.join(__dirname, '..', 'api', 'db.js'));
    const origDb = require(dbPath);
    const fakeUsers = new Map();
    const fakeBoard = new Map();
    let nextId = 1;

    require.cache[dbPath].exports = {
        async query(sql, params = []) {
            if (sql.includes('INSERT INTO users')) {
                const [name, email, hash] = params;
                if (fakeUsers.has(email)) return { rows: [] };
                const user = { id: nextId++, name, email, password_hash: hash };
                fakeUsers.set(email, user);
                return { rows: [{ id: user.id, name: user.name, email: user.email }] };
            }
            if (sql.includes('FROM users WHERE email')) {
                const user = fakeUsers.get(params[0]);
                return { rows: user ? [user] : [] };
            }
            if (sql.includes('INSERT INTO leaderboard')) {
                const [key, name, dist, speed] = params;
                const prev = fakeBoard.get(key);
                const row = {
                    name,
                    bestDistance: prev ? Math.max(prev.bestDistance, dist) : dist,
                    topSpeed: prev ? Math.max(prev.topSpeed, speed) : speed,
                };
                fakeBoard.set(key, row);
                return { rows: [row] };
            }
            if (sql.includes('COUNT(*)::int AS active')) {
                return { rows: [{ active: fakeBoard.size }] };
            }
            if (sql.includes('FROM leaderboard')) {
                const rows = Array.from(fakeBoard.values()).sort((a, b) => b.bestDistance - a.bestDistance);
                return { rows };
            }
            return { rows: [] };
        },
        ensureSchema: origDb.ensureSchema,
        pool: origDb.pool,
    };

    try {
        const signup = require(path.join(__dirname, '..', 'api', 'auth', 'signup.js'));
        const signin = require(path.join(__dirname, '..', 'api', 'auth', 'signin.js'));
        const leaderboard = require(path.join(__dirname, '..', 'api', 'leaderboard.js'));

        // Signup normalized email
        const r1 = mockRes();
        await signup({ method: 'POST', body: { name: 'Vik', email: '  VIK@Example.COM ', password: 'secret123' } }, r1);
        assert.strictEqual(r1.statusCode, 201);
        assert.strictEqual(r1.body.user.email, 'vik@example.com');

        // Duplicate signup rejected cleanly with 409
        const rDup = mockRes();
        await signup({ method: 'POST', body: { name: 'Vik', email: 'vik@example.com', password: 'secret123' } }, rDup);
        assert.strictEqual(rDup.statusCode, 409);

        // Signin with uppercase email still succeeds
        const r2 = mockRes();
        await signin({ method: 'POST', body: { email: 'VIK@EXAMPLE.COM', password: 'secret123' } }, r2);
        assert.strictEqual(r2.statusCode, 200);
        assert.strictEqual(r2.body.user.name, 'Vik');

        // Wrong password returns 401
        const rBad = mockRes();
        await signin({ method: 'POST', body: { email: 'vik@example.com', password: 'wrong' } }, rBad);
        assert.strictEqual(rBad.statusCode, 401);

        // Leaderboard upsert & edge-cached GET (including immediate snapshot + activeDrivers)
        const lPost = mockRes();
        await leaderboard({ method: 'POST', body: { userId: 1, name: 'Vik', distance: 1240, topSpeed: 180 } }, lPost);
        assert.strictEqual(lPost.statusCode, 200);
        assert.strictEqual(lPost.body.entry.bestDistance, 1240);
        assert.strictEqual(lPost.body.leaderboard.length, 1);
        assert.strictEqual(lPost.body.activeDrivers, 1);

        const lGet = mockRes();
        await leaderboard({ method: 'GET' }, lGet);
        assert.strictEqual(lGet.statusCode, 200);
        assert.strictEqual(lGet.body.leaderboard.length, 1);
        assert.strictEqual(lGet.body.activeDrivers, 1);
        assert.ok(lGet.headers['cache-control'].includes('s-maxage=3'));
    } finally {
        require.cache[dbPath].exports = origDb;
    }

    console.log('✓ API handler tests (config, signup, signin, leaderboard) passed');
}

function connectClient(url) {
    return new Promise((resolve, reject) => {
        const s = Client(url, {
            transports: ['websocket'],
            reconnection: false,
            forceNew: true,
        });
        s.once('connect', () => resolve(s));
        s.once('connect_error', reject);
    });
}

function emitAck(socket, event, payload) {
    return new Promise((resolve) => socket.emit(event, payload, resolve));
}

async function testSocketIOFunctionalAndLoad() {
    const server = await startServer(0);
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const clients = [];

    try {
        // 1. Functional room pairing + steering relay test
        const host = await connectClient(baseUrl);
        const ctrl = await connectClient(baseUrl);
        clients.push(host, ctrl);

        const hostAck = await emitAck(host, 'host:join', {});
        assert.strictEqual(hostAck.ok, true);
        assert.ok(hostAck.roomId && hostAck.roomId.length >= 6);

        const ctrlJoinedPromise = new Promise((resolve) => host.once('controller:connected', resolve));
        const ctrlAck = await emitAck(ctrl, 'controller:join', { roomId: hostAck.roomId });
        assert.strictEqual(ctrlAck.ok, true);
        await ctrlJoinedPromise;

        const controlReceived = new Promise((resolve) => host.once('control', resolve));
        ctrl.emit('control', { s: 0.75, g: 2 });
        const pkt = await controlReceived;
        assert.strictEqual(pkt.steer, 0.75);
        assert.strictEqual(pkt.gear, 2);

        // Score update reflected on /api/leaderboard
        host.emit('score:update', { userId: 99, name: 'LoadTestDriver', distance: 980, topSpeed: 175 });

        // Health check verification
        const healthRes = await fetch(`${baseUrl}/health`);
        const healthJson = await healthRes.json();
        assert.strictEqual(healthJson.ok, true);
        assert.ok(healthJson.sockets >= 2);
        console.log(`✓ Functional Socket.IO relay test passed (room ${hostAck.roomId})`);

        // 2. 500+ Concurrent Sockets Stress Benchmark (250 hosts + 250 controllers = 500 concurrent connections)
        const PAIR_COUNT = 250;
        const t0 = performance.now();
        const hosts = [];
        const ctrls = [];

        // Connect in waves of 50 to avoid local ephemeral port burst throttling while keeping all 500 live simultaneously
        for (let offset = 0; offset < PAIR_COUNT; offset += 50) {
            const batch = [];
            for (let i = offset; i < offset + 50; i++) {
                batch.push((async () => {
                    const h = await connectClient(baseUrl);
                    const c = await connectClient(baseUrl);
                    clients.push(h, c);
                    const hRes = await emitAck(h, 'host:join', {});
                    const cRes = await emitAck(c, 'controller:join', { roomId: hRes.roomId });
                    assert.strictEqual(cRes.ok, true);
                    hosts.push(h);
                    ctrls.push(c);
                })());
            }
            await Promise.all(batch);
        }
        const connectElapsedMs = Math.round(performance.now() - t0);

        // Broadcast 1 control frame across all 250 live pairs simultaneously and verify 100% delivery + latency
        const tRelay0 = performance.now();
        const deliveryPromises = hosts.map((h, idx) => new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error(`Timeout waiting for pair ${idx}`)), 4000);
            h.once('control', (data) => {
                clearTimeout(timeout);
                resolve(data);
            });
        }));

        ctrls.forEach((c, idx) => {
            c.emit('control', { s: (idx % 2 === 0 ? 0.5 : -0.5), g: 3 });
        });
        await Promise.all(deliveryPromises);
        const relayElapsedMs = Math.round(performance.now() - tRelay0);

        const loadHealth = await (await fetch(`${baseUrl}/health`)).json();
        assert.ok(loadHealth.sockets >= 502, `Expected >= 502 sockets, got ${loadHealth.sockets}`);
        console.log(
            `✓ 500+ Socket.IO Stress Test Passed: ${loadHealth.sockets} live sockets, ${loadHealth.rooms} rooms, ` +
            `connect+pair=${connectElapsedMs}ms, 250-pair simultaneous control relay=${relayElapsedMs}ms, RSS=${loadHealth.memoryMB}MB`
        );
    } finally {
        for (const c of clients) {
            try { c.disconnect(); } catch {}
        }
        await stopServer();
    }
}

async function testDbLazySchemaRecovery() {
    const db = require(path.join(__dirname, '..', 'api', 'db.js'));
    const origPoolQuery = db.pool.query.bind(db.pool);
    const origPoolConnect = db.pool.connect.bind(db.pool);

    let queryCalls = 0;
    let schemaDdlRan = false;

    db.pool.connect = async () => ({
        async query(sql) {
            if (sql.includes('CREATE TABLE IF NOT EXISTS users') && sql.includes('leaderboard')) {
                schemaDdlRan = true;
            }
            return { rows: [] };
        },
        release() {},
    });

    db.pool.query = async () => {
        queryCalls++;
        if (queryCalls === 1) {
            const err = new Error('relation "leaderboard" does not exist');
            err.code = '42P01';
            throw err;
        }
        return { rows: [{ ok: 1 }] };
    };

    try {
        const res = await db.query('SELECT 1');
        assert.strictEqual(schemaDdlRan, true, 'Missing-table 42P01 should trigger ensureSchema() once');
        assert.strictEqual(queryCalls, 2, 'Query should automatically retry after schema init');
        assert.deepStrictEqual(res.rows, [{ ok: 1 }]);
        console.log('✓ DB lazy schema recovery (42P01) test passed');
    } finally {
        db.pool.query = origPoolQuery;
        db.pool.connect = origPoolConnect;
    }
}

(async () => {
    await testSyntaxAllJsFiles();
    await testVercelAndHTMLContracts();
    await testDbLazySchemaRecovery();
    await testApiHandlers();
    await testSocketIOFunctionalAndLoad();
    console.log('\nALL TESTS PASSED');
    process.exit(0);
})().catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
});
