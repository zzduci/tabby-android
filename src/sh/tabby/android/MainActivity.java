package sh.tabby.android;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.text.InputType;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ConsoleMessage;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;

import com.jcraft.jsch.ChannelShell;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.UIKeyboardInteractive;
import com.jcraft.jsch.Session;
import com.jcraft.jsch.UserInfo;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;

import com.jcraft.jsch.ChannelSftp;
import com.jcraft.jsch.ChannelExec;
import com.jcraft.jsch.SftpATTRS;

import org.json.JSONArray;

import java.util.Vector;
import java.util.Arrays;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

public class MainActivity extends Activity {

    static {
        try { System.loadLibrary("pty"); } catch (Throwable t) { }
    }

    private static final String CLIENT_URL = "file:///android_asset/terminal/index.html";

    private WebView web;
    private final Map<String, Sess> sessions = new ConcurrentHashMap<>();
    private final Map<String, SftpSess> sftpSessions = new ConcurrentHashMap<>();
    private final Map<String, PtySess> ptySessions = new ConcurrentHashMap<>();

    private static class PtySess {
        int master; int pid;
        ParcelFileDescriptor pfd;
        FileInputStream in;
        FileOutputStream out;
        volatile boolean closed;
    }
    private final Map<String, Process> localProc = new ConcurrentHashMap<>();
    private final Map<String, String> localCwd = new ConcurrentHashMap<>();
    private static final int REQ_UPLOAD = 4711;
    private String pendingUploadId, pendingUploadDir, pendingUploadCb;

    private static class Sess {
        Process proc;
        Session ssh;
        ChannelShell channel;
        OutputStream out;
        volatile boolean closed;
    }

    private static class SftpSess {
        Session ssh;
        ChannelSftp sftp;
    }

