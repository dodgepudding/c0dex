import { useEffect, useRef } from 'react';
import { Terminal as XTerminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { getTheme, terminalTheme, type ThemeId } from '../shared/themes';

export default function Terminal({ projectPath, themeId }: { projectPath: string; themeId: ThemeId }) {
  const element = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<XTerminal | null>(null);
  const themeRef = useRef(themeId);
  themeRef.current = themeId;
  useEffect(() => { if (terminalRef.current) terminalRef.current.options.theme = terminalTheme(getTheme(themeId)); }, [themeId]);
  useEffect(() => {
    if (!element.current) return;
    const terminal = new XTerminal({ fontFamily: 'SFMono-Regular, Consolas, monospace', fontSize: 12, lineHeight: 1.45, theme: terminalTheme(getTheme(themeRef.current)) });
    terminalRef.current = terminal;
    const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(element.current); fit.fit();
    let processId = '';
    let disposed = false;
    void window.c0dex.terminalStart(projectPath, terminal.cols, terminal.rows).then(id => { processId = id; if (disposed) void window.c0dex.terminalStop(id); }).catch(error => terminal.writeln(`\r\n${String(error)}\r\n`));
    const write = terminal.onData(data => { if (processId) void window.c0dex.terminalWrite(processId, data); });
    const unsubscribe = window.c0dex.onEvent(event => {
      if (event.params.processId !== processId || !processId) return;
      if (event.method === 'command/exec/outputDelta' && typeof event.params.deltaBase64 === 'string') {
        const raw = atob(event.params.deltaBase64);
        const bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
        terminal.write(bytes);
      }
      if (event.method === 'c0dex/terminalError') terminal.writeln(`\r\n${String(event.params.message)}\r\n`);
    });
    const observer = new ResizeObserver(() => { fit.fit(); if (processId) void window.c0dex.terminalResize(processId, terminal.cols, terminal.rows); });
    observer.observe(element.current);
    return () => { disposed = true; observer.disconnect(); unsubscribe(); write.dispose(); terminal.dispose(); terminalRef.current = null; if (processId) void window.c0dex.terminalStop(processId); };
  }, [projectPath]);
  return <div className="terminal" ref={element} />;
}
