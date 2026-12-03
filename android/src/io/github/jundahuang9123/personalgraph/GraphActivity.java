package io.github.jundahuang9123.personalgraph;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.ContactsContract.CommonDataKinds.Email;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;

public final class GraphActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String HOME = "https://" + HOST + "/app/index.html";
    private static final String CALLBACK = "io.github.jundahuang9123.personalgraph:/oauth2redirect";
    private static final int OPEN = 10, SAVE = 11, CONTACT = 12;
    private WebView web;
    private ValueCallback<Uri[]> openResult;
    private String callbackQuery;
    private File pendingExport;
    private boolean ready;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        web = new WebView(this);
        setContentView(web);
        // Android 15+ draws into the system bars when targeting recent SDKs.
        web.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(bars.left,bars.top,bars.right,bars.bottom);
            }
            return insets;
        });
        if (saved != null && saved.getBoolean("saving")) pendingExport = exportFile();
        if (pendingExport == null) exportFile().delete();
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        web.addJavascriptInterface(new NativeActions(), "PersonalGraphAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!HOST.equals(uri.getHost())) return null;  // IdP discovery and authenticated pod requests use HTTPS.
                String path = uri.getPath();
                if (!"https".equals(uri.getScheme()) || !"GET".equals(request.getMethod()) ||
                    path == null || !path.matches("/app/[a-zA-Z0-9._/-]+") || path.contains("..")) return missing();
                try {
                    InputStream data = getAssets().open(path.substring(1));
                    WebResourceResponse response = new WebResourceResponse(mime(path),path.endsWith(".png") ? null : "UTF-8",data);
                    // The native bridge is reachable only from our packaged document; frames and remote scripts are blocked.
                    response.setResponseHeaders(Collections.singletonMap("Content-Security-Policy",
                        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' https:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"));
                    return response;
                } catch (IOException e) { return missing(); }
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri uri = req.getUrl();
                return !req.isForMainFrame() || !"https".equals(uri.getScheme()) ||
                    !HOST.equals(uri.getEncodedAuthority()) || !"/app/index.html".equals(uri.getPath());
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> result, FileChooserParams params) {
                if (openResult != null) openResult.onReceiveValue(null);
                openResult = result;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE,params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try { startActivityForResult(intent,OPEN); }
                catch (ActivityNotFoundException e) { openResult.onReceiveValue(null); openResult=null; message("No file picker is available."); }
                return true;
            }
        });
        acceptCallback(getIntent());
        web.loadUrl(HOME);
    }

    private static String mime(String path) {
        if (path.endsWith(".js")) return "text/javascript";
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".webmanifest")) return "application/manifest+json";
        return "text/plain";
    }
    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain","UTF-8",404,"Not found",Collections.emptyMap(),new ByteArrayInputStream(new byte[0]));
    }
    private File exportFile() { return new File(getCacheDir(),"pending-graph-export"); }
    private void message(String text) { runOnUiThread(() -> Toast.makeText(this,text,Toast.LENGTH_LONG).show()); }
    private void acceptCallback(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        Uri uri = intent.getData();
        if (uri == null || !uri.isHierarchical() || uri.getFragment() != null || uri.getEncodedQuery() == null ||
            uri.getEncodedQuery().length() > 32768 || !CALLBACK.equals(uri.buildUpon().clearQuery().fragment(null).build().toString())) return;
        if (uri.getQueryParameter("state") == null ||
            (uri.getQueryParameter("code") == null && uri.getQueryParameter("error") == null)) return;
        callbackQuery = uri.getEncodedQuery();
        deliverCallback();
    }
    private void deliverCallback() {
        if (ready && callbackQuery != null) {
            String query = callbackQuery;
            callbackQuery = null;
            web.evaluateJavascript("window.personalGraphAuthResult("+JSONObject.quote(query)+")",null);
            setIntent(new Intent(this,GraphActivity.class));
        }
    }
    @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); setIntent(intent); acceptCallback(intent); }
    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); out.putBoolean("saving",pendingExport != null); }

    private final class NativeActions {
        @JavascriptInterface public void appReady() { runOnUiThread(() -> { ready=true; deliverCallback(); }); }
        @JavascriptInterface public void openAuthorization(String url) {
            runOnUiThread(() -> {
                Uri uri=Uri.parse(url);
                if (!"https".equals(uri.getScheme()) || uri.getHost()==null || uri.getUserInfo()!=null) {
                    message("The provider must use HTTPS."); return;
                }
                try { startActivity(new Intent(Intent.ACTION_VIEW,uri).addCategory(Intent.CATEGORY_BROWSABLE)); }
                catch (ActivityNotFoundException e) { message("Install a browser to sign in."); }
            });
        }
        @JavascriptInterface public void pickContact() {
            runOnUiThread(() -> {
                try { startActivityForResult(new Intent(Intent.ACTION_PICK,Email.CONTENT_URI),CONTACT); }
                catch (ActivityNotFoundException e) { message("No contact picker is available. You can import a vCard file."); }
            });
        }
        @JavascriptInterface public void saveFile(String name, String content) {
            if (name==null || content==null || !(name.matches("graph-[0-9a-f-]{36}\\.ttl") || name.equals("personal-graph-link-key.json"))) return;
            final byte[] bytes=content.getBytes(StandardCharsets.UTF_8);
            runOnUiThread(() -> {
                if (pendingExport!=null) { message("Finish the current export first."); return; }
                pendingExport=exportFile();
                new Thread(() -> {
                    try (OutputStream out=new FileOutputStream(exportFile())) { out.write(bytes); }
                    catch (IOException e) { runOnUiThread(() -> finishExport("Could not prepare the export.")); return; }
                    runOnUiThread(() -> {
                        Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                            .setType(name.endsWith(".ttl") ? "text/turtle" : "application/json").putExtra(Intent.EXTRA_TITLE,name);
                        try { startActivityForResult(intent,SAVE); }
                        catch (ActivityNotFoundException e) { finishExport("No document picker is available."); }
                    });
                },"graph-export").start();
            });
        }
    }

    private void finishExport(String text) {
        exportFile().delete();pendingExport=null;
        if (text!=null) message(text);
    }
    private static boolean content(Uri uri) { return uri!=null && "content".equals(uri.getScheme()) && uri.getAuthority()!=null; }
    @Override protected void onActivityResult(int request, int code, Intent data) {
        super.onActivityResult(request,code,data);
        boolean ok=code==RESULT_OK && data!=null;
        if (request==OPEN && openResult!=null) {
            ArrayList<Uri> uris=new ArrayList<>();
            if (ok) {
                ClipData clip=data.getClipData();
                if (clip!=null) for (int i=0;i<clip.getItemCount();i++) {
                    Uri uri=clip.getItemAt(i).getUri(); if (content(uri)) uris.add(uri);
                }
                else if (content(data.getData())) uris.add(data.getData());
            }
            openResult.onReceiveValue(uris.isEmpty()?null:uris.toArray(new Uri[0]));openResult=null;
        } else if (request==CONTACT && ok && content(data.getData())) {
            try (Cursor c=getContentResolver().query(data.getData(),new String[]{Email.DISPLAY_NAME,Email.ADDRESS},null,null,null)) {
                if (c!=null && c.moveToFirst()) {
                    JSONObject contact=new JSONObject().put("name",new JSONArray().put(c.getString(0))).put("email",new JSONArray().put(c.getString(1)));
                    web.evaluateJavascript("window.personalGraphContact("+contact.toString()+")",null);
                }
            } catch (RuntimeException | JSONException e) { message("Could not read the selected contact. You can import a vCard file."); }
        } else if (request==SAVE && pendingExport!=null) {
            if (!ok || !content(data.getData())) { finishExport(null); return; }
            Uri uri=data.getData(); File file=pendingExport;
            new Thread(() -> {
                try (InputStream in=new FileInputStream(file); OutputStream out=getContentResolver().openOutputStream(uri,"wt")) {
                    if (out==null) throw new IOException("No output stream");
                    byte[] buf=new byte[32768]; int n;
                    while ((n=in.read(buf))!=-1) out.write(buf,0,n);
                } catch (IOException | RuntimeException e) { runOnUiThread(() -> finishExport("Could not save the export.")); return; }
                runOnUiThread(() -> finishExport("Export saved."));
            },"graph-write-document").start();
        }
    }
    @Override protected void onDestroy() {
        if (openResult!=null) { openResult.onReceiveValue(null);openResult=null; }
        web.removeJavascriptInterface("PersonalGraphAndroid");web.destroy();super.onDestroy();
    }
}
