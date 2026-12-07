# AI 小游戏开发提示词

将对应代码块发给 Gemini、Claude 或 Codex，并补上玩法、画面要求和本地路径。

## 新建 Vite 工程版

```text
请为「赴星之约」开发 [游戏名]。玩法、胜负条件和画面要求为 [填写]。

使用 Node.js 24、pnpm 10.28.2、Vite、严格 TypeScript 和 ESM。用中文写玩家文案、说明和代码注释。标识符及文件名用英文。交付完整可玩的工程，带运行和打包说明。

Vite 显式配置 base: './'，构建根目录必须有 index.html 和移动 viewport。图片、字体、音频、脚本、样式均通过相对路径从同一构建目录加载。禁止外链 CDN、外部遥测和站点根路径 /assets/...。音效可使用 Web Audio 合成，在用户首次操作时启动。保持单文件不超过 10 MB，总计不超过 30 MB，文件数不超过 400。
禁止设置 <meta name="referrer" content="no-referrer"> 或在同源资源标签上写 referrerpolicy="no-referrer"，以兼容 games.sitkin.top 的非空防盗链。

导入 @starward/game-sdk 的 StarwardGame。注册 onContextChange/onStateChange，调用 ready({ capabilities })，游戏在宿主初始化后可开始。读取 config 并为各配置设置安全默认值。实时适配 theme、muted、reducedMotion、mode 和 safeArea。可触摸、鼠标和键盘操作，窄屏中按钮可达。

在一轮明确结束时调用一次 submit({ outcome, score, answer, summary, durationMs, stats })，依据实际规则选填字段。等待宿主确认后展示结算，处理 rejected、incorrect、already_completed、超时和 hostWillClose。避免并发提交。使用 SDK 的 getRemainingCooldownMs() 处理服务端校时。

只有游戏能显示冷却并在期间禁止重开时才声明 inGameCooldown: true。只有提供游戏内重试入口时才声明 inGameRetry: true。锁定时禁用开始并保留退出。游戏提供自绘关闭按钮时，在首次 ready({ capabilities: { customExit: true } }) 声明接管，按钮固定调用 StarwardGame.jsapi.ui.requestExit()，不传参数。处理调用失败，保留玩家可重试的退出入口。正式游玩由宿主显示退出确认。服务端标准答案和签票密钥留在后端。

验收时打开独立 Mock 浮条测试配置，再用 starward-game dev-host 验证 iframe 真握手、提交回包与冷却分流。运行 pnpm build 和 starward-game check <dist>，最后运行 starward-game publish <dist> --slug [小游戏标识] --dry-run。用真实命令结果说明完成情况。
```

## 魔改现有 H5 游戏版

```text
请将我提供的 [HTML 游戏目录] 接入「赴星之约」协议 v1。保留原来的玩法、画面和操作方式，在现有初始化、胜负和退出回调中加入宿主接入。新增玩家文案、说明和注释用中文。

把 starward-game-sdk.min.js 随游戏打包，在游戏脚本之前用 <script src="./starward-game-sdk.min.js"></script> 引入。通过 window.StarwardGame 调用 ready({ capabilities })，结算时调用 submit(...)。有自绘关闭按钮时，在首次 ready 的 capabilities 中声明 customExit: true，点击固定调用 StarwardGame.jsapi.ui.requestExit()，不传参数。保持游戏可独立打开使用 Mock，也能在有 sandbox 的 iframe 和 ArkWeb 接入真实宿主。

补齐移动 viewport 和 safeArea。找到原游戏的配色、音量和动画入口，在 onContextChange 中实时同步 theme、muted、reducedMotion 和 mode，给缺失的 config 配置设置默认值。若保留 Vite 构建，将 base 设为 './'。把资源打包到本地，全部使用相对路径，移除外链 CDN、字体、音效和根路径引用。
禁止设置 <meta name="referrer" content="no-referrer"> 或在同源资源标签上写 referrerpolicy="no-referrer"，以兼容 games.sitkin.top 的非空防盗链。

胜负提交包含 outcome，按照规则选填 score、answer、summary、durationMs 和 stats。每轮只提交一次，等待宿主回包并处理失败、超时与退场。由游戏处理冷却时声明 inGameCooldown: true，按 getRemainingCooldownMs() 显示倒计时并禁止重开。由宿主展示冷却时声明 inGameCooldown: false。锁定时保留退出按钮。标准答案、签票密钥和发布凭据均留在服务端或开发者环境变量。

把 index.html 和所有依赖文件交付成可发布目录，同时给出接入点。使用 Mock 和 starward-game dev-host 试玩验证，再运行 starward-game check 与 publish --dry-run。发布目录默认阈值为单文件 10 MB、总计 30 MB、最多 400 个文件。
```
