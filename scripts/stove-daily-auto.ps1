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

function Write-Step {
    param([string]$Message)
    $ts = Get-Date -Format "HH:mm:ss"
    Write-Host "[$ts] $Message"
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
        $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $($stoveProc.Id)" -ErrorAction Stop
        return [string]::IsNullOrEmpty($cim.CommandLine)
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
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes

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
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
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
    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint WM_MOUSEMOVE = 0x0200;
    public const uint WM_LBUTTONDOWN = 0x0201;
    public const uint WM_LBUTTONUP = 0x0202;
    public const uint WM_MOUSEWHEEL = 0x020A;
    public const int MK_LBUTTON = 0x0001;
}
"@
    for ($compileTry = 1; $compileTry -le 2; $compileTry++) {
        try {
            Add-Type -TypeDefinition $win32Code -ErrorAction Stop
            break
        } catch {
            if ($compileTry -eq 2) { throw }
            Start-Sleep -Milliseconds 500
        }
    }

    [StoveAutoWin32]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null

    [void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
    [void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
    [void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    [void][Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

    $script:AsTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and
        $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]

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
        param([IntPtr]$ParentHwnd, [int]$ScreenX, [int]$ScreenY)
        $target = [StoveAutoWin32]::FindChildAtScreenPoint($ParentHwnd, $ScreenX, $ScreenY)
        $pt = New-Object StoveAutoWin32+POINT
        $pt.X = $ScreenX
        $pt.Y = $ScreenY
        [StoveAutoWin32]::ScreenToClient($target, [ref]$pt) | Out-Null
        $lParam = [IntPtr]((([int]$pt.Y -band 0xFFFF) -shl 16) -bor ([int]$pt.X -band 0xFFFF))

        [StoveAutoWin32]::PostMessage($target, [StoveAutoWin32]::WM_MOUSEMOVE, [IntPtr]::Zero, $lParam) | Out-Null
        Start-Sleep -Milliseconds 40
        [StoveAutoWin32]::PostMessage($target, [StoveAutoWin32]::WM_LBUTTONDOWN, [IntPtr]([StoveAutoWin32]::MK_LBUTTON), $lParam) | Out-Null
        Start-Sleep -Milliseconds 50
        [StoveAutoWin32]::PostMessage($target, [StoveAutoWin32]::WM_LBUTTONUP, [IntPtr]::Zero, $lParam) | Out-Null
        return $target
    }

    function Invoke-BackgroundScroll {
        param([IntPtr]$ParentHwnd, [int]$ScreenX, [int]$ScreenY, [int]$Delta = -360)
        $target = [StoveAutoWin32]::FindChildAtScreenPoint($ParentHwnd, $ScreenX, $ScreenY)
        $wParam = [IntPtr](([int]$Delta -band 0xFFFF) -shl 16)
        $lParam = [IntPtr]((([int]$ScreenY -band 0xFFFF) -shl 16) -bor ([int]$ScreenX -band 0xFFFF))
        [StoveAutoWin32]::PostMessage($target, [StoveAutoWin32]::WM_MOUSEWHEEL, $wParam, $lParam) | Out-Null
    }

    function Invoke-QuickForegroundClickAndRestore {
        param([IntPtr]$WindowHwnd, [int]$ScreenX, [int]$ScreenY, [IntPtr]$UserAnchor)
        $savedCursor = New-Object StoveAutoWin32+POINT
        [StoveAutoWin32]::GetCursorPos([ref]$savedCursor) | Out-Null
        try {
            Focus-Window $WindowHwnd | Out-Null
            Start-Sleep -Milliseconds 100
            [StoveAutoWin32]::SetCursorPos($ScreenX, $ScreenY) | Out-Null
            Start-Sleep -Milliseconds 35
            [StoveAutoWin32]::mouse_event([StoveAutoWin32]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 35
            [StoveAutoWin32]::mouse_event([StoveAutoWin32]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 70
        } finally {
            [StoveAutoWin32]::SetCursorPos($savedCursor.X, $savedCursor.Y) | Out-Null
            Restore-UserFocus -AnchorHwnd $UserAnchor -PushBackHwnd $WindowHwnd
        }
    }

    function Get-StoveWindow {
        return Get-Process -Name STOVE -ErrorAction SilentlyContinue |
            Where-Object { $_.MainWindowHandle -ne 0 } |
            Select-Object -First 1
    }

    function Get-WindowOcrLines {
        param([IntPtr]$Hwnd, [switch]$AllowScreenFallback)

        if ([StoveAutoWin32]::IsIconic($Hwnd)) {
            [StoveAutoWin32]::ShowWindow($Hwnd, [StoveAutoWin32]::SW_SHOWNOACTIVATE) | Out-Null
            Send-WindowToBackNoActivate $Hwnd
            Start-Sleep -Milliseconds 300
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

        $tmp = Join-Path $env:TEMP ("stove_ocr_" + [Guid]::NewGuid().ToString("N") + ".png")
        $bmp = New-Object System.Drawing.Bitmap($w, $h)
        $usedBackground = $false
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
            $bmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)
        } finally {
            $bmp.Dispose()
        }

        $stream = $null
        try {
            $file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($tmp)) ([Windows.Storage.StorageFile])
            $stream = Await-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
            $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
            $sbmp = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
            $ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new("ko"))
            if (-not $ocr) {
                $ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
            }
            $res = Await-WinRt ($ocr.RecognizeAsync($sbmp)) ([Windows.Media.Ocr.OcrResult])
            $items = @()
            foreach ($line in @($res.Lines)) {
                $words = @($line.Words)
                if ($words.Count -eq 0) { continue }
                $minX = ($words | ForEach-Object { $_.BoundingRect.X } | Measure-Object -Minimum).Minimum
                $minY = ($words | ForEach-Object { $_.BoundingRect.Y } | Measure-Object -Minimum).Minimum
                $maxX = ($words | ForEach-Object { $_.BoundingRect.X + $_.BoundingRect.Width } | Measure-Object -Maximum).Maximum
                $maxY = ($words | ForEach-Object { $_.BoundingRect.Y + $_.BoundingRect.Height } | Measure-Object -Maximum).Maximum
                $items += [PSCustomObject]@{
                    Text    = $line.Text
                    X       = [int]$minX
                    Y       = [int]$minY
                    Width   = [int]($maxX - $minX)
                    Height  = [int]($maxY - $minY)
                    CenterX = [int]($rect.Left + ($minX + $maxX) / 2)
                    CenterY = [int]($rect.Top + ($minY + $maxY) / 2)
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
            if ($stream) { $stream.Dispose() }
            Remove-Item -Path $tmp -Force -ErrorAction SilentlyContinue
        }
    }

    function Get-StoveOcr {
        param([IntPtr]$StoveHwnd, [IntPtr]$UserAnchor)
        $ocr = Get-WindowOcrLines -Hwnd $StoveHwnd
        if (-not $ocr.BackgroundCaptured -or $ocr.Lines.Count -eq 0) {
            Write-Step "백그라운드 캡처 실패 -> 짧은 전면 캡처 후 즉시 포커스를 복구합니다..."
            Focus-Window $StoveHwnd | Out-Null
            Start-Sleep -Milliseconds 200
            $ocr = Get-WindowOcrLines -Hwnd $StoveHwnd -AllowScreenFallback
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
        param([IntPtr]$StoveHwnd, [IntPtr]$UserAnchor)
        $ocr = Get-StoveOcr -StoveHwnd $StoveHwnd -UserAnchor $UserAnchor
        $libMenu = $ocr.Lines | Where-Object {
            $_.X -lt 320 -and ($_.Text -replace '\s+', '') -match '라이브러리|라이브러'
        } | Select-Object -First 1
        if (-not $libMenu) {
            throw "STOVE 좌측 메뉴에서 '라이브러리'를 찾지 못했습니다."
        }
        Invoke-BackgroundClick -ParentHwnd $StoveHwnd -ScreenX $libMenu.CenterX -ScreenY $libMenu.CenterY | Out-Null
        Start-Sleep -Milliseconds 850
        return Get-StoveOcr -StoveHwnd $StoveHwnd -UserAnchor $UserAnchor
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
        try {
            $root = [System.Windows.Automation.AutomationElement]::FromHandle($Hwnd)
            $cond = New-Object System.Windows.Automation.PropertyCondition(
                [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
                [System.Windows.Automation.ControlType]::TabItem
            )
            $tabs = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
            return $tabs.Count
        } catch {
            return 0
        }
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

    function Close-GameProcessFast {
        param([string]$DisplayName, [string]$ProcessName)
        $procs = @(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue)
        foreach ($proc in $procs) {
            try { $proc.CloseMainWindow() | Out-Null } catch {}
        }
        $closeDeadline = (Get-Date).AddSeconds(2)
        while ((Get-Date) -lt $closeDeadline) {
            if (@(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue).Count -eq 0) { break }
            Start-Sleep -Milliseconds 150
        }
        $still = @(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue)
        if ($still.Count -gt 0) {
            $still | Stop-Process -Force -ErrorAction SilentlyContinue
        }
        Write-Step "[$DisplayName] 종료 완료"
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
                    Close-GameProcessFast -DisplayName $w.DisplayName -ProcessName $w.ProcessName
                    $w.Done = $true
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
        $ocr = Open-StoveLibraryBackground -StoveHwnd $StoveHwnd -UserAnchor $UserAnchorRef.Value
        Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef

        $gameItem = $null
        $triedInstalled = $false
        for ($scan = 1; $scan -le 5; $scan++) {
            $gameItem = $ocr.Lines | Where-Object {
                $_.X -gt 300 -and ($_.Text -replace '\s+', '') -match $Watcher.TitlePattern
            } | Select-Object -First 1
            if ($gameItem) { break }

            if (-not $triedInstalled) {
                $inst = $ocr.Lines | Where-Object {
                    $_.X -gt 300 -and $_.Y -lt 260 -and ($_.Text -replace '\s+', '') -match '설치됨|설치한|플레이가능'
                } | Select-Object -First 1
                if ($inst) {
                    $triedInstalled = $true
                    Invoke-BackgroundClick -ParentHwnd $StoveHwnd -ScreenX $inst.CenterX -ScreenY $inst.CenterY | Out-Null
                    Start-Sleep -Milliseconds 700
                    Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef
                    $ocr = Get-StoveOcr -StoveHwnd $StoveHwnd -UserAnchor $UserAnchorRef.Value
                    continue
                }
            }

            if ($scan -le 3) {
                $scrollX = [int]($ocr.Rect.Left + $ocr.Width * 0.6)
                $scrollY = [int]($ocr.Rect.Top + $ocr.Height * 0.5)
                Invoke-BackgroundScroll -ParentHwnd $StoveHwnd -ScreenX $scrollX -ScreenY $scrollY -Delta -360
                Start-Sleep -Milliseconds 600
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
            if ($UseQuickFallback) {
                Invoke-QuickForegroundClickAndRestore -WindowHwnd $StoveHwnd -ScreenX $playBtn.CenterX -ScreenY $playBtn.CenterY -UserAnchor $UserAnchorRef.Value
            } else {
                Invoke-BackgroundClick -ParentHwnd $StoveHwnd -ScreenX $playBtn.CenterX -ScreenY $playBtn.CenterY | Out-Null
            }
            $Watcher.TriggeredAt = Get-Date
            Start-Sleep -Milliseconds 500
            Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef
            return
        }

        # 상세 화면 진입 후 하단 '플레이' 버튼 클릭
        if ($UseQuickFallback) {
            Invoke-QuickForegroundClickAndRestore -WindowHwnd $StoveHwnd -ScreenX $gameItem.CenterX -ScreenY $gameItem.CenterY -UserAnchor $UserAnchorRef.Value
        } else {
            Invoke-BackgroundClick -ParentHwnd $StoveHwnd -ScreenX $gameItem.CenterX -ScreenY $gameItem.CenterY | Out-Null
        }
        Start-Sleep -Milliseconds 950
        Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef

        $detailPlayBtn = $null
        for ($attempt = 1; $attempt -le 4; $attempt++) {
            $ocr = Get-StoveOcr -StoveHwnd $StoveHwnd -UserAnchor $UserAnchorRef.Value
            $detailPlayBtn = Find-PlayButton -Ocr $ocr
            if ($detailPlayBtn) { break }
            if ($attempt -eq 2) {
                Invoke-QuickForegroundClickAndRestore -WindowHwnd $StoveHwnd -ScreenX $gameItem.CenterX -ScreenY $gameItem.CenterY -UserAnchor $UserAnchorRef.Value
            }
            Start-Sleep -Milliseconds 700
            Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef
        }

        if (-not $detailPlayBtn) {
            throw "[$($Watcher.DisplayName)] 상세 화면에서 '플레이' 버튼을 찾지 못했습니다."
        }

        Write-Step "[$($Watcher.DisplayName)] 상세 화면 '플레이' 클릭 ($($detailPlayBtn.CenterX), $($detailPlayBtn.CenterY)) [$($detailPlayBtn.Text)]"
        if ($UseQuickFallback) {
            Invoke-QuickForegroundClickAndRestore -WindowHwnd $StoveHwnd -ScreenX $detailPlayBtn.CenterX -ScreenY $detailPlayBtn.CenterY -UserAnchor $UserAnchorRef.Value
        } else {
            Invoke-BackgroundClick -ParentHwnd $StoveHwnd -ScreenX $detailPlayBtn.CenterX -ScreenY $detailPlayBtn.CenterY | Out-Null
        }
        $Watcher.TriggeredAt = Get-Date
        Start-Sleep -Milliseconds 500
        Step-GameWatchers -Watchers $AllWatchers -UserAnchorRef $UserAnchorRef
    }

    function Invoke-StoveGamesConcurrent {
        param([IntPtr]$StoveHwnd, [int]$RiichiHold, [int]$AquariumHold, [int]$TimeoutSeconds, [ref]$UserAnchorRef)

        Set-UnityTinyWindowPrefs

        $watchers = @(
            [PSCustomObject]@{
                DisplayName      = "마작일번가"
                TitlePattern     = '마작.*번가|마작일번|리치시티|Riichi'
                ProcessName      = "Mahjong-JP"
                HoldSeconds      = $RiichiHold
                TriggeredAt      = $null
                Retried          = $false
                StartedAt        = $null
                WindowDetectedAt = $null
                Done             = $false
            },
            [PSCustomObject]@{
                DisplayName      = "언더 더 블루 호라이즌 아쿠아리움"
                TitlePattern     = '언더.*블루|블루.*호라이|아쿠아|Under.*Blue|Aquarium'
                ProcessName      = "underaquarium"
                HoldSeconds      = $AquariumHold
                TriggeredAt      = $null
                Retried          = $false
                StartedAt        = $null
                WindowDetectedAt = $null
                Done             = $false
            }
        )

        # 두 게임을 순차 대기 없이 연속으로 동시 실행 요청
        foreach ($w in $watchers) {
            Trigger-StoveLibraryGame -StoveHwnd $StoveHwnd -Watcher $w -AllWatchers $watchers -UserAnchorRef $UserAnchorRef
        }

        $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
        while ((Get-Date) -lt $deadline) {
            Step-GameWatchers -Watchers $watchers -UserAnchorRef $UserAnchorRef
            if (@($watchers | Where-Object { -not $_.Done }).Count -eq 0) {
                break
            }
            # 백그라운드 클릭 후 10초 동안 미실행된 게임은 1회 빠른 클릭 폴백 재시도
            foreach ($w in $watchers) {
                if (-not $w.Done -and -not $w.StartedAt -and -not $w.Retried -and $w.TriggeredAt -and ((Get-Date) - $w.TriggeredAt).TotalSeconds -ge 10) {
                    $w.Retried = $true
                    Write-Step "[$($w.DisplayName)] 10초 내 미감지 -> 1회 빠른 클릭 폴백 재시도..."
                    Trigger-StoveLibraryGame -StoveHwnd $StoveHwnd -Watcher $w -AllWatchers $watchers -UserAnchorRef $UserAnchorRef -UseQuickFallback
                }
            }
            Start-Sleep -Milliseconds 100
        }

        $unfinished = @($watchers | Where-Object { -not $_.Done })
        if ($unfinished.Count -gt 0) {
            $names = ($unfinished | ForEach-Object { $_.DisplayName }) -join ", "
            throw "[$names] ${TimeoutSeconds}초 안에 실행/종료되지 않았습니다. STOVE 로그인 상태나 게임 업데이트를 확인하세요."
        }
        Start-Sleep -Milliseconds 600
    }

    # --- Main ---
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

    if (-not $SkipGames) {
        if ($DryRun) {
            Write-Step "[DryRun] 마작일번가 및 아쿠아리움 동시 실행을 건너뜁니다."
        } else {
            Invoke-StoveGamesConcurrent `
                -StoveHwnd $stove.MainWindowHandle `
                -RiichiHold $RiichiHoldSeconds `
                -AquariumHold $AquariumHoldSeconds `
                -TimeoutSeconds $LaunchTimeoutSeconds `
                -UserAnchorRef ([ref]$userAnchor)
        }
    } else {
        Write-Step "게임 실행 단계(-SkipGames)를 건너뜁니다."
    }

    $stove = Get-StoveWindow
    if (-not $stove) {
        throw "STOVE 런처 창을 찾을 수 없습니다."
    }

    $userAnchor = Get-UserAnchorWindow $userAnchor
    Write-Step "STOVE 런처에서 로스트아크 공지사항 '전체보기'를 백그라운드로 찾습니다..."
    $ocr = Get-StoveOcr -StoveHwnd $stove.MainWindowHandle -UserAnchor $userAnchor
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
                Start-Sleep -Milliseconds 600
                $ocr = Get-StoveOcr -StoveHwnd $stove.MainWindowHandle -UserAnchor $userAnchor
                $lostArkItem = $ocr.Lines | Where-Object {
                    $_.X -lt 320 -and $_.Text -match 'LOST\s*ARK|로스트아크'
                } | Select-Object -First 1
            }
        }

        if (-not $lostArkItem) {
            throw "STOVE 런처 좌측 메뉴에서 'LOST ARK' 항목을 찾지 못했습니다."
        }

        Write-Step "백그라운드에서 좌측 'LOST ARK' 클릭 ($($lostArkItem.CenterX), $($lostArkItem.CenterY))"
        if (-not $DryRun) {
            Invoke-BackgroundClick -ParentHwnd $stove.MainWindowHandle -ScreenX $lostArkItem.CenterX -ScreenY $lostArkItem.CenterY | Out-Null
            Start-Sleep -Milliseconds 1200
        }

        for ($attempt = 1; $attempt -le 4; $attempt++) {
            $ocr = Get-StoveOcr -StoveHwnd $stove.MainWindowHandle -UserAnchor $userAnchor
            $noticeAllBtn = Find-NoticeAllButton -Lines $ocr.Lines
            if ($noticeAllBtn) { break }
            if ($attempt -eq 2 -and -not $DryRun) {
                Invoke-QuickForegroundClickAndRestore -WindowHwnd $stove.MainWindowHandle -ScreenX $lostArkItem.CenterX -ScreenY $lostArkItem.CenterY -UserAnchor $userAnchor
                Start-Sleep -Milliseconds 1000
            } else {
                Start-Sleep -Milliseconds 700
            }
        }
    }

    if (-not $noticeAllBtn) {
        throw "로스트아크 화면에서 공지사항 '전체보기' 버튼을 찾지 못했습니다."
    }

    Write-Step "공지사항 '전체보기' 감지: ($($noticeAllBtn.CenterX), $($noticeAllBtn.CenterY)) [$($noticeAllBtn.Text)]"
    if ($DryRun) {
        Write-Step "[DryRun] 클릭 및 브라우저 자동 실행을 생략하고 종료합니다."
        exit 0
    }

    $edgeBefore = Get-EdgeWindow
    $tabCountBefore = if ($edgeBefore) { Get-BrowserTabCount $edgeBefore.Hwnd } else { 0 }

    # 사용자가 현재 Edge를 직접 보고 있는지, 다른 앱(메이플/크롬 등)을 보고 있는지 판별
    $fgBeforeOpen = [StoveAutoWin32]::GetForegroundWindow()
    $fgBeforeName = Get-HwndProcessName $fgBeforeOpen
    $restoreOtherApp = if ($fgBeforeOpen -ne [IntPtr]::Zero -and $fgBeforeOpen -ne $script:ConsoleHwnd -and $fgBeforeName -notin @("msedge", "STOVE", "Mahjong-JP", "underaquarium")) {
        $fgBeforeOpen
    } else {
        [IntPtr]::Zero
    }

    Write-Step "백그라운드에서 공지사항 '전체보기' 클릭..."
    Invoke-BackgroundClick -ParentHwnd $stove.MainWindowHandle -ScreenX $noticeAllBtn.CenterX -ScreenY $noticeAllBtn.CenterY | Out-Null

    $newTabOpened = $false
    $restoredAfterNotice = $false
    $edge = $null

    for ($phase = 1; $phase -le 2; $phase++) {
        $waitSec = if ($phase -eq 1) { 6 } else { 18 }
        $deadline = (Get-Date).AddSeconds($waitSec)

        while ((Get-Date) -lt $deadline) {
            # 다른 앱을 보고 있던 경우에만 Edge가 튀어나온 첫 순간 1회 복구 (Edge를 보고 있었으면 절대 건드리지 않음)
            if (-not $restoredAfterNotice -and $restoreOtherApp -ne [IntPtr]::Zero) {
                $curFg = [StoveAutoWin32]::GetForegroundWindow()
                if ((Get-HwndProcessName $curFg) -eq "msedge") {
                    Restore-UserFocus -AnchorHwnd $restoreOtherApp
                    $restoredAfterNotice = $true
                }
            }

            $edge = Get-EdgeWindow
            if ($edge) {
                $curTabs = Get-BrowserTabCount $edge.Hwnd
                if (($curTabs -gt $tabCountBefore) -or ($tabCountBefore -eq 0 -and $edge.Title -match '로스트아크.*(공지사항|점검)')) {
                    $newTabOpened = $true
                    break
                }
            }
            Start-Sleep -Milliseconds 250
        }

        if ($newTabOpened) { break }

        if ($phase -eq 1) {
            Write-Step "CEF 백그라운드 클릭이 열리지 않아 빠른 클릭 후 즉시 포커스를 복구합니다..."
            Invoke-QuickForegroundClickAndRestore -WindowHwnd $stove.MainWindowHandle -ScreenX $noticeAllBtn.CenterX -ScreenY $noticeAllBtn.CenterY -UserAnchor $userAnchor
        }
    }

    if (-not $edge) {
        throw "공지사항이 열린 Edge 브라우저 창을 찾지 못했습니다."
    }

    Write-Step "SSO 로그인 반영 및 공지사항 로딩 대기..."
    $noticeReadyDeadline = (Get-Date).AddSeconds(20)
    while ((Get-Date) -lt $noticeReadyDeadline) {
        $curTitle = [StoveAutoWin32]::ReadWindowTitle($edge.Hwnd)
        if ($curTitle -match '로스트아크.*(공지사항|점검)') {
            break
        }
        Start-Sleep -Milliseconds 250
    }

    Start-Sleep -Milliseconds 2200

    # 뽑기 탭 실행 직전 다시 한 번 확인: 사용자가 지금 Edge를 보고 있으면 포커스 그대로 유지!
    $fgBeforeAuto = [StoveAutoWin32]::GetForegroundWindow()
    $fgBeforeAutoName = Get-HwndProcessName $fgBeforeAuto
    $restoreAfterAuto = if ($fgBeforeAuto -ne [IntPtr]::Zero -and $fgBeforeAuto -ne $script:ConsoleHwnd -and $fgBeforeAutoName -notin @("msedge", "STOVE", "Mahjong-JP", "underaquarium")) {
        $fgBeforeAuto
    } else {
        [IntPtr]::Zero
    }

    $started = $false
    $browserExe = if ($edge.ProcessName -eq "chrome") { "chrome.exe" } else { "msedge.exe" }
    for ($try = 1; $try -le 2; $try++) {
        $tsMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $autoUrl = "https://reward.onstove.com/ko/event#stoveAutoRun=$tsMs"
        Write-Step "SSO 세션 반영 완료 -> 뽑기 탭 자동 실행 요청 ($browserExe, #stoveAutoRun=$tsMs)..."
        Start-Process -FilePath $browserExe -ArgumentList $autoUrl

        $restoredOnce = $false
        $verifyDeadline = (Get-Date).AddSeconds(12)
        while ((Get-Date) -lt $verifyDeadline) {
            if (-not $restoredOnce -and $restoreAfterAuto -ne [IntPtr]::Zero) {
                $curFg = [StoveAutoWin32]::GetForegroundWindow()
                if ((Get-HwndProcessName $curFg) -eq "msedge") {
                    Restore-UserFocus -AnchorHwnd $restoreAfterAuto
                    $restoredOnce = $true
                }
            }
            Start-Sleep -Milliseconds 250
            $curEdge = Get-EdgeWindow
            if ($curEdge) {
                $edge = $curEdge
                $title = [StoveAutoWin32]::ReadWindowTitle($edge.Hwnd)
                if ($title -match '스토브 플레이크 샵|플레이크') {
                    Write-Step "확인 완료: 뽑기 탭 자동 실행 시작됨 ($title)"
                    $started = $true
                    break
                }
            }
        }
        if ($started) { break }
        Write-Step "뽑기 탭 전환이 확인되지 않아 한 번 더 시도합니다 (${try}/2)..."
    }

    if (-not $started) {
        throw "뽑기 탭 자동 실행을 확인하지 못했습니다. Edge Tampermonkey에 1.0.29 버전이 설치되어 있는지 확인하세요."
    }

    Write-Step "모든 자동화가 정상 시작되었습니다."
    if ($PauseOnExit) {
        Start-Sleep -Seconds 2
    }
    exit 0
} catch {
    if ($script:ConsoleHwnd -ne [IntPtr]::Zero) {
        [StoveAutoWin32]::ShowWindow($script:ConsoleHwnd, [StoveAutoWin32]::SW_RESTORE) | Out-Null
    }
    Write-Host ""
    Write-Host "[오류] $($_.Exception.Message)" -ForegroundColor Red
    if ($PauseOnExit) {
        Write-Host ""
        Read-Host "계속하려면 Enter 키를 누르세요"
    }
    exit 1
}
