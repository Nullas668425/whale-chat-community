package cn.whalechat.community;

import android.app.Dialog;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.util.Base64;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.net.Uri;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class WhaleNest extends Dialog {
    private static final String ORIGIN = "https://nest.whalechat.local/";
    private static final int PANEL = 0xFF0E1B31;
    private final LinearLayout panel;
    private final WebView view;
    private final ChatApi connection;
    private final MainActivity activity;
    private final String endpoint;
    private final String storageKey;
    private final String name;
    private final boolean owned;
    private final boolean personal;
    private final boolean studio;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Runnable presencePoll = this::pollPresence;
    private boolean active;
    private boolean ready;
    private boolean presenceRunning;
    private volatile boolean closed;
    private JSONObject pack;
    static final int WORKSHOP_FILES = 4191, WORKSHOP_SAVE = 4192;
    private ValueCallback<Uri[]> selection;
    private byte[] archive;

    WhaleNest(MainActivity context, ChatApi connection, long whaleId, long groupId, JSONObject info, boolean owned, boolean personal) {
        super(context, android.R.style.Theme_Material_NoActionBar);
        this.connection = connection;
        this.activity = context;
        this.owned = owned && !personal;
        this.personal = personal;
        this.studio = !personal && info.optBoolean("studio");
        this.pack = info.optJSONObject("pack");
        JSONObject whale = info.optJSONObject("whale");
        name = personal ? "鲸鲸" : whale == null ? "小鲸鱼" : whale.optString("name");
        endpoint = "/api/whales/" + whaleId + "/nest/visit?group=" + groupId;
        storageKey = connection.origin + (personal ? "#personal-" : "#") + whaleId;
        panel = new LinearLayout(getContext());
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackgroundColor(PANEL);
        panel.addView(header(), new LinearLayout.LayoutParams(-1, -2));
        view = new WebView(context);
        view.setBackgroundColor(PANEL);
        view.getSettings().setJavaScriptEnabled(true);
        view.getSettings().setDomStorageEnabled(true);
        view.getSettings().setAllowFileAccess(false);
        view.getSettings().setAllowContentAccess(false);
        view.getSettings().setBlockNetworkLoads(true);
        view.addJavascriptInterface(new Hooks(), "WhaleNestHost");
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView web, WebResourceRequest request) {
                return true;
            }
        });
        if (this.owned && studio) view.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView web, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (closed || selection != null) return false;
                Intent choose = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
                boolean images = java.util.Arrays.toString(params.getAcceptTypes()).contains("image/");
                choose.setType(images ? "image/*" : "*/*");
                if (images) choose.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/png", "image/jpeg"});
                choose.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                selection = callback;
                try { activity.startActivityForResult(choose, WORKSHOP_FILES); }
                catch (RuntimeException e) { finishWorkshop(WORKSHOP_FILES, null); }
                return true;
            }
        });
        panel.addView(view, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(panel);
        Window window = getWindow();
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
        window.setStatusBarColor(PANEL);
        window.setNavigationBarColor(PANEL);
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
            panel.setOnApplyWindowInsetsListener((element, insets) -> {
                android.graphics.Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                element.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        try (InputStream stream = context.getResources().openRawResource(R.raw.whale_nest);
             InputStreamReader reader = new InputStreamReader(stream, StandardCharsets.UTF_8)) {
            StringBuilder builder = new StringBuilder();
            char[] chunk = new char[8192];
            int read;
            while ((read = reader.read(chunk)) >= 0) builder.append(chunk, 0, read);
            view.loadDataWithBaseURL(ORIGIN, builder.toString(), "text/html", "UTF-8", null);
        } catch (Exception error) {
            view.loadDataWithBaseURL(ORIGIN, "<p style='color:white'>小窝场景无法加载。</p>", "text/html", "UTF-8", null);
        }
    }

    @Override protected void onStart() {
        super.onStart();
        Window window = getWindow();
        window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController bars = window.getInsetsController();
            if (bars != null) bars.setSystemBarsAppearance(0,
                    WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            panel.requestApplyInsets();
        }
        setActive(true);
    }

    @Override protected void onStop() {
        setActive(false);
        super.onStop();
    }

    @Override public void dismiss() {
        if (closed) return;
        closed = true;
        if (selection != null) selection.onReceiveValue(null);
        selection = null;
        archive = null;
        ui.removeCallbacksAndMessages(null);
        network.shutdownNow();
        view.removeJavascriptInterface("WhaleNestHost");
        panel.removeView(view);
        view.destroy();
        super.dismiss();
    }

    void setActive(boolean active) {
        if (closed || this.active == active) return;
        this.active = active;
        if (active) view.onResume();
        else view.onPause();
        if (active) pollPresence();
        else ui.removeCallbacks(presencePoll);
    }

    private View header() {
        Context context = getContext();
        LinearLayout wrapper = new LinearLayout(context);
        wrapper.setOrientation(LinearLayout.VERTICAL);
        wrapper.setBackgroundColor(0xFF12233C);
        LinearLayout header = new LinearLayout(context);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(dp(12), dp(8), dp(12), dp(8));
        Button back = new Button(context);
        back.setText("×");
        back.setTextColor(0xFFEEF7FF);
        back.setTextSize(22);
        back.setPadding(0, 0, 0, 0);
        back.setStateListAnimator(null);
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(0xCC1E3858);
        shape.setCornerRadius(dp(12));
        shape.setStroke(dp(1), 0x447AB8DF);
        back.setBackground(new RippleDrawable(ColorStateList.valueOf(0x3864DFD1), shape, null));
        back.setContentDescription("关闭小窝");
        back.setOnClickListener(button -> dismiss());
        header.addView(back, new LinearLayout.LayoutParams(dp(44), dp(40)));
        TextView title = new TextView(context);
        title.setText(name + "的小窝");
        title.setTextColor(0xFFEEF7FF);
        title.setTextSize(18);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        LinearLayout.LayoutParams titleSize = new LinearLayout.LayoutParams(0, -2, 1);
        titleSize.setMarginStart(dp(12));
        header.addView(title, titleSize);
        if (owned) {
            Button button = new Button(context);
            button.setText("导入素材包");
            button.setAllCaps(false);
            button.setTextColor(0xFFDCFFF8);
            button.setTextSize(13);
            button.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
            button.setPadding(dp(14), dp(7), dp(14), dp(7));
            button.setMinHeight(dp(38));
            button.setStateListAnimator(null);
            GradientDrawable importBg = new GradientDrawable();
            importBg.setColor(0x44228FA3);
            importBg.setCornerRadius(dp(12));
            importBg.setStroke(dp(1), 0x6664DFD1);
            button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x3864DFD1), importBg, null));
            button.setOnClickListener(view -> {
                if (!studio) { Community.pick(activity, "application/json", Community.IMPORT); return; }
                try { send(new JSONObject().put("type", "openPacks")); } catch (Exception ignored) { }
            });
            header.addView(button);
        }
        wrapper.addView(header, new LinearLayout.LayoutParams(-1, -2));
        View divider = new View(context);
        divider.setBackgroundColor(0x447AB8DF);
        wrapper.addView(divider, new LinearLayout.LayoutParams(-1, dp(1)));
        return wrapper;
    }


    private int dp(int value) {
        return Math.round(value * getContext().getResources().getDisplayMetrics().density);
    }

    private void send(JSONObject event) {
        if (closed) return;
        String json = event.toString();
        if (json.length() <= 120_000) {
            view.evaluateJavascript("window.whaleNestReceive(JSON.parse(" + JSONObject.quote(json) + "))", null);
            return;
        }
        view.evaluateJavascript("window.whaleNestBuffer=''", null);
        for (int start = 0; start < json.length(); start += 120_000) {
            String part = json.substring(start, Math.min(json.length(), start + 120_000));
            view.evaluateJavascript("window.whaleNestBuffer+=" + JSONObject.quote(part), null);
        }
        view.evaluateJavascript("window.whaleNestReceive(JSON.parse(window.whaleNestBuffer));delete window.whaleNestBuffer", null);
    }

    private void sendPack(JSONObject value) {
        try { send(new JSONObject().put("type", "pack").put("pack", value == null ? JSONObject.NULL : value)); }
        catch (Exception ignored) { }
    }

    void importPack(Uri uri) {
        if (closed || !owned || uri == null) return;
        network.execute(() -> {
            try (InputStream input = getContext().getContentResolver().openInputStream(uri)) {
                if (input == null) throw new java.io.IOException("Cannot read file");
                ByteArrayOutputStream output = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                int count;
                while ((count = input.read(chunk)) != -1) {
                    if (output.size() + count > 4_000_000) throw new java.io.IOException("Pack too large");
                    output.write(chunk, 0, count);
                }
                JSONObject submitted = new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8));
                JSONObject candidate = connection.json("POST", "/api/whales/me/nest/preview", submitted).getJSONObject("pack");
                ui.post(() -> {
                    if (closed) return;
                    sendPack(candidate);
                    AlertDialog preview = new AlertDialog.Builder(getContext()).setTitle("预览小窝")
                            .setMessage("使用预览中的素材包？")
                            .setNegativeButton("取消", (dialog, which) -> sendPack(pack))
                            .setPositiveButton("使用", (dialog, which) -> network.execute(() -> {
                                try {
                                    connection.json("PUT", "/api/whales/me/nest", candidate);
                                    ui.post(() -> { pack = candidate; sendPack(pack); });
                                } catch (Exception error) { ui.post(() -> { sendPack(pack); importError(); }); }
                            })).create();
                    preview.setOnCancelListener(dialog -> sendPack(pack));
                    preview.show();
                });
            } catch (Exception error) { ui.post(this::importError); }
        });
    }

    private void importError() {
        if (!closed) android.widget.Toast.makeText(getContext(), "无法导入小窝素材包。", android.widget.Toast.LENGTH_SHORT).show();
    }

    private void failed(String id) {
        try { send(new JSONObject().put("id", id).put("status", "failed")); }
        catch (Exception ignored) { }
    }

    private void pollPresence() {
        if (!personal || !ready || closed || !active || presenceRunning) return;
        presenceRunning = true;
        network.execute(() -> {
            boolean busy = false;
            try { busy = connection.nestPresence().optBoolean("qqBusy"); }
            catch (Exception ignored) { }
            boolean current = busy;
            ui.post(() -> {
                presenceRunning = false;
                if (closed || !active) return;
                try { send(new JSONObject().put("type", "presence").put("qqBusy", current)); }
                catch (Exception ignored) { }
                ui.postDelayed(presencePoll, 1800);
            });
        });
    }

    private void pollReply(String id, int attempt, long started) {
        if (closed || android.os.SystemClock.elapsedRealtime() - started >= 92000) return;
        ui.postDelayed(() -> {
            if (closed) return;
            network.execute(() -> {
                try {
                    JSONObject result = connection.nestEvent(id);
                    ui.post(() -> {
                        send(result);
                        if ("pending".equals(result.optString("status"))) pollReply(id, attempt + 1, started);
                    });
                } catch (Exception error) { ui.post(() -> failed(id)); }
            });
        }, attempt < 12 ? 450 : 1200);
    }

    private void workshopReply(String field, Object value) {
        ui.post(() -> {
            try { send(new JSONObject().put("type","themeResult").put(field,value)); }
            catch (Exception ignored) { }
        });
    }

    void finishWorkshop(int code, Intent data) {
        if (closed) return;
        if (code == WORKSHOP_FILES) {
            ValueCallback<Uri[]> callback = selection;
            selection = null;
            if (callback == null) return;
            java.util.ArrayList<Uri> files = new java.util.ArrayList<>();
            if (data != null && data.getClipData() != null) {
                android.content.ClipData clip = data.getClipData();
                for (int i=0; i<Math.min(9, clip.getItemCount()); i++) files.add(clip.getItemAt(i).getUri());
            } else if (data != null && data.getData() != null) files.add(data.getData());
            for (Uri uri : files) if (uri == null || !"content".equals(uri.getScheme())) {
                callback.onReceiveValue(null);
                return;
            }
            callback.onReceiveValue(files.isEmpty() ? null : files.toArray(new Uri[0]));
            return;
        }
        final byte[] bytes = archive;
        archive = null;
        if (bytes == null) return;
        Uri file = data == null ? null : data.getData();
        if (file == null || !"content".equals(file.getScheme())) { workshopReply("error","已取消导出"); return; }
        network.execute(() -> {
            try {
                try (java.io.OutputStream sink = activity.getContentResolver().openOutputStream(file,"wt")) { sink.write(bytes); }
                workshopReply("exported",true);
            } catch (Exception e) { workshopReply("error","无法写入此文件，请选择其他位置"); }
        });
    }

    private void workshop(JSONObject data, String type) {
        network.execute(() -> {
            try {
                if ("bundleExport".equals(type)) {
                    final byte[] bytes = Base64.decode(data.getString("data"),Base64.DEFAULT);
                    if (bytes.length < 22 || bytes[0]!=80 || bytes[1]!=75) throw new IllegalArgumentException();
                    ui.post(() -> {
                        if (closed) return;
                        archive = bytes;
                        Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                                .setType("application/zip").putExtra(Intent.EXTRA_TITLE, "小窝素材包.zip");
                        try { activity.startActivityForResult(save,WORKSHOP_SAVE); }
                        catch (RuntimeException e) { finishWorkshop(WORKSHOP_SAVE,null); }
                    });
                } else {
                    JSONObject next = data.optJSONObject("pack");
                    connection.json("PUT","/api/whales/me/nest",next == null ? new JSONObject().put("reset",true) : next);
                    ui.post(() -> { pack = next; workshopReply("saved",true); });
                }
            } catch (Exception e) { workshopReply("error","未完成，请检查素材大小、网络和服务端版本。"); }
        });
    }

    private final class Hooks {
        @JavascriptInterface public void emit(String raw) {
            if (raw == null || raw.length() > (studio && owned ? 8000000 : 32000)) return;
            try {
                JSONObject data = new JSONObject(raw);
                String type = data.optString("type");
                if (studio && owned && ("saveTheme".equals(type) || "bundleExport".equals(type))) {
                    workshop(data, type);
                    return;
                }
                if (raw.length() > 32000) return;
                if ("ready".equals(type)) {
                    JSONObject config = new JSONObject().put("type", "configuration").put("memory", true).put("studio", studio)
                            .put("storageKey", storageKey).put("pack", pack == null ? JSONObject.NULL : pack);
                    ui.post(() -> {
                        if (closed) return;
                        send(config);
                        ready = true;
                        pollPresence();
                    });
                    return;
                }
                String id = data.optString("id");
                if (studio && "studio".equals(type) && id.matches("[a-f0-9]{32}")) {
                    network.execute(() -> {
                        try {
                            JSONObject reply = connection.json("POST", endpoint.replace("/visit?", "/studio?"), data);
                            ui.post(() -> send(reply));
                        } catch (Exception error) {
                            ui.post(() -> failed(id));
                        }
                    });
                    return;
                }
                String action = data.optString("action");
                if (!"event".equals(type) || !id.matches("[a-f0-9]{32}")) return;
                if (personal ? "feed".equals(action)
                        : !("enter".equals(action) || "poke".equals(action) || "feed".equals(action))) return;
                ui.post(() -> {
                    if (closed) return;
                    network.execute(() -> {
                        try {
                            if (personal) {
                                JSONObject result = connection.saveNestEvent(data);
                                if (!id.equals(result.optString("id"))) throw new IllegalStateException("Nest event did not match");
                                ui.post(() -> {
                                    send(result);
                                    if ("pending".equals(result.optString("status")))
                                        pollReply(id, 0, android.os.SystemClock.elapsedRealtime());
                                });
                                return;
                            }
                            connection.json("POST", endpoint, data);
                            JSONObject result = new JSONObject().put("id", id).put("status", "done");
                            if ("poke".equals(action)) result.put("reply", "噗噜！");
                            ui.post(() -> send(result));
                        } catch (Exception error) { ui.post(() -> failed(id)); }
                    });
                });
            } catch (Exception ignored) { }
        }
    }
}
