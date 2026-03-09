(() => {
  const landingPage = document.getElementById('landing-page');
  const chatPage = document.getElementById('chat-page');
  const landingMessage = document.getElementById('landing-message');

  const createRoomBtn = document.getElementById('create-room-btn');
  const joinRoomInput = document.getElementById('join-room-input');
  const joinRoomBtn = document.getElementById('join-room-btn');

  const leaveRoomBtn = document.getElementById('leave-room-btn');
  const chatRoomIdEl = document.getElementById('chat-room-id');
  const messagesEl = document.getElementById('messages');
  const messageInput = document.getElementById('message-input');
  const sendBtn = document.getElementById('send-btn');
  const imageInput = document.getElementById('image-input');
  const uploadImageBtn = document.getElementById('upload-image-btn');

  let socket = null;
  let currentRoomId = null;
  let isJoiningOrCreating = false;
  let loadedMessages = [];
  let hasMoreHistory = false;
  let isLoadingMore = false;

  function setLandingMessage(text, type = '') {
    landingMessage.textContent = text || '';
    landingMessage.classList.remove('error', 'success');
    if (type) landingMessage.classList.add(type);
  }

  function scrollMessagesToBottom() {
    requestAnimationFrame(() => {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    });
  }

  function formatTime(ts) {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  function appendMessage(text, timestamp) {
    const row = document.createElement('div');
    row.className = 'fc-message-row';

    const bubble = document.createElement('div');
    bubble.className = 'fc-message-bubble';
    if (typeof text === 'string' && text.startsWith('__IMAGE__')) {
      const dataUrl = text.slice('__IMAGE__'.length);
      const img = document.createElement('img');
      img.src = dataUrl;
      img.style.maxWidth = '100%';
      img.style.borderRadius = '8px';
      img.loading = 'lazy';
      bubble.appendChild(img);
    } else {
      bubble.textContent = text;
    }

    const meta = document.createElement('div');
    meta.className = 'fc-message-meta';
    meta.textContent = formatTime(timestamp);

    row.appendChild(bubble);
    row.appendChild(meta);
    messagesEl.appendChild(row);
    scrollMessagesToBottom();
  }

  function clearMessages() {
    messagesEl.innerHTML = '';
  }

  function showChatPage(roomId) {
    currentRoomId = roomId;
    chatRoomIdEl.textContent = roomId;
    clearMessages();
    loadedMessages = [];
    hasMoreHistory = false;
    isLoadingMore = false;

    landingPage.classList.add('hidden');
    chatPage.classList.remove('hidden');
    chatPage.setAttribute('aria-hidden', 'false');

    messageInput.focus();
  }

  function showLandingPage() {
    currentRoomId = null;
    clearMessages();

    if (socket) {
      try {
        socket.close();
      } catch (_e) {}
      socket = null;
    }

    chatPage.classList.add('hidden');
    chatPage.setAttribute('aria-hidden', 'true');
    landingPage.classList.remove('hidden');

    joinRoomInput.value = '';
    setLandingMessage('');
  }

  function connectWebSocket(roomId) {
    if (socket) {
      try {
        socket.close();
      } catch (_e) {}
      socket = null;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws/${roomId}`;

    socket = new WebSocket(wsUrl);

    socket.addEventListener('open', () => {
      showChatPage(roomId);
    });

    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return;
      let payload;
      try {
        payload = JSON.parse(event.data);
      } catch (_e) {
        return;
      }

      if (!payload || typeof payload !== 'object') return;

      if (payload.type === 'history' && Array.isArray(payload.messages)) {
        clearMessages();
        loadedMessages = payload.messages
          .filter((m) => typeof m.text === 'string')
          .map((m) => ({
            id: m.id,
            text: m.text,
            timestamp: m.timestamp || Date.now()
          }));
        hasMoreHistory = !!payload.hasMore;
        loadedMessages.forEach((m) => {
          appendMessage(m.text, m.timestamp);
        });
        return;
      }

      if (payload.type === 'history_page' && Array.isArray(payload.messages)) {
        const page = payload.messages
          .filter((m) => typeof m.text === 'string')
          .map((m) => ({
            id: m.id,
            text: m.text,
            timestamp: m.timestamp || Date.now()
          }));
        hasMoreHistory = !!payload.hasMore;
        isLoadingMore = false;
        if (page.length) {
          loadedMessages = [...page, ...loadedMessages];
          const prevHeight = messagesEl.scrollHeight;
          page.forEach((m) => {
            const row = document.createElement('div');
            row.className = 'fc-message-row';
            const bubble = document.createElement('div');
            bubble.className = 'fc-message-bubble';
            if (m.text.startsWith('__IMAGE__')) {
              const dataUrl = m.text.slice('__IMAGE__'.length);
              const img = document.createElement('img');
              img.src = dataUrl;
              img.style.maxWidth = '100%';
              img.style.borderRadius = '8px';
              img.loading = 'lazy';
              bubble.appendChild(img);
            } else {
              bubble.textContent = m.text;
            }
            const meta = document.createElement('div');
            meta.className = 'fc-message-meta';
            meta.textContent = formatTime(m.timestamp);
            row.appendChild(bubble);
            row.appendChild(meta);
            messagesEl.insertBefore(row, messagesEl.firstChild);
          });
          const newHeight = messagesEl.scrollHeight;
          messagesEl.scrollTop += newHeight - prevHeight;
        }
        return;
      }

      if (payload.type === 'message' && typeof payload.text === 'string') {
        const msg = {
          id: payload.id,
          text: payload.text,
          timestamp: payload.timestamp || Date.now()
        };
        loadedMessages.push(msg);
        appendMessage(msg.text, msg.timestamp);
        return;
      }

      if (payload.type === 'system' && typeof payload.text === 'string') {
        const ts = Date.now();
        const msg = {
          id: `system-${ts}`,
          text: `[系统提示] ${payload.text}`,
          timestamp: ts
        };
        loadedMessages.push(msg);
        appendMessage(msg.text, msg.timestamp);
      }
    });

    socket.addEventListener('close', () => {
      socket = null;
    });

    socket.addEventListener('error', () => {
      socket = null;
    });
  }

  async function handleCreateRoom() {
    if (isJoiningOrCreating) return;
    isJoiningOrCreating = true;
    setLandingMessage('正在为你创建新的聊天室…', 'success');

    try {
      const res = await fetch('/api/create-room', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        }
      });

      if (!res.ok) {
        throw new Error('创建聊天室失败');
      }

      const data = await res.json();
      const roomId = data.roomId;

      setLandingMessage(`已为你创建聊天室，房间号：${roomId}，已自动进入。`, 'success');

      connectWebSocket(roomId);
      isJoiningOrCreating = false;
    } catch (err) {
      console.error(err);
      setLandingMessage('创建聊天室时出现问题，请检查服务是否已部署。', 'error');
      isJoiningOrCreating = false;
    }
  }

  async function handleJoinRoom() {
    if (isJoiningOrCreating) return;

    const raw = (joinRoomInput.value || '').trim();
    if (!/^\d{6}$/.test(raw)) {
      setLandingMessage('请输入有效的 6 位数字房间号。', 'error');
      joinRoomInput.focus();
      return;
    }

    isJoiningOrCreating = true;
    setLandingMessage('正在尝试加入聊天室…', 'success');

    connectWebSocket(raw);
    isJoiningOrCreating = false;
  }

  function handleSendMessage() {
    const text = (messageInput.value || '').trim();
    if (!text) return;
    if (!currentRoomId) return;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;

    try {
      socket.send(
        JSON.stringify({
          type: 'message',
          text
        })
      );
    } catch (_e) {
      // ignore
    }

    messageInput.value = '';
    messageInput.focus();
  }

  function handleLeaveRoom() {
    showLandingPage();
  }

  function handleScrollLoadMore() {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (!hasMoreHistory || isLoadingMore) return;
    if (messagesEl.scrollTop > 0) return;
    const first = loadedMessages[0];
    if (!first || !first.id) return;
    isLoadingMore = true;
    try {
      socket.send(
        JSON.stringify({
          type: 'load_more',
          beforeId: first.id
        })
      );
    } catch (_e) {
      isLoadingMore = false;
    }
  }

  function sendImageFile(file) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (!file || !file.type.startsWith('image/')) return;
    const maxSize = 1024 * 1024; // 1MB
    if (file.size > maxSize) {
      appendMessage('[系统提示] 图片过大，请压缩后再上传（最大 1MB）', Date.now());
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result;
      try {
        socket.send(
          JSON.stringify({
            type: 'message',
            text: `__IMAGE__${dataUrl}`
          })
        );
      } catch (_e) {
        // ignore
      }
    };
    reader.readAsDataURL(file);
  }

  // 绑定事件
  createRoomBtn.addEventListener('click', handleCreateRoom);
  joinRoomBtn.addEventListener('click', handleJoinRoom);

  joinRoomInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleJoinRoom();
    }
  });

  sendBtn.addEventListener('click', handleSendMessage);

  messageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  });

  leaveRoomBtn.addEventListener('click', handleLeaveRoom);

  messagesEl.addEventListener('scroll', handleScrollLoadMore);

  uploadImageBtn.addEventListener('click', () => {
    if (!currentRoomId) return;
    imageInput.click();
  });

  imageInput.addEventListener('change', () => {
    const [file] = imageInput.files;
    if (file) {
      sendImageFile(file);
    }
    imageInput.value = '';
  });
})();

