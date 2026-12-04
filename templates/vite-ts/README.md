# Vite + TypeScript 小游戏模板

在仓库根目录运行 `pnpm install` 和 `pnpm build`，再运行 `pnpm --filter starward-vite-template dev`。直接打开地址可使用页面角落的「Starward Mock」，也可以把地址填入 `pnpm starward-game dev-host` 提供的宿主沙箱。

从 `src/main.ts` 开始接入游戏。按需读取 `context.config`。游戏的音效和动画应随 `muted` 和 `reducedMotion` 实时更新。交给宿主展示冷却时，将 `inGameCooldown` 改为 `false`。

在工作区内可复制模板、修改 `package.json` 的 `name`，并把新目录加入 `pnpm-workspace.yaml`。移到独立工程时，将 `workspace:*` 改为可取得的 SDK 版本，或先在本工作区构建并打包协议及 SDK，再在目标工程一起安装这两个包。

运行 `pnpm --filter starward-vite-template build` 后，用 `pnpm starward-game check templates/vite-ts/dist` 体检。保留 `vite.config.ts` 中的 `base: './'`，将构建产物连同所有资产整体发布。
