#if DESKTOP_RESIDENCY_TESTS
using System;
using System.IO;

internal static class ResidencyTests
{
    private static int checks;
    private static void Check(bool condition, string name)
    {
        if (!condition) throw new Exception(name);
        checks++;
    }
    private static void Reject(Action action, string name)
    {
        try { action(); }
        catch (Exception error) when (error is ArgumentException or IOException or InvalidOperationException)
        { checks++; return; }
        throw new Exception("Expected refusal: " + name);
    }
    private static void Disabled(Action action)
    {
        try { action(); }
        catch (NotSupportedException error)
        {
            Check(error.Message == ResidencyPolicy.DisabledReason, "Explicit fail-closed reason");
            return;
        }
        throw new Exception("A persistence mutation entry point did not refuse.");
    }

    [STAThread]
    private static void Main()
    {
        string exe = @"C:\Program Files\PC Control Plane Preview\PCControlPlane.exe";
        string command = ResidencyPolicy.Command(exe, true);
        Check(command == "\"" + exe + "\" --offline-preview --tray", "Quoted offline tray command");
        Check(ResidencyPolicy.Command(exe, false) == "\"" + exe + "\" --tray", "Online tray command");
        Check(ResidencyPolicy.Command(exe, true, false) == "\"" + exe + "\" --offline-preview", "Shortcut opens UI");
        foreach (string invalid in new[] { "PCControlPlane.exe", @"C:relative.exe", @"\\host\share\PCControlPlane.exe",
            exe + "\" --other", "C:\\bad\nname.exe", "C:\\bad\rname.exe", "C:\\bad\0name.exe", @"C:\file.cmd",
            @"C:\x\..\PCControlPlane.exe", "C:\\" + new string('x', 260) + ".exe" })
            Reject(() => ResidencyPolicy.Command(invalid, false), "Invalid executable path");
        Check(ResidencyPolicy.State(null, command) == ResidencyState.Off, "Absent value snapshot");
        Check(ResidencyPolicy.State(command, command) == ResidencyState.Owned, "Receipt match snapshot");
        Check(ResidencyPolicy.State("replacement", command) == ResidencyState.Conflict, "Changed value snapshot");
        foreach (string? original in new string?[] { null, command, "foreign", "concurrent replacement" })
        {
            string? run = original;
            int callbacks = 0;
            foreach (bool enable in new[] { true, false })
            {
                Disabled(() => ResidencyPolicy.Change(enable, command,
                    () => { callbacks++; return run; }, () => { callbacks++; return command; },
                    value => { callbacks++; run = value; }, _ => callbacks++,
                    () => { callbacks++; run = null; }, () => callbacks++));
                Check(callbacks == 0 && run == original, "Refusal precedes every read/write/delete callback");
            }
        }
        foreach (bool offline in new[] { true, false })
        {
            Disabled(() => DesktopResidency.SetStartup(true, offline));
            Disabled(() => DesktopResidency.SetStartup(false, offline));
            Disabled(() => DesktopShortcut.Create(offline));
        }
        Disabled(DesktopShortcut.Remove);
        using var menu = new System.Windows.Forms.ContextMenuStrip();
        ResidencyMenu.Attach(menu, true);
        Check(!menu.Items[1].Enabled && menu.Items[1].Text!.Contains("unavailable"), "Startup command disabled and labeled");
        Check(!menu.Items[2].Enabled && menu.Items[2].Text!.Contains("unavailable"), "Shortcut command disabled and labeled");
        Check(menu.Items[3].Enabled && menu.Items[3].Text == "Registration details", "Read-only details retained");
        Check(ResidencyPolicy.Command(@"C:\App & Tools\PCControlPlane.exe", false) ==
            "\"C:\\App & Tools\\PCControlPlane.exe\" --tray", "Shell metacharacters remain inside quoted executable");
        Check(DesktopShortcut.Owns(@"C:\Desktop\PCP.lnk", @"c:\desktop\pcp.lnk", "hash", "hash"), "Owned shortcut");
        Check(!DesktopShortcut.Owns("a", "a", "new", "old"), "Edited shortcut protected");
        Check(!DesktopShortcut.Owns("a", "b", "hash", "hash"), "Different shortcut protected");
        Check(!DesktopShortcut.Owns("a", null, "hash", null), "Missing receipt protected");
        using var icon = AppEmblem.Tray();
        Check(icon.Width == 32 && icon.Height == 32, "Embedded tray emblem");
        var frame = AppEmblem.Window();
        Check(frame.PixelWidth >= 16 && frame.IsFrozen, "Embedded WPF emblem");
        Console.WriteLine($"PASS: {checks} isolated residency checks; no startup, Desktop, service or engine mutations.");
    }
}
#endif
