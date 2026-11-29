using System.Drawing;
using System.IO;
using System.Windows.Media.Imaging;

internal static class AppEmblem
{
    internal static Icon Tray()
    {
        using var stream = typeof(AppEmblem).Assembly.GetManifestResourceStream("PCControlPlane.Emblem")
            ?? throw new InvalidDataException("Missing embedded application emblem.");
        using var icon = new Icon(stream, 32, 32);
        return (Icon)icon.Clone();
    }

    internal static BitmapFrame Window()
    {
        using var stream = typeof(AppEmblem).Assembly.GetManifestResourceStream("PCControlPlane.Emblem")
            ?? throw new InvalidDataException("Missing embedded application emblem.");
        var frame = BitmapFrame.Create(stream, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
        frame.Freeze();
        return frame;
    }
}
