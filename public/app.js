'use strict';
const $ = id => document.getElementById(id);
const MAX_UPLOAD = 20 * 1024 * 1024;
let me = null;
let chats = [];
let activeChat = null;
let socket = null;
let registerMode = false;
let searchTimer = null;
let messageSearchTimer = null;
let toastTimer = null;
let typingTimer = null;
let typingHideTimer = null;
let serverReconnectTimer = null;
let recorder = null;
let recorderStream = null;
let recorderChunks = [];
let replyTarget = null;
let currentCall = null;
let incomingCall = null;
let pushRegistration = null;
const seen = new Set();
const messageNodes = new Map();

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  const isForm = options.body instanceof FormData;
  if (!isForm && options.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, { ...options, headers, credentials: 'same-origin', cache: 'no-store' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Erro na solicitação.');
  return data;
}
function initials(value) { return String(value ?? '').trim().slice(0, 1).toUpperCase() || '?'; }
function timeLabel(timestamp) { return new Date(timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); }
function showToast(message) {
  $('toast').textContent = message;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2800);
}
function setStatus(connected) {
  $('serverStatus').classList.toggle('connected', connected);
  $('serverStatus').lastChild.textContent = connected ? ' conectado' : ' reconectando';
}
function showAuth() { $('auth').classList.remove('hidden'); $('messenger').classList.add('hidden'); }
function showMessenger() { $('auth').classList.add('hidden'); $('messenger').classList.remove('hidden'); }
function renderAvatar(node, user, fallback = '?') {
  if (!node) return;
  node.replaceChildren();
  if (user?.avatarUrl) {
    const image = document.createElement('img');
    image.src = user.avatarUrl;
    image.alt = '';
    image.loading = 'lazy';
    image.onerror = () => { node.replaceChildren(document.createTextNode(initials(fallback))); };
    node.appendChild(image);
  } else node.textContent = initials(user?.displayName || user?.username || fallback);
  if (user?.accentColor) node.style.setProperty('--avatar-accent', user.accentColor);
}
function applyAccent(color) {
  if (/^#[0-9a-fA-F]{6}$/.test(color || '')) document.documentElement.style.setProperty('--accent', color);
}
function setAuthMode(register) {
  registerMode = register;
  $('authTitle').textContent = register ? 'Criar conta' : 'Entrar';
  $('authSubmit').textContent = register ? 'Criar minha conta' : 'Entrar';
  $('displayLabel').classList.toggle('hidden', !register);
  $('switchText').textContent = register ? 'Já tem uma conta?' : 'Ainda não tem conta?';
  $('switchMode').textContent = register ? 'Entrar' : 'Criar conta';
  $('authNotice').textContent = '';
  $('password').autocomplete = register ? 'new-password' : 'current-password';
}
$('switchMode').addEventListener('click', () => setAuthMode(!registerMode));
$('authForm').addEventListener('submit', async event => {
  event.preventDefault();
  $('authNotice').textContent = '';
  try {
    const body = { username: $('username').value, password: $('password').value, displayName: $('displayName').value };
    const result = await api(registerMode ? '/api/register' : '/api/login', { method: 'POST', body: JSON.stringify(body) });
    me = result.user;
    $('password').value = '';
    await enterApp();
  } catch (error) { $('authNotice').textContent = error.message; }
});
async function enterApp() {
  showMessenger();
  $('myName').textContent = me.displayName || me.username;
  $('myHandle').textContent = '@' + me.username;
  renderAvatar($('myAvatar'), me, me.username);
  renderAvatar($('settingsAvatar'), me, me.username);
  $('profileDisplayName').value = me.displayName || '';
  $('profileBio').value = me.bio || '';
  $('profileAccent').value = me.accentColor || '#8a6cf0';
  applyAccent(me.accentColor);
  connectSocket();
  await loadChats();
  refreshPushControl();
}
function connectSocket() {
  if (socket) socket.disconnect();
  socket = io({ reconnection: true, reconnectionDelayMax: 5000 });
  socket.on('connect', () => { setStatus(true); clearTimeout(serverReconnectTimer); serverReconnectTimer = null; });
  socket.on('disconnect', () => {
    setStatus(false);
    clearTimeout(serverReconnectTimer);
    if (window.AntetegemonNative?.refreshServer) {
      serverReconnectTimer = setTimeout(() => {
        try { window.AntetegemonNative.refreshServer(); } catch {}
      }, 9000);
    }
  });
  socket.on('connect_error', () => setStatus(false));
  socket.on('message:new', message => {
    if (activeChat && message.chatId === activeChat.id) {
      appendMessage(message);
      if (message.senderId !== me.id && !document.hidden) markChatRead(activeChat.id);
    }
    if (message.senderId !== me.id) notifyIncoming(message);
    loadChats();
  });
  socket.on('message:updated', message => {
    const old = messageNodes.get(message.id);
    if (old) old.remove();
    messageNodes.delete(message.id);
    seen.delete(message.id);
    if (activeChat?.id === message.chatId) appendMessage(message);
    loadChats();
  });
  socket.on('message:status', event => {
    if (activeChat?.id !== event.chatId) return;
    const node = messageNodes.get(event.messageId);
    if (!node) return;
    const status = node.querySelector('.message-status');
    if (status) status.textContent = event.readBy?.length ? '✓✓ lida' : event.deliveredTo?.length ? '✓ entregue' : '✓ enviada';
  });
  socket.on('message:deleted', event => {
    const node = messageNodes.get(event.messageId);
    if (node) node.remove();
    messageNodes.delete(event.messageId);
    seen.delete(event.messageId);
    loadChats();
  });
  socket.on('typing', event => {
    if (activeChat?.id !== event.chatId || event.user?.id === me.id) return;
    $('typingIndicator').textContent = `${event.user.displayName || event.user.username} está digitando...`;
    clearTimeout(typingHideTimer);
    typingHideTimer = setTimeout(() => $('typingIndicator').textContent = '', 1700);
  });
  socket.on('profile:updated', user => {
    if (!user?.id) return;
    chats = chats.map(chat => ({ ...chat, members: chat.members.map(member => member.id === user.id ? user : member) }));
    if (user.id === me.id) {
      me = { ...me, ...user };
      $('myName').textContent = me.displayName || me.username;
      $('myHandle').textContent = '@' + me.username;
      renderAvatar($('myAvatar'), me, me.username);
      renderAvatar($('settingsAvatar'), me, me.username);
    }
    renderChats();
  });
  socket.on('chat:cleared', event => { if (activeChat?.id === event.chatId) clearRenderedMessages(); loadChats(); });
  socket.on('chat:deleted', event => { if (activeChat?.id === event.chatId) closeChatView(); loadChats(); });
  socket.on('chat:updated', loadChats);
  socket.on('call:incoming', handleIncomingCall);
  socket.on('call:accepted', handleCallAccepted);
  socket.on('call:signal', handleCallSignal);
  socket.on('call:ended', event => {
    if (currentCall?.callId === event.callId) finishCall(false);
    else if (incomingCall?.callId === event.callId) { incomingCall = null; hideCallPanel(); }
  });
}
async function loadChats() {
  try {
    const data = await api('/api/chats');
    chats = data.chats;
    renderChats();
  } catch (error) {
    if (error.message.includes('Sessão')) {
      if (socket) socket.disconnect();
      me = null;
      showAuth();
    }
  }
}
function renderChats() {
  const list = $('chatList');
  list.replaceChildren();
  if (!chats.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-note';
    empty.textContent = 'Nenhuma conversa ainda. Procure alguém acima!';
    list.appendChild(empty);
    return;
  }
  for (const chat of chats) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chat-item' + (activeChat?.id === chat.id ? ' active' : '');
    const avatar = document.createElement('span');
    avatar.className = 'chat-avatar';
    const profile = chat.members?.find(member => member.id !== me.id);
    renderAvatar(avatar, chat.type === 'direct' ? profile : null, chat.title);
    const meta = document.createElement('span');
    meta.className = 'chat-meta';
    const title = document.createElement('span');
    title.className = 'chat-name';
    title.textContent = chat.title;
    const preview = document.createElement('span');
    preview.className = 'chat-preview';
    preview.textContent = chat.lastMessage?.text || 'Comece uma conversa';
    meta.append(title, preview);
    const date = document.createElement('span');
    date.className = 'chat-time';
    date.textContent = chat.lastMessage ? timeLabel(chat.lastMessage.createdAt) : '';
    button.append(avatar, meta, date);
    button.addEventListener('click', () => openChat(chat));
    list.appendChild(button);
  }
}
async function openChat(chat, focusMessageId = null) {
  activeChat = chat;
  setReplyTarget(null);
  $('typingIndicator').textContent = '';
  $('noChat').classList.add('hidden');
  $('chatView').classList.remove('hidden');
  $('messenger').classList.add('chat-open');
  $('chatTitle').textContent = chat.title;
  $('chatSubtitle').textContent = chat.type === 'group' ? `${chat.members.length} participantes` : (chat.members.find(m => m.id !== me.id)?.bio || 'Conversa privada');
  const other = chat.members.find(m => m.id !== me.id);
  renderAvatar($('chatAvatar'), chat.type === 'direct' ? other : null, chat.title);
  $('callButton').disabled = chat.type !== 'direct';
  clearRenderedMessages();
  try {
    const data = await api(`/api/chats/${encodeURIComponent(chat.id)}/messages`);
    if (activeChat?.id !== chat.id) return;
    data.messages.forEach(appendMessage);
    if (!data.messages.length) showEmptyChat();
    await markChatRead(chat.id);
    renderChats();
    if (focusMessageId) {
      const target = messageNodes.get(focusMessageId);
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target?.classList.add('search-highlight');
    }
  } catch (error) { showToast(error.message); }
}
async function markChatRead(chatId) {
  try { await api(`/api/chats/${encodeURIComponent(chatId)}/read`, { method: 'POST', body: '{}' }); } catch {}
}
function clearRenderedMessages() {
  $('messages').replaceChildren();
  seen.clear();
  messageNodes.clear();
}
function showEmptyChat() {
  const note = document.createElement('div');
  note.className = 'empty-note';
  note.textContent = 'Esta conversa está vazia. Diga oi!';
  $('messages').appendChild(note);
}
function actionButton(label, title, callback, extraClass = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'message-action ' + extraClass;
  button.textContent = label;
  button.title = title;
  button.setAttribute('aria-label', title);
  button.addEventListener('click', callback);
  return button;
}
function appendMessage(message) {
  if (seen.has(message.id) || !activeChat || message.chatId !== activeChat.id) return;
  seen.add(message.id);
  $('messages').querySelector('.empty-note')?.remove();
  const mine = message.senderId === me.id;
  const box = document.createElement('article');
  box.className = 'message-bubble' + (mine ? ' mine' : '');
  box.dataset.messageId = message.id;
  if (!mine && activeChat.type === 'group') {
    const sender = document.createElement('div');
    sender.className = 'message-sender';
    sender.textContent = message.sender?.displayName || message.sender?.username || 'Participante';
    box.appendChild(sender);
  }
  if (message.replyTo) {
    const quoted = document.createElement('div');
    quoted.className = 'reply-quote';
    const who = document.createElement('strong');
    who.textContent = message.replyTo.senderName || 'Resposta';
    const snippet = document.createElement('span');
    snippet.textContent = message.replyTo.text || 'Mensagem';
    quoted.append(who, snippet);
    box.appendChild(quoted);
  }
  if (message.media?.kind === 'image') {
    const image = document.createElement('img');
    image.className = 'message-image';
    image.loading = 'lazy';
    image.alt = message.media.originalName || 'Imagem enviada';
    image.src = '/media/' + encodeURIComponent(message.media.filename);
    image.addEventListener('error', () => { image.alt = 'Imagem indisponível'; });
    box.appendChild(image);
  } else if (message.media?.kind === 'audio') {
    const audio = document.createElement('audio');
    audio.className = 'message-audio';
    audio.controls = true;
    audio.preload = 'metadata';
    audio.src = '/media/' + encodeURIComponent(message.media.filename);
    box.appendChild(audio);
    const name = document.createElement('div');
    name.className = 'media-name';
    name.textContent = message.media.originalName || 'Áudio';
    box.appendChild(name);
  }
  if (message.text) {
    const text = document.createElement('div');
    text.className = 'message-text';
    text.textContent = message.text;
    box.appendChild(text);
  }
  const reactions = document.createElement('div');
  reactions.className = 'reaction-list';
  for (const reaction of (message.reactions || [])) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'reaction-chip' + (reaction.userIds?.includes(me.id) ? ' mine-reaction' : '');
    button.textContent = `${reaction.emoji} ${reaction.count}`;
    button.addEventListener('click', () => toggleReaction(message.id, reaction.emoji));
    reactions.appendChild(button);
  }
  if (reactions.childElementCount) box.appendChild(reactions);
  const actions = document.createElement('div');
  actions.className = 'message-actions';
  actions.appendChild(actionButton('↩', 'Responder', () => setReplyTarget(message)));
  actions.appendChild(actionButton('☺', 'Reagir com emoji', () => {
    const emoji = prompt('Digite um emoji para reagir:', '❤️');
    if (emoji) toggleReaction(message.id, emoji.trim());
  }));
  if (mine && !message.media) actions.appendChild(actionButton('✎', 'Editar mensagem', () => editMessage(message)));
  if (mine) actions.appendChild(actionButton('×', 'Excluir mensagem', () => deleteMessage(message.id), 'danger-action'));
  box.appendChild(actions);
  const footer = document.createElement('div');
  footer.className = 'message-footer';
  const timestamp = document.createElement('span');
  timestamp.className = 'message-time';
  timestamp.textContent = timeLabel(message.createdAt) + (message.editedAt ? ' · editada' : '');
  footer.appendChild(timestamp);
  if (mine) {
    const status = document.createElement('span');
    status.className = 'message-status';
    status.textContent = message.readBy?.length ? '✓✓ lida' : message.deliveredTo?.length ? '✓ entregue' : '✓ enviada';
    footer.appendChild(status);
  }
  box.appendChild(footer);
  $('messages').appendChild(box);
  messageNodes.set(message.id, box);
  $('messages').scrollTop = $('messages').scrollHeight;
}
function setReplyTarget(message) {
  replyTarget = message || null;
  $('replyBar').classList.toggle('hidden', !replyTarget);
  $('replyPreview').textContent = replyTarget ? `Respondendo: ${replyTarget.sender?.displayName || (replyTarget.senderId === me.id ? 'Você' : 'mensagem')} · ${(replyTarget.text || (replyTarget.media?.kind === 'image' ? 'Foto' : 'Áudio')).slice(0, 100)}` : '';
  if (replyTarget) $('messageInput').focus();
}
$('replyCancel').addEventListener('click', () => setReplyTarget(null));
async function toggleReaction(messageId, emoji) {
  try { await api(`/api/messages/${encodeURIComponent(messageId)}/reactions`, { method: 'POST', body: JSON.stringify({ emoji }) }); }
  catch (error) { showToast(error.message); }
}
async function editMessage(message) {
  const text = prompt('Editar mensagem:', message.text || '');
  if (text === null || !text.trim()) return;
  try { await api(`/api/messages/${encodeURIComponent(message.id)}`, { method: 'PATCH', body: JSON.stringify({ text }) }); }
  catch (error) { showToast(error.message); }
}
async function deleteMessage(messageId) {
  if (!confirm('Excluir esta mensagem para todos?')) return;
  try { await api(`/api/messages/${encodeURIComponent(messageId)}`, { method: 'DELETE' }); }
  catch (error) { showToast(error.message); }
}
function closeChatView() {
  activeChat = null;
  setReplyTarget(null);
  $('typingIndicator').textContent = '';
  $('messenger').classList.remove('chat-open');
  $('chatView').classList.add('hidden');
  $('noChat').classList.remove('hidden');
}
$('back').addEventListener('click', closeChatView);
$('messageForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!activeChat) return;
  const text = $('messageInput').value.trim();
  if (!text) return;
  const chatId = activeChat.id;
  $('messageInput').value = '';
  try {
    await api(`/api/chats/${encodeURIComponent(chatId)}/messages`, { method: 'POST', body: JSON.stringify({ text, replyToId: replyTarget?.id || null }) });
    setReplyTarget(null);
  } catch (error) { showToast(error.message); $('messageInput').value = text; }
});
$('messageInput').addEventListener('input', () => {
  if (!activeChat || !socket?.connected) return;
  clearTimeout(typingTimer);
  socket.emit('typing', activeChat.id);
  typingTimer = setTimeout(() => {}, 900);
});
async function uploadFile(file) {
  if (!activeChat || !file) return;
  if (file.size > MAX_UPLOAD) { showToast('O limite é de 20 MB por arquivo.'); return; }
  const chatId = activeChat.id;
  const form = new FormData();
  form.append('file', file, file.name || 'midia');
  if (replyTarget?.id) form.append('replyToId', replyTarget.id);
  $('uploadStatus').textContent = `Enviando ${file.name || 'arquivo'}...`;
  try {
    await api(`/api/chats/${encodeURIComponent(chatId)}/upload`, { method: 'POST', body: form });
    setReplyTarget(null);
    showToast('Arquivo enviado!');
  } catch (error) { showToast(error.message); }
  finally { $('uploadStatus').textContent = ''; }
}
$('photoButton').addEventListener('click', () => $('photoInput').click());
$('audioFileButton').addEventListener('click', () => $('audioInput').click());
$('photoInput').addEventListener('change', event => { uploadFile(event.target.files?.[0]); event.target.value = ''; });
$('audioInput').addEventListener('change', event => { uploadFile(event.target.files?.[0]); event.target.value = ''; });
$('recordButton').addEventListener('click', async () => {
  if (recorder && recorder.state === 'recording') { recorder.stop(); return; }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { showToast('Este navegador não oferece gravação de áudio. Envie um arquivo de áudio.'); return; }
  try {
    recorderStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeOptions = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'];
    const mimeType = mimeOptions.find(type => MediaRecorder.isTypeSupported(type));
    recorder = mimeType ? new MediaRecorder(recorderStream, { mimeType }) : new MediaRecorder(recorderStream);
    recorderChunks = [];
    recorder.addEventListener('dataavailable', event => { if (event.data.size) recorderChunks.push(event.data); });
    recorder.addEventListener('stop', async () => {
      const blob = new Blob(recorderChunks, { type: recorder.mimeType || 'audio/webm' });
      recorderStream?.getTracks().forEach(track => track.stop());
      recorderStream = null;
      $('recordButton').classList.remove('recording');
      $('recordButton').textContent = '●';
      recorder = null;
      if (!blob.size) return;
      if (blob.size > MAX_UPLOAD) { showToast('O áudio ultrapassou 20 MB. Grave um trecho menor.'); return; }
      const extension = blob.type.includes('ogg') ? 'ogg' : blob.type.includes('mp4') ? 'm4a' : 'webm';
      await uploadFile(new File([blob], `audio-${Date.now()}.${extension}`, { type: blob.type }));
    });
    recorder.start(500);
    $('recordButton').classList.add('recording');
    $('recordButton').textContent = '■';
    showToast('Gravando áudio. Toque no botão vermelho para parar.');
  } catch (error) {
    recorderStream?.getTracks().forEach(track => track.stop());
    recorderStream = null;
    showToast(error.name === 'NotAllowedError' ? 'Permita o uso do microfone.' : 'Não foi possível iniciar a gravação.');
  }
});

