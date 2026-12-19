using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace WhaleChat
{
    internal sealed partial class MainWindow
    {
        private static readonly string[] GenderKeys = { "", "female", "male", "other" };
        private static readonly string[] GenderLabels = { "未填写", "女", "男", "其他" };
        private readonly Dictionary<long, ProfileSummary> memberProfiles = new Dictionary<long, ProfileSummary>();
        private readonly Dictionary<string, Task<BitmapSource>> avatarCache = new Dictionary<string, Task<BitmapSource>>();
        private readonly BitmapSource whaleAvatar = Asset("whale.jpg");
        private ContentControl accountAvatarHost;
        private Grid profileDrawer;
        private long profileConversationGeneration;
        private bool profileDialogOpen;

        private static string Initial(string name)
        {
            return String.IsNullOrWhiteSpace(name) ? "人" : StringInfo.GetNextTextElement(name.Trim());
        }

        private FrameworkElement ProfileAvatar(ProfileSummary person, string name, int size, bool whale, Func<Task> action = null)
        {
            var portrait = new Border
            {
                Width = size, Height = size, CornerRadius = new CornerRadius(size / 2.0), Background = Sea,
                BorderBrush = LineStrong, BorderThickness = new Thickness(1),
                Child = new TextBlock
                {
                    Text = Initial(name), Foreground = Ink, FontWeight = FontWeights.Bold, FontSize = size * .38,
                    HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center
                }
            };
            if (whale) SetPortrait(portrait, whaleAvatar);
            if (!whale && person != null && !String.IsNullOrEmpty(person.avatarUrl))
                LoadPortrait(portrait, person.avatarUrl);
            if (action == null) return portrait;
            var button = new Button
            {
                Content = portrait, Width = size, Height = size, Padding = new Thickness(0),
                Background = Brushes.Transparent, BorderThickness = new Thickness(0), Cursor = Cursors.Hand,
                ToolTip = name + "的资料"
            };
            AutomationProperties.SetName(button, name + "的资料");
            button.Click += async (sender, args) => await action();
            return button;
        }

        private void SetPortrait(Border portrait, BitmapSource image)
        {
            portrait.Child = null;
            portrait.Background = new ImageBrush(image) { Stretch = Stretch.UniformToFill };
        }

        private async void LoadPortrait(Border portrait, string url)
        {
            ChatClient active = client;
            if (active == null) return;
            portrait.Tag = url;
            try
            {
                Task<BitmapSource> task;
                if (!avatarCache.TryGetValue(url, out task))
                {
                    if (avatarCache.Count >= 128) avatarCache.Remove(avatarCache.Keys.First());
                    task = DownloadPortraitAsync(active, url);
                    avatarCache[url] = task;
                }
                BitmapSource bitmap = await task;
                if (client == active && Equals(portrait.Tag, url)) SetPortrait(portrait, bitmap);
            }
            catch (Exception)
            {
                if (client == active) avatarCache.Remove(url);
            }
        }

        private static async Task<BitmapSource> DownloadPortraitAsync(ChatClient active, string url)
        {
            byte[] bytes = await active.GetAvatarAsync(url);
            using (var stream = new MemoryStream(bytes)) return Decode(stream);
        }

        private static bool SameProfile(ProfileSummary left, ProfileSummary right)
        {
            return left.id == right.id && left.displayName == right.displayName && left.avatarUrl == right.avatarUrl;
        }

        private bool UpdateSelfProfile(ProfileSummary latest)
        {
            if (latest == null || account == null || account.id != latest.id || SameProfile(account, latest)) return false;
            account.displayName = latest.displayName;
            account.avatarUrl = latest.avatarUrl;
            UpdateAccountAvatar();
            return true;
        }

        private bool ApplyProfiles(PageResult page)
        {
            bool changed = UpdateSelfProfile(page.selfProfile);
            if (page.profiles == null) return changed;
            if (memberProfiles.Count == page.profiles.Length && page.profiles.All(item =>
            {
                ProfileSummary previous;
                return memberProfiles.TryGetValue(item.id, out previous) && SameProfile(previous, item);
            })) return changed;
            memberProfiles.Clear();
            foreach (var item in page.profiles) memberProfiles[item.id] = item;
            return true;
        }

        private void UpdateAccountAvatar()
        {
            if (account == null || accountAvatarHost == null) return;
            if (accountName != null) accountName.Text = account.displayName;
            accountAvatarHost.Content = ProfileAvatar(account, account.displayName, 48, false, () =>
            {
                ShowProfileDrawer();
                return Task.CompletedTask;
            });
        }

        private void CloseProfileDrawer()
        {
            if (profileDrawer == null) return;
            content.Children.Remove(profileDrawer);
            profileDrawer = null;
        }

        private void ShowProfileDrawer()
        {
            if (profileDrawer != null || account == null) return;
            var overlay = new Grid();
            profileDrawer = overlay;
            var backdrop = new Border { Background = Paint("#99040C18") };
            backdrop.MouseLeftButtonDown += (s, e) => CloseProfileDrawer();
            overlay.Children.Add(backdrop);

            var panel = new StackPanel { Margin = new Thickness(24, 24, 24, 20) };
            var close = MakeButton("关闭", false);
            close.HorizontalAlignment = HorizontalAlignment.Right;
            close.Click += (s, e) => CloseProfileDrawer();
            panel.Children.Add(close);
            panel.Children.Add(ProfileAvatar(account, account.displayName, 66, false));
            panel.Children.Add(Label(account.displayName, 22, Ink, true, new Thickness(0, 12, 0, 3)));
            panel.Children.Add(Label(account.signature ?? "", 13, Muted, false, new Thickness(0, 0, 0, 18)));
            var edit = MakeButton("编辑资料", true);
            edit.Click += async (s, e) => { CloseProfileDrawer(); await EditProfileAsync(false); };
            panel.Children.Add(edit);
            var settings = MakeButton("设置", false);
            settings.Margin = new Thickness(0, 8, 0, 0);
            settings.Click += (s, e) => { CloseProfileDrawer(); ShowAccountSettings(); };
            panel.Children.Add(settings);
            var card = new Border
            {
                Background = SidebarGlass,
                BorderBrush = LineStrong,
                BorderThickness = new Thickness(0, 0, 1, 0),
                CornerRadius = new CornerRadius(0, 22, 22, 0),
                Width = 296,
                HorizontalAlignment = HorizontalAlignment.Left,
                Effect = GlassShadow(),
                Child = panel
            };
            overlay.Children.Add(card);
            overlay.PreviewKeyDown += (s, e) =>
            {
                if (e.Key == Key.Escape) { CloseProfileDrawer(); e.Handled = true; }
            };
            content.Children.Add(overlay);
            close.Focus();
        }

        private Window ProfileWindow(string title, StackPanel stack)
        {
            var dialog = new Window
            {
                Owner = this, Title = title, Width = 468, MaxHeight = Math.Max(410, SystemParameters.WorkArea.Height - 48),
                SizeToContent = SizeToContent.Height, WindowStartupLocation = WindowStartupLocation.CenterOwner,
                ResizeMode = ResizeMode.NoResize, FontFamily = FontFamily,
                Content = new ScrollViewer { Content = stack, VerticalScrollBarVisibility = ScrollBarVisibility.Auto }
            };
            ApplyWindowTheme(dialog);
            return dialog;
        }

        private void ShowAccountSettings()
        {
            if (account == null) return;
            var stack = new StackPanel { Margin = new Thickness(24) };
            var dialog = ProfileWindow("设置", stack);
            stack.Children.Add(Label("账号设置", 22, Ink, true));
            stack.Children.Add(Label("登录邮箱", 12, Muted, false, new Thickness(0, 16, 0, 4)));
            stack.Children.Add(Label(account.email, 14, Ink));
            var logout = MakeButton("退出登录", false);
            logout.Margin = new Thickness(0, 18, 0, 0);
            logout.Click += async (s, e) => { dialog.Close(); await LogoutAsync(); };
            stack.Children.Add(logout);
            dialog.ShowDialog();
        }

        private async Task EditProfileAsync(bool firstRun)
        {
            ChatClient active = client;
            if (active == null || profileDialogOpen) return;
            profileDialogOpen = true;
            try
            {
                Account latest = (await active.MeAsync()).account;
                if (client != active || latest == null || firstRun && !latest.profilePending) return;
                account = latest;
                ShowProfileEditor(active, latest, firstRun);
            }
            catch (Exception error)
            {
                if (client == active) MessageBox.Show(this, Reason(error, "暂时无法读取个人资料。"), Title);
            }
            finally { profileDialogOpen = false; }
        }

        private void ShowProfileEditor(ChatClient active, Account latest, bool firstRun)
        {
            var stack = new StackPanel { Margin = new Thickness(24) };
            string title = firstRun ? "设置个人资料" : "编辑资料";
            var dialog = ProfileWindow(title, stack);
            stack.Children.Add(Label(title, 22, Ink, true));
            var avatarLine = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 14, 0, 0) };
            var preview = (Border)ProfileAvatar(latest, latest.displayName, 58, false);
            avatarLine.Children.Add(preview);
            var choose = MakeButton("选择头像", false);
            choose.Margin = new Thickness(12, 0, 8, 0);
            avatarLine.Children.Add(choose);
            var remove = MakeButton("恢复默认", false);
            avatarLine.Children.Add(remove);
            stack.Children.Add(avatarLine);

            var nickname = Input("昵称", latest.displayName);
            AddProfileField(stack, "昵称", nickname);
            var gender = new ComboBox
            {
                ItemsSource = GenderLabels, SelectedIndex = Math.Max(0, Array.IndexOf(GenderKeys, latest.gender)),
                MinHeight = 40, Foreground = Ink, Template = ModelServicePickerTemplate, ItemContainerStyle = DarkComboItemStyle
            };
            var genderFrame = Card(gender, InputFill, Line, 11, new Thickness(1));
            AddProfileField(stack, "性别（选填）", genderFrame);
            var showGender = new CheckBox { Content = "在群资料卡显示性别", Foreground = Navy, IsChecked = latest.shareGender, Margin = new Thickness(0, 8, 0, 0) };
            stack.Children.Add(showGender);

            DateTime value;
            var birthday = new DatePicker
            {
                DisplayDateStart = new DateTime(1900, 1, 1), DisplayDateEnd = DateTime.Today, MinHeight = 38,
                Background = InputFill, Foreground = Ink, BorderBrush = Line, BorderThickness = new Thickness(1),
                SelectedDate = DateTime.TryParseExact(latest.birthday, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out value)
                    ? (DateTime?)value : null
            };
            birthday.Loaded += (s, e) =>
            {
                var box = birthday.Template == null ? null : birthday.Template.FindName("PART_TextBox", birthday) as System.Windows.Controls.Primitives.DatePickerTextBox;
                if (box != null) { box.Background = Brushes.Transparent; box.Foreground = Ink; box.CaretBrush = Cyan; }
            };
            var dateRow = new DockPanel();
            var clearDate = MakeButton("清除", false);
            clearDate.Margin = new Thickness(8, 0, 0, 0);
            clearDate.Click += (s, e) => { birthday.SelectedDate = null; birthday.Text = ""; };
            DockPanel.SetDock(clearDate, Dock.Right);
            dateRow.Children.Add(clearDate);
            dateRow.Children.Add(birthday);
            AddProfileField(stack, "生日（选填）", dateRow);
            var showBirthday = new CheckBox { Content = "在群资料卡显示生日的月和日", Foreground = Navy, IsChecked = latest.shareBirthday, Margin = new Thickness(0, 8, 0, 0) };
            stack.Children.Add(showBirthday);
            var signature = Input("个性签名", latest.signature ?? "");
            AddProfileField(stack, "个性签名（同群成员可见）", signature);
            var error = Label("", 12, Alert, false, new Thickness(0, 8, 0, 0));
            stack.Children.Add(error);

            var footer = new StackPanel
            {
                Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 12, 0, 0)
            };
            var cancel = MakeButton(firstRun ? "稍后设置" : "取消", false);
            var save = MakeButton("保存", true);
            save.Margin = new Thickness(8, 0, 0, 0);
            footer.Children.Add(cancel);
            footer.Children.Add(save);
            stack.Children.Add(footer);

            bool avatarChanged = false;
            bool saving = false;
            string avatar = null;
            choose.Click += (s, e) =>
            {
                var picker = new Microsoft.Win32.OpenFileDialog { Filter = "图片 (*.jpg;*.jpeg;*.png;*.bmp)|*.jpg;*.jpeg;*.png;*.bmp" };
                if (picker.ShowDialog(dialog) != true) return;
                try
                {
                    var encoded = EncodeAvatar(picker.FileName);
                    preview.Tag = null;
                    using (var stream = new MemoryStream(encoded)) SetPortrait(preview, Decode(stream));
                    avatar = Convert.ToBase64String(encoded);
                    avatarChanged = true;
                    error.Text = "";
                }
                catch (Exception failure) { error.Text = Reason(failure, "无法读取这张图片。"); }
            };
            remove.Click += (s, e) =>
            {
                avatar = null;
                avatarChanged = true;
                preview.Tag = null;
                preview.Background = Sea;
                var fallback = (Border)ProfileAvatar(null, nickname.Text, 58, false);
                UIElement initial = fallback.Child;
                fallback.Child = null;
                preview.Child = initial;
            };
            dialog.Closing += (s, e) => { if (saving) e.Cancel = true; };
            Func<bool, Task> commit = async skip =>
            {
                if (saving || client != active) return;
                error.Text = "";
                if (!skip && !String.IsNullOrWhiteSpace(birthday.Text) && !birthday.SelectedDate.HasValue)
                {
                    error.Text = "请填写有效的生日。";
                    return;
                }
                var body = new Dictionary<string, object>();
                if (skip) body["skip"] = true;
                else
                {
                    body["displayName"] = nickname.Text;
                    body["gender"] = GenderKeys[Math.Max(0, gender.SelectedIndex)];
                    body["birthday"] = birthday.SelectedDate.HasValue
                        ? birthday.SelectedDate.Value.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : "";
                    body["signature"] = signature.Text;
                    body["shareGender"] = showGender.IsChecked == true;
                    body["shareBirthday"] = showBirthday.IsChecked == true;
                    if (avatarChanged) body["avatar"] = avatar;
                }
                saving = true;
                footer.IsEnabled = false;
                try
                {
                    var result = await active.SaveProfileAsync(body);
                    if (client == active)
                    {
                        account = result.account;
                        UpdateAccountAvatar();
                        if (timeline != null) Render(false);
                    }
                    saving = false;
                    dialog.Close();
                }
                catch (Exception failure)
                {
                    error.Text = Reason(failure, "暂时无法保存个人资料。");
                }
                finally { saving = false; footer.IsEnabled = true; }
            };
            save.Click += async (s, e) => await commit(false);
            cancel.Click += async (s, e) => { if (firstRun) await commit(true); else dialog.Close(); };
            dialog.ShowDialog();
        }

        private void AddProfileField(StackPanel panel, string name, FrameworkElement control)
        {
            panel.Children.Add(Label(name, 12, Muted, false, new Thickness(0, 11, 0, 4)));
            panel.Children.Add(control);
        }

        private static byte[] EncodeAvatar(string path)
        {
            if (new FileInfo(path).Length > 20L * 1024 * 1024)
                throw new IOException("请选择 20 MB 以内的图片。");
            using (var stream = File.OpenRead(path))
            {
                var image = new BitmapImage();
                image.BeginInit();
                image.StreamSource = stream;
                image.CacheOption = BitmapCacheOption.OnLoad;
                image.DecodePixelWidth = 512;
                image.EndInit();
                int side = Math.Min(image.PixelWidth, image.PixelHeight);
                var crop = new CroppedBitmap(image, new Int32Rect((image.PixelWidth - side) / 2, (image.PixelHeight - side) / 2, side, side));
                int size = Math.Min(384, side);
                var visual = new DrawingVisual();
                using (DrawingContext drawing = visual.RenderOpen())
                {
                    var area = new Rect(0, 0, size, size);
                    drawing.DrawRectangle(Brushes.White, null, area);
                    drawing.DrawImage(crop, area);
                }
                var output = new RenderTargetBitmap(size, size, 96, 96, PixelFormats.Pbgra32);
                output.Render(visual);
                var encoder = new JpegBitmapEncoder { QualityLevel = 86 };
                encoder.Frames.Add(BitmapFrame.Create(output));
                using (var jpeg = new MemoryStream())
                {
                    encoder.Save(jpeg);
                    return jpeg.ToArray();
                }
            }
        }

        private async Task ShowMemberProfileAsync(long groupId, long id)
        {
            ChatClient active = client;
            if (active == null || profileDialogOpen) return;
            profileDialogOpen = true;
            try
            {
                var profile = (await active.MemberProfileAsync(groupId, id)).profile;
                if (client != active || profile == null) return;
                var stack = new StackPanel { Margin = new Thickness(24) };
                var dialog = ProfileWindow("群成员资料", stack);
                stack.Children.Add(ProfileAvatar(profile, profile.displayName, 72, false));
                stack.Children.Add(Label(profile.displayName, 22, Ink, true, new Thickness(0, 12, 0, 4)));
                stack.Children.Add(Label(profile.memberRole == "owner" ? "群主" : "群成员", 12, Cyan));
                AddProfileField(stack, "个性签名", Label(String.IsNullOrEmpty(profile.signature) ? "未填写" : profile.signature, 14, Ink));
                int gender = Array.IndexOf(GenderKeys, profile.gender);
                if (gender > 0) AddProfileField(stack, "性别", Label(GenderLabels[gender], 14, Ink));
                DateTime date;
                if (DateTime.TryParseExact("2000-" + profile.birthday, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out date))
                    AddProfileField(stack, "生日", Label(date.ToString("M月d日"), 14, Ink));
                dialog.ShowDialog();
            }
            catch (Exception failure)
            {
                if (client == active) MessageBox.Show(this, Reason(failure, "暂时无法查看群成员资料。"), Title);
            }
            finally { profileDialogOpen = false; }
        }
    }
}
