using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace AsciiZoo;

/// <summary>Why the page can't be shown.</summary>
public sealed class PageProblem(string title, string text, string? linkText = null, string? link = null)
{
    public string Title { get; } = title;
    public string Text { get; } = text;
    public string? LinkText { get; } = linkText;
    public string? Link { get; } = link;
}

/// <summary>
/// The page in the WebView2 and its <c>window.asciiZoo</c> API (version 1): starts WebView2, serves
/// the page from https://ascii-zoo.local/, listens for the page's <c>asciizoo:ready</c> and
/// <c>asciizoo:settings</c> messages, and calls the API (promises included) by posting results back.
/// </summary>
public sealed class PageBridge
{
    public const string Host = "ascii-zoo.local";
    private const string PageFile = "ascii-zoo-wallpaper.html";
    private static readonly TimeSpan ReadyWait = TimeSpan.FromSeconds(4);

    private readonly WebView2 _web;
    private readonly DispatcherTimer _readyTimer;
    private readonly Dictionary<int, TaskCompletionSource<JsonNode?>> _calls = new();
    private int _nextCall;
    private JsonObject? _pending;
    private bool _applying;
    private DateTime _lastKey;
    private string _lastKeyName = "";

    /// <summary>The page set itself up (or reloaded): its settings as they are now.</summary>
    public event Action<JsonObject>? Ready;
    /// <summary>The page's settings changed (by us or by itself).</summary>
    public event Action<JsonObject>? SettingsChanged;
    /// <summary>The page loaded but has no settings API.</summary>
    public event Action? NoApi;
    /// <summary>A new page load began (e.g. a renderer switch reloads it).</summary>
    public event Action? Loading;
    /// <summary>A shortcut pressed while the page had the keyboard: F11, Escape, Ctrl+B, Ctrl+N.</summary>
    public event Action<string>? Shortcut;

    public bool IsReady { get; private set; }
    public string? PageUrl { get; private set; }

    public PageBridge(WebView2 web)
    {
        _web = web;
        _readyTimer = new DispatcherTimer { Interval = ReadyWait };
        _readyTimer.Tick += async (_, _) =>
        {
            _readyTimer.Stop();
            await ProbeAsync();
        };
    }

    /// <summary>Starts WebView2 and loads the page; returns a problem instead of throwing.</summary>
    public async Task<PageProblem?> StartAsync()
    {
        try
        {
            CoreWebView2Environment.GetAvailableBrowserVersionString();
        }
        catch (WebView2RuntimeNotFoundException)
        {
            return new PageProblem(
                "WebView2 is needed",
                "ascii-zoo draws the animals with Microsoft Edge WebView2, which isn't installed on this PC. " +
                "Install the WebView2 Runtime (free, from Microsoft), then start ascii-zoo again.",
                "Get WebView2", "https://developer.microsoft.com/microsoft-edge/webview2/");
        }

        var (folder, file) = LocatePage();
        if (folder == null)
        {
            return new PageProblem("The animals are missing",
                "This copy of ascii-zoo was built without its wallpaper page. Build it with " +
                "npm run build:wallpaper, then build the app again.");
        }

        try
        {
            var dataFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AsciiZoo", "WebView2");
            var options = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
            var env = await CoreWebView2Environment.CreateAsync(null, dataFolder, options);
            await _web.EnsureCoreWebView2Async(env);
        }
        catch (Exception ex)
        {
            return new PageProblem("WebView2 didn't start", ex.Message);
        }

        var core = _web.CoreWebView2;
        var s = core.Settings;
#if DEBUG
        s.AreDevToolsEnabled = true;
        s.AreDefaultContextMenusEnabled = true;
#else
        s.AreDevToolsEnabled = false;
        s.AreDefaultContextMenusEnabled = false;
        s.AreBrowserAcceleratorKeysEnabled = false;
#endif
        s.IsStatusBarEnabled = false;
        s.IsZoomControlEnabled = false;
        s.IsPinchZoomEnabled = false;
        s.IsSwipeNavigationEnabled = false;
        s.IsGeneralAutofillEnabled = false;
        s.IsPasswordAutosaveEnabled = false;

        core.SetVirtualHostNameToFolderMapping(Host, folder, CoreWebView2HostResourceAccessKind.DenyCors);
        await core.AddScriptToExecuteOnDocumentCreatedAsync(HostScript);
        core.WebMessageReceived += OnMessage;
        core.NavigationStarting += OnNavigationStarting;
        core.NavigationCompleted += OnNavigationCompleted;
        core.NewWindowRequested += (_, e) => e.Handled = true; // the page opens no windows

        PageUrl = $"https://{Host}/{Uri.EscapeDataString(file!)}";
        core.Navigate(PageUrl);
        return null;
    }

