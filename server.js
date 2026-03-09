const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

const PORT = process.env.PORT || 3000;

app.disable('x-powered-by');
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// 每个聊天室最大存储 100MB 文本数据（按 UTF-8 字节长度近似）
const MAX_ROOM_STORAGE_BYTES = 100 * 1024 * 1024;

/**
 * rooms 结构：
 * roomId: {
 *   messages: [{ id, text, timestamp, bytes }],
 *   totalBytes: number,
 *   participants: Set<socketId>
 * }
 */
const rooms = new Map();

function generateRoomId() {
  // 生成 6 位随机数字（100000-999999）
  const n = Math.floor(Math.random() * 900000) + 100000;
  return String(n);
}

function createRoom() {
  let roomId;
  do {
    roomId = generateRoomId();
  } while (rooms.has(roomId));

  rooms.set(roomId, {
    messages: [],
    totalBytes: 0,
    participants: new Set()
  });

  return roomId;
}

// 创建聊天室，返回 6 位数字房间号
app.post('/api/create-room', (req, res) => {
  const roomId = createRoom();
  res.json({ roomId });
});

// 简单房间存在性检查（用于前端友好提示）
app.get('/api/room/:roomId', (req, res) => {
  const roomId = req.params.roomId;
  if (typeof roomId === 'string' && /^\d{6}$/.test(roomId) && rooms.has(roomId)) {
    res.json({ exists: true });
  } else {
    res.status(404).json({ exists: false });
  }
});

io.on('connection', (socket) => {
  // 使用不可逆哈希对 IP 做一次混淆，但不持久化，也不与用户身份绑定
  const rawIp = socket.handshake.address || '';
  const salt = process.env.IP_SALT || crypto.randomBytes(16).toString('hex');
  const obfuscatedIp = crypto
    .createHash('sha256')
    .update(rawIp + salt)
    .digest('hex');

  // 只在当前连接生命周期内保存一次匿名 ID，断开后即被 GC 清除
  socket.data.anonId = obfuscatedIp.slice(0, 32);
  socket.data.roomId = null;

  socket.on('joinRoom', (payload, callback) => {
    const roomId = payload && payload.roomId;

    if (typeof roomId !== 'string' || !/^\d{6}$/.test(roomId)) {
      if (callback) callback({ ok: false, error: 'INVALID_ROOM_ID' });
      return;
    }

    const room = rooms.get(roomId);
    if (!room) {
      if (callback) callback({ ok: false, error: 'ROOM_NOT_FOUND' });
      return;
    }

    if (socket.data.roomId && socket.data.roomId !== roomId) {
      socket.leave(socket.data.roomId);
      const oldRoom = rooms.get(socket.data.roomId);
      if (oldRoom) {
        oldRoom.participants.delete(socket.id);
        if (oldRoom.participants.size === 0) {
          rooms.delete(socket.data.roomId);
        }
      }
    }

    socket.join(roomId);
    socket.data.roomId = roomId;
    room.participants.add(socket.id);

    const history = room.messages.map((m) => ({
      id: m.id,
      text: m.text,
      timestamp: m.timestamp
    }));

    if (callback) {
      callback({ ok: true, roomId, history });
    }
  });

  socket.on('sendMessage', (payload, callback) => {
    const roomId = socket.data.roomId;
    if (!roomId) {
      if (callback) callback({ ok: false, error: 'NOT_IN_ROOM' });
      return;
    }

    const room = rooms.get(roomId);
    if (!room) {
      if (callback) callback({ ok: false, error: 'ROOM_NOT_FOUND' });
      return;
    }

    let text = payload && payload.text;
    if (typeof text !== 'string') {
      if (callback) callback({ ok: false, error: 'INVALID_MESSAGE' });
      return;
    }

    text = text.trim();
    if (!text) {
      if (callback) callback({ ok: false, error: 'EMPTY_MESSAGE' });
      return;
    }

    // 限制单条消息长度，避免恶意超长内容
    if (text.length > 4000) {
      text = text.slice(0, 4000);
    }

    const bytes = Buffer.byteLength(text, 'utf8');

    // 为保持总数据量 < 100MB，如有必要先删掉最旧的消息
    while (room.messages.length > 0 && room.totalBytes + bytes > MAX_ROOM_STORAGE_BYTES) {
      const old = room.messages.shift();
      room.totalBytes -= old.bytes;
    }

    // 若单条消息本身就超过上限，或即使清空也无法再加入，则拒绝
    if (room.totalBytes + bytes > MAX_ROOM_STORAGE_BYTES) {
      if (callback) callback({ ok: false, error: 'ROOM_STORAGE_LIMIT_REACHED' });
      socket.emit('systemMessage', '当前聊天室已达容量上限，暂时无法发送更多内容。');
      return;
    }

    const message = {
      id: crypto.randomUUID(),
      text,
      timestamp: Date.now(),
      bytes
    };

    room.messages.push(message);
    room.totalBytes += bytes;

    // 群发给房间内所有用户，不带任何用户名或身份信息
    io.to(roomId).emit('newMessage', {
      id: message.id,
      text: message.text,
      timestamp: message.timestamp
    });

    if (callback) callback({ ok: true });
  });

  socket.on('leaveRoom', () => {
    const roomId = socket.data.roomId;
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (room) {
      room.participants.delete(socket.id);
      socket.leave(roomId);

      if (room.participants.size === 0) {
        rooms.delete(roomId);
      }
    }

    socket.data.roomId = null;
  });

  socket.on('disconnect', () => {
    const roomId = socket.data.roomId;
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (room) {
      room.participants.delete(socket.id);

      if (room.participants.size === 0) {
        rooms.delete(roomId);
      }
    }

    socket.data.roomId = null;
  });
});

server.listen(PORT, () => {
  console.log(`FREE CHAT server listening on http://localhost:${PORT}`);
});

