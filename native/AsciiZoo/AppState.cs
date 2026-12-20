using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace AsciiZoo;

/// <summary>Where the window was and how it looked.</summary>
public sealed class WindowPlacement
{
    public double Left { get; set; } = double.NaN;
    public double Top { get; set; } = double.NaN;
    public double Width { get; set; } = 1280;
    public double Height { get; set; } = 800;
    public bool Maximized { get; set; }
}

/// <summary>
/// Everything the app remembers, in %APPDATA%\AsciiZoo\settings.json: the window, the sidebar,
/// and the page's settings exactly as the page last reported them (kept as JSON, so settings a
/// newer page adds are remembered too without the app knowing about them).
/// </summary>
public sealed class AppState
{
    public static string Folder { get; } = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "AsciiZoo");
    public static string FilePath { get; } = Path.Combine(Folder, "settings.json");

    public WindowPlacement Window { get; set; } = new();
    public bool SidebarOpen { get; set; } = true;
    public double SidebarWidth { get; set; } = 316;
    /// <summary>The app's own look: "system" (follow Windows), "dark" or "light".</summary>
    public string Appearance { get; set; } = "system";
    /// <summary>How long a GIF export records, in seconds.</summary>
    public int GifSeconds { get; set; } = 3;
    /// <summary>The page's settings (the asciiZoo.get() shape); null until the page first reports them.</summary>
    public JsonObject? Settings { get; set; }

    private static readonly JsonSerializerOptions Json = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        NumberHandling = JsonNumberHandling.AllowNamedFloatingPointLiterals,
    };

    public static AppState Load()
    {
        try
        {
            if (File.Exists(FilePath))
            {
                var state = JsonSerializer.Deserialize<AppState>(File.ReadAllText(FilePath), Json);
                if (state != null)
                {
                    state.Window ??= new WindowPlacement();
                    if (state.Appearance is not ("system" or "dark" or "light")) state.Appearance = "system";
                    if (state.GifSeconds is < 1 or > 30) state.GifSeconds = 3;
                    return state;
                }
            }
        }
        catch (Exception)
        {
            // Unreadable or from somewhere else: start fresh rather than not start.
        }
        return new AppState();
    }

    public void Save()
    {
        try
        {
            Directory.CreateDirectory(Folder);
            var tmp = FilePath + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(this, Json));
            File.Move(tmp, FilePath, overwrite: true);
        }
        catch (Exception)
        {
            // Not remembered this time; nothing else to do about it.
        }
    }
}
