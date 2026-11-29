using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

internal static class Native
{
    internal delegate bool EnumProc(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr data);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int count);
    [DllImport("user32.dll")] internal static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wparam, IntPtr lparam);
    [DllImport("shell32.dll")] private static extern int Shell_NotifyIconGetRect(ref IconId id, out Rect rect);
    [StructLayout(LayoutKind.Sequential)] private struct IconId { public uint Size; public IntPtr Hwnd; public uint Id; public Guid Guid; }
    [StructLayout(LayoutKind.Sequential)] internal struct Rect { public int Left, Top, Right, Bottom; }
    internal sealed record Window(long Hwnd, string Title, string Class, bool Visible);
    internal sealed record Tray(long Hwnd, uint Id, int Left, int Top, int Right, int Bottom);
    internal static Window[] Windows(int pid)
    {
        var result = new List<Window>();
        EnumWindows((hwnd, _) =>
        {
            GetWindowThreadProcessId(hwnd, out var owner);
            if (owner == pid)
            {
                var title = new StringBuilder(512); var kind = new StringBuilder(256);
                GetWindowText(hwnd, title, title.Capacity); GetClassName(hwnd, kind, kind.Capacity);
                result.Add(new(hwnd.ToInt64(), title.ToString(), kind.ToString(), IsWindowVisible(hwnd)));
            }
            return true;
        }, IntPtr.Zero);
        return result.ToArray();
    }
    internal static bool ExitFromTray(int pid, uint callbackMessage)
    {
        var icon = FindTray(pid);
        if (icon is null) return false;
        PostMessage(new IntPtr(icon.Hwnd), callbackMessage, new IntPtr(icon.Id), new IntPtr(0x205));
        for (int attempt = 0; attempt < 20; attempt++)
        {
            Thread.Sleep(200);
            foreach (var window in Windows(pid).Where(w => w.Visible))
            {
                var element = AutomationElement.FromHandle(new IntPtr(window.Hwnd));
                var exit = element.FindFirst(TreeScope.Descendants,
                    new PropertyCondition(AutomationElement.NameProperty, "Exit desktop preview"));
                if (exit is not null && exit.TryGetCurrentPattern(InvokePattern.Pattern, out var pattern))
                { ((InvokePattern)pattern).Invoke(); return true; }
            }
        }
        return false;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] private struct ProcessEntry
    {
        public uint Size, Usage, Pid; public IntPtr Heap; public uint Module, Threads, Parent;
        public int Priority; public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
    }
    [DllImport("kernel32.dll")] private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool Process32First(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool Process32Next(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    internal sealed record Child(uint Pid, uint Parent, string Name);
    internal static Child[] Descendants(int pid)
    {
        var snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) throw new InvalidOperationException("Process snapshot unavailable.");
        var all = new List<Child>();
        try
        {
            var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf<ProcessEntry>(), Name = "" };
            if (!Process32First(snapshot, ref entry)) throw new InvalidOperationException("Process enumeration failed.");
            do { all.Add(new(entry.Pid, entry.Parent, entry.Name)); } while (Process32Next(snapshot, ref entry));
        }
        finally { CloseHandle(snapshot); }
        var parents = new HashSet<uint> { (uint)pid }; var found = new List<Child>();
        bool changed;
        do
        {
            changed = false;
            foreach (var child in all)
                if (parents.Contains(child.Parent) && parents.Add(child.Pid)) { found.Add(child); changed = true; }
        } while (changed);
        return found.ToArray();
    }
    internal static Tray? FindTray(int pid)
    {
        foreach (var window in Windows(pid))
            for (uint n = 1; n <= 16; n++)
            {
                var id = new IconId { Size = (uint)Marshal.SizeOf<IconId>(), Hwnd = new IntPtr(window.Hwnd), Id = n };
                if (Shell_NotifyIconGetRect(ref id, out var rect) == 0)
                    return new(window.Hwnd, n, rect.Left, rect.Top, rect.Right, rect.Bottom);
            }
        return null;
    }
}
