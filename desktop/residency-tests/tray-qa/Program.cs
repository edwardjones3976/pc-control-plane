using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using System.Threading;
using Forms = System.Windows.Forms;

internal static class Program
{
    private static string receipt = "";
    private static void Log(string phase, object evidence)
    {
        string line = JsonSerializer.Serialize(new { utc = DateTime.UtcNow, phase, evidence });
        Console.WriteLine(line);
        if (receipt.Length > 0) File.AppendAllText(receipt, line + Environment.NewLine);
    }
    private static bool Wait(Func<bool> condition, int milliseconds = 8000)
    {
        var watch = Stopwatch.StartNew();
        do { if (condition()) return true; Thread.Sleep(250); } while (watch.ElapsedMilliseconds < milliseconds);
        return false;
    }
    private static void Require(bool condition, string message)
    { if (!condition) throw new InvalidOperationException(message); }
    private static bool Alive(uint pid)
    {
        try { using var process = Process.GetProcessById((int)pid); return !process.HasExited; }
        catch (ArgumentException) { return false; }
    }
    private static Native.Window[] MainWindows(int pid) => Native.Windows(pid)
        .Where(w => w.Visible && w.Title == "PC Control Plane - Desktop Preview").ToArray();
    private static Native.Child[] WebViews(int pid) => Native.Descendants(pid)
        .Where(p => p.Name.Equals("msedgewebview2.exe", StringComparison.OrdinalIgnoreCase)).ToArray();
    private static void Sample(Process process, string phase)
    {
        process.Refresh();
        Log(phase, new { pid = process.Id, startUtc = process.StartTime.ToUniversalTime(),
            rssBytes = process.WorkingSet64, privateBytes = process.PrivateMemorySize64,
            windows = Native.Windows(process.Id), tray = Native.FindTray(process.Id), children = Native.Descendants(process.Id) });
    }
    private static void Open(string executable, Process owner, string phase)
    {
        using var secondary = Process.Start(new ProcessStartInfo(executable, "--offline-preview")
            { UseShellExecute = false, CreateNoWindow = true })!;
        Require(secondary.WaitForExit(6000), "Secondary process did not exit promptly.");
        Log(phase + "-secondary", new { pid = secondary.Id, secondary.ExitCode });
        Require(secondary.ExitCode == 0, "Secondary invocation failed.");
        Require(Wait(() => MainWindows(owner.Id).Length == 1 && WebViews(owner.Id).Length > 0), "Expected one WPF window and WebView children.");
        Require(Process.GetProcessesByName("PCControlPlane").Length == 1, "Unexpected duplicate desktop process.");
        Thread.Sleep(1500);
        Sample(owner, phase);
    }
    private static int Run(string executable, Process owner, uint message, out bool clean)
    {
        clean = false;
        Require(Wait(() => !owner.HasExited && Native.FindTray(owner.Id) is not null), "Tray registration unavailable.");
        Thread.Sleep(2000);
        Sample(owner, "initial-tray");
        Require(!Native.Windows(owner.Id).Any(w => w.Visible), "Tray start unexpectedly created a visible window.");
        Require(WebViews(owner.Id).Length == 0, "Tray start unexpectedly created WebView processes.");
        Open(executable, owner, "first-open");
        var oldWebViews = WebViews(owner.Id).Select(p => p.Pid).ToArray();
        var window = MainWindows(owner.Id).Single();
        Require(Native.PostMessage(new IntPtr(window.Hwnd), 0x10, IntPtr.Zero, IntPtr.Zero), "WM_CLOSE failed.");
        Require(Wait(() => MainWindows(owner.Id).Length == 0 && WebViews(owner.Id).Length == 0 && !oldWebViews.Any(Alive), 12000), "Window or WebView processes did not release after close.");
        Log("released-webview-pids", new { pids = oldWebViews, alive = oldWebViews.Where(Alive).ToArray() });
        Thread.Sleep(1500);
        Sample(owner, "closed-to-tray");
        Open(executable, owner, "reopened");
        Require(!WebViews(owner.Id).Any(p => oldWebViews.Contains(p.Pid)), "Reopen reused a previously retained WebView process.");
        var finalWebViews = WebViews(owner.Id).Select(p => p.Pid).ToArray();
        Require(Native.ExitFromTray(owner.Id, message), "Could not invoke PID-scoped Exit desktop preview menu item.");
        Require(owner.WaitForExit(8000), "Tray Exit did not end the owned process.");
        Require(owner.ExitCode == 0, "Tray Exit returned a nonzero code.");
        Require(Wait(() => !finalWebViews.Any(Alive)), "WebView descendants remain after Exit.");
        clean = true;
        Log("clean-tray-exit", new { pid = owner.Id, owner.ExitCode, remainingWindows = Native.Windows(owner.Id), remainingChildren = Native.Descendants(owner.Id) });
        return 0;
    }
    [STAThread]
    private static int Main(string[] args)
    {
        var constants = typeof(Forms.NotifyIcon).GetFields(BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public)
            .Where(f => f.IsLiteral).Select(f => new { f.Name, Value = f.GetRawConstantValue() }).ToArray();
        if (args.Length == 1 && args[0] == "--inspect") { Log("notifyicon-constants", constants); return 0; }
        if (args.Length != 2) return 2;
        receipt = Path.GetFullPath(args[1]);
        Require(!File.Exists(receipt), "Receipt already exists; no replay.");
        string executable = Path.GetFullPath(args[0]);
        Require(Process.GetProcessesByName("PCControlPlane").Length == 0, "Existing desktop process; launch held.");
        var callback = constants.FirstOrDefault(c => c.Name.Contains("TRAYMOUSEMESSAGE", StringComparison.OrdinalIgnoreCase));
        Require(callback is not null, "Installed NotifyIcon callback constant unavailable; launch held.");
        uint message = Convert.ToUInt32(callback!.Value);
        Log("preflight", new { executable, callback, existingDesktopProcesses = 0 });
        using var owner = Process.Start(new ProcessStartInfo(executable, "--offline-preview --tray")
            { UseShellExecute = false, CreateNoWindow = true })!;
        Log("launched", new { pid = owner.Id, startUtc = owner.StartTime.ToUniversalTime() });
        bool clean = false;
        try { return Run(executable, owner, message, out clean); }
        catch (Exception error) { Log("failure", new { error = error.ToString() }); return 1; }
        finally
        {
            if (!owner.HasExited)
            {
                bool invoked = false;
                try { invoked = Native.ExitFromTray(owner.Id, message); } catch { }
                if (!owner.WaitForExit(5000)) { owner.Kill(); owner.WaitForExit(5000); Log("forced-own-pid-cleanup", new { pid = owner.Id }); }
                else Log("cleanup-exit", new { pid = owner.Id, invoked, owner.ExitCode });
            }
            Log("terminal", new { pid = owner.Id, exited = owner.HasExited, clean, remainingDesktopProcesses = Process.GetProcessesByName("PCControlPlane").Select(p => p.Id).ToArray() });
        }
    }
}
