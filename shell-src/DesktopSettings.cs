using System;
using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace ChorusDesktop;

/// <summary>Window geometry the shell remembers between runs.</summary>
public sealed class DesktopSettings
{
    /// <summary>Last window width in device-independent pixels (height follows 16:9).</summary>
    [JsonPropertyName("windowWidth")]
    public double WindowWidth { get; set; }

    /// <summary>Last window height; kept for reference, the width is what is restored.</summary>
    [JsonPropertyName("windowHeight")]
    public double WindowHeight { get; set; }

    private static readonly JsonSerializerOptions Format = new() { WriteIndented = true };

    /// <summary>Reads desktop.json from the data folder, falling back to defaults.</summary>
    public static DesktopSettings Load(string dataDirectory)
    {
        try
        {
            var path = PathFor(dataDirectory);
            if (!File.Exists(path)) return new DesktopSettings();
            var json = File.ReadAllText(path);
            return JsonSerializer.Deserialize<DesktopSettings>(json) ?? new DesktopSettings();
        }
        catch
        {
            return new DesktopSettings();
        }
    }

    public void Save(string dataDirectory)
    {
        try
        {
            var path = PathFor(dataDirectory);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, JsonSerializer.Serialize(this, Format));
        }
        catch
        {
            // Losing a remembered size must never break the app.
        }
    }

    private static string PathFor(string dataDirectory) =>
        Path.Combine(dataDirectory, "desktop.json");
}

