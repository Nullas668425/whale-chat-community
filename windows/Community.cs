using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media;
using Microsoft.Win32;

namespace WhaleChat
{
    public sealed class WhaleCard
    {
        public long id { get; set; }
        public string name { get; set; }
        public string persona { get; set; }
        public string ownerName { get; set; }
        public bool owned { get; set; }
        public WakeSettings wake { get; set; }
    }

    public sealed class WakeSettings
    {
        public bool active { get; set; }
        public bool mention { get; set; }
        public bool name { get; set; }
        public bool quote { get; set; }
        public string[] keywords { get; set; }
        public long[] speakers { get; set; }
        public int sample { get; set; }
        public int cooldownSeconds { get; set; }
        public int warmupMinutes { get; set; }
    }

    public sealed class WhaleConnection
    {
        public string endpoint { get; set; }
        public string model { get; set; }
        public string reasoningEffort { get; set; }
    }

    public sealed class WhaleSettings
    {
        public WhaleCard whale { get; set; }
        public WhaleConnection connection { get; set; }
        public string[] endpoints { get; set; }
        public bool allowCustomEndpoints { get; set; }
        public bool supportsReasoningEffort { get; set; }
    }

    public sealed class WhaleModelOption
    {
        public string id { get; set; }
        public string name { get; set; }
        public override string ToString() { return String.IsNullOrEmpty(name) || name == id ? id : name + " · " + id; }
    }

    public sealed class WhaleModelList { public WhaleModelOption[] models { get; set; } }

    public sealed class GroupWhales
    {
        public WhaleCard[] whales { get; set; }
        public WhaleCard[] available { get; set; }
        public long? ownWhale { get; set; }
        public bool groupOwner { get; set; }
    }

    public sealed class WhaleInvitation
    {
        public long id { get; set; }
        public string groupName { get; set; }
        public string whaleName { get; set; }
        public int canRespond { get; set; }
    }

    public sealed class WhaleInvitations { public WhaleInvitation[] invitations { get; set; } }

    public sealed class NestDetails
    {
        public bool studio { get; set; }
        public WhaleCard whale { get; set; }
        public object pack { get; set; }
    }

    internal sealed partial class MainWindow
    {
        private Button groupWhalesButton;
        private const string WhaleApi = "/api/whales";

        private void InsertWhaleReference(string text)
        {
            if (draft == null) return;
            draft.CaretPosition.InsertTextInRun(text);
            draft.Focus();
        }

        private Window CommunityDialog(string title, out StackPanel panel)
        {
            panel = new StackPanel { Margin = new Thickness(20) };
            var dialog = new Window
            {
                Title = title, Owner = this, Width = 520, Height = 550,
                WindowStartupLocation = WindowStartupLocation.CenterOwner,
                FontFamily = FontFamily, UseLayoutRounding = true,
                Content = new ScrollViewer { Content = panel, VerticalScrollBarVisibility = ScrollBarVisibility.Auto }
            };
            ApplyWindowTheme(dialog);
            return dialog;
        }

        private void CommunityAction(Panel panel, string label, Func<Task> run, bool primary = false, bool danger = false)
        {
            var button = MakeButton(label, primary);
            if (danger)
            {
                button.Background = Paint("#28FF7B8C");
                button.BorderBrush = Paint("#55FF7B8C");
                button.Foreground = Paint("#FFC2CC");
            }
            button.Margin = panel is WrapPanel ? new Thickness(0, 8, 8, 0) : new Thickness(0, 8, 0, 0);
            button.Click += async (s, e) =>
            {
                button.IsEnabled = false;
                try { await run(); }
                catch (Exception error) { MessageBox.Show(this, Reason(error, "操作失败，请检查连接后重试。"), Program.AppName); }
                finally { button.IsEnabled = true; }
            };
            panel.Children.Add(button);
        }

        private void ShowCommunityFeatureError(ChatClient connection, Exception error, string feature)
        {
            if (connection != client) return;
            var rejected = error as ChatException;
            string message = rejected != null && rejected.Status == HttpStatusCode.NotFound
                ? feature + "需要连接" + Program.AppName + "服务端。"
                : Reason(error, "读取" + feature + "失败。");
            MessageBox.Show(this, message, feature);
        }

