using System;
using System.IO;
using System.Diagnostics;
static class Shortcuts {
 internal static void Create(){
  string app=AppDomain.CurrentDomain.BaseDirectory;
  string exe=Path.Combine(app,"PC Control Plane.exe");
  if(!File.Exists(exe))throw new FileNotFoundException(exe);
  dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
  foreach(var folder in new[]{Environment.SpecialFolder.DesktopDirectory,Environment.SpecialFolder.Programs}){
   string args=folder==Environment.SpecialFolder.Startup ? "--tray" : "";
   string target=Path.Combine(Environment.GetFolderPath(folder),"PC Control Plane.lnk");
   dynamic link=shell.CreateShortcut(target);
   if(!File.Exists(target)){
    link.TargetPath=exe;
    link.Arguments=args;
    link.WorkingDirectory=app;
    link.IconLocation=exe+",0";
    link.Description="PC Control Plane";
    link.Save();
   }
   dynamic saved=shell.CreateShortcut(target);
   if(!String.Equals((string)saved.TargetPath,exe,StringComparison.OrdinalIgnoreCase)||
      !String.Equals(((string)saved.WorkingDirectory).TrimEnd((char)92),app.TrimEnd('\\'),StringComparison.OrdinalIgnoreCase)||
      saved.Arguments!=args||!saved.IconLocation.StartsWith(exe))throw new Exception("The existing shortcut was preserved. Check its target in " + target);
  }
 }
}