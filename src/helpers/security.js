export const normalizeOrigin = (value) => {
    const trimmed = String(value || '').trim().replace(/^['"]|['"]$/g, '');
    if (!trimmed) return '';
    if (trimmed === '*') return '*';
    try {
        return new URL(trimmed).origin;
    } catch {
        return trimmed.replace(/\/+$/, '');
    }
};



 export const parseCorsOrigins = (...envValues) => {
    const origins = new Set();

    for (const raw of envValues) {
        if (!raw) continue;
        const cleaned = String(raw).trim().replace(/^\[|\]$/g, '');
        for (const item of cleaned.split(',')) {
            const normalized = normalizeOrigin(item);
            if (normalized) {
                origins.add(normalized);
            }
        }
    }

    if (origins.size === 0) {
        origins.add('http://localhost:5173');
    }

    return Array.from(origins);
};


export const buildCorsOriginValidator = (allowedOrigins) => (origin, callback) => {
    // Allow requests without an Origin header (e.g., server-to-server, curl, health checks)
    if (!origin || allowedOrigins.includes('*')) {
        return callback(null, true);
    }

    const normalizedOrigin = normalizeOrigin(origin);
    if (allowedOrigins.includes(normalizedOrigin)) {
        return callback(null, true);
    }

    const err = new Error(`CORS policy blocked origin: ${origin}`);
    err.statusCode = 403;
    return callback(err);
};