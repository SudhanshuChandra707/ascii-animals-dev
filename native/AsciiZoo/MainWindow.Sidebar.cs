using System.Globalization;
using System.IO;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;
using Microsoft.Win32;

namespace AsciiZoo;

/// <summary>
/// The sidebar: sections like the phone app's menu (Show, Look, Movement, Performance, Sound,
/// Export), built from the page's <c>asciiZoo.choices()</c> so new scenes and animals show up
/// by themselves. A control changes a setting with <c>asciiZoo.apply({ key: value })</c>; the
/// controls then follow the settings the page reports, so they never drift from the picture.
/// </summary>
public partial class MainWindow
{
    private sealed record Chip(RadioButton Button, JsonNode Value);
    private sealed record SliderRow(Slider Slider, TextBlock Readout, Func<double, string> Format);

    private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    private static readonly int[] GifChoices = [2, 3, 5, 10];

    private readonly List<Border> _cards = new();
    private readonly Dictionary<string, List<Chip>> _chips = new();
    private readonly Dictionary<string, SliderRow> _sliders = new();
    private readonly StackPanel _settingsPanel = new();
    private CheckBox? _soundSwitch;
    private TextBlock? _statsText;
    private TextBlock? _exportStatus;
    private readonly List<Button> _exportButtons = new();
    private DispatcherTimer? _statsTimer;
    private JsonObject? _defaults;
    private string? _choicesJson;
    private bool _syncing;

    // â”€â”€ building â”€â”€

    /// <summary>What's there before (and without) the page: the app's own options.</summary>
    private void BuildStaticSections()
    {
        Sections.Children.Add(_settingsPanel);
        var appearance = ChipRow("Sidebar look", null,
            [(JsonValue.Create("system"), "Windows setting"), (JsonValue.Create("dark"), "Dark"), (JsonValue.Create("light"), "Light")],
            v =>
            {
                _state.Appearance = (string)v!;
                ThemeManager.Apply(_state.Appearance);
                ScheduleSave();
            }, groupName: "appearance");
        _syncing = true;
        foreach (var chip in appearance.chips) chip.Button.IsChecked = (string)chip.Value! == _state.Appearance;
        _syncing = false;
        var where = Caption($"Settings are kept in {AppState.FilePath}");
        where.Margin = new Thickness(0, 4, 0, 0);
        where.TextWrapping = TextWrapping.Wrap;
        var keys = Caption("Ctrl+B  sidebar\nCtrl+N  next scene or animal\nF11  full screen (Esc leaves it)");
        keys.Margin = new Thickness(0, 6, 0, 0);
        Sections.Children.Add(Card("App", appearance.row, where, keys));
        OnThemeChanged();
    }

