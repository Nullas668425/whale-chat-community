using System;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace WhaleChat
{
    internal sealed partial class MainWindow
    {
        private Window nestWindow;

        private void OpenWhaleNest(long whaleId, long groupId, NestDetails details, bool owned)
        {
            try
            {
                WebViewRuntime.Register();
                OpenNestWindow(whaleId, groupId, details, owned);
            }
            catch (Exception error)
            {
                System.Diagnostics.Debug.WriteLine(error);
                MessageBox.Show(this, "鲸鲸的小窝暂时无法打开。", "鲸鲸的窝");
            }
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private void OpenNestWindow(long whaleId, long groupId, NestDetails details, bool owned)
        {
            if (nestWindow != null)
            {
                nestWindow.Close();
            }
            var window = new WhaleNestWindow(client, whaleId, groupId, details, owned);
            window.Closed += (s, e) => nestWindow = null;
            window.Show();
            nestWindow = window;
        }

        private void CloseWhaleNest() { if (nestWindow != null) nestWindow.Close(); }

        private sealed class WhaleNestWindow : Window
        {
            private const string PageUri = "https://nest.whalechat.local/";
            private readonly ChatClient connection;
            private readonly Grid surface = new Grid();
            private readonly JavaScriptSerializer wire = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
            private readonly string visitEndpoint;
            private readonly string storageKey;
            private object pack;
            private WebView2 view;
            private bool closed;

            internal WhaleNestWindow(ChatClient connection, long whaleId, long groupId, NestDetails details, bool owned)
            {
                this.connection = connection;
                Title = details.whale.name + "的小窝";
                pack = details.pack;
                visitEndpoint = "/api/whales/" + whaleId + "/nest/visit?group=" + groupId;
                storageKey = connection.Origin + "#" + whaleId;
                Icon = Asset("icon.png");
                FontFamily = new System.Windows.Media.FontFamily("Microsoft YaHei UI, Segoe UI");
                Width = 950;
                Height = 710;
                MinWidth = 440;
                MinHeight = 370;
                WindowStartupLocation = WindowStartupLocation.CenterScreen;
                Background = Paint("#19223C");

                var root = new DockPanel();
                var header = new DockPanel { Margin = new Thickness(14, 7, 14, 7) };
                var back = MakeButton("关闭小窝", false);
                back.Click += (s, e) => Close();
                DockPanel.SetDock(back, Dock.Right);
                header.Children.Add(back);
                if (owned)
                {
                    var import = MakeButton("导入素材包", false);
                    import.Click += async (s, e) => await ImportAsync();
                    DockPanel.SetDock(import, Dock.Right);
                    header.Children.Add(import);
                }
                header.Children.Add(Label("戳一戳 · 喂饭", 13, Paint("#D3DEFF")));
                DockPanel.SetDock(header, Dock.Top);
                root.Children.Add(header);
                root.Children.Add(surface);
                Content = root;
                PreviewKeyDown += (s, e) => { if (e.Key == Key.Escape) Close(); };
                Loaded += async (s, e) => await InitializeAsync();
                Closed += (s, e) =>
                {
                    closed = true;
                    if (view != null) view.Dispose();
                };
            }

            private async Task InitializeAsync()
            {
                try
                {
                    WebViewRuntime.LoadNative();
                    var data = Path.Combine(ChatClient.DataDirectory, "NestBrowser");
                    var environment = await CoreWebView2Environment.CreateAsync(null, data);
                    if (closed) return;
                    view = new WebView2 { DefaultBackgroundColor = System.Drawing.Color.FromArgb(25, 34, 60) };
                    surface.Children.Add(view);
                    await view.EnsureCoreWebView2Async(environment);
                    if (closed) return;
                    var page = view.CoreWebView2;
                    page.Settings.AreDevToolsEnabled = false;
                    page.Settings.AreDefaultContextMenusEnabled = false;
                    page.Settings.IsStatusBarEnabled = false;
                    page.NavigationStarting += (s, e) => { e.Cancel = e.Uri != PageUri; };
                    page.AddWebResourceRequestedFilter(PageUri + "*", CoreWebView2WebResourceContext.All);
                    page.WebResourceRequested += (s, e) =>
                    {
                        if (e.Request.Uri == PageUri)
                        {
                            var content = Assembly.GetExecutingAssembly().GetManifestResourceStream("whale_nest.html");
                            e.Response = environment.CreateWebResourceResponse(content, 200, "OK",
                                "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store");
                        }
                        else e.Response = environment.CreateWebResourceResponse(null, 404, "Not Found", "");
                    };
                    page.NewWindowRequested += (s, e) => { e.Handled = true; };
                    page.PermissionRequested += (s, e) => { e.State = CoreWebView2PermissionState.Deny; };
                    page.WebMessageReceived += async (s, e) =>
                    {
                        if (e.Source == PageUri) await ReceiveAsync(e.TryGetWebMessageAsString());
                    };
                    page.Navigate(PageUri);
                }
                catch (Exception error)
                {
                    System.Diagnostics.Debug.WriteLine(error);
                    if (closed) return;
                    if (view != null) view.Dispose();
                    surface.Children.Clear();
                    var problem = Label("鲸鲸的小窝暂时无法打开。请检查 Microsoft Edge WebView2 运行时后再试。", 15, Paint("#D3DEFF"));
                    problem.Margin = new Thickness(22);
                    surface.Children.Add(problem);
                }
            }

            private void Send(object message)
            {
                if (!closed && view != null && view.CoreWebView2 != null)
                    view.CoreWebView2.PostWebMessageAsJson(wire.Serialize(message));
            }

            private async Task ReceiveAsync(string message)
            {
                if (closed || String.IsNullOrEmpty(message) || message.Length > 512) return;
                NestRequest item;
                try { item = wire.Deserialize<NestRequest>(message); }
                catch (Exception) { return; }
                if (item == null) return;
                if (item.type == "ready")
                {
                    Send(new { type = "configuration", memory = true, pack, storageKey });
                    return;
                }
                if (item.type != "event" || !NestRequest.ValidId(item.id)
                    || (item.action != "enter" && item.action != "poke" && item.action != "feed")) return;
                try
                {
                    await connection.JsonAsync<object>(System.Net.Http.HttpMethod.Post, visitEndpoint, item);
                    Send(new { id = item.id, status = "done", reply = item.action == "poke" ? "噗噜！" : null });
                }
                catch (Exception) { Send(new { id = item.id, status = "failed" }); }
            }

            private async Task ImportAsync()
            {
                try
                {
                    var picker = new Microsoft.Win32.OpenFileDialog { Filter = "小窝素材包（JSON）|*.json" };
                    if (picker.ShowDialog(this) != true) return;
                    var file = new FileInfo(picker.FileName);
                    if (file.Length > 4000000) throw new ArgumentException("素材包不能超过 4 MB。");
                    var submitted = wire.DeserializeObject(File.ReadAllText(file.FullName));
                    var candidate = (await connection.JsonAsync<NestDetails>(System.Net.Http.HttpMethod.Post,
                        "/api/whales/me/nest/preview", submitted)).pack;
                    Send(new { type = "pack", pack = candidate });
                    // Let the WebView render a preview before asking whether to use it.
                    await Task.Delay(250);
                    if (closed) return;
                    if (MessageBox.Show(this, "使用预览中的素材包？", "预览小窝", MessageBoxButton.YesNo) == MessageBoxResult.Yes)
                    {
                        await connection.JsonAsync<object>(System.Net.Http.HttpMethod.Put, "/api/whales/me/nest", candidate);
                        pack = candidate;
                    }
                }
                catch (Exception error) { MessageBox.Show(this, Reason(error, "无法导入小窝素材包。")); }
                finally { Send(new { type = "pack", pack }); }
            }
        }
    }

    public sealed class NestRequest
    {
        public string type { get; set; }
        public string id { get; set; }
        public string action { get; set; }
        public string pose { get; set; }
        public string place { get; set; }

        internal static bool ValidId(string value)
        {
            return value != null && System.Text.RegularExpressions.Regex.IsMatch(value, "\\A[a-f0-9]{32}\\z");
        }
    }

    public sealed class NestResponse
    {
        public string id { get; set; }
        public string status { get; set; }
        public string reply { get; set; }
        public NestActivity activity { get; set; }
    }

    public sealed class NestPresence
    {
        public bool? qqBusy { get; set; }
    }

    public sealed class NestActivity
    {
        public string action { get; set; }
        public string pose { get; set; }
        public string place { get; set; }
    }
}