$('userSearch').addEventListener('input', () => {
  clearTimeout(searchTimer);
  const query = $('userSearch').value.trim();
  $('searchResults').replaceChildren();
  if (query.length < 2) return;
  searchTimer = setTimeout(async () => {
    try {
      const data = await api('/api/users?q=' + encodeURIComponent(query));
      $('searchResults').replaceChildren();
      for (const user of data.users) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chat-item';
        const avatar = document.createElement('span');
        avatar.className = 'chat-avatar';
        renderAvatar(avatar, user, user.username);
        const meta = document.createElement('span');
        meta.className = 'chat-meta';
        const name = document.createElement('span');
        name.className = 'chat-name';
        name.textContent = user.displayName;
        const handle = document.createElement('span');
        handle.className = 'chat-preview';
        handle.textContent = '@' + user.username;
        meta.append(name, handle);
        button.append(avatar, meta);
        button.addEventListener('click', async () => {
          try {
            const result = await api('/api/chats/direct', { method: 'POST', body: JSON.stringify({ username: user.username }) });
            $('userSearch').value = '';
            $('searchResults').replaceChildren();
            await loadChats();
            openChat(result.chat);
          } catch (error) { showToast(error.message); }
        });
        $('searchResults').appendChild(button);
      }
      if (!data.users.length) {
        const note = document.createElement('div');
        note.className = 'empty-note';
        note.textContent = 'Ninguém encontrado.';
        $('searchResults').appendChild(note);
      }
    } catch {}
  }, 250);
});
$('messageSearch').addEventListener('input', () => {
  clearTimeout(messageSearchTimer);
  const query = $('messageSearch').value.trim();
  $('searchResults').replaceChildren();
  if (query.length < 2) return;
  messageSearchTimer = setTimeout(async () => {
    try {
      const data = await api('/api/search?q=' + encodeURIComponent(query));
      $('searchResults').replaceChildren();
      const header = document.createElement('div');
      header.className = 'search-section-title';
      header.textContent = 'Conversas';
      $('searchResults').appendChild(header);
      for (const chat of data.chats) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'search-hit';
        button.textContent = '▣ ' + chat.title;
        button.addEventListener('click', () => openChat(chats.find(item => item.id === chat.id) || chat));
        $('searchResults').appendChild(button);
      }
      const messageHeader = document.createElement('div');
      messageHeader.className = 'search-section-title';
      messageHeader.textContent = `Mensagens (${data.messages.length})`;
      $('searchResults').appendChild(messageHeader);
      for (const message of data.messages) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'search-hit';
        button.textContent = `${message.chatTitle} · ${message.sender?.displayName || 'Usuário'}: ${message.text || 'Mídia'}`;
        button.addEventListener('click', async () => {
          let chat = chats.find(item => item.id === message.chatId);
          if (!chat) { await loadChats(); chat = chats.find(item => item.id === message.chatId); }
          if (chat) openChat(chat, message.id);
        });
        $('searchResults').appendChild(button);
      }
      if (!data.chats.length && !data.messages.length) {
        const note = document.createElement('div'); note.className = 'empty-note'; note.textContent = 'Nada encontrado.'; $('searchResults').appendChild(note);
      }
    } catch (error) { showToast(error.message); }
  }, 300);
});
$('newGroup').addEventListener('click', async () => {
  const title = prompt('Nome do grupo:');
  if (!title) return;
  const names = prompt('Nomes de usuário separados por vírgula:');
  if (!names) return;
  try {
    const result = await api('/api/chats/group', { method: 'POST', body: JSON.stringify({ title, usernames: names.split(',').map(value => value.trim()).filter(Boolean) }) });
    await loadChats();
    openChat(result.chat);
  } catch (error) { showToast(error.message); }
});
$('logout').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch {}
  if (socket) socket.disconnect();
  finishCall(false);
  me = null;
  activeChat = null;
  showAuth();
});

