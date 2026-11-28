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

    const { name, email, password } = parseBody(req.body);
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanName = typeof name === 'string' ? name.trim().slice(0, 100) : '';

    if (!normalizedEmail || !password || typeof password !== 'string') {
        return res.status(400).json({ error: 'Email and password are required' });
    }
    if (!normalizedEmail.includes('@') || normalizedEmail.length > 255) {
        return res.status(400).json({ error: 'Please enter a valid email address' });
    }
    if (password.length > 128) {
        return res.status(400).json({ error: 'Password must be 128 characters or fewer' });
    }

    try {
        // Cost factor 8 balances security and JS bcrypt throughput for 500+ simultaneous signups
        const salt = await bcrypt.genSalt(8);
        const passwordHash = await bcrypt.hash(password, salt);

        // Single atomic query prevents race conditions and halves DB roundtrips
        const result = await db.query(
            `INSERT INTO users (name, email, password_hash)
             VALUES ($1, $2, $3)
             ON CONFLICT (email) DO NOTHING
             RETURNING id, name, email`,
            [cleanName || null, normalizedEmail, passwordHash]
        );

        if (result.rows.length === 0) {
            return res.status(409).json({ error: 'User already exists' });
        }

        return res.status(201).json({ user: result.rows[0] });
    } catch (error) {
        console.error('Signup error:', error);
        return res.status(500).json({ error: 'Internal server error' });
    }
};
