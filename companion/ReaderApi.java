package com.margin.companion;

import java.util.concurrent.TimeUnit;
import java.io.*;
import okhttp3.*;
import org.json.*;

final class ReaderApi {
    private final LocalStore store;
    private final OkHttpClient http=new OkHttpClient.Builder().followRedirects(false)
        .followSslRedirects(false).connectTimeout(12,TimeUnit.SECONDS).readTimeout(120,TimeUnit.SECONDS).build();
    private volatile Call generation;
    private volatile boolean canceled;
    private final ChatGPT subscription;
    ReaderApi(LocalStore store,ChatGPT subscription) { this.store=store; this.subscription=subscription; }
    interface Delta { void send(String text,String thought); }
    void reset() { canceled=false; }
    void cancel() {
        canceled=true;
        Call c=generation;
        if (c!=null) c.cancel();
    }
    static String endpoint(JSONObject params) throws Exception {
        HttpUrl url=HttpUrl.parse(params.getString("url"));
        if (url==null || !url.isHttps() || !url.username().isEmpty() || !url.password().isEmpty()
            || url.query()!=null || url.fragment()!=null) throw new Exception("请使用 HTTPS API 基础地址");
        return url.toString().replaceAll("/+$","");
    }
    private Request.Builder request(String base,String path) throws Exception {
        return new Request.Builder().url(base+path).header("Authorization","Bearer "+store.token(base));
    }
    private void check(Response res) throws Exception {
        if (res.isSuccessful()) return;
        String tip=res.code()==401?"请检查 API Key":res.code()==402?"余额不足":
            res.code()==429?"请求频繁，请稍后重试":res.code()==400?"请检查模型、图片和联网能力":"请检查服务地址及模型";
        throw new Exception("HTTP "+res.code()+" · "+tip);
    }
    Object query(String op, JSONObject p) throws Exception {
        if(ChatGPT.PROFILE.equals(p.optString("url"))){
            if(op.equals("configured"))return subscription.connected();
            if(op.equals("models"))return subscription.models();
            throw new Exception("ChatGPT 使用浏览器授权");
        }
        String base=endpoint(p);
        if (op.equals("configured")) return store.configured(base);
        if (op.equals("key")) { store.saveKey(base,p.getString("value").trim()); return true; }
        boolean balance=op.equals("balance");
        if (balance && !base.equals("https://api.deepseek.com")) throw new Exception("仅支持 DeepSeek 余额");
        try(Response res=http.newCall(request(base,balance?"/user/balance":"/models").build()).execute()) {
            check(res);
            JSONArray rows=new JSONObject(res.body().string()).getJSONArray(balance?"balance_infos":"data");
            JSONArray result=new JSONArray();
            for(int i=0;i<rows.length();i++) {
                JSONObject item=rows.getJSONObject(i);
                result.put(balance?item.getString("currency")+" "+item.getString("total_balance"):item.getString("id"));
            }
            return result;
        }
    }
    private JSONArray uploadPages(JSONObject p)throws Exception {
        final String base="https://api.deepseek.com";
        JSONObject body=p.getJSONObject("body");
        if(!base.equals(endpoint(p))||!"deepseek-flash".equals(body.getString("model")))throw new Exception("仅支持官方视觉模型");
        JSONArray messages=body.getJSONArray("messages"), refs=new JSONArray();
        JSONArray parts=messages.getJSONObject(messages.length()-1).getJSONArray("content");
        for(int i=0;i<parts.length();i++){
            JSONObject part=parts.getJSONObject(i);
            if(!"image_url".equals(part.getString("type")))continue;
            String url=part.getJSONObject("image_url").getString("url");
            int comma=url.indexOf(',');
            if(comma<0||!url.substring(0,comma).matches("data:image/(png|jpeg|webp);base64"))throw new Exception("连续阅读仅支持 PNG、JPEG、WebP");
            String mime=url.substring(5,url.indexOf(';'));
            byte[] bytes=android.util.Base64.decode(url.substring(comma+1),0);
            MultipartBody form=new MultipartBody.Builder().setType(MultipartBody.FORM)
              .addFormDataPart("purpose","user_data")
              .addFormDataPart("expires_after[anchor]","created_at")
              .addFormDataPart("expires_after[seconds]","3600")
              .addFormDataPart("file","page."+mime.substring(6),RequestBody.create(MediaType.parse(mime),bytes)).build();
            Call upload=http.newCall(request(base,"/files").post(form).build());
            generation=upload;
            if(canceled)upload.cancel();
            try(Response res=upload.execute()){
                check(res);
                JSONObject data=new JSONObject(res.body().string());
                String id=data.getString("id");
                long expires=data.getLong("expires_at")*1000L;
                if(!id.matches("file-[A-Za-z0-9_-]+")||expires<=System.currentTimeMillis()+60000)throw new Exception("临时图片有效期异常");
                refs.put(new JSONObject().put("id",id).put("expires",expires));
                parts.put(i,new JSONObject().put("type","file").put("file_id",id));
            }finally{generation=null;}
        }
        return refs;
    }
    JSONObject talk(JSONObject p, Delta publish) throws Exception {
        boolean plus=ChatGPT.PROFILE.equals(p.optString("url"));
        JSONArray pages=p.optBoolean("upload")?uploadPages(p):null;
        Request.Builder builder=plus?subscription.request("/responses"):request(endpoint(p),"/chat/completions");
        Request req=builder.header("Accept","text/event-stream").post(RequestBody.create(
            MediaType.parse("application/json; charset=utf-8"),p.getJSONObject("body").toString())).build();
        Call call=http.newCall(req);
        generation=call;
        if (canceled) call.cancel();
        StringBuilder answer=new StringBuilder(),reason=new StringBuilder();
        StringBuilder text=new StringBuilder(),thought=new StringBuilder();
        long last=0;
        boolean done=false;
        JSONObject counts=new JSONObject();
        try (Response res=call.execute()) {
            if(plus && (res.code()==401||res.code()==403))throw new Exception("请重新登录 ChatGPT 并确认订阅权限");
            if(plus && res.code()==402)throw new Exception("ChatGPT 计划用量不足");
            check(res);
            BufferedReader in=new BufferedReader(res.body().charStream());
            String line;
            while ((line=in.readLine())!=null) {
                if (!line.startsWith("data:")) continue;
                String value=line.substring(5).trim();
                if (value.equals("[DONE]")) { if(!plus)done=true; break; }
                if (value.isEmpty()) continue;
                JSONObject chunk=new JSONObject(value);
                if (chunk.has("error")) throw new Exception("服务中断了本次回答");
                if(plus){
                    String type=chunk.optString("type");
                    if(type.equals("response.completed")){
                        done=true;
                        JSONArray output=chunk.getJSONObject("response").optJSONArray("output");
                        StringBuilder finalText=new StringBuilder();
                        if(output!=null)for(int i=0;i<output.length();i++){
                            JSONObject item=output.getJSONObject(i);
                            if(!"message".equals(item.optString("type")))continue;
                            JSONArray parts=item.optJSONArray("content");
                            if(parts==null)continue;
                            for(int j=0;j<parts.length();j++){
                                JSONObject part=parts.getJSONObject(j);
                                if(!"output_text".equals(part.optString("type")))continue;
                                if(finalText.length()>0)finalText.append("\n");
                                finalText.append(part.optString("text"));
                                JSONArray refs=part.optJSONArray("annotations");
                                if(refs!=null)for(int k=0;k<refs.length();k++){
                                    String url=refs.getJSONObject(k).optString("url");
                                    if(url.startsWith("https://"))finalText.append("\n\n").append(url);
                                }
                            }
                        }
                        if(finalText.length()>0){answer=finalText;text.setLength(0);}
                        break;
                    }
                    if(type.equals("response.failed")||type.equals("response.incomplete")||type.equals("error"))throw new Exception("ChatGPT 未能完成回答");
                    if(type.equals("response.output_text.delta"))text.append(chunk.optString("delta"));
                    else if(type.equals("response.reasoning_summary_text.delta"))thought.append(chunk.optString("delta"));
                    else continue;
                }else{
                JSONObject usage=chunk.optJSONObject("usage");
                if(usage!=null && usage.optInt("prompt_tokens",0)>0){
                    counts.put("prompt",usage.getInt("prompt_tokens"));
                    JSONObject details=usage.optJSONObject("prompt_tokens_details");
                    int hits=usage.optInt("prompt_cache_hit_tokens",details==null?-1:details.optInt("cached_tokens",-1));
                    if(hits>=0)counts.put("hit",hits);
                }
                JSONArray choices=chunk.optJSONArray("choices");
                if (choices==null || choices.length()==0) continue;
                JSONObject choice=choices.getJSONObject(0);
                if (!choice.isNull("finish_reason")) done=true;
                JSONObject d=choice.optJSONObject("delta");
                if (d==null) continue;
                if (!d.isNull("content")) text.append(d.getString("content"));
                if (!d.isNull("reasoning_content")) thought.append(d.getString("reasoning_content"));
                }
                long now=System.currentTimeMillis();
                if (now-last>=70) {
                    publish.send(text.toString(),thought.toString());
                    answer.append(text); reason.append(thought);
                    text.setLength(0); thought.setLength(0); last=now;
                }
            }
            answer.append(text); reason.append(thought);
            if (!done || answer.length()==0) throw new Exception("回答不完整，请重试或检查模型流式输出能力");
            return counts.put("answer",answer.toString()).put("reason",reason.toString()).put("refs",pages);
        } finally { generation=null; }
    }
    JSONObject transfer(JSONObject pair,JSONObject data) throws Exception {
        OkHttpClient link=CaptureService.pairedClient(pair).newBuilder().readTimeout(60,TimeUnit.SECONDS).build();
        Request req=CaptureService.pairedRequest(pair).newBuilder()
            .url("https://"+pair.getString("host")+":38761/transfer")
            .post(RequestBody.create(MediaType.parse("application/json; charset=utf-8"),data.toString())).build();
        try(Response res=link.newCall(req).execute()) {
            if (!res.isSuccessful()) throw new Exception("未能接续，请检查电脑端是否允许传送或重新配对");
            return new JSONObject(res.body().string());
        } finally { link.connectionPool().evictAll(); }
    }
}