function loadAppearance() {
  let settings = {};
  try { settings = JSON.parse(localStorage.getItem('ante-appearance') || '{}'); } catch {}
  const theme = settings.theme || 'dark';
  const setTheme = theme === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : theme;
  document.documentElement.dataset.theme = setTheme;
  if (settings.accent) applyAccent(settings.accent);
  if (settings.compact) document.body.classList.add('compact'); else document.body.classList.remove('compact');
  $('themeSelect').value = theme;
  $('accentPicker').value = settings.accent || '#8a6cf0';
  $('compactToggle').checked = Boolean(settings.compact);
  document.querySelector('meta[name="theme-color"]').content = setTheme === 'light' ? '#edf0f6' : '#161923';
}
function saveAppearance() {
  const settings = { theme: $('themeSelect').value, accent: $('accentPicker').value, compact: $('compactToggle').checked };
  localStorage.setItem('ante-appearance', JSON.stringify(settings));
  loadAppearance();
}
$('settingsOpen').addEventListener('click', () => $('settingsPanel').classList.remove('hidden'));
$('settingsClose').addEventListener('click', () => $('settingsPanel').classList.add('hidden'));
$('settingsPanel').addEventListener('click', event => { if (event.target === $('settingsPanel')) $('settingsPanel').classList.add('hidden'); });
$('themeSelect').addEventListener('change', saveAppearance);
$('accentPicker').addEventListener('input', saveAppearance);
$('compactToggle').addEventListener('change', saveAppearance);
$('settingsReset').addEventListener('click', () => { localStorage.removeItem('ante-appearance'); loadAppearance(); });
$('profileAvatarButton').addEventListener('click', () => $('profileAvatarInput').click());
$('profileAvatarInput').addEventListener('change', async event => {
  const file = event.target.files?.[0]; event.target.value = '';
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) { showToast('A foto de perfil pode ter até 5 MB.'); return; }
  const form = new FormData(); form.append('avatar', file, file.name);
  try { const data = await api('/api/profile/avatar', { method: 'POST', body: form }); me = data.user; renderAvatar($('myAvatar'), me); renderAvatar($('settingsAvatar'), me); showToast('Foto de perfil atualizada!'); }
  catch (error) { showToast(error.message); }
});
$('profileSave').addEventListener('click', async () => {
  try {
    const data = await api('/api/profile', { method: 'PATCH', body: JSON.stringify({ displayName: $('profileDisplayName').value, bio: $('profileBio').value, accentColor: $('profileAccent').value }) });
    me = data.user;
    $('myName').textContent = me.displayName;
    renderAvatar($('myAvatar'), me); renderAvatar($('settingsAvatar'), me); applyAccent(me.accentColor);
    showToast('Perfil atualizado!');
  } catch (error) { showToast(error.message); }
});

