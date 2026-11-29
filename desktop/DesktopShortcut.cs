using System;
using System.IO;
using System.Security.Cryptography;

internal static class DesktopShortcut
{
    private static string Location => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
        "PC Control Plane Preview.lnk");
    private static string Digest(string path) => Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(path)));
    internal static bool Owns(string path, string? recordedPath, string hash, string? recordedHash) =>
        string.Equals(path, recordedPath, StringComparison.OrdinalIgnoreCase) && hash == recordedHash;

    internal static ResidencyState State()
    {
        if (!File.Exists(Location)) return ResidencyState.Off;
        return Owns(Location, DesktopResidency.Read(DesktopResidency.OwnerKey, "ShortcutPath"), Digest(Location),
            DesktopResidency.Read(DesktopResidency.OwnerKey, "ShortcutHash")) ? ResidencyState.Owned : ResidencyState.Conflict;
    }

    internal static void Create(bool offline) => throw new NotSupportedException(ResidencyPolicy.DisabledReason);

    internal static void Remove() => throw new NotSupportedException(ResidencyPolicy.DisabledReason);
}
