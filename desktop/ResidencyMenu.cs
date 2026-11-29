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
        void Refresh()
        {
            try
            {
                var registration = DesktopResidency.ReadStartup();
                startup.Checked = registration.State == ResidencyState.Owned;
                startup.ToolTipText = ResidencyPolicy.DisabledReason + "\n" + (registration.Command ?? "Not registered");
                var state = DesktopShortcut.State();
                shortcut.ToolTipText = ResidencyPolicy.DisabledReason + "\nRead-only snapshot: " + state;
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
            MessageBox.Show(ResidencyPolicy.DisabledReason + "\n\nCurrent executable:\n" + DesktopResidency.Executable() + "\n\nSign-in registration snapshot: " + registration.State +
                "\n" + (registration.Command ?? "None") + "\n\nDesktop shortcut: " + DesktopShortcut.State() +
                "\n\nReceipt matches are read-only observations, not safe authorization to mutate. " +
                "Registration is not proof of execution at sign-in. This unsigned shell starts no engine service.",
                "PC Control Plane preview");
        });
        menu.Opening += (_, _) => Refresh();
    }
}
