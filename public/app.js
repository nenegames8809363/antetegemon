'use strict';
const $ = id => document.getElementById(id);
const MAX_UPLOAD = 20 * 1024 * 1024;
let me = null;
let chats = [];
let activeChat = null;
let socket = null;
let registerMode = false;
let searchTimer = null;
let toastTimer = null;
let recorder = null;
let recorderStream = null;
let recorderChunks = [];
const seen = new Set();
const messageNodes = new Map();

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  const isForm = options.body instanceof FormData;
  if (!isForm && options.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, { ...options, headers, credentials: 'same-origin' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Erro na solicitação.');
  return data;
}
function escapeText(value) { return String(value ?? ''); }
function initials(value) { return escapeText(value).trim().slice(0, 1).toUpperCase() || '?'; }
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
function notifyNativeMessage(message) {
  if (!message || !me || message.senderId === me.id || document.visibilityState === 'visible') return;
  const sender = message.sender?.displayName || message.sender?.username || 'Nova mensagem';
  const kind = message.media?.kind || message.type;
  const preview = kind === 'image' ? 'Enviou uma foto.' : kind === 'audio' ? 'Enviou um áudio.' : 'Você recebeu uma mensagem.';
  try { window.AntetegemonNative?.notifyMessage(sender, preview); } catch {}
}
function showAuth() { $('auth').classList.remove('hidden'); $('messenger').classList.add('hidden'); }
function showMessenger() { $('auth').classList.add('hidden'); $('messenger').classList.remove('hidden'); }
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
  $('myAvatar').textContent = initials(me.displayName || me.username);
  connectSocket();
  await loadChats();
}
function connectSocket() {
  if (socket) socket.disconnect();
  socket = io({ reconnection: true, reconnectionDelayMax: 5000 });
  socket.on('connect', () => setStatus(true));
  socket.on('disconnect', () => setStatus(false));
  socket.on('connect_error', () => setStatus(false));
  socket.on('message:new', message => {
    notifyNativeMessage(message);
    if (activeChat && message.chatId === activeChat.id) appendMessage(message);
    loadChats();
  });
  socket.on('message:deleted', event => {
    const node = messageNodes.get(event.messageId);
    if (node) node.remove();
    messageNodes.delete(event.messageId);
    seen.delete(event.messageId);
    loadChats();
  });
  socket.on('chat:cleared', event => {
    if (activeChat?.id === event.chatId) clearRenderedMessages();
    loadChats();
  });
  socket.on('chat:deleted', event => {
    if (activeChat?.id === event.chatId) closeChatView();
    loadChats();
  });
  socket.on('chat:updated', loadChats);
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
    avatar.textContent = initials(chat.title);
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
async function openChat(chat) {
  activeChat = chat;
  $('noChat').classList.add('hidden');
  $('chatView').classList.remove('hidden');
  $('messenger').classList.add('chat-open');
  $('chatTitle').textContent = chat.title;
  $('chatSubtitle').textContent = chat.type === 'group' ? `${chat.members.length} participantes` : 'Conversa privada';
  $('chatAvatar').textContent = initials(chat.title);
  clearRenderedMessages();
  try {
    const data = await api(`/api/chats/${encodeURIComponent(chat.id)}/messages`);
    if (activeChat?.id !== chat.id) return;
    data.messages.forEach(appendMessage);
    if (!data.messages.length) showEmptyChat();
    renderChats();
  } catch (error) { showToast(error.message); }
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
function appendMessage(message) {
  if (seen.has(message.id) || !activeChat || message.chatId !== activeChat.id) return;
  seen.add(message.id);
  $('messages').querySelector('.empty-note')?.remove();
  const box = document.createElement('article');
  box.className = 'message-bubble' + (message.senderId === me.id ? ' mine' : '');
  box.dataset.messageId = message.id;
  if (message.senderId !== me.id && activeChat.type === 'group') {
    const sender = document.createElement('div');
    sender.className = 'message-sender';
    sender.textContent = message.sender?.displayName || message.sender?.username || 'Participante';
    box.appendChild(sender);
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
  const timestamp = document.createElement('div');
  timestamp.className = 'message-time';
  timestamp.textContent = timeLabel(message.createdAt);
  box.appendChild(timestamp);
  $('messages').appendChild(box);
  messageNodes.set(message.id, box);
  $('messages').scrollTop = $('messages').scrollHeight;
}
function closeChatView() {
  activeChat = null;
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
  try { await api(`/api/chats/${encodeURIComponent(chatId)}/messages`, { method: 'POST', body: JSON.stringify({ text }) }); }
  catch (error) { showToast(error.message); $('messageInput').value = text; }
});
async function uploadFile(file) {
  if (!activeChat || !file) return;
  if (file.size > MAX_UPLOAD) { showToast('O limite é de 20 MB por arquivo.'); return; }
  const chatId = activeChat.id;
  const form = new FormData();
  form.append('file', file, file.name || 'midia');
  $('uploadStatus').textContent = `Enviando ${file.name || 'arquivo'}...`;
  try {
    await api(`/api/chats/${encodeURIComponent(chatId)}/upload`, { method: 'POST', body: form });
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
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    showToast('Este navegador não oferece gravação de áudio. Envie um arquivo de áudio.');
    return;
  }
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
      const file = new File([blob], `audio-${Date.now()}.${extension}`, { type: blob.type });
      await uploadFile(file);
    });
    recorder.start(500);
    $('recordButton').classList.add('recording');
    $('recordButton').textContent = '■';
    showToast('Gravando áudio. Toque no botão vermelho para parar.');
  } catch (error) {
    recorderStream?.getTracks().forEach(track => track.stop());
    recorderStream = null;
    showToast(error.name === 'NotAllowedError' ? 'Permita o uso do microfone no navegador.' : 'Não foi possível iniciar a gravação.');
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
        avatar.textContent = initials(user.displayName);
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
        const noResults = document.createElement('div');
        noResults.className = 'empty-note';
        noResults.textContent = 'Ninguém encontrado.';
        $('searchResults').appendChild(noResults);
      }
    } catch {}
  }, 250);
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
  if (settings.accent) document.documentElement.style.setProperty('--accent', settings.accent);
  if (settings.compact) document.body.classList.add('compact');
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
if (window.AntetegemonNative?.openServerSettings) {
  $('nativeServerChange').classList.remove('hidden');
  $('nativeServerChange').addEventListener('click', () => window.AntetegemonNative.openServerSettings());
}

(async () => {
  loadAppearance();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  try {
    const data = await api('/api/me');
    me = data.user;
    await enterApp();
  } catch { showAuth(); }
})();
