// Windows 10+. Each approved project check gets a fresh non-inheritable
// Job Object. Bind the job at process creation, before project code can run.
// This manages process lifetime. It does not sandbox files or the network.
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;

static class CheckJob {
    const int MaximumArgs = 18;
    const uint STARTF_USESTDHANDLES=0x100, EXTENDED_STARTUPINFO_PRESENT=0x80000,
        CREATE_NO_WINDOW=0x08000000, KILL_ON_JOB_CLOSE=0x2000;
    const int HandleList=0x20002, JobList=0x2000d;
    static readonly IntPtr None=IntPtr.Zero;

    [StructLayout(LayoutKind.Sequential)]
    struct Startup {
        public int size;
        public IntPtr reserved, desktop, title;
        public uint x, y, width, height, columns, rows, fill, flags;
        public short show, count;
        public IntPtr extra, input, output, error, attributes;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo {
        public IntPtr process, thread;
        public uint pid, tid;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Limits {
        public long processTime, jobTime;
        public uint flags;
        public UIntPtr min, max;
        public uint active;
        public UIntPtr affinity;
        public uint priority, scheduling;
        public long reads, writes, other, readBytes, writeBytes, otherBytes;
        public UIntPtr processLimit, jobLimit, processPeak, jobPeak;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Accounting {
        public long userTime, kernelTime, periodUserTime, periodKernelTime;
        public uint faults, processes, active, terminated;
    }
    [DllImport("kernel32.dll")] static extern IntPtr CreateJobObjectW(IntPtr security,IntPtr name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job,int type,ref Limits info,int length);
    [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job,uint code);
    [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job,int type,out Accounting info,int length,IntPtr read);
    [DllImport("kernel32.dll")] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr bytes);
    [DllImport("kernel32.dll")] static extern bool UpdateProcThreadAttribute(IntPtr list,int flags,IntPtr key,IntPtr value,IntPtr size,IntPtr old,IntPtr returned);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern bool CreateProcessW(string file,StringBuilder line,IntPtr processSecurity,IntPtr threadSecurity,
        bool inherit,uint flags,IntPtr env,string cwd,ref Startup start,out ProcessInfo result);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern IntPtr CreateFileW(string name,uint access,uint share,IntPtr security,uint mode,uint flags,IntPtr template);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr h,uint mask,uint flags);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h,uint ms);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process,out uint code);

    static void Require(bool ok) {
        if(!ok) throw new InvalidOperationException();
    }
    static bool Handle(IntPtr h) {return h!=None && h!=new IntPtr(-1);}
    static void Close(IntPtr h) {if(Handle(h)) CloseHandle(h);}
    static void SetList(IntPtr list,int key,IntPtr memory,params IntPtr[] handles) {
        for(int i=0;i<handles.Length;i++) {
            Require(Handle(handles[i]));
            if(key==HandleList) Require(SetHandleInformation(handles[i],1,1));
            Marshal.WriteIntPtr(memory,i*IntPtr.Size,handles[i]);
        }
        Require(UpdateProcThreadAttribute(list,0,new IntPtr(key),memory,new IntPtr(handles.Length*IntPtr.Size),None,None));
    }
    // Use the Windows argv convention even for paths with spaces and trailing slashes.
    static StringBuilder Command(string[] args) {
        var result=new StringBuilder();
        for(int i=1;i<args.Length;i++) {
            string arg=args[i];
            if(i!=1)result.Append(' ');
            result.Append('"');
            int slashes=0;
            foreach(char c in arg) {
                if(c=='\\') {slashes++;continue;}
                if(c=='"')result.Append('\\',slashes+1);
                result.Append('\\',slashes).Append(c);
                slashes=0;
            }
            result.Append('\\',2*slashes).Append('"');
        }
        Require(result.Length<32767);
        return result;
    }
    static ProcessInfo Start(IntPtr job,string[] args) {
        var s=new Startup{size=Marshal.SizeOf(typeof(Startup)),flags=STARTF_USESTDHANDLES};
        var bytes=None;
        InitializeProcThreadAttributeList(None,2,0,ref bytes);
        Require(bytes.ToInt64()>0 && bytes.ToInt64()<=65536);
        s.attributes=Marshal.AllocHGlobal(bytes);
        var handles=Marshal.AllocHGlobal(4*IntPtr.Size);
        bool initialized=false;
        try {
            initialized=InitializeProcThreadAttributeList(s.attributes,2,0,ref bytes);
            Require(initialized);
            s.input=CreateFileW("NUL",0x80000000,3,None,3,0,None);
            s.output=GetStdHandle(-11);
            s.error=GetStdHandle(-12);
            SetList(s.attributes,HandleList,handles,s.input,s.output,s.error);
            SetList(s.attributes,JobList,IntPtr.Add(handles,3*IntPtr.Size),job);
            ProcessInfo info;
            Require(CreateProcessW(args[1],Command(args),None,None,true,
                CREATE_NO_WINDOW|EXTENDED_STARTUPINFO_PRESENT,None,args[0],ref s,out info));
            return info;
        } finally {
            if(initialized) DeleteProcThreadAttributeList(s.attributes);
            Marshal.FreeHGlobal(s.attributes);
            Marshal.FreeHGlobal(handles);
            Close(s.input);
        }
    }
    static int Run(string[] args) {
        Require(args.Length>=3 && args.Length<=MaximumArgs && Path.IsPathRooted(args[0]) &&
                Path.IsPathRooted(args[1]) && args[1].EndsWith(".exe",StringComparison.OrdinalIgnoreCase));
        IntPtr job=CreateJobObjectW(None,None);
        Require(Handle(job));
        var child=new ProcessInfo();
        try {
            var limits=new Limits{flags=KILL_ON_JOB_CLOSE};
            Require(SetInformationJobObject(job,9,ref limits,Marshal.SizeOf(typeof(Limits))));
            var cancelled=new ManualResetEvent(false);
            // Only the launcher receives this pipe. EOF covers a crashed parent.
            ThreadPool.QueueUserWorkItem(delegate {
                try {Console.OpenStandardInput().ReadByte();} catch {}
                cancelled.Set();
            });
            child=Start(job,args);
            Close(child.thread);
            int status=130;
            while(!cancelled.WaitOne(0)) {
                uint wait=WaitForSingleObject(child.process,40);
                if(wait==258)continue;
                uint result;
                Require(wait==0);
                Require(GetExitCodeProcess(child.process,out result));
                status=unchecked((int)result);
                break;
            }
            // A successful test can still leave a daemon behind.
            Require(TerminateJobObject(job,130));
            for(int i=0;i<200;i++) {
                Accounting state;
                Require(QueryInformationJobObject(job,1,out state,Marshal.SizeOf(typeof(Accounting)),None));
                if(state.active==0)return status;
                Thread.Sleep(10);
            }
            throw new TimeoutException();
        } finally {
            Close(job);
            Close(child.process);
        }
    }
    public static int Main(string[] args) {
        try {return Run(args);}
        catch {Console.Error.WriteLine("Project process group unavailable.");return 125;}
    }
}
