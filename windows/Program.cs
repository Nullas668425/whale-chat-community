using System;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

[assembly: AssemblyTitle(WhaleChat.Program.AppName)]
[assembly: AssemblyDescription(WhaleChat.Program.AppName)]
[assembly: AssemblyProduct(WhaleChat.Program.AppName)]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]

namespace WhaleChat
{
    internal static class Program
    {
        internal const string AppName = "鲸语湾";

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static int Main(string[] args)
        {
            SetProcessDPIAware();
            // The legacy .NET Framework executable defaults to TLS 1.0.
            System.Net.ServicePointManager.SecurityProtocol = System.Net.SecurityProtocolType.Tls12;
            if (args.Length == 2 && args[0] == "--verify-compose")
            {
                var frame = new DispatcherFrame();
                int result = 4;
                Dispatcher.CurrentDispatcher.BeginInvoke(new Action(async () =>
                {
                    try
                    {
                        ValidateFixtureOrigin(args[1]);
                        await MainWindow.VerifyComposerAsync(args[1]);
                        result = 0;
                    }
                    catch (Exception error)
                    {
                        Console.Error.WriteLine(error);
                    }
                    finally { frame.Continue = false; }
                }));
                Dispatcher.PushFrame(frame);
                return result;
            }
            if (args.Length == 2 && args[0] == "--verify-api")
            {
                try { VerifyApiAsync(args[1]).GetAwaiter().GetResult(); return 0; }
                catch (Exception error) { System.Diagnostics.Debug.WriteLine(error.GetType().Name); return 2; }
            }
            if (args.Length == 2 && args[0] == "--verify-audio") return VerifyAudio(args[1]);

            bool sample = args.Length == 2 && args[0] == "--render-sample";
            var application = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
            var window = new MainWindow(!sample, initialize: !sample);
            if (sample)
            {
                window.ShowSample();
                window.ContentRendered += (s, e) => window.Dispatcher.BeginInvoke(DispatcherPriority.ApplicationIdle, new Action(() =>
                {
                    var content = (FrameworkElement)window.Content;
                    var rendered = new DrawingVisual();
                    const int padding = 24;
                    int width = (int)content.ActualWidth + padding * 2;
                    int height = (int)content.ActualHeight + padding * 2;
                    using (DrawingContext draw = rendered.RenderOpen())
                    {
                        draw.DrawRectangle(window.Background, null, new Rect(0, 0, width, height));
                    }
                    var bitmap = new RenderTargetBitmap(width, height, 96, 96, PixelFormats.Pbgra32);
                    bitmap.Render(rendered);
                    bitmap.Render(content);
                    var png = new PngBitmapEncoder();
                    png.Frames.Add(BitmapFrame.Create(bitmap));
                    using (var file = File.Create(args[1])) png.Save(file);
                    window.Close();
                }));
            }
            return application.Run(window);
        }

        private static void ValidateFixtureOrigin(string origin)
        {
            Uri address;
            if (!Uri.TryCreate(origin, UriKind.Absolute, out address) || !address.IsLoopback || address.Port == 3210)
                throw new InvalidOperationException("Verification only runs against an isolated localhost server.");
        }

