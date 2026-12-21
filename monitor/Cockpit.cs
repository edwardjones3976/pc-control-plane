using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly:System.Reflection.AssemblyTitle("PC Control Plane")]
[assembly:System.Reflection.AssemblyProduct("PC Control Plane")]
[assembly:System.Reflection.AssemblyVersion("1.0.0.0")]

static class Engine {
 internal const string Origin="http://127.0.0.1:8792";
 static readonly string Root=AppDomain.CurrentDomain.BaseDirectory;
 static readonly string Node=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe");
 static readonly HttpClient Http=new HttpClient(new HttpClientHandler{AllowAutoRedirect=false,UseProxy=false}) {
  Timeout=TimeSpan.FromSeconds(6), MaxResponseContentBufferSize=8388608
 };
 [DllImport("iphlpapi.dll")]
 static extern uint GetExtendedTcpTable(IntPtr ptr,ref int size,bool sort,int family,int table,int reserved);
 static int Listener(){
  int size=0;
  if(GetExtendedTcpTable(IntPtr.Zero,ref size,false,2,3,0)!=122)throw new IOException("Cannot check the local dashboard listener.");
  IntPtr ptr=Marshal.AllocHGlobal(size);
  try{
   if(GetExtendedTcpTable(ptr,ref size,false,2,3,0)!=0)throw new IOException("Local port list changed. Retry.");
   // TCP_TABLE_OWNER_PID_LISTENER, IPv4. Only accept a loopback bind.
   for(int i=0;i<Marshal.ReadInt32(ptr);i++){
    int row=4+24*i;
    if(Marshal.ReadByte(ptr,row+8)*256+Marshal.ReadByte(ptr,row+9)!=8792)continue;
    int addr=Marshal.ReadInt32(ptr,row+4);
    if(addr==0)throw new IOException("Another service has reserved port 8792.");
    if(addr==0x0100007f)return Marshal.ReadInt32(ptr,row+20);
   }
   return 0;
  }finally{Marshal.FreeHGlobal(ptr);}
 }
 static dynamic Json(string text){
  return new JavaScriptSerializer{MaxJsonLength=8388608}.DeserializeObject(text);
 }
 internal static async Task<int> Ensure(){
  if(Listener()==0){
   var info=new ProcessStartInfo(Node,"server/monitor.js"){
    UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Root
   };
   foreach(string key in new[]{"NODE_OPTIONS","PC_CONTROL_DATA_DIR","PC_CONTROL_OWNERSHIP_DIR"})
    info.EnvironmentVariables.Remove(key);
   info.EnvironmentVariables["PC_CONTROL_HOST"]="127.0.0.1";
   info.EnvironmentVariables["PC_CONTROL_PORT"]="8792";
   info.EnvironmentVariables["PC_CONTROL_MONITOR_ONLY"]="1";
   using(var child=Process.Start(info)){
    for(int n=0;n<60 && Listener()==0 && !child.HasExited;n++)await Task.Delay(200);
   }
  }
  int pid=Listener();
  if(pid==0)throw new IOException("PC Control Plane did not start. Check the Node installation and server log.");
  int owner=Json(File.ReadAllText(Path.Combine(Root,"data","server.lock.json")))["pid"];
  if(owner!=pid)throw new IOException("Another program is using port 8792. Its window was left alone.");
  using(var proc=Process.GetProcessById(pid)){
   if(!String.Equals(proc.MainModule.FileName,Node,StringComparison.OrdinalIgnoreCase))
    throw new IOException("Unexpected dashboard process.");
  }
  var status=Json(await Http.GetStringAsync(Origin+"/api/status"));
  var app=status["app"];
  if(app["name"]!="PC Control Plane" || app["version"]!=Json(File.ReadAllText(Path.Combine(Root,"package.json")))["version"]
    || app["monitorOnly"]!=true || pid!=Listener())throw new IOException("The running dashboard did not match this monitoring installation.");
  return pid;
 }
}

