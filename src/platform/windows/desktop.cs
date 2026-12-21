// Local Windows accessibility bridge. No global keyboard or mouse injection.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Speech.Recognition;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using Forms = System.Windows.Forms;

public class Input {
    public int id;
    public string op, window, key, value, language, name, kind, before;
}
public class Node {
    public string key, name, kind, value;
    public int x, y, w, h;
    public bool button, editable, toggle;
    [ScriptIgnore] public AutomationElement element;
}
public class WindowInfo {
    public string id, title, app;
    [ScriptIgnore] public int pid;
    [ScriptIgnore] public long start;
    [ScriptIgnore] public IntPtr handle,content;
    [ScriptIgnore] public int contentPid;
    [ScriptIgnore] public long contentStart;
}
public class Highlight : Forms.Form {
    protected override bool ShowWithoutActivation {get { return true; }}
    protected override Forms.CreateParams CreateParams {
        get { var p=base.CreateParams; p.ExStyle |= 0x08000000 | 0x20 | 0x80000 | 0x80; return p; }
    }
    public Highlight(Node n) {
        BackColor=Color.Magenta;
        TransparencyKey=BackColor;
        ShowInTaskbar=false;
        TopMost=true;
        FormBorderStyle=Forms.FormBorderStyle.None;
        StartPosition=Forms.FormStartPosition.Manual;
        Bounds=new Rectangle(n.x-6,n.y-6,n.w+12,n.h+12);
    }
    protected override void OnPaint(Forms.PaintEventArgs e) {
        using(var pen=new Pen(Color.RoyalBlue,4)) e.Graphics.DrawRectangle(pen,3,3,Width-7,Height-7);
        // This pointer lives on the overlay. It never moves the user's mouse.
        int x=Width/2,y=Height/2;
        var arrow=new Point[]{new Point(x,y),new Point(x+3,y+15),new Point(x+7,y+10),new Point(x+14,y+10)};
        e.Graphics.FillPolygon(Brushes.RoyalBlue,arrow);
        e.Graphics.DrawPolygon(Pens.White,arrow);
    }
}
partial class Bridge {
    delegate bool EnumProc(IntPtr hwnd, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd,StringBuilder buf,int n);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd,IntPtr dc,uint flags);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd,out RECT rect);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    struct RECT { public int l,t,r,b; }
    static JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 1500000 };
    static object output=new object();
    static Dictionary<string,WindowInfo> windows = new Dictionary<string,WindowInfo>();
    static SpeechRecognitionEngine speech;
    static void Send(object o) { lock(output) {Console.WriteLine(json.Serialize(o));Console.Out.Flush();} }
    static string Trim(string s,int limit) {return s==null?"":s.Substring(0,Math.Min(limit,s.Length));}
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr h,IntPtr after,string cls,string name);
    static IntPtr Hosted(IntPtr h) {
        return FindWindowEx(h,IntPtr.Zero,"Windows.UI.Core.CoreWindow",null);
    }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr handle);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
    static WindowInfo[] Windows() {
        var old = windows.Values.ToArray();
        windows.Clear();
        var me=Process.GetCurrentProcess();
        EnumWindows((hwnd,unused)=>{
            try {
                int pid; GetWindowThreadProcessId(hwnd,out pid);
                var name=new StringBuilder(240); GetWindowText(hwnd,name,name.Capacity);
                if (!IsWindowVisible(hwnd)||IsIconic(hwnd)||pid==me.Id||pid==0||name.Length==0) return true;
                int cloaked;
                if (DwmGetWindowAttribute(hwnd,14,out cloaked,4)==0 && cloaked!=0) return true;
                using(var proc=Process.GetProcessById(pid)) {
                    if (proc.SessionId!=me.SessionId || proc.ProcessName.Equals("Ascend Studio",StringComparison.OrdinalIgnoreCase)
                        || System.Text.RegularExpressions.Regex.IsMatch(proc.ProcessName,"^(?:lsass|CredentialUIBroker|consent|LogonUI|KeePass.*|1Password|Bitwarden|cmd|powershell|pwsh|WindowsTerminal|conhost|OpenConsole|electron)$",System.Text.RegularExpressions.RegexOptions.IgnoreCase)) return true;
                    var w=new WindowInfo {id=Guid.NewGuid().ToString("N"),pid=pid,start=proc.StartTime.ToFileTimeUtc(),handle=hwnd,
                        title=name.ToString(),app=proc.ProcessName};
                    if(w.app=="ApplicationFrameHost") {
                        w.content=Hosted(hwnd);
                        if(w.content==IntPtr.Zero||GetWindowThreadProcessId(w.content,out w.contentPid)==0)return true;
                        using(var client=Process.GetProcessById(w.contentPid)) {
                            if(client.SessionId!=me.SessionId || client.ProcessName!="CalculatorApp")return true;
                            w.contentStart=client.StartTime.ToFileTimeUtc();
                            w.app=client.ProcessName;
                        }
                    }
                    var prior=old.FirstOrDefault(v=>v.handle==w.handle && v.pid==w.pid && v.start==w.start &&
                        v.title==w.title && v.content==w.content && v.contentPid==w.contentPid && v.contentStart==w.contentStart);
                    if(prior!=null) w.id=prior.id;
                    windows.Add(w.id,w);
                }
            } catch {}
            return windows.Count<100;
        },IntPtr.Zero);
        return windows.Values.ToArray();
    }
    static WindowInfo Window(string id) {
        WindowInfo w; int pid;
        if (!windows.TryGetValue(id,out w)||!IsWindowVisible(w.handle)||IsIconic(w.handle)
            || GetWindowThreadProcessId(w.handle,out pid)==0 || pid!=w.pid) throw new Exception("WINDOW_CHANGED");
        var name=new StringBuilder(240);GetWindowText(w.handle,name,name.Capacity);
        if(name.ToString()!=w.title) throw new Exception("WINDOW_CHANGED");
        using(var proc=Process.GetProcessById(pid))
            if (proc.StartTime.ToFileTimeUtc()!=w.start) throw new Exception("WINDOW_CHANGED");
        if(w.content!=IntPtr.Zero) {
            if(Hosted(w.handle)!=w.content||GetWindowThreadProcessId(w.content,out pid)==0||pid!=w.contentPid)
                throw new Exception("WINDOW_CHANGED");
            using(var client=Process.GetProcessById(pid))
                if(client.StartTime.ToFileTimeUtc()!=w.contentStart)throw new Exception("WINDOW_CHANGED");
        }
        return w;
    }
    static bool Password(AutomationElement e) {
        return e.Current.IsPassword || System.Text.RegularExpressions.Regex.IsMatch(e.Current.Name+" "+e.Current.AutomationId,
            @"password|passwd|口令|密码|密钥|验证码|one.?time.code|secret|access.?token|credit.?card|card.?number|security.?code",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase);
    }
    static Node Inspect(AutomationElement item) {
        var a=item.Current;
        if (Password(item)) throw new Exception("PRIVATE_CONTROL");
        var b=a.BoundingRectangle;
        if (a.IsOffscreen||b.IsEmpty||b.Width<1||b.Height<1||b.Width>16000||b.Height>16000) return null;
        object p; string value="";
        bool button=a.IsEnabled && (a.ControlType==ControlType.Button || a.ControlType==ControlType.ListItem ||
            a.ControlType==ControlType.Hyperlink || a.ControlType==ControlType.MenuItem) && item.TryGetCurrentPattern(InvokePattern.Pattern,out p);
        bool toggle=a.IsEnabled && a.ControlType==ControlType.CheckBox && item.TryGetCurrentPattern(TogglePattern.Pattern,out p);
        bool editable=false;
        if (a.ControlType==ControlType.Edit && item.TryGetCurrentPattern(ValuePattern.Pattern,out p)) {
            var vp=(ValuePattern)p; editable=a.IsEnabled && !vp.Current.IsReadOnly;
            value=Trim(vp.Current.Value,320);
        } else if (toggle && item.TryGetCurrentPattern(TogglePattern.Pattern,out p)) value=((TogglePattern)p).Current.ToggleState.ToString();
        if (!editable&&!button&&!toggle&&String.IsNullOrWhiteSpace(a.Name)) return null;
        return new Node {key=String.Join(".",item.GetRuntimeId()),name=Trim(a.Name,160),
            kind=a.ControlType.ProgrammaticName.Replace("ControlType.",""),editable=editable,button=button,toggle=toggle,value=value,
            x=(int)b.Left,y=(int)b.Top,w=(int)b.Width,h=(int)b.Height,element=item};
    }
    static List<Node> Read(WindowInfo win) {
        int owner=win.contentPid==0?win.pid:win.contentPid;
        var root=AutomationElement.FromHandle(win.contentPid==0?win.handle:win.content);
        if (root.Current.ProcessId!=owner) throw new Exception("WINDOW_CHANGED");
        var walker=TreeWalker.ControlViewWalker;
        var nodes=new List<Node>();var queue=new Queue<AutomationElement>();queue.Enqueue(root);
        int count=0;
        while (queue.Count>0 && count<450) {
            var parent=queue.Dequeue();
            var item=walker.GetFirstChild(parent);
            while(item!=null && count<450) {
                ++count;
                if (item.Current.ProcessId==owner && item.Current.ControlType!=ControlType.TitleBar) {
                    var n=Inspect(item);
                    if (n!=null) nodes.Add(n);
                    queue.Enqueue(item);
                }
                item=walker.GetNextSibling(item);
            }
        }
        if (count>=450) throw new Exception("WINDOW_TOO_COMPLEX");
        Window(win.id);
        return nodes;
    }
    static object Image(WindowInfo win) {
        RECT r;
        if(!GetWindowRect(win.handle,out r))throw new Exception("WINDOW_CHANGED");
        int width=r.r-r.l,height=r.b-r.t;
        if(width<=0||height<=0||width>8192||height>8192||width*(long)height>24000000)throw new Exception("WINDOW_SIZE");
        using(var bmp=new Bitmap(width,height,PixelFormat.Format24bppRgb)) {
            using(var g=Graphics.FromImage(bmp)) {
                IntPtr h=g.GetHdc();bool ok;
                try {ok=PrintWindow(win.handle,h,2);} finally {g.ReleaseHdc(h);}
                if(!ok) throw new Exception("NO_PREVIEW");
            }
            double f=Math.Min(1.0,960.0/Math.Max(width,height));
            using(var small=new Bitmap(bmp,Math.Max(1,(int)(width*f)),Math.Max(1,(int)(height*f))))
            using(var s=new MemoryStream()) {
                small.Save(s,ImageFormat.Jpeg);
                if(s.Length>760000) throw new Exception("IMAGE_SIZE");
                Read(win);
                return new {width=width,height=height,left=r.l,top=r.t,jpeg=Convert.ToBase64String(s.ToArray())};
            }
        }
    }

    static System.Speech.Synthesis.SpeechSynthesizer voice;
    static bool Speaking() {
        try {return voice!=null && voice.State==System.Speech.Synthesis.SynthesizerState.Speaking;}
        catch(ObjectDisposedException){return false;}
    }
    static object Say(Input q) {
        // While listening, accept only the fixed status phrases below.
        if(voice==null)voice=new System.Speech.Synthesis.SpeechSynthesizer();
        var v=voice.GetInstalledVoices().FirstOrDefault(x=>x.Enabled&&x.VoiceInfo.Culture.Name==q.language);
        if(v==null)throw new Exception("NO_LANGUAGE");
        voice.SpeakAsyncCancelAll();
        voice.SelectVoice(v.VoiceInfo.Name);
        bool en=q.language=="en-US";
        voice.SpeakAsync(q.value=="planned"?(en?"Plan ready. Please review.":"请核对操作计划。"):
            q.value=="done"?(en?"Actions sent. Check the result.":"动作已发送，请检查结果。"):
            (en?"Please check the window.":"请检查目标窗口。"));
        return true;
    }
    static object Listen(string language,System.IO.Stream input=null) {
        if(voice!=null)voice.SpeakAsyncCancelAll();
        if(speech!=null) throw new Exception("ALREADY_LISTENING");
        var ri=SpeechRecognitionEngine.InstalledRecognizers().FirstOrDefault(x=>x.Culture.Name==language);
        if(ri==null) throw new Exception("NO_LANGUAGE");
        var engine=new SpeechRecognitionEngine(ri);
        try {
            // Short screen commands are often misheard by general dictation.
            // Keep free-form speech, plus a compact command grammar in both locales.
            var free=new DictationGrammar {Weight=0.55f};
            engine.LoadGrammar(free);
            bool en=language=="en-US";
            var screen=new GrammarBuilder {Culture=ri.Culture};
            screen.Append(new Choices(en?new[]{"click","find","show me","track","follow"}:
                new[]{"点击","找到","标注","跟踪","点击移动的","帮我点击"}));
            screen.Append(new Choices(en?new[]{"red dot","blue dot","green dot","start","cancel","OK","save","close"}:
                new[]{"红点","蓝点","绿点","红色圆点","绿色圆点","蓝色圆点","开始","确定","取消","关闭","保存","下一步"}));
            engine.LoadGrammar(new Grammar(screen){Priority=10});
            var stop=new GrammarBuilder {Culture=ri.Culture};
            stop.Append(new Choices(en?new[]{"cancel","stop"}:new[]{"取消","停止"}));
            engine.LoadGrammar(new Grammar(stop){Priority=12});
            if(input==null)engine.SetInputToDefaultAudioDevice();
            else engine.SetInputToWaveStream(input);
            engine.SpeechHypothesized+=(s,e)=>{
                if(speech==s&&!Speaking())Send(new {eventName="partial",text=Trim(e.Result.Text,600)});
            };
            engine.SpeechRecognized+=(s,e)=>{
                if(speech!=s)return;
                var text=Trim(e.Result.Text,600);
                bool stopNow=System.Text.RegularExpressions.Regex.IsMatch(text.Trim(),
                    @"^(停止|取消|stop|cancel)[。.!！]?$",System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                if(!Speaking() || stopNow)Send(new {eventName="phrase",text=text});
            };
            engine.RecognizeCompleted+=(s,e)=>{if(speech==s)Send(new {eventName="voiceEnd"});};
            speech=engine;
            engine.RecognizeAsync(RecognizeMode.Multiple);
            return true;
        } catch {speech=null;engine.Dispose(); throw new Exception("NO_MIC");}
    }
    static void Silence() {
        var active=speech; speech=null;
        if(active!=null) {
            try {active.RecognizeAsyncCancel();}
            catch(InvalidOperationException) {}
            finally {active.Dispose();}
        }
    }
    // A new note is the only cross-app document write. Never replace an existing document.
    static object Note(WindowInfo w,Input q) {
        if(!String.Equals(w.app,"notepad",StringComparison.OrdinalIgnoreCase))throw new Exception("NO_TARGET");
        var root=AutomationElement.FromHandle(w.handle);
        var els=root.FindAll(TreeScope.Descendants,Condition.TrueCondition).Cast<AutomationElement>()
            .Where(e=>e.Current.ProcessId==w.pid && !e.Current.IsOffscreen &&
                (e.Current.ControlType==ControlType.Document || e.Current.ControlType==ControlType.Edit)
                && !Password(e)).ToArray();
        object pattern;
        if(els.Length!=1 || !els[0].TryGetCurrentPattern(ValuePattern.Pattern,out pattern))throw new Exception("NO_TARGET");
        var field=(ValuePattern)pattern;
        string key=String.Join(".",els[0].GetRuntimeId());
        if(field.Current.IsReadOnly || !String.IsNullOrEmpty(field.Current.Value))throw new Exception("NOTE_NOT_EMPTY");
        if(q.op=="noteCheck")return key;
        Window(w.id);
        if(q.key!=key || String.IsNullOrEmpty(q.value) || q.value.Length>320 || q.value.Any(Char.IsControl))
            throw new Exception("CONTROL_CHANGED");
        field.SetValue(q.value);
        if(field.Current.Value!=q.value)throw new Exception("UNVERIFIED");
        return true;
    }
    static object Run(Input q) {
        if(q.op=="catalog") {
            var active=GetForegroundWindow();
            var visible=Windows().Where(x=>x.title!="Program Manager" && x.app!="ShellExperienceHost" &&
                x.app!="SearchHost" && x.app!="StartMenuExperienceHost").ToArray();
            var current=visible.FirstOrDefault(x=>x.handle==active && active==GetForegroundWindow());
            return new {items=visible,foreground=current==null?null:current.id};
        }
        if(q.op=="windows") return Windows();
        if(q.op=="say")return Say(q);
        if(q.op=="listen") return Listen(q.language);
        if(q.op=="silence") {Silence();return true;}
        var w=Window(q.window);
        if(q.op=="focus") {
            if(GetForegroundWindow()!=w.handle && !SetForegroundWindow(w.handle))throw new Exception("NO_FOCUS");
            if(GetForegroundWindow()!=w.handle)throw new Exception("NO_FOCUS");
            return true;
        }
        if(q.op=="note" || q.op=="noteCheck")return Note(w,q);
        var nodes=Read(w);
        if(q.op=="read") return nodes;
        if(q.op=="preview") return Image(w);
        if(q.op=="pixels") return ObservePixels(w);
        if(q.op=="point" || q.op=="follow") return Track(w,q);
        var n=nodes.SingleOrDefault(x=>x.key==q.key);
        if(n==null || n.name!=q.name || n.kind!=q.kind || n.value!=q.before)
            throw new Exception("CONTROL_CHANGED");
        if(q.op=="guide" || q.op=="click" || q.op=="set" || q.op=="toggle") {
            using(var form=new Highlight(n)) {
                form.Show();
                for(int i=0;i<(q.op=="guide"?35:4);++i){Forms.Application.DoEvents();Thread.Sleep(20);}
            }
            if (q.op=="guide") return true;
        }
        Window(q.window);
        var now=Inspect(n.element);
        if(now==null||now.key!=n.key||now.name!=q.name||now.kind!=q.kind||now.value!=q.before)
            throw new Exception("CONTROL_CHANGED");
        if((GetAsyncKeyState(27)&0x8000)!=0) throw new Exception("CANCELLED");
        if(q.op=="click" && n.button) ((InvokePattern)n.element.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
        else if(q.op=="toggle" && n.toggle) ((TogglePattern)n.element.GetCurrentPattern(TogglePattern.Pattern)).Toggle();
        else if(q.op=="set" && n.editable && q.value!=null && q.value.Length<=320)
            ((ValuePattern)n.element.GetCurrentPattern(ValuePattern.Pattern)).SetValue(q.value);
        else throw new Exception("UNSUPPORTED");
        return true;
    }
    [MTAThread]
    public static void Main() {
        Console.InputEncoding=new UTF8Encoding(false);Console.OutputEncoding=new UTF8Encoding(false);
        try {SetProcessDpiAwarenessContext(new IntPtr(-4));} catch(EntryPointNotFoundException) {}
        string line;
        while((line=Console.ReadLine())!=null) {
            Input q=null;
            try {
                if(line.Length>16384) break;
                q=json.Deserialize<Input>(line);
                Send(new {id=q.id,data=Run(q)});
            } catch(Exception e) {
                string msg=System.Text.RegularExpressions.Regex.IsMatch(e.Message,"^[A-Z_]{3,32}$")?e.Message:"WINDOW_UNAVAILABLE";
                Send(new {id=q==null?0:q.id,error=msg});
            }
        }
        Silence();
        CloseDetector();
        if(voice!=null)voice.Dispose();
    }
}
