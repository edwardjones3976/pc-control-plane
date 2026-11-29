using System;
using System.IO;

internal enum ResidencyState { Off, Owned, Conflict }

// The persisted exact command is an ownership receipt, not an enabled-state claim.
internal static class ResidencyPolicy
{
    internal const string RunName = "PCControlPlane.DesktopPreview";
    internal const string DisabledReason = "Startup and desktop shortcut changes are unavailable in this preview. " +
        "Race-safe native persistence operations have not been qualified. Existing entries are left unchanged.";
    internal static string Command(string executable, bool offline, bool tray = true)
    {
        if (string.IsNullOrWhiteSpace(executable) || executable.IndexOfAny(['\"', '\r', '\n', '\0']) >= 0 ||
            !Path.IsPathFullyQualified(executable) || executable.StartsWith(@"\\", StringComparison.Ordinal) ||
            !string.Equals(Path.GetExtension(executable), ".exe", StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(Path.GetFullPath(executable), executable, StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("An absolute, normalized local executable path is required.");
        string command = $"\"{executable}\"" + (offline ? " --offline-preview" : "") + (tray ? " --tray" : "");
        if (command.Length > 260) throw new ArgumentException("The Windows Run command exceeds 260 characters.");
        return command;
    }

    internal static ResidencyState State(string? actual, string? receipt) => actual is null
        ? ResidencyState.Off : receipt is not null && actual == receipt ? ResidencyState.Owned : ResidencyState.Conflict;

    internal static void Change(bool enable, string command, Func<string?> readRun, Func<string?> readReceipt,
        Action<string> writeRun, Action<string> writeReceipt, Action deleteRun, Action deleteReceipt)
        => throw new NotSupportedException(DisabledReason);
}
