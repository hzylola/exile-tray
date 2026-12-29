$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class ExileTrayHost {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
  [DllImport("gdi32.dll")] public static extern bool StretchBlt(IntPtr hdcDest, int xDest, int yDest, int wDest, int hDest, IntPtr hdcSrc, int xSrc, int ySrc, int wSrc, int hSrc, int rop);
  [DllImport("gdi32.dll")] public static extern int SetStretchBltMode(IntPtr hdc, int mode);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public struct POINT { public int X; public int Y; }
}
"@

$dpiAware = $false
try {
  $dpiAware = [ExileTrayHost]::SetProcessDpiAwarenessContext([IntPtr](-4))
} catch {
  $dpiAware = $false
}
if (-not $dpiAware) {
  [void][ExileTrayHost]::SetProcessDPIAware()
}

function Write-Json($value) {
  [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

function Capture-Window([string]$titleWanted, [string]$outPath) {
  $hwnd = [ExileTrayHost]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 512
  [void][ExileTrayHost]::GetWindowText($hwnd, $sb, $sb.Capacity)
  $title = $sb.ToString()
  if ($title -ne $titleWanted) {
    return @{ ok = $false; error = "The game window is not focused." }
  }
  if ([ExileTrayHost]::IsIconic($hwnd)) {
    return @{ ok = $false; error = "The game window is minimized." }
  }

  $client = New-Object ExileTrayHost+RECT
  [void][ExileTrayHost]::GetClientRect($hwnd, [ref]$client)
  $origin = New-Object ExileTrayHost+POINT
  $origin.X = 0
  $origin.Y = 0
  [void][ExileTrayHost]::ClientToScreen($hwnd, [ref]$origin)
  $width = $client.Right - $client.Left
  $height = $client.Bottom - $client.Top
  if ($width -lt 320 -or $height -lt 240) {
    return @{ ok = $false; error = "The game window is too small to read." }
  }

  $bitmap = New-Object System.Drawing.Bitmap $width, $height
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.CopyFromScreen($origin.X, $origin.Y, 0, 0, (New-Object System.Drawing.Size $width, $height))
    $bitmap.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $probePath = "$outPath.probe.png"
    $smallWidth = [Math]::Min(640, $width)
    $smallHeight = [Math]::Max(1, [int][Math]::Round($height * $smallWidth / $width))
    $small = New-Object System.Drawing.Bitmap $smallWidth, $smallHeight
    $smallGraphics = [System.Drawing.Graphics]::FromImage($small)
    try {
      $smallGraphics.DrawImage($bitmap, 0, 0, $smallWidth, $smallHeight)
      $small.Save($probePath, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
      $smallGraphics.Dispose()
      $small.Dispose()
    }
  } finally {
    $graphics.Dispose()
    $bitmap.Dispose()
  }

  return @{
    ok = $true
    title = $title
    x = $origin.X
    y = $origin.Y
    width = $width
    height = $height
    physical = $true
    path = $outPath
  }
}

function Probe-Window([string]$titleWanted, [string]$outPath, [int]$maxWidth) {
  $hwnd = [ExileTrayHost]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 512
  [void][ExileTrayHost]::GetWindowText($hwnd, $sb, $sb.Capacity)
  $title = $sb.ToString()
  if ($title -ne $titleWanted) {
    return @{ ok = $false; error = "The game window is not focused." }
  }
  if ([ExileTrayHost]::IsIconic($hwnd)) {
    return @{ ok = $false; error = "The game window is minimized." }
  }
  $client = New-Object ExileTrayHost+RECT
  [void][ExileTrayHost]::GetClientRect($hwnd, [ref]$client)
  $origin = New-Object ExileTrayHost+POINT
  $origin.X = 0
  $origin.Y = 0
  [void][ExileTrayHost]::ClientToScreen($hwnd, [ref]$origin)
  $width = $client.Right - $client.Left
  $height = $client.Bottom - $client.Top
  if ($width -lt 320 -or $height -lt 240) {
    return @{ ok = $false; error = "The game window is too small to read." }
  }
  $smallWidth = [Math]::Min($maxWidth, $width)
  $smallHeight = [Math]::Max(1, [int][Math]::Round($height * $smallWidth / $width))
  $small = New-Object System.Drawing.Bitmap $smallWidth, $smallHeight
  $graphics = [System.Drawing.Graphics]::FromImage($small)
  $hdcDest = $graphics.GetHdc()
  $hdcSrc = [ExileTrayHost]::GetDC([IntPtr]::Zero)
  try {
    [void][ExileTrayHost]::SetStretchBltMode($hdcDest, 4)
    [void][ExileTrayHost]::StretchBlt($hdcDest, 0, 0, $smallWidth, $smallHeight, $hdcSrc, $origin.X, $origin.Y, $width, $height, 0x00CC0020)
  } finally {
    $graphics.ReleaseHdc($hdcDest)
    [void][ExileTrayHost]::ReleaseDC([IntPtr]::Zero, $hdcSrc)
    $graphics.Dispose()
  }
  try {
    $small.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $small.Dispose()
  }
  return @{
    ok = $true
    title = $title
    x = $origin.X
    y = $origin.Y
    width = $width
    height = $height
    physical = $true
    path = $outPath
  }
}

Write-Json @{ ok = $true; ready = $true }

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  try {
    $command = $line | ConvertFrom-Json
  } catch {
    Write-Json @{ ok = $false; error = "The host command was not valid JSON." }
    continue
  }
  if ($command.cmd -eq "quit") { break }
  if ($command.cmd -eq "poll") {
    $escape = ([ExileTrayHost]::GetAsyncKeyState(0x1B) -band 0x8000) -ne 0
    $left = ([ExileTrayHost]::GetAsyncKeyState(0x01) -band 0x8000) -ne 0
    Write-Json @{ ok = $true; escape = $escape; left = $left }
    continue
  }
  if ($command.cmd -eq "capture") {
    try {
      Write-Json (Capture-Window ([string]$command.title) ([string]$command.path))
    } catch {
      Write-Json @{ ok = $false; error = $_.Exception.Message }
    }
    continue
  }
  if ($command.cmd -eq "probe") {
    try {
      Write-Json (Probe-Window ([string]$command.title) ([string]$command.path) ([int]$command.maxWidth))
    } catch {
      Write-Json @{ ok = $false; error = $_.Exception.Message }
    }
    continue
  }
  Write-Json @{ ok = $false; error = "Unknown host command." }
}
