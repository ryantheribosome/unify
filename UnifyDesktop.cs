using System;
using System.IO;
using System.Drawing;
using System.Linq;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
[assembly: System.Reflection.AssemblyTitle("Unify")]
[assembly: System.Reflection.AssemblyProduct("Unify")]
[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]

sealed class Unify : Form {
    readonly string home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Unify");
    readonly string folder = AppDomain.CurrentDomain.BaseDirectory;
    readonly WebView2 view = new WebView2();
    readonly Label splash = new Label();
    readonly bool smoke;
    Process host,syncing;
    string[] paths;
    bool stopping,ready;
    Uri origin;
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr handle);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr handle,int cmd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr handle);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("shell32.dll")] static extern int SetCurrentProcessExplicitAppUserModelID([MarshalAs(UnmanagedType.LPWStr)]string id);
    [STAThread] static void Main(string[] args) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        SetCurrentProcessExplicitAppUserModelID("Unify.Workspace");
        bool test=args.Contains("--smoke");
        bool first;
        using(var mutex=new Mutex(true,"Local\\Unify.Workspace"+(test?".Test":""),out first)){
            if(!first){
                foreach(var p in Process.GetProcessesByName("Unify")){
                    var handle=p.MainWindowHandle;
                    if(handle!=IntPtr.Zero){if(IsIconic(handle))ShowWindow(handle,9); SetForegroundWindow(handle);break;}
                }
                return;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new Unify(test));
        }
    }
    public Unify(bool test){
        smoke=test;
        Text="Unify";
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition=FormStartPosition.CenterScreen;
        AutoScaleMode=AutoScaleMode.Dpi;
        MinimumSize=new Size(900,600);
        Size=new Size(Math.Min(1536,Screen.PrimaryScreen.WorkingArea.Width),Math.Min(980,Screen.PrimaryScreen.WorkingArea.Height));
        BackColor=Color.FromArgb(20,23,27);
        splash.Dock=DockStyle.Fill; splash.TextAlign=ContentAlignment.MiddleCenter;
        splash.Font=new Font("Segoe UI",19,FontStyle.Bold); splash.ForeColor=Color.White;
        splash.Text="Unify";
        view.DefaultBackgroundColor=BackColor;
        view.Dock=DockStyle.Fill;
        Controls.Add(view);Controls.Add(splash);splash.BringToFront();
        Shown+=Boot;
        FormClosing+=Shutdown;
    }
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr handle);
    protected override void WndProc(ref Message m){
        // Keep the native sizing frame and work-area calculations, omit only the caption.
        if(m.Msg==0x83 && m.WParam!=IntPtr.Zero){
            int top=Marshal.ReadInt32(m.LParam,4);
            int left=Marshal.ReadInt32(m.LParam);
            base.WndProc(ref m);
            int frame=Math.Max(0,Marshal.ReadInt32(m.LParam)-left);
            Marshal.WriteInt32(m.LParam,4,top+(IsZoomed(m.HWnd)?frame:Math.Min(2,frame)));
            m.Result=IntPtr.Zero;
            return;
        }
        base.WndProc(ref m);
    }
    void Status(string message){File.WriteAllText(Path.Combine(home,smoke?"native-test.txt":"native-status.txt"),message);}
    async void Boot(object sender,EventArgs e){
        try {
            Status("Starting");
            paths=File.ReadAllLines(Path.Combine(folder,"paths.txt"));
            host=Process.Start(Script("UnifyHost.cjs",""));
            host.BeginErrorReadLine();
            host.EnableRaisingEvents=true;
            host.Exited+=delegate{if(!stopping&&ready&&!IsDisposed) BeginInvoke((Action)(()=>Fail("The local service stopped. Reopen Unify.")));};
            var output=host.StandardOutput.ReadLineAsync();
            var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(home,smoke?"TestWebView":"WebView"),new CoreWebView2EnvironmentOptions("--disable-background-networking"));
            await view.EnsureCoreWebView2Async(env);
            if(stopping)return;
            if(await Task.WhenAny(output,Task.Delay(90000))!=output)throw new TimeoutException();
            var local=await output;
            if(local=="BUSY"){Fail("Close the earlier Unify window before starting the desktop app.");return;}
            if(!Uri.TryCreate(local,UriKind.Absolute,out origin)||origin.Scheme!="http"||origin.Host!="127.0.0.1"||(!smoke&&origin.Port!=49427))throw new InvalidOperationException();
            var core=view.CoreWebView2;
            core.Settings.AreHostObjectsAllowed=false;
            core.Settings.IsNonClientRegionSupportEnabled=true;
            core.Settings.IsWebMessageEnabled=true;
            core.WebMessageReceived+=async (s,a)=>{
                Uri source;
                if(stopping||!Uri.TryCreate(a.Source,UriKind.Absolute,out source)||!Same(source))return;
                const string prefix="unify:folder:";
                if(a.WebMessageAsJson.StartsWith("\""+prefix,StringComparison.Ordinal)){
                    var request=a.TryGetWebMessageAsString().Substring(prefix.Length);
                    int split=request.IndexOf(':'), id;
                    if(split<1||!int.TryParse(request.Substring(0,split),out id))return;
                    var result=await Task.Run(()=>OpenFolder(request.Substring(split+1),smoke));
                    if(!stopping&&Same(view.Source))core.PostWebMessageAsString(prefix+id+":"+result);
                    return;
                }
                const string sync="unify:sync:";
                if(a.WebMessageAsJson.StartsWith("\""+sync,StringComparison.Ordinal)){
                    // Only these requests exist. Ids are checked again against Unify's own list by the script.
                    var ask=System.Text.RegularExpressions.Regex.Match(a.TryGetWebMessageAsString(),@"\Aunify:sync:([0-9]{1,9}):(preview|apply|(?:desktop|codex):[0-9A-Fa-f-]{36}|project:[A-Za-z0-9_:.-]{1,160})\z");
                    if(!ask.Success)return;
                    var answer=await Sync(ask.Groups[2].Value);
                    if(!stopping&&Same(view.Source))core.PostWebMessageAsString(sync+ask.Groups[1].Value+":"+answer);
                    return;
                }
                switch(a.WebMessageAsJson){
                    case "\"unify:minimize\"": WindowState=FormWindowState.Minimized;break;
                    case "\"unify:maximize\"": WindowState=WindowState==FormWindowState.Maximized?FormWindowState.Normal:FormWindowState.Maximized;break;
                    case "\"unify:close\"": BeginInvoke((Action)Close);break;
                }
            };
            using(var parser=new StreamReader(typeof(Unify).Assembly.GetManifestResourceStream("folder-links.js")))
            using(var script=new StreamReader(typeof(Unify).Assembly.GetManifestResourceStream("caption.js")))
            using(var sync=new StreamReader(typeof(Unify).Assembly.GetManifestResourceStream("sync.js"))){
                await core.AddScriptToExecuteOnDocumentCreatedAsync("(()=>{\n"+parser.ReadToEnd()+"\n;\n"+script.ReadToEnd()+"\n;\n"+sync.ReadToEnd()+"\n})();");
            }
            if(stopping)return;
            core.Settings.IsPasswordAutosaveEnabled=false;
            core.Settings.IsGeneralAutofillEnabled=false;
            core.Settings.IsStatusBarEnabled=false;
            core.Settings.IsZoomControlEnabled=true;
            core.NavigationStarting+=(s,a)=>{Uri u;if(!Uri.TryCreate(a.Uri,UriKind.Absolute,out u)||!Same(u)){a.Cancel=true;if(a.IsUserInitiated)External(a.Uri);}};
            core.NewWindowRequested+=(s,a)=>{a.Handled=true;if(a.IsUserInitiated)External(a.Uri);};
            Action syncCaption=()=>{if(!stopping)core.PostWebMessageAsString(IsZoomed(Handle)?"maximized":"normal");};
            Resize+=(s,a)=>syncCaption();
            core.NavigationCompleted+=(s,a)=>{if(a.IsSuccess){syncCaption();splash.Hide();view.Focus();}};
            core.ProcessFailed+=(s,a)=>{if(a.ProcessFailedKind==CoreWebView2ProcessFailedKind.RenderProcessExited&&!stopping)core.Reload();};
            core.Navigate(local);
            ready=true;
            for(int i=0;i<120&&!stopping;i++){
                await Task.Delay(400);
                if(stopping)return;
                var state=await core.ExecuteScriptAsync("Boolean(document.querySelector('[data-unify-studio]') && document.querySelector('#unify-caption button'))");
                if(state=="true"){
                    if(smoke){
                        await TestFolderLinks(core);
                        await TestSync(core);
                        var aligned=await core.ExecuteScriptAsync(@"(() => {
                            const tools=document.querySelector('[data-unify-toolbar]');
                            const caption=document.querySelector('#unify-caption');
                            return !!tools && tools.getBoundingClientRect().top < 1 &&
                                getComputedStyle(tools).getPropertyValue('app-region')==='drag' &&
                                caption.getBoundingClientRect().left>tools.querySelector('button').getBoundingClientRect().right;
                        })()");
                        if(aligned!="true"){Fail("Window toolbar layout failed");return;}
                        const string toggle="document.querySelector('#unify-caption button[data-window=maximize]').click()";
                        await core.ExecuteScriptAsync(toggle);
                        await Task.Delay(350);
                        if(!IsZoomed(Handle)){Fail("Maximize failed");return;}
                        await core.ExecuteScriptAsync(toggle);
                        await Task.Delay(350);
                        if(IsZoomed(Handle)){Fail("Restore failed");return;}
                    }
                    Status("Ready");
                    if(smoke)Close();
                    return;
                }
            }
            if(!stopping){Status("Workspace did not load");if(smoke)Close();}
        }catch(Exception ex){if(!stopping)Fail("Could not open Unify ("+ex.GetType().Name+"). Check the local build and WebView2 runtime.");}
    }
    async Task TestFolderLinks(CoreWebView2 core){
        // Trusted WebView clicks exercise the actual caption bridge. Smoke mode never launches the shell.
        var dir=Directory.CreateDirectory(Path.Combine(home,"DesktopSandbox","Folder test (1)")).FullName;
        var file=Path.Combine(dir,"example.txt");
        File.WriteAllText(file,"fixture");
        if(OpenFolder(file,true)!="pass"||OpenFolder(dir+"\\missing",true)!="pass"||
           OpenFolder(@"\\example.invalid\share",true)!="pass"||OpenFolder(dir+"\\..",true)!="pass")
            throw new InvalidOperationException("Folder validation failed");
        foreach(var entry in new[]{dir,file,new Uri(dir).AbsoluteUri}){
            var path=Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(entry));
            await core.ExecuteScriptAsync(@"(() => {
                const box=document.createElement('div');
                box.className='chat-markdown';
                box.id='folder-test';
                box.style.cssText='position:fixed;inset:80px 0 auto;z-index:2147483647;background:white';
                const a=document.createElement('a');
                a.style.cssText='display:block;height:60px';
                a.setAttribute('href',new TextDecoder().decode(Uint8Array.from(atob('"+path+@"'),c=>c.charCodeAt(0))));
                a.onclick=e=>{e.preventDefault();box.dataset.result=e.isTrusted?'unhandled':'pass'};
                chrome.webview.addEventListener('message',({data})=>{
                    if(/^unify:folder:\d+:opened$/.test(data))box.dataset.result='opened';
                });
                box.append(a);document.body.append(box);
            })()");
            foreach(var action in new[]{"mousePressed","mouseReleased"})
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",
                    "{\"type\":\""+action+"\",\"x\":25,\"y\":100,\"button\":\"left\",\"clickCount\":1}");
            string result=null;
            for(int i=0;i<40;i++){
                await Task.Delay(50);
                result=await core.ExecuteScriptAsync("document.querySelector('#folder-test').dataset.result");
                if(result!="null")break;
            }
            await core.ExecuteScriptAsync("document.querySelector('#folder-test').remove()");
            if(result!=(entry==file?"\"pass\"":"\"opened\""))throw new InvalidOperationException("Folder click failed");
        }
    }
    ProcessStartInfo Script(string file,string arguments){
        var info=new ProcessStartInfo(paths[0],"\""+Path.Combine(paths[1],file)+"\""+arguments+(smoke?" --smoke":""));
        info.UseShellExecute=false; info.CreateNoWindow=true; info.WorkingDirectory=home;
        info.RedirectStandardInput=info.RedirectStandardOutput=info.RedirectStandardError=true;
        info.EnvironmentVariables["PATH"]=String.Join(";",paths.Skip(2))+";"+info.EnvironmentVariables["PATH"];
        string bash=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"CodexToolkit","git","bin","bash.exe");
        if(File.Exists(bash))info.EnvironmentVariables["CLAUDE_CODE_GIT_BASH_PATH"]=bash;
        return info;
    }
    // One short-lived script per request. It answers with a single line of ASCII JSON.
    async Task<string> Sync(string action){
        if(syncing!=null)return "{\"error\":\"busy\"}";
        Process script=null;
        try{
            syncing=script=Process.Start(Script("UnifySync.cjs"," "+action));
            script.BeginErrorReadLine();
            script.StandardInput.Close();
            var output=script.StandardOutput.ReadLineAsync();
            if(await Task.WhenAny(output,Task.Delay(300000))!=output){
                try{script.Kill();}catch{}
                return "{\"error\":\"timeout\"}";
            }
            var reply=await output;
            if(String.IsNullOrEmpty(reply)||reply[0]!='{')return "{\"error\":\"failed\"}";
            if(!reply.StartsWith("{\"open\":",StringComparison.Ordinal))return reply;
            var link=System.Text.RegularExpressions.Regex.Match(reply,@"\A\{""open"":""(codex://threads/[0-9a-f-]{36}|claude://code/new\?folder=[A-Za-z0-9%._~-]{1,4000})""\}\z");
            if(!link.Success||stopping)return "{\"error\":\"failed\"}";
            // Smoke mode never launches another app.
            if(!smoke)Process.Start(new ProcessStartInfo(link.Groups[1].Value){UseShellExecute=true});
            return "{\"opened\":true}";
        }catch{return "{\"error\":\"link\"}";}
        finally{
            syncing=null;
            if(script!=null)script.Dispose();
        }
    }
    async Task TestSync(CoreWebView2 core){
        // The preview only reads the sandbox profile. Nothing is synced here.
        const string part="document.querySelector('#unify-sync').shadowRoot.querySelector";
        await core.ExecuteScriptAsync("document.querySelector('[data-unify-sync]').click()");
        string state=null;
        for(int i=0;i<200;i++){
            await Task.Delay(100);
            state=await core.ExecuteScriptAsync(part+"('dialog').dataset.state");
            if(state!="\"checking\"")break;
        }
        if(state!="\"ready\"")throw new InvalidOperationException("Sync preview failed");
        await core.ExecuteScriptAsync(part+"('dialog').close()");
    }
    bool Same(Uri u){return u!=null&&u.Scheme==origin.Scheme&&u.Host==origin.Host&&u.Port==origin.Port;}
    // Only hand a real local directory to the shell. Never launch a file or follow a junction.
    static string OpenFolder(string value,bool dryRun){
        try{
            var path=value.Replace('/','\\');
            if(path.Length<3||path.Length>32767||!System.Text.RegularExpressions.Regex.IsMatch(path,@"^[A-Za-z]:\\")||
               path.IndexOf(':',2)>=0||path.IndexOfAny(Path.GetInvalidPathChars())>=0)return "pass";
            var current=path.Substring(0,3);
            var drive=new DriveInfo(current);
            if(drive.DriveType!=DriveType.Fixed&&drive.DriveType!=DriveType.Removable)return "pass";
            foreach(var part in path.Substring(3).TrimEnd('\\').Split(new[]{'\\'},StringSplitOptions.RemoveEmptyEntries)){
                if(part.EndsWith(".")||part.EndsWith(" ")||part.IndexOfAny(Path.GetInvalidFileNameChars())>=0)return "pass";
                current=Path.Combine(current,part);
                var attrs=File.GetAttributes(current);
                if((attrs&(FileAttributes.ReparsePoint|FileAttributes.Directory))!=FileAttributes.Directory)return "pass";
            }
            if(!Directory.Exists(current))return "pass";
            if(!dryRun){
                try{Process.Start(new ProcessStartInfo(current.TrimEnd('\\')+"\\"){UseShellExecute=true,Verb="open"});}
                catch{return "failed";}
            }
            return "opened";
        }catch{return "pass";}
    }
    void External(string value){
        Uri u;
        if(!Uri.TryCreate(value,UriKind.Absolute,out u)||Same(u)||!(u.Scheme=="https"||u.Scheme=="http")||u.UserInfo.Length>0)return;
        try{Process.Start(new ProcessStartInfo(u.AbsoluteUri){UseShellExecute=true});}catch{}
    }
    void Fail(string text){if(stopping)return;Status(text);if(!smoke)MessageBox.Show(this,text,"Unify");Close();}
    async void Shutdown(object sender,FormClosingEventArgs e){
        if(stopping)return;
        stopping=true; e.Cancel=true; Hide();
        await Task.Yield();
        view.Dispose();
        // Finished work is already recorded, so the next sync carries on from there.
        try{if(syncing!=null)syncing.Kill();}catch{}
        if(host!=null){
            try{if(!host.HasExited)host.StandardInput.Close();}catch{}
            await Task.Run(()=>{if(!host.WaitForExit(18000))host.Kill();});
            host.Dispose();
        }
        Close();
    }
}