function base64UrlToBytes(base64) {
  const padding = '='.repeat((4 - base64.length % 4) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(char => char.charCodeAt(0)));
}
async function enablePushNotifications() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    showToast('Este navegador não oferece notificações push.'); $('notificationsToggle').checked = false; return;
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') { $('notificationsToggle').checked = false; showToast('Permissão de notificação não concedida.'); return; }
  try {
    pushRegistration = await navigator.serviceWorker.register('/sw.js');
    const vapid = await api('/api/push/vapid-key');
    let subscription = await pushRegistration.pushManager.getSubscription();
    if (!subscription) subscription = await pushRegistration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(vapid.publicKey) });
    await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: subscription.toJSON() }) });
    localStorage.setItem('ante-push-enabled', '1');
    showToast('Notificações ativadas!');
  } catch (error) { $('notificationsToggle').checked = false; showToast('Não foi possível ativar: ' + error.message); }
}
async function refreshPushControl() {
  const enabled = localStorage.getItem('ante-push-enabled') === '1';
  $('notificationsToggle').checked = enabled;
  $('notificationsToggle').onchange = async () => {
    if ($('notificationsToggle').checked) await enablePushNotifications();
    else {
      try { const registration = await navigator.serviceWorker?.getRegistration(); const subscription = await registration?.pushManager?.getSubscription(); await subscription?.unsubscribe(); } catch {}
      localStorage.removeItem('ante-push-enabled');
      showToast('Notificações desativadas neste dispositivo.');
    }
  };
}
function notifyIncoming(message) {
  const sender = message.sender?.displayName || message.sender?.username || 'Nova mensagem';
  const preview = message.text || (message.media?.kind === 'image' ? 'Enviou uma foto' : 'Enviou um áudio');
  if (document.hidden) {
    try { window.AntetegemonNative?.notifyMessage(sender, preview); } catch {}
    if ('Notification' in window && Notification.permission === 'granted') {
      navigator.serviceWorker?.ready.then(reg => reg.showNotification(sender, { body: preview, icon: '/icon-192.png', tag: message.chatId })).catch(() => {});
    }
  }
}

