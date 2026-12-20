# My-Lover 便携版使用说明（生日作品 · Windows x64）

把生日作品（3D 奶油蛋糕 + 点亮蜡烛 / 许愿 / 吹灭 / 最终手写信）打包成一个免安装 ZIP。解压后双击「打开生日礼物.vbs」即可运行——**不需要 Node.js、npm、Git、Python、VS Code，也不需要联网**。

> 这个便携包只包含生日作品；七夕作品仍保留在代码仓库里，但不在压缩包内。

## 目标系统

- Windows 10 / 11 x64
- 不需要管理员权限、不需要配置环境变量、不需要安装任何运行时
- 完全离线：不引用 CDN，不在运行时下载字体或依赖

## 快速开始

1. 解压 ZIP 到任意可写位置（路径可以包含中文和空格，例如 `D:\生日礼物 2026\`），会得到 `My-Lover-Portable` 文件夹
2. 进入文件夹，双击 **`打开生日礼物.vbs`**（备用：`打开生日礼物.bat`）
3. 等 1–2 秒，默认浏览器自动打开 `http://127.0.0.1:<端口>/`，直接进入完整生日作品

说明：

- 服务只监听 `127.0.0.1`（本机），不对局域网/互联网开放
- 端口自动选择：优先 5175，被占用就依次换 5176–5199，再不行用系统空闲端口；实际地址会写入 `portable\runtime\server.log`
- 重复双击不会起第二个服务：检测到已有本项目的服务在运行，只会在浏览器里重新打开页面
- 启动/关闭都不会出现黑色控制台窗口

## 打开 / 关闭 / 快捷方式

| 入口 | 作用 |
| --- | --- |
| `打开生日礼物.vbs` | 启动服务并打开生日作品（默认入口） |
| `关闭生日礼物.vbs` | 只关闭本项目启动的服务器（PID + 健康检查 + 随机 token，绝不使用 `taskkill /IM node.exe`） |
| `打开生日礼物.bat` / `关闭生日礼物.bat` | 备用入口，等同于双击对应的 `.vbs` |
| `创建桌面快捷方式.bat`（或 `.ps1`） | 在当前解压位置生成真正的 Windows `.lnk` 快捷方式，不写死路径 |

## 目录结构

```
My-Lover-Portable/
├─ 打开生日礼物.vbs / .bat
├─ 关闭生日礼物.vbs / .bat
├─ 创建桌面快捷方式.bat / .ps1
├─ 使用说明.txt
├─ README-便携版使用说明.md
├─ scripts\package-portable.ps1   重新打包脚本
├─ portable\
│  ├─ node.exe                    Windows x64 便携 Node.js 运行时
│  ├─ server.mjs                  本地静态服务器（只用 Node 内置模块）
│  ├─ stop.mjs                    安全关闭
│  ├─ shared.mjs                  公共小工具
│  ├─ My-Lover.ico                快捷方式图标
│  ├─ build-info.txt              构建信息（Node 版本、时间、提交）
│  ├─ Node-LICENSE.txt            Node.js MIT 许可说明
│  └─ runtime\                    运行时生成：server.json / server.log（可删，会自动重建）
└─ birthday\                      生日作品完整源码 + dist（Vite 使用根路径资源，运行在 /）
```

不打包：`.git`、`node_modules`、Playwright 浏览器缓存、`qa/shots`、`screenshots/full`、日志缓存，以及七夕项目。

## 工作原理

- `portable\node.exe` 是 Windows x64 的 Node.js 运行时；根目录的 `.vbs` 通过 `wscript.exe` 隐藏窗口启动 `portable\server.mjs`。不调用系统 PATH 里的 node，也不需要 npm。
- `server.mjs` 只依赖 Node 内置模块（`http` / `net` / `fs` / `path` / `child_process` …）：
  - `GET /` → `birthday\dist\index.html`（Vite 使用 `/assets/...`、`/fonts/...` 根路径）
  - 正确处理 MIME：HTML、JS、CSS、JSON、WOFF2/WOFF/TTF、SVG、PNG/JPG/WebP、ICO、WASM 等
  - 防路径穿越：解析后必须落在 `birthday\dist` 内，目录不提供列表
  - 内部接口 `/__my_lover_health`、`/__my_lover_shutdown`（带本次运行的随机 token）只供本机脚本使用
