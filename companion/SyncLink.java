package com.margin.companion;

import android.content.*;
import android.os.*;
import android.util.Base64;
import okhttp3.*;
import okio.ByteString;
import org.json.JSONObject;
import java.security.SecureRandom;
import java.util.Locale;

final class SyncLink {
    interface Output { void post(String message); }
    private final Output output;
    private final SharedPreferences prefs;
    private final LocalStore store;
    private final Handler handler=new Handler(Looper.getMainLooper());
    private WebSocket socket;
    private String pin="", deviceCode="";
    private boolean enabled, destroyed, ready;
    private int delay=1;
    private String status="未连接";
    SyncLink(Context context,LocalStore store,Output output) {
        this.store=store; this.output=output;
        prefs=context.getSharedPreferences("margin",0);
        enabled=prefs.getBoolean("autoSync",false);
    }
    private synchronized void report(String text) {
        status=text;
        if(destroyed)return;
        try {output.post(new JSONObject().put("state",text).put("enabled",enabled).put("ready",ready).put("code",deviceCode).toString());}
        catch(Exception ignored){}
    }
    synchronized void toggle(boolean on) {
        enabled=on;
        prefs.edit().putBoolean("autoSync",on).apply();
        if(enabled)resume();else close();
    }
    synchronized void resume() {
        if(destroyed)return;
        String raw=prefs.getString("pair","");
        if(raw.isEmpty()){enabled=false;close();return;}
        if(!enabled){report("未启用");return;}
        if(socket!=null && raw.equals(pin)){report(status);return;}
        close();
        try {
            JSONObject pair=new JSONObject(raw);
            pin=raw;
            String alias="sync:"+pair.getString("pin");
            if(!store.configured(alias)){
                byte[] bytes=new byte[32]; new SecureRandom().nextBytes(bytes);
                store.saveKey(alias,ByteString.of(bytes).hex());
            }
            String secret=store.token(alias);
            deviceCode=ByteString.encodeUtf8(secret).sha256().hex().substring(0,8).toUpperCase(Locale.ROOT);
            Request request=CaptureService.pairedRequest(pair).newBuilder()
                .url("wss://"+pair.getString("host")+":38761/sync").header("X-Margin-Device",secret).build();
            report("正在连接，请在电脑核对设备码");
            socket=CaptureService.pairedClient(pair).newWebSocket(request,new WebSocketListener(){
                public void onMessage(WebSocket ws,String value){
                    synchronized(SyncLink.this){
                        if(socket!=ws||destroyed)return;
                        if(value.equals("{\"op\":\"ready\"}")){ready=true;delay=1;report("已连接");}
                        else if(ready)output.post(value);
                    }
                }
                public void onClosing(WebSocket ws,int code,String reason){
                    ws.close(1000,null);
                    failed(ws,code==4003);
                }
                public void onFailure(WebSocket ws,Throwable t,Response r){failed(ws,false);}
            });
        } catch(Exception e){report("连接失败，请重新配对");}
    }
    private synchronized void failed(WebSocket ws,boolean denied){
        if(socket!=ws||destroyed)return;
        socket=null;ready=false;
        if(denied){enabled=false;prefs.edit().putBoolean("autoSync",false).apply();report("电脑拒绝授权");return;}
        report("等待电脑上线");
        handler.postDelayed(this::resume,delay*1000L);
        delay=Math.min(delay*2,90);
    }
    synchronized void send(String json) throws Exception {
        if(!ready||socket==null||json.getBytes("UTF-8").length>8388608||!socket.send(json))
            throw new Exception("同步未连接或会话过大");
    }
    private void close(){
        handler.removeCallbacksAndMessages(null);
        if(socket!=null)socket.cancel();
        socket=null;ready=false;report("未连接");
    }
    synchronized void destroy(){destroyed=true;close();}
}
