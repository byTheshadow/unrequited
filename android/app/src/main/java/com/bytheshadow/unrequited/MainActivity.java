package com.bytheshadow.unrequited;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.webkit.WebViewAssetLoader;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * 恋恋不忘 · UNREQUITED —— Android 壳。
 *
 * 网页资产全部打进 assets，用 WebViewAssetLoader 以 https://appassets... 提供：
 * 安全上下文成立（localStorage / IndexedDB 正常），而且不需要任何网络。
 * Service Worker 在壳里不注册（sw.js 被构建期排除出 assets，见 app/build.gradle.kts），
 * 避免 App 升级后继续吃旧缓存 —— 这是参考壳刻意绕开的东西。
 *
 * 两处 WebView 默认不支持、必须自己接的能力：
 *   1. 导入（input[type=file]）→ 走 onShowFileChooser，用系统文件选择器；
 *   2. 导出（Blob + a[download]）→ 走 {@link SaveBridge}，用系统「保存到」对话框落盘。
 *
 * alert / confirm 有 WebChromeClient 时会弹系统默认框，这里重写只是为了让对话框
 * 跟随深色模式、按钮文案统一成中文。
 */
public class MainActivity extends Activity {

    static final String HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + HOST + "/index.html";
    private static final String PAPER = "#f4f4f2";
    private static final String INK = "#0b0b0d";

    private static final int REQ_SAVE = 11;
    private static final int REQ_PICK = 12;

    private WebView web;
    private ValueCallback<Uri[]> filePathCallback;

    private String pendingName;
    private String pendingMime;
    private byte[] pendingBytes;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor(isDark() ? INK : PAPER));
        setContentView(web);
        applySystemBars();

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        // 保活用的静音音频：没有用户手势也要能播（见 js/lib/keepAlive.js）
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setGeolocationEnabled(false);
        s.setSaveFormData(false);

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // 只认自己的资产域名；本应用没有任何 window.open / target=_blank，其它一律不跳
                return !HOST.equals(request.getUrl().getHost());
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;

                Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("*/*");
                // 把 accept="image/*" / "audio/*" 原样交给选择器，否则那些输入框会变成
                // 「什么文件都能选」，用户选个 .json 当头像也照样"成功"。
                String[] accept = params == null ? null : params.getAcceptTypes();
                List<String> mimes = new ArrayList<>();
                if (accept != null) {
                    for (String type : accept) {
                        if (type == null || type.isEmpty()) continue;
                        if (type.indexOf('/') < 0) continue; // 形如 ".png" 的扩展名令牌，忽略
                        if (!mimes.contains(type)) mimes.add(type);
                    }
                }
                if (!mimes.isEmpty()) {
                    pick.putExtra(Intent.EXTRA_MIME_TYPES, mimes.toArray(new String[0]));
                }

                try {
                    startActivityForResult(Intent.createChooser(pick, "选择文件"), REQ_PICK);
                } catch (Exception e) {
                    filePathCallback = null;
                    toast("这台设备没有文件选择器");
                    return false;
                }
                return true;
            }

            /* ---------- alert / confirm：跟随深色模式 ---------- */

            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                dialog().setMessage(message)
                        .setPositiveButton("知道了", (d, w) -> result.confirm())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                dialog().setMessage(message)
                        .setPositiveButton("确定", (d, w) -> result.confirm())
                        .setNegativeButton("取消", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }
        });

        web.addJavascriptInterface(new SaveBridge(this), "UnrequitedAndroid");

        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        web.loadUrl(START_URL);
    }

    private AlertDialog.Builder dialog() {
        int theme = isDark()
                ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert;
        return new AlertDialog.Builder(this, theme);
    }

    /* ---------- 导出：JS 直接把 JSON 文本交过来 ---------- */

    void beginSave(final String name, final String mime, final String text) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                pendingName = safeJsonName(name);
                pendingMime = (mime == null || mime.isEmpty()) ? "application/json" : mime;
                // 直接按 UTF-8 落盘：比 base64 少 33% 体积，也避开中文 btoa 必须先 TextEncoder 的坑
                pendingBytes = (text == null ? "" : text).getBytes(StandardCharsets.UTF_8);

                Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                save.addCategory(Intent.CATEGORY_OPENABLE);
                save.setType(pendingMime);
                save.putExtra(Intent.EXTRA_TITLE, pendingName);
                try {
                    startActivityForResult(save, REQ_SAVE);
                } catch (Exception e) {
                    pendingBytes = null;
                    toast("这台设备没有「保存到」对话框");
                }
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);

        if (requestCode == REQ_PICK) {
            if (filePathCallback == null) return;
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
            filePathCallback.onReceiveValue(result);
            filePathCallback = null;
            return;
        }

        if (requestCode == REQ_SAVE) {
            if (resultCode != RESULT_OK || data == null || data.getData() == null || pendingBytes == null) {
                pendingBytes = null;
                return;
            }
            try {
                OutputStream os = getContentResolver().openOutputStream(data.getData());
                if (os == null) throw new Exception("无法打开输出流");
                os.write(pendingBytes);
                os.close();
                toast("已保存 " + pendingName);
            } catch (Exception e) {
                toast("保存失败：" + e.getMessage());
            } finally {
                pendingBytes = null;
            }
        }
    }

    private static String safeJsonName(String name) {
        String out = (name == null || name.isEmpty()) ? "unrequited-backup" : name;
        out = out.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
        if (out.isEmpty()) out = "unrequited-backup";
        if (!out.toLowerCase().endsWith(".json")) out = out + ".json";
        return out;
    }

    private void toast(final String msg) {
        try {
            Toast.makeText(this, msg, Toast.LENGTH_SHORT).show();
        } catch (Exception ignored) {
        }
    }

    /**
     * 返回键：只有「不在首页」时才回上一页，其余情况直接退出。
     *
     * 这里没有照抄参考壳的 canGoBack()，也没有照抄计划里的
     * "if (web.canGoBack()) goBack(); else finish();"：本应用的启动页
     * （js/pages/launch.js）每次渲染都会 navigate('/home')，
     * 所以栈永远是 [index.html, #/home]；canGoBack() 在首页恒为 true，
     * 按下会退回启动页 → 启动页又推回首页 → 返回键永远出不了 App。
     * 因此改成向页面问「当前是不是首页」。
     */
    @Override
    public void onBackPressed() {
        if (web == null) {
            finish();
            return;
        }
        web.evaluateJavascript(
                "(function(){try{var h=(location.hash||'').replace(/^#/,'');"
                        + "var p=h.split('?')[0]||'/';"
                        + "return !(p==='/'||p==='/home');}catch(e){return false;}})()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if ("true".equals(value) && web != null && web.canGoBack()) {
                            web.goBack();
                        } else {
                            finish();
                        }
                    }
                });
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    private boolean isDark() {
        int mode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode == Configuration.UI_MODE_NIGHT_YES;
    }

    private void applySystemBars() {
        Window w = getWindow();
        boolean dark = isDark();
        int bar = Color.parseColor(dark ? INK : PAPER);
        w.setStatusBarColor(bar);
        w.setNavigationBarColor(bar);

        View decor = w.getDecorView();
        int flags = decor.getSystemUiVisibility();
        if (dark) {
            flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
        } else {
            flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
        }
        decor.setSystemUiVisibility(flags);
    }
}
