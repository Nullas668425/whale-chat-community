using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace WhaleChat
{
    public sealed class WhaleBehaviorResult { public Dictionary<string, object> options { get; set; } }
    public sealed class WhaleStickerEntry
    {
        public long id { get; set; }
        public string label { get; set; }
        public string scope { get; set; }
        public string url { get; set; }
    }
    public sealed class WhaleStickerPage
    {
        public WhaleStickerEntry[] stickers { get; set; }
        public long? next { get; set; }
    }
    public sealed class WhaleCost
    {
        public string currency { get; set; }
        public decimal amount { get; set; }
    }
    public sealed class WhaleUsage
    {
        public long calls { get; set; }
        public long input { get; set; }
        public long cached { get; set; }
        public long output { get; set; }
        public long unpriced { get; set; }
        public long missingUsage { get; set; }
        public WhaleCost[] costs { get; set; }
    }
    public sealed class WhaleRate
    {
        public string currency { get; set; }
        public string source { get; set; }
        public decimal input { get; set; }
        public decimal cached { get; set; }
        public decimal output { get; set; }
    }
    public sealed class WhaleModelUsage
    {
        public string model { get; set; }
        public long calls { get; set; }
        public long input { get; set; }
        public long output { get; set; }
    }
    public sealed class WhaleSpending
    {
        public string currentModel { get; set; }
        public string currentEndpoint { get; set; }
        public WhaleUsage today { get; set; }
        public WhaleUsage week { get; set; }
        public WhaleUsage total { get; set; }
        public decimal? usdToCny { get; set; }
        public WhaleRate rates { get; set; }
        public WhaleModelUsage[] byModel { get; set; }
    }

    internal sealed partial class MainWindow
    {
        private Window ManagementWindow(string title, Window owner, out StackPanel panel)
        {
            var dialog = CommunityDialog(title, out panel);
            dialog.Owner = owner;
            dialog.Width = 660;
            dialog.Height = 710;
            dialog.MinWidth = 440;
            dialog.FontFamily = FontFamily;
            dialog.ShowInTaskbar = false;
            panel.Children.Add(Label(title, 23, Ink, true));
            return dialog;
        }

        private static StackPanel ManagementCard(StackPanel panel, string title)
        {
            var body = new StackPanel();
            var card = Card(body, Surface, Line, 16, new Thickness(18));
            card.Margin = new Thickness(0, 11, 0, 0);
            panel.Children.Add(card);
            if (!String.IsNullOrEmpty(title)) body.Children.Add(Label(title, 16, Navy, true));
            return body;
        }

        private static void PairFields(StackPanel section, FrameworkElement left, FrameworkElement right)
        {
            var row = new Grid();
            row.ColumnDefinitions.Add(new ColumnDefinition());
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(12) });
            row.ColumnDefinitions.Add(new ColumnDefinition());
            Grid.SetColumn(right, 2);
            row.Children.Add(left);
            row.Children.Add(right);
            section.Children.Add(row);
        }

        private async Task ShowPrivateBehaviorAsync()
        {
            var active = client;
            if (active == null) return;
            try { await ShowWhaleBehaviorAsync(active, this, true); }
            catch (Exception error) { ShowCommunityFeatureError(active, error, "私聊设置"); }
        }

        private async Task ShowWhaleBehaviorAsync(ChatClient active, Window owner, bool privateChat = false)
        {
            var path = WhaleApi + (privateChat ? "/behavior/private" : "/behavior");
            var caption = privateChat ? "私聊设置" : "群聊设置";
            var response = await active.JsonAsync<WhaleBehaviorResult>(HttpMethod.Get, path);
            if (active != client || !owner.IsVisible) return;
            StackPanel panel;
            var dialog = ManagementWindow(caption, owner, out panel);
            panel.Children.Add(Label(privateChat ? "适用于「我的鲸鱼」私聊。" : "适用于鲸鱼加入的群聊。", 12, Muted));
            var options = response.options;
            var numbers = new Dictionary<string, TextBox>();
            var toggles = new Dictionary<string, CheckBox>();
            Func<string, string> read = name => Convert.ToString(options[name], CultureInfo.InvariantCulture);
            Func<string, string, FrameworkElement> number = (name, title) =>
            {
                var input = Input(title, read(name));
                numbers.Add(name, input);
                return SettingsField(title, input);
            };
            Action<StackPanel, string, string> toggle = (section, name, title) =>
            {
                var box = new CheckBox { Content = title, IsChecked = Convert.ToBoolean(options[name]), Foreground = Navy,
                    Margin = new Thickness(0, 10, 0, 0) };
                toggles.Add(name, box);
                section.Children.Add(box);
            };

            bool supportsStyle = options.ContainsKey("replyStyle");
            var styleKeys = new[] { "natural", "lively", "persona" };
            var style = new ComboBox { MinHeight = 40, Foreground = Ink, Template = ModelServicePickerTemplate, ItemContainerStyle = DarkComboItemStyle };
            var amount = new ComboBox { MinHeight = 40, Foreground = Ink, Template = ModelServicePickerTemplate, ItemContainerStyle = DarkComboItemStyle };
            if (supportsStyle)
            {
                var chat = ManagementCard(panel, "聊天风格");
                foreach (var value in new[] { "自然交流", "活泼爱聊", "贴合角色设定" }) style.Items.Add(value);
                style.SelectedIndex = Math.Max(0, Array.IndexOf(styleKeys, read("replyStyle")));
                foreach (var value in new[] { "简短", "适中", "健谈" }) amount.Items.Add(value);
                amount.SelectedIndex = Convert.ToInt32(options["talkLevel"]);
                PairFields(chat, SettingsField("回复风格", style), SettingsField("回复篇幅", amount));
                PairFields(chat, number("minBubbles", "每轮最少气泡（1～5）"), number("maxBubbles", "每轮最多气泡（1～5）"));
                chat.Children.Add(number("typingSpeed", "打字速度（每秒 1～20 字）"));
                if (privateChat)
                {
                    toggle(chat, "mergeMessages", "智能等待，合并连续消息");
                    chat.Children.Add(Label("停笔后通常等 2～4 秒，最多等 15 秒。不会上传草稿。", 12, Muted));
                }
            }
            var wake = ManagementCard(panel, privateChat && supportsStyle ? "回复频率与唤醒" : "潜水与唤醒");
            if (!privateChat || !supportsStyle)
                PairFields(wake, number("diveMinSeconds", "最短潜水时长（秒）"), number("diveMaxSeconds", "最长潜水时长（秒）"));
            PairFields(wake, number("minWakesPerMinute", "每分钟最少唤醒"), number("maxWakesPerMinute", privateChat && supportsStyle ? "每分钟最多回复（轮）" : "每分钟最多唤醒"));
            wake.Children.Add(Label("最低次数只在有可接的话题时生效。关键词优先唤醒，并计入上限。", 12, Muted, false, new Thickness(0, 8, 0, 0)));
            if (!privateChat)
            {
                toggle(wake, "wakeOnMention", "被 @ 时唤醒");
                toggle(wake, "wakeOnName", "被叫到名字时唤醒");
                toggle(wake, "wakeOnQuote", "被引用时唤醒");
            }
            var storedWords = options["wakeKeywords"] as IEnumerable;
            var keywords = Input("唤醒关键词", storedWords == null ? "" : String.Join("，", storedWords.Cast<object>()));
            keywords.AcceptsReturn = true;
            keywords.TextWrapping = TextWrapping.Wrap;
            keywords.Height = 66;
            wake.Children.Add(SettingsField("唤醒关键词（用逗号或换行分隔）", keywords));

            var talking = ManagementCard(panel, "主动发言与接话");
            toggle(talking, "proactive", "冷场时主动发消息");
            PairFields(talking, number("quietSeconds", "静默等待时长（秒）"), number("proactiveProbability", "主动发言概率（%）"));
            talking.Children.Add(number("replyProbability", "普通消息接话概率（%）"));
            if (privateChat)
                talking.Children.Add(Label(supportsStyle ? "100% 会回复每轮私聊；超过每分钟上限时自动排队，上限填 0 可暂停回复。" : "旧服务端仍按潜水和唤醒规则处理消息。", 12, Muted));

            var identity = ManagementCard(panel, "称呼与身份识别");
            var email = Input("你的登录邮箱", read("ownerEmail"));
            var titleInput = Input("希望它怎么称呼你", read("ownerTitle"));
            identity.Children.Add(SettingsField("你的登录邮箱", email));
            identity.Children.Add(SettingsField("希望它怎么称呼你", titleInput));
            identity.Children.Add(Label("用于识别你的发言身份，通常填写你自己的登录邮箱。", 12, Muted, false, new Thickness(0, 7, 0, 0)));

            var stickerOptions = ManagementCard(panel, "表情包");
            toggle(stickerOptions, "autoSaveStickers", "自动收藏和标注表情包");
            toggle(stickerOptions, "autoSendStickers", "在合适的话题中发送收藏的表情包");
            if (privateChat)
                CommunityAction(stickerOptions, "管理私聊表情包", () => ShowWhaleStickersAsync(active, dialog, true));
            var feedback = Label("", 12, Muted, false, new Thickness(0, 8, 0, 0));
            var save = SettingsAction(panel, feedback, "保存" + caption, true, async () =>
            {
                var body = new Dictionary<string, object>();
                foreach (var numberField in numbers)
                {
                    int value;
                    if (!Int32.TryParse(numberField.Value.Text.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out value))
                        throw new ArgumentException("时长、次数和概率请填写非负整数。");
                    body.Add(numberField.Key, value);
                }
                if (supportsStyle)
                {
                    body["replyStyle"] = styleKeys[style.SelectedIndex];
                    body["talkLevel"] = amount.SelectedIndex;
                    if ((int)body["minBubbles"] < 1 || (int)body["maxBubbles"] > 5 || (int)body["minBubbles"] > (int)body["maxBubbles"])
                        throw new ArgumentException("每轮气泡数应在 1～5 之间，最少不能大于最多。");
                    if ((int)body["typingSpeed"] < 1 || (int)body["typingSpeed"] > 20)
                        throw new ArgumentException("打字速度请填写每秒 1～20 字。");
                }
                foreach (var check in toggles) body.Add(check.Key, check.Value.IsChecked == true);
                body["ownerEmail"] = email.Text.Trim();
                body["ownerTitle"] = titleInput.Text.Trim();
                body["wakeKeywords"] = Regex.Split(keywords.Text, "[,，\\r\\n]+").Select(word => word.Trim()).Where(word => word.Length > 0).ToArray();
                await active.JsonAsync<object>(HttpMethod.Put, path, body);
                return "设置已保存。";
            });
            save.Margin = new Thickness(0, 13, 0, 0);
            panel.Children.Add(save);
            panel.Children.Add(feedback);
            dialog.Show();
        }

        private async Task ShowWhaleStickersAsync(ChatClient active, Window owner, bool privateChat = false)
        {
            var path = WhaleApi + (privateChat ? "/stickers?scope=private" : "/stickers");
            var first = await active.JsonAsync<WhaleStickerPage>(HttpMethod.Get, path);
            if (active != client || !owner.IsVisible) return;
            StackPanel panel;
            var dialog = ManagementWindow(privateChat ? "私聊表情包管理" : "表情包管理", owner, out panel);
            var list = new StackPanel();
            panel.Children.Add(list);
            if (first.stickers == null || first.stickers.Length == 0)
                panel.Children.Add(Label("还没有收藏的表情包。", 14, Muted, false, new Thickness(0, 10, 0, 0)));
            var pagingStatus = Label("", 12, Muted);
            long? next = first.next;
            Action<WhaleStickerPage> append = page =>
            {
                foreach (var sticker in page.stickers ?? new WhaleStickerEntry[0])
                {
                    var entry = new StackPanel();
                    var card = Card(entry, Surface, Line, 16, new Thickness(16));
                    card.Margin = new Thickness(0, 10, 0, 0);
                    list.Children.Add(card);
                    entry.Children.Add(Label(sticker.scope, 14, Navy, true));
                    var note = Input("表情包标注", sticker.label);
                    note.MaxLength = 120;
                    entry.Children.Add(SettingsField("标注内容", note));
                    var preview = new Image { MaxHeight = 160, MaxWidth = 260, HorizontalAlignment = HorizontalAlignment.Left,
                        Stretch = Stretch.Uniform, Visibility = Visibility.Collapsed, Margin = new Thickness(0, 8, 0, 0) };
                    entry.Children.Add(preview);
                    var feedback = Label("", 12, Muted);
                    var actions = new WrapPanel { Margin = new Thickness(0, 9, 0, 0) };
                    actions.Children.Add(SettingsAction(entry, feedback, "预览", false, async () =>
                    {
                        preview.Source = await GetPreviewAsync(active, sticker.url);
                        preview.Visibility = Visibility.Visible;
                        return "";
                    }));
                    var save = SettingsAction(entry, feedback, "保存标注", true, async () =>
                    {
                        await active.JsonAsync<object>(HttpMethod.Put, WhaleApi + "/stickers/" + sticker.id, new { label = note.Text.Trim() });
                        return "标注已保存。";
                    });
                    save.Margin = new Thickness(8, 0, 8, 0);
                    actions.Children.Add(save);
                    var remove = SettingsAction(entry, feedback, "移除收藏", false, async () =>
                    {
                        await active.JsonAsync<object>(HttpMethod.Delete, WhaleApi + "/stickers/" + sticker.id, new { });
                        list.Children.Remove(card);
                        return "";
                    });
                    remove.Foreground = Alert;
                    actions.Children.Add(remove);
                    entry.Children.Add(actions);
                    entry.Children.Add(feedback);
                }
                next = page.next;
            };
            append(first);
            Button more = null;
            more = SettingsAction(panel, pagingStatus, "加载更多", false, async () =>
            {
                if (next.HasValue)
                    append(await active.JsonAsync<WhaleStickerPage>(HttpMethod.Get,
                        path + (privateChat ? "&before=" : "?before=") + next.Value));
                if (!next.HasValue) more.Visibility = Visibility.Collapsed;
                return next.HasValue ? "" : "已显示全部收藏。";
            });
            if (next.HasValue) panel.Children.Add(more);
            panel.Children.Add(pagingStatus);
            dialog.Show();
        }

        private async Task ShowWhaleSpendingAsync()
        {
            if (client == null) return;
            var active = client;
            try
            {
                var report = await active.JsonAsync<WhaleSpending>(HttpMethod.Get, WhaleApi + "/spending");
                if (active != client) return;
                StackPanel panel;
                var dialog = ManagementWindow("用量与花费", this, out panel);
                panel.Children.Add(Label("按模型返回的用量估算，包含聊天、主动回复和连接测试。今日按北京时间划分。", 12, Muted,
                    false, new Thickness(0, 6, 0, 4)));
                if (report.usdToCny.HasValue)
                    panel.Children.Add(Label("以人民币显示。美元记录按 1 美元 ≈ "
                        + report.usdToCny.Value.ToString(CultureInfo.InvariantCulture) + " 元折算。", 12, Muted));
                var summaries = new StackPanel();
                panel.Children.Add(summaries);
                Action<WhaleSpending> render = value =>
                {
                    summaries.Children.Clear();
                    AddUsageSummary(summaries, "今日", value.today);
                    AddUsageSummary(summaries, "近 7 天", value.week);
                    AddUsageSummary(summaries, "累计", value.total);
                    if (value.byModel != null && value.byModel.Length > 0)
                    {
                        var models = ManagementCard(summaries, "近 7 天各模型");
                        foreach (var model in value.byModel)
                            models.Children.Add(Label(String.Format("{0}  ·  {1:N0} 次  ·  {2:N0} 输入 / {3:N0} 输出", model.model,
                                model.calls, model.input, model.output), 12, Ink, false, new Thickness(0, 6, 0, 0)));
                    }
                };
                render(report);
                if (!String.IsNullOrEmpty(report.currentModel))
                {
                    var pricing = new StackPanel();
                    var expand = new Expander { Header = "当前模型单价（每百万 Token）", Foreground = Navy, Content = pricing, Margin = new Thickness(0, 14, 0, 0) };
                    panel.Children.Add(expand);
                    pricing.Children.Add(Label(report.currentModel + " · " + (report.rates == null ? "未配置单价" :
                        report.rates.source == "standard" ? "使用官方高峰单价估算" : "使用自定义单价估算"), 12, Muted, false, new Thickness(0, 6, 0, 0)));
                    var currency = new ComboBox
                    {
                        ItemsSource = new[] { new KeyValuePair<string, string>("CNY", "人民币（CNY）"),
                            new KeyValuePair<string, string>("USD", "美元（USD）") },
                        DisplayMemberPath = "Value", SelectedValuePath = "Key",
                        SelectedValue = report.rates == null ? "CNY" : report.rates.currency, MinHeight = 40,
                        Foreground = Ink, Template = ModelServicePickerTemplate, ItemContainerStyle = DarkComboItemStyle
                    };
                    var input = Input("输入单价", report.rates == null ? "" : report.rates.input.ToString(CultureInfo.InvariantCulture));
                    var cached = Input("缓存命中单价", report.rates == null ? "" : report.rates.cached.ToString(CultureInfo.InvariantCulture));
                    var output = Input("输出单价", report.rates == null ? "" : report.rates.output.ToString(CultureInfo.InvariantCulture));
                    pricing.Children.Add(SettingsField("报价币种", currency));
                    PairFields(pricing, SettingsField("输入单价", input), SettingsField("缓存命中单价", cached));
                    pricing.Children.Add(SettingsField("输出单价", output));
                    var feedback = Label("", 12, Muted);
                    var save = SettingsAction(pricing, feedback, "保存单价", true, async () =>
                    {
                        var revised = await active.JsonAsync<WhaleSpending>(HttpMethod.Put, WhaleApi + "/spending/rates", new
                        {
                            model = report.currentModel, endpoint = report.currentEndpoint, currency = currency.SelectedValue as string,
                            input = ReadWhalePrice(input.Text), cached = ReadWhalePrice(cached.Text), output = ReadWhalePrice(output.Text)
                        });
                        render(revised);
                        return "单价已保存，后续调用会使用这个单价。";
                    });
                    save.Margin = new Thickness(0, 8, 0, 0);
                    pricing.Children.Add(save);
                    pricing.Children.Add(feedback);
                }
                dialog.Show();
            }
            catch (Exception error) { ShowCommunityFeatureError(active, error, "用量与花费"); }
        }

        private static decimal ReadWhalePrice(string text)
        {
            decimal value;
            if (!Decimal.TryParse(text.Trim(), NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out value) || value < 0)
                throw new ArgumentException("单价请填写非负数字，小数使用点号。");
            return value;
        }

        private static void AddUsageSummary(StackPanel parent, string title, WhaleUsage usage)
        {
            var card = ManagementCard(parent, title);
            var costs = usage.costs ?? new WhaleCost[0];
            string amount = costs.Length == 0 ? (usage.calls == 0 ? "尚无调用记录" : "尚无可估算金额") :
                String.Join("  /  ", costs.Select(cost => (cost.currency == "CNY" ? "¥" : cost.currency + " ")
                    + cost.amount.ToString("0.000000", CultureInfo.InvariantCulture)));
            card.Children.Add(Label(amount, 20, Cyan, true, new Thickness(0, 6, 0, 2)));
            card.Children.Add(Label(String.Format("{0:N0} 次调用  ·  输入 {1:N0}（缓存 {2:N0}）  ·  输出 {3:N0}",
                usage.calls, usage.input, usage.cached, usage.output), 12, Ink));
            if (usage.unpriced > 0 || usage.missingUsage > 0)
                card.Children.Add(Label(String.Format("{0:N0} 次没有单价，{1:N0} 次未收到完整用量。", usage.unpriced, usage.missingUsage), 12, Muted));
        }
    }
}
