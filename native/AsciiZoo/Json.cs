using System.Text.Json.Nodes;

namespace AsciiZoo;

/// <summary>Small JSON helpers for talking to the page.</summary>
public static class Json
{
    /// <summary>The same setting value? Numbers compare as numbers (1 and 1.0 are the same).</summary>
    public static bool Same(JsonNode? a, JsonNode? b)
    {
        if (a is null || b is null) return a is null && b is null;
        if (a is JsonValue va && b is JsonValue vb)
        {
            if (va.TryGetValue(out double da) && vb.TryGetValue(out double db)) return da == db;
            if (va.TryGetValue(out string? sa) && vb.TryGetValue(out string? sb)) return sa == sb;
            if (va.TryGetValue(out bool ba) && vb.TryGetValue(out bool bb)) return ba == bb;
        }
        return JsonNode.DeepEquals(a, b);
    }

    /// <summary>The bytes of a data: URL (base64 or percent-encoded); null if it isn't one.</summary>
    public static byte[]? DecodeDataUrl(string? url)
    {
        if (url == null || !url.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) return null;
        var comma = url.IndexOf(',');
        if (comma < 0) return null;
        var header = url[5..comma];
        var data = url[(comma + 1)..];
        try
        {
            return header.EndsWith(";base64", StringComparison.OrdinalIgnoreCase)
                ? Convert.FromBase64String(data)
                : System.Text.Encoding.UTF8.GetBytes(Uri.UnescapeDataString(data));
        }
        catch (FormatException)
        {
            return null;
        }
    }
}
