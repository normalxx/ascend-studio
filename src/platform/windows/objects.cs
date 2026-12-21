// One local child per desktop session. No screenshots go through Electron
// IPC for detection. Closing the bridge also closes the child's stdin.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;

partial class Bridge {
    static Process detector;
    class Detection {
        public string name {get;set;}
        public int x {get;set;}
        public int y {get;set;}
        public int w {get;set;}
        public int h {get;set;}
        public double score {get;set;}
    }
    static void CloseDetector() {
        var child=detector;
        detector=null;
        if(child==null)return;
        try {child.StandardInput.Close();if(!child.WaitForExit(450))child.Kill();}
        catch(InvalidOperationException){}
        finally {child.Dispose();}
    }
    static bool OpenDetector() {
        if(detector!=null && !detector.HasExited) return true;
        CloseDetector();
        var root=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,".."));
        string node=Path.Combine(root,"node","node.exe"), dir=Path.Combine(root,"semantic");
        if(!File.Exists(node)||!File.Exists(Path.Combine(dir,"detect.mjs"))||
           !File.Exists(Path.Combine(dir,"model","yolox.onnx")))return false;
        var opts=new ProcessStartInfo(node,"detect.mjs") {
            WorkingDirectory=dir,UseShellExecute=false,CreateNoWindow=true,
            RedirectStandardInput=true,RedirectStandardOutput=true
        };
        opts.EnvironmentVariables.Remove("NODE_OPTIONS");
        opts.EnvironmentVariables.Remove("NODE_PATH");
        detector=Process.Start(opts);
        return true;
    }
    static List<Node> Objects(Frame frame,bool tracking=false) {
        var result=new List<Node>();
        if(!OpenDetector())return result;
        const int side=640;
        var scale=Math.Min((double)side/frame.width,(double)side/frame.height);
        int w=(int)Math.Round(frame.width*scale),h=(int)Math.Round(frame.height*scale);
        const int ox=0,oy=0;
        var bytes=new byte[side*side*3];
        for(int i=0;i<bytes.Length;i++)bytes[i]=114;
        for(int y=0;y<h;y++){
            int row=(int)(y/scale)*frame.width;
            for(int x=0;x<w;x++){
                int src=(row+(int)(x/scale))*4,dest=((y+oy)*side+ox+x)*3;
                bytes[dest]=frame.pixels[src];
                bytes[dest+1]=frame.pixels[src+1];
                bytes[dest+2]=frame.pixels[src+2];
            }
        }
        try {
            detector.StandardInput.BaseStream.Write(bytes,0,bytes.Length);
            detector.StandardInput.BaseStream.Flush();
            var task=detector.StandardOutput.ReadLineAsync();
            if(!task.Wait(4000)||task.Result==null||task.Result.Length>24000)throw new Exception();
            var rows=json.Deserialize<Detection[]>(task.Result);
            if(rows.Length>64)throw new Exception();
            foreach(var row in rows) {
                if(row.score<0.48||row.score>1||String.IsNullOrWhiteSpace(row.name)||row.name.Length>32||
                   row.x<0||row.y<0||row.w<10||row.h<10||row.x>side-row.w||row.y>side-row.h)throw new Exception();
                // A weak target cannot start a plan. After acquisition we
                // require two fresh matches of the same label and geometry.
                if(row.score<.65 || (!tracking && (rows.Count(n=>n.name==row.name)>1 ||
                   (Math.Max(row.w,row.h)<260 && row.score<.85))))continue;
                int left=Math.Max(0,row.x-ox),top=Math.Max(0,row.y-oy);
                int right=Math.Min(w,row.x+row.w-ox),bottom=Math.Min(h,row.y+row.h-oy);
                if(right-left<10||bottom-top<10)continue;
                result.Add(frame.Box(row.name,"Object",(int)(left/scale),(int)(top/scale),
                    (int)((right-left)/scale),(int)((bottom-top)/scale)));
            }
        } catch {CloseDetector();throw new Exception("VISION_UNAVAILABLE");}
        return result;
    }
}
