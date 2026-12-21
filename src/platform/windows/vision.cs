// Window-only pixels. No global capture, cursor motion or keyboard injection.
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Threading;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;

partial class Bridge {
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out RECT r);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h,ref Point p);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h,ref Point p);
    [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr h,Point p,uint flags);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
    class Frame {
        public byte[] pixels;
        public int width,height,left,top;
        public Frame(WindowInfo w) {
            RECT r; var origin=new Point(0,0);
            if (!GetClientRect(w.handle,out r)||!ClientToScreen(w.handle,ref origin)||
                r.r<12||r.b<12||r.r>4096||r.b>4096||(long)r.r*r.b>10000000) throw new Exception("WINDOW_SIZE");
            width=r.r;height=r.b;left=origin.X;top=origin.Y;
            using (var bmp=new Bitmap(width,height,PixelFormat.Format32bppRgb)) {
                using (var g=Graphics.FromImage(bmp)) {
                    IntPtr dc=g.GetHdc();
                    try { if(!PrintWindow(w.handle,dc,3)) throw new Exception("NO_PREVIEW"); }
                    finally {g.ReleaseHdc(dc);}
                }
                var b=bmp.LockBits(new Rectangle(0,0,width,height),ImageLockMode.ReadOnly,bmp.PixelFormat);
                try {
                    pixels=new byte[width*height*4];
                    Marshal.Copy(b.Scan0,pixels,0,pixels.Length);
                } finally {bmp.UnlockBits(b);}
            }
            Window(w.id);
        }
        public Node Box(string name,string kind,int x,int y,int w,int h) {
            return new Node {name=name,button=true,kind=kind,key=Guid.NewGuid().ToString("N"),
                value="",x=left+x,y=top+y,w=w,h=h};
        }
        // Flood fill compact saturated round components. Reject icons with
        // holes, long bars and tiny specks. Use the same classifier on retries.
        public IEnumerable<Node> Dots() {
            var mask=new byte[width*height];
            for(int i=0;i<mask.Length;i++) {
                int j=i*4,b=pixels[j],g=pixels[j+1],r=pixels[j+2];
                mask[i]=(byte)(r>165&&r>g+85&&r>b+80?1:g>145&&g>r+75&&g>b+60?2:b>170&&b>r+100&&b>g+60?3:0);
            }
            var names=new[]{"","red dot","green dot","blue dot"};
            var q=new int[mask.Length];
            for(int i=0;i<mask.Length;i++) {
                int c=mask[i]; if(c==0)continue;
                int n=1,x0=i%width,y0=i/width,x1=x0,y1=y0;
                q[0]=i;mask[i]=0;
                for(int k=0;k<n;k++) {
                    int a=q[k],x=a%width,y=a/width;
                    x0=Math.Min(x0,x);x1=Math.Max(x1,x);y0=Math.Min(y0,y);y1=Math.Max(y1,y);
                    if(x>0&&mask[a-1]==c){mask[a-1]=0;q[n++]=a-1;}
                    if(x+1<width&&mask[a+1]==c){mask[a+1]=0;q[n++]=a+1;}
                    if(y>0&&mask[a-width]==c){mask[a-width]=0;q[n++]=a-width;}
                    if(y+1<height&&mask[a+width]==c){mask[a+width]=0;q[n++]=a+width;}
                }
                int w=x1-x0+1,h=y1-y0+1;
                if(w<10||h<10||w>240||Math.Abs(w-h)>w*.12||n<w*h*.67||n>w*h*.89)continue;
                int inside=0;
                for(int k=0;k<n;k++){
                    double u=(q[k]%width-x0+.5)/w-.5,v=(q[k]/width-y0+.5)/h-.5;
                    if(u*u+v*v<=.26)inside++;
                }
                if(inside>=.96*n)yield return Box(names[c],"Dot",x0,y0,w,h);
            }
        }
        public IEnumerable<Node> Words() {
            var ocr=OcrEngine.TryCreateFromUserProfileLanguages();
            if(ocr==null)yield break;
            using(var bmp=SoftwareBitmap.CreateCopyFromBuffer(pixels.AsBuffer(),BitmapPixelFormat.Bgra8,width,height,BitmapAlphaMode.Ignore)) {
                var result=ocr.RecognizeAsync(bmp).AsTask().GetAwaiter().GetResult();
                foreach(var line in result.Lines) foreach(var word in line.Words) {
                    var rect=word.BoundingRect;
                    var label=word.Text.Trim();
                    if(label.Length>0 && label.Length<=64 && rect.Width>=4 && rect.Height>=6)
                        yield return Box(label,"OCR",(int)rect.X,(int)rect.Y,(int)rect.Width,(int)rect.Height);
                }
            }
        }
    }
    static List<Node> targets;
    static string scope;
    static List<Node> ObservePixels(WindowInfo w) {
        targets=null;scope=w.id;
        var image=new Frame(w);
        var next=image.Dots().Concat(image.Words()).Take(241).ToList();
        if(next.Count>240)throw new Exception("WINDOW_TOO_COMPLEX");
        if(next.Any(n=>System.Text.RegularExpressions.Regex.IsMatch(n.name,
            @"password|passwd|口令|密码|密钥|验证码|one.?time.code|secret|access.?token|credit.?card|card.?number|security.?code",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase)))throw new Exception("PRIVATE_CONTROL");
        // A plain coloured dot can resemble an object (e.g. a frisbee).
        // Prefer the measured shape when both cover the same region.
        var dots=next.Where(n=>n.kind=="Dot").ToList();
        next.AddRange(Objects(image).Where(item=>!dots.Any(d=>
            Math.Abs(item.x-d.x)<d.w/4 && Math.Abs(item.y-d.y)<d.h/4 &&
            Math.Abs(item.w-d.w)<d.w/3 && Math.Abs(item.h-d.h)<d.h/3)));
        if(next.Count>240)throw new Exception("WINDOW_TOO_COMPLEX");
        if(next.Count==0)throw new Exception("NO_TARGET");
        targets=next;
        return next;
    }
    static Node Match(Frame f,Node anchor) {
        var nodes=(anchor.kind=="Object"?Objects(f,true):anchor.kind=="Dot"?f.Dots():f.Words()).Where(item=>item.name==anchor.name).Take(2).ToList();
        if(nodes.Count!=1) throw new Exception("TARGET_LOST");
        var n=nodes[0];
        if(Math.Abs(n.w-anchor.w)>Math.Max(2,anchor.w/5)||Math.Abs(n.h-anchor.h)>Math.Max(2,anchor.h/5))
            throw new Exception("TARGET_CHANGED");
        return n;
    }
    static void LocalClick(WindowInfo w,Node target) {
        // Hit test within the selected client only. No global pointer or foreground switch.
        IntPtr h=w.contentPid==0?w.handle:w.content;
        int targetPid=w.contentPid==0?w.pid:w.contentPid;
        Point p=new Point(target.x+target.w/2,target.y+target.h/2);
        if(!ScreenToClient(h,ref p))throw new Exception("WINDOW_CHANGED");
        for(int depth=0;depth<12;depth++) {
            var sub=ChildWindowFromPointEx(h,p,7);
            if(sub==IntPtr.Zero)throw new Exception("TARGET_LOST");
            if(sub==h)break;
            int pid;
            if(GetWindowThreadProcessId(sub,out pid)==0||pid!=targetPid||GetParent(sub)!=h||
               !ClientToScreen(h,ref p)||!ScreenToClient(sub,ref p))throw new Exception("WINDOW_CHANGED");
            h=sub;
        }
        RECT bounds; int owner;
        if(!GetClientRect(h,out bounds)||p.X<0||p.Y<0||p.X>=bounds.r||p.Y>=bounds.b||
           GetWindowThreadProcessId(h,out owner)==0||owner!=targetPid)throw new Exception("WINDOW_CHANGED");
        Window(w.id);
        var xy=new IntPtr(p.X|(p.Y<<16));
        if((GetAsyncKeyState(27)&0x8000)!=0||!PostMessage(h,0x201,new IntPtr(1),xy)||
           !PostMessage(h,0x202,IntPtr.Zero,xy))throw new Exception("CANCELLED");
    }
    static object Track(WindowInfo w,Input q) {
        var anchor=scope==w.id&&targets!=null?targets.SingleOrDefault(n=>n.key==q.key):null;
        if(anchor==null||q.kind!=anchor.kind||q.name!=anchor.name)throw new Exception("TARGET_CHANGED");
        bool guide=q.op=="follow";
        Node node=anchor;
        int frames=0;
        var timer=System.Diagnostics.Stopwatch.StartNew();
        using(var pointer=new Highlight(anchor)) {
            do {
                if((GetAsyncKeyState(27)&0x8000)!=0) throw new Exception("CANCELLED");
                var f=new Frame(w);
                var next=Match(f,anchor);
                if(frames>0 && (Math.Abs(next.x-node.x)>Math.Max(96,node.w*3)||
                   Math.Abs(next.y-node.y)>Math.Max(96,node.h*3)))throw new Exception("TARGET_CHANGED");
                node=next;
                frames++;
                if(guide) {
                    pointer.Bounds=new Rectangle(node.x-6,node.y-6,node.w+12,node.h+12);
                    if(!pointer.Visible)pointer.Show();
                    System.Windows.Forms.Application.DoEvents();
                    Thread.Sleep(50);
                }
            } while(guide ? timer.ElapsedMilliseconds<1250 : frames<2);
        }
        if(!guide) {
            if(w.contentPid==0)LocalClick(w,node);
            else {
                // A hosted Calculator ignores window mouse messages. Locate by
                // OCR, then require a unique invokable button under that box.
                int x=node.x+node.w/2,y=node.y+node.h/2;
                var n=Read(w).SingleOrDefault(b=>b.button&&b.kind=="Button"&&
                    b.x<=x&&x<b.x+b.w&&b.y<=y&&y<b.y+b.h);
                if(n==null || node.kind!="OCR")throw new Exception("TARGET_CHANGED");
                var verify=Inspect(n.element);
                if(verify==null||verify.key!=n.key||!verify.button||verify.name!=n.name)
                    throw new Exception("TARGET_CHANGED");
                Window(w.id);
                ((System.Windows.Automation.InvokePattern)n.element.GetCurrentPattern(
                    System.Windows.Automation.InvokePattern.Pattern)).Invoke();
            }
        }
        return new {frames=frames,dx=node.x-anchor.x,dy=node.y-anchor.y};
    }
}
