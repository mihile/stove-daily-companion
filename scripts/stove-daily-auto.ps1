param(
    [int]$RiichiHoldSeconds = 0,
    [int]$AquariumHoldSeconds = 0,
    [int]$LaunchTimeoutSeconds = 90,
    [switch]$SkipGames,
    [switch]$DryRun,
    [switch]$NoElevate,
    [switch]$PauseOnExit
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

try {
    if ([Console]::IsOutputRedirected) {
        [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    }
    $OutputEncoding = [System.Text.Encoding]::UTF8
} catch {}

$script:LogPath = Join-Path $env:LOCALAPPDATA "Temp\stove-daily-auto.log"

function Write-Step {
    param([string]$Message)
    $ts = Get-Date -Format "HH:mm:ss.fff"
    $line = "[$ts] $Message"
    Write-Host $line
    try { Add-Content -Path $script:LogPath -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue } catch {}
}

function Test-IsAdmin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($id)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-StoveNeedsElevation {
    if (Test-IsAdmin) { return $false }
    $stoveProc = Get-Process -Name STOVE -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $stoveProc) { return $false }
    try {
        return ($null -eq $stoveProc.MainModule)
    } catch {
        return $true
    }
}

if (-not $DryRun -and -not $NoElevate -and (Test-StoveNeedsElevation)) {
    Write-Step "STOVE 런처가 관리자 권한으로 실행 중입니다. 관리자 권한(백그라운드)으로 자동화를 시작합니다..."
    $argList = @(
        "-NoProfile",
        "-ExecutionPolicy", "Bypass",
        "-File", "`"$PSCommandPath`"",
        "-RiichiHoldSeconds", $RiichiHoldSeconds,
        "-AquariumHoldSeconds", $AquariumHoldSeconds,
        "-LaunchTimeoutSeconds", $LaunchTimeoutSeconds,
        "-NoElevate",
        "-PauseOnExit"
    )
    if ($SkipGames) { $argList += "-SkipGames" }
    Start-Process -FilePath "powershell.exe" -ArgumentList $argList -Verb RunAs -WindowStyle Minimized
    exit 0
}

try {
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName System.Runtime.WindowsRuntime

    $win32Code = @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class StoveAutoWin32 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern IntPtr ChildWindowFromPointEx(IntPtr hwndParent, POINT pt, uint uFlags);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT {
        public int X;
        public int Y;
    }

    public class TopWindowInfo {
        public uint Pid;
        public IntPtr Hwnd;
        public string Title;
        public string ClassName;
    }

    public static string ReadWindowTitle(IntPtr hWnd) {
        if (hWnd == IntPtr.Zero || !IsWindow(hWnd)) return "";
        var sb = new StringBuilder(512);
        GetWindowText(hWnd, sb, 512);
        return sb.ToString();
    }

    public static List<TopWindowInfo> FindTopWindowsForPids(uint[] pids) {
        var pidSet = new HashSet<uint>(pids);
        var list = new List<TopWindowInfo>();
        EnumWindows((h, l) => {
            if (!IsWindowVisible(h)) return true;
            uint p;
            GetWindowThreadProcessId(h, out p);
            if (!pidSet.Contains(p)) return true;
            var title = new StringBuilder(512);
            GetWindowText(h, title, 512);
            if (title.Length == 0) return true;
            var cls = new StringBuilder(128);
            GetClassName(h, cls, 128);
            list.Add(new TopWindowInfo {
                Pid = p,
                Hwnd = h,
                Title = title.ToString(),
                ClassName = cls.ToString()
            });
            return true;
        }, IntPtr.Zero);
        return list;
    }

    public static IntPtr FindChildAtScreenPoint(IntPtr parent, int screenX, int screenY) {
        IntPtr cur = parent;
        for (int i = 0; i < 16; i++) {
            POINT pt = new POINT { X = screenX, Y = screenY };
            ScreenToClient(cur, ref pt);
            IntPtr child = ChildWindowFromPointEx(cur, pt, 0x0001 | 0x0002);
            if (child == IntPtr.Zero || child == cur) break;
            var cls = new StringBuilder(128);
            GetClassName(child, cls, 128);
            if (cls.ToString() == "Intermediate D3D Window") {
                IntPtr cef = IntPtr.Zero;
                EnumChildWindows(cur, (h, l) => {
                    var c = new StringBuilder(128);
                    GetClassName(h, c, 128);
                    if (c.ToString() == "Chrome_RenderWidgetHostHWND" && IsWindowVisible(h)) {
                        cef = h;
                        return false;
                    }
                    return true;
                }, IntPtr.Zero);
                if (cef != IntPtr.Zero) return cef;
                break;
            }
            cur = child;
        }
        return cur;
    }

    public const int SW_SHOWNOACTIVATE = 4;
    public const int SW_SHOWMINNOACTIVE = 7;
    public const int SW_RESTORE = 9;
    public const uint SWP_NOSIZE = 0x0001;
    public const uint SWP_NOMOVE = 0x0002;
    public const uint SWP_NOACTIVATE = 0x0010;
    public const uint SWP_SHOWWINDOW = 0x0040;
    public const uint WM_ACTIVATE = 0x0006;
    public const uint WM_SETFOCUS = 0x0007;
    public const uint WM_MOUSEACTIVATE = 0x0021;
    public const uint WM_MOUSEMOVE = 0x0200;
    public const uint WM_LBUTTONDOWN = 0x0201;
    public const uint WM_LBUTTONUP = 0x0202;
    public const uint WM_MOUSEWHEEL = 0x020A;
    public const int MK_LBUTTON = 0x0001;
}
"@
    $cacheDir = Join-Path $env:LOCALAPPDATA "StoveDailyAuto"
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $codeHash = ([System.BitConverter]::ToString($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($win32Code))) -replace '-', '').Substring(0, 10)
    } finally {
        $sha.Dispose()
    }
    $cachedDll = Join-Path $cacheDir "StoveAutoWin32_$codeHash.dll"
    $loadedWin32 = $false
    if (Test-Path $cachedDll) {
        try {
            Add-Type -Path $cachedDll -ErrorAction Stop
            $loadedWin32 = $true
        } catch {}
    }
    if (-not $loadedWin32) {
        try {
            if (-not (Test-Path $cacheDir)) { New-Item -Path $cacheDir -ItemType Directory -Force | Out-Null }
            Add-Type -TypeDefinition $win32Code -OutputAssembly $cachedDll -ErrorAction Stop
            if (-not ([System.Management.Automation.PSTypeName]'StoveAutoWin32').Type) {
                Add-Type -Path $cachedDll -ErrorAction Stop
            }
            $loadedWin32 = $true
        } catch {}
    }
    if (-not $loadedWin32) {
        for ($compileTry = 1; $compileTry -le 2; $compileTry++) {
            try {
                Add-Type -TypeDefinition $win32Code -ErrorAction Stop
                break
            } catch {
                if ($compileTry -eq 2) { throw }
                Start-Sleep -Milliseconds 500
            }
        }
    }

    [StoveAutoWin32]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null

    [void][Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
    [void][Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType = WindowsRuntime]
    [void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
    [void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    [void][Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

    $script:AsTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and
        $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]

    $script:OcrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new("ko"))
    if (-not $script:OcrEngine) {
        $script:OcrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    }
    $script:SidebarCache = @{}
    $script:LayoutCachePath = Join-Path $cacheDir "layout-cache.json"
    $script:LayoutCacheDirty = $false
    $script:LayoutCacheData = @{}
    if (Test-Path $script:LayoutCachePath) {
        try {
            $parsed = Get-Content -Path $script:LayoutCachePath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($parsed) {
                foreach ($p in $parsed.PSObject.Properties) {
                    $sub = @{}
                    foreach ($sp in $p.Value.PSObject.Properties) {
                        $sub[$sp.Name] = @{ dx = [int]$sp.Value.dx; dy = [int]$sp.Value.dy }
                    }
                    $script:LayoutCacheData[$p.Name] = $sub
                }
            }
        } catch {}
    }

    function Get-StoveRect {
        param([IntPtr]$Hwnd)
        $r = New-Object StoveAutoWin32+RECT
        if (-not [StoveAutoWin32]::GetWindowRect($Hwnd, [ref]$r)) { return $null }
        return [PSCustomObject]@{ Left = $r.Left; Top = $r.Top; Right = $r.Right; Bottom = $r.Bottom; Width = ($r.Right - $r.Left); Height = ($r.Bottom - $r.Top) }
    }

    function Get-CachedPoint {
        param([IntPtr]$Hwnd, [string]$Key)
        $r = Get-StoveRect $Hwnd
        if (-not $r -or $r.Width -le 0 -or $r.Height -le 0) { return $null }
        $sizeKey = "$($r.Width)x$($r.Height)"
        if ($script:LayoutCacheData.ContainsKey($sizeKey) -and $script:LayoutCacheData[$sizeKey].ContainsKey($Key)) {
            $pt = $script:LayoutCacheData[$sizeKey][$Key]
            return [PSCustomObject]@{
                CenterX = [int]($r.Left + $pt.dx)
                CenterY = [int]($r.Top + $pt.dy)
                Text    = "cached:$Key"
            }
        }
        return $null
    }

    function Set-CachedPoint {
        param($Rect, [int]$Width, [int]$Height, [string]$Key, [int]$ScreenX, [int]$ScreenY)
        if ($Width -le 0 -or $Height -le 0) { return }
        $sizeKey = "${Width}x${Height}"
        if (-not $script:LayoutCacheData.ContainsKey($sizeKey)) {
            $script:LayoutCacheData[$sizeKey] = @{}
        }
        $dx = [int]($ScreenX - $Rect.Left)
        $dy = [int]($ScreenY - $Rect.Top)
        $existing = $script:LayoutCacheData[$sizeKey][$Key]
        if (-not $existing -or $existing.dx -ne $dx -or $existing.dy -ne $dy) {
            $script:LayoutCacheData[$sizeKey][$Key] = @{ dx = $dx; dy = $dy }
            $script:LayoutCacheDirty = $true
        }
    }

    function Save-LayoutCache {
        if (-not $script:LayoutCacheDirty) { return }
        try {
            if (-not (Test-Path $cacheDir)) { New-Item -Path $cacheDir -ItemType Directory -Force | Out-Null }
            $script:LayoutCacheData | ConvertTo-Json -Depth 4 | Set-Content -Path $script:LayoutCachePath -Encoding UTF8
            $script:LayoutCacheDirty = $false
        } catch {}
    }

    $script:ConsoleHwnd = [StoveAutoWin32]::GetConsoleWindow()
    # Edge는 사용자가 직접 보고 있을 수 있으므로 강제 숨김 대상에서 제외한다.
    $script:BackgroundOnlyProcs = @("STOVE", "Mahjong-JP", "underaquarium")

    function Await-WinRt {
        param($WinRtTask, [Type]$ResultType)
        $asTask = $script:AsTaskGeneric.MakeGenericMethod($ResultType)
        $netTask = $asTask.Invoke($null, @($WinRtTask))
        $netTask.Wait(-1) | Out-Null
        return $netTask.Result
    }

    function Get-HwndProcessName {
        param([IntPtr]$Hwnd)
        if ($Hwnd -eq [IntPtr]::Zero) { return "" }
        $pidOut = 0
        [StoveAutoWin32]::GetWindowThreadProcessId($Hwnd, [ref]$pidOut) | Out-Null
        if ($pidOut -eq 0) { return "" }
        $p = Get-Process -Id $pidOut -ErrorAction SilentlyContinue
        if ($p) { return $p.ProcessName }
        return ""
    }

    function Get-UserAnchorWindow {
        param([IntPtr]$CurrentAnchor = [IntPtr]::Zero)
        $fg = [StoveAutoWin32]::GetForegroundWindow()
        if ($fg -ne [IntPtr]::Zero -and $fg -ne $script:ConsoleHwnd) {
            $name = Get-HwndProcessName $fg
            if ($name -and ($name -notin $script:BackgroundOnlyProcs)) {
                return $fg
            }
        }
        if ($CurrentAnchor -ne [IntPtr]::Zero -and [StoveAutoWin32]::IsWindow($CurrentAnchor)) {
            return $CurrentAnchor
        }
        return [IntPtr]::Zero
    }

    function Focus-Window {
        param([IntPtr]$Hwnd)
        if ($Hwnd -eq [IntPtr]::Zero -or -not [StoveAutoWin32]::IsWindow($Hwnd)) { return $false }
        if ([StoveAutoWin32]::IsIconic($Hwnd)) {
            [StoveAutoWin32]::ShowWindow($Hwnd, [StoveAutoWin32]::SW_RESTORE) | Out-Null
            Start-Sleep -Milliseconds 120
        }
        $fg = [StoveAutoWin32]::GetForegroundWindow()
        if ($fg -eq $Hwnd) { return $true }

        $dummy = 0
        $fgThread = if ($fg -ne [IntPtr]::Zero) { [StoveAutoWin32]::GetWindowThreadProcessId($fg, [ref]$dummy) } else { 0 }
        $targetThread = [StoveAutoWin32]::GetWindowThreadProcessId($Hwnd, [ref]$dummy)
        $curThread = [StoveAutoWin32]::GetCurrentThreadId()

        if ($fgThread -ne 0 -and $fgThread -ne $curThread) {
            [StoveAutoWin32]::AttachThreadInput($curThread, $fgThread, $true) | Out-Null
        }
        if ($targetThread -ne 0 -and $targetThread -ne $curThread) {
            [StoveAutoWin32]::AttachThreadInput($curThread, $targetThread, $true) | Out-Null
        }
        try {
            $flags = [StoveAutoWin32]::SWP_NOMOVE -bor [StoveAutoWin32]::SWP_NOSIZE -bor [StoveAutoWin32]::SWP_SHOWWINDOW
            [StoveAutoWin32]::SetWindowPos($Hwnd, [IntPtr](-1), 0, 0, 0, 0, $flags) | Out-Null
            [StoveAutoWin32]::SetWindowPos($Hwnd, [IntPtr](-2), 0, 0, 0, 0, $flags) | Out-Null
            [StoveAutoWin32]::BringWindowToTop($Hwnd) | Out-Null
            [StoveAutoWin32]::SetForegroundWindow($Hwnd) | Out-Null
        } finally {
            if ($targetThread -ne 0 -and $targetThread -ne $curThread) {
                [StoveAutoWin32]::AttachThreadInput($curThread, $targetThread, $false) | Out-Null
            }
            if ($fgThread -ne 0 -and $fgThread -ne $curThread) {
                [StoveAutoWin32]::AttachThreadInput($curThread, $fgThread, $false) | Out-Null
            }
        }
        return ([StoveAutoWin32]::GetForegroundWindow() -eq $Hwnd)
    }

    function Send-WindowToBackNoActivate {
        param([IntPtr]$Hwnd)
        if ($Hwnd -eq [IntPtr]::Zero -or -not [StoveAutoWin32]::IsWindow($Hwnd)) { return }
        $flags = [StoveAutoWin32]::SWP_NOMOVE -bor [StoveAutoWin32]::SWP_NOSIZE -bor [StoveAutoWin32]::SWP_NOACTIVATE
        [StoveAutoWin32]::SetWindowPos($Hwnd, [IntPtr]1, 0, 0, 0, 0, $flags) | Out-Null
    }

    function Restore-UserFocus {
        param([IntPtr]$AnchorHwnd, [IntPtr]$PushBackHwnd = [IntPtr]::Zero)
        if ($PushBackHwnd -ne [IntPtr]::Zero) {
            Send-WindowToBackNoActivate $PushBackHwnd
        }
        if ($AnchorHwnd -ne [IntPtr]::Zero -and [StoveAutoWin32]::IsWindow($AnchorHwnd)) {
            $fg = [StoveAutoWin32]::GetForegroundWindow()
            if ($fg -ne $AnchorHwnd) {
                Focus-Window $AnchorHwnd | Out-Null
            }
        }
    }

    function Invoke-BackgroundClick {
        param(
            [IntPtr]$ParentHwnd,
            [int]$ScreenX,
            [int]$ScreenY,
            [switch]$ReinforceCef
        )
        $target = [StoveAutoWin32]::FindChildAtScreenPoint($ParentHwnd, $ScreenX, $ScreenY)
        $pt = New-Object StoveAutoWin32+POINT
        $pt.X = $ScreenX
        $pt.Y = $ScreenY
        [StoveAutoWin32]::ScreenToClient($target, [ref]$pt) | Out-Null
        $lParam = [IntPtr]((([int]$pt.Y -band 0xFFFF) -shl 16) -bor ([int]$pt.X -band 0xFFFF))

        $sb = New-Object System.Text.StringBuilder 64
        [StoveAutoWin32]::GetClassName($target, $sb, 64) | Out-Null
        $isCef = ($sb.ToString() -eq "Chrome_RenderWidgetHostHWND")

        if ($isCef -or $ReinforceCef) {
            # 창을 위로 올리거나 마우스를 움직이지 않고 CEF 위젯 내부에만 활성/포커스 메시지 전달
            [StoveAutoWin32]::PostMessage($target, [StoveAutoWin32]::WM_ACTIVATE, [IntPtr]1, [IntPtr]::Zero) | Out-Null
            [StoveAutoWin32]::PostMessage($target, [StoveAutoWin32]::WM_SETFOCUS, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
            [StoveAutoWin32]::PostMessage($target, [StoveAutoWin32]::WM_MOUSEACTIVATE, $ParentHwnd, [IntPtr]0x02010001) | Out-Null
            Start-Sleep -Milliseconds 15
        }

        [StoveAutoWin32]::PostMessage($target, [StoveAutoWin32]::WM_MOUSEMOVE, [IntPtr]::Zero, $lParam) | Out-Null
        Start-Sleep -Milliseconds 25
        [StoveAutoWin32]::PostMessage($target, [StoveAutoWin32]::WM_LBUTTONDOWN, [IntPtr]([StoveAutoWin32]::MK_LBUTTON), $lParam) | Out-Null
        Start-Sleep -Milliseconds 30
        [StoveAutoWin32]::PostMessage($target, [StoveAutoWin32]::WM_LBUTTONUP, [IntPtr]::Zero, $lParam) | Out-Null

        if ($ReinforceCef -and $isCef) {
            Start-Sleep -Milliseconds 40
            [StoveAutoWin32]::PostMessage($target, [StoveAutoWin32]::WM_LBUTTONDOWN, [IntPtr]([StoveAutoWin32]::MK_LBUTTON), $lParam) | Out-Null
            Start-Sleep -Milliseconds 30
            [StoveAutoWin32]::PostMessage($target, [StoveAutoWin32]::WM_LBUTTONUP, [IntPtr]::Zero, $lParam) | Out-Null
        }
        return $target
    }

    function Invoke-BackgroundScroll {
        param([IntPtr]$ParentHwnd, [int]$ScreenX, [int]$ScreenY, [int]$Delta = -360)
        $target = [StoveAutoWin32]::FindChildAtScreenPoint($ParentHwnd, $ScreenX, $ScreenY)
        $wParam = [IntPtr](([int]$Delta -band 0xFFFF) -shl 16)
        $lParam = [IntPtr]((([int]$ScreenY -band 0xFFFF) -shl 16) -bor ([int]$ScreenX -band 0xFFFF))
        [StoveAutoWin32]::PostMessage($target, [StoveAutoWin32]::WM_MOUSEWHEEL, $wParam, $lParam) | Out-Null
    }

    function Get-StoveWindow {
        return Get-Process -Name STOVE -ErrorAction SilentlyContinue |
            Where-Object { $_.MainWindowHandle -ne 0 } |
            Select-Object -First 1
    }

    function Get-WindowOcrLines {
        param(
            [IntPtr]$Hwnd,
            [switch]$AllowScreenFallback,
            [string]$Region = "Full"
        )

        if ([StoveAutoWin32]::IsIconic($Hwnd)) {
            [StoveAutoWin32]::ShowWindow($Hwnd, [StoveAutoWin32]::SW_SHOWNOACTIVATE) | Out-Null
            Send-WindowToBackNoActivate $Hwnd
            Start-Sleep -Milliseconds 220
        }

        $rect = New-Object StoveAutoWin32+RECT
        if (-not [StoveAutoWin32]::GetWindowRect($Hwnd, [ref]$rect)) {
            throw "창 좌표를 읽지 못했습니다."
        }
        $w = $rect.Right - $rect.Left
        $h = $rect.Bottom - $rect.Top
        if ($w -le 0 -or $h -le 0) {
            throw "창 크기가 올바르지 않습니다 (${w}x${h})."
        }

        $cropX = 0; $cropY = 0; $cropW = $w; $cropH = $h
        switch ($Region) {
            "Library" {
                $cropX = [Math]::Min(280, [int]($w * 0.25))
                $cropY = 60
                $cropW = $w - $cropX
                $cropH = [Math]::Max(200, [int]($h * 0.78) - $cropY)
            }
            "RightPane" {
                $cropX = [Math]::Min(280, [int]($w * 0.25))
                $cropY = 60
                $cropW = $w - $cropX
                $cropH = $h - $cropY
            }
            "Notice" {
                $cropX = [Math]::Min(280, [int]($w * 0.25))
                $cropY = [int]($h * 0.18)
                $cropW = $w - $cropX
                $cropH = [Math]::Max(200, [int]($h * 0.68) - $cropY)
            }
        }

        $bmp = New-Object System.Drawing.Bitmap($w, $h)
        $usedBackground = $false
        $imgBytes = $null
        try {
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            try {
                $hdc = $g.GetHdc()
                try {
                    $usedBackground = [StoveAutoWin32]::PrintWindow($Hwnd, $hdc, 2)
                } finally {
                    $g.ReleaseHdc($hdc)
                }
                if (-not $usedBackground) {
                    if (-not $AllowScreenFallback) {
                        return [PSCustomObject]@{ Rect = $rect; Width = $w; Height = $h; Lines = @(); BackgroundCaptured = $false }
                    }
                    $g.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($w, $h)))
                }
            } finally {
                $g.Dispose()
            }
            $targetBmp = $bmp
            $croppedBmp = $null
            if ($Region -ne "Full" -and $cropW -gt 0 -and $cropH -gt 0 -and ($cropX + $cropW) -le $w -and ($cropY + $cropH) -le $h) {
                $croppedBmp = $bmp.Clone((New-Object System.Drawing.Rectangle($cropX, $cropY, $cropW, $cropH)), $bmp.PixelFormat)
                $targetBmp = $croppedBmp
            }
            try {
                $ms = New-Object System.IO.MemoryStream
                try {
                    $targetBmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
                    $imgBytes = $ms.ToArray()
                } finally {
                    $ms.Dispose()
                }
            } finally {
                if ($croppedBmp) { $croppedBmp.Dispose() }
            }
        } finally {
            $bmp.Dispose()
        }

        $ras = $null
        try {
            $ras = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
            $writer = New-Object Windows.Storage.Streams.DataWriter($ras.GetOutputStreamAt(0))
            try {
                $writer.WriteBytes($imgBytes)
                Await-WinRt ($writer.StoreAsync()) ([uint32]) | Out-Null
                $writer.DetachStream() | Out-Null
            } finally {
                $writer.Dispose()
            }
            $ras.Seek(0)
            $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
            $sbmp = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
            $res = Await-WinRt ($script:OcrEngine.RecognizeAsync($sbmp)) ([Windows.Media.Ocr.OcrResult])
            $items = @()
            foreach ($line in @($res.Lines)) {
                $words = @($line.Words)
                if ($words.Count -eq 0) { continue }
                $minX = $cropX + ($words | ForEach-Object { $_.BoundingRect.X } | Measure-Object -Minimum).Minimum
                $minY = $cropY + ($words | ForEach-Object { $_.BoundingRect.Y } | Measure-Object -Minimum).Minimum
                $maxX = $cropX + ($words | ForEach-Object { $_.BoundingRect.X + $_.BoundingRect.Width } | Measure-Object -Maximum).Maximum
                $maxY = $cropY + ($words | ForEach-Object { $_.BoundingRect.Y + $_.BoundingRect.Height } | Measure-Object -Maximum).Maximum
                $wordItems = @()
                foreach ($wd in $words) {
                    $wx = [int]($cropX + $wd.BoundingRect.X)
                    $wy = [int]($cropY + $wd.BoundingRect.Y)
                    $ww = [int]$wd.BoundingRect.Width
                    $wh = [int]$wd.BoundingRect.Height
                    $wordItems += [PSCustomObject]@{
                        Text    = $wd.Text
                        X       = $wx
                        Y       = $wy
                        Width   = $ww
                        Height  = $wh
                        CenterX = [int]($rect.Left + $wx + $ww / 2)
                        CenterY = [int]($rect.Top + $wy + $wh / 2)
                    }
                }
                $item = [PSCustomObject]@{
                    Text    = $line.Text
                    X       = [int]$minX
                    Y       = [int]$minY
                    Width   = [int]($maxX - $minX)
                    Height  = [int]($maxY - $minY)
                    CenterX = [int]($rect.Left + ($minX + $maxX) / 2)
                    CenterY = [int]($rect.Top + ($minY + $maxY) / 2)
                    Words   = $wordItems
                }
                $items += $item
                if ($item.X -lt 320) {
                    $compact = $item.Text -replace '\s+', ''
                    if ($compact -match '라이브러리|라이브러') {
                        $script:SidebarCache['Library'] = $item
                        Set-CachedPoint -Rect $rect -Width $w -Height $h -Key 'Library' -ScreenX $item.CenterX -ScreenY $item.CenterY
                    } elseif ($item.Text -match 'LOST\s*ARK|로스트아크') {
                        $script:SidebarCache['LostArk'] = $item
                        Set-CachedPoint -Rect $rect -Width $w -Height $h -Key 'LostArk' -ScreenX $item.CenterX -ScreenY $item.CenterY
                    }
                }
            }
            return [PSCustomObject]@{
                Rect               = $rect
                Width              = $w
                Height             = $h
                Lines              = $items
                BackgroundCaptured = $usedBackground
            }
        } finally {
            if ($ras) { $ras.Dispose() }
        }
    }

    function Get-StoveOcr {
        param([IntPtr]$StoveHwnd, [IntPtr]$UserAnchor, [string]$Region = "Full")
        $ocr = Get-WindowOcrLines -Hwnd $StoveHwnd -Region $Region
        if (-not $ocr.BackgroundCaptured) {
            Write-Step "백그라운드 캡처 실패 -> 짧은 전면 캡처 후 즉시 포커스를 복구합니다..."
            Focus-Window $StoveHwnd | Out-Null
            Start-Sleep -Milliseconds 150
            $ocr = Get-WindowOcrLines -Hwnd $StoveHwnd -AllowScreenFallback -Region $Region
            Restore-UserFocus -AnchorHwnd $UserAnchor -PushBackHwnd $StoveHwnd
        }
        return $ocr
    }

    function Find-NoticeAllButton {
        param($Lines)
        $notice = $Lines | Where-Object {
            $_.X -gt 300 -and ($_.Text -replace '\s+', '') -match '공지사항'
        } | Select-Object -First 1
        if (-not $notice) { return $null }

        return $Lines | Where-Object {
            $_.X -gt $notice.X -and
            [Math]::Abs($_.Y - $notice.Y) -le 45 -and
            ($_.Text -replace '\s+', '') -match '전체보기|전제보기'
        } | Sort-Object { [Math]::Abs($_.Y - $notice.Y) } | Select-Object -First 1
    }

    function Find-GameCardInOcr {
        param($Ocr, [string]$LinePattern, [string]$WordPattern)
        $line = $Ocr.Lines | Where-Object {
            $_.X -gt 300 -and ($_.Text -replace '\s+', '') -match $LinePattern
        } | Select-Object -First 1
        if (-not $line) { return $null }

        # 가로로 나란한 두 게임 카드가 한 OCR 줄로 합쳐져도 해당 게임 단어의 좌표만 추출한다.
        $matchedWords = @($line.Words | Where-Object { ($_.Text -replace '\s+', '') -match $WordPattern })
        if ($matchedWords.Count -gt 0) {
            $wMinX = ($matchedWords | ForEach-Object { $_.X } | Measure-Object -Minimum).Minimum
            $wMinY = ($matchedWords | ForEach-Object { $_.Y } | Measure-Object -Minimum).Minimum
            $wMaxX = ($matchedWords | ForEach-Object { $_.X + $_.Width } | Measure-Object -Maximum).Maximum
            $wMaxY = ($matchedWords | ForEach-Object { $_.Y + $_.Height } | Measure-Object -Maximum).Maximum
            return [PSCustomObject]@{
                Text    = ($matchedWords | ForEach-Object { $_.Text }) -join " "
                X       = [int]$wMinX
                Y       = [int]$wMinY
                Width   = [int]($wMaxX - $wMinX)
                Height  = [int]($wMaxY - $wMinY)
                CenterX = [int]($Ocr.Rect.Left + ($wMinX + $wMaxX) / 2)
                CenterY = [int]($Ocr.Rect.Top + ($wMinY + $wMaxY) / 2)
            }
        }
        return $line
    }

    function Find-PlayButton {
        param($Ocr, $RowY = -1, $MinX = 300)
        $playRegex = '^[^가-힣a-zA-Z0-9]{0,3}(플레이|게임시작)$'
        if ($RowY -ge 0) {
            $inline = $Ocr.Lines | Where-Object {
                $_.X -gt $MinX -and
                [Math]::Abs($_.Y - $RowY) -le 65 -and
                ($_.Text -replace '\s+', '') -match $playRegex
            } | Sort-Object X -Descending | Select-Object -First 1
            if ($inline) { return $inline }
        }
        $bottomMinY = [int]($Ocr.Height * 0.68)
        $bottomBtn = $Ocr.Lines | Where-Object {
            $_.X -gt 300 -and
            $_.Y -ge $bottomMinY -and
            ($_.Text -replace '\s+', '') -match $playRegex
        } | Sort-Object X -Descending | Select-Object -First 1
        if ($bottomBtn) { return $bottomBtn }

        return $null
    }

    function Open-StoveLibraryBackground {
        param(
            [IntPtr]$StoveHwnd,
            [IntPtr]$UserAnchor,
            [string]$WaitPattern = "",
            $AllWatchers = $null,
            [ref]$UserAnchorRef = $null
        )
        $libMenu = $script:SidebarCache['Library']
        if (-not $libMenu) { $libMenu = Get-CachedPoint -Hwnd $StoveHwnd -Key 'Library' }
        if (-not $libMenu) {
            $ocr = Get-StoveOcr -StoveHwnd $StoveHwnd -UserAnchor $UserAnchor -Region "Full"
            $libMenu = $ocr.Lines | Where-Object {
                $_.X -lt 320 -and ($_.Text -replace '\s+', '') -match '라이브러리|라이브러'
            } | Select-Object -First 1
        }
        if (-not $libMenu) {
            throw "STOVE 좌측 메뉴에서 '라이브러리'를 찾지 못했습니다."
        }
        Invoke-BackgroundClick -ParentHwnd $StoveHwnd -ScreenX $libMenu.CenterX -ScreenY $libMenu.CenterY | Out-Null
        Start-Sleep -Milliseconds 220
        $ocr = $null
        for ($poll = 1; $poll -le 8; $poll++) {
            if ($AllWatchers -and $UserAnchorRef) {
                Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef
            }
            $ocr = Get-StoveOcr -StoveHwnd $StoveHwnd -UserAnchor $UserAnchor -Region "Library"
            if ($WaitPattern) {
                $hit = $ocr.Lines | Where-Object {
                    $_.X -gt 300 -and ($_.Text -replace '\s+', '') -match $WaitPattern
                } | Select-Object -First 1
                if ($hit) { return $ocr }
            }
            $isLibView = $ocr.Lines | Where-Object {
                $_.X -gt 300 -and $_.Y -lt 260 -and ($_.Text -replace '\s+', '') -match '설치됨|설치한|플레이가능|보유게임|전체게임'
            } | Select-Object -First 1
            if ($isLibView -and ($poll -ge 2 -or -not $WaitPattern)) { return $ocr }
            Start-Sleep -Milliseconds 80
        }
        return $ocr
    }

    function Get-EdgeWindow {
        foreach ($procName in @("msedge", "chrome")) {
            $procs = @(Get-Process -Name $procName -ErrorAction SilentlyContinue)
            if ($procs.Count -eq 0) { continue }
            $pids = [uint32[]]@($procs | ForEach-Object { [uint32]$_.Id })
            $wins = @([StoveAutoWin32]::FindTopWindowsForPids($pids) | Where-Object {
                $_.ClassName -eq "Chrome_WidgetWin_1" -and
                $_.Title -notmatch '창을 공유하고 있습니다|화면을 공유하고 있습니다|is sharing'
            })
            if ($wins.Count -eq 0) { continue }

            $preferred = $wins | Where-Object { $_.Title -match '로스트아크.*(공지사항|점검)|스토브 플레이크 샵' } | Select-Object -First 1
            if (-not $preferred) {
                $preferred = $wins | Where-Object { $_.Title -match 'Microsoft.*Edge|Google Chrome' } | Select-Object -First 1
            }
            if (-not $preferred) {
                $preferred = $wins | Select-Object -First 1
            }
            return [PSCustomObject]@{
                ProcessName = $procName
                Pid         = $preferred.Pid
                Hwnd        = $preferred.Hwnd
                Title       = $preferred.Title
            }
        }
        return $null
    }

    function Get-BrowserTabCount {
        param([IntPtr]$Hwnd)
        if ($Hwnd -eq [IntPtr]::Zero) { return 0 }
        $t = [StoveAutoWin32]::ReadWindowTitle($Hwnd)
        if (-not $t) { return 0 }
        if ($t -match '외\s*페이지\s*(\d+)\s*개') { return 1 + [int]$Matches[1] }
        if ($t -match 'and\s+(\d+)\s+more\s+page') { return 1 + [int]$Matches[1] }
        return 1
    }

    function Set-UnityTinyWindowPrefs {
        $targets = @(
            "HKCU:\Software\HappyWoods\RiichiCity",
            "HKCU:\Software\devdup\underaquarium"
        )
        $prefs = @{
            "Screenmanager Fullscreen mode_h3630240806"            = 3
            "Screenmanager Resolution Use Native_h1405027254"      = 0
            "Screenmanager Resolution Width_h182942802"            = 320
            "Screenmanager Resolution Height_h2627697771"          = 240
            "Screenmanager Resolution Window Width_h2524650974"    = 320
            "Screenmanager Resolution Window Height_h1684712807"   = 240
        }
        foreach ($regPath in $targets) {
            if (-not (Test-Path $regPath)) { continue }
            foreach ($entry in $prefs.GetEnumerator()) {
                try {
                    New-ItemProperty -Path $regPath -Name $entry.Key -Value $entry.Value -PropertyType DWord -Force | Out-Null
                } catch {}
            }
        }
    }

    function Step-GameWatchers {
        param($Watchers, [ref]$UserAnchorRef)
        $UserAnchorRef.Value = Get-UserAnchorWindow $UserAnchorRef.Value

        $fgHwnd = [StoveAutoWin32]::GetForegroundWindow()
        $fgName = Get-HwndProcessName $fgHwnd
        if ($fgName -in $script:BackgroundOnlyProcs) {
            if ($fgName -ne "STOVE") {
                [StoveAutoWin32]::ShowWindow($fgHwnd, [StoveAutoWin32]::SW_SHOWMINNOACTIVE) | Out-Null
            }
            Restore-UserFocus -AnchorHwnd $UserAnchorRef.Value -PushBackHwnd $fgHwnd
        }

        foreach ($w in $Watchers) {
            if ($w.Done) { continue }
            $procs = @(Get-Process -Name $w.ProcessName -ErrorAction SilentlyContinue)

            # 비동기 종료 대기 중인 게임 확인 (다른 게임/Edge 폴링을 블로킹하지 않음)
            if ($w.CloseRequestedAt) {
                if ($procs.Count -eq 0) {
                    $w.Done = $true
                    $w.ClosedAt = Get-Date
                    Write-Step "[$($w.DisplayName)] 종료 완료"
                    Restore-UserFocus -AnchorHwnd $UserAnchorRef.Value
                } elseif (((Get-Date) - $w.CloseRequestedAt).TotalMilliseconds -ge 1200) {
                    $procs | Stop-Process -Force -ErrorAction SilentlyContinue
                    $w.Done = $true
                    $w.ClosedAt = Get-Date
                    Write-Step "[$($w.DisplayName)] 종료 완료 (강제)"
                    Restore-UserFocus -AnchorHwnd $UserAnchorRef.Value
                }
                continue
            }

            if ($procs.Count -gt 0) {
                if (-not $w.StartedAt) {
                    $w.StartedAt = Get-Date
                    Write-Step "[$($w.DisplayName)] 프로세스 감지됨 ($($w.ProcessName))"
                }
                $winProcs = @($procs | Where-Object { $_.MainWindowHandle -ne 0 })
                if ($winProcs.Count -gt 0) {
                    foreach ($wp in $winProcs) {
                        [StoveAutoWin32]::ShowWindow($wp.MainWindowHandle, [StoveAutoWin32]::SW_SHOWMINNOACTIVE) | Out-Null
                        Send-WindowToBackNoActivate $wp.MainWindowHandle
                    }
                    Restore-UserFocus -AnchorHwnd $UserAnchorRef.Value
                    if (-not $w.WindowDetectedAt) {
                        $w.WindowDetectedAt = Get-Date
                        if ($w.HoldSeconds -le 0) {
                            Write-Step "[$($w.DisplayName)] 창 감지됨 -> 즉시 종료"
                        } else {
                            Write-Step "[$($w.DisplayName)] 창 감지됨 -> 최소화 후 $($w.HoldSeconds)초 유지"
                        }
                    }
                }

                $readyToClose = $false
                if ($w.WindowDetectedAt -and ((Get-Date) - $w.WindowDetectedAt).TotalSeconds -ge $w.HoldSeconds) {
                    $readyToClose = $true
                } elseif (-not $w.WindowDetectedAt -and ((Get-Date) - $w.StartedAt).TotalSeconds -ge (6 + $w.HoldSeconds)) {
                    $readyToClose = $true
                }

                if ($readyToClose) {
                    foreach ($proc in $procs) {
                        try { $proc.CloseMainWindow() | Out-Null } catch {}
                    }
                    $w.CloseRequestedAt = Get-Date
                    Restore-UserFocus -AnchorHwnd $UserAnchorRef.Value
                }
            }
        }
    }

    function Trigger-StoveLibraryGame {
        param(
            [IntPtr]$StoveHwnd,
            $Watcher,
            $AllWatchers,
            [ref]$UserAnchorRef,
            [switch]$UseQuickFallback
        )

        if ($Watcher.Done -or @(Get-Process -Name $Watcher.ProcessName -ErrorAction SilentlyContinue).Count -gt 0) {
            $Watcher.TriggeredAt = Get-Date
            return
        }

        Write-Step "[$($Watcher.DisplayName)] 라이브러리 백그라운드 실행 요청..."
        $ocr = Open-StoveLibraryBackground -StoveHwnd $StoveHwnd -UserAnchor $UserAnchorRef.Value -WaitPattern $Watcher.TitlePattern -AllWatchers $AllWatchers -UserAnchorRef $UserAnchorRef
        Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef

        $gameItem = $null
        $triedInstalled = $false
        for ($scan = 1; $scan -le 5; $scan++) {
            $gameItem = Find-GameCardInOcr -Ocr $ocr -LinePattern $Watcher.TitlePattern -WordPattern $Watcher.WordPattern
            if ($gameItem) { break }

            if (-not $triedInstalled) {
                $inst = $ocr.Lines | Where-Object {
                    $_.X -gt 300 -and $_.Y -lt 260 -and ($_.Text -replace '\s+', '') -match '설치됨|설치한|플레이가능'
                } | Select-Object -First 1
                if ($inst) {
                    $triedInstalled = $true
                    Invoke-BackgroundClick -ParentHwnd $StoveHwnd -ScreenX $inst.CenterX -ScreenY $inst.CenterY | Out-Null
                    Start-Sleep -Milliseconds 350
                    Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef
                    $ocr = Get-StoveOcr -StoveHwnd $StoveHwnd -UserAnchor $UserAnchorRef.Value
                    continue
                }
            }

            if ($scan -le 3) {
                $scrollX = [int]($ocr.Rect.Left + $ocr.Width * 0.6)
                $scrollY = [int]($ocr.Rect.Top + $ocr.Height * 0.5)
                Invoke-BackgroundScroll -ParentHwnd $StoveHwnd -ScreenX $scrollX -ScreenY $scrollY -Delta -360
                Start-Sleep -Milliseconds 350
                Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef
                $ocr = Get-StoveOcr -StoveHwnd $StoveHwnd -UserAnchor $UserAnchorRef.Value
            }
        }

        if (-not $gameItem) {
            $sample = ($ocr.Lines | Where-Object { $_.X -gt 300 } | Select-Object -First 12 | ForEach-Object { $_.Text }) -join " | "
            throw "[$($Watcher.DisplayName)] 라이브러리에서 게임을 찾지 못했습니다. (감지 텍스트: $sample)"
        }

        $playBtn = Find-PlayButton -Ocr $ocr -RowY $gameItem.Y -MinX $gameItem.X
        if ($playBtn) {
            Write-Step "[$($Watcher.DisplayName)] '플레이' 클릭 ($($playBtn.CenterX), $($playBtn.CenterY)) [$($playBtn.Text)]"
            Invoke-BackgroundClick -ParentHwnd $StoveHwnd -ScreenX $playBtn.CenterX -ScreenY $playBtn.CenterY -ReinforceCef:$UseQuickFallback | Out-Null
            $Watcher.TriggeredAt = Get-Date
            Start-Sleep -Milliseconds 200
            Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef
            return
        }

        # 상세 화면 진입 후 라이브러리 화면 이탈 + 실제 열린 게임 검증 + 하단 액션 바(relY >= 0.88) 확인 후 클릭
        Write-Step "[$($Watcher.DisplayName)] 카드 클릭 ($($gameItem.CenterX), $($gameItem.CenterY)) [$($gameItem.Text)]"
        Invoke-BackgroundClick -ParentHwnd $StoveHwnd -ScreenX $gameItem.CenterX -ScreenY $gameItem.CenterY -ReinforceCef:$UseQuickFallback | Out-Null
        Start-Sleep -Milliseconds 240
        Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef

        $detailPlayBtn = $null
        $openedWatcher = $Watcher
        for ($attempt = 1; $attempt -le 12; $attempt++) {
            $ocr = Get-StoveOcr -StoveHwnd $StoveHwnd -UserAnchor $UserAnchorRef.Value -Region "RightPane"
            $stillLibrary = $ocr.Lines | Where-Object {
                $_.X -gt 300 -and $_.Y -lt 260 -and ($_.Text -replace '\s+', '') -match '설치됨|설치한|플레이가능|보유게임|전체게임'
            } | Select-Object -First 1
            $cand = if (-not $stillLibrary) { Find-PlayButton -Ocr $ocr } else { $null }
            if ($cand) {
                $relY = $cand.Y / [Math]::Max(1, $ocr.Height)
                if ($relY -ge 0.88 -or $attempt -ge 9) {
                    # 실제 열린 상세 페이지가 목표 게임인지 검증 (엉뚱한 게임 실행 방지)
                    $onTarget = $ocr.Lines | Where-Object { ($_.Text -replace '\s+', '') -match $Watcher.TitlePattern } | Select-Object -First 1
                    if ($onTarget) {
                        $detailPlayBtn = $cand
                        break
                    }
                    $otherMatch = $null
                    foreach ($ow in $AllWatchers) {
                        if ($ow.ProcessName -eq $Watcher.ProcessName) { continue }
                        $hit = $ocr.Lines | Where-Object { ($_.Text -replace '\s+', '') -match $ow.TitlePattern } | Select-Object -First 1
                        if ($hit) { $otherMatch = $ow; break }
                    }
                    if ($otherMatch) {
                        if (-not $otherMatch.TriggeredAt -and -not $otherMatch.Done) {
                            Write-Step "[$($Watcher.DisplayName)] 정렬 변경으로 [$($otherMatch.DisplayName)] 상세가 먼저 열림 -> 즉시 실행 후 이어갑니다."
                            $openedWatcher = $otherMatch
                            $detailPlayBtn = $cand
                            break
                        }
                        # 이미 실행된 다른 게임이면 라이브러리를 다시 열어 원래 게임을 클릭
                        break
                    }
                    # 제3의 게임(그랜드체이스/로스트아크 등)이 열린 경우만 차단하고, 로고 이미지만 있는 상세 화면(아쿠아리움 등)은 허용
                    $wrongGame = $ocr.Lines | Where-Object { ($_.Text -replace '\s+', '') -match '그랜드|GrandChase|로스트아크|LOSTARK|에픽세븐|로드나인|쿠킹온' } | Select-Object -First 1
                    if ($wrongGame) {
                        Write-Step "[$($Watcher.DisplayName)] 다른 게임 상세 화면($($wrongGame.Text)) 감지 -> 실행 중단 후 재탐색"
                        break
                    }
                    $detailPlayBtn = $cand
                    break
                }
            }
            if ($attempt -eq 2 -or $attempt -eq 5) {
                Invoke-BackgroundClick -ParentHwnd $StoveHwnd -ScreenX $gameItem.CenterX -ScreenY $gameItem.CenterY -ReinforceCef | Out-Null
            }
            Start-Sleep -Milliseconds 70
            Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef
        }

        if (-not $detailPlayBtn) {
            if (-not $UseQuickFallback) {
                Trigger-StoveLibraryGame -StoveHwnd $StoveHwnd -Watcher $Watcher -AllWatchers $AllWatchers -UserAnchorRef $UserAnchorRef -UseQuickFallback
                return
            }
            throw "[$($Watcher.DisplayName)] 상세 화면에서 '플레이' 버튼을 찾지 못했습니다."
        }

        Write-Step "[$($openedWatcher.DisplayName)] 상세 화면 '플레이' 클릭 ($($detailPlayBtn.CenterX), $($detailPlayBtn.CenterY)) [$($detailPlayBtn.Text)]"
        Invoke-BackgroundClick -ParentHwnd $StoveHwnd -ScreenX $detailPlayBtn.CenterX -ScreenY $detailPlayBtn.CenterY -ReinforceCef:$UseQuickFallback | Out-Null
        $openedWatcher.TriggeredAt = Get-Date
        Start-Sleep -Milliseconds 100
        Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef

        # 정렬 변경으로 다른 게임이 먼저 실행됐다면 원래 대상 게임을 바로 이어서 실행
        if ($openedWatcher.ProcessName -ne $Watcher.ProcessName -and -not $Watcher.TriggeredAt -and -not $Watcher.Done) {
            Trigger-StoveLibraryGame -StoveHwnd $StoveHwnd -Watcher $Watcher -AllWatchers $AllWatchers -UserAnchorRef $UserAnchorRef
        }
    }

    function Start-StoveGamesConcurrent {
        param([IntPtr]$StoveHwnd, [int]$RiichiHold, [int]$AquariumHold, [ref]$UserAnchorRef)

        Set-UnityTinyWindowPrefs

        $watchers = @(
            [PSCustomObject]@{
                DisplayName      = "마작일번가"
                TitlePattern     = '마작.*번가|마작일번|리치시티|Riichi'
                WordPattern      = '마작|리치|Riichi|City'
                ProcessName      = "Mahjong-JP"
                HoldSeconds      = $RiichiHold
                TriggeredAt      = $null
                Retried          = $false
                StartedAt        = $null
                WindowDetectedAt = $null
                CloseRequestedAt = $null
                ClosedAt         = $null
                Done             = $false
            },
            [PSCustomObject]@{
                DisplayName      = "언더 더 블루 호라이즌 아쿠아리움"
                TitlePattern     = '언더.*블루|블루.*호라이|아쿠아|Under.*Blue|Aquarium'
                WordPattern      = '언더|블루|호라이|아쿠아|Under|Blue|Horizon|Aquarium'
                ProcessName      = "underaquarium"
                HoldSeconds      = $AquariumHold
                TriggeredAt      = $null
                Retried          = $false
                StartedAt        = $null
                WindowDetectedAt = $null
                CloseRequestedAt = $null
                ClosedAt         = $null
                Done             = $false
            }
        )

        # 두 게임을 순차 대기 없이 연속으로 동시 실행 요청
        foreach ($w in $watchers) {
            if ($w.TriggeredAt -or $w.Done) { continue }
            Trigger-StoveLibraryGame -StoveHwnd $StoveHwnd -Watcher $w -AllWatchers $watchers -UserAnchorRef $UserAnchorRef
        }
        return ,$watchers
    }

    function Wait-StoveGamesFinished {
        param([IntPtr]$StoveHwnd, $Watchers, [int]$TimeoutSeconds, [ref]$UserAnchorRef)
        if (-not $Watchers -or $Watchers.Count -eq 0) { return }

        $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
        while ((Get-Date) -lt $deadline) {
            Step-GameWatchers -Watchers $Watchers -UserAnchorRef $UserAnchorRef
            if (@($Watchers | Where-Object { -not $_.Done }).Count -eq 0) {
                break
            }
            # 백그라운드 클릭 후 10초 동안 미실행된 게임은 1회 빠른 클릭 폴백 재시도
            foreach ($w in $Watchers) {
                if (-not $w.Done -and -not $w.StartedAt -and -not $w.Retried -and $w.TriggeredAt -and ((Get-Date) - $w.TriggeredAt).TotalSeconds -ge 10) {
                    $w.Retried = $true
                    Write-Step "[$($w.DisplayName)] 10초 내 미감지 -> 1회 빠른 클릭 폴백 재시도..."
                    Trigger-StoveLibraryGame -StoveHwnd $StoveHwnd -Watcher $w -AllWatchers $Watchers -UserAnchorRef $UserAnchorRef -UseQuickFallback
                }
            }
            Start-Sleep -Milliseconds 60
        }

        $unfinished = @($Watchers | Where-Object { -not $_.Done })
        if ($unfinished.Count -gt 0) {
            $names = ($unfinished | ForEach-Object { $_.DisplayName }) -join ", "
            throw "[$names] ${TimeoutSeconds}초 안에 실행/종료되지 않았습니다. STOVE 로그인 상태나 게임 업데이트를 확인하세요."
        }
    }

    # --- Main (Notice-First Parallel Pipeline) ---
    try { Set-Content -Path $script:LogPath -Value "" -Encoding UTF8 -ErrorAction SilentlyContinue } catch {}
    $userAnchor = Get-UserAnchorWindow
    Write-Step "STOVE 일일 백그라운드 자동화를 시작합니다. (관리자 권한: $(Test-IsAdmin), 동시 실행 / 유지: ${RiichiHoldSeconds}초/${AquariumHoldSeconds}초)"

    $stove = Get-StoveWindow
    if (-not $stove) {
        throw "STOVE 런처 창을 찾을 수 없습니다. STOVE 데스크톱 앱을 열고 로그인한 뒤 다시 실행하세요."
    }

    if (-not $DryRun) {
        Send-WindowToBackNoActivate $stove.MainWindowHandle
        Restore-UserFocus -AnchorHwnd $userAnchor
    }

    # 1) 로스트아크 공지사항 '전체보기'를 먼저 클릭해 Edge SSO 로딩을 백그라운드에서 선행 시작
    Write-Step "STOVE 런처에서 로스트아크 공지사항 '전체보기'를 먼저 찾아 백그라운드 실행합니다..."
    $noticeAllBtn = $null
    $ocr = Get-StoveOcr -StoveHwnd $stove.MainWindowHandle -UserAnchor $userAnchor -Region "Notice"
    $noticeAllBtn = Find-NoticeAllButton -Lines $ocr.Lines

    if (-not $noticeAllBtn) {
        $lostArkItem = $script:SidebarCache['LostArk']
        if (-not $lostArkItem) { $lostArkItem = Get-CachedPoint -Hwnd $stove.MainWindowHandle -Key 'LostArk' }
        if (-not $lostArkItem) {
            $ocr = Get-StoveOcr -StoveHwnd $stove.MainWindowHandle -UserAnchor $userAnchor -Region "Full"
            $noticeAllBtn = Find-NoticeAllButton -Lines $ocr.Lines
            if (-not $noticeAllBtn) {
                $lostArkItem = $ocr.Lines | Where-Object {
                    $_.X -lt 320 -and $_.Text -match 'LOST\s*ARK|로스트아크'
                } | Select-Object -First 1
                if (-not $lostArkItem) {
                    $stoveGamesToggle = $ocr.Lines | Where-Object {
                        $_.X -lt 320 -and ($_.Text -replace '\s+', '') -match '스토브게임'
                    } | Select-Object -First 1
                    if ($stoveGamesToggle -and -not $DryRun) {
                        Invoke-BackgroundClick -ParentHwnd $stove.MainWindowHandle -ScreenX $stoveGamesToggle.CenterX -ScreenY $stoveGamesToggle.CenterY | Out-Null
                        Start-Sleep -Milliseconds 250
                        $ocr = Get-StoveOcr -StoveHwnd $stove.MainWindowHandle -UserAnchor $userAnchor -Region "Full"
                        $lostArkItem = $ocr.Lines | Where-Object {
                            $_.X -lt 320 -and $_.Text -match 'LOST\s*ARK|로스트아크'
                        } | Select-Object -First 1
                    }
                }
            }
        }

        if (-not $noticeAllBtn) {
            if (-not $lostArkItem) {
                throw "STOVE 런처 좌측 메뉴에서 'LOST ARK' 항목을 찾지 못했습니다."
            }
            Write-Step "백그라운드에서 좌측 'LOST ARK' 클릭 ($($lostArkItem.CenterX), $($lostArkItem.CenterY))"
            if (-not $DryRun) {
                Invoke-BackgroundClick -ParentHwnd $stove.MainWindowHandle -ScreenX $lostArkItem.CenterX -ScreenY $lostArkItem.CenterY | Out-Null
                Start-Sleep -Milliseconds 150
            }
            for ($attempt = 1; $attempt -le 12; $attempt++) {
                $ocr = Get-StoveOcr -StoveHwnd $stove.MainWindowHandle -UserAnchor $userAnchor -Region "Notice"
                $noticeAllBtn = Find-NoticeAllButton -Lines $ocr.Lines
                if ($noticeAllBtn) { break }
                if ($attempt -eq 5 -and -not $DryRun) {
                    Invoke-BackgroundClick -ParentHwnd $stove.MainWindowHandle -ScreenX $lostArkItem.CenterX -ScreenY $lostArkItem.CenterY -ReinforceCef | Out-Null
                }
                Start-Sleep -Milliseconds 70
            }
        }
    }

    if (-not $noticeAllBtn) {
        throw "로스트아크 화면에서 공지사항 '전체보기' 버튼을 찾지 못했습니다."
    }

    Save-LayoutCache
    Write-Step "공지사항 '전체보기' 감지: ($($noticeAllBtn.CenterX), $($noticeAllBtn.CenterY)) [$($noticeAllBtn.Text)]"
    if ($DryRun) {
        Write-Step "[DryRun] 클릭 및 브라우저 자동 실행을 생략하고 종료합니다."
        exit 0
    }

    $edgeBefore = Get-EdgeWindow
    $tabCountBefore = if ($edgeBefore) { Get-BrowserTabCount $edgeBefore.Hwnd } else { 0 }
    $browserPidsBefore = @(Get-Process -Name msedge,chrome -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)

    # 사용자가 현재 Edge를 직접 보고 있는지, 다른 앱(메이플/크롬 등)을 보고 있는지 판별
    $fgBeforeOpen = [StoveAutoWin32]::GetForegroundWindow()
    $fgBeforeName = Get-HwndProcessName $fgBeforeOpen
    $restoreOtherApp = if ($fgBeforeOpen -ne [IntPtr]::Zero -and $fgBeforeOpen -ne $script:ConsoleHwnd -and $fgBeforeName -notin @("msedge", "STOVE", "Mahjong-JP", "underaquarium")) {
        $fgBeforeOpen
    } else {
        [IntPtr]::Zero
    }

    Write-Step "백그라운드에서 공지사항 '전체보기' 선행 클릭 (마우스/포커스 개입 없이 실행)..."
    Invoke-BackgroundClick -ParentHwnd $stove.MainWindowHandle -ScreenX ($noticeAllBtn.CenterX - 6) -ScreenY $noticeAllBtn.CenterY | Out-Null

    # 로스트아크 페이지를 떠나기 전에 브라우저(Edge/Chrome)로 SSO 핸드오프가 시작되었는지 확인
    $newTabOpened = $false
    $restoredAfterNotice = $false
    $edge = $null
    for ($phase = 1; $phase -le 2; $phase++) {
        $waitMs = if ($phase -eq 1) { 3500 } else { 5500 }
        $handoffDeadline = (Get-Date).AddMilliseconds($waitMs)
        while ((Get-Date) -lt $handoffDeadline) {
            if (-not $restoredAfterNotice -and $restoreOtherApp -ne [IntPtr]::Zero) {
                $curFg = [StoveAutoWin32]::GetForegroundWindow()
                if ((Get-HwndProcessName $curFg) -in @("msedge", "chrome")) {
                    Restore-UserFocus -AnchorHwnd $restoreOtherApp
                    $restoredAfterNotice = $true
                }
            }
            $edge = Get-EdgeWindow
            if ($edge) {
                $curTabs = Get-BrowserTabCount $edge.Hwnd
                $titleSwitchedToNotice = ($edgeBefore -and $edgeBefore.Title -notmatch '로스트아크.*(공지사항|점검)' -and $edge.Title -match '로스트아크.*(공지사항|점검)')
                if (($tabCountBefore -eq 0) -or ($curTabs -gt $tabCountBefore) -or $titleSwitchedToNotice) {
                    $newTabOpened = $true
                    break
                }
            } elseif ($tabCountBefore -eq 0) {
                $newBrowserProc = Get-Process -Name msedge,chrome -ErrorAction SilentlyContinue | Where-Object { $_.Id -notin $browserPidsBefore } | Select-Object -First 1
                if ($newBrowserProc) {
                    $newTabOpened = $true
                    break
                }
            }
            Start-Sleep -Milliseconds 60
        }
        if ($newTabOpened) { break }
        if ($phase -eq 1) {
            Write-Step "브라우저 미감지 -> 백그라운드에서 '전체보기' 보강 재클릭..."
            Invoke-BackgroundClick -ParentHwnd $stove.MainWindowHandle -ScreenX $noticeAllBtn.CenterX -ScreenY $noticeAllBtn.CenterY -ReinforceCef | Out-Null
        }
    }

    if (-not $newTabOpened) {
        throw "공지사항이 열린 브라우저(Edge/Chrome) 창을 찾지 못했습니다. STOVE 로그인 상태를 확인하세요."
    }

    # 2) 브라우저가 공지사항/SSO 웹페이지를 로딩하는 동안 두 게임을 동시에 실행 요청
    $gameWatchers = @()
    if (-not $SkipGames) {
        $gameWatchers = Start-StoveGamesConcurrent `
            -StoveHwnd $stove.MainWindowHandle `
            -RiichiHold $RiichiHoldSeconds `
            -AquariumHold $AquariumHoldSeconds `
            -UserAnchorRef ([ref]$userAnchor)
    } else {
        Write-Step "게임 실행 단계(-SkipGames)를 건너뜁니다."
    }

    # 3) 브라우저 창 생성 및 SSO 로딩 완료 확인 (게임 실행 중 이미 끝났으면 즉시 통과)
    $edgeWaitDeadline = (Get-Date).AddSeconds(10)
    while (-not ($edge = Get-EdgeWindow) -and (Get-Date) -lt $edgeWaitDeadline) {
        Step-GameWatchers -Watchers $gameWatchers -UserAnchorRef ([ref]$userAnchor)
        Start-Sleep -Milliseconds 60
    }
    if (-not $edge) {
        throw "공지사항이 열린 Edge 브라우저 창을 찾지 못했습니다."
    }

    $curTitle = [StoveAutoWin32]::ReadWindowTitle($edge.Hwnd)
    if ($curTitle -notmatch '로스트아크.*(공지사항|점검)') {
        Write-Step "SSO 로그인 반영 및 공지사항 로딩 대기..."
        $noticeReadyDeadline = (Get-Date).AddSeconds(20)
        while ((Get-Date) -lt $noticeReadyDeadline) {
            Step-GameWatchers -Watchers $gameWatchers -UserAnchorRef ([ref]$userAnchor)
            $curTitle = [StoveAutoWin32]::ReadWindowTitle($edge.Hwnd)
            if ($curTitle -match '로스트아크.*(공지사항|점검)') {
                break
            }
            Start-Sleep -Milliseconds 60
        }
        $ssoSettleEnd = (Get-Date).AddMilliseconds(500)
        while ((Get-Date) -lt $ssoSettleEnd) {
            Step-GameWatchers -Watchers $gameWatchers -UserAnchorRef ([ref]$userAnchor)
            Start-Sleep -Milliseconds 60
        }
    } else {
        Write-Step "공지사항/SSO 로딩이 이미 백그라운드에서 완료되었습니다."
    }

    # 4) 뽑기/출석 API 실행 직전, 두 게임이 모두 종료되었는지 최종 보장
    Wait-StoveGamesFinished `
        -StoveHwnd $stove.MainWindowHandle `
        -Watchers $gameWatchers `
        -TimeoutSeconds $LaunchTimeoutSeconds `
        -UserAnchorRef ([ref]$userAnchor)

    # 뽑기 탭 실행 직전 다시 한 번 확인: 사용자가 지금 Edge를 보고 있으면 포커스 그대로 유지!
    $fgBeforeAuto = [StoveAutoWin32]::GetForegroundWindow()
    $fgBeforeAutoName = Get-HwndProcessName $fgBeforeAuto
    $restoreAfterAuto = if ($fgBeforeAuto -ne [IntPtr]::Zero -and $fgBeforeAuto -ne $script:ConsoleHwnd -and $fgBeforeAutoName -notin @("msedge", "STOVE", "Mahjong-JP", "underaquarium")) {
        $fgBeforeAuto
    } else {
        [IntPtr]::Zero
    }

    $browserExe = if ($edge.ProcessName -eq "chrome") { "chrome.exe" } else { "msedge.exe" }
    $tabsBeforeAuto = Get-BrowserTabCount $edge.Hwnd
    $started = $false
    $restoredOnce = $false
    for ($try = 1; $try -le 2; $try++) {
        $tsMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $autoUrl = "https://reward.onstove.com/ko/event#stoveAutoRun=$tsMs"
        Write-Step "SSO 세션 반영 완료 -> 뽑기 탭 자동 실행 요청 ($browserExe, #stoveAutoRun=$tsMs)..."
        Start-Process -FilePath $browserExe -ArgumentList $autoUrl

        $verifyDeadline = (Get-Date).AddMilliseconds(5000)
        while ((Get-Date) -lt $verifyDeadline) {
            if (-not $restoredOnce -and $restoreAfterAuto -ne [IntPtr]::Zero) {
                $curFg = [StoveAutoWin32]::GetForegroundWindow()
                if ((Get-HwndProcessName $curFg) -eq "msedge") {
                    Restore-UserFocus -AnchorHwnd $restoreAfterAuto
                    $restoredOnce = $true
                }
            }
            $curEdge = Get-EdgeWindow
            if ($curEdge) {
                $edge = $curEdge
                $title = [StoveAutoWin32]::ReadWindowTitle($edge.Hwnd)
                $curTabs = Get-BrowserTabCount $edge.Hwnd
                if (($curTabs -gt $tabsBeforeAuto) -or ($title -match '스토브 플레이크 샵|플레이크|reward\.onstove\.com')) {
                    $started = $true
                    break
                }
            }
            Start-Sleep -Milliseconds 60
        }
        if ($started) { break }
        Write-Step "뽑기 탭 열림 미확인 -> 1회 재요청 (${try}/2)..."
    }

    if (-not $started) {
        throw "뽑기 탭 자동 실행을 확인하지 못했습니다. Edge 창 상태를 확인하세요."
    }

    Write-Step "모든 자동화가 정상 시작되었습니다."
    exit 0
} catch {
    if ($script:ConsoleHwnd -ne [IntPtr]::Zero) {
        [StoveAutoWin32]::ShowWindow($script:ConsoleHwnd, [StoveAutoWin32]::SW_RESTORE) | Out-Null
    }
    $errLine = "[$(Get-Date -Format 'HH:mm:ss.fff')] [오류] $($_.Exception.Message)"
    try { Add-Content -Path $script:LogPath -Value $errLine -Encoding UTF8 -ErrorAction SilentlyContinue } catch {}
    Write-Host ""
    Write-Host "[오류] $($_.Exception.Message)" -ForegroundColor Red
    if ($PauseOnExit) {
        Write-Host ""
        Read-Host "계속하려면 Enter 키를 누르세요"
    }
    exit 1
}
