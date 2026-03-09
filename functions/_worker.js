const MAX_ROOM_STORAGE_BYTES = 100 * 1024 * 1024;

function jsonResponse(data, init = {}) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS'
  };
  return new Response(JSON.stringify(data), {
    ...init,
    headers: {
      ...headers,
      ...(init.headers || {})
    }
  });
}

function textResponse(text, init = {}) {
  const headers = {
    'content-type': 'text/plain; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS'
  };
  return new Response(text, {
    ...init,
    headers: {
      ...headers,
      ...(init.headers || {})
    }
  });
}

function generateRoomId() {
  const n = Math.floor(Math.random() * 900000) + 100000;
  return String(n);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'OPTIONS') {
      return textResponse('', { status: 204 });
    }

    if (pathname === '/api/create-room' && request.method === 'POST') {
      const roomId = generateRoomId();
      return jsonResponse({ roomId });
    }

    if (pathname.startsWith('/api/room/') && request.method === 'GET') {
      const roomId = pathname.split('/').pop() || '';
      if (/^\d{6}$/.test(roomId)) {
        return jsonResponse({ exists: true });
      }
      return jsonResponse({ exists: false }, { status: 404 });
    }

    if (pathname.startsWith('/ws/')) {
      const [, , roomId = ''] = pathname.split('/');
      if (!/^\d{6}$/.test(roomId)) {
        return textResponse('Invalid room id', { status: 400 });
      }

      const upgradeHeader = request.headers.get('Upgrade') || '';
      if (upgradeHeader.toLowerCase() !== 'websocket') {
        return textResponse('Expected WebSocket', { status: 426 });
      }

      const id = env.ROOM.idFromName(roomId);
      const stub = env.ROOM.get(id);
      return stub.fetch(request);
    }

    return textResponse('Not found', { status: 404 });
  }
};

export class Room {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sockets = new Set();
    this.messages = [];
    this.totalBytes = 0;
    this.encoder = new TextEncoder();
  }

  async fetch(request) {
    const upgradeHeader = request.headers.get('Upgrade') || '';
    if (upgradeHeader.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      await this.handleSession(server);
      return new Response(null, {
        status: 101,
        webSocket: client
      });
    }

    return new Response('Not found', { status: 404 });
  }

  async handleSession(webSocket) {
    webSocket.accept();
    this.sockets.add(webSocket);

    if (this.messages.length > 0) {
      const historyPayload = {
        type: 'history',
        messages: this.messages.map((m) => ({
          id: m.id,
          text: m.text,
          timestamp: m.timestamp
        }))
      };
      try {
        webSocket.send(JSON.stringify(historyPayload));
      } catch (e) {
        // ignore
      }
    }

    const onMessage = (event) => {
      if (typeof event.data !== 'string') return;
      let payload;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }

      if (!payload || payload.type !== 'message') return;
      let { text } = payload;
      if (typeof text !== 'string') return;

      text = text.trim();
      if (!text) return;
      if (text.length > 4000) {
        text = text.slice(0, 4000);
      }

      const bytes = this.encoder.encode(text).byteLength;

      while (this.messages.length > 0 && this.totalBytes + bytes > MAX_ROOM_STORAGE_BYTES) {
        const old = this.messages.shift();
        this.totalBytes -= old.bytes;
      }

      if (this.totalBytes + bytes > MAX_ROOM_STORAGE_BYTES) {
        const systemPayload = {
          type: 'system',
          text: '当前聊天室已达容量上限，暂时无法发送更多内容。'
        };
        try {
          webSocket.send(JSON.stringify(systemPayload));
        } catch {
          // ignore
        }
        return;
      }

      const message = {
        id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
        text,
        timestamp: Date.now(),
        bytes
      };

      this.messages.push(message);
      this.totalBytes += bytes;

      const broadcastPayload = {
        type: 'message',
        id: message.id,
        text: message.text,
        timestamp: message.timestamp
      };
      const data = JSON.stringify(broadcastPayload);

      for (const ws of this.sockets) {
        try {
          ws.send(data);
        } catch {
          // ignore
        }
      }
    };

    const cleanup = async () => {
      this.sockets.delete(webSocket);
      if (this.sockets.size === 0) {
        this.messages = [];
        this.totalBytes = 0;
        try {
          await this.state.storage.deleteAll();
        } catch {
          // ignore
        }
      }
    };

    webSocket.addEventListener('message', onMessage);
    webSocket.addEventListener('close', cleanup);
    webSocket.addEventListener('error', cleanup);
  }
}