// WebRTC: chamadas de voz individuais, sinalizadas pelo Socket.IO.
function showCallPanel(title, status, incoming = false) {
  $('callTitle').textContent = title;
  $('callStatus').textContent = status;
  $('incomingCallActions').classList.toggle('hidden', !incoming);
  $('endCall').classList.toggle('hidden', incoming);
  $('callPanel').classList.remove('hidden');
}
function hideCallPanel() { $('callPanel').classList.add('hidden'); }
async function preparePeerConnection(call) {
  const config = await api('/api/rtc-config');
  const pc = new RTCPeerConnection({ iceServers: config.iceServers });
  call.pc = pc;
  call.signalingReady = false;
  call.localCandidates = [];
  pc.onicecandidate = event => {
    if (!event.candidate) return;
    const payload = { chatId: call.chatId, callId: call.callId, targetId: call.targetId, signal: { candidate: event.candidate.toJSON() } };
    if (!call.signalingReady) call.localCandidates.push(payload);
    else if (socket?.connected) socket.emit('call:signal', payload);
  };
  pc.ontrack = event => {
    $('remoteAudio').srcObject = event.streams[0];
    $('remoteAudio').play().catch(() => {});
  };
  pc.onconnectionstatechange = () => {
    if (!currentCall || currentCall.callId !== call.callId) return;
    if (pc.connectionState === 'connected') $('callStatus').textContent = 'Chamada conectada';
    if (pc.connectionState === 'failed') $('callStatus').textContent = 'Conexão falhou. Talvez seja necessário configurar um servidor TURN.';
    if (pc.connectionState === 'disconnected') $('callStatus').textContent = 'Conexão interrompida...';
  };
  return pc;
}
async function addQueuedCandidates(call) {
  if (!call.pc || !call.pc.remoteDescription) return;
  for (const candidate of call.pendingCandidates.splice(0)) {
    try { await call.pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch {}
  }
}
async function startVoiceCall() {
  if (!activeChat || activeChat.type !== 'direct' || !socket?.connected) { showToast('Chamadas estão disponíveis em conversas privadas com o servidor conectado.'); return; }
  const other = activeChat.members.find(member => member.id !== me.id);
  if (!other) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    const call = { callId: (crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`), chatId: activeChat.id, targetId: other.id, caller: true, stream, pc: null, pendingCandidates: [] };
    currentCall = call;
    const pc = await preparePeerConnection(call);
    stream.getTracks().forEach(track => pc.addTrack(track, stream));
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit('call:invite', { chatId: call.chatId, targetId: call.targetId, callId: call.callId, offer: pc.localDescription });
    call.signalingReady = true;
    call.localCandidates.splice(0).forEach(payload => socket.emit('call:signal', payload));
    showCallPanel(`Chamando ${other.displayName || other.username}`, 'Aguardando a outra pessoa atender...');
  } catch (error) {
    finishCall(false);
    showToast(error.name === 'NotAllowedError' ? 'Permita o microfone para fazer chamadas.' : 'Não foi possível iniciar a chamada: ' + error.message);
  }
}
function handleIncomingCall(event) {
  if (currentCall || incomingCall) {
    socket.emit('call:end', { chatId: event.chatId, targetId: event.caller.id, callId: event.callId });
    return;
  }
  event.pendingCandidates = [];
  incomingCall = event;
  showCallPanel(`${event.caller.displayName || event.caller.username} está ligando`, 'Chamada de voz recebida', true);
}
$('acceptCall').addEventListener('click', async () => {
  if (!incomingCall) return;
  const event = incomingCall;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    const call = { callId: event.callId, chatId: event.chatId, targetId: event.caller.id, caller: false, stream, pc: null, pendingCandidates: [...(event.pendingCandidates || [])] };
    currentCall = call;
    incomingCall = null;
    const pc = await preparePeerConnection(call);
    await pc.setRemoteDescription(new RTCSessionDescription(event.offer));
    await addQueuedCandidates(call);
    stream.getTracks().forEach(track => pc.addTrack(track, stream));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit('call:accept', { chatId: call.chatId, targetId: call.targetId, callId: call.callId, answer: pc.localDescription });
    call.signalingReady = true;
    call.localCandidates.splice(0).forEach(payload => socket.emit('call:signal', payload));
    showCallPanel(`Em chamada com ${event.caller.displayName || event.caller.username}`, 'Conectando áudio...');
  } catch (error) {
    socket.emit('call:end', { chatId: event.chatId, targetId: event.caller.id, callId: event.callId });
    finishCall(false);
    showToast(error.name === 'NotAllowedError' ? 'Permita o microfone para atender.' : 'Não foi possível atender: ' + error.message);
  }
});
$('declineCall').addEventListener('click', () => {
  if (incomingCall) socket?.emit('call:end', { chatId: incomingCall.chatId, targetId: incomingCall.caller.id, callId: incomingCall.callId });
  incomingCall = null;
  hideCallPanel();
});
async function handleCallAccepted(event) {
  if (!currentCall || currentCall.callId !== event.callId || !currentCall.caller) return;
  try {
    await currentCall.pc.setRemoteDescription(new RTCSessionDescription(event.answer));
    await addQueuedCandidates(currentCall);
    $('callStatus').textContent = 'Conectando áudio...';
  } catch (error) { showToast('Falha ao aceitar a chamada: ' + error.message); finishCall(true); }
}
async function handleCallSignal(event) {
  const candidate = event.signal?.candidate;
  if (!candidate) return;
  // ICE candidates often arrive while the callee is still deciding whether to answer.
  if (incomingCall?.callId === event.callId) {
    incomingCall.pendingCandidates = incomingCall.pendingCandidates || [];
    incomingCall.pendingCandidates.push(candidate);
    return;
  }
  if (!currentCall || currentCall.callId !== event.callId) return;
  if (!currentCall.pc?.remoteDescription) { currentCall.pendingCandidates.push(candidate); return; }
  try { await currentCall.pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch {}
}
function finishCall(notify = true) {
  const call = currentCall;
  currentCall = null;
  incomingCall = null;
  if (notify && call && socket?.connected) socket.emit('call:end', { chatId: call.chatId, targetId: call.targetId, callId: call.callId });
  try { call?.pc?.close(); } catch {}
  call?.stream?.getTracks().forEach(track => track.stop());
  $('remoteAudio').srcObject = null;
  hideCallPanel();
}
$('callButton').addEventListener('click', startVoiceCall);
$('endCall').addEventListener('click', () => finishCall(true));
window.addEventListener('beforeunload', () => finishCall(true));

(async () => {
  loadAppearance();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  try {
    const data = await api('/api/me');
    me = data.user;
    await enterApp();
  } catch { showAuth(); }
})();
