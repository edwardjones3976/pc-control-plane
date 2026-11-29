using System;
using System.IO;
using Microsoft.Win32;

internal static class DesktopResidency
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    internal const string OwnerKey = @"Software\PCControlPlane\DesktopResidency";
    private const string ReceiptName = "RunCommand";
    internal static string Executable()
    {
        var executable = Environment.ProcessPath ?? throw new IOException("Executable path unavailable.");
        _ = ResidencyPolicy.Command(executable, false);
        if (!string.Equals(Path.GetFileName(executable), "PCControlPlane.exe", StringComparison.OrdinalIgnoreCase) ||
            !File.Exists(Path.Combine(AppContext.BaseDirectory, "PCControlPlane.dll")) ||
            !File.Exists(Path.Combine(AppContext.BaseDirectory, "public", "index.html")))
            throw new IOException("Use a complete PCControlPlane.exe candidate with its DLL and public assets.");
        return executable;
    }

    internal static string? Read(string key, string name)
    {
        using var registry = Registry.CurrentUser.OpenSubKey(key);
        var value = registry?.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
        if (value is not null && value is not string) throw new IOException("Unexpected registry value type; left unchanged.");
        return value as string;
    }

    internal static (ResidencyState State, string? Command) ReadStartup()
    {
        var command = Read(RunKey, ResidencyPolicy.RunName);
        return (ResidencyPolicy.State(command, Read(OwnerKey, ReceiptName)), command);
    }

    internal static void SetStartup(bool enabled, bool offline) => throw new NotSupportedException(ResidencyPolicy.DisabledReason);
}
