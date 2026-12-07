using System;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;

namespace WhaleChat
{
    internal static class WebViewRuntime
    {
        private const string CoreName = "Microsoft.Web.WebView2.Core";
        private const string WpfName = "Microsoft.Web.WebView2.Wpf";
        private static readonly string DirectoryPath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WhaleChat", "WebView2", "1.0.3719.77");
        private static Assembly core;
        private static Assembly wpf;
        private static IntPtr loader;

        internal static void Register()
        {
            if (wpf != null) return;
            Directory.CreateDirectory(DirectoryPath);
            core = Assembly.LoadFrom(Extract(CoreName + ".dll", DirectoryPath, CoreName + ".dll"));
            wpf = Assembly.LoadFrom(Extract(WpfName + ".dll", DirectoryPath, WpfName + ".dll"));
            AppDomain.CurrentDomain.AssemblyResolve += (sender, args) =>
            {
                var name = new AssemblyName(args.Name).Name;
                if (name == CoreName) return core;
                if (name == WpfName) return wpf;
                return null;
            };
        }

        [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr LoadLibraryEx(string file, IntPtr reserved, uint flags);

        internal static void LoadNative()
        {
            if (loader != IntPtr.Zero) return;
            var architecture = Environment.Is64BitProcess ? "x64" : "x86";
            if (Environment.Is64BitProcess && Environment.GetEnvironmentVariable("PROCESSOR_ARCHITECTURE") == "ARM64")
                architecture = "arm64";
            var directory = Path.Combine(DirectoryPath, architecture);
            Directory.CreateDirectory(directory);
            var file = Extract("WebView2Loader." + architecture + ".dll", directory, "WebView2Loader.dll");
            loader = LoadLibraryEx(file, IntPtr.Zero, 0x100 | 0x800);
            if (loader == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
        }

        private static string Extract(string resource, string directory, string fileName)
        {
            var target = Path.Combine(directory, fileName);
            using (var source = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource))
            using (var expected = new MemoryStream())
            {
                source.CopyTo(expected);
                var data = expected.ToArray();
                if (File.Exists(target) && File.ReadAllBytes(target).SequenceEqual(data)) return target;
                var temporary = Path.Combine(directory, Guid.NewGuid().ToString("N") + ".tmp");
                try
                {
                    File.WriteAllBytes(temporary, data);
                    if (File.Exists(target)) File.Replace(temporary, target, null);
                    else File.Move(temporary, target);
                }
                finally { if (File.Exists(temporary)) File.Delete(temporary); }
                return target;
            }
        }
    }
}
