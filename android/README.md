# android/ —— 恋恋不忘 APK 壳

这个目录是 PWA 的 Android 外壳。**网页资产不在这个目录里**：构建时由
`app/build.gradle.kts` 的 `copyWebAssets` 任务把仓库根整目录拷进
`app/build/generated/webassets/`，再作为 assets 打包。仓库里始终只有一份网页代码。

## 构建通道：CI（GitHub Actions）

本机没有 JDK、没有 Gradle、Android SDK 也没有 `platforms/android-35`，所以**不在本地构建**。

| 项 | 值 |
|---|---|
| 工作流 | `.github/workflows/android.yml`（push 到 `main` 或手动 `workflow_dispatch`） |
| 构建命令 | `gradle -p android --no-daemon --stacktrace assembleRelease` |
| 工具链 | ubuntu-latest + JDK 17 (temurin) + Gradle 8.9 + AGP 8.7.3 |
| 产物路径 | `android/app/build/outputs/apk/release/app-release.apk` |
| 下载 | Actions 运行页面的 artifact **`unrequited-apk-release`**（配了 secret）或 **`unrequited-apk-debug`**（没配）—— 名字里直接标出签名模式，`-release` 才是能覆盖升级的包；都含 `build-info.txt` |
| 包名 | `com.bytheshadow.unrequited` |
| SDK | compileSdk 35 / minSdk 24 / targetSdk 35 |

### 一次性的仓库配置（需要人工在 GitHub 网页上做）

Settings → Secrets and variables → Actions，加三个 secret：

| Secret | 值 |
|---|---|
| `ANDROID_KEYSTORE_B64` | keystore 的 base64（`base64 -w0 unrequited.jks`） |
| `ANDROID_KEYSTORE_PASSWORD` | keystore 密码 |
| `ANDROID_KEY_ALIAS` | `unrequited` |

没有这三个 secret 也能构建，但产物是 debug 签名、只用于验证能否装上，
不能覆盖升级。工作流里有一步会用 `apksigner verify --print-certs` 核对：
配了 secret 却仍然是 debug 签名就**直接失败**。

## 本地构建（备选）

装好 JDK 17 与 Android Studio（含 SDK Platform 35）之后：

```bash
cd android
gradle assembleDebug        # 无 keystore 时用 debug 签名
```

`local.properties` 里写 `sdk.dir=<SDK 路径>`，该文件已在 `.gitignore` 里。

## 版本号

只改 `android/version.properties`。`versionCode` 每次发版 +1，否则装不上覆盖。

## 图标

```bash
python tools/gen-icons.py --android
```

会重新生成 `app/src/main/res/mipmap-*/ic_launcher{,_round}.png` 与
`drawable-*/ic_launcher_foreground.png`，并在 `docs/android-icon-sheet.png`
出一张「圆形 / 方圆角 / 方形」遮罩对照图（`docs/` 不入库，只是本地看图用）。

自适应图标的前景按**外接圆**收进画布 66%，不是按包围盒 —— 弯月的最远像素在包围盒
角附近，按包围盒缩会在 Pixel 的圆形遮罩下被切掉，详见 `tools/gen-icons.py`
里 `adaptive_foreground()` 的注释。

## 资产清单自检

```bash
node tools/check-apk-assets.js            # 退出码 0 = 全过
node tools/check-apk-assets.js --negative # 跑 3 个负例，证明这套检查真的会红
```

排除规则的**唯一来源**是 `app/build.gradle.kts` 里的 `exclude(...)`，脚本从那里解析。
不要往脚本里再抄一份。

## 与参考壳（WHISPER-CARDS）的差异

| 项 | 差异 | 原因 |
|---|---|---|
| `INTERNET` 权限 | 本壳**声明**了 | 占卜 AI、音乐搜索、GitHub 备份都走 https |
| JS 桥 | `UnrequitedAndroid.saveJson(filename, json)` | 只导出 JSON 文本，直接传字符串，省掉 base64 的 33% |
| 返回键 | 问页面「当前是不是首页」，不是 `canGoBack()` | `js/pages/launch.js` 每次渲染都会 `navigate('/home')`，栈恒为 `[index.html, #/home]`，`canGoBack()` 在首页恒真 → 返回键永远退不出去 |
| `onShowFileChooser` | 把 `getAcceptTypes()` 传给 `EXTRA_MIME_TYPES` | 否则 `accept="audio/*"` / `accept="image/*"` 那些输入框变成「什么都能选」 |
| `onJsAlert` / `onJsConfirm` | 重写成跟随深色模式的 `AlertDialog` | 默认系统框是浅色的，深色模式下刺眼 |
| 图标 | 用 Pillow 从 `icons/icon.svg` 的几何生成 | 与 PWA 图标同源 |
