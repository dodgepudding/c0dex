param([string]$Payload)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
try {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type @'
using System;
using System.Runtime.InteropServices;
public class C0dexInput {
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out RECT rect);
 [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left,top,right,bottom; }
 [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x,y; }
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint x,uint y,int data,UIntPtr extra);
 [DllImport("user32.dll")] public static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr extra);
 [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION data; }
 [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public KEYBDINPUT keyboard; [FieldOffset(0)] public MOUSEINPUT mouse; }
 [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort key,scan; public uint flags,time; public UIntPtr extra; }
 [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int x,y; public uint data,flags,time; public UIntPtr extra; }
 [DllImport("user32.dll")] public static extern uint SendInput(uint n,INPUT[] input,int size);
 public static void Type(string text) { foreach(char c in text) { INPUT[] input=new INPUT[2]; for(int i=0;i<2;i++){ input[i].type=1; input[i].data.keyboard.scan=c; input[i].data.keyboard.flags=(uint)(4+i*2); } if(SendInput(2,input,Marshal.SizeOf(typeof(INPUT)))!=2)throw new Exception("Input blocked. Target may be elevated."); } }
}
'@
  $value = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)) | ConvertFrom-Json
  if ($value.action -eq 'apps') {
    $apps = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { @{ pid=$_.Id; name=$_.ProcessName; title=$_.MainWindowTitle } })
    @{ apps=$apps } | ConvertTo-Json -Depth 8 -Compress; exit 0
  }
  $target = Get-Process -Id $value.pid
  if ($target.MainWindowHandle -eq 0) { throw 'Application has no visible window' }
  if ($value.action -eq 'inspect') { @{ pid=$target.Id; name=$target.ProcessName; title=$target.MainWindowTitle } | ConvertTo-Json -Compress; exit 0 }
  [void][C0dexInput]::SetForegroundWindow($target.MainWindowHandle)
  Start-Sleep -Milliseconds 150
  if ([C0dexInput]::GetForegroundWindow() -ne $target.MainWindowHandle) { throw 'Unable to focus target app' }
  switch ($value.action) {
    'activate' { }
    'click' {
      $point = New-Object C0dexInput+POINT; $point.x=$value.x; $point.y=$value.y
      [uint32]$ownerId=0; [void][C0dexInput]::GetWindowThreadProcessId([C0dexInput]::WindowFromPoint($point),[ref]$ownerId)
      if ($ownerId -ne $target.Id) { throw 'Click is outside the approved application' }
      [void][C0dexInput]::SetCursorPos($value.x,$value.y); [C0dexInput]::mouse_event(2,0,0,0,[UIntPtr]::Zero); [C0dexInput]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
    }
    'type' { [C0dexInput]::Type($value.text) }
    'key' {
      $keys = @{ Enter=13; Tab=9; Escape=27; Backspace=8; ArrowDown=40; ArrowUp=38; ArrowLeft=37; ArrowRight=39; Copy=67; Paste=86; SelectAll=65 }
      if (!$keys.ContainsKey($value.key)) { throw 'Unsupported key' }
      $modifier = $value.key -in @('Copy','Paste','SelectAll')
      try { if ($modifier) { [C0dexInput]::keybd_event(17,0,0,[UIntPtr]::Zero) }; [C0dexInput]::keybd_event($keys[$value.key],0,0,[UIntPtr]::Zero); [C0dexInput]::keybd_event($keys[$value.key],0,2,[UIntPtr]::Zero) }
      finally { if ($modifier) { [C0dexInput]::keybd_event(17,0,2,[UIntPtr]::Zero) } }
    }
    'scroll' {
      $rect = New-Object C0dexInput+RECT; [void][C0dexInput]::GetWindowRect($target.MainWindowHandle,[ref]$rect)
      [void][C0dexInput]::SetCursorPos([int](($rect.left+$rect.right)/2),[int](($rect.top+$rect.bottom)/2))
      [C0dexInput]::mouse_event(0x800,0,0,-[int]$value.deltaY,[UIntPtr]::Zero)
    }
    default { throw 'Unsupported action' }
  }
  @{ completed=$true } | ConvertTo-Json -Compress
} catch { @{ error=$_.Exception.Message } | ConvertTo-Json -Compress; exit 1 }
