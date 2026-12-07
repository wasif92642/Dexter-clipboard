# Long-running helper: remembers the window you were in and sends Ctrl+V to it.
# Protocol (stdin, one command per line): "seq" | "save" | "paste"
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class DexW {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int k);
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

  // Windows blocks background processes from stealing focus; these tricks let us
  // return focus to the window the user was working in.
  public static string LastPath = "";
  public static bool Focus(IntPtr target) {
    LastPath = "already";
    if (!IsWindow(target)) return false;
    if (GetForegroundWindow() == target) return true;
    LastPath = "attach";
    uint me = GetCurrentThreadId();
    uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
    uint tgThread = GetWindowThreadProcessId(target, IntPtr.Zero);
    AttachThreadInput(me, fgThread, true);
    AttachThreadInput(me, tgThread, true);
    BringWindowToTop(target);
    SetForegroundWindow(target);
    AttachThreadInput(me, tgThread, false);
    AttachThreadInput(me, fgThread, false);
    if (GetForegroundWindow() == target) return true;
    // Fallback: any synthetic input unlocks SetForegroundWindow for this process.
    // Use an unassigned virtual key (0x88) - an Alt tap would open app menus.
    keybd_event(0x88, 0, 0, UIntPtr.Zero);
    keybd_event(0x88, 0, 2, UIntPtr.Zero);
    LastPath = "fallback";
    SetForegroundWindow(target);
    return GetForegroundWindow() == target;
  }
}
"@

$target = [IntPtr]::Zero

function Wait-ModifiersUp {
  # Wait (max ~1.5s) until Ctrl / Alt / Shift / Win are released so they don't mix into our Ctrl+V
  for ($i = 0; $i -lt 75; $i++) {
    $down = $false
    foreach ($k in 0x10, 0x11, 0x12, 0x5B, 0x5C) {
      if (([DexW]::GetAsyncKeyState($k) -band 0x8000) -ne 0) { $down = $true }
    }
    if (-not $down) { return }
    Start-Sleep -Milliseconds 20
  }
}

[Console]::Out.WriteLine("ready"); [Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  try {
    if ($line -eq "seq") {
      [Console]::Out.WriteLine([DexW]::GetClipboardSequenceNumber())
    }
    elseif ($line -eq "save") {
      $target = [DexW]::GetForegroundWindow()
      [Console]::Out.WriteLine("saved")
    }
    elseif ($line -eq "restore") {
      $ok = $false
      if ($target -ne [IntPtr]::Zero) { $ok = [DexW]::Focus($target) }
      [Console]::Out.WriteLine("restored:$ok")
    }
    elseif ($line -eq "paste") {
      Wait-ModifiersUp
      $ok = $false
      if ($target -ne [IntPtr]::Zero) { $ok = [DexW]::Focus($target) }
      if ($ok) {
        Start-Sleep -Milliseconds 120  # let the app restore focus to its text field
        [System.Windows.Forms.SendKeys]::SendWait("^v")
        [Console]::Out.WriteLine("pasted:" + [DexW]::LastPath)
      } else {
        # Never send Ctrl+V into a window the user didn't come from
        [Console]::Out.WriteLine("nofocus")
      }
    }
    else { [Console]::Out.WriteLine("unknown") }
  } catch { [Console]::Out.WriteLine("error") }
  [Console]::Out.Flush()
}