    /// <summary>
    /// Where the page is: a Debug <c>--page</c> override, else web\ next to the app (a normal build),
    /// else the copy inside the app (the single-file AsciiZoo.exe), written out once to %LOCALAPPDATA%.
    /// </summary>
    private static (string? folder, string? file) LocatePage()
    {
        if (App.PageOverride is { } over && File.Exists(over)) return (Path.GetDirectoryName(over), Path.GetFileName(over));

        var beside = Path.Combine(AppContext.BaseDirectory, "web");
        if (File.Exists(Path.Combine(beside, PageFile))) return (beside, PageFile);

        using var res = Assembly.GetExecutingAssembly().GetManifestResourceStream("web/" + PageFile);
        if (res == null) return (null, null);
        using var mem = new MemoryStream();
        res.CopyTo(mem);
        var bytes = mem.ToArray();
        var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AsciiZoo", "web");
        var path = Path.Combine(folder, PageFile);
        try
        {
            Directory.CreateDirectory(folder);
            if (!File.Exists(path) || !File.ReadAllBytes(path).AsSpan().SequenceEqual(bytes)) File.WriteAllBytes(path, bytes);
        }
        catch (IOException)
        {
            // In use by another copy of the app: it's the same page, so the file there will do.
            if (!File.Exists(path)) return (null, null);
        }
        return (folder, PageFile);
    }

    // What every document gets before its own scripts: a way to return promise results to the
    // app, and the app's shortcuts while the page has the keyboard.
    private const string HostScript = """
        (() => {
          const post = (m) => { try { window.chrome.webview.postMessage(m); } catch (e) {} };
          Object.defineProperty(window, "__asciiZooHost", { value: {
            call(id, fn) {
              Promise.resolve().then(fn).then(
                (value) => post({ type: "asciizoo-host:result", id, ok: true, value: value === undefined ? null : value }),
                (e) => post({ type: "asciizoo-host:result", id, ok: false, error: String((e && e.message) || e) }));
            },
          } });
          addEventListener("keydown", (e) => {
            const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
            const ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
            if (k === "F11" || k === "Escape" || (ctrl && (k === "b" || k === "n"))) {
              e.preventDefault();
              post({ type: "asciizoo-host:key", key: ctrl ? "Ctrl+" + k.toUpperCase() : k });
            }
          }, true);
        })();
        """;

