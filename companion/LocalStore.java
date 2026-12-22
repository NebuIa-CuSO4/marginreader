package com.margin.companion;

import android.content.*;
import android.database.Cursor;
import android.database.sqlite.*;
import android.security.keystore.*;
import android.util.Base64;
import java.security.KeyStore;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.*;

final class LocalStore extends SQLiteOpenHelper {
    private final SharedPreferences secrets;
    private static final String ALIAS = "margin-api";
    LocalStore(Context context) {
        super(context,"reader.db",null,1);
        secrets = context.getSharedPreferences("api",0);
    }
    public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE items(id TEXT PRIMARY KEY, body TEXT NOT NULL, edited INTEGER NOT NULL)");
    }
    public void onUpgrade(SQLiteDatabase db,int from,int to) { throw new IllegalStateException("请先更新应用"); }
    JSONArray list() throws Exception {
        JSONArray result = new JSONArray();
        try (Cursor c = getReadableDatabase().rawQuery("SELECT body FROM items ORDER BY edited DESC",null)) {
            while (c.moveToNext()) result.put(new JSONObject(c.getString(0)));
        }
        return result;
    }
    void write(JSONObject batch) throws Exception {
        JSONArray changed=batch.optJSONArray("put"), removed=batch.optJSONArray("remove");
        SQLiteDatabase db=getWritableDatabase();
        db.beginTransaction();
        try {
            if (changed!=null) for (int i=0;i<changed.length();i++) {
                JSONObject item=changed.getJSONObject(i);
                String json=item.toString();
                if (json.getBytes("UTF-8").length>1500000) throw new IllegalArgumentException("单条内容过长");
                db.execSQL("INSERT OR REPLACE INTO items VALUES(?,?,?)",
                    new Object[]{item.getString("id"),json,System.currentTimeMillis()});
            }
            if (removed!=null) for (int i=0;i<removed.length();i++)
                db.delete("items","id=?",new String[]{removed.getString(i)});
            db.setTransactionSuccessful();
        } finally { db.endTransaction(); }
    }
    private synchronized SecretKey key() throws Exception {
        KeyStore store=KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey)store.getKey(ALIAS,null);
        KeyGenerator gen=KeyGenerator.getInstance("AES","AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(ALIAS,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return gen.generateKey();
    }
    boolean configured(String url) { return secrets.contains(url); }
    void saveKey(String url,String value) throws Exception {
        if (value.isEmpty()) { secrets.edit().remove(url).commit(); return; }
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,key());
        cipher.updateAAD(url.getBytes("UTF-8"));
        String data=Base64.encodeToString(cipher.getIV(),2)+"."+Base64.encodeToString(cipher.doFinal(value.getBytes("UTF-8")),2);
        if (!secrets.edit().putString(url,data).commit()) throw new Exception("密钥保存失败");
    }
    String token(String url) throws Exception {
        String[] parts=secrets.getString(url,"").split("[.]");
        if (parts.length!=2) throw new Exception("请先在设置填写此服务的 API Key");
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128,Base64.decode(parts[0],2)));
        cipher.updateAAD(url.getBytes("UTF-8"));
        return new String(cipher.doFinal(Base64.decode(parts[1],2)),"UTF-8");
    }
}
