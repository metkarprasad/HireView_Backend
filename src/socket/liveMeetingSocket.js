const jwt = require('jsonwebtoken');
const LiveInterview = require('../models/LiveInterview');
const User = require('../models/User');
const MeetingMessage = require('../models/MeetingMessage');
const MeetingParticipant = require('../models/MeetingParticipant');
const { verifyTokenHash } = require('../utils/meetingToken');

const rooms = new Map();
let liveMeetingNsp = null;

const endLiveMeetingRoom = (meetingId, message = 'The host has ended the interview for everyone.') => {
  if (!meetingId) return { emitted: false, reason: 'no_meeting_id' };
  const room = rooms.get(meetingId);
  if (!liveMeetingNsp) {
    if (room) rooms.delete(meetingId);
    return { emitted: false, reason: 'no_nsp' };
  }
  const roomKey = `meeting:${meetingId}`;
  const waitingKey = `waiting:${meetingId}`;
  const activeCount = liveMeetingNsp.adapter?.rooms?.get(roomKey)?.size || 0;
  const waitingCount = liveMeetingNsp.adapter?.rooms?.get(waitingKey)?.size || 0;
  liveMeetingNsp.to(roomKey).emit('meeting:ended', { message });
  liveMeetingNsp.to(waitingKey).emit('meeting:ended', {
    message: 'The host has ended the interview.',
  });
  if (room) {
    rooms.delete(meetingId);
  }
  return { emitted: true, activeCount, waitingCount };
};

const getOrCreateRoom = (meetingId, interview) => {
  if (!rooms.has(meetingId)) {
    rooms.set(meetingId, {
      meetingId,
      interviewId: interview._id,
      locked: false,
      startedAt: interview.startedAt || null,
      activeParticipants: new Map(),
      waitingParticipants: new Map(),
    });
  }
  return rooms.get(meetingId);
};

const cleanupRoomIfEmpty = (meetingId) => {
  const room = rooms.get(meetingId);
  if (room && room.activeParticipants.size === 0 && room.waitingParticipants.size === 0) {
    rooms.delete(meetingId);
  }
};

const serializeActiveList = (room) => Array.from(room.activeParticipants.values());
const serializeWaitingList = (room) => Array.from(room.waitingParticipants.values());

const emitWaitingListToHosts = (nsp, room) => {
  const waitingList = serializeWaitingList(room);
  for (const participant of room.activeParticipants.values()) {
    if (participant.isHost) {
      nsp.to(participant.socketId).emit('meeting:waiting-list-updated', { waitingList });
    }
  }
};