        private static async Task VerifyApiAsync(string origin)
        {
            ValidateFixtureOrigin(origin);
            string email = Environment.GetEnvironmentVariable("WHALE_WINDOWS_TEST_EMAIL");
            string password = Environment.GetEnvironmentVariable("WHALE_WINDOWS_TEST_PASSWORD");
            if (String.IsNullOrEmpty(email) || String.IsNullOrEmpty(password))
                throw new InvalidOperationException("Missing fixture account.");
            using (var first = new ChatClient(origin))
            using (var second = new ChatClient(origin))
            {
                await first.LoginAsync(email, password);
                await second.LoginAsync(email, password);
                var initial = await second.MessagesAsync();
                var sample = initial.messages.FirstOrDefault(message => message.source == "qq" && (message.attachments ?? new Attachment[0]).Length >= 2);
                if (sample == null) throw new InvalidOperationException("QQ fixture not found.");
                foreach (var attachment in sample.attachments)
                {
                    if (attachment.status != "available") throw new InvalidOperationException("Fixture attachment unavailable.");
                    byte[] imageOrAudio = await first.GetAttachmentAsync(attachment.url);
                    if (imageOrAudio.Length == 0) throw new InvalidOperationException("Empty attachment.");
                    if (attachment.kind == "image")
                    {
                        using (var image = new MemoryStream(imageOrAudio))
                        {
                            var decoder = BitmapDecoder.Create(image, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
                            if (decoder.Frames[0].PixelWidth <= 0) throw new InvalidOperationException("Image decode failed.");
                        }
                    }
                }
                string request = Guid.NewGuid().ToString();
                var posted = await first.SendAsync(request, "Windows 自测消息");
                var retried = await first.SendAsync(request, "Windows 自测消息");
                if (posted.message.id != retried.message.id) throw new InvalidOperationException("Duplicate send.");
                var changed = await second.MessagesAsync("&after=" + initial.cursor);
                if (!changed.messages.Any(item => item.id == posted.message.id)) throw new InvalidOperationException("Second login did not sync.");
                byte[] imageFixture = LargeTestGif();
                string imageRequest = Guid.NewGuid().ToString();
                var imagePost = await first.SendAsync(imageRequest, "", Convert.ToBase64String(imageFixture));
                var photo = imagePost.message.attachments.Single();
                byte[] received = await second.GetAttachmentAsync(photo.url);
                if (!received.SequenceEqual(imageFixture)) throw new InvalidOperationException("App image did not round-trip.");
                var saved = await second.SaveStickerAsync(photo.id);
                if (saved.saved.already) throw new InvalidOperationException("Sticker was unexpectedly already saved.");
                var savedSticker = (await first.StickersAsync()).stickers.Single();
                if (!(await first.GetAttachmentAsync(savedSticker.url)).SequenceEqual(imageFixture))
                    throw new InvalidOperationException("Saved sticker did not sync.");
                var resent = await first.SendAsync(Guid.NewGuid().ToString(), "", stickerId: savedSticker.id);
                if (resent.message.attachments.Single().kind != "image")
                    throw new InvalidOperationException("Sticker did not send as an image.");
                string uploaded = null;
                using (var uploadStream = new MemoryStream(imageFixture))
                    uploaded = await first.UploadAsync(uploadStream, "image", null, id => uploaded = id);
                var inline = await first.SendMediaAsync(null, Guid.NewGuid().ToString(), "前后",
                    new object[] { new { assetId = uploaded, offset = 1 } });
                if (inline.message.text != "前后" || inline.message.attachments.Single().offset != 1)
                    throw new InvalidOperationException("Media position was not retained.");
                await first.LogoutAsync();
                await second.LogoutAsync();
            }
        }

        private static byte[] LargeTestGif()
        {
            byte[] pixel = new byte[] { 0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x01, 0x00, 0xFF, 0x00, 0x00, 0x00, 0x00, 0x00, 0x21, 0xF9, 0x04, 0x01, 0x0A, 0x00, 0x01, 0x00, 0x2C, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x4C, 0x01, 0x00, 0x3B };
            using (var output = new MemoryStream())
            {
                output.Write(pixel, 0, pixel.Length - 1);
                output.WriteByte(0x21);
                output.WriteByte(0xFE);
                byte[] comment = Enumerable.Repeat((byte)65, 255).ToArray();
                for (int block = 0; block < 8200; block++)
                {
                    output.WriteByte(255);
                    output.Write(comment, 0, comment.Length);
                }
                output.WriteByte(0);
                output.WriteByte(0x3B);
                return output.ToArray();
            }
        }

        private static int VerifyAudio(string fixture)
        {
            if (!Path.IsPathRooted(fixture) || !File.Exists(fixture) || !String.Equals(Path.GetExtension(fixture), ".wav", StringComparison.OrdinalIgnoreCase)) return 2;
            var player = new MediaPlayer();
            var frame = new DispatcherFrame();
            var timeout = new DispatcherTimer { Interval = TimeSpan.FromSeconds(12) };
            int status = 2;
            timeout.Tick += (s, e) => frame.Continue = false;
            player.MediaFailed += (s, e) => frame.Continue = false;
            player.MediaOpened += (s, e) =>
            {
                if (player.NaturalDuration.HasTimeSpan && player.NaturalDuration.TimeSpan > TimeSpan.Zero)
                {
                    player.Volume = 0;
                    player.Play();
                }
                else frame.Continue = false;
            };
            player.MediaEnded += (s, e) => { status = 0; frame.Continue = false; };
            try
            {
                player.Open(new Uri(fixture));
                timeout.Start();
                Dispatcher.PushFrame(frame);
                return status;
            }
            finally
            {
                timeout.Stop();
                player.Close();
            }
        }
    }
}
