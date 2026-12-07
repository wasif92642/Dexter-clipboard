# Moves the mouse and presses keys for a screen-sharing session that the person at
# this PC has allowed to be controlled. It runs only during such a session.
# One command per line, numbers only:
#   move X Y | down X Y BUTTON | up X Y BUTTON | wheel DELTA | keydown VK | keyup VK | ping
# X and Y are 0..65535 across all monitors.
# Commands arrive on standard input. The administrator copy (input.js sets $Pipe and
# $ServerPid) reads them from a private pipe instead, and exits when it closes.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DexterInput {
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public int mouseData; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] public struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool GetNamedPipeServerProcessId(IntPtr pipe, out uint processId);

  public static void Mouse(int x, int y, uint flags, int data) {
    INPUT i = new INPUT(); i.type = 0;
    i.u.mi.dx = x; i.u.mi.dy = y; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data;
    SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT)));
  }
  public static void Key(ushort vk, bool up) {
    INPUT i = new INPUT(); i.type = 1;
    i.u.ki.wVk = vk; i.u.ki.wScan = (ushort)MapVirtualKey(vk, 0);
    bool extended = (vk >= 33 && vk <= 46) || vk == 91 || vk == 92 || vk == 93 || vk == 163 || vk == 165;
    i.u.ki.dwFlags = (uint)((up ? 2 : 0) | (extended ? 1 : 0));
    SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT)));
  }
}
'@

$inputStream = [Console]::In
$outputStream = [Console]::Out
if ($Pipe) {
  $client = New-Object System.IO.Pipes.NamedPipeClientStream('.', $Pipe, [System.IO.Pipes.PipeDirection]::InOut)
  $client.Connect(15000)
  # only obey the Dexter process that started this helper
  $owner = [uint32]0
  $ok = [DexterInput]::GetNamedPipeServerProcessId($client.SafePipeHandle.DangerousGetHandle(), [ref]$owner)
  if (-not $ok -or $owner -ne $ServerPid) { exit 2 }
  $inputStream = New-Object System.IO.StreamReader($client)
  $outputStream = New-Object System.IO.StreamWriter($client)
  $outputStream.AutoFlush = $true
}

$MOVE = 0x0001; $ABSOLUTE = 0x8000; $ALLSCREENS = 0x4000; $WHEEL = 0x0800
$AT = $MOVE -bor $ABSOLUTE -bor $ALLSCREENS
$DOWN = @(0x0002, 0x0020, 0x0008)   # left, middle, right
$UP = @(0x0004, 0x0040, 0x0010)
$outputStream.WriteLine('ready')

while ($null -ne ($line = $inputStream.ReadLine())) {
  try {
    $p = $line.Split(' ')
    switch ($p[0]) {
      'move' { [DexterInput]::Mouse([int]$p[1], [int]$p[2], $AT, 0) }
      'down' { [DexterInput]::Mouse([int]$p[1], [int]$p[2], ($AT -bor $DOWN[[int]$p[3]]), 0) }
      'up' { [DexterInput]::Mouse([int]$p[1], [int]$p[2], ($AT -bor $UP[[int]$p[3]]), 0) }
      'wheel' { [DexterInput]::Mouse(0, 0, $WHEEL, [int]$p[1]) }
      'keydown' { [DexterInput]::Key([uint16]$p[1], $false) }
      'keyup' { [DexterInput]::Key([uint16]$p[1], $true) }
      'ping' { $outputStream.WriteLine('pong') }
    }
  } catch {
    [Console]::Error.WriteLine($_.Exception.Message)
  }
}
