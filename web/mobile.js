// Mobile Controller Logic (Socket.IO Primary + Hardened PeerJS Fallback)

document.addEventListener('DOMContentLoaded', () => {
    const urlParams = new URLSearchParams(window.location.search);
    const roomId = urlParams.get('r');
    const hostPeerId = urlParams.get('p');
    const rtParam = urlParams.get('rt');

    const overlay = document.getElementById('overlay');
    const overlayMessage = document.getElementById('overlay-message');
    const overlaySpinner = document.getElementById('overlay-spinner');
    const overlaySub = document.getElementById('overlay-submessage');
    const retryBtn = document.getElementById('retry-btn');
    const statusText = document.getElementById('status-text');
    const statusDot = document.getElementById('status-dot');

    if (!roomId && !hostPeerId) {
        showError('Invalid Session', 'Please scan the QR code from the game again.');
        return;
    }

    // --- Controller State ---
    const state = {
        steer: 0, // -1 (left) to 1 (right)
        gear: 0,  // 0 (Park), 1, 2, or 3
        motionEnabled: false,
    };

    const SEND_MIN_INTERVAL_MS = 33; // ~30Hz max on active change
    const HEARTBEAT_MS = 200;        // 5Hz heartbeat when idle
    let lastSentSteer = null;
    let lastSentGear = null;
    let lastSentAt = 0;
    let sendLoopId = null;

    let transport = null; // 'socketio' | 'peerjs'
    let socket = null;
    let peer = null;
    let conn = null;

    function showConnecting(title, subtitle) {
        overlay.classList.remove('overlay-hidden');
        overlaySpinner.style.display = 'block';
        overlayMessage.textContent = title || 'Connecting to game...';
        overlaySub.textContent = subtitle || 'Make sure the desktop game is open';
        if (retryBtn) retryBtn.style.display = 'none';
    }

    function showError(title, message, allowRetry = false) {
        overlay.classList.remove('overlay-hidden');
        overlaySpinner.style.display = 'none';
        overlayMessage.textContent = title;
        overlaySub.textContent = message;
        if (retryBtn) retryBtn.style.display = allowRetry ? 'inline-block' : 'none';
    }

    function hideOverlay() {
        overlay.classList.add('overlay-hidden');
    }

    function setConnectedUI(label) {
        hideOverlay();
        statusText.textContent = label || 'Connected';
        statusDot.classList.add('connected');
    }

    function setDisconnectedUI(label) {
        statusText.textContent = label || 'Disconnected';
        statusDot.classList.remove('connected');
    }

    function isConnected() {
        if (transport === 'socketio') return Boolean(socket && socket.connected);
        if (transport === 'peerjs') return Boolean(conn && conn.open);
        return false;
    }

    function emitControl(force = false) {
        if (!isConnected()) return;
        const now = performance.now();
        const steerRounded = Math.round(state.steer * 1000) / 1000;
        const changed = steerRounded !== lastSentSteer || state.gear !== lastSentGear;

        if (!force) {
            if (changed && now - lastSentAt < SEND_MIN_INTERVAL_MS) return;
            if (!changed && now - lastSentAt < HEARTBEAT_MS) return;
        }

        lastSentSteer = steerRounded;
        lastSentGear = state.gear;
        lastSentAt = now;

        if (transport === 'socketio') {
            socket.volatile.emit('control', { s: steerRounded, g: state.gear });
        } else if (transport === 'peerjs') {
            conn.send({
                type: 'control',
                steer: steerRounded,
                gear: state.gear,
            });
        }
    }

    function startSendLoop() {
        if (sendLoopId) return;
        sendLoopId = setInterval(() => emitControl(false), SEND_MIN_INTERVAL_MS);
    }

    async function resolveRealtimeUrl() {
        if (rtParam) return rtParam.replace(/\/+$/, '');
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 1500);
            const res = await fetch('/api/config', { signal: controller.signal });
            clearTimeout(timer);
            if (res.ok) {
                const cfg = await res.json();
                if (cfg && cfg.realtimeUrl) return String(cfg.realtimeUrl).replace(/\/+$/, '');
            }
        } catch {
            // Fall back to same origin
        }
        return window.location.origin;
    }

    // --- Socket.IO Transport ---
    async function initSocketIO() {
        if (typeof io === 'undefined') {
            if (hostPeerId) return initPeerJS();
            showError('Client Error', 'Real-time library failed to load.', true);
            return;
        }

        transport = 'socketio';
        showConnecting('Connecting to room...', `Room ${roomId}`);
        const serverUrl = await resolveRealtimeUrl();

        if (socket) {
            socket.removeAllListeners();
            socket.disconnect();
        }

        socket = io(serverUrl, {
            transports: ['websocket', 'polling'],
            reconnection: true,
            reconnectionAttempts: Infinity,
            reconnectionDelay: 400,
            reconnectionDelayMax: 2500,
        });

        const joinRoom = () => {
            socket.emit('controller:join', { roomId }, (resp) => {
                if (resp && resp.ok) {
                    setConnectedUI('Live Relay');
                    startSendLoop();
                    emitControl(true);
                } else {
                    setDisconnectedUI('Room Error');
                    showError(
                        'Session Expired',
                        (resp && resp.error) || 'Please scan the QR code from the desktop game again.',
                        true
                    );
                }
            });
        };

        socket.on('connect', joinRoom);

        socket.on('disconnect', () => {
            setDisconnectedUI('Reconnecting...');
            showConnecting('Reconnecting...', 'Restoring live connection');
        });

        socket.on('host:disconnected', () => {
            setDisconnectedUI('Host paused');
            showConnecting('Waiting for desktop...', 'Desktop game temporarily disconnected');
        });

        socket.on('host:reconnected', () => {
            setConnectedUI('Live Relay');
            emitControl(true);
        });

        socket.on('controller:replaced', () => {
            setDisconnectedUI('Replaced');
            showError('Controller Replaced', 'Another phone scanned this QR code.', false);
            socket.disconnect();
        });

        socket.on('connect_error', (err) => {
            console.error('Socket.IO connect error:', err);
            setDisconnectedUI('Retrying...');
        });
    }

    // --- Hardened PeerJS Fallback ---
    function initPeerJS() {
        if (typeof Peer === 'undefined') {
            showError('Connection Error', 'Networking library unavailable.', true);
            return;
        }

        transport = 'peerjs';
        showConnecting('Connecting P2P...', 'Establishing direct link to game');

        if (peer) {
            try { peer.destroy(); } catch {}
        }

        peer = new Peer({
            debug: 1,
            config: {
                iceServers: [
                    { urls: 'stun:stun.l.google.com:19302' },
                    { urls: 'stun:stun1.l.google.com:19302' },
                    { urls: 'stun:stun.cloudflare.com:3478' },
                ],
            },
        });

        peer.on('open', () => {
            connectToHost();
        });

        peer.on('disconnected', () => {
            setDisconnectedUI('Reconnecting...');
            setTimeout(() => {
                if (peer && !peer.destroyed && peer.disconnected) {
                    peer.reconnect();
                }
            }, 800);
        });

        peer.on('error', (err) => {
            console.error('PeerJS Error:', err);
            setDisconnectedUI('Error');
            showError('Connection Error', err.type || err.message || 'Unable to reach desktop host.', true);
        });
    }

    function connectToHost() {
        if (!peer || !hostPeerId) return;
        conn = peer.connect(hostPeerId, {
            reliable: false, // faster for real-time game input
        });

        conn.on('open', () => {
            setConnectedUI('Connected');
            startSendLoop();
            emitControl(true);
        });

        conn.on('close', () => {
            setDisconnectedUI('Disconnected');
            showError('Disconnected', 'Game closed or connection lost.', true);
        });

        conn.on('error', (err) => {
            console.error('Connection error:', err);
            setDisconnectedUI('Error');
            showError('Connection Error', 'Lost connection to the game.', true);
        });
    }

    if (retryBtn) {
        retryBtn.addEventListener('click', () => {
            if (roomId) initSocketIO();
            else if (hostPeerId) initPeerJS();
        });
    }

    if (roomId) {
        initSocketIO();
    } else {
        initPeerJS();
    }

    // --- Steer Slider Setup ---
    const steerSlider = document.getElementById('steer-slider');

    function updateSliderBackground(val) {
        const percent = ((parseFloat(val) + 1) / 2) * 100;
        steerSlider.style.background = `linear-gradient(to right, #5eead4 0%, #5eead4 ${percent}%, #1d2128 ${percent}%, #1d2128 100%)`;
    }

    updateSliderBackground(0);

    steerSlider.addEventListener('input', (e) => {
        if (state.motionEnabled) {
            e.preventDefault();
            return;
        }
        state.steer = parseFloat(e.target.value);
        updateSliderBackground(state.steer);
        emitControl(false);
    });

    function resetSlider() {
        if (!state.motionEnabled) {
            state.steer = 0;
            steerSlider.value = 0;
            updateSliderBackground(0);
            emitControl(true);
        }
    }

    steerSlider.addEventListener('touchend', resetSlider);
    steerSlider.addEventListener('touchcancel', resetSlider);
    steerSlider.addEventListener('pointercancel', resetSlider);
    steerSlider.addEventListener('mouseup', resetSlider);
    steerSlider.addEventListener('mouseleave', resetSlider);

    // --- MediaPipe Hand Tracking Setup ---
    const cameraPreview = document.getElementById('camera-preview');
    const videoElement = document.querySelector('.input-video');
    const canvasElement = document.querySelector('.output-canvas');
    const canvasCtx = canvasElement.getContext('2d');

    let camera = null;
    let hands = null;
    let mediaPipePromise = null;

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
        if (typeof window.Hands !== 'undefined' && typeof window.Camera !== 'undefined') {
            return Promise.resolve();
        }
        if (!mediaPipePromise) {
            mediaPipePromise = Promise.all([
                loadScriptOnce('https://cdn.jsdelivr.net/npm/@mediapipe/camera_utils/camera_utils.js'),
                loadScriptOnce('https://cdn.jsdelivr.net/npm/@mediapipe/hands/hands.js'),
            ]).catch((err) => {
                mediaPipePromise = null;
                throw err;
            });
        }
        return mediaPipePromise;
    }

    async function toggleMotionMode(enable) {
        state.motionEnabled = enable;

        if (state.motionEnabled) {
            tabMotion.classList.add('active');
            tabSlider.classList.remove('active');
            cameraPreview.style.display = 'block';
            steerSlider.style.opacity = '0.4';
            steerSlider.style.pointerEvents = 'none';
            if (navigator.vibrate) navigator.vibrate(20);

            try {
                await ensureMediaPipeLoaded();
                if (state.motionEnabled) initMediaPipe();
            } catch (err) {
                console.error('MediaPipe load failed:', err);
                toggleMotionMode(false);
            }
        } else {
            tabSlider.classList.add('active');
            tabMotion.classList.remove('active');
            cameraPreview.style.display = 'none';

            if (camera) {
                camera.stop();
            }

            steerSlider.style.opacity = '1';
            steerSlider.style.pointerEvents = 'auto';
            resetSlider();
            canvasCtx.clearRect(0, 0, canvasElement.width, canvasElement.height);

            if (navigator.vibrate) navigator.vibrate(20);
        }
    }

    function initMediaPipe() {
        if (hands) {
            camera.start();
            return;
        }

        hands = new window.Hands({
            locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
        });

        hands.setOptions({
            maxNumHands: 2,
            modelComplexity: 0,
            minDetectionConfidence: 0.5,
            minTrackingConfidence: 0.5,
        });

        hands.onResults(onHandResults);

        camera = new window.Camera(videoElement, {
            onFrame: async () => {
                await hands.send({ image: videoElement });
            },
            width: 320,
            height: 240,
            facingMode: 'user',
        });

        camera.start();
    }

    function onHandResults(results) {
        if (!state.motionEnabled) return;

        canvasCtx.save();
        canvasCtx.clearRect(0, 0, canvasElement.width, canvasElement.height);
        canvasCtx.drawImage(results.image, 0, 0, canvasElement.width, canvasElement.height);

        if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
            for (const landmarks of results.multiHandLandmarks) {
                for (const point of landmarks) {
                    canvasCtx.beginPath();
                    canvasCtx.arc(point.x * canvasElement.width, point.y * canvasElement.height, 2, 0, 2 * Math.PI);
                    canvasCtx.fillStyle = '#10B981';
                    canvasCtx.fill();
                }
            }

            if (results.multiHandLandmarks.length >= 2) {
                const hand1 = results.multiHandLandmarks[0][9];
                const hand2 = results.multiHandLandmarks[1][9];
                const sortedHands = hand1.x < hand2.x ? [hand1, hand2] : [hand2, hand1];
                const leftHand = sortedHands[0];
                const rightHand = sortedHands[1];

                const dx = rightHand.x - leftHand.x;
                const dy = rightHand.y - leftHand.y;
                const steerValueRaw = (dy / Math.max(dx, 0.1)) * 15.0;
                state.steer = Math.max(-1, Math.min(1, steerValueRaw));
            } else {
                const landmarks = results.multiHandLandmarks[0];
                const x = landmarks[9].x;
                state.steer = Math.max(-1, Math.min(1, (x - 0.5) * 15.0));
            }
        } else {
            state.steer = 0;
        }
        canvasCtx.restore();

        steerSlider.value = state.steer;
        updateSliderBackground(state.steer);
        emitControl(false);
    }

    // --- Mode Toggle Setup ---
    const tabSlider = document.getElementById('tab-slider');
    const tabMotion = document.getElementById('tab-motion');

    tabMotion.addEventListener('click', () => {
        if (!state.motionEnabled) toggleMotionMode(true);
    });
    tabSlider.addEventListener('click', () => {
        if (state.motionEnabled) toggleMotionMode(false);
    });

    // --- Gear Buttons Setup ---
    const gearBtns = document.querySelectorAll('.gear-btn');

    function setGear(gearLevel) {
        state.gear = gearLevel;
        gearBtns.forEach((btn) => btn.classList.remove('active'));
        const activeBtn = document.querySelector(`.gear-btn[data-gear="${gearLevel}"]`);
        if (activeBtn) activeBtn.classList.add('active');
        emitControl(true);

        if (navigator.vibrate) {
            navigator.vibrate(20);
        }
    }

    setGear(0);

    gearBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            const gearVal = btn.getAttribute('data-gear');
            setGear(parseInt(gearVal, 10));
        });
    });
});
