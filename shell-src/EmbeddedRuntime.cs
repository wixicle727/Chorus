using System;
using System.IO;
using System.IO.Compression;
using System.Reflection;

namespace ChorusDesktop;

/// <summary>
/// The single-file build carries the engine (a self-contained Chorus.exe) and the
/// tray helper inside this executable. The first launch unpacks them next to the
/// data folder so the rest of the shell can treat that folder exactly like a
/// checkout or a portable install.
/// </summary>
internal static class EmbeddedRuntime
{
    private const string ResourceName = "ChorusDesktop.runtime.zip";
    private const string MarkerName = ".runtime-version";
    private const string EngineName = "ChorusDesktop.exe";

    /// <summary>True when the runtime was compiled into this executable.</summary>
    public static bool IsEmbedded
    {
        get
        {
            using var stream = FindResource();
            return stream is not null;
        }
    }

    /// <summary>
    /// Unpacks the embedded runtime into <c>data\app</c> and returns that folder, or
    /// null when this build has no embedded runtime or unpacking is impossible.
    /// </summary>
    public static string? EnsureExtracted(string exeDirectory)
    {
        var target = Path.Combine(exeDirectory, "data", "app");
        var marker = Path.Combine(target, MarkerName);
        var engine = Path.Combine(target, EngineName);
        var version = Assembly.GetExecutingAssembly().GetName().Version?.ToString() ?? "0";

        if (File.Exists(engine) && MarkerVersion(marker) == version)
        {
            return target;
        }

        using var stream = FindResource();
        if (stream is null) return null;

        try
        {
            // A running engine keeps its own copy locked; replacing the folder then
            // fails and the app simply keeps using what is already there.
            if (Directory.Exists(target)) Directory.Delete(target, true);
        }
        catch
        {
            return File.Exists(engine) ? target : null;
        }

        try
        {
            Directory.CreateDirectory(target);
            using var archive = new ZipArchive(stream, ZipArchiveMode.Read);
            archive.ExtractToDirectory(target, overwriteFiles: true);
            File.WriteAllText(marker, version);
            return target;
        }
        catch
        {
            return File.Exists(engine) ? target : null;
        }
    }

    private static string? MarkerVersion(string marker)
    {
        try
        {
            return File.Exists(marker) ? File.ReadAllText(marker).Trim() : null;
        }
        catch
        {
            return null;
        }
    }

    private static Stream? FindResource()
    {
        return Assembly.GetExecutingAssembly().GetManifestResourceStream(ResourceName);
    }
}