- 运行信息写在 `portable\runtime\server.json`（pid / 端口 / token），关闭脚本据此精确识别本项目进程；`server.log` 记录启动、访问与错误。
- 浏览器用系统默认浏览器打开；页面不产生任何外部网络请求（字体、JS、CSS 全部来自包内）。

## 常见问题

- **双击 `.vbs` 没反应或被安全软件拦截？** 换用 `打开生日礼物.bat`；或在文件夹中右键 `.vbs` → 打开方式 → Microsoft Windows Based Script Host。个别安全软件对脚本敏感，允许即可。
- **浏览器没有自动打开？** 打开 `portable\runtime\server.log` 看最后的 `open=...` 地址，手动复制到浏览器访问；也可能是系统没有设置默认浏览器。
- **关闭服务？** 双击 `关闭生日礼物.vbs`。仅关闭浏览器标签不会停止后台服务；后台占用极低，重启电脑也会自动消失。
- **端口被占用了？** 会自动换端口，无需处理；实际端口看 `server.log` 或 `server.json`。
- **移动/重命名文件夹后？** 桌面快捷方式需要重新生成：双击 `创建桌面快捷方式.bat`。
- **SmartScreen / 杀毒软件提示？** 压缩包里的 `portable\node.exe` 是 Node.js 官方运行时。若来源可信可允许；也可以从 nodejs.org 下载同大版本的 Windows x64 `node.exe`，替换 `portable\node.exe`。
- **运行最少需要哪些文件？** `portable\node.exe`、`portable\*.mjs`、`birthday\dist` 和入口脚本；源码、文档、截图用于留存与重新构建。

## 安全说明

- 服务只绑定 `127.0.0.1`，仅本机可访问。
- 关闭脚本不会结束其他 Node 进程：先校验 `server.json` 的 pid、端口，并对 `/__my_lover_health` 做健康检查；正常关闭走带随机 token 的接口，超时才按已确认的 pid 结束。
- 运行时不访问外网，不下载字体或依赖。

## 重新打包（开发者）

在装有 Node.js / npm 的 Windows 电脑上，于仓库根目录运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\package-portable.ps1
```

脚本会：检查 Node/npm → 必要时安装依赖 → 构建 birthday → 校验 `dist` → 复制生日作品完整源码（不含 `node_modules`、QA 截图、高清原图）→ 复用本机 Windows x64 Node 运行时 → 生成启动/关闭/快捷方式入口与说明 → 压缩为 `My-Lover-Portable-Windows-x64.zip` → 输出 ZIP 大小、文件数、SHA256（同时生成 `.sha256` 文件）。

- `.gitignore` 已忽略 `portable/node.exe`、`.portable-build/` 和 ZIP：大体积运行时只进发行包，不进 GitHub 仓库。
- `portable\node.exe` 就是构建机当前的 Node.js（Windows x64），脚本会验证它能独立运行。

## 已验证 / 未验证

已在**本机 Windows x64**验证（使用便携 `node.exe`、不依赖系统 PATH 中的 node、从含中文和空格的解压目录启动）：

- 生日项目 `npm run build` 成功
- ZIP 解压到全新目录后从解压目录启动（不依赖原仓库）
- 生日完整流程：开场 → 蛋糕登场 → 点亮蜡烛 → 许愿 → 吹灭蜡烛 → 最终手写信
- 字体、JS、CSS 全部 200，无 404，无 console 报错，WebGL2 正常
- 端口自动避让（5175 被占用时自动换端口）
- 重复启动只复用已有服务；关闭只停本项目进程，不影响其他 Node 进程
- 自动打开默认浏览器（通过服务器日志与浏览器进程确认）
- 关闭入口、桌面快捷方式脚本、备用 `.bat` 入口

**未验证（如实说明）**：

- 没有在第二台真正“全新/干净”的 Windows 10/11 x64 电脑上做跨机器验收；本机通过“仅用便携 node.exe + 最小 PATH + 独立解压目录”模拟无开发环境
- 未验证 Windows 7/8、ARM64、32 位 Windows、macOS、Linux
- 未验证各种安全软件/企业策略对 `.vbs`、`.bat`、`node.exe` 的拦截行为
- 浏览器自动打开依赖系统默认浏览器，不同浏览器的本地页面表现可能略有差异

## 第三方

- Node.js（MIT License）— 便携运行时；说明见 `portable\Node-LICENSE.txt`
