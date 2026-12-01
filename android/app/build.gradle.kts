import java.util.Properties

plugins {
    id("com.android.application")
}

/* 版本号只有一个来源：android/version.properties */
val versionProps = Properties().apply {
    val f = rootProject.file("version.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
val appVersionCode = (versionProps.getProperty("versionCode") ?: "1").toInt()
val appVersionName = versionProps.getProperty("versionName") ?: "1.0.0"

/* ---------------------------------------------------------------------------
 * 网页资产：构建时把仓库根整个拷进 assets，仓库里不留第二份。
 *
 * android/ 就在仓库根下面，所以第一条必须排除自己，否则会递归拷贝。
 * 这份 exclude 列表是 tools/check-apk-assets.js 的唯一来源 ——
 * 脚本从本文件解析，不在脚本里另抄一份。
 * ------------------------------------------------------------------------ */
val webAssetsDir = layout.buildDirectory.dir("generated/webassets")
val copyWebAssets = tasks.register<Copy>("copyWebAssets") {
    from(rootProject.file(".."))
    into(webAssetsDir)
    exclude(
        "android/**",              // 自己，不排除会递归拷贝
        ".git/**",
        ".github/**",              // CI 配置，网页用不到
        ".gitignore",
        "docs/**",                 // 不提交的草稿
        "一些參考无需上传/**",       // 中文目录名，只在本地存在，绝不许打进包
        "tools/**",                // 检查脚本与图标生成器，网页不加载
        "dist/**",                 // 单文件产物，网页不加载
        "keepalive-v3.html",       // 根目录遗留文件
        "README.md",
        "sw.js",                   // 铁律 2.3：WebView 里的 SW 只会吃旧缓存
        ".nojekyll",               // GitHub Pages 专用
        "*.zip", "*.md", "*.apk"
    )
}
tasks.named("preBuild") { dependsOn(copyWebAssets) }

/* 签名：CI 里由 secret 解出临时 jks 并经环境变量传进来；本地没有就退回 debug 签名 */
val keystorePath = System.getenv("ANDROID_KEYSTORE_PATH")?.let { file(it) }
val keystorePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
val keystoreAlias = System.getenv("ANDROID_KEY_ALIAS") ?: "unrequited"
val hasReleaseKey = keystorePath != null && keystorePath.exists() && !keystorePassword.isNullOrEmpty()

android {
    namespace = "com.bytheshadow.unrequited"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.bytheshadow.unrequited"
        minSdk = 24
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersionName
        resourceConfigurations += listOf("zh", "en")
    }

    if (hasReleaseKey) {
        signingConfigs {
            create("release") {
                storeFile = keystorePath
                storePassword = keystorePassword
                keyAlias = keystoreAlias
                keyPassword = keystorePassword
            }
        }
    }

    buildTypes {
        getByName("release") {
            isMinifyEnabled = false
            isShrinkResources = false
            if (hasReleaseKey) {
                signingConfig = signingConfigs.getByName("release")
            } else {
                // 没有密钥时用 debug 签名：只能验证能否构建，不能用于长期覆盖升级
                signingConfig = signingConfigs.getByName("debug")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
    }

    sourceSets["main"].assets.srcDir(webAssetsDir)

    lint {
        abortOnError = false
    }
}

dependencies {
    // 提供 WebViewAssetLoader：网页挂在 https://appassets.androidplatform.net/ 这个安全上下文下
    implementation("androidx.webkit:webkit:1.12.1")
}