    private int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density); }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        FrameLayout root = new FrameLayout(this);
        web = new WebView(this);
        web.setBackgroundColor(0xFF1E1E2E);
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                web.setImportantForAutofill(android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
            }
            web.getSettings().setSaveFormData(false);
        } catch (Throwable t) { }
        root.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN) {
            s.setAllowFileAccessFromFileURLs(true);
            s.setAllowUniversalAccessFromFileURLs(true);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }

        web.addJavascriptInterface(new Bridge(), "AndroidBridge");

        web.setWebViewClient(new WebViewClient());

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, final JsPromptResult result) {
                final EditText input = new EditText(MainActivity.this);
                input.setInputType(InputType.TYPE_CLASS_TEXT);
                if (defaultValue != null) {
                    input.setText(defaultValue);
                    input.setSelection(input.getText().length());
                }
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message == null ? "" : message)
                        .setView(input)
                        .setPositiveButton("确定", (d, w) -> result.confirm(input.getText().toString()))
                        .setNegativeButton("取消", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("OK", (d, w) -> result.confirm())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                android.util.Log.i("TABBYCON", cm.message() + " (" + cm.sourceId() + ":" + cm.lineNumber() + ")");
                return true;
            }
        });

        web.loadUrl(CLIENT_URL);

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }
    }

    // ---- Native -> JS helpers ----
    private void postData(final String id, final String b64) {
        web.post(() -> web.evaluateJavascript(
                "window.__tabbySessionData&&window.__tabbySessionData['" + id + "']&&window.__tabbySessionData['" + id + "']('" + b64 + "')",
                null));
    }

    private void postText(final String id, final String text) {
        if (text == null) {
            return;
        }
        postData(id, Base64.encodeToString(text.getBytes(), Base64.NO_WRAP));
    }

    private void postExit(final String id) {
        web.post(() -> web.evaluateJavascript(
                "window.__tabbySessionExit&&window.__tabbySessionExit['" + id + "']&&window.__tabbySessionExit['" + id + "']()",
                null));
    }

    private void pump(final String id, final InputStream in, final Sess sess) {
        byte[] buf = new byte[8192];
        try {
            int n;
            while ((n = in.read(buf)) > 0) {
                if (sess.closed) {
                    break;
                }
                byte[] chunk = Arrays.copyOf(buf, n);
                postData(id, Base64.encodeToString(chunk, Base64.NO_WRAP));
            }
        } catch (Exception e) {
            // stream closed
        }
        if (!sess.closed) {
            postExit(id);
        }
    }

    private void startLocal(final String id) {
        try {
            ProcessBuilder pb = new ProcessBuilder("/system/bin/sh", "-i");
            pb.redirectErrorStream(true);
            Map<String, String> env = pb.environment();
            env.put("TERM", "xterm-256color");
            env.put("HOME", "/");
            env.put("PATH", "/sbin:/system/sbin:/system/bin:/system/xbin");
            Process p = pb.start();
            Sess sess = new Sess();
            sess.proc = p;
            sess.out = p.getOutputStream();
            sessions.put(id, sess);
            final InputStream in = p.getInputStream();
            new Thread(() -> pump(id, in, sess), "sh-" + id).start();
        } catch (Exception e) {
            postText(id, "\r\n[本地终端错误] " + e + "\r\n");
            postExit(id);
        }
    }

    private static class PwUserInfo implements UserInfo {
        private final String password;
        PwUserInfo(String p) { this.password = p; }
        @Override public String getPassphrase() { return null; }
        @Override public String getPassword() { return password; }
        @Override public boolean promptPassword(String m) { return password != null; }
        @Override public boolean promptPassphrase(String m) { return false; }
        @Override public boolean promptYesNo(String m) { return true; }
        @Override public void showMessage(String m) { }
    }

    private class PromptUserInfo implements UserInfo, UIKeyboardInteractive {
        private String password;
        private final String label;
        PromptUserInfo(String initial, String label) { this.password = initial; this.label = label; }
        @Override public String getPassphrase() { return null; }
        @Override public String getPassword() { return password; }
        @Override public boolean promptPassword(String m) {
            if (password != null && !password.isEmpty()) { return true; }
            String pw = promptPasswordBlocking("SSH \u5bc6\u7801 \u00b7 " + label);
            if (pw == null) { return false; }
            password = pw;
            return true;
        }
        @Override public String[] promptKeyboardInteractive(String dest, String name, String instruction, String[] prompt, boolean[] echo) {
            if (password == null || password.isEmpty()) {
                String pw = promptPasswordBlocking("SSH \u5bc6\u7801 \u00b7 " + label);
                if (pw == null) { return null; }
                password = pw;
            }
            String[] r = new String[prompt.length];
            for (int i = 0; i < r.length; i++) { r[i] = password; }
            return r;
        }
        @Override public boolean promptPassphrase(String m) { return false; }
        @Override public boolean promptYesNo(String m) { return true; }
        @Override public void showMessage(String m) { }
    }

    private void connectSsh(final String id, final String json) {
        Session ss = null;
        try {
            SftpAuth a = parseAuth(json);
            if (a.host == null || a.host.trim().isEmpty()) {
                postText(id, "\r\n[主机为空]\r\n");
                postExit(id);
                return;
            }
            JSch jsch = new JSch();
            ss = openSshSession(a, jsch);

            ChannelShell ch = (ChannelShell) ss.openChannel("shell");
            ch.setPtyType("xterm-256color", 1280, 720, 800, 600);
            OutputStream out = ch.getOutputStream();
            InputStream in = ch.getInputStream();
            ch.connect(8000);

            Sess sess = new Sess();
            sess.ssh = ss;
            sess.channel = ch;
            sess.out = out;
            sessions.put(id, sess);
            pump(id, in, sess);
        } catch (Exception e) {
            postText(id, "\r\n[SSH 连接失败] " + (e.getMessage() == null ? e.toString() : e.getMessage()) + "\r\n");
            try {
                if (ss != null) {
                    ss.disconnect();
                }
            } catch (Exception ignored) {
            }
            postExit(id);
        }
    }

    private void closeSession(String id) {
        Sess s = sessions.remove(id);
        if (s == null) {
            return;
        }
        s.closed = true;
        try {
            if (s.channel != null) {
                s.channel.disconnect();
            }
        } catch (Exception ignored) {
        }
        try {
            if (s.ssh != null) {
                s.ssh.disconnect();
            }
        } catch (Exception ignored) {
        }
        try {
            if (s.proc != null) {
                s.proc.destroy();
            }
        } catch (Exception ignored) {
        }
    }

    private void handleBack() {
        if (web == null) { moveTaskToBack(true); return; }
        web.evaluateJavascript("window.__tabbyAndroidBack?window.__tabbyAndroidBack():false", value -> {
            boolean handled = "true".equals(value);
            if (!handled) {
                runOnUiThread(() -> {
                    if (web.canGoBack()) {
                        web.goBack();
                    } else {
                        moveTaskToBack(true);
                    }
                });
            }
        });
    }

    @Override
    public void onBackPressed() {
        handleBack();
    }

    @Override
    protected void onDestroy() {
        for (String id : sessions.keySet()) {
            closeSession(id);
        }
        if (web != null) {
            web.destroy();
        }
        super.onDestroy();
    }

    private String b64(String s) {
        return Base64.encodeToString((s == null ? "" : s).getBytes(), Base64.NO_WRAP);
    }

    private void ghCallback(final String cbId, final String err, final String data) {
        web.post(() -> web.evaluateJavascript(
                "window.__ghCb&&window.__ghCb['" + cbId + "']&&window.__ghCb['" + cbId + "']('" + b64(err) + "','" + b64(data) + "')",
                null));
    }

    private String ghRequest(String method, String token, String urlStr, String body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(urlStr).openConnection();
        c.setRequestMethod(method);
        c.setRequestProperty("Authorization", "Bearer " + token);
        c.setRequestProperty("Accept", "application/vnd.github+json");
        c.setRequestProperty("User-Agent", "tabby-android");
        c.setConnectTimeout(15000);
        c.setReadTimeout(20000);
        if (body != null) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            OutputStream os = c.getOutputStream();
            os.write(body.getBytes("UTF-8"));
            os.close();
        }
        int code = c.getResponseCode();
        InputStream is = code >= 400 ? c.getErrorStream() : c.getInputStream();
        StringBuilder sb = new StringBuilder();
        if (is != null) {
            BufferedReader br = new BufferedReader(new InputStreamReader(is, "UTF-8"));
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line);
            }
            br.close();
        }
        if (code >= 400) {
            throw new Exception("HTTP " + code + " " + sb);
        }
        return sb.toString();
    }

    // ===== SFTP =====
    private static class SftpAuth { String host = ""; int port = 22; String user = "root"; String auth = "password"; String secret = ""; }

    private SftpAuth parseAuth(String json) throws Exception {
        JSONObject o = new JSONObject(json == null ? "{}" : json);
        SftpAuth a = new SftpAuth();
        a.host = o.optString("host", "");
        a.port = o.optInt("port", 22);
        a.user = o.optString("user", "root");
        a.auth = o.optString("auth", "password");
        a.secret = o.optString("secret", "");
        return a;
    }

    private String promptPasswordBlocking(final String title) {
        final CountDownLatch latch = new CountDownLatch(1);
        final String[] out = new String[]{null};
        runOnUiThread(() -> {
            final android.app.Dialog dlg = new android.app.Dialog(MainActivity.this);
            android.widget.LinearLayout ll = new android.widget.LinearLayout(MainActivity.this);
            ll.setOrientation(android.widget.LinearLayout.VERTICAL);
            ll.setPadding(dp(20), dp(18), dp(20), dp(14));
            android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable();
            bg.setColor(0xFF20202E); bg.setCornerRadius(dp(20)); ll.setBackground(bg);

            android.widget.TextView tv = new android.widget.TextView(MainActivity.this);
            tv.setText(title == null ? "" : title);
            tv.setTextColor(0xFFE6E9F5); tv.setTextSize(15); tv.setPadding(0, 0, 0, dp(12));
            ll.addView(tv);

            final EditText pw = new EditText(MainActivity.this);
            pw.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
            pw.setHint("\u5bc6\u7801"); pw.setTextColor(0xFFE6E9F5); pw.setHintTextColor(0xFF6B7186); pw.setTextSize(16);
            android.graphics.drawable.GradientDrawable eb = new android.graphics.drawable.GradientDrawable();
            eb.setColor(0xFF2A2A3C); eb.setCornerRadius(dp(14)); eb.setStroke(dp(1), 0xFF3A3A52);
            pw.setBackground(eb); pw.setPadding(dp(14), dp(12), dp(14), dp(12));
            android.widget.LinearLayout.LayoutParams elp = new android.widget.LinearLayout.LayoutParams(
                    android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.WRAP_CONTENT);
            elp.bottomMargin = dp(16);
            ll.addView(pw, elp);

            android.widget.LinearLayout row = new android.widget.LinearLayout(MainActivity.this);
            row.setOrientation(android.widget.LinearLayout.HORIZONTAL);
            row.setGravity(android.view.Gravity.END);
            android.widget.Button cancel = new android.widget.Button(MainActivity.this);
            cancel.setText("\u53d6\u6d88"); cancel.setAllCaps(false); cancel.setTextColor(0xFFB9C0D6);
            cancel.setBackgroundColor(0x00000000); cancel.setPadding(dp(14), dp(8), dp(14), dp(8));
            android.widget.Button ok = new android.widget.Button(MainActivity.this);
            ok.setText("\u8fde\u63a5"); ok.setAllCaps(false); ok.setTextColor(0xFFFFFFFF);
            android.graphics.drawable.GradientDrawable ob = new android.graphics.drawable.GradientDrawable();
            ob.setColor(0xFF6A5CFF); ob.setCornerRadius(dp(12));
            ok.setBackground(ob); ok.setPadding(dp(18), dp(8), dp(18), dp(8));
            row.addView(cancel); row.addView(ok); ll.addView(row);

            ok.setOnClickListener(v -> { out[0] = pw.getText().toString(); dlg.dismiss(); latch.countDown(); });
            cancel.setOnClickListener(v -> { out[0] = null; dlg.dismiss(); latch.countDown(); });
            dlg.setOnCancelListener(d -> { out[0] = null; latch.countDown(); });

            dlg.setContentView(ll);
            android.view.Window w = dlg.getWindow();
            if (w != null) {
                w.setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(0));
                w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE);
                WindowManager.LayoutParams lp = w.getAttributes();
                lp.width = (int) (getResources().getDisplayMetrics().widthPixels * 0.86);
                w.setAttributes(lp);
            }
            pw.requestFocus();
            dlg.show();
        });
        try { latch.await(180, TimeUnit.SECONDS); } catch (InterruptedException ignored) { }
        return out[0];
    }

    private Session openSshSession(SftpAuth a, JSch jsch) throws Exception {
        if ("key".equals(a.auth)) {
            if (a.secret == null || a.secret.trim().isEmpty()) { throw new Exception("私钥为空，请在主机设置里填入私钥"); }
            File keyFile = new File(getFilesDir(), "sf_" + Math.abs((a.user + "@" + a.host).hashCode()));
            FileOutputStream fos = new FileOutputStream(keyFile);
            fos.write(a.secret.getBytes());
            fos.close();
            keyFile.setReadable(false, false);
            keyFile.setReadable(true, true);
            keyFile.setWritable(false, false);
            jsch.addIdentity(keyFile.getAbsolutePath());
        } else {
            if (false && (a.secret == null || a.secret.isEmpty())) {
                String pw = promptPasswordBlocking("SSH 密码 · " + a.user + "@" + a.host);
                if (pw == null) { throw new Exception("已取消（未输入密码）"); }
                a.secret = pw;
            }
        }
        Session ss = jsch.getSession(a.user, a.host, a.port);
        ss.setConfig("StrictHostKeyChecking", "no");
        // keep-alive:每 30s 发心跳，防止 NAT/空闲超时断开
        ss.setServerAliveInterval(30000);
        ss.setServerAliveCountMax(3);
        if ("key".equals(a.auth)) {
            ss.setConfig("PreferredAuthentications", "publickey");
            ss.setConfig("PubkeyAuthentication", "yes");
            ss.setConfig("PasswordAuthentication", "no");
        } else {
            // 只用密码/键盘交互，禁用公钥，限制密码提示次数，避免触发 "Too many authentication failures"
            ss.setConfig("PreferredAuthentications", "password,keyboard-interactive");
            ss.setConfig("PubkeyAuthentication", "no");
            ss.setConfig("NumberOfPasswordPrompts", "1");
            if (a.secret != null && !a.secret.isEmpty()) { ss.setPassword(a.secret); }
            ss.setUserInfo(new PromptUserInfo(a.secret, a.user + "@" + a.host));
        }
        ss.connect(15000);
        return ss;
    }

    private void connectSftp(String id, String json) throws Exception {
        SftpAuth a = parseAuth(json);
        if (a.host == null || a.host.trim().isEmpty()) { throw new Exception("主机为空"); }
        JSch jsch = new JSch();
        Session ss = openSshSession(a, jsch);
        ChannelSftp ch = (ChannelSftp) ss.openChannel("sftp");
        ch.connect(8000);
        SftpSess s = new SftpSess();
        s.ssh = ss;
        s.sftp = ch;
        sftpSessions.put(id, s);
        try { ch.cd("/"); } catch (Exception ignored) { }
    }

    private void sfCallback(final String cbId, final String err, final String data) {
        web.post(() -> web.evaluateJavascript(
                "window.__sfCb&&window.__sfCb['" + cbId + "']&&window.__sfCb['" + cbId + "']('" + b64(err) + "','" + b64(data) + "')",
                null));
    }

    private String shq(String x) { return "'" + (x == null ? "" : x).replace("'", "'\\''") + "'"; }

    private String runSh(String script) throws Exception {
        ProcessBuilder pb = new ProcessBuilder("/system/bin/sh", "-c", script);
        pb.redirectErrorStream(true);
        Map<String, String> env = pb.environment();
        env.put("PATH", "/sbin:/system/sbin:/system/bin:/system/xbin");
        env.put("HOME", "/");
        env.put("TERM", "dumb");
        Process p = pb.start();
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        InputStream in = p.getInputStream();
        byte[] b = new byte[4096];
        int n;
        while ((n = in.read(b)) > 0) { bo.write(b, 0, n); }
        p.waitFor();
        return new String(bo.toByteArray(), "UTF-8");
    }

    private void localCallback(final String cbId, final String err, final String json) {
        web.post(() -> web.evaluateJavascript(
                "window.__lcCb&&window.__lcCb['" + cbId + "']&&window.__lcCb['" + cbId + "']('" + b64(err) + "','" + b64(json) + "')",
                null));
    }

    private void compCallback(final String cbId, final String data) {
        web.post(() -> web.evaluateJavascript(
                "window.__lcComp&&window.__lcComp['" + cbId + "']&&window.__lcComp['" + cbId + "']('" + b64(data) + "')",
                null));
    }

    private void execCallback(final String cbId, final String err, final String data) {        web.post(() -> web.evaluateJavascript(
                "window.__execCb&&window.__execCb['" + cbId + "']&&window.__execCb['" + cbId + "']('" + b64(err) + "','" + b64(data) + "')",
                null));
    }

    private String sftpListJson(String id, String path) throws Exception {
        SftpSess s = sftpSessions.get(id);
        if (s == null) { throw new Exception("SFTP 未连接"); }
        Vector<ChannelSftp.LsEntry> v = s.sftp.ls(path);
        JSONArray arr = new JSONArray();
        for (ChannelSftp.LsEntry e : v) {
            String fn = e.getFilename();
            if (fn.equals(".") || fn.equals("..")) { continue; }
            SftpATTRS at = e.getAttrs();
            JSONObject o = new JSONObject();
            o.put("name", fn);
            o.put("dir", at.isDir());
            o.put("size", at.getSize());
            o.put("link", at.isLink());
            o.put("mtime", at.getMTime() * 1000L);
            arr.put(o);
        }
        return arr.toString();
    }

    private String sftpDownloadTo(String id, String remotePath) throws Exception {
        SftpSess s = sftpSessions.get(id);
        if (s == null) { throw new Exception("SFTP 未连接"); }
        String name = remotePath;
        int sl = name.lastIndexOf('/');
        if (sl >= 0) { name = name.substring(sl + 1); }
        if (name.isEmpty()) { name = "download.bin"; }
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues cv = new ContentValues();
            cv.put(MediaStore.Downloads.DISPLAY_NAME, name);
            cv.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
            if (uri == null) { throw new Exception("无法创建下载文件"); }
            OutputStream os = getContentResolver().openOutputStream(uri);
            s.sftp.get(remotePath, os);
            os.close();
            cv.clear();
            cv.put(MediaStore.Downloads.IS_PENDING, 0);
            getContentResolver().update(uri, cv, null, null);
            return "下载/" + name;
        } else {
            File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir == null) { dir = getFilesDir(); }
            if (!dir.exists()) { dir.mkdirs(); }
            File out = new File(dir, name);
            OutputStream os = new FileOutputStream(out);
            s.sftp.get(remotePath, os);
            os.close();
            return out.getAbsolutePath();
        }
    }

    private String queryName(Uri uri) {
        String name = null;
        try {
            android.database.Cursor c = getContentResolver().query(uri, null, null, null, null);
            if (c != null) {
                int i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (c.moveToFirst() && i >= 0) { name = c.getString(i); }
                c.close();
            }
        } catch (Exception ignored) { }
        if (name == null) {
            name = uri.getLastPathSegment();
            if (name != null) {
                int sl = name.lastIndexOf('/');
                if (sl >= 0) { name = name.substring(sl + 1); }
            }
        }
        return name == null ? "upload.bin" : name;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_UPLOAD) {
            final String id = pendingUploadId, dir = pendingUploadDir, cb = pendingUploadCb;
            pendingUploadId = null;
            if (resultCode != RESULT_OK || data == null || data.getData() == null) {
                if (cb != null) { sfCallback(cb, "未选择文件", ""); }
                return;
            }
            final Uri uri = data.getData();
            new Thread(() -> {
                try {
                    SftpSess s = sftpSessions.get(id);
                    if (s == null) { throw new Exception("SFTP 未连接"); }
                    String name = queryName(uri);
                    InputStream is = getContentResolver().openInputStream(uri);
                    s.sftp.put(is, dir.endsWith("/") ? dir + name : dir + "/" + name);
                    is.close();
                    sfCallback(cb, "", name);
                } catch (Exception e) {
                    sfCallback(cb, String.valueOf(e.getMessage()), "");
                }
            }, "sfput").start();
        }
    }

    public class Bridge {
        @JavascriptInterface
        public boolean openSession(String id, String kind, String target) {
            if ("ssh".equals(kind)) {
                new Thread(() -> connectSsh(id, target == null ? "{}" : target), "ssh-" + id).start();
            } else {
                new Thread(() -> startLocal(id), "local-" + id).start();
            }
            return true;
        }

        @JavascriptInterface
        public void writeSession(String id, String b64) {
            Sess s = sessions.get(id);
            if (s == null || s.out == null) {
                return;
            }
            try {
                s.out.write(Base64.decode(b64, Base64.DEFAULT));
                s.out.flush();
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void resizeSession(String id, int cols, int rows) {
            Sess s = sessions.get(id);
            if (s != null && s.channel != null) {
                try {
                    s.channel.setPtySize(cols, rows, 0, 0);
                } catch (Exception ignored) {
                }
            }
        }

        @JavascriptInterface
        public void closeSession(String id) {
            closeSession(id);
        }

        @JavascriptInterface
        public void setClipboard(String text) {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                cm.setPrimaryClip(ClipData.newPlainText("tabby", text == null ? "" : text));
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void toast(final String msg) {
            runOnUiThread(() -> {
                try { android.widget.Toast.makeText(MainActivity.this, msg == null ? "" : msg, android.widget.Toast.LENGTH_SHORT).show(); } catch (Throwable t) { }
            });
        }

        @JavascriptInterface
        public String getClipboard() {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm.hasPrimaryClip() && cm.getPrimaryClip() != null && cm.getPrimaryClip().getItemCount() > 0) {
                    CharSequence s = cm.getPrimaryClip().getItemAt(0).getText();
                    return s == null ? "" : s.toString();
                }
            } catch (Exception ignored) {
            }
            return "";
        }

        @JavascriptInterface
        public void ghGet(String token, String gistId, String cbId) {
            new Thread(() -> {
                try {
                    String body = ghRequest("GET", token, "https://api.github.com/gists/" + gistId, null);
                    ghCallback(cbId, "", body);
                } catch (Exception e) {
                    ghCallback(cbId, String.valueOf(e.getMessage()), "");
                }
            }, "ghGet").start();
        }

        @JavascriptInterface
        public void ghPatch(String token, String gistId, String filename, String content, String cbId) {
            new Thread(() -> {
                try {
                    org.json.JSONObject f = new org.json.JSONObject();
                    f.put("content", content);
                    org.json.JSONObject files = new org.json.JSONObject();
                    files.put(filename, f);
                    org.json.JSONObject bodyObj = new org.json.JSONObject();
                    bodyObj.put("files", files);
                    String r = ghRequest("PATCH", token, "https://api.github.com/gists/" + gistId, bodyObj.toString());
                    ghCallback(cbId, "", r);
                } catch (Exception e) {
                    ghCallback(cbId, String.valueOf(e.getMessage()), "");
                }
            }, "ghPatch").start();
        }

        @JavascriptInterface
        public void sftpConnect(String id, String json, String cbId) {
            new Thread(() -> { try { connectSftp(id, json); sfCallback(cbId, "", "ok"); } catch (Exception e) { sfCallback(cbId, String.valueOf(e.getMessage()), ""); } }, "sfconn").start();
        }

        @JavascriptInterface
        public void sftpList(String id, String path, String cbId) {
            new Thread(() -> { try { sfCallback(cbId, "", sftpListJson(id, path)); } catch (Exception e) { sfCallback(cbId, String.valueOf(e.getMessage()), ""); } }, "sfls").start();
        }

        @JavascriptInterface
        public void sftpMkdir(String id, String path, String cbId) {
            new Thread(() -> { try { SftpSess s = sftpSessions.get(id); if (s == null) { throw new Exception("SFTP 未连接"); } s.sftp.mkdir(path); sfCallback(cbId, "", "ok"); } catch (Exception e) { sfCallback(cbId, String.valueOf(e.getMessage()), ""); } }, "sfmk").start();
        }

        @JavascriptInterface
        public void sftpRm(String id, String path, String cbId) {
            new Thread(() -> { try { SftpSess s = sftpSessions.get(id); if (s == null) { throw new Exception("SFTP 未连接"); } try { s.sftp.rm(path); } catch (Exception e) { s.sftp.rmdir(path); } sfCallback(cbId, "", "ok"); } catch (Exception e) { sfCallback(cbId, String.valueOf(e.getMessage()), ""); } }, "sfrm").start();
        }

        @JavascriptInterface
        public void sftpDownload(String id, String path, String cbId) {
            new Thread(() -> { try { String p = sftpDownloadTo(id, path); sfCallback(cbId, "", p); } catch (Exception e) { sfCallback(cbId, String.valueOf(e.getMessage()), ""); } }, "sfdl").start();
        }

        @JavascriptInterface
        public void sftpUpload(String id, String remoteDir, String cbId) {
            pendingUploadId = id;
            pendingUploadDir = remoteDir;
            pendingUploadCb = cbId;
            runOnUiThread(() -> {
                Intent it = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                it.addCategory(Intent.CATEGORY_OPENABLE);
                it.setType("*/*");
                try { startActivityForResult(it, REQ_UPLOAD); } catch (Exception e) { sfCallback(cbId, "无法打开文件选择器", ""); }
            });
        }

        @JavascriptInterface
        public void sftpClose(String id) {
            SftpSess s = sftpSessions.remove(id);
            if (s != null) {
                try { s.sftp.disconnect(); } catch (Exception e) { }
                try { s.ssh.disconnect(); } catch (Exception e) { }
            }
        }

        @JavascriptInterface
        public void execOnSession(String sessId, String cmd, String cbId) {
            new Thread(() -> {
                ChannelExec ch = null;
                try {
                    Sess s = sessions.get(sessId);
                    if (s == null || s.ssh == null || !s.ssh.isConnected()) { execCallback(cbId, "nossh", ""); return; }
                    ch = (ChannelExec) s.ssh.openChannel("exec");
                    ch.setCommand(cmd);
                    InputStream in = ch.getInputStream();
                    ch.connect(6000);
                    ByteArrayOutputStream bo = new ByteArrayOutputStream();
                    byte[] buf = new byte[4096];
                    int n;
                    while ((n = in.read(buf)) > 0) { bo.write(buf, 0, n); }
                    try { ch.disconnect(); } catch (Exception e) { }
                    execCallback(cbId, "", new String(bo.toByteArray(), "UTF-8"));
                } catch (Exception e) {
                    execCallback(cbId, String.valueOf(e.getMessage()), "");
                } finally {
                    if (ch != null) { try { ch.disconnect(); } catch (Exception e) { } }
                }
            }, "exec").start();
        }

        @JavascriptInterface
        public void sftpRename(String id, String oldPath, String newPath, String cbId) {
            new Thread(() -> { try { SftpSess s = sftpSessions.get(id); if (s == null) { throw new Exception("SFTP 未连接"); } s.sftp.rename(oldPath, newPath); sfCallback(cbId, "", "ok"); } catch (Exception e) { sfCallback(cbId, String.valueOf(e.getMessage()), ""); } }, "sfmv").start();
        }

        @JavascriptInterface
        public void sftpChmod(String id, String path, String mode, String cbId) {
            new Thread(() -> { try { SftpSess s = sftpSessions.get(id); if (s == null) { throw new Exception("SFTP 未连接"); } s.sftp.chmod(Integer.parseInt(mode.trim(), 8), path); sfCallback(cbId, "", "ok"); } catch (Exception e) { sfCallback(cbId, String.valueOf(e.getMessage()), ""); } }, "sfch").start();
        }

        @JavascriptInterface
        public void sftpTouch(String id, String path, String cbId) {
            new Thread(() -> { try { SftpSess s = sftpSessions.get(id); if (s == null) { throw new Exception("SFTP 未连接"); } OutputStream os = s.sftp.put(path); os.close(); sfCallback(cbId, "", "ok"); } catch (Exception e) { sfCallback(cbId, String.valueOf(e.getMessage()), ""); } }, "sfto").start();
        }

        @JavascriptInterface
        public void sftpRead(String id, String path, String cbId) {
            new Thread(() -> {
                try {
                    SftpSess s = sftpSessions.get(id); if (s == null) { throw new Exception("SFTP 未连接"); }
                    InputStream in = s.sftp.get(path);
                    ByteArrayOutputStream bo = new ByteArrayOutputStream();
                    byte[] b = new byte[4096]; int n, total = 0;
                    while ((n = in.read(b)) > 0) { total += n; if (total > 2 * 1024 * 1024) { in.close(); throw new Exception("文件过大(>2MB)，暂不支持在线编辑"); } bo.write(b, 0, n); }
                    in.close();
                    sfCallback(cbId, "", new String(bo.toByteArray(), "UTF-8"));
                } catch (Exception e) { sfCallback(cbId, String.valueOf(e.getMessage()), ""); }
            }, "sfread").start();
        }

        @JavascriptInterface
        public void sftpWrite(String id, String path, String content, String cbId) {
            new Thread(() -> { try { SftpSess s = sftpSessions.get(id); if (s == null) { throw new Exception("SFTP 未连接"); } OutputStream os = s.sftp.put(path); os.write(content.getBytes("UTF-8")); os.close(); sfCallback(cbId, "", "ok"); } catch (Exception e) { sfCallback(cbId, String.valueOf(e.getMessage()), ""); } }, "sfwrite").start();
        }

        @JavascriptInterface
        public void localExec(String id, String cmd, final String token) {
            final String cwd0 = localCwd.containsKey(id) ? localCwd.get(id) : getFilesDir().getAbsolutePath();
            new Thread(() -> {
                String cwd = cwd0;
                try {
                    String c = cmd == null ? "" : cmd.trim();
                    if (c.equals("cd") || c.startsWith("cd ") || c.startsWith("cd\t")) {
                        String arg = c.length() > 2 ? c.substring(2).trim() : "";
                        if (arg.isEmpty() || arg.equals("~")) { arg = "/"; }
                        String r = runSh("cd " + shq(cwd) + " 2>/dev/null; if cd " + arg + " 2>/dev/null; then pwd; fi").trim();
                        if (r.startsWith("/")) { cwd = r; }
                    } else if (!c.isEmpty()) {
                        ProcessBuilder pb = new ProcessBuilder("/system/bin/sh", "-c", "cd " + shq(cwd) + " 2>/dev/null; " + c);
                        pb.redirectErrorStream(true);
                        Map<String, String> env = pb.environment();
                        env.put("PATH", "/sbin:/system/sbin:/system/bin:/system/xbin");
                        env.put("HOME", "/");
                        env.put("TERM", "xterm-256color");
                        Process p = pb.start();
                        localProc.put(id, p);
                        InputStream in = p.getInputStream();
                        byte[] b = new byte[2048];
                        int n;
                        while ((n = in.read(b)) > 0) {
                            final String chunk = Base64.encodeToString(Arrays.copyOf(b, n), Base64.NO_WRAP);
                            web.post(() -> web.evaluateJavascript("window.__lcData&&window.__lcData['" + token + "']&&window.__lcData['" + token + "']('" + chunk + "')", null));
                        }
                        localProc.remove(id);
                    }
                } catch (Exception e) {
                } finally {
                    localProc.remove(id);
                    localCwd.put(id, cwd);
                    final String cw = cwd;
                    web.post(() -> web.evaluateJavascript("window.__lcDone&&window.__lcDone['" + token + "']&&window.__lcDone['" + token + "']('" + b64(cw) + "')", null));
                }
            }, "localexec").start();
        }

        @JavascriptInterface
        public void localKill(String id) {
            Process p = localProc.get(id);
            if (p != null) { try { p.destroy(); } catch (Exception e) { } }
        }

        @JavascriptInterface
        public void localComplete(String id, String partial, String cwdHint, String cbId) {
            new Thread(() -> {
                try {
                    String cwd = (cwdHint != null && cwdHint.startsWith("/")) ? cwdHint : (localCwd.containsKey(id) ? localCwd.get(id) : getFilesDir().getAbsolutePath());
                    String pat = (partial == null ? "" : partial) + "*";
                    String out = runSh("cd " + shq(cwd) + " 2>/dev/null; ls -1dp " + pat + " 2>/dev/null | head -n 40");
                    compCallback(cbId, out);
                } catch (Exception e) { compCallback(cbId, ""); }
            }, "lccomp").start();
        }

        @JavascriptInterface
        public boolean hasStorageAccess() {
            if (Build.VERSION.SDK_INT >= 30) { return android.os.Environment.isExternalStorageManager(); }
            return checkSelfPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE) == android.content.pm.PackageManager.PERMISSION_GRANTED;
        }

        @JavascriptInterface
        public void requestStorageAccess() {
            runOnUiThread(() -> {
                try {
                    if (Build.VERSION.SDK_INT >= 30) {
                        Intent i = new Intent(android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                                android.net.Uri.parse("package:" + getPackageName()));
                        startActivity(i);
                    } else {
                        requestPermissions(new String[]{android.Manifest.permission.READ_EXTERNAL_STORAGE}, 1001);
                    }
                } catch (Exception e) {
                    try {
                        startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
                    } catch (Exception e2) { }
                }
            });
        }

        private void buildBusyboxBin() {
            try {
                File bb = new File(getApplicationInfo().nativeLibraryDir, "libbusybox.so");
                if (!bb.exists()) { return; }
                File bin = new File(getFilesDir(), "bbin");
                File stamp = new File(bin, ".ok2");
                if (stamp.exists()) { return; }
                if (bin.exists()) { File[] olds = bin.listFiles(); if (olds != null) { for (File of : olds) { try { of.delete(); } catch (Exception e) { } } } }
                bin.mkdirs();
                Process p = new ProcessBuilder(bb.getAbsolutePath(), "--list").redirectErrorStream(true).start();
                BufferedReader br = new BufferedReader(new InputStreamReader(p.getInputStream()));
                java.util.HashSet<String> seen = new java.util.HashSet<>();
                String bbp = bb.getAbsolutePath();
                String line;
                while ((line = br.readLine()) != null) {
                    String name = line.trim();
                    if (name.isEmpty() || name.contains("/") || name.equals("sh") || name.equals("ash") || name.equals("mksh") || name.equals("su") || name.equals("mount") || name.equals("umount") || name.equals("reboot")) { continue; }
                    if (!seen.add(name)) { continue; }
                    File f = new File(bin, name);
                    try { java.nio.file.Files.createSymbolicLink(f.toPath(), bb.toPath()); }
                    catch (Exception se) { try { FileOutputStream o = new FileOutputStream(f); o.write(("#!/system/bin/sh\nexec '" + bbp + "' " + name + " \"$@\"\n").getBytes("UTF-8")); o.close(); f.setExecutable(true, false); } catch (Exception e2) { } }
                }
                br.close();
                File fbb = new File(bin, "busybox");
                try { java.nio.file.Files.createSymbolicLink(fbb.toPath(), bb.toPath()); }
                catch (Exception se) { try { FileOutputStream o = new FileOutputStream(fbb); o.write(("#!/system/bin/sh\nexec '" + bbp + "' \"$@\"\n").getBytes("UTF-8")); o.close(); fbb.setExecutable(true, false); } catch (Exception e2) { } }
                stamp.createNewFile();
            } catch (Exception e) { }
        }

        @JavascriptInterface
        public void localPtyStart(final String id, final int cols, final int rows, String cbId) {
            new Thread(() -> {
                try {
                    File rc = new File(getFilesDir(), "mkshrc");
                    buildBusyboxBin();
                    try {
                        String bbin = new File(getFilesDir(), "bbin").getAbsolutePath();
                        FileOutputStream ro = new FileOutputStream(rc);
                        ro.write(("export PATH='" + bbin + ":/system/bin:/system/xbin:/system/sbin:/sbin'\nif [ -n \"$KSH_VERSION\" ]; then set -o emacs 2>/dev/null; fi\nPS1='$PWD $ '\n").getBytes("UTF-8"));
                        ro.close();
                    } catch (Exception e) { }
                    String shellPath = "/system/bin/sh";
                    int[] r = Pty.nativeOpen(shellPath, getFilesDir().getAbsolutePath(), rc.getAbsolutePath(), cols > 0 ? cols : 80, rows > 0 ? rows : 24);
                    if (r == null) { throw new Exception("无法创建 PTY"); }
                    ParcelFileDescriptor pfd = ParcelFileDescriptor.adoptFd(r[0]);
                    FileInputStream in = new FileInputStream(pfd.getFileDescriptor());
                    FileOutputStream out = new FileOutputStream(pfd.getFileDescriptor());
                    PtySess ps = new PtySess();
                    ps.master = r[0]; ps.pid = r[1]; ps.pfd = pfd; ps.in = in; ps.out = out;
                    ptySessions.put(id, ps);
                    web.post(() -> web.evaluateJavascript("window.__ptyReady&&window.__ptyReady['" + id + "']&&window.__ptyReady['" + id + "']()", null));
                    byte[] b = new byte[4096]; int n;
                    while ((n = in.read(b)) > 0) {
                        final String chunk = Base64.encodeToString(Arrays.copyOf(b, n), Base64.NO_WRAP);
                        web.post(() -> web.evaluateJavascript("window.__ptyData&&window.__ptyData['" + id + "']&&window.__ptyData['" + id + "']('" + chunk + "')", null));
                    }
                } catch (Exception e) {
                    web.post(() -> web.evaluateJavascript("window.__ptyExit&&window.__ptyExit['" + id + "']&&window.__ptyExit['" + id + "']()", null));
                }
            }, "ptyread").start();
        }

        @JavascriptInterface
        public void localPtyWrite(String id, String b64) {
            PtySess ps = ptySessions.get(id);
            if (ps == null || ps.out == null) { return; }
            try { ps.out.write(Base64.decode(b64, Base64.DEFAULT)); ps.out.flush(); } catch (Exception e) { }
        }

        @JavascriptInterface
        public void localPtyResize(String id, int cols, int rows) {
            PtySess ps = ptySessions.get(id);
            if (ps == null) { return; }
            try { Pty.nativeResize(ps.master, cols, rows); } catch (Exception e) { }
        }

        @JavascriptInterface
        public void localPtyClose(String id) {
            PtySess ps = ptySessions.remove(id);
            if (ps == null) { return; }
            ps.closed = true;
            try { if (ps.in != null) { ps.in.close(); } } catch (Exception e) { }
            try { if (ps.out != null) { ps.out.close(); } } catch (Exception e) { }
            try { if (ps.pfd != null) { ps.pfd.close(); } } catch (Exception e) { }
            try { Pty.nativeClose(ps.master, ps.pid); } catch (Exception e) { }
        }

        private int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density); }

        @JavascriptInterface
        public void inputChinese() {
            runOnUiThread(() -> {
                try {
                    final android.app.Dialog dlg = new android.app.Dialog(MainActivity.this);
                    android.widget.LinearLayout ll = new android.widget.LinearLayout(MainActivity.this);
                    ll.setOrientation(android.widget.LinearLayout.VERTICAL);
                    ll.setPadding(dp(20), dp(18), dp(20), dp(14));
                    android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable();
                    bg.setColor(0xFF20202E); bg.setCornerRadius(dp(20));
                    ll.setBackground(bg);

                    final EditText et = new EditText(MainActivity.this);
                    et.setInputType(android.text.InputType.TYPE_CLASS_TEXT);
                    et.setTextColor(0xFFE6E9F5); et.setHintTextColor(0xFF6B7186); et.setHint(""); et.setTextSize(16);
                    android.graphics.drawable.GradientDrawable eb = new android.graphics.drawable.GradientDrawable();
                    eb.setColor(0xFF2A2A3C); eb.setCornerRadius(dp(14)); eb.setStroke(dp(1), 0xFF3A3A52);
                    et.setBackground(eb); et.setPadding(dp(14), dp(12), dp(14), dp(12));
                    android.widget.LinearLayout.LayoutParams elp = new android.widget.LinearLayout.LayoutParams(
                            android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.WRAP_CONTENT);
                    elp.bottomMargin = dp(16);
                    ll.addView(et, elp);

                    android.widget.LinearLayout row = new android.widget.LinearLayout(MainActivity.this);
                    row.setOrientation(android.widget.LinearLayout.HORIZONTAL);
                    row.setGravity(android.view.Gravity.END);

                    android.widget.Button cancel = new android.widget.Button(MainActivity.this);
                    cancel.setText("取消"); cancel.setAllCaps(false); cancel.setTextColor(0xFFB9C0D6);
                    cancel.setBackgroundColor(0x00000000); cancel.setPadding(dp(14), dp(8), dp(14), dp(8));

                    android.widget.Button ok = new android.widget.Button(MainActivity.this);
                    ok.setText("插入"); ok.setAllCaps(false); ok.setTextColor(0xFFFFFFFF);
                    android.graphics.drawable.GradientDrawable ob = new android.graphics.drawable.GradientDrawable();
                    ob.setColor(0xFF6A5CFF); ob.setCornerRadius(dp(12));
                    ok.setBackground(ob); ok.setPadding(dp(18), dp(8), dp(18), dp(8));

                    row.addView(cancel); row.addView(ok); ll.addView(row);

                    ok.setOnClickListener(v -> {
                        String t = et.getText().toString();
                        web.evaluateJavascript("window.__inputText&&window.__inputText('" + b64(t) + "')", null);
                        dlg.dismiss();
                    });
                    cancel.setOnClickListener(v -> dlg.dismiss());

                    dlg.setContentView(ll);
                    android.view.Window w = dlg.getWindow();
                    if (w != null) {
                        w.setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(0));
                        w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE);
                        WindowManager.LayoutParams p = w.getAttributes();
                        p.width = (int) (getResources().getDisplayMetrics().widthPixels * 0.86);
                        w.setAttributes(p);
                    }
                    et.requestFocus();
                    dlg.show();
                } catch (Exception e) { }
            });
        }

        @JavascriptInterface
        public void listCommands(String cbId) {
            new Thread(() -> {
                try { compCallback(cbId, runSh("ls /system/bin /system/xbin /sbin /vendor/bin 2>/dev/null")); }
                catch (Exception e) { compCallback(cbId, ""); }
            }, "lsccmds").start();
        }

        @JavascriptInterface
        public String getPlatform() {
            return "android";
        }
    }
}
