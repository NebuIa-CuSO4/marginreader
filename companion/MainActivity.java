package com.margin.companion;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.hardware.Camera;
import android.media.projection.MediaProjectionManager;
import android.os.*;
import android.view.*;
import android.widget.*;
import com.google.zxing.*;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private final Handler ui = new Handler(Looper.getMainLooper());
    private Camera camera;
    private TextView status;
    private Button scan, share, stop, forget;
    private LinearLayout panel;
    private SharedPreferences prefs;
    private boolean scanning;

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
    private TextView label(String text, int size) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(0xff253d42);
        view.setPadding(dp(6), dp(12), dp(6), dp(12));
        panel.addView(view);
        return view;
    }
    private Button button(String text, View.OnClickListener action) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setOnClickListener(action);
        b.setTextColor(0xffffffff);
        b.setBackgroundTintList(android.content.res.ColorStateList.valueOf(0xff22655e));
        panel.addView(b, -1, dp(60));
        return b;
    }
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        prefs = getSharedPreferences("margin", MODE_PRIVATE);
        ScrollView page = new ScrollView(this);
        page.setBackgroundColor(0xfffaf6ec);
        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(28),dp(54),dp(28),dp(60));
        page.addView(panel);
        setContentView(page);
        label("页边  /  Margin", 30);
        button("返回会话", v -> finish());
        label("在电脑侧栏打开「连接设备」。接续对话只需扫码后返回，电脑要截取平板画面时再开启共享。只扫描自己电脑的配对码。", 17);
        status = label("", 19);
        scan = button("扫描电脑配对码", v -> {
            if (checkSelfPermission(android.Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED)
                requestPermissions(new String[]{android.Manifest.permission.CAMERA}, 1);
            else scanCode();
        });
        share = button("连接并共享屏幕", v -> {
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 2);
            else authorize();
        });
        stop = button("停止共享", v -> stopService(new Intent(this, CaptureService.class)));
        forget = button("清除电脑配对", v -> prefs.edit().clear().apply());
        label("授权后，配对电脑可按需获取整个屏幕，包括通知和其他应用。Margin 在预览或发送时取图，发送时画面或识别文字会交给所选模型。请先关闭敏感内容。锁屏或点击停止可结束共享。", 15);
    }
    private final Runnable refresh = new Runnable() {
        public void run() {
            boolean active = CaptureService.active;
            String host = prefs.getString("host", "");
            status.setText((host.isEmpty() ? "等待扫码" : "电脑  " + host) + "\n" + CaptureService.message);
            stop.setVisibility(active ? View.VISIBLE : View.GONE);
            scan.setVisibility(active || scanning ? View.GONE : View.VISIBLE);
            share.setVisibility(active || scanning || host.isEmpty() ? View.GONE : View.VISIBLE);
            forget.setVisibility(share.getVisibility());
            ui.postDelayed(this, 400);
        }
    };
    @Override protected void onResume() { super.onResume(); refresh.run(); }
    @Override protected void onPause() {
        ui.removeCallbacks(refresh);
        if (scanner != null) scanner.dismiss();
        super.onPause();
    }
    private void authorize() {
        startActivityForResult(getSystemService(MediaProjectionManager.class).createScreenCaptureIntent(), 3);
    }
    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        if (code == 2) authorize();
        else if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) scanCode();
        else toast("请允许使用相机扫码");
    }
    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == 3 && result == RESULT_OK && data != null)
            startForegroundService(new Intent(this, CaptureService.class).putExtra("permission", data));
    }
    private void toast(String msg) { Toast.makeText(this, msg, Toast.LENGTH_LONG).show(); }
    private Dialog scanner;
    private void scanCode() {
        scanning = true;
        scanner = new Dialog(this);
        scanner.setTitle("对准电脑上的二维码");
        SurfaceView view = new SurfaceView(this);
        int w = Math.min(dp(520), (int)(getResources().getDisplayMetrics().widthPixels * .8));
        scanner.setContentView(view, new ViewGroup.LayoutParams(w, w * 3 / 4));
        scanner.setOnDismissListener(d -> {
            scanning = false;
            scanner = null;
            if (camera != null) {
                camera.setPreviewCallback(null);
                camera.release();
                camera = null;
            }
        });
        view.getHolder().addCallback(new SurfaceHolder.Callback() {
            public void surfaceChanged(SurfaceHolder h,int f,int w,int height) {}
            public void surfaceDestroyed(SurfaceHolder h) {}
            public void surfaceCreated(SurfaceHolder h) {
                try {
                    camera = Camera.open();
                    Camera.Parameters p = camera.getParameters();
                    Camera.Size best = p.getPreviewSize();
                    for (Camera.Size s : p.getSupportedPreviewSizes())
                        if (Math.abs(s.width - 1280) < Math.abs(best.width - 1280)) best = s;
                    p.setPreviewSize(best.width,best.height);
                    if (p.getSupportedFocusModes().contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE))
                        p.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
                    camera.setParameters(p);
                    Camera.CameraInfo info = new Camera.CameraInfo();
                    Camera.getCameraInfo(0,info);
                    camera.setDisplayOrientation((info.orientation - getWindowManager().getDefaultDisplay().getRotation()*90 + 360)%360);
                    camera.setPreviewDisplay(h);
                    camera.setPreviewCallback(MainActivity.this::decode);
                    camera.startPreview();
                } catch (Exception e) { toast("无法打开相机，请检查权限"); scanner.dismiss(); }
            }
        });
        scanner.show();
    }
    private long next;
    private void decode(byte[] data, Camera cam) {
        if (camera != cam || scanner == null || SystemClock.elapsedRealtime() < next) return;
        next = SystemClock.elapsedRealtime() + 240;
        Camera.Size s = cam.getParameters().getPreviewSize();
        try {
            LuminanceSource y = new PlanarYUVLuminanceSource(data,s.width,s.height,0,0,s.width,s.height,false);
            String raw = new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(y))).getText();
            JSONObject pair = new JSONObject(raw);
            String host = pair.getString("host");
            if (!android.util.Patterns.IP_ADDRESS.matcher(host).matches() || host.contains(":") ||
                    !pair.getString("pin").matches("[A-F0-9]{64}") || !pair.getString("secret").matches("[a-f0-9]{64}")) return;
            prefs.edit().putString("host",host).putString("pair",raw).apply();
            cam.setPreviewCallback(null);
            scanner.dismiss();
            toast("已配对，可返回接续会话或继续共享屏幕");
        } catch (Exception ignored) { /* No readable Margin QR in this frame. */ }
    }
}
