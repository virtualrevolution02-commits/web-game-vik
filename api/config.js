module.exports = (req, res) => {
    if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const realtimeUrl = (process.env.REALTIME_SERVER_URL || '')
        .trim()
        .replace(/\/+$/, '');

    // Edge-cached for 60s so 500+ concurrent clients don't invoke serverless functions repeatedly
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    return res.status(200).json({
        realtimeUrl,
        mode: realtimeUrl ? 'socketio' : 'peerjs',
    });
};
