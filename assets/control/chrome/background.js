let socket, reconnectTimer, heartbeat, epoch = 0, queue = Promise.resolve();
function disconnect() { epoch++; clearTimeout(reconnectTimer); clearInterval(heartbeat); const old = socket; socket = undefined; old?.close(); }
async function connect() {
  disconnect();
  const { pairing } = await chrome.storage.local.get('pairing');
  if (!pairing) return;
  const ws = new WebSocket(pairing.url); socket = ws;
  ws.onopen = () => { ws.send(JSON.stringify({ token: pairing.token })); heartbeat = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping' })); }, 20000); };
  ws.onmessage = event => {
    let message; try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === 'cancel') { epoch++; return; }
    if (!message.id) return;
    const generation = epoch;
    queue = queue.catch(() => {}).then(async () => {
      const check = () => { if (generation !== epoch || ws !== socket || ws.readyState !== WebSocket.OPEN) throw new Error('Control stopped'); };
      try { check(); const result = await execute(message.method, message.args, check); check(); ws.send(JSON.stringify({ id: message.id, result })); }
      catch (error) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: message.id, error: String(error.message || error) })); }
    });
  };
  ws.onclose = () => { if (socket === ws) { clearInterval(heartbeat); reconnectTimer = setTimeout(connect, 3000); } };
}
chrome.runtime.onMessage.addListener((message, _, reply) => {
  (async () => {
    if (message.type === 'status') return { connected: socket?.readyState === WebSocket.OPEN };
    if (message.type === 'disconnect') { await chrome.storage.local.remove('pairing'); disconnect(); return {}; }
    if (message.type !== 'connect') throw new Error('Unknown message');
    const pairing = JSON.parse(message.code);
    if (!/^ws:\/\/127\.0\.0\.1:\d+\/chrome$/.test(pairing.url) || !/^[a-f0-9]{64}$/.test(pairing.token)) throw new Error('连接码无效 / Invalid connection code');
    await chrome.storage.local.set({ pairing }); await connect(); return {};
  })().then(reply, error => reply({ error: error.message }));
  return true;
});
chrome.runtime.onStartup.addListener(connect); void connect();

async function execute(method, args, check) {
  if (method === 'tabs') return (await chrome.tabs.query({})).filter(t => /^https?:/.test(t.url || '')).map(t => ({ id: t.id, title: t.title, url: t.url }));
  const target = { tabId: args.tabId };
  if (method === 'tab') { const t = await chrome.tabs.get(args.tabId); return { id: t.id, title: t.title, url: t.url }; }
  if (args.action === 'new') { const t = await chrome.tabs.create({ url: args.url }); return { id: t.id }; }
  const tab = await chrome.tabs.get(args.tabId); check();
  if (!/^https?:/.test(tab.url || '')) throw new Error('Only HTTP(S) pages can be controlled');
  if (args.expectedOrigin !== new URL(tab.url).origin) throw new Error('Website changed; request permission again');
  if (args.action === 'navigate') { await chrome.tabs.update(args.tabId, { url: args.url }); return { navigating: args.url }; }
  if (args.action === 'close') { await chrome.tabs.remove(args.tabId); return { closed: true }; }
  if (args.action === 'read') {
    const result = await chrome.scripting.executeScript({ target, func: expectedOrigin => {
      if (location.origin !== expectedOrigin) throw new Error('Website changed; request permission again');
      const visible = element => { const r = element.getBoundingClientRect(); const s = getComputedStyle(element); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
      const elements = [...document.querySelectorAll('a,button,input,textarea,select,[role=button],[contenteditable=true]')].filter(visible).slice(0,300).map((element,index) => {
        element.setAttribute('data-c0dex-control', String(index));
        return { selector: `[data-c0dex-control="${index}"]`, tag: element.tagName, text: (element.innerText || element.getAttribute('aria-label') || element.getAttribute('placeholder') || '').slice(0,200), type: element.getAttribute('type') };
      });
      return { title: document.title, url: location.href, text: document.body.innerText.slice(0,30000), elements };
    }, args: [args.expectedOrigin] }); check();
    if (new URL(result[0]?.result?.url).origin !== args.expectedOrigin) throw new Error('Website changed; request permission again');
    return result[0]?.result;
  }
  await chrome.debugger.attach(target, '1.3');
  try {
    check();
    const command = async (name, parameters) => { check(); return chrome.debugger.sendCommand(target, name, parameters); };
    if (args.action === 'screenshot') { const shot = await command('Page.captureScreenshot', { format: 'png' }); const current = await chrome.tabs.get(args.tabId); check(); if(new URL(current.url).origin !== args.expectedOrigin) throw new Error('Website changed; request permission again'); return { image: shot.data }; }
    if (args.action === 'click' || args.action === 'fill') {
      const info = await chrome.scripting.executeScript({ target, func: (selector, text, fill, expectedOrigin) => {
        if (location.origin !== expectedOrigin) throw new Error('Website changed; request permission again');
        const element = document.querySelector(selector); if (!element) throw new Error('Element not found; read page again');
        element.scrollIntoView({ block: 'center' }); const r = element.getBoundingClientRect();
        if (fill) {
          element.focus();
          if (element.isContentEditable) element.textContent = text;
          else { const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto,'value')?.set; if (!setter) throw new Error('Element is not a text input'); setter.call(element,text); }
          element.dispatchEvent(new Event('input',{bubbles:true})); element.dispatchEvent(new Event('change',{bubbles:true}));
        }
        return { x: r.x+r.width/2, y: r.y+r.height/2 };
      }, args: [args.selector, args.text || '', args.action === 'fill', args.expectedOrigin] }); check();
      if (args.action === 'click') { const p = info[0].result; await command('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',clickCount:1}); await command('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',clickCount:1}); }
    } else if (args.action === 'key') {
      const codes = { Enter:13,Tab:9,Escape:27,Backspace:8,ArrowDown:40,ArrowUp:38,ArrowLeft:37,ArrowRight:39 };
      if (!(args.key in codes)) throw new Error('Unsupported key');
      await command('Input.dispatchKeyEvent',{type:'keyDown',key:args.key,windowsVirtualKeyCode:codes[args.key]});
      await command('Input.dispatchKeyEvent',{type:'keyUp',key:args.key,windowsVirtualKeyCode:codes[args.key]});
    } else if (args.action === 'scroll') await command('Input.dispatchMouseEvent',{type:'mouseWheel',x:200,y:200,deltaX:0,deltaY:args.deltaY});
    else throw new Error('Unsupported browser action');
    return { completed: true };
  } finally { await chrome.debugger.detach(target).catch(() => {}); }
}
