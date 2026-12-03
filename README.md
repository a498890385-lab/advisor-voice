# 顾问助手 (Advisor Voice)

参考 MOSS-Live 官方示例（`@mossai/mosslive`）构建的实时语音顾问应用，包含网页端与 Android (Capacitor) 客户端。

## 功能

- 对话 / 旁听两种模式：对话时开口回答，旁听时全程静音、结束后出复盘
- 人物设定：可新建多套思想设定，对话进行中切换会立即生效
- 长期记忆：从对话中自动记录事实，可查看、置顶、删除
- 历史会话：本地保存，可查看、删除、导出（调用系统分享）
- Android 端通过原生 WebSocket 桥接（OkHttp）携带 MOSS API Key，绕开 WebView 无法设置请求头的限制

## 目录

| 路径 | 说明 |
| --- | --- |
| `app/` | 网页端与服务端运行时（`app/web` 为前端资源，`app/runtime` 为本地服务） |
| `mobile-build/` | Capacitor Android 工程（WebView 加载 `www`） |
| `mobile-build/顾问助手-debug.apk` | 可直接安装的调试 APK |
| `mobile-build/*.png`、根目录 `shot*.png` | 界面与功能验证截图 |
| `node_modules/`、`mobile-build/node_modules/` | 已提交的依赖，便于离线查看/构建 |
| `mobile-build/android/app/build/` | Android 构建产物 |

## 配置

API Key 不写入仓库，通过环境变量提供：

- `MOSS_API_KEY`：MOSS 实时语音 API
- `DEEPSEEK_API_KEY`：参谋建议使用的后台模型（可选）

Windows 下可运行 `设置API-KEY.bat` 写入用户环境变量；启动方式见 `start.sh` / `启动.bat`。

## 说明

本项目借鉴 MOSS-Live 官方示例（`@mossai/mosslive`，MIT License）构建。

## 交流群

<img src="assets/wechat-group.jpg" alt="顾问助手交流群" width="360">

此群是企业内部群聊，仅企业成员可扫码加入。该二维码在 7 天内（12 月 10 日前）有效。
