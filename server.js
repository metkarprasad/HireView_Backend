// server.js - Updated with Socket.io integration
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server: SocketIOServer } = require('socket.io');
const connectDB = require('./src/config/db');
const errorHandler = require('./src/middleware/error');

// Connect to Database
connectDB();

const app = express();

// Body Parser
app.use(express.json());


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
require('./src/socket/socketHandler')(io);

// Start background reminder scheduler
const { startReminderScheduler } = require('./services/scheduler');
const { buildCorsOriginValidator, parseCorsOrigins } = require('./src/helpers/security');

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
