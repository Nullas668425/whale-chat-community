package cn.whalechat.community;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.content.Intent;
import android.app.NotificationManager;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Canvas;
import android.graphics.ImageDecoder;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RadialGradient;
import android.graphics.Rect;
import android.graphics.Shader;
import android.net.Uri;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.AnimatedImageDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.RippleDrawable;
import android.media.AudioAttributes;
import android.media.MediaDataSource;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextUtils;
import android.util.Log;
import android.util.LruCache;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.inputmethod.InputMethodManager;
import android.widget.BaseAdapter;
import android.widget.EditText;
import android.widget.ArrayAdapter;
import android.widget.CheckBox;
import android.widget.Spinner;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.PopupMenu;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.ByteArrayOutputStream;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.text.BreakIterator;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

import org.json.JSONObject;
import org.json.JSONArray;

public final class MainActivity extends Activity {
    private static final String TAG = "WhaleChat";
    static final int BG = Color.rgb(9, 17, 36);
    static final int SURFACE = Color.rgb(16, 29, 59);
    static final int GLASS = 0xA816264A;
    static final int GLASS_HIGH = 0x990D1834;
    static final int INPUT_BG = 0xB80C1730;
    static final int WHITE = Color.WHITE;
    static final int INK = Color.rgb(242, 248, 255);
    static final int NAVY = Color.rgb(207, 230, 251);
    static final int SUB = Color.rgb(132, 162, 198);
    static final int BLUE = Color.rgb(46, 153, 230);
    private static final int BLUE_DARK = Color.rgb(36, 111, 227);
    static final int CYAN = Color.rgb(110, 235, 224);
    static final int LINE = 0x2E94CEFF;
    static final int LINE_STRONG = 0x5E9ED8FF;
    static final int PALE = 0x55223964;
    private static final int RED = Color.rgb(255, 130, 150);
    private static final int GREEN = Color.rgb(82, 232, 189);
    private static final int NOTIFICATION_REQUEST = 405;
    private static final ZoneId ZONE = ZoneId.systemDefault();
    private static final DateTimeFormatter CLOCK = DateTimeFormatter.ofPattern("HH:mm").withZone(ZONE);
    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("yyyy年M月d日");
    private static final Comparator<ChatApi.Message> CHRONOLOGICAL = Comparator
            .comparing((ChatApi.Message value) -> value.time).thenComparingLong(value -> value.id);

    static volatile boolean chatVisible;

    private enum AuthMode { LOGIN, REGISTER, REGISTER_VERIFY, RESET, RESET_VERIFY }

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService network = Executors.newFixedThreadPool(4);
    private final Runnable update = this::poll;
    private final Map<Long, ChatApi.Message> messages = new HashMap<>();
    private final Map<String, Pending> pending = new LinkedHashMap<>();
    private final List<ChatApi.Group> groups = new ArrayList<>();
    private final List<ChatApi.Invitation> invitations = new ArrayList<>();

    private static final int PICK_AVATAR = 406;
    private static final int PICK_CHAT_IMAGE = 407;
    private static final int MICROPHONE_REQUEST = 408;
    private static final String VOICE_PREVIEW = "voice-preview";
    private static final int CHAT_IMAGE_LIMIT = 10 * 1024 * 1024;
    private static final int CHAT_VIDEO_LIMIT = 200 * 1024 * 1024;
    private final ArrayList<ChatDraftFile> draftFiles = new ArrayList<>();
    private LinearLayout draftFileRow, stickerShelf, stickerRows;
    private TextView stickerHint;
    private int stickerPage;
    private String pickerPurpose;
    private final LruCache<String, Bitmap> chatPictures = new LruCache<String, Bitmap>(28 * 1024 * 1024) {
        @Override protected int sizeOf(String key, Bitmap image) { return image.getByteCount(); }
    };
    private final ExecutorService thumbnails = Executors.newFixedThreadPool(2);
    private final ExecutorService voiceWork = Executors.newSingleThreadExecutor();
    private int imagePickerGeneration = -1;
    private ChatApi imagePickerApi;
    private static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");
    private static final String[] GENDER_KEYS = {"", "female", "male", "other"};
    private static final String[] GENDER_LABELS = {"未填写", "女", "男", "其他"};
    private final Map<Long, ChatApi.ProfileSummary> memberProfiles = new HashMap<>();
    private final LruCache<String, Bitmap> avatarCache = new LruCache<>(128);
    private final Map<String, List<AvatarBadge>> avatarRequests = new HashMap<>();
    private final LruCache<String, Long> avatarFailures = new LruCache<>(128);
    private FrameLayout screenRoot;
    private FrameLayout profileDrawer;
    private WhaleNest whaleNest;
    private AvatarBadge topAvatar;
    private AvatarBadge homeAvatar;
    private TextView homeProfileName;
    private ChatApi.ProfileSummary selfProfile;
    private Consumer<AvatarPhoto> avatarPicker;
    private boolean profileBusy;

    private SessionStore sessions;
    private ChatApi api;
    private ChatApi.Account account;
    private ChatApi.AuthStatus authStatus = new ChatApi.AuthStatus();
    private ChatApi.Group currentGroup;
    private boolean conversationOpen;
    private boolean resumed;
    private boolean polling;
    private boolean loadingOlder;
    private boolean moreHistory;
    private boolean authPending;
    private int interactionGeneration;
    private int conversationGeneration;
    private long nextMembershipSync;
    private long cursor;
    private ListView list;
    private Timeline adapter;
    private TextView olderButton;
    private TextView status;
    private View connectionDot;
    private TextView empty;
    private EditText composer;
    private boolean replyFeatures;
    private long nextTypingHint;
    private void signalTyping() {
        long now = android.os.SystemClock.elapsedRealtime();
        if (!resumed || currentGroup != null || !replyFeatures || api == null || !conversationOpen || now < nextTypingHint) return;
        nextTypingHint = now + 1100;
        ChatApi target = api;
        network.execute(() -> {
            try { target.json("POST", "/api/whales/typing", new JSONObject().put("typing", true)); }
            catch (Exception ignored) { /* Optional signal, the next poll handles connectivity. */ }
        });
    }

    private int showReplyProgress(ChatApi.Page page) {
        String text = page.replyStatus;
        replyFeatures = text != null;
        if (text == null || text.isEmpty()) {
            connection("已连接 · 刚刚同步", GREEN);
            return replyFeatures ? 850 : 2500;
        }
        connection(text, text.contains("失败") ? RED : GREEN);
        return text.endsWith("…") ? 500 : 2500;
    }
    private View messageInput, composerTools;
    private LinearLayout voiceComposer;
    private TextView voiceStatus, voiceClock, voiceCancel, voicePreviewButton, voicePrimary;
    private VoiceRecording voiceRecording;
    private VoiceRecording.Clip voiceClip;
    private final Runnable voiceTick = this::tickVoiceComposer;
    private String audioUrl;
    private int audioGeneration;
    private MediaPlayer player;
    private File audioFile;

    @Override
    public void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        sessions = new SessionStore(this);
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        showAuthLoading();
        try {
            api = sessions.active();
        } catch (Exception error) {
            sessions.forgetSession();
            api = null;
        }
        if (api == null) {
            probeAuthStatus("");
        } else {
            resumeSession(api);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (whaleNest != null) whaleNest.setActive(true);
        chatVisible = api != null && account != null;
        if (account != null) {
            ChatNotifier.clearReply(this);
            if (conversationOpen) {
                main.removeCallbacks(update);
                main.post(update);
            }
            if (account.owner && sessions.backgroundEnabled() && canNotify()) startBackground(false);
        }
    }

    @Override
    protected void onPause() {
        if (whaleNest != null) whaleNest.setActive(false);
        resumed = false;
        chatVisible = false;
        main.removeCallbacks(update);
        cancelVoiceRecording();
        stopAudio();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        closeWhaleNest();
        closeVoiceComposer();
        main.removeCallbacksAndMessages(null);
        discardPending();
        clearDraftFiles();
        network.shutdownNow();
        thumbnails.shutdownNow();
        voiceWork.shutdown();
        super.onDestroy();
    }

    private int dp(float number) {
        return Math.round(number * getResources().getDisplayMetrics().density);
    }

    LinearLayout column() {
        LinearLayout result = new LinearLayout(this);
        result.setOrientation(LinearLayout.VERTICAL);
        return result;
    }

    LinearLayout row() {
        LinearLayout result = new LinearLayout(this);
        result.setOrientation(LinearLayout.HORIZONTAL);
        result.setGravity(Gravity.CENTER_VERTICAL);
        return result;
    }

    GradientDrawable surface(int color, float radius, int edge) {
        GradientDrawable background = new GradientDrawable();
        background.setColor(color);
        background.setCornerRadius(dp(radius));
        if (edge != Color.TRANSPARENT) background.setStroke(dp(1), edge);
        return background;
    }

    GradientDrawable gradient(float radius, int... colors) {
        GradientDrawable background = new GradientDrawable(
                GradientDrawable.Orientation.TL_BR, colors);
        background.setCornerRadius(dp(radius));
        return background;
    }

