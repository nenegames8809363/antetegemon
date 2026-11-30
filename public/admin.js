'use strict';
const $ = id => document.getElementById(id);
let toastTimer;
async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, { ...options, headers, credentials: 'same-origin' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Falha na solicitação.');
  return data;
}
function toast(message) {
  $('adminToast').textContent = message;
  $('adminToast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('adminToast').classList.remove('show'), 2500);
}
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function showDashboard() {
  $('adminLogin').classList.add('hidden');
  $('adminDashboard').classList.remove('hidden');
  $('adminLogout').classList.remove('hidden');
  refreshAll();
}
function showLogin() {
  $('adminDashboard').classList.add('hidden');
  $('adminLogin').classList.remove('hidden');
  $('adminLogout').classList.add('hidden');
}
async function refreshStats() {
  const { stats } = await api('/api/admin/stats');
  const entries = [['Contas', stats.users], ['Banidas', stats.banned], ['Conversas', stats.chats], ['Mensagens', stats.messages], ['Fotos', stats.images], ['Áudios', stats.audios]];
  $('statCards').replaceChildren();
  for (const [label, value] of entries) {
    const card = element('div', undefined, 'stat');
    card.append(element('span', label), element('strong', String(value)));
    $('statCards').appendChild(card);
  }
}
async function refreshUsers() {
  const { users } = await api('/api/admin/users');
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const header = document.createElement('tr');
  ['Conta', 'Criada em', 'Estado', 'Ações'].forEach(value => header.appendChild(element('th', value)));
  thead.appendChild(header);
  const tbody = document.createElement('tbody');
  for (const user of users) {
    const row = document.createElement('tr');
    const identity = element('td');
    const identityWrap = element('div', undefined, 'identity');
    identityWrap.append(element('strong', user.displayName || user.username), element('span', '@' + user.username));
    identity.appendChild(identityWrap);
    const created = element('td', new Date(user.createdAt).toLocaleString('pt-BR'));
    const state = element('td');
    state.appendChild(element('span', user.banned ? 'Banida' : 'Ativa', 'state' + (user.banned ? ' banned' : '')));
    const actionCell = element('td');
    const actions = element('div', undefined, 'actions');
    const toggle = element('button', user.banned ? 'Desbanir' : 'Banir', 'button ' + (user.banned ? 'good' : 'secondary'));
    toggle.type = 'button';
    toggle.addEventListener('click', async () => {
      let reason = '';
      if (!user.banned) {
        const entered = prompt(`Motivo do banimento de @${user.username}:`, 'Violação das regras');
        if (entered === null) return;
        reason = entered.trim() || 'Banido pela administração';
      }
      try {
        await api(`/api/admin/users/${encodeURIComponent(user.id)}/${user.banned ? 'unban' : 'ban'}`, { method: 'POST', body: JSON.stringify({ reason }) });
        toast(user.banned ? 'Conta desbanida.' : 'Conta banida.');
        await refreshAll();
      } catch (error) { toast(error.message); }
    });
    const remove = element('button', 'Excluir', 'button danger');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      if (!confirm(`Excluir @${user.username}? Isso também remove mensagens enviadas por essa conta e arquivos associados.`)) return;
      try {
        await api(`/api/admin/users/${encodeURIComponent(user.id)}`, { method: 'DELETE' });
        toast('Conta excluída.');
        await refreshAll();
      } catch (error) { toast(error.message); }
    });
    actions.append(toggle, remove);
    actionCell.appendChild(actions);
    row.append(identity, created, state, actionCell);
    tbody.appendChild(row);
  }
  table.append(thead, tbody);
  $('usersList').replaceChildren(table);
}
async function refreshChats() {
  const { chats } = await api('/api/admin/chats');
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const header = document.createElement('tr');
  ['Conversa', 'Participantes', 'Mensagens', 'Ações'].forEach(value => header.appendChild(element('th', value)));
  thead.appendChild(header);
  const tbody = document.createElement('tbody');
  for (const chat of chats) {
    const row = document.createElement('tr');
    const title = element('td');
    const identity = element('div', undefined, 'identity');
    identity.append(element('strong', chat.title), element('span', chat.type === 'group' ? 'Grupo' : 'Privada'));
    title.appendChild(identity);
    const members = element('td', chat.members.join(', '));
    const count = element('td', String(chat.messageCount));
    const actionCell = element('td');
    const actions = element('div', undefined, 'actions');
    const clear = element('button', 'Limpar mensagens', 'button secondary');
    clear.type = 'button';
    clear.addEventListener('click', async () => {
      if (!confirm(`Apagar todas as ${chat.messageCount} mensagens de ${chat.title}?`)) return;
      try {
        await api(`/api/admin/chats/${encodeURIComponent(chat.id)}/messages`, { method: 'DELETE' });
        toast('Mensagens removidas.');
        await refreshAll();
      } catch (error) { toast(error.message); }
    });
    const remove = element('button', 'Excluir conversa', 'button danger');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      if (!confirm(`Excluir a conversa ${chat.title} e todo o seu histórico?`)) return;
      try {
        await api(`/api/admin/chats/${encodeURIComponent(chat.id)}`, { method: 'DELETE' });
        toast('Conversa excluída.');
        await refreshAll();
      } catch (error) { toast(error.message); }
    });
    actions.append(clear, remove);
    actionCell.appendChild(actions);
    row.append(title, members, count, actionCell);
    tbody.appendChild(row);
  }
  table.append(thead, tbody);
  $('chatsList').replaceChildren(table);
}
async function refreshLogs() {
  const { lines } = await api('/api/admin/logs?limit=150');
  $('logsList').textContent = lines.map(line => {
    try { const event = JSON.parse(line); return `${event.time}  ${event.level.padEnd(5)} ${event.event} ${Object.entries(event).filter(([key]) => !['time', 'level', 'event'].includes(key)).map(([key, value]) => `${key}=${value}`).join(' ')}`; }
    catch { return line; }
  }).join('\n') || 'Nenhum evento registrado ainda.';
}
async function refreshAll() {
  try { await Promise.all([refreshStats(), refreshUsers(), refreshChats(), refreshLogs()]); }
  catch (error) {
    if (error.message.includes('administrativo')) showLogin();
    else toast(error.message);
  }
}
$('adminLoginForm').addEventListener('submit', async event => {
  event.preventDefault();
  $('loginError').textContent = '';
  try {
    await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: $('adminPassword').value }) });
    $('adminPassword').value = '';
    showDashboard();
  } catch (error) { $('loginError').textContent = error.message; }
});
$('adminLogout').addEventListener('click', async () => {
  try { await api('/api/admin/logout', { method: 'POST' }); } catch {}
  showLogin();
});
for (const button of document.querySelectorAll('.tab')) {
  button.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(tab => tab.classList.toggle('active', tab === button));
    for (const panel of ['users', 'chats', 'logs']) $(panel + 'Panel').classList.toggle('hidden', panel !== button.dataset.tab);
  });
}
$('refreshUsers').addEventListener('click', () => refreshUsers().catch(error => toast(error.message)));
$('refreshChats').addEventListener('click', () => refreshChats().catch(error => toast(error.message)));
$('refreshLogs').addEventListener('click', () => refreshLogs().catch(error => toast(error.message)));
(async () => {
  try { await api('/api/admin/me'); showDashboard(); }
  catch { showLogin(); }
})();
