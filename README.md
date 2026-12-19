# silike for Android

[silike](https://silike.app/) 是从零写起的 iOS 兼容系统：可以在 Android / 浏览器里直接运行未加密的 IPA。
官方目前只有网页版（<https://run.silike.app/>，官方 Android 版尚未发布）。本项目把它落到 Android：
一个原生 Android 壳，在本机 `127.0.0.1` 起一个宿主服务器，把官方网页版同款的 WebAssembly 系统跑起来。

## 工作原理

- **本地宿主 `LocalHostServer`**（纯 `java.*`，同一份代码也用于桌面 JVM 测试）
  - 从 APK 的 `assets/silike` 提供官方 Apache-2.0 网页壳（`index.html`、`silike.js`、`home.js`、`gpu.js` 等），
    连同 54 个上游资源一起打包进 APK：系统镜像 `root-image/*.part.gz`（解码后 167,415,808 字节，40 个分片）、
    运行时 `runtime/<id>/…`（`silike-runtime.js/.wasm`、`image_fetch.js`、`bundle_fetch.js`、
    `silike-shaders.js/.wasm`、`neo_wgsl.wasm`）、`prepared.json`、`samples.json` 和 4 个示例 IPA。
    运行时**不再联网**：Android 端 `MainActivity` 传入 `upstreamBase = null`，未内置的路径直接返回
    `404 not bundled: <path>`（只保留可选的上游代理能力给桌面调试用）；
  - `LocalHostServer.upstreamBase` 为可空参数；桌面宿主 `gradlew :app:desktopHost` 默认也走离线模式
    （传 `-Pupstream=https://run.silike.app/` 才启用上游代理与 `filesDir/host-cache/upstream` 磁盘缓存）；
  - 每个响应都带 `Cross-Origin-Opener-Policy: same-origin`、`Cross-Origin-Embedder-Policy: require-corp`、
    `Cross-Origin-Resource-Policy: same-origin` 以及 `Document-Isolation-Policy: isolate-and-require-corp`，
    这是 WASM 运行时（`SharedArrayBuffer`、`Atomics.wait`、worker 池）需要的跨源隔离环境；
  - 端口默认 `38219`（被占用时依次试后面的端口），origin 为 `http://127.0.0.1:<port>/`；
  - 上游代理模式下，拿到 `prepared.json` 后宿主会顺手抓运行时里按需加载的着色器编译器
    （`runtime/<id>/silike-shaders.js`、`silike-shaders.wasm`、`neo_wgsl.wasm`，`warmLazyRuntime`）；
    离线模式下这些文件已经全部内置，不触发抓取；
  - `/__intent/ipa` 一次性交付 Android 分享/打开的 IPA（仅内嵌模式）。

- **两种运行引擎，启动时自动选择**

  1. **内嵌 WebView**：当系统 WebView 支持 `WebViewFeature.CROSS_ORIGIN_ISOLATED_ALLOWLIST`
     （androidx.webkit 1.18 的 `Profile.setCrossOriginIsolatedAllowlist`，Chromium 侧特性名
     `CROSS_ORIGIN_ISOLATED_ALLOW_LIST`）时，把本地 origin 加入跨源隔离白名单，全屏沉浸式 WebView
     直接载入页面。返回键经 `window.__silikeBack()` 先关对话框、再离开运行中的 App；
     IPA 可从文件管理器“打开方式”、分享面板或应用内文件选择器交给页面安装。

  2. **交给系统里已安装的浏览器**：普通 Android WebView 长期忽略 COOP/COEP，页面会停在
     `silike requires a cross-origin isolated page.`。遇到不支持白名单的 WebView 时，App 用
     Chrome Custom Tab（依次尝试 Chrome、Edge、Brave、Firefox，最后任意浏览器）打开同一个本地
     origin，由浏览器原生完成跨源隔离；同时启动一个前台服务（`HostService`，`specialUse`），
     防止本 App 在后台被系统冻结而停止响应页面请求。通知可点回 App，App 内页面也有“再次在浏览器中打开”。

## 离线使用

**完全离线，不需要任何网络**：网页壳、系统镜像、运行时（含着色器编译器）和示例 IPA 全部在
`app/src/main/assets/silike` 里（71 个文件，约 63.2 MB，见 `prepared.json` / `samples.json`），
APK 安装即用，`run.silike.app` / `silike.app` 访问不了也不影响任何功能。

- 宿主不再向上游发请求（`upstreamBase = null`），也不会回退去缓存目录找东西；
- 用户安装的 App 及其数据保存在 WebView / Chrome 的 OPFS（origin `http://127.0.0.1:<port>`）里；
- 若页面请求了未内置的路径，宿主返回 `404 not bundled: <path>`，不会再尝试联网。

## 构建

要求：JDK 17+（实测 JDK 25）、Android SDK（`compileSdk 37`、`build-tools 37`、`platform-tools`），
`local.properties` 里 `sdk.dir` 指向你的 SDK。Gradle 由 wrapper 提供（9.6.0 + AGP 9.4.1）。

**在线构建（推荐）**：仓库已配置 GitHub Actions（`.github/workflows/android.yml`）。
推送到 `main` / `master` 或手动 `workflow_dispatch` 会跑单元测试并构建 debug APK，
在 Actions 的 Artifacts 里下载 `silike-android-debug`（即 `app-debug.apk`）；
推送 `v*` 标签时还会把 APK 附到对应的 GitHub Release。

**本地构建**：

```
gradlew :app:assembleDebug     -> app/build/outputs/apk/debug/app-debug.apk        (~64 MB，含约 63 MB 内置资源)
gradlew :app:assembleRelease   -> app/build/outputs/apk/release/app-release-unsigned.apk（未重新统计）
```

发布包未配置签名，请用 `apksigner` 自行签名后再分发。`minSdk 29`（Android 10），`targetSdk 37`。
（`desktopHost` 在后台运行时占着 `classes.jar`，重新构建前先把它停掉。）

## 测试与验证

- **单元测试**：`gradlew :app:testDebugUnitTest`（`LocalHostServerTest`，7 个用例，含
  `servesBundledRuntimeAndImageWithoutNetwork`：离线模式下运行时与系统镜像直接从 assets 提供、
  不再发起上游请求；以及路径安全、一次性 IPA、MIME、隔离响应头等）。
- **桌面端到端**（同一份宿主代码跑在 JVM 上，默认离线）：
  `gradlew :app:desktopHost -Pport=38219`，再用桌面 Chrome 打开 <http://127.0.0.1:38219/>，或运行
  `node tools/e2e-boot-check.mjs --url http://127.0.0.1:38219/ --cdp 9333`（截图可选 `--shot <png>`）
  （Node 22，headless Chrome 需先以 `--remote-debugging-port=9333` 启动）。
  离线模式下约 3 秒进入 Home（`crossOriginIsolated=true`，不再下载任何东西；联网下载版约 18 秒）。
- **IPA 运行脚本**：`node tools/e2e-run-ipa.mjs --ipa <file.ipa> [--bundle <已安装 bundle 直接启动>]
  [--install-timeout 300] [--launch-wait 25] [--shot out.png]`，通过 CDP 把 IPA 交给页面的文件
  输入框安装、点击图标启动，输出页面日志/状态并截图（关闭了 HTTP 缓存，避免旧 404 被复用）。
- **Android 模拟器实测**（`emulator-5554`，x86_64）：
  - Android 16（API 36.1，WebView 134.0.6998.135）：WebView 不支持跨源隔离白名单 → App 自动交给 Chrome
    （Custom Tab）。宿主缓存 57.66 MB 系统镜像与运行时，进入 silike Home，打开示例 App「Counter」并点击
    “Add one”，计数变为 2 并写入 `Documents/count.txt`。
  - Android 17（API 37.0，WebView 145；API 37.2，WebView 149）：内置 WebView 仍不含该特性（已确认 WebView
    149 的 APK 中不存在 `CROSS_ORIGIN_ISOLATED_ALLOW_LIST`），同样走浏览器交接。
  - **内嵌 WebView 路径说明**：代码按 androidx.webkit 1.18.0 的公开 API 实现
    （`WebViewFeature.isFeatureSupported` → `ProfileStore.getOrCreateProfile("Default").setCrossOriginIsolatedAllowlist`），
    但当前可下载的模拟器镜像自带的 WebView（134 / 145 / 149）都还没有这个特性，因此**未在支持该特性的
    WebView 上实测**。在 Google Play 更新过 Android System WebView 的较新设备上会走内嵌路径；如果你的设备
    仍落到浏览器交接，说明它的 WebView 还没有该特性（或遇到问题，欢迎反馈日志 `adb logcat -s silike-host`）。

## 目录结构

```
app/src/main/java/app/silike/android/
  MainActivity.kt          全屏 WebView 宿主 / 浏览器交接 / IPA intent / 页面桥
  HostService.kt           浏览器交接期间的前台服务（防后台冻结）
  host/LocalHostServer.kt  本地 HTTP/1.1 宿主：assets 壳 + 上游磁盘缓存代理 + 隔离响应头
app/src/main/assets/silike/  官方网页壳（Apache-2.0，见 NOTICE.txt）+ 全部内置资源（root-image、runtime、samples）
app/src/main/res/          图标、主题（#08090C）、文案（en / zh-CN）、网络安全配置
app/src/test/java/...      LocalHostServerTest.kt、DesktopHost.java
tools/fetch-shell-assets.ps1  从官方站点刷新 assets/silike 下的壳文件（不含已内置的二进制资源）
tools/e2e-boot-check.mjs      Node 22 原生 WebSocket CDP 驱动的桌面端启动检查
tools/e2e-run-ipa.mjs         通过 CDP 在桌面宿主的页面里安装/启动任意 IPA 的脚本
tools/repack-ipa.py           手动把 IPA 重打包为 stored ZIP（安装时的空 DEFLATE 条目现已由 silike.js 自动修复）
```

## 已知限制

- 内嵌模式需要带跨源隔离白名单的较新 Android System WebView；旧 WebView（包括 Android 16 / 17 模拟器镜像）
  自动改为浏览器交接。交接模式下 IPA 的系统级“打开方式 / 分享”入口不可用（浏览器页面没有原生桥）；
  仍可在页面里用文件选择安装 IPA。
- 交接模式依赖浏览器进程之外的宿主进程存活，因此显示一条常驻通知；Android 13+ 未主动申请通知权限，
  未授权时通知不显示但不影响宿主运行。
- `sw.js` 返回 404（壳由 APK 自带，不使用官方 service worker）。
- 更改本地端口会更换 origin，之前缓存的系统镜像 / 已安装 App 数据不会沿用。
- 运行时本身的限制（不是壳的问题，无法在 JS 层修复）：
  - 依赖缺失 Darwin 符号的 App 会崩溃（如 `libswiftCore` 内 SIGSEGV，退出码 139）；
  - 依赖缺失 CFNetwork `CFHTTPMessage*`、AudioToolbox `AUGraph*` 或 `NSOperationQueue` 等未实现接口的 App
    能安装启动但停在白色启动页；
  - 安装失败类问题（空 DEFLATE 条目）已由 `silike.js` 的 `repairIpa()` 处理；若遇到其它 ZIP 兼容问题，
    可先用 `py tools/repack-ipa.py in.ipa out.ipa` 重打包成 stored 再试。
- 桌面 headless 验证时若带 `--disable-gpu`，WebGPU 仍可用但性能较低；个别 SwiftUI 玻璃效果会打
  `NEO_DARWIN_GPU ... not translated` 警告并回退软件合成，属正常现象。

## 许可

`app/src/main/assets/silike` 下的网页壳文件来自 silike 官方站点，文件头均为 `SPDX-License-Identifier: Apache-2.0`
（见 `NOTICE.txt`）。本项目其余代码仅用于把该网页版落地到 Android。
