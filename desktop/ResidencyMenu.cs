using System;
using System.Windows;
using Forms = System.Windows.Forms;

internal static class ResidencyMenu
{
    internal static void Attach(Forms.ContextMenuStrip menu, bool offline)
    {
        var startup = new Forms.ToolStripMenuItem("Start at sign-in (unavailable)")
            { Enabled = false, ToolTipText = ResidencyPolicy.DisabledReason };
        var shortcut = new Forms.ToolStripMenuItem("Desktop shortcut changes (unavailable)")
            { Enabled = false, ToolTipText = ResidencyPolicy.DisabledReason };
        menu.Items.Add(new Forms.ToolStripSeparator());
        menu.Items.Add(startup);
        menu.Items.Add(shortcut);
        var details = menu.Items.Add("Registration details");
        menu.Items.Add(new Forms.ToolStripSeparator());
        static string DisabledHint(string detail) => ResidencyPolicy.DisabledReason + "\n" + detail;

        void Refresh()
        {
            try
            {
                var registration = DesktopResidency.ReadStartup();
                startup.Checked = registration.State == ResidencyState.Owned;
                startup.ToolTipText = DisabledHint(registration.Command ?? "Not registered");
                shortcut.ToolTipText = DisabledHint("Read-only shortcut: " + DesktopShortcut.State());
            }
            catch (Exception error)
            {
                startup.Enabled = shortcut.Enabled = false;
                startup.ToolTipText = shortcut.ToolTipText = error.Message;
            }
        }
        void Change(Action action)
        {
            try { action(); }
            catch (Exception error) { MessageBox.Show(error.Message, "PC Control Plane preview", MessageBoxButton.OK, MessageBoxImage.Warning); }
            finally { Refresh(); }
        }
        details.Click += (_, _) => Change(() =>
        {
            var registration = DesktopResidency.ReadStartup();
            MessageBox.Show(
                $"{ResidencyPolicy.DisabledReason}\n\nExecutable:\n{DesktopResidency.Executable()}\n\n" +
                $"Sign-in ({registration.State}):\n{registration.Command ?? "None"}\n\n" +
                $"Desktop shortcut: {DesktopShortcut.State()}\n\n" +
                "Receipts are read-only; they do not authorize changes. This preview does not start the engine service.",
                "PC Control Plane preview");
        });
        menu.Opening += (_, _) => Refresh();
    }
}
