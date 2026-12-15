package cn.whalechat.community;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public final class ChatNotifier extends Service {
    static final String REPLY_CHANNEL = "whale_replies";
    private static final String CONNECTION_CHANNEL = "whale_connection";
    private static final String STOP = "cn.whalechat.community.STOP_NOTIFICATION";
    private static final int CONNECTION_ID = 4100;
    private static final int REPLY_ID = 4101;
    private NotificationManager manager;
    private SessionStore sessions;
    private ScheduledExecutorService worker;
    private ChatApi api;

    static void start(Context context) {
        context.startForegroundService(new Intent(context, ChatNotifier.class));
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, ChatNotifier.class));
        clearReply(context);
    }

    static void clearReply(Context context) {
        context.getSystemService(NotificationManager.class).cancel(REPLY_ID);
    }

    @Override public void onCreate() {
        super.onCreate();
        sessions = new SessionStore(this);
        manager = getSystemService(NotificationManager.class);
        NotificationChannel connection = new NotificationChannel(CONNECTION_CHANNEL, "后台连接", NotificationManager.IMPORTANCE_LOW);
        NotificationChannel replies = new NotificationChannel(REPLY_CHANNEL, "鲸鲸的回复", NotificationManager.IMPORTANCE_DEFAULT);
        replies.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(connection);
        manager.createNotificationChannel(replies);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) {
            sessions.setBackgroundEnabled(false);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!sessions.backgroundEnabled() || !sessions.hasSession()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        PendingIntent stop = PendingIntent.getService(this, 5, new Intent(this, ChatNotifier.class).setAction(STOP),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification connection = builder(CONNECTION_CHANNEL)
                .setContentTitle(getString(R.string.app_name))
                .setContentText("后台提醒已开启")
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "关闭提醒", stop).build())
                .build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(CONNECTION_ID, connection, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(CONNECTION_ID, connection);
        }
        if (worker == null) {
            worker = Executors.newSingleThreadScheduledExecutor();
            worker.scheduleWithFixedDelay(this::poll, 1, 22, TimeUnit.SECONDS);
        }
        return START_STICKY;
    }

    private Notification.Builder builder(String channel) {
        PendingIntent open = PendingIntent.getActivity(this, 4, new Intent(this, MainActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this, channel).setSmallIcon(R.drawable.ic_whale_notice).setContentIntent(open);
    }

    private void poll() {
        if (!sessions.backgroundEnabled() || !sessions.hasSession() || !manager.areNotificationsEnabled()) {
            stopSelf();
            return;
        }
        if (MainActivity.chatVisible) return;
        try {
            if (api == null) api = sessions.active();
            if (api == null) { stopSelf(); return; }
            long cursor = sessions.cursor();
            if (cursor < 0) {
                sessions.advanceCursor(api.recent().cursor);
                return;
            }
            boolean hasReply = false;
            for (int index = 0; index < 3 && !MainActivity.chatVisible; index++) {
                ChatApi.Page page = api.after(cursor);
                for (ChatApi.Message message : page.messages) {
                    if (message.assistant && ChatApi.APP.equals(message.source)
                            && !message.clientId.matches("community-job:[0-9]+:[1-9][0-9]*")) hasReply = true;
                }
                cursor = page.cursor;
                if (!page.hasMore) break;
            }
            sessions.advanceCursor(cursor);
            if (hasReply && !MainActivity.chatVisible && sessions.backgroundEnabled()) {
                manager.notify(REPLY_ID, builder(REPLY_CHANNEL).setContentTitle("鲸鲸回复了你")
                        .setContentText("点开查看消息").setVisibility(Notification.VISIBILITY_PRIVATE)
                        .setAutoCancel(true).build());
            }
        } catch (ChatApi.ApiError error) {
            if (error.status == 401) stopSelf();
        } catch (Exception ignored) {
            // Keep the cursor until a successful reconnect to the configured server.
        }
    }

    @Override public void onDestroy() {
        if (worker != null) worker.shutdownNow();
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
