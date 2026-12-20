using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using Microsoft.Win32;

namespace AsciiZoo;

/// <summary>
/// The app's light or dark look: follows Windows' "app mode" setting (dark if it can't tell),
/// unless the sidebar's Appearance choice says otherwise. Also asks DWM for a matching title bar
/// and, on Windows 11, the Mica backdrop.
/// </summary>
public static class ThemeManager
{
    public static bool IsDark { get; private set; } = true;
    public static event Action? Changed;

    private static string _appearance = "system";

    /// <summary>Windows' own app setting: true when apps should be dark.</summary>
    public static bool SystemPrefersDark()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            if (key?.GetValue("AppsUseLightTheme") is int light) return light == 0;
        }
        catch (Exception)
        {
            // No access: dark, the default.
        }
        return true;
    }

    public static void Apply(string appearance)
    {
        _appearance = appearance;
        var dark = appearance switch { "dark" => true, "light" => false, _ => SystemPrefersDark() };
        var dicts = Application.Current.Resources.MergedDictionaries;
        var uri = new Uri(dark ? "Themes/Dark.xaml" : "Themes/Light.xaml", UriKind.Relative);
        if (dicts.Count > 0 && dicts[0].Source == uri && dark == IsDark) return;
        dicts[0] = new ResourceDictionary { Source = uri };
        IsDark = dark;
        Changed?.Invoke();
    }

    /// <summary>Windows changed its colours: re-check if the app follows them.</summary>
    public static void SystemChanged()
    {
        if (_appearance == "system") Apply("system");
    }

    // ── DWM: dark title bar and Mica ──

    private const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
    private const int DWMWA_SYSTEMBACKDROP_TYPE = 38;
    private const int DWMSBT_MAINWINDOW = 2; // Mica

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

    [DllImport("dwmapi.dll")]
    private static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref Margins margins);

    [StructLayout(LayoutKind.Sequential)]
    private struct Margins { public int Left, Right, Top, Bottom; }

    /// <summary>Mica needs Windows 11 22H2 (build 22621) or later.</summary>
    public static bool MicaSupported => Environment.OSVersion.Version.Build >= 22621;

    /// <summary>Title bar colours to match; returns true if Mica is now behind the window.</summary>
    public static bool StyleWindow(Window window, bool wantMica)
    {
        var hwnd = new WindowInteropHelper(window).Handle;
        if (hwnd == IntPtr.Zero) return false;
        var dark = IsDark ? 1 : 0;
        DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, ref dark, sizeof(int));
        if (!wantMica || !MicaSupported) return false;
        try
        {
            // The window's own background must be see-through for the backdrop to show.
            var source = HwndSource.FromHwnd(hwnd);
            if (source?.CompositionTarget != null) source.CompositionTarget.BackgroundColor = Colors.Transparent;
            var margins = new Margins { Left = -1, Right = -1, Top = -1, Bottom = -1 };
            DwmExtendFrameIntoClientArea(hwnd, ref margins);
            var backdrop = DWMSBT_MAINWINDOW;
            return DwmSetWindowAttribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, ref backdrop, sizeof(int)) == 0;
        }
        catch (Exception)
        {
            return false;
        }
    }
}
