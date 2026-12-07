# 赴星之约 H5 小游戏开发套件

用同一套 v1 协议连接 Web iframe 和鸿蒙 ArkWeb。游戏可以独立调试、接入本地宿主沙箱，再发布到 `games.sitkin.top` 上的版本目录。

## 快速上手

安装 Node.js 24 和 pnpm 10.28.2，再从仓库根目录启动示例。

```sh
pnpm install
pnpm typecheck
pnpm build
pnpm test
pnpm --filter @starward/star-pulse dev --host 127.0.0.1
```

打开 Vite 给出的地址玩《星轨共鸣》。跟随亮起的星辰，用鼠标、触摸或数字键 1–8 捕获。默认 20 秒内达到 300 分。页面角落的「Starward Mock」可以切换主题、编辑游戏配置、改变判题和惩罚规则，并查看事件。加上 `?starwardMock=0` 可关闭模拟宿主，加上 `?starwardMock=1` 可在没有真实连接的 iframe 内启用它。

从另一个终端启动宿主沙箱。

```sh
pnpm starward-game dev-host --port 4321 --url http://127.0.0.1:5173/
```

打开 `http://127.0.0.1:4321`。选择「失败冷却 10 秒」，在游戏配置中应用 `{"durationSec":3,"targetScore":300,"inGameCooldown":false}`，再重新载入游戏。让倒计时归零即可观察宿主退场和冷却遮罩。将 `inGameCooldown` 改为 `true` 并重新载入，可观察游戏按钮显示冷却。可在消息日志中核对 `game:ready`、`game:submit`、回包和状态更新。配置里的 `secretCode` 仅用于模拟答案判题，默认值为 `STAR-PULSE-V1`。

用 `dev-host` 调试 `games.sitkin.top` 上的线上包时，在 hosts 中配置 `127.0.0.1 local.sitkin.top`，再访问 `http://local.sitkin.top:4321` 打开宿主。

## 开发自己的游戏

- 新项目从 [Vite + TypeScript 模板](templates/vite-ts/README.md) 开始。保留 `base: './'`、移动 viewport 和相对资产路径。
- 已有 H5 从 [纯 HTML 改造示例](templates/vanilla-patch/README.md) 开始。把单文件 SDK 放在游戏入口旁边，通过 `window.StarwardGame` 对接。
- [协议 v1](docs/protocol-v1.md) 定义消息、能力协商和服务端边界。[AI 开发提示词](docs/ai-game-prompt.md) 提供两个可直接复制的模板。

## 打包、体检和发布预演

```sh
pnpm build:demo
pnpm zip:demo
pnpm starward-game check examples/star-pulse/dist
pnpm starward-game check examples/star-pulse/dist.zip --json
pnpm starward-game publish examples/star-pulse/dist --slug star-pulse --dry-run
pnpm starward-game publish examples/star-pulse/dist.zip --slug star-pulse --dry-run
```

`check` 默认限制单文件 10 MB、总计 30 MB、文件数 400，可用 `--max-file-mb`、`--max-total-mb` 和 `--max-files` 调整体检。ZIP 只有一层统一包裹目录时，CLI 会剥离该层后检查 `index.html`。体检错误阻断发布，警告可作为兼容性排查线索。预演打印哈希、对象键、HTTP 头和两个公网链接，全程离线。

## 发布到 `games.sitkin.top`

通过环境变量提供最小权限的 `OSS_ACCESS_KEY_ID` 和 `OSS_ACCESS_KEY_SECRET`，或把 `.env.example` 复制为 `.env.local` 后在本地填入。发布、巡检和同步均可传入 `--env-file <路径>`，优先级从高到低为 CLI 参数、进程环境变量、环境变量文件、默认值。

```sh
pnpm starward-game publish examples/star-pulse/dist --slug star-pulse
```

默认目标是河源 `oss-cn-heyuan` 的 `sitkin-games` Bucket，发布到 `minigames/<slug>/<shortHash>/`。使用 `--region`、`--bucket`、`--origin`、`--prefix` 可覆盖默认值。发布先查询版本清单，已存在则直接复用。新版本依次写入静态资源、入口 `index.html`、作为完成标记的 `starward-game.json`。失败后可重试同一内容。需要按原顺序重传同一版本时可用 `--force`。上传产物需要 `HeadObject` 和 `PutObject`。

`games.sitkin.top` 开启非空防盗链后，从浏览器地址栏直接打开游戏 URL 会返回 403。用 `curl -I` 检查线上响应头时需加 `-e https://sitkin.top/`。

## 巡检 OSS 已发布版本

```sh
pnpm starward-game list
pnpm starward-game list --slug star-pulse --json
```

`list` 扫描发布前缀下的 `starward-game.json`，按游戏标识升序展示，组内最新版本在前。输出含版本哈希、发布时间、文件数、体积和入口 URL。`--json` 输出 `releases` 和 `warnings`，其中 `warnings` 提供损坏清单的对象键和原因。巡检和历史同步需要对应前缀的 `oss:ListObjects` 和 `oss:GetObject` 权限。

## 登记到小游戏管理后台

在 `.env.local` 或进程环境变量中配置 `STARWARD_ADMIN_ACCOUNT` 和 `STARWARD_ADMIN_PASSWORD`。账号也可用 `--admin-account` 指定。后台源站默认为 `https://api.sitkin.top`，可用 `STARWARD_ADMIN_API_URL` 或 `--api-url` 覆盖。

```sh
pnpm starward-game publish examples/star-pulse/dist --slug star-pulse --register --name '星轨共鸣' --notes '更新关卡' --dry-run
pnpm starward-game publish examples/star-pulse/dist --slug star-pulse --register --name '星轨共鸣'
```

`publish --register --dry-run` 离线显示后台接口和登记参数。正式发布后，登记默认将该版本设为推荐版本，使用 `--no-latest` 可保留现有推荐版本。若 OSS 已有同一版本，CLI 读取原清单补登记，这一步需要 `oss:GetObject` 权限。登记失败后可用同一产物再次执行 `publish --register`。

## 批量同步历史版本

```sh
pnpm starward-game sync-catalog --dry-run --json
pnpm starward-game sync-catalog --slug star-pulse
```

`sync-catalog` 按游戏从旧到新登记有效清单，每个游戏仅把时间最新的一条设为推荐版本。`--slug` 限定游戏。`--dry-run` 只读取 OSS 并显示登记顺序及推荐版本标记。单条登记失败时，输出包含该条错误，命令以非零状态退出。`--json` 输出预演状态 `dryRun`、版本 `releases` 和清单告警 `warnings`。

## 仓库结构

| 目录 | 用途 |
| --- | --- |
| `packages/protocol` | 消息类型、运行时校验、服务端校时和发布清单格式 |
| `packages/sdk` | 游戏 API、ESM 与单文件 SDK、独立 Mock 宿主 |
| `packages/cli` | 构建体检、OSS 发布与巡检、后台登记、iframe 宿主沙箱 |
| `examples/star-pulse` | 可游玩的《星轨共鸣》，演示 Web Audio、主题、冷却和锁定 |
| `templates` | Vite 工程与纯 HTML 游戏接入示例 |