        private static FrameworkElement SettingsField(string label, Control input)
        {
            var field = new StackPanel { Margin = new Thickness(0, 12, 0, 0) };
            field.Children.Add(Label(label, 12, Navy, true, new Thickness(2, 0, 0, 6)));
            AutomationProperties.SetName(input, label);
            input.FontSize = 14;
            var frame = Card(input, InputFill, Line, 11, new Thickness(1));
            input.BorderThickness = new Thickness(0);
            input.Background = Brushes.Transparent;
            input.IsKeyboardFocusWithinChanged += (s, e) => frame.BorderBrush = input.IsKeyboardFocusWithin ? Cyan : Line;
            field.Children.Add(frame);
            return field;
        }

        private static Button SettingsAction(StackPanel section, TextBlock feedback, string title, bool primary, Func<Task<string>> run)
        {
            var button = MakeButton(title, primary);
            button.MinHeight = 40;
            button.Click += async (s, e) =>
            {
                section.IsEnabled = false;
                feedback.Foreground = Muted;
                feedback.Text = "正在处理…";
                try
                {
                    feedback.Text = await run() ?? "";
                    feedback.Foreground = Success;
                }
                catch (Exception error)
                {
                    feedback.Text = Reason(error, "操作失败，请稍后重试。");
                    feedback.Foreground = Alert;
                }
                finally { section.IsEnabled = true; }
            };
            return button;
        }

        private static string ModelServiceName(string address)
        {
            if (address == "https://api.openai.com/v1/chat/completions") return "OpenAI";
            if (address == "https://api.deepseek.com/chat/completions") return "DeepSeek";
            return address;
        }

