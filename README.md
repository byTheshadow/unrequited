# 恋恋不忘 · UNREQUITED

> **最后修改 2026-12-01**　|　仓库 `byTheshadow/unrequited`　|　分支 `main`
> 形态：**PWA（网页）** + **APK（Android 壳）** + **单文件（演示/分享）**
> 构建通道文档：[`android/README.md`](android/README.md)

写不出口的话，写在这里。字卡、占卜、片刻、漂流信——都是慢的，都要等，都会留下。

---

## 它是什么

- **纯前端、无构建**：没有 `package.json`，没有 npm，没有 CDN。`index.html` 直连 6 个 css、
  两个 module 入口（`js/main.js`、`js/components/MusicPlayer.js`），原生 ES modules 跑起来。
  Dexie 已本地化在 `js/vendor/dexie.mjs`，断网也不会因为跨域依赖白屏。
- **12 条哈希路由、全部懒加载**：`launch / home / cards / chat / groupNew / characters /
  decks / settings / divination / drift / tutorial / moment`。
- **数据只在这台设备上**：IndexedDB `UnrequitedDB`（Dexie，**version 11 / 19 张表**）是主存储；
  另有少量 localStorage 键（主题、动画开关、保活中断标记、GitHub token、漂流时间）。
  这是用户资产，schema 与键名都不许为了打包而改。
- **联网的只有三件事**：占卜 AI 解读、音乐搜索与播放、GitHub 备份。其余全在本地。

### 离线的边界

| 断网还能用 | 断网用不了 |
|---|---|
| 首页、字卡、字卡组、聊天、群聊、角色、片刻、漂流、占卜抽卡、设置、教程 | 占卜 AI 解读、音乐搜索与在线播放、GitHub 备份 |

---

## 打开 / 安装

### PWA

GitHub Pages 自动发布（每次 push 到 `main` 都会跑 Pages 工作流）。用浏览器打开站点，
可以「添加到主屏幕」当 App 用。首次访问会由 Service Worker 把 53 项资产灌进缓存，之后断网能进。

### APK

从 GitHub Actions 的 `android` 工作流下载 artifact **`unrequited-apk`**，里面是
`app-release.apk` 与 `build-info.txt`。构建细节、签名 secret、本地构建方式见
[`android/README.md`](android/README.md)。

> ⚠️ **换签名必须重装**：不同签名无法覆盖安装，手机上如装过旧包要先卸载。

---

## 目录

```
index.html            唯一入口
manifest.json         Web App Manifest
sw.js                 Service Worker 的显式预缓存清单（53 项）
css/                  global / themes / components / sticker / animations / music-player
                      （css/skins/gloomy-rain.css 由 callManager 运行时注入）
js/                   main / router / db / themeManager / utils / cardEngine
js/pages/             12 个页面，按路由动态 import()
js/lib/               callManager / scheduler / missManager / keepAlive / githubBackup …
js/components/        MusicPlayer / MusicPlaylistPage
js/vendor/dexie.mjs   本地化的 Dexie
data/                 tarot / lenormand / spreads / astroDice / healingQuotes（5 个 json）
icons/                192 / 512 / maskable 512 / apple-touch-icon 180 / icon.svg
android/              Android 壳工程（构建时把仓库根拷进 assets，不复制源）
tools/                gen-icons.py（图标生成）、check-precache.js、check-apk-assets.js、
                      build-single.js（单文件打包）、smoke-single.js（单文件冒烟检查）
dist/                 单文件产物，构建生成、不入库
docs/                 过程草稿，不提交
一些參考无需上传/      本地参考资料，不提交、也绝不进 APK
```

---

## 两条自检命令（改完跑一下，退出码 0 才算过）

```bash
node tools/check-precache.js          # 网页侧：模块闭包 + 运行时依赖 + PRECACHE 双向对齐
node tools/check-apk-assets.js        # APK 侧：按 build.gradle.kts 的排除表模拟 assets 清单
node tools/check-apk-assets.js --negative   # 3 个负例，确认这套检查真的会红
```

`check-precache.js` 抓的是「漏一个文件就白屏」；`check-apk-assets.js` 抓的是
「`sw.js` 混进 APK」「`data/*.json` 漏拷」「中文参考目录被打进包」。

**版本纪律**：改了任何被预缓存的文件（js / css / html / 图标 / data），必须把 `sw.js` 的
缓存名升一位（`unrequited-shell-v<整数>-<YYYYMMDD>`），否则老用户永远吃旧缓存。

---

## 两种模式：PWA 与 APK

同一份网页源码，两种"送到手机里"的方式。**它们是两套独立的存储，数据互不互通**。

| | **PWA 模式**（网页 / 加主屏） | **APK 模式**（Android 壳） |
|---|---|---|
| 资产从哪来 | GitHub Pages 上的文件，由 Service Worker 预缓存 53 项 | 构建时整目录拷进 `assets/`，装进 APK 里 |
| 加载地址 | 站点自身的 https | `https://appassets.androidplatform.net/`（`WebViewAssetLoader` 提供，仍是安全上下文） |
| Service Worker | **启用**，cache-first + 导航回落 `index.html` | **刻意不启用**：`sw.js` 被构建期排除出 assets，避免升级后吃旧缓存 |
| 离线能力 | 首次联网预缓存之后可用 | 装上就能用，不需要任何网络 |
| 存储 | 浏览器的 IndexedDB（跟站点与浏览器绑定） | WebView 自己的 IndexedDB，**与网页版是两套**；当前不做迁移，装上从空白开始 |
| 更新方式 | 刷新 / 重进页面，按缓存名换代 | 装新 APK（`versionCode` 必须递增；换签名要先卸载） |
| 文件导入导出 | 原生 `<input type=file>` 与 `a[download]` | WebView 不支持 `a[download]`，导出走 `SaveBridge`（系统「保存到」对话框）；导入走 `onShowFileChooser` |
| 通知 | `new Notification` 按浏览器策略 | WebView 里无效，三处调用都有 `permission === 'granted'` 守卫，静默跳过 |
| 签名 | 无 | release keystore，由 CI 从 secret 解出；指纹核对见 `build-info.txt` |
| 适用场景 | 随手打开、跨设备、发给别人 | 真正装机、断网稳定、长期存档 |

**一句话选型**：想在手机上"当 App 长期用"选 APK；想"随时打开、发链接给人"选 PWA。
两者共享同一份源码与同一套自检脚本，改网页时两边一起变——APK 由 CI 在 `js/ css/ data/ icons/`
变动时自动重建。

### 第三种形态：单文件（演示/分享用）

```bash
node tools/build-single.js     # → dist/unrequited-single.html，约 1.5 MB 的单个 HTML
node tools/smoke-single.js     # 把产物丢进最小 DOM 桩里真跑一遍模块图
```

做法：不引 bundler（仓库里不许有 `package.json`），自己把 33 个模块按 import/export
改写成函数注册，`data/*.json` 内联后用 fetch 垫片返回，`css/skins/*.css` 镜像成 `<style>`。
业务代码一个字符都没改——单文件专属逻辑全在产物头部的运行时垫片里。

**边界**：`file://` 下 IndexedDB 不可靠（Safari 基本不给），所以它只适合**演示和分享**，
不能当存档载体。`node tools/smoke-single.js` 只能证明"模块图能完整执行"，
界面渲染、IndexedDB 读写、真机可用性仍然要人点。
