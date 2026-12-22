package com.margin.companion;

import android.app.Activity;
import android.content.*;
import android.content.pm.*;
import android.net.*;
import android.provider.Settings;
import android.util.Base64;
import java.io.*;
import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.util.concurrent.TimeUnit;
import okhttp3.*;
import okio.ByteString;
import org.json.*;

final class Updates {
    private static final String ROOT="https://github.com/NebuIa-CuSO4/marginreader/releases/";
    private final Activity app;
    private final SharedPreferences prefs;
    private final PackageInfo current;
    private final File apk;
    private final OkHttpClient client=new OkHttpClient.Builder().followSslRedirects(false)
        .connectTimeout(10,TimeUnit.SECONDS).readTimeout(40,TimeUnit.SECONDS).build();
    private volatile boolean checking;
    private volatile String status="尚未检查";
    Updates(Activity activity){
        app=activity;
        prefs=app.getSharedPreferences("updates",0);
        apk=UpdateFile.apk(app);
        try {current=app.getPackageManager().getPackageInfo(app.getPackageName(),PackageManager.GET_SIGNATURES);}
        catch(Exception e){throw new IllegalStateException(e);}
        if(current.versionCode>=prefs.getInt("target",0)&&apk.exists())apk.delete();
    }
    JSONObject state()throws Exception{
        boolean ready=apk.exists()&&prefs.getInt("target",0)>current.versionCode;
        return new JSONObject().put("version",current.versionName).put("ready",ready)
          .put("auto",prefs.getBoolean("auto",true)).put("checking",checking)
          .put("status",checking?"检查更新中…":ready?prefs.getString("version","")+" 已下载，等待安装":status);
    }
    void enable(boolean on){prefs.edit().putBoolean("auto",on).apply();}
    private static void require(boolean valid)throws Exception{if(!valid)throw new Exception("校验失败");}
    private Response get(String url)throws IOException{
        return client.newCall(new Request.Builder().url(url).build()).execute();
    }
    private JSONObject manifest()throws Exception{
        try(Response res=get(ROOT+"latest/download/margin-update.json")){
            require(res.isSuccessful());
            JSONObject envelope=new JSONObject(res.peekBody(32768).string());
            byte[] payload=Base64.decode(envelope.getString("payload"),2);
            java.security.Signature sig=java.security.Signature.getInstance("SHA256withRSA");
            sig.initVerify(KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(Base64.decode(ReleaseKey.VALUE,2))));
            sig.update(payload);
            require(sig.verify(Base64.decode(envelope.getString("signature"),2)));
            return new JSONObject(new String(payload,"UTF-8"));
        }
    }
    private void verify(File file,int code,String version,String hash)throws Exception{
        MessageDigest digest=MessageDigest.getInstance("SHA-256");
        try(InputStream in=new FileInputStream(file)){
            byte[] buffer=new byte[65536];
            for(int n;(n=in.read(buffer))!=-1;)digest.update(buffer,0,n);
        }
        require(ByteString.of(digest.digest()).hex().equals(hash));
        PackageInfo update=app.getPackageManager().getPackageArchiveInfo(file.getPath(),PackageManager.GET_SIGNATURES);
        require(update!=null&&update.packageName.equals(current.packageName)&&update.versionCode==code&&code>current.versionCode
          &&version.equals(update.versionName)&&current.signatures!=null&&current.signatures.length>0
          &&java.util.Arrays.equals(current.signatures,update.signatures));
    }
    boolean check(boolean manual){
        synchronized(this){if(checking)return false;checking=true;}
        File temp=new File(app.getCacheDir(),"Margin-part.apk");
        try{
            if(!manual){
                if(!prefs.getBoolean("auto",true)||System.currentTimeMillis()-prefs.getLong("last",0)<21600000)return false;
                ConnectivityManager cm=app.getSystemService(ConnectivityManager.class);
                if(cm.isActiveNetworkMetered()||cm.getActiveNetwork()==null)return false;
            }
            prefs.edit().putLong("last",System.currentTimeMillis()).apply();
            JSONObject data=manifest();
            String v=data.getString("version");
            require(v.matches("[0-9]{1,4}\\.[0-9]{1,2}\\.[0-9]{1,2}"));
            String[] p=v.split("\\.");
            int code=Integer.parseInt(p[0])*100000+Integer.parseInt(p[1])*100+Integer.parseInt(p[2]);
            if(code<=current.versionCode){status="已是最新版本";return false;}
            if(apk.exists()&&prefs.getInt("target",0)==code){
                try{verify(apk,code,v,data.getJSONObject("Margin-Android-"+v+".apk").getString("sha256"));return true;}
                catch(Exception invalid){apk.delete();}
            }
            String name="Margin-Android-"+v+".apk";
            JSONObject item=data.getJSONObject(name);
            long size=item.getLong("size");
            require(size>0&&size<=150000000);
            try(Response res=get(ROOT+"download/v"+v+"/"+name);OutputStream out=new FileOutputStream(temp)){
                require(res.isSuccessful());
                InputStream in=res.body().byteStream();
                byte[] buf=new byte[65536];
                long total=0;
                for(int n;(n=in.read(buf))!=-1;){
                    total+=n;require(total<=size);out.write(buf,0,n);
                }
                require(total==size);
            }
            String hash=item.getString("sha256");
            verify(temp,code,v,hash);
            require(temp.renameTo(apk));
            prefs.edit().putInt("target",code).putString("version",v).putString("hash",hash).commit();
            return true;
        }catch(Exception e){status="未取得可信更新，请稍后重试或检查 GitHub 连接";return false;}
        finally{temp.delete();checking=false;}
    }
    void install()throws Exception{
        if(checking)throw new Exception("请等待检查完成");
        verify(apk,prefs.getInt("target",0),prefs.getString("version",""),prefs.getString("hash",""));
        if(!app.getPackageManager().canRequestPackageInstalls()){
            app.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+app.getPackageName())));
            throw new Exception("授权安装后，请返回再次点安装");
        }
        app.startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(UpdateFile.URI,"application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
    }
}
