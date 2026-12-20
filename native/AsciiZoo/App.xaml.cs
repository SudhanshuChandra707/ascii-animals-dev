using System.IO;
using System.Windows;

namespace AsciiZoo;

public partial class App : Application
{
    /// <summary>A page to show instead of the built-in wallpaper (Debug builds: <c>--page path</c>).</summary>
    public static string? PageOverride { get; private set; }

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
#if DEBUG
        for (var i = 0; i < e.Args.Length - 1; i++)
        {
            if (e.Args[i] == "--page") PageOverride = Path.GetFullPath(e.Args[i + 1]);
        }
#endif
        var state = AppState.Load();
        ThemeManager.Apply(state.Appearance);
        var window = new MainWindow(state);
        MainWindow = window;
        window.Show();
    }
}