module.exports = (io) => {
  const nsp = io.of('/live-meeting');
  liveMeetingNsp = nsp;

  // Authenticate socket connection (supports JWT host/user or invite meetingToken)
  nsp.use(async (socket, next) => {
    try {
      const { meetingId, meetingToken, authToken, displayName } = socket.handshake.auth || {};
      if (!meetingId) {
        return next(new Error('Meeting ID is required'));
      }

      const interview = await LiveInterview.findOne({ meetingId }).select('+invitationTokenHash');
      if (!interview) {
        return next(new Error('Meeting not found'));
      }

      if (interview.status === 'cancelled') {
        return next(new Error('This meeting has been cancelled'));
      }
      if (interview.status === 'completed') {
        return next(new Error('This meeting has already ended'));
      }

      let authUser = null;
      if (authToken) {
        try {
          const decoded = jwt.verify(authToken, process.env.JWT_SECRET);
          authUser = await User.findById(decoded.id);
        } catch {
          authUser = null;
        }
      }

      const isHost = Boolean(
        authUser &&
          (String(interview.createdBy) === String(authUser._id) ||
            String(interview.host?.userId) === String(authUser._id) ||
            interview.host?.email === String(authUser.email || '').toLowerCase())
      );

      const tokenValid = meetingToken
        ? verifyTokenHash(meetingToken, interview.invitationTokenHash)
        : false;
      const accessLevel = interview.accessSettings?.accessLevel || 'invite_only';

      if (meetingToken && !tokenValid) {
        return next(new Error('Invalid meeting invitation token'));
      }
      if (accessLevel === 'authenticated_only' && !authUser) {
        return next(new Error('Authentication required for this meeting'));
      }
      if (accessLevel === 'invite_only' && !isHost && !tokenValid) {
        return next(new Error('Valid invitation token required'));
      }
      if (!interview.accessSettings?.allowGuests && !authUser) {
        return next(new Error('Guest access is disabled for this meeting'));
      }

      const resolvedName =
        String(displayName || '').trim() ||
        authUser?.username ||
        (isHost ? interview.host?.name : 'Guest Participant');

      socket.meetingAuth = {
        meetingId,
        interviewId: interview._id,
        isHost,
        role: isHost ? 'host' : 'participant',
        userId: authUser?._id || null,
        guestId: authUser ? '' : `guest-${socket.id}`,
        displayName: resolvedName,
        email: authUser?.email || (isHost ? interview.host?.email : ''),
      };

      return next();
    } catch (err) {
      return next(new Error(err.message || 'Meeting socket authentication failed'));
    }
  });

  const admitSocketToRoom = async (socket, interview, room, mediaPrefs = {}) => {
    const { meetingId, interviewId, isHost, role, userId, guestId, displayName, email } =
      socket.meetingAuth;

    // Update interview status to live on first participant/host entry
    if (interview.status === 'upcoming') {
      interview.status = 'live';
      if (!interview.startedAt) {
        interview.startedAt = new Date();
      }
      await interview.save();
    }
    if (!room.startedAt) {
      room.startedAt = interview.startedAt || new Date();
    }

    const participantRecord = await MeetingParticipant.create({
      interviewId,
      meetingId,
      userId,
      guestId,
      displayName: String(mediaPrefs.displayName || displayName).trim() || displayName,
      email,
      role,
      joinedAt: new Date(),
      connectionStatus: 'connected',
    });

    const participantState = {
      socketId: socket.id,
      participantRecordId: participantRecord._id,
      displayName: participantRecord.displayName,
      email,
      role,
      isHost,
      micMuted: Boolean(mediaPrefs.micMuted),
      camOff: Boolean(mediaPrefs.camOff),
      screenSharing: false,
      handRaised: false,
      joinedAt: participantRecord.joinedAt,
    };

    room.waitingParticipants.delete(socket.id);
    room.activeParticipants.set(socket.id, participantState);
    socket.join(`meeting:${meetingId}`);

    const chatDocs = await MeetingMessage.find({ meetingId })
      .sort({ timestamp: 1 })
      .limit(100);

    const chatHistory = chatDocs.map((m) => ({
      id: m._id,
      senderId: m.senderId,
      senderName: m.senderName,
      senderRole: m.senderRole,
      message: m.message,
      timestamp: m.timestamp,
    }));

    socket.emit('meeting:joined', {
      self: participantState,
      participants: serializeActiveList(room),
      waitingList: isHost ? serializeWaitingList(room) : [],
      chatHistory,
      locked: room.locked,
      startedAt: room.startedAt,
    });

    socket.to(`meeting:${meetingId}`).emit('meeting:participant-joined', {
      participant: participantState,
    });

    if (isHost) {
      emitWaitingListToHosts(nsp, room);
    }
  };

  nsp.on('connection', (socket) => {
    const { meetingId, isHost } = socket.meetingAuth;

    socket.on('meeting:join-request', async (payload = {}) => {
      try {
        const interview = await LiveInterview.findOne({ meetingId });
        if (!interview || interview.status === 'cancelled' || interview.status === 'completed') {
          socket.emit('meeting:error', {
            code: 'MEETING_UNAVAILABLE',
            message: 'This meeting is no longer active.',
          });
          return;
        }

        const room = getOrCreateRoom(meetingId, interview);
        const requestedName = String(payload.displayName || '').trim();
        if (requestedName) {
          socket.meetingAuth.displayName = requestedName;
        }

        if (room.locked && !isHost) {
          socket.emit('meeting:error', {
            code: 'MEETING_LOCKED',
            message: 'This meeting has been locked by the host.',
          });
          return;
        }

        const hostPresent = Array.from(room.activeParticipants.values()).some((p) => p.isHost);
        const waitingRoomEnabled = interview.accessSettings?.waitingRoomEnabled !== false;
        const allowJoinBeforeHost = Boolean(interview.accessSettings?.allowJoinBeforeHost);

        const mustWait = !isHost && (waitingRoomEnabled || (!allowJoinBeforeHost && !hostPresent));

        if (mustWait) {
          const waitingEntry = {
            socketId: socket.id,
            displayName: socket.meetingAuth.displayName,
            email: socket.meetingAuth.email,
            role: socket.meetingAuth.role,
            micMuted: Boolean(payload.micMuted),
            camOff: Boolean(payload.camOff),
            requestedAt: new Date(),
          };

          room.waitingParticipants.set(socket.id, waitingEntry);
          socket.join(`waiting:${meetingId}`);

          socket.emit('meeting:waiting-room', {
            reason: !hostPresent && !allowJoinBeforeHost ? 'waiting_for_host' : 'waiting_for_approval',
            message: !hostPresent && !allowJoinBeforeHost
              ? 'Waiting for the host to start the interview...'
              : 'You are in the waiting room. The host will admit you shortly.',
          });

          emitWaitingListToHosts(nsp, room);
          return;
        }

        await admitSocketToRoom(socket, interview, room, payload);
      } catch (err) {
        console.error('[LIVE MEETING] join-request error:', err.message);
        socket.emit('meeting:error', {
          code: 'JOIN_FAILED',
          message: 'Unable to join the live meeting right now.',
        });
      }
    });

    socket.on('meeting:admit-participant', async ({ targetSocketId } = {}) => {
      if (!isHost || !targetSocketId) return;
      const room = rooms.get(meetingId);
      if (!room) return;

      const waitingEntry = room.waitingParticipants.get(targetSocketId);
      const targetSocket = nsp.sockets.get(targetSocketId);
      if (!waitingEntry || !targetSocket) return;

      try {
        const interview = await LiveInterview.findOne({ meetingId });
        if (!interview) return;

        targetSocket.leave(`waiting:${meetingId}`);
        targetSocket.emit('meeting:admitted', { meetingId });
        await admitSocketToRoom(targetSocket, interview, room, {
          displayName: waitingEntry.displayName,
          micMuted: waitingEntry.micMuted,
          camOff: waitingEntry.camOff,
        });
        emitWaitingListToHosts(nsp, room);
      } catch (err) {
        console.error('[LIVE MEETING] admit error:', err.message);
      }
    });

    socket.on('meeting:reject-participant', ({ targetSocketId, reason } = {}) => {
      if (!isHost || !targetSocketId) return;
      const room = rooms.get(meetingId);
      if (!room) return;

      if (room.waitingParticipants.has(targetSocketId)) {
        room.waitingParticipants.delete(targetSocketId);
        const targetSocket = nsp.sockets.get(targetSocketId);
        if (targetSocket) {
          targetSocket.emit('meeting:rejected', {
            message: reason || 'The host declined your request to join.',
          });
          targetSocket.disconnect(true);
        }
        emitWaitingListToHosts(nsp, room);
      }
    });

    socket.on('meeting:remove-participant', async ({ targetSocketId } = {}) => {
      if (!isHost || !targetSocketId || targetSocketId === socket.id) return;
      const room = rooms.get(meetingId);
      if (!room) return;

      const removed = room.activeParticipants.get(targetSocketId);
      if (!removed) return;

      room.activeParticipants.delete(targetSocketId);
      if (removed.participantRecordId) {
        await MeetingParticipant.findByIdAndUpdate(removed.participantRecordId, {
          leftAt: new Date(),
          connectionStatus: 'removed',
        });
      }

      const targetSocket = nsp.sockets.get(targetSocketId);
      if (targetSocket) {
        targetSocket.emit('meeting:removed', {
          message: 'You were removed from the meeting by the host.',
        });
        targetSocket.leave(`meeting:${meetingId}`);
        targetSocket.disconnect(true);
      }

      nsp.to(`meeting:${meetingId}`).emit('meeting:participant-left', {
        socketId: targetSocketId,
      });
    });

    socket.on('meeting:mute-participant', ({ targetSocketId } = {}) => {
      if (!isHost || !targetSocketId) return;
      const room = rooms.get(meetingId);
      if (!room || !room.activeParticipants.has(targetSocketId)) return;

      const target = room.activeParticipants.get(targetSocketId);
      target.micMuted = true;
      nsp.to(targetSocketId).emit('meeting:force-mute', { byHost: true });
      nsp.to(`meeting:${meetingId}`).emit('meeting:participant-updated', {
        socketId: targetSocketId,
        updates: { micMuted: true },
      });
    });

    socket.on('meeting:toggle-lock', ({ locked } = {}) => {
      if (!isHost) return;
      const room = rooms.get(meetingId);
      if (!room) return;
      room.locked = Boolean(locked);
      nsp.to(`meeting:${meetingId}`).emit('meeting:lock-changed', { locked: room.locked });
    });

    socket.on('meeting:media-state', (updates = {}) => {
      const room = rooms.get(meetingId);
      if (!room) return;
      const participant = room.activeParticipants.get(socket.id);
      if (!participant) return;

      if (typeof updates.micMuted === 'boolean') participant.micMuted = updates.micMuted;
      if (typeof updates.camOff === 'boolean') participant.camOff = updates.camOff;
      if (typeof updates.screenSharing === 'boolean') participant.screenSharing = updates.screenSharing;

      socket.to(`meeting:${meetingId}`).emit('meeting:participant-updated', {
        socketId: socket.id,
        updates: {
          micMuted: participant.micMuted,
          camOff: participant.camOff,
          screenSharing: participant.screenSharing,
        },
      });
    });

    socket.on('meeting:raise-hand', ({ raised } = {}) => {
      const room = rooms.get(meetingId);
      if (!room) return;
      const participant = room.activeParticipants.get(socket.id);
      if (!participant) return;

      participant.handRaised = Boolean(raised);
      nsp.to(`meeting:${meetingId}`).emit('meeting:participant-updated', {
        socketId: socket.id,
        updates: { handRaised: participant.handRaised },
      });
    });

    socket.on('meeting:reaction', ({ emoji } = {}) => {
      const room = rooms.get(meetingId);
      if (!room || !emoji) return;
      const participant = room.activeParticipants.get(socket.id);
      if (!participant) return;

      nsp.to(`meeting:${meetingId}`).emit('meeting:reaction', {
        id: `${socket.id}-${Date.now()}`,
        socketId: socket.id,
        displayName: participant.displayName,
        emoji: String(emoji).slice(0, 8),
      });
    });

    socket.on('meeting:chat-send', async ({ message } = {}) => {
      const room = rooms.get(meetingId);
      if (!room) return;
      const participant = room.activeParticipants.get(socket.id);
      if (!participant) return;

      const cleanText = String(message || '').trim();
      if (!cleanText) return;

      try {
        const saved = await MeetingMessage.create({
          interviewId: room.interviewId,
          meetingId,
          senderId: socket.id,
          senderName: participant.displayName,
          senderEmail: participant.email || '',
          senderRole: participant.role,
          message: cleanText.slice(0, 2000),
          timestamp: new Date(),
        });

        nsp.to(`meeting:${meetingId}`).emit('meeting:chat-message', {
          id: saved._id,
          senderId: socket.id,
          senderName: saved.senderName,
          senderRole: saved.senderRole,
          message: saved.message,
          timestamp: saved.timestamp,
        });
      } catch (err) {
        console.error('[LIVE MEETING] chat-send error:', err.message);
      }
    });

    // WebRTC Signaling Relay (only between active participants in the same room)
    socket.on('webrtc:offer', ({ targetSocketId, sdp } = {}) => {
      const room = rooms.get(meetingId);
      if (!room || !targetSocketId || !sdp) return;
      if (!room.activeParticipants.has(socket.id) || !room.activeParticipants.has(targetSocketId)) return;

      nsp.to(targetSocketId).emit('webrtc:offer', {
        fromSocketId: socket.id,
        sdp,
        participant: room.activeParticipants.get(socket.id),
      });
    });

    socket.on('webrtc:answer', ({ targetSocketId, sdp } = {}) => {
      const room = rooms.get(meetingId);
      if (!room || !targetSocketId || !sdp) return;
      if (!room.activeParticipants.has(socket.id) || !room.activeParticipants.has(targetSocketId)) return;

      nsp.to(targetSocketId).emit('webrtc:answer', {
        fromSocketId: socket.id,
        sdp,
      });
    });

    socket.on('webrtc:ice-candidate', ({ targetSocketId, candidate } = {}) => {
      const room = rooms.get(meetingId);
      if (!room || !targetSocketId || !candidate) return;
      if (!room.activeParticipants.has(socket.id) || !room.activeParticipants.has(targetSocketId)) return;

      nsp.to(targetSocketId).emit('webrtc:ice-candidate', {
        fromSocketId: socket.id,
        candidate,
      });
    });

    const handleLeaveOrDisconnect = async () => {
      const room = rooms.get(meetingId);
      if (!room) return;

      if (room.waitingParticipants.has(socket.id)) {
        room.waitingParticipants.delete(socket.id);
        emitWaitingListToHosts(nsp, room);
      }

      const active = room.activeParticipants.get(socket.id);
      if (active) {
        room.activeParticipants.delete(socket.id);
        if (active.participantRecordId) {
          try {
            await MeetingParticipant.findByIdAndUpdate(active.participantRecordId, {
              leftAt: new Date(),
              connectionStatus: 'left',
            });
          } catch (err) {
            console.warn('[LIVE MEETING] attendance update error:', err.message);
          }
        }
        socket.to(`meeting:${meetingId}`).emit('meeting:participant-left', {
          socketId: socket.id,
        });
      }

      cleanupRoomIfEmpty(meetingId);
    };

    socket.on('meeting:leave', handleLeaveOrDisconnect);
    socket.on('disconnect', handleLeaveOrDisconnect);

    socket.on('meeting:end', async (ack) => {
      if (!isHost) {
        const msg = 'Only the host can end the meeting for everyone.';
        socket.emit('meeting:error', { code: 'HOST_ONLY', message: msg });
        if (typeof ack === 'function') ack({ ok: false, message: msg });
        return;
      }
      const room = rooms.get(meetingId);

      try {
        await LiveInterview.findOneAndUpdate(
          { meetingId },
          { status: 'completed', endedAt: new Date() }
        );
        await MeetingParticipant.updateMany(
          { meetingId, leftAt: { $exists: false } },
          { leftAt: new Date(), connectionStatus: 'left' }
        );
      } catch (err) {
        console.error('[LIVE MEETING] end meeting persistence error:', err.message);
        if (typeof ack === 'function') ack({ ok: false, message: err.message || 'Failed to end meeting.' });
        return;
      }

      const endPayload = {
        message: 'The host has ended the interview for everyone.',
      };
      nsp.to(`meeting:${meetingId}`).emit('meeting:ended', endPayload);
      nsp.to(`waiting:${meetingId}`).emit('meeting:ended', {
        message: 'The host has ended the interview.',
      });
      socket.emit('meeting:ended', endPayload);

      if (room) {
        rooms.delete(meetingId);
      }

      if (typeof ack === 'function') ack({ ok: true });
    });
  });
};

module.exports.endLiveMeetingRoom = endLiveMeetingRoom;
