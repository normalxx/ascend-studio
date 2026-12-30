using System;
using System.Text;
using System.Security.Cryptography;

// Only a single tagged, user-bound session key is wrapped here. Neither
// arbitrary data nor a password is accepted on the command line.
static class SessionKey {
    public static void Run() {
        if (!Console.IsInputRedirected || !Console.IsOutputRedirected) {
            Environment.ExitCode=1;
            return;
        }
        byte[] key=null;
        var domain=Encoding.UTF8.GetBytes("Ascend Studio local agent key v1");
        try {
            var value=Console.ReadLine();
            if (value==null || value.Length>4096)throw new FormatException();
            byte[] wrapped;
            if (value.Length==0) {
                key=new byte[32];
                using (var provider=RandomNumberGenerator.Create())provider.GetBytes(key);
                wrapped=ProtectedData.Protect(key,domain,DataProtectionScope.CurrentUser);
            } else {
                wrapped=Convert.FromBase64String(value);
                key=ProtectedData.Unprotect(wrapped,domain,DataProtectionScope.CurrentUser);
            }
            if (key.Length!=32)throw new FormatException();
            Console.WriteLine(Convert.ToBase64String(wrapped));
            Console.WriteLine(Convert.ToBase64String(key));
        } catch {
            Environment.ExitCode=1;
        } finally {
            if (key!=null)Array.Clear(key,0,key.Length);
        }
    }
}
