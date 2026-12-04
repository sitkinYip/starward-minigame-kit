# 纯 HTML 游戏接入示例

在仓库根目录运行 `pnpm install` 和 `pnpm build`。把 `packages/sdk/dist/starward-game-sdk.min.js` 复制到待发布游戏的 `index.html` 旁边。运行 `cp packages/sdk/dist/starward-game-sdk.min.js templates/vanilla-patch/` 可准备本示例。

接入已有游戏只需要三个接触点。在游戏脚本之前引入 SDK，在初始化时声明就绪，在既有胜负回调里提交本轮结果。

```html
<script src="./starward-game-sdk.min.js"></script>
<script type="module">
  const context = await window.StarwardGame.ready();
  async function onGameFinished(outcome, score) { return window.StarwardGame.submit({ outcome, score }); }
</script>
```

本例 `game.js` 还演示了宿主主题、安全区、冷却状态、锁定与退出。原游戏有音频或动画时，通过 `onContextChange` 监听 `muted` 和 `reducedMotion` 并应用到现有逻辑。使用 HTTP 静态服务预览目录，在站外单独打开时可展开「Starward Mock」。

保留 viewport 声明和相对资源路径。准备好后运行 `pnpm starward-game check templates/vanilla-patch`，再按根目录 README 的发布步骤操作。
