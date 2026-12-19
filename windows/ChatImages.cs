using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace WhaleChat
{
    internal sealed partial class MainWindow
    {
        private const int ChatImageLimit = 10 * 1024 * 1024;
        private const int ChatVideoLimit = 200 * 1024 * 1024;
        private readonly Dictionary<string, Task<BitmapSource>> imagePreviews = new Dictionary<string, Task<BitmapSource>>();
        private readonly SemaphoreSlim previewRequests = new SemaphoreSlim(3);
        private List<DraftMedia> pendingMedia;
        private Border stickerShelf;
        private WrapPanel stickerTiles;
        private TextBlock stickerStatus;
        private int stickerPage;

        private sealed class DraftMedia
        {
            internal string Kind;
            internal string Path;
            internal byte[] Bytes;
            internal BitmapSource Preview;
            internal long? StickerId;
            internal string UploadId;
            internal int Offset;

            internal Stream Open()
            {
                return Bytes != null ? (Stream)new MemoryStream(Bytes, false)
                    : new FileStream(Path, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, true);
            }
        }

        internal static async Task VerifyComposerAsync(string origin)
        {
            var window = new MainWindow(false, initialize: false)
            {
                ShowActivated = false, ShowInTaskbar = false, Opacity = 0
            };
            try
            {
                window.client = new ChatClient(origin);
                var auth = await window.client.LoginAsync(Environment.GetEnvironmentVariable("WHALE_WINDOWS_TEST_EMAIL"),
                    Environment.GetEnvironmentVariable("WHALE_WINDOWS_TEST_PASSWORD"));
                window.account = auth.account;
                window.BuildShell();
                window.BuildChatView();
                window.Show();
                window.UpdateLayout();

                var paragraph = (Paragraph)window.draft.Document.Blocks.FirstBlock;
                var run = new Run("前后");
                paragraph.Inlines.Add(run);
                window.draft.CaretPosition = run.ContentStart.GetPositionAtOffset(1);
                var bitmap = BitmapSource.Create(2, 2, 96, 96, PixelFormats.Bgr24, null,
                    new byte[12], 6);
                if (!window.PasteChatImage(new DataObject(DataFormats.Bitmap, bitmap)))
                    throw new InvalidOperationException("The composer rejected a clipboard bitmap.");

                await window.SendAsync();
                var sentPhoto = window.messages.Values.Single();
                var photo = sentPhoto.attachments.Single();
                if (sentPhoto.text != "前后" || photo.offset != 1 || photo.kind != "image" || !window.send.IsEnabled)
                    throw new InvalidOperationException("The composer did not send the image at the caret.");
                await window.client.SaveStickerAsync(photo.id);
                var saved = (await window.client.StickersAsync()).stickers.Single();
                if (!window.InsertMedia(new DraftMedia { Kind = "image", StickerId = saved.id }))
                    throw new InvalidOperationException("The composer rejected a saved sticker.");

                await window.SendAsync();
                var sticker = window.messages.Values.OrderBy(item => item.id).Last().attachments.Single();
                string text;
                List<DraftMedia> items;
                window.ReadDraft(out text, out items);
                if (window.messages.Count != 2 || sticker.offset != 0 || sticker.kind != "image" ||
                    text.Length != 0 || items.Count != 0 || !window.send.IsEnabled || !window.draft.IsUndoEnabled)
                    throw new InvalidOperationException("The composer did not send the sticker and clear the draft.");

                window.PasteChatImage(new DataObject(DataFormats.Bitmap, bitmap));
                window.draft.SelectAll();
                window.draft.Selection.Text = "";
                await window.Dispatcher.InvokeAsync(() => { }, System.Windows.Threading.DispatcherPriority.Background);
                window.ReadDraft(out text, out items);
                if (text.Length != 0 || items.Count != 0 || !window.draft.IsUndoEnabled)
                    throw new InvalidOperationException("Deleting a draft attachment did not restore ordinary text editing.");
                await window.client.DeleteStickerAsync(saved.id);

                var voice = new VoiceClip(new byte[VoiceClip.BytesPerSecond * 3 / 4]);
                var draftText = new Run("录音后继续编辑");
                window.draft.Document = CreateDraftDocument();
                ((Paragraph)window.draft.Document.Blocks.FirstBlock).Inlines.Add(draftText);
                window.voiceDraft = voice;
                window.UpdateComposerActions();
                if (window.send.IsEnabled || !window.voiceSend.IsVisible)
                    throw new InvalidOperationException("The composer did not show the voice preview actions.");
                await window.SendVoiceDraftAsync();
                var sentVoice = window.messages.Values.OrderBy(item => item.id).Last();
                var sound = sentVoice.attachments.Single();
                window.ReadDraft(out text, out items);
                if (window.messages.Count != 3 || sound.kind != "audio" || sound.durationMs != 750 ||
                    text != draftText.Text || items.Count != 0 || !window.send.IsEnabled || window.voiceSend.IsVisible ||
                    !(await window.client.GetAttachmentAsync(sound.url)).SequenceEqual(voice.Wave))
                    throw new InvalidOperationException("The composer did not send the voice recording and preserve the text draft.");
                var retriedVoice = await window.client.SendVoiceAsync(null, sentVoice.clientId, voice.Wave);
                if (retriedVoice.message.id != sentVoice.id)
                    throw new InvalidOperationException("A retried voice was duplicated.");
            }
            finally { window.Close(); }
        }

        private void ClearPending()
        {
            pendingId = pendingText = sendError = null;
            pendingMedia = null;
            pendingVoice = null;
            UpdateComposerActions();
        }

        private static FlowDocument CreateDraftDocument()
        {
            var document = new FlowDocument(new Paragraph()) { PagePadding = new Thickness(0) };
            document.SetValue(Paragraph.MarginProperty, new Thickness(0));
            return document;
        }

        private void ReadDraft(out string text, out List<DraftMedia> media)
        {
            var content = new StringBuilder();
            var parts = new List<DraftMedia>();
            foreach (Paragraph paragraph in draft.Document.Blocks.OfType<Paragraph>())
            {
                if (paragraph.PreviousBlock != null) content.Append('\n');
                ReadInlines(paragraph.Inlines, content, parts);
            }
            text = content.ToString();
            media = parts;
        }

        private static void ReadInlines(InlineCollection inlines, StringBuilder content, List<DraftMedia> attachments)
        {
            foreach (Inline inline in inlines)
            {
                var run = inline as Run;
                var span = inline as Span;
                var placed = inline as InlineUIContainer;
                if (run != null) content.Append(run.Text);
                else if (span != null) ReadInlines(span.Inlines, content, attachments);
                else if (inline is LineBreak) content.Append('\n');
                else if (placed != null)
                {
                    var element = placed.Child as FrameworkElement;
                    var item = element == null ? null : element.Tag as DraftMedia;
                    if (item == null) continue;
                    item.Offset = content.Length;
                    attachments.Add(item);
                }
            }
        }

        private bool InsertMedia(DraftMedia item)
        {
            string text;
            List<DraftMedia> existing;
            ReadDraft(out text, out existing);
            if (existing.Count >= 8 || item.Kind == "video" && existing.Any(x => x.Kind == "video"))
            {
                connection.Text = "每条消息最多放 8 个附件，其中最多 1 段视频。";
                return false;
            }
            // WPF tries to serialize inline controls when recording deletions for undo.
            draft.IsUndoEnabled = false;
            draft.Selection.Text = "";
            var position = draft.CaretPosition.GetInsertionPosition(LogicalDirection.Forward);
            var tile = new DockPanel { Tag = item, Margin = new Thickness(3, 2, 3, 2) };
            var remove = MakeButton("×", false);
            remove.Padding = new Thickness(5, 2, 5, 2);
            remove.ToolTip = "移除附件";
            remove.Focusable = false;
            DockPanel.SetDock(remove, Dock.Right);
            tile.Children.Add(remove);
            if (item.Preview != null)
                tile.Children.Add(new Image { Source = item.Preview, Height = 45, MaxWidth = 84, Stretch = Stretch.Uniform });
            else
                tile.Children.Add(Label(item.Kind == "video" ? "视频" : "表情", 13, Blue));
            var inline = new InlineUIContainer(tile, position) { BaselineAlignment = BaselineAlignment.Center };
            remove.Click += (s, e) =>
            {
                var parent = inline.Parent as Paragraph;
                if (parent != null) parent.Inlines.Remove(inline);
                else
                {
                    var span = inline.Parent as Span;
                    if (span != null) span.Inlines.Remove(inline);
                }
                draft.Focus();
            };
            draft.CaretPosition = inline.ElementEnd;
            draft.Focus();
            return true;
        }

        private bool PasteChatImage(IDataObject data)
        {
            if (data == null) return false;
            try
            {
                if (data.GetDataPresent(DataFormats.FileDrop))
                {
                    var files = data.GetData(DataFormats.FileDrop) as string[];
                    bool found = false;
                    foreach (var file in files ?? new string[0])
                    {
                        if (!new[] { ".jpg", ".jpeg", ".png", ".gif" }.Contains(Path.GetExtension(file).ToLowerInvariant())) continue;
                        found = true;
                        if (!InsertMedia(ReadDraftImage(file))) break;
                    }
                    if (found) return true;
                }
                if (!data.GetDataPresent(DataFormats.Bitmap)) return false;
                var bitmap = data.GetData(DataFormats.Bitmap) as BitmapSource;
                if (bitmap == null) return false;
                byte[] bytes;
                using (var output = new MemoryStream())
                {
                    var encoder = new PngBitmapEncoder();
                    encoder.Frames.Add(BitmapFrame.Create(bitmap));
                    encoder.Save(output);
                    if (output.Length > ChatImageLimit)
                    {
                        output.SetLength(0);
                        var jpeg = new JpegBitmapEncoder { QualityLevel = 88 };
                        jpeg.Frames.Add(BitmapFrame.Create(bitmap));
                        jpeg.Save(output);
                    }
                    if (output.Length > ChatImageLimit) throw new IOException("剪贴板图片超过 10 MB。");
                    bytes = output.ToArray();
                }
                InsertMedia(new DraftMedia { Kind = "image", Bytes = bytes, Preview = DecodeChatImage(bytes, 100) });
                return true;
            }
            catch (Exception error)
            {
                connection.Text = Reason(error, "无法粘贴这张图片。");
                return true;
            }
        }

        private bool PasteClipboardImage()
        {
            try { return PasteChatImage(Clipboard.GetDataObject()); }
            catch (System.Runtime.InteropServices.ExternalException)
            {
                connection.Text = "剪贴板正被占用，请重试。";
                return true;
            }
        }

        private static BitmapSource DecodeChatImage(byte[] bytes, int maxDimension)
        {
            using (var stream = new MemoryStream(bytes))
            {
                var metadata = BitmapDecoder.Create(stream, BitmapCreateOptions.DelayCreation, BitmapCacheOption.None).Frames[0];
                bool wide = metadata.PixelWidth >= metadata.PixelHeight;
                var source = new BitmapImage();
                source.BeginInit();
                source.StreamSource = new MemoryStream(bytes);
                source.CacheOption = BitmapCacheOption.OnLoad;
                if (wide) source.DecodePixelWidth = Math.Min(metadata.PixelWidth, maxDimension);
                else source.DecodePixelHeight = Math.Min(metadata.PixelHeight, maxDimension);
                source.EndInit();
                var rendered = new WriteableBitmap(source);
                rendered.Freeze();
                return rendered;
            }
        }

        private static DraftMedia ReadDraftImage(string path)
        {
            byte[] bytes;
            using (var stream = File.OpenRead(path))
            {
                if (stream.Length < 16 || stream.Length > ChatImageLimit) throw new IOException("请选择 10 MB 以内的图片。");
                using (var buffer = new MemoryStream((int)stream.Length))
                {
                    stream.CopyTo(buffer);
                    if (buffer.Length > ChatImageLimit) throw new IOException("图片超过 10 MB。");
                    bytes = buffer.ToArray();
                }
            }
            return new DraftMedia { Kind = "image", Bytes = bytes, Preview = DecodeChatImage(bytes, 100) };
        }

        private void ChooseChatFile(bool video)
        {
            var picker = new Microsoft.Win32.OpenFileDialog
            {
                Title = video ? "选择视频" : "选择图片",
                Filter = video ? "视频 (*.mp4;*.mov;*.webm)|*.mp4;*.mov;*.webm" : "图片 (*.jpg;*.jpeg;*.png;*.gif)|*.jpg;*.jpeg;*.png;*.gif",
                Multiselect = !video
            };
            if (picker.ShowDialog(this) != true) return;
            try
            {
                foreach (string path in picker.FileNames)
                {
                    if (video && (new FileInfo(path).Length < 16 || new FileInfo(path).Length > ChatVideoLimit))
                        throw new IOException("请选择 200 MB 以内的视频。");
                    if (!InsertMedia(video ? new DraftMedia { Kind = "video", Path = path } : ReadDraftImage(path))) break;
                }
            }
            catch (Exception error) { connection.Text = Reason(error, "无法添加文件。"); }
        }

        private async Task<object[]> UploadDraftAsync(ChatClient active, IEnumerable<DraftMedia> media)
        {
            var parts = new List<object>();
            foreach (var item in media)
            {
                if (item.StickerId.HasValue)
                {
                    parts.Add(new { stickerId = item.StickerId.Value, offset = item.Offset });
                    continue;
                }
                using (Stream stream = item.Open())
                {
                    string id = await active.UploadAsync(stream, item.Kind, item.UploadId, value => item.UploadId = value);
                    parts.Add(new { assetId = id, offset = item.Offset });
                }
            }
            return parts.ToArray();
        }

        private async Task<BitmapSource> GetPreviewAsync(ChatClient active, string url)
        {
            Task<BitmapSource> existing;
            if (imagePreviews.TryGetValue(url, out existing)) return await existing;
            if (imagePreviews.Count >= 72) imagePreviews.Remove(imagePreviews.Keys.First());
            var requested = LoadPreviewAsync(active, url);
            imagePreviews[url] = requested;
            try { return await requested; }
            catch
            {
                Task<BitmapSource> cached;
                if (imagePreviews.TryGetValue(url, out cached) && cached == requested) imagePreviews.Remove(url);
                throw;
            }
        }

        private async Task<BitmapSource> LoadPreviewAsync(ChatClient active, string url)
        {
            await previewRequests.WaitAsync();
            try { return DecodeChatImage(await active.GetAttachmentAsync(url), 500); }
            finally { previewRequests.Release(); }
        }

        private void FillBubble(StackPanel bubble, Message message, bool mine)
        {
            string text = message.text ?? "";
            int cursor = 0;
            foreach (Attachment item in message.attachments ?? new Attachment[0])
            {
                if (item == null) continue;
                int offset = Math.Min(text.Length, Math.Max(cursor, item.offset ?? text.Length));
                if (offset > cursor) bubble.Children.Add(Label(text.Substring(cursor, offset - cursor), 15, mine ? White : Ink));
                cursor = offset;
                if (item.kind == "image" && item.status == "available")
                {
                    var image = new Image { Stretch = Stretch.Uniform, MaxWidth = 330, MaxHeight = 430, HorizontalAlignment = HorizontalAlignment.Left, MinHeight = 42 };
                    AutomationProperties.SetName(image, "聊天图片");
                    var holder = new Grid { Margin = new Thickness(0, bubble.Children.Count > 0 ? 6 : 0, 0, 0), Background = Brushes.Transparent };
                    var hint = Label("正在加载图片…", 12, mine ? White : Muted);
                    holder.Children.Add(hint);
                    holder.Children.Add(image);
                    bubble.Children.Add(holder);
                    ChatClient active = client;
                    AttachImageMenu(holder, item, active);
                    if (item.mime == "image/gif" && active != null) WatchTimelineGif(image, item, active);
                    image.MouseLeftButtonUp += async (s, e) => await OpenImageSafelyAsync(item);
                    holder.Loaded += async (s, e) =>
                    {
                        if (image.Source != null || active == null) return;
                        try
                        {
                            var preview = await GetPreviewAsync(active, item.url);
                            if (client != active) return;
                            image.Source = preview;
                            image.MinHeight = 0;
                            hint.Visibility = Visibility.Collapsed;
                        }
                        catch (Exception)
                        {
                            hint.Text = "图片加载失败";
                            hint.MouseLeftButtonUp += async (source, click) => await OpenImageSafelyAsync(item);
                        }
                    };
                    continue;
                }
                string caption = item.kind == "video" ? "▶  播放视频" : item.kind == "audio"
                    ? item.status != "available" ? "语音暂不可用"
                    : item.durationMs.HasValue ? "▶  语音 · " + VoiceDuration(item.durationMs.Value) : "▶  播放语音"
                    : "图片暂不可用";
                var play = MakeButton(caption, false);
                play.IsEnabled = item.status == "available";
                play.HorizontalAlignment = HorizontalAlignment.Left;
                play.Margin = new Thickness(0, 6, 0, 0);
                if (item.kind == "audio")
                {
                    play.MinWidth = 98;
                    AutomationProperties.SetName(play, item.durationMs.HasValue ? "播放语音，" + VoiceDuration(item.durationMs.Value) : "播放语音");
                }
                play.Click += async (s, e) =>
                {
                    play.IsEnabled = false;
                    try
                    {
                        if (item.kind == "video") await PlayChatVideoAsync(item);
                        else await PreviewAsync(item);
                    }
                    catch (Exception error) { connection.Text = Reason(error, "暂时无法打开附件。"); }
                    finally { play.IsEnabled = true; }
                };
                bubble.Children.Add(play);
            }
            if (cursor < text.Length) bubble.Children.Add(Label(text.Substring(cursor), 15, mine ? White : Ink));
        }

        private void AttachImageMenu(FrameworkElement target, Attachment item, ChatClient active)
        {
            if (active == null) return;
            var menu = new ContextMenu();
            var copy = new MenuItem { Header = "复制图片" };
            copy.Click += async (s, e) =>
            {
                try
                {
                    byte[] bytes = await active.GetAttachmentAsync(item.url);
                    if (client != active) return;
                    using (var stream = new MemoryStream(bytes)) Clipboard.SetImage(Decode(stream));
                    connection.Text = "图片已复制";
                }
                catch (Exception error) { connection.Text = Reason(error, "暂时无法复制图片。"); }
            };
            menu.Items.Add(copy);
            if (item.id > 0)
            {
                var save = new MenuItem { Header = "收藏至表情" };
                save.Click += async (s, e) =>
                {
                    try
                    {
                        var result = await active.SaveStickerAsync(item.id);
                        if (client != active) return;
                        connection.Text = result.saved.already ? "已经收藏" : "已收藏至表情";
                        if (stickerShelf != null && stickerShelf.Visibility == Visibility.Visible) await LoadStickerShelfAsync();
                    }
                    catch (Exception error) { connection.Text = Reason(error, "暂时无法收藏图片。"); }
                };
                menu.Items.Add(save);
            }
            target.ContextMenu = menu;
        }

        private async Task OpenImageSafelyAsync(Attachment item)
        {
            try { await PreviewAsync(item); }
            catch (Exception error) { connection.Text = Reason(error, "暂时无法预览这张图片。"); }
        }

        private void ShowChatImage(byte[] bytes, Attachment attachment, ChatClient active)
        {
            var picture = new Image { Source = DecodeChatImage(bytes, 1600), Stretch = Stretch.Uniform, Margin = new Thickness(14) };
            var viewer = new Window
            {
                Owner = this, Title = "聊天图片", Width = Math.Min(920, SystemParameters.WorkArea.Width - 30),
                Height = Math.Min(760, SystemParameters.WorkArea.Height - 30),
                WindowStartupLocation = WindowStartupLocation.CenterOwner, Content = picture
            };
            ApplyWindowTheme(viewer);
            AttachImageMenu(picture, attachment, active);
            using (var animation = attachment.mime == "image/gif" ? TryAnimateGif(picture, bytes, 900) : null)
                viewer.ShowDialog();
        }

        private void WatchTimelineGif(Image picture, Attachment attachment, ChatClient active)
        {
            var scroll = timeline;
            IDisposable animation = null;
            bool loading = false;
            bool failed = false;
            ScrollChangedEventHandler changed = null;
            Func<bool> visible = () =>
            {
                if (!picture.IsLoaded || !picture.IsVisible || picture.ActualHeight < 1 || scroll == null) return false;
                try
                {
                    Point top = picture.TransformToAncestor(scroll).Transform(new Point(0, 0));
                    return top.Y < scroll.ActualHeight && top.Y + picture.ActualHeight > 0;
                }
                catch (InvalidOperationException) { return false; }
            };
            Action update = async () =>
            {
                if (client != active || !visible())
                {
                    if (animation != null) { animation.Dispose(); animation = null; }
                    return;
                }
                if (animation != null || loading || failed || picture.Source == null) return;
                loading = true;
                try
                {
                    byte[] bytes = await active.GetAttachmentAsync(attachment.url);
                    if (client == active && visible())
                    {
                        animation = TryAnimateGif(picture, bytes, 460);
                        failed = animation == null;
                    }
                }
                catch (Exception) { failed = true; }
                finally { loading = false; }
            };
            changed = (sender, e) => update();
            picture.Loaded += (sender, e) =>
            {
                if (scroll != null) scroll.ScrollChanged += changed;
                picture.Dispatcher.BeginInvoke(System.Windows.Threading.DispatcherPriority.ContextIdle, update);
            };
            picture.SizeChanged += (sender, e) => update();
            picture.Unloaded += (sender, e) =>
            {
                if (scroll != null) scroll.ScrollChanged -= changed;
                if (animation != null) { animation.Dispose(); animation = null; }
            };
        }

        private static IDisposable TryAnimateGif(Image target, byte[] bytes, int maxDimension)
        {
            try { return new GifAnimation(target, bytes, maxDimension); }
            catch (Exception) { return null; }
        }

        private sealed class GifAnimation : IDisposable
        {
            private readonly MemoryStream encoded;
            private readonly System.Drawing.Image source;
            private readonly System.Windows.Threading.DispatcherTimer timer;
            private readonly byte[] delays;
            private readonly int count;
            private readonly int width;
            private readonly int height;
            private int frame;

            internal GifAnimation(Image target, byte[] bytes, int maxDimension)
            {
                encoded = new MemoryStream(bytes, false);
                try
                {
                    source = System.Drawing.Image.FromStream(encoded, false, false);
                    count = source.GetFrameCount(System.Drawing.Imaging.FrameDimension.Time);
                    if (count < 2) throw new InvalidOperationException("Single-frame GIF");
                    if (source.PropertyIdList.Contains(0x5100)) delays = source.GetPropertyItem(0x5100).Value;
                    double ratio = Math.Min(1.0, (double)maxDimension / Math.Max(source.Width, source.Height));
                    width = Math.Max(1, (int)(source.Width * ratio));
                    height = Math.Max(1, (int)(source.Height * ratio));
                    timer = new System.Windows.Threading.DispatcherTimer { Interval = Delay() };
                    timer.Tick += (sender, e) =>
                    {
                        try
                        {
                            frame = (frame + 1) % count;
                            source.SelectActiveFrame(System.Drawing.Imaging.FrameDimension.Time, frame);
                            using (var bitmap = new System.Drawing.Bitmap(width, height, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
                            {
                                using (var graphics = System.Drawing.Graphics.FromImage(bitmap))
                                    graphics.DrawImage(source, 0, 0, width, height);
                                using (var encodedFrame = new MemoryStream())
                                {
                                    bitmap.Save(encodedFrame, System.Drawing.Imaging.ImageFormat.Png);
                                    encodedFrame.Position = 0;
                                    target.Source = Decode(encodedFrame);
                                }
                            }
                            timer.Interval = Delay();
                        }
                        catch (Exception) { Stop(); }
                    };
                    timer.Start();
                }
                catch
                {
                    if (source != null) source.Dispose();
                    encoded.Dispose();
                    throw;
                }
            }

            private TimeSpan Delay()
            {
                int milliseconds = delays != null && frame * 4 + 3 < delays.Length
                    ? (int)Math.Min(10000L, (long)BitConverter.ToUInt32(delays, frame * 4) * 10) : 100;
                return TimeSpan.FromMilliseconds(Math.Max(40, milliseconds));
            }

            private void Stop() { if (timer != null) timer.Stop(); }

            public void Dispose()
            {
                Stop();
                source.Dispose();
                encoded.Dispose();
            }
        }

        private async Task PlayChatVideoAsync(Attachment attachment)
        {
            ChatClient active = client;
            if (active == null) return;
            string extension = attachment.mime == "video/quicktime" ? ".mov" : attachment.mime == "video/webm" ? ".webm" : ".mp4";
            string target = Path.Combine(Path.GetTempPath(), "whale-video-" + Guid.NewGuid().ToString("N") + extension);
            connection.Text = "正在缓冲视频…";
            try
            {
                using (var stream = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, true))
                    await active.DownloadVideoAsync(attachment.url, stream);
                if (client != active) return;
                var media = new MediaElement { Source = new Uri(target), Stretch = Stretch.Uniform, LoadedBehavior = MediaState.Play, UnloadedBehavior = MediaState.Close };
                var dialog = new Window { Owner = this, Title = "聊天视频", Content = media, Width = 760, Height = 520, Background = Brushes.Black, WindowStartupLocation = WindowStartupLocation.CenterOwner };
                media.MediaFailed += (s, e) => { dialog.Title = "这个视频编码暂时无法播放"; };
                dialog.ShowDialog();
                media.Close();
                connection.Text = "已连接";
            }
            finally
            {
                try { File.Delete(target); } catch (IOException) { }
            }
        }

        private Border CreateStickerShelf()
        {
            var body = new StackPanel { Margin = new Thickness(14, 5, 14, 12) };
            stickerTiles = new WrapPanel();
            stickerStatus = Label("", 12, Muted);
            body.Children.Add(stickerStatus);
            body.Children.Add(new ScrollViewer
            {
                Content = stickerTiles, MaxHeight = 170, VerticalScrollBarVisibility = ScrollBarVisibility.Auto
            });
            var shelf = new Border
            {
                Background = MakeGradient("#CC12203E", "#CC0D1830", 90),
                BorderBrush = Paint("#449AD8FF"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(18),
                Margin = new Thickness(26, 0, 26, 16),
                Effect = GlassShadow(),
                Child = body,
                Visibility = Visibility.Collapsed
            };
            return shelf;
        }

        private async Task ToggleStickerShelfAsync()
        {
            if (stickerShelf.Visibility == Visibility.Visible) { stickerShelf.Visibility = Visibility.Collapsed; return; }
            stickerShelf.Visibility = Visibility.Visible;
            stickerPage = 0;
            await LoadStickerShelfAsync();
        }

        private async Task LoadStickerShelfAsync()
        {
            ChatClient active = client;
            int pageSize = 20;
            Border shelf = stickerShelf;
            if (active == null || shelf == null) return;
            try
            {
                var items = (await active.StickersAsync()).stickers ?? new Attachment[0];
                if (client != active || shelf != stickerShelf) return;
                stickerPage = Math.Min(stickerPage, Math.Max(0, (items.Length - 1) / pageSize));
                stickerTiles.Children.Clear();
                stickerStatus.Text = "";
                var add = StickerButton("＋", "添加表情");
                add.FontSize = 25;
                add.Click += async (s, e) => await AddLocalStickerAsync();
                stickerTiles.Children.Add(add);
                foreach (var item in items.Skip(stickerPage * pageSize).Take(pageSize))
                {
                    var button = StickerButton("…", "收藏表情");
                    var thumbnail = new Image { Stretch = Stretch.Uniform, MaxWidth = 50, MaxHeight = 50 };
                    button.Click += (s, e) => InsertMedia(new DraftMedia { Kind = "image", StickerId = item.id, Preview = thumbnail.Source as BitmapSource });
                    var menu = new ContextMenu();
                    var remove = new MenuItem { Header = "移除表情" };
                    remove.Click += async (s, e) =>
                    {
                        try { await active.DeleteStickerAsync(item.id); if (client == active) await LoadStickerShelfAsync(); }
                        catch (Exception error) { stickerStatus.Text = Reason(error, "暂时无法移除表情。"); }
                    };
                    menu.Items.Add(remove);
                    button.ContextMenu = menu;
                    stickerTiles.Children.Add(button);
                    LoadStickerThumbnail(active, item, button, thumbnail);
                }
                if (stickerPage > 0)
                {
                    var previous = StickerButton("‹", "上一页");
                    previous.Click += async (s, e) => { stickerPage--; await LoadStickerShelfAsync(); };
                    stickerTiles.Children.Add(previous);
                }
                if ((stickerPage + 1) * pageSize < items.Length)
                {
                    var next = StickerButton("›", "下一页");
                    next.Click += async (s, e) => { stickerPage++; await LoadStickerShelfAsync(); };
                    stickerTiles.Children.Add(next);
                }
            }
            catch (Exception error)
            {
                if (client == active && shelf == stickerShelf) stickerStatus.Text = Reason(error, "暂时无法读取收藏。");
            }
        }

        private Button StickerButton(string text, string description)
        {
            var button = MakeButton(text, false);
            button.MinWidth = 0;
            button.Width = 60;
            button.Height = 60;
            button.Padding = new Thickness(3);
            button.Margin = new Thickness(3);
            button.ToolTip = description;
            AutomationProperties.SetName(button, description);
            return button;
        }

        private async Task AddLocalStickerAsync()
        {
            var picker = new Microsoft.Win32.OpenFileDialog { Title = "添加表情", Filter = "图片 (*.jpg;*.jpeg;*.png;*.gif)|*.jpg;*.jpeg;*.png;*.gif" };
            if (picker.ShowDialog(this) != true || client == null) return;
            ChatClient active = client;
            try
            {
                var selected = ReadDraftImage(picker.FileName);
                stickerStatus.Text = "正在添加…";
                using (Stream source = selected.Open())
                {
                    string id = await active.UploadAsync(source, "image", null, value => { });
                    await active.SaveUploadedStickerAsync(id);
                }
                if (client == active) await LoadStickerShelfAsync();
            }
            catch (Exception error) { stickerStatus.Text = Reason(error, "暂时无法添加表情。"); }
        }

        private async void LoadStickerThumbnail(ChatClient active, Attachment item, Button button, Image preview)
        {
            try
            {
                preview.Source = await GetPreviewAsync(active, item.url);
                if (client == active) button.Content = preview;
            }
            catch (Exception) { button.Content = "表情"; }
        }
    }
}