    /// <summary>The page's options, from choices(); rebuilt only when they change.</summary>
    private void BuildSettingsSections(JsonObject choices)
    {
        var json = choices.ToJsonString();
        if (json == _choicesJson) return;
        _choicesJson = json;
        _chips.Clear();
        _sliders.Clear();
        foreach (var card in _settingsPanel.Children.OfType<Border>()) _cards.Remove(card);
        _settingsPanel.Children.Clear();
        _exportButtons.Clear();
        _defaults = choices["defaults"] as JsonObject;

        var shows = Options(choices["shows"]);
        var cycleShows = shows.Where(s => s.group == "cycle").Select(s => (s.value, s.label)).ToList();
        var sceneShows = shows.Where(s => s.group == "scene").Select(s => (s.value, s.label)).ToList();
        var animalShows = shows.Where(s => s.group == "animal").Select(s => (s.value, s.label)).ToList();
        var limits = choices["limits"] as JsonObject ?? new JsonObject();

        // Show
        var showRows = new List<UIElement>();
        if (cycleShows.Count > 0) showRows.Add(ChipRow("Cycle", "show", cycleShows, groupName: "show").row);
        if (sceneShows.Count > 0) showRows.Add(ChipRow("Or one scene", "show", sceneShows, groupName: "show").row);
        if (animalShows.Count > 0) showRows.Add(ChipRow("Or one animal", "show", animalShows, groupName: "show").row);
        var cycles = Numbers(choices["cycleChoices"]).Select(m => ((JsonNode)JsonValue.Create(m), MinutesLabel(m))).ToList();
        if (cycles.Count > 0) showRows.Add(ChipRow("Change every (when cycling)", "cycle", cycles).row);
        var next = new Button { Content = "Next  \u203A", HorizontalAlignment = HorizontalAlignment.Left, ToolTip = "Ctrl+N" };
        AutomationProperties.SetName(next, "Next scene or animal");
        next.Click += Next_Click;
        showRows.Add(next);
        _settingsPanel.Children.Add(Card("Show", [.. showRows]));

        // Look
        var lookRows = new List<UIElement>
        {
            ChipRow("Theme", "theme", Labelled(choices["themes"])).row,
            ChipRow("Weather", "weather", Labelled(choices["weathers"])).row,
            ChipRow("Mood", "mood", Labelled(choices["moods"])).row,
        };
        var reroll = new Button { Content = "\u2684  Re-roll", HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 0, 0, 12), ToolTip = "A new random mood (Surprise me)" };
        AutomationProperties.SetName(reroll, "Re-roll the surprise mood");
        reroll.Click += (_, _) => Send("mood", JsonValue.Create("dice"));
        lookRows.Add(reroll);
        lookRows.Add(SliderBlock("ASCII detail", "detail", Limits(limits, "detail", 0.7, 1.8), 0.05, v => v.ToString("0.00", Inv)));
        lookRows.Add(ChipRow("Glyphs", "glyphs", Labelled(choices["glyphs"])).row);
        lookRows.Add(ChipRow("Drawing", "renderer", Labelled(choices["renderers"])).row);
        var reload = Caption("Changing the drawing reloads the picture.");
        reload.Margin = new Thickness(0, -2, 0, 0);
        lookRows.Add(reload);
        _settingsPanel.Children.Add(Card("Look", [.. lookRows]));

        // Movement
        Func<double, string> times = v => "\u00D7" + v.ToString("0.00", Inv);
        _settingsPanel.Children.Add(Card("Movement",
            SliderBlock("How many", "density", Limits(limits, "density", 0.3, 3), 0.05, times),
            SliderBlock("Speed", "speed", Limits(limits, "speed", 0.3, 2.5), 0.05, times),
            SliderBlock("Size", "size", Limits(limits, "size", 0.5, 2), 0.05, times),
            ChipRow("The mouse pointer", "pointer", Labelled(choices["pointers"])).row));

        // Performance
        var fps = Numbers(choices["fpsChoices"]).Select(f => ((JsonNode)JsonValue.Create(f), f == 0 ? "Max" : f.ToString(Inv))).ToList();
        _statsText = new TextBlock { Style = (Style)FindResource("Text.Value"), Text = "\u2013 fps", Margin = new Thickness(0, 2, 0, 0), TextWrapping = TextWrapping.Wrap };
        AutomationProperties.SetName(_statsText, "Frames a second, measured");
        AutomationProperties.SetLiveSetting(_statsText, AutomationLiveSetting.Off);
        _settingsPanel.Children.Add(Card("Performance",
            ChipRow("Frames a second (cap)", "fps", fps).row,
            Label("Now"), _statsText));

        // Sound
        _soundSwitch = new CheckBox { Style = (Style)FindResource("Switch"), Content = "Sound", Margin = new Thickness(0, 0, 0, 14) };
        AutomationProperties.SetName(_soundSwitch, "Sound");
        _soundSwitch.Checked += (_, _) => Send("sound", JsonValue.Create(true));
        _soundSwitch.Unchecked += (_, _) => Send("sound", JsonValue.Create(false));
        _settingsPanel.Children.Add(Card("Sound", _soundSwitch,
            SliderBlock("Volume", "volume", Limits(limits, "volume", 0, 1), 0.01, v => Math.Round(v * 100).ToString(Inv) + "%")));

