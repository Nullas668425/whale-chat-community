package cn.whalechat.community;

import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.ArrayAdapter;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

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
    private void post(String endpoint) throws Exception { api.json("POST", endpoint, new JSONObject()); }

    private static final class Sheet {
        LinearLayout content;
        AlertDialog dialog;
    }
    private Sheet sheet(String title) {
        Sheet sheet = new Sheet();
        ScrollView scroll = new ScrollView(host);
        sheet.content = new LinearLayout(host);
        sheet.content.setOrientation(LinearLayout.VERTICAL);
        sheet.content.setPadding(dp(20), dp(10), dp(20), dp(12));
        scroll.addView(sheet.content);
        sheet.dialog = new AlertDialog.Builder(host).setTitle(title).setView(scroll)
                .setNegativeButton("关闭", null).create();
        return sheet;
    }
    private void label(Sheet sheet, String text) {
        TextView label = new TextView(host);
        label.setText(text);
        label.setTextSize(15);
        label.setPadding(0, dp(10), 0, dp(3));
        sheet.content.addView(label);
    }
    private EditText field(Sheet sheet, String name, String text, int inputType) {
        label(sheet, name);
        EditText element = new EditText(host);
        element.setInputType(inputType);
        element.setText(text);
        sheet.content.addView(element);
        return element;
    }
    private CheckBox toggle(Sheet sheet, String name, boolean checked) {
        CheckBox box = new CheckBox(host);
        box.setText(name);
        box.setChecked(checked);
        sheet.content.addView(box);
        return box;
    }
    private void button(Sheet sheet, String title, Runnable action) {
        Button button = new Button(host);
        button.setText(title);
        button.setOnClickListener(view -> action.run());
        sheet.content.addView(button, new LinearLayout.LayoutParams(-1, -2));
    }
    static void pick(MainActivity host, String type, int request) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(type);
        host.startActivityForResult(intent, request);
    }

    void settings() {
        async(() -> {
            JSONObject data = get(WHALES + "/me");
            ui(() -> showSettings(data));
        });
    }
    private void showSettings(JSONObject data) {
        Sheet sheet = sheet("养鱼设置");
        JSONObject whale = data.optJSONObject("whale");
        JSONObject current = data.optJSONObject("connection");
        EditText name = field(sheet, "鲸鱼名", whale == null ? "" : whale.optString("name"), InputType.TYPE_CLASS_TEXT);
        EditText persona = field(sheet, "角色设定", whale == null ? "" : whale.optString("persona"),
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        final String[] avatar = {null};
        button(sheet, "选择鲸鱼头像", () -> host.chooseWhaleAvatar(value -> avatar[0] = value));
        button(sheet, "保存鲸鱼", () -> {
            String nameValue = name.getText().toString();
            String personaValue = persona.getText().toString();
            async(() -> {
                JSONObject profile = new JSONObject().put("name", nameValue).put("persona", personaValue);
                if (avatar[0] != null) profile.put("avatar", avatar[0]);
                api.json("PUT", WHALES + "/me", profile);
                ui(() -> notice("鲸鱼已保存。"));
            });
        });
        label(sheet, "模型服务");
        JSONArray endpoints = data.optJSONArray("endpoints");
        String[] values = new String[endpoints == null ? 0 : endpoints.length()];
        int selection = 0;
        for (int i = 0; i < values.length; i++) {
            values[i] = endpoints.optString(i);
            if (current != null && values[i].equals(current.optString("endpoint"))) selection = i;
        }
        Spinner provider = new Spinner(host);
        ArrayAdapter<String> adapter = new ArrayAdapter<>(host, android.R.layout.simple_spinner_item, values);
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        provider.setAdapter(adapter);
        if (values.length > 0) provider.setSelection(selection);
        sheet.content.addView(provider);
        EditText model = field(sheet, "模型名", current == null ? "" : current.optString("model"), InputType.TYPE_CLASS_TEXT);
        EditText secret = field(sheet, "API 密钥", "", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        button(sheet, "测试模型", () -> modelAction(provider, model, secret, true));
        button(sheet, "保存模型设置", () -> modelAction(provider, model, secret, false));
        if (current != null) button(sheet, "移除模型配置", () -> async(() -> {
            api.json("DELETE", WHALES + "/model", null);
            ui(sheet.dialog::dismiss);
        }));
        sheet.dialog.show();
    }
    private void modelAction(Spinner provider, EditText model, EditText secret, boolean test) {
        Object endpoint = provider.getSelectedItem();
        String name = model.getText().toString();
        String key = secret.getText().toString();
        async(() -> {
            api.json(test ? "POST" : "PUT", WHALES + (test ? "/model/test" : "/model"),
                    new JSONObject().put("endpoint", endpoint).put("model", name).put("apiKey", key));
            ui(() -> {
                if (!test) secret.setText("");
                notice(test ? "模型连接成功。" : "模型设置已保存。");
            });
        });
    }

    void invitations() {
        async(() -> {
            JSONArray invites = get(WHALES + "/invitations").getJSONArray("invitations");
            ui(() -> {
                Sheet sheet = sheet("鲸鱼邀请");
                if (invites.length() == 0) label(sheet, "没有待处理的邀请。");
                for (int i = 0; i < invites.length(); i++) {
                    JSONObject item = invites.optJSONObject(i);
                    String url = WHALES + "/invitations/" + item.optLong("id");
                    boolean respond = item.optInt("canRespond") == 1;
                    label(sheet, item.optString("whaleName") + " → " + item.optString("groupName"));
                    if (respond) button(sheet, "同意加入", () -> after(sheet, () -> post(url + "/accept"), this::invitations));
                    button(sheet, respond ? "拒绝" : "撤回邀请", () -> after(sheet, () -> post(url + "/decline"), this::invitations));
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
            label(sheet, name + " · #" + id);
            button(sheet, "@" + name, () -> {
                sheet.dialog.dismiss();
                if (composer != null) composer.getText().insert(Math.max(0, composer.getSelectionStart()), " @" + id + " ");
            });
            button(sheet, "看看小窝", () -> { sheet.dialog.dismiss(); openNest(id, groupId, owned); });
            if (owned) button(sheet, "设置唤醒", () -> wake(endpoint + "/" + id + "/wake", whale.optJSONObject("wake")));
            if (owned || owner) button(sheet, "从群里移除 " + name, () ->
                    after(sheet, () -> api.json("DELETE", endpoint + "/" + id, null), () -> group(groupId)));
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
            JSONObject whale = get(WHALES + "/me").optJSONObject("whale");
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
