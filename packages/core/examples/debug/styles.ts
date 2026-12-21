/** The styles of the debug page, for a desktop and a phone of 390 px. */
const CSS = `
body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; margin: 0 16px; color: #1d2329; background: #fff; }
#demo-title { font-size: 22px; margin: 12px 0 4px; }
#demo-description { margin: 0 0 8px; color: #46505a; max-width: 900px; line-height: 1.45; }
.dbg-page { max-width: 1040px; }
.dbg-page p { line-height: 1.45; }
.dbg-box { border: 1px solid #d5dbe1; border-radius: 6px; padding: 10px 12px; margin: 10px 0; }
.dbg-box h2 { font-size: 17px; margin: 0 0 6px; }
.dbg-small { font-size: 13px; color: #555f69; overflow-wrap: anywhere; }
.dbg-privacy-lead { font-size: 14px; margin: 0 0 10px; }
.dbg-privacy-lists { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(280px, 100%), 1fr)); gap: 6px 32px; }
.dbg-box h3 { font-size: 15px; margin: 2px 0 6px; }
.dbg-privacy-list { list-style: none; margin: 0; padding: 0; }
.dbg-privacy-list li { display: grid; grid-template-columns: 22px 1fr; gap: 0 8px; align-items: start; font-size: 14px; line-height: 1.4; padding: 4px 0; overflow-wrap: anywhere; }
.dbg-mark { width: 20px; height: 20px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 800; }
.dbg-holds .dbg-mark { color: #0b5d1e; background: #d9f2df; }
.dbg-never .dbg-mark { color: #c62828; background: #fde0e0; font-size: 16px; line-height: 1; }
.dbg-note { display: block; font-size: 13px; color: #555f69; margin-top: 1px; }
.dbg-privacy-after { margin: 6px 0 0 30px; }
.dbg-privacy-more { margin-top: 12px; padding-top: 8px; border-top: 1px solid #e3e7eb; }
.dbg-privacy-more p { margin: 4px 0; }
.dbg-privacy-more strong { color: #1d2329; }
.dbg-all-passed { font-size: 18px; font-weight: 600; color: #0b5d1e; margin: 6px 0 10px; }
.dbg-option { display: flex; gap: 8px; align-items: flex-start; margin: 8px 0; font-size: 14px; }
.dbg-option input { margin-top: 3px; }
button { font-size: 15px; padding: 8px 14px; margin: 4px 8px 4px 0; border-radius: 5px; border: 1px solid #2f5fb3; background: #2f5fb3; color: #fff; cursor: pointer; }
button.dbg-secondary { background: #fff; color: #2f5fb3; }
button:disabled { opacity: 0.5; cursor: default; }
button.dbg-start, button.dbg-primary { display: block; width: 100%; max-width: 640px; font-size: 18px; font-weight: 600; padding: 16px 18px; margin: 10px 0; line-height: 1.35; text-align: left; }
button.dbg-start[hidden], button.dbg-primary[hidden] { display: none; }
.dbg-submit { margin: 4px 0 12px; max-width: 640px; }
.dbg-submit p { margin: 6px 0; }
.dbg-name { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; font-size: 14px; }
.dbg-name input { flex: 1 1 220px; font-size: 16px; padding: 7px 9px; border: 1px solid #b8c2cc; border-radius: 5px; min-width: 0; }
.dbg-sent { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; font-size: 17px; font-weight: 600; color: #0b5d1e; }
.dbg-sent button { margin: 0; }
.dbg-sent .dbg-small { font-weight: normal; }
.dbg-id { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 19px; letter-spacing: 0.04em; -webkit-user-select: all; user-select: all; }
.dbg-error { color: #8a1010; }
.dbg-banner { font-size: 14px; color: #123f8c; min-height: 20px; overflow-wrap: anywhere; }
.dbg-resume { font-size: 14px; color: #6b4e00; background: #fff6d6; border-radius: 5px; padding: 6px 10px; }
.dbg-list { width: 100%; border-collapse: collapse; font-size: 14px; }
.dbg-list th, .dbg-list td { text-align: left; vertical-align: top; padding: 5px 6px; border-bottom: 1px solid #e3e7eb; }
.dbg-list tr[hidden] { display: none; }
.dbg-list tr.dbg-group th { background: #f3f5f7; font-size: 13px; text-transform: uppercase; letter-spacing: 0.03em; color: #46505a; }
.dbg-list td.dbg-value { font-size: 13px; color: #33393f; overflow-wrap: anywhere; }
.dbg-list td.dbg-time { font-size: 12px; color: #6b747d; white-space: nowrap; text-align: right; }
.dbg-chip { display: inline-block; padding: 1px 7px; border-radius: 10px; font-size: 12px; font-weight: 600; white-space: nowrap; background: #eef1f4; color: #46505a; }
.dbg-chip.dbg-passed { background: #d9f2df; color: #0b5d1e; }
.dbg-chip.dbg-warning { background: #fff1cc; color: #6b4e00; }
.dbg-chip.dbg-failed { background: #fde0e0; color: #8a1010; }
.dbg-chip.dbg-running { background: #dde9ff; color: #123f8c; }
.dbg-chip.dbg-skipped { background: #eceff2; color: #5b646d; }
.dbg-chip.dbg-limit { background: #ffe4cc; color: #7a3500; }
.dbg-stage { display: flex; flex-wrap: wrap; gap: 6px; min-height: 40px; }
.dbg-pane { position: relative; width: min(220px, calc(50vw - 28px)); aspect-ratio: 1; background: #000; overflow: hidden; }
.dbg-pane-label { position: absolute; top: 4px; left: 6px; color: #fff; font-size: 12px; text-shadow: 0 0 3px #000; pointer-events: none; }
.dbg-frame { width: 100%; height: min(380px, 42vh); border: 1px solid #d5dbe1; border-radius: 4px; }
.dbg-frame-box { overflow: hidden; border: 1px solid #d5dbe1; border-radius: 4px; }
.dbg-frame.dbg-frame-tab { border: none; border-radius: 0; transform-origin: 0 0; }
.dbg-stage-box { position: sticky; bottom: 0; z-index: 2; background: #fff; box-shadow: 0 -2px 8px rgba(0, 0, 0, 0.12); }
.dbg-stage:empty { display: none; }
.dbg-now { margin: 0 0 6px; font-size: 14px; color: #123f8c; overflow-wrap: anywhere; }
.dbg-list tr { scroll-margin-bottom: 62vh; }
.dbg-buttons { display: flex; flex-wrap: wrap; }
.dbg-view-report summary { cursor: pointer; font-size: 14px; margin: 6px 0; color: #2f5fb3; }
#dbg-markdown { width: 100%; box-sizing: border-box; font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre; overflow: auto; }
@media (max-width: 700px) {
  .dbg-list tr { display: grid; grid-template-columns: 1fr auto; gap: 2px 8px; padding: 6px 0; border-bottom: 1px solid #e3e7eb; }
  .dbg-list tr.dbg-group { display: block; }
  .dbg-list td { border: none; padding: 0; }
  .dbg-list td.dbg-title { grid-column: 1; }
  .dbg-list td.dbg-status { grid-column: 2; grid-row: 1; }
  .dbg-list td.dbg-value { grid-column: 1 / span 2; }
  .dbg-list td.dbg-time { grid-column: 2; grid-row: 1; display: none; }
}
`;

export function addStyles(): void {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
}
