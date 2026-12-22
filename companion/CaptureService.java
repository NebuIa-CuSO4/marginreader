package com.margin.companion;

import android.app.*;
import android.content.*;
import android.content.res.Configuration;
import android.graphics.*;
import android.hardware.display.*;
import android.media.*;
import android.media.projection.*;
import android.os.*;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import java.io.ByteArrayOutputStream;
import java.security.*;
import java.security.cert.*;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.*;
import okhttp3.*;
import okio.ByteString;
import org.json.JSONObject;

public class CaptureService extends Service {
    static volatile boolean active;
    static volatile CaptureService current;
    private boolean local;
    private ReadingBubble bubble;
    private byte[] pendingPage;
    private final Handler main = new Handler(Looper.getMainLooper());
    boolean floating() { return bubble != null; }
    void toggleBubble() {
        if (bubble != null) { bubble.remove(); bubble=null; }
        else if (local && !ended) bubble=new ReadingBubble(this);
    }
    byte[] consumePage() {
        byte[] bytes=pendingPage;
        pendingPage=null;
        return bytes;
    }
    void capturePage(boolean floating) {
        if (ended || !local) return;
        main.postDelayed(()->snapshot(null,bytes->main.post(()->{
            if (ended) return;
            if (bubble!=null) bubble.show();
            if (bytes==null) {
                android.widget.Toast.makeText(this,"未取得画面，请重试",0).show();
                return;
            }
            pendingPage=bytes;
            if (floating) {
                try { startActivity(new Intent(this,ReaderActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
                catch (RuntimeException ignored) {}
            }
            android.widget.Toast.makeText(this,"已取图，返回页边检查选区",0).show();
        })),floating?180:2200);
    }
    static boolean localMode() { return current != null && current.local; }
    static boolean available() { return current != null && current.hasFrame; }
    private volatile boolean hasFrame;
    static volatile String message = "未共享";
    private final HandlerThread worker = new HandlerThread("Margin screen");
    private Handler io;
    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader reader;
    private Image frame;
    private OkHttpClient client;
    private Request request;
    private WebSocket peer;
    private int delay = 1;
    private long disconnectedAt;
    private boolean online;
    private volatile boolean ended;
    private final BroadcastReceiver lock = new BroadcastReceiver() {
        public void onReceive(Context c, Intent i) { finish("锁屏已结束共享"); }
    };
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public void onCreate() {
        super.onCreate();
        worker.start();
        io = new Handler(worker.getLooper());
        registerReceiver(lock, new IntentFilter(Intent.ACTION_SCREEN_OFF));
    }
    @Override public int onStartCommand(Intent start, int flags, int id) {
        if ("snap".equals(start.getAction())) {
            if (active) capturePage(false); else stopSelf();
            return START_NOT_STICKY;
        }
        if ("stop".equals(start.getAction())) { finish("已停止共享"); return START_NOT_STICKY; }
        if (active) return START_NOT_STICKY;
        local = start.getBooleanExtra("local",false);
        current = this;
        active = true;
        message = "正在启动共享…";
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("screen", "屏幕共享", NotificationManager.IMPORTANCE_LOW));
        PendingIntent stop = PendingIntent.getService(this, 0, new Intent(this, CaptureService.class).setAction("stop"), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = new Notification.Builder(this, "screen").setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle(local ? "Margin · 本地阅读取图中" : "Margin · 正在共享给电脑").setContentText("点此停止共享").setContentIntent(stop)
            .setOngoing(true).addAction(android.R.drawable.ic_delete,"停止共享",stop);
        if (local) builder.addAction(android.R.drawable.ic_menu_camera, "2 秒后取图",
            PendingIntent.getService(this, 2, new Intent(this, CaptureService.class).setAction("snap"),
                PendingIntent.FLAG_IMMUTABLE));
        Notification n = builder.build();
        try {
            startForeground(1,n);
            Intent data = start.getParcelableExtra("permission");
            projection = getSystemService(MediaProjectionManager.class).getMediaProjection(Activity.RESULT_OK, data);
            projection.registerCallback(new MediaProjection.Callback() {
                public void onStop() { finish("系统已结束共享"); }
                public void onCapturedContentResize(int w, int h) { resize(w,h); }
            },io);
            io.post(() -> {
                try {
                    resize(0,0);
                    if (local) { message = "本地阅读中"; return; }
                    configure(new JSONObject(getSharedPreferences("margin",MODE_PRIVATE).getString("pair","")));
                    connect();
                } catch (Exception e) { finish("连接初始化失败，请重新扫码"); }
            });
        } catch (Exception e) { finish("无法获取屏幕，请重新授权"); }
        return START_NOT_STICKY;
    }
    static OkHttpClient pairedClient(JSONObject pair) throws Exception {
        String host = pair.getString("host");
        ByteString pin = ByteString.decodeHex(pair.getString("pin"));
        X509TrustManager trust = new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            public void checkClientTrusted(X509Certificate[] c, String t) throws CertificateException { throw new CertificateException(); }
            public void checkServerTrusted(X509Certificate[] c, String t) throws CertificateException {
                if (c == null || c.length == 0 || !ByteString.of(c[0].getEncoded()).sha256().equals(pin))
                    throw new CertificateException("Unexpected computer");
                c[0].checkValidity();
            }
        };
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null,new TrustManager[]{trust},null);
        return new OkHttpClient.Builder().sslSocketFactory(tls.getSocketFactory(),trust)
            .hostnameVerifier((name,session) -> host.equals(name))
            .proxy(java.net.Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false)
            .pingInterval(8,TimeUnit.SECONDS).connectTimeout(4,TimeUnit.SECONDS).build();
    }
    static Request pairedRequest(JSONObject pair) throws Exception {
        return new Request.Builder().url("wss://" + pair.getString("host") + ":38761/screen")
            .header("Authorization","Bearer " + pair.getString("secret")).build();
    }
    private void configure(JSONObject pair) throws Exception {
        client = pairedClient(pair);
        request = pairedRequest(pair);
    }
    private void connect() {
        if (ended) return;
        if (disconnectedAt == 0) disconnectedAt = SystemClock.elapsedRealtime();
        if (SystemClock.elapsedRealtime() - disconnectedAt > 120000) {
            finish("电脑无响应，共享已停止，请确认网络或重新扫码");
            return;
        }
        message = "连接电脑中…";
        peer = client.newWebSocket(request, new WebSocketListener() {
            public void onOpen(WebSocket ws, Response response) {
                io.post(() -> {
                    if (ws != peer || ended) return;
                    delay = 1;
                    disconnectedAt = 0;
                    online = true;
                    ready();
                });
            }
            public void onMessage(WebSocket ws, String cmd) {
                io.post(() -> {
                    if (ws != peer || ended) return;
                    if (cmd.equals("stop")) finish("电脑已断开共享");
                    else if (cmd.matches("[a-f0-9]{16}:(0|1280|1920)")) send(ws,cmd);
                });
            }
            public void onClosing(WebSocket ws, int code, String reason) {
                ws.close(1000,null);
                io.post(() -> { if (peer == ws && code == 1000) finish("电脑已断开共享"); else retry(ws); });
            }
            public void onFailure(WebSocket ws, Throwable t, Response r) { io.post(() -> retry(ws)); }
        });
    }
    private void retry(WebSocket ws) {
        if (ended || ws != peer) return;
        online = false;
        peer = null;
        message = "重连中，请检查电脑地址、防火墙和配对码";
        io.postDelayed(this::connect, delay * 1000L);
        delay = Math.min(delay * 2, 8);
    }
    private void ready() {
        if (!online || ended) return;
        peer.send(frame == null ? "idle" : "ready");
        message = frame == null ? "已连接，等待画面" : "共享中 · 可以返回课本";
    }
    @Override public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        if (Build.VERSION.SDK_INT < 34) io.post(() -> resize(0,0));
    }
    private void clearFrame() {
        if (frame != null) frame.close();
        frame = null;
        hasFrame = false;
        if (reader != null) reader.close();
        reader = null;
    }
    private void resize(int width, int height) {
        if (ended) return;
        DisplayMetrics metrics = new DisplayMetrics();
        getSystemService(WindowManager.class).getDefaultDisplay().getRealMetrics(metrics);
        int w = width > 0 ? width : metrics.widthPixels;
        int h = height > 0 ? height : metrics.heightPixels;
        if (reader != null && reader.getWidth()==w && reader.getHeight()==h) return;
        try {
            if (display != null) display.setSurface(null);
            clearFrame();
            ready();
            reader = ImageReader.newInstance(w,h,PixelFormat.RGBA_8888,4);
            reader.setOnImageAvailableListener(r -> {
                if (r != reader || ended) return;
                Image fresh = r.acquireLatestImage();
                if (fresh == null) return;
                boolean first = frame == null;
                if (!first) frame.close();
                frame = fresh;
                hasFrame = true;
                if (first) ready();
            },io);
            if (display == null) {
                display = projection.createVirtualDisplay("Margin",w,h,metrics.densityDpi,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,reader.getSurface(),null,io);
                if (display == null) finish("无法开始屏幕共享");
            } else {
                display.resize(w,h,metrics.densityDpi);
                display.setSurface(reader.getSurface());
            }
        } catch (RuntimeException e) { finish("无法获取屏幕，请重新共享"); }
    }
    private void send(WebSocket ws, String cmd) {
        ByteString id = ByteString.encodeUtf8(cmd.substring(0,16));
        byte[] bytes = encode(Integer.parseInt(cmd.substring(17)),null);
        if (!ended) ws.send(bytes == null ? id : new okio.Buffer().write(id).write(bytes).readByteString());
    }
    interface Snapshot { void receive(byte[] image); }
    void snapshot(Rect region, Snapshot callback) {
        if (ended || !io.post(() -> callback.receive(ended ? null : encode(1920,region)))) callback.receive(null);
    }
    private byte[] encode(int limit, Rect region) {
        Bitmap raw = null, scaled = null;
        try {
            if (frame == null || !getSystemService(PowerManager.class).isInteractive()) return null;
            Image.Plane plane = frame.getPlanes()[0];
            int w = frame.getWidth(), h = frame.getHeight();
            int stride = plane.getRowStride()/4;
            raw = Bitmap.createBitmap(stride,h,Bitmap.Config.ARGB_8888);
            java.nio.ByteBuffer pixels = plane.getBuffer().duplicate();
            pixels.rewind();
            if (pixels.remaining() < raw.getByteCount()) {
                java.nio.ByteBuffer padded = java.nio.ByteBuffer.allocate(raw.getByteCount());
                padded.put(pixels);
                padded.rewind();
                pixels = padded;
            }
            raw.copyPixelsFromBuffer(pixels);
            int x=0, y=0;
            if (region != null) {
                if (!region.intersect(0,0,w,h)) return null;
                x=region.left; y=region.top; w=region.width(); h=region.height();
            }
            float ratio = limit == 0 ? 1 : Math.min(1f,(float)limit/Math.max(w,h));
            Matrix m = new Matrix();
            m.setScale(ratio,ratio);
            scaled = Bitmap.createBitmap(raw,x,y,w,h,m,true);
            ByteArrayOutputStream out = new ByteArrayOutputStream();

            boolean ok = scaled.compress(Bitmap.CompressFormat.JPEG,88,out);
            return !ended && ok && out.size() <= 8388592 ? out.toByteArray() : null;
        } catch (Exception | OutOfMemoryError e) { return null; }
        finally {
            if (scaled != null && scaled != raw) scaled.recycle();
            if (raw != null) raw.recycle();
        }
    }
    private void finish(String reason) {
        if (ended) return;
        ended = true;
        message = reason;
        stopSelf();
    }
    @Override public void onDestroy() {
        if (!ended) message = "已停止共享";
        ended = true;
        active = false;
        current = null;
        pendingPage=null;
        main.removeCallbacksAndMessages(null);
        if (bubble!=null) { bubble.remove(); bubble=null; }
        unregisterReceiver(lock);
        io.post(() -> {
            if (peer != null) peer.close(1000,"stop");
            if (display != null) display.release();
            clearFrame();
            if (projection != null) projection.stop();
            worker.quitSafely();
        });
        super.onDestroy();
    }
}
