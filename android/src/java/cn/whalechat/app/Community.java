package cn.whalechat.community;

import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.net.Uri;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.widget.AdapterView;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.ArrayAdapter;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Supplier;

import static cn.whalechat.community.MainActivity.BG;
import static cn.whalechat.community.MainActivity.BLUE;
import static cn.whalechat.community.MainActivity.CYAN;
import static cn.whalechat.community.MainActivity.GLASS;
import static cn.whalechat.community.MainActivity.INK;
import static cn.whalechat.community.MainActivity.INPUT_BG;
import static cn.whalechat.community.MainActivity.LINE;
import static cn.whalechat.community.MainActivity.LINE_STRONG;
import static cn.whalechat.community.MainActivity.NAVY;
import static cn.whalechat.community.MainActivity.PALE;
import static cn.whalechat.community.MainActivity.SUB;
import static cn.whalechat.community.MainActivity.WHITE;

final class Community {
    private static final String WHALES = "/api/whales";
    static final int IMPORT = 4189;
    static final int AVATAR = 4190;
    private final MainActivity host;
    private final ChatApi api;
    private final EditText composer;

    Community(MainActivity host, ChatApi api, EditText composer) {
        this.host = host;
        this.api = api;
        this.composer = composer;
    }

    interface Task { void run() throws Exception; }
    private void async(Task task) {
        if (api == null) return;
        host.runCommunityTask(task);
    }
    private void ui(Runnable task) { host.runOnUiThread(task); }
    private void notice(String text) { Toast.makeText(host, text, Toast.LENGTH_SHORT).show(); }
    private int dp(int value) { return Math.round(value * host.getResources().getDisplayMetrics().density); }
    private JSONObject get(String endpoint) throws Exception { return api.json("GET", endpoint, null); }
    private JSONObject getCommunityFeature(String endpoint, String feature) throws Exception {
        try {
            return get(endpoint);
        } catch (ChatApi.ApiError error) {
            if (error.status != 404) throw error;
            throw new ChatApi.ApiError(error.status, feature + "需要连接" + host.getString(R.string.app_name) + "服务端。");
        }
    }
    private void post(String endpoint) throws Exception { api.json("POST", endpoint, new JSONObject()); }

