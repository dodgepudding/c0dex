import { desktopCapturer, screen, systemPreferences, dialog, BrowserWindow, app, shell, safeStorage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ControlStatus, Preferences } from '../shared/types';
import { ControlBridge, CONTROL_TOOLS } from './control-bridge';
import { loadMacControl } from './mac-control';

const text = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

export class LocalControl {
  readonly bridge: ControlBridge;
  private stopped = false;
  private generation = 0;
  private abort = new AbortController();
  private permissions = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private activity: ControlStatus['activity'] = [];
  private macControl: ReturnType<typeof loadMacControl> | null = null;
  private nativeError: string | undefined;
  constructor(private assets: string, private preferences: () => Preferences, private window: () => BrowserWindow | null, private changed: () => void) {
    if (process.platform === 'darwin') {
      try { this.macControl = loadMacControl(path.join(assets,'native/libc0dex-control.dylib')); }
      catch (error) { this.nativeError = error instanceof Error ? error.message : 'Unable to load Mac control'; }
    }
    const file = path.join(app.getPath('userData'),'control-connection.bin');
    let connection: {port:number;token:string}|undefined;
    if (safeStorage.isEncryptionAvailable()) { try { connection=JSON.parse(safeStorage.decryptString(fs.readFileSync(file))); } catch {} }
    this.bridge = new ControlBridge(() => CONTROL_TOOLS.filter(tool => tool.name.startsWith('chrome_') ? this.preferences().control.browser : this.preferences().control.computer), (name,args) => this.run(name,args), changed, connection, value => {
      if (safeStorage.isEncryptionAvailable()) { const temporary=`${file}.tmp`;fs.writeFileSync(temporary,safeStorage.encryptString(JSON.stringify(value)),{mode:0o600});fs.renameSync(temporary,file); }
    });
  }
  status(): ControlStatus {
    let native: {accessibility:boolean;screenRecording:boolean;bundlePath:string}|undefined;
    let error = this.nativeError;
    if (this.macControl) { try { native=this.macControl({action:'status'}); } catch(e) {error=e instanceof Error?e.message:String(e);} }
    return { browserConnected:this.bridge.connected,accessibility:process.platform!=='darwin'||native?.accessibility===true,screenRecording:process.platform==='darwin'?(native?.screenRecording?'granted':'denied'):'not-required',nativeAvailable:process.platform==='win32'||!!this.macControl,stopped:this.stopped,activity:this.activity.slice(),hostPath:native?.bundlePath,permissionError:error };
  }
  stop(): void { this.stopped = true; this.generation++; this.abort.abort(); this.abort = new AbortController(); this.permissions.clear(); this.bridge.cancel(); this.changed(); }
  resume(): void { this.stopped = false; this.changed(); }
  async close(): Promise<void> { this.stop(); await this.bridge.close(); }
  async openExtension(): Promise<void> {
    const target = path.join(app.getPath('userData'),'browser-extension');
    fs.mkdirSync(target,{recursive:true}); fs.cpSync(path.join(this.assets,'chrome'),target,{recursive:true});
    const error = await shell.openPath(target); if (error) throw new Error(error);
  }
  async permissionsSettings(): Promise<void> {
    if (process.platform === 'darwin') { systemPreferences.isTrustedAccessibilityClient(true); await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'); }
  }
  private async allow(key: string, description: string, generation: number): Promise<void> {
    if (this.permissions.has(key)) return;
    const zh = this.preferences().language === 'zh' || (this.preferences().language === 'system' && app.getLocale().startsWith('zh'));
    const options: Electron.MessageBoxOptions = { type:'question', title:'C0dex', message: zh ? '允许 C0dex 访问并操作？' : 'Allow C0dex to read and control?', detail: description, buttons: zh ? ['拒绝','允许一次','本次启用期间允许'] : ['Deny','Allow once','Allow until stopped'], defaultId:0, cancelId:0, noLink:true };
    const target = this.window(); target?.show();
    const result = target ? await dialog.showMessageBox(target, options) : await dialog.showMessageBox(options);
    this.check(generation);
    if (result.response === 0) throw new Error(zh ? '用户拒绝了控制请求' : 'Control permission denied');
    if (result.response === 2) this.permissions.add(key);
  }
  private check(generation: number): void { if (this.stopped || generation !== this.generation) throw new Error('Control stopped. Enable it again in Settings.'); }
  private run(name: string, args: Record<string,unknown>): Promise<CallToolResult> {
    const generation = this.generation;
    const task = this.queue.catch(() => {}).then(async () => {
      this.check(generation);
      const kind = name.startsWith('chrome_') ? 'browser' : 'computer';
      if (!this.preferences().control[kind]) throw new Error('Enable this control in Settings first');
      this.log(name,'running');
      try { const result = kind === 'browser' ? await this.browser(name,args,generation) : await this.computer(name,args,generation); this.check(generation); this.log(name,'completed'); return result; }
      catch (error) { this.log(name,'failed'); throw error; }
    });
    this.queue = task; return task;
  }
  private log(tool: string, status: string): void { this.activity = [{time:new Date().toISOString(),tool,status},...this.activity].slice(0,30); this.changed(); }
  private async browser(name: string, args: Record<string,unknown>, generation: number): Promise<CallToolResult> {
    if (name === 'chrome_tabs') return text(await this.bridge.browser('tabs'));
    let origin: string | undefined;
    if (args.action !== 'new') {
      const tab = await this.bridge.browser('tab',{tabId:args.tabId}); this.check(generation);
      const url = new URL(tab.url); if (!['http:','https:'].includes(url.protocol)) throw new Error('Only HTTP(S) pages are supported');
      origin = url.origin; await this.allow(`site:${origin}`,`${origin}\n允许读取和操作此网站，包括填写表单、点击及截图。\nRead and operate this website, including forms, clicks and screenshots.`,generation);
    }
    if (args.url) { const destination = new URL(String(args.url)).origin; await this.allow(`site:${destination}`,destination,generation); }
    this.check(generation);
    const result = await this.bridge.browser('action',{...args,expectedOrigin:origin});
    if (result?.image) return { content:[{type:'image',mimeType:'image/png',data:result.image}] };
    return text(result);
  }
  private async computer(name: string, args: Record<string,unknown>, generation: number): Promise<CallToolResult> {
    if (!this.status().nativeAvailable) throw new Error('Desktop control helper is unavailable on this platform');
    const list = await this.native({action:'apps'}); this.check(generation);
    const apps = (list.apps as Array<{pid:number;name:string}>).filter(item => item.pid !== process.pid && !/c0dex/i.test(item.name));
    if (name === 'computer_apps') return text({ apps });
    if (process.platform === 'darwin' && !this.status().accessibility) throw new Error(`当前执行操作的 C0dex 没有辅助功能权限。请在系统设置 → 隐私与安全性 → 辅助功能中授权当前版本。运行位置：${this.status().hostPath ?? app.getPath('exe')}。若旧版本已获授权但此版本仍未通过，请重新添加当前应用后退出并重新打开。`);
    const target = apps.find(item => item.pid === args.pid);
    if (!target) throw new Error('Choose a running app from computer_apps; C0dex cannot control itself');
    await this.allow(`app:${target.pid}:${target.name}`,`${target.name}\n允许读取和操作此应用。\nRead and operate this application.`,generation);
    if (args.action === 'screenshot') {
      await this.allow('desktop-screenshot','截图会包含所选屏幕上所有可见内容，并发送至当前配置的模型服务。\nScreenshots include all visible content on the selected display and go to your configured model service.',generation);
      if (process.platform === 'darwin' && this.status().screenRecording !== 'granted') throw new Error('请在系统设置中为当前运行的 C0dex 开启屏幕录制权限；授权后若仍未生效，请退出并重新打开此版本。');
      await this.native({action:'activate',pid:target.pid}); this.check(generation);
      const displays = screen.getAllDisplays();
      const display = args.displayId ? displays.find(d => String(d.id) === args.displayId) : screen.getPrimaryDisplay();
      if (!display) throw new Error('Unknown display');
      const sources = await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:Math.round(display.size.width*display.scaleFactor),height:Math.round(display.size.height*display.scaleFactor)}});
      this.check(generation);
      const source = sources.find(s => s.display_id === String(display.id));
      if (!source || source.thumbnail.isEmpty()) throw new Error('Screen capture failed. Check system permissions.');
      return {content:[{type:'text',text:JSON.stringify({displayId:String(display.id),bounds:display.bounds,imageSize:source.thumbnail.getSize(),displays:displays.map(d=>({id:String(d.id),bounds:d.bounds})),coordinateNote:'Click uses global desktop coordinates. Scale image coordinates to bounds.'})},{type:'image',mimeType:'image/png',data:source.thumbnail.toPNG().toString('base64')}]};
    }
    if (args.action === 'click' && !screen.getAllDisplays().some(d => Number(args.x) >= d.bounds.x && Number(args.x) < d.bounds.x+d.bounds.width && Number(args.y) >= d.bounds.y && Number(args.y) < d.bounds.y+d.bounds.height)) throw new Error('Click coordinates outside connected displays');
    this.check(generation); return text(await this.native(args.action === 'scroll' ? {...args,deltaY:Math.round(Number(args.deltaY))} : args));
  }
  private async native(args: Record<string,unknown>): Promise<any> {
    if (process.platform === 'darwin') {
      if (!this.macControl) throw new Error(this.nativeError || 'Mac control is unavailable');
      return this.macControl(args);
    }
    const command = 'powershell.exe';
    const parameters = ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(this.assets,'native/windows.ps1'),'-Payload',Buffer.from(JSON.stringify(args)).toString('base64')];
    const signal = this.abort.signal;
    return new Promise((resolve,reject) => {
      const child = spawn(command,parameters,{stdio:['pipe','pipe','pipe'],windowsHide:true,signal});
      let output = '', errors = ''; const timeout = setTimeout(() => child.kill(),15000);
      child.stdout.on('data',data => { output += data.toString(); if(output.length>2*1024*1024)child.kill(); }); child.stderr.on('data',data => { errors = (errors+data.toString()).slice(-4000); });
      child.once('error',error => {clearTimeout(timeout);reject(error);});
      child.once('close',code => { clearTimeout(timeout); try { const result = JSON.parse(output.trim()); if (code !== 0 || result.error) reject(new Error(result.error || errors || 'Desktop control failed')); else resolve(result); } catch { reject(new Error(errors || 'Desktop control helper failed')); } });
      child.stdin.end();
    });
  }
}
