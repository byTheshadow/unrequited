package com.bytheshadow.unrequited;

import android.webkit.JavascriptInterface;

/**
 * 只暴露一个方法给页面：saveJson。
 *
 * 页面在 Android 壳里不会走 a[download]（WebView 不支持），改由这里拉起系统「保存到」。
 * 与参考壳（WHISPER-CARDS 的 saveFile(name, mime, base64)）的区别：本应用只导出 JSON
 * 文本，直接传字符串，省掉 base64 的 33% 膨胀。
 * 页面侧的调用点在 js/utils.js 的 downloadJSON()，只多了一个分支，浏览器里行为不变。
 */
final class SaveBridge {

    private final MainActivity activity;

    SaveBridge(MainActivity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public void saveJson(String filename, String json) {
        activity.beginSave(filename, "application/json", json);
    }
}
