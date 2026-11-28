const db = require('../db');
const bcrypt = require('bcryptjs');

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
    res.setHeader('Cache-Control', 'no-store');

    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const { email, password } = parseBody(req.body);
    const rawEmail = typeof email === 'string' ? email.trim() : '';
    const normalizedEmail = rawEmail.toLowerCase();

    if (!normalizedEmail || !password || typeof password !== 'string') {
        return res.status(400).json({ error: 'Email and password are required' });
    }

    try {
        let result = await db.query(
            'SELECT id, name, email, password_hash FROM users WHERE email = $1',
            [normalizedEmail]
        );

        // Backwards compatibility for accounts created before email lowercase normalization
        if (result.rows.length === 0 && rawEmail && rawEmail !== normalizedEmail) {
            result = await db.query(
                'SELECT id, name, email, password_hash FROM users WHERE email = $1',
                [rawEmail]
            );
        }

        if (result.rows.length === 0) {
            return res.status(401).json({ error: 'Invalid email or password' });
        }

        const user = result.rows[0];
        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) {
            return res.status(401).json({ error: 'Invalid email or password' });
        }

        return res.status(200).json({
            user: { id: user.id, name: user.name, email: user.email },
        });
    } catch (error) {
        console.error('Signin error:', error);
        return res.status(500).json({ error: 'Internal server error' });
    }
};
