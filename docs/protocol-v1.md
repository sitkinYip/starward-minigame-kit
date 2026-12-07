# Starward Mini-Game 协议 v1

协议版本固定为整数 `1`。宿主负责创建会话、下发上下文与状态并裁决提交。游戏由 `@starward/game-sdk` 管理通信。本文用 TypeScript 类型表示消息，字段可以跨端序列化。

## 握手和载荷

| 步骤 | Web iframe | 鸿蒙 API 26 ArkWeb |
| --- | --- | --- |
| 1 | 宿主注册 iframe `load` 和 `window` 消息监听，设置游戏 URL。游戏 SDK 先监听窗口事件，再向父窗口发送 `starward:boot`。 | ArkTS 以空 `src` 初始化 Web 组件，在 `onControllerAttached` 后通过 `loadUrl` 带上 `Referer` 加载可信游戏 URL。H5 SDK 加载时监听 `window` 的 `message`。原生宿主通过 `onPageEnd` 推进握手。 |
| 2 | 宿主在 `load` 或收到 `starward:boot` 后创建 `MessageChannel`，保留 `port1`。从 `boot` 发起时，必须同时校验 `event.origin` 是配置的游戏源站、`event.source` 是当前 iframe 的 `contentWindow`。 | ArkTS 调用 `controller.createWebMessagePorts()`，保留第一个端口，通过 `onMessageEvent` 注册接收回调。 |
| 3 | 调用 `iframe.contentWindow.postMessage(connect, gameOrigin, [port2])` 转移端口。SDK 只接收来自直接父窗口的连接。 | 调用 `controller.postMessage(JSON.stringify(connect), [ports[1]], gameOrigin)`，按可信游戏源站限定投递。H5 从 `event.ports[0]` 取得标准端口。 |
| 4 | 宿主通过保留端口发送结构化对象 `host:init`。游戏校验 `sessionId` 一致后接收，并按该标识去重。 | 原生端通过 `postMessageEvent(JSON.stringify(init))` 发送 `host:init`。后续双向消息均为 JSON 字符串，接收后解析并校验。 |
| 5 | SDK 顺序发送积压的 `ready`、事件及退出通知。`ready()` 在上下文就绪时完成。后续全部业务消息走端口。 | 解析 `game:ready` 获取能力声明。原生端保留同样的上下文更新、状态更新和请求关联规则。 |

`games.sitkin.top` 启用非空防盗链后，鸿蒙原生端禁止仅通过 `Web({ src: gameUrl })` 加载。用 `Web({ src: '', controller })` 初始化，在 `onControllerAttached` 后调用 `controller.loadUrl(gameUrl, [{ headerKey: 'Referer', headerValue: 'https://sitkin.top/' }])`。首个请求使用主站 Referer，页面加载后同源子资源请求自动携带 `https://games.sitkin.top/...` 的页面地址作为 Referer。

```ts
type Boot = { type: 'starward:boot'; protocolVersion: 1 }
type Connect = { type: 'starward:connect'; protocolVersion: 1; sessionId: string }
```

`boot` 只表示监听器已就绪，载荷无业务数据。`load` 和 `boot` 有可能都到达。宿主可在同一会话下发送候选端口，接受第一个合法游戏消息所在的端口并关闭其余端口。`host:init` 须在 `game:ready` 前独立投递。宿主在会话结束、页面重载或导航后关闭旧端口，游戏按 `sessionId` 检查初始化并忽略重复连接。游戏端请求 ID 在当前会话内唯一，宿主应按会话及对应端口关联回包。