    private static final class Sheet {
        LinearLayout content;
        AlertDialog dialog;
    }
    private Sheet sheet(String title) {
        Sheet sheet = new Sheet();
        ScrollView scroll = new ScrollView(host);
        scroll.setBackgroundColor(BG);
        sheet.content = new LinearLayout(host);
        sheet.content.setOrientation(LinearLayout.VERTICAL);
        sheet.content.setBackgroundColor(BG);
        sheet.content.setPadding(dp(18), dp(12), dp(18), dp(14));
        scroll.addView(sheet.content);
        sheet.dialog = new AlertDialog.Builder(host).setTitle(title).setView(scroll)
                .setNegativeButton("关闭", null).create();
        return sheet;
    }
    private void label(Sheet sheet, String text) {
        TextView label = new TextView(host);
        label.setText(text);
        label.setTextColor(NAVY);
        label.setTextSize(14);
        label.setPadding(0, dp(10), 0, dp(4));
        sheet.content.addView(label);
    }
    private EditText field(Sheet sheet, String name, String text, int inputType) {
        label(sheet, name);
        EditText element = host.field("", inputType);
        element.setText(text);
        sheet.content.addView(element, new LinearLayout.LayoutParams(-1, -2));
        return element;
    }
    private CheckBox toggle(Sheet sheet, String name, boolean checked) {
        CheckBox box = new CheckBox(host);
        box.setText(name);
        box.setTextColor(INK);
        box.setChecked(checked);
        sheet.content.addView(box);
        return box;
    }
    private void button(Sheet sheet, String title, Runnable action) {
        Button button = settingsButton(title, false, action);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = dp(8);
        sheet.content.addView(button, params);
    }
    static void pick(MainActivity host, String type, int request) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(type);
        host.startActivityForResult(intent, request);
    }

    void settings() {
        async(() -> {
            JSONObject data = getCommunityFeature(WHALES + "/me", "鲸鱼与模型");
            ui(() -> showSettings(data));
        });
    }

    private LinearLayout settingsCard(Sheet sheet, String title, TextView status) {
        LinearLayout card = host.column();
        card.setBackground(host.glassCard(16));
        card.setPadding(dp(15), dp(15), dp(15), dp(15));
        LinearLayout.LayoutParams cardSize = new LinearLayout.LayoutParams(-1, -2);
        cardSize.topMargin = dp(12);
        sheet.content.addView(card, cardSize);
        LinearLayout header = host.row();
        header.addView(host.label(title, 18, INK, true), new LinearLayout.LayoutParams(0, -2, 1));
        if (status != null) {
            status.setPadding(dp(9), dp(4), dp(9), dp(4));
            status.setBackground(host.surface(0x3322607A, 9, 0x5564DFD1));
            header.addView(status);
        }
        card.addView(header);
        return card;
    }

    private void settingsLabel(LinearLayout card, String title, View input) {
        TextView label = host.label(title, 12, NAVY, true);
        label.setPadding(0, dp(12), 0, dp(6));
        input.setId(View.generateViewId());
        label.setLabelFor(input.getId());
        card.addView(label);
    }

    private EditText settingsInput(LinearLayout card, String title, String value, int kind) {
        EditText input = host.field("", kind);
        if ((kind & InputType.TYPE_TEXT_FLAG_MULTI_LINE) != 0) {
            input.setSingleLine(false);
            input.setMinLines(3);
            input.setMaxLines(5);
            input.setGravity(Gravity.TOP | Gravity.START);
        }
        input.setText(value);
        input.setBackground(host.surface(INPUT_BG, 11, LINE));
        settingsLabel(card, title, input);
        card.addView(input, new LinearLayout.LayoutParams(-1, -2));
        return input;
    }

    private Button settingsButton(String title, boolean primary, Runnable action) {
        Button button = new Button(host);
        button.setText(title);
        button.setAllCaps(false);
        button.setMinWidth(0);
        button.setMinHeight(dp(46));
        button.setPadding(dp(11), dp(8), dp(11), dp(8));
        button.setStateListAnimator(null);
        button.setTextColor(primary ? WHITE : INK);
        if (primary) host.pressPrimary(button, 12);
        else host.pressBackground(button, PALE, 12, LINE);
        button.setOnClickListener(view -> action.run());
        return button;
    }

    private void settingsActions(LinearLayout card, Button secondary, Button primary) {
        LinearLayout row = host.row();
        LinearLayout.LayoutParams secondarySize = new LinearLayout.LayoutParams(0, -2, 1);
        secondarySize.setMarginEnd(dp(8));
        row.addView(secondary, secondarySize);
        row.addView(primary, new LinearLayout.LayoutParams(0, -2, 1));
        LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(-1, -2);
        size.topMargin = dp(13);
        card.addView(row, size);
    }

    private static String modelServiceName(String endpoint) {
        if ("https://api.openai.com/v1/chat/completions".equals(endpoint)) return "OpenAI";
        if ("https://api.deepseek.com/chat/completions".equals(endpoint)) return "DeepSeek";
        return endpoint;
    }

    private void showSettings(JSONObject data) {
        Sheet sheet = sheet(null);
        sheet.content.setBackgroundColor(BG);
        sheet.content.setPadding(dp(12), dp(12), dp(12), dp(12));
        LinearLayout banner = host.row();
        banner.setPadding(dp(16), dp(12), dp(16), dp(12));
        android.graphics.drawable.GradientDrawable bannerBg = host.gradient(18, 0xD80E224A, 0xD8174A7A, 0xD81C7A96);
        bannerBg.setStroke(dp(1), 0x5598DCFF);
        banner.setBackground(bannerBg);
        ImageView icon = new ImageView(host);
        icon.setImageResource(R.drawable.whale_icon);
        icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams iconSize = new LinearLayout.LayoutParams(dp(38), dp(38));
        iconSize.setMarginEnd(dp(10));
        banner.addView(icon, iconSize);
        banner.addView(host.label("鲸鱼与模型", 22, WHITE, true));
        sheet.content.addView(banner);
        settingsActions(sheet.content, settingsButton("私聊设置", false, this::privateBehavior),
                settingsButton("群聊设置", false, () -> behavior(false)));
        LinearLayout.LayoutParams stickerBtnSize = new LinearLayout.LayoutParams(-1, -2);
        stickerBtnSize.topMargin = dp(8);
        sheet.content.addView(settingsButton("表情包管理", false, () -> stickers(false)), stickerBtnSize);
        JSONObject whale = data.optJSONObject("whale");
        JSONObject current = data.optJSONObject("connection");
        LinearLayout profile = settingsCard(sheet, "角色资料", null);
        EditText name = settingsInput(profile, "角色名称", whale == null ? "" : whale.optString("name"), InputType.TYPE_CLASS_TEXT);
        EditText persona = settingsInput(profile, "角色设定", whale == null ? "" : whale.optString("persona"),
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        final String[] avatar = {null};
        Button chooseAvatar = settingsButton("更换头像", false, () -> host.chooseWhaleAvatar(value -> {
            avatar[0] = value;
            notice("已选择头像，点击「保存资料」后生效。");
        }));
        Button saveWhale = settingsButton("保存资料", true, () -> {
            String nameValue = name.getText().toString();
            String personaValue = persona.getText().toString();
            String avatarValue = avatar[0];
            async(() -> {
                JSONObject changes = new JSONObject().put("name", nameValue).put("persona", personaValue);
                if (avatarValue != null) changes.put("avatar", avatarValue);
                api.json("PUT", WHALES + "/me", changes);
                ui(() -> {
                    if (avatar[0] == avatarValue) avatar[0] = null;
                    notice("角色资料已保存。");
                });
            });
        });
        settingsActions(profile, chooseAvatar, saveWhale);

        TextView status = host.label(current == null ? "待配置" : "已配置", 12, current == null ? 0xFFFFE0A3 : CYAN, true);
        LinearLayout connection = settingsCard(sheet, "模型连接", status);
        JSONArray endpoints = data.optJSONArray("endpoints");
        int presetCount = endpoints == null ? 0 : endpoints.length();
        int customIndex = data.optBoolean("allowCustomEndpoints") ? presetCount : -1;
        String[] values = new String[presetCount + (customIndex < 0 ? 0 : 1)];
        String[] services = new String[values.length];
        String savedEndpoint = current == null ? "" : current.optString("endpoint");
        int selection = -1;
        for (int i = 0; i < presetCount; i++) {
            values[i] = endpoints.optString(i);
            services[i] = modelServiceName(values[i]);
            if (values[i].equals(savedEndpoint)) selection = i;
        }
        if (customIndex >= 0) services[customIndex] = "自定义";
        boolean savedCustom = selection < 0 && customIndex >= 0 && !savedEndpoint.isEmpty();
        if (selection < 0) selection = savedCustom ? customIndex : 0;
        Spinner provider = new Spinner(host);
        provider.setMinimumHeight(dp(46));
        provider.setBackground(host.surface(INPUT_BG, 11, LINE));
        provider.setPadding(dp(8), 0, dp(8), 0);
        ArrayAdapter<String> adapter = new ArrayAdapter<>(host, android.R.layout.simple_spinner_item, services);
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        provider.setAdapter(adapter);
        if (values.length > 0) provider.setSelection(selection);
        settingsLabel(connection, "模型服务", provider);
        connection.addView(provider, new LinearLayout.LayoutParams(-1, -2));
        TextView presetAddress = host.label("", 12, SUB, false);
        connection.addView(presetAddress);
        LinearLayout customFields = host.column();
        EditText customEndpoint = settingsInput(customFields, "接口地址", savedCustom ? savedEndpoint : "",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        TextView addressHint = host.label("填入 HTTPS Base URL 或完整的 /chat/completions 地址。", 12, SUB, false);
        addressHint.setPadding(0, dp(5), 0, 0);
        customFields.addView(addressHint);
        connection.addView(customFields);
        java.util.function.IntConsumer showAddress = position -> {
            customFields.setVisibility(position == customIndex && customIndex >= 0 ? View.VISIBLE : View.GONE);
            boolean preset = position >= 0 && position < presetCount;
            presetAddress.setVisibility(preset ? View.VISIBLE : View.GONE);
            if (preset) presetAddress.setText(values[position]);
        };
        showAddress.accept(selection);
        EditText secret = settingsInput(connection, "API 密钥", "", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        Supplier<String> selectedAddress = () -> {
            int position = provider.getSelectedItemPosition();
            if (position == customIndex && customIndex >= 0) return customEndpoint.getText().toString().trim();
            return position >= 0 && position < presetCount ? values[position] : "";
        };
        ModelPicker models = new ModelPicker(sheet, connection, secret, status, selectedAddress, current,
                data.optBoolean("supportsReasoningEffort"));
        int[] shownProvider = {provider.getSelectedItemPosition()};
        provider.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            public void onItemSelected(AdapterView<?> parent, View view, int position, long id) {
                showAddress.accept(position);
                if (shownProvider[0] != position) {
                    shownProvider[0] = position;
                    models.changeAddress();
                }
            }
            public void onNothingSelected(AdapterView<?> parent) {
                if (shownProvider[0] != -1) {
                    shownProvider[0] = -1;
                    showAddress.accept(-1);
                    models.changeAddress();
                }
            }
        });
        watchText(customEndpoint, models::changeAddress);
        sheet.dialog.show();
        if (models.canReuseKey()) models.load();
    }

    void privateBehavior() {
        behavior(true);
    }

    private void behavior(boolean privateChat) {
        String path = WHALES + (privateChat ? "/behavior/private" : "/behavior");
        String caption = privateChat ? "私聊设置" : "群聊设置";
        async(() -> {
            JSONObject options = getCommunityFeature(path, caption).getJSONObject("options");
            ui(() -> showBehavior(options, privateChat, path, caption));
        });
    }

    private void showBehavior(JSONObject options, boolean privateChat, String path, String caption) {
        Sheet sheet = sheet(caption);
        sheet.content.setBackgroundColor(BG);
        label(sheet, privateChat ? "适用于「我的鲸鱼」私聊。" : "适用于鲸鱼加入的群聊。");
        Map<String, EditText> numbers = new LinkedHashMap<>();
        Map<String, CheckBox> checks = new LinkedHashMap<>();
        boolean supportsStyle = options.has("replyStyle");
        String[] styles = {"natural", "lively", "persona"};
        Spinner style = new Spinner(host), amount = new Spinner(host);
        if (supportsStyle) {
            LinearLayout chat = settingsCard(sheet, "聊天风格", null);
            style.setBackground(host.surface(INPUT_BG, 11, LINE));
            style.setPadding(dp(8), 0, dp(8), 0);
            amount.setBackground(host.surface(INPUT_BG, 11, LINE));
            amount.setPadding(dp(8), 0, dp(8), 0);
            style.setAdapter(new ArrayAdapter<>(host, android.R.layout.simple_spinner_dropdown_item,
                    new String[]{"自然交流", "活泼爱聊", "贴合角色设定"}));
            for (int i = 0; i < styles.length; i++) if (styles[i].equals(options.optString("replyStyle"))) style.setSelection(i);
            amount.setAdapter(new ArrayAdapter<>(host, android.R.layout.simple_spinner_dropdown_item,
                    new String[]{"简短", "适中", "健谈"}));
            amount.setSelection(options.optInt("talkLevel", 1));
            settingsLabel(chat, "回复风格", style);
            chat.addView(style, new LinearLayout.LayoutParams(-1, dp(48)));
            settingsLabel(chat, "回复篇幅", amount);
            chat.addView(amount, new LinearLayout.LayoutParams(-1, dp(48)));
            behaviorNumber(chat, numbers, options, "minBubbles", "每轮最少气泡（1～5）");
            behaviorNumber(chat, numbers, options, "maxBubbles", "每轮最多气泡（1～5）");
            behaviorNumber(chat, numbers, options, "typingSpeed", "打字速度（每秒 1～20 字）");
            if (privateChat) {
                behaviorCheck(chat, checks, options, "mergeMessages", "智能等待，合并连续消息");
                chat.addView(host.label("停笔后通常等 2～4 秒，最多等 15 秒。不会上传草稿。", 12, SUB, false));
            }
        }
        LinearLayout wake = settingsCard(sheet, privateChat && supportsStyle ? "回复频率与唤醒" : "潜水与唤醒", null);
        if (!privateChat || !supportsStyle) {
            behaviorNumber(wake, numbers, options, "diveMinSeconds", "最短潜水时长（秒）");
            behaviorNumber(wake, numbers, options, "diveMaxSeconds", "最长潜水时长（秒）");
        }
        behaviorNumber(wake, numbers, options, "minWakesPerMinute", "每分钟最少唤醒");
        behaviorNumber(wake, numbers, options, "maxWakesPerMinute", privateChat && supportsStyle ? "每分钟最多回复（轮）" : "每分钟最多唤醒");
        wake.addView(host.label("最低次数只在有可接的话题时生效。关键词优先唤醒，并计入上限。", 12, SUB, false));
        if (!privateChat) {
            behaviorCheck(wake, checks, options, "wakeOnMention", "被 @ 时唤醒");
            behaviorCheck(wake, checks, options, "wakeOnName", "被叫到名字时唤醒");
            behaviorCheck(wake, checks, options, "wakeOnQuote", "被引用时唤醒");
        }
        JSONArray savedWords = options.optJSONArray("wakeKeywords");
        List<String> words = new ArrayList<>();
        for (int i = 0; savedWords != null && i < savedWords.length(); i++) words.add(savedWords.optString(i));
        EditText keywords = settingsInput(wake, "唤醒关键词（用逗号或换行分隔）", String.join("，", words),
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);

        LinearLayout talking = settingsCard(sheet, "主动发言与接话", null);
        behaviorCheck(talking, checks, options, "proactive", "冷场时主动发消息");
        behaviorNumber(talking, numbers, options, "quietSeconds", "静默等待时长（秒）");
        behaviorNumber(talking, numbers, options, "proactiveProbability", "主动发言概率（%）");
        behaviorNumber(talking, numbers, options, "replyProbability", "普通消息接话概率（%）");
        if (privateChat) talking.addView(host.label(supportsStyle ? "100% 会回复每轮私聊；超过每分钟上限时自动排队，上限填 0 可暂停回复。" : "旧服务端仍按潜水和唤醒规则处理消息。", 12, SUB, false));

        LinearLayout identity = settingsCard(sheet, "称呼与身份识别", null);
        EditText email = settingsInput(identity, "你的登录邮箱", options.optString("ownerEmail"),
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        EditText title = settingsInput(identity, "希望它怎么称呼你", options.optString("ownerTitle"), InputType.TYPE_CLASS_TEXT);
        LinearLayout media = settingsCard(sheet, "表情包", null);
        behaviorCheck(media, checks, options, "autoSaveStickers", "自动收藏和标注表情包");
        behaviorCheck(media, checks, options, "autoSendStickers", "在合适的话题中发送收藏的表情包");
        if (privateChat) media.addView(settingsButton("管理私聊表情包", false, () -> stickers(true)));
        sheet.content.addView(settingsButton("保存" + caption, true, () -> {
            JSONObject body = new JSONObject();
            try {
                for (Map.Entry<String, EditText> field : numbers.entrySet()) {
                    int number = Integer.parseInt(field.getValue().getText().toString().trim());
                    if (number < 0) throw new NumberFormatException();
                    body.put(field.getKey(), number);
                }
                if (supportsStyle) {
                    body.put("replyStyle", styles[style.getSelectedItemPosition()]);
                    body.put("talkLevel", amount.getSelectedItemPosition());
                    if (body.getInt("minBubbles") < 1 || body.getInt("maxBubbles") > 5
                            || body.getInt("minBubbles") > body.getInt("maxBubbles")) {
                        notice("每轮气泡数应在 1～5 之间，最少不能大于最多。");
                        return;
                    }
                    if (body.getInt("typingSpeed") < 1 || body.getInt("typingSpeed") > 20) {
                        notice("打字速度请填写每秒 1～20 字。");
                        return;
                    }
                }
                for (Map.Entry<String, CheckBox> field : checks.entrySet()) body.put(field.getKey(), field.getValue().isChecked());
                JSONArray rules = new JSONArray();
                for (String value : keywords.getText().toString().split("[,，\\r\\n]+"))
                    if (!value.trim().isEmpty()) rules.put(value.trim());
                body.put("wakeKeywords", rules).put("ownerEmail", email.getText().toString().trim())
                        .put("ownerTitle", title.getText().toString().trim());
            } catch (NumberFormatException | JSONException invalid) {
                notice("时长、次数和概率请填写非负整数。");
                return;
            }
            async(() -> {
                api.json("PUT", path, body);
                ui(() -> notice("设置已保存。"));
            });
        }));
        sheet.dialog.show();
    }

    private void behaviorNumber(LinearLayout card, Map<String, EditText> inputs, JSONObject saved, String key, String caption) {
        inputs.put(key, settingsInput(card, caption, saved.optString(key), InputType.TYPE_CLASS_NUMBER));
    }

    private void behaviorCheck(LinearLayout card, Map<String, CheckBox> inputs, JSONObject saved, String key, String caption) {
        CheckBox input = new CheckBox(host);
        input.setText(caption);
        input.setTextColor(INK);
        input.setChecked(saved.optBoolean(key));
        card.addView(input);
        inputs.put(key, input);
    }

    private void stickers(boolean privateChat) {
        String endpoint = WHALES + (privateChat ? "/stickers?scope=private" : "/stickers");
        String caption = privateChat ? "私聊表情包管理" : "表情包管理";
        async(() -> {
            JSONObject page = getCommunityFeature(endpoint, caption);
            ui(() -> {
                Sheet sheet = sheet(caption);
                sheet.content.setBackgroundColor(BG);
                appendStickers(sheet, page, endpoint);
                sheet.dialog.show();
            });
        });
    }

    private void appendStickers(Sheet sheet, JSONObject page, String endpoint) {
        JSONArray entries = page.optJSONArray("stickers");
        if (entries == null || entries.length() == 0) label(sheet, "还没有收藏的表情包。");
        for (int i = 0; entries != null && i < entries.length(); i++) {
            JSONObject item = entries.optJSONObject(i);
            if (item == null) continue;
            long id = item.optLong("id");
            String path = item.optString("url");
            LinearLayout card = settingsCard(sheet, item.optString("scope"), null);
            EditText tag = settingsInput(card, "标注内容", item.optString("label"), InputType.TYPE_CLASS_TEXT);
            ImageView preview = new ImageView(host);
            preview.setVisibility(View.GONE);
            preview.setAdjustViewBounds(true);
            preview.setMaxHeight(dp(160));
            card.addView(preview);
            Button show = settingsButton("预览", false, () -> async(() -> {
                if (!path.equals("/api/attachments/whale-stickers/" + id)) return;
                ChatApi.Attachment attachment = new ChatApi.Attachment(new JSONObject().put("url", path)
                        .put("kind", "image").put("status", "available"));
                File file = api.download(attachment, host.getCacheDir());
                Bitmap bitmap;
                try {
                    BitmapFactory.Options details = new BitmapFactory.Options();
                    details.inJustDecodeBounds = true;
                    BitmapFactory.decodeFile(file.getAbsolutePath(), details);
                    details.inJustDecodeBounds = false;
                    details.inSampleSize = 1;
                    while (Math.max(details.outWidth, details.outHeight) / details.inSampleSize > 768) details.inSampleSize *= 2;
                    bitmap = BitmapFactory.decodeFile(file.getAbsolutePath(), details);
                } finally { file.delete(); }
                if (bitmap == null) throw new java.io.IOException("暂时无法预览表情包。");
                ui(() -> { preview.setImageBitmap(bitmap); preview.setVisibility(View.VISIBLE); });
            }));
            Button save = settingsButton("保存标注", true, () -> {
                String text = tag.getText().toString().trim();
                async(() -> {
                    api.json("PUT", WHALES + "/stickers/" + id, new JSONObject().put("label", text));
                    ui(() -> notice("标注已保存。"));
                });
            });
            settingsActions(card, show, save);
            card.addView(settingsButton("移除收藏", false, () -> async(() -> {
                api.json("DELETE", WHALES + "/stickers/" + id, new JSONObject());
                ui(() -> sheet.content.removeView(card));
            })));
        }
        if (page.optLong("next") > 0) {
            Button more = settingsButton("加载更多", false, () -> { });
            more.setOnClickListener(view -> async(() -> {
                JSONObject next = get(endpoint + (endpoint.contains("?") ? "&before=" : "?before=") + page.optLong("next"));
                ui(() -> { sheet.content.removeView(more); appendStickers(sheet, next, endpoint); });
            }));
            sheet.content.addView(more);
        }
    }

    void spending() {
        async(() -> {
            JSONObject report = getCommunityFeature(WHALES + "/spending", "用量与花费");
            ui(() -> showSpending(report));
        });
    }

    private void showSpending(JSONObject report) {
        Sheet sheet = sheet("用量与花费");
        sheet.content.setBackgroundColor(BG);
        label(sheet, "按模型返回的用量估算，包含聊天、主动回复和连接测试。今日按北京时间划分。");
        if (!report.isNull("usdToCny"))
            label(sheet, "以人民币显示。美元记录按 1 美元 ≈ " + report.optString("usdToCny") + " 元折算。");
        addSpendingSummary(sheet, "今日", report.optJSONObject("today"));
        addSpendingSummary(sheet, "近 7 天", report.optJSONObject("week"));
        addSpendingSummary(sheet, "累计", report.optJSONObject("total"));
        JSONArray models = report.optJSONArray("byModel");
        if (models != null && models.length() > 0) {
            LinearLayout breakdown = settingsCard(sheet, "近 7 天各模型", null);
            for (int i = 0; i < models.length(); i++) {
                JSONObject model = models.optJSONObject(i);
                if (model != null) breakdown.addView(host.label(String.format(Locale.CHINA, "%s · %,d 次 · %,d 输入 / %,d 输出",
                        model.optString("model"), model.optLong("calls"), model.optLong("input"), model.optLong("output")), 13, INK, false));
            }
        }
        if (!report.isNull("currentModel")) sheet.content.addView(settingsButton("当前模型单价", false, () -> editRates(sheet, report)));
        sheet.dialog.show();
    }

    private void addSpendingSummary(Sheet sheet, String title, JSONObject usage) {
        if (usage == null) return;
        LinearLayout card = settingsCard(sheet, title, null);
        JSONArray costs = usage.optJSONArray("costs");
        List<String> amounts = new ArrayList<>();
        for (int i = 0; costs != null && i < costs.length(); i++) {
            JSONObject cost = costs.optJSONObject(i);
            if (cost != null) {
                String currency = cost.optString("currency");
                amounts.add(String.format(Locale.ROOT, "%s%.6f", "CNY".equals(currency) ? "¥" : currency + " ", cost.optDouble("amount")));
            }
        }
        long calls = usage.optLong("calls");
        card.addView(host.label(amounts.isEmpty() ? (calls == 0 ? "尚无调用记录" : "尚无可估算金额") : String.join(" / ", amounts), 20, CYAN, true));
        card.addView(host.label(String.format(Locale.CHINA, "%,d 次调用 · 输入 %,d（缓存 %,d）· 输出 %,d", calls,
                usage.optLong("input"), usage.optLong("cached"), usage.optLong("output")), 12, INK, false));
        if (usage.optLong("unpriced") > 0 || usage.optLong("missingUsage") > 0)
            card.addView(host.label(String.format(Locale.CHINA, "%,d 次没有单价，%,d 次未收到完整用量。",
                    usage.optLong("unpriced"), usage.optLong("missingUsage")), 12, SUB, false));
    }

    private void editRates(Sheet previous, JSONObject report) {
        Sheet sheet = sheet("当前模型单价（每百万 Token）");
        JSONObject rates = report.optJSONObject("rates");
        label(sheet, report.optString("currentModel") + (rates == null ? " · 未配置单价" :
                " · " + ("standard".equals(rates.optString("source")) ? "使用官方高峰单价估算" : "使用自定义单价估算")));
        Spinner currency = new Spinner(host);
        currency.setMinimumHeight(dp(46));
        currency.setBackground(host.surface(INPUT_BG, 11, LINE));
        currency.setPadding(dp(8), 0, dp(8), 0);
        ArrayAdapter<String> currencies = new ArrayAdapter<>(host, android.R.layout.simple_spinner_dropdown_item,
                new String[]{"人民币（CNY）", "美元（USD）"});
        currency.setAdapter(currencies);
        currency.setSelection(rates != null && "USD".equals(rates.optString("currency")) ? 1 : 0);
        label(sheet, "报价币种");
        sheet.content.addView(currency);
        int number = InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL;
        EditText input = field(sheet, "输入单价", rates == null ? "" : rates.optString("input"), number);
        EditText cached = field(sheet, "缓存命中单价", rates == null ? "" : rates.optString("cached"), number);
        EditText output = field(sheet, "输出单价", rates == null ? "" : rates.optString("output"), number);
        sheet.content.addView(settingsButton("保存单价", true, () -> {
            JSONObject data = new JSONObject();
            try {
                data.put("model", report.optString("currentModel")).put("endpoint", report.optString("currentEndpoint"))
                        .put("currency", currency.getSelectedItemPosition() == 1 ? "USD" : "CNY")
                        .put("input", Double.parseDouble(input.getText().toString()))
                        .put("cached", Double.parseDouble(cached.getText().toString())).put("output", Double.parseDouble(output.getText().toString()));
            } catch (JSONException | NumberFormatException invalid) { notice("请填写有效的单价。"); return; }
            async(() -> {
                JSONObject revised = api.json("PUT", WHALES + "/spending/rates", data);
                ui(() -> { sheet.dialog.dismiss(); previous.dialog.dismiss(); showSpending(revised); });
            });
        }));
        sheet.dialog.show();
    }
    private void watchText(EditText input, Runnable changed) {
        input.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence text, int start, int count, int after) { }
            public void onTextChanged(CharSequence text, int start, int before, int count) { }
            public void afterTextChanged(Editable text) { changed.run(); }
        });
    }

    private static final class ModelChoice {
        final String id;
        final String name;
        ModelChoice(String id, String name) { this.id = id; this.name = name; }
        @Override public String toString() { return name.isEmpty() || name.equals(id) ? id : name + " · " + id; }
    }

    private enum ReasoningEffort {
        DEFAULT("default", "默认"), NONE("none", "关闭"), MINIMAL("minimal", "极低"), LOW("low", "低"),
        MEDIUM("medium", "中"), HIGH("high", "高"), XHIGH("xhigh", "很高"), MAX("max", "最高");

        final String id;
        final String label;

        ReasoningEffort(String id, String label) {
            this.id = id;
            this.label = label;
        }

        @Override public String toString() { return label; }
    }

    private final class ModelPicker {
        final Sheet sheet;
        final EditText secret;
        final Supplier<String> address;
        final TextView status;
        final TextView keyHint;
        final TextView feedback;
        final Spinner picker;
        final Spinner effort;
        final Button fetch;
        final Button test;
        final Button save;
        final Button remove;
        String savedEndpoint;
        String savedAddress;
        String savedId;
        String enteredKeyAddress = "";
        boolean clearingKey;
        boolean loading;
        boolean loaded;
        boolean saving;
        int revision;

        ModelPicker(Sheet sheet, LinearLayout card, EditText secret, TextView status, Supplier<String> address, JSONObject current,
                boolean supportsReasoningEffort) {
            this.sheet = sheet;
            this.secret = secret;
            this.status = status;
            this.address = address;
            savedEndpoint = current == null ? "" : current.optString("endpoint");
            savedAddress = savedEndpoint;
            savedId = current == null ? "" : current.optString("model");
            keyHint = host.label("", 12, SUB, false);
            keyHint.setPadding(0, dp(5), 0, dp(5));
            card.addView(keyHint);
            fetch = settingsButton("获取模型列表", false, this::load);
            card.addView(fetch, new LinearLayout.LayoutParams(-2, -2));
            picker = new Spinner(host);
            picker.setMinimumHeight(dp(46));
            picker.setBackground(host.surface(INPUT_BG, 11, LINE));
            picker.setPadding(dp(8), 0, dp(8), 0);
            settingsLabel(card, "选择模型", picker);
            card.addView(picker, new LinearLayout.LayoutParams(-1, -2));
            effort = new Spinner(host);
            effort.setMinimumHeight(dp(46));
            effort.setBackground(host.surface(INPUT_BG, 11, LINE));
            effort.setPadding(dp(8), 0, dp(8), 0);
            ReasoningEffort[] efforts = ReasoningEffort.values();
            ArrayAdapter<ReasoningEffort> effortAdapter = new ArrayAdapter<>(host, android.R.layout.simple_spinner_item, efforts);
            effortAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
            effort.setAdapter(effortAdapter);
            String savedEffort = current == null ? "default" : current.optString("reasoningEffort", "default");
            for (int i = 0; i < efforts.length; i++) {
                if (efforts[i].id.equals(savedEffort)) { effort.setSelection(i); break; }
            }
            effort.setEnabled(supportsReasoningEffort);
            settingsLabel(card, "思考强度", effort);
            card.addView(effort, new LinearLayout.LayoutParams(-1, -2));
            card.addView(host.label(supportsReasoningEffort ? "可用档位取决于所选模型，可先测试。" : "请更新社区版服务端以选择思考强度。",
                    12, SUB, false));
            test = settingsButton("测试模型", false, () -> useModel(true));
            save = settingsButton("保存模型设置", true, () -> useModel(false));
            settingsActions(card, test, save);
            feedback = host.label("", 12, SUB, false);
            feedback.setPadding(0, dp(5), 0, 0);
            card.addView(feedback);
            remove = settingsButton("移除模型配置", false, () -> async(() -> {
                api.json("DELETE", WHALES + "/model", null);
                ui(sheet.dialog::dismiss);
            }));
            remove.setVisibility(current == null ? View.GONE : View.VISIBLE);
            card.addView(remove, new LinearLayout.LayoutParams(-2, -2));
            picker.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
                public void onItemSelected(AdapterView<?> parent, View view, int position, long id) { updateButtons(); }
                public void onNothingSelected(AdapterView<?> parent) { updateButtons(); }
            });
            watchText(secret, () -> {
                if (clearingKey) return;
                enteredKeyAddress = address.get();
                reset();
            });
            secret.setOnFocusChangeListener((view, focused) -> { if (!focused && !loaded) load(); });
            reset();
        }

        boolean canReuseKey() {
            String current = address.get();
            return !savedEndpoint.isEmpty() && (current.equals(savedEndpoint) || current.equals(savedAddress));
        }

        private boolean hasKey() {
            return !address.get().isEmpty() && (canReuseKey() || !enteredKey().trim().isEmpty());
        }

        private String enteredKey() { return address.get().equals(enteredKeyAddress) ? secret.getText().toString() : ""; }

        private ModelChoice selected() { return (ModelChoice) picker.getSelectedItem(); }

        private void updateButtons() {
            boolean available = hasKey() && !loading && !saving;
            fetch.setEnabled(available);
            boolean hasModel = selected() != null && !selected().id.isEmpty();
            test.setEnabled(available && hasModel);
            save.setEnabled(available && hasModel);
            remove.setEnabled(!saving);
        }

        private void setOptions(List<ModelChoice> items, String selectedId) {
            List<ModelChoice> choices = new ArrayList<>();
            choices.add(new ModelChoice("", "请选择模型"));
            choices.addAll(items);
            ArrayAdapter<ModelChoice> adapter = new ArrayAdapter<>(host, android.R.layout.simple_spinner_item, choices);
            adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
            picker.setAdapter(adapter);
            for (int i = 1; i < choices.size(); i++) {
                if (choices.get(i).id.equals(selectedId)) { picker.setSelection(i); break; }
            }
            updateButtons();
        }

        private void reset() {
            revision++;
            loading = loaded = false;
            feedback.setText("");
            keyHint.setText(canReuseKey() ? "可以使用已保存的密钥，留空即可。" : "填好密钥后，离开输入框即可获取列表。");
            List<ModelChoice> initial = new ArrayList<>();
            if (canReuseKey() && enteredKey().trim().isEmpty() && !savedId.isEmpty())
                initial.add(new ModelChoice(savedId, ""));
            setOptions(initial, savedId);
        }

        void changeAddress() {
            enteredKeyAddress = "";
            clearingKey = true;
            secret.setText("");
            clearingKey = false;
            reset();
        }

        void load() {
            if (!fetch.isEnabled() || !sheet.dialog.isShowing()) return;
            int request = revision;
            String endpoint = address.get();
            String key = enteredKey();
            String selectedId = selected() == null ? "" : selected().id;
            loading = true;
            feedback.setText("正在获取模型列表…");
            updateButtons();
            async(() -> {
                try {
                    JSONArray data = api.json("POST", WHALES + "/models",
                            new JSONObject().put("endpoint", endpoint).put("apiKey", key)).getJSONArray("models");
                    List<ModelChoice> choices = new ArrayList<>();
                    for (int i = 0; i < data.length(); i++) {
                        JSONObject option = data.getJSONObject(i);
                        choices.add(new ModelChoice(option.getString("id"), option.optString("name")));
                    }
                    ui(() -> {
                        if (!sheet.dialog.isShowing() || request != revision) return;
                        loading = false;
                        loaded = true;
                        setOptions(choices, selectedId);
                        feedback.setText(choices.isEmpty() ? "服务商没有返回可选模型。" : "已获取 " + choices.size() + " 个模型。");
                    });
                } catch (Exception error) {
                    ui(() -> {
                        if (!sheet.dialog.isShowing() || request != revision) return;
                        loading = false;
                        updateButtons();
                        feedback.setText(error instanceof ChatApi.ApiError ? error.getMessage() : "无法获取模型列表，请检查连接后重试。");
                    });
                }
            });
        }

        private void useModel(boolean testOnly) {
            ModelChoice option = selected();
            if (option == null || option.id.isEmpty() || saving) return;
            String endpoint = address.get();
            String key = enteredKey();
            ReasoningEffort selectedEffort = (ReasoningEffort) effort.getSelectedItem();
            int request = revision;
            saving = true;
            updateButtons();
            async(() -> {
                try {
                    JSONObject result = api.json(testOnly ? "POST" : "PUT", WHALES + (testOnly ? "/model/test" : "/model"),
                            new JSONObject().put("endpoint", endpoint).put("model", option.id).put("apiKey", key)
                                    .put("reasoningEffort", selectedEffort == null ? "default" : selectedEffort.id));
                    ui(() -> {
                        if (!sheet.dialog.isShowing()) return;
                        if (!testOnly) {
                            JSONObject configured = result.optJSONObject("connection");
                            savedEndpoint = configured == null ? endpoint : configured.optString("endpoint", endpoint);
                            savedAddress = endpoint;
                            savedId = option.id;
                            status.setText("已配置");
                            remove.setVisibility(View.VISIBLE);
                            if (request == revision) {
                                clearingKey = true;
                                secret.setText("");
                                clearingKey = false;
                                keyHint.setText("可以使用已保存的密钥，留空即可。");
                            }
                        }
                        if (request == revision) feedback.setText(testOnly ? "模型连接成功。" : "模型设置已保存。");
                    });
                } finally {
                    ui(() -> { saving = false; updateButtons(); });
                }
            });
        }
    }

    void invitations() {
        async(() -> {
            JSONArray invites = getCommunityFeature(WHALES + "/invitations", "鲸鱼进群").getJSONArray("invitations");
            ui(() -> {
                Sheet sheet = sheet("鲸鱼进群");
                if (invites.length() == 0) label(sheet, "目前没有待处理的进群邀请或申请。");
                for (int i = 0; i < invites.length(); i++) {
                    JSONObject item = invites.optJSONObject(i);
                    String url = WHALES + "/invitations/" + item.optLong("id");
                    boolean respond = item.optInt("canRespond") == 1;
                    LinearLayout card = settingsCard(sheet, item.optString("whaleName") + " → " + item.optString("groupName"), null);
                    Button decline = settingsButton(respond ? "拒绝" : "撤回邀请", false,
                            () -> after(sheet, () -> post(url + "/decline"), this::invitations));
                    decline.setTextColor(0xFFFFB0BE);
                    if (respond) {
                        Button accept = settingsButton("同意加入", true,
                                () -> after(sheet, () -> post(url + "/accept"), this::invitations));
                        settingsActions(card, decline, accept);
                    } else {
                        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
                        params.topMargin = dp(10);
                        card.addView(decline, params);
                    }
                }
                sheet.dialog.show();
            });
        });
    }
    private void after(Sheet sheet, Task task, Runnable then) {
        async(() -> {
            task.run();
            ui(() -> { sheet.dialog.dismiss(); then.run(); });
        });
    }

    void group(long groupId) {
        async(() -> {
            String endpoint = "/api/groups/" + groupId + "/whales";
            JSONObject data = get(endpoint);
            ui(() -> showGroup(data, endpoint, groupId));
        });
    }
    private void showGroup(JSONObject data, String endpoint, long groupId) {
        Sheet sheet = sheet("群里的鲸鱼");
        JSONArray whales = data.optJSONArray("whales");
        JSONArray available = data.optJSONArray("available");
        boolean owner = data.optBoolean("groupOwner");
        java.util.HashSet<Long> joined = new java.util.HashSet<>();
        for (int i = 0; whales != null && i < whales.length(); i++) {
            JSONObject whale = whales.optJSONObject(i);
            long id = whale.optLong("id");
            joined.add(id);
            String name = whale.optString("name");
            boolean owned = whale.optBoolean("owned");
            LinearLayout card = settingsCard(sheet, name + " · #" + id, null);
            Button mention = settingsButton("@" + name, true, () -> {
                sheet.dialog.dismiss();
                if (composer != null) composer.getText().insert(Math.max(0, composer.getSelectionStart()), " @" + id + " ");
            });
            Button nest = settingsButton("看看小窝", false, () -> { sheet.dialog.dismiss(); openNest(id, groupId, owned); });
            settingsActions(card, nest, mention);
            if (owned) {
                LinearLayout.LayoutParams wakeSlot = new LinearLayout.LayoutParams(-1, -2);
                wakeSlot.topMargin = dp(8);
                card.addView(settingsButton("设置唤醒", false, () -> wake(endpoint + "/" + id + "/wake", whale.optJSONObject("wake"))), wakeSlot);
            }
            if (owned || owner) {
                Button remove = settingsButton("从群里移除 " + name, false, () ->
                        after(sheet, () -> api.json("DELETE", endpoint + "/" + id, null), () -> group(groupId)));
                remove.setTextColor(0xFFFFB0BE);
                LinearLayout.LayoutParams removeSlot = new LinearLayout.LayoutParams(-1, -2);
                removeSlot.topMargin = dp(8);
                card.addView(remove, removeSlot);
            }
        }
        if (owner) {
            for (int i = 0; available != null && i < available.length(); i++) {
                JSONObject target = available.optJSONObject(i);
                long id = target.optLong("id");
                if (!joined.contains(id)) button(sheet, "邀请 " + target.optString("name") + " · " + target.optString("ownerName"),
                        () -> after(sheet, () -> post(endpoint + "/" + id), () -> notice("申请已提交。")));
            }
        } else {
            long id = data.optLong("ownWhale");
            if (id > 0 && !joined.contains(id)) button(sheet, "申请让我的鲸鱼加入",
                    () -> after(sheet, () -> post(endpoint + "/" + id), () -> notice("申请已提交。")));
        }
        if (sheet.content.getChildCount() == 0) label(sheet, "群里还没有小鲸鱼。");
        sheet.dialog.show();
    }
    private static String joined(JSONArray values) {
        if (values == null) return "";
        StringBuilder joined = new StringBuilder();
        for (int i = 0; i < values.length(); i++) {
            if (i > 0) joined.append(", ");
            joined.append(values.optString(i));
        }
        return joined.toString();
    }
    private static JSONArray split(String value, boolean ids) throws Exception {
        JSONArray result = new JSONArray();
        for (String part : value.split("[,，]")) {
            String item = part.trim();
            if (item.isEmpty()) continue;
            if (ids) result.put(Long.parseLong(item));
            else result.put(item);
        }
        return result;
    }
    private void wake(String endpoint, JSONObject wake) {
        if (wake == null) return;
        Sheet sheet = sheet("群聊唤醒");
        CheckBox active = toggle(sheet, "活跃模式（关闭后进入潜水）", wake.optBoolean("active"));
        CheckBox mention = toggle(sheet, "@ 唤醒", wake.optBoolean("mention"));
        CheckBox name = toggle(sheet, "点名唤醒", wake.optBoolean("name"));
        CheckBox quote = toggle(sheet, "引用唤醒", wake.optBoolean("quote"));
        EditText keywords = field(sheet, "关键词（逗号分隔）", joined(wake.optJSONArray("keywords")), InputType.TYPE_CLASS_TEXT);
        EditText speakers = field(sheet, "指定群成员编号（逗号分隔）", joined(wake.optJSONArray("speakers")), InputType.TYPE_CLASS_TEXT);
        EditText sample = field(sheet, "普通消息抽样百分比", wake.optString("sample"), InputType.TYPE_CLASS_NUMBER);
        EditText cooldown = field(sheet, "抽样冷却秒数", wake.optString("cooldownSeconds"), InputType.TYPE_CLASS_NUMBER);
        EditText warmup = field(sheet, "暖场最短静默分钟数（0 为关闭）", wake.optString("warmupMinutes"), InputType.TYPE_CLASS_NUMBER);
        button(sheet, "保存群聊唤醒", () -> {
            try {
                JSONObject body = new JSONObject().put("active", active.isChecked()).put("mention", mention.isChecked())
                        .put("name", name.isChecked()).put("quote", quote.isChecked())
                        .put("keywords", split(keywords.getText().toString(), false))
                        .put("speakers", split(speakers.getText().toString(), true))
                        .put("sample", Integer.parseInt(sample.getText().toString()))
                        .put("cooldownSeconds", Integer.parseInt(cooldown.getText().toString()))
                        .put("warmupMinutes", Integer.parseInt(warmup.getText().toString()));
                after(sheet, () -> api.json("PUT", endpoint, body), () -> notice("唤醒设置已保存。"));
            } catch (Exception error) { notice("请填写有效的数字。"); }
        });
        sheet.dialog.show();
    }
    void ownNest() {
        async(() -> {
            JSONObject whale;
            try {
                whale = get(WHALES + "/me").optJSONObject("whale");
            } catch (ChatApi.ApiError error) {
                if (error.status != 404 || !(api.nestPresence().opt("qqBusy") instanceof Boolean)) throw error;
                ui(() -> host.openPersonalNest(api));
                return;
            }
            if (whale == null) ui(this::settings);
            else openNest(whale.optLong("id"), 0, true);
        });
    }
    private void openNest(long whaleId, long groupId, boolean owned) {
        async(() -> {
            JSONObject nest = get(WHALES + "/" + whaleId + "/nest?group=" + groupId);
            ui(() -> host.openCommunityNest(whaleId, groupId, nest, owned));
        });
    }
}
