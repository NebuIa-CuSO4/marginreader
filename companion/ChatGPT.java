package com.margin.companion;

import android.app.Activity;
import android.content.*;
import android.net.Uri;
import android.util.Base64;
import java.io.*;
import java.net.*;
import java.security.*;
import java.security.spec.RSAPublicKeySpec;
import java.math.BigInteger;
import java.util.*;
import java.util.concurrent.TimeUnit;
import okhttp3.*;
import org.json.*;

// Local open-source client flow. Never expose authorization material to the WebView.
final class ChatGPT {
    static final String PROFILE="chatgpt://subscription";
    private static final String ISS="https://auth.openai.com", API="https://api.openai.com/v1";
    private static final String PERMISSION="chatgpt.tokens.use.direct", SESSION="chatgpt-oauth-v1";
    private final Activity activity;
    private final LocalStore store;
    private volatile ServerSocket listener;
    private volatile boolean disposed;
    private final OkHttpClient http=new OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .callTimeout(25,TimeUnit.SECONDS).build();
    ChatGPT(Activity activity,LocalStore store){this.activity=activity;this.store=store;}
    private static String encode(byte[] data){return Base64.encodeToString(data,Base64.URL_SAFE|Base64.NO_WRAP|Base64.NO_PADDING);}
    private static byte[] decode(String data){return Base64.decode(data,Base64.URL_SAFE|Base64.NO_WRAP|Base64.NO_PADDING);}
    private static String random(){byte[] data=new byte[32];new SecureRandom().nextBytes(data);return encode(data);}
    private JSONObject fetch(Request request)throws Exception{
        try(Response r=http.newCall(request).execute()){
            if(!r.isSuccessful())throw new Exception("ChatGPT 请求失败 ("+r.code()+")，请重新授权或检查账号权限");
            return new JSONObject(r.body().string());
        }
    }
    private static void require(boolean ok)throws Exception{
        if(!ok)throw new Exception("ChatGPT 身份验证未通过，请重新登录");
    }
    private String validate(String jwt,String client,String nonce)throws Exception{
        String[] t=jwt.split("\\.",-1);
        require(t.length==3);
        JSONObject h=new JSONObject(new String(decode(t[0]),"UTF-8"));
        require("RS256".equals(h.getString("alg")));
        JSONObject claims=new JSONObject(new String(decode(t[1]),"UTF-8"));
        long now=System.currentTimeMillis()/1000;
        require(ISS.equals(claims.getString("iss"))&&claims.getLong("exp")>now&&claims.getLong("iat")<=now+10
            &&claims.optLong("nbf",0)<=now+10&&nonce.equals(claims.getString("nonce"))&&!claims.getString("sub").isEmpty());
        JSONArray audience=claims.optJSONArray("aud");
        if(audience==null)require(client.equals(claims.getString("aud")));
        else {
            boolean found=false;
            for(int i=0;i<audience.length();i++)found|=client.equals(audience.getString(i));
            require(found&&(audience.length()==1||client.equals(claims.optString("azp"))));
        }
        if(claims.has("azp"))require(client.equals(claims.getString("azp")));
        JSONArray keys=fetch(new Request.Builder().url(ISS+"/.well-known/jwks.json").build()).getJSONArray("keys");
        for(int i=0;i<keys.length();i++){
            JSONObject k=keys.getJSONObject(i);
            if(!h.getString("kid").equals(k.optString("kid"))||!"RSA".equals(k.optString("kty"))
                ||!"RS256".equals(k.optString("alg","RS256"))||!"sig".equals(k.optString("use","sig")))continue;
            RSAPublicKeySpec spec=new RSAPublicKeySpec(new BigInteger(1,decode(k.getString("n"))),new BigInteger(1,decode(k.getString("e"))));
            Signature sig=Signature.getInstance("SHA256withRSA");
            sig.initVerify(KeyFactory.getInstance("RSA").generatePublic(spec));
            sig.update((t[0]+"."+t[1]).getBytes("US-ASCII"));
            require(sig.verify(decode(t[2])));
            return claims.getString("sub");
        }
        throw new Exception("未找到 ChatGPT 的签名公钥");
    }
    private JSONObject exchange(FormBody.Builder form)throws Exception{
        JSONObject token=fetch(new Request.Builder().url(ISS+"/api/accounts/oauth/token")
            .post(form.add("resource",API).build()).build());
        if(!Arrays.asList(token.optString("scope").split("\\s+")).contains(PERMISSION))
            throw new Exception("账号未授予订阅用量权限，请检查 ChatGPT 的应用授权");
        require("bearer".equalsIgnoreCase(token.getString("token_type"))&&!token.getString("access_token").isEmpty()
              &&!token.getString("refresh_token").isEmpty()&&token.getLong("expires_in")>0);
        return token.put("expires",System.currentTimeMillis()+token.getLong("expires_in")*1000L);
    }
    private Uri callback(ServerSocket server,String redirect,String state)throws Exception{
        long until=android.os.SystemClock.elapsedRealtime()+180000;
        while(!disposed&&android.os.SystemClock.elapsedRealtime()<until){
            server.setSoTimeout((int)Math.max(1,until-android.os.SystemClock.elapsedRealtime()));
            try(Socket socket=server.accept()){
                socket.setSoTimeout(2500);
                BufferedReader reader=new BufferedReader(new InputStreamReader(socket.getInputStream(),"US-ASCII"));
                String line=reader.readLine();
                if(line==null||!line.startsWith("GET /auth/callback?")||line.length()>24000)continue;
                String path=line.split(" ")[1];
                Uri result=Uri.parse(redirect+path.substring(path.indexOf('?')));
                if(!state.equals(result.getQueryParameter("state")))continue;
                for(int i=0;i<80;i++){String header=reader.readLine();if(header==null||header.isEmpty())break;}
                socket.getOutputStream().write(("HTTP/1.1 200 OK\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n请返回页边 Margin 查看授权结果。").getBytes("UTF-8"));
                return result;
            }catch(SocketTimeoutException e){if(server.isClosed())break;}
        }
        throw new Exception("ChatGPT 登录已超时");
    }
    boolean connected(){return store.configured(SESSION);}
    private JSONObject session()throws Exception{return new JSONObject(store.token(SESSION));}
    synchronized void login()throws Exception{
        JSONObject previous=connected()?session():null;
        String client=previous==null?"dynamic_agent_client":previous.getString("client");
        SharedPreferences prefs=activity.getSharedPreferences("auth-host",0);
        String host=prefs.getString("id",null);
        if(host==null){host="urn:uuid:"+UUID.randomUUID();require(prefs.edit().putString("id",host).commit());}
        String state=random(),nonce=random(),verifier=random();
        try(ServerSocket server=new ServerSocket(0,4,InetAddress.getByName("127.0.0.1"))){
            listener=server;
            String redirect="http://127.0.0.1:"+server.getLocalPort()+"/auth/callback";
            Uri.Builder url=Uri.parse(ISS+"/api/accounts/authorize").buildUpon()
                .appendQueryParameter("client_id",client).appendQueryParameter("ext_agent_host_id",host)
                .appendQueryParameter("response_type","code").appendQueryParameter("redirect_uri",redirect)
                .appendQueryParameter("scope","openid profile email offline_access resource.invoke "+PERMISSION)
                .appendQueryParameter("resource",API).appendQueryParameter("state",state).appendQueryParameter("nonce",nonce)
                .appendQueryParameter("code_challenge_method","S256")
                .appendQueryParameter("code_challenge",encode(MessageDigest.getInstance("SHA-256").digest(verifier.getBytes("US-ASCII"))));
            if(previous==null)url.appendQueryParameter("agent_name_hint","Margin");
            else url.appendQueryParameter("id_token_hint",previous.getString("id_token"));
            activity.startActivity(new Intent(Intent.ACTION_VIEW,url.build()).addCategory(Intent.CATEGORY_BROWSABLE));
            Uri result=callback(server,redirect,state);
            String code=result.getQueryParameter("code"),issued=result.getQueryParameter("client_id");
            if(result.getQueryParameter("error")!=null||code==null)throw new Exception("登录取消或授权被拒绝");
            if(previous!=null&&issued==null)issued=client;
            require(issued!=null&&!issued.isEmpty()&&!"dynamic_agent_client".equals(issued)&&(previous==null||client.equals(issued)));
            JSONObject tokens=exchange(new FormBody.Builder().add("grant_type","authorization_code")
                .add("client_id",issued).add("code",code).add("redirect_uri",redirect).add("code_verifier",verifier));
            String sub=validate(tokens.getString("id_token"),issued,nonce);
            require(previous==null||sub.equals(previous.getString("subject")));
            if(!disposed)store.saveKey(SESSION,tokens.put("subject",sub).put("client",issued).toString());
        }catch(SocketTimeoutException e){throw new Exception("授权超时，请重新登录");}
        finally{listener=null;}
    }
    void cancel(){ServerSocket s=listener;if(s!=null)try{s.close();}catch(IOException ignored){}}
    void destroy(){disposed=true;cancel();http.dispatcher().cancelAll();}
    synchronized void logout()throws Exception{store.saveKey(SESSION,"");}
    synchronized Request.Builder request(String path)throws Exception{
        if(!connected())throw new Exception("请先登录 ChatGPT");
        JSONObject s=session();
        if(s.getLong("expires")<=System.currentTimeMillis()+60000){
            JSONObject next=exchange(new FormBody.Builder().add("grant_type","refresh_token")
                .add("client_id",s.getString("client")).add("refresh_token",s.getString("refresh_token")));
            for(String key:new String[]{"expires","access_token","refresh_token","scope"})s.put(key,next.get(key));
            store.saveKey(SESSION,s.toString());
        }
        return new Request.Builder().url(API+path).header("Authorization","Bearer "+s.getString("access_token"));
    }
    JSONArray models()throws Exception{
        JSONObject response=fetch(request("/models").build());
        JSONArray models=response.optJSONArray("models"),result=new JSONArray();
        if(models==null)models=response.getJSONArray("data");
        for(int i=0;i<models.length();i++){
            JSONObject m=models.getJSONObject(i);
            String id=m.optString("slug",m.optString("id"));
            if("list".equals(m.optString("visibility","list"))&&!id.isEmpty())result.put(id);
        }
        if(result.length()==0)throw new Exception("账号没有可用的 ChatGPT 模型");
        return result;
    }
}
