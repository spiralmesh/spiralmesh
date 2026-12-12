# A child of this supervisor starts inside a non-breakaway Windows Job Object.
# Exit zero has one meaning: the primary exited and the kernel reported zero remaining processes.
param([string]$InteractiveSpec)
$ErrorActionPreference = 'Stop'
try {
    $ownerPid = 0
    if ($InteractiveSpec) {
        $spec = ConvertFrom-Json ([IO.File]::ReadAllText($InteractiveSpec))
        [string[]]$launch = $spec.argv
        $stopFile = $spec.stopFile
        $ownerPid = [int]$spec.ownerPid
        if ($ownerPid -le 0) { throw 'Invalid supervisor' }
    } else {
        [string[]]$launch = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:SPRLM_NATIVE_JOB_SPEC)))
        $stopFile = $env:SPRLM_NATIVE_STOP_FILE
    }
    Remove-Item Env:SPRLM_NATIVE_STOP_FILE -ErrorAction SilentlyContinue
    Remove-Item Env:SPRLM_NATIVE_JOB_SPEC -ErrorAction SilentlyContinue
    Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;

public static class SpiralNativeJob {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Startup {
        public int size;
        public IntPtr reserved, desktop, title;
        public uint x, y, width, height, xCount, yCount, fill, flags;
        public short show, reserved2;
        public IntPtr bytes, stdin, stdout, stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedStartup { public Startup basic; public IntPtr attributes; }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo { public IntPtr process, thread; public uint processId, threadId; }
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits {
        public long processTime, jobTime; public uint flags;
        public UIntPtr minMemory, maxMemory; public uint processLimit;
        public UIntPtr affinity; public uint priority, scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Limits {
        public BasicLimits basic;
        public ulong reads, writes, other, readBytes, writeBytes, otherBytes;
        public UIntPtr processMemory, jobMemory, peakProcess, peakJob;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Accounting {
        public long user, kernel, periodUser, periodKernel;
        public uint faults, totalProcesses, activeProcesses, terminated;
    }
    [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr attributes, IntPtr name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits info, uint size);
    [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting info, uint size, IntPtr used);
    [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll")] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref IntPtr bytes);
    [DllImport("kernel32.dll")] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr key, IntPtr value, IntPtr size, IntPtr prev, IntPtr used);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern bool DuplicateHandle(IntPtr from, IntPtr handle, IntPtr to, out IntPtr duplicate, uint access, bool inherit, uint opts);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcess(string exe, StringBuilder line, IntPtr processAttributes, IntPtr threadAttributes,
        bool inherit, uint flags, IntPtr environment, IntPtr directory, ref ExtendedStartup startup, out ProcessInfo info);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    static string Quote(string s) {
        var q = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in s) {
            if (c == '\\') { slashes++; continue; }
            q.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
            q.Append(c);
            slashes = 0;
        }
        return q.Append('\\', slashes * 2).Append('"').ToString();
    }
    static void Check(bool ok) { if (!ok) throw new InvalidOperationException("Job supervision unavailable."); }
    public static int Run(string[] argv, string stopFile, int ownerPid) {
        Check(argv.Length>0 && System.IO.Path.IsPathRooted(argv[0]));
        IntPtr job=CreateJobObject(IntPtr.Zero,IntPtr.Zero), size=IntPtr.Zero, list=IntPtr.Zero, handles=IntPtr.Zero, jobs=IntPtr.Zero;
        var io=new IntPtr[3]; var pi=new ProcessInfo();
        bool initialized=false, interactive=ownerPid>0;
        IntPtr owner=IntPtr.Zero;
        try {
            Check(job!=IntPtr.Zero);
            var limits=new Limits(); limits.basic.flags=0x2000; // KILL_ON_JOB_CLOSE
            Check(SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(Limits))));
            if (interactive) { owner=OpenProcess(0x00100000,false,ownerPid); Check(owner!=IntPtr.Zero); }
            int count=interactive ? 1 : 2;
            InitializeProcThreadAttributeList(IntPtr.Zero,count,0,ref size);
            Check(size.ToInt64()>0);
            list=Marshal.AllocHGlobal(size);
            Check(InitializeProcThreadAttributeList(list,count,0,ref size)); initialized=true;
            handles=Marshal.AllocHGlobal(3*IntPtr.Size); jobs=Marshal.AllocHGlobal(IntPtr.Size);
            for(int i=0;!interactive && i<3;i++) {
                Check(DuplicateHandle(GetCurrentProcess(),GetStdHandle(-10-i),GetCurrentProcess(),out io[i],0,true,2));
                Marshal.WriteIntPtr(handles,i*IntPtr.Size,io[i]);
            }
            Marshal.WriteIntPtr(jobs,job);
            if (!interactive) Check(UpdateProcThreadAttribute(list,0,new IntPtr(0x20002),handles,new IntPtr(3*IntPtr.Size),IntPtr.Zero,IntPtr.Zero));
            Check(UpdateProcThreadAttribute(list,0,new IntPtr(0x2000D),jobs,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero));
            var info=new ExtendedStartup(); info.attributes=list; info.basic.size=Marshal.SizeOf(typeof(ExtendedStartup));
            if (!interactive) { info.basic.flags=0x100; info.basic.stdin=io[0]; info.basic.stdout=io[1]; info.basic.stderr=io[2]; }
            var command=new StringBuilder(String.Join(" ",Array.ConvertAll(argv,Quote)));
            Check(!System.IO.File.Exists(stopFile));
            if(interactive) Check(WaitForSingleObject(owner,0)==0x102);
            Check(CreateProcess(argv[0],command,IntPtr.Zero,IntPtr.Zero,!interactive,interactive ? 0x00080010u : 0x08080000u,IntPtr.Zero,IntPtr.Zero,ref info,out pi));
            while (!System.IO.File.Exists(stopFile) && (!interactive || WaitForSingleObject(owner,0)==0x102)) {
                uint wait=WaitForSingleObject(pi.process,50);
                if(wait==0)break;
                Check(wait==0x102);
            }
            Check(TerminateJobObject(job,1));
            for(int i=0;i<100;i++) {
                Accounting a; Check(QueryInformationJobObject(job,1,out a,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero));
                if(a.activeProcesses==0)return 0;
                Thread.Sleep(30);
            }
            return 2;
        } finally {
            if(pi.thread!=IntPtr.Zero)CloseHandle(pi.thread);
            if(pi.process!=IntPtr.Zero)CloseHandle(pi.process);
            if(job!=IntPtr.Zero)CloseHandle(job);
            if(owner!=IntPtr.Zero)CloseHandle(owner);
            foreach(IntPtr h in io)if(h!=IntPtr.Zero)CloseHandle(h);
            if(initialized)DeleteProcThreadAttributeList(list);
            if(list!=IntPtr.Zero)Marshal.FreeHGlobal(list);
            if(handles!=IntPtr.Zero)Marshal.FreeHGlobal(handles);
            if(jobs!=IntPtr.Zero)Marshal.FreeHGlobal(jobs);
        }
    }
}
"@
    exit [SpiralNativeJob]::Run($launch, $stopFile, $ownerPid)
} catch {
    [Console]::Error.WriteLine('SPIRALMESH could not verify Windows process containment.')
    exit 2
}