    private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        // Stay on the page: nothing navigates anywhere else.
        if (!e.Uri.StartsWith($"https://{Host}/", StringComparison.OrdinalIgnoreCase))
        {
            e.Cancel = true;
            return;
        }
        IsReady = false;
        _readyTimer.Stop();
        FailCalls("The page reloaded.");
        Loading?.Invoke();
    }

    private void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        _web.Visibility = System.Windows.Visibility.Visible;
        if (!IsReady) _readyTimer.Start();
    }

    /// <summary>No ready message in time: maybe the API is there anyway; if not, say so.</summary>
    private async Task ProbeAsync()
    {
        if (IsReady || _web.CoreWebView2 == null) return;
        try
        {
            var version = await _web.CoreWebView2.ExecuteScriptAsync(
                "(typeof window.asciiZoo === 'object' && window.asciiZoo && typeof window.asciiZoo.apply === 'function') ? (window.asciiZoo.version || 0) : -1");
            if (int.TryParse(version, out var v) && v >= 1)
            {
                var settings = await CallAsync("asciiZoo.get()");
                if (settings is JsonObject obj) BecomeReady(obj);
                return;
            }
        }
        catch (Exception ex)
        {
            Log($"probe failed: {ex.Message}");
        }
        Log("no asciiZoo API on this page");
        NoApi?.Invoke();
    }

    private void BecomeReady(JsonObject settings)
    {
        _readyTimer.Stop();
        IsReady = true;
        Log($"ready {settings.ToJsonString()}");
        Ready?.Invoke(settings);
    }

    private void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        JsonObject? msg;
        try
        {
            msg = JsonNode.Parse(e.WebMessageAsJson) as JsonObject;
        }
        catch (JsonException)
        {
            return;
        }
        if (msg == null || !e.Source.StartsWith($"https://{Host}/", StringComparison.OrdinalIgnoreCase)) return;

        switch ((string?)msg["type"])
        {
            case "asciizoo:ready" when msg["settings"] is JsonObject s:
                BecomeReady(s);
                break;
            case "asciizoo:settings" when msg["settings"] is JsonObject s:
                Log($"settings {s.ToJsonString()}");
                SettingsChanged?.Invoke(s);
                break;
            case "asciizoo-host:result":
                var id = (int?)msg["id"] ?? -1;
                if (_calls.Remove(id, out var tcs))
                {
                    if ((bool?)msg["ok"] == true) tcs.TrySetResult(msg["value"]?.DeepClone());
                    else tcs.TrySetException(new InvalidOperationException((string?)msg["error"] ?? "The page said no."));
                }
                break;
            case "asciizoo-host:key":
                var key = (string?)msg["key"] ?? "";
                OnShortcut(key);
                break;
        }
    }

    /// <summary>A shortcut, from the page or from the app's own keyboard handling (once, not twice).</summary>
    public void OnShortcut(string key)
    {
        var now = DateTime.UtcNow;
        if (key == _lastKeyName && (now - _lastKey).TotalMilliseconds < 200) return;
        _lastKey = now;
        _lastKeyName = key;
        Shortcut?.Invoke(key);
    }

    /// <summary>Runs a JS expression in the page (it may return a promise) and returns its JSON result.</summary>
    public async Task<JsonNode?> CallAsync(string expression, TimeSpan? timeout = null)
    {
        var core = _web.CoreWebView2 ?? throw new InvalidOperationException("The page isn't loaded.");
        var id = ++_nextCall;
        var tcs = new TaskCompletionSource<JsonNode?>(TaskCreationOptions.RunContinuationsAsynchronously);
        _calls[id] = tcs;
        await core.ExecuteScriptAsync($"window.__asciiZooHost.call({id}, () => ({expression}))");
        var done = await Task.WhenAny(tcs.Task, Task.Delay(timeout ?? TimeSpan.FromSeconds(10)));
        if (done != tcs.Task)
        {
            _calls.Remove(id);
            throw new TimeoutException("The page took too long to answer.");
        }
        return await tcs.Task;
    }

    private void FailCalls(string why)
    {
        foreach (var tcs in _calls.Values) tcs.TrySetException(new InvalidOperationException(why));
        _calls.Clear();
    }

    /// <summary>The effective settings an apply() returned (they may differ from what was asked).</summary>
    public event Action<JsonObject>? Applied;

    /// <summary>
    /// Changes settings live. Calls are coalesced: while one apply() is on its way, later changes
    /// are merged and sent together after it, so a dragged slider doesn't flood the page.
    /// </summary>
    public void Apply(JsonObject partial)
    {
        if (!IsReady) return;
        _pending ??= new JsonObject();
        foreach (var (k, v) in partial) _pending[k] = v?.DeepClone();
        if (!_applying) _ = PumpAsync();
    }

    private async Task PumpAsync()
    {
        _applying = true;
        try
        {
            while (_pending is { Count: > 0 } next && IsReady)
            {
                _pending = null;
                var json = next.ToJsonString();
                Log($"apply {json}");
                try
                {
                    if (await CallAsync($"asciiZoo.apply({json})") is JsonObject effective) Applied?.Invoke(effective);
                }
                catch (Exception ex)
                {
                    Log($"apply failed: {ex.Message}");
                }
            }
        }
        finally
        {
            _applying = false;
        }
    }

    // ── a log of what was sent and received (Debug builds: %LOCALAPPDATA%\AsciiZoo\debug.log) ──

    [Conditional("DEBUG")]
    public static void Log(string line)
    {
        var text = $"{DateTime.Now:HH:mm:ss.fff} {line}";
        Debug.WriteLine(text);
        try
        {
            var path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AsciiZoo", "debug.log");
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.AppendAllText(path, text + Environment.NewLine);
        }
        catch (IOException)
        {
            // Logging is best effort.
        }
    }
}