Web 用结构化对象，跨端应用数据建议始终采用 JSON 可表示的值，方便 ArkWeb 序列化。ArkTS 应确认页面地址仍属于可信源站，并在导航结束或重载后重新建立端口。API 调用及接收顺序可对照华为的官方资料。 [ArkWeb 数据通道](https://developer.huawei.com/consumer/en/doc/harmonyos-guides-V5/web-app-page-data-channel-V5/) · [ArkWeb 控制器](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/arkts-apis-webview-webviewcontroller/) · [原生端口](https://developer.huawei.com/consumer/cn/doc/harmonyOS-references/arkts-apis-webview-webmessageport/)

## 上下文和状态

```ts
type Mode = 'play' | 'replay' | 'preview'
type Theme = 'light' | 'dark'
type JudgeMode = 'result' | 'score' | 'answer'
type SafeArea = { top: number; right: number; bottom: number; left: number }
type HostRules = { hasPenalty: boolean; judgeMode: JudgeMode; minScore?: number }
type HostState = {
  wrongCount: number
  cooldownUntil: string | null
  locked: boolean
  serverTime: string
}
type HostContext = {
  protocolVersion: 1
  sessionId: string
  mode: Mode
  theme: Theme
  muted: boolean
  reducedMotion: boolean
  safeArea: SafeArea
  config: Record<string, unknown>
  rules: HostRules
  state: HostState
  jsapi?: JsapiManifest
}
type ContextUpdate = Partial<Pick<HostContext, 'theme' | 'muted' | 'reducedMotion' | 'safeArea' | 'mode' | 'config'>>
```

| 字段 | 含义 |
| --- | --- |
| `sessionId` | 宿主分配的非空会话标识，和端口绑定。 |
| `mode` | `play` 为正式游玩，`replay` 为重玩，`preview` 为预览。正式记分权限由后端决定。 |
| `theme`、`muted`、`reducedMotion` | 实时切换视觉主题、音效和动效。 |
| `safeArea` | 屏幕四边的非负 CSS 像素，避免游戏控件被系统界面遮挡。 |
| `config` | 游戏自定义配置。更新时整个对象替换，游戏为缺失字段使用默认值。 |
| `jsapi` | 当前会话的 JSAPI 能力清单，只随 `host:init` 下发。 |
| `hasPenalty`、`judgeMode`、`minScore` | 惩罚开关、判题依据和可选及格分。规则随初始化下发。沙箱实时改变模拟判题时，游戏只有重新载入才会收到新的 `rules`。 |
| `wrongCount` | 服务端记录的错误次数，为非负整数。 |
| `cooldownUntil`、`serverTime` | 带时区的 ISO 8601 字符串。无冷却时 `cooldownUntil` 为 `null`。 |
| `locked` | 会话被锁定。宿主通过后续状态消息决定是否解锁。 |

## 游戏上行消息

```ts
type SubmitPayload = {
  outcome: 'passed' | 'failed'
  score?: number
  answer?: string
  summary?: string
  durationMs?: number
  stats?: Record<string, number | string>
}
type GameToHostMessage =
  | { type: 'game:ready'; payload: { capabilities: { inGameCooldown: boolean; inGameRetry: boolean; customExit?: boolean } } }
  | { type: 'game:submit'; requestId: string; payload: SubmitPayload }
  | { type: 'game:exit'; payload: { reason?: 'user_cancel' | 'completed' | 'error'; message?: string } }
  | { type: 'game:event'; payload: { name: string; payload?: Record<string, unknown> } }
  | JsapiRequest
```

- `game:ready` 声明游戏是否能展示内部冷却、主动重试和自绘退出按钮。SDK 补齐缺省能力为 `false`，首次 `ready()` 的声明在当前页面内生效。根据宿主配置决定能力的游戏，可以先监听初次 `onContextChange` 再调用 `ready()`。
- `game:submit` 报告本轮胜负、可选分数或答案。`durationMs` 为本轮毫秒数，`summary` 为展示摘要，`stats` 为简单统计。宿主结合规则裁决。
- `game:exit` 表达退场意图。宿主可关闭容器并显示退场状态。
- `game:event` 记录观察事件，例如 `round_started`。`name` 使用稳定的事件名，`payload` 可附带结构化数据。

## 宿主下行消息

```ts
type SubmitAck = HostState & {
  result: 'correct' | 'incorrect' | 'already_completed' | 'rejected'
  reason?: string
  hostWillClose: boolean
}
type HostToGameMessage =
  | { type: 'host:init'; payload: HostContext }
  | { type: 'host:contextUpdate'; payload: ContextUpdate }
  | { type: 'host:stateUpdate'; payload: HostState }
  | { type: 'host:response'; requestId: string; ok: boolean; data?: SubmitAck; error?: { code: string; message: string } }
  | JsapiResponse
```

- `host:init` 在端口建立后发送一次全量快照。
- `host:contextUpdate` 更新主题、静音、动效、安全区、模式或游戏配置。
- `host:stateUpdate` 同步完整惩罚状态。允许主动推送，例如宿主解锁后通知游戏。
- `host:response` 复用 `game:submit` 的 `requestId`。`ok: true` 时通过 `data` 返回业务裁决，`result` 可为答错、已通关或拒绝。`ok: false` 表示处理失败，可带 `code` 与可读 `message`。`hostWillClose` 提示游戏等待宿主退场。

## JSAPI 扩展桥接

游戏通过 `StarwardGame.jsapi` 调用宿主方法。宿主在 `host:init.jsapi` 中宣告当前会话已注册的方法，清单版本为整数 `1`。旧宿主可省略整个清单，宿主也可以用空方法列表明确表示没有方法可用。清单仅在初始化时生效，`host:contextUpdate` 禁止携带 `jsapi`。游戏可以在初始化后调用 `canIUse(method)` 或 `listSupportedMethods()` 查询当前宿主的声明。

```ts
type JsapiManifest = { version: 1; methods: string[] }
type JsapiRequest = {
  type: 'game:jsapi'
  requestId: string
  payload: { method: string; params?: Record<string, unknown> }
}
type JsapiResponse = {
  type: 'host:jsapiResponse'
  requestId: string
  data?: Record<string, unknown>
} & (
  | { ok: true; error?: never }
  | { ok: false; error: { code: JsapiErrorCode; message: string } }
)
```

方法名最多 80 个字符，匹配 `/^[a-z][a-z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/`。请求和响应的 `requestId` 为非空白字符串，最多 100 个字符，宿主按原值回传。请求参数和响应数据使用普通对象，方法定义可以进一步约束字段。SDK 用独立的请求表处理并发 JSAPI 调用。回包可以乱序到达，`host:jsapiResponse` 与结算的 `host:response` 分别关联各自请求。会话切换后，旧请求均以 `SESSION_CHANGED` 结束。

| 标准错误码 `JsapiErrorCode` | 含义 |
| --- | --- |
| `METHOD_NOT_FOUND` | 宿主未注册请求的方法。 |
| `INVALID_PARAMS` | 参数不符合方法约定。 |
| `NOT_READY` | 当前连接或宿主状态尚不可用。 |
| `DISALLOWED` | 当前会话策略不允许执行此方法。 |
| `INTERNAL_ERROR` | 请求发送失败或宿主处理异常。 |
| `UNSUPPORTED_JSAPI` | 当前宿主清单未声明该方法。 |
| `JSAPI_TIMEOUT` | SDK 在默认 15 秒内未收到回包。 |
| `SESSION_CHANGED` | 请求完成前宿主已切换会话。 |
| `INVALID_RESPONSE` | 回包格式或结果不符合方法约定。 |

### 自绘退出与 `ui.requestExit`

- 游戏提供始终可达的自绘退出按钮时，在首次 `ready({ capabilities: { customExit: true } })` 声明接管。线上的 `inGameCooldown`、`inGameRetry` 必须是布尔值，`customExit` 可省略并按 `false` 处理，传入非布尔值会使整条声明无效。
- 宿主仅在当前会话收到合法的 `game:ready` 且 `customExit === true` 时隐藏自己的退出按钮。同一会话的后续声明不切换显隐。握手等待、重载和退场等非 ready 状态，宿主强制恢复并显示保底退出按钮。
- 自绘关闭按钮固定调用 `StarwardGame.jsapi.ui.requestExit()`。薄别名 `StarwardGame.requestExit()` 走同一流程。该方法不接受参数，协议层允许省略 `params` 或传空对象 `{}`。宿主拒绝 `skipConfirm` 等额外字段。
- `play` 模式由宿主展示确认退出 UI，回包为 `{ outcome: 'confirm_shown' }`。该结果表示确认界面已打开，玩家仍可继续游戏或确认退场。`replay` 和 `preview` 模式可直接退场，回包为 `{ outcome: 'closed' }`。
- 当且仅当已连接的旧宿主省略 `host:init.jsapi`，退出便捷方法发送 `game:event`，载荷为 `{ name: 'exit_requested' }`，并返回 `{ outcome: 'delegated' }`。支持该旧事件的宿主应执行同一确认流程。清单存在但未声明退出方法时，SDK 返回 `UNSUPPORTED_JSAPI`。既有 `exit(reason, message)` 仍发送 `game:exit`。

## 冷却、锁定与能力协商

| 当前事件 | 游戏内冷却能力 | 宿主行为 | 游戏行为 |
| --- | --- | --- | --- |
| 提交错误且无惩罚 | 任意 | 回包 `incorrect`，递增 `wrongCount` | 按自身重试逻辑继续 |
| 提交错误并触发冷却 | `true` | 回包并更新状态，`hostWillClose: false` | 用 SDK 计算剩余时间，禁止重开或提交，冷却结束后恢复 |
| 提交错误并触发冷却 | `false` 或未声明 | 回包，`hostWillClose: true`，退场后由宿主提供倒计时 | 等待宿主退场 |
| 达到锁定条件 | 任意 | 回包或推送 `locked: true`，拒绝后续提交 | 禁止重开和提交，保留退出入口 |
| 冷却到期或宿主解除限制 | 任意 | 允许符合规则的请求，必要时推送最新状态 | 冷却到期后恢复游玩，处于锁定时等待解锁消息 |
| 通关或已通关 | 任意 | 回包 `correct` 或 `already_completed`，按宿主策略结算 | 根据 `hostWillClose` 配合退场 |

`inGameRetry` 说明游戏是否提供重试入口。SDK 按 `serverTime - Date.now()` 校时，`getRemainingCooldownMs()` 每次现算。锁定或冷却期间的 `submit()` 直接返回 `rejected`，原因分别是 `LOCKED` 或 `COOLING_DOWN`。并行提交、连接前提交、处理失败或 15 秒无回包时，Promise 拒绝并提供错误码。响应和状态推送均可更新本地快照。

## 后端判题边界

| 层级 | 推荐方案 |
| --- | --- |
| L1 · 签票与阈值 | 由后端签发短期会话票据，绑定用户、关卡、游戏版本和开始时间。结算时校验签名、时效与防重放约束，用后端观测时长校验最短耗时。`result` 使用胜负声明作为信号，`score` 可校验分数阈值和合理上下界。由后端原子地写入通关、答错次数与冷却。 |
| L2 · 机关答案 | 用 `answer` 提交解谜所得答案，后端根据关卡和版本从 `game_answer_keys` 读取标准答案并判定。保留 L1 的会话保护与限次规则，避免把标准答案放在可下发的 `config` 或公开配置文件里。 |

前端数据可以被篡改。将成绩、时长、事件与能力声明视为输入，按服务端状态判定奖励、冷却和锁定。重玩或预览的奖励权限应与正式游玩分开配置。

## 域名和发布清单

小游戏从独立 HTTPS 源站 `https://games.sitkin.top` 加载，宿主业务凭据及应用存储保留在各自受信源站。Web 宿主通过 `<iframe sandbox="allow-scripts allow-same-origin allow-pointer-lock" referrerpolicy="strict-origin-when-cross-origin">` 嵌入，按精确游戏源站转移端口。宿主和游戏源站须不同，接入任意同源网页会削弱 iframe 的沙箱边界。

非空防盗链拒绝空 Referer，白名单放行 `https://sitkin.top`、`https://*.sitkin.top`、`https://sitkin.cn`、`https://*.sitkin.cn` 和本地开发的 `http://local.sitkin.top`（含 `5173`、`5174`、`4321` 端口）。本地调试线上游戏时，在 hosts 中配置 `127.0.0.1 local.sitkin.top`，并通过 `http://local.sitkin.top:<port>` 打开宿主。小游戏 HTML 禁止设置全页 `no-referrer` 或 `never` 策略，同源资源标签也禁止设置 `referrerpolicy="no-referrer"`。

对象路径为 `minigames/<slug>/<shortHash>/index.html`，`slug` 匹配 `/^[a-z0-9][a-z0-9-]{1,47}$/`。按规范化 POSIX 相对路径排序，将每个 UTF-8 `path`、一个 NUL 字节及该文件内容的 64 位小写 SHA-256 十六进制串依次汇入 SHA-256，取前 10 个小写十六进制字符。ZIP 顶层包裹目录及系统元数据不计入哈希。静态资产缓存一年，入口和清单缓存 300 秒。

```ts
type StarwardGameManifest = {
  schemaVersion: 1
  slug: string
  versionHash: string
  entry: 'index.html'
  protocolVersion: 1
  fileCount: number
  totalBytes: number
  createdAt: string
  publicUrl: string
  manifestUrl: string
  files: Array<{ path: string; size: number; contentType: string; sha256: string }>
}
```

`fileCount`、`totalBytes` 和 `files` 统计游戏产物。`createdAt` 是生成清单时的 UTC 时间。先上传资源和入口，再写 `starward-game.json`。用 `HeadObject` 检查清单来判定发布是否完成。游戏更新生成新内容哈希，旧路径仍可重放。

`starward-game list` 以该清单为 OSS 发布记录，检查清单内的 `slug` 和 `versionHash` 与对象路径一致。`publish --register` 以清单的 `publicUrl` 和 `createdAt` 分别作为后台登记的入口 URL 和发布时间。`sync-catalog` 按每个游戏的发布时间从旧到新登记，有效清单中最新版本设为推荐版本。命令和权限说明见 [开发套件使用指南](../README.md#巡检-oss-已发布版本)。
