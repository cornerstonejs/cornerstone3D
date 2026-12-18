/** The styles of the check page and of a scenario. Wide and phone screens. */
const CSS = `
body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; margin: 0 12px; color: #1d2329; background: #fff; }
#demo-title { font-size: 22px; margin: 10px 0 4px; }
#demo-description { margin: 0 0 8px; color: #46505a; max-width: 900px; }
.rc-page { max-width: 1040px; }
.rc-page p { line-height: 1.45; }
.rc-box { border: 1px solid #d5dbe1; border-radius: 6px; padding: 10px 12px; margin: 10px 0; }
.rc-box h2 { font-size: 17px; margin: 0 0 6px; }
.rc-device { font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; white-space: pre-line; }
.rc-options label { display: inline-flex; gap: 6px; align-items: center; margin: 4px 18px 4px 0; }
.rc-table { width: 100%; border-collapse: collapse; font-size: 14px; }
.rc-table th, .rc-table td { text-align: left; vertical-align: top; padding: 6px 6px; border-bottom: 1px solid #e3e7eb; }
.rc-table td.rc-result { font-size: 13px; color: #33393f; overflow-wrap: anywhere; }
.rc-chip { display: inline-block; padding: 1px 7px; border-radius: 10px; font-size: 12px; font-weight: 600; white-space: nowrap; background: #eef1f4; }
.rc-chip.rc-rendered { background: #d9f2df; color: #0b5d1e; }
.rc-chip.rc-partial { background: #fff1cc; color: #6b4e00; }
.rc-chip.rc-failed, .rc-chip.rc-stopped { background: #fde0e0; color: #8a1010; }
.rc-chip.rc-running { background: #dde9ff; color: #123f8c; }
button { font-size: 15px; padding: 8px 14px; margin: 4px 8px 4px 0; border-radius: 5px; border: 1px solid #2f5fb3; background: #2f5fb3; color: #fff; cursor: pointer; }
button.rc-secondary { background: #fff; color: #2f5fb3; }
button:disabled { opacity: 0.5; cursor: default; }
.rc-small { font-size: 13px; color: #555f69; }
.rc-note, #rc-summary { overflow-wrap: anywhere; }
.rc-status { font-size: 14px; padding: 6px 0; color: #33393f; min-height: 20px; }
.rc-grid { display: grid; gap: 4px; grid-template-columns: repeat(var(--rc-columns), minmax(0, 1fr)); grid-template-rows: repeat(var(--rc-rows), minmax(0, 1fr)); height: calc(100vh - 150px); min-height: 360px; }
.rc-pane { position: relative; background: #000; min-height: 0; min-width: 0; overflow: hidden; }
.rc-pane-label { position: absolute; top: 4px; left: 6px; color: #fff; font-size: 12px; text-shadow: 0 0 3px #000, 0 0 2px #000; pointer-events: none; }
.rc-panel { margin: 10px 0 30px; max-width: 1040px; }
.rc-verdict { font-size: 16px; font-weight: 600; }
.rc-verdict.rc-rendered { color: #0b5d1e; }
.rc-verdict.rc-partial { color: #6b4e00; }
.rc-verdict.rc-failed, .rc-verdict.rc-stopped { color: #8a1010; }
.rc-pairs { display: flex; flex-wrap: wrap; gap: 10px; }
.rc-pairs figure { margin: 0; max-width: 420px; }
.rc-pairs img { width: 48%; max-width: 200px; margin-right: 2%; background: #000; }
.rc-pairs figcaption { font-size: 12px; color: #46505a; }
fieldset { border: 1px solid #d5dbe1; border-radius: 6px; margin: 12px 0; padding: 10px 12px; }
legend { font-weight: 600; padding: 0 4px; }
textarea { width: 100%; box-sizing: border-box; font: inherit; font-size: 15px; }
.rc-compare { overflow-x: auto; }
@media (max-width: 700px) {
  .rc-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: none; grid-auto-rows: 46vw; height: auto; min-height: 0; }
  .rc-pane { grid-row: auto !important; grid-column: auto !important; }
  .rc-table thead { display: none; }
  .rc-table tr { display: block; border-bottom: 1px solid #d5dbe1; padding: 6px 0; }
  .rc-table td { display: block; border: none; padding: 2px 0; }
}
`;

export function addStyles(): void {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
}
