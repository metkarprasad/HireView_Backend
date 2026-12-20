// server.js - Updated with Socket.io integration
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });
const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server: SocketIOServer } = require('socket.io');
 const connectDB = require('./src/config/db');
const errorHandler = require('./src/middleware/error');
const { parseCorsOrigins } = require('./src/helpers/security');
const { startReminderScheduler } = require('./src/services/scheduler');

// Connect to Database
connectDB()

const app = express();
app.use(express.json());

const normalizeOrigin = (value) => {
    const trimmed = String(value || '').trim().replace(/^['"]|['"]$/g, '');
    if (!trimmed) return '';
    if (trimmed === '*') return '*';
    try {
        return new URL(trimmed).origin;
    } catch {
        return trimmed.replace(/\/+$/, '');
    }
};



const buildCorsOriginValidator = (allowedOrigins) => (origin, callback) => {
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

const corsAllowedOrigins = parseCorsOrigins(
    process.env.CORS_ORIGIN || process.env.cors_origin,
    process.env.FRONTEND_URL
);

const socketAllowedOrigins = parseCorsOrigins(
    process.env.SOCKET_IO_CORS_ORIGIN,
    process.env.CORS_ORIGIN || process.env.cors_origin,
    process.env.FRONTEND_URL
);

// Enable CORS for REST endpoints
app.use(cors({
    origin: buildCorsOriginValidator(corsAllowedOrigins),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true,
}));

// Mount Routes
app.use('/api/auth', require('./src/routes/authRoutes'));
app.use('/api/interviews', require('./src/routes/interviewRoutes'));
app.use('/api/recordings', require('./src/routes/recordingRoutes'));
app.use('/api/v1/live-interview', require('./src/routes/liveInterviewRoutes'));

// Root path handler
app.get('/', (req, res) => {
    res.send('HireView AI Interview Platform API is running...');
});
app.get('/health', (req, res) => {
    res.send('HireView AI Interview Platform API is healthy and running...');
});

// Centralized Error Handler
app.use(errorHandler);

const PORT = process.env.PORT || 5000;

// Initialize HTTP server and Socket.io
const httpServer = http.createServer(app);
const io = new SocketIOServer(httpServer, {
    cors: {
        origin: buildCorsOriginValidator(socketAllowedOrigins),
        methods: ['GET', 'POST', 'PUT', 'DELETE'],
        credentials: true,
    }
});

// Load socket handlers (will register events)
const { setIo } = require('./src/services/socketService');
app.set('io', io);
setIo(io);
require('./src/socket/socketHandler')(io);
require('./src/socket/liveMeetingSocket')(io);

// Start background reminder scheduler

// const { parseCorsOrigins } = require('./src/helpers/security');

httpServer.listen(PORT, () => {
    console.log(`Server running in ${process.env.NODE_ENV || 'development'} mode on port ${PORT}`);
    // Start background reminders scheduler
    startReminderScheduler();
});

// Export io for other modules if needed
module.exports = { io };

// Handle unhandled promise rejections
process.on('unhandledRejection', (err, promise) => {
    console.log(`Error: ${err.message}`);
    // Close server & exit process
    httpServer.close(() => process.exit(1));
});