        private static readonly ControlTemplate ModelServicePickerTemplate = (ControlTemplate)XamlReader.Parse(@"
<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' TargetType='ComboBox'>
    <Grid>
        <ToggleButton Focusable='False' ClickMode='Press'
                      IsChecked='{Binding IsDropDownOpen, RelativeSource={RelativeSource TemplatedParent}, Mode=TwoWay}'>
            <ToggleButton.Template>
                <ControlTemplate TargetType='ToggleButton'>
                    <Grid Background='Transparent'>
                        <Path Data='M 0 0 L 5 5 L 10 0' Stroke='#88C4E8' StrokeThickness='1.6'
                              HorizontalAlignment='Right' VerticalAlignment='Center' Margin='0,0,14,0'/>
                    </Grid>
                </ControlTemplate>
            </ToggleButton.Template>
        </ToggleButton>
        <TextBlock Text='{Binding SelectionBoxItem, RelativeSource={RelativeSource TemplatedParent}}' Foreground='#EEF7FF'
                   VerticalAlignment='Center' TextTrimming='CharacterEllipsis'
                   IsHitTestVisible='False' Margin='12,0,34,0'/>
        <Popup Name='PART_Popup' Placement='Bottom' Focusable='False' AllowsTransparency='True'
               IsOpen='{Binding IsDropDownOpen, RelativeSource={RelativeSource TemplatedParent}, Mode=TwoWay}'>
            <Border Background='#F2122640' BorderBrush='#6680BEE6' BorderThickness='1' CornerRadius='12' Padding='5'
                    MinWidth='{Binding ActualWidth, RelativeSource={RelativeSource TemplatedParent}}'>
                <ScrollViewer MaxHeight='{TemplateBinding MaxDropDownHeight}' CanContentScroll='True'>
                    <ItemsPresenter KeyboardNavigation.DirectionalNavigation='Contained'/>
                </ScrollViewer>
            </Border>
        </Popup>
    </Grid>
</ControlTemplate>");

        private static readonly Style DarkComboItemStyle = (Style)XamlReader.Parse(@"
<Style xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'
       xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml'
       TargetType='ComboBoxItem'>
    <Setter Property='Foreground' Value='#EEF7FF'/>
    <Setter Property='Padding' Value='10,8,10,8'/>
    <Setter Property='Template'>
        <Setter.Value>
            <ControlTemplate TargetType='ComboBoxItem'>
                <Border x:Name='ItemBg' Background='Transparent' CornerRadius='8' Padding='{TemplateBinding Padding}'>
                    <ContentPresenter VerticalAlignment='Center'/>
                </Border>
                <ControlTemplate.Triggers>
                    <Trigger Property='IsHighlighted' Value='True'>
                        <Setter TargetName='ItemBg' Property='Background' Value='#3840B8DF'/>
                    </Trigger>
                    <Trigger Property='IsSelected' Value='True'>
                        <Setter TargetName='ItemBg' Property='Background' Value='#482290C2'/>
                        <Setter Property='Foreground' Value='White'/>
                    </Trigger>
                </ControlTemplate.Triggers>
            </ControlTemplate>
        </Setter.Value>
    </Setter>
</Style>");

        private async Task ShowWhaleSettingsAsync()
        {
            if (client == null) return;
            var connection = client;
            try
            {
                var settings = await connection.JsonAsync<WhaleSettings>(HttpMethod.Get, WhaleApi + "/me");
                if (connection != client) return;
                BuildWhaleSettingsWindow(connection, settings).Show();
            }
            catch (Exception error) { ShowCommunityFeatureError(connection, error, "鲸鱼与模型"); }
        }

        private Window BuildWhaleSettingsWindow(ChatClient connection, WhaleSettings settings)
        {
            var dialog = new Window
            {
                Title = "鲸鱼与模型", Owner = this, Width = 960, Height = 690, MinWidth = 740, MinHeight = 465,
                ShowInTaskbar = false, WindowStartupLocation = WindowStartupLocation.CenterOwner,
                FontFamily = FontFamily, UseLayoutRounding = true
            };
            ApplyWindowTheme(dialog);
            var page = new DockPanel { Margin = new Thickness(20) };
            dialog.Content = page;
            var header = new StackPanel { Orientation = Orientation.Horizontal };
            header.Children.Add(new Image { Source = Asset("icon.png"), Width = 44, Height = 44, Margin = new Thickness(0, 0, 14, 0) });
            var title = Label("鲸鱼与模型", 24, White, true);
            title.VerticalAlignment = VerticalAlignment.Center;
            header.Children.Add(title);
            var banner = Card(header, HeroGradient, LineStrong, 18, new Thickness(20, 13, 20, 13));
            banner.Margin = new Thickness(0, 0, 0, 14);
            banner.Effect = GlassShadow();
            DockPanel.SetDock(banner, Dock.Top);
            page.Children.Add(banner);

            var form = new Grid();
            form.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(4, GridUnitType.Star) });
            form.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(14) });
            form.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(6, GridUnitType.Star) });
            var profile = new StackPanel();
            var modelPanel = new StackPanel();
            var profileCard = Card(profile, Surface, Line, 18, new Thickness(20));
            var modelCard = Card(modelPanel, Surface, Line, 18, new Thickness(20));
            Grid.SetColumn(modelCard, 2);
            form.Children.Add(profileCard);
            form.Children.Add(modelCard);
            page.Children.Add(new ScrollViewer { Content = form, VerticalScrollBarVisibility = ScrollBarVisibility.Auto });

            profile.Children.Add(Label("角色资料", 20, Ink, true));
            var profileFeedback = Label("", 12, Muted, false, new Thickness(0, 9, 0, 0));
            var name = Input("角色名称", settings.whale == null ? "" : settings.whale.name);
            var persona = Input("角色的性格与说话风格", settings.whale == null ? "" : settings.whale.persona);
            persona.AcceptsReturn = true;
            persona.TextWrapping = TextWrapping.Wrap;
            persona.VerticalContentAlignment = VerticalAlignment.Top;
            persona.VerticalScrollBarVisibility = ScrollBarVisibility.Auto;
            persona.Height = 108;
            profile.Children.Add(SettingsField("角色名称", name));
            profile.Children.Add(SettingsField("角色设定", persona));
            var avatarRow = new DockPanel { LastChildFill = true, Margin = new Thickness(0, 12, 0, 0) };
            var avatarPreview = new Image { Width = 44, Height = 44, Stretch = Stretch.UniformToFill, Visibility = Visibility.Collapsed,
                Margin = new Thickness(0, 0, 9, 0) };
            avatarRow.Children.Add(avatarPreview);
            string avatar = null;
            var chooseAvatar = SettingsAction(profile, profileFeedback, "更换头像", false, () =>
            {
                var image = new OpenFileDialog { Filter = "PNG 或 JPEG|*.png;*.jpg;*.jpeg" };
                if (image.ShowDialog(dialog) != true) return Task.FromResult<string>(null);
                var file = new FileInfo(image.FileName);
                if (file.Length > 145000) throw new ArgumentException("请选择 140 KB 以内的图片。");
                var bytes = File.ReadAllBytes(file.FullName);
                using (var stream = new MemoryStream(bytes))
                {
                    avatarPreview.Source = Decode(stream);
                }
                avatarPreview.Visibility = Visibility.Visible;
                avatar = "data:image/" + (file.Extension.Equals(".png", StringComparison.OrdinalIgnoreCase) ? "png" : "jpeg")
                    + ";base64," + Convert.ToBase64String(bytes);
                return Task.FromResult("已选择头像，点击「保存资料」后生效。");
            });
            chooseAvatar.HorizontalAlignment = HorizontalAlignment.Left;
            avatarRow.Children.Add(chooseAvatar);
            profile.Children.Add(avatarRow);
            var saveWhale = SettingsAction(profile, profileFeedback, "保存资料", true, async () =>
            {
                object body = avatar == null ? (object)new { name = name.Text, persona = persona.Text }
                    : new { name = name.Text, persona = persona.Text, avatar };
                await connection.JsonAsync<object>(HttpMethod.Put, WhaleApi + "/me", body);
                avatar = null;
                return "角色资料已保存。";
            });
            saveWhale.HorizontalAlignment = HorizontalAlignment.Left;
            saveWhale.Margin = new Thickness(0, 14, 0, 0);
            profile.Children.Add(saveWhale);
            profile.Children.Add(profileFeedback);
            CommunityAction(profile, "私聊设置", () => ShowWhaleBehaviorAsync(connection, dialog, true));
            CommunityAction(profile, "群聊设置", () => ShowWhaleBehaviorAsync(connection, dialog));
            CommunityAction(profile, "表情包管理", () => ShowWhaleStickersAsync(connection, dialog));

            var modelHeader = new DockPanel();
            var modelState = Label(settings.connection == null ? "待配置" : "已配置", 12, settings.connection == null ? Paint("#FFE0A3") : Cyan, true);
            var modelStateBadge = Card(modelState, Paint("#3322607A"), Paint("#5564DFD1"), 10, new Thickness(10, 4, 10, 4));
            DockPanel.SetDock(modelStateBadge, Dock.Right);
            modelHeader.Children.Add(modelStateBadge);
            modelHeader.Children.Add(Label("模型连接", 20, Ink, true));
            modelPanel.Children.Add(modelHeader);
            var modelFeedback = Label("", 12, Muted, false, new Thickness(0, 9, 0, 0));
            var presets = settings.endpoints ?? new string[0];
            string savedEndpoint = settings.connection == null ? null : settings.connection.endpoint;
            string savedAddress = savedEndpoint;
            string savedModel = settings.connection == null ? null : settings.connection.model;
            var endpoint = new ComboBox { MinHeight = 40, Foreground = Ink, Template = ModelServicePickerTemplate, ItemContainerStyle = DarkComboItemStyle };
            foreach (string preset in presets)
                endpoint.Items.Add(new ComboBoxItem { Content = ModelServiceName(preset), Tag = preset, ToolTip = preset });
            var customChoice = new ComboBoxItem { Content = "自定义" };
            if (settings.allowCustomEndpoints) endpoint.Items.Add(customChoice);
            var matchingPreset = endpoint.Items.OfType<ComboBoxItem>().FirstOrDefault(item => savedEndpoint != null && Equals(item.Tag, savedEndpoint));
            bool savedCustom = settings.allowCustomEndpoints && savedEndpoint != null && matchingPreset == null;
            endpoint.SelectedItem = savedCustom ? customChoice : matchingPreset;
            if (endpoint.SelectedIndex < 0 && endpoint.Items.Count > 0) endpoint.SelectedIndex = 0;
            var customEndpoint = Input("接口地址", savedCustom ? savedEndpoint : "");
            var customFields = new StackPanel();
            customFields.Children.Add(SettingsField("接口地址", customEndpoint));
            customFields.Children.Add(Label("填入 HTTPS Base URL 或完整的 /chat/completions 地址。", 12, Muted, false, new Thickness(0, 6, 0, 0)));
            var presetAddress = Label("", 12, Muted, false, new Thickness(0, 6, 0, 0));
            Func<bool> isCustom = () => endpoint.SelectedItem == customChoice;
            Func<string> selectedAddress = () =>
            {
                var choice = endpoint.SelectedItem as ComboBoxItem;
                return choice == null ? null : choice.Tag as string;
            };
            Action showAddress = () =>
            {
                customFields.Visibility = isCustom() ? Visibility.Visible : Visibility.Collapsed;
                presetAddress.Text = selectedAddress() ?? "";
                presetAddress.Visibility = String.IsNullOrEmpty(presetAddress.Text) ? Visibility.Collapsed : Visibility.Visible;
            };
            var model = new ComboBox { MinHeight = 40, MaxDropDownHeight = 350, Foreground = Ink, Template = ModelServicePickerTemplate, ItemContainerStyle = DarkComboItemStyle };
            var key = PasswordInput("填写自己的密钥");
            modelPanel.Children.Add(SettingsField("模型服务", endpoint));
            modelPanel.Children.Add(presetAddress);
            modelPanel.Children.Add(customFields);
            modelPanel.Children.Add(SettingsField("API 密钥", key));
            var keyHint = Label("", 12, Muted, false, new Thickness(0, 6, 0, 0));
            modelPanel.Children.Add(keyHint);
            Func<string> address = () => isCustom() ? customEndpoint.Text.Trim() : selectedAddress();
            Func<bool> canReuseKey = () => !String.IsNullOrEmpty(savedAddress) && (address() == savedAddress || address() == savedEndpoint);
            Func<bool> hasKey = () => !String.IsNullOrWhiteSpace(address()) && (canReuseKey() || !String.IsNullOrWhiteSpace(key.Password));
            bool modelsLoaded = false;
            bool clearingKey = false;
            var fetchModels = SettingsAction(modelPanel, modelFeedback, "获取模型列表", false, async () =>
            {
                var current = model.SelectedItem as WhaleModelOption;
                var result = await connection.JsonAsync<WhaleModelList>(HttpMethod.Post, WhaleApi + "/models",
                    new { endpoint = address(), apiKey = key.Password });
                var choices = result.models ?? new WhaleModelOption[0];
                modelsLoaded = true;
                SetModelChoices(model, choices, current == null ? null : current.id);
                return choices.Length == 0 ? "服务商没有返回可选模型。" : "已获取 " + choices.Length + " 个模型。";
            });
            fetchModels.HorizontalAlignment = HorizontalAlignment.Left;
            fetchModels.Margin = new Thickness(0, 9, 0, 0);
            modelPanel.Children.Add(fetchModels);
            modelPanel.Children.Add(SettingsField("选择模型", model));
            var effort = new ComboBox { MinHeight = 40, Foreground = Ink, Template = ModelServicePickerTemplate,
                ItemContainerStyle = DarkComboItemStyle, SelectedValuePath = "Tag", IsEnabled = settings.supportsReasoningEffort };
            effort.Items.Add(new ComboBoxItem { Content = "默认", Tag = "default" });
            effort.Items.Add(new ComboBoxItem { Content = "关闭", Tag = "none" });
            effort.Items.Add(new ComboBoxItem { Content = "极低", Tag = "minimal" });
            effort.Items.Add(new ComboBoxItem { Content = "低", Tag = "low" });
            effort.Items.Add(new ComboBoxItem { Content = "中", Tag = "medium" });
            effort.Items.Add(new ComboBoxItem { Content = "高", Tag = "high" });
            effort.Items.Add(new ComboBoxItem { Content = "很高", Tag = "xhigh" });
            effort.Items.Add(new ComboBoxItem { Content = "最高", Tag = "max" });
            effort.SelectedValue = settings.connection == null ? "default" : settings.connection.reasoningEffort;
            if (effort.SelectedIndex < 0) effort.SelectedIndex = 0;
            modelPanel.Children.Add(SettingsField("思考强度", effort));
            modelPanel.Children.Add(Label(settings.supportsReasoningEffort ? "可用档位取决于所选模型，可先测试。" : "请更新社区版服务端以选择思考强度。",
                12, Muted, false, new Thickness(0, 6, 0, 0)));
            Func<object> modelBody = () => new
            {
                endpoint = address(), model = model.SelectedValue as string, apiKey = key.Password,
                reasoningEffort = effort.SelectedValue as string ?? "default"
            };
            var buttons = new WrapPanel { Margin = new Thickness(0, 14, 0, 0) };
            var test = SettingsAction(modelPanel, modelFeedback, "测试模型", false, async () =>
            {
                await connection.JsonAsync<object>(HttpMethod.Post, WhaleApi + "/model/test", modelBody());
                return "模型连接成功。";
            });
            test.Margin = new Thickness(0, 0, 9, 0);
            var remove = SettingsAction(modelPanel, modelFeedback, "移除模型配置", false, async () =>
            {
                await connection.JsonAsync<object>(HttpMethod.Delete, WhaleApi + "/model");
                dialog.Close();
                return null;
            });
            remove.Visibility = settings.connection == null ? Visibility.Collapsed : Visibility.Visible;
            remove.Foreground = Alert;
            remove.Background = Brushes.Transparent;
            remove.Margin = new Thickness(8, 0, 0, 0);
            var saveModel = SettingsAction(modelPanel, modelFeedback, "保存模型设置", true, async () =>
            {
                var result = await connection.JsonAsync<WhaleSettings>(HttpMethod.Put, WhaleApi + "/model", modelBody());
                savedEndpoint = result.connection == null ? address() : result.connection.endpoint;
                savedAddress = address();
                savedModel = model.SelectedValue as string;
                clearingKey = true;
                key.Clear();
                clearingKey = false;
                modelState.Text = "已配置";
                remove.Visibility = Visibility.Visible;
                keyHint.Text = "可以使用已保存的密钥，留空即可。";
                return "模型设置已保存。";
            });
            buttons.Children.Add(test);
            buttons.Children.Add(saveModel);
            buttons.Children.Add(remove);
            modelPanel.Children.Add(buttons);
            modelPanel.Children.Add(modelFeedback);
            model.SelectedValuePath = "id";
            Action updateModelActions = () =>
            {
                fetchModels.IsEnabled = hasKey();
                test.IsEnabled = saveModel.IsEnabled = hasKey() && model.SelectedItem != null;
            };
            Action resetModels = () =>
            {
                modelsLoaded = false;
                modelFeedback.Text = "";
                bool useSaved = canReuseKey() && String.IsNullOrWhiteSpace(key.Password);
                keyHint.Text = canReuseKey() ? "可以使用已保存的密钥，留空即可。" : "填好密钥后，离开输入框即可获取列表。";
                var initial = useSaved && !String.IsNullOrEmpty(savedModel) ? new[] { new WhaleModelOption { id = savedModel } } : new WhaleModelOption[0];
                SetModelChoices(model, initial, savedModel);
                updateModelActions();
            };
            Action changeProvider = () =>
            {
                clearingKey = true;
                key.Clear();
                clearingKey = false;
                showAddress();
                resetModels();
            };
            endpoint.SelectionChanged += (s, e) => changeProvider();
            customEndpoint.TextChanged += (s, e) => changeProvider();
            key.PasswordChanged += (s, e) => { if (!clearingKey) resetModels(); };
            model.SelectionChanged += (s, e) => updateModelActions();
            Action loadIfReady = () =>
            {
                if (!modelsLoaded && fetchModels.IsEnabled) fetchModels.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            };
            key.LostKeyboardFocus += (s, e) => loadIfReady();
            dialog.Loaded += (s, e) => { if (canReuseKey()) loadIfReady(); };
            showAddress();
            resetModels();
            return dialog;
        }

        private static void SetModelChoices(ComboBox picker, WhaleModelOption[] models, string selectedId)
        {
            picker.ItemsSource = models;
            picker.SelectedValue = selectedId;
        }

        private async Task ShowWhaleInvitationsAsync()
        {
            if (client == null) return;
            var connection = client;
            try
            {
                var result = await connection.JsonAsync<WhaleInvitations>(HttpMethod.Get, WhaleApi + "/invitations");
                if (connection != client) return;
                StackPanel panel;
                var dialog = CommunityDialog("鲸鱼进群", out panel);
                panel.Children.Add(Label("鲸鱼进群", 22, Ink, true));
                if (result.invitations.Length == 0) panel.Children.Add(Label("目前没有待处理的进群邀请或申请。", 14, Muted, false, new Thickness(0, 12, 0, 0)));
                foreach (var invite in result.invitations)
                {
                    var card = ManagementCard(panel, invite.whaleName + " → " + invite.groupName);
                    var actions = new WrapPanel { Margin = new Thickness(0, 4, 0, 0) };
                    if (invite.canRespond == 1)
                        CommunityAction(actions, "同意加入", async () =>
                        {
                            await connection.JsonAsync<object>(HttpMethod.Post, WhaleApi + "/invitations/" + invite.id + "/accept", new { });
                            dialog.Close();
                            await ShowWhaleInvitationsAsync();
                        }, primary: true);
                    CommunityAction(actions, invite.canRespond == 1 ? "拒绝" : "撤回邀请", async () =>
                    {
                        await connection.JsonAsync<object>(HttpMethod.Post, WhaleApi + "/invitations/" + invite.id + "/decline", new { });
                        dialog.Close();
                        await ShowWhaleInvitationsAsync();
                    }, danger: true);
                    card.Children.Add(actions);
                }
                dialog.Show();
            }
            catch (Exception error) { ShowCommunityFeatureError(connection, error, "鲸鱼进群"); }
        }

        private async Task ShowGroupWhalesAsync()
        {
            if (client == null || currentGroup == null) return;
            var connection = client;
            long groupId = currentGroup.id;
            string endpoint = "/api/groups/" + groupId + "/whales";
            try
            {
                var result = await connection.JsonAsync<GroupWhales>(HttpMethod.Get, endpoint);
                if (connection != client) return;
                StackPanel panel;
                var dialog = CommunityDialog("群里的鲸鱼", out panel);
                panel.Children.Add(Label("群里的鲸鱼", 22, Ink, true));
                foreach (var whale in result.whales)
                {
                    var card = ManagementCard(panel, whale.name + " · #" + whale.id);
                    var actions = new WrapPanel { Margin = new Thickness(0, 4, 0, 0) };
                    CommunityAction(actions, "@" + whale.name, () =>
                    {
                        dialog.Close();
                        if (currentGroup != null && currentGroup.id == groupId) InsertWhaleReference(" @" + whale.id + " ");
                        return Task.CompletedTask;
                    }, primary: true);
                    CommunityAction(actions, "看看小窝", async () => await OpenCommunityNestAsync(whale.id, groupId, whale.owned));
                    if (whale.owned) CommunityAction(actions, "设置唤醒", () =>
                    {
                        ShowWakeDialog(connection, endpoint + "/" + whale.id + "/wake", whale.wake);
                        return Task.CompletedTask;
                    });
                    if (whale.owned || result.groupOwner)
                        CommunityAction(actions, "从群里移除 " + whale.name, async () =>
                        {
                            await connection.JsonAsync<object>(HttpMethod.Delete, endpoint + "/" + whale.id);
                            dialog.Close();
                            await ShowGroupWhalesAsync();
                        }, danger: true);
                    card.Children.Add(actions);
                }
                var ids = result.whales.Select(whale => whale.id).ToArray();
                if (result.groupOwner)
                {
                    var candidates = result.available.Where(whale => !ids.Contains(whale.id)).ToArray();
                    if (candidates.Length > 0)
                    {
                        var inviteCard = ManagementCard(panel, "邀请其他鲸鱼加入");
                        var inviteActions = new WrapPanel { Margin = new Thickness(0, 4, 0, 0) };
                        foreach (var target in candidates)
                            CommunityAction(inviteActions, "邀请 " + target.name + " · " + target.ownerName, async () =>
                            {
                                await connection.JsonAsync<object>(HttpMethod.Post, endpoint + "/" + target.id, new { });
                                dialog.Close();
                                MessageBox.Show(this, "申请已提交。");
                            });
                        inviteCard.Children.Add(inviteActions);
                    }
                }
                else if (result.ownWhale.HasValue && !ids.Contains(result.ownWhale.Value))
                    CommunityAction(panel, "申请让我的鲸鱼加入", async () =>
                    {
                        await connection.JsonAsync<object>(HttpMethod.Post, endpoint + "/" + result.ownWhale, new { });
                        dialog.Close();
                        MessageBox.Show(this, "申请已提交。");
                    }, primary: true);
                if (panel.Children.Count <= 1) panel.Children.Add(Label("群里还没有小鲸鱼。", 14, Muted, false, new Thickness(0, 12, 0, 0)));
                dialog.Show();
            }
            catch (Exception error) { MessageBox.Show(this, Reason(error, "读取群鲸鱼失败。")); }
        }

        private void ShowWakeDialog(ChatClient connection, string endpoint, WakeSettings wake)
        {
            StackPanel panel;
            var dialog = CommunityDialog("群聊唤醒", out panel);
            Func<string, bool, CheckBox> toggle = (text, value) =>
            {
                var field = new CheckBox { Content = text, IsChecked = value, Foreground = Navy, Margin = new Thickness(0, 8, 0, 0) };
                panel.Children.Add(field);
                return field;
            };
            var active = toggle("活跃模式（关闭后进入潜水）", wake.active);
            var mention = toggle("@ 唤醒", wake.mention);
            var name = toggle("点名唤醒", wake.name);
            var quote = toggle("引用唤醒", wake.quote);
            var keywords = Input("", String.Join(", ", wake.keywords ?? new string[0]));
            var speakers = Input("", String.Join(", ", wake.speakers ?? new long[0]));
            var sample = Input("", wake.sample.ToString());
            var cooldown = Input("", wake.cooldownSeconds.ToString());
            var warmup = Input("", wake.warmupMinutes.ToString());
            panel.Children.Add(Field("关键词（逗号分隔）", keywords));
            panel.Children.Add(Field("指定群成员编号（逗号分隔）", speakers));
            panel.Children.Add(Field("普通消息抽样百分比", sample));
            panel.Children.Add(Field("抽样冷却秒数", cooldown));
            panel.Children.Add(Field("暖场最短静默分钟数（0 为关闭）", warmup));
            CommunityAction(panel, "保存群聊唤醒", async () =>
            {
                Func<string, string[]> split = value => value.Split(new[] { ',', '，' }, StringSplitOptions.RemoveEmptyEntries)
                    .Select(part => part.Trim()).Where(part => part.Length > 0).ToArray();
                int probability, seconds, minutes;
                var memberIds = split(speakers.Text);
                if (!Int32.TryParse(sample.Text, out probability) || !Int32.TryParse(cooldown.Text, out seconds)
                    || !Int32.TryParse(warmup.Text, out minutes)
                    || memberIds.Any(id => { long memberId; return !Int64.TryParse(id, out memberId); }))
                    throw new ArgumentException("请填写有效的数字。");
                await connection.JsonAsync<object>(HttpMethod.Put, endpoint, new
                {
                    active = active.IsChecked == true, mention = mention.IsChecked == true,
                    name = name.IsChecked == true, quote = quote.IsChecked == true, keywords = split(keywords.Text),
                    speakers = memberIds.Select(id => Int64.Parse(id)).ToArray(),
                    sample = probability, cooldownSeconds = seconds, warmupMinutes = minutes
                });
                dialog.Close();
            });
            dialog.Show();
        }

        private async Task OpenOwnNestAsync()
        {
            var connection = client;
            if (connection == null) return;
            try
            {
                WhaleSettings settings = null;
                ChatException missingCommunityEndpoint = null;
                try
                {
                    settings = await connection.JsonAsync<WhaleSettings>(HttpMethod.Get, WhaleApi + "/me");
                }
                catch (ChatException error)
                {
                    if (error.Status != HttpStatusCode.NotFound) throw;
                    missingCommunityEndpoint = error;
                }
                if (missingCommunityEndpoint != null)
                {
                    var presence = await connection.NestPresenceAsync();
                    if (presence == null || !presence.qqBusy.HasValue) throw missingCommunityEndpoint;
                    if (connection == client && account != null)
                        OpenWhaleNest(account.id, 0, new NestDetails { whale = new WhaleCard { name = "鲸鲸" } }, true, personal: true);
                    return;
                }
                if (connection != client) return;
                if (settings.whale == null) { await ShowWhaleSettingsAsync(); return; }
                await OpenCommunityNestAsync(settings.whale.id, 0, true);
            }
            catch (Exception error) { MessageBox.Show(this, Reason(error, "暂时无法打开小窝。")); }
        }

        private async Task OpenCommunityNestAsync(long whaleId, long groupId, bool owned)
        {
            var connection = client;
            var details = await connection.JsonAsync<NestDetails>(HttpMethod.Get, WhaleApi + "/" + whaleId + "/nest?group=" + groupId);
            if (connection != client) return;
            OpenWhaleNest(whaleId, groupId, details, owned);
        }
    }
}
