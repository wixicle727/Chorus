using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;

namespace ChorusDesktop;

public partial class MainWindow : Window
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(2) };

    private const double MinWindowWidth = 960;
    private const double Aspect = 16.0 / 9.0;

    private readonly int _port;
    private readonly DesktopSettings _geometry;
    private readonly DispatcherTimer _saveGeometryTimer;

    private Process? _engine;
    private bool _exiting;

    /**
     * The notification-area icon belongs to launcher\chorus-tray.ps1 — the same
     * helper the root build has always used. It runs its own WinForms message
     * loop, and that is what makes an icon actually appear on this machine: an
     * in-process NotifyIcon from inside WPF never registered with the shell.
     */
    private Process? _trayHelper;

    /// <summary>When the current helper process was started, so stale markers can be told apart.</summary>
    private DateTime _trayHelperStartedUtc;

    public MainWindow()
    {
        InitializeComponent();

        _port = ResolvePort();
        _geometry = DesktopSettings.Load(DataRoot);

        ApplyStartupSize();
        VersionText.Text = $"desktop · port {_port}";

        _saveGeometryTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(600) };
        _saveGeometryTimer.Tick += (_, _) =>
        {
            _saveGeometryTimer.Stop();
            SaveGeometry();
        };

        // Every resize keeps the card at 16:9.
        SizeChanged += (_, _) =>
        {
            _saveGeometryTimer.Stop();
            _saveGeometryTimer.Start();
        };

        Closing += OnClosing;
        StateChanged += OnStateChanged;
        Loaded += async (_, _) =>
        {
            WriteShellPid();
            StartTrayHelper();
            await BootAsync();
        };
    }

    /// <summary>
    /// Records this window's pid for the tray helper. The packaged build's exe is
    /// called ChorusDesktop.exe, so a process-name lookup would find the engine (or
    /// nothing) instead of the window.
    /// </summary>
    private void WriteShellPid()
    {
        try
        {
            // Runs before the first extraction, so the folder may not exist yet.
            Directory.CreateDirectory(DataRoot);
            var path = Path.Combine(DataRoot, ".shell.pid");
            File.WriteAllText(path, Environment.ProcessId.ToString());
        }
        catch (Exception ex)
        {
            TrayLog($"could not write the shell pid: {ex.Message}");
        }
    }

    /// <summary>
    /// Starts launcher\chorus-tray.ps1 once. It shows the icon, and its menu can
    /// bring this window back, so hiding the window never strands the user.
    /// </summary>
    private void StartTrayHelper()
    {
        if (_trayHelper is { HasExited: false }) return;
        if (AdoptRunningTrayHelper()) return;

        var script = Path.Combine(ProjectRoot, "launcher", "chorus-tray.ps1");
        if (!File.Exists(script))
        {
            TrayLog($"tray helper missing: {script}");
            return;
        }

        // The helper inherits this process's token, and a restricted token is enough to
        // make the shell drop the icon without any error, so record what we can do.
        try
        {
            var probe = Path.Combine(Path.GetTempPath(), $"chorus-app-probe-{Guid.NewGuid():N}.tmp");
            File.WriteAllText(probe, "x");
            File.Delete(probe);
            TrayLog($"app can write temp ({Path.GetTempPath()})");
        }
        catch (Exception ex)
        {
            TrayLog($"app cannot write temp: {ex.Message}");
        }

        var info = new ProcessStartInfo
        {
            FileName = "powershell.exe",
            Arguments =
                "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden " +
                $"-File \"{script}\" -Root \"{ProjectRoot}\" -Port {_port} -NoServer " +
                $"-ShellExe \"{Environment.ProcessPath ?? string.Empty}\"",
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        // The helper must write its markers into the same data folder as the shell,
        // which is not always the one beside the launcher (single-file build).
        info.Environment["CHORUS_DATA_DIR"] = DataRoot;

        try
        {
            _trayHelper = Process.Start(info);
            _trayHelperStartedUtc = DateTime.UtcNow;
            TrayLog($"tray helper started (pid {_trayHelper?.Id}, script={script})");
        }
        catch (Exception ex)
        {
            TrayLog($"tray helper failed to start: {ex.Message}");
        }
    }


    /**
     * The sign-in launcher (launcher\chorus-hidden.vbs) starts the tray helper
     * before any window exists. When the window is opened afterwards it must not
     * add a second icon for the same app, so the helper publishes its pid and the
     * window takes that process over instead of spawning a new one.
     */
    private bool AdoptRunningTrayHelper()
    {
        try
        {
            var pidFile = Path.Combine(DataRoot, ".tray-helper.pid");
            if (!File.Exists(pidFile)) return false;
            var lines = File.ReadAllLines(pidFile);
            if (lines.Length == 0) return false;
            if (!int.TryParse(lines[0].Trim(), out var pid)) return false;
            if (pid == Environment.ProcessId) return false;

            // The helper records its start time next to the pid; a recycled pid
            // must not hand the window an unrelated powershell process.
            long.TryParse(lines.Length > 1 ? lines[1].Trim() : "", out var startedTicks);

            var existing = Process.GetProcessById(pid);
            if (existing.HasExited) return false;
            if (!existing.ProcessName.Equals("powershell", StringComparison.OrdinalIgnoreCase)) return false;

            if (startedTicks > 0)
            {
                var delta = Math.Abs(existing.StartTime.ToUniversalTime().Ticks - startedTicks);
                if (delta > 20_000_000) return false;
            }

            _trayHelper = existing;
            // Real start time: a "tray unavailable" marker written by this helper
            // must still count as fresh, or the window would hide with no icon.
            _trayHelperStartedUtc = existing.StartTime.ToUniversalTime();
            TrayLog($"using the tray helper already running (pid {pid})");
            return true;
        }
        catch
        {
            return false;
        }
    }

    /// <summary>
    /// Appends one line to data\desktop.log. The tray icon is the one part of the
    /// window the user cannot see from inside the app, and Windows 11 keeps new
    /// icons in the overflow chevron, so a log line makes it diagnosable.
    /// </summary>
    private static void TrayLog(string message)
    {
        try
        {
            var dir = DataRoot;
            Directory.CreateDirectory(dir);
            File.AppendAllText(
                Path.Combine(dir, "desktop.log"),
                $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}  {message}{Environment.NewLine}");
        }
        catch
        {
            // Diagnostics must never break the window.
        }
    }

    /// <summary>
    /// Restarts the engine behind the panel. The tray menu cannot start a server of
    /// its own in the packaged build (there is no node.exe), so it asks for this.
    /// </summary>
    internal async Task RestartEngineAsync()
    {
        TrayLog("restarting the engine (requested by the tray)");

        if (_engine is { HasExited: false })
        {
            try
            {
                _engine.Kill(entireProcessTree: true);
                _engine.WaitForExit(5000);
            }
            catch
            {
                // Already gone; nothing to stop.
            }
        }

        _engine?.Dispose();
        _engine = null;
        StartEngine();

        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (DateTime.UtcNow < deadline && !await IsEngineUpAsync())
        {
            await Task.Delay(300);
        }

        if (!await IsEngineUpAsync())
        {
            TrayLog("the engine did not come back after the restart");
            return;
        }

        TrayLog("engine restarted");
        View.CoreWebView2?.Navigate($"{BaseUrl}/control");
    }

    /// <summary>Brings the window back from the tray, optionally on a given page.</summary>
    internal void ShowFromTray(string? hash = null)
    {
        ShowInTaskbar = true;
        Show();
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        // Brief Topmost toggle reliably brings a previously hidden window to the foreground on Windows.
        Topmost = true;
        Topmost = false;
        Activate();
        Focus();
        if (hash is not null && View.CoreWebView2 is not null)
        {
            var baseUrl = View.Source?.GetLeftPart(UriPartial.Authority) ?? BaseUrl;
            View.CoreWebView2.Navigate($"{baseUrl}{hash}");
        }
    }

    /// <summary>Normal minimize to taskbar; maximising squares the card off.</summary>
    private void OnStateChanged(object? sender, EventArgs e)
    {
        switch (WindowState)
        {
            case WindowState.Minimized:
                // Standard Windows minimize: keep on taskbar, do NOT hide to tray.
                break;

            case WindowState.Maximized:
                RootCard.CornerRadius = new CornerRadius(0);
                RootCard.BorderThickness = new Thickness(0);
                FullscreenGlyph.Visibility = Visibility.Collapsed;
                RestoreGlyph.Visibility = Visibility.Visible;
                break;

            case WindowState.Normal:
                RootCard.CornerRadius = new CornerRadius(16);
                RootCard.BorderThickness = new Thickness(1);
                FullscreenGlyph.Visibility = Visibility.Visible;
                RestoreGlyph.Visibility = Visibility.Collapsed;
                break;
        }
    }

    /// <summary>Restores the remembered 16:9 width, clamped to the current screen.</summary>
    private void ApplyStartupSize()
    {
        var area = SystemParameters.WorkArea;

        var width = _geometry.WindowWidth > 0 ? _geometry.WindowWidth : area.Height * Aspect;
        width = Math.Min(width, area.Width - 60);
        width = Math.Max(width, MinWindowWidth);

        var height = width / Aspect;
        if (height > area.Height - 60)
        {
            height = area.Height - 60;
            width = height * Aspect;
        }

        Width = Math.Floor(width);
        Height = Math.Floor(height);
        MinWidth = MinWindowWidth;
        MinHeight = Math.Round(MinWindowWidth / Aspect);
    }

    private void SaveGeometry()
    {
        // A maximised size belongs to the screen, not to the preference.
        if (WindowState == WindowState.Maximized) return;
        _geometry.WindowWidth = Width;
        _geometry.WindowHeight = Height;
        _geometry.Save(DataRoot);
    }

    /// <summary>Reads --port from the command line, defaulting to the desktop build's own port.</summary>
    private static int ResolvePort()
    {
        var args = Environment.GetCommandLineArgs();
        for (var i = 0; i < args.Length - 1; i++)
        {
            if (args[i] is "--port" && int.TryParse(args[i + 1], out var parsed)) return parsed;
        }
        return 6750;
    }

    private static string AppDirectory =>
        Path.GetDirectoryName(Environment.ProcessPath) ?? AppContext.BaseDirectory;

    private static string? _projectRoot;

    /// <summary>
    /// The folder the engine, the launcher and the assets live in: the repository
    /// root for a checkout, the unpacked bundle for the single-file build.
    /// </summary>
    private static string ProjectRoot
    {
        get
        {
            if (_projectRoot is not null) return _projectRoot;

            var dir = AppDirectory;
            if (File.Exists(Path.Combine(dir, "src", "index.js"))) return _projectRoot = dir;
            var parent = Directory.GetParent(dir)?.FullName;
            if (parent is not null && File.Exists(Path.Combine(parent, "src", "index.js"))) return _projectRoot = parent;

            // Single-file build: the runtime is inside this executable and is unpacked
            // once, under data\, so the exe can sit in an otherwise empty folder.
            var extracted = EmbeddedRuntime.IsEmbedded ? EmbeddedRuntime.EnsureExtracted(dir) : null;
            return _projectRoot = extracted ?? dir;
        }
    }

    /// <summary>
    /// Data folder: <c>data\</c> beside the checkout, or beside the exe for the
    /// single-file build — the engine gets it through CHORUS_DATA_DIR so it does not
    /// write into the unpacked runtime.
    /// </summary>
    private static string DataRoot =>
        Path.Combine(EmbeddedRuntime.IsEmbedded ? AppDirectory : ProjectRoot, "data");

    private string BaseUrl => $"http://127.0.0.1:{_port}";

    private async Task BootAsync()
    {
        SetBootDetail("checking for a running engine");

        if (!await IsEngineUpAsync())
        {
            SetBootDetail("starting the engine");
            StartEngine();
        }

        var deadline = DateTime.UtcNow.AddSeconds(45);
        while (DateTime.UtcNow < deadline && !await IsEngineUpAsync())
        {
            await Task.Delay(400);
        }

        if (!await IsEngineUpAsync())
        {
            SetBootDetail("the engine did not start — see data/logs");
            return;
        }

        SetBootDetail("loading the panel");

        var userData = Path.Combine(DataRoot, "webview2");
        Directory.CreateDirectory(userData);
        var env = await CoreWebView2Environment.CreateAsync(null, userData);
        await View.EnsureCoreWebView2Async(env);

        var core = View.CoreWebView2;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
        core.WebMessageReceived += OnWebMessageReceived;
        core.Settings.IsSwipeNavigationEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.UserAgent += " ChorusDesktop";

        View.NavigationCompleted += (_, args) =>
        {
            if (args.IsSuccess) BootPanel.Visibility = Visibility.Collapsed;
        };

        core.Navigate($"{BaseUrl}/control");
    }

    private async Task<bool> IsEngineUpAsync()
    {
        try
        {
            using var response = await Http.GetAsync($"{BaseUrl}/api/health");
            return response.IsSuccessStatusCode;
        }
        catch
        {
            return false;
        }
    }

    private void StartEngine()
    {
        var root = ProjectRoot;
        string fileName;
        string arguments;

        var packaged = Path.Combine(root, "ChorusDesktop.exe");
        if (File.Exists(packaged))
        {
            fileName = packaged;
            arguments = $"--no-open --port {_port} --no-tray";
        }
        else
        {
            var node = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
            if (!File.Exists(node))
            {
                SetBootDetail("Node.js 22+ was not found, and no packaged engine is next to the shell");
                return;
            }
            fileName = node;
            arguments = $"\"{Path.Combine(root, "src", "index.js")}\" --no-open --port {_port} --no-tray";
        }

        try
        {
            var info = new ProcessStartInfo(fileName, arguments)
            {
                WorkingDirectory = root,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            // Single-file builds unpack the engine, but state stays beside the exe.
            info.Environment["CHORUS_DATA_DIR"] = DataRoot;
            // Unpacked files inherit the folder's integrity label, which can leave
            // the engine unable to write %TEMP%: keep its scratch space in data\.
            var scratch = Path.Combine(DataRoot, "tmp");
            Directory.CreateDirectory(scratch);
            info.Environment["TMP"] = scratch;
            info.Environment["TEMP"] = scratch;
            info.Environment["CHORUS_HOME"] = Path.Combine(DataRoot, "embedded");
            _engine = Process.Start(info);
        }
        catch (Exception error)
        {
            SetBootDetail($"could not start the engine: {error.Message}");
        }
    }

    // ------------------------------------------------------------ aspect lock

    private const int WM_SIZING = 0x0214;
    private const int WM_GETMINMAXINFO = 0x0024;
    private const int WmszLeft = 1;
    private const int WmszRight = 2;
    private const int WmszTop = 3;
    private const int WmszTopLeft = 4;
    private const int WmszTopRight = 5;
    private const int WmszBottom = 6;
    private const int WmszBottomLeft = 7;
    private const int WmszBottomRight = 8;

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativePoint
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MinMaxInfo
    {
        public NativePoint Reserved;
        public NativePoint MaxSize;
        public NativePoint MaxPosition;
        public NativePoint MinTrackSize;
        public NativePoint MaxTrackSize;
    }

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        var handle = new WindowInteropHelper(this).Handle;
        HwndSource.FromHwnd(handle)?.AddHook(WndProc);
    }

    /// <summary>Forces every resize to 16:9, anchoring the edge the user is dragging.</summary>
    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        // A WindowStyle=None window is drawn six pixels past every edge when maximised,
        // unless the maximise target is clamped to the monitor's work area.
        if (msg == WM_GETMINMAXINFO)
        {
            var monitor = MonitorFromWindow(hwnd, MonitorDefaultToNearest);
            var monitorInfo = new MonitorInfo { Size = Marshal.SizeOf<MonitorInfo>() };

            if (monitor != IntPtr.Zero && GetMonitorInfoW(monitor, ref monitorInfo))
            {
                var limits = Marshal.PtrToStructure<MinMaxInfo>(lParam);
                limits.MaxPosition = new NativePoint { X = monitorInfo.Work.Left, Y = monitorInfo.Work.Top };
                limits.MaxSize = new NativePoint
                {
                    X = monitorInfo.Work.Right - monitorInfo.Work.Left,
                    Y = monitorInfo.Work.Bottom - monitorInfo.Work.Top,
                };
                Marshal.StructureToPtr(limits, lParam, true);
                handled = true;
            }

            return IntPtr.Zero;
        }

        if (msg != WM_SIZING) return IntPtr.Zero;

        var rect = Marshal.PtrToStructure<NativeRect>(lParam);
        var edge = wParam.ToInt32();

        var width = rect.Right - rect.Left;
        var height = rect.Bottom - rect.Top;

        var horizontalEdge = edge is WmszLeft or WmszRight;
        var verticalEdge = edge is WmszTop or WmszBottom;

        if (horizontalEdge)
        {
            height = (int)Math.Round(width / Aspect);
        }
        else if (verticalEdge)
        {
            width = (int)Math.Round(height * Aspect);
        }
        else
        {
            // A corner: whichever delta is larger wins, so the drag feels natural.
            width = (int)Math.Round(height * Aspect);
            height = (int)Math.Round(width / Aspect);
        }

        if (width < MinWindowWidth)
        {
            width = (int)MinWindowWidth;
            height = (int)Math.Round(width / Aspect);
        }

        switch (edge)
        {
            case WmszLeft:
            case WmszTopLeft:
            case WmszBottomLeft:
                rect.Left = rect.Right - width;
                break;
            default:
                rect.Right = rect.Left + width;
                break;
        }

        switch (edge)
        {
            case WmszTop:
            case WmszTopLeft:
            case WmszTopRight:
                rect.Top = rect.Bottom - height;
                break;
            default:
                rect.Bottom = rect.Top + height;
                break;
        }

        Marshal.StructureToPtr(rect, lParam, true);
        handled = true;
        return new IntPtr(1);
    }

    // ------------------------------------------------------------- full screen

    private const uint MonitorDefaultToNearest = 2;

    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorInfo
    {
        public int Size;
        public NativeRect Monitor;
        public NativeRect Work;
        public uint Flags;
    }

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool GetMonitorInfoW(IntPtr monitor, ref MonitorInfo info);

    private void OnMaximise(object sender, RoutedEventArgs e)
    {
        WindowState = WindowState == WindowState.Maximized
            ? WindowState.Normal
            : WindowState.Maximized;
    }

    private static System.Windows.Media.SolidColorBrush? TryParseBrush(string? hex)
    {
        if (string.IsNullOrWhiteSpace(hex)) return null;
        try
        {
            var color = (System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(hex);
            var brush = new System.Windows.Media.SolidColorBrush(color);
            brush.Freeze();
            return brush;
        }
        catch
        {
            return null;
        }
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(e.WebMessageAsJson);
            var root = doc.RootElement;
            if (!root.TryGetProperty("type", out var typeProp) || typeProp.GetString() != "theme") return;

            string? Get(string name) => root.TryGetProperty(name, out var p) && p.ValueKind == System.Text.Json.JsonValueKind.String ? p.GetString() : null;

            var navBg = TryParseBrush(Get("navBg"));
            var windowBg = TryParseBrush(Get("windowBg"));
            var border = TryParseBrush(Get("border"));
            var accent = TryParseBrush(Get("accent"));
            var textPrimary = TryParseBrush(Get("textPrimary"));
            var textSecondary = TryParseBrush(Get("textSecondary"));
            var hoverBg = TryParseBrush(Get("hoverBg"));
            var pressBg = TryParseBrush(Get("pressBg"));

            Dispatcher.Invoke(() =>
            {
                if (windowBg != null) { Background = windowBg; OuterGrid.Background = windowBg; ViewHost.Background = windowBg; }
                if (navBg != null) RootCard.Background = navBg;
                if (border != null) RootCard.BorderBrush = border;
                if (accent != null) Resources["AccentBarBrush"] = accent;
                if (textPrimary != null) Resources["TitleTextBrush"] = textPrimary;
                if (textSecondary != null) { Resources["TitleMutedBrush"] = textSecondary; Resources["WinGlyphBrush"] = textSecondary; }
                if (hoverBg != null) Resources["WinBtnHoverBrush"] = hoverBg;
                if (pressBg != null) Resources["WinBtnPressBrush"] = pressBg;
            });
        }
        catch
        {
            // Ignore malformed theme messages.
        }
    }

    private void OnTitleBarMouseDown(object sender, MouseButtonEventArgs e)
    {
        // Windows already maximises and restores on a caption double-click. Handling it
        // here as well toggled twice and left the window exactly as it was.
        if (e.ClickCount == 2) return;

        try
        {
            DragMove();
        }
        catch
        {
            // DragMove throws when the button was already released.
        }
    }

    // ---------------------------------------------------------------- closing

    private void OnClosing(object? sender, CancelEventArgs e)
    {
        if (_exiting) return;

        // Close button hides the whole app to the system tray immediately; it can be
        // brought back from the tray icon (and exited for real via tray Quit).
        e.Cancel = true;
        HideToTray();
    }

    private sealed record ClosePreference(string Action, bool Remember);

    /// <summary>Close behaviour lives in the app's own settings (config.json), not in the shell.</summary>
    private async Task<ClosePreference> ReadClosePreferenceAsync()
    {
        try
        {
            var json = await Http.GetStringAsync($"{BaseUrl}/api/config");
            using var document = JsonDocument.Parse(json);
            if (document.RootElement.TryGetProperty("app", out var app))
            {
                var action = app.TryGetProperty("closeAction", out var a) ? a.GetString() : null;
                var remember = app.TryGetProperty("rememberCloseAction", out var r) && r.GetBoolean();
                return new ClosePreference(action is "exit" ? "exit" : "tray", remember);
            }
        }
        catch
        {
            // Engine unreachable: fall back to the safe default.
        }

        return new ClosePreference("tray", false);
    }

    private async Task WriteClosePreferenceAsync(string action, bool remember)
    {
        try
        {
            var body = JsonSerializer.Serialize(new
            {
                app = new { closeAction = action, rememberCloseAction = remember },
            });
            using var content = new StringContent(body, Encoding.UTF8, "application/json");
            using var _ = await Http.PostAsync($"{BaseUrl}/api/config", content);
        }
        catch
        {
            // The dialog's answer still applies to this session.
        }
    }

    private async Task RequestCloseAsync()
    {
        var preference = await ReadClosePreferenceAsync();

        if (preference.Remember)
        {
            if (preference.Action == "exit") ExitChorus();
            else HideToTray();
            return;
        }

        var dialog = new CloseChoiceDialog(preference.Action) { Owner = this };
        if (dialog.ShowDialog() != true) return;

        if (dialog.Remember) await WriteClosePreferenceAsync(dialog.Choice, true);

        if (dialog.Choice == "exit") ExitChorus();
        else HideToTray();
    }

    /// <summary>Keeps the engine and the tray icon alive; hides the window immediately without blocking the UI thread.</summary>
    private void HideToTray()
    {
        SaveGeometry();
        StartTrayHelper();
        Hide();
        ShowInTaskbar = false;
    }

    /// <summary>
    /// True when the helper reported that the shell never accepted its icon. Markers
    /// written by an older helper are ignored, so a live answer is decided at once.
    /// </summary>
    private bool TrayIconUnavailable()
    {
        var unavailable = Path.Combine(DataRoot, ".tray-unavailable");
        var ready = Path.Combine(DataRoot, ".tray-ready");
        var since = _trayHelperStartedUtc == default
            ? DateTime.MinValue
            : _trayHelperStartedUtc.AddSeconds(-2);

        bool Fresh(string path)
        {
            try
            {
                return File.Exists(path) && File.GetLastWriteTimeUtc(path) >= since;
            }
            catch
            {
                return false;
            }
        }

        // The helper probes the shell for a few seconds before deciding, so wait for
        // whichever answer it writes instead of guessing.
        var deadline = DateTime.UtcNow.AddSeconds(6);
        while (DateTime.UtcNow < deadline)
        {
            if (Fresh(unavailable)) return true;
            if (Fresh(ready)) return false;
            if (_trayHelper is { HasExited: true }) return true;
            Thread.Sleep(120);
        }

        return false;
    }

    /// <summary>Stops the engine it started, then closes for real.</summary>
    internal void RequestQuit() => ExitChorus();

    private async void ExitChorus()
    {
        _exiting = true;
        SaveGeometry();

        try
        {
            using var _ = await Http.PostAsync($"{BaseUrl}/api/shutdown", null);
        }
        catch
        {
            // A dead engine needs no shutdown request.
        }

        if (_engine is { HasExited: false })
        {
            try
            {
                _engine.Kill(entireProcessTree: true);
            }
            catch
            {
                // Nothing left to stop.
            }
        }

        // The helper owns the icon, so it has to go when the window does.
        try
        {
            _trayHelper?.Kill();
        }
        catch
        {
            // Already gone.
        }

        // Left behind, a stale pid could be recycled to an unrelated process.
        try
        {
            var pidFile = Path.Combine(DataRoot, ".tray-helper.pid");
            if (File.Exists(pidFile)) File.Delete(pidFile);
            var shellPidFile = Path.Combine(DataRoot, ".shell.pid");
            if (File.Exists(shellPidFile)) File.Delete(shellPidFile);
        }
        catch
        {
            // Not worth failing the exit over.
        }

        Close();
    }

    private void SetBootDetail(string text)
    {
        BootDetail.Text = text;
    }

    private void OnMinimise(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;

    private void OnClose(object sender, RoutedEventArgs e) => Close();
}
