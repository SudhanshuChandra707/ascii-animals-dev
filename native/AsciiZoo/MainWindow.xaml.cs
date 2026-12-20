using System.Diagnostics;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Threading;

namespace AsciiZoo;

/// <summary>
/// The window: the animals fill it, the sidebar (MainWindow.Sidebar.cs) holds every option.
/// Remembers its size and place, the sidebar and the page's settings between runs.
/// </summary>
public partial class MainWindow : Window
{
    private readonly AppState _state;
    private readonly PageBridge _page;
    private readonly DispatcherTimer _saveTimer;
    private bool _mica;
    private bool _fullScreen;
    private WindowState _beforeFullScreen;
    private int _rendererRetries;
    private string? _problemLink;

    public MainWindow(AppState state)
    {
        _state = state;
        InitializeComponent();
        RestorePlacement();
        SetSidebar(_state.SidebarOpen, save: false);

        _saveTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(500) };
        _saveTimer.Tick += (_, _) =>
        {
            _saveTimer.Stop();
            _state.Save();
        };

        _page = new PageBridge(Web);
        _page.Loading += OnPageLoading;
        _page.Ready += OnPageReady;
        _page.SettingsChanged += OnPageSettings;
        _page.Applied += OnPageSettings;
        _page.NoApi += OnNoApi;
        _page.Shortcut += OnShortcut;

        ThemeManager.Changed += OnThemeChanged;
        SourceInitialized += OnSourceInitialized;
        Loaded += async (_, _) => await StartPageAsync();
        Closing += (_, _) => SaveNow();
        PreviewKeyDown += OnPreviewKeyDown;
        StateChanged += (_, _) => UpdateStatsTimer();

