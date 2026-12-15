import { useEffect, useState } from 'react';
import { Monitor, Globe, Square } from 'lucide-react';
import type { AppState, ControlStatus } from '../shared/types';

export default function ControlSettings({state}:{state:AppState|null}) {
  const zh = state?.preferences.language === 'zh' || (state?.preferences.language === 'system' && navigator.language.startsWith('zh'));
  const [status,setStatus] = useState<ControlStatus|null>(null);
  const [browser,setBrowser] = useState(false), [computer,setComputer] = useState(false);
  const [saving,setSaving] = useState(false), [error,setError] = useState(''), [code,setCode] = useState('');
  useEffect(() => { setBrowser(state?.preferences.control.browser ?? false); setComputer(state?.preferences.control.computer ?? false); },[state?.preferences.control]);
  useEffect(() => { let disposed=false; const refresh = () => { void window.c0dex.controlStatus().then(value => { if(!disposed)setStatus(value); }).catch(() => {}); }; refresh(); const timer=setInterval(refresh,2000); return () => { disposed=true;clearInterval(timer); }; },[]);
  const action = async (run:()=>Promise<unknown>) => { setError('');setSaving(true);try {await run();setStatus(await window.c0dex.controlStatus());} catch(e){setError(e instanceof Error?e.message:String(e));}finally{setSaving(false);} };
  return <div className="settings-group control-settings">
    <h3><Monitor size={18}/>{zh?'浏览器与电脑控制':'Browser and computer control'}</h3>
    <p>{zh?'让当前模型读取和操作 Chrome、Mac 或 Windows 应用。使用你配置的模型服务；网页、应用文字和截图会作为任务上下文发送给该服务。':'Let your configured model read and operate Chrome and desktop apps. Page content, app text and screenshots are sent to that model service as task context.'}</p>
    <label><input type="checkbox" checked={browser} disabled={saving} onChange={e=>setBrowser(e.target.checked)}/><Globe size={16}/> Google Chrome</label>
    <label><input type="checkbox" checked={computer} disabled={saving || !status?.nativeAvailable} onChange={e=>setComputer(e.target.checked)}/><Monitor size={16}/>{zh?'电脑操作':'Desktop control'}</label>
    <div className="control-buttons"><button className="primary-button" disabled={saving||!state} onClick={()=>void action(()=>window.c0dex.setControl({browser,computer}))}>{zh?'保存 / 重新启用':'Save / resume'}</button><button className="subtle-button" onClick={()=>void action(()=>window.c0dex.stopControl())}><Square size={14}/>{zh?'立即停止控制':'Stop control now'}</button></div>
    {status?.stopped && <p role="status">{zh?'控制已停止。重新启用前，模型无法继续操作。':'Control stopped. Save / resume to allow further operations.'}</p>}
    {state?.preferences.control.browser && <div className="control-setup"><h4>Chrome · {status?.browserConnected ? (zh?'已连接':'Connected') : (zh?'未连接':'Disconnected')}</h4>
      <ol><li>{zh?'打开扩展文件夹，在 Chrome 的 chrome://extensions 页面开启“开发者模式”，选择“加载已解压的扩展程序”，选择该文件夹。':'Open the extension folder. In chrome://extensions enable Developer mode, choose Load unpacked and select the folder.'}</li><li>{zh?'生成连接码，在 Chrome 工具栏打开 C0dex Browser Control 扩展，粘贴连接码并点击连接。':'Generate a connection code, open C0dex Browser Control from the Chrome toolbar, paste the code and connect.'}</li></ol>
      <div className="control-buttons"><button className="subtle-button" disabled={saving} onClick={()=>void action(()=>window.c0dex.openControlExtension())}>{zh?'打开扩展文件夹':'Open extension folder'}</button><button className="subtle-button" disabled={saving} onClick={()=>void action(async()=>{ const value=await window.c0dex.controlPairing();setCode(value); })}>{zh?'生成连接码':'Generate connection code'}</button></div>
      {code && <><textarea readOnly aria-label="Chrome connection code" value={code}/><button className="subtle-button" onClick={()=>void action(()=>navigator.clipboard.writeText(code))}>{zh?'复制连接码':'Copy connection code'}</button></>}
      <p>{zh?'生成新码会断开旧连接。应用重启后若未连接，请重新配对。首次使用每个网站时会弹出授权提示。':'A new code disconnects the previous browser. Pair again if disconnected after restarting C0dex. Each new website requires approval.'}</p>
    </div>}
    {state?.preferences.control.computer && <div className="control-setup"><h4>{zh?'系统权限':'System permissions'}</h4>
      {state.platform==='darwin'?<><p>{zh?'实际操作进程的辅助功能':'Control process Accessibility'}: {status?.accessibility?(zh?'已授权':'Granted'):(zh?'未授权':'Not granted')} · {zh?'屏幕录制':'Screen Recording'}: {status?.screenRecording==='granted'?(zh?'已授权':'Granted'):(zh?'未授权':'Not granted')}</p><p>{zh?'当前运行位置：':'Running app: '}{status?.hostPath ?? '—'}</p><div className="control-buttons"><button className="subtle-button" onClick={()=>void action(()=>window.c0dex.controlPermissions())}>{zh?'打开系统权限设置':'Open system permissions'}</button><button className="subtle-button" onClick={()=>void action(async()=>{setStatus(await window.c0dex.controlStatus());})}>{zh?'重新检查实际权限':'Check actual permissions'}</button></div><p>{zh?'完全访问不会代替 macOS 辅助功能或屏幕录制权限。若设置中旧版 C0dex 已开启，而这里仍未授权，请移除旧条目、添加当前运行位置的应用，再退出并重新打开。每个应用或网站选择“本次启用期间允许”后不再逐操作询问；停止控制、重新启用或退出应用会撤销这些授权。':'Full access does not grant macOS permissions. If an older C0dex entry is enabled but checks fail, re-add the app at the current path and restart. Allow until stopped remembers each app or website until control is stopped, enabled again, or the app exits.'}</p>{status?.permissionError&&<p className="error" role="alert">{status.permissionError}</p>}</>:<p>{zh?'Windows 操作在当前桌面前台执行，请保持目标应用可见。':'Windows control runs in the foreground. Keep the target app visible.'}</p>}
    </div>}
    {error&&<p className="error" role="alert">{error}</p>}
    {!!status?.activity.length&&<details><summary>{zh?'最近控制操作':'Recent control actions'}</summary>{status.activity.slice(0,10).map((item,index)=><p key={index}>{new Date(item.time).toLocaleTimeString()} · {item.tool} · {zh?({running:'正在执行',completed:'已完成',failed:'失败'}[item.status]??item.status):item.status}</p>)}</details>}
  </div>;
}
