package com.margin.companion;

import android.app.*;
import android.content.*;
import android.graphics.*;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.webkit.*;
import java.io.*;
import java.util.concurrent.*;
import org.json.*;

public class ReaderActivity extends Activity {
    private final ExecutorService serial=Executors.newSingleThreadExecutor();
    private final ExecutorService network=Executors.newFixedThreadPool(3);
    private LocalStore store;
    private ReaderApi api;
    private Updates updates;
    private final Runnable updateCheck = () -> {
        if(!isDestroyed() && hasWindowFocus())network.execute(()->{
            if(updates.check(false))emit(-4,"新版本已就绪，在设置中安装",null);
        });
    };
    private ChatGPT chatGPT;
    private SyncLink sync;
    private volatile boolean initialized;
    @Override protected void onResume() {
        super.onResume();
        if(initialized)serial.execute(sync::resume);
        main.removeCallbacks(updateCheck);
        main.postDelayed(updateCheck,12000);
    }
    private WebView page;
    private final ConcurrentLinkedQueue<String> replies = new ConcurrentLinkedQueue<>();
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile boolean opened, requested;
    private AlertDialog startupDialog;
    private final Runnable checkStartup = () -> {
        if (opened || isFinishing() || isDestroyed()) return;
        android.content.pm.PackageInfo engine=WebView.getCurrentWebViewPackage();
        String version=engine==null?"未知":engine.versionName;
        String stage=requested?"M02 · 本地数据未就绪":"M01 · 界面脚本未启动";
        startupDialog=new AlertDialog.Builder(this)
            .setTitle("页边未完成启动")
            .setMessage(stage+"\nWebView "+version+"\n无需开启录屏或相机权限。可以重试，或使用系统更新检查 WebView。重试不会删除记录。")
            .setPositiveButton("重试",(dialog,which)->recreate())
            .setNeutralButton("电脑联动",(dialog,which)->startActivity(new Intent(this,MainActivity.class)))
            .setNegativeButton("退出",(dialog,which)->finish())
            .setCancelable(false).show();
    };
    private ValueCallback<Uri[]> chooser;
    private static final String ORIGIN="https://reader.margin.invalid/";
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        store=new LocalStore(getApplicationContext());
        updates=new Updates(this);
        chatGPT=new ChatGPT(this,store);
        api=new ReaderApi(store,chatGPT);
        sync=new SyncLink(this,store,value->emit(-3,value,null));
        page=new WebView(this);
        page.setBackgroundColor(0xfffaf7ef);
        page.setFitsSystemWindows(true);
        page.setOnApplyWindowInsetsListener((view,insets)->{
            view.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        setContentView(page);
        WebSettings settings=page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        page.setWebViewClient(new WebViewClient() {
            public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest req) { return true; }
            public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest req) {
                String url=req.getUrl().toString();
                if (url.startsWith(ORIGIN)) {
                    String path=url.substring(ORIGIN.length());
                    String type=path.endsWith(".js")?"application/javascript":path.endsWith(".css")?"text/css":
                        path.endsWith(".woff2")?"font/woff2":path.endsWith(".woff")?"font/woff":
                        path.endsWith(".ttf")?"font/ttf":"text/html";
                    if (!path.contains("..")) try {
                        return new WebResourceResponse(type,"UTF-8",getAssets().open(path));
                    } catch(IOException ignored) {}
                }
                return new WebResourceResponse("text/plain","UTF-8",new ByteArrayInputStream(new byte[0]));
            }
        });
        page.setWebChromeClient(new WebChromeClient(){
            public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params) {
                if (chooser!=null) chooser.onReceiveValue(null);
                chooser=callback;
                Intent i=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true);
                try { startActivityForResult(i,4); }
                catch(Exception e) { chooser.onReceiveValue(null); chooser=null; }
                return true;
            }
        });
        page.addJavascriptInterface(new Bridge(),"Reader");
        page.loadUrl(ORIGIN+"index.html");
        main.postDelayed(checkStartup,12000);
    }
    private void emit(int id,Object value,String error) {
        String json=new JSONArray().put(id).put(value).put(error).toString();
        if (json==null) json=new JSONArray().put(id).put(JSONObject.NULL).put("无法读取本地返回值").toString();
        replies.add(json);
        runOnUiThread(()->{
            if (isDestroyed() || page==null) return;
            page.evaluateJavascript("window.drain && window.drain()",null);
        });
    }
    private void pendingCapture() {
        CaptureService service=CaptureService.current;
        if (service==null || !hasWindowFocus()) return;
        byte[] bytes=service.consumePage();
        if (bytes!=null) emit(-2,"data:image/jpeg;base64,"+android.util.Base64.encodeToString(bytes,2),null);
    }
    private void snapshot(int id,Rect area) {
        CaptureService service=CaptureService.current;
        if (service==null) { emit(id,null,"请先开启阅读取图"); return; }
        service.snapshot(area,bytes->{
            if (bytes==null) emit(id,null,"画面还未就绪，请稍后重试");
            else emit(id,"data:image/jpeg;base64,"+android.util.Base64.encodeToString(bytes,2),null);
        });
    }
    private Rect outside() {
        if (!isInMultiWindowMode()) return null;
        android.util.DisplayMetrics dm=new android.util.DisplayMetrics();
        getWindowManager().getDefaultDisplay().getRealMetrics(dm);
        View root=getWindow().getDecorView();
        int[] pos=new int[2];
        root.getLocationOnScreen(pos);
        int w=dm.widthPixels,h=dm.heightPixels;
        int[] gaps={pos[0],w-pos[0]-root.getWidth(),pos[1],h-pos[1]-root.getHeight()};
        int best=0;
        for(int n=1;n<4;n++) if (gaps[n]>gaps[best]) best=n;
        int gap=gaps[best]-8;
        if (gap<100*dm.density) return null;
        switch(best) {
            case 0:return new Rect(0,0,gap,h);
            case 1:return new Rect(w-gap,0,w,h);
            case 2:return new Rect(0,0,w,gap);
            default:return new Rect(0,h-gap,w,h);
        }
    }
    private void screen(int id,String op) {
        try {
            if ("devices".equals(op)) startActivity(new Intent(this,MainActivity.class));
            else if ("bubble".equals(op)) {
                if (!CaptureService.localMode()) throw new Exception("请先开启本地取图");
                if (!android.provider.Settings.canDrawOverlays(this)) {
                    startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION,Uri.parse("package:"+getPackageName())));
                    throw new Exception("请允许页边显示在其他应用上层，返回后再次点开启悬浮取图");
                }
                CaptureService.current.toggleBubble();
            }
            else if ("stop".equals(op)) stopService(new Intent(this,CaptureService.class));
            else if ("start".equals(op)) {
                if (CaptureService.active) throw new Exception("请先停止当前共享");
                if(Build.VERSION.SDK_INT>=33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)!=0)
                    requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS},2);
                else authorize();
            } else if ("status".equals(op)) {
                pendingCapture();
                CaptureService service=CaptureService.current;
                emit(id,new JSONObject().put("bubble",service!=null && service.floating()).put("active",CaptureService.active).put("local",CaptureService.localMode())
                    .put("ready",CaptureService.available()).put("split",outside()!=null)
                    .put("host",getSharedPreferences("margin",0).getString("host","")),null);
                return;
            } else {
                Rect area="split".equals(op)?outside():null;
                if ("split".equals(op) && area==null) throw new Exception("请将课本与 Margin 分屏，或手动截取全屏");
                snapshot(id,area);
                return;
            }
            emit(id,true,null);
        } catch(Exception e) { emit(id,null,e.getMessage()); }
    }
    private void authorize() {
        startActivityForResult(getSystemService(MediaProjectionManager.class).createScreenCaptureIntent(),3);
    }
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] results) {
        if (code==2) authorize();
    }
    @Override protected void onActivityResult(int code,int result,Intent data) {
        super.onActivityResult(code,result,data);
        if(code==3 && result==RESULT_OK && data!=null)
            startForegroundService(new Intent(this,CaptureService.class).putExtra("permission",data).putExtra("local",true));
        if(code==4 && chooser!=null) {
            Uri[] uris=null;
            if (result==RESULT_OK && data!=null) {
                ClipData items=data.getClipData();
                if (items!=null) {
                    uris=new Uri[Math.min(9,items.getItemCount())];
                    for (int i=0;i<uris.length;i++) uris[i]=items.getItemAt(i).getUri();
                } else if(data.getData()!=null) uris=new Uri[]{data.getData()};
                if (uris!=null) for(Uri u:uris) if (u==null || !"content".equals(u.getScheme())) { uris=null; break; }
            }
            chooser.onReceiveValue(uris);
            chooser=null;
        }
    }
    public final class Bridge {
        @JavascriptInterface public String take() { return replies.poll(); }
        @JavascriptInterface public void opened() {
            opened=true;
            main.removeCallbacks(checkStartup);
            main.post(()->{if (startupDialog!=null) startupDialog.dismiss();});
        }
        @JavascriptInterface public void call(int id,String op,String json) {
            if ("list".equals(op)) requested=true;
            if ("cancelLogin".equals(op)) { chatGPT.cancel();emit(id,true,null);return; }
            if ("cancel".equals(op)) { api.cancel(); emit(id,true,null); return; }
            if (op.matches("start|stop|status|devices|split|full|bubble")) {
                runOnUiThread(()->screen(id,op)); return;
            }
            if ("chat".equals(op)) api.reset();
            ExecutorService queue=op.matches("list|write|key|configured|syncInit|syncEnable|syncSend")?serial:network;
            queue.execute(()->{
                try {
                    JSONObject params=new JSONObject(json);
                    Object value;
                    switch(op) {
                        case "syncInit": initialized=true; sync.resume(); value=true; break;
                        case "syncEnable": sync.toggle(params.getBoolean("on")); value=true; break;
                        case "syncSend": sync.send(json); value=true; break;
                        case "updates":
                            String action=params.optString("action");
                            if(action.equals("enable"))updates.enable(params.getBoolean("on"));
                            if(action.equals("check"))updates.check(true);
                            if(action.equals("install"))updates.install();
                            value=updates.state(); break;
                        case "login": chatGPT.login();value=true;break;
                        case "logout": chatGPT.logout();value=true;break;
                        case "list": value=store.list(); break;
                        case "write": store.write(params); value=true; break;
                        case "key": case "configured": case "balance": case "models":
                            value=api.query(op,params); break;
                        case "chat":
                            value=api.talk(params,(text,reason)->emit(-1,new JSONArray().put(id).put(text).put(reason),null));
                            break;
                        case "transfer":
                            String pair=getSharedPreferences("margin",0).getString("pair","");
                            if (pair.isEmpty()) throw new Exception("请先扫码配对电脑");
                            value=api.transfer(new JSONObject(pair),params); break;
                        default: throw new Exception("未知操作");
                    }
                    emit(id,value,null);
                } catch(Exception e) {
                    String reason=e instanceof IOException?"网络中断或已取消，请检查网络和服务地址":
                        e instanceof JSONException?"服务响应格式不兼容":e.getMessage();
                    emit(id,null,reason==null?"操作失败":reason);
                }
            });
        }
    }
    @Override public void onBackPressed() {
        page.evaluateJavascript("window.dismissPanel&&window.dismissPanel()",v->{
            if (!"true".equals(v)) moveTaskToBack(true);
        });
    }
    @Override protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        if (startupDialog!=null) startupDialog.dismiss();
        replies.clear();
        api.cancel();
        chatGPT.destroy();
        sync.destroy();
        network.shutdownNow();
        serial.execute(store::close);
        serial.shutdown();
        page.destroy();
        page=null;
        super.onDestroy();
    }
}
