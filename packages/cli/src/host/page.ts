export function renderHostPage(initialUrl: string): string {
  const escaped = initialUrl.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Starward 宿主沙箱</title>
<style>
  :root{color-scheme:dark;font-family:system-ui,-apple-system,"PingFang SC",sans-serif;color:#e3edf5;background:#101722;--line:#344052;--ink:#aabbd0;--accent:#b4e7dc;--panel:#171f2d}
  *,*::after,*::before{box-sizing:border-box}[hidden]{display:none!important}body{margin:0}button,input,select,textarea{font:inherit}button{cursor:pointer}button:disabled{cursor:default;opacity:.5}
  input:not([type=checkbox]),select,textarea,button{color:inherit;background:#101722;border:1px solid var(--line);border-radius:7px;min-height:34px;padding:5px 9px;min-width:0}textarea{resize:vertical}button:hover{border-color:var(--accent)}:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
  header{border-bottom:1px solid var(--line);padding:24px clamp(16px,4vw,50px);display:flex;align-items:end;justify-content:space-between;gap:15px}h1,h2,p{margin:0}h1{font:600 clamp(22px,3vw,36px)/1.25 system-ui,sans-serif}h2{font-size:15px}p,output{color:var(--ink)}header p{font-size:13px;text-align:right}.workspace{max-width:1700px;margin:auto;padding:16px clamp(10px,3vw,40px) 32px}
  .load{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:10px;margin-bottom:16px}.load label{display:grid;gap:5px}.load button,.overlay button{background:var(--accent);border-color:var(--accent);color:#102720;font-weight:700}
  .grid{display:grid;grid-template-columns:222px minmax(400px,1fr) minmax(220px,300px);gap:14px;align-items:start}.tools,.logs{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:13px}.tools h2,.logs h2{margin-bottom:12px}
  label{font-size:13px;color:var(--ink)}.starward-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.starward-options label,.starward-config,.viewport{display:grid;gap:4px}.starward-options .starward-check{display:flex;align-items:center;white-space:nowrap}.starward-config{margin:10px 0}output{display:block;font-size:12px;color:#ffbfaa;margin:6px 0}.viewport{margin-bottom:12px}.state{border-top:1px solid var(--line);padding-top:10px;margin-top:10px;font-size:12px}.state p{margin:0 0 8px;overflow-wrap:anywhere}
  .stage{overflow:auto;min-width:0;display:grid;justify-items:safe center;background:#0b111b;border:1px solid var(--line);border-radius:12px;padding:9px}.screen{position:relative;width:390px;height:844px;isolation:isolate;background:#151e2e;border-radius:11px;overflow:hidden}.screen.desktop{width:100%;min-width:0;height:min(78vh,844px);min-height:480px}iframe{display:block;width:100%;height:100%;border:0;background:#101725}.escape{position:absolute;z-index:4;right:7px;top:5px;min-height:0;padding:2px 6px;font-size:11px;background:#111b2cbb;border-color:#b0ccd35c}.overlay{position:absolute;z-index:3;inset:0;display:grid;place-content:center;text-align:center;justify-items:center;gap:10px;padding:32px;background:radial-gradient(ellipse at 50% 25%,#263f52,#101725 70%)}.overlay h2{font-size:29px}.overlay button{margin-top:8px}
  dialog{max-width:calc(100vw - 32px);padding:20px;border:1px solid var(--line);border-radius:12px;background:var(--panel);color:inherit}dialog::backdrop{background:#07101cdd}dialog p{margin:8px 0 16px}.dialog-actions{display:flex;justify-content:end;gap:8px}
  .logs pre{overflow:auto;height: min(68vh,650px);min-height:240px;margin:0;background:#0f1620;border-radius:6px;padding:8px;white-space:pre-wrap;overflow-wrap:anywhere;font:11px/1.65 ui-monospace,monospace;color:#c8e8ea}
  @media(max-width:1000px){.grid{grid-template-columns:205px minmax(0,1fr)}.logs{grid-column:1/-1}.logs pre{height:245px}}
  @media(max-width:670px){header{align-items:start;flex-direction:column}header p{text-align:left}.grid{grid-template-columns:minmax(0,1fr)}.starward-options{grid-template-columns:repeat(2,minmax(0,1fr))}.screen:not(.desktop){justify-self:start}}
</style>
</head>
<body>
<header><h1>Starward 宿主沙箱</h1><p id="connection" role="status">等待载入游戏</p></header>
<main class="workspace">
  <form id="load-form" class="load">
    <label for="game-url">游戏地址<input id="game-url" type="url" required value="${escaped}" placeholder="http://127.0.0.1:5173/"></label>
    <button>载入游戏</button>
  </form>
  <div class="grid">
    <aside class="tools">
      <h2>宿主设置</h2>
      <label class="viewport">视口<select id="viewport"><option value="mobile">手机（390 × 844）</option><option value="desktop">桌面</option></select></label>
      <form id="settings" novalidate></form>
      <div class="state"><p id="game-state"></p><button id="reset" type="button">重置模拟状态</button></div>
    </aside>
    <section class="stage" aria-label="游戏预览">
      <div class="screen" id="screen">
        <button id="exit" class="escape" type="button" disabled>退出</button>
        <section id="overlay" class="overlay" role="status">
          <h2 id="overlay-title">等待游戏</h2>
          <p id="overlay-detail">输入 H5 地址后载入游戏。</p>
          <button id="reopen" type="button" hidden>返回游戏</button>
        </section>
      </div>
    </section>
    <aside class="logs"><h2>双向消息</h2><pre id="log" aria-label="消息日志" tabindex="0"></pre></aside>
  </div>
</main>
<dialog id="exit-dialog" aria-labelledby="exit-title" aria-describedby="exit-detail">
  <h2 id="exit-title">退出游戏？</h2>
  <p id="exit-detail">确认后将离开本轮游戏。</p>
  <div class="dialog-actions">
    <button id="exit-cancel" type="button" autofocus>继续游戏</button>
    <button id="exit-confirm" type="button">确认退出</button>
  </div>
</dialog>
<script type="module" src="/client.js"></script>
</body>
</html>`
}
