const MAX_ROOM_STORAGE_BYTES = 100 * 1024 * 1024;
const HISTORY_PAGE_SIZE = 50;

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

    // 其余请求由静态资源（public/）处理
    if (env.STATIC) {
      let res = await env.STATIC.fetch(request);
      // 若静态资源对 / 或 /index.html 返回重定向，可能造成循环；改为内部请求 / 并返回 200 打破循环
      if (res.status >= 301 && res.status <= 308) {
        const loc = res.headers.get('Location');
        if (loc) {
          const locPath = new URL(loc, request.url).pathname;
          if (locPath === '/' || locPath === '/index.html' || locPath.endsWith('/')) {
            const rootReq = new Request(new URL('/', request.url), { method: 'GET', headers: request.headers });
            const rootRes = await env.STATIC.fetch(rootReq);
            if (rootRes.status === 200) return rootRes;
          }
        }
      }
      return res;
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
    this.clientMeta = new Map();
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
    this.clientMeta.set(webSocket, { lastMessageAt: 0, violations: 0 });

    if (this.messages.length > 0) {
      let slice = this.messages;
      let hasMore = false;
      if (this.messages.length > HISTORY_PAGE_SIZE) {
        slice = this.messages.slice(this.messages.length - HISTORY_PAGE_SIZE);
        hasMore = true;
      }

      const historyPayload = {
        type: 'history',
        messages: slice.map((m) => ({
          id: m.id,
          text: m.text,
          timestamp: m.timestamp
        })),
        hasMore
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

      if (!payload || typeof payload.type !== 'string') return;

      if (payload.type === 'load_more') {
        const { beforeId } = payload;
        if (typeof beforeId !== 'string') return;
        const beforeIndex = this.messages.findIndex((m) => m.id === beforeId);
        const end = beforeIndex === -1 ? 0 : beforeIndex;
        if (end <= 0) {
          try {
            webSocket.send(
              JSON.stringify({
                type: 'history_page',
                messages: [],
                hasMore: false
              })
            );
          } catch {
            // ignore
          }
          return;
        }
        const start = Math.max(0, end - HISTORY_PAGE_SIZE);
        const slice = this.messages.slice(start, end);
        const pagePayload = {
          type: 'history_page',
          messages: slice.map((m) => ({
            id: m.id,
            text: m.text,
            timestamp: m.timestamp
          })),
          hasMore: start > 0
        };
        try {
          webSocket.send(JSON.stringify(pagePayload));
        } catch {
          // ignore
        }
        return;
      }

      if (payload.type !== 'message') return;

      const now = Date.now();
      const meta = this.clientMeta.get(webSocket) || { lastMessageAt: 0, violations: 0 };
      const interval = now - meta.lastMessageAt;
      // 若两条消息间隔小于 700ms，视为刷屏，直接踢出
      if (meta.lastMessageAt && interval < 700) {
        const systemPayload = {
          type: 'system',
          text: '你发送消息过于频繁，已被系统移出当前聊天室。'
        };
        try {
          webSocket.send(JSON.stringify(systemPayload));
        } catch {
          // ignore
        }
        try {
          webSocket.close(4001, 'rate limited');
        } catch {
          // ignore
        }
        this.sockets.delete(webSocket);
        this.clientMeta.delete(webSocket);
        return;
      }
      meta.lastMessageAt = now;
      this.clientMeta.set(webSocket, meta);
      let { text } = payload;
      if (typeof text !== 'string') return;

      text = text.trim();
      if (!text) return;
      const isImageMessage = text.startsWith('__IMAGE__');
      if (!isImageMessage && text.length > 4000) {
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
      this.clientMeta.delete(webSocket);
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

