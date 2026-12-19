using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("安装" + Setup.Name)]
[assembly: AssemblyProduct(Setup.Name)]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]

internal static class Setup
{
    internal const string Name = "鲸语湾";
    private const string App = "WhaleChatCommunity.exe";
    private const string Maintenance = "WhaleChatCommunityMaintenance.exe";
    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\WhaleChatCommunity";
    private static readonly string DefaultInstallRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "WhaleChatCommunity");
    private static readonly string ProgramsFolder = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
    private static readonly string Shortcut = Path.Combine(ProgramsFolder, Name + ".lnk");
    private static readonly string PreviousShortcut = Path.Combine(ProgramsFolder, "鲸鲸聊天自建版.lnk");

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try
        {
            if (args.Length == 1 && args[0] == "--verify-package")
            {
                VerifyPackage();
                return 0;
            }
            if (args.Length == 2 && args[0] == "--commit-uninstall")
            {
                int parent;
                if (!Int32.TryParse(args[1], out parent)) return 1;
                try { using (Process process = Process.GetProcessById(parent)) if (!process.WaitForExit(10000)) return 1; }
                catch (ArgumentException) { }
                Uninstall();
                MessageBox.Show(Name + "已卸载。登录设置仍保存在当前用户的应用数据目录。", Name, MessageBoxButtons.OK, MessageBoxIcon.Information);
                return 0;
            }
            if (args.Length == 1 && args[0] == "--uninstall")
            {
                if (MessageBox.Show("确定卸载" + Name + "？", Name, MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return 0;
                string temporary = Path.Combine(Path.GetTempPath(), "WhaleChatUninstall-" + Guid.NewGuid().ToString("N") + ".exe");
                File.Copy(Assembly.GetExecutingAssembly().Location, temporary);
                Process.Start(new ProcessStartInfo(temporary, "--commit-uninstall " + Process.GetCurrentProcess().Id) { UseShellExecute = true });
                return 0;
            }
            Application.Run(CreateForm());
            return 0;
        }
        catch (Exception error)
        {
            if (args.Length != 1 || args[0] != "--verify-package") MessageBox.Show(error.Message, Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static Form CreateForm()
    {
        var form = new Form
        {
            Text = "安装" + Name, Width = 650, Height = 345, StartPosition = FormStartPosition.CenterScreen,
            FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false,
            BackColor = Color.FromArgb(14, 26, 46), ForeColor = Color.FromArgb(238, 247, 255),
            Font = new Font("Microsoft YaHei UI", 10f)
        };
        Icon fromFile = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location);
        if (fromFile != null) form.Icon = fromFile;
        form.Controls.Add(new Label
        {
            Text = "安装" + Name, Font = new Font(form.Font.FontFamily, 22f, FontStyle.Bold), ForeColor = Color.FromArgb(238, 247, 255),
            Bounds = new Rectangle(24, 19, 575, 45)
        });
        form.Controls.Add(new Label
        {
            Text = "选择安装位置。安装后可从开始菜单打开。",
            ForeColor = Color.FromArgb(156, 189, 218), Bounds = new Rectangle(25, 76, 575, 26)
        });
        form.Controls.Add(new Label
        {
            Text = "安装位置", ForeColor = Color.FromArgb(182, 214, 238), Bounds = new Rectangle(26, 107, 120, 24)
        });
        var path = new TextBox
        {
            ReadOnly = false, Text = CurrentInstallRoot(), Bounds = new Rectangle(26, 132, 492, 27), TabStop = true,
            BackColor = Color.FromArgb(10, 20, 36), ForeColor = Color.FromArgb(238, 247, 255),
            BorderStyle = BorderStyle.FixedSingle, AccessibleName = "安装位置"
        };
        form.Controls.Add(path);
        var browse = new Button
        {
            Text = "浏览…", Bounds = new Rectangle(528, 130, 96, 31), TabStop = true, FlatStyle = FlatStyle.Flat,
            BackColor = Color.FromArgb(28, 52, 82), ForeColor = Color.FromArgb(232, 245, 255)
        };
        browse.FlatAppearance.BorderColor = Color.FromArgb(62, 106, 146);
        form.Controls.Add(browse);
        var launch = new CheckBox
        {
            Text = "安装后打开" + Name, Checked = true, Bounds = new Rectangle(25, 178, 300, 30),
            ForeColor = Color.FromArgb(210, 232, 248)
        };
        form.Controls.Add(launch);
        var install = new Button
        {
            Text = "安装", Bounds = new Rectangle(494, 242, 130, 37), FlatStyle = FlatStyle.Flat,
            ForeColor = Color.White, BackColor = Color.FromArgb(28, 132, 186)
        };
        install.FlatAppearance.BorderSize = 0;
        var cancel = new Button
        {
            Text = "取消", Bounds = new Rectangle(398, 242, 84, 37), DialogResult = DialogResult.Cancel,
            FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(24, 45, 72), ForeColor = Color.FromArgb(210, 232, 248)
        };
        cancel.FlatAppearance.BorderColor = Color.FromArgb(56, 94, 130);
        form.Controls.Add(install);
        form.Controls.Add(cancel);
        form.AcceptButton = install;
        form.CancelButton = cancel;
        cancel.Click += (s, e) => form.Close();
        browse.Click += (s, e) =>
        {
            using (var dialog = new FolderBrowserDialog())
            {
                dialog.Description = "选择" + Name + "的安装文件夹";
                dialog.ShowNewFolderButton = true;
                string current = SafeFullPath(path.Text);
                while (!String.IsNullOrEmpty(current) && !Directory.Exists(current)) current = Path.GetDirectoryName(current);
                dialog.SelectedPath = String.IsNullOrEmpty(current)
                    ? Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)
                    : current;
                if (dialog.ShowDialog(form) == DialogResult.OK) path.Text = dialog.SelectedPath;
            }
        };
        install.Click += (s, e) =>
        {
            install.Enabled = false;
            try
            {
                string installRoot = NormalizeInstallRoot(path.Text);
                Install(installRoot);
                path.Text = installRoot;
                if (launch.Checked) Process.Start(new ProcessStartInfo(Path.Combine(installRoot, App)) { UseShellExecute = true });
                form.Close();
            }
            catch (Exception error) { MessageBox.Show(form, error.Message, Name, MessageBoxButtons.OK, MessageBoxIcon.Error); install.Enabled = true; }
        };
        return form;
    }

    private static void VerifyPackage()
    {
        using (Stream source = Assembly.GetExecutingAssembly().GetManifestResourceStream(App))
        {
            if (source == null || source.Length < 4096 || source.ReadByte() != 'M' || source.ReadByte() != 'Z')
                throw new InvalidDataException("安装包不完整。");
        }
    }

    private static string SafeFullPath(string value)
    {
        try { return Path.GetFullPath(value.Trim().Trim('"')); }
        catch { return null; }
    }

    private static string NormalizeInstallRoot(string value)
    {
        if (String.IsNullOrWhiteSpace(value) || String.IsNullOrWhiteSpace(value.Trim().Trim('"')))
            throw new ArgumentException("请选择安装位置。");
        string candidate = value.Trim().Trim('"');
        string suppliedRoot = Path.GetPathRoot(candidate);
        if (!Path.IsPathRooted(candidate) || String.IsNullOrEmpty(suppliedRoot)
                || suppliedRoot == Path.DirectorySeparatorChar.ToString()
                || suppliedRoot == Path.AltDirectorySeparatorChar.ToString()
                || suppliedRoot.EndsWith(":", StringComparison.Ordinal))
            throw new ArgumentException("安装位置必须是完整路径，例如 D:\\Apps\\WhaleChat。");
        string full = Path.GetFullPath(candidate).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        string root = Path.GetPathRoot(full);
        if (String.IsNullOrEmpty(root) || String.Equals(full, root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar), StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("不能直接安装到磁盘根目录，请在里面新建一个文件夹。");
        return full;
    }

    private static string CurrentInstallRoot()
    {
        using (RegistryKey registration = Registry.CurrentUser.OpenSubKey(UninstallKey))
        {
            string configured = registration == null ? null : registration.GetValue("InstallLocation") as string;
            if (!String.IsNullOrWhiteSpace(configured))
            {
                try { return NormalizeInstallRoot(configured); }
                catch { }
            }
        }
        return DefaultInstallRoot;
    }

    private static void Install(string installRoot)
    {
        Directory.CreateDirectory(installRoot);
        string target = Path.Combine(installRoot, App);
        try
        {
            VerifyPackage();
            using (Stream source = Assembly.GetExecutingAssembly().GetManifestResourceStream(App))
                CommitFile(source, target);
            string installerPath = Assembly.GetExecutingAssembly().Location;
            string maintenancePath = Path.Combine(installRoot, Maintenance);
            if (!String.Equals(installerPath, maintenancePath, StringComparison.OrdinalIgnoreCase))
                using (Stream source = File.OpenRead(installerPath)) CommitFile(source, maintenancePath);
            CreateShortcut(target, installRoot);
            using (RegistryKey registration = Registry.CurrentUser.CreateSubKey(UninstallKey))
            {
                registration.SetValue("DisplayName", Name);
                registration.SetValue("DisplayVersion", "1.1.0");
                registration.SetValue("InstallLocation", installRoot);
                registration.SetValue("DisplayIcon", target);
                registration.SetValue("UninstallString", "\"" + maintenancePath + "\" --uninstall");
                registration.SetValue("NoModify", 1, RegistryValueKind.DWord);
                registration.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            }
        }
        catch (IOException error)
        {
            throw new IOException("请关闭正在运行的" + Name + "，再重试安装。", error);
        }
    }

    private static void CommitFile(Stream source, string target)
    {
        string pending = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var output = new FileStream(pending, FileMode.CreateNew, FileAccess.Write)) source.CopyTo(output);
            if (File.Exists(target)) File.Replace(pending, target, null);
            else File.Move(pending, target);
        }
        finally { if (File.Exists(pending)) File.Delete(pending); }
    }

    private static void CreateShortcut(string target, string installRoot)
    {
        Type shell = Type.GetTypeFromProgID("WScript.Shell");
        if (shell == null) return;
        object shellInstance = Activator.CreateInstance(shell);
        object link = shell.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shellInstance, new object[] { Shortcut });
        Type kind = link.GetType();
        kind.InvokeMember("TargetPath", BindingFlags.SetProperty, null, link, new object[] { target });
        kind.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, link, new object[] { installRoot });
        kind.InvokeMember("Save", BindingFlags.InvokeMethod, null, link, null);

        if (File.Exists(PreviousShortcut))
        {
            object previousLink = shell.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shellInstance, new object[] { PreviousShortcut });
            string previousTarget = (string)kind.InvokeMember("TargetPath", BindingFlags.GetProperty, null, previousLink, null);
            if (String.Equals(previousTarget, Path.Combine(CurrentInstallRoot(), App), StringComparison.OrdinalIgnoreCase))
                File.Delete(PreviousShortcut);
        }
    }

    private static void Uninstall()
    {
        string installRoot = CurrentInstallRoot();
        File.Delete(Path.Combine(installRoot, App));
        File.Delete(Path.Combine(installRoot, Maintenance));
        File.Delete(Shortcut);
        Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false);
        if (Directory.Exists(installRoot) && Directory.GetFileSystemEntries(installRoot).Length == 0) Directory.Delete(installRoot);
    }
}
