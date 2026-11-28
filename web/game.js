// ═══════════════════════════════════════════════════════════════════════════
// ISOMETRIC DRIFT — Three.js Game Engine v3 (Optimized 60-120FPS + Interpolated)
// Tesla Model Y · Infinite World · Smooth Suspension & Steering · Live DB/Socket.IO
// ═══════════════════════════════════════════════════════════════════════════

(function () {
    'use strict';

    // ─── CONFIG ────────────────────────────────────────────────────────────────
    const CFG = {
        BG_COLOR: 0x87CEEB,
        BODY_COLOR: 0xE11D48,
        GLASS_COLOR: 0x1E293B,
        TIRE_COLOR: 0x18181B,
        GROUND_COLOR: 0x4CAF50,
        GROUND_GRID: 0x388E3C,

        CAM_OFFSET: new THREE.Vector3(-22, 22, -22),
        CAM_FOLLOW_SPEED: 10.0, // frame-rate independent exponential damping

        TOP_SPEED: 36, // UI shows * 5 => 180 km/h
        ACCEL: 45,
        BRAKE: 55,
        DRAG: 0.975,
        STEER_SPEED: 3.5,
        STEER_SPEED_HIGH: 1.4,
        ANGULAR_DAMP: 0.90,
        HANDBRAKE_GRIP: 0.15,

        GRIP_NORMAL: 0.88,
        GRIP_DRIFT: 0.30,
        DRIFT_THRESHOLD: 0.40,

        PARTICLE_COUNT: 550,
        LEAF_COUNT: 160,

        FIXED_DT: 1 / 60,

        // World gen (lush detail with fast streaming)
        SPAWN_RADIUS: 48,
        DESPAWN_RADIUS: 60,
        CELL_SIZE: 14,

        // Road
        ROAD_WIDTH: 8,
        ROAD_SEG_LEN: 30,
        ROAD_AHEAD: 10,
        ROAD_COLOR: 0x555555,
    };

    // ─── STATE ─────────────────────────────────────────────────────────────────
    let scene, camera, renderer, clock;
    let carGroup, carBodyGroup, headlightL, headlightR, headlightGlowL, headlightGlowR;
    let wheels = [];
    let frontWheelPivots = [];
    let tailLightMats = [];
    let groundMesh, gridMesh;
    let sunMesh, starField;
    let particlePool;
    let grassInstances, flowerStemInstances, flowerHeadInstances = [];
    const MAX_GRASS = 18000;
    const MAX_FLOWERS = 4000;
    let audioCtx, engineOsc, engineGain, driftNoiseNode, driftGain;

    // Day/Night Cycle
    let dayNightRatio = 0.0;
    let cyclePhase = 0.0;
    const DAY_SKY = new THREE.Color(0x87CEEB);
    const NIGHT_SKY = new THREE.Color(0x050510);
    const SUNSET_SKY = new THREE.Color(0xFF6B4A);
    const SUNRISE_SKY = new THREE.Color(0xFFB347);

    const DAY_LIGHT = new THREE.Color(0xFFFFFF);
    const NIGHT_LIGHT = new THREE.Color(0x445588);
    const SUNSET_LIGHT = new THREE.Color(0xFFB89F);
    const SUNRISE_LIGHT = new THREE.Color(0xFFE5B4);

    const DAY_HEMI_SKY = new THREE.Color(0x88bbff);
    const NIGHT_HEMI_SKY = new THREE.Color(0x112244);
    const SUNSET_HEMI_SKY = new THREE.Color(0xFF9E80);
    const SUNRISE_HEMI_SKY = new THREE.Color(0xFFD180);

    // Pre-allocated scratch math objects (zero per-frame GC allocations)
    const _v3A = new THREE.Vector3();
    const _v3B = new THREE.Vector3();
    const _v3C = new THREE.Vector3();
    const _m4 = new THREE.Matrix4();
    const _m4Scale = new THREE.Matrix4();
    const _euler = new THREE.Euler();
    const _quat = new THREE.Quaternion();
    const _scaleV = new THREE.Vector3(1, 1, 1);
    const _skyCol = new THREE.Color();
    const _lightCol = new THREE.Color();
    const _hemiCol = new THREE.Color();
    const _camGoal = new THREE.Vector3();
    const _lookGoal = new THREE.Vector3();

    let dirLight, hemiLight, ambientLight;

    const input = { up: false, down: false, left: false, right: false, handbrake: false };
    const vehicle = {
        pos: new THREE.Vector3(0, 0, 0),
        prevPos: new THREE.Vector3(0, 0, 0),
        renderPos: new THREE.Vector3(0, 0, 0),
        vel: new THREE.Vector3(0, 0, 0),
        heading: 0,
        prevHeading: 0,
        renderHeading: 0,
        angularVel: 0,
        speed: 0,
        isDrifting: false,
        isBrakingVisual: false,
        visualSteer: 0,
        slipAngle: 0,
        bodyRoll: 0,
        bodyPitch: 0,
        distTravelled: 0,
    };

    const handTracking = {
        enabled: false,
        handDetected: false,
        lastX: 0.5,
        steerValue: 0,
        video: null,
        canvas: null,
        ctx: null,
        hands: null,
        camera: null,
        speedText: null,
    };

    const mobileControl = {
        enabled: false,
        connected: false,
        steerValue: 0,
        gear: 0,
        peer: null,
        conn: null,
        socket: null,
        roomId: null,
        realtimeUrl: '',
        mode: 'none', // 'socketio' | 'peerjs'
    };

    let lastFlutterEmitAt = 0;
    let maxTopSpeedReached = 0;
    let lastLeaderboardEmitAt = 0;
    let lastDbLeaderboardSyncAt = 0;
    let lastSyncedBestDistance = -1;
    let lastHudUpdateAt = 0;
    let fpsFrames = 0;
    let fpsLastAt = performance.now();
    let currentFps = 60;
    let wasMovingForSave = false;

    // ─── PLAYABLE GAMING WORLDS & ARCADE STATE ─────────────────────────────────
    const THEMES = {
        neon: {
            label: 'Neon City',
            ground: 0x101124,
            grid: 0x06B6D4,
            gridOpacity: 0.22,
            sky: 0x09081B,
            fogDensity: 0.012,
            road: 0x1A1D32,
            line: 0x22D3EE,
            rumbleA: 0xEC4899,
            rumbleB: 0x22D3EE,
            dirLight: 0xB8C7FF,
            dirIntensity: 0.72,
            ambient: 0x8B93D6,
            ambientIntensity: 0.65,
            hemi: 0x6366F1,
        },
        canyon: {
            label: 'Sunset Canyon',
            ground: 0xD97742,
            grid: 0x9A3412,
            gridOpacity: 0.0,
            sky: 0xFF8A5B,
            fogDensity: 0.010,
            road: 0x44403C,
            line: 0xFBBF24,
            rumbleA: 0xDC2626,
            rumbleB: 0xFDE68A,
            dirLight: 0xFFD9B3,
            dirIntensity: 0.92,
            ambient: 0xFFC299,
            ambientIntensity: 0.62,
            hemi: 0xFB923C,
        },
        forest: {
            label: 'Forest Valley',
            ground: 0x4CAF50,
            grid: 0x388E3C,
            gridOpacity: 0.0,
            sky: 0x87CEEB,
            fogDensity: 0.011,
            road: 0x555555,
            line: 0xFFFFFF,
            rumbleA: 0xCC2222,
            rumbleB: 0xFFFFFF,
            dirLight: 0xFFFFFF,
            dirIntensity: 0.85,
            ambient: 0xFFFFFF,
            ambientIntensity: 0.65,
            hemi: 0x88BBFF,
        },
    };

    let activeWorldMode = localStorage.getItem('vistara_world_theme') || 'forest';
    let currentEffectiveTheme = activeWorldMode === 'auto' ? 'forest' : activeWorldMode;
    let arcadeScore = 0;
    let bonusScore = 0;
    let nitroTimer = 0;
    let orbCombo = 0;
    let lastOrbAt = 0;
    const roadInteractives = [];
    let toastHideTimer = null;

    function getEffectiveTheme() {
        if (activeWorldMode !== 'auto') return activeWorldMode in THEMES ? activeWorldMode : 'forest';
        const order = ['forest', 'canyon', 'neon'];
        const idx = Math.floor(vehicle.distTravelled / 350) % order.length;
        return order[idx];
    }

    function showBonusToast(text) {
        const el = document.getElementById('hud-bonus-toast');
        if (!el) return;
        el.textContent = text;
        el.classList.add('show');
        if (toastHideTimer) clearTimeout(toastHideTimer);
        toastHideTimer = setTimeout(() => el.classList.remove('show'), 1400);
    }

    // ─── UTILS ────────────────────────────────────────────────────────────────
    function sendMessageToFlutter(message) {
        if (window.flutter_inappwebview) {
            window.flutter_inappwebview.callHandler('flutterHandler', message);
        }
        const parent = window.parent || window.opener;
        if (parent && parent !== window) {
            parent.postMessage(message, '*');
        }
    }

    function lerpAngle(a, b, t) {
        let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
        if (diff < -Math.PI) diff += Math.PI * 2;
        return a + diff * t;
    }

    // ─── SHARED MATERIALS & GEOMETRIES ────────────────────────────────────────
    const _windUniforms = {
        uTime: { value: 0 },
        uWindSpeed: { value: 0.85 },
        uWindStrength: { value: 0.9 },
    };

    const _applyWindSway = (shader) => {
        shader.uniforms.uTime = _windUniforms.uTime;
        shader.uniforms.uWindSpeed = _windUniforms.uWindSpeed;
        shader.uniforms.uWindStrength = _windUniforms.uWindStrength;
        shader.vertexShader = `
            uniform float uTime;
            uniform float uWindSpeed;
            uniform float uWindStrength;
        ` + shader.vertexShader;
        shader.vertexShader = shader.vertexShader.replace(
            '#include <begin_vertex>',
            `
            #include <begin_vertex>
            float swayHeight = max(0.0, position.y - 0.6);
            if (swayHeight > 0.0) {
                float swayTime = uTime * uWindSpeed;
                float gust = sin(swayTime * 0.35) * 0.4 + 0.6;
                float freq1 = sin(swayTime + position.y * 0.45 + modelMatrix[3][0] * 0.18);
                float swayX = freq1 * uWindStrength * (swayHeight * 0.06) * gust;
                float swayZ = cos(swayTime * 0.7 + modelMatrix[3][2] * 0.2) * uWindStrength * (swayHeight * 0.04);
                transformed.x += swayX;
                transformed.z += swayZ;
            }
            `
        );
    };

    const _treeTrunkMat = new THREE.MeshPhongMaterial({ color: 0x6B4F3A, flatShading: true });
    const _treeFoliageMats = [0x4CAF50, 0x66BB6A, 0x388E3C, 0x2E7D32].map((c) => {
        const mat = new THREE.MeshPhongMaterial({ color: c, flatShading: true });
        mat.onBeforeCompile = _applyWindSway;
        return mat;
    });
    const _rockMats = [0x8E8E8E, 0xA0A0A0, 0x707070, 0x959595].map((c) => new THREE.MeshPhongMaterial({ color: c, flatShading: true }));
    const _bushMats = [0x558B2F, 0x689F38, 0x7CB342, 0x33691E].map((c) => {
        const mat = new THREE.MeshPhongMaterial({ color: c, flatShading: true });
        mat.onBeforeCompile = _applyWindSway;
        return mat;
    });

    const _coneMat = new THREE.MeshPhongMaterial({ color: 0xFF6D00, flatShading: true });
    const _coneStripeMat = new THREE.MeshPhongMaterial({ color: 0xFFFFFF, flatShading: true });
    const _crateMat = new THREE.MeshPhongMaterial({ color: 0xBCAAA4, flatShading: true });
    const _poleMat = new THREE.MeshPhongMaterial({ color: 0x555555, flatShading: true });
    const _lampGlowMat = new THREE.MeshBasicMaterial({ color: 0xFFEE88, transparent: true, opacity: 0.2 });
    const _lampGroundMat = new THREE.MeshBasicMaterial({
        color: 0xFFE082,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
    });
    const _stemMat = new THREE.MeshPhongMaterial({ color: 0x4CAF50, flatShading: true });

    // Wildlife & camp shared materials
    const _deerBodyMat = new THREE.MeshPhongMaterial({ color: 0x8B5A2B, flatShading: true });
    const _deerBellyMat = new THREE.MeshPhongMaterial({ color: 0xD2B48C, flatShading: true });
    const _deerAntlerMat = new THREE.MeshPhongMaterial({ color: 0xDEB887, flatShading: true });
    const _deerNoseMat = new THREE.MeshPhongMaterial({ color: 0x111111, flatShading: true });
    const _birdMat = new THREE.MeshPhongMaterial({ color: 0x1F2937, flatShading: true });
    const _butterflyMats = [0xFF5733, 0x33FF57, 0x3399FF, 0xF1C40F, 0xE056FD].map(
        (c) => new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide })
    );

    // Gaming theme shared materials
    const _cyberTowerMats = [0x1E2238, 0x16192B, 0x252A45].map((c) => new THREE.MeshPhongMaterial({ color: c, flatShading: true }));
    const _cyberNeonMats = [0x22D3EE, 0xEC4899, 0xA855F7, 0xFACC15].map((c) => new THREE.MeshBasicMaterial({ color: c }));
    const _canyonMats = [0xB45309, 0xC2410C, 0x9A3412, 0xD97706].map((c) => new THREE.MeshPhongMaterial({ color: c, flatShading: true }));
    const _cactusMat = new THREE.MeshPhongMaterial({ color: 0x15803D, flatShading: true });
    const _orbMat = new THREE.MeshBasicMaterial({ color: 0xFACC15 });
    const _orbRingMat = new THREE.MeshBasicMaterial({ color: 0x22D3EE, transparent: true, opacity: 0.75 });
    const _boostMat = new THREE.MeshBasicMaterial({ color: 0x22D3EE });
    const _boostCoreMat = new THREE.MeshBasicMaterial({ color: 0xFACC15 });
    const _gatePillarMat = new THREE.MeshPhongMaterial({ color: 0x1E293B, flatShading: true });
    const _gateStripDefaultMat = new THREE.MeshBasicMaterial({ color: 0xEC4899 });
    const _gateStripHitMat = new THREE.MeshBasicMaterial({ color: 0x10B981 });

    const _grassUniforms = { uCarPosition: { value: new THREE.Vector3() } };
    _stemMat.onBeforeCompile = (shader) => {
        shader.uniforms.uCarPosition = _grassUniforms.uCarPosition;
        shader.vertexShader = `uniform vec3 uCarPosition;\n` + shader.vertexShader;
        shader.vertexShader = shader.vertexShader.replace(
            '#include <begin_vertex>',
            `
            vec3 transformed = vec3(position);
            if (position.y > 0.05) {
                mat4 m;
                #ifdef USE_INSTANCING
                    m = modelMatrix * instanceMatrix;
                #else
                    m = modelMatrix;
                #endif
                vec4 worldPos = m * vec4(position, 1.0);
                float dist = distance(worldPos.xyz, uCarPosition);
                if (dist < 4.0) {
                    float force = (4.0 - dist) / 4.0;
                    vec3 dir = normalize(worldPos.xyz - uCarPosition);
                    dir.y = 0.0;
                    transformed += dir * force * 1.5;
                }
            }
            `
        );
    };

    // Cached unit geometries (lush detail without runtime allocations)
    const _geo = {
        trunk: new THREE.CylinderGeometry(0.14, 0.22, 1.0, 10),
        pineCone: new THREE.ConeGeometry(1.0, 1.0, 12),
        oakBlob: new THREE.IcosahedronGeometry(1.0, 1),
        poplarSeg: new THREE.CylinderGeometry(0.8, 1.0, 1.0, 10),
        rock: new THREE.DodecahedronGeometry(1.0, 1),
        bush: new THREE.IcosahedronGeometry(1.0, 1),
        pole: new THREE.CylinderGeometry(0.06, 0.10, 4.5, 8),
        lampArm: new THREE.BoxGeometry(0.05, 0.05, 1.0),
        lampBulb: new THREE.BoxGeometry(0.3, 0.12, 0.3),
        lampPool: new THREE.CircleGeometry(4.2, 16),
        deerBody: new THREE.BoxGeometry(0.5, 0.6, 1.2),
        deerBelly: new THREE.BoxGeometry(0.48, 0.2, 1.1),
        deerNeck: new THREE.BoxGeometry(0.3, 0.7, 0.3),
        deerHead: new THREE.BoxGeometry(0.35, 0.4, 0.6),
        deerSnout: new THREE.BoxGeometry(0.25, 0.2, 0.4),
        deerNose: new THREE.BoxGeometry(0.1, 0.1, 0.1),
        deerEar: new THREE.BoxGeometry(0.1, 0.25, 0.1),
        deerAntlerMain: new THREE.BoxGeometry(0.05, 0.6, 0.05),
        deerAntlerBranch: new THREE.BoxGeometry(0.04, 0.3, 0.04),
        deerLeg: new THREE.BoxGeometry(0.15, 0.8, 0.15),
        deerTail: new THREE.BoxGeometry(0.15, 0.25, 0.15),
        birdBody: new THREE.ConeGeometry(0.1, 0.4, 4),
        birdWing: new THREE.BoxGeometry(0.5, 0.02, 0.15),
        butterflyWing: new THREE.PlaneGeometry(0.22, 0.22),
        unitBox: new THREE.BoxGeometry(1, 1, 1),
        orb: new THREE.OctahedronGeometry(0.52, 0),
        orbRing: new THREE.TorusGeometry(0.75, 0.06, 6, 16),
        boostPlate: new THREE.BoxGeometry(2.6, 0.04, 3.6),
        boostArrow: new THREE.BoxGeometry(1.6, 0.05, 0.9),
        gatePillar: new THREE.BoxGeometry(0.45, 5.2, 0.45),
        gateBar: new THREE.BoxGeometry(9.6, 0.55, 0.45),
        gateStrip: new THREE.BoxGeometry(9.0, 0.22, 0.52),
        cactusArm: new THREE.CylinderGeometry(0.16, 0.18, 1.0, 6),
    };
    _geo.lampPool.rotateX(-Math.PI / 2);
    _geo.birdBody.rotateX(Math.PI / 2);
    _geo.butterflyWing.rotateX(Math.PI / 2);
    _geo.orbRing.rotateX(Math.PI / 2);

    // ─── LEAF POOL ────────────────────────────────────────────────────────────
    let leafPool;
    function initLeafPool() {
        const leafGeo = new THREE.PlaneGeometry(0.16, 0.16);
        const leafMat = new THREE.MeshPhongMaterial({ color: 0x2E7D32, side: THREE.DoubleSide });
        const count = CFG.LEAF_COUNT;
        leafPool = {
            count,
            mesh: new THREE.InstancedMesh(leafGeo, leafMat, count),
            active: new Uint8Array(count),
            life: new Float32Array(count),
            px: new Float32Array(count),
            py: new Float32Array(count),
            pz: new Float32Array(count),
            vx: new Float32Array(count),
            vy: new Float32Array(count),
            vz: new Float32Array(count),
            rx: new Float32Array(count),
            ry: new Float32Array(count),
            rz: new Float32Array(count),
            nextIndex: 0,
        };
        _m4.makeScale(0, 0, 0);
        for (let i = 0; i < count; i++) {
            leafPool.mesh.setMatrixAt(i, _m4);
        }
        leafPool.mesh.instanceMatrix.needsUpdate = true;
        leafPool.mesh.castShadow = false;
        leafPool.mesh.frustumCulled = false;
        scene.add(leafPool.mesh);
    }

    function spawnLeaf(x, y, z) {
        const pool = leafPool;
        const idx = pool.nextIndex;
        pool.nextIndex = (pool.nextIndex + 1) % pool.count;
        pool.active[idx] = 1;
        pool.life[idx] = 1.0;
        pool.px[idx] = x;
        pool.py[idx] = y;
        pool.pz[idx] = z;
        pool.vx[idx] = (Math.random() - 0.5) * 1.4;
        pool.vy[idx] = -0.6 - Math.random() * 0.9;
        pool.vz[idx] = (Math.random() - 0.5) * 1.4;
        pool.rx[idx] = Math.random() * 6;
        pool.ry[idx] = Math.random() * 6;
        pool.rz[idx] = Math.random() * 6;
    }

    function updateLeaves(dt, time) {
        const pool = leafPool;
        let anyUpdate = false;
        for (let i = 0; i < pool.count; i++) {
            if (!pool.active[i]) continue;
            anyUpdate = true;
            pool.life[i] -= dt * 0.35;
            if (pool.life[i] <= 0 || pool.py[i] < 0.05) {
                pool.active[i] = 0;
                _m4.makeScale(0, 0, 0);
                pool.mesh.setMatrixAt(i, _m4);
                continue;
            }
            pool.px[i] += Math.sin(time * 3 + i) * dt * 0.9 + pool.vx[i] * dt;
            pool.py[i] += pool.vy[i] * dt;
            pool.pz[i] += Math.cos(time * 2 + i) * dt * 0.9 + pool.vz[i] * dt;
            pool.rx[i] += dt * 4.5;
            pool.rz[i] += dt * 2.8;

            _euler.set(pool.rx[i], pool.ry[i], pool.rz[i]);
            _quat.setFromEuler(_euler);
            _v3A.set(pool.px[i], pool.py[i], pool.pz[i]);
            _scaleV.set(1, 1, 1);
            _m4.compose(_v3A, _quat, _scaleV);
            pool.mesh.setMatrixAt(i, _m4);
        }
        if (anyUpdate) pool.mesh.instanceMatrix.needsUpdate = true;
    }

    let accumulator = 0;
    let gameStarted = false;
    let gameLoopStarted = false;

    function isEmbeddedInFlutter() {
        return Boolean(window.flutter_inappwebview || (window.parent && window.parent !== window));
    }

    window.start3DGame = function () {
        if (gameLoopStarted) return;
        gameLoopStarted = true;
        gameStarted = true;
        initAudio();
        const bar = document.getElementById('loading-progress');
        if (bar) bar.style.width = '100%';
        if (!isEmbeddedInFlutter()) {
            const hud = document.getElementById('game-hud-telemetry');
            const hint = document.getElementById('hud-controls-hint');
            if (hud) hud.style.display = 'flex';
            if (hint) hint.style.display = 'block';
        }
        sendMessageToFlutter({ type: 'gameStarted' });
        syncScoreToDB(true);
    };

    const worldObjects = new Map();
    const roadPoints = [];
    const roadMeshes = new Map();
    let roadAngle = 0;
    let lastClosestRoadIdx = 0;

    function mulberry32(a) {
        return function () {
            a |= 0;
            a = (a + 0x6D2B79F5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    function cellRng(cx, cz) {
        const seed = (cx * 73856093) ^ (cz * 19349663);
        return mulberry32(seed);
    }

    // ─── INIT ──────────────────────────────────────────────────────────────────
    function init() {
        const canvas = document.getElementById('game-canvas');
        renderer = new THREE.WebGLRenderer({
            canvas,
            antialias: true,
            alpha: false,
            powerPreference: 'high-performance',
        });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
        renderer.setSize(window.innerWidth, window.innerHeight);
        renderer.setClearColor(CFG.BG_COLOR);
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;

        scene = new THREE.Scene();
        scene.fog = new THREE.FogExp2(CFG.BG_COLOR, 0.011);

        clock = new THREE.Clock();

        const aspect = window.innerWidth / window.innerHeight;
        const frustum = 15.5;
        camera = new THREE.OrthographicCamera(
            -frustum * aspect,
            frustum * aspect,
            frustum,
            -frustum,
            0.1,
            260
        );
        camera.position.copy(CFG.CAM_OFFSET);
        camera.lookAt(0, 0, 0);

        ambientLight = new THREE.AmbientLight(0xffffff, 0.75);
        scene.add(ambientLight);

        // Tight 1024x1024 texel-snapped directional shadow map (crisp + 4x faster GPU pass)
        dirLight = new THREE.DirectionalLight(0xffffff, 0.85);
        dirLight.position.set(20, 40, 20);
        dirLight.castShadow = true;
        dirLight.shadow.mapSize.set(1024, 1024);
        dirLight.shadow.camera.left = -34;
        dirLight.shadow.camera.right = 34;
        dirLight.shadow.camera.top = 34;
        dirLight.shadow.camera.bottom = -34;
        dirLight.shadow.camera.near = 1;
        dirLight.shadow.camera.far = 130;
        dirLight.shadow.bias = -0.0005;
        dirLight.shadow.radius = 2.0;
        scene.add(dirLight);
        scene.add(dirLight.target);

        hemiLight = new THREE.HemisphereLight(0x88bbff, 0x3366cc, 0.35);
        scene.add(hemiLight);

        createGround();
        createTeslaModelY();
        createAtmosphere();
        initRoad();
        initParticlePool();
        initFoliageInstancing();
        initLeafPool();
        setupInput();
        initHandTracking();
        initMobileControl();

        // Set mobile UI tab active WITHOUT prematurely starting gameplay before Sign In
        setControlMode('mobile', true);

        // Load initial live leaderboard & active count immediately
        if (window.refreshLeaderboard) window.refreshLeaderboard();

        window.addEventListener('resize', onResize);
        animate();

        requestAnimationFrame(() => {
            const bar = document.getElementById('loading-progress');
            if (bar) bar.style.width = '100%';
            const ui = document.getElementById('onboarding-ui');
            const alreadyDismissed = ui && ui.dataset.started === '1';
            if (alreadyDismissed && !gameLoopStarted) {
                window.start3DGame();
            } else if (!alreadyDismissed && !gameLoopStarted && typeof switchScreen === 'function') {
                setTimeout(() => {
                    if (!gameLoopStarted && (!ui || ui.dataset.started !== '1')) {
                        switchScreen('screen-signin');
                    }
                }, 180);
            }
        });
    }

    // ─── GROUND ────────────────────────────────────────────────────────────────
    function createGround() {
        const themeCfg = THEMES[currentEffectiveTheme] || THEMES.neon;
        const geo = new THREE.PlaneGeometry(500, 500);
        const mat = new THREE.MeshPhongMaterial({ color: themeCfg.ground, flatShading: true });
        groundMesh = new THREE.Mesh(geo, mat);
        groundMesh.rotation.x = -Math.PI / 2;
        groundMesh.position.y = -0.02;
        groundMesh.receiveShadow = true;
        scene.add(groundMesh);

        const gridGeo = new THREE.PlaneGeometry(500, 500, 42, 42);
        const gridMat = new THREE.MeshBasicMaterial({
            color: themeCfg.grid,
            wireframe: true,
            transparent: true,
            opacity: themeCfg.gridOpacity,
        });
        gridMesh = new THREE.Mesh(gridGeo, gridMat);
        gridMesh.rotation.x = -Math.PI / 2;
        gridMesh.position.y = -0.005;
        gridMesh.visible = themeCfg.gridOpacity > 0;
        scene.add(gridMesh);
    }

    // ─── SCULPTED CAR BUILDER (GT SUPERCAR / CYBER WEDGE / DRIFT RALLY) ───────
    let activeCarStyle = localStorage.getItem('vistara_car_style') || 'supercar';
    let activeCarColor = localStorage.getItem('vistara_car_color') || '#E11D48';

    function extrudeSideProfile(points, width, bevel = true) {
        const shape = new THREE.Shape();
        shape.moveTo(points[0][0], points[0][1]);
        for (let i = 1; i < points.length; i++) {
            shape.lineTo(points[i][0], points[i][1]);
        }
        shape.closePath();
        const geo = new THREE.ExtrudeGeometry(shape, {
            depth: width,
            bevelEnabled: bevel,
            bevelThickness: bevel ? 0.06 : 0,
            bevelSize: bevel ? 0.05 : 0,
            bevelSegments: bevel ? 2 : 1,
        });
        geo.translate(0, 0, -width / 2);
        geo.rotateY(-Math.PI / 2);
        return geo;
    }

    function createSpokedWheel(radius, width, rimHex, caliperHex, isOffroad) {
        const spinGroup = new THREE.Group();
        const tireMat = new THREE.MeshPhongMaterial({ color: CFG.TIRE_COLOR, flatShading: true });
        const rimMat = new THREE.MeshPhongMaterial({ color: rimHex, flatShading: true, shininess: 80 });
        const spokeMat = new THREE.MeshPhongMaterial({ color: 0xD4D4D8, flatShading: true });

        const tireGeo = new THREE.CylinderGeometry(radius, radius, width, isOffroad ? 12 : 16);
        const tire = new THREE.Mesh(tireGeo, tireMat);
        tire.rotation.z = Math.PI / 2;
        spinGroup.add(tire);

        const rimGeo = new THREE.CylinderGeometry(radius * 0.68, radius * 0.68, width + 0.02, 10);
        const rim = new THREE.Mesh(rimGeo, rimMat);
        rim.rotation.z = Math.PI / 2;
        spinGroup.add(rim);

        // 5-spoke star geometry so wheel spinning is clearly visible!
        const spokeGeo = new THREE.BoxGeometry(width + 0.04, radius * 1.25, 0.055);
        for (let i = 0; i < 3; i++) {
            const spoke = new THREE.Mesh(spokeGeo, spokeMat);
            spoke.rotation.x = (i * Math.PI) / 3;
            spinGroup.add(spoke);
        }

        // Hub cap
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, width + 0.05, 8), new THREE.MeshBasicMaterial({ color: caliperHex }));
        hub.rotation.z = Math.PI / 2;
        spinGroup.add(hub);

        return spinGroup;
    }

    function buildVehicle(style, colorHex) {
        if (carGroup) {
            scene.remove(carGroup);
            carGroup.traverse((c) => {
                if (c.geometry) c.geometry.dispose();
                if (c.material) {
                    if (Array.isArray(c.material)) c.material.forEach((m) => m.dispose());
                    else c.material.dispose();
                }
            });
        }

        wheels = [];
        frontWheelPivots = [];
        tailLightMats = [];

        carGroup = new THREE.Group();
        carBodyGroup = new THREE.Group();
        carGroup.add(carBodyGroup);

        const paintColor = new THREE.Color(colorHex || '#E11D48');
        const bodyMat = new THREE.MeshPhongMaterial({ color: paintColor, flatShading: true, shininess: 90, specular: 0x444444 });
        const glassMat = new THREE.MeshPhongMaterial({ color: 0x0F172A, flatShading: true, transparent: true, opacity: 0.88, shininess: 100 });
        const carbonMat = new THREE.MeshPhongMaterial({ color: 0x18181B, flatShading: true });
        const chromeMat = new THREE.MeshPhongMaterial({ color: 0xCBD5E1, flatShading: true, shininess: 100 });
        const hlMat = new THREE.MeshBasicMaterial({ color: 0xF8FAFC });

        let wheelRadius = 0.36;
        let wheelWidth = 0.28;
        let wheelZFront = 1.45;
        let wheelZRear = -1.42;
        let wheelX = 1.02;
        let rimColor = 0x27272A;
        let accentColor = paintColor.getHex();
        let isOffroad = false;

        if (style === 'cyber') {
            // ─── CYBER WEDGE RACER ───────────────────────────────────────────
            const cyanMat = new THREE.MeshBasicMaterial({ color: 0x22D3EE });
            accentColor = 0x22D3EE;
            wheelRadius = 0.42;
            wheelWidth = 0.34;
            isOffroad = true;

            const cyberBodyGeo = extrudeSideProfile([
                [-2.25, 0.32],
                [-2.25, 0.92],
                [-1.45, 0.96],
                [0.05, 1.46],
                [2.25, 0.68],
                [2.32, 0.34],
                [1.85, 0.26],
                [-1.95, 0.26],
            ], 1.88, true);
            carBodyGroup.add(new THREE.Mesh(cyberBodyGeo, bodyMat));

            // Armored angular glass canopy
            const cyberCanopyGeo = extrudeSideProfile([
                [-0.95, 0.98],
                [0.05, 1.42],
                [1.15, 0.98],
                [-0.95, 0.98],
            ], 1.56, false);
            const canopy = new THREE.Mesh(cyberCanopyGeo, glassMat);
            canopy.position.y = 0.02;
            carBodyGroup.add(canopy);

            // Rocker armor skirts + wheel arch flares
            const skirt = new THREE.Mesh(new THREE.BoxGeometry(2.04, 0.14, 4.45), carbonMat);
            skirt.position.set(0, 0.28, 0.02);
            carBodyGroup.add(skirt);

            // Neon cyan side accents
            for (let s = -1; s <= 1; s += 2) {
                const strip = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.05, 2.2), cyanMat);
                strip.position.set(s * 1.03, 0.29, 0.0);
                carBodyGroup.add(strip);
            }

            // Full-width Front Cyber LED Lightbar
            const frontBar = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.08, 0.08), hlMat);
            frontBar.position.set(0, 0.68, 2.30);
            carBodyGroup.add(frontBar);

            // Full-width Rear Crimson LED Lightbar
            const tlMat = new THREE.MeshBasicMaterial({ color: 0xEF4444 });
            tailLightMats.push(tlMat);
            const rearBar = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.09, 0.08), tlMat);
            rearBar.position.set(0, 0.88, -2.28);
            carBodyGroup.add(rearBar);

        } else if (style === 'rally') {
            // ─── WIDEBODY DRIFT RALLY ────────────────────────────────────────
            rimColor = 0xD97706; // Bronze/Gold rally rims
            wheelRadius = 0.40;
            wheelWidth = 0.32;
            isOffroad = true;

            const rallyBodyGeo = extrudeSideProfile([
                [-2.15, 0.30],
                [-2.18, 0.82],
                [-1.35, 0.86],
                [-0.90, 1.32],
                [0.45, 1.32],
                [1.05, 0.86],
                [2.12, 0.64],
                [2.18, 0.32],
            ], 1.82, true);
            carBodyGroup.add(new THREE.Mesh(rallyBodyGeo, bodyMat));

            // Greenhouse cabin glass
            const rallyGlassGeo = extrudeSideProfile([
                [-1.18, 0.86],
                [-0.86, 1.28],
                [0.42, 1.28],
                [0.98, 0.86],
            ], 1.54, false);
            carBodyGroup.add(new THREE.Mesh(rallyGlassGeo, glassMat));

            // Hood scoop & bash bar
            const scoop = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.12, 0.55), carbonMat);
            scoop.position.set(0, 0.80, 1.42);
            scoop.rotation.x = 0.14;
            carBodyGroup.add(scoop);

            const bashBar = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.14, 0.18), carbonMat);
            bashBar.position.set(0, 0.34, 2.22);
            carBodyGroup.add(bashBar);

            // Widebody fender flares
            const flareGeo = new THREE.BoxGeometry(0.18, 0.36, 0.95);
            for (let s = -1; s <= 1; s += 2) {
                const ff = new THREE.Mesh(flareGeo, carbonMat);
                ff.position.set(s * 0.96, 0.48, 1.42);
                carBodyGroup.add(ff);
                const rf = new THREE.Mesh(flareGeo, carbonMat);
                rf.position.set(s * 0.96, 0.48, -1.40);
                carBodyGroup.add(rf);
            }

            // Roof rally LED pod bar
            const podBar = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.12, 0.22), carbonMat);
            podBar.position.set(0, 1.40, 0.25);
            carBodyGroup.add(podBar);
            const podLed = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.07, 0.05), hlMat);
            podLed.position.set(0, 1.40, 0.37);
            carBodyGroup.add(podLed);

            // Rally Dual-Tier Rear Wing
            const wingDeck = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.08, 0.38), carbonMat);
            wingDeck.position.set(0, 1.24, -1.96);
            wingDeck.rotation.x = -0.14;
            carBodyGroup.add(wingDeck);
            for (let s = -1; s <= 1; s += 2) {
                const strut = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.40, 0.22), carbonMat);
                strut.position.set(s * 0.56, 1.02, -1.94);
                carBodyGroup.add(strut);
            }

            // Headlights & Taillights
            for (let s = -1; s <= 1; s += 2) {
                const hl = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.13, 0.12), hlMat);
                hl.position.set(s * 0.65, 0.58, 2.16);
                carBodyGroup.add(hl);

                const tlMat = new THREE.MeshBasicMaterial({ color: 0xCC1111 });
                tailLightMats.push(tlMat);
                const tl = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.14, 0.10), tlMat);
                tl.position.set(s * 0.64, 0.72, -2.18);
                carBodyGroup.add(tl);
            }
        } else {
            // ─── GT SUPERCAR (DEFAULT SLEEK HYPERCAR) ────────────────────────
            const gtBodyGeo = extrudeSideProfile([
                [-2.25, 0.22],
                [-2.30, 0.68],
                [-1.75, 0.84],
                [-1.15, 0.86],
                [-0.55, 1.18],
                [0.35, 1.18],
                [1.05, 0.74],
                [2.18, 0.48],
                [2.32, 0.24],
                [1.80, 0.18],
                [-1.90, 0.18],
            ], 1.92, true);
            carBodyGroup.add(new THREE.Mesh(gtBodyGeo, bodyMat));

            // Sleek wrap-around glass canopy
            const gtGlassGeo = extrudeSideProfile([
                [-1.10, 0.84],
                [-0.52, 1.16],
                [0.34, 1.16],
                [1.00, 0.76],
            ], 1.50, false);
            carBodyGroup.add(new THREE.Mesh(gtGlassGeo, glassMat));

            // Carbon front splitter, side aero skirts & rear diffuser
            const splitter = new THREE.Mesh(new THREE.BoxGeometry(2.04, 0.06, 0.65), carbonMat);
            splitter.position.set(0, 0.18, 2.08);
            carBodyGroup.add(splitter);

            const diffuser = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.18, 0.35), carbonMat);
            diffuser.position.set(0, 0.24, -2.20);
            carBodyGroup.add(diffuser);

            for (let s = -1; s <= 1; s += 2) {
                const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.07, 2.45), carbonMat);
                skirt.position.set(s * 0.98, 0.20, 0.0);
                carBodyGroup.add(skirt);

                // Side air intake blades
                const blade = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.30, 0.65), carbonMat);
                blade.position.set(s * 0.99, 0.56, -0.58);
                blade.rotation.x = -0.15;
                carBodyGroup.add(blade);

                // Twin chrome exhaust tips
                const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.22, 8), chromeMat);
                pipe.rotation.x = Math.PI / 2;
                pipe.position.set(s * 0.42, 0.26, -2.34);
                carBodyGroup.add(pipe);

                // Aero mirrors
                const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.08, 0.14), carbonMat);
                mirror.position.set(s * 0.92, 0.84, 0.55);
                carBodyGroup.add(mirror);
            }

            // Racing twin-stripe accent along hood & roof
            const stripeGeo = new THREE.BoxGeometry(0.14, 0.02, 1.35);
            for (let s = -1; s <= 1; s += 2) {
                const hoodStripe = new THREE.Mesh(stripeGeo, carbonMat);
                hoodStripe.position.set(s * 0.16, 0.63, 1.56);
                hoodStripe.rotation.x = 0.23;
                carBodyGroup.add(hoodStripe);
            }

            // Raised Carbon GT Rear Wing + Endplates
            const wing = new THREE.Mesh(new THREE.BoxGeometry(2.04, 0.06, 0.36), carbonMat);
            wing.position.set(0, 1.15, -2.02);
            wing.rotation.x = -0.12;
            carBodyGroup.add(wing);

            for (let s = -1; s <= 1; s += 2) {
                const strut = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.34, 0.18), carbonMat);
                strut.position.set(s * 0.52, 0.96, -1.96);
                carBodyGroup.add(strut);

                const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.20, 0.42), bodyMat);
                endplate.position.set(s * 1.03, 1.14, -2.02);
                carBodyGroup.add(endplate);
            }

            // Sharp swept LED Headlights
            for (let s = -1; s <= 1; s += 2) {
                const hl = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.07, 0.28), hlMat);
                hl.position.set(s * 0.68, 0.48, 2.12);
                hl.rotation.y = s * 0.24;
                hl.rotation.x = 0.22;
                carBodyGroup.add(hl);
            }

            // Full-width GT Rear LED Lightbar
            const tlMat = new THREE.MeshBasicMaterial({ color: 0xCC1111 });
            tailLightMats.push(tlMat);
            const lightBar = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.075, 0.08), tlMat);
            lightBar.position.set(0, 0.68, -2.30);
            carBodyGroup.add(lightBar);
        }

        // Wheels stay grounded inside carGroup while front wheels steer on pivots
        const wheelPositions = [
            { x: -wheelX, y: wheelRadius, z: wheelZFront, front: true },
            { x: wheelX, y: wheelRadius, z: wheelZFront, front: true },
            { x: -wheelX, y: wheelRadius, z: wheelZRear, front: false },
            { x: wheelX, y: wheelRadius, z: wheelZRear, front: false },
        ];
        wheelPositions.forEach((pos) => {
            const pivot = new THREE.Group();
            pivot.position.set(pos.x, pos.y, pos.z);

            const spinGroup = createSpokedWheel(wheelRadius, wheelWidth, rimColor, accentColor, isOffroad);
            pivot.add(spinGroup);
            carGroup.add(pivot);
            wheels.push(spinGroup);
            if (pos.front) frontWheelPivots.push(pivot);
        });

        headlightL = new THREE.PointLight(0xFFFFFF, 0, 35, 2);
        headlightL.position.set(-0.75, 0.65, 2.8);
        carBodyGroup.add(headlightL);

        headlightR = new THREE.PointLight(0xFFFFFF, 0, 35, 2);
        headlightR.position.set(0.75, 0.65, 2.8);
        carBodyGroup.add(headlightR);

        const glowTexture = createGlowTexture();
        headlightGlowL = new THREE.Sprite(
            new THREE.SpriteMaterial({ map: glowTexture, color: 0xFFFFFF, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending })
        );
        headlightGlowL.scale.set(0.001, 0.001, 1);
        headlightGlowL.position.set(-0.75, 0.60, 2.45);
        carBodyGroup.add(headlightGlowL);

        headlightGlowR = new THREE.Sprite(
            new THREE.SpriteMaterial({ map: glowTexture, color: 0xFFFFFF, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending })
        );
        headlightGlowR.scale.set(0.001, 0.001, 1);
        headlightGlowR.position.set(0.75, 0.60, 2.45);
        carBodyGroup.add(headlightGlowR);

        carGroup.traverse((c) => {
            if (c.isMesh) {
                c.castShadow = true;
                c.receiveShadow = true;
            }
        });

        scene.add(carGroup);
    }

    function createTeslaModelY() {
        buildVehicle(activeCarStyle, activeCarColor);
    }

    window.setCarStyle = function (style) {
        activeCarStyle = style || 'supercar';
        localStorage.setItem('vistara_car_style', activeCarStyle);
        if (scene) buildVehicle(activeCarStyle, activeCarColor);
    };

    window.setCarColor = function (hex) {
        activeCarColor = hex || '#E11D48';
        localStorage.setItem('vistara_car_color', activeCarColor);
        if (scene) buildVehicle(activeCarStyle, activeCarColor);
    };

    function createGlowTexture() {
        const size = 64;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
        gradient.addColorStop(0, 'rgba(255, 245, 208, 1.0)');
        gradient.addColorStop(0.3, 'rgba(255, 245, 208, 0.5)');
        gradient.addColorStop(1, 'rgba(255, 245, 208, 0.0)');
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, size, size);
        return new THREE.CanvasTexture(canvas);
    }

    // ─── ATMOSPHERE ──────────────────────────────────────────────────────────
    let sunCoreMesh = null;
    function createAtmosphere() {
        const sunGlowTex = createGlowTexture();
        const sunMat = new THREE.SpriteMaterial({
            map: sunGlowTex,
            color: 0xFFFF88,
            transparent: true,
            opacity: 0.9,
            blending: THREE.AdditiveBlending,
        });
        sunMesh = new THREE.Sprite(sunMat);
        sunMesh.scale.set(16, 16, 1);
        sunMesh.position.set(60, 55, -40);
        scene.add(sunMesh);

        sunCoreMesh = new THREE.Sprite(
            new THREE.SpriteMaterial({ map: sunGlowTex, color: 0xFFF9D0, transparent: true, opacity: 0.95 })
        );
        sunCoreMesh.scale.set(7, 7, 1);
        sunCoreMesh.position.copy(sunMesh.position);
        scene.add(sunCoreMesh);

        const starGeo = new THREE.BufferGeometry();
        const starPositions = [];
        for (let i = 0; i < 80; i++) {
            starPositions.push((Math.random() - 0.5) * 200, 35 + Math.random() * 30, (Math.random() - 0.5) * 200);
        }
        starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPositions, 3));
        starField = new THREE.Points(
            starGeo,
            new THREE.PointsMaterial({ color: 0xFFFFFF, size: 0.3, transparent: true, opacity: 0.0 })
        );
        scene.add(starField);
    }

    function applyThemeColorsToGroundAndRoad() {
        const cfg = THEMES[currentEffectiveTheme] || THEMES.neon;
        if (groundMesh) groundMesh.material.color.setHex(cfg.ground);
        if (gridMesh) {
            gridMesh.material.color.setHex(cfg.grid);
            gridMesh.material.opacity = cfg.gridOpacity;
            gridMesh.visible = cfg.gridOpacity > 0;
        }
        if (rebuildRoadMeshes._roadMat) {
            rebuildRoadMeshes._roadMat.color.setHex(cfg.road);
            rebuildRoadMeshes._lineMat.color.setHex(cfg.line);
            rebuildRoadMeshes._rumbleRedMat.color.setHex(cfg.rumbleA);
            rebuildRoadMeshes._rumbleBMat.color.setHex(cfg.rumbleB);
        }
    }

    function clearWorldForTheme() {
        for (const mesh of roadMeshes.values()) {
            scene.remove(mesh);
            mesh.traverse((c) => {
                if (c.geometry && !c.userData.sharedGeo) c.geometry.dispose();
            });
        }
        roadMeshes.clear();
        roadInteractives.length = 0;

        for (const cellData of worldObjects.values()) {
            const meshes = cellData.meshes || [];
            for (let i = 0; i < meshes.length; i++) {
                const m = meshes[i];
                scene.remove(m);
                if (m.userData.type && objPools[m.userData.type]) {
                    objPools[m.userData.type].push(m);
                }
            }
        }
        worldObjects.clear();
        if (grassInstances) {
            grassInstances.count = 0;
            grassInstances.instanceMatrix.needsUpdate = true;
        }
        if (flowerStemInstances) {
            flowerStemInstances.count = 0;
            flowerStemInstances.instanceMatrix.needsUpdate = true;
        }
        for (let i = 0; i < flowerHeadInstances.length; i++) {
            flowerHeadInstances[i].count = 0;
            flowerHeadInstances[i].instanceMatrix.needsUpdate = true;
        }
    }

    window.setWorldTheme = function (mode) {
        activeWorldMode = mode || 'neon';
        localStorage.setItem('vistara_world_theme', activeWorldMode);
        currentEffectiveTheme = getEffectiveTheme();
        if (scene) {
            clearWorldForTheme();
            applyThemeColorsToGroundAndRoad();
            updateRoad();
            updateWorldObjects();
            showBonusToast(`ZONE: ${THEMES[currentEffectiveTheme].label.toUpperCase()}`);
        }
    };

    function updateAtmosphere(time) {
        const nextTheme = getEffectiveTheme();
        if (nextTheme !== currentEffectiveTheme) {
            currentEffectiveTheme = nextTheme;
            clearWorldForTheme();
            applyThemeColorsToGroundAndRoad();
            updateRoad();
            updateWorldObjects();
            showBonusToast(`ENTERING ${THEMES[currentEffectiveTheme].label.toUpperCase()}`);
        }

        const sunX = vehicle.renderPos.x + 60;
        const sunZ = vehicle.renderPos.z - 40;

        if (currentEffectiveTheme === 'neon') {
            dayNightRatio = 0.85; // Cyber midnight ambience so neon trims & headlights glow!
            const cfg = THEMES.neon;
            if (sunMesh) sunMesh.material.opacity = 0;
            if (sunCoreMesh) sunCoreMesh.material.opacity = 0;
            if (starField) {
                starField.position.set(vehicle.renderPos.x, 0, vehicle.renderPos.z);
                starField.material.opacity = 0.55 + Math.sin(time * 0.6) * 0.15;
            }
            _skyCol.setHex(cfg.sky);
            _lightCol.setHex(cfg.dirLight);
            _hemiCol.setHex(cfg.hemi);
            dirLight.intensity = cfg.dirIntensity;
            ambientLight.intensity = cfg.ambientIntensity;
            scene.fog.density = cfg.fogDensity;
        } else if (currentEffectiveTheme === 'canyon') {
            dayNightRatio = 0.15;
            const cfg = THEMES.canyon;
            if (sunMesh) {
                sunMesh.position.set(sunX, 34, sunZ);
                sunMesh.material.opacity = 0.95;
            }
            if (sunCoreMesh) {
                sunCoreMesh.position.set(sunX, 34, sunZ);
                sunCoreMesh.material.opacity = 0.95;
            }
            if (starField) starField.material.opacity = 0;
            _skyCol.setHex(cfg.sky);
            _lightCol.setHex(cfg.dirLight);
            _hemiCol.setHex(cfg.hemi);
            dirLight.intensity = cfg.dirIntensity;
            ambientLight.intensity = cfg.ambientIntensity;
            scene.fog.density = cfg.fogDensity;
        } else {
            // Forest Valley: full dynamic day/sunset/night/sunrise cycle
            const sunY = 55 - dayNightRatio * 80;
            sunMesh.position.set(sunX, sunY, sunZ);
            sunMesh.material.opacity = (1.0 - dayNightRatio) * 0.9;
            if (sunCoreMesh) {
                sunCoreMesh.position.set(sunX, sunY, sunZ);
                sunCoreMesh.material.opacity = (1.0 - dayNightRatio) * 0.95;
            }
            if (starField) {
                starField.position.set(vehicle.renderPos.x, 0, vehicle.renderPos.z);
                starField.material.opacity = dayNightRatio * (0.4 + Math.sin(time * 0.5) * 0.2);
            }

            if (cyclePhase < 0.4) {
                _skyCol.copy(DAY_SKY);
                _lightCol.copy(DAY_LIGHT);
                _hemiCol.copy(DAY_HEMI_SKY);
            } else if (cyclePhase < 0.45) {
                const t = (cyclePhase - 0.4) / 0.05;
                _skyCol.copy(DAY_SKY).lerp(SUNSET_SKY, t);
                _lightCol.copy(DAY_LIGHT).lerp(SUNSET_LIGHT, t);
                _hemiCol.copy(DAY_HEMI_SKY).lerp(SUNSET_HEMI_SKY, t);
            } else if (cyclePhase < 0.5) {
                const t = (cyclePhase - 0.45) / 0.05;
                _skyCol.copy(SUNSET_SKY).lerp(NIGHT_SKY, t);
                _lightCol.copy(SUNSET_LIGHT).lerp(NIGHT_LIGHT, t);
                _hemiCol.copy(SUNSET_HEMI_SKY).lerp(NIGHT_HEMI_SKY, t);
            } else if (cyclePhase < 0.9) {
                _skyCol.copy(NIGHT_SKY);
                _lightCol.copy(NIGHT_LIGHT);
                _hemiCol.copy(NIGHT_HEMI_SKY);
            } else if (cyclePhase < 0.95) {
                const t = (cyclePhase - 0.9) / 0.05;
                _skyCol.copy(NIGHT_SKY).lerp(SUNRISE_SKY, t);
                _lightCol.copy(NIGHT_LIGHT).lerp(SUNRISE_LIGHT, t);
                _hemiCol.copy(NIGHT_HEMI_SKY).lerp(SUNRISE_HEMI_SKY, t);
            } else {
                const t = (cyclePhase - 0.95) / 0.05;
                _skyCol.copy(SUNRISE_SKY).lerp(DAY_SKY, t);
                _lightCol.copy(SUNRISE_LIGHT).lerp(DAY_LIGHT, t);
                _hemiCol.copy(SUNRISE_HEMI_SKY).lerp(DAY_HEMI_SKY, t);
            }
            scene.fog.density = 0.011 + dayNightRatio * 0.005;
            dirLight.intensity = 0.78 - dayNightRatio * 0.48;
            ambientLight.intensity = 0.65 - dayNightRatio * 0.35;
        }

        renderer.setClearColor(_skyCol);
        scene.fog.color.copy(_skyCol);
        dirLight.color.copy(_lightCol);

        const shadowSpan = 68;
        const texelSize = shadowSpan / 1024;
        const snapX = Math.round(vehicle.renderPos.x / texelSize) * texelSize;
        const snapZ = Math.round(vehicle.renderPos.z / texelSize) * texelSize;
        dirLight.position.set(snapX + 32, 42, snapZ - 24);
        dirLight.target.position.set(snapX, 0, snapZ);
        dirLight.target.updateMatrixWorld();

        _windUniforms.uTime.value = time;
        ambientLight.color.copy(_lightCol);
        hemiLight.color.copy(_hemiCol);
    }

    // ─── ROAD SYSTEM ──────────────────────────────────────────────────────────
    function initRoad() {
        roadPoints.push({ x: 0, z: -90 }, { x: 0, z: -60 }, { x: 0, z: -30 }, { x: 0, z: 0 });
        lastClosestRoadIdx = 3;
        for (let i = 0; i < CFG.ROAD_AHEAD + 4; i++) extendRoadPoint();
        rebuildRoadMeshes();
    }

    function extendRoadPoint() {
        const last = roadPoints[roadPoints.length - 1];
        roadAngle += (Math.random() - 0.5) * 0.8;
        roadPoints.push({
            x: last.x + Math.sin(roadAngle) * CFG.ROAD_SEG_LEN,
            z: last.z + Math.cos(roadAngle) * CFG.ROAD_SEG_LEN,
        });
    }

    function getDistanceToRoad(wx, wz) {
        let minD2 = Infinity;
        const startIdx = Math.max(0, lastClosestRoadIdx - 20);
        const endIdx = Math.min(roadPoints.length - 1, lastClosestRoadIdx + 80);
        for (let i = startIdx; i < endIdx; i++) {
            const a = roadPoints[i];
            const b = roadPoints[i + 1];
            if (!a || !b) continue;
            const abx = b.x - a.x;
            const abz = b.z - a.z;
            const len2 = abx * abx + abz * abz;
            if (len2 < 0.01) continue;
            let t = ((wx - a.x) * abx + (wz - a.z) * abz) / len2;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
            const dx = wx - (a.x + t * abx);
            const dz = wz - (a.z + t * abz);
            const d2 = dx * dx + dz * dz;
            if (d2 < minD2) minD2 = d2;
        }
        return Math.sqrt(minD2);
    }

    function rebuildRoadMeshes() {
        for (const [idx, mesh] of roadMeshes) {
            const pt = roadPoints[Math.min(idx + 1, roadPoints.length - 1)];
            if (!pt) continue;
            const dx = pt.x - vehicle.pos.x;
            const dz = pt.z - vehicle.pos.z;
            if (dx * dx + dz * dz > 110 * 110) {
                scene.remove(mesh);
                mesh.traverse((c) => {
                    if (c.geometry && !c.userData.sharedGeo) c.geometry.dispose();
                });
                roadMeshes.delete(idx);
            }
        }
        // Purge far interactive pickups/gates
        for (let k = roadInteractives.length - 1; k >= 0; k--) {
            const item = roadInteractives[k];
            const dx = item.x - vehicle.pos.x;
            const dz = item.z - vehicle.pos.z;
            if (dx * dx + dz * dz > 110 * 110) {
                roadInteractives.splice(k, 1);
            }
        }

        const themeCfg = THEMES[currentEffectiveTheme] || THEMES.neon;
        if (!rebuildRoadMeshes._roadMat) {
            rebuildRoadMeshes._roadMat = new THREE.MeshPhongMaterial({ color: themeCfg.road, flatShading: true });
            rebuildRoadMeshes._lineMat = new THREE.MeshBasicMaterial({ color: themeCfg.line });
            rebuildRoadMeshes._rumbleRedMat = new THREE.MeshBasicMaterial({ color: themeCfg.rumbleA });
            rebuildRoadMeshes._rumbleBMat = new THREE.MeshBasicMaterial({ color: themeCfg.rumbleB });
        }
        const roadMat = rebuildRoadMeshes._roadMat;
        const lineMat = rebuildRoadMeshes._lineMat;
        const rumbleRedMat = rebuildRoadMeshes._rumbleRedMat;
        const rumbleBMat = rebuildRoadMeshes._rumbleBMat;

        const startIdx = Math.max(0, lastClosestRoadIdx - 20);
        const hw = CFG.ROAD_WIDTH / 2;

        function getJointNormal(idx) {
            const pPrev = roadPoints[Math.max(0, idx - 1)];
            const pCurr = roadPoints[idx];
            const pNext = roadPoints[Math.min(roadPoints.length - 1, idx + 1)];
            const dx = pNext.x - pPrev.x;
            const dz = pNext.z - pPrev.z;
            const len = Math.hypot(dx, dz) || 1;
            const nx = -dz / len;
            const nz = dx / len;
            // Miter scale clamped safely so sharp bends stay uniform width
            const segA = roadPoints[Math.min(roadPoints.length - 1, idx + 1)];
            const sdx = (idx < roadPoints.length - 1 ? segA.x - pCurr.x : pCurr.x - pPrev.x);
            const sdz = (idx < roadPoints.length - 1 ? segA.z - pCurr.z : pCurr.z - pPrev.z);
            const slen = Math.hypot(sdx, sdz) || 1;
            const snx = -sdz / slen;
            const snz = sdx / slen;
            const dot = Math.max(0.65, nx * snx + nz * snz);
            return { nx: nx / dot, nz: nz / dot };
        }

        for (let i = startIdx; i < roadPoints.length - 1; i++) {
            if (roadMeshes.has(i)) continue;
            const a = roadPoints[i];
            const b = roadPoints[i + 1];
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const len = Math.sqrt(dx * dx + dz * dz);
            if (len < 0.1) continue;
            const nA = getJointNormal(i);
            const nB = getJointNormal(i + 1);
            const nxA = nA.nx, nzA = nA.nz;
            const nxB = nB.nx, nzB = nB.nz;
            const nx = -dz / len;
            const nz = dx / len;

            const g = new THREE.Group();

            const rGeo = new THREE.BufferGeometry();
            rGeo.setAttribute('position', new THREE.Float32BufferAttribute([
                a.x - nxA * hw, 0.005, a.z - nzA * hw,
                a.x + nxA * hw, 0.005, a.z + nzA * hw,
                b.x + nxB * hw, 0.005, b.z + nzB * hw,
                b.x - nxB * hw, 0.005, b.z - nzB * hw,
            ], 3));
            rGeo.setIndex([0, 1, 2, 0, 2, 3]);
            rGeo.computeVertexNormals();
            const roadMesh = new THREE.Mesh(rGeo, roadMat);
            roadMesh.receiveShadow = true;
            g.add(roadMesh);

            const lw = 0.11;
            if (i % 2 === 0) {
                const lGeo = new THREE.BufferGeometry();
                lGeo.setAttribute('position', new THREE.Float32BufferAttribute([
                    a.x - nxA * lw, 0.012, a.z - nzA * lw,
                    a.x + nxA * lw, 0.012, a.z + nzA * lw,
                    b.x + nxB * lw, 0.012, b.z + nzB * lw,
                    b.x - nxB * lw, 0.012, b.z - nzB * lw,
                ], 3));
                lGeo.setIndex([0, 1, 2, 0, 2, 3]);
                g.add(new THREE.Mesh(lGeo, lineMat));
            }

            const elw = 0.14;
            const edDist = hw - 0.42;
            const eGeo = new THREE.BufferGeometry();
            eGeo.setAttribute('position', new THREE.Float32BufferAttribute([
                a.x - nxA * (edDist + elw), 0.012, a.z - nzA * (edDist + elw),
                a.x - nxA * (edDist - elw), 0.012, a.z - nzA * (edDist - elw),
                b.x - nxB * (edDist - elw), 0.012, b.z - nzB * (edDist - elw),
                b.x - nxB * (edDist + elw), 0.012, b.z - nzB * (edDist + elw),
                a.x + nxA * (edDist - elw), 0.012, a.z + nzA * (edDist - elw),
                a.x + nxA * (edDist + elw), 0.012, a.z + nzA * (edDist + elw),
                b.x + nxB * (edDist + elw), 0.012, b.z + nzB * (edDist + elw),
                b.x + nxB * (edDist - elw), 0.012, b.z + nzB * (edDist - elw),
            ], 3));
            eGeo.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
            g.add(new THREE.Mesh(eGeo, lineMat));

            const rumbDist = hw - 0.14;
            const rumbW = 0.28;
            const rumbMat = i % 2 === 0 ? rumbleRedMat : rumbleBMat;
            const rumbGeo = new THREE.BufferGeometry();
            rumbGeo.setAttribute('position', new THREE.Float32BufferAttribute([
                a.x - nxA * (rumbDist + rumbW), 0.014, a.z - nzA * (rumbDist + rumbW),
                a.x - nxA * (rumbDist - rumbW), 0.014, a.z - nzA * (rumbDist - rumbW),
                b.x - nxB * (rumbDist - rumbW), 0.014, b.z - nzB * (rumbDist - rumbW),
                b.x - nxB * (rumbDist + rumbW), 0.014, b.z - nzB * (rumbDist + rumbW),
                a.x + nxA * (rumbDist - rumbW), 0.014, a.z + nzA * (rumbDist - rumbW),
                a.x + nxA * (rumbDist + rumbW), 0.014, a.z + nzA * (rumbDist + rumbW),
                b.x + nxB * (rumbDist + rumbW), 0.014, b.z + nzB * (rumbDist + rumbW),
                b.x + nxB * (rumbDist - rumbW), 0.014, b.z + nzB * (rumbDist - rumbW),
            ], 3));
            rumbGeo.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
            g.add(new THREE.Mesh(rumbGeo, rumbMat));

            if (i % 5 === 0) {
                const side = i % 10 === 0 ? -1 : 1;
                const lamp = createLampPost();
                lamp.position.set(a.x + nx * (hw + 1.2) * side, 0, a.z + nz * (hw + 1.2) * side);
                lamp.rotation.y = Math.atan2(nx, nz) + (side === 1 ? Math.PI : 0);
                g.add(lamp);
            }

            // Arcade Interactives along the road (after starting segment i >= 2)
            const segYaw = Math.atan2(dx, dz);
            const midX = (a.x + b.x) * 0.5;
            const midZ = (a.z + b.z) * 0.5;

            if (i >= 4 && i % 10 === 0) {
                const gate = createCheckpointGate();
                gate.position.set(midX, 0, midZ);
                gate.rotation.y = segYaw;
                g.add(gate);
                roadInteractives.push({
                    type: 'gate',
                    x: midX,
                    z: midZ,
                    mesh: gate,
                    strip: gate.userData.strip,
                    triggered: false,
                });
            } else if (i >= 4 && i % 6 === 0) {
                const laneOffset = ((i / 6) % 2 === 0 ? -1 : 1) * 1.4;
                const bx = midX + nx * laneOffset;
                const bz = midZ + nz * laneOffset;
                const pad = createBoostPad();
                pad.position.set(bx, 0.02, bz);
                pad.rotation.y = segYaw;
                g.add(pad);
                roadInteractives.push({
                    type: 'boost',
                    x: bx,
                    z: bz,
                    mesh: pad,
                    triggeredAt: 0,
                });
            } else if (i >= 4 && i % 3 === 0) {
                const laneOffset = ((i % 2 === 0) ? 1 : -1) * 1.7;
                const ox = midX + nx * laneOffset;
                const oz = midZ + nz * laneOffset;
                const orb = createArcadeOrb();
                orb.position.set(ox, 0.85, oz);
                g.add(orb);
                roadInteractives.push({
                    type: 'orb',
                    x: ox,
                    z: oz,
                    mesh: orb,
                    triggered: false,
                });
            }

            scene.add(g);
            roadMeshes.set(i, g);
        }
    }

    function updateRoad() {
        let minDist = Infinity;
        let closestIdx = lastClosestRoadIdx;
        const startIdx = Math.max(0, lastClosestRoadIdx - 5);
        for (let i = startIdx; i < roadPoints.length; i++) {
            const dx = roadPoints[i].x - vehicle.pos.x;
            const dz = roadPoints[i].z - vehicle.pos.z;
            const d = dx * dx + dz * dz;
            if (d < minDist) {
                minDist = d;
                closestIdx = i;
            }
        }
        lastClosestRoadIdx = closestIdx;
        while (roadPoints.length - closestIdx < CFG.ROAD_AHEAD) extendRoadPoint();
        rebuildRoadMeshes();
    }

    // ─── WORLD GENERATION (POOLED & SHARED GEOMETRIES) ───────────────────────
    const objPools = {
        tree: [],
        rock: [],
        bush: [],
        deer: [],
        bird: [],
        butterfly: [],
        cyberTower: [],
        cyberPylon: [],
        canyonMesa: [],
        cactus: [],
    };
    function getPooled(type, createFn, rng) {
        let obj;
        if (objPools[type] && objPools[type].length > 0) {
            obj = objPools[type].pop();
        } else {
            obj = createFn(rng);
            obj.userData.type = type;
        }
        scene.add(obj);
        return obj;
    }

    function updateWorldObjects() {
        const playerCellX = Math.floor(vehicle.pos.x / CFG.CELL_SIZE);
        const playerCellZ = Math.floor(vehicle.pos.z / CFG.CELL_SIZE);
        const cellRange = Math.ceil(CFG.SPAWN_RADIUS / CFG.CELL_SIZE);
        let foliageChanged = false;
        const theme = currentEffectiveTheme;

        for (let cx = playerCellX - cellRange; cx <= playerCellX + cellRange; cx++) {
            for (let cz = playerCellZ - cellRange; cz <= playerCellZ + cellRange; cz++) {
                const key = cx + ',' + cz;
                if (worldObjects.has(key)) continue;

                const cellWorldX = cx * CFG.CELL_SIZE + CFG.CELL_SIZE / 2;
                const cellWorldZ = cz * CFG.CELL_SIZE + CFG.CELL_SIZE / 2;
                const dist = Math.hypot(cellWorldX - vehicle.pos.x, cellWorldZ - vehicle.pos.z);
                if (dist > CFG.SPAWN_RADIUS) continue;

                const distToRoad = getDistanceToRoad(cellWorldX, cellWorldZ);
                if (distToRoad < CFG.ROAD_WIDTH * 0.85) {
                    worldObjects.set(key, { meshes: [] });
                    continue;
                }

                const rng = cellRng(cx, cz);
                const cellData = { meshes: [], foliage: { grass: [], flowerStems: [], flowerHeads: [[], [], []] } };
                const isRoadside = distToRoad > 9 && distToRoad < 24;
                const safeRoadMargin = CFG.ROAD_WIDTH * 0.65 + 2.6;

                if (theme === 'neon') {
                    const count = 3 + Math.floor(rng() * 3);
                    for (let o = 0; o < count; o++) {
                        const roll = rng();
                        const wx = cellWorldX + (rng() - 0.5) * CFG.CELL_SIZE * 0.85;
                        const wz = cellWorldZ + (rng() - 0.5) * CFG.CELL_SIZE * 0.85;
                        const objRoadDist = getDistanceToRoad(wx, wz);
                        if (objRoadDist < safeRoadMargin) continue;

                        if (objRoadDist > 19 && roll < 0.72) {
                            // Tall skyline towers stay cleanly outside the driving corridor so camera never clips
                            const tower = getPooled('cyberTower', createCyberTower, rng);
                            tower.position.set(wx, 0, wz);
                            cellData.meshes.push(tower);
                        } else {
                            // Low glowing cyber pylons line the roadside cleanly
                            const pylon = getPooled('cyberPylon', createCyberPylon, rng);
                            pylon.position.set(wx, 0, wz);
                            cellData.meshes.push(pylon);
                        }
                    }
                } else if (theme === 'canyon') {
                    const count = 4 + Math.floor(rng() * 5);
                    for (let o = 0; o < count; o++) {
                        const roll = rng();
                        const wx = cellWorldX + (rng() - 0.5) * CFG.CELL_SIZE * 0.88;
                        const wz = cellWorldZ + (rng() - 0.5) * CFG.CELL_SIZE * 0.88;
                        const objRoadDist = getDistanceToRoad(wx, wz);
                        if (objRoadDist < safeRoadMargin) continue;

                        if (objRoadDist > 13 && roll < 0.40) {
                            const mesa = getPooled('canyonMesa', createCanyonMesa, rng);
                            mesa.position.set(wx, 0, wz);
                            mesa.rotation.y = rng() * Math.PI * 2;
                            cellData.meshes.push(mesa);
                        } else if (roll < 0.76) {
                            const cactus = getPooled('cactus', createCactus, rng);
                            cactus.position.set(wx, 0, wz);
                            cactus.rotation.y = rng() * Math.PI * 2;
                            cellData.meshes.push(cactus);
                        } else {
                            const boulder = getPooled('rock', createRock, rng);
                            boulder.position.set(wx, 0, wz);
                            cellData.meshes.push(boulder);
                        }
                    }
                } else {
                    // Forest Valley (lush trees, grazing deer, birds, butterflies, campers, dense grass & flowers)
                    const objectCount = 10 + Math.floor(rng() * 8);
                    for (let o = 0; o < objectCount; o++) {
                        const roll = rng();
                        const wx = cellWorldX + (rng() - 0.5) * CFG.CELL_SIZE * 0.90;
                        const wz = cellWorldZ + (rng() - 0.5) * CFG.CELL_SIZE * 0.90;
                        const objRoadDist = getDistanceToRoad(wx, wz);
                        if (objRoadDist < safeRoadMargin) continue;

                        if (roll < 0.11) {
                            const tree = getPooled('tree', createTree, rng);
                            tree.position.set(wx, 0, wz);
                            cellData.meshes.push(tree);
                        } else if (roll < 0.19) {
                            const bush = getPooled('bush', createBush, rng);
                            bush.position.set(wx, 0, wz);
                            bush.rotation.y = rng() * Math.PI * 2;
                            cellData.meshes.push(bush);
                        } else if (roll < 0.205) {
                            const deer = getPooled('deer', createDeer, rng);
                            deer.position.set(wx, 0, wz);
                            deer.rotation.y = rng() * Math.PI * 2;
                            cellData.meshes.push(deer);
                        } else if (roll < 0.220) {
                            const bird = getPooled('bird', createBird, rng);
                            const by = 4.5 + rng() * 5.0;
                            bird.position.set(wx, by, wz);
                            bird.userData.baseX = wx;
                            bird.userData.baseY = by;
                            bird.userData.baseZ = wz;
                            cellData.meshes.push(bird);
                        } else if (roll < 0.240) {
                            const butterfly = getPooled('butterfly', createButterfly, rng);
                            const by = 0.6 + rng() * 1.4;
                            butterfly.position.set(wx, by, wz);
                            butterfly.userData.baseX = wx;
                            butterfly.userData.baseY = by;
                            butterfly.userData.baseZ = wz;
                            cellData.meshes.push(butterfly);
                        } else if (isRoadside) {
                            if (rng() < 0.008 && !window.hasSpawnedFamilyCamp && vehicle.distTravelled > 120) {
                                window.hasSpawnedFamilyCamp = true;
                                const camp = createFamilyCamp();
                                camp.position.set(wx, 0, wz);
                                camp.lookAt(cellWorldX, 0, cellWorldZ);
                                scene.add(camp);
                                cellData.meshes.push(camp);
                            } else if (rng() < 0.85) {
                                const count = 14 + Math.floor(rng() * 10);
                                for (let i = 0; i < count; i++) {
                                    const h = 0.45 + rng() * 0.75;
                                    const px = wx + (rng() - 0.5) * 1.1;
                                    const pz = wz + (rng() - 0.5) * 1.1;
                                    _m4.makeRotationY(rng() * Math.PI);
                                    _m4Scale.makeScale(1, h, 1);
                                    _m4.premultiply(_m4Scale);
                                    _m4.setPosition(px, 0, pz);
                                    cellData.foliage.grass.push(_m4.clone());
                                    foliageChanged = true;
                                }
                            } else {
                                const count = 6 + Math.floor(rng() * 6);
                                for (let i = 0; i < count; i++) {
                                    const h = 0.32 + rng() * 0.45;
                                    const px = wx + (rng() - 0.5) * 1.6;
                                    const pz = wz + (rng() - 0.5) * 1.6;
                                    _m4.makeScale(1, h, 1).setPosition(px, 0, pz);
                                    cellData.foliage.flowerStems.push(_m4.clone());
                                    const pIdx = Math.floor(rng() * 3);
                                    _m4.identity().setPosition(px, h + 0.04, pz);
                                    cellData.foliage.flowerHeads[pIdx].push(_m4.clone());
                                    foliageChanged = true;
                                }
                            }
                        }
                    }
                }
                worldObjects.set(key, cellData);
            }
        }

        for (const [key, cellData] of worldObjects) {
            const [cxStr, czStr] = key.split(',');
            const cx = parseInt(cxStr, 10);
            const cz = parseInt(czStr, 10);
            const cellWorldX = cx * CFG.CELL_SIZE + CFG.CELL_SIZE / 2;
            const cellWorldZ = cz * CFG.CELL_SIZE + CFG.CELL_SIZE / 2;
            const dist = Math.hypot(cellWorldX - vehicle.pos.x, cellWorldZ - vehicle.pos.z);

            if (dist > CFG.DESPAWN_RADIUS) {
                const meshes = cellData.meshes || [];
                for (let i = 0; i < meshes.length; i++) {
                    const m = meshes[i];
                    scene.remove(m);
                    if (m.userData.type && objPools[m.userData.type]) {
                        objPools[m.userData.type].push(m);
                    }
                }
                if (cellData.foliage && (cellData.foliage.grass.length > 0 || cellData.foliage.flowerStems.length > 0)) {
                    foliageChanged = true;
                }
                worldObjects.delete(key);
            }
        }

        if (foliageChanged) syncFoliageInstances();
    }

    function syncFoliageInstances() {
        if (!grassInstances) return;
        let gIdx = 0;
        let sIdx = 0;
        const hIndices = [0, 0, 0];
        const headCountPerPool = Math.floor(MAX_FLOWERS / 3);

        for (const cellData of worldObjects.values()) {
            if (!cellData.foliage) continue;
            const grass = cellData.foliage.grass;
            for (let i = 0; i < grass.length && gIdx < MAX_GRASS; i++) {
                grassInstances.setMatrixAt(gIdx++, grass[i]);
            }
            const stems = cellData.foliage.flowerStems;
            for (let i = 0; i < stems.length && sIdx < MAX_FLOWERS; i++) {
                flowerStemInstances.setMatrixAt(sIdx++, stems[i]);
            }
            for (let poolIdx = 0; poolIdx < 3; poolIdx++) {
                const heads = cellData.foliage.flowerHeads[poolIdx];
                for (let i = 0; i < heads.length && hIndices[poolIdx] < headCountPerPool; i++) {
                    flowerHeadInstances[poolIdx].setMatrixAt(hIndices[poolIdx]++, heads[i]);
                }
            }
        }
        grassInstances.count = gIdx;
        grassInstances.instanceMatrix.needsUpdate = true;
        flowerStemInstances.count = sIdx;
        flowerStemInstances.instanceMatrix.needsUpdate = true;
        for (let i = 0; i < flowerHeadInstances.length; i++) {
            flowerHeadInstances[i].count = hIndices[i];
            flowerHeadInstances[i].instanceMatrix.needsUpdate = true;
        }
    }

    function initFoliageInstancing() {
        const grassGeo = new THREE.ConeGeometry(0.1, 1.0, 4);
        grassGeo.translate(0, 0.5, 0);
        grassInstances = new THREE.InstancedMesh(grassGeo, _stemMat, MAX_GRASS);
        grassInstances.count = 0;
        grassInstances.frustumCulled = false;
        scene.add(grassInstances);

        const stemGeo = new THREE.CylinderGeometry(0.03, 0.03, 1.0, 3);
        stemGeo.translate(0, 0.5, 0);
        flowerStemInstances = new THREE.InstancedMesh(stemGeo, _stemMat, MAX_FLOWERS);
        flowerStemInstances.count = 0;
        flowerStemInstances.frustumCulled = false;
        scene.add(flowerStemInstances);

        const headColors = [0xFF5252, 0xFFEB3B, 0xE91E63];
        const headGeo = new THREE.SphereGeometry(0.1, 4, 3);
        flowerHeadInstances = headColors.map((color) => {
            const mesh = new THREE.InstancedMesh(
                headGeo,
                new THREE.MeshBasicMaterial({ color }),
                Math.floor(MAX_FLOWERS / 3)
            );
            mesh.count = 0;
            mesh.frustumCulled = false;
            scene.add(mesh);
            return mesh;
        });
    }

    // ─── SHARED-GEOMETRY OBJECT FACTORIES ──────────────────────────────────────
    function createTree(rng) {
        const group = new THREE.Group();
        const trunkH = 2.0 + rng() * 2.5;
        const trunk = new THREE.Mesh(_geo.trunk, _treeTrunkMat);
        trunk.scale.set(0.8 + rng() * 0.4, trunkH, 0.8 + rng() * 0.4);
        trunk.position.y = trunkH / 2;
        group.add(trunk);

        const layers = 3 + Math.floor(rng() * 3);
        const fMat = _treeFoliageMats[Math.floor(rng() * _treeFoliageMats.length)];
        const treeType = rng();

        if (treeType > 0.6) {
            for (let i = 0; i < layers; i++) {
                const h = 1.6 + rng() * 1.1;
                const w = (1.7 - i * 0.28) + rng() * 0.35;
                const f = new THREE.Mesh(_geo.pineCone, fMat);
                f.scale.set(w, h, w);
                f.position.y = trunkH * 0.65 + i * 0.85;
                group.add(f);
            }
        } else if (treeType > 0.3) {
            const clusterCount = layers + 2;
            for (let i = 0; i < clusterCount; i++) {
                const r = 1.0 + rng() * 0.9;
                const f = new THREE.Mesh(_geo.oakBlob, fMat);
                f.scale.set(r, r, r);
                f.position.set((rng() - 0.5) * 2.0, trunkH + (rng() - 0.15) * 2.4, (rng() - 0.5) * 2.0);
                f.rotation.set(rng() * Math.PI, rng() * Math.PI, 0);
                group.add(f);
            }
        } else {
            for (let i = 0; i < layers + 1; i++) {
                const r = 0.6 + rng() * 0.35;
                const f = new THREE.Mesh(_geo.poplarSeg, fMat);
                f.scale.set(r, 1.15, r);
                f.position.y = trunkH * 0.55 + i * 0.78;
                group.add(f);
            }
        }

        const scale = 0.75 + rng() * 1.0;
        group.scale.set(scale, scale, scale);
        group.rotation.y = rng() * Math.PI * 2;
        group.traverse((c) => {
            if (c.isMesh) {
                c.castShadow = true;
                c.receiveShadow = true;
            }
        });
        return group;
    }

    function createBush(rng) {
        const group = new THREE.Group();
        const mat = _bushMats[Math.floor(rng() * _bushMats.length)];
        const puffs = 2 + Math.floor(rng() * 2);
        for (let i = 0; i < puffs; i++) {
            const r = 0.4 + rng() * 0.45;
            const sphere = new THREE.Mesh(_geo.bush, mat);
            sphere.position.set((rng() - 0.5) * 0.9, r * 0.55, (rng() - 0.5) * 0.9);
            sphere.scale.set(r, r * (0.6 + rng() * 0.4), r);
            group.add(sphere);
        }
        return group;
    }

    function createFamilyCamp() {
        const group = new THREE.Group();
        group.userData.isCamp = true;

        const tentGeo = new THREE.ConeGeometry(1.8, 2.0, 4);
        tentGeo.rotateY(Math.PI / 4);
        const tent = new THREE.Mesh(tentGeo, new THREE.MeshPhongMaterial({ color: 0xE67E22, flatShading: true }));
        tent.position.set(-2, 1.0, -1);
        tent.castShadow = true;
        tent.receiveShadow = true;
        group.add(tent);

        const fireGroup = new THREE.Group();
        const rockMat = new THREE.MeshPhongMaterial({ color: 0x555555, flatShading: true });
        for (let i = 0; i < 8; i++) {
            const rock = new THREE.Mesh(_geo.rock, rockMat);
            const a = (i / 8) * Math.PI * 2;
            rock.scale.set(0.2, 0.2, 0.2);
            rock.position.set(Math.cos(a) * 0.5, 0.1, Math.sin(a) * 0.5);
            fireGroup.add(rock);
        }

        // Glow disc instead of expensive dynamic PointLight
        const firePool = new THREE.Mesh(
            _geo.lampPool,
            new THREE.MeshBasicMaterial({ color: 0xFF6600, transparent: true, opacity: 0.0, depthWrite: false })
        );
        firePool.position.y = 0.02;
        firePool.userData.sharedGeo = true;
        fireGroup.add(firePool);

        const fireMesh = new THREE.Mesh(
            new THREE.ConeGeometry(0.32, 0.7, 5),
            new THREE.MeshBasicMaterial({ color: 0xFFAA00 })
        );
        fireMesh.position.set(0, 0.35, 0);
        fireGroup.add(fireMesh);

        group.userData.firePool = firePool;
        group.userData.fireMesh = fireMesh;
        group.add(fireGroup);

        const logMat = new THREE.MeshPhongMaterial({ color: 0x5A3A22, flatShading: true });
        const logGeo = new THREE.CylinderGeometry(0.2, 0.2, 1.5, 6);
        logGeo.rotateZ(Math.PI / 2);

        const log1 = new THREE.Mesh(logGeo, logMat);
        log1.position.set(0, 0.2, 1.2);
        log1.castShadow = true;
        group.add(log1);

        const log2 = new THREE.Mesh(logGeo, logMat);
        log2.position.set(0, 0.2, -1.2);
        log2.castShadow = true;
        group.add(log2);

        // Family Members sitting by the campfire
        const skinMat = new THREE.MeshPhongMaterial({ color: 0xFFDAB9, flatShading: true });
        const shirtMats = [
            new THREE.MeshPhongMaterial({ color: 0x2980B9, flatShading: true }),
            new THREE.MeshPhongMaterial({ color: 0xC0392B, flatShading: true }),
            new THREE.MeshPhongMaterial({ color: 0x27AE60, flatShading: true }),
        ];
        const pantsMat = new THREE.MeshPhongMaterial({ color: 0x2C3E50, flatShading: true });
        function makePerson(shirtMat, s) {
            const pGroup = new THREE.Group();
            const body = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.5, 0.2), shirtMat);
            body.position.set(0, 0.45, 0);
            pGroup.add(body);
            const head = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.25, 0.25), skinMat);
            head.position.set(0, 0.825, 0);
            pGroup.add(head);
            const legs = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.2, 0.4), pantsMat);
            legs.position.set(0, 0.1, 0.1);
            pGroup.add(legs);
            pGroup.scale.set(s, s, s);
            pGroup.traverse((c) => { if (c.isMesh) { c.castShadow = true; } });
            return pGroup;
        }
        const dad = makePerson(shirtMats[0], 1.0);
        dad.position.set(-0.35, 0.2, 1.2);
        dad.rotation.y = Math.PI;
        group.add(dad);

        const mom = makePerson(shirtMats[1], 0.95);
        mom.position.set(0.40, 0.2, 1.2);
        mom.rotation.y = Math.PI;
        group.add(mom);

        const child = makePerson(shirtMats[2], 0.65);
        child.position.set(0, 0.2, -1.2);
        group.add(child);
        group.userData.campers = [dad, mom, child];

        return group;
    }

    function createDeer(rng) {
        const group = new THREE.Group();
        group.userData.type = 'deer';

        const body = new THREE.Mesh(_geo.deerBody, _deerBodyMat);
        body.position.set(0, 0.9, 0);
        group.add(body);

        const belly = new THREE.Mesh(_geo.deerBelly, _deerBellyMat);
        belly.position.set(0, 0.7, 0);
        group.add(belly);

        const neckGroup = new THREE.Group();
        neckGroup.position.set(0, 1.05, 0.5);
        const neck = new THREE.Mesh(_geo.deerNeck, _deerBodyMat);
        neck.position.set(0, 0.35, 0);
        neckGroup.add(neck);
        neckGroup.rotation.x = -0.3;
        group.add(neckGroup);
        group.userData.neck = neckGroup;

        const headGroup = new THREE.Group();
        headGroup.position.set(0, 0.7, 0);
        neckGroup.add(headGroup);

        const head = new THREE.Mesh(_geo.deerHead, _deerBodyMat);
        head.position.set(0, 0, 0.25);
        headGroup.add(head);

        const snout = new THREE.Mesh(_geo.deerSnout, _deerBodyMat);
        snout.position.set(0, -0.1, 0.3);
        headGroup.add(snout);

        const nose = new THREE.Mesh(_geo.deerNose, _deerNoseMat);
        nose.position.set(0, -0.05, 0.5);
        headGroup.add(nose);

        for (let s = -1; s <= 1; s += 2) {
            const ear = new THREE.Mesh(_geo.deerEar, _deerBodyMat);
            ear.position.set(s * 0.2, 0.15, -0.2);
            ear.rotation.z = s * -0.5;
            ear.rotation.x = -0.2;
            headGroup.add(ear);
        }

        if (rng() > 0.5) {
            for (let s = -1; s <= 1; s += 2) {
                const aMain = new THREE.Mesh(_geo.deerAntlerMain, _deerAntlerMat);
                aMain.position.set(s * 0.15, 0.4, -0.1);
                aMain.rotation.z = s * -0.3;
                aMain.rotation.x = 0.2;
                headGroup.add(aMain);

                const aBranch = new THREE.Mesh(_geo.deerAntlerBranch, _deerAntlerMat);
                aBranch.position.set(s * 0.25, 0.5, 0);
                aBranch.rotation.z = s * -0.6;
                aBranch.rotation.x = 0.4;
                headGroup.add(aBranch);
            }
        }

        const legPositions = [
            { x: -0.15, z: 0.4 }, { x: 0.15, z: 0.4 },
            { x: -0.15, z: -0.4 }, { x: 0.15, z: -0.4 },
        ];
        legPositions.forEach((pos) => {
            const leg = new THREE.Mesh(_geo.deerLeg, _deerBodyMat);
            leg.position.set(pos.x, 0.4, pos.z);
            group.add(leg);
        });

        const tail = new THREE.Mesh(_geo.deerTail, _deerBellyMat);
        tail.position.set(0, 1.1, -0.65);
        tail.rotation.x = -0.5;
        group.add(tail);

        const scale = 0.8 + rng() * 0.4;
        group.scale.set(scale, scale, scale);
        group.traverse((c) => {
            if (c.isMesh) c.castShadow = true;
        });
        return group;
    }

    function createBird(rng) {
        const group = new THREE.Group();
        group.userData.type = 'bird';
        group.userData.flightSpeed = 1.2 + rng() * 1.4;
        group.userData.orbitRadius = 3.0 + rng() * 4.5;
        group.userData.timeOffset = rng() * 100;

        const body = new THREE.Mesh(_geo.birdBody, _birdMat);
        group.add(body);

        const lWingGroup = new THREE.Group();
        lWingGroup.position.set(0.05, 0, 0);
        const lWing = new THREE.Mesh(_geo.birdWing, _birdMat);
        lWing.position.set(0.25, 0, 0);
        lWingGroup.add(lWing);
        group.add(lWingGroup);

        const rWingGroup = new THREE.Group();
        rWingGroup.position.set(-0.05, 0, 0);
        const rWing = new THREE.Mesh(_geo.birdWing, _birdMat);
        rWing.position.set(-0.25, 0, 0);
        rWingGroup.add(rWing);
        group.add(rWingGroup);

        group.userData.lWing = lWingGroup;
        group.userData.rWing = rWingGroup;
        return group;
    }

    function createButterfly(rng) {
        const group = new THREE.Group();
        group.userData.type = 'butterfly';
        group.userData.timeOffset = rng() * 100;
        const wingMat = _butterflyMats[Math.floor(rng() * _butterflyMats.length)];

        const lWingGroup = new THREE.Group();
        const lWing = new THREE.Mesh(_geo.butterflyWing, wingMat);
        lWing.position.set(0.11, 0, 0);
        lWingGroup.add(lWing);
        group.add(lWingGroup);

        const rWingGroup = new THREE.Group();
        const rWing = new THREE.Mesh(_geo.butterflyWing, wingMat);
        rWing.position.set(-0.11, 0, 0);
        rWingGroup.add(rWing);
        group.add(rWingGroup);

        group.userData.lWing = lWingGroup;
        group.userData.rWing = rWingGroup;
        return group;
    }

    function createLampPost() {
        const group = new THREE.Group();
        const pole = new THREE.Mesh(_geo.pole, _poleMat);
        pole.position.set(0, 2.25, 0);
        pole.userData.sharedGeo = true;
        group.add(pole);

        const arm = new THREE.Mesh(_geo.lampArm, _poleMat);
        arm.position.set(0, 4.4, 0.45);
        arm.userData.sharedGeo = true;
        group.add(arm);

        const lampGlow = new THREE.Mesh(_geo.lampBulb, _lampGlowMat);
        lampGlow.position.set(0, 4.35, 0.9);
        lampGlow.userData.sharedGeo = true;
        group.add(lampGlow);

        const groundLight = new THREE.Mesh(_geo.lampPool, _lampGroundMat);
        groundLight.position.set(0, 0.025, 1.1);
        groundLight.userData.sharedGeo = true;
        group.add(groundLight);

        group.userData.isLamp = true;
        group.userData.glow = lampGlow;
        group.userData.groundLight = groundLight;
        return group;
    }

    // ─── THEME WORLD OBJECTS & ARCADE PICKUPS ──────────────────────────────────
    function createCyberTower(rng) {
        const group = new THREE.Group();
        const w = 2.4 + rng() * 2.0;
        const d = 2.4 + rng() * 2.0;
        const h = 5.5 + rng() * 5.0; // Kept cleanly framed below isometric camera line-of-sight

        const mat = _cyberTowerMats[Math.floor(rng() * _cyberTowerMats.length)];
        const neonMat = _cyberNeonMats[Math.floor(rng() * _cyberNeonMats.length)];

        const tower = new THREE.Mesh(_geo.unitBox, mat);
        tower.scale.set(w, h, d);
        tower.position.y = h / 2;
        tower.castShadow = true;
        tower.receiveShadow = true;
        group.add(tower);

        const bands = 2 + Math.floor(rng() * 3);
        for (let i = 0; i < bands; i++) {
            const band = new THREE.Mesh(_geo.unitBox, neonMat);
            band.scale.set(w + 0.08, 0.22, d + 0.08);
            band.position.y = h * (0.28 + (i / bands) * 0.62);
            group.add(band);
        }

        if (rng() > 0.4) {
            const spire = new THREE.Mesh(_geo.unitBox, neonMat);
            spire.scale.set(0.16, 1.4, 0.16);
            spire.position.y = h + 0.7;
            group.add(spire);
        }
        return group;
    }

    function createCyberPylon(rng) {
        const group = new THREE.Group();
        const neonMat = _cyberNeonMats[Math.floor(rng() * _cyberNeonMats.length)];
        const base = new THREE.Mesh(_geo.unitBox, _cyberTowerMats[0]);
        base.scale.set(1.0, 0.55, 1.0);
        base.position.y = 0.275;
        group.add(base);

        const crystal = new THREE.Mesh(_geo.orb, neonMat);
        crystal.scale.set(0.95, 1.5, 0.95);
        crystal.position.y = 1.9;
        group.add(crystal);
        group.userData.crystal = crystal;
        group.userData.timeOffset = rng() * 20;
        return group;
    }

    function createCanyonMesa(rng) {
        const group = new THREE.Group();
        const mat = _canyonMats[Math.floor(rng() * _canyonMats.length)];
        const matTop = _canyonMats[Math.floor(rng() * _canyonMats.length)];

        const w1 = 3.2 + rng() * 3.0;
        const d1 = 3.2 + rng() * 3.0;
        const h1 = 2.2 + rng() * 2.5;
        const base = new THREE.Mesh(_geo.unitBox, mat);
        base.scale.set(w1, h1, d1);
        base.position.y = h1 / 2;
        base.castShadow = true;
        base.receiveShadow = true;
        group.add(base);

        const h2 = 1.6 + rng() * 2.4;
        const cap = new THREE.Mesh(_geo.unitBox, matTop);
        cap.scale.set(w1 * 0.66, h2, d1 * 0.66);
        cap.position.y = h1 + h2 / 2;
        cap.castShadow = true;
        group.add(cap);
        return group;
    }

    function createCactus(rng) {
        const group = new THREE.Group();
        const h = 1.6 + rng() * 1.4;
        const trunk = new THREE.Mesh(_geo.cactusArm, _cactusMat);
        trunk.scale.set(1.1, h, 1.1);
        trunk.position.y = h / 2;
        trunk.castShadow = true;
        group.add(trunk);

        for (let s = -1; s <= 1; s += 2) {
            if (rng() > 0.2) {
                const armV = new THREE.Mesh(_geo.cactusArm, _cactusMat);
                armV.scale.set(0.75, 0.75, 0.75);
                armV.position.set(s * 0.42, h * (0.55 + s * 0.08), 0);
                group.add(armV);
                const armH = new THREE.Mesh(_geo.unitBox, _cactusMat);
                armH.scale.set(0.42, 0.24, 0.24);
                armH.position.set(s * 0.22, h * (0.42 + s * 0.08), 0);
                group.add(armH);
            }
        }
        return group;
    }

    function createRock(rng) {
        const group = new THREE.Group();
        const mat = _rockMats[Math.floor(rng() * _rockMats.length)];
        const s = 0.6 + rng() * 0.9;
        const rock = new THREE.Mesh(_geo.rock, mat);
        rock.scale.set(s * 1.2, s * 0.75, s);
        rock.position.y = s * 0.35;
        rock.rotation.set(rng() * 0.4, rng() * Math.PI, rng() * 0.4);
        rock.castShadow = true;
        group.add(rock);
        return group;
    }

    function createArcadeOrb() {
        const group = new THREE.Group();
        const gem = new THREE.Mesh(_geo.orb, _orbMat);
        gem.userData.sharedGeo = true;
        group.add(gem);
        const ring = new THREE.Mesh(_geo.orbRing, _orbRingMat);
        ring.userData.sharedGeo = true;
        group.add(ring);
        return group;
    }

    function createBoostPad() {
        const group = new THREE.Group();
        const plate = new THREE.Mesh(_geo.boostPlate, _boostMat);
        plate.userData.sharedGeo = true;
        group.add(plate);
        for (let i = -1; i <= 1; i++) {
            const bar = new THREE.Mesh(_geo.boostArrow, _boostCoreMat);
            bar.position.set(0, 0.03, i * 1.05);
            bar.userData.sharedGeo = true;
            group.add(bar);
        }
        return group;
    }

    function createCheckpointGate() {
        const group = new THREE.Group();
        for (let s = -1; s <= 1; s += 2) {
            const pillar = new THREE.Mesh(_geo.gatePillar, _gatePillarMat);
            pillar.position.set(s * 4.6, 2.6, 0);
            pillar.userData.sharedGeo = true;
            group.add(pillar);
        }
        const bar = new THREE.Mesh(_geo.gateBar, _gatePillarMat);
        bar.position.set(0, 5.1, 0);
        bar.userData.sharedGeo = true;
        group.add(bar);

        const strip = new THREE.Mesh(_geo.gateStrip, _gateStripDefaultMat);
        strip.position.set(0, 4.95, 0);
        strip.userData.sharedGeo = true;
        group.add(strip);
        group.userData.strip = strip;
        return group;
    }

    // ─── PARTICLE POOL (ZERO-ALLOCATION SMOKE) ────────────────────────────────
    function initParticlePool() {
        const geo = new THREE.SphereGeometry(0.28, 6, 4);
        const mat = new THREE.MeshBasicMaterial({ color: 0xEAEAEA, transparent: true, opacity: 0.42 });
        const count = CFG.PARTICLE_COUNT;
        particlePool = {
            count,
            mesh: new THREE.InstancedMesh(geo, mat, count),
            active: new Uint8Array(count),
            life: new Float32Array(count),
            maxLife: new Float32Array(count),
            px: new Float32Array(count),
            py: new Float32Array(count),
            pz: new Float32Array(count),
            vx: new Float32Array(count),
            vy: new Float32Array(count),
            vz: new Float32Array(count),
            nextIndex: 0,
        };
        _m4.makeScale(0, 0, 0);
        for (let i = 0; i < count; i++) {
            particlePool.mesh.setMatrixAt(i, _m4);
        }
        particlePool.mesh.instanceMatrix.needsUpdate = true;
        particlePool.mesh.frustumCulled = false;
        scene.add(particlePool.mesh);
    }

    function spawnParticle(x, y, z, vx, vy, vz) {
        const pool = particlePool;
        const idx = pool.nextIndex;
        pool.nextIndex = (pool.nextIndex + 1) % pool.count;
        pool.active[idx] = 1;
        pool.life[idx] = 1.0;
        pool.maxLife[idx] = 0.65 + Math.random() * 0.45;
        pool.px[idx] = x;
        pool.py[idx] = y;
        pool.pz[idx] = z;
        pool.vx[idx] = vx;
        pool.vy[idx] = vy;
        pool.vz[idx] = vz;
    }

    function updateParticles(dt) {
        const pool = particlePool;
        let anyUpdate = false;
        const damp = Math.pow(0.985, dt * 60);
        for (let i = 0; i < pool.count; i++) {
            if (!pool.active[i]) continue;
            anyUpdate = true;
            pool.life[i] -= dt / pool.maxLife[i];
            if (pool.life[i] <= 0) {
                pool.active[i] = 0;
                _m4.makeScale(0, 0, 0);
                pool.mesh.setMatrixAt(i, _m4);
                continue;
            }
            pool.px[i] += pool.vx[i] * dt;
            pool.py[i] += pool.vy[i] * dt + dt * 1.2;
            pool.pz[i] += pool.vz[i] * dt;
            pool.vx[i] *= damp;
            pool.vz[i] *= damp;

            const lifeRatio = pool.life[i];
            const scale = lifeRatio > 0.8 ? 0.2 + ((1.0 - lifeRatio) / 0.2) * 1.0 : (lifeRatio / 0.8) * 1.2;
            _m4.makeScale(scale, scale, scale);
            _m4.setPosition(pool.px[i], pool.py[i], pool.pz[i]);
            pool.mesh.setMatrixAt(i, _m4);
        }
        if (anyUpdate) pool.mesh.instanceMatrix.needsUpdate = true;
    }

    function emitSmoke(isDrifting, isBurnout) {
        const v = vehicle;
        const fwdX = Math.sin(v.heading);
        const fwdZ = Math.cos(v.heading);
        const rightX = Math.cos(v.heading);
        const rightZ = -Math.sin(v.heading);

        const rearLX = v.pos.x - fwdX * 1.5 - rightX * 0.98;
        const rearLZ = v.pos.z - fwdZ * 1.5 - rightZ * 0.98;
        const rearRX = v.pos.x - fwdX * 1.5 + rightX * 0.98;
        const rearRZ = v.pos.z - fwdZ * 1.5 + rightZ * 0.98;

        const count = isDrifting ? 3 : (isBurnout ? 2 : (v.speed > 1.2 ? 1 : 0));
        for (let i = 0; i < count; i++) {
            const useLeft = (i + Math.floor(v.distTravelled * 2)) % 2 === 0;
            const sx = (useLeft ? rearLX : rearRX) + (Math.random() - 0.5) * 0.35;
            const sz = (useLeft ? rearLZ : rearRZ) + (Math.random() - 0.5) * 0.35;
            const vx = -v.vel.x * 0.12 + (Math.random() - 0.5) * 1.3;
            const vy = 0.45 + Math.random() * 0.55;
            const vz = -v.vel.z * 0.12 + (Math.random() - 0.5) * 1.3;
            spawnParticle(sx, 0.16, sz, vx, vy, vz);
        }
    }

    // ─── INPUT ────────────────────────────────────────────────────────────────
    function setupInput() {
        document.addEventListener('keydown', (e) => {
            if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
            if (e.repeat) return;
            switch (e.code) {
                case 'ArrowUp': case 'KeyW': input.up = true; break;
                case 'ArrowDown': case 'KeyS': input.down = true; break;
                case 'ArrowLeft': case 'KeyA': input.left = true; break;
                case 'ArrowRight': case 'KeyD': input.right = true; break;
                case 'Space': input.handbrake = true; break;
            }
            playUIClick();
        });
        document.addEventListener('keyup', (e) => {
            switch (e.code) {
                case 'ArrowUp': case 'KeyW': input.up = false; break;
                case 'ArrowDown': case 'KeyS': input.down = false; break;
                case 'ArrowLeft': case 'KeyA': input.left = false; break;
                case 'ArrowRight': case 'KeyD': input.right = false; break;
                case 'Space': input.handbrake = false; break;
            }
        });
    }

    // ─── LEADERBOARD & REAL-TIME SYNC ─────────────────────────────────────────
    function getDriverIdentity() {
        let user = null;
        try {
            const raw = localStorage.getItem('vistara_user');
            if (raw) user = JSON.parse(raw);
        } catch {}
        let guestId = localStorage.getItem('vistara_guest_id');
        if (!guestId) {
            guestId = 'g_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
            localStorage.setItem('vistara_guest_id', guestId);
        }
        const guestName = localStorage.getItem('vistara_guest_name') || ('Guest #' + guestId.slice(2, 6).toUpperCase());
        return {
            userId: user && user.id ? user.id : null,
            guestId,
            name: (user && (user.name || user.email)) ? String(user.name || user.email).slice(0, 40) : guestName,
        };
    }

    function updateOnlinePill(count) {
        const pill = document.getElementById('live-online-pill');
        const countEl = document.getElementById('live-online-count');
        if (pill && countEl && typeof count === 'number') {
            pill.style.display = 'inline-flex';
            countEl.textContent = `${Math.max(1, count)} online`;
        }
    }

    function renderLeaderboardRows(rows, modeLabel) {
        const container = document.getElementById('leaderboard-rows');
        const modeTag = document.getElementById('lb-mode-tag');
        if (modeTag && modeLabel) modeTag.textContent = modeLabel;
        if (!container) return;

        container.textContent = '';
        if (!Array.isArray(rows) || rows.length === 0) {
            const emptyRow = document.createElement('div');
            emptyRow.className = 'lb-row';
            const label = document.createElement('span');
            label.className = 'lb-name';
            label.textContent = 'Drive to set the first record!';
            emptyRow.appendChild(label);
            container.appendChild(emptyRow);
            return;
        }

        rows.slice(0, 10).forEach((entry, index) => {
            const row = document.createElement('div');
            row.className = 'lb-row';

            const nameSpan = document.createElement('span');
            nameSpan.className = 'lb-name';
            nameSpan.textContent = `${index + 1}. ${entry.name || 'Driver'}`;

            const distSpan = document.createElement('span');
            distSpan.className = 'lb-dist';
            distSpan.textContent = `${Math.round(Number(entry.bestDistance || 0))} m`;

            row.appendChild(nameSpan);
            row.appendChild(distSpan);
            container.appendChild(row);
        });
    }

    window.refreshLeaderboard = async function () {
        try {
            const base = mobileControl.mode === 'socketio' && mobileControl.realtimeUrl
                ? mobileControl.realtimeUrl
                : '';
            const res = await fetch(`${base}/api/leaderboard`);
            if (res.ok) {
                const data = await res.json();
                renderLeaderboardRows(data.leaderboard || [], mobileControl.mode === 'socketio' ? 'LIVE' : 'NEON');
                if (typeof data.activeDrivers === 'number') {
                    updateOnlinePill(data.activeDrivers);
                }
            }
        } catch (err) {
            console.warn('Leaderboard fetch failed:', err);
        }
    };

    async function syncScoreToDB(force = false) {
        if (!gameStarted) return;
        const dist = Math.round(vehicle.distTravelled);
        if (!force && dist <= lastSyncedBestDistance && lastSyncedBestDistance >= 0) return;
        lastSyncedBestDistance = Math.max(lastSyncedBestDistance, dist);

        const identity = getDriverIdentity();
        try {
            const res = await fetch('/api/leaderboard', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    userId: identity.userId,
                    guestId: identity.guestId,
                    name: identity.name,
                    distance: dist,
                    topSpeed: maxTopSpeedReached,
                }),
            });
            if (res.ok) {
                const data = await res.json();
                if (Array.isArray(data.leaderboard)) {
                    renderLeaderboardRows(data.leaderboard, mobileControl.mode === 'socketio' ? 'LIVE' : 'NEON');
                }
                if (typeof data.activeDrivers === 'number') {
                    updateOnlinePill(data.activeDrivers);
                }
            }
        } catch {}
    }

    // ─── MOBILE CONTROL (Socket.IO Primary + Hardened PeerJS Fallback) ────────
    window.setControlMode = function (mode, skipAutoStart = false) {
        const btnMotion = document.getElementById('tab-motion');
        const btnMobile = document.getElementById('tab-mobile');
        const uiMotion = document.getElementById('ui-motion');
        const uiMobile = document.getElementById('ui-mobile');

        if (mode === 'motion') {
            btnMotion.classList.add('active');
            btnMobile.classList.remove('active');
            uiMotion.style.display = 'block';
            uiMobile.style.display = 'none';
            mobileControl.enabled = false;
        } else if (mode === 'mobile') {
            btnMobile.classList.add('active');
            btnMotion.classList.remove('active');
            uiMobile.style.display = 'block';
            uiMotion.style.display = 'none';

            const handBtn = document.getElementById('hand-tracking-btn');
            if (handTracking.enabled && handBtn) handBtn.click();

            mobileControl.enabled = true;
            if (!skipAutoStart && !gameStarted) {
                window.start3DGame();
            }
        }
    };

    function renderQRCode(qrContainer, qrcodeElement, mobileUrl) {
        qrcodeElement.innerHTML = '';
        new QRCode(qrcodeElement, {
            text: mobileUrl,
            width: 128,
            height: 128,
            colorDark: '#000000',
            colorLight: 'transparent',
            correctLevel: QRCode.CorrectLevel.L,
        });
        qrContainer.style.display = 'block';

        const copyBtn = document.getElementById('copy-mobile-link-btn');
        if (copyBtn) {
            copyBtn.style.display = 'inline-block';
            copyBtn.onclick = async () => {
                try {
                    await navigator.clipboard.writeText(mobileUrl);
                    copyBtn.textContent = 'Copied!';
                    setTimeout(() => { copyBtn.textContent = 'Copy Controller Link'; }, 1500);
                } catch {
                    window.prompt('Open this URL on your phone:', mobileUrl);
                }
            };
        }
    }

    async function resolveRealtimeServer() {
        const params = new URLSearchParams(window.location.search);
        const rtParam = params.get('rt');
        if (rtParam) {
            return { realtimeUrl: rtParam.replace(/\/+$/, ''), forceSocket: true };
        }
        if (window.REALTIME_SERVER_URL) {
            return { realtimeUrl: String(window.REALTIME_SERVER_URL).replace(/\/+$/, ''), forceSocket: true };
        }
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 900);
            const res = await fetch('/api/config', { signal: controller.signal });
            clearTimeout(timer);
            if (res.ok) {
                const cfg = await res.json();
                if (cfg && (cfg.realtimeUrl || cfg.selfHosted)) {
                    return {
                        realtimeUrl: (cfg.realtimeUrl || window.location.origin).replace(/\/+$/, ''),
                        forceSocket: true,
                    };
                }
            }
        } catch {}
        return { realtimeUrl: '', forceSocket: false };
    }

    async function initMobileControl() {
        const qrContainer = document.getElementById('qr-container');
        const qrcodeElement = document.getElementById('qrcode');
        const statusText = document.getElementById('mobile-status-text');
        const statusDot = document.querySelector('.mobile-dot');

        if (!qrContainer) return;

        const cfg = await resolveRealtimeServer();
        if (cfg.forceSocket && typeof io !== 'undefined') {
            startSocketIOHost(cfg.realtimeUrl, qrContainer, qrcodeElement, statusText, statusDot);
        } else {
            startPeerJSHost(qrContainer, qrcodeElement, statusText, statusDot);
        }
    }

    function startSocketIOHost(realtimeUrl, qrContainer, qrcodeElement, statusText, statusDot) {
        mobileControl.mode = 'socketio';
        mobileControl.realtimeUrl = realtimeUrl;
        let fellBackToPeer = false;

        const socket = io(realtimeUrl, {
            transports: ['websocket', 'polling'],
            reconnection: true,
            reconnectionAttempts: Infinity,
            reconnectionDelay: 500,
            reconnectionDelayMax: 3000,
        });
        mobileControl.socket = socket;

        const fallbackTimer = setTimeout(() => {
            if (!socket.connected && !fellBackToPeer && typeof Peer !== 'undefined') {
                fellBackToPeer = true;
                socket.disconnect();
                startPeerJSHost(qrContainer, qrcodeElement, statusText, statusDot);
            }
        }, 4000);

        socket.on('connect', () => {
            clearTimeout(fallbackTimer);
            socket.emit('host:join', { roomId: mobileControl.roomId || undefined }, (resp) => {
                if (!resp || !resp.ok) return;
                mobileControl.roomId = resp.roomId;

                const loc = window.location;
                let mobileUrl = `${loc.protocol}//${loc.host}/mobile.html?r=${encodeURIComponent(resp.roomId)}`;
                if (realtimeUrl && realtimeUrl !== `${loc.protocol}//${loc.host}`) {
                    mobileUrl += `&rt=${encodeURIComponent(realtimeUrl)}`;
                }

                if (resp.controllerConnected) {
                    mobileControl.connected = true;
                    statusText.textContent = 'Connected (Live Relay)';
                    statusDot.classList.add('active');
                    qrContainer.style.display = 'none';
                } else {
                    mobileControl.connected = false;
                    statusText.textContent = `Waiting (${resp.roomId})`;
                    statusDot.classList.remove('active');
                    renderQRCode(qrContainer, qrcodeElement, mobileUrl);
                }
            });
        });

        socket.on('controller:connected', () => {
            mobileControl.connected = true;
            statusText.textContent = 'Connected (Live Relay)';
            statusDot.classList.add('active');
            qrContainer.style.display = 'none';
        });

        socket.on('controller:disconnected', () => {
            mobileControl.connected = false;
            mobileControl.steerValue = 0;
            statusText.textContent = `Waiting (${mobileControl.roomId || ''})`;
            statusDot.classList.remove('active');
            qrContainer.style.display = 'block';
        });

        socket.on('control', (data) => {
            if (!data) return;
            mobileControl.steerValue = Number(data.steer || 0) * 15.0;
            mobileControl.gear = typeof data.gear === 'number' ? data.gear : 0;
        });

        socket.on('stats:online', (stats) => {
            if (stats && typeof stats.online === 'number') updateOnlinePill(stats.online);
        });

        socket.on('leaderboard:update', (payload) => {
            if (payload && Array.isArray(payload.leaderboard)) {
                renderLeaderboardRows(payload.leaderboard, 'LIVE');
            }
        });

        socket.on('disconnect', () => {
            mobileControl.connected = false;
            mobileControl.steerValue = 0;
            statusDot.classList.remove('active');
            statusText.textContent = 'Reconnecting relay...';
        });
    }

    function startPeerJSHost(qrContainer, qrcodeElement, statusText, statusDot) {
        if (typeof Peer === 'undefined') {
            statusText.textContent = 'Controller offline (use WASD/Arrows)';
            return;
        }
        mobileControl.mode = 'peerjs';

        mobileControl.peer = new Peer({
            debug: 1,
            config: {
                iceServers: [
                    { urls: 'stun:stun.l.google.com:19302' },
                    { urls: 'stun:stun1.l.google.com:19302' },
                    { urls: 'stun:stun.cloudflare.com:3478' },
                ],
            },
        });

        mobileControl.peer.on('open', (id) => {
            statusText.textContent = 'Waiting for phone scan...';
            const loc = window.location;
            const mobileUrl = `${loc.protocol}//${loc.host}/mobile.html?p=${id}`;
            renderQRCode(qrContainer, qrcodeElement, mobileUrl);
        });

        mobileControl.peer.on('connection', (conn) => {
            mobileControl.conn = conn;
            mobileControl.connected = true;

            statusText.textContent = 'Connected';
            statusDot.classList.add('active');
            qrContainer.style.display = 'none';

            conn.on('data', (data) => {
                if (data && data.type === 'control') {
                    mobileControl.steerValue = data.steer * 15.0;
                    mobileControl.gear = typeof data.gear === 'number' ? data.gear : 0;
                }
            });

            conn.on('close', () => {
                mobileControl.connected = false;
                mobileControl.steerValue = 0;
                statusText.textContent = 'Waiting for phone scan...';
                statusDot.classList.remove('active');
                qrContainer.style.display = 'block';
            });
        });

        mobileControl.peer.on('disconnected', () => {
            statusText.textContent = 'Reconnecting P2P...';
            setTimeout(() => {
                if (mobileControl.peer && !mobileControl.peer.destroyed && mobileControl.peer.disconnected) {
                    mobileControl.peer.reconnect();
                }
            }, 1000);
        });

        mobileControl.peer.on('error', (err) => {
            console.error('PeerHost error:', err);
            statusText.textContent = 'P2P error (use keyboard or retry)';
        });
    }

    // ─── HAND TRACKING (LAZY-LOADED MEDIAPIPE ON DEMAND) ─────────────────────
    let _mediaPipeLoadPromise = null;
    function loadScriptOnce(src) {
        return new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src;
            s.crossOrigin = 'anonymous';
            s.onload = resolve;
            s.onerror = () => reject(new Error(`Failed to load ${src}`));
            document.head.appendChild(s);
        });
    }

    function ensureMediaPipeLoaded() {
        if (typeof Hands !== 'undefined' && typeof Camera !== 'undefined') {
            return Promise.resolve();
        }
        if (!_mediaPipeLoadPromise) {
            _mediaPipeLoadPromise = Promise.all([
                loadScriptOnce('https://cdn.jsdelivr.net/npm/@mediapipe/camera_utils/camera_utils.js'),
                loadScriptOnce('https://cdn.jsdelivr.net/npm/@mediapipe/hands/hands.js'),
            ]).catch((err) => {
                _mediaPipeLoadPromise = null;
                throw err;
            });
        }
        return _mediaPipeLoadPromise;
    }

    function initHandTracking() {
        const videoElement = document.getElementsByClassName('input-video')[0];
        const canvasElement = document.getElementsByClassName('output-canvas')[0];
        const btn = document.getElementById('hand-tracking-btn');
        const statusText = document.getElementById('status-text');
        const statusDot = document.querySelector('.status-dot');
        const preview = document.getElementById('camera-preview');

        if (!videoElement || !canvasElement || !btn) return;

        handTracking.video = videoElement;
        handTracking.canvas = canvasElement;
        handTracking.ctx = canvasElement.getContext('2d');

        btn.addEventListener('click', async () => {
            if (!handTracking.enabled) {
                try {
                    statusText.textContent = 'Loading Hand AI...';
                    await ensureMediaPipeLoaded();
                    if (!handTracking.hands) {
                        const hands = new Hands({
                            locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
                        });
                        hands.setOptions({
                            maxNumHands: 2,
                            modelComplexity: 0,
                            minDetectionConfidence: 0.5,
                            minTrackingConfidence: 0.5,
                        });
                        hands.onResults(onHandResults);
                        handTracking.hands = hands;
                    }
                    statusText.textContent = 'Starting Camera...';
                    if (!handTracking.camera) {
                        handTracking.camera = new Camera(videoElement, {
                            onFrame: async () => {
                                await handTracking.hands.send({ image: videoElement });
                            },
                            width: 320,
                            height: 240,
                        });
                    }
                    await handTracking.camera.start();
                    handTracking.enabled = true;
                    btn.textContent = 'Disable';
                    btn.classList.add('active');
                    preview.style.display = 'block';
                    statusText.textContent = 'Tracking Active';
                    statusDot.classList.add('active');

                    if (!gameStarted) window.start3DGame();
                } catch (err) {
                    console.error('Camera failed:', err);
                    statusText.textContent = 'Camera Error';
                    handTracking.enabled = false;
                }
            } else {
                handTracking.enabled = false;
                btn.textContent = 'Enable';
                btn.classList.remove('active');
                preview.style.display = 'none';
                statusText.textContent = 'Hand Tracking OFF';
                statusDot.classList.remove('active');
                handTracking.handDetected = false;
            }
        });

        handTracking.speedText = document.getElementById('speed-text');
    }

    function onHandResults(results) {
        const { ctx, canvas } = handTracking;
        if (!ctx) return;
        ctx.save();
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
            handTracking.handDetected = true;
            for (const landmarks of results.multiHandLandmarks) {
                ctx.fillStyle = '#10B981';
                for (const landmark of landmarks) {
                    ctx.beginPath();
                    ctx.arc(landmark.x * canvas.width, landmark.y * canvas.height, 2, 0, 2 * Math.PI);
                    ctx.fill();
                }
            }

            if (results.multiHandLandmarks.length >= 2) {
                const sortedHands = [...results.multiHandLandmarks].sort((a, b) => a[9].x - b[9].x);
                const leftHand = sortedHands[0][9];
                const rightHand = sortedHands[1][9];
                const dx = rightHand.x - leftHand.x;
                const dy = rightHand.y - leftHand.y;
                handTracking.steerValue = (dy / Math.max(dx, 0.1)) * 15.0;
                handTracking.lastX = (leftHand.x + rightHand.x) / 2;
            } else {
                const landmarks = results.multiHandLandmarks[0];
                const x = landmarks[9].x;
                handTracking.lastX = x;
                handTracking.steerValue = (0.5 - x) * 15.0;
            }
        } else {
            handTracking.handDetected = false;
        }
        ctx.restore();
    }

    // ─── AUDIO ────────────────────────────────────────────────────────────────
    function initAudio() {
        if (audioCtx) return;
        try {
            audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            engineOsc = audioCtx.createOscillator();
            engineOsc.type = 'sawtooth';
            engineOsc.frequency.value = 45;
            const ef = audioCtx.createBiquadFilter();
            ef.type = 'lowpass';
            ef.frequency.value = 180;
            engineGain = audioCtx.createGain();
            engineGain.gain.value = 0.05;
            engineOsc.connect(ef);
            ef.connect(engineGain);
            engineGain.connect(audioCtx.destination);
            engineOsc.start();

            const bs = audioCtx.sampleRate * 2;
            const nb = audioCtx.createBuffer(1, bs, audioCtx.sampleRate);
            const d = nb.getChannelData(0);
            for (let i = 0; i < bs; i++) d[i] = Math.random() * 2 - 1;
            driftNoiseNode = audioCtx.createBufferSource();
            driftNoiseNode.buffer = nb;
            driftNoiseNode.loop = true;
            const df = audioCtx.createBiquadFilter();
            df.type = 'bandpass';
            df.frequency.value = 700;
            df.Q.value = 0.5;
            driftGain = audioCtx.createGain();
            driftGain.gain.value = 0;
            driftNoiseNode.connect(df);
            df.connect(driftGain);
            driftGain.connect(audioCtx.destination);
            driftNoiseNode.start();
        } catch (e) {
            console.warn('Audio init failed:', e);
        }
    }

    function updateAudio() {
        if (!audioCtx) return;
        const sn = Math.abs(vehicle.speed) / CFG.TOP_SPEED;
        if (engineOsc) {
            engineOsc.frequency.value = 45 + sn * 155;
            engineGain.gain.value = 0.025 + sn * 0.08;
        }
        if (driftGain) {
            driftGain.gain.linearRampToValueAtTime(
                (vehicle.isDrifting ? Math.min(Math.abs(vehicle.slipAngle) * 1.5, 1.0) : 0) * 0.12,
                audioCtx.currentTime + 0.05
            );
        }
    }

    function playUIClick() {
        if (!audioCtx) return;
        try {
            const o = audioCtx.createOscillator();
            o.type = 'sine';
            o.frequency.value = 600;
            const g = audioCtx.createGain();
            g.gain.value = 0.04;
            g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.08);
            o.connect(g);
            g.connect(audioCtx.destination);
            o.start();
            o.stop(audioCtx.currentTime + 0.08);
        } catch {}
    }

    function playPickupChime(combo = 1) {
        if (!audioCtx) return;
        try {
            const o = audioCtx.createOscillator();
            o.type = 'triangle';
            const base = Math.min(520 + combo * 45, 1100);
            o.frequency.setValueAtTime(base, audioCtx.currentTime);
            o.frequency.exponentialRampToValueAtTime(base * 1.45, audioCtx.currentTime + 0.11);
            const g = audioCtx.createGain();
            g.gain.value = 0.08;
            g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.14);
            o.connect(g);
            g.connect(audioCtx.destination);
            o.start();
            o.stop(audioCtx.currentTime + 0.14);
        } catch {}
    }

    function playBoostChime() {
        if (!audioCtx) return;
        try {
            const o = audioCtx.createOscillator();
            o.type = 'sawtooth';
            o.frequency.setValueAtTime(180, audioCtx.currentTime);
            o.frequency.exponentialRampToValueAtTime(540, audioCtx.currentTime + 0.25);
            const g = audioCtx.createGain();
            g.gain.value = 0.07;
            g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.28);
            o.connect(g);
            g.connect(audioCtx.destination);
            o.start();
            o.stop(audioCtx.currentTime + 0.28);
        } catch {}
    }

    // ─── PHYSICS ──────────────────────────────────────────────────────────────
    function fixedUpdate(dt) {
        const v = vehicle;
        v.prevPos.copy(v.pos);
        v.prevHeading = v.heading;

        const fwdX = Math.sin(v.heading);
        const fwdZ = Math.cos(v.heading);
        const rightX = Math.cos(v.heading);
        const rightZ = -Math.sin(v.heading);

        let steerInput = 0;
        let isAccelerating = false;
        let isBraking = false;

        // Keyboard always works alongside mobile/motion so testing & desktop play are seamless
        const hasKeyInput = input.up || input.down || input.left || input.right || input.handbrake;

        if (handTracking.enabled && !hasKeyInput) {
            if (handTracking.handDetected) {
                isAccelerating = true;
                steerInput = Math.max(-1, Math.min(1, handTracking.steerValue));
            } else {
                if (v.speed > 0.1 && (v.vel.x * fwdX + v.vel.z * fwdZ) > 0) isBraking = true;
                else { v.vel.x = 0; v.vel.z = 0; v.speed = 0; }
            }
        } else if (mobileControl.enabled && mobileControl.connected && !hasKeyInput) {
            if (mobileControl.gear > 0) {
                isAccelerating = true;
            } else {
                if (v.speed > 0.1 && (v.vel.x * fwdX + v.vel.z * fwdZ) > 0) isBraking = true;
                else { v.vel.x = 0; v.vel.z = 0; v.speed = 0; }
            }
            steerInput = Math.max(-1, Math.min(1, mobileControl.steerValue));
        } else if (hasKeyInput || !mobileControl.enabled || !mobileControl.connected) {
            if (input.left) steerInput = 1;
            if (input.right) steerInput = -1;
            isAccelerating = input.up;
            isBraking = input.down;
        }

        let currentTopSpeed = CFG.TOP_SPEED;
        if (mobileControl.enabled && mobileControl.connected && !hasKeyInput) {
            if (mobileControl.gear === 1) currentTopSpeed *= 0.33;
            else if (mobileControl.gear === 2) currentTopSpeed *= 0.66;
        }
        if (nitroTimer > 0) {
            nitroTimer = Math.max(0, nitroTimer - dt);
            currentTopSpeed *= 1.35;
        }

        if (isAccelerating || nitroTimer > 0) {
            const boostMul = nitroTimer > 0 ? 1.45 : 1.0;
            const ac = 1.0 - (v.speed / currentTopSpeed) * 0.6;
            v.vel.x += fwdX * CFG.ACCEL * boostMul * ac * dt;
            v.vel.z += fwdZ * CFG.ACCEL * boostMul * ac * dt;
        }
        if (isBraking) {
            v.vel.x -= fwdX * CFG.BRAKE * dt;
            v.vel.z -= fwdZ * CFG.BRAKE * dt;
        }

        const speedRatio = Math.min(v.speed / CFG.TOP_SPEED, 1.0);
        let steerSpeed = CFG.STEER_SPEED * (1.0 - speedRatio * 0.55) + CFG.STEER_SPEED_HIGH * speedRatio * 0.55;
        if (handTracking.enabled && handTracking.handDetected && !hasKeyInput) steerSpeed *= 2.0;

        if (steerInput !== 0 && v.speed > 0.3) {
            v.angularVel += steerInput * steerSpeed * dt;
        }
        v.angularVel *= CFG.ANGULAR_DAMP;
        v.heading += v.angularVel * dt;

        const forwardSpeed = v.vel.x * fwdX + v.vel.z * fwdZ;
        const lateralSpeed = v.vel.x * rightX + v.vel.z * rightZ;
        v.slipAngle = Math.abs(forwardSpeed) > 0.1 ? Math.atan2(lateralSpeed, Math.abs(forwardSpeed)) : 0;

        const handbraking = input.handbrake && v.speed > 1.5;
        v.isDrifting = (Math.abs(v.slipAngle) > CFG.DRIFT_THRESHOLD && v.speed > 2) || handbraking;
        v.isBrakingVisual = isBraking || handbraking || (v.speed < 0.1 && !isAccelerating);

        const gripFactor = handbraking ? CFG.HANDBRAKE_GRIP : (v.isDrifting ? CFG.GRIP_DRIFT : CFG.GRIP_NORMAL);
        v.vel.x = fwdX * forwardSpeed + rightX * lateralSpeed * gripFactor;
        v.vel.z = fwdZ * forwardSpeed + rightZ * lateralSpeed * gripFactor;
        if (handbraking) {
            v.vel.x *= 0.995;
            v.vel.z *= 0.995;
        }
        v.vel.x *= CFG.DRAG;
        v.vel.z *= CFG.DRAG;
        v.speed = Math.sqrt(v.vel.x * v.vel.x + v.vel.z * v.vel.z);

        if (v.speed > currentTopSpeed) {
            const r = currentTopSpeed / v.speed;
            v.vel.x *= r;
            v.vel.z *= r;
            v.speed = currentTopSpeed;
        }

        v.pos.x += v.vel.x * dt;
        v.pos.z += v.vel.z * dt;
        v.distTravelled += v.speed * dt;

        // Check road interactives (orbs, nitro boost pads, checkpoint gates)
        const nowInteract = performance.now();
        for (let k = 0; k < roadInteractives.length; k++) {
            const item = roadInteractives[k];
            const dx = v.pos.x - item.x;
            const dz = v.pos.z - item.z;
            const d2 = dx * dx + dz * dz;
            if (item.type === 'orb' && !item.triggered && d2 < 6.2) {
                item.triggered = true;
                item.mesh.visible = false;
                orbCombo = (nowInteract - lastOrbAt < 4000) ? Math.min(orbCombo + 1, 10) : 1;
                lastOrbAt = nowInteract;
                const pts = 25 * orbCombo;
                bonusScore += pts;
                playPickupChime(orbCombo);
                showBonusToast(orbCombo > 1 ? `+${pts} ORB x${orbCombo}!` : `+${pts} ORB!`);
                for (let p = 0; p < 6; p++) {
                    spawnParticle(
                        item.x + (Math.random() - 0.5) * 0.6,
                        0.9,
                        item.z + (Math.random() - 0.5) * 0.6,
                        (Math.random() - 0.5) * 4,
                        2 + Math.random() * 2,
                        (Math.random() - 0.5) * 4
                    );
                }
            } else if (item.type === 'boost' && d2 < 6.5 && nowInteract - item.triggeredAt > 1200) {
                item.triggeredAt = nowInteract;
                nitroTimer = 1.6;
                bonusScore += 40;
                playBoostChime();
                showBonusToast('NITRO BOOST +40!');
            } else if (item.type === 'gate' && !item.triggered && d2 < 24.0) {
                item.triggered = true;
                if (item.strip) item.strip.material = _gateStripHitMat;
                bonusScore += 100;
                playPickupChime(5);
                showBonusToast('CHECKPOINT +100!');
            }
        }
        arcadeScore = Math.round(v.distTravelled) + bonusScore;

        // Suspension body roll & pitch + front wheel visual steering angle
        v.bodyRoll += (-steerInput * Math.min(v.speed * 0.015, 0.09) - v.bodyRoll) * 8 * dt;
        v.bodyPitch += (((isBraking ? 0.045 : 0) + (isAccelerating ? -0.025 : 0)) - v.bodyPitch) * 7 * dt;
        v.visualSteer += (steerInput * 0.42 - v.visualSteer) * 14 * dt;

        const isBurnout = (isAccelerating || nitroTimer > 0) && v.speed < 2.2 && v.speed > 0.1;
        if (v.isDrifting || isBurnout || v.speed > 1.2) {
            emitSmoke(v.isDrifting || nitroTimer > 0, isBurnout);
        }

        const displaySpeed = Math.round(v.speed * 5);
        if (displaySpeed > maxTopSpeedReached) maxTopSpeedReached = displaySpeed;

        const nowMs = performance.now();
        if (gameStarted && nowMs - lastFlutterEmitAt >= 66) {
            lastFlutterEmitAt = nowMs;
            sendMessageToFlutter({ type: 'gameState', speed: Math.round(v.speed * 10), drifting: v.isDrifting });
        }

        if (gameStarted) {
            if (v.speed > 0.4) wasMovingForSave = true;
            if (mobileControl.socket && mobileControl.socket.connected && v.distTravelled >= 10 && nowMs - lastLeaderboardEmitAt >= 2500) {
                lastLeaderboardEmitAt = nowMs;
                const identity = getDriverIdentity();
                mobileControl.socket.emit('score:update', {
                    userId: identity.userId,
                    guestId: identity.guestId,
                    name: identity.name,
                    distance: Math.round(v.distTravelled),
                    topSpeed: maxTopSpeedReached,
                });
            } else if (
                mobileControl.mode !== 'socketio' &&
                v.distTravelled >= 10 &&
                ((nowMs - lastDbLeaderboardSyncAt >= 5000 && v.distTravelled > lastSyncedBestDistance + 10) ||
                 (wasMovingForSave && v.speed <= 0.15 && nowMs - lastDbLeaderboardSyncAt >= 1500))
            ) {
                wasMovingForSave = false;
                lastDbLeaderboardSyncAt = nowMs;
                syncScoreToDB(false);
            }
        }
    }

    // ─── RENDER UPDATE (INTERPOLATED & ZERO-ALLOC) ────────────────────────────
    let worldUpdateTimer = 0;
    function updateVisuals(dt, alpha) {
        const v = vehicle;
        const time = clock.getElapsedTime();

        // Sub-frame physics interpolation eliminates 60/120/144Hz stutter
        v.renderPos.lerpVectors(v.prevPos, v.pos, alpha);
        v.renderHeading = lerpAngle(v.prevHeading, v.heading, alpha);

        const CYCLE_LENGTH = 2000;
        cyclePhase = (v.distTravelled % CYCLE_LENGTH) / CYCLE_LENGTH;
        if (cyclePhase < 0.4) dayNightRatio = 0.0;
        else if (cyclePhase < 0.5) dayNightRatio = (cyclePhase - 0.4) / 0.1;
        else if (cyclePhase < 0.9) dayNightRatio = 1.0;
        else dayNightRatio = 1.0 - (cyclePhase - 0.9) / 0.1;

        carGroup.position.set(v.renderPos.x, 0, v.renderPos.z);
        carGroup.rotation.y = v.renderHeading;
        carBodyGroup.rotation.z = v.bodyRoll;
        carBodyGroup.rotation.x = v.bodyPitch;

        const wr = v.speed * dt * 2.8;
        for (let i = 0; i < wheels.length; i++) {
            wheels[i].rotation.x += wr;
        }
        for (let i = 0; i < frontWheelPivots.length; i++) {
            frontWheelPivots[i].rotation.y = v.visualSteer;
        }

        const tailColor = v.isBrakingVisual ? 0xFF4444 : 0xAA1111;
        for (let i = 0; i < tailLightMats.length; i++) {
            tailLightMats[i].color.setHex(tailColor);
        }

        // Headlights fade in at night
        const hlBase = dayNightRatio * 3.0;
        const hl = hlBase > 0.1 ? (v.isDrifting ? hlBase + Math.sin(time * 20) * 0.25 : hlBase) : 0;
        headlightL.intensity = hl;
        headlightR.intensity = hl;
        const gs = hlBase > 0.1 ? (2.5 + (v.isDrifting ? Math.sin(time * 15) * 0.4 : 0)) * dayNightRatio : 0.001;
        headlightGlowL.scale.set(gs, gs, 1);
        headlightGlowR.scale.set(gs, gs, 1);

        // Update wildlife & night glow discs cleanly
        for (const cellData of worldObjects.values()) {
            const meshes = cellData.meshes;
            if (!meshes) continue;
            for (let i = 0; i < meshes.length; i++) {
                const m = meshes[i];
                const ud = m.userData;
                if (ud.isCamp) {
                    const flicker = 1.0 + Math.sin(time * 12) * 0.12;
                    ud.fireMesh.scale.set(1, flicker, 1);
                    ud.firePool.material.opacity = dayNightRatio > 0.1 ? 0.22 * dayNightRatio * flicker : 0;
                    if (ud.campers) {
                        for (let c = 0; c < ud.campers.length; c++) {
                            ud.campers[c].rotation.z = Math.sin(time * 2.2 + c * 1.7) * 0.05;
                        }
                    }
                } else if (ud.type === 'cyberPylon' && ud.crystal) {
                    ud.crystal.rotation.y = time * 1.8 + ud.timeOffset;
                    ud.crystal.position.y = 1.9 + Math.sin(time * 3.0 + ud.timeOffset) * 0.22;
                } else if (ud.type === 'deer' && ud.neck) {
                    ud.neck.rotation.x = -0.3 + Math.sin(time * 1.5 + m.position.x * 0.5) * 0.38;
                } else if (ud.type === 'bird') {
                    const phase = time * ud.flightSpeed + ud.timeOffset;
                    const flap = Math.sin(time * 9 + ud.timeOffset) * 0.75;
                    ud.lWing.rotation.z = flap;
                    ud.rWing.rotation.z = -flap;
                    const bx = ud.baseX + Math.cos(phase) * ud.orbitRadius;
                    const bz = ud.baseZ + Math.sin(phase) * ud.orbitRadius;
                    m.position.set(bx, ud.baseY + Math.sin(time * 2.4 + ud.timeOffset) * 0.4, bz);
                    m.rotation.y = -phase;
                } else if (ud.type === 'butterfly') {
                    const off = ud.timeOffset;
                    const flap = Math.sin(time * 16 + off) * 0.8 + 0.4;
                    ud.lWing.rotation.z = flap;
                    ud.rWing.rotation.z = -flap;
                    m.position.set(
                        ud.baseX + Math.cos(time * 1.8 + off) * 0.9,
                        ud.baseY + Math.sin(time * 4.2 + off) * 0.25,
                        ud.baseZ + Math.sin(time * 2.1 + off) * 0.9
                    );
                }
            }
        }

        // Spin & bob collectible arcade orbs cleanly
        for (let k = 0; k < roadInteractives.length; k++) {
            const item = roadInteractives[k];
            if (item.type === 'orb' && !item.triggered) {
                item.mesh.rotation.y = time * 2.6;
                item.mesh.position.y = 0.85 + Math.sin(time * 3.5 + k) * 0.2;
            }
        }

        _lampGlowMat.opacity = 0.2 + dayNightRatio * 0.8;
        _lampGroundMat.opacity = dayNightRatio * 0.24;

        // Smooth exponential camera follow + subtle forward look-ahead
        const lookAhead = Math.min(v.speed * 0.12, 3.8);
        const fwdX = Math.sin(v.renderHeading);
        const fwdZ = Math.cos(v.renderHeading);
        _lookGoal.set(v.renderPos.x + fwdX * lookAhead, 0, v.renderPos.z + fwdZ * lookAhead);
        _camGoal.copy(_lookGoal).add(CFG.CAM_OFFSET);
        const camSmooth = 1.0 - Math.exp(-CFG.CAM_FOLLOW_SPEED * dt);
        camera.position.lerp(_camGoal, camSmooth);
        camera.lookAt(_lookGoal);

        groundMesh.position.set(v.renderPos.x, -0.02, v.renderPos.z);
        const gridStep = 500 / 42;
        gridMesh.position.set(
            Math.round(v.renderPos.x / gridStep) * gridStep,
            -0.005,
            Math.round(v.renderPos.z / gridStep) * gridStep
        );

        worldUpdateTimer += dt;
        if (worldUpdateTimer > 0.25) {
            worldUpdateTimer = 0;
            updateRoad();
            updateWorldObjects();
        }

        updateAtmosphere(time);
        updateParticles(dt);
        updateLeaves(dt, time);
        updateAudio();

        if (Math.random() < 0.04) {
            for (const cellData of worldObjects.values()) {
                const meshes = cellData.meshes;
                if (!meshes) continue;
                for (let i = 0; i < meshes.length; i++) {
                    const m = meshes[i];
                    if (m.userData.type === 'tree' && Math.random() < 0.08) {
                        const dx = m.position.x - v.pos.x;
                        const dz = m.position.z - v.pos.z;
                        if (dx * dx + dz * dz < 1400) {
                            spawnLeaf(
                                m.position.x + (Math.random() - 0.5) * 3.5,
                                2.8 + Math.random() * 3.5,
                                m.position.z + (Math.random() - 0.5) * 3.5
                            );
                        }
                    }
                }
            }
        }

        _grassUniforms.uCarPosition.value.copy(v.renderPos);

        // Update lightweight HUD telemetry ~10x/sec
        const nowMs = performance.now();
        fpsFrames++;
        if (nowMs - fpsLastAt >= 500) {
            currentFps = Math.round((fpsFrames * 1000) / (nowMs - fpsLastAt));
            fpsFrames = 0;
            fpsLastAt = nowMs;
        }
        if (gameStarted && !isEmbeddedInFlutter() && nowMs - lastHudUpdateAt >= 90) {
            lastHudUpdateAt = nowMs;
            const speedEl = document.getElementById('hud-speed-val');
            const distEl = document.getElementById('hud-dist-val');
            const scoreEl = document.getElementById('hud-score-val');
            const fpsEl = document.getElementById('hud-fps-val');
            const driftPill = document.getElementById('hud-drift-pill');
            const nitroPill = document.getElementById('hud-nitro-pill');
            if (speedEl) speedEl.textContent = String(Math.round(v.speed * 5));
            if (distEl) distEl.textContent = `${Math.round(v.distTravelled)} m`;
            if (scoreEl) scoreEl.textContent = String(arcadeScore);
            if (fpsEl) fpsEl.textContent = String(currentFps);
            if (driftPill) driftPill.style.display = v.isDrifting ? 'block' : 'none';
            if (nitroPill) nitroPill.style.display = nitroTimer > 0 ? 'block' : 'none';
        }
    }

    // ─── MAIN LOOP ────────────────────────────────────────────────────────────
    function animate() {
        requestAnimationFrame(animate);
        if (document.hidden) {
            clock.getDelta();
            return;
        }
        const frameDt = Math.min(clock.getDelta(), 0.05);
        accumulator += frameDt;
        while (accumulator >= CFG.FIXED_DT) {
            fixedUpdate(CFG.FIXED_DT);
            accumulator -= CFG.FIXED_DT;
        }
        const alpha = accumulator / CFG.FIXED_DT;
        updateVisuals(frameDt, alpha);
        renderer.render(scene, camera);
    }

    function onResize() {
        const w = window.innerWidth;
        const h = window.innerHeight;
        const a = w / h;
        const f = 15.5;
        camera.left = -f * a;
        camera.right = f * a;
        camera.top = f;
        camera.bottom = -f;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
