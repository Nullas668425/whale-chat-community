using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace WhaleChat
{
    internal sealed partial class MainWindow : Window
    {
        private enum AuthMode { Login, Register, RegisterVerify, Reset, ResetVerify }

        private static readonly Brush Ink = Paint("#102A43");
        private static readonly Brush Navy = Paint("#153A5B");
        private static readonly Brush Muted = Paint("#627D98");
        private static readonly Brush Blue = Paint("#1976D2");
        private static readonly Brush Cyan = Paint("#29A3A3");
        private static readonly Brush Sea = Paint("#EAF4FB");
        private static readonly Brush Back = Paint("#F3F8FC");
        private static readonly Brush Line = Paint("#D8E7F3");
        private static readonly Brush Alert = Paint("#B23A48");
        private static readonly Brush Success = Paint("#21866A");
        private static readonly Brush White = Brushes.White;

        private readonly Grid content = new Grid();
        private readonly DispatcherTimer polling = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2.5) };
        private readonly Dictionary<long, Message> messages = new Dictionary<long, Message>();
        private readonly List<GroupInfo> groupItems = new List<GroupInfo>();
        private readonly List<Invitation> invitations = new List<Invitation>();
        private ChatClient client;
        private LoginPreferences loginPreferences;
        private Account account;
        private GroupInfo currentGroup;
        private TextBlock connection;
        private bool replyFeatures;
        private DateTime nextTypingHint;
        private async void SignalTyping()
        {
            if (!replyFeatures || currentGroup != null || client == null || DateTime.UtcNow < nextTypingHint) return;
            nextTypingHint = DateTime.UtcNow.AddMilliseconds(1100);
            try { await client.JsonAsync<object>(HttpMethod.Post, "/api/whales/typing", new { typing = true }); }
            catch (Exception) { /* Optional short-lived hint. Sending and polling handle connection failures. */ }
        }

        private void ShowReplyProgress(string status)
        {
            replyFeatures = status != null;
            bool busy = !String.IsNullOrEmpty(status) && status.EndsWith("…", StringComparison.Ordinal);
            polling.Interval = TimeSpan.FromMilliseconds(busy ? 500 : replyFeatures && IsActive ? 850 : 2500);
            connection.Text = catchup ? "正在同步消息…" : String.IsNullOrEmpty(status) ? "已连接 · 刚刚同步" : status;
        }
        private TextBlock currentTitle;
        private TextBlock currentSubtitle;
        private TextBlock accountName;
        private Button privateSettingsButton;
        private Button groupMembersButton;
        private Button groupInviteButton;
        private StackPanel groupList;
        private StackPanel invitationList;
        private Grid conversationHost;
        private StackPanel transcript;
        private ScrollViewer timeline;
        private RichTextBox draft;
        private Button send;
        private bool reading;
        private bool sending;
        private bool loadingConversation;
        private bool hasOlder;
        private bool catchup;
        private DateTime nextMembershipSync;
        private long cursor;
        private long olderCursor;
        private string pendingId;
        private string pendingText;
        private string sendError;

        internal MainWindow(bool autoConnect, bool initialize = true)
        {
            Title = Program.AppName;
            Width = 1120;
            Height = 780;
            MinWidth = 760;
            MinHeight = 560;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            Background = Back;
            FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI");
            FontSize = 14;
            Icon = Asset("icon.png");
            UseLayoutRounding = true;
            Content = content;
            polling.Tick += async (s, args) => await PollAsync();
            voiceTimer.Tick += (s, args) => TickVoiceRecording();
            PreviewKeyDown += (s, args) =>
            {
                if (args.Key != Key.Escape || (recorder == null && voiceDraft == null && voiceError == null)) return;
                args.Handled = true;
                ClearVoiceComposer();
                draft.Focus();
            };
            Closed += (s, args) =>
            {
                ClearVoiceComposer();
                polling.Stop();
                if (client != null) client.Dispose();
            };
            if (initialize) Loaded += async (s, args) => await StartAuthenticationAsync(autoConnect);
        }

        private async Task StartAuthenticationAsync(bool restore)
        {
            loginPreferences = restore ? ChatClient.LoadLoginPreferences() : null;
            var previous = restore ? ChatClient.LoadSession() : null;
            if (previous != null && !String.IsNullOrEmpty(previous.cookie)
                && (loginPreferences == null || CanAutomaticallySignIn(previous.origin, previous.email ?? loginPreferences.email)))
            {
                await ResumeAsync(previous);
                return;
            }
            string origin = previous != null ? previous.origin : loginPreferences == null ? "" : loginPreferences.origin;
            string email = previous != null ? previous.email : loginPreferences == null ? "" : loginPreferences.email;
            if (CanAutomaticallySignIn(origin, email)) await SignInWithRememberedPasswordAsync();
            else await InitializeAuthAsync(origin, "", email);
        }

        private bool CanAutomaticallySignIn(string origin, string email)
        {
            return loginPreferences != null && loginPreferences.autoLogin && !loginPreferences.paused
                && !String.IsNullOrEmpty(loginPreferences.password) && loginPreferences.Matches(origin, email);
        }

        private void UpdateLoginPreferences(LoginPreferences preferences)
        {
            ChatClient.SaveLoginPreferences(preferences);
            loginPreferences = preferences;
        }

        private async Task InitializeAuthAsync(string origin, string notice, string email = "")
        {
            if (String.IsNullOrWhiteSpace(origin))
            {
                ShowAuth(AuthMode.Login, new AuthStatus { registrationOpen = true }, "", notice, email);
                return;
            }
            ShowAuthLoading();
            AuthStatus status;
            try
            {
                using (var probe = new ChatClient(origin))
                    status = await probe.StatusAsync();
            }
            catch
            {
                status = new AuthStatus
                {
                    ownerConfigured = false,
                    bootstrapRequired = false,
                    registrationOpen = true,
                    emailVerificationRequired = false,
                    emailDeliveryConfigured = false
                };
                if (String.IsNullOrWhiteSpace(notice)) notice = "暂时无法连接服务器，请检查网络后重试。";
            }
            ShowAuth(AuthMode.Login, status, origin, notice, email);
        }

        private void ShowAuthLoading()
        {
            polling.Stop();
            content.Children.Clear();
            var center = new StackPanel
            {
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center
            };
            center.Children.Add(BrandMark(54));
            var text = Label("正在连接" + Program.AppName + "…", 17, Navy, true, new Thickness(0, 16, 0, 0));
            text.HorizontalAlignment = HorizontalAlignment.Center;
            center.Children.Add(text);
            content.Children.Add(center);
        }

        private void ShowAuth(AuthMode mode, AuthStatus status, string origin, string notice, string emailValue)
        {
            if (mode == AuthMode.Login && loginPreferences != null)
            {
                if (String.IsNullOrWhiteSpace(origin)) origin = loginPreferences.origin;
                if (String.IsNullOrWhiteSpace(emailValue) && loginPreferences.Matches(origin, loginPreferences.email))
                    emailValue = loginPreferences.email;
            }
            polling.Stop();
            content.Children.Clear();
            var stage = new Grid { Margin = new Thickness(28) };
            stage.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(5, GridUnitType.Star) });
            stage.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(6, GridUnitType.Star) });
            content.Children.Add(stage);

            var scene = new Grid();
            scene.Children.Add(new Border
            {
                Background = new LinearGradientBrush((Color)ColorConverter.ConvertFromString("#0D3150"),
                    (Color)ColorConverter.ConvertFromString("#167D97"), 18),
                CornerRadius = new CornerRadius(28)
            });
            var art = new Image { Source = Asset("whale.jpg"), Stretch = Stretch.UniformToFill, Opacity = 0.88, ClipToBounds = true };
            var artFrame = new Border
            {
                CornerRadius = new CornerRadius(22), Margin = new Thickness(24, 104, 24, 118), Clip = new RectangleGeometry(new Rect(0, 0, 1, 1)),
                Child = art
            };
            scene.Children.Add(artFrame);
            var slogan = new StackPanel { Margin = new Thickness(42, 38, 42, 0), VerticalAlignment = VerticalAlignment.Top };
            slogan.Children.Add(Label(Program.AppName, 31, White, true));
            slogan.Children.Add(Label("在同一个地方，继续我们的聊天。", 15, Paint("#D9F4FF"), false, new Thickness(0, 6, 0, 0)));
            scene.Children.Add(slogan);
            var privacy = new Border
            {
                Margin = new Thickness(40, 0, 40, 38), Padding = new Thickness(18, 13, 18, 13),
                CornerRadius = new CornerRadius(16), Background = Paint("#B30B2D47"), VerticalAlignment = VerticalAlignment.Bottom,
                Child = Label("连接自建服务器，和朋友一起养鱼。", 12, Paint("#EAF9FF"))
            };
            scene.Children.Add(privacy);
            stage.Children.Add(scene);

            var form = new StackPanel
            {
                MaxWidth = 410, Margin = new Thickness(22, 12, 22, 12)
            };
            var formScroll = new ScrollViewer { Content = form, VerticalContentAlignment = VerticalAlignment.Center,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled };
            Grid.SetColumn(formScroll, 1);
            stage.Children.Add(formScroll);

            string title;
            string subtitle;
            switch (mode)
            {
                case AuthMode.Register:
                    title = status.bootstrapRequired ? "初始化自建服务器" : "加入" + Program.AppName;
                    subtitle = "使用邮箱和密码注册。创建首个账号时需要实例初始化密钥。";
                    break;
                case AuthMode.RegisterVerify:
                    title = "验证注册邮箱";
                    subtitle = "六位验证码已发送，十分钟内有效。";
                    break;
                case AuthMode.Reset:
                    title = "找回密码";
                    subtitle = status.emailDeliveryConfigured ? "输入注册邮箱，我们会发送验证码。" : "邮件找回暂未开放，请妥善保存密码。";
                    break;
                case AuthMode.ResetVerify:
                    title = "设置新密码";
                    subtitle = "验证码通过后会退出所有旧设备。";
                    break;
                default:
                    title = "欢迎回来";
                    subtitle = "用邮箱和密码登录" + Program.AppName + "。";
                    break;
            }
            form.Children.Add(Label(title, 29, Ink, true));
            form.Children.Add(Label(subtitle, 13, Muted, false, new Thickness(0, 7, 0, 0)));

            var tabs = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 24, 0, 19) };
            tabs.Children.Add(Tab("登录", mode == AuthMode.Login));
            var registerTab = Tab("注册", mode == AuthMode.Register || mode == AuthMode.RegisterVerify);
            registerTab.Margin = new Thickness(7, 0, 7, 0);
            tabs.Children.Add(registerTab);
            tabs.Children.Add(Tab("找回密码", mode == AuthMode.Reset || mode == AuthMode.ResetVerify));
            form.Children.Add(tabs);
            var server = Input("https://服务器地址", origin);
            form.Children.Insert(0, Field("自建服务器地址", server));
            var email = Input("邮箱", emailValue);
            registerTab.Click += (s, args) => ShowAuth(AuthMode.Register, status, server.Text, "", email.Text);
            ((Button)tabs.Children[0]).Click += (s, args) => ShowAuth(AuthMode.Login, status, server.Text, "", email.Text);
            ((Button)tabs.Children[2]).Click += async (s, args) =>
            {
                AuthStatus targetStatus = status;
                try { using (var probe = new ChatClient(server.Text)) targetStatus = await probe.StatusAsync(); }
                catch (Exception) { }
                ShowAuth(AuthMode.Reset, targetStatus, server.Text, "", email.Text);
            };

            email.IsEnabled = mode != AuthMode.RegisterVerify && mode != AuthMode.ResetVerify;
            form.Children.Add(Field("邮箱", email));

            TextBox displayName = null;
            PasswordBox password = null;
            PasswordBox bootstrap = null;
            if (mode == AuthMode.Login || mode == AuthMode.Register)
            {
                password = PasswordInput("密码");
                form.Children.Add(Field("密码", password));
            }
            if (mode == AuthMode.Register)
            {
                displayName = Input("群友看到的名字", "");
                form.Children.Add(Field("显示名称", displayName));
                if (mode == AuthMode.Register)
                {
                    bootstrap = PasswordInput("现有初始化密钥");
                    form.Children.Add(Field("实例初始化密钥（首次注册时填写）", bootstrap));
                }
            }

            TextBox code = null;
            if (mode == AuthMode.RegisterVerify || mode == AuthMode.ResetVerify)
            {
                code = Input("六位验证码", "");
                code.MaxLength = 6;
                code.FontSize = 20;
                code.CharacterCasing = CharacterCasing.Upper;
                code.HorizontalContentAlignment = HorizontalAlignment.Center;
                form.Children.Add(Field("验证码", code));
            }
            if (mode == AuthMode.ResetVerify)
            {
                password = PasswordInput("新密码，至少 10 个字符");
                form.Children.Add(Field("新密码", password));
            }

            var error = Label(notice, 12, Alert, false, new Thickness(0, 11, 0, 0));
            var remember = new CheckBox { Content = "记住地址和密码", Foreground = Navy, FontSize = 13 };
            var automatic = new CheckBox { Content = "自动登录", Foreground = Navy, FontSize = 13, Margin = new Thickness(16, 0, 0, 0) };
            if (mode == AuthMode.Login)
            {
                var saved = loginPreferences;
                remember.IsChecked = saved != null && (!String.IsNullOrEmpty(saved.password) || saved.autoLogin);
                automatic.IsChecked = saved != null && saved.autoLogin;
                var options = new WrapPanel { Margin = new Thickness(0, 12, 0, 0) };
                options.Children.Add(remember);
                options.Children.Add(automatic);
                form.Children.Add(options);
                Action fillSavedPassword = () =>
                {
                    var preferred = loginPreferences;
                    if (preferred == null || String.IsNullOrEmpty(preferred.password)) return;
                    password.Password = remember.IsChecked == true && preferred.Matches(server.Text, email.Text) ? preferred.password : "";
                };
                fillSavedPassword();
                server.TextChanged += (s, args) => fillSavedPassword();
                email.TextChanged += (s, args) => fillSavedPassword();
                automatic.Checked += (s, args) => remember.IsChecked = true;
                automatic.Unchecked += (s, args) =>
                {
                    if (loginPreferences == null || !loginPreferences.autoLogin) return;
                    try
                    {
                        UpdateLoginPreferences(new LoginPreferences
                        {
                            origin = loginPreferences.origin, email = loginPreferences.email, password = loginPreferences.password
                        });
                        ChatClient.ClearSession();
                    }
                    catch (Exception) { error.Text = "无法更新本机的自动登录设置。"; }
                };
                remember.Unchecked += (s, args) =>
                {
                    try
                    {
                        bool hadPassword = loginPreferences != null && !String.IsNullOrEmpty(loginPreferences.password);
                        UpdateLoginPreferences(new LoginPreferences());
                        ChatClient.ClearSession();
                        automatic.IsChecked = false;
                        if (hadPassword) password.Clear();
                    }
                    catch (Exception) { error.Text = "无法清除本机保存的登录信息。"; }
                };
            }
            form.Children.Add(error);
            if (!status.emailDeliveryConfigured && mode == AuthMode.Reset)
            {
                form.Children.Add(Label("邮件找回暂未开放，请妥善保存密码。", 12, Alert, false, new Thickness(0, 7, 0, 0)));
            }

            var submit = MakeButton(
                mode == AuthMode.Login ? "登录" : mode == AuthMode.Register ? "注册并进入" : mode == AuthMode.Reset ? "发送验证码" :
                mode == AuthMode.RegisterVerify ? "验证并进入" : "验证并重置",
                true);
            submit.Margin = new Thickness(0, 17, 0, 0);
            submit.MinHeight = 44;
            submit.IsDefault = true;
            if (mode == AuthMode.Reset && !status.emailDeliveryConfigured)
            {
                submit.Content = "邮件找回暂未开放";
                form.IsEnabled = false;
            }
            form.Children.Add(submit);


            submit.Click += async (s, args) =>
            {
                error.Text = "";
                submit.IsEnabled = false;
                string actualOrigin = server.Text.Trim();
                string actualEmail = email.Text.Trim().ToLowerInvariant();
                try
                {
                    if (mode == AuthMode.Login)
                    {
                        if (String.IsNullOrWhiteSpace(actualEmail) || String.IsNullOrWhiteSpace(password.Password))
                            throw new ArgumentException("请填写邮箱和密码。");
                        string enteredPassword = password.Password;
                        await SignInAsync(actualOrigin, actualEmail, enteredPassword, signedOrigin =>
                        {
                            bool keep = remember.IsChecked == true;
                            UpdateLoginPreferences(new LoginPreferences
                            {
                                origin = keep ? signedOrigin : null, email = keep ? actualEmail : null,
                                password = keep ? enteredPassword : null, autoLogin = keep && automatic.IsChecked == true
                            });
                        });
                    }
                    else if (mode == AuthMode.Register)
                    {
                        if (String.IsNullOrWhiteSpace(actualEmail) || String.IsNullOrWhiteSpace(displayName.Text))
                            throw new ArgumentException("请填写邮箱和显示名称。");
                        if ((password.Password ?? "").Length < 10)
                            throw new ArgumentException("密码至少需要 10 个字符。");
                        var candidate = new ChatClient(actualOrigin);
                        try
                        {
                            AuthResult result = await candidate.RegisterAsync(
                                actualEmail,
                                password.Password,
                                displayName.Text.Trim(),
                                bootstrap == null ? null : bootstrap.Password);
                            Account signedIn = result.account ?? (await candidate.MeAsync()).account;
                            GroupsResult groups = await candidate.GroupsAsync();
                            ResetSavedLoginAfterRegistration();
                            await ActivateAsync(candidate, signedIn, groups);
                        }
                        catch { candidate.Dispose(); throw; }
                    }
                    else if (mode == AuthMode.RegisterVerify)
                    {
                        if (!System.Text.RegularExpressions.Regex.IsMatch(code.Text.Trim(), @"^\d{6}$"))
                            throw new ArgumentException("请输入六位数字验证码。");
                        var candidate = new ChatClient(actualOrigin);
                        try
                        {
                            AuthResult result = await candidate.RegisterVerifyAsync(actualEmail, code.Text.Trim());
                            Account signedIn = result.account ?? (await candidate.MeAsync()).account;
                            GroupsResult groups = await candidate.GroupsAsync();
                            ResetSavedLoginAfterRegistration();
                            await ActivateAsync(candidate, signedIn, groups);
                        }
                        catch { candidate.Dispose(); throw; }
                    }
                    else if (mode == AuthMode.Reset)
                    {
                        if (String.IsNullOrWhiteSpace(actualEmail)) throw new ArgumentException("请填写邮箱。");
                        using (var candidate = new ChatClient(actualOrigin))
                            await candidate.ResetRequestAsync(actualEmail);
                        ShowAuth(AuthMode.ResetVerify, status, actualOrigin, "如果该邮箱已注册，验证码已经发送。", actualEmail);
                    }
                    else
                    {
                        if (!System.Text.RegularExpressions.Regex.IsMatch(code.Text.Trim(), @"^\d{6}$"))
                            throw new ArgumentException("请输入六位数字验证码。");
                        if ((password.Password ?? "").Length < 10) throw new ArgumentException("新密码至少需要 10 个字符。");
                        using (var candidate = new ChatClient(actualOrigin))
                            await candidate.ResetVerifyAsync(actualEmail, code.Text.Trim(), password.Password);
                        if (loginPreferences != null && loginPreferences.Matches(actualOrigin, actualEmail))
                            UpdateLoginPreferences(new LoginPreferences { origin = loginPreferences.origin, email = loginPreferences.email });
                        ShowAuth(AuthMode.Login, status, actualOrigin, "密码已重置，请用新密码登录。", actualEmail);
                    }
                }
                catch (Exception ex)
                {
                    string fallback = ex is HttpRequestException ? "无法连接到服务器，请确认服务已启动后再试。" : "操作失败，请稍后重试。";
                    error.Text = Reason(ex, fallback);
                }
                finally
                {
                    submit.IsEnabled = true;
                }
            };
            email.Focus();
        }

        private async Task SignInAsync(string origin, string email, string password, Action<string> verified)
        {
            var candidate = new ChatClient(origin);
            try
            {
                AuthResult result = await candidate.LoginAsync(email, password);
                Account current = result.account ?? (await candidate.MeAsync()).account;
                if (current == null) throw new IOException("服务器没有返回账号资料。");
                GroupsResult groups = await candidate.GroupsAsync();
                if (verified != null) verified(candidate.Origin);
                await ActivateAsync(candidate, current, groups);
            }
            catch { if (client != candidate) candidate.Dispose(); throw; }
        }

        private async Task SignInWithRememberedPasswordAsync()
        {
            var saved = loginPreferences;
            ShowAuthLoading();
            string notice;
            try { await SignInAsync(saved.origin, saved.email, saved.password, null); return; }
            catch (Exception error)
            {
                notice = Reason(error, "暂时无法自动登录。");
                if (IsUnauthorized(error))
                {
                    notice = "保存的密码已失效，请重新输入。";
                    var stopped = new LoginPreferences { origin = saved.origin, email = saved.email };
                    loginPreferences = stopped;
                    try { ChatClient.SaveLoginPreferences(stopped); }
                    catch (Exception) { notice += " 无法更新本机的登录设置。"; }
                }
            }
            await InitializeAuthAsync(saved.origin, notice, saved.email);
        }

        private void ResetSavedLoginAfterRegistration()
        {
            if (loginPreferences == null) return;
            ChatClient.ClearLoginPreferences();
            loginPreferences = null;
        }

        private async Task ResumeAsync(SavedSession previous)
        {
            ShowAuthLoading();
            ChatClient candidate = null;
            Exception failure;
            try
            {
                candidate = new ChatClient(previous.origin, previous.cookie);
                Account current = (await candidate.MeAsync()).account;
                GroupsResult groups = await candidate.GroupsAsync();
                await ActivateAsync(candidate, current, groups);
                return;
            }
            catch (Exception error)
            {
                if (candidate != null && client != candidate) candidate.Dispose();
                failure = error;
            }
            if (IsUnauthorized(failure))
            {
                ChatClient.ClearSession();
                if (loginPreferences != null && CanAutomaticallySignIn(previous.origin, previous.email ?? loginPreferences.email))
                {
                    await SignInWithRememberedPasswordAsync();
                    return;
                }
            }
            await InitializeAuthAsync(previous.origin,
                IsUnauthorized(failure) ? "登录已过期，请重新登录。" : Reason(failure, "暂时无法恢复连接。"), previous.email);
        }

        private async Task ActivateAsync(ChatClient signedIn, Account signedAccount, GroupsResult result)
        {
            if (signedAccount == null) throw new IOException("服务器没有返回账号资料。");
            if (loginPreferences == null || CanAutomaticallySignIn(signedIn.Origin, signedAccount.email))
                signedIn.SaveSession(signedAccount.email);
            else ChatClient.ClearSession();
            if (client != null && client != signedIn) client.Dispose();
            client = signedIn;
            account = signedAccount;
            avatarCache.Clear();
            imagePreviews.Clear();
            memberProfiles.Clear();
            groupItems.Clear();
            if (result.groups != null) groupItems.AddRange(result.groups);
            invitations.Clear();
            if (result.invitations != null) invitations.AddRange(result.invitations);
            currentGroup = null;
            BuildShell();
            await LoadConversationAsync(null);
            polling.Start();
            if (client == signedIn && account != null && account.profilePending)
                await EditProfileAsync(true);
        }

        private void BuildShell()
        {
            polling.Stop();
            content.Children.Clear();
            profileDrawer = null;
            messages.Clear();
            var shell = new Grid { Margin = new Thickness(18) };
            shell.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(278) });
            shell.ColumnDefinitions.Add(new ColumnDefinition());
            content.Children.Add(shell);

            var aside = BuildSidebar();
            shell.Children.Add(aside);
            var main = new Grid { Margin = new Thickness(16, 0, 0, 0) };
            main.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            main.RowDefinitions.Add(new RowDefinition());
            main.Children.Add(BuildHeader());
            Grid.SetColumn(main, 1);
            shell.Children.Add(main);
            conversationHost = new Grid();
            Grid.SetRow(conversationHost, 1);
            main.Children.Add(conversationHost);
        }

        private Border BuildSidebar()
        {
            var side = new Grid();
            side.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            side.RowDefinitions.Add(new RowDefinition());
            side.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            var top = new StackPanel();
            accountAvatarHost = new ContentControl { HorizontalAlignment = HorizontalAlignment.Left };
            top.Children.Add(accountAvatarHost);
            UpdateAccountAvatar();
            accountName = Label(account == null ? "鲸鲸" : account.displayName, 19, White, true, new Thickness(0, 10, 0, 1));
            top.Children.Add(accountName);
            top.Children.Add(Label(account == null ? "" : account.email, 11, Paint("#A8C7DB")));
            side.Children.Add(top);

            var scroll = new ScrollViewer
            {
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
                Margin = new Thickness(0, 20, 0, 12)
            };
            var lists = new StackPanel();
            groupList = new StackPanel();
            lists.Children.Add(SectionLabel("会话"));
            lists.Children.Add(groupList);
            invitationList = new StackPanel { Margin = new Thickness(0, 18, 0, 0) };
            lists.Children.Add(invitationList);
            scroll.Content = lists;
            Grid.SetRow(scroll, 1);
            side.Children.Add(scroll);

            var bottom = new StackPanel();
            var nestButton = MakeButton("我的小窝", false);
            nestButton.Margin = new Thickness(0, 0, 0, 8);
            nestButton.Click += async (s, args) => await OpenOwnNestAsync();
            bottom.Children.Add(nestButton);
            var settings = MakeButton("养鱼设置", false);
            settings.Margin = new Thickness(0, 0, 0, 8);
            settings.Click += async (s, args) => await ShowWhaleSettingsAsync();
            bottom.Children.Add(settings);
            var whaleSpending = MakeButton("鲸鲸花费", false);
            whaleSpending.Margin = new Thickness(0, 0, 0, 8);
            whaleSpending.Click += async (s, args) => await ShowWhaleSpendingAsync();
            bottom.Children.Add(whaleSpending);
            var whaleInvites = MakeButton("鲸鱼邀请", false);
            whaleInvites.Margin = new Thickness(0, 0, 0, 8);
            whaleInvites.Click += async (s, args) => await ShowWhaleInvitationsAsync();
            bottom.Children.Add(whaleInvites);
            var logoutButton = MakeButton("退出登录", false);
            logoutButton.Background = Paint("#284D68");
            logoutButton.Foreground = White;
            logoutButton.Click += async (s, args) => await LogoutAsync();
            bottom.Children.Add(logoutButton);
            Grid.SetRow(bottom, 2);
            side.Children.Add(bottom);
            RefreshSidebar();
            return Card(side, Paint("#113C58"), Paint("#1F5572"), 24, new Thickness(20));
        }

        private Border BuildHeader()
        {
            var header = new Grid { Margin = new Thickness(0, 0, 0, 13) };
            header.ColumnDefinitions.Add(new ColumnDefinition());
            header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var info = new StackPanel();
            currentTitle = Label("鲸鲸", 20, Ink, true);
            currentSubtitle = Label("选择会话", 12, Muted);
            connection = currentSubtitle;
            info.Children.Add(currentTitle);
            info.Children.Add(currentSubtitle);
            header.Children.Add(info);
            var actions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            privateSettingsButton = MakeButton("私聊设置", false);
            privateSettingsButton.Click += async (s, args) => await ShowPrivateBehaviorAsync();
            actions.Children.Add(privateSettingsButton);
            groupMembersButton = MakeButton("群成员", false);
            groupMembersButton.Margin = new Thickness(0, 0, 7, 0);
            groupMembersButton.Click += async (s, args) => await ShowMembersAsync();
            actions.Children.Add(groupMembersButton);
            groupWhalesButton = MakeButton("群里的鲸鱼", false);
            groupWhalesButton.Margin = new Thickness(0, 0, 7, 0);
            groupWhalesButton.Click += async (s, args) => await ShowGroupWhalesAsync();
            actions.Children.Add(groupWhalesButton);
            groupInviteButton = MakeButton("邀请群友", true);
            groupInviteButton.Click += async (s, args) => await InviteAsync();
            actions.Children.Add(groupInviteButton);
            Grid.SetColumn(actions, 1);
            header.Children.Add(actions);
            UpdateHeader();
            return Card(header, White, Line, 18, new Thickness(18, 12, 16, 12));
        }

        private void UpdateHeader(bool preserveStatus = false)
        {
            if (currentTitle == null) return;
            privateSettingsButton.Visibility = currentGroup == null ? Visibility.Visible : Visibility.Collapsed;
            groupWhalesButton.Visibility = currentGroup == null ? Visibility.Collapsed : Visibility.Visible;
            groupMembersButton.Visibility = currentGroup == null ? Visibility.Collapsed : Visibility.Visible;
            groupInviteButton.Visibility = currentGroup != null && currentGroup.isOwner ? Visibility.Visible : Visibility.Collapsed;
            if (currentGroup == null)
            {
                currentTitle.Text = "我的鲸鱼";
                if (!preserveStatus) currentSubtitle.Text = "私聊";
            }
            else
            {
                currentTitle.Text = currentGroup.name;
                if (!preserveStatus) currentSubtitle.Text = currentGroup.memberCount + " 位成员 · " + (currentGroup.isOwner ? "由你创建" : "群聊");
            }
        }

        private void RefreshSidebar()
        {
            if (groupList == null) return;
            groupList.Children.Clear();
            if (account != null)
            {
                var privateButton = ConversationButton("我的鲸鱼", "私聊", currentGroup == null);
                privateButton.Click += async (s, args) => await LoadConversationAsync(null);
                groupList.Children.Add(privateButton);
            }
            foreach (GroupInfo group in groupItems)
            {
                var item = ConversationButton(group.name, group.memberCount + " 位成员", currentGroup != null && currentGroup.id == group.id);
                item.Click += async (s, args) => await LoadConversationAsync(group);
                groupList.Children.Add(item);
            }
            if (account != null)
            {
                var create = MakeButton("＋ 新建群聊", false);
                create.HorizontalAlignment = HorizontalAlignment.Stretch;
                create.Margin = new Thickness(0, 9, 0, 0);
                create.Click += async (s, args) => await CreateGroupAsync();
                groupList.Children.Add(create);
            }
            else if (groupItems.Count == 0)
            {
                groupList.Children.Add(Label("还没有加入群聊。接受主人的邀请后会显示在这里。", 12, Paint("#A8C7DB"), false, new Thickness(2, 7, 2, 0)));
            }

            invitationList.Children.Clear();
            if (invitations.Count > 0)
            {
                invitationList.Children.Add(SectionLabel("群聊邀请"));
                foreach (Invitation invite in invitations.ToList())
                    invitationList.Children.Add(InvitationCard(invite));
            }
        }

        private Button ConversationButton(string title, string subtitle, bool active)
        {
            var stack = new StackPanel();
            stack.Children.Add(Label(title, 14, active ? White : Paint("#D8ECF7"), true));
            stack.Children.Add(Label(subtitle, 11, active ? Paint("#C4F2F1") : Paint("#90B3C9")));
            var button = new Button
            {
                Content = stack,
                HorizontalContentAlignment = HorizontalAlignment.Left,
                Background = active ? Paint("#1B6179") : Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Padding = new Thickness(13, 10, 13, 10),
                Margin = new Thickness(0, 0, 0, 5),
                Cursor = Cursors.Hand
            };
            AutomationProperties.SetName(button, title);
            return button;
        }

        private FrameworkElement InvitationCard(Invitation invitation)
        {
            var stack = new StackPanel();
            stack.Children.Add(Label(invitation.groupName, 13, Navy, true));
            stack.Children.Add(Label("来自 " + invitation.inviterName, 11, Muted));
            var actions = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 7, 0, 0) };
            var accept = MakeButton("加入", true);
            accept.Padding = new Thickness(10, 5, 10, 5);
            var decline = MakeButton("拒绝", false);
            decline.Padding = new Thickness(9, 5, 9, 5);
            decline.Margin = new Thickness(6, 0, 0, 0);
            actions.Children.Add(accept);
            actions.Children.Add(decline);
            stack.Children.Add(actions);
            accept.Click += async (s, args) =>
            {
                try
                {
                    await client.AcceptInvitationAsync(invitation.id);
                    await RefreshGroupsAsync();
                    GroupInfo joined = groupItems.FirstOrDefault(item => item.id == invitation.groupId);
                    if (joined != null) await LoadConversationAsync(joined);
                }
                catch (Exception error) { MessageBox.Show(this, Reason(error, "暂时无法接受邀请。"), Title); }
            };
            decline.Click += async (s, args) =>
            {
                try { await client.DeclineInvitationAsync(invitation.id); await RefreshGroupsAsync(); }
                catch (Exception error) { MessageBox.Show(this, Reason(error, "暂时无法拒绝邀请。"), Title); }
            };
            return Card(stack, Paint("#EEF7F7"), Paint("#C9E5E1"), 12, new Thickness(11));
        }

        private async Task RefreshGroupsAsync()
        {
            if (client == null) return;
            var active = client;
            GroupsResult result = await active.GroupsAsync();
            if (client != active) return;
            bool profileChanged = UpdateSelfProfile(result.selfProfile);
            if (profileChanged && timeline != null) Render(false);
            groupItems.Clear();
            if (result.groups != null) groupItems.AddRange(result.groups);
            invitations.Clear();
            if (result.invitations != null) invitations.AddRange(result.invitations);
            if (currentGroup != null)
            {
                GroupInfo updated = groupItems.FirstOrDefault(item => item.id == currentGroup.id);
                if (updated == null)
                {
                    currentGroup = null;
                    ShowEmptyConversation();
                }
                else currentGroup = updated;
            }
            RefreshSidebar();
            UpdateHeader(timeline != null);
        }

        private async Task LoadConversationAsync(GroupInfo group)
        {
            if (client == null) return;
            if (group == null && account == null)
            {
                ShowEmptyConversation();
                return;
            }
            var active = client;
            long generation = ++profileConversationGeneration;
            loadingConversation = true;
            ClearVoiceComposer();
            try
            {
                PageResult first = group == null ? await active.MessagesAsync() : await active.GroupMessagesAsync(group.id);
                if (client != active || generation != profileConversationGeneration) return;
                currentGroup = group;
                memberProfiles.Clear();
                ApplyProfiles(first);
                messages.Clear();
                Merge(first.messages);
                hasOlder = first.hasMore;
                catchup = false;
                cursor = Math.Max(first.cursor, (first.messages ?? new Message[0]).Select(item => item.id).DefaultIfEmpty().Max());
                olderCursor = Ordered().Select(item => item.id).FirstOrDefault();
                ClearPending();
                BuildChatView();
                Render(true);
                RefreshSidebar();
                UpdateHeader();
                ShowReplyProgress(first.replyStatus);
                polling.Start();
            }
            catch (Exception error)
            {
                if (client != active || generation != profileConversationGeneration) return;
                if (IsUnauthorized(error)) Expired();
                else MessageBox.Show(this, Reason(error, "暂时无法打开这个会话。"), Title);
            }
            finally
            {
                if (generation == profileConversationGeneration)
                {
                    loadingConversation = false;
                    UpdateComposerActions();
                }
            }
        }

        private void BuildChatView()
        {
            conversationHost.Children.Clear();
            var chat = new Grid();
            chat.RowDefinitions.Add(new RowDefinition());
            chat.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            transcript = new StackPanel { Margin = new Thickness(17, 16, 15, 12) };
            timeline = new ScrollViewer
            {
                Content = transcript,
                Background = Back,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
                Focusable = true
            };
            AutomationProperties.SetName(timeline, "聊天记录");
            chat.Children.Add(timeline);
            var composerStack = new StackPanel();
            composerStack.Children.Add(BuildComposer());
            stickerShelf = CreateStickerShelf();
            composerStack.Children.Add(stickerShelf);
            Grid.SetRow(composerStack, 1);
            chat.Children.Add(composerStack);
            conversationHost.Children.Add(Card(chat, White, Line, 20, new Thickness(0)));
            UpdateComposerActions();
        }

        private Border BuildComposer()
        {
            var composer = new StackPanel();
            var toolbar = new DockPanel { Margin = new Thickness(5, 3, 5, 5), LastChildFill = true };
            send = MakeButton("发送", true);
            send.MinWidth = 78;
            send.ToolTip = "按 Enter 发送";
            send.Click += async (s, args) => await SendAsync();
            DockPanel.SetDock(send, Dock.Right);
            toolbar.Children.Add(send);
            var tools = new StackPanel { Orientation = Orientation.Horizontal };
            stickerTool = ComposerTool("\uE899", "表情");
            stickerTool.Click += async (sender, e) => await ToggleStickerShelfAsync();
            tools.Children.Add(stickerTool);

            attachmentTool = ComposerTool("\uE710", "添加图片或视频");
            var attach = new ContextMenu { PlacementTarget = attachmentTool, Placement = System.Windows.Controls.Primitives.PlacementMode.Top };
            var sendImage = new MenuItem { Header = "发图片" };
            sendImage.Click += (sender, e) => ChooseChatFile(false);
            var sendVideo = new MenuItem { Header = "发视频" };
            sendVideo.Click += (sender, e) => ChooseChatFile(true);
            attach.Items.Add(sendImage);
            attach.Items.Add(sendVideo);
            attachmentTool.Click += (sender, e) => attach.IsOpen = true;
            tools.Children.Add(attachmentTool);

            voiceTool = ComposerTool("\uE720", "录制语音");
            voiceTool.Click += (sender, e) => StartVoiceRecording();
            tools.Children.Add(voiceTool);

            draft = new RichTextBox(CreateDraftDocument())
            {
                MinHeight = 54, MaxHeight = 154, AcceptsReturn = true,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                Padding = new Thickness(12, 9, 12, 4), BorderThickness = new Thickness(0),
                Background = Brushes.Transparent, Foreground = Ink,
                ToolTip = "Ctrl+V 粘贴，回车发送，Shift+回车换行"
            };
            AutomationProperties.SetName(draft, "聊天消息");
            CommandManager.AddPreviewExecutedHandler(draft, (sender, e) =>
            {
                if (e.Command == ApplicationCommands.Paste && PasteClipboardImage()) e.Handled = true;
            });
            DataObject.AddPastingHandler(draft, (sender, e) =>
            {
                if (e.DataObject.GetDataPresent(DataFormats.UnicodeText)) e.FormatToApply = DataFormats.UnicodeText;
                else if (e.DataObject.GetDataPresent(DataFormats.Text)) e.FormatToApply = DataFormats.Text;
                else e.CancelCommand();
            });
            draft.PreviewKeyDown += async (sender, args) =>
            {
                if (args.Key == Key.V && Keyboard.Modifiers == ModifierKeys.Control && PasteClipboardImage())
                {
                    args.Handled = true;
                    return;
                }
                if (args.Key == Key.Enter && Keyboard.Modifiers == ModifierKeys.None)
                {
                    args.Handled = true;
                    await SendAsync();
                }
            };
            var input = new Grid();
            input.Children.Add(draft);
            var placeholder = Label(currentGroup == null ? "给鲸鲸发消息…" : "和群友说点什么…", 13, Muted, false, new Thickness(13, 0, 7, 0));
            placeholder.IsHitTestVisible = false;
            placeholder.VerticalAlignment = VerticalAlignment.Top;
            placeholder.Margin = new Thickness(13, 10, 7, 0);
            placeholder.Focusable = false;
            input.Children.Add(placeholder);
            draft.TextChanged += (s, args) =>
            {
                string text;
                List<DraftMedia> media;
                ReadDraft(out text, out media);
                placeholder.Visibility = text.Length == 0 && media.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
                var editor = (RichTextBox)s;
                if (editor == draft && editor.IsKeyboardFocusWithin && text.Length > 0) SignalTyping();
                if (media.Count == 0 && !editor.IsUndoEnabled)
                {
                    editor.Dispatcher.BeginInvoke(DispatcherPriority.Input, new Action(() =>
                    {
                        if (editor != draft || editor.IsUndoEnabled) return;
                        string currentText;
                        List<DraftMedia> currentMedia;
                        ReadDraft(out currentText, out currentMedia);
                        if (currentMedia.Count == 0) editor.IsUndoEnabled = true;
                    }));
                }
            };
            composer.Children.Add(input);
            toolbar.Children.Add(tools);
            composer.Children.Add(toolbar);
            voiceComposer = BuildVoiceComposer();
            voiceComposer.Margin = new Thickness(5, 2, 5, 5);
            composer.Children.Add(voiceComposer);
            var editorCard = Card(composer, White, Line, 13, new Thickness(3));
            return Card(editorCard, Back, Brushes.Transparent, 0, new Thickness(14, 4, 14, 13));
        }

        private IEnumerable<Message> Ordered()
        {
            return messages.Values.OrderBy(item => item.Time).ThenBy(item => item.id);
        }

        private bool Merge(IEnumerable<Message> incoming)
        {
            bool changed = false;
            foreach (Message item in incoming ?? new Message[0])
            {
                if (item == null || item.id <= 0 || messages.ContainsKey(item.id)) continue;
                messages[item.id] = item;
                changed = true;
            }
            return changed;
        }

        private void Render(bool bottom, bool preserveHistory = false)
        {
            if (timeline == null) return;
            double offset = timeline.VerticalOffset;
            double height = timeline.ExtentHeight;
            transcript.Children.Clear();
            if (hasOlder)
            {
                var earlier = MakeButton("查看更早的消息", false);
                earlier.HorizontalAlignment = HorizontalAlignment.Center;
                earlier.Margin = new Thickness(0, 0, 0, 12);
                earlier.Click += async (s, args) => { earlier.IsEnabled = false; await OlderAsync(); earlier.IsEnabled = true; };
                transcript.Children.Add(earlier);
            }
            if (messages.Count == 0 && pendingId == null)
            {
                var emptyCard = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 40, 0, 0) };
                emptyCard.Children.Add(Label(currentGroup == null ? "从一句晚安开始吧" : "群聊还很安静，来开启第一个话题吧", 16, Navy, true));
                emptyCard.Children.Add(Label("在养鱼设置中创建鲸鱼并配置模型。", 12, Muted, false, new Thickness(0, 5, 0, 0)));
                transcript.Children.Add(emptyCard);
            }
            DateTime? day = null;
            foreach (Message item in Ordered())
            {
                DateTime local = item.Time.LocalDateTime;
                if (!day.HasValue || day.Value != local.Date)
                {
                    day = local.Date;
                    var separator = Label(local.ToString("yyyy年M月d日", CultureInfo.InvariantCulture), 11, Muted, false, new Thickness(0, 6, 0, 11));
                    separator.HorizontalAlignment = HorizontalAlignment.Center;
                    transcript.Children.Add(separator);
                }
                transcript.Children.Add(Row(item));
            }
            if (pendingId != null && !messages.Values.Any(item => item.clientId == pendingId))
            {
                var message = new Message
                {
                    role = "user", source = "app", text = pendingVoice != null
                        ? "语音 · " + VoiceDuration(pendingVoice.DurationMs)
                        : pendingMedia != null && pendingMedia.Count > 0
                            ? (pendingText.Length == 0 ? "附件" : pendingText + "\n附件") : pendingText,
                    senderAccountId = account == null ? (long?)null : account.id,
                    speakerName = account == null ? "你" : account.displayName,
                    createdAt = DateTimeOffset.Now.ToString("o")
                };
                transcript.Children.Add(Row(message, sendError ?? "发送中…"));
                if (sendError != null)
                {
                    var retry = MakeButton("重试", true);
                    retry.HorizontalAlignment = HorizontalAlignment.Right;
                    retry.Margin = new Thickness(0, 0, 0, 10);
                    retry.Click += async (s, args) => await SendAsync();
                    var cancel = MakeButton("取消发送", false);
                    cancel.HorizontalAlignment = HorizontalAlignment.Right;
                    cancel.Click += (sender, args) => { ClearPending(); Render(false); };
                    transcript.Children.Add(retry);
                    transcript.Children.Add(cancel);
                }
            }
            var scrolling = timeline;
            Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(() =>
            {
                if (scrolling != timeline) return;
                if (bottom) scrolling.ScrollToEnd();
                else scrolling.ScrollToVerticalOffset(offset + (preserveHistory ? Math.Max(0, scrolling.ExtentHeight - height) : 0));
            }));
        }

        private FrameworkElement Row(Message item, string state = null)
        {
            bool mine = item.role == "user"
                && (currentGroup == null || (account != null && item.senderAccountId == account.id));
            var row = new StackPanel
            {
                HorizontalAlignment = mine ? HorizontalAlignment.Right : HorizontalAlignment.Left,
                Margin = new Thickness(0)
            };
            bool assistant = item.role == "assistant";
            ProfileSummary profile = mine ? account : null;
            long groupId = currentGroup == null ? 0 : currentGroup.id;
            long senderId = item.senderAccountId.GetValueOrDefault();
            if (!mine && !assistant) memberProfiles.TryGetValue(senderId, out profile);
            string speaker = assistant ? (item.speakerName ?? "小鲸鱼") : profile != null ? profile.displayName
                : String.IsNullOrWhiteSpace(item.speakerName) ? "群友" : item.speakerName;
            if (!mine)
                row.Children.Add(Label(speaker, 11, currentGroup == null ? Muted : Cyan, true, new Thickness(3, 0, 0, 4)));
            var bubble = new StackPanel { MaxWidth = 500 };
            FillBubble(bubble, item, mine);
            if (bubble.Children.Count == 0)
                bubble.Children.Add(Label("消息内容不可用", 13, mine ? White : Muted));
            row.Children.Add(Card(bubble, mine ? Blue : White, mine ? Blue : Line, 16, new Thickness(13, 9, 13, 9)));
            string detail = speaker + " · " + item.Time.LocalDateTime.ToString("HH:mm", CultureInfo.InvariantCulture);
            if (!String.IsNullOrEmpty(state)) detail += " · " + state;
            if (currentGroup != null && item.id > 0)
            {
                var menu = new ContextMenu();
                var quote = new MenuItem { Header = "引用这条消息" };
                quote.Click += (s, e) => InsertWhaleReference(">>" + item.id + " ");
                menu.Items.Add(quote);
                row.ContextMenu = menu;
            }
            var caption = Label(detail, 10, state != null && sendError != null ? Alert : Muted, false, new Thickness(3, 4, 2, 0));
            caption.HorizontalAlignment = mine ? HorizontalAlignment.Right : HorizontalAlignment.Left;
            row.Children.Add(caption);
            Func<Task> openProfile = null;
            if (groupId > 0 && !assistant && senderId > 0)
                openProfile = () => ShowMemberProfileAsync(groupId, senderId);
            else if (mine) openProfile = () => EditProfileAsync(false);
            FrameworkElement portrait = ProfileAvatar(profile, speaker, 36, assistant, openProfile);
            var whalePortrait = portrait as Border;
            if (assistant && item.whaleId.HasValue && whalePortrait != null)
                LoadPortrait(whalePortrait, "/api/whales/" + item.whaleId.Value + "/avatar?group=" + groupId);
            portrait.Margin = mine ? new Thickness(8, 0, 0, 0) : new Thickness(0, 0, 8, 0);
            portrait.VerticalAlignment = VerticalAlignment.Top;
            var line = new StackPanel
            {
                Orientation = Orientation.Horizontal, HorizontalAlignment = row.HorizontalAlignment,
                Margin = new Thickness(mine ? 42 : 0, 1, mine ? 0 : 42, 13)
            };
            if (!mine) line.Children.Add(portrait);
            line.Children.Add(row);
            if (mine) line.Children.Add(portrait);
            return line;
        }

        private async Task PollAsync()
        {
            if (reading || loadingConversation || client == null || account == null || timeline == null) return;
            reading = true;
            ChatClient active = client;
            long generation = profileConversationGeneration;
            bool refreshMembership = false;
            try
            {
                bool changed = false;
                string progress = null;
                for (int page = 0; page < 4; page++)
                {
                    PageResult result = currentGroup == null
                        ? await active.MessagesAsync("&after=" + cursor.ToString(CultureInfo.InvariantCulture))
                        : await active.GroupMessagesAsync(currentGroup.id, "&after=" + cursor.ToString(CultureInfo.InvariantCulture));
                    if (client != active || generation != profileConversationGeneration) return;
                    progress = result.replyStatus;
                    changed = ApplyProfiles(result) || changed;
                    changed = Merge(result.messages) || changed;
                    long next = Math.Max(result.cursor, (result.messages ?? new Message[0]).Select(item => item.id).DefaultIfEmpty().Max());
                    if (!result.hasMore || next <= cursor) { cursor = Math.Max(next, cursor); catchup = false; break; }
                    cursor = next;
                    catchup = true;
                }
                if (pendingId != null && messages.Values.Any(item => item.clientId == pendingId))
                {
                    ClearPending();
                    changed = true;
                }
                if (changed) Render(timeline.VerticalOffset >= timeline.ScrollableHeight - 90);
                ShowReplyProgress(progress);
                if (DateTime.UtcNow >= nextMembershipSync && !sending)
                {
                    nextMembershipSync = DateTime.UtcNow.AddSeconds(15);
                    await RefreshGroupsAsync();
                }
            }
            catch (Exception error)
            {
                if (client != active) return;
                if (IsUnauthorized(error)) Expired();
                else if (error is ChatException && ((ChatException)error).Status == HttpStatusCode.NotFound)
                    refreshMembership = true;
                else connection.Text = "连接中断，正在重试…";
            }
            finally { reading = false; }
            if (refreshMembership && client == active && generation == profileConversationGeneration)
            {
                await RefreshGroupsAsync();
                if (groupItems.Count > 0) await LoadConversationAsync(groupItems[0]);
                else ShowEmptyConversation();
            }
        }

        private async Task OlderAsync()
        {
            if (!hasOlder || client == null || olderCursor <= 0 || account == null) return;
            var active = client;
            try
            {
                string cursorText = "&before=" + olderCursor.ToString(CultureInfo.InvariantCulture);
                PageResult page = currentGroup == null
                    ? await active.MessagesAsync(cursorText)
                    : await active.GroupMessagesAsync(currentGroup.id, cursorText);
                if (client != active) return;
                hasOlder = page.hasMore;
                Merge(page.messages);
                olderCursor = (page.messages ?? new Message[0]).Where(item => item != null)
                    .OrderBy(item => item.Time).ThenBy(item => item.id).Select(item => item.id).FirstOrDefault();
                Render(false, true);
            }
            catch (Exception error)
            {
                if (IsUnauthorized(error)) Expired();
                else connection.Text = Reason(error, "无法加载更早的消息。");
            }
        }

        private async Task SendAsync()
        {
            if (sending || loadingConversation || recorder != null || voiceDraft != null || client == null) return;
            if (pendingId == null)
            {
                string text;
                List<DraftMedia> items;
                ReadDraft(out text, out items);
                if (text.Length > 4000) { connection.Text = "消息文字最多 4000 个字符。"; return; }
                if (String.IsNullOrWhiteSpace(text) && items.Count == 0) return;
                draft.Document = CreateDraftDocument();
                draft.IsUndoEnabled = true;
                pendingId = Guid.NewGuid().ToString("N");
                pendingText = text;
                pendingMedia = items;
            }
            string requestId = pendingId;
            string message = pendingText;
            var voice = pendingVoice;
            long? groupId = currentGroup == null ? (long?)null : currentGroup.id;
            long generation = profileConversationGeneration;
            ChatClient active = client;
            sending = true;
            UpdateComposerActions();
            sendError = null;
            Render(true);
            try
            {
                SendResult result;
                if (voice != null)
                    result = await active.SendVoiceAsync(groupId, requestId, voice.Wave);
                else
                {
                    object[] attachments = await UploadDraftAsync(active, pendingMedia);
                    if (client != active || generation != profileConversationGeneration) return;
                    result = attachments.Length > 0
                        ? await active.SendMediaAsync(groupId, requestId, message, attachments)
                        : groupId.HasValue ? await active.SendGroupAsync(groupId.Value, requestId, message)
                        : await active.SendAsync(requestId, message);
                }
                if (client != active || generation != profileConversationGeneration) return;
                if (result.message == null) throw new IOException("聊天服务未确认发送。");
                Merge(new[] {result.message});
                ClearPending();
                if (replyFeatures) polling.Interval = TimeSpan.FromMilliseconds(450);
            }
            catch (Exception error)
            {
                if (client != active || generation != profileConversationGeneration) return;
                if (IsUnauthorized(error)) { Expired(); return; }
                if (pendingId == requestId)
                    sendError = Reason(error, "发送失败");
            }
            finally
            {
                sending = false;
                UpdateComposerActions();
                if (client == active && generation == profileConversationGeneration) Render(true);
            }
        }

        private async Task CreateGroupAsync()
        {
            string name = Prompt("新建群聊", "群聊名称", "");
            if (String.IsNullOrWhiteSpace(name)) return;
            try
            {
                GroupResult result = await client.CreateGroupAsync(name.Trim());
                await RefreshGroupsAsync();
                if (result != null && result.group != null) await LoadConversationAsync(result.group);
            }
            catch (Exception error) { MessageBox.Show(this, Reason(error, "暂时无法创建群聊。"), Title); }
        }

        private async Task InviteAsync()
        {
            if (currentGroup == null || !currentGroup.isOwner) return;
            string email = Prompt("邀请群友", "对方注册邮箱", "");
            if (String.IsNullOrWhiteSpace(email)) return;
            try
            {
                await client.InviteAsync(currentGroup.id, email.Trim());
                MessageBox.Show(this, "邀请已发送。对方同意后会出现在群成员里。", Title, MessageBoxButton.OK, MessageBoxImage.Information);
            }
            catch (Exception error) { MessageBox.Show(this, Reason(error, "暂时无法发送邀请。"), Title); }
        }

        private async Task ShowMembersAsync()
        {
            if (currentGroup == null) return;
            MembersResult result;
            try { result = await client.MembersAsync(currentGroup.id); }
            catch (Exception error) { MessageBox.Show(this, Reason(error, "暂时无法读取群成员。"), Title); return; }
            var dialog = new Window
            {
                Owner = this, Title = currentGroup.name + " · 群成员", Width = 470,
                SizeToContent = SizeToContent.Height, MaxHeight = 690, WindowStartupLocation = WindowStartupLocation.CenterOwner,
                ResizeMode = ResizeMode.NoResize, Background = Back
            };
            var list = new StackPanel { Margin = new Thickness(22) };
            list.Children.Add(Label(currentGroup.name, 23, Ink, true));
            list.Children.Add(Label((result.members ?? new GroupMember[0]).Length + " 位成员", 12, Muted, false, new Thickness(0, 4, 0, 16)));
            var scroll = new ScrollViewer { MaxHeight = 510, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = list };
            dialog.Content = scroll;
            foreach (GroupMember member in result.members ?? new GroupMember[0])
            {
                var row = new DockPanel { LastChildFill = true, Margin = new Thickness(0, 0, 0, 8) };
                if (currentGroup.isOwner && member.memberRole != "owner" && member.id != account.id)
                {
                    var remove = MakeButton("移出", false);
                    remove.Padding = new Thickness(10, 5, 10, 5);
                    DockPanel.SetDock(remove, Dock.Right);
                    row.Children.Add(remove);
                    long target = member.id;
                    remove.Click += async (s, args) =>
                    {
                        if (MessageBox.Show(dialog, "确定把 " + member.displayName + " 移出群聊？", Title, MessageBoxButton.YesNo) != MessageBoxResult.Yes) return;
                        try
                        {
                            await client.RemoveMemberAsync(currentGroup.id, target);
                            dialog.Close();
                            await RefreshGroupsAsync();
                        }
                        catch (Exception error) { MessageBox.Show(dialog, Reason(error, "暂时无法移除成员。"), Title); }
                    };
                }
                var text = new StackPanel();
                text.Children.Add(Label(member.displayName + (member.memberRole == "owner" ? " · 主人" : ""), 14, Ink, true));
                if (!String.IsNullOrWhiteSpace(member.email)) text.Children.Add(Label(member.email, 11, Muted));
                row.Children.Add(text);
                list.Children.Add(Card(row, White, Line, 12, new Thickness(12, 9, 12, 9)));
            }
            dialog.ShowDialog();
        }

        private string Prompt(string title, string label, string initial)
        {
            string result = null;
            var dialog = new Window
            {
                Owner = this, Title = title, Width = 430, SizeToContent = SizeToContent.Height,
                WindowStartupLocation = WindowStartupLocation.CenterOwner, ResizeMode = ResizeMode.NoResize,
                Background = Back
            };
            var stack = new StackPanel { Margin = new Thickness(24) };
            stack.Children.Add(Label(title, 22, Ink, true));
            stack.Children.Add(Label(label, 12, Muted, false, new Thickness(0, 5, 0, 10)));
            var input = Input(label, initial);
            stack.Children.Add(input);
            var actions = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 18, 0, 0) };
            var cancel = MakeButton("取消", false);
            cancel.IsCancel = true;
            var confirm = MakeButton("确定", true);
            confirm.IsDefault = true;
            confirm.Margin = new Thickness(8, 0, 0, 0);
            actions.Children.Add(cancel);
            actions.Children.Add(confirm);
            stack.Children.Add(actions);
            dialog.Content = Card(stack, White, Line, 20, new Thickness(0));
            confirm.Click += (s, args) =>
            {
                if (String.IsNullOrWhiteSpace(input.Text)) return;
                result = input.Text.Trim();
                dialog.Close();
            };
            cancel.Click += (s, args) => dialog.Close();
            dialog.Loaded += (s, args) => input.Focus();
            dialog.ShowDialog();
            return result;
        }

        private void ShowEmptyConversation()
        {
            if (conversationHost == null) return;
            profileConversationGeneration++;
            loadingConversation = false;
            ClearVoiceComposer();
            ClearPending();
            timeline = null;
            currentGroup = null;
            conversationHost.Children.Clear();
            var panel = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(32) };
            panel.Children.Add(Label("还没有加入群聊", 23, Ink, true));
            panel.Children.Add(Label("等待主人邀请你。成员不能与鲸鲸私聊，但可以在共同群聊里一起聊天。", 13, Muted, false, new Thickness(0, 7, 0, 0)));
            panel.Children.Add(Label("收到邀请后，左侧会出现加入按钮。", 12, Cyan, false, new Thickness(0, 16, 0, 0)));
            conversationHost.Children.Add(Card(panel, White, Line, 22, new Thickness(34)));
            UpdateHeader();
        }

        private async Task LogoutAsync()
        {
            CloseWhaleNest();
            var active = client;
            string email = account == null ? "" : account.email;
            client = null;
            account = null;
            ClearVoiceComposer();
            ClearPending();
            polling.Stop();
            ChatClient.ClearSession();
            string notice = "";
            if (loginPreferences != null && loginPreferences.autoLogin)
            {
                loginPreferences.paused = true;
                try { ChatClient.SaveLoginPreferences(loginPreferences); }
                catch (Exception) { notice = "无法在本机暂停自动登录。"; }
            }
            await InitializeAuthAsync(active == null ? ChatClient.DefaultOrigin : active.Origin, notice, email);
            if (active != null)
            {
                try { await active.LogoutAsync(); }
                catch { }
                finally { active.Dispose(); }
            }
        }

        private void Expired()
        {
            CloseWhaleNest();
            string origin = client == null ? ChatClient.DefaultOrigin : client.Origin;
            string email = account == null ? "" : account.email;
            polling.Stop();
            ChatClient.ClearSession();
            if (client != null) client.Dispose();
            client = null;
            account = null;
            ClearVoiceComposer();
            ClearPending();
            Dispatcher.BeginInvoke(new Action(async () =>
                await InitializeAuthAsync(origin, "登录已过期，请重新登录。", email)));
        }

        private async Task PreviewAsync(Attachment attachment)
        {
            var active = client;
            if (active == null) return;
            byte[] bytes = await active.GetAttachmentAsync(attachment.url);
            if (client != active) return;
            if (attachment.kind == "image")
            {
                ShowChatImage(bytes, attachment, active);
            }
            else if (attachment.kind == "audio") PlayAudio(bytes, attachment.mime);
        }

        private void PlayAudio(byte[] bytes, string mime, string title = "聊天语音")
        {
            string suffix;
            switch ((mime ?? "").Split(';')[0])
            {
                case "audio/wav": case "audio/x-wav": case "audio/wave": suffix = ".wav"; break;
                case "audio/mpeg": case "audio/mp3": suffix = ".mp3"; break;
                case "audio/aac": suffix = ".aac"; break;
                case "audio/mp4": case "audio/m4a": case "audio/x-m4a": suffix = ".m4a"; break;
                case "audio/ogg": suffix = ".ogg"; break;
                default: throw new IOException("暂时无法播放此语音格式。");
            }
            Directory.CreateDirectory(ChatClient.DataDirectory);
            string scratch = Path.Combine(ChatClient.DataDirectory, "audio-" + Guid.NewGuid().ToString("N") + suffix);
            File.WriteAllBytes(scratch, bytes);
            var player = new MediaPlayer();
            var panel = new StackPanel { Margin = new Thickness(22) };
            var status = Label("正在打开语音…", 15, Navy, true, new Thickness(0, 0, 0, 15));
            panel.Children.Add(status);
            var play = MakeButton("暂停", true);
            play.IsEnabled = false;
            panel.Children.Add(play);
            bool playing = false;
            player.MediaOpened += (s, args) => { status.Text = "正在播放语音"; play.IsEnabled = true; playing = true; player.Play(); };
            player.MediaEnded += (s, args) => { playing = false; play.Content = "重播"; status.Text = "播放结束"; player.Position = TimeSpan.Zero; };
            player.MediaFailed += (s, args) => { status.Text = "这条语音暂时无法播放。"; play.IsEnabled = false; };
            play.Click += (s, args) =>
            {
                if (playing) player.Pause(); else player.Play();
                playing = !playing;
                play.Content = playing ? "暂停" : "播放";
                status.Text = playing ? "正在播放语音" : "已暂停";
            };
            var viewer = new Window
            {
                Owner = this, Title = title, Width = 330, SizeToContent = SizeToContent.Height,
                WindowStartupLocation = WindowStartupLocation.CenterOwner, ResizeMode = ResizeMode.NoResize,
                Background = Back, Content = Card(panel, White, Line, 18, new Thickness(0))
            };
            viewer.PreviewKeyDown += (s, e) => { if (e.Key == Key.Escape) viewer.Close(); };
            try { player.Open(new Uri(scratch)); viewer.ShowDialog(); }
            finally
            {
                player.Close();
                try { File.Delete(scratch); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }

        private static bool IsUnauthorized(Exception error)
        {
            var rejected = error as ChatException;
            return rejected != null && rejected.Status == HttpStatusCode.Unauthorized;
        }

        private static string Reason(Exception error, string fallback)
        {
            if (HttpsCompatibilityHandler.IsHandshakeFailure(error))
                return "无法建立 HTTPS 连接。请检查服务器地址、证书或网络连接。";
            return error is ChatException || error is ArgumentException || error is IOException ? error.Message : fallback;
        }

        private static string ReadOrigin(string fallback)
        {
            return String.IsNullOrWhiteSpace(fallback) ? ChatClient.DefaultOrigin : fallback.Trim();
        }

        private static Brush Paint(string hex)
        {
            return (Brush)new BrushConverter().ConvertFromString(hex);
        }

        private static TextBlock Label(string text, double size, Brush color, bool bold = false, Thickness? margin = null)
        {
            return new TextBlock
            {
                Text = text, FontSize = size, Foreground = color, TextWrapping = TextWrapping.Wrap,
                FontWeight = bold ? FontWeights.SemiBold : FontWeights.Normal,
                Margin = margin ?? new Thickness(0)
            };
        }

        private static TextBlock SectionLabel(string text)
        {
            return Label(text.ToUpperInvariant(), 10, Paint("#7FA9BF"), true, new Thickness(3, 0, 0, 8));
        }

        private static Border Card(UIElement child, Brush background, Brush border, double radius, Thickness padding)
        {
            return new Border
            {
                Background = background,
                BorderBrush = border,
                BorderThickness = new Thickness(border == Brushes.Transparent ? 0 : 1),
                CornerRadius = new CornerRadius(radius),
                Child = child,
                Padding = padding
            };
        }

        private static Button MakeButton(string text, bool primary)
        {
            var button = new Button
            {
                Content = text,
                FontSize = 13,
                FontWeight = FontWeights.SemiBold,
                Padding = new Thickness(15, 7, 15, 7),
                Background = primary ? Blue : Sea,
                Foreground = primary ? White : Navy,
                BorderThickness = new Thickness(0),
                Cursor = Cursors.Hand,
                MinHeight = 35,
                HorizontalContentAlignment = HorizontalAlignment.Center
            };
            var border = new FrameworkElementFactory(typeof(Border));
            border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Button.BackgroundProperty));
            border.SetValue(Border.CornerRadiusProperty, new CornerRadius(10));
            border.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Button.PaddingProperty));
            var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
            presenter.SetValue(HorizontalAlignmentProperty, new TemplateBindingExtension(Button.HorizontalContentAlignmentProperty));
            presenter.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(presenter);
            var template = new ControlTemplate(typeof(Button)) { VisualTree = border };
            var over = new Trigger { Property = Button.IsMouseOverProperty, Value = true };
            over.Setters.Add(new Setter(Button.BackgroundProperty, primary ? Paint("#105DAD") : Paint("#DCECF8")));
            template.Triggers.Add(over);
            var disabled = new Trigger { Property = Button.IsEnabledProperty, Value = false };
            disabled.Setters.Add(new Setter(Button.OpacityProperty, 0.5));
            template.Triggers.Add(disabled);
            button.Template = template;
            return button;
        }

        private static Button LinkButton(string text)
        {
            return new Button
            {
                Content = text,
                Background = Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Foreground = Blue,
                FontSize = 12,
                Padding = new Thickness(4),
                Cursor = Cursors.Hand
            };
        }

        private static Button Tab(string text, bool active)
        {
            var button = LinkButton(text);
            button.FontWeight = active ? FontWeights.SemiBold : FontWeights.Normal;
            button.Foreground = active ? Blue : Muted;
            button.Padding = new Thickness(12, 7, 12, 7);
            button.Background = active ? Sea : Brushes.Transparent;
            return button;
        }

        private static TextBox Input(string name, string value)
        {
            var input = new TextBox
            {
                Text = value ?? "",
                Height = 43,
                Padding = new Thickness(11, 7, 11, 7),
                BorderBrush = Line,
                Foreground = Ink,
                Background = Back,
                VerticalContentAlignment = VerticalAlignment.Center
            };
            AutomationProperties.SetName(input, name);
            return input;
        }

        private static PasswordBox PasswordInput(string name)
        {
            var input = new PasswordBox
            {
                Height = 43,
                Padding = new Thickness(11, 7, 11, 7),
                BorderBrush = Line,
                Foreground = Ink,
                Background = Back,
                VerticalContentAlignment = VerticalAlignment.Center
            };
            AutomationProperties.SetName(input, name);
            return input;
        }

        private static FrameworkElement Field(string label, Control control)
        {
            var stack = new StackPanel { Margin = new Thickness(0, 11, 0, 0) };
            stack.Children.Add(Label(label, 12, Muted, true, new Thickness(0, 0, 0, 6)));
            stack.Children.Add(control);
            return stack;
        }

        private static StackPanel BrandMark(double size)
        {
            var stack = new StackPanel { Orientation = Orientation.Horizontal };
            var icon = new Image { Source = Asset("icon.png"), Width = size, Height = size, Margin = new Thickness(0, 0, 10, 0) };
            stack.Children.Add(icon);
            var title = Label(Program.AppName, size * 0.56, White, true);
            title.VerticalAlignment = VerticalAlignment.Center;
            stack.Children.Add(title);
            return stack;
        }

        private static BitmapSource Asset(string name)
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name)) return Decode(stream);
        }

        private static BitmapSource Decode(Stream stream)
        {
            var image = new BitmapImage();
            image.BeginInit();
            image.CacheOption = BitmapCacheOption.OnLoad;
            image.StreamSource = stream;
            image.EndInit();
            image.Freeze();
            return image;
        }

        internal void ShowSample()
        {
            account = new Account { id = 1, email = "owner@example.com", displayName = "主人", role = "owner", isOwner = true };
            groupItems.Add(new GroupInfo { id = 1, name = "鲸鱼茶话会", memberRole = "owner", memberCount = 4, isOwner = true });
            client = new ChatClient(ChatClient.DefaultOrigin);
            currentGroup = null;
            BuildShell();
            BuildChatView();
            messages.Clear();
            Merge(new[]
            {
                new Message { id = 1, role = "user", source = "qq", createdAt = "2026-11-25T12:18:00Z", text = "鲸鲸，今天回来路上看到了很漂亮的晚霞。" },
                new Message { id = 2, role = "assistant", source = "qq", createdAt = "2026-11-25T12:19:00Z", text = "是什么颜色呀？要是拍了照片，下次也发给我看看吧。" },
                new Message { id = 3, role = "user", source = "app", createdAt = "2026-11-25T12:21:00Z", text = "已经发给你了。海的另一边也在同一天加入茶话会啦。" },
                new Message { id = 4, role = "assistant", source = "app", createdAt = "2026-11-25T12:22:00Z", text = "我看见啦。以后在这里也能继续聊天，我会把该保密的都好好收好。" }
            });
            cursor = 4;
            RefreshSidebar();
            UpdateHeader();
            Render(true);
            polling.Stop();
        }
    }
}