        BuildStaticSections();
    }

    // ── starting ──

    private async Task StartPageAsync()
    {
        SetStatus("Starting WebView2…");
        var problem = await _page.StartAsync();
        if (problem != null) ShowProblem(problem);
        else SetStatus("Loading the animals…");
    }

    private void ShowProblem(PageProblem problem)
    {
        Web.Visibility = Visibility.Collapsed;
        Problem.Visibility = Visibility.Visible;
        ProblemTitle.Text = problem.Title;
        ProblemText.Text = problem.Text;
        _problemLink = problem.Link;
        ProblemButton.Visibility = problem.Link != null ? Visibility.Visible : Visibility.Collapsed;
        ProblemButton.Content = problem.LinkText;
        AutomationPropertiesHelper.SetName(ProblemButton, problem.LinkText ?? "");
        SetStatus(problem.Title);
    }

    private void ProblemButton_Click(object sender, RoutedEventArgs e)
    {
        if (_problemLink != null) Process.Start(new ProcessStartInfo(_problemLink) { UseShellExecute = true });
    }

    // ── the page ──

    private void OnPageLoading()
    {
        SetStatus("Loading the animals…");
        SetSettingsEnabled(false);
    }

    private async void OnPageReady(JsonObject settings)
    {
        HideNotice();
        JsonObject? choices = null;
        try
        {
            choices = await _page.CallAsync("asciiZoo.choices()") as JsonObject;
        }
        catch (Exception ex)
        {
            PageBridge.Log($"choices() failed: {ex.Message}");
        }
        if (choices == null)
        {
            ShowNotice("The page answered, but didn't list its options. Showing it as it is.");
            return;
        }
        BuildSettingsSections(choices);
        Sync(settings);
        SetSettingsEnabled(true);
        SetStatus("Connected · settings apply live");

        // Put back what was saved: whatever differs from what the page started with.
        if (_state.Settings is { } saved)
        {
            var diff = new JsonObject();
            foreach (var (key, value) in saved)
            {
                if (!settings.ContainsKey(key)) continue; // a setting this page doesn't have
                if (!Json.Same(value, settings[key])) diff[key] = value?.DeepClone();
            }
            if (diff.ContainsKey("renderer"))
            {
                // A renderer change reloads the page; if it came back unchanged, don't loop.
                if (_rendererRetries >= 1)
                {
                    diff.Remove("renderer");
                    saved["renderer"] = settings["renderer"]?.DeepClone();
                    _rendererRetries = 0;
                }
                else
                {
                    _rendererRetries++;
                }
            }
            else
            {
                _rendererRetries = 0;
            }
            if (diff.Count > 0) _page.Apply(diff);
        }
        else
        {
            Remember(settings);
        }
    }

    private void OnPageSettings(JsonObject settings)
    {
        Sync(settings);
        Remember(settings);
    }

    private void Remember(JsonObject settings)
    {
        _state.Settings = (JsonObject)settings.DeepClone();
        ScheduleSave();
    }

    private void OnNoApi()
    {
        SetStatus("Showing the page as it is");
        ShowNotice("This page doesn't support settings yet, so the options can't change it. " +
                   "It still shows the animals; a newer build of the wallpaper page adds the settings.");
        SetSettingsEnabled(false);
    }

    private void SetStatus(string text) => StatusText.Text = text;

    private void ShowNotice(string text)
    {
        NoticeText.Text = text;
        Notice.Visibility = Visibility.Visible;
    }

    private void HideNotice() => Notice.Visibility = Visibility.Collapsed;

    // ── the window: place, sidebar, full screen ──

    private void RestorePlacement()
    {
        var p = _state.Window;
        Width = Math.Max(MinWidth, p.Width);
        Height = Math.Max(MinHeight, p.Height);
        var screen = new Rect(SystemParameters.VirtualScreenLeft, SystemParameters.VirtualScreenTop,
                              SystemParameters.VirtualScreenWidth, SystemParameters.VirtualScreenHeight);
        // Only where it can still be seen (a monitor may have gone since).
        if (!double.IsNaN(p.Left) && !double.IsNaN(p.Top) && screen.IntersectsWith(new Rect(p.Left + 40, p.Top + 10, Math.Max(1, Width - 80), 40)))
        {
            WindowStartupLocation = WindowStartupLocation.Manual;
            Left = p.Left;
            Top = p.Top;
        }
        else
        {
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
        }
        if (p.Maximized) WindowState = WindowState.Maximized;
    }

    private void CapturePlacement()
    {
        if (_fullScreen) return; // keep the place it had before full screen
        var bounds = WindowState == WindowState.Normal ? new Rect(Left, Top, Width, Height) : RestoreBounds;
        if (bounds.IsEmpty) return;
        _state.Window = new WindowPlacement
        {
            Left = bounds.Left, Top = bounds.Top, Width = bounds.Width, Height = bounds.Height,
            Maximized = WindowState == WindowState.Maximized,
        };
    }

    private void SaveNow()
    {
        CapturePlacement();
        if (Sidebar.Visibility == Visibility.Visible && SidebarColumn.ActualWidth > 0) _state.SidebarWidth = SidebarColumn.ActualWidth;
        _saveTimer.Stop();
        _state.Save();
    }

    private void ScheduleSave()
    {
        _saveTimer.Stop();
        _saveTimer.Start();
    }

    private void SetSidebar(bool open, bool save = true)
    {
        if (!open && Sidebar.Visibility == Visibility.Visible && SidebarColumn.ActualWidth > 0) _state.SidebarWidth = SidebarColumn.ActualWidth;
        _state.SidebarOpen = open;
        var show = open && !_fullScreen;
        Sidebar.Visibility = show ? Visibility.Visible : Visibility.Collapsed;
        Splitter.Visibility = show ? Visibility.Visible : Visibility.Collapsed;
        SidebarColumn.MinWidth = show ? 260 : 0;
        SidebarColumn.Width = show ? new GridLength(Math.Clamp(_state.SidebarWidth, 260, 520)) : new GridLength(0);
        SidebarButton.ToolTip = open ? "Hide the sidebar (Ctrl+B)" : "Show the sidebar (Ctrl+B)";
        UpdateStatsTimer();
        if (save) ScheduleSave();
    }

    private void SidebarButton_Click(object sender, RoutedEventArgs e) => SetSidebar(!_state.SidebarOpen);

    private void Splitter_DragCompleted(object sender, System.Windows.Controls.Primitives.DragCompletedEventArgs e)
    {
        _state.SidebarWidth = SidebarColumn.ActualWidth;
        ScheduleSave();
    }

    private void FullScreen_Click(object sender, RoutedEventArgs e) => SetFullScreen(!_fullScreen);

    private void SetFullScreen(bool on)
    {
        if (on == _fullScreen) return;
        if (on)
        {
            CapturePlacement();
            _beforeFullScreen = WindowState;
            _fullScreen = true;
            Rail.Visibility = Visibility.Collapsed;
            SetSidebar(_state.SidebarOpen, save: false);
            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.NoResize;
            // From normal, so maximising covers the taskbar too.
            WindowState = WindowState.Normal;
            WindowState = WindowState.Maximized;
            Web.Focus();
        }
        else
        {
            _fullScreen = false;
            WindowStyle = WindowStyle.SingleBorderWindow;
            ResizeMode = ResizeMode.CanResize;
            WindowState = _beforeFullScreen == WindowState.Maximized ? WindowState.Maximized : WindowState.Normal;
            Rail.Visibility = Visibility.Visible;
            SetSidebar(_state.SidebarOpen, save: false);
        }
        FullScreenButton.Content = on ? "\uE73F" : "\uE740";
        UpdateStatsTimer();
    }

    private void Next_Click(object sender, RoutedEventArgs e) => _ = NextAsync();

    private async Task NextAsync()
    {
        if (!_page.IsReady) return;
        try
        {
            PageBridge.Log("next()");
            await _page.CallAsync("asciiZoo.next()");
        }
        catch (Exception ex)
        {
            PageBridge.Log($"next() failed: {ex.Message}");
        }
    }

    // ── keyboard ──

    private void OnPreviewKeyDown(object sender, KeyEventArgs e)
    {
        var key = e.Key == Key.System ? e.SystemKey : e.Key;
        var ctrl = Keyboard.Modifiers == ModifierKeys.Control;
        string? name = key switch
        {
            Key.F11 when Keyboard.Modifiers == ModifierKeys.None => "F11",
            Key.Escape when _fullScreen => "Escape",
            Key.B when ctrl => "Ctrl+B",
            Key.N when ctrl => "Ctrl+N",
            _ => null,
        };
        if (name == null) return;
        e.Handled = true;
        _page.OnShortcut(name);
    }

    private void OnShortcut(string key)
    {
        switch (key)
        {
            case "F11": SetFullScreen(!_fullScreen); break;
            case "Escape": SetFullScreen(false); break;
            case "Ctrl+B": if (!_fullScreen) SetSidebar(!_state.SidebarOpen); break;
            case "Ctrl+N": _ = NextAsync(); break;
        }
    }

    // ── look ──

    private void OnSourceInitialized(object? sender, EventArgs e)
    {
        ApplyBackdrop();
        if (PresentationSource.FromVisual(this) is HwndSource source) source.AddHook(WndProc);
    }

    private void ApplyBackdrop()
    {
        _mica = ThemeManager.StyleWindow(this, wantMica: true);
        if (_mica)
        {
            Background = System.Windows.Media.Brushes.Transparent;
            Root.Background = System.Windows.Media.Brushes.Transparent;
            Sidebar.SetResourceReference(BackgroundProperty, "Brush.SidebarMica");
            Rail.SetResourceReference(BackgroundProperty, "Brush.RailMica");
        }
    }

    private void OnThemeChanged()
    {
        ThemeManager.StyleWindow(this, wantMica: _mica);
        Web.DefaultBackgroundColor = ThemeManager.IsDark ? System.Drawing.Color.FromArgb(16, 17, 22) : System.Drawing.Color.FromArgb(246, 243, 236);
        foreach (var section in _cards) section.SetResourceReference(BackgroundProperty, _mica ? "Brush.CardMica" : "Brush.Card");
    }

    private const int WM_SETTINGCHANGE = 0x001A;

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        // Windows switched light/dark ("ImmersiveColorSet"): follow it if the app follows Windows.
        if (msg == WM_SETTINGCHANGE && lParam != IntPtr.Zero && System.Runtime.InteropServices.Marshal.PtrToStringUni(lParam) == "ImmersiveColorSet")
        {
            Dispatcher.BeginInvoke(ThemeManager.SystemChanged);
        }
        return IntPtr.Zero;
    }
}

/// <summary>Small helper so accessible names can be set from code in one line.</summary>
internal static class AutomationPropertiesHelper
{
    public static void SetName(DependencyObject element, string name) => System.Windows.Automation.AutomationProperties.SetName(element, name);
}
