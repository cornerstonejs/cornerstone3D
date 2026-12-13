const pane = (id: string, name: string) => `
<section>
  <header><strong>${name}</strong> <span>Group <output data-id="${id}-value"></output> / 20</span></header>
  <div class="image" data-id="${id}"></div>
  <input type="range" data-id="${id}-group" aria-label="${name} dimension group" min="1" max="20">
  <footer>
    <span>Lengths on slice <b data-id="${id}-count">0</b></span>
    <button data-id="${id}-eye">Hide mask</button>
  </footer>
</section>`;

export const controls = `
<style>
  .comparison { --mint:#4de5c4; color:#eff7fa; font:14px/1.4 system-ui; max-width:980px; margin:12px auto; background:#101922; padding:18px; border-radius:12px }
  .comparison .actions, .comparison header, .comparison footer { display:flex; flex-wrap:wrap; gap:8px; align-items:center }
  .comparison header,.comparison footer { padding:10px 14px; justify-content:space-between; color:#b7c9d9 }
  .comparison b,.comparison output { color:var(--mint); margin-left:5px; font-weight:600; font-variant-numeric:tabular-nums }
  .comparison strong { color:#eff7fa; font-size:16px }
  .comparison button { background:#243848; padding:7px 12px; color:#eff7fa; font:inherit; line-height:1.25; border:1px solid #3f5264; border-radius:7px; cursor:pointer }
  .comparison button:disabled { opacity:.47; cursor:auto }
  .comparison button:hover:enabled { border-color:var(--mint) }
  .comparison button[aria-pressed=true], .comparison [data-id=accept]:enabled { background:var(--mint); color:#092921; border-color:transparent; font-weight:600 }
  .comparison label { margin:0 6px; display:flex; align-items:center; gap:6px }
  .comparison input { accent-color:var(--mint); cursor:pointer }
  .comparison .panes { display:grid; gap:16px; grid-template-columns:repeat(auto-fit,minmax(min(100%,285px),1fr)); margin:16px 0 }
  .comparison section { background:#192633; border:1px solid #2a3c4e; border-radius:9px; min-width:0 }
  .comparison .image { aspect-ratio:1; background:black; width:100%; position:relative; touch-action:none }
  .comparison input[type=range] { display:block; width:calc(100% - 28px); margin:14px 14px 0 }
  .comparison [role=status] { margin-left:auto; color:var(--mint); padding:5px }
</style>
<div class="comparison">
  <div class="actions">
    <button data-id="length">Length</button>
    <button data-id="brush">Brush</button>
    <button data-id="undo">Undo</button>
    <button data-id="redo">Redo</button>
    <label><input data-id="share" type="checkbox"> Show lengths across phases</label>
  </div>
  <div class="panes">${pane('left', 'Left')}${pane('right', 'Right')}</div>
  <div class="actions">
    <button data-id="accept">Accept</button>
    <button data-id="reject">Discard</button>
    <button data-id="lock">Lock segment</button>
    <label><input data-id="read-only" type="checkbox"> Read-only segment</label>
    <span role="status" data-id="status"></span>
  </div>
</div>`;
