const db = require('./db');

function parseBody(body) {
    if (!body) return {};
    if (typeof body === 'string') {
        try {
            return JSON.parse(body);
        } catch {
            return {};
        }
    }
    return body;
}

module.exports = async (req, res) => {
    if (req.method === 'GET') {
        try {
            const result = await db.query(
                `SELECT driver_name AS name, best_distance AS "bestDistance", top_speed AS "topSpeed", updated_at AS "updatedAt"
                 FROM leaderboard
                 ORDER BY best_distance DESC
                 LIMIT 20`
            );
            // Edge-cached for 5s so 500+ players share a single DB read every 5 seconds
            res.setHeader('Cache-Control', 'public, s-maxage=5, stale-while-revalidate=15');
            return res.status(200).json({ leaderboard: result.rows });
        } catch (error) {
            console.error('Leaderboard GET error:', error);
            return res.status(500).json({ error: 'Failed to load leaderboard' });
        }
    }

    if (req.method === 'POST') {
        res.setHeader('Cache-Control', 'no-store');
        const { userId, guestId, name, distance, topSpeed } = parseBody(req.body);
        const distNum = Number(distance);
        const speedNum = Number(topSpeed || 0);

        if (!Number.isFinite(distNum) || distNum < 10 || distNum > 10_000_000) {
            return res.status(400).json({ error: 'Invalid distance' });
        }

        const cleanName = typeof name === 'string' && name.trim()
            ? name.trim().slice(0, 40)
            : 'Guest Driver';
        const fallbackGuestId = `anon-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const driverKey = userId
            ? `user:${String(userId).slice(0, 40)}`
            : `guest:${String(guestId || fallbackGuestId).slice(0, 48)}`;

        const cleanDist = Math.round(distNum);
        const cleanSpeed = Number.isFinite(speedNum)
            ? Math.max(0, Math.min(500, Math.round(speedNum)))
            : 0;

        try {
            const result = await db.query(
                `INSERT INTO leaderboard (driver_key, driver_name, best_distance, top_speed)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (driver_key) DO UPDATE SET
                   driver_name = EXCLUDED.driver_name,
                   best_distance = GREATEST(leaderboard.best_distance, EXCLUDED.best_distance),
                   top_speed = GREATEST(leaderboard.top_speed, EXCLUDED.top_speed),
                   updated_at = CURRENT_TIMESTAMP
                 RETURNING driver_name AS name, best_distance AS "bestDistance", top_speed AS "topSpeed"`,
                [driverKey, cleanName, cleanDist, cleanSpeed]
            );
            return res.status(200).json({ entry: result.rows[0] });
        } catch (error) {
            console.error('Leaderboard POST error:', error);
            return res.status(500).json({ error: 'Failed to save score' });
        }
    }

    return res.status(405).json({ error: 'Method not allowed' });
};