    GradientDrawable glassCard(float radius) {
        GradientDrawable background = new GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                new int[]{0xB2203560, 0xA417294B});
        background.setCornerRadius(dp(radius));
        background.setStroke(dp(1), 0x3E98D4FF);
        return background;
    }

    GradientDrawable primaryGradient(float radius) {
        GradientDrawable background = new GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                new int[]{0xFF2572E8, 0xFF20A4DB, 0xFF2AC4C8});
        background.setCornerRadius(dp(radius));
        background.setStroke(dp(1), 0x55A6F0FF);
        return background;
    }

    GradientDrawable canvasGradient() {
        return new GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                new int[]{0xFF080F22, 0xFF101D3B, 0xFF0B1630});
    }

    void pressBackground(View view, int color, float radius, int edge) {
        view.setBackground(new RippleDrawable(
                ColorStateList.valueOf(0x386EEBE0),
                surface(color, radius, edge), null));
    }

    void pressPrimary(View view, float radius) {
        view.setBackground(new RippleDrawable(
                ColorStateList.valueOf(0x44B4F4FF),
                primaryGradient(radius), null));
    }

    void pressDrawable(View view, Drawable content) {
        view.setBackground(new RippleDrawable(
                ColorStateList.valueOf(0x386EEBE0), content, null));
    }

    TextView label(String value, float size, int color, boolean bold) {
        TextView text = new TextView(this);
        text.setText(value);
        text.setTextSize(size);
        text.setTextColor(color);
        text.setIncludeFontPadding(false);
        if (bold) text.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return text;
    }

    private TextView action(String name, int fill, int ink, int border) {
        TextView button = label(name, 14, ink, true);
        button.setGravity(Gravity.CENTER);
        button.setPadding(dp(15), dp(10), dp(15), dp(10));
        button.setMinHeight(dp(42));
        pressBackground(button, fill, 15, border);
        return button;
    }

    private TextView link(String text) {
        TextView view = label(text, 13, BLUE, true);
        view.setGravity(Gravity.CENTER);
        view.setPadding(dp(8), dp(8), dp(8), dp(8));
        return view;
    }

    private ImageView avatar(int image) {
        ImageView view = new ImageView(this);
        view.setImageResource(image);
        view.setScaleType(ImageView.ScaleType.CENTER_CROP);
        view.setBackground(surface(PALE, 100, LINE));
        view.setClipToOutline(true);
        view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        return view;
    }

    EditText field(String hint, int kind) {
        EditText text = new EditText(this);
        text.setTextSize(16);
        text.setTextColor(INK);
        text.setHintTextColor(SUB);
        text.setSingleLine(true);
        text.setInputType(kind);
        text.setHint(hint);
        text.setPadding(dp(14), dp(12), dp(14), dp(12));
        text.setBackground(surface(INPUT_BG, 14, LINE));
        return text;
    }

    private void addField(LinearLayout parent, String name, EditText value, int top) {
        TextView title = label(name, 13, INK, true);
        title.setPadding(dp(2), dp(top), 0, dp(8));
        parent.addView(title);
        parent.addView(value, new LinearLayout.LayoutParams(-1, -2));
    }

    private void line(LinearLayout target) {
        View border = new View(this);
        border.setBackgroundColor(LINE);
        target.addView(border, new LinearLayout.LayoutParams(-1, dp(1)));
    }

    private void insetAndShow(View content, int color) {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(BG);
        screenRoot = root;
        profileDrawer = null;
        root.addView(new AuroraBackdrop(), new FrameLayout.LayoutParams(-1, -1));
        root.addView(content, new FrameLayout.LayoutParams(-1, -1));
        if (Build.VERSION.SDK_INT >= 30) {
            content.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets system = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                Insets keyboard = insets.getInsets(WindowInsets.Type.ime());
                view.setPadding(system.left, system.top, system.right,
                        Math.max(system.bottom, keyboard.bottom));
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) {
            root.post(() -> {
                WindowInsetsController bars = getWindow().getInsetsController();
                if (bars != null) {
                    int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    bars.setSystemBarsAppearance(0, light);
                }
            });
        }
        content.requestApplyInsets();
    }

    private void showAuthLoading() {
        showingAuth();
        LinearLayout page = column();
        page.setGravity(Gravity.CENTER);
        page.setPadding(dp(24), dp(24), dp(24), dp(24));
        page.addView(avatar(R.drawable.whale_portrait), new LinearLayout.LayoutParams(dp(82), dp(82)));
        TextView title = label("正在连接" + getString(R.string.app_name) + "…", 21, NAVY, true);
        title.setGravity(Gravity.CENTER);
        title.setPadding(0, dp(17), 0, 0);
        page.addView(title);
        TextView note = label("正在确认账户与服务器状态", 13, SUB, false);
        note.setGravity(Gravity.CENTER);
        note.setPadding(0, dp(7), 0, 0);
        page.addView(note);
        insetAndShow(page, BG);
    }

    private void showingAuth() {
        conversationOpen = false;
        currentGroup = null;
        chatVisible = false;
        main.removeCallbacks(update);
    }

    private void probeAuthStatus(String warning) {
        showAuth(AuthMode.LOGIN, warning, "");
    }

    private void showAuth(AuthMode mode, String warning, String emailValue) {
        showingAuth();
        authPending = false;
        closeKeyboard(getWindow().getDecorView());
        String initialOrigin = sessions.address();
        String initialPin = sessions.fingerprint();

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setClipToPadding(false);
        scroll.setPadding(dp(20), dp(18), dp(20), dp(24));
        LinearLayout page = column();
        page.setGravity(Gravity.CENTER);
        scroll.addView(page, new ScrollView.LayoutParams(-1, -2));

        LinearLayout hero = column();
        hero.setPadding(dp(20), dp(20), dp(20), dp(20));
        GradientDrawable heroBg = gradient(26, 0xD80E224A, 0xD8174A7A, 0xD81C7A96);
        heroBg.setStroke(dp(1), 0x5598DCFF);
        hero.setBackground(heroBg);
        hero.setElevation(dp(6));
        LinearLayout identity = row();
        identity.addView(avatar(R.drawable.whale_portrait),
                new LinearLayout.LayoutParams(dp(60), dp(60)));
        LinearLayout identityText = column();
        identityText.setPadding(dp(14), 0, 0, 0);
        identityText.addView(label(getString(R.string.app_name), 27, Color.WHITE, true));
        identityText.addView(label("在静谧深海，继续我们的聊天。", 13, 0xFFCBEFFA, false));
        identity.addView(identityText, new LinearLayout.LayoutParams(0, -2, 1));
        hero.addView(identity, new LinearLayout.LayoutParams(-1, -2));
        TextView privacy = label("专属私聊 · 好友群聊 · 账号与模型彼此隔离", 12, 0xFFE3F9FF, false);
        privacy.setPadding(dp(13), dp(9), dp(13), dp(9));
        privacy.setBackground(surface(0x440A1E34, 13, LINE));
        LinearLayout.LayoutParams privacySize = new LinearLayout.LayoutParams(-2, -2);
        privacySize.topMargin = dp(16);
        hero.addView(privacy, privacySize);
        page.addView(hero, new LinearLayout.LayoutParams(-1, -2));

        LinearLayout card = column();
        card.setPadding(dp(18), dp(20), dp(18), dp(20));
        card.setBackground(glassCard(24));
        card.setElevation(dp(4));
        LinearLayout.LayoutParams cardSize = new LinearLayout.LayoutParams(-1, -2);
        cardSize.topMargin = dp(14);
        page.addView(card, cardSize);

        String title;
        String subtitle;
        if (mode == AuthMode.REGISTER) {
            title = authStatus.bootstrapRequired ? "初始化管理员账号" : "注册" + getString(R.string.app_name);
            subtitle = authStatus.bootstrapRequired
                    ? "使用邮箱和密码创建首个管理员账号，需要填写实例初始化密钥。"
                    : "在所选自建服务器注册新账号。";
        } else if (mode == AuthMode.REGISTER_VERIFY) {
            title = "验证注册邮箱";
            subtitle = "六位验证码已发送，十分钟内有效。";
        } else if (mode == AuthMode.RESET) {
            title = "找回密码";
            subtitle = authStatus.emailDeliveryConfigured
                    ? "输入注册邮箱，我们会发送验证码。"
                    : "邮件找回暂未开放，请妥善保存密码。";
        } else if (mode == AuthMode.RESET_VERIFY) {
            title = "设置新密码";
            subtitle = "验证码通过后会退出所有旧设备。";
        } else {
            title = "欢迎回来";
            subtitle = "使用邮箱和密码登录。";
        }
        card.addView(label(title, 25, INK, true));
        TextView sub = label(subtitle, 13, SUB, false);
        sub.setPadding(0, dp(7), 0, 0);
        card.addView(sub);

        LinearLayout tabs = row();
        tabs.setPadding(0, dp(18), 0, dp(14));
        TextView loginTab = action("登录", mode == AuthMode.LOGIN ? 0x562B92E8 : PALE,
                mode == AuthMode.LOGIN ? Color.WHITE : NAVY,
                mode == AuthMode.LOGIN ? 0x668EE8FF : LINE);
        TextView registerTab = action("注册", mode == AuthMode.REGISTER || mode == AuthMode.REGISTER_VERIFY ? 0x562B92E8 : PALE,
                mode == AuthMode.REGISTER || mode == AuthMode.REGISTER_VERIFY ? Color.WHITE : NAVY,
                mode == AuthMode.REGISTER || mode == AuthMode.REGISTER_VERIFY ? 0x668EE8FF : LINE);
        TextView resetTab = action("找回密码", mode == AuthMode.RESET || mode == AuthMode.RESET_VERIFY ? 0x562B92E8 : PALE,
                mode == AuthMode.RESET || mode == AuthMode.RESET_VERIFY ? Color.WHITE : NAVY,
                mode == AuthMode.RESET || mode == AuthMode.RESET_VERIFY ? 0x668EE8FF : LINE);
        LinearLayout.LayoutParams tabOne = new LinearLayout.LayoutParams(0, dp(43), 1);
        LinearLayout.LayoutParams tabTwo = new LinearLayout.LayoutParams(0, dp(43), 1);
        LinearLayout.LayoutParams tabThree = new LinearLayout.LayoutParams(0, dp(43), 1.25f);
        tabTwo.setMargins(dp(6), 0, dp(6), 0);
        tabs.addView(loginTab, tabOne);
        tabs.addView(registerTab, tabTwo);
        tabs.addView(resetTab, tabThree);
        card.addView(tabs);
        loginTab.setOnClickListener(view -> {
            if (!authPending) showAuth(AuthMode.LOGIN, "", emailValue);
        });
        registerTab.setOnClickListener(view -> {
            if (!authPending) showAuth(AuthMode.REGISTER, "", emailValue);
        });
        resetTab.setOnClickListener(view -> {
            if (!authPending) showAuth(AuthMode.RESET, "", emailValue);
        });

        EditText server = field("https://服务器地址", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        server.setText(initialOrigin);
        addField(card, "自建服务器地址", server, 13);
        EditText pin = field("可选，用于自签证书", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        pin.setText(initialPin);

        EditText email = field("you@example.com",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        email.setText(emailValue == null ? "" : emailValue);
        email.setEnabled(mode != AuthMode.REGISTER_VERIFY && mode != AuthMode.RESET_VERIFY);
        addField(card, "邮箱", email, 0);

        EditText password = null;
        EditText displayName = null;
        EditText bootstrap = null;
        EditText code = null;
        if (mode == AuthMode.LOGIN || mode == AuthMode.REGISTER || mode == AuthMode.RESET_VERIFY) {
            password = field(mode == AuthMode.RESET_VERIFY ? "新密码，至少 10 个字符" : "密码",
                    InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
            addField(card, mode == AuthMode.RESET_VERIFY ? "新密码" : "密码", password, 15);
        }
        if (mode == AuthMode.REGISTER) {
            displayName = field("群友看到的名字",
                    InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_WORDS);
            addField(card, "显示名称", displayName, 15);
            {
                bootstrap = field("填写管理员初始化密钥",
                        InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
                addField(card, "管理员初始化密钥（首次部署必填，普通注册可留空）", bootstrap, 15);
            }
        }
        if (mode == AuthMode.REGISTER_VERIFY || mode == AuthMode.RESET_VERIFY) {
            code = field("六位数字验证码", InputType.TYPE_CLASS_NUMBER);
            code.setFilters(new InputFilter[]{new InputFilter.LengthFilter(6)});
            code.setGravity(Gravity.CENTER);
            code.setTextSize(21);
            addField(card, "验证码", code, 15);
        }

        TextView error = label(warning == null ? "" : warning, 12, RED, false);
        error.setPadding(dp(2), dp(13), dp(2), 0);
        error.setVisibility(warning == null || warning.isEmpty() ? View.GONE : View.VISIBLE);
        card.addView(error);
        if (!authStatus.emailDeliveryConfigured && mode == AuthMode.RESET) {
            TextView mail = label("邮件找回暂未开放，请妥善保存密码。",
                    12, RED, false);
            mail.setPadding(dp(2), dp(8), dp(2), 0);
            card.addView(mail);
        }

        TextView submit = action(submitLabel(mode), BLUE, Color.WHITE, Color.TRANSPARENT);
        pressPrimary(submit, 15);
        LinearLayout.LayoutParams submitSize = new LinearLayout.LayoutParams(-1, dp(51));
        submitSize.topMargin = dp(17);
        card.addView(submit, submitSize);
        if (mode == AuthMode.RESET && !authStatus.emailDeliveryConfigured) {
            submit.setText("邮件找回暂未开放");
            submit.setEnabled(false);
        }

        TextView advanced = link("自签证书设置");
        card.addView(advanced);
        LinearLayout pinFields = column();
        addField(pinFields, "证书 SHA-256 指纹", pin, 13);
        pinFields.setVisibility(initialPin.isEmpty() ? View.GONE : View.VISIBLE);
        card.addView(pinFields);
        advanced.setOnClickListener(view -> pinFields.setVisibility(pinFields.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE));

        EditText finalPassword = password;
        EditText finalDisplayName = displayName;
        EditText finalBootstrap = bootstrap;
        EditText finalCode = code;
        submit.setOnClickListener(view -> {
            if (authPending) return;
            String actualEmail = email.getText().toString().trim().toLowerCase();
            String actualOrigin = server.getText().toString().trim();
            String actualPin = pin.getText().toString().trim();
            String actualPassword = finalPassword == null ? "" : finalPassword.getText().toString();
            String actualName = finalDisplayName == null ? "" : finalDisplayName.getText().toString().trim();
            String actualBootstrap = finalBootstrap == null ? "" : finalBootstrap.getText().toString();
            String actualCode = finalCode == null ? "" : finalCode.getText().toString().trim();
            if (actualEmail.isEmpty()) {
                showWarning(error, "请填写邮箱。");
                email.requestFocus();
                return;
            }
            if ((mode == AuthMode.LOGIN || mode == AuthMode.REGISTER || mode == AuthMode.RESET_VERIFY)
                    && actualPassword.length() < (mode == AuthMode.LOGIN ? 1 : 10)) {
                showWarning(error, mode == AuthMode.LOGIN ? "请填写密码。" : "密码至少需要 10 个字符。");
                if (finalPassword != null) finalPassword.requestFocus();
                return;
            }
            if (mode == AuthMode.REGISTER && actualName.length() < 2) {
                showWarning(error, "显示名称至少需要 2 个字符。");
                if (finalDisplayName != null) finalDisplayName.requestFocus();
                return;
            }
            if (mode == AuthMode.REGISTER && authStatus.bootstrapRequired && actualBootstrap.isEmpty()) {
                showWarning(error, "首次部署需要填写管理员初始化密钥。");
                if (finalBootstrap != null) finalBootstrap.requestFocus();
                return;
            }
            if ((mode == AuthMode.REGISTER_VERIFY || mode == AuthMode.RESET_VERIFY)
                    && !actualCode.matches("\\d{6}")) {
                showWarning(error, "请输入六位数字验证码。");
                if (finalCode != null) finalCode.requestFocus();
                return;
            }

            ChatApi candidate;
            try {
                candidate = new ChatApi(actualOrigin, actualPin, null);
            } catch (Exception failure) {
                showWarning(error, failure.getMessage());
                return;
            }
            authPending = true;
            submit.setText("正在处理…");
            submit.setEnabled(false);
            error.setVisibility(View.GONE);
            int generation = ++interactionGeneration;
            final AuthMode operation = mode;
            Runnable enableRetry = () -> {
                authPending = false;
                submit.setEnabled(true);
                submit.setText(submitLabel(operation));
            };
            network.execute(() -> {
                try {
                    if (operation == AuthMode.LOGIN) {
                        String cookie = candidate.login(actualEmail, actualPassword);
                        ChatApi signedIn = new ChatApi(actualOrigin, actualPin, cookie);
                        ChatApi.Account loadedAccount = signedIn.me();
                        ChatApi.Groups loadedGroups = signedIn.groups();
                        main.post(() -> {
                            if (isDestroyed() || generation != interactionGeneration) return;
                            if (!commitSession(signedIn, cookie, loadedAccount, loadedGroups)) {
                                enableRetry.run();
                                showWarning(error, "无法安全保存登录会话。");
                            }
                        });
                    } else if (operation == AuthMode.REGISTER) {
                        String cookie = candidate.register(
                                actualEmail, actualPassword, actualName, actualBootstrap);
                        ChatApi signedIn = new ChatApi(actualOrigin, actualPin, cookie);
                        ChatApi.Account loadedAccount = signedIn.me();
                        ChatApi.Groups loadedGroups = signedIn.groups();
                        main.post(() -> {
                            if (isDestroyed() || generation != interactionGeneration) return;
                            if (!commitSession(signedIn, cookie, loadedAccount, loadedGroups)) {
                                enableRetry.run();
                                showWarning(error, "无法安全保存登录会话。");
                            }
                        });
                    } else if (operation == AuthMode.REGISTER_VERIFY) {
                        String cookie = candidate.registerVerify(actualEmail, actualCode);
                        ChatApi signedIn = new ChatApi(actualOrigin, actualPin, cookie);
                        ChatApi.Account loadedAccount = signedIn.me();
                        ChatApi.Groups loadedGroups = signedIn.groups();
                        main.post(() -> {
                            if (isDestroyed() || generation != interactionGeneration) return;
                            if (!commitSession(signedIn, cookie, loadedAccount, loadedGroups)) {
                                enableRetry.run();
                                showWarning(error, "无法安全保存登录会话。");
                            }
                        });
                    } else if (operation == AuthMode.RESET) {
                        candidate.resetRequest(actualEmail);
                        main.post(() -> {
                            if (isDestroyed() || generation != interactionGeneration) return;
                            showAuth(AuthMode.RESET_VERIFY,
                                    "如果该邮箱已注册，验证码已经发送。", actualEmail);
                        });
                    } else {
                        candidate.resetVerify(actualEmail, actualCode, actualPassword);
                        main.post(() -> {
                            if (isDestroyed() || generation != interactionGeneration) return;
                            showAuth(AuthMode.LOGIN, "密码已重置，请用新密码登录。", actualEmail);
                        });
                    }
                } catch (Exception failure) {
                    Log.e(TAG, "Authentication request failed", failure);
                    main.post(() -> {
                        if (isDestroyed() || generation != interactionGeneration) return;
                        enableRetry.run();
                        showWarning(error, describe(failure));
                    });
                }
            });
        });
        email.requestFocus();
        insetAndShow(scroll, BG);
    }

    private String submitLabel(AuthMode mode) {
        if (mode == AuthMode.LOGIN) return "登录";
        if (mode == AuthMode.REGISTER) return "注册并进入";
        if (mode == AuthMode.RESET) return "发送验证码";
        if (mode == AuthMode.REGISTER_VERIFY) return "验证并进入";
        return "验证并重置";
    }

    private void showWarning(TextView target, String message) {
        if (target == null) return;
        target.setText(message);
        target.setVisibility(View.VISIBLE);
    }

    private boolean commitSession(ChatApi signedIn, String cookie,
                                  ChatApi.Account loadedAccount, ChatApi.Groups loadedGroups) {
        try {
            sessions.saveSession(signedIn, cookie);
        } catch (Exception failure) {
            return false;
        }
        api = signedIn;
        account = loadedAccount;
        selfProfile = loadedAccount;
        groups.clear();
        groups.addAll(loadedGroups.groups);
        invitations.clear();
        invitations.addAll(loadedGroups.invitations);
        authPending = false;
        chatVisible = resumed;
        ChatNotifier.clearReply(this);
        openConversation(null);
        if (account.owner && sessions.backgroundEnabled() && canNotify()) startBackground(false);
        if (loadedAccount.profilePending) showProfileEditor(loadedAccount, true);
        return true;
    }

    private void resumeSession(ChatApi previous) {
        int generation = ++interactionGeneration;
        network.execute(() -> {
            try {
                ChatApi.Account restored = previous.me();
                ChatApi.Groups loadedGroups = previous.groups();
                main.post(() -> {
                    if (isDestroyed() || generation != interactionGeneration) return;
                    api = previous;
                    account = restored;
                    selfProfile = restored;
                    groups.clear();
                    groups.addAll(loadedGroups.groups);
                    invitations.clear();
                    invitations.addAll(loadedGroups.invitations);
                    chatVisible = resumed;
                    openConversation(null);
                    if (restored.profilePending) showProfileEditor(restored, true);
                });
            } catch (Exception failure) {
                main.post(() -> {
                    if (isDestroyed() || generation != interactionGeneration) return;
                    if (expired(failure)) return;
                    sessions.forgetSession();
                    api = null;
                    probeAuthStatus(describe(failure));
                });
            }
        });
    }

    private void showHome() {
        if (api == null || account == null) {
            showAuth(AuthMode.LOGIN, "请重新登录。", "");
            return;
        }
        conversationGeneration++;
        closeVoiceComposer();
        stopAudio();
        conversationOpen = false;
        currentGroup = null;
        messages.clear();
        discardPending();
        clearDraftFiles();
        main.removeCallbacks(update);
        chatVisible = resumed;

        LinearLayout screen = column();
        screen.setBackgroundColor(Color.TRANSPARENT);
        screen.addView(homeHeader(), new LinearLayout.LayoutParams(-1, -2));
        line(screen);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setClipToPadding(false);
        scroll.setPadding(dp(16), dp(16), dp(16), dp(28));
        screen.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        LinearLayout content = column();
        scroll.addView(content, new ScrollView.LayoutParams(-1, -2));

        LinearLayout hero = column();
        hero.setPadding(dp(20), dp(18), dp(20), dp(18));
        GradientDrawable heroBg = gradient(24, 0xD80E224A, 0xD8174A7A, 0xD81C7A96);
        heroBg.setStroke(dp(1), 0x5598DCFF);
        hero.setBackground(heroBg);
        hero.setElevation(dp(6));
        LinearLayout who = row();
        homeAvatar = profileBadge(selfProfile, account.displayName, false, this::showProfileDrawer);
        who.addView(homeAvatar, new LinearLayout.LayoutParams(dp(60), dp(60)));
        LinearLayout name = column();
        name.setPadding(dp(14), 0, 0, 0);
        homeProfileName = label(selfProfile.displayName, 22, Color.WHITE, true);
        name.addView(homeProfileName);
        name.addView(label(account.owner ? "自建服管理员" : "自建服成员",
                12, 0xFFB8F4F0, false));
        who.addView(name, new LinearLayout.LayoutParams(0, -2, 1));
        hero.addView(who, new LinearLayout.LayoutParams(-1, -2));
        TextView note = label("在星海深湾，与你的小鲸鱼和朋友随时相聚。",
                13, 0xFFE4F6FF, false);
        note.setLineSpacing(dp(3), 1);
        note.setPadding(0, dp(13), 0, 0);
        hero.addView(note);
        content.addView(hero, new LinearLayout.LayoutParams(-1, -2));

        {
            LinearLayout privateChat = conversationCard(
                    "我的鲸鱼",
                    "专属私聊",
                    R.drawable.whale_portrait,
                    true);
            privateChat.setOnClickListener(view -> openConversation(null));
            LinearLayout.LayoutParams privateSize = new LinearLayout.LayoutParams(-1, -2);
            privateSize.topMargin = dp(14);
            content.addView(privateChat, privateSize);
        }

        LinearLayout nest = conversationCard("我的小窝", "装扮房间、互动陪伴与素材工坊", R.drawable.whale_portrait, false);
        GradientDrawable nestBg = gradient(20, 0x621E94B8, 0x525668EC);
        nestBg.setStroke(dp(1), 0x558EE8FF);
        pressDrawable(nest, nestBg);
        nest.setOnClickListener(view -> community().ownNest());
        content.addView(nest, topMargin(dp(10)));

        LinearLayout quickDock = row();
        LinearLayout.LayoutParams dockParams = topMargin(dp(12));
        quickDock.addView(quickTile(Glyph.SETTINGS, "鲸鱼与模型", () -> community().settings()),
                new LinearLayout.LayoutParams(0, -2, 1));
        LinearLayout.LayoutParams midTile = new LinearLayout.LayoutParams(0, -2, 1);
        midTile.leftMargin = dp(9);
        midTile.rightMargin = dp(9);
        quickDock.addView(quickTile(Glyph.WALLET, "用量与花费", () -> community().spending()), midTile);
        quickDock.addView(quickTile(Glyph.INVITE, "鲸鱼进群", () -> community().invitations()),
                new LinearLayout.LayoutParams(0, -2, 1));
        content.addView(quickDock, dockParams);

        if (!invitations.isEmpty()) {
            content.addView(sectionTitle("群聊邀请"), topMargin(dp(21)));
            for (ChatApi.Invitation invitation : new ArrayList<>(invitations)) {
                content.addView(invitationCard(invitation), topMargin(dp(9)));
            }
        }

        content.addView(sectionTitle(account.owner ? "我的群聊" : "已加入的群聊"),
                topMargin(dp(21)));
        if (groups.isEmpty()) {
            TextView emptyGroups = label(account.owner
                            ? "还没有群聊。创建一个群，再邀请朋友加入。"
                            : "还没有加入群聊。新建群聊或接受邀请后会显示在这里。",
                    13, SUB, false);
            emptyGroups.setPadding(dp(4), dp(10), dp(4), dp(10));
            content.addView(emptyGroups);
        } else {
            for (ChatApi.Group group : new ArrayList<>(groups)) {
                LinearLayout card = conversationCard(
                        group.name,
                        group.memberCount + " 位成员 · " + (group.owner ? "由你创建" : "群聊"),
                        R.drawable.whale_portrait,
                        false);
                card.setOnClickListener(view -> openConversation(group));
                content.addView(card, topMargin(dp(9)));
            }
        }
        {
            TextView create = action("＋ 新建群聊", PALE, CYAN, LINE_STRONG);
            create.setOnClickListener(view -> createGroupDialog());
            content.addView(create, topMargins(-1, dp(52), dp(12)));
        }
        insetAndShow(screen, BG);
    }

    private Community community() { return new Community(this, api, composer); }

    void runCommunityTask(Community.Task task) {
        ChatApi current = api;
        network.execute(() -> {
            if (current != api || isDestroyed()) return;
            try { task.run(); }
            catch (Exception error) { main.post(() -> { if (!isDestroyed() && current == api) toast(describe(error)); }); }
        });
    }

    private Consumer<String> whaleAvatarPicker;

    void chooseWhaleAvatar(Consumer<String> receiver) {
        whaleAvatarPicker = receiver;
        Community.pick(this, "image/*", Community.AVATAR);
    }

    void openCommunityNest(long whaleId, long groupId, JSONObject info, boolean owned) {
        openNest(whaleId, groupId, info, owned, false);
    }

    void openPersonalNest(ChatApi connection) {
        if (api != connection || account == null) return;
        openNest(account.id, 0, new JSONObject(), true, true);
    }

    private void openNest(long whaleId, long groupId, JSONObject info, boolean owned, boolean personal) {
        if (account == null || whaleNest != null) return;
        if (composer != null && composer.hasFocus()) closeKeyboard(composer);
        WhaleNest nest = new WhaleNest(this, api, whaleId, groupId, info, owned, personal);
        whaleNest = nest;
        nest.setOnDismissListener(dialog -> {
            if (whaleNest == nest) whaleNest = null;
        });
        nest.show();
    }

    private void closeWhaleNest() {
        if (whaleNest == null) return;
        whaleNest.dismiss();
        whaleNest = null;
    }

    private View homeHeader() {
        LinearLayout header = row();
        header.setPadding(dp(16), dp(11), dp(12), dp(11));
        header.setBackgroundColor(GLASS_HIGH);
        topAvatar = profileBadge(selfProfile, selfProfile.displayName, false, this::showProfileDrawer);
        header.addView(topAvatar, new LinearLayout.LayoutParams(dp(42), dp(42)));
        LinearLayout title = column();
        title.setPadding(dp(11), 0, 0, 0);
        title.addView(label(getString(R.string.app_name), 20, INK, true));
        title.addView(label(account == null ? "" : account.email, 11, SUB, false));
        header.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        TextView menu = action("⋯", PALE, INK, Color.TRANSPARENT);
        menu.setTextSize(22);
        menu.setOnClickListener(this::showMenu);
        header.addView(menu, new LinearLayout.LayoutParams(dp(44), dp(42)));
        return header;
    }

    private LinearLayout quickTile(Glyph glyph, String title, Runnable click) {
        LinearLayout tile = column();
        tile.setGravity(Gravity.CENTER);
        tile.setPadding(dp(8), dp(13), dp(8), dp(12));
        pressDrawable(tile, glassCard(18));
        tile.addView(new ComposerGlyph(glyph, CYAN), new LinearLayout.LayoutParams(dp(22), dp(22)));
        TextView caption = label(title, 12, INK, true);
        caption.setPadding(0, dp(7), 0, 0);
        tile.addView(caption);
        tile.setOnClickListener(view -> click.run());
        return tile;
    }

    private LinearLayout conversationCard(String title, String subtitle, int image, boolean hero) {
        LinearLayout card = row();
        card.setPadding(dp(15), dp(14), dp(14), dp(14));
        if (hero) {
            GradientDrawable bg = gradient(20, 0x562B92E8, 0x446F65F0);
            bg.setStroke(dp(1), 0x5588D8FF);
            pressDrawable(card, bg);
        } else {
            pressDrawable(card, glassCard(20));
        }
        card.addView(avatar(image), new LinearLayout.LayoutParams(dp(46), dp(46)));
        LinearLayout text = column();
        text.setPadding(dp(12), 0, 0, 0);
        text.addView(label(title, 16, INK, true));
        text.addView(label(subtitle, 12, hero ? 0xFFA6F4EC : SUB, false));
        card.addView(text, new LinearLayout.LayoutParams(0, -2, 1));
        TextView arrow = label("›", 24, CYAN, false);
        arrow.setGravity(Gravity.CENTER);
        card.addView(arrow, new LinearLayout.LayoutParams(dp(26), dp(42)));
        return card;
    }

    private TextView sectionTitle(String value) {
        TextView title = label(value, 14, NAVY, true);
        title.setPadding(dp(4), 0, 0, dp(6));
        return title;
    }

    private LinearLayout.LayoutParams topMargin(int value) {
        LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(-1, -2);
        size.topMargin = value;
        return size;
    }

    private LinearLayout.LayoutParams topMargins(int width, int height, int top) {
        LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(width, height);
        size.topMargin = top;
        return size;
    }

    private View invitationCard(ChatApi.Invitation invitation) {
        LinearLayout card = column();
        card.setPadding(dp(15), dp(14), dp(15), dp(14));
        card.setBackground(surface(0xE0183D4E, 17, 0x7764DFD1));
        card.addView(label(invitation.groupName, 16, INK, true));
        card.addView(label("来自 " + invitation.inviterName, 12, SUB, false));
        LinearLayout actions = row();
        actions.setPadding(0, dp(10), 0, 0);
        TextView accept = action("加入", BLUE, Color.WHITE, Color.TRANSPARENT);
        pressPrimary(accept, 13);
        TextView decline = action("拒绝", PALE, NAVY, LINE);
        actions.addView(accept, new LinearLayout.LayoutParams(0, dp(40), 1));
        LinearLayout.LayoutParams declineSize = new LinearLayout.LayoutParams(0, dp(40), 1);
        declineSize.leftMargin = dp(8);
        actions.addView(decline, declineSize);
        card.addView(actions, new LinearLayout.LayoutParams(-1, -2));
        accept.setOnClickListener(view -> respondInvitation(invitation, true));
        decline.setOnClickListener(view -> respondInvitation(invitation, false));
        return card;
    }

    private void openConversation(ChatApi.Group group) {
        if (api == null || account == null) return;
        closeVoiceComposer();
        stopAudio();
        conversationOpen = true;
        currentGroup = group;
        memberProfiles.clear();
        homeAvatar = null;
        homeProfileName = null;
        messages.clear();
        discardPending();
        clearDraftFiles();
        cursor = -1;
        moreHistory = false;
        loadingOlder = false;
        polling = false;
        nextMembershipSync = android.os.SystemClock.elapsedRealtime() + 30000;
        chatVisible = resumed;
        int generation = ++conversationGeneration;
        buildConversation(group);
        ChatApi target = api;
        network.execute(() -> {
            try {
                ChatApi.Page page = group == null ? target.recent() : target.groupRecent(group.id);
                main.post(() -> {
                    if (isDestroyed() || generation != conversationGeneration || api != target) return;
                    messages.clear();
                    applyProfiles(page);
                    merge(page.messages);
                    moreHistory = page.hasMore;
                    cursor = page.cursor;
                    refresh(true);
                    nextPoll(showReplyProgress(page));
                });
            } catch (Exception failure) {
                main.post(() -> {
                    if (isDestroyed() || generation != conversationGeneration || api != target) return;
                    if (expired(failure)) return;
                    connection("暂时无法加载", RED);
                    if (empty != null) empty.setText(describe(failure));
                    nextPoll(6000);
                });
            }
        });
    }

    private void buildConversation(ChatApi.Group group) {
        LinearLayout screen = column();
        screen.setBackgroundColor(Color.TRANSPARENT);
        LinearLayout header = row();
        header.setPadding(dp(10), dp(10), dp(11), dp(10));
        header.setBackgroundColor(GLASS_HIGH);
        TextView back = action("‹", PALE, INK, Color.TRANSPARENT);
        back.setTextSize(28);
        back.setContentDescription("返回会话列表");
        back.setOnClickListener(view -> showHome());
        LinearLayout.LayoutParams backSlot = new LinearLayout.LayoutParams(dp(42), dp(42));
        backSlot.rightMargin = dp(6);
        header.addView(back, backSlot);
        topAvatar = profileBadge(selfProfile, selfProfile.displayName, false, this::showProfileDrawer);
        header.addView(topAvatar, new LinearLayout.LayoutParams(dp(40), dp(40)));
        LinearLayout title = column();
        title.setPadding(dp(11), 0, 0, 0);
        TextView conversationName = label(group == null ? "我的鲸鱼" : group.name, 18, INK, true);
        conversationName.setSingleLine(true);
        conversationName.setEllipsize(TextUtils.TruncateAt.END);
        title.addView(conversationName);
        LinearLayout state = row();
        state.setPadding(0, dp(4), 0, 0);
        connectionDot = new View(this);
        connectionDot.setBackground(surface(SUB, 9, Color.TRANSPARENT));
        state.addView(connectionDot, new LinearLayout.LayoutParams(dp(7), dp(7)));
        status = label(group == null ? "专属私聊" : group.memberCount + " 位成员",
                11, SUB, false);
        status.setPadding(dp(6), 0, 0, 0);
        state.addView(status);
        title.addView(state);
        header.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        TextView menu = action("⋯", PALE, INK, Color.TRANSPARENT);
        menu.setTextSize(22);
        menu.setContentDescription("会话选项");
        menu.setOnClickListener(this::showMenu);
        header.addView(menu, new LinearLayout.LayoutParams(dp(42), dp(42)));
        screen.addView(header, new LinearLayout.LayoutParams(-1, -2));
        line(screen);

        FrameLayout center = new FrameLayout(this);
        list = new ListView(this);
        list.setDivider(null);
        list.setDividerHeight(0);
        list.setClipToPadding(false);
        list.setPadding(0, dp(8), 0, dp(10));
        list.setSelector(android.R.color.transparent);
        list.setTranscriptMode(ListView.TRANSCRIPT_MODE_DISABLED);
        LinearLayout older = column();
        older.setGravity(Gravity.CENTER);
        olderButton = action("加载更早的记录", PALE, CYAN, LINE);
        LinearLayout.LayoutParams olderSize = new LinearLayout.LayoutParams(-2, -2);
        olderSize.setMargins(0, dp(8), 0, dp(6));
        older.addView(olderButton, olderSize);
        olderButton.setVisibility(View.GONE);
        olderButton.setOnClickListener(view -> loadOlder());
        list.addHeaderView(older, null, false);
        adapter = new Timeline();
        list.setAdapter(adapter);
        center.addView(list, new FrameLayout.LayoutParams(-1, -1));
        empty = label("正在加载聊天记录…", 14, NAVY, false);
        empty.setGravity(Gravity.CENTER);
        empty.setPadding(dp(20), dp(13), dp(20), dp(13));
        empty.setBackground(glassCard(18));
        center.addView(empty, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));
        screen.addView(center, new LinearLayout.LayoutParams(-1, 0, 1));

        LinearLayout mediaComposer = column();
        GradientDrawable capsuleBg = new GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                new int[]{0xC217294E, 0xB8101E3A});
        capsuleBg.setCornerRadius(dp(24));
        capsuleBg.setStroke(dp(1), 0x469AD8FF);
        mediaComposer.setBackground(capsuleBg);
        mediaComposer.setElevation(dp(8));
        draftFileRow = row();
        draftFileRow.setPadding(dp(12), dp(4), dp(12), 0);
        android.widget.HorizontalScrollView files = new android.widget.HorizontalScrollView(this);
        files.setHorizontalScrollBarEnabled(false);
        files.addView(draftFileRow);
        mediaComposer.addView(files);
        LinearLayout input = row();
        input.setGravity(Gravity.BOTTOM);
        input.setPadding(dp(10), dp(8), dp(10), dp(2));
        input.setBackgroundColor(Color.TRANSPARENT);
        composer = new EditText(this);
        composer.setBackgroundColor(Color.TRANSPARENT);
        composer.setTextColor(INK);
        composer.setHintTextColor(SUB);
        composer.setTextSize(15.5f);
        composer.setHint(group == null ? "给我的鲸鱼发消息…" : "和群友说点什么…");
        composer.setInputType(InputType.TYPE_CLASS_TEXT
                | InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        composer.setPadding(dp(10), dp(9), dp(10), dp(9));
        composer.setMinHeight(dp(44));
        composer.setMaxLines(4);
        EditText inputField = composer;
        composer.addTextChangedListener(new android.text.TextWatcher() {
            public void beforeTextChanged(CharSequence text, int start, int count, int after) {}
            public void onTextChanged(CharSequence text, int start, int before, int count) {}
            public void afterTextChanged(android.text.Editable text) {
                if (inputField == composer && inputField.hasFocus() && text.length() > 0) signalTyping();
            }
        });
        composer.setFilters(new InputFilter[]{new InputFilter.LengthFilter(4000)});
        input.addView(composer, new LinearLayout.LayoutParams(0, -2, 1));
        TextView send = action("发送", BLUE, Color.WHITE, Color.TRANSPARENT);
        pressPrimary(send, 18);
        send.setOnClickListener(view -> queueMessage());
        LinearLayout.LayoutParams sendSize = new LinearLayout.LayoutParams(dp(66), dp(42));
        sendSize.leftMargin = dp(6);
        input.addView(send, sendSize);
        messageInput = input;
        mediaComposer.addView(input, new LinearLayout.LayoutParams(-1, -2));

        LinearLayout tools = row();
        tools.setPadding(dp(8), 0, dp(8), dp(4));
        addComposerTool(tools, Glyph.MICROPHONE, "语音", this::openVoiceComposer);
        addComposerTool(tools, Glyph.PHOTO, "图片", () -> pickChatFile("image"));
        addComposerTool(tools, Glyph.VIDEO, "视频", () -> pickChatFile("video"));
        addComposerTool(tools, Glyph.SMILE, "表情", this::toggleStickerShelf);
        composerTools = tools;
        mediaComposer.addView(tools, new LinearLayout.LayoutParams(-1, -2));
        mediaComposer.addView(buildStickerShelf(), new LinearLayout.LayoutParams(-1, -2));
        mediaComposer.addView(buildVoiceComposer(), new LinearLayout.LayoutParams(-1, -2));
        LinearLayout.LayoutParams composerSlot = new LinearLayout.LayoutParams(-1, -2);
        composerSlot.setMargins(dp(12), dp(4), dp(12), dp(10));
        screen.addView(mediaComposer, composerSlot);
        updateDraftFileRow();
        insetAndShow(screen, BG);
        connection("正在连接", SUB);
    }

    private void connection(String text, int dot) {
        if (!conversationOpen || status == null || connectionDot == null) return;
        status.setText(text);
        connectionDot.setBackground(surface(dot, 9, Color.TRANSPARENT));
    }

    private void poll() {
        if (!resumed || !conversationOpen || polling || api == null || account == null) return;
        polling = true;
        ChatApi target = api;
        ChatApi.Group targetGroup = currentGroup;
        int generation = conversationGeneration;
        long position = cursor;
        network.execute(() -> {
            try {
                ChatApi.Page page = targetGroup == null
                        ? (position < 0 ? target.recent() : target.after(position))
                        : (position < 0 ? target.groupRecent(targetGroup.id)
                        : target.groupAfter(targetGroup.id, position));
                main.post(() -> {
                    if (isDestroyed() || generation != conversationGeneration
                            || api != target || !conversationOpen) return;
                    polling = false;
                    if (position < 0) moreHistory = page.hasMore;
                    cursor = Math.max(cursor, page.cursor);
                    boolean profileChanged = applyProfiles(page);
                    if (!page.messages.isEmpty() || position < 0 || profileChanged) {
                        merge(page.messages);
                        refresh(position < 0);
                    }
                    int interval = showReplyProgress(page);
                    if (targetGroup != null && android.os.SystemClock.elapsedRealtime() >= nextMembershipSync) {
                        nextMembershipSync = android.os.SystemClock.elapsedRealtime() + 30000;
                        refreshGroups(false);
                    }
                    nextPoll(position >= 0 && page.cursor > position && page.hasMore ? 80 : interval);
                });
            } catch (Exception failure) {
                main.post(() -> {
                    if (isDestroyed() || generation != conversationGeneration || api != target) return;
                    polling = false;
                    if (expired(failure)) return;
                    if (failure instanceof ChatApi.ApiError
                            && ((ChatApi.ApiError) failure).status == 404
                            && targetGroup != null) {
                        toast("你已经不在这个群聊里。");
                        showHome();
                        refreshGroups(false);
                        return;
                    }
                    connection("连接中断，正在重试", RED);
                    if (messages.isEmpty() && pending.isEmpty() && empty != null) {
                        empty.setText(describe(failure));
                    }
                    nextPoll(6000);
                });
            }
        });
    }

    private void nextPoll(long milliseconds) {
        main.removeCallbacks(update);
        if (resumed && conversationOpen) main.postDelayed(update, milliseconds);
    }

    private void loadOlder() {
        if (loadingOlder || messages.isEmpty() || !moreHistory || api == null) return;
        ChatApi.Message first = messages.values().stream().min(CHRONOLOGICAL).orElse(null);
        if (first == null) return;
        loadingOlder = true;
        olderButton.setText("正在加载…");
        ChatApi target = api;
        ChatApi.Group targetGroup = currentGroup;
        int generation = conversationGeneration;
        network.execute(() -> {
            try {
                ChatApi.Page page = targetGroup == null
                        ? target.before(first.id)
                        : target.groupBefore(targetGroup.id, first.id);
                main.post(() -> {
                    if (isDestroyed() || generation != conversationGeneration || api != target) return;
                    loadingOlder = false;
                    moreHistory = page.hasMore;
                    merge(page.messages);
                    refresh(false);
                });
            } catch (Exception failure) {
                main.post(() -> {
                    if (isDestroyed() || generation != conversationGeneration || api != target) return;
                    loadingOlder = false;
                    if (expired(failure)) return;
                    olderButton.setText("重试加载记录");
                    toast(describe(failure));
                });
            }
        });
    }

    private void merge(List<ChatApi.Message> rows) {
        for (ChatApi.Message row : rows) {
            messages.put(row.id, row);
            if (!row.clientId.isEmpty()) {
                Pending matched = pending.remove(row.clientId);
                if (matched != null) matched.dispose();
            }
        }
    }

    private void queueMessage() {
        if (api == null || !conversationOpen || composer == null) return;
        String text = composer.getText().toString().trim();
        if (text.isEmpty() && draftFiles.isEmpty()) return;
        if (!draftFiles.isEmpty() && attachmentOutboxFull()) {
            toast("请先完成前几条附件消息的发送。");
            return;
        }
        Pending item = new Pending(text, new ArrayList<>(draftFiles), null);
        pending.put(item.id, item);
        draftFiles.clear();
        updateDraftFileRow();
        composer.setText("");
        send(item);
    }

    private boolean attachmentOutboxFull() {
        return pending.values().stream().filter(item -> item.voice != null || !item.files.isEmpty()).count() >= 2;
    }

    private void queueVoice() {
        if (api == null || !conversationOpen || voiceClip == null) return;
        if (attachmentOutboxFull()) {
            toast("请先完成前几条附件消息的发送。");
            return;
        }
        Pending item = new Pending("", java.util.Collections.emptyList(), voiceClip);
        pending.put(item.id, item);
        closeVoiceComposer();
        send(item);
    }

    private void send(Pending item) {
        if (item.sending || api == null) return;
        item.sending = true;
        item.failure = null;
        refresh(true);
        ChatApi target = api;
        ChatApi.Group group = currentGroup;
        int generation = conversationGeneration;
        network.execute(() -> {
            try {
                ChatApi.Message message;
                if (item.voice != null) {
                    if (item.abandoned) return;
                    message = target.sendVoice(group == null ? 0 : group.id, item.id, item.voice.wav);
                } else if (item.files.isEmpty()) {
                    message = group == null ? target.send(item.id, item.text, null, 0)
                            : target.sendGroup(group.id, item.id, item.text, null, 0);
                } else {
                    JSONArray media = new JSONArray();
                    for (ChatDraftFile file : item.files) {
                        JSONObject attachment = new JSONObject().put("offset", item.text.length());
                        if (file.stickerId > 0) attachment.put("stickerId", file.stickerId);
                        else attachment.put("assetId", target.upload(file.file, file.kind, file.uploadId, id -> file.uploadId = id));
                        media.put(attachment);
                    }
                    if (item.abandoned) return;
                    message = target.sendMedia(group == null ? 0 : group.id, item.id, item.text, media);
                }
                main.post(() -> {
                    if (isDestroyed() || generation != conversationGeneration || api != target) return;
                    pending.remove(item.id);
                    item.dispose();
                    messages.put(message.id, message);
                    refresh(false);
                    nextPoll(250);
                });
            } catch (Exception failure) {
                main.post(() -> {
                    if (isDestroyed() || generation != conversationGeneration || api != target) return;
                    if (expired(failure) || !pending.containsKey(item.id)) return;
                    item.sending = false;
                    item.failure = describe(failure);
                    refresh(false);
                    nextPoll(2500);
                });
            } finally { if (item.abandoned || isDestroyed()) item.dispose(); }
        });
    }

    private void discardPending() {
        for (Pending item : pending.values()) {
            item.abandoned = true;
            if (!item.sending) item.dispose();
        }
        pending.clear();
    }

    private void clearDraftFiles() {
        for (ChatDraftFile file : draftFiles) file.dispose();
        draftFiles.clear();
    }

    private void refresh(boolean forceBottom) {
        if (list == null || adapter == null) return;
        boolean tail = forceBottom || list.getLastVisiblePosition() >= list.getCount() - 2;
        int first = list.getFirstVisiblePosition();
        View firstChild = list.getChildAt(0);
        int previousTop = firstChild == null ? 0 : firstChild.getTop();
        Row anchor = first <= list.getHeaderViewsCount() ? null
                : adapter.item(first - list.getHeaderViewsCount());
        adapter.update();
        olderButton.setText(loadingOlder ? "正在加载…" : "加载更早的记录");
        olderButton.setVisibility(moreHistory ? View.VISIBLE : View.GONE);
        boolean noRows = adapter.getCount() == 0;
        empty.setVisibility(noRows ? View.VISIBLE : View.GONE);
        if (noRows) {
            empty.setText(currentGroup == null
                    ? "还没有消息。打个招呼开始聊天吧。"
                    : "群聊还很安静，来开启第一个话题吧。");
        }
        if (tail && !noRows) {
            list.setSelection(list.getCount() - 1);
        } else if (anchor != null) {
            int position = adapter.position(anchor.key);
            if (position >= 0) {
                list.setSelectionFromTop(position + list.getHeaderViewsCount(), previousTop);
            }
        }
    }

    private void showMenu(View anchor) {
        PopupMenu menu = new PopupMenu(this, anchor);
        int index = 1;
        int membersId = -1;
        int inviteId = -1;
        if (conversationOpen && currentGroup != null) {
            membersId = index;
            menu.getMenu().add(0, index++, 0, "查看群成员");
            if (currentGroup.owner) {
                inviteId = index;
                menu.getMenu().add(0, index++, 1, "邀请群友");
            }
        }
        if (account != null && account.owner) {
            menu.getMenu().add(0, index++, 2,
                    sessions.backgroundEnabled() ? "关闭后台提醒" : "开启后台提醒");
        }
        int whalesId = index++;
        if (currentGroup != null) menu.getMenu().add(0, whalesId, 3, "群里的鲸鱼");
        int settingsId = index++;
        menu.getMenu().add(0, settingsId, 3, "鲸鱼与模型");
        int privateSettingsId = index++;
        if (currentGroup == null) menu.getMenu().add(0, privateSettingsId, 3, "私聊设置");
        int spendingId = index++;
        menu.getMenu().add(0, spendingId, 3, "用量与花费");
        int whaleInvitesId = index++;
        menu.getMenu().add(0, whaleInvitesId, 3, "鲸鱼进群");
        int nestId = index;
        menu.getMenu().add(0, index++, 3, "我的小窝");
        int refreshId = index;
        menu.getMenu().add(0, index++, 4, "刷新群聊列表");
        int logoutId = index;
        menu.getMenu().add(0, index, 5, "退出登录");
        final int memberAction = membersId;
        final int inviteAction = inviteId;
        final int refreshAction = refreshId;
        final int logoutAction = logoutId;
        menu.setOnMenuItemClickListener(item -> {
            if (item.getItemId() == memberAction) {
                showMembers();
                return true;
            }
            if (item.getItemId() == inviteAction) {
                inviteDialog();
                return true;
            }
            if (item.getItemId() == whalesId && currentGroup != null) { community().group(currentGroup.id); return true; }
            if (item.getItemId() == settingsId) { community().settings(); return true; }
            if (item.getItemId() == privateSettingsId && currentGroup == null) { community().privateBehavior(); return true; }
            if (item.getItemId() == spendingId) { community().spending(); return true; }
            if (item.getItemId() == whaleInvitesId) { community().invitations(); return true; }
            if (item.getItemId() == nestId) {
                community().ownNest();
                return true;
            }
            if (item.getItemId() == refreshAction) {
                refreshGroups(true);
                return true;
            }
            if (item.getItemId() == logoutAction) {
                signOut();
                return true;
            }
            if (account != null && account.owner) {
                toggleBackgroundNotifications();
                return true;
            }
            return false;
        });
        menu.show();
    }

    private void refreshGroups(boolean showMessage) {
        if (api == null) return;
        ChatApi target = api;
        int generation = interactionGeneration;
        network.execute(() -> {
            try {
                ChatApi.Groups result = target.groups();
                main.post(() -> {
                    if (isDestroyed() || api != target || generation != interactionGeneration) return;
                    applyGroups(result);
                    if (showMessage) toast("群聊列表已刷新");
                    if (conversationOpen && currentGroup != null
                            && groups.stream().noneMatch(group -> group.id == currentGroup.id)) {
                        currentGroup = null;
                        showHome();
                    } else if (!conversationOpen) {
                        showHome();
                    }
                });
            } catch (Exception failure) {
                main.post(() -> {
                    if (isDestroyed() || api != target) return;
                    if (expired(failure)) return;
                    if (showMessage) toast(describe(failure));
                });
            }
        });
    }

    private void applyGroups(ChatApi.Groups result) {
        if (updateSelfProfile(result.selfProfile) && conversationOpen) refresh(false);
        groups.clear();
        groups.addAll(result.groups);
        invitations.clear();
        invitations.addAll(result.invitations);
        if (currentGroup != null) {
            ChatApi.Group updated = groups.stream()
                    .filter(group -> group.id == currentGroup.id)
                    .findFirst().orElse(null);
            if (updated != null) currentGroup = updated;
        }
    }

    private void respondInvitation(ChatApi.Invitation invitation, boolean accept) {
        if (api == null) return;
        ChatApi target = api;
        network.execute(() -> {
            try {
                if (accept) target.acceptInvitation(invitation.id);
                else target.declineInvitation(invitation.id);
                ChatApi.Groups result = target.groups();
                main.post(() -> {
                    if (isDestroyed() || api != target) return;
                    applyGroups(result);
                    if (accept) {
                        ChatApi.Group joined = groups.stream()
                                .filter(group -> group.id == invitation.groupId)
                                .findFirst().orElse(null);
                        if (joined != null) openConversation(joined);
                        else showHome();
                    } else {
                        showHome();
                        toast("已拒绝邀请");
                    }
                });
            } catch (Exception failure) {
                main.post(() -> {
                    if (expired(failure)) return;
                    toast(describe(failure));
                });
            }
        });
    }

    private void createGroupDialog() {
        if (account == null) return;
        EditText name = field("群聊名称", InputType.TYPE_CLASS_TEXT);
        LinearLayout body = column();
        body.setBackgroundColor(BG);
        body.setPadding(dp(22), dp(14), dp(22), dp(8));
        body.addView(label("创建一个和群友聊天的地方", 20, INK, true));
        body.addView(label("群友只能看到加入群聊之后的消息。", 12, SUB, false));
        addField(body, "群名称", name, 16);
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setView(body).setNegativeButton("取消", null)
                .setPositiveButton("创建", null).create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener(view -> {
                    String value = name.getText().toString().trim();
                    if (value.isEmpty()) {
                        name.setError("请填写群名称");
                        return;
                    }
                    dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false);
                    ChatApi target = api;
                    network.execute(() -> {
                        try {
                            ChatApi.Group created = target.createGroup(value);
                            ChatApi.Groups result = target.groups();
                            main.post(() -> {
                                dialog.dismiss();
                                applyGroups(result);
                                ChatApi.Group fresh = groups.stream()
                                        .filter(group -> group.id == created.id)
                                        .findFirst().orElse(created);
                                openConversation(fresh);
                            });
                        } catch (Exception failure) {
                            main.post(() -> {
                                dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
                                toast(describe(failure));
                            });
                        }
                    });
                }));
        dialog.show();
    }

    private void inviteDialog() {
        if (currentGroup == null || !currentGroup.owner) return;
        ChatApi.Group group = currentGroup;
        EditText email = field("对方注册邮箱",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        LinearLayout body = column();
        body.setBackgroundColor(BG);
        body.setPadding(dp(22), dp(14), dp(22), dp(8));
        body.addView(label("邀请群友", 20, INK, true));
        body.addView(label(group.name + " · 对方接受后即可加入", 12, SUB, false));
        addField(body, "邮箱", email, 16);
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setView(body).setNegativeButton("取消", null)
                .setPositiveButton("发送邀请", null).create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener(view -> {
                    String value = email.getText().toString().trim();
                    if (!value.matches("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")) {
                        email.setError("请输入有效邮箱");
                        return;
                    }
                    dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false);
                    network.execute(() -> {
                        try {
                            api.invite(group.id, value);
                            main.post(() -> {
                                dialog.dismiss();
                                toast("邀请已发送");
                            });
                        } catch (Exception failure) {
                            main.post(() -> {
                                dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
                                toast(describe(failure));
                            });
                        }
                    });
                }));
        dialog.show();
    }

    private void showMembers() {
        if (currentGroup == null || api == null) return;
        ChatApi.Group group = currentGroup;
        ChatApi target = api;
        network.execute(() -> {
            try {
                List<ChatApi.Member> members = target.members(group.id);
                main.post(() -> {
                    if (isDestroyed() || api != target) return;
                    showMembersDialog(group, members);
                });
            } catch (Exception failure) {
                main.post(() -> {
                    if (!expired(failure)) toast(describe(failure));
                });
            }
        });
    }

    private void showMembersDialog(ChatApi.Group group, List<ChatApi.Member> members) {
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BG);
        scroll.setPadding(dp(18), dp(14), dp(18), dp(10));
        LinearLayout body = column();
        body.addView(label(group.name, 21, INK, true));
        body.addView(label(members.size() + " 位成员", 12, SUB, false));
        scroll.addView(body);
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setView(scroll).setPositiveButton("关闭", null).create();
        for (ChatApi.Member member : members) {
            LinearLayout card = row();
            card.setPadding(dp(12), dp(10), dp(10), dp(10));
            card.setBackground(glassCard(14));
            TextView initial = label(member.displayName.isEmpty() ? "鲸" : member.displayName.substring(0, 1),
                    16, Color.WHITE, true);
            initial.setGravity(Gravity.CENTER);
            initial.setBackground(surface(member.owner() ? 0xFF1A8C9C : BLUE_DARK, 20, LINE_STRONG));
            card.addView(initial, new LinearLayout.LayoutParams(dp(40), dp(40)));
            LinearLayout text = column();
            text.setPadding(dp(11), 0, 0, 0);
            text.addView(label(member.displayName + (member.owner() ? " · 群主" : ""),
                    14, INK, true));
            if (!member.email.isEmpty()) text.addView(label(member.email, 11, SUB, false));
            card.addView(text, new LinearLayout.LayoutParams(0, -2, 1));
            if (group.owner && account != null && !member.owner() && member.id != account.id) {
                TextView remove = action("移出", PALE, RED, Color.TRANSPARENT);
                remove.setTextSize(12);
                remove.setOnClickListener(view -> new AlertDialog.Builder(this)
                        .setTitle("移出群聊")
                        .setMessage("确定把 " + member.displayName + " 移出这个群聊？")
                        .setNegativeButton("取消", null)
                        .setPositiveButton("移出", (confirm, which) -> {
                            dialog.dismiss();
                            network.execute(() -> {
                                try {
                                    api.removeMember(group.id, member.id);
                                    main.post(() -> {
                                        toast("已移出群聊");
                                        refreshGroups(false);
                                    });
                                } catch (Exception failure) {
                                    main.post(() -> toast(describe(failure)));
                                }
                            });
                        }).show());
                card.addView(remove, new LinearLayout.LayoutParams(dp(58), dp(38)));
            }
            LinearLayout.LayoutParams cardSize = new LinearLayout.LayoutParams(-1, -2);
            cardSize.topMargin = dp(9);
            body.addView(card, cardSize);
        }
        dialog.show();
    }

    private boolean canNotify() {
        return (Build.VERSION.SDK_INT < 33
                || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED)
                && getSystemService(NotificationManager.class).areNotificationsEnabled();
    }

    private void requestBackground() {
        if (account == null || !account.owner) {
            toast("后台提醒目前仅支持管理员的私聊会话。");
            return;
        }
        if (cursor < 0) {
            toast("请先打开「我的鲸鱼」私聊后再开启提醒。");
            return;
        }
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},
                    NOTIFICATION_REQUEST);
        } else if (canNotify()) {
            startBackground(true);
        } else {
            toast("请在系统设置中允许" + getString(R.string.app_name) + "的通知。");
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(requestCode, permissions, grants);
        if (requestCode == MICROPHONE_REQUEST) {
            if (grants.length == 0 || grants[0] != PackageManager.PERMISSION_GRANTED) {
                toast("请在系统设置中允许" + getString(R.string.app_name) + "使用麦克风。");
            }
            return;
        }
        if (requestCode == NOTIFICATION_REQUEST && account != null && account.owner && canNotify()) {
            startBackground(true);
        }
    }

    private void startBackground(boolean tellUser) {
        sessions.setBackgroundEnabled(true);
        try {
            ChatNotifier.start(this);
            if (tellUser) toast("已开启后台提醒");
        } catch (RuntimeException failure) {
            sessions.setBackgroundEnabled(false);
            if (tellUser) toast("无法启动后台提醒，请稍后重试。");
        }
    }

    private void signOut() {
        new AlertDialog.Builder(this)
                .setTitle("退出登录")
                .setMessage("退出后会清除本机登录会话。聊天记录不会被删除。")
                .setNegativeButton("取消", null)
                .setPositiveButton("退出", (dialog, which) -> {
                    ChatApi target = api;
                    exitSession(null);
                    if (target != null) {
                        network.execute(() -> {
                            try {
                                target.logout();
                            } catch (Exception ignored) {
                                // The local session is already gone.
                            }
                        });
                    }
                }).show();
    }

    private void exitSession(String warning) {
        closeWhaleNest();
        interactionGeneration++;
        conversationGeneration++;
        api = null;
        account = null;
        selfProfile = null;
        topAvatar = homeAvatar = null;
        homeProfileName = null;
        avatarPicker = null;
        avatarCache.evictAll();
        avatarFailures.evictAll();
        avatarRequests.clear();
        memberProfiles.clear();
        profileBusy = false;
        currentGroup = null;
        closeVoiceComposer();
        conversationOpen = false;
        stopAudio();
        if (composer != null) closeKeyboard(composer);
        chatPictures.evictAll();
        sessions.forgetSession();
        ChatNotifier.stop(this);
        groups.clear();
        invitations.clear();
        messages.clear();
        discardPending();
        clearDraftFiles();
        probeAuthStatus(warning);
    }

    private boolean expired(Exception error) {
        if (error instanceof ChatApi.ApiError && ((ChatApi.ApiError) error).status == 401) {
            exitSession("登录会话已失效，请重新登录。");
            return true;
        }
        return false;
    }

    private String describe(Exception error) {
        if (error instanceof javax.net.ssl.SSLPeerUnverifiedException
                || hasCertificateCause(error)) {
            return "服务器证书验证失败，请检查地址和证书指纹。";
        }
        if (error instanceof javax.net.ssl.SSLException) {
            return "HTTPS 握手未完成。可以切换 Wi-Fi 或移动数据后重试。";
        }
        if (error instanceof java.net.SocketTimeoutException) {
            return "连接超时，请检查网络和服务器是否在线。";
        }
        if (error instanceof java.net.UnknownHostException
                || error instanceof java.net.ConnectException) {
            return "暂时无法连接服务器，请检查网络。";
        }
        if (error instanceof ChatApi.ApiError && error.getMessage() != null) {
            return error.getMessage();
        }
        return "暂时无法完成请求，请稍后再试。";
    }

    private static boolean hasCertificateCause(Throwable error) {
        for (Throwable cause = error; cause != null; cause = cause.getCause()) {
            if (cause instanceof java.security.cert.CertificateException) return true;
        }
        return false;
    }

    private void closeKeyboard(View view) {
        InputMethodManager manager = getSystemService(InputMethodManager.class);
        if (manager != null) manager.hideSoftInputFromWindow(view.getWindowToken(), 0);
    }

    private void toast(String text) {
        Toast.makeText(this, text, Toast.LENGTH_SHORT).show();
    }


    private void addComposerTool(LinearLayout target, Glyph glyph, String title, Runnable click) {
        LinearLayout button = row();
        button.setGravity(Gravity.CENTER);
        button.setFocusable(true);
        button.setContentDescription(title);
        pressBackground(button, Color.TRANSPARENT, 12, Color.TRANSPARENT);
        button.addView(new ComposerGlyph(glyph, CYAN), new LinearLayout.LayoutParams(dp(19), dp(19)));
        TextView text = label(title, 13, NAVY, false);
        text.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        text.setPadding(dp(5), 0, 0, 0);
        button.addView(text);
        target.addView(button, new LinearLayout.LayoutParams(0, dp(46), 1));
        button.setOnClickListener(view -> click.run());
    }

    private TextView stickerShelfButton(String glyph, String title) {
        TextView button = action(glyph, PALE, CYAN, LINE);
        button.setTextSize(22);
        button.setContentDescription(title);
        button.setPadding(0, 0, 0, 0);
        return button;
    }

    private LinearLayout buildVoiceComposer() {
        voiceComposer = column();
        voiceComposer.setVisibility(View.GONE);
        voiceComposer.setPadding(dp(12), dp(9), dp(12), dp(9));

        LinearLayout summary = row();
        summary.setBackground(glassCard(16));
        summary.setPadding(dp(13), dp(10), dp(13), dp(10));
        summary.addView(new ComposerGlyph(Glyph.WAVE, CYAN), new LinearLayout.LayoutParams(dp(22), dp(22)));
        voiceStatus = label("", 15, INK, true);
        voiceStatus.setPadding(dp(9), 0, 0, 0);
        voiceStatus.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        summary.addView(voiceStatus, new LinearLayout.LayoutParams(0, -2, 1));
        voiceClock = label("0:00", 18, CYAN, true);
        voiceClock.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        summary.addView(voiceClock);
        voiceComposer.addView(summary, new LinearLayout.LayoutParams(-1, -2));

        LinearLayout controls = row();
        voiceCancel = action("返回", PALE, NAVY, LINE);
        voicePreviewButton = action("试听", PALE, CYAN, LINE);
        voicePrimary = action("开始录音", BLUE, Color.WHITE, Color.TRANSPARENT);
        pressPrimary(voicePrimary, 15);
        for (TextView button : new TextView[]{voiceCancel, voicePreviewButton, voicePrimary}) {
            LinearLayout.LayoutParams slot = new LinearLayout.LayoutParams(0, -2, 1);
            slot.leftMargin = button == voiceCancel ? 0 : dp(8);
            button.setMinHeight(dp(48));
            button.setPadding(dp(6), dp(9), dp(6), dp(9));
            controls.addView(button, slot);
        }
        voiceCancel.setOnClickListener(view -> {
            if (voiceRecording != null) cancelVoiceRecording();
            else if (voiceClip != null) discardVoiceClip();
            else closeVoiceComposer();
        });
        voicePreviewButton.setOnClickListener(view -> playVoicePreview());
        voicePrimary.setOnClickListener(view -> {
            if (voiceRecording != null) {
                voiceRecording.stop();
                updateVoiceComposer();
            } else if (voiceClip != null) queueVoice();
            else startVoiceRecording();
        });
        voiceComposer.addView(controls, topMargin(8));
        return voiceComposer;
    }

    private void openVoiceComposer() {
        if (!conversationOpen || api == null) return;
        closeKeyboard(composer);
        composer.clearFocus();
        stickerShelf.setVisibility(View.GONE);
        draftFileRow.setVisibility(View.GONE);
        messageInput.setVisibility(View.GONE);
        composerTools.setVisibility(View.GONE);
        voiceComposer.setVisibility(View.VISIBLE);
        updateVoiceComposer();
    }

    private void closeVoiceComposer() {
        cancelVoiceRecording();
        discardVoiceClip();
        if (voiceComposer == null || voiceComposer.getVisibility() != View.VISIBLE) return;
        voiceComposer.setVisibility(View.GONE);
        messageInput.setVisibility(View.VISIBLE);
        composerTools.setVisibility(View.VISIBLE);
        draftFileRow.setVisibility(draftFiles.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private void startVoiceRecording() {
        if (!resumed || !conversationOpen) return;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MICROPHONE_REQUEST);
            return;
        }
        stopAudio();
        refresh(false);
        VoiceRecording recording = new VoiceRecording();
        voiceRecording = recording;
        tickVoiceComposer();
        voiceWork.execute(() -> {
            VoiceRecording.Clip clip = null;
            String error = null;
            try {
                clip = recording.capture();
            } catch (IOException failure) {
                error = failure.getMessage();
            } catch (RuntimeException failure) {
                error = "无法录音，请检查麦克风权限或设备占用。";
            }
            VoiceRecording.Clip result = clip;
            String warning = error;
            main.post(() -> {
                if (voiceRecording != recording || isDestroyed()) return;
                voiceRecording = null;
                voiceClip = result;
                main.removeCallbacks(voiceTick);
                updateVoiceComposer();
                if (warning != null) toast(warning);
            });
        });
    }

    private void cancelVoiceRecording() {
        if (voiceRecording == null) return;
        voiceRecording.cancel();
        voiceRecording = null;
        main.removeCallbacks(voiceTick);
        updateVoiceComposer();
    }

    private void discardVoiceClip() {
        if (voiceClip == null) return;
        voiceClip = null;
        if (VOICE_PREVIEW.equals(audioUrl)) stopAudio();
        updateVoiceComposer();
    }

    private void tickVoiceComposer() {
        if (voiceRecording == null) return;
        updateVoiceComposer();
        main.postDelayed(voiceTick, 200);
    }

    private void updateVoiceComposer() {
        if (voiceComposer == null) return;
        boolean recording = voiceRecording != null;
        boolean ready = voiceClip != null;
        boolean finishing = recording && voiceRecording.windingDown();
        voiceStatus.setText(finishing ? "正在处理录音…" : recording ? "录音中" : ready ? "语音待发送" : "最多录制 60 秒");
        voiceStatus.setTextColor(recording && !finishing ? RED : INK);
        voiceClock.setText(voiceTime(recording ? voiceRecording.durationMs() : ready ? Math.max(1000, voiceClip.durationMs) : 0));
        voiceCancel.setText(recording ? "取消" : ready ? "删除" : "返回");
        voicePreviewButton.setVisibility(ready ? View.VISIBLE : View.GONE);
        voicePreviewButton.setText(VOICE_PREVIEW.equals(audioUrl) ? "停止试听" : "试听");
        voicePrimary.setText(recording ? "停止录音" : ready ? "发送语音" : "开始录音");
        voicePrimary.setEnabled(!finishing);
        voicePrimary.setAlpha(finishing ? 0.6f : 1f);
    }

    private static String voiceTime(int durationMs) {
        int seconds = durationMs / 1000;
        return String.format(Locale.ROOT, "%d:%02d", seconds / 60, seconds % 60);
    }

    private void pickChatFile(String purpose) {
        if (api == null || !conversationOpen) return;
        boolean video = "video".equals(purpose);
        boolean multiple = "image".equals(purpose);
        String mime = video ? "video/*" : "image/*";
        pickerPurpose = purpose;
        imagePickerApi = api;
        imagePickerGeneration = conversationGeneration;
        if (Build.VERSION.SDK_INT >= 33) {
            Intent photos = new Intent(android.provider.MediaStore.ACTION_PICK_IMAGES).setType(mime);
            if (multiple) {
                photos.putExtra(android.provider.MediaStore.EXTRA_PICK_IMAGES_MAX, 8);
                if (Build.VERSION.SDK_INT >= 35) photos.putExtra(android.provider.MediaStore.EXTRA_PICK_IMAGES_IN_ORDER, true);
            }
            try { startActivityForResult(photos, PICK_CHAT_IMAGE); return; }
            catch (android.content.ActivityNotFoundException ignored) { }
        }
        Intent files = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(mime).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        try { startActivityForResult(files, PICK_CHAT_IMAGE); }
        catch (android.content.ActivityNotFoundException failure) {
            imagePickerApi = null;
            toast("这台设备没有可用的相册。");
        }
    }

    private void receiveChatImage(int result, Intent data) {
        ChatApi target = imagePickerApi;
        int generation = imagePickerGeneration;
        String purpose = pickerPurpose;
        imagePickerApi = null;
        if (result != RESULT_OK || data == null || target == null || api != target || conversationGeneration != generation) return;
        List<Uri> chosen = new ArrayList<>();
        android.content.ClipData clip = data.getClipData();
        if (clip != null) {
            for (int i = 0; i < Math.min(clip.getItemCount(), 8); i++) {
                Uri uri = clip.getItemAt(i).getUri();
                if (uri != null) chosen.add(uri);
            }
        } else if (data.getData() != null) chosen.add(data.getData());
        boolean video = "video".equals(purpose);
        boolean sticker = "sticker".equals(purpose);
        network.execute(() -> {
            List<ChatDraftFile> ready = new ArrayList<>();
            String error = null;
            for (Uri uri : chosen) {
                ChatDraftFile file = null;
                try {
                    file = copyChatSelection(uri, video);
                    if (sticker) {
                        String id = target.upload(file.file, "image", null, value -> { });
                        target.saveUploadedSticker(id);
                    } else {
                        ready.add(file);
                        file = null;
                    }
                } catch (Exception failure) { error = failure.getMessage(); }
                finally { if (file != null) file.dispose(); }
            }
            String failure = error;
            main.post(() -> {
                if (isDestroyed() || api != target || generation != conversationGeneration) {
                    for (ChatDraftFile item : ready) item.dispose();
                    return;
                }
                if (failure != null) toast(failure);
                for (ChatDraftFile item : ready) addDraftFile(item);
                if (sticker) loadStickerShelf();
            });
        });
    }

    private ChatDraftFile copyChatSelection(Uri uri, boolean video) throws IOException {
        long max = video ? CHAT_VIDEO_LIMIT : CHAT_IMAGE_LIMIT;
        File temp = File.createTempFile("whale-chat-draft-", ".media", getCacheDir());
        try {
            try (InputStream stream = getContentResolver().openInputStream(uri);
                 java.io.FileOutputStream output = new java.io.FileOutputStream(temp)) {
                if (stream == null) throw new IOException("无法读取所选文件。");
                byte[] chunk = new byte[65536];
                long total = 0;
                for (int read; (read = stream.read(chunk)) != -1;) {
                    total += read;
                    if (total > max) throw new IOException(video ? "视频最多 200 MB。" : "图片和 GIF 最多 10 MB。");
                    output.write(chunk, 0, read);
                }
                if (total < 16) throw new IOException("所选文件为空或无法读取。");
            }
            if (video) return new ChatDraftFile("video", temp, 0, null);
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(temp.getPath(), bounds);
            String mime = bounds.outMimeType;
            if (bounds.outWidth < 1 || bounds.outHeight < 1) throw new IOException("无法读取这张图片。");
            if (Math.max(bounds.outWidth, bounds.outHeight) > 8192 || (long) bounds.outWidth * bounds.outHeight > 25000000
                    || !("image/jpeg".equals(mime) || "image/png".equals(mime) || "image/gif".equals(mime))) {
                Bitmap converted = readChatPicture(temp, 2600);
                try (java.io.FileOutputStream output = new java.io.FileOutputStream(temp)) {
                    if (!converted.compress(Bitmap.CompressFormat.JPEG, 88, output))
                        throw new IOException("无法转换这张图片。");
                } finally { converted.recycle(); }
            }
            return new ChatDraftFile("image", temp, 0, readChatPicture(temp, 140));
        } catch (IOException | RuntimeException failure) {
            temp.delete();
            throw failure;
        }
    }

    private void addDraftFile(ChatDraftFile attachment) {
        if (draftFiles.size() >= 8 || ("video".equals(attachment.kind)
                && draftFiles.stream().anyMatch(file -> "video".equals(file.kind)))) {
            attachment.dispose();
            toast("每条消息最多放 8 个附件，其中最多 1 段视频。");
            return;
        }
        draftFiles.add(attachment);
        updateDraftFileRow();
    }

    private void updateDraftFileRow() {
        if (draftFileRow == null) return;
        draftFileRow.removeAllViews();
        for (ChatDraftFile file : draftFiles) {
            LinearLayout tile = row();
            tile.setGravity(Gravity.CENTER_VERTICAL);
            tile.setBackground(surface(PALE, 10, LINE));
            if (file.preview == null) tile.addView(label("video".equals(file.kind) ? " 视频 " : " 表情 ", 13, BLUE, false));
            else {
                ImageView photo = new ImageView(this);
                photo.setScaleType(ImageView.ScaleType.FIT_CENTER);
                photo.setImageBitmap(file.preview);
                tile.addView(photo, new LinearLayout.LayoutParams(dp(48), dp(48)));
            }
            TextView remove = action("×", PALE, BLUE, Color.TRANSPARENT);
            remove.setContentDescription("移除附件");
            remove.setOnClickListener(view -> {
                draftFiles.remove(file);
                file.dispose();
                updateDraftFileRow();
            });
            tile.addView(remove, new LinearLayout.LayoutParams(dp(36), dp(44)));
            LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(-2, dp(48));
            size.setMargins(0, dp(5), dp(5), 0);
            draftFileRow.addView(tile, size);
        }
        boolean voiceOpen = voiceComposer != null && voiceComposer.getVisibility() == View.VISIBLE;
        draftFileRow.setVisibility(draftFiles.isEmpty() || voiceOpen ? View.GONE : View.VISIBLE);
    }

    private static int sampleSize(int width, int height, int longest) {
        int sample = 1;
        while (Math.max(width, height) / sample > longest) sample *= 2;
        return sample;
    }

    private Bitmap readChatPicture(File file, int max) throws IOException {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(file.getAbsolutePath(), options);
        if (options.outWidth < 1 || options.outHeight < 1) throw new IOException("无法读取这张图片。");
        options.inSampleSize = sampleSize(options.outWidth, options.outHeight, max);
        options.inJustDecodeBounds = false;
        Bitmap image = BitmapFactory.decodeFile(file.getAbsolutePath(), options);
        if (image == null) throw new IOException("无法读取这张图片。");
        return image;
    }

    private LinearLayout buildStickerShelf() {
        stickerShelf = column();
        stickerShelf.setPadding(dp(9), 0, dp(9), dp(8));
        stickerShelf.setVisibility(View.GONE);
        stickerHint = label("", 12, SUB, false);
        stickerShelf.addView(stickerHint);
        ScrollView scroll = new ScrollView(this);
        stickerRows = column();
        scroll.addView(stickerRows, new ScrollView.LayoutParams(-1, -2));
        stickerShelf.addView(scroll, new LinearLayout.LayoutParams(-1, dp(148)));
        return stickerShelf;
    }

    private void toggleStickerShelf() {
        if (stickerShelf.getVisibility() == View.VISIBLE) {
            stickerShelf.setVisibility(View.GONE);
            return;
        }
        closeKeyboard(composer);
        stickerShelf.setVisibility(View.VISIBLE);
        stickerPage = 0;
        loadStickerShelf();
    }

    private void loadStickerShelf() {
        ChatApi target = api;
        LinearLayout shelf = stickerShelf;
        if (target == null || shelf == null || shelf.getVisibility() != View.VISIBLE) return;
        network.execute(() -> {
            try {
                List<ChatApi.Attachment> library = target.stickers();
                main.post(() -> {
                    if (api == target && stickerShelf == shelf && !isDestroyed()) renderStickerShelf(target, library);
                });
            } catch (Exception failure) {
                main.post(() -> {
                    if (api == target && stickerShelf == shelf && !isDestroyed()) stickerHint.setText(describe(failure));
                });
            }
        });
    }

    private void renderStickerShelf(ChatApi target, List<ChatApi.Attachment> library) {
        final int pageSize = 19;
        stickerPage = Math.min(stickerPage, Math.max(0, (library.size() - 1) / pageSize));
        stickerRows.removeAllViews();
        stickerHint.setText(library.size() > pageSize
                ? (stickerPage + 1) + " / " + ((library.size() + pageSize - 1) / pageSize) + " 页" : "");
        stickerHint.setVisibility(stickerHint.length() > 0 ? View.VISIBLE : View.GONE);

        List<View> tiles = new ArrayList<>();
        TextView add = stickerShelfButton("＋", "添加表情");
        add.setOnClickListener(view -> pickChatFile("sticker"));
        tiles.add(add);
        for (int i = stickerPage * pageSize; i < Math.min(library.size(), (stickerPage + 1) * pageSize); i++) {
            ChatApi.Attachment sticker = library.get(i);
            ImageView tile = new ImageView(this);
            tile.setBackground(surface(PALE, 9, LINE));
            tile.setContentDescription("收藏表情");
            tile.setPadding(dp(4), dp(4), dp(4), dp(4));
            tile.setScaleType(ImageView.ScaleType.FIT_CENTER);
            tile.setOnClickListener(view -> {
                Drawable shown = tile.getDrawable();
                Bitmap preview = shown instanceof android.graphics.drawable.BitmapDrawable
                        ? ((android.graphics.drawable.BitmapDrawable) shown).getBitmap() : null;
                addDraftFile(new ChatDraftFile("image", null, sticker.id, preview));
            });
            tile.setOnLongClickListener(view -> {
                PopupMenu menu = new PopupMenu(this, tile);
                menu.getMenu().add("移除表情");
                menu.setOnMenuItemClickListener(entry -> {
                    network.execute(() -> {
                        try {
                            target.deleteSticker(sticker.id);
                            main.post(() -> { if (api == target) loadStickerShelf(); });
                        } catch (Exception failure) { main.post(() -> { if (api == target) toast(describe(failure)); }); }
                    });
                    return true;
                });
                menu.show();
                return true;
            });
            tiles.add(tile);
            bindChatPicture(target, sticker, tile, null, false);
        }
        if (stickerPage > 0) {
            TextView previous = stickerShelfButton("‹", "上一页");
            previous.setOnClickListener(view -> { stickerPage--; loadStickerShelf(); });
            tiles.add(previous);
        }
        if ((stickerPage + 1) * pageSize < library.size()) {
            TextView next = stickerShelfButton("›", "下一页");
            next.setOnClickListener(view -> { stickerPage++; loadStickerShelf(); });
            tiles.add(next);
        }
        for (int i = 0; i < tiles.size(); i += 5) {
            LinearLayout line = row();
            line.setWeightSum(5);
            stickerRows.addView(line, new LinearLayout.LayoutParams(-1, -2));
            for (int k = i; k < Math.min(i + 5, tiles.size()); k++) {
                LinearLayout.LayoutParams slot = new LinearLayout.LayoutParams(0, dp(60), 1);
                slot.setMargins(dp(3), dp(3), dp(3), dp(3));
                line.addView(tiles.get(k), slot);
            }
        }
    }

    private void bindChatPicture(ChatApi target, ChatApi.Attachment attachment, ImageView view, TextView hint, boolean animate) {
        boolean gif = animate && Build.VERSION.SDK_INT >= 28 && "image/gif".equals(attachment.mime);
        String key = attachment.url + (animate ? "#chat" : "#sticker");
        Bitmap cached = gif ? null : chatPictures.get(key);
        if (cached != null) {
            view.setImageBitmap(cached);
            if (hint != null) hint.setVisibility(View.GONE);
            return;
        }
        thumbnails.execute(() -> {
            File file = null;
            try {
                if (api != target || isDestroyed()) return;
                file = target.download(attachment, getCacheDir());
                Drawable moving = null;
                if (gif && file.length() <= CHAT_IMAGE_LIMIT) {
                    byte[] bytes = java.nio.file.Files.readAllBytes(file.toPath());
                    try {
                        moving = ImageDecoder.decodeDrawable(ImageDecoder.createSource(java.nio.ByteBuffer.wrap(bytes)),
                                (decoder, info, input) -> decoder.setTargetSampleSize(
                                        sampleSize(info.getSize().getWidth(), info.getSize().getHeight(), 620)));
                    } catch (IOException ignored) { }
                }
                Drawable animation = moving;
                Bitmap bitmap = animation != null ? null : readChatPicture(file, animate ? 700 : 140);
                main.post(() -> {
                    if (api != target || isDestroyed()) return;
                    if (bitmap != null) {
                        chatPictures.put(key, bitmap);
                        view.setImageBitmap(bitmap);
                    } else {
                        view.setImageDrawable(animation);
                        if (Build.VERSION.SDK_INT >= 28 && animation instanceof AnimatedImageDrawable) {
                            AnimatedImageDrawable gifDrawable = (AnimatedImageDrawable) animation;
                            if (view.isAttachedToWindow()) gifDrawable.start();
                            view.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener() {
                                @Override public void onViewAttachedToWindow(View v) { gifDrawable.start(); }
                                @Override public void onViewDetachedFromWindow(View v) { gifDrawable.stop(); }
                            });
                        }
                    }
                    if (hint != null) hint.setVisibility(View.GONE);
                });
            } catch (Exception failure) {
                if (hint != null) main.post(() -> { if (api == target) hint.setText("图片暂不可用"); });
            } finally { if (file != null) file.delete(); }
        });
    }

    private void openVideo(ChatApi.Attachment attachment) {
        ChatApi target = api;
        if (target == null) return;
        android.widget.VideoView player = new android.widget.VideoView(this);
        player.setMinimumHeight(dp(240));
        android.widget.MediaController controls = new android.widget.MediaController(this);
        controls.setAnchorView(player);
        player.setMediaController(controls);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("正在缓冲视频…").setView(player)
                .setPositiveButton("关闭", null).show();
        final File[] ready = {null};
        dialog.setOnDismissListener(ignored -> {
            player.stopPlayback();
            if (ready[0] != null) ready[0].delete();
        });
        network.execute(() -> {
            try {
                File file = target.download(attachment, getCacheDir());
                main.post(() -> {
                    if (!dialog.isShowing() || api != target || isDestroyed()) { file.delete(); return; }
                    ready[0] = file;
                    dialog.setTitle("视频");
                    player.setOnErrorListener((source, what, extra) -> {
                        dialog.setTitle("这个视频编码暂时无法播放");
                        return true;
                    });
                    player.setVideoPath(file.getAbsolutePath());
                    player.start();
                });
            } catch (Exception failure) {
                main.post(() -> { if (dialog.isShowing()) dialog.setTitle("视频暂时无法播放"); });
            }
        });
    }

    private void openPicture(ChatApi.Attachment attachment) {
        ChatApi target = api;
        if (target == null) return;
        ImageView preview = new ImageView(this);
        preview.setBackgroundColor(BG);
        preview.setScaleType(ImageView.ScaleType.FIT_CENTER);
        preview.setContentDescription("聊天图片");
        preview.setAdjustViewBounds(true);
        preview.setMinimumHeight(dp(230));
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("正在打开图片…").setView(preview)
                .setPositiveButton("关闭", null)
                .setNeutralButton("收藏为表情", null).show();
        TextView save = dialog.getButton(AlertDialog.BUTTON_NEUTRAL);
        save.setEnabled(false);
        if (attachment.id < 1) save.setVisibility(View.GONE);
        dialog.setOnDismissListener(ignored -> {
            if (Build.VERSION.SDK_INT >= 28 && preview.getDrawable() instanceof AnimatedImageDrawable) {
                ((AnimatedImageDrawable) preview.getDrawable()).stop();
            }
        });
        save.setOnClickListener(view -> {
            save.setEnabled(false);
            network.execute(() -> {
                try {
                    boolean already = target.saveSticker(attachment.id);
                    main.post(() -> {
                        if (dialog.isShowing() && api == target) save.setText(already ? "已经收藏" : "已收藏");
                    });
                } catch (Exception failure) {
                    main.post(() -> {
                        if (!dialog.isShowing() || api != target) return;
                        save.setEnabled(true);
                        toast(describe(failure));
                    });
                }
            });
        });
        network.execute(() -> {
            File file = null;
            try {
                file = target.download(attachment, getCacheDir());
                boolean withinLimit = file.length() <= CHAT_IMAGE_LIMIT;
                Drawable animated = null;
                if (withinLimit && Build.VERSION.SDK_INT >= 28 && "image/gif".equals(attachment.mime)) {
                    byte[] bytes = java.nio.file.Files.readAllBytes(file.toPath());
                    try {
                        animated = ImageDecoder.decodeDrawable(ImageDecoder.createSource(java.nio.ByteBuffer.wrap(bytes)),
                                (decoder, info, input) -> decoder.setTargetSampleSize(
                                        sampleSize(info.getSize().getWidth(), info.getSize().getHeight(), 900)));
                    } catch (IOException ignored) {
                        // Fall back to a still frame when animated decoding fails.
                    }
                }
                Drawable picture = animated;
                Bitmap bitmap = picture == null ? readChatPicture(file, 1500) : null;
                main.post(() -> {
                    if (!dialog.isShowing() || isDestroyed() || api != target) return;
                    dialog.setTitle("图片");
                    if (picture == null) preview.setImageBitmap(bitmap);
                    else {
                        preview.setImageDrawable(picture);
                        if (Build.VERSION.SDK_INT >= 28 && picture instanceof AnimatedImageDrawable) {
                            ((AnimatedImageDrawable) picture).start();
                        }
                    }
                    save.setEnabled(attachment.id > 0 && withinLimit);
                });
            } catch (Exception failure) {
                main.post(() -> { if (dialog.isShowing()) dialog.setTitle("图片无法打开"); });
            } finally {
                if (file != null) file.delete();
            }
        });
    }

    private void play(ChatApi.Attachment attachment) {
        if (api == null) return;
        if (voiceRecording != null) {
            toast("请先停止录音，再播放语音。");
            return;
        }
        if (attachment.url.equals(audioUrl)) {
            stopAudio();
            refresh(false);
            return;
        }
        stopAudio();
        audioUrl = attachment.url;
        int playback = audioGeneration;
        refresh(false);
        ChatApi target = api;
        network.execute(() -> {
            try {
                File received = target.download(attachment, getCacheDir());
                main.post(() -> startAudio(target, playback, received));
            } catch (Exception failure) {
                main.post(() -> {
                    if (playback != audioGeneration || api != target || isDestroyed()) return;
                    stopAudio();
                    refresh(false);
                    toast("语音无法播放。");
                });
            }
        });
    }

    private void startAudio(ChatApi target, int playback, File received) {
        if (playback != audioGeneration || api != target || !resumed || isDestroyed()) {
            received.delete();
            return;
        }
        try (FileInputStream input = new FileInputStream(received)) {
            audioFile = received;
            player = new MediaPlayer();
            player.setDataSource(input.getFD());
            prepareAudio();
        } catch (Exception failure) {
            received.delete();
            stopAudio();
            refresh(false);
            toast("语音无法播放。");
        }
    }

    private void playVoicePreview() {
        if (voiceClip == null || !resumed) return;
        boolean playing = VOICE_PREVIEW.equals(audioUrl);
        stopAudio();
        refresh(false);
        if (playing) return;
        byte[] wav = voiceClip.wav;
        audioUrl = VOICE_PREVIEW;
        updateVoiceComposer();
        try {
            player = new MediaPlayer();
            player.setDataSource(new MediaDataSource() {
                @Override public int readAt(long position, byte[] buffer, int offset, int size) {
                    if (size == 0) return 0;
                    if (position < 0 || position >= wav.length) return -1;
                    int count = Math.min(size, wav.length - (int) position);
                    System.arraycopy(wav, (int) position, buffer, offset, count);
                    return count;
                }

                @Override public long getSize() { return wav.length; }
                @Override public void close() { }
            });
            prepareAudio();
        } catch (Exception failure) {
            stopAudio();
            toast("这段录音无法试听，请重新录制。");
        }
    }

    private void prepareAudio() {
        player.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
        player.setOnPreparedListener(loaded -> {
            if (player != loaded || !resumed) return;
            loaded.start();
        });
        player.setOnCompletionListener(ended -> {
            if (player != ended) return;
            stopAudio();
            refresh(false);
        });
        player.setOnErrorListener((failed, what, extra) -> {
            if (player == failed) {
                stopAudio();
                refresh(false);
                toast("语音格式不受支持或文件不完整。");
            }
            return true;
        });
        player.prepareAsync();
    }

    private void stopAudio() {
        audioGeneration++;
        if (player != null) {
            player.release();
            player = null;
        }
        if (audioFile != null) {
            audioFile.delete();
            audioFile = null;
        }
        audioUrl = null;
        if (voiceComposer != null && voiceComposer.getVisibility() == View.VISIBLE) updateVoiceComposer();
    }

    private class Timeline extends BaseAdapter {
        private final List<Row> rows = new ArrayList<>();

        void update() {
            rows.clear();
            List<ChatApi.Message> timeline = new ArrayList<>(messages.values());
            timeline.sort(CHRONOLOGICAL);
            LocalDate date = null;
            for (ChatApi.Message message : timeline) {
                LocalDate day = message.time.atZone(ZONE).toLocalDate();
                if (!day.equals(date)) {
                    rows.add(Row.date(day));
                    date = day;
                }
                rows.add(Row.message(message));
            }
            for (Pending item : pending.values()) rows.add(Row.pending(item));
            notifyDataSetChanged();
        }

        Row item(int position) {
            return position >= 0 && position < rows.size() ? rows.get(position) : null;
        }

        int position(String key) {
            for (int index = 0; index < rows.size(); index++) {
                if (rows.get(index).key.equals(key)) return index;
            }
            return -1;
        }

        @Override
        public int getCount() {
            return rows.size();
        }

        @Override
        public Object getItem(int position) {
            return rows.get(position);
        }

        @Override
        public long getItemId(int position) {
            return rows.get(position).stableId;
        }

        @Override
        public boolean hasStableIds() {
            return true;
        }

        @Override
        public boolean isEnabled(int position) {
            return true;
        }

        @Override
        public View getView(int position, View candidate, ViewGroup parent) {
            Row row = rows.get(position);
            if (row.date != null) {
                LinearLayout holder = column();
                holder.setGravity(Gravity.CENTER);
                holder.setPadding(0, dp(10), 0, dp(10));
                TextView day = label(row.date.equals(LocalDate.now(ZONE))
                        ? "今天" : DAY.format(row.date), 11, 0xFFA8C9E2, true);
                day.setPadding(dp(12), dp(4), dp(12), dp(4));
                day.setBackground(surface(0x661A3555, 11, 0x3386C8EE));
                holder.addView(day, new LinearLayout.LayoutParams(-2, -2));
                return holder;
            }
            return bubble(row);
        }
    }

    private View bubble(Row row) {
        ChatApi.Message message = row.message;
        Pending outbox = row.pending;
        boolean assistant = message != null && message.assistant;
        boolean mine = message == null || (!assistant && (currentGroup == null
                || (account != null && message.senderAccountId == account.id)));
        LinearLayout outer = row();
        outer.setPadding(dp(13), dp(4), dp(13), dp(7));
        outer.setGravity((mine ? Gravity.END : Gravity.START) | Gravity.TOP);
        long senderId = message == null ? account.id : message.senderAccountId;
        ChatApi.ProfileSummary profile = mine ? selfProfile : memberProfiles.get(senderId);
        String speaker = assistant ? (message.speakerName.isEmpty() ? "小鲸鱼" : message.speakerName) : profile != null ? profile.displayName
                : message == null || message.speakerName.isEmpty() ? "群友" : message.speakerName;
        ChatApi.Group group = currentGroup;
        if (group != null && message != null && message.id > 0) {
            outer.setOnLongClickListener(view -> {
                new AlertDialog.Builder(this).setItems(new String[]{"引用这条消息"}, (dialog, which) -> {
                    if (composer != null && currentGroup == group) composer.getText().insert(0, ">>" + message.id + " ");
                }).show();
                return true;
            });
        }
        Runnable openProfile = null;
        if (group != null && !assistant && senderId > 0) {
            openProfile = () -> openMemberProfile(group.id, senderId);
        } else if (mine) {
            openProfile = this::editCurrentProfile;
        }
        AvatarBadge portrait = profileBadge(profile, speaker, assistant, openProfile);
        if (assistant && message.whaleId > 0) {
            portrait.url = "/api/whales/" + message.whaleId + "/avatar?group=" + (group == null ? 0 : group.id);
            loadAvatar(portrait, portrait.url);
        }
        int avatarSize = openProfile == null ? 34 : 44;
        LinearLayout.LayoutParams avatarSlot = new LinearLayout.LayoutParams(dp(avatarSize), dp(avatarSize));
        if (mine) avatarSlot.leftMargin = dp(6);
        else {
            avatarSlot.rightMargin = dp(6);
            outer.addView(portrait, avatarSlot);
        }
        LinearLayout column = column();
        column.setGravity(mine ? Gravity.END : Gravity.START);
        if (!mine) {
            TextView name = label(speaker, 11.5f, currentGroup == null ? 0xFF8DECE2 : CYAN, true);
            name.setPadding(dp(4), 0, 0, dp(4));
            column.addView(name);
        }
        LinearLayout content = column();
        content.setPadding(dp(15), dp(11), dp(15), dp(11));
        GradientDrawable shape = mine
                ? new GradientDrawable(GradientDrawable.Orientation.TL_BR, new int[]{0xFF246FE3, 0xFF1F9FD8, 0xFF26BFC6})
                : new GradientDrawable(GradientDrawable.Orientation.TL_BR, new int[]{0xB2223864, 0xA6192C50});
        shape.setStroke(dp(1), mine ? 0x55A6F0FF : 0x44A4D8FF);
        float high = dp(20);
        float low = dp(6);
        shape.setCornerRadii(mine
                ? new float[]{high, high, low, low, high, high, high, high}
                : new float[]{low, low, high, high, high, high, high, high});
        content.setBackground(shape);
        content.setElevation(dp(mine ? 4 : 3));
        String value = message == null ? outbox.text : message.text;
        if (message == null) {
            addBubbleText(content, value, mine);
            if (outbox.voice != null) {
                addVoiceBubble(content, outbox.voice.durationMs, "语音", null);
            }
            for (ChatDraftFile file : outbox.files) {
                if (file.preview == null) addBubbleText(content, "video".equals(file.kind) ? "视频" : "表情", mine);
                else {
                    ImageView preview = new ImageView(this);
                    preview.setImageBitmap(file.preview);
                    preview.setScaleType(ImageView.ScaleType.FIT_CENTER);
                    content.addView(preview, new LinearLayout.LayoutParams(dp(84), dp(66)));
                }
            }
        } else {
            int cursor = 0;
            for (ChatApi.Attachment attachment : message.attachments) {
                int end = Math.min(value.length(), Math.max(cursor, attachment.offset < 0 ? value.length() : attachment.offset));
                addBubbleText(content, value.substring(cursor, end), mine);
                cursor = end;
                addBubbleAttachment(content, attachment, mine);
            }
            addBubbleText(content, value.substring(cursor), mine);
        }
        column.addView(content, new LinearLayout.LayoutParams(-2, -2));
        String metadata;
        if (message == null) {
            metadata = outbox.failure == null ? "正在发送…" : "发送失败 · 点此重试";
        } else {
            metadata = (ChatApi.QQ.equals(message.source) ? "QQ · " : "")
                    + CLOCK.format(message.time);
        }
        TextView info = label(metadata, 11,
                outbox != null && outbox.failure != null ? RED : SUB, false);
        info.setPadding(dp(2), dp(6), dp(2), dp(1));
        if (outbox != null && outbox.failure != null) {
            info.setMinHeight(dp(34));
            info.setContentDescription(metadata + "。" + outbox.failure);
            info.setOnClickListener(view -> send(outbox));
            info.setOnLongClickListener(view -> {
                PopupMenu menu = new PopupMenu(this, info);
                menu.getMenu().add("取消发送");
                menu.setOnMenuItemClickListener(item -> {
                    Pending removed = pending.remove(outbox.id);
                    if (removed != null) { removed.abandoned = true; if (!removed.sending) removed.dispose(); }
                    refresh(false);
                    return true;
                });
                menu.show();
                return true;
            });
        }
        column.addView(info);
        outer.addView(column, new LinearLayout.LayoutParams(-2, -2));
        if (mine) outer.addView(portrait, avatarSlot);
        return outer;
    }


    private void addBubbleText(LinearLayout content, String value, boolean mine) {
        if (value.isEmpty()) return;
        TextView words = label(value, 15, mine ? Color.WHITE : INK, false);
        words.setTextIsSelectable(true);
        words.setLineSpacing(dp(3), 1);
        words.setMaxWidth(Math.min(dp(455), Math.max(dp(145),
                getResources().getDisplayMetrics().widthPixels - dp(128))));
        content.addView(words, new LinearLayout.LayoutParams(-2, -2));
    }

    private void addBubbleAttachment(LinearLayout content, ChatApi.Attachment attachment, boolean mine) {
        ChatApi active = api;
        boolean image = "image".equals(attachment.kind);
        boolean video = "video".equals(attachment.kind);
        if ("audio".equals(attachment.kind)) {
            String caption = !attachment.available ? "语音暂不可用"
                    : attachment.url.equals(audioUrl) ? "停止播放" : "播放语音";
            addVoiceBubble(content, attachment.durationMs, caption,
                    attachment.available ? () -> play(attachment) : null);
            return;
        }
        if (image && attachment.available && active != null) {
            LinearLayout area = column();
            ImageView photo = new ImageView(this);
            photo.setContentDescription("聊天图片");
            photo.setScaleType(ImageView.ScaleType.FIT_CENTER);
            photo.setAdjustViewBounds(true);
            photo.setMaxWidth(Math.min(dp(280), getResources().getDisplayMetrics().widthPixels - dp(132)));
            photo.setMaxHeight(dp(410));
            photo.setOnClickListener(view -> openPicture(attachment));
            photo.setOnLongClickListener(view -> {
                PopupMenu menu = new PopupMenu(this, photo);
                menu.getMenu().add("收藏至表情");
                menu.setOnMenuItemClickListener(entry -> {
                    if (attachment.id < 1) { toast("这张图片暂时无法收藏。"); return true; }
                    network.execute(() -> {
                        try {
                            boolean already = active.saveSticker(attachment.id);
                            main.post(() -> { if (api == active) { toast(already ? "已经收藏" : "已收藏至表情"); loadStickerShelf(); } });
                        } catch (Exception failure) { main.post(() -> { if (api == active) toast(describe(failure)); }); }
                    });
                    return true;
                });
                menu.show();
                return true;
            });
            TextView hint = label("正在加载图片…", 12, mine ? Color.WHITE : SUB, false);
            hint.setPadding(dp(5), dp(7), dp(5), dp(7));
            hint.setOnClickListener(view -> openPicture(attachment));
            area.addView(hint);
            area.addView(photo, new LinearLayout.LayoutParams(-2, -2));
            content.addView(area, topMargins(-2, -2, dp(5)));
            bindChatPicture(active, attachment, photo, hint, true);
            return;
        }
        String caption = attachment.available ? "▶  播放视频" : image ? "图片暂不可用" : "视频暂不可用";
        TextView media = action(caption, PALE, INK, LINE);
        media.setEnabled(attachment.available);
        if (attachment.available && video) media.setOnClickListener(view -> openVideo(attachment));
        content.addView(media, topMargins(-2, -2, dp(5)));
    }

    private void addVoiceBubble(LinearLayout content, int durationMs, String caption, Runnable click) {
        LinearLayout voice = row();
        voice.setMinimumHeight(dp(44));
        voice.setPadding(dp(11), dp(7), dp(11), dp(7));
        pressBackground(voice, 0x55122640, 12, LINE);
        voice.addView(new ComposerGlyph(Glyph.WAVE, CYAN), new LinearLayout.LayoutParams(dp(18), dp(18)));
        String duration = durationMs > 0 ? voiceTime(Math.max(1000, durationMs)) : "";
        TextView name = label(caption, 13, INK, true);
        name.setPadding(dp(7), 0, 0, 0);
        voice.addView(name);
        if (!duration.isEmpty()) {
            TextView length = label(duration, 12, NAVY, false);
            length.setPadding(dp(9), 0, 0, 0);
            voice.addView(length);
        }
        if (click != null) {
            voice.setContentDescription(duration.isEmpty() ? caption : caption + "，" + duration);
            voice.setFocusable(true);
            name.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            voice.setOnClickListener(view -> click.run());
        }
        content.addView(voice, topMargins(-2, -2, dp(3)));
    }

    private static boolean sameProfile(ChatApi.ProfileSummary one, ChatApi.ProfileSummary other) {
        return one != null && other != null && one.id == other.id
                && one.displayName.equals(other.displayName) && one.avatarUrl.equals(other.avatarUrl);
    }

    private boolean updateSelfProfile(ChatApi.ProfileSummary latest) {
        if (latest == null || account == null || latest.id != account.id || sameProfile(selfProfile, latest)) return false;
        selfProfile = latest;
        if (topAvatar != null) topAvatar.bind(latest, latest.displayName, false);
        if (homeAvatar != null) homeAvatar.bind(latest, latest.displayName, false);
        if (homeProfileName != null) homeProfileName.setText(latest.displayName);
        return true;
    }

    private boolean applyProfiles(ChatApi.Page page) {
        boolean changed = updateSelfProfile(page.selfProfile);
        if (memberProfiles.size() == page.profiles.size() && page.profiles.stream()
                .allMatch(profile -> sameProfile(memberProfiles.get(profile.id), profile))) return changed;
        memberProfiles.clear();
        for (ChatApi.ProfileSummary profile : page.profiles) memberProfiles.put(profile.id, profile);
        return true;
    }

    private AvatarBadge profileBadge(ChatApi.ProfileSummary profile, String name, boolean whale, Runnable click) {
        AvatarBadge badge = new AvatarBadge();
        if (click != null) {
            badge.setOnClickListener(view -> click.run());
            badge.setFocusable(true);
        }
        badge.bind(profile, name, whale);
        return badge;
    }

    private final class AvatarBadge extends FrameLayout {
        final ImageView photo;
        final TextView initial;
        String url;

        AvatarBadge() {
            super(MainActivity.this);
            setBackground(surface(PALE, 100, LINE));
            setClipToOutline(true);
            photo = new ImageView(MainActivity.this);
            photo.setScaleType(ImageView.ScaleType.CENTER_CROP);
            photo.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            addView(photo, new FrameLayout.LayoutParams(-1, -1));
            initial = label("", 15, NAVY, true);
            initial.setGravity(Gravity.CENTER);
            initial.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            addView(initial, new FrameLayout.LayoutParams(-1, -1));
        }

        void bind(ChatApi.ProfileSummary profile, String name, boolean whale) {
            String text = name == null ? "" : name.trim();
            if (text.isEmpty()) text = "人";
            BreakIterator letters = BreakIterator.getCharacterInstance();
            letters.setText(text);
            initial.setText(text.substring(0, letters.next()));
            initial.setVisibility(View.VISIBLE);
            setContentDescription(isClickable() ? name + "的资料" : null);
            photo.setImageDrawable(null);
            url = profile == null ? "" : profile.avatarUrl;
            if (whale) {
                initial.setVisibility(View.GONE);
                photo.setImageResource(R.drawable.whale_portrait);
            } else if (!url.isEmpty()) {
                loadAvatar(this, url);
            }
        }

        void showPhoto(Bitmap bitmap) {
            initial.setVisibility(View.GONE);
            photo.setImageBitmap(bitmap);
        }
    }

    private void loadAvatar(AvatarBadge badge, String url) {
        ChatApi active = api;
        if (active == null) return;
        Bitmap cached = avatarCache.get(url);
        if (cached != null) {
            badge.showPhoto(cached);
            return;
        }
        Long failedAt = avatarFailures.get(url);
        if (failedAt != null && android.os.SystemClock.elapsedRealtime() - failedAt < 10000) return;
        List<AvatarBadge> waiting = avatarRequests.get(url);
        if (waiting != null) {
            if (!waiting.contains(badge)) waiting.add(badge);
            return;
        }
        List<AvatarBadge> targets = new ArrayList<>();
        targets.add(badge);
        avatarRequests.put(url, targets);
        network.execute(() -> {
            Bitmap decoded = null;
            try {
                byte[] bytes = active.avatar(url);
                decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            } catch (IOException ignored) {
                // The initial remains visible while the image is unavailable.
            }
            Bitmap bitmap = decoded;
            main.post(() -> {
                if (isDestroyed() || api != active || avatarRequests.get(url) != targets) return;
                avatarRequests.remove(url);
                if (bitmap == null) {
                    avatarFailures.put(url, android.os.SystemClock.elapsedRealtime());
                    return;
                }
                avatarCache.put(url, bitmap);
                for (AvatarBadge view : targets) if (url.equals(view.url)) view.showPhoto(bitmap);
            });
        });
    }

    private void showProfileDrawer() {
        if (profileDrawer != null || account == null || screenRoot == null) return;
        FrameLayout overlay = new FrameLayout(this);
        profileDrawer = overlay;
        View backdrop = new View(this);
        backdrop.setBackgroundColor(0x99040C18);
        backdrop.setOnClickListener(view -> closeProfileDrawer());
        overlay.addView(backdrop, new FrameLayout.LayoutParams(-1, -1));

        LinearLayout panel = column();
        panel.setClickable(true);
        panel.setPadding(dp(22), dp(18), dp(22), dp(20));
        GradientDrawable drawerBg = new GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM, new int[]{0xF20B152E, 0xF2111F42});
        float drawerRadius = dp(24);
        drawerBg.setCornerRadii(new float[]{0, 0, drawerRadius, drawerRadius, drawerRadius, drawerRadius, 0, 0});
        drawerBg.setStroke(dp(1), 0x4494CEFF);
        panel.setBackground(drawerBg);
        TextView close = action("关闭", PALE, INK, LINE);
        close.setOnClickListener(view -> closeProfileDrawer());
        LinearLayout.LayoutParams closeSlot = new LinearLayout.LayoutParams(dp(64), dp(40));
        closeSlot.gravity = Gravity.END;
        panel.addView(close, closeSlot);
        panel.addView(profileBadge(selfProfile, selfProfile.displayName, false, null),
                new LinearLayout.LayoutParams(dp(70), dp(70)));
        TextView name = label(selfProfile.displayName, 22, INK, true);
        panel.addView(name, topMargin(dp(12)));
        TextView signature = label(account.signature, 14, SUB, false);
        panel.addView(signature, topMargin(dp(5)));
        TextView edit = action("编辑资料", BLUE, WHITE, Color.TRANSPARENT);
        pressPrimary(edit, 15);
        edit.setOnClickListener(view -> { closeProfileDrawer(); editCurrentProfile(); });
        panel.addView(edit, topMargins(-1, dp(48), dp(20)));
        TextView settings = action("设置", PALE, INK, LINE);
        settings.setOnClickListener(view -> { closeProfileDrawer(); showAccountSettings(); });
        panel.addView(settings, topMargins(-1, dp(48), dp(8)));
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.addView(panel);
        int width = Math.min(dp(310), getResources().getDisplayMetrics().widthPixels - dp(40));
        overlay.addView(scroll, new FrameLayout.LayoutParams(width, -1, Gravity.START));
        screenRoot.addView(overlay, new FrameLayout.LayoutParams(-1, -1));
        ChatApi active = api;
        network.execute(() -> {
            try {
                ChatApi.Account latest = active.me();
                main.post(() -> {
                    if (api == active && profileDrawer == overlay) signature.setText(latest.signature);
                });
            } catch (Exception ignored) {
                // The last known signature remains available offline.
            }
        });
    }

    private void closeProfileDrawer() {
        if (profileDrawer != null && screenRoot != null) screenRoot.removeView(profileDrawer);
        profileDrawer = null;
    }

    @Override
    public void onBackPressed() {
        if (profileDrawer != null) closeProfileDrawer();
        else if (conversationOpen && voiceComposer != null && voiceComposer.getVisibility() == View.VISIBLE) closeVoiceComposer();
        else if (conversationOpen && stickerShelf != null && stickerShelf.getVisibility() == View.VISIBLE) stickerShelf.setVisibility(View.GONE);
        else if (conversationOpen) showHome();
        else super.onBackPressed();
    }

    private void toggleBackgroundNotifications() {
        if (sessions.backgroundEnabled()) {
            sessions.setBackgroundEnabled(false);
            ChatNotifier.stop(this);
            toast("已关闭后台提醒");
        } else {
            new AlertDialog.Builder(this).setTitle("开启后台提醒")
                    .setMessage("手机锁屏时，系统会保持连接并在收到新回复时提醒你，状态栏会显示一条常驻运行通知。")
                    .setNegativeButton("取消", null)
                    .setPositiveButton("开启", (dialog, which) -> requestBackground()).show();
        }
    }

    private void showAccountSettings() {
        if (account == null) return;
        List<String> items = new ArrayList<>();
        if (account.owner) items.add(sessions.backgroundEnabled() ? "关闭后台提醒" : "开启后台提醒");
        items.add("登录邮箱  " + account.email);
        items.add("退出登录");
        new AlertDialog.Builder(this).setTitle("设置")
                .setItems(items.toArray(new String[0]), (dialog, which) -> {
                    if (which == items.size() - 1) signOut();
                    else if (account != null && account.owner && which == 0) toggleBackgroundNotifications();
                }).setNegativeButton("关闭", null).show();
    }

    private void editCurrentProfile() {
        ChatApi active = api;
        if (active == null || profileBusy) return;
        profileBusy = true;
        network.execute(() -> {
            try {
                ChatApi.Account latest = active.me();
                main.post(() -> {
                    if (isDestroyed() || api != active) return;
                    profileBusy = false;
                    showProfileEditor(latest, false);
                });
            } catch (Exception failure) {
                main.post(() -> {
                    if (isDestroyed() || api != active) return;
                    profileBusy = false;
                    if (!expired(failure)) toast(describe(failure));
                });
            }
        });
    }

    private void showProfileEditor(ChatApi.Account saved, boolean firstRun) {
        ChatApi active = api;
        if (active == null || profileBusy) return;
        profileBusy = true;
        LinearLayout form = column();
        form.setBackgroundColor(BG);
        form.setPadding(dp(22), dp(12), dp(22), dp(12));
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BG);
        scroll.addView(form);
        LinearLayout avatarRow = row();
        AvatarBadge preview = profileBadge(saved, saved.displayName, false, null);
        avatarRow.addView(preview, new LinearLayout.LayoutParams(dp(54), dp(54)));
        TextView choose = action("选择头像", PALE, INK, LINE);
        LinearLayout.LayoutParams chooseSize = new LinearLayout.LayoutParams(0, dp(46), 1);
        chooseSize.leftMargin = dp(10);
        avatarRow.addView(choose, chooseSize);
        TextView remove = action("恢复默认", PALE, NAVY, LINE);
        LinearLayout.LayoutParams removeSize = new LinearLayout.LayoutParams(0, dp(46), 1);
        removeSize.leftMargin = dp(6);
        avatarRow.addView(remove, removeSize);
        form.addView(avatarRow, topMargin(dp(10)));

        EditText nickname = field("昵称", InputType.TYPE_CLASS_TEXT);
        nickname.setText(saved.displayName);
        addField(form, "昵称", nickname, dp(10));
        form.addView(sectionTitle("性别（选填）"), topMargin(dp(10)));
        Spinner gender = new Spinner(this, Spinner.MODE_DROPDOWN);
        gender.setBackground(surface(INPUT_BG, 12, LINE));
        gender.setPadding(dp(8), 0, dp(8), 0);
        ArrayAdapter<String> choices = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, GENDER_LABELS);
        choices.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        gender.setAdapter(choices);
        gender.setSelection(genderIndex(saved.gender));
        form.addView(gender, new LinearLayout.LayoutParams(-1, dp(44)));
        CheckBox shareGender = checkBox("在群资料卡显示性别", saved.shareGender);
        form.addView(shareGender);

        form.addView(sectionTitle("生日（选填）"), topMargin(dp(10)));
        LinearLayout birthRow = row();
        TextView birthday = action(saved.birthday.isEmpty() ? "选择日期" : saved.birthday, PALE, INK, LINE);
        TextView clearDate = action("清除", PALE, NAVY, LINE);
        birthRow.addView(birthday, new LinearLayout.LayoutParams(0, dp(43), 1));
        LinearLayout.LayoutParams clearSize = new LinearLayout.LayoutParams(dp(62), dp(43));
        clearSize.leftMargin = dp(7);
        birthRow.addView(clearDate, clearSize);
        form.addView(birthRow, topMargin(dp(4)));
        final String[] dateValue = {saved.birthday};
        clearDate.setOnClickListener(view -> { dateValue[0] = ""; birthday.setText("选择日期"); });
        birthday.setOnClickListener(view -> {
            LocalDate today = LocalDate.now(SHANGHAI);
            LocalDate value = dateValue[0].isEmpty() ? today.minusYears(18) : LocalDate.parse(dateValue[0]);
            DatePickerDialog picker = new DatePickerDialog(this, (widget, year, month, day) -> {
                dateValue[0] = LocalDate.of(year, month + 1, day).toString();
                birthday.setText(dateValue[0]);
            }, value.getYear(), value.getMonthValue() - 1, value.getDayOfMonth());
            picker.getDatePicker().setMinDate(LocalDate.of(1900, 1, 1).atStartOfDay(ZONE).toInstant().toEpochMilli());
            picker.getDatePicker().setMaxDate(today.atStartOfDay(ZONE).toInstant().toEpochMilli());
            picker.show();
        });
        CheckBox shareBirthday = checkBox("在群资料卡显示生日的月和日", saved.shareBirthday);
        form.addView(shareBirthday);
        EditText signature = field("个性签名", InputType.TYPE_CLASS_TEXT);
        signature.setText(saved.signature);
        addField(form, "个性签名（同群成员可见）", signature, dp(10));
        TextView error = label("", 13, RED, false);
        form.addView(error, topMargin(dp(8)));

        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle(firstRun ? "设置个人资料" : "编辑资料").setView(scroll)
                .setPositiveButton("保存", null).setNegativeButton(firstRun ? "稍后设置" : "取消", null).create();
        final boolean[] busy = {false};
        final boolean[] changed = {false};
        final AvatarPhoto[] chosen = {null};
        dialog.setOnDismissListener(ignored -> {
            if (api == active) profileBusy = false;
            avatarPicker = null;
        });
        choose.setOnClickListener(view -> {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("image/*");
            error.setText("");
            avatarPicker = picture -> {
                if (!dialog.isShowing()) return;
                choose.setEnabled(true);
                remove.setEnabled(true);
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
                if (picture == null) { error.setText("无法读取这张图片，请重新选择。"); return; }
                chosen[0] = picture;
                changed[0] = true;
                preview.url = "";
                preview.showPhoto(picture.bitmap);
            };
            try {
                startActivityForResult(intent, PICK_AVATAR);
            } catch (android.content.ActivityNotFoundException failure) {
                avatarPicker = null;
                error.setText("这台设备没有可用的图片选择器。");
            }
        });
        remove.setOnClickListener(view -> {
            changed[0] = true;
            chosen[0] = null;
            preview.bind(null, nickname.getText().toString(), false);
        });
        Consumer<Boolean> submit = skip -> {
            if (busy[0] || api != active) return;
            JSONObject body = new JSONObject();
            try {
                if (skip) body.put("skip", true);
                else {
                    body.put("displayName", nickname.getText().toString());
                    body.put("gender", GENDER_KEYS[Math.max(0, gender.getSelectedItemPosition())]);
                    body.put("birthday", dateValue[0]);
                    body.put("signature", signature.getText().toString());
                    body.put("shareGender", shareGender.isChecked());
                    body.put("shareBirthday", shareBirthday.isChecked());
                    if (changed[0]) body.put("avatar", chosen[0] == null ? JSONObject.NULL : chosen[0].base64);
                }
            } catch (org.json.JSONException failure) {
                error.setText("无法读取表单，请检查后重试。");
                return;
            }
            busy[0] = true;
            dialog.setCancelable(false);
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false);
            dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(false);
            error.setText("");
            network.execute(() -> {
                try {
                    ChatApi.Account updated = active.saveProfile(body);
                    main.post(() -> {
                        if (isDestroyed() || api != active) { dialog.dismiss(); return; }
                        account = updated;
                        updateSelfProfile(updated);
                        if (conversationOpen) refresh(false);
                        dialog.dismiss();
                    });
                } catch (Exception failure) {
                    main.post(() -> {
                        if (isDestroyed() || api != active) { dialog.dismiss(); return; }
                        if (expired(failure)) { dialog.dismiss(); return; }
                        busy[0] = false;
                        dialog.setCancelable(true);
                        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
                        dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(true);
                        error.setText(describe(failure));
                    });
                }
            });
        };
        dialog.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> submit.accept(false));
        dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setOnClickListener(view -> {
            if (firstRun) submit.accept(true);
            else dialog.dismiss();
        });
    }

    private CheckBox checkBox(String name, boolean checked) {
        CheckBox box = new CheckBox(this);
        box.setText(name);
        box.setTextColor(INK);
        box.setChecked(checked);
        return box;
    }

    private int genderIndex(String key) {
        for (int index = 1; index < GENDER_KEYS.length; index++) if (GENDER_KEYS[index].equals(key)) return index;
        return 0;
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == WhaleNest.WORKSHOP_FILES || request == WhaleNest.WORKSHOP_SAVE) {
            if (whaleNest != null) whaleNest.finishWorkshop(request, result == RESULT_OK ? data : null);
            return;
        }
        if (request == Community.IMPORT) {
            if (result == RESULT_OK && data != null && whaleNest != null)
                whaleNest.importPack(data.getData());
            return;
        }
        if (request == Community.AVATAR) {
            Consumer<String> receiver = whaleAvatarPicker;
            whaleAvatarPicker = null;
            if (result != RESULT_OK || data == null || data.getData() == null || receiver == null) return;
            runCommunityTask(() -> {
                AvatarPhoto photo = readAvatarPhoto(data.getData());
                if (photo.base64.length() > 190000) throw new IOException("请选择 140 KB 以内的头像。");
                String image = "data:image/jpeg;base64," + photo.base64;
                main.post(() -> { receiver.accept(image); toast("头像已选，保存鲸鱼后生效。"); });
            });
            return;
        }
        if (request == PICK_CHAT_IMAGE) {
            receiveChatImage(result, data);
            return;
        }
        if (request != PICK_AVATAR || avatarPicker == null) return;
        Consumer<AvatarPhoto> receiver = avatarPicker;
        if (result != RESULT_OK || data == null || data.getData() == null) {
            avatarPicker = null;
            return;
        }
        Uri uri = data.getData();
        network.execute(() -> {
            AvatarPhoto loaded = null;
            try {
                loaded = readAvatarPhoto(uri);
            } catch (Exception ignored) {
                // The profile editor displays an error and keeps the previous avatar.
            }
            AvatarPhoto picture = loaded;
            main.post(() -> {
                if (isDestroyed() || avatarPicker != receiver) return;
                avatarPicker = null;
                receiver.accept(picture);
            });
        });
    }

    private AvatarPhoto readAvatarPhoto(Uri uri) throws IOException {
        Bitmap source;
        if (Build.VERSION.SDK_INT >= 28) {
            source = ImageDecoder.decodeBitmap(ImageDecoder.createSource(getContentResolver(), uri),
                    (decoder, info, input) -> {
                        int width = info.getSize().getWidth();
                        int height = info.getSize().getHeight();
                        int largest = Math.max(width, height);
                        if (largest > 1024) decoder.setTargetSize(Math.max(1, (int)(width * 1024.0 / largest)),
                                Math.max(1, (int)(height * 1024.0 / largest)));
                        decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                    });
        } else {
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inJustDecodeBounds = true;
            try (InputStream input = getContentResolver().openInputStream(uri)) {
                BitmapFactory.decodeStream(input, null, options);
            }
            options.inSampleSize = 1;
            while (Math.max(options.outWidth, options.outHeight) / options.inSampleSize > 1024)
                options.inSampleSize *= 2;
            options.inJustDecodeBounds = false;
            try (InputStream input = getContentResolver().openInputStream(uri)) {
                source = BitmapFactory.decodeStream(input, null, options);
            }
        }
        if (source == null) throw new IOException("Invalid image");
        int side = Math.min(source.getWidth(), source.getHeight());
        int left = (source.getWidth() - side) / 2;
        int top = (source.getHeight() - side) / 2;
        int output = Math.min(side, 384);
        Bitmap square = Bitmap.createBitmap(output, output, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(square);
        canvas.drawColor(Color.WHITE);
        canvas.drawBitmap(source, new Rect(left, top, left + side, top + side),
                new Rect(0, 0, output, output), new Paint(Paint.FILTER_BITMAP_FLAG));
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        if (!square.compress(Bitmap.CompressFormat.JPEG, 86, bytes)) throw new IOException("Cannot encode image");
        return new AvatarPhoto(square, Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
    }

    private static final class AvatarPhoto {
        final Bitmap bitmap;
        final String base64;

        AvatarPhoto(Bitmap bitmap, String base64) {
            this.bitmap = bitmap;
            this.base64 = base64;
        }
    }

    private void openMemberProfile(long groupId, long senderId) {
        ChatApi active = api;
        if (active == null || profileBusy) return;
        profileBusy = true;
        network.execute(() -> {
            try {
                ChatApi.Profile profile = active.memberProfile(groupId, senderId);
                main.post(() -> {
                    if (isDestroyed() || api != active) return;
                    if (currentGroup == null || currentGroup.id != groupId) { profileBusy = false; return; }
                    LinearLayout card = column();
                    card.setBackgroundColor(BG);
                    card.setPadding(dp(22), dp(12), dp(22), dp(14));
                    card.addView(profileBadge(profile, profile.displayName, false, null),
                            new LinearLayout.LayoutParams(dp(70), dp(70)));
                    card.addView(label(profile.displayName, 22, INK, true), topMargin(dp(10)));
                    card.addView(label("owner".equals(profile.memberRole) ? "群主" : "群成员", 12, CYAN, true));
                    card.addView(label("个性签名", 12, SUB, true), topMargin(dp(12)));
                    card.addView(label(profile.signature.isEmpty() ? "未填写" : profile.signature, 15, INK, false));
                    int gender = genderIndex(profile.gender);
                    if (gender > 0) card.addView(label("性别  " + GENDER_LABELS[gender], 14, INK, false), topMargin(dp(9)));
                    if (profile.birthday.matches("\\d{2}-\\d{2}")) {
                        LocalDate day = LocalDate.parse("2000-" + profile.birthday);
                        card.addView(label("生日  " + day.getMonthValue() + "月" + day.getDayOfMonth() + "日",
                                14, INK, false), topMargin(dp(9)));
                    }
                    ScrollView scroll = new ScrollView(this);
                    scroll.addView(card);
                    AlertDialog dialog = new AlertDialog.Builder(this).setTitle("群成员资料").setView(scroll)
                            .setPositiveButton("关闭", null).create();
                    dialog.setOnDismissListener(ignored -> { if (api == active) profileBusy = false; });
                    dialog.show();
                });
            } catch (Exception failure) {
                main.post(() -> {
                    if (isDestroyed() || api != active) return;
                    profileBusy = false;
                    if (!expired(failure)) toast(describe(failure));
                });
            }
        });
    }

    private enum Glyph { MICROPHONE, PHOTO, VIDEO, SMILE, WAVE, SETTINGS, WALLET, INVITE }

    private final class AuroraBackdrop extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private int lastW, lastH;
        private Shader base, orbCyan, orbViolet, orbMint;

        AuroraBackdrop() {
            super(MainActivity.this);
            setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        }

        private void prepare(int w, int h) {
            if (w == lastW && h == lastH && base != null) return;
            lastW = w;
            lastH = h;
            base = new LinearGradient(0, 0, w, h,
                    new int[]{0xFF080F22, 0xFF101D3B, 0xFF0B1630},
                    new float[]{0f, 0.52f, 1f}, Shader.TileMode.CLAMP);
            float max = Math.max(w, h);
            orbCyan = new RadialGradient(w * 0.12f, h * 0.08f, max * 0.62f,
                    new int[]{0x5C25C6E8, 0x20207ED8, 0x000A1228},
                    new float[]{0f, 0.48f, 1f}, Shader.TileMode.CLAMP);
            orbViolet = new RadialGradient(w * 0.92f, h * 0.88f, max * 0.66f,
                    new int[]{0x547864F2, 0x204A44C8, 0x000A1228},
                    new float[]{0f, 0.48f, 1f}, Shader.TileMode.CLAMP);
            orbMint = new RadialGradient(w * 0.82f, h * 0.14f, max * 0.48f,
                    new int[]{0x384FE6D8, 0x122290B8, 0x000A1228},
                    new float[]{0f, 0.48f, 1f}, Shader.TileMode.CLAMP);
        }

        @Override protected void onDraw(Canvas canvas) {
            int w = getWidth(), h = getHeight();
            if (w <= 0 || h <= 0) return;
            prepare(w, h);
            paint.setShader(base);
            canvas.drawRect(0, 0, w, h, paint);
            paint.setShader(orbCyan);
            canvas.drawRect(0, 0, w, h, paint);
            paint.setShader(orbViolet);
            canvas.drawRect(0, 0, w, h, paint);
            paint.setShader(orbMint);
            canvas.drawRect(0, 0, w, h, paint);
            paint.setShader(null);
            paint.setColor(0x66D8F4FF);
            float[][] stars = {{0.18f, 0.14f, 1.3f}, {0.42f, 0.09f, 1.1f}, {0.72f, 0.18f, 1.4f},
                    {0.86f, 0.32f, 1.0f}, {0.28f, 0.36f, 0.9f}, {0.63f, 0.27f, 1.1f}};
            for (float[] star : stars) {
                canvas.drawCircle(w * star[0], h * star[1], dp(star[2]), paint);
            }
        }
    }

    private final class ComposerGlyph extends View {
        private final Glyph glyph;
        private final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);

        ComposerGlyph(Glyph glyph, int color) {
            super(MainActivity.this);
            this.glyph = glyph;
            stroke.setColor(color);
            stroke.setStyle(Paint.Style.STROKE);
            stroke.setStrokeWidth(1.6f);
            stroke.setStrokeCap(Paint.Cap.ROUND);
            stroke.setStrokeJoin(Paint.Join.ROUND);
            setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        }

        @Override protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            canvas.save();
            canvas.scale(getWidth() / 24f, getHeight() / 24f);
            switch (glyph) {
                case MICROPHONE:
                    canvas.drawRoundRect(9, 2, 15, 14, 3, 3, stroke);
                    canvas.drawArc(5, 5, 19, 18, 0, 180, false, stroke);
                    canvas.drawLine(12, 18, 12, 22, stroke);
                    canvas.drawLine(8.5f, 22, 15.5f, 22, stroke);
                    break;
                case PHOTO:
                    canvas.drawRoundRect(2.5f, 4, 21.5f, 20, 3, 3, stroke);
                    canvas.drawCircle(8, 9, 1.5f, stroke);
                    canvas.drawLine(4, 17, 9, 13, stroke);
                    canvas.drawLine(9, 13, 12, 16, stroke);
                    canvas.drawLine(12, 16, 16, 11, stroke);
                    canvas.drawLine(16, 11, 20.5f, 16, stroke);
                    break;
                case VIDEO:
                    canvas.drawRoundRect(2.5f, 5.5f, 15, 18.5f, 3, 3, stroke);
                    canvas.drawLine(15, 10, 21, 7, stroke);
                    canvas.drawLine(21, 7, 21, 17, stroke);
                    canvas.drawLine(21, 17, 15, 14, stroke);
                    break;
                case SMILE:
                    canvas.drawCircle(12, 12, 9.2f, stroke);
                    canvas.drawPoint(9, 10, stroke);
                    canvas.drawPoint(15, 10, stroke);
                    canvas.drawArc(7.8f, 10.5f, 16.2f, 16.5f, 16, 148, false, stroke);
                    break;
                case WAVE:
                    canvas.drawLine(4, 10, 4, 14, stroke);
                    canvas.drawLine(8, 7, 8, 17, stroke);
                    canvas.drawLine(12, 3, 12, 21, stroke);
                    canvas.drawLine(16, 7, 16, 17, stroke);
                    canvas.drawLine(20, 10, 20, 14, stroke);
                    break;
                case SETTINGS:
                    canvas.drawCircle(12, 12, 3.2f, stroke);
                    canvas.drawCircle(12, 12, 7.8f, stroke);
                    canvas.drawLine(12, 2, 12, 4.2f, stroke);
                    canvas.drawLine(12, 19.8f, 12, 22, stroke);
                    canvas.drawLine(2, 12, 4.2f, 12, stroke);
                    canvas.drawLine(19.8f, 12, 22, 12, stroke);
                    break;
                case WALLET:
                    canvas.drawRoundRect(3, 5.5f, 21, 18.5f, 3, 3, stroke);
                    canvas.drawLine(3, 9.5f, 21, 9.5f, stroke);
                    canvas.drawCircle(16.5f, 14, 1.2f, stroke);
                    break;
                case INVITE:
                    canvas.drawCircle(9.5f, 8.5f, 3.2f, stroke);
                    canvas.drawArc(3.5f, 13.5f, 15.5f, 22.5f, 180, 180, false, stroke);
                    canvas.drawLine(18.5f, 8.5f, 18.5f, 14.5f, stroke);
                    canvas.drawLine(15.5f, 11.5f, 21.5f, 11.5f, stroke);
                    break;
            }
            canvas.restore();
        }
    }

    private static final class ChatDraftFile {
        final String kind;
        final File file;
        final long stickerId;
        final Bitmap preview;
        String uploadId;

        ChatDraftFile(String kind, File file, long stickerId, Bitmap preview) {
            this.kind = kind;
            this.file = file;
            this.stickerId = stickerId;
            this.preview = preview;
        }

        void dispose() { if (file != null) file.delete(); }
    }

    private static final class Pending {
        final String id = UUID.randomUUID().toString();
        final String text;
        final List<ChatDraftFile> files;
        final VoiceRecording.Clip voice;
        boolean sending;
        volatile boolean abandoned;
        String failure;

        Pending(String text, List<ChatDraftFile> files, VoiceRecording.Clip voice) {
            this.text = text;
            this.files = files;
            this.voice = voice;
        }

        void dispose() { for (ChatDraftFile file : files) file.dispose(); }
    }

    private static final class Row {
        final String key;
        final long stableId;
        final LocalDate date;
        final ChatApi.Message message;
        final Pending pending;

        private Row(String key, long stableId, LocalDate date,
                    ChatApi.Message message, Pending pending) {
            this.key = key;
            this.stableId = stableId;
            this.date = date;
            this.message = message;
            this.pending = pending;
        }

        static Row date(LocalDate day) {
            return new Row("date:" + day, Long.MIN_VALUE + day.toEpochDay(), day, null, null);
        }

        static Row message(ChatApi.Message record) {
            return new Row("message:" + record.id, record.id, null, record, null);
        }

        static Row pending(Pending pending) {
            return new Row("pending:" + pending.id,
                    -1L - Integer.toUnsignedLong(pending.id.hashCode()), null, null, pending);
        }
    }
}