        // Export
        var png = ExportButton("Save PNG\u2026", "Save the picture as a PNG image", SavePngAsync);
        var gifSeconds = ChipRow("GIF length", null,
            GifChoices.Select(s => ((JsonNode)JsonValue.Create(s), $"{s} s")).ToList(),
            v =>
            {
                _state.GifSeconds = (int)v!;
                ScheduleSave();
            }, groupName: "gifSeconds");
        _syncing = true;
        foreach (var chip in gifSeconds.chips) chip.Button.IsChecked = (int)chip.Value! == _state.GifSeconds;
        _syncing = false;
        var gif = ExportButton("Save GIF\u2026", "Record an animated GIF and save it", SaveGifAsync);
        var copy = ExportButton("Copy ASCII", "Copy the picture as text to the clipboard", CopyTextAsync);
        var buttons = new WrapPanel { Margin = new Thickness(0, 2, 0, 0) };
        foreach (var b in new[] { png, gif, copy })
        {
            b.Margin = new Thickness(0, 0, 8, 8);
            buttons.Children.Add(b);
        }
        _exportStatus = Caption("");
        AutomationProperties.SetLiveSetting(_exportStatus, AutomationLiveSetting.Polite);
        _settingsPanel.Children.Add(Card("Export", gifSeconds.row, buttons, _exportStatus));

        // Reset all
        var reset = new Button { Content = "Reset all", HorizontalAlignment = HorizontalAlignment.Stretch, Margin = new Thickness(0, 0, 0, 10) };
        AutomationProperties.SetName(reset, "Reset all settings to their defaults");
        reset.Click += (_, _) =>
        {
            if (_defaults != null) _page.Apply((JsonObject)_defaults.DeepClone());
        };
        _settingsPanel.Children.Add(reset);

