using System;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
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
    }

    public sealed class WhaleSettings
    {
        public WhaleCard whale { get; set; }
        public WhaleConnection connection { get; set; }
        public string[] endpoints { get; set; }
    }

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
            panel = new StackPanel { Margin = new Thickness(18) };
            var dialog = new Window
            {
                Title = title, Owner = this, Width = 505, Height = 530,
                WindowStartupLocation = WindowStartupLocation.CenterOwner,
                Content = new ScrollViewer { Content = panel, VerticalScrollBarVisibility = ScrollBarVisibility.Auto }
            };
            return dialog;
        }

        private void CommunityAction(StackPanel panel, string label, Func<Task> run)
        {
            var button = MakeButton(label, false);
            button.Margin = new Thickness(0, 7, 0, 0);
            button.Click += async (s, e) =>
            {
                button.IsEnabled = false;
                try { await run(); }
                catch (Exception error) { MessageBox.Show(this, Reason(error, "操作失败，请检查连接后重试。"), "鲸鲸聊天"); }
                finally { button.IsEnabled = true; }
            };
            panel.Children.Add(button);
        }

        private async Task ShowWhaleSettingsAsync()
        {
            if (client == null) return;
            var connection = client;
            try
            {
                var settings = await connection.JsonAsync<WhaleSettings>(HttpMethod.Get, WhaleApi + "/me");
                if (connection != client) return;
                StackPanel panel;
                var dialog = CommunityDialog("养鱼设置", out panel);
                var name = Input("小鲸鱼的名字", settings.whale == null ? "" : settings.whale.name);
                var persona = Input("它的性格和说话方式", settings.whale == null ? "" : settings.whale.persona);
                persona.AcceptsReturn = true;
                persona.TextWrapping = TextWrapping.Wrap;
                persona.MinHeight = 82;
                panel.Children.Add(Field("鲸鱼名", name));
                panel.Children.Add(Field("角色设定", persona));
                string avatar = null;
                CommunityAction(panel, "选择鲸鱼头像", () =>
                {
                    var image = new OpenFileDialog { Filter = "PNG 或 JPEG|*.png;*.jpg;*.jpeg" };
                    if (image.ShowDialog(dialog) == true)
                    {
                        var file = new FileInfo(image.FileName);
                        if (file.Length > 145000) throw new ArgumentException("请选择 140 KB 以内的图片。");
                        avatar = "data:image/" + (file.Extension.Equals(".png", StringComparison.OrdinalIgnoreCase) ? "png" : "jpeg")
                            + ";base64," + Convert.ToBase64String(File.ReadAllBytes(file.FullName));
                    }
                    return Task.CompletedTask;
                });
                CommunityAction(panel, "保存鲸鱼", async () =>
                {
                    object body = avatar == null ? (object)new { name = name.Text, persona = persona.Text }
                        : new { name = name.Text, persona = persona.Text, avatar };
                    await connection.JsonAsync<object>(HttpMethod.Put, WhaleApi + "/me", body);
                    MessageBox.Show(dialog, "鲸鱼已保存。");
                });
                var endpoint = new ComboBox { ItemsSource = settings.endpoints ?? new string[0], MinHeight = 32 };
                endpoint.SelectedItem = settings.connection == null ? null : settings.connection.endpoint;
                if (endpoint.SelectedIndex < 0 && endpoint.Items.Count > 0) endpoint.SelectedIndex = 0;
                var model = Input("服务商提供的模型名称", settings.connection == null ? "" : settings.connection.model);
                var key = PasswordInput("填写自己的密钥");
                panel.Children.Add(Field("模型服务", endpoint));
                panel.Children.Add(Field("模型名", model));
                panel.Children.Add(Field("API 密钥", key));
                Func<object> modelBody = () => new { endpoint = endpoint.SelectedItem as string, model = model.Text, apiKey = key.Password };
                CommunityAction(panel, "测试模型", async () =>
                {
                    await connection.JsonAsync<object>(HttpMethod.Post, WhaleApi + "/model/test", modelBody());
                    MessageBox.Show(dialog, "模型连接成功。");
                });
                CommunityAction(panel, "保存模型设置", async () =>
                {
                    await connection.JsonAsync<object>(HttpMethod.Put, WhaleApi + "/model", modelBody());
                    key.Clear();
                    MessageBox.Show(dialog, "模型设置已保存。");
                });
                if (settings.connection != null)
                    CommunityAction(panel, "移除模型配置", async () =>
                    {
                        await connection.JsonAsync<object>(HttpMethod.Delete, WhaleApi + "/model");
                        dialog.Close();
                    });
                dialog.Show();
            }
            catch (Exception error) { MessageBox.Show(this, Reason(error, "读取养鱼设置失败。")); }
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
                var dialog = CommunityDialog("鲸鱼邀请", out panel);
                if (result.invitations.Length == 0) panel.Children.Add(Label("没有待处理的邀请。", 14, Muted));
                foreach (var invite in result.invitations)
                {
                    panel.Children.Add(Label(invite.whaleName + " → " + invite.groupName, 15, Ink));
                    if (invite.canRespond == 1)
                        CommunityAction(panel, "同意加入", async () =>
                        {
                            await connection.JsonAsync<object>(HttpMethod.Post, WhaleApi + "/invitations/" + invite.id + "/accept", new { });
                            dialog.Close();
                            await ShowWhaleInvitationsAsync();
                        });
                    CommunityAction(panel, invite.canRespond == 1 ? "拒绝" : "撤回邀请", async () =>
                    {
                        await connection.JsonAsync<object>(HttpMethod.Post, WhaleApi + "/invitations/" + invite.id + "/decline", new { });
                        dialog.Close();
                        await ShowWhaleInvitationsAsync();
                    });
                }
                dialog.Show();
            }
            catch (Exception error) { MessageBox.Show(this, Reason(error, "读取鲸鱼邀请失败。")); }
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
                foreach (var whale in result.whales)
                {
                    panel.Children.Add(Label(whale.name + " · #" + whale.id, 16, Ink));
                    CommunityAction(panel, "@" + whale.name, () =>
                    {
                        dialog.Close();
                        if (currentGroup != null && currentGroup.id == groupId) InsertWhaleReference(" @" + whale.id + " ");
                        return Task.CompletedTask;
                    });
                    CommunityAction(panel, "看看小窝", async () => await OpenCommunityNestAsync(whale.id, groupId, whale.owned));
                    if (whale.owned) CommunityAction(panel, "设置唤醒", () =>
                    {
                        ShowWakeDialog(connection, endpoint + "/" + whale.id + "/wake", whale.wake);
                        return Task.CompletedTask;
                    });
                    if (whale.owned || result.groupOwner)
                        CommunityAction(panel, "从群里移除 " + whale.name, async () =>
                        {
                            await connection.JsonAsync<object>(HttpMethod.Delete, endpoint + "/" + whale.id);
                            dialog.Close();
                            await ShowGroupWhalesAsync();
                        });
                }
                var ids = result.whales.Select(whale => whale.id).ToArray();
                if (result.groupOwner)
                    foreach (var target in result.available.Where(whale => !ids.Contains(whale.id)))
                        CommunityAction(panel, "邀请 " + target.name + " · " + target.ownerName, async () =>
                        {
                            await connection.JsonAsync<object>(HttpMethod.Post, endpoint + "/" + target.id, new { });
                            dialog.Close();
                            MessageBox.Show(this, "申请已提交。");
                        });
                else if (result.ownWhale.HasValue && !ids.Contains(result.ownWhale.Value))
                    CommunityAction(panel, "申请让我的鲸鱼加入", async () =>
                    {
                        await connection.JsonAsync<object>(HttpMethod.Post, endpoint + "/" + result.ownWhale, new { });
                        dialog.Close();
                        MessageBox.Show(this, "申请已提交。");
                    });
                if (panel.Children.Count == 0) panel.Children.Add(Label("群里还没有小鲸鱼。", 14, Muted));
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
                var field = new CheckBox { Content = text, IsChecked = value, Margin = new Thickness(0, 7, 0, 0) };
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
            if (client == null) return;
            try
            {
                var settings = await client.JsonAsync<WhaleSettings>(HttpMethod.Get, WhaleApi + "/me");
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
