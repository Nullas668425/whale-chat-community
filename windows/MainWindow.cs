using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace WhaleChat
{
    internal sealed partial class MainWindow : Window
    {
        private enum AuthMode { Login, Register, RegisterVerify, Reset, ResetVerify }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        private static readonly Brush Ink = Paint("#F2F8FF");
        private static readonly Brush Navy = Paint("#CFE6FB");
        private static readonly Brush Muted = Paint("#84A2C6");
        private static readonly Brush Blue = Paint("#2E99E6");
        private static readonly Brush Cyan = Paint("#6EEBE0");
        private static readonly Brush Sea = Paint("#66233B66");
        private static readonly Brush Back = Paint("#091124");
        private static readonly Brush Surface = Paint("#A812203E");
        private static readonly Brush SurfaceElevated = Paint("#88101C38");
        private static readonly Brush InputFill = Paint("#B80C1730");
        private static readonly Brush Line = Paint("#2E94CEFF");
        private static readonly Brush LineStrong = Paint("#5E9ED8FF");
        private static readonly Brush Alert = Paint("#FF8296");
        private static readonly Brush Success = Paint("#52E8BD");
        private static readonly Brush White = Brushes.White;
        private static readonly Brush PrimaryGradient = MakeTriGradient("#2572E8", "#20A4DB", "#2AC4C8", 18);
        private static readonly Brush PrimaryHoverGradient = MakeTriGradient("#3382F5", "#2BB5EB", "#38D6D8", 18);
        private static readonly Brush BubbleMineGradient = MakeTriGradient("#246FE3", "#1F9FD8", "#26BFC6", 20);
        private static readonly Brush BubbleOtherGlass = MakeGradient("#B0223864", "#A4192C50", 135);
        private static readonly Brush SidebarGlass = MakeGradient("#AA0B152E", "#A0101E3F", 160);
        private static readonly Brush HeroGradient = MakeTriGradient("#0E224A", "#174A7A", "#1C7A96", 32);

        private readonly Grid content = new Grid();
        private ContentControl headerAvatarHost;
        private readonly DispatcherTimer polling = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2.5) };
        private readonly Dictionary<long, Message> messages = new Dictionary<long, Message>();
        private readonly List<GroupInfo> groupItems = new List<GroupInfo>();
        private readonly List<Invitation> invitations = new List<Invitation>();
        private ChatClient client;
        private LoginPreferences loginPreferences;
        private Account account;
        private GroupInfo currentGroup;
        private TextBlock connection;
        private Border connectionDot;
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
            if (connectionDot != null)
            {
                connectionDot.Background = !String.IsNullOrEmpty(status) && status.Contains("失败")
                    ? Alert : busy || catchup ? Cyan : Success;
            }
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
            ApplyWindowTheme(this);
            FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI");
            FontSize = 14;
            Icon = Asset("icon.png");
            UseLayoutRounding = true;
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Ideal);
            var root = new Grid();
            root.Children.Add(BuildAuroraBackdrop());
            root.Children.Add(content);
            Content = root;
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
            var brand = BrandMark(54);
            brand.HorizontalAlignment = HorizontalAlignment.Center;
            center.Children.Add(brand);
            var text = Label("正在连接" + Program.AppName + "…", 17, Ink, true, new Thickness(0, 18, 0, 0));
            text.HorizontalAlignment = HorizontalAlignment.Center;
            center.Children.Add(text);
            var sub = Label("正在确认账号与服务器状态", 12, Muted, false, new Thickness(0, 6, 0, 0));
            sub.HorizontalAlignment = HorizontalAlignment.Center;
            center.Children.Add(sub);
            var glass = Card(center, Surface, Line, 24, new Thickness(44, 34, 44, 34));
            glass.HorizontalAlignment = HorizontalAlignment.Center;
            glass.VerticalAlignment = VerticalAlignment.Center;
            glass.Effect = GlassShadow();
            content.Children.Add(glass);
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
            stage.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(22) });
            stage.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(6, GridUnitType.Star) });
            content.Children.Add(stage);

            var scene = new Grid();
            var sceneBg = new Border
            {
                Background = HeroGradient,
                BorderBrush = LineStrong,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(26),
                Effect = GlassShadow()
            };
            scene.Children.Add(sceneBg);
            var artFrame = new Border
            {
                CornerRadius = new CornerRadius(20),
                Margin = new Thickness(26, 114, 26, 108),
                BorderBrush = Paint("#55A8E8FF"),
                BorderThickness = new Thickness(1),
                Background = new ImageBrush(Asset("whale.jpg")) { Stretch = Stretch.UniformToFill, Opacity = 0.92 }
            };
            var artVeil = new Border
            {
                CornerRadius = new CornerRadius(19),
                Background = MakeGradient("#1A081A2E", "#8808182C", 90)
            };
            artFrame.Child = artVeil;
            scene.Children.Add(artFrame);
            var slogan = new StackPanel { Margin = new Thickness(34, 30, 34, 0), VerticalAlignment = VerticalAlignment.Top };
            slogan.Children.Add(BrandMark(40));
            slogan.Children.Add(Label("在静谧深海，继续我们的聊天。", 14, Paint("#C8EEFA"), false, new Thickness(2, 8, 0, 0)));
            scene.Children.Add(slogan);
            var privacy = new Border
            {
                Margin = new Thickness(26, 0, 26, 26), Padding = new Thickness(16, 12, 16, 12),
                CornerRadius = new CornerRadius(14), Background = Paint("#880A1D33"),
                BorderBrush = Line, BorderThickness = new Thickness(1),
                VerticalAlignment = VerticalAlignment.Bottom,
                Child = Label("连接自建服务器，与自己的小鲸鱼和朋友自在聊天。", 12, Paint("#DCF6FF"))
            };
            scene.Children.Add(privacy);
            stage.Children.Add(scene);

            var form = new StackPanel
            {
                MaxWidth = 420, Margin = new Thickness(8, 6, 8, 6)
            };
            var formScroll = new ScrollViewer { Content = form, VerticalContentAlignment = VerticalAlignment.Center,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled };
            var formCard = Card(formScroll, Surface, Line, 26, new Thickness(30, 24, 30, 24));
            formCard.Effect = GlassShadow();
            Grid.SetColumn(formCard, 2);
            stage.Children.Add(formCard);

            string title;
            string subtitle;
            switch (mode)
            {
                case AuthMode.Register:
                    title = status.bootstrapRequired ? "初始化管理员账号" : "加入" + Program.AppName;
                    subtitle = status.bootstrapRequired
                        ? "使用邮箱和密码创建首个管理员账号，需要填写实例初始化密钥。"
                        : "使用邮箱和密码在当前服务器注册新账号。";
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
                    bootstrap = PasswordInput("填写管理员初始化密钥");
                    form.Children.Add(Field("管理员初始化密钥（首次部署必填，普通注册可留空）", bootstrap));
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
            var shell = new Grid();
            shell.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(268) });
            shell.ColumnDefinitions.Add(new ColumnDefinition());
            content.Children.Add(shell);

            var aside = BuildSidebar();
            shell.Children.Add(aside);
            var main = new Grid();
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

            var profileRow = new DockPanel { LastChildFill = true, Margin = new Thickness(4, 4, 4, 16) };
            accountAvatarHost = new ContentControl { HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 12, 0) };
            profileRow.Children.Add(accountAvatarHost);
            UpdateAccountAvatar();
            var profileText = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            accountName = Label(account == null ? Program.AppName : account.displayName, 16, White, true, new Thickness(0, 0, 0, 2));
            profileText.Children.Add(accountName);
            profileText.Children.Add(Label(account == null ? "" : account.email, 11, Muted));
            profileRow.Children.Add(profileText);
            side.Children.Add(profileRow);

            var scroll = new ScrollViewer
            {
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
                Margin = new Thickness(0, 4, 0, 12)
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
            var divider = new Border { Height = 1, Background = Paint("#2294CEFF"), Margin = new Thickness(6, 0, 6, 12) };
            bottom.Children.Add(divider);
            var nestButton = SidebarHeroButton("\uE80F", "我的小窝");
            nestButton.Margin = new Thickness(0, 0, 0, 10);
            nestButton.Click += async (s, args) => await OpenOwnNestAsync();
            bottom.Children.Add(nestButton);
            var settings = SidebarNavButton("\uE713", "鲸鱼与模型", false);
            settings.Click += async (s, args) => await ShowWhaleSettingsAsync();
            bottom.Children.Add(settings);
            var whaleSpending = SidebarNavButton("\uE8C7", "用量与花费", false);
            whaleSpending.Click += async (s, args) => await ShowWhaleSpendingAsync();
            bottom.Children.Add(whaleSpending);
            var whaleInvites = SidebarNavButton("\uE716", "鲸鱼进群", false);
            whaleInvites.Click += async (s, args) => await ShowWhaleInvitationsAsync();
            bottom.Children.Add(whaleInvites);
            var logoutButton = SidebarNavButton("\uE7E8", "退出登录", true);
            logoutButton.Margin = new Thickness(0, 6, 0, 0);
            logoutButton.Click += async (s, args) => await LogoutAsync();
            bottom.Children.Add(logoutButton);
            Grid.SetRow(bottom, 2);
            side.Children.Add(bottom);
            RefreshSidebar();
            return new Border
            {
                Background = SidebarGlass,
                BorderBrush = Paint("#2694CEFF"),
                BorderThickness = new Thickness(0, 0, 1, 0),
                Padding = new Thickness(16, 18, 16, 16),
                Child = side
            };
        }

        private Border BuildHeader()
        {
            var header = new Grid();
            header.ColumnDefinitions.Add(new ColumnDefinition());
            header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var left = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            headerAvatarHost = new ContentControl { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 13, 0) };
            left.Children.Add(headerAvatarHost);
            var info = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            currentTitle = Label(Program.AppName, 18, Ink, true);
            var statusRow = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 3, 0, 0) };
            connectionDot = new Border
            {
                Width = 7, Height = 7, CornerRadius = new CornerRadius(3.5), Background = Success,
                VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 7, 0)
            };
            currentSubtitle = Label("正在加载会话…", 12, Muted);
            currentSubtitle.VerticalAlignment = VerticalAlignment.Center;
            connection = currentSubtitle;
            statusRow.Children.Add(connectionDot);
            statusRow.Children.Add(currentSubtitle);
            info.Children.Add(currentTitle);
            info.Children.Add(statusRow);
            left.Children.Add(info);
            header.Children.Add(left);
            var actions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            privateSettingsButton = HeaderPillButton("\uE713", "私聊设置", false);
            privateSettingsButton.Click += async (s, args) => await ShowPrivateBehaviorAsync();
            actions.Children.Add(privateSettingsButton);
            groupMembersButton = HeaderPillButton("\uE716", "群成员", false);
            groupMembersButton.Margin = new Thickness(0, 0, 8, 0);
            groupMembersButton.Click += async (s, args) => await ShowMembersAsync();
            actions.Children.Add(groupMembersButton);
            groupWhalesButton = HeaderPillButton("\uE77B", "群里的鲸鱼", false);
            groupWhalesButton.Margin = new Thickness(0, 0, 8, 0);
            groupWhalesButton.Click += async (s, args) => await ShowGroupWhalesAsync();
            actions.Children.Add(groupWhalesButton);
            groupInviteButton = HeaderPillButton("\uE8FA", "邀请群友", true);
            groupInviteButton.Click += async (s, args) => await InviteAsync();
            actions.Children.Add(groupInviteButton);
            Grid.SetColumn(actions, 1);
            header.Children.Add(actions);
            UpdateHeader();
            return new Border
            {
                Background = Paint("#6B0C1732"),
                BorderBrush = Paint("#2094CEFF"),
                BorderThickness = new Thickness(0, 0, 0, 1),
                Padding = new Thickness(28, 14, 24, 14),
                Child = header
            };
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
                if (!preserveStatus) currentSubtitle.Text = "专属私聊";
                if (headerAvatarHost != null) headerAvatarHost.Content = ProfileAvatar(null, "鲸", 38, true);
            }
            else
            {
                currentTitle.Text = currentGroup.name;
                if (!preserveStatus) currentSubtitle.Text = currentGroup.memberCount + " 位成员 · " + (currentGroup.isOwner ? "由你创建" : "群聊");
                if (headerAvatarHost != null) headerAvatarHost.Content = ProfileAvatar(null, currentGroup.name, 38, false);
            }
        }

        private void RefreshSidebar()
        {
            if (groupList == null) return;
            groupList.Children.Clear();
            if (account != null)
            {
                var privateButton = ConversationButton("我的鲸鱼", "专属私聊", currentGroup == null, true);
                privateButton.Click += async (s, args) => await LoadConversationAsync(null);
                groupList.Children.Add(privateButton);
            }
            foreach (GroupInfo group in groupItems)
            {
                var item = ConversationButton(group.name, group.memberCount + " 位成员", currentGroup != null && currentGroup.id == group.id, false);
                item.Click += async (s, args) => await LoadConversationAsync(group);
                groupList.Children.Add(item);
            }
            if (account != null)
            {
                var create = SidebarNavButton("\uE710", "新建群聊", false, true);
                create.Margin = new Thickness(0, 6, 0, 0);
                create.Click += async (s, args) => await CreateGroupAsync();
                groupList.Children.Add(create);
            }
            else if (groupItems.Count == 0)
            {
                groupList.Children.Add(Label("还没有加入群聊。新建群聊或接受邀请后会显示在这里。", 12, Muted, false, new Thickness(6, 7, 6, 0)));
            }

            invitationList.Children.Clear();
            if (invitations.Count > 0)
            {
                invitationList.Children.Add(SectionLabel("群聊邀请"));
                foreach (Invitation invite in invitations.ToList())
                    invitationList.Children.Add(InvitationCard(invite));
            }
        }

        private Button ConversationButton(string title, string subtitle, bool active, bool isWhale)
        {
            var layout = new DockPanel { LastChildFill = true };
            if (active)
            {
                var indicator = new Border
                {
                    Width = 3.5, Height = 22, CornerRadius = new CornerRadius(2),
                    Background = Cyan, Margin = new Thickness(0, 0, 9, 0),
                    VerticalAlignment = VerticalAlignment.Center
                };
                DockPanel.SetDock(indicator, Dock.Left);
                layout.Children.Add(indicator);
            }
            var miniAvatar = ProfileAvatar(null, title, 34, isWhale);
            miniAvatar.Margin = new Thickness(0, 0, 10, 0);
            miniAvatar.VerticalAlignment = VerticalAlignment.Center;
            DockPanel.SetDock(miniAvatar, Dock.Left);
            layout.Children.Add(miniAvatar);
            var stack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            stack.Children.Add(Label(title, 13.5, active ? White : Paint("#D6E8FA"), true));
            stack.Children.Add(Label(subtitle, 11, active ? Paint("#A6F4EC") : Muted, false, new Thickness(0, 2, 0, 0)));
            layout.Children.Add(stack);
            var button = new Button
            {
                Content = layout,
                HorizontalContentAlignment = HorizontalAlignment.Stretch,
                Background = active ? (Brush)MakeGradient("#442B92E8", "#346F65F0", 18) : Brushes.Transparent,
                BorderBrush = active ? Paint("#4888D8FF") : Brushes.Transparent,
                BorderThickness = new Thickness(1),
                Padding = new Thickness(active ? 8 : 10, 9, 10, 9),
                Margin = new Thickness(0, 0, 0, 5),
                Cursor = Cursors.Hand
            };
            var border = new FrameworkElementFactory(typeof(Border));
            border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Button.BackgroundProperty));
            border.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Button.BorderBrushProperty));
            border.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Button.BorderThicknessProperty));
            border.SetValue(Border.CornerRadiusProperty, new CornerRadius(14));
            border.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Button.PaddingProperty));
            var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
            presenter.SetValue(HorizontalAlignmentProperty, new TemplateBindingExtension(Button.HorizontalContentAlignmentProperty));
            presenter.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(presenter);
            var template = new ControlTemplate(typeof(Button)) { VisualTree = border };
            if (!active)
            {
                var over = new Trigger { Property = Button.IsMouseOverProperty, Value = true };
                over.Setters.Add(new Setter(Button.BackgroundProperty, Paint("#1E88C8FF")));
                template.Triggers.Add(over);
            }
            button.Template = template;
            AutomationProperties.SetName(button, title);
            return button;
        }

        private FrameworkElement InvitationCard(Invitation invitation)
        {
            var stack = new StackPanel();
            stack.Children.Add(Label(invitation.groupName, 13, Ink, true));
            stack.Children.Add(Label("来自 " + invitation.inviterName, 11, Muted, false, new Thickness(0, 2, 0, 0)));
            var actions = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 9, 0, 0) };
            var accept = MakeButton("加入", true);
            accept.Padding = new Thickness(12, 5, 12, 5);
            accept.MinHeight = 30;
            var decline = MakeButton("拒绝", false);
            decline.Padding = new Thickness(11, 5, 11, 5);
            decline.MinHeight = 30;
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
            var card = Card(stack, Paint("#441C5162"), Paint("#6664DFD1"), 14, new Thickness(12));
            card.Margin = new Thickness(0, 0, 0, 8);
            return card;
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
            transcript = new StackPanel { Margin = new Thickness(30, 20, 28, 12) };
            timeline = new ScrollViewer
            {
                Content = transcript,
                Background = Brushes.Transparent,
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
            conversationHost.Children.Add(chat);
            UpdateComposerActions();
        }

        private Border BuildComposer()
        {
            var composer = new StackPanel();
            var toolbar = new DockPanel { Margin = new Thickness(8, 2, 8, 6), LastChildFill = true };
            var sendRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            sendRow.Children.Add(new TextBlock
            {
                Text = "\uE724", FontFamily = new FontFamily("Segoe MDL2 Assets"), FontSize = 13,
                Foreground = White, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 1, 6, 0)
            });
            sendRow.Children.Add(Label("发送", 13, White, true));
            send = MakeButton("发送", true, 18);
            send.Content = sendRow;
            send.MinWidth = 88;
            send.MinHeight = 36;
            send.Padding = new Thickness(16, 6, 17, 6);
            send.ToolTip = "按 Enter 发送";
            AutomationProperties.SetName(send, "发送");
            send.Click += async (s, args) => await SendAsync();
            DockPanel.SetDock(send, Dock.Right);
            toolbar.Children.Add(send);
            var tools = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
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
                MinHeight = 46, MaxHeight = 148, AcceptsReturn = true,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                Padding = new Thickness(16, 12, 16, 4), BorderThickness = new Thickness(0),
                Background = Brushes.Transparent, Foreground = Ink,
                CaretBrush = Cyan, SelectionBrush = Paint("#552EA2E8"),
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
            var placeholder = Label(currentGroup == null ? "给我的鲸鱼发消息…" : "和群友说点什么…", 13.5, Muted, false, new Thickness(17, 12, 7, 0));
            placeholder.IsHitTestVisible = false;
            placeholder.VerticalAlignment = VerticalAlignment.Top;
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
            voiceComposer.Margin = new Thickness(8, 2, 8, 6);
            composer.Children.Add(voiceComposer);
            var capsule = new Border
            {
                Background = MakeGradient("#BA16284C", "#B0101F3C", 135),
                BorderBrush = Paint("#449AD8FF"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(22),
                Padding = new Thickness(4, 3, 4, 3),
                Margin = new Thickness(26, 6, 26, 20),
                Effect = GlassShadow(),
                Child = composer
            };
            draft.IsKeyboardFocusWithinChanged += (s, e) => capsule.BorderBrush = draft.IsKeyboardFocusWithin ? Paint("#887CEEE4") : Paint("#449AD8FF");
            return capsule;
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
                emptyCard.Children.Add(Label(currentGroup == null ? "从一句问候开始吧" : "群聊还很安静，来开启第一个话题吧", 16, Navy, true));
                emptyCard.Children.Add(Label(currentGroup == null ? "尚未配置时，请先前往「鲸鱼与模型」创建角色并接入模型。" : "你可以直接发言，或在右上角「群里的鲸鱼」中邀请角色加入。", 12, Muted, false, new Thickness(0, 6, 0, 0)));
                transcript.Children.Add(emptyCard);
            }
            DateTime? day = null;
            foreach (Message item in Ordered())
            {
                DateTime local = item.Time.LocalDateTime;
                if (!day.HasValue || day.Value != local.Date)
                {
                    day = local.Date;
                    var pill = Card(Label(local.ToString("yyyy年M月d日", CultureInfo.InvariantCulture), 11, Paint("#B8D6F0"), true),
                        Paint("#4A1E3764"), Paint("#28A0DCFF"), 12, new Thickness(14, 4, 14, 4));
                    pill.HorizontalAlignment = HorizontalAlignment.Center;
                    pill.Margin = new Thickness(0, 8, 0, 16);
                    transcript.Children.Add(pill);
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
                row.Children.Add(Label(speaker, 11.5, currentGroup == null ? Paint("#8DECE2") : Cyan, true, new Thickness(4, 0, 0, 5)));
            var bubble = new StackPanel { MaxWidth = 540 };
            FillBubble(bubble, item, mine);
            if (bubble.Children.Count == 0)
                bubble.Children.Add(Label("消息内容不可用", 13, mine ? White : Muted));
            var bubbleCard = new Border
            {
                Background = mine ? BubbleMineGradient : BubbleOtherGlass,
                BorderBrush = mine ? Paint("#55A6F0FF") : Paint("#45A4D8FF"),
                BorderThickness = new Thickness(1),
                CornerRadius = mine ? new CornerRadius(20, 6, 20, 20) : new CornerRadius(6, 20, 20, 20),
                Padding = new Thickness(16, 11, 16, 11),
                Effect = BubbleShadow(),
                Child = bubble
            };
            row.Children.Add(bubbleCard);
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
            var caption = Label(detail, 10.5, state != null && sendError != null ? Alert : Paint("#7796BA"), false, new Thickness(4, 5, 4, 0));
            caption.HorizontalAlignment = mine ? HorizontalAlignment.Right : HorizontalAlignment.Left;
            row.Children.Add(caption);
            Func<Task> openProfile = null;
            if (groupId > 0 && !assistant && senderId > 0)
                openProfile = () => ShowMemberProfileAsync(groupId, senderId);
            else if (mine) openProfile = () => EditProfileAsync(false);
            FrameworkElement portrait = ProfileAvatar(profile, speaker, 38, assistant, openProfile);
            var whalePortrait = portrait as Border;
            if (assistant && item.whaleId.HasValue && whalePortrait != null)
                LoadPortrait(whalePortrait, "/api/whales/" + item.whaleId.Value + "/avatar?group=" + groupId);
            portrait.Margin = mine ? new Thickness(10, 0, 0, 0) : new Thickness(0, 0, 10, 0);
            portrait.VerticalAlignment = VerticalAlignment.Top;
            var line = new StackPanel
            {
                Orientation = Orientation.Horizontal, HorizontalAlignment = row.HorizontalAlignment,
                Margin = new Thickness(mine ? 48 : 0, 2, mine ? 0 : 48, 16)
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
                ResizeMode = ResizeMode.NoResize, FontFamily = FontFamily
            };
            ApplyWindowTheme(dialog);
            var list = new StackPanel { Margin = new Thickness(22) };
            list.Children.Add(Label(currentGroup.name, 22, Ink, true));
            list.Children.Add(Label((result.members ?? new GroupMember[0]).Length + " 位成员", 12, Muted, false, new Thickness(0, 4, 0, 16)));
            var scroll = new ScrollViewer { MaxHeight = 510, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = list };
            dialog.Content = scroll;
            foreach (GroupMember member in result.members ?? new GroupMember[0])
            {
                var row = new DockPanel { LastChildFill = true };
                if (currentGroup.isOwner && member.memberRole != "owner" && member.id != account.id)
                {
                    var remove = MakeButton("移出", false);
                    remove.Padding = new Thickness(10, 5, 10, 5);
                    remove.Foreground = Alert;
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
                var text = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
                text.Children.Add(Label(member.displayName + (member.memberRole == "owner" ? " · 群主" : ""), 14, Ink, true));
                if (!String.IsNullOrWhiteSpace(member.email)) text.Children.Add(Label(member.email, 11, Muted, false, new Thickness(0, 2, 0, 0)));
                row.Children.Add(text);
                var memberCard = Card(row, Surface, Line, 14, new Thickness(14, 10, 14, 10));
                memberCard.Margin = new Thickness(0, 0, 0, 8);
                list.Children.Add(memberCard);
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
                FontFamily = FontFamily
            };
            ApplyWindowTheme(dialog);
            var stack = new StackPanel { Margin = new Thickness(24) };
            stack.Children.Add(Label(title, 21, Ink, true));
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
            var container = Card(stack, Surface, Line, 18, new Thickness(0));
            container.Margin = new Thickness(12);
            dialog.Content = container;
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
            panel.Children.Add(Label("还没有打开群聊", 22, Ink, true));
            panel.Children.Add(Label("你可以先新建一个群聊，或等待朋友发送群聊邀请。", 13, Muted, false, new Thickness(0, 7, 0, 0)));
            panel.Children.Add(Label("收到邀请后，左侧会话栏会出现加入按钮。", 12, Cyan, false, new Thickness(0, 14, 0, 0)));
            var card = Card(panel, Surface, Line, 22, new Thickness(34));
            card.Effect = GlassShadow();
            conversationHost.Children.Add(card);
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
                FontFamily = FontFamily
            };
            ApplyWindowTheme(viewer);
            var card = Card(panel, Surface, Line, 18, new Thickness(0));
            card.Margin = new Thickness(12);
            viewer.Content = card;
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
            var brush = (Brush)new BrushConverter().ConvertFromString(hex);
            if (brush != null && brush.CanFreeze) brush.Freeze();
            return brush;
        }

        private static LinearGradientBrush MakeGradient(string fromHex, string toHex, double angle)
        {
            var brush = new LinearGradientBrush(
                (Color)ColorConverter.ConvertFromString(fromHex),
                (Color)ColorConverter.ConvertFromString(toHex), angle);
            brush.Freeze();
            return brush;
        }

        private static LinearGradientBrush MakeTriGradient(string hex1, string hex2, string hex3, double angle)
        {
            var brush = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, Math.Tan(angle * Math.PI / 180.0)) };
            brush.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(hex1), 0.0));
            brush.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(hex2), 0.55));
            brush.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(hex3), 1.0));
            brush.Freeze();
            return brush;
        }

        private static RadialGradientBrush AuroraOrb(string innerHex, string midHex)
        {
            var brush = new RadialGradientBrush();
            brush.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(innerHex), 0.0));
            brush.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(midHex), 0.45));
            brush.GradientStops.Add(new GradientStop(Color.FromArgb(0, 10, 18, 40), 1.0));
            brush.Freeze();
            return brush;
        }

        private static Grid BuildAuroraBackdrop()
        {
            var layer = new Grid { IsHitTestVisible = false, ClipToBounds = true };
            layer.Children.Add(new System.Windows.Shapes.Ellipse
            {
                Width = 680, Height = 680, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top,
                Margin = new Thickness(-210, -240, 0, 0), Fill = AuroraOrb("#5C25C6E8", "#20207ED8")
            });
            layer.Children.Add(new System.Windows.Shapes.Ellipse
            {
                Width = 720, Height = 720, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom,
                Margin = new Thickness(0, 0, -220, -240), Fill = AuroraOrb("#547864F2", "#204A44C8")
            });
            layer.Children.Add(new System.Windows.Shapes.Ellipse
            {
                Width = 520, Height = 520, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top,
                Margin = new Thickness(0, -190, 90, 0), Fill = AuroraOrb("#3E4FE6D8", "#142290B8")
            });
            layer.Children.Add(new System.Windows.Shapes.Ellipse
            {
                Width = 560, Height = 420, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Bottom,
                Margin = new Thickness(120, 0, 0, -160), Fill = AuroraOrb("#322296E6", "#101A5CA8")
            });
            var stars = new Canvas { IsHitTestVisible = false };
            double[,] coords = { { 340, 62, 2.5 }, { 520, 118, 2.0 }, { 790, 74, 2.8 }, { 960, 140, 2.0 }, { 430, 240, 1.8 }, { 880, 290, 2.2 }, { 640, 52, 2.2 } };
            for (int i = 0; i < coords.GetLength(0); i++)
            {
                var star = new System.Windows.Shapes.Ellipse
                {
                    Width = coords[i, 2], Height = coords[i, 2], Fill = Paint("#66D8F4FF")
                };
                Canvas.SetLeft(star, coords[i, 0]);
                Canvas.SetTop(star, coords[i, 1]);
                stars.Children.Add(star);
            }
            layer.Children.Add(stars);
            return layer;
        }

        private static LinearGradientBrush CanvasBrush()
        {
            var brush = new LinearGradientBrush
            {
                StartPoint = new Point(0, 0),
                EndPoint = new Point(1, 1)
            };
            brush.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString("#080F22"), 0.0));
            brush.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString("#101D3B"), 0.52));
            brush.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString("#0B1630"), 1.0));
            brush.Freeze();
            return brush;
        }

        private static DropShadowEffect GlassShadow()
        {
            var effect = new DropShadowEffect
            {
                Color = Color.FromRgb(4, 10, 26),
                BlurRadius = 28,
                ShadowDepth = 8,
                Direction = 270,
                Opacity = 0.42
            };
            effect.Freeze();
            return effect;
        }

        private static DropShadowEffect BubbleShadow()
        {
            var effect = new DropShadowEffect
            {
                Color = Color.FromRgb(4, 10, 26),
                BlurRadius = 16,
                ShadowDepth = 4,
                Direction = 270,
                Opacity = 0.28
            };
            effect.Freeze();
            return effect;
        }

        private static Button SidebarHeroButton(string glyph, string title)
        {
            var row = new DockPanel { LastChildFill = true };
            var icon = new TextBlock
            {
                Text = glyph, FontFamily = new FontFamily("Segoe MDL2 Assets"), FontSize = 15,
                Foreground = Paint("#9AF6EC"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 10, 0)
            };
            DockPanel.SetDock(icon, Dock.Left);
            row.Children.Add(icon);
            var arrow = new TextBlock
            {
                Text = "›", FontSize = 18, Foreground = Paint("#A8E8FF"), VerticalAlignment = VerticalAlignment.Center
            };
            DockPanel.SetDock(arrow, Dock.Right);
            row.Children.Add(arrow);
            var text = Label(title, 13.5, White, true);
            text.VerticalAlignment = VerticalAlignment.Center;
            row.Children.Add(text);
            var button = new Button
            {
                Content = row,
                HorizontalContentAlignment = HorizontalAlignment.Stretch,
                Background = MakeGradient("#4A1E94B8", "#3E5668EC", 18),
                BorderBrush = Paint("#668EE8FF"),
                BorderThickness = new Thickness(1),
                Padding = new Thickness(13, 10, 13, 10),
                Cursor = Cursors.Hand
            };
            var border = new FrameworkElementFactory(typeof(Border));
            border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Button.BackgroundProperty));
            border.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Button.BorderBrushProperty));
            border.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Button.BorderThicknessProperty));
            border.SetValue(Border.CornerRadiusProperty, new CornerRadius(14));
            border.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Button.PaddingProperty));
            var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
            presenter.SetValue(HorizontalAlignmentProperty, HorizontalAlignment.Stretch);
            presenter.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(presenter);
            var template = new ControlTemplate(typeof(Button)) { VisualTree = border };
            var over = new Trigger { Property = Button.IsMouseOverProperty, Value = true };
            over.Setters.Add(new Setter(Button.BackgroundProperty, MakeGradient("#6626ACD0", "#556878F8", 18)));
            over.Setters.Add(new Setter(Button.BorderBrushProperty, Paint("#99AEF4FF")));
            template.Triggers.Add(over);
            button.Template = template;
            AutomationProperties.SetName(button, title);
            return button;
        }

        private static Button SidebarNavButton(string glyph, string title, bool danger, bool accent = false)
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            row.Children.Add(new TextBlock
            {
                Text = glyph, FontFamily = new FontFamily("Segoe MDL2 Assets"), FontSize = 14,
                Foreground = danger ? Alert : accent ? Cyan : Paint("#8FC2E8"), VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 11, 0), Width = 18, TextAlignment = TextAlignment.Center
            });
            var text = Label(title, 13, danger ? Paint("#FFB0BE") : accent ? Paint("#9AF6EC") : Paint("#D6E8FA"), accent);
            text.VerticalAlignment = VerticalAlignment.Center;
            row.Children.Add(text);
            var button = new Button
            {
                Content = row,
                HorizontalContentAlignment = HorizontalAlignment.Left,
                Background = Brushes.Transparent,
                BorderBrush = Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Padding = new Thickness(12, 8, 12, 8),
                Margin = new Thickness(0, 0, 0, 2),
                Cursor = Cursors.Hand
            };
            var border = new FrameworkElementFactory(typeof(Border));
            border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Button.BackgroundProperty));
            border.SetValue(Border.CornerRadiusProperty, new CornerRadius(11));
            border.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Button.PaddingProperty));
            var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
            presenter.SetValue(HorizontalAlignmentProperty, HorizontalAlignment.Left);
            presenter.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(presenter);
            var template = new ControlTemplate(typeof(Button)) { VisualTree = border };
            var over = new Trigger { Property = Button.IsMouseOverProperty, Value = true };
            over.Setters.Add(new Setter(Button.BackgroundProperty, danger ? Paint("#28FF7B8C") : accent ? Paint("#246EEBE0") : Paint("#2288C8FF")));
            template.Triggers.Add(over);
            button.Template = template;
            AutomationProperties.SetName(button, title);
            return button;
        }

        private static Button HeaderPillButton(string glyph, string title, bool primary)
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            row.Children.Add(new TextBlock
            {
                Text = glyph, FontFamily = new FontFamily("Segoe MDL2 Assets"), FontSize = 13,
                Foreground = primary ? White : Paint("#9CD4F8"), VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 7, 0)
            });
            var text = Label(title, 12.5, primary ? White : Paint("#E2F2FF"), true);
            text.VerticalAlignment = VerticalAlignment.Center;
            row.Children.Add(text);
            var button = MakeButton(title, primary);
            button.Content = row;
            button.MinHeight = 34;
            button.Padding = new Thickness(14, 6, 15, 6);
            if (!primary)
            {
                button.Background = Paint("#36264678");
                button.BorderBrush = Paint("#3694CEFF");
            }
            AutomationProperties.SetName(button, title);
            return button;
        }

        private static readonly ResourceDictionary DarkGlassResources = (ResourceDictionary)XamlReader.Parse(@"
<ResourceDictionary xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'
                    xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml'>
    <Style TargetType='ScrollBar'>
        <Setter Property='Width' Value='8'/>
        <Setter Property='MinWidth' Value='8'/>
        <Setter Property='Background' Value='Transparent'/>
        <Setter Property='Template'>
            <Setter.Value>
                <ControlTemplate TargetType='ScrollBar'>
                    <Grid Background='Transparent' Margin='1,4,1,4'>
                        <Track x:Name='PART_Track' IsDirectionReversed='True'>
                            <Track.Thumb>
                                <Thumb>
                                    <Thumb.Template>
                                        <ControlTemplate TargetType='Thumb'>
                                            <Border Background='#4482BAE0' CornerRadius='4' Margin='1,0,1,0'/>
                                        </ControlTemplate>
                                    </Thumb.Template>
                                </Thumb>
                            </Track.Thumb>
                        </Track>
                    </Grid>
                </ControlTemplate>
            </Setter.Value>
        </Setter>
        <Style.Triggers>
            <Trigger Property='Orientation' Value='Horizontal'>
                <Setter Property='Height' Value='8'/>
                <Setter Property='MinHeight' Value='8'/>
                <Setter Property='Width' Value='Auto'/>
                <Setter Property='Template'>
                    <Setter.Value>
                        <ControlTemplate TargetType='ScrollBar'>
                            <Grid Background='Transparent' Margin='4,1,4,1'>
                                <Track x:Name='PART_Track' IsDirectionReversed='False'>
                                    <Track.Thumb>
                                        <Thumb>
                                            <Thumb.Template>
                                                <ControlTemplate TargetType='Thumb'>
                                                    <Border Background='#4482BAE0' CornerRadius='4' Margin='0,1,0,1'/>
                                                </ControlTemplate>
                                            </Thumb.Template>
                                        </Thumb>
                                    </Track.Thumb>
                                </Track>
                            </Grid>
                        </ControlTemplate>
                    </Setter.Value>
                </Setter>
            </Trigger>
        </Style.Triggers>
    </Style>
    <Style TargetType='ContextMenu'>
        <Setter Property='Background' Value='#EE142741'/>
        <Setter Property='BorderBrush' Value='#557AB8DF'/>
        <Setter Property='BorderThickness' Value='1'/>
        <Setter Property='Foreground' Value='#EEF7FF'/>
        <Setter Property='Padding' Value='4'/>
        <Setter Property='Template'>
            <Setter.Value>
                <ControlTemplate TargetType='ContextMenu'>
                    <Border Background='{TemplateBinding Background}' BorderBrush='{TemplateBinding BorderBrush}'
                            BorderThickness='{TemplateBinding BorderThickness}' CornerRadius='12' Padding='{TemplateBinding Padding}'>
                        <StackPanel IsItemsHost='True'/>
                    </Border>
                </ControlTemplate>
            </Setter.Value>
        </Setter>
    </Style>
    <Style TargetType='MenuItem'>
        <Setter Property='Foreground' Value='#EEF7FF'/>
        <Setter Property='Padding' Value='12,7,14,7'/>
        <Setter Property='Template'>
            <Setter.Value>
                <ControlTemplate TargetType='MenuItem'>
                    <Border x:Name='ItemBorder' Background='Transparent' CornerRadius='8' Padding='{TemplateBinding Padding}'>
                        <ContentPresenter ContentSource='Header' VerticalAlignment='Center'/>
                    </Border>
                    <ControlTemplate.Triggers>
                        <Trigger Property='IsHighlighted' Value='True'>
                            <Setter TargetName='ItemBorder' Property='Background' Value='#3840B8DF'/>
                        </Trigger>
                    </ControlTemplate.Triggers>
                </ControlTemplate>
            </Setter.Value>
        </Setter>
    </Style>
    <Style TargetType='ToolTip'>
        <Setter Property='Background' Value='#F0112239'/>
        <Setter Property='Foreground' Value='#EEF7FF'/>
        <Setter Property='BorderBrush' Value='#557AB8DF'/>
        <Setter Property='BorderThickness' Value='1'/>
        <Setter Property='Padding' Value='9,5,9,5'/>
    </Style>
    <Style TargetType='CheckBox'>
        <Setter Property='Foreground' Value='#CFE6FB'/>
        <Setter Property='VerticalContentAlignment' Value='Center'/>
        <Setter Property='Cursor' Value='Hand'/>
        <Setter Property='Template'>
            <Setter.Value>
                <ControlTemplate TargetType='CheckBox'>
                    <StackPanel Orientation='Horizontal' Background='Transparent'>
                        <Border x:Name='Box' Width='18' Height='18' CornerRadius='5' Margin='0,0,9,0'
                                Background='#B80C1730' BorderBrush='#5E9ED8FF' BorderThickness='1'
                                VerticalAlignment='Center'>
                            <Path x:Name='CheckMark' Visibility='Collapsed' Data='M 3.5 8.5 L 7 12 L 13.5 4.5'
                                  Stroke='#081426' StrokeThickness='2.2' StrokeStartLineCap='Round'
                                  StrokeEndLineCap='Round' StrokeLineJoin='Round'/>
                        </Border>
                        <ContentPresenter VerticalAlignment='Center' RecognizesAccessKey='True'/>
                    </StackPanel>
                    <ControlTemplate.Triggers>
                        <Trigger Property='IsMouseOver' Value='True'>
                            <Setter TargetName='Box' Property='BorderBrush' Value='#887CEEE4'/>
                        </Trigger>
                        <Trigger Property='IsChecked' Value='True'>
                            <Setter TargetName='Box' Property='Background' Value='#6EEBE0'/>
                            <Setter TargetName='Box' Property='BorderBrush' Value='#A6FFF5'/>
                            <Setter TargetName='CheckMark' Property='Visibility' Value='Visible'/>
                        </Trigger>
                        <Trigger Property='IsEnabled' Value='False'>
                            <Setter Property='Opacity' Value='0.45'/>
                        </Trigger>
                    </ControlTemplate.Triggers>
                </ControlTemplate>
            </Setter.Value>
        </Setter>
    </Style>
</ResourceDictionary>");

        internal static void ApplyWindowTheme(Window window)
        {
            window.Background = CanvasBrush();
            window.Foreground = Ink;
            window.Resources.MergedDictionaries.Add(DarkGlassResources);
            window.SourceInitialized += (s, e) =>
            {
                try
                {
                    IntPtr handle = new WindowInteropHelper(window).Handle;
                    if (handle == IntPtr.Zero) return;
                    int dark = 1;
                    if (DwmSetWindowAttribute(handle, 20, ref dark, sizeof(int)) != 0)
                        DwmSetWindowAttribute(handle, 19, ref dark, sizeof(int));
                }
                catch (Exception) { }
            };
        }

        private static TextBlock Label(string text, double size, Brush color, bool bold = false, Thickness? margin = null)
        {
            return new TextBlock
            {
                Text = text, FontSize = size, Foreground = color, TextWrapping = TextWrapping.Wrap,
                LineHeight = size >= 14 ? size * 1.52 : double.NaN,
                FontWeight = bold ? FontWeights.SemiBold : FontWeights.Normal,
                Margin = margin ?? new Thickness(0)
            };
        }

        private static TextBlock SectionLabel(string text)
        {
            return Label(text.ToUpperInvariant(), 10, Paint("#7AB4D4"), true, new Thickness(5, 0, 0, 8));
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

        private static Button MakeButton(string text, bool primary, double radius = 14)
        {
            var button = new Button
            {
                Content = text,
                FontSize = 13,
                FontWeight = FontWeights.SemiBold,
                Padding = new Thickness(15, 7, 15, 7),
                Background = primary ? PrimaryGradient : Sea,
                BorderBrush = primary ? Paint("#668BEBFF") : Line,
                BorderThickness = new Thickness(1),
                Foreground = primary ? White : Paint("#E4F4FF"),
                Cursor = Cursors.Hand,
                MinHeight = 36,
                HorizontalContentAlignment = HorizontalAlignment.Center
            };
            var border = new FrameworkElementFactory(typeof(Border));
            border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Button.BackgroundProperty));
            border.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Button.BorderBrushProperty));
            border.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Button.BorderThicknessProperty));
            border.SetValue(Border.CornerRadiusProperty, new CornerRadius(radius));
            border.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Button.PaddingProperty));
            var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
            presenter.SetValue(HorizontalAlignmentProperty, new TemplateBindingExtension(Button.HorizontalContentAlignmentProperty));
            presenter.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(presenter);
            var template = new ControlTemplate(typeof(Button)) { VisualTree = border };
            var over = new Trigger { Property = Button.IsMouseOverProperty, Value = true };
            over.Setters.Add(new Setter(Button.BackgroundProperty, primary ? PrimaryHoverGradient : Paint("#E62B4C72")));
            over.Setters.Add(new Setter(Button.BorderBrushProperty, primary ? Paint("#99A8F4FF") : LineStrong));
            template.Triggers.Add(over);
            var pressed = new Trigger { Property = Button.IsPressedProperty, Value = true };
            pressed.Setters.Add(new Setter(Button.OpacityProperty, 0.86));
            template.Triggers.Add(pressed);
            var disabled = new Trigger { Property = Button.IsEnabledProperty, Value = false };
            disabled.Setters.Add(new Setter(Button.OpacityProperty, 0.45));
            template.Triggers.Add(disabled);
            button.Template = template;
            return button;
        }

        private static Button LinkButton(string text)
        {
            var button = new Button
            {
                Content = text,
                Background = Brushes.Transparent,
                BorderBrush = Brushes.Transparent,
                BorderThickness = new Thickness(1),
                Foreground = Cyan,
                FontSize = 12,
                Padding = new Thickness(6, 4, 6, 4),
                Cursor = Cursors.Hand
            };
            var border = new FrameworkElementFactory(typeof(Border));
            border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Button.BackgroundProperty));
            border.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Button.BorderBrushProperty));
            border.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Button.BorderThicknessProperty));
            border.SetValue(Border.CornerRadiusProperty, new CornerRadius(10));
            border.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Button.PaddingProperty));
            var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
            presenter.SetValue(HorizontalAlignmentProperty, HorizontalAlignment.Center);
            presenter.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(presenter);
            var template = new ControlTemplate(typeof(Button)) { VisualTree = border };
            var over = new Trigger { Property = Button.IsMouseOverProperty, Value = true };
            over.Setters.Add(new Setter(Button.BackgroundProperty, Paint("#2268C4E8")));
            template.Triggers.Add(over);
            button.Template = template;
            return button;
        }

        private static Button Tab(string text, bool active)
        {
            var button = LinkButton(text);
            button.FontWeight = active ? FontWeights.SemiBold : FontWeights.Normal;
            button.Foreground = active ? White : Muted;
            button.Padding = new Thickness(15, 7, 15, 7);
            button.Background = active ? (Brush)MakeGradient("#4A2B92E8", "#3A6F65F0", 18) : Brushes.Transparent;
            button.BorderBrush = active ? Paint("#668EE8FF") : Brushes.Transparent;
            return button;
        }

        private static readonly ControlTemplate RoundedTextBoxTemplate = (ControlTemplate)XamlReader.Parse(@"
<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'
                 xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml'
                 TargetType='TextBox'>
    <Border x:Name='Chrome' Background='{TemplateBinding Background}' BorderBrush='{TemplateBinding BorderBrush}'
            BorderThickness='{TemplateBinding BorderThickness}' CornerRadius='11'>
        <ScrollViewer x:Name='PART_ContentHost' Margin='0' VerticalAlignment='{TemplateBinding VerticalContentAlignment}'/>
    </Border>
    <ControlTemplate.Triggers>
        <Trigger Property='IsMouseOver' Value='True'>
            <Setter TargetName='Chrome' Property='BorderBrush' Value='#7890CEF2'/>
        </Trigger>
        <Trigger Property='IsKeyboardFocused' Value='True'>
            <Setter TargetName='Chrome' Property='BorderBrush' Value='#64DFD1'/>
        </Trigger>
        <Trigger Property='IsEnabled' Value='False'>
            <Setter TargetName='Chrome' Property='Opacity' Value='0.52'/>
        </Trigger>
    </ControlTemplate.Triggers>
</ControlTemplate>");

        private static readonly ControlTemplate RoundedPasswordTemplate = (ControlTemplate)XamlReader.Parse(@"
<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'
                 xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml'
                 TargetType='PasswordBox'>
    <Border x:Name='Chrome' Background='{TemplateBinding Background}' BorderBrush='{TemplateBinding BorderBrush}'
            BorderThickness='{TemplateBinding BorderThickness}' CornerRadius='11'>
        <ScrollViewer x:Name='PART_ContentHost' Margin='0' VerticalAlignment='{TemplateBinding VerticalContentAlignment}'/>
    </Border>
    <ControlTemplate.Triggers>
        <Trigger Property='IsMouseOver' Value='True'>
            <Setter TargetName='Chrome' Property='BorderBrush' Value='#7890CEF2'/>
        </Trigger>
        <Trigger Property='IsKeyboardFocused' Value='True'>
            <Setter TargetName='Chrome' Property='BorderBrush' Value='#64DFD1'/>
        </Trigger>
        <Trigger Property='IsEnabled' Value='False'>
            <Setter TargetName='Chrome' Property='Opacity' Value='0.52'/>
        </Trigger>
    </ControlTemplate.Triggers>
</ControlTemplate>");

        private static TextBox Input(string name, string value)
        {
            var input = new TextBox
            {
                Text = value ?? "",
                Height = 43,
                Padding = new Thickness(12, 7, 12, 7),
                BorderBrush = Line,
                BorderThickness = new Thickness(1),
                Foreground = Ink,
                Background = InputFill,
                CaretBrush = Cyan,
                SelectionBrush = Paint("#552CA8D8"),
                VerticalContentAlignment = VerticalAlignment.Center,
                Template = RoundedTextBoxTemplate
            };
            AutomationProperties.SetName(input, name);
            return input;
        }

        private static PasswordBox PasswordInput(string name)
        {
            var input = new PasswordBox
            {
                Height = 43,
                Padding = new Thickness(12, 7, 12, 7),
                BorderBrush = Line,
                BorderThickness = new Thickness(1),
                Foreground = Ink,
                Background = InputFill,
                CaretBrush = Cyan,
                SelectionBrush = Paint("#552CA8D8"),
                VerticalContentAlignment = VerticalAlignment.Center,
                Template = RoundedPasswordTemplate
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