        OnThemeChanged();
        UpdateStatsTimer();
    }

    private Border Card(string title, params UIElement[] rows)
    {
        var panel = new StackPanel();
        var header = new TextBlock { Text = title, Style = (Style)FindResource("Text.Section") };
        panel.Children.Add(header);
        foreach (var r in rows) panel.Children.Add(r);
        var card = new Border { Style = (Style)FindResource("Card"), Child = panel };
        AutomationProperties.SetName(card, title);
        _cards.Add(card);
        return card;
    }

    private TextBlock Label(string text) => new() { Text = text, Style = (Style)FindResource("Text.Label") };
    private TextBlock Caption(string text) => new() { Text = text, Style = (Style)FindResource("Text.Caption") };

    /// <summary>
    /// A labelled row of chips. With a key, a chip sends apply({key: value}) and follows that
    /// setting; without one, <paramref name="onPick"/> handles it (the app's own options).
    /// </summary>
    private (StackPanel row, List<Chip> chips) ChipRow(string label, string? key, IList<(JsonNode value, string text)> options,
        Action<JsonNode>? onPick = null, string? groupName = null)
    {
        var row = new StackPanel { Margin = new Thickness(0, 0, 0, 8) };
        row.Children.Add(Label(label));
        var wrap = new WrapPanel();
        KeyboardNavigation.SetDirectionalNavigation(wrap, KeyboardNavigationMode.Cycle);
        AutomationProperties.SetName(wrap, label);
        var chips = new List<Chip>();
        var group = groupName ?? key ?? label;
        foreach (var (value, text) in options)
        {
            var rb = new RadioButton { Content = text, GroupName = group, Style = (Style)FindResource("Chip") };
            AutomationProperties.SetName(rb, $"{label}: {text}");
            var v = value;
            // Checked rather than Click: also fires for the keyboard (Space) and for UI Automation.
            rb.Checked += (_, _) =>
            {
                if (_syncing) return;
                if (key != null) Send(key, v.DeepClone());
                else onPick?.Invoke(v);
            };
            wrap.Children.Add(rb);
            chips.Add(new Chip(rb, v));
        }
        row.Children.Add(wrap);
        if (key != null)
        {
            if (!_chips.TryGetValue(key, out var list)) _chips[key] = list = new List<Chip>();
            list.AddRange(chips);
        }
        return (row, chips);
    }

    /// <summary>A labelled slider with its value; double-click puts it back to the default.</summary>
    private StackPanel SliderBlock(string label, string key, (double lo, double hi) range, double step, Func<double, string> format)
    {
        var block = new StackPanel { Margin = new Thickness(0, 0, 0, 10) };
        var head = new DockPanel { LastChildFill = true, Margin = new Thickness(0, 0, 0, 2) };
        var readout = new TextBlock { Style = (Style)FindResource("Text.Value"), VerticalAlignment = VerticalAlignment.Center, Text = format(range.lo) };
        DockPanel.SetDock(readout, Dock.Right);
        head.Children.Add(readout);
        var name = Label(label);
        name.Margin = new Thickness(0);
        head.Children.Add(name);
        var slider = new Slider
        {
            Minimum = range.lo, Maximum = range.hi, SmallChange = step, LargeChange = step * 4,
            TickFrequency = step, IsSnapToTickEnabled = true, Value = range.lo,
            ToolTip = "Double-click to reset",
        };
        AutomationProperties.SetName(slider, label);
        AutomationProperties.SetHelpText(slider, "Double-click to reset to the default");
        slider.ValueChanged += (_, e) =>
        {
            readout.Text = format(e.NewValue);
            if (!_syncing) Send(key, JsonValue.Create(Math.Round(e.NewValue, 2)));
        };
        void Reset()
        {
            if (_defaults?[key] is JsonValue d && d.TryGetValue(out double v)) slider.Value = v;
        }
        slider.MouseDoubleClick += (_, _) => Reset();
        readout.MouseLeftButtonDown += (_, e) =>
        {
            if (e.ClickCount == 2) Reset();
        };
        block.Children.Add(head);
        block.Children.Add(slider);
        _sliders[key] = new SliderRow(slider, readout, format);
        return block;
    }

    private Button ExportButton(string text, string name, Func<Task> run)
    {
        var b = new Button { Content = text, Style = (Style)FindResource("Button.Accent") };
        AutomationProperties.SetName(b, name);
        b.Click += async (_, _) =>
        {
            foreach (var x in _exportButtons) x.IsEnabled = false;
            try
            {
                PageBridge.Log($"export: {name}");
                await run();
                PageBridge.Log($"export done: {_exportStatus?.Text}");
            }
            catch (Exception ex)
            {
                PageBridge.Log($"export failed: {ex}");
                SetExportStatus($"Didn't work: {ex.Message}");
            }
            finally
            {
                foreach (var x in _exportButtons) x.IsEnabled = true;
            }
        };
        _exportButtons.Add(b);
        return b;
    }

    // â”€â”€ sending and following â”€â”€

    private void Send(string key, JsonNode? value)
    {
        if (_syncing) return;
        _page.Apply(new JsonObject { [key] = value });
    }

    /// <summary>The controls follow the page's settings (without sending anything back).</summary>
    private void Sync(JsonObject settings)
    {
        _syncing = true;
        try
        {
            foreach (var (key, chips) in _chips)
            {
                var current = settings[key];
                foreach (var chip in chips) chip.Button.IsChecked = Json.Same(chip.Value, current);
            }
            foreach (var (key, row) in _sliders)
            {
                if (settings[key] is not JsonValue jv || !jv.TryGetValue(out double v)) continue;
                // Not while it's being dragged: the user's hand wins until it lets go.
                if (row.Slider.IsMouseCaptureWithin) continue;
                row.Slider.Value = v;
                row.Readout.Text = row.Format(row.Slider.Value);
            }
            if (_soundSwitch != null && settings["sound"] is JsonValue s && s.TryGetValue(out bool on)) _soundSwitch.IsChecked = on;
        }
        finally
        {
            _syncing = false;
        }
    }

    private void SetSettingsEnabled(bool on)
    {
        _settingsPanel.IsEnabled = on;
        _settingsPanel.Opacity = on ? 1 : 0.55;
        NextButton.IsEnabled = on;
        UpdateStatsTimer();
    }

    // â”€â”€ performance readout, about once a second while it can be seen â”€â”€

    private void UpdateStatsTimer()
    {
        if (_statsTimer == null)
        {
            _statsTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
            _statsTimer.Tick += async (_, _) => await RefreshStatsAsync();
        }
        var visible = _page?.IsReady == true && _statsText != null && _state.SidebarOpen && !_fullScreen && WindowState != WindowState.Minimized;
        if (visible && !_statsTimer.IsEnabled) _statsTimer.Start();
        else if (!visible) _statsTimer.Stop();
    }

    private bool _statsBusy;

    private async Task RefreshStatsAsync()
    {
        if (_statsBusy || _statsText == null || !_page.IsReady) return;
        _statsBusy = true;
        try
        {
            if (await _page.CallAsync("asciiZoo.stats()", TimeSpan.FromSeconds(3)) is JsonObject st)
            {
                var fps = (double?)st["fps"] ?? 0;
                var ms = (double?)st["frameMs"] ?? 0;
                var detail = (double?)st["detail"] ?? 0;
                _statsText.Text = string.Format(Inv, "{0:0} fps \u00B7 {1:0.0} ms/frame \u00B7 detail {2:0.00}", fps, ms, detail);
            }
        }
        catch (Exception)
        {
            // Reloading or busy: the next tick tries again.
        }
        finally
        {
            _statsBusy = false;
            UpdateStatsTimer();
        }
    }

    // â”€â”€ export â”€â”€

    private void SetExportStatus(string text)
    {
        if (_exportStatus != null) _exportStatus.Text = text;
    }

    private static string Stamp() => DateTime.Now.ToString("yyyyMMdd-HHmmss", Inv);

    private async Task SavePngAsync()
    {
        SetExportStatus("Taking the picture\u2026");
        var url = (string?)await _page.CallAsync("asciiZoo.exportPNG()", TimeSpan.FromSeconds(30));
        SaveDataUrl(url, $"ascii-zoo-{Stamp()}.png", "PNG image (*.png)|*.png");
    }

    private async Task SaveGifAsync()
    {
        var seconds = _state.GifSeconds;
        SetExportStatus($"Recording {seconds} s\u2026");
        var url = (string?)await _page.CallAsync($"asciiZoo.exportGIF({seconds})", TimeSpan.FromSeconds(seconds + 90));
        SaveDataUrl(url, $"ascii-zoo-{Stamp()}.gif", "GIF animation (*.gif)|*.gif");
    }

    private void SaveDataUrl(string? url, string fileName, string filter)
    {
        var bytes = Json.DecodeDataUrl(url);
        if (bytes == null || bytes.Length == 0)
        {
            SetExportStatus("The page returned no picture.");
            return;
        }
        var dialog = new SaveFileDialog
        {
            FileName = fileName,
            Filter = filter,
            AddExtension = true,
            InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyPictures),
        };
        if (dialog.ShowDialog(this) != true)
        {
            SetExportStatus("");
            return;
        }
        File.WriteAllBytes(dialog.FileName, bytes);
        SetExportStatus($"Saved {Path.GetFileName(dialog.FileName)} ({bytes.Length / 1024.0:0.#} KB)");
    }

    private async Task CopyTextAsync()
    {
        var text = (string?)await _page.CallAsync("asciiZoo.exportText()");
        if (string.IsNullOrEmpty(text))
        {
            SetExportStatus("The page returned no text.");
            return;
        }
        // The clipboard can be briefly locked by another app: try a few times.
        for (var i = 0; ; i++)
        {
            try
            {
                Clipboard.SetText(text);
                break;
            }
            catch (System.Runtime.InteropServices.COMException) when (i < 5)
            {
                await Task.Delay(60);
            }
        }
        var lines = text.Split('\n').Length;
        SetExportStatus($"Copied {lines} lines of ASCII to the clipboard.");
    }

    // â”€â”€ reading choices() â”€â”€

    private static List<(JsonNode value, string label, string group)> Options(JsonNode? node) =>
        node is JsonArray arr
            ? arr.OfType<JsonObject>()
                .Where(o => o["value"] != null)
                .Select(o => (o["value"]!.DeepClone(), (string?)o["label"] ?? o["value"]!.ToString(), (string?)o["group"] ?? ""))
                .ToList()
            : new();

    private static List<(JsonNode value, string text)> Labelled(JsonNode? node) =>
        Options(node).Select(o => (o.value, o.label)).ToList();

    private static List<double> Numbers(JsonNode? node) =>
        node is JsonArray arr
            ? arr.OfType<JsonValue>().Select(v => v.TryGetValue(out double d) ? d : double.NaN).Where(double.IsFinite).ToList()
            : new();

    private static (double lo, double hi) Limits(JsonObject limits, string key, double lo, double hi)
    {
        if (limits[key] is JsonArray { Count: 2 } a && a[0] is JsonValue l && a[1] is JsonValue h &&
            l.TryGetValue(out double x) && h.TryGetValue(out double y) && y > x)
            return (x, y);
        return (lo, hi);
    }

    private static string MinutesLabel(double m) =>
        m == 0 ? "Never" : m == 60 ? "1 hour" : m > 60 && m % 60 == 0 ? $"{m / 60:0} hours" : $"{m.ToString("0.#", Inv)} min";
}
