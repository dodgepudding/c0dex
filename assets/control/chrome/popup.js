const status = document.getElementById('status');
document.getElementById('connect').onclick = async () => {
  const result = await chrome.runtime.sendMessage({ type: 'connect', code: document.getElementById('code').value });
  status.textContent = result.error || '正在连接 / Connecting…';
};
document.getElementById('disconnect').onclick = async () => { await chrome.runtime.sendMessage({ type: 'disconnect' }); status.textContent = '已断开 / Disconnected'; };
chrome.runtime.sendMessage({ type: 'status' }).then(result => { status.textContent = result.connected ? '已连接 / Connected' : '未连接 / Disconnected'; });