sealed class Cockpit:Form {
 const string NameText="PC Control Plane";
 const string RunKey=@"Software\Microsoft\Windows\CurrentVersion\Run";
 static System.Threading.EventWaitHandle openSignal;
 static bool checking;
 readonly NotifyIcon tray=new NotifyIcon();
 readonly Timer timer=new Timer{Interval=450};
 readonly Label status=new Label{Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleCenter,ForeColor=Color.White,Font=new Font("Segoe UI",13)};
 readonly Button retry=new Button{Text="Reconnect",Dock=DockStyle.Bottom,Height=52,Visible=false,ForeColor=Color.Aquamarine,FlatStyle=FlatStyle.Flat};
 WebView2 web;
 int generation;
 bool quitting;
 string route="/";
 [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
 [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h,int attribute,ref int value,int size);
 [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern int SetCurrentProcessExplicitAppUserModelID(string id);

 [STAThread] static void Main(string[] args){
  Directory.SetCurrentDirectory(AppDomain.CurrentDomain.BaseDirectory);
  if(Array.IndexOf(args,"--shortcuts")>=0){
   try{Shortcuts.Create();}
   catch(Exception e){MessageBox.Show(e.Message);Environment.ExitCode=1;}
   return;
  }
  bool first;
  bool silent=Array.IndexOf(args,"--tray")>=0;
  checking=Array.IndexOf(args,"--check")>=0;
  openSignal=new System.Threading.EventWaitHandle(false,System.Threading.EventResetMode.AutoReset,@"Local\PCControlPlane.Cockpit.Open",out first);
  if(!first){if(!silent && !checking)openSignal.Set();return;}
  SetProcessDPIAware();SetCurrentProcessExplicitAppUserModelID("PCControlPlane.Monitor");
  Application.EnableVisualStyles();
  using(var form=new Cockpit()){
   int dark=1;DwmSetWindowAttribute(form.Handle,20,ref dark,4);
   if(checking)form.Connect();
   else if(!silent)form.Open("/");
   Application.Run();
  }
 }
 Cockpit(){
  Text=NameText;Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
  BackColor=Color.FromArgb(10,19,34);
  StartPosition=FormStartPosition.Manual;
  var bounds=Screen.FromPoint(Cursor.Position).WorkingArea;
  int width=Math.Min(bounds.Width,1640),height=Math.Min(bounds.Height,950);
  Bounds=new Rectangle(bounds.Left+(bounds.Width-width)/2,bounds.Top+(bounds.Height-height)/2,width,height);
  MinimumSize=new Size(640,460);
  Controls.Add(status);Controls.Add(retry);
  retry.Click+=(s,e)=>Connect();
  tray.Icon=Icon;tray.Text=NameText;
  var menu=tray.ContextMenuStrip=new ContextMenuStrip();
  menu.Items.Add("Open PC Control Plane",null,(s,e)=>Open("/")).Font=new Font(menu.Font,FontStyle.Bold);
  menu.Items.Add("Hardware",null,(s,e)=>Open("/#deviceOverview"));
  menu.Items.Add("Performance Lab",null,(s,e)=>Open("/lab.html"));
  menu.Items.Add(new ToolStripSeparator());
  var startup=new ToolStripMenuItem("Start in tray at sign-in");
  string command="\""+Application.ExecutablePath+"\" --tray";
  using(var k=Registry.CurrentUser.OpenSubKey(RunKey))startup.Checked=k!=null && command.Equals(k.GetValue(NameText));
  startup.Click+=(s,e)=>{
   try{
    using(var k=Registry.CurrentUser.CreateSubKey(RunKey)){
     var prior=k.GetValue(NameText);
     if(prior!=null && !command.Equals(prior))throw new IOException("Another sign-in entry already uses this name.");
     if(startup.Checked)k.DeleteValue(NameText,false);else k.SetValue(NameText,command);
     startup.Checked=command.Equals(k.GetValue(NameText));
    }
   }catch(Exception err){tray.ShowBalloonTip(4000,NameText,err.Message,ToolTipIcon.Warning);}
  };
  menu.Items.Add(startup);
  menu.Items.Add("Exit tray app",null,(s,e)=>Quit());
  tray.MouseClick+=(s,e)=>{if(e.Button==MouseButtons.Left)Open("/");};
  tray.Visible=!checking;
  timer.Tick+=(s,e)=>{if(openSignal.WaitOne(0))Open("/");};timer.Start();
  FormClosing+=(s,e)=>{
   if(!quitting && e.CloseReason==CloseReason.UserClosing){
    e.Cancel=true;Hide();ReleaseView();tray.Text=NameText;
   }
  };
  FormClosed+=(s,e)=>{timer.Dispose();tray.Dispose();ReleaseView();Application.ExitThread();};
 }
 void Quit(){quitting=true;Close();}
 void ReleaseView(){generation++;if(web!=null){web.Dispose();web=null;}}
 void Open(string path){
  route=path;
  if(!Visible)Show();
  if(WindowState==FormWindowState.Minimized)WindowState=FormWindowState.Normal;
  Activate();
  if(web==null || retry.Visible)Connect();
  else if(web.CoreWebView2!=null && web.Source!=null && web.Source.AbsoluteUri!=Engine.Origin+route)
   web.CoreWebView2.Navigate(Engine.Origin+route);
 }
 static bool Local(string text){
  Uri url;
  return Uri.TryCreate(text,UriKind.Absolute,out url) && url.GetLeftPart(UriPartial.Authority)==Engine.Origin;
 }

 async void Connect(){
  ReleaseView();int ticket=generation;
  status.Text="Connecting to PC Control Plane…";retry.Visible=false;
  try{
   int pid=await Engine.Ensure();
   if(ticket!=generation)return;
   var view=web=new WebView2{Dock=DockStyle.Fill,DefaultBackgroundColor=BackColor};
   Controls.Add(view);view.BringToFront();
   var env=await CoreWebView2Environment.CreateAsync(null,Path.GetFullPath("WebProfile"));
   if(ticket!=generation)return;
   await view.EnsureCoreWebView2Async(env);
   if(ticket!=generation)return;
   var core=view.CoreWebView2;
   core.Settings.AreHostObjectsAllowed=false;
   core.Settings.AreDevToolsEnabled=false;
   core.Settings.AreDefaultContextMenusEnabled=false;
   core.NavigationStarting+=(s,e)=>e.Cancel=!Local(e.Uri);
   core.NewWindowRequested+=(s,e)=>{e.Handled=true;if(Local(e.Uri))core.Navigate(e.Uri);};
   core.PermissionRequested+=(s,e)=>e.State=CoreWebView2PermissionState.Deny;
   core.DownloadStarting+=(s,e)=>e.Cancel=true;
   var loaded=new TaskCompletionSource<bool>();
   core.NavigationCompleted+=(s,e)=>{
    if(!loaded.TrySetResult(e.IsSuccess) && !e.IsSuccess && ticket==generation)Fail("Dashboard disconnected. Reconnect to try again.");
   };
   core.Navigate(Engine.Origin+route);
   if(await Task.WhenAny(loaded.Task,Task.Delay(12000))!=loaded.Task || !loaded.Task.Result)
    throw new IOException("The dashboard did not load.");
   if(ticket!=generation)return;
   tray.Text=NameText+" | Monitoring";
   if(checking){
    for(int i=0;i<30;i++){
     string result=await core.ExecuteScriptAsync("document.title==='PC Control Plane' && !!document.getElementById('deviceOverview') && !!document.getElementById('serviceStatus')");
     if(result=="true"){
      File.WriteAllText("check.txt","Dashboard loaded. Engine PID "+pid);
      Quit();return;
     }
     await Task.Delay(200);
    }
    throw new IOException("Dashboard components missing.");
   }
  }catch(Exception ex){if(ticket==generation)Fail(ex.Message);}
 }
 void Fail(string message){
  if(checking){File.WriteAllText("check.txt",message);Environment.ExitCode=1;Quit();return;}
  ReleaseView();
  status.Text="PC Control Plane\r\n\r\n"+message;
  retry.Visible=true;tray.Text=NameText+" | Reconnect";
 }
}