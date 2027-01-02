    // --------------------------------------------------------------- visuals --
    const CSS = `
.dshu-page {
      --dshu-fg: var(--dsw-alias-label-primary, #f1f2f4);
      --dshu-fg-2: #c9ccd3;
      --dshu-dim: #8b919e;
      --dshu-faint: #666c79;
      --dshu-accent: #6574ff;
      --dshu-accent-hi: #8492ff;
      --dshu-accent-text: #b8c3ff;
      --dshu-good: #3ecf84;
      --dshu-good-text: #6ee7a0;
      --dshu-bad: #f87171;
      --dshu-warn: #f5a524;
      --dshu-warn-text: #fbbf5c;
      --dshu-card: #1b1d22;
      --dshu-card-2: #202329;
      --dshu-detail: #22252c;
      --dshu-sheet: #1c1f25;
      --dshu-line: rgba(255, 255, 255, 0.075);
      --dshu-line-2: rgba(255, 255, 255, 0.13);
      --dshu-hover: rgba(255, 255, 255, 0.026);
      --dshu-open: rgba(101, 116, 255, 0.07);
      --dshu-bg: radial-gradient(ellipse 70% 330px at 16% 0%, rgba(85, 100, 255, 0.11), transparent 72%), #151619;
      color: var(--dshu-fg);
      color-scheme: dark;
      box-sizing: border-box;
      width: 100%;
      max-width: 1120px;
      margin: 0 auto;
      padding: 30px 44px 34px;
      position: relative;
      font-family: inherit;
      font-size: 13px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    .dshu-page[data-scheme='light'] {
      --dshu-fg: #1b2029;
      --dshu-fg-2: #3d4654;
      --dshu-dim: #697386;
      --dshu-faint: #8b94a5;
      --dshu-accent: #5566f2;
      --dshu-accent-hi: #4354e6;
      --dshu-accent-text: #3447cc;
      --dshu-good: #17a35a;
      --dshu-good-text: #15803d;
      --dshu-bad: #dc2626;
      --dshu-warn: #d98513;
      --dshu-warn-text: #b45309;
      --dshu-card: #ffffff;
      --dshu-card-2: #f5f7fb;
      --dshu-detail: #f4f6fa;
      --dshu-sheet: #ffffff;
      --dshu-line: rgba(15, 23, 42, 0.085);
      --dshu-line-2: rgba(15, 23, 42, 0.15);
      --dshu-hover: rgba(15, 23, 42, 0.025);
      --dshu-open: rgba(85, 102, 242, 0.06);
      --dshu-bg: radial-gradient(ellipse 70% 330px at 16% 0%, rgba(85, 102, 242, 0.1), transparent 72%), #f2f4f8;
      color-scheme: light;
    }
    .dshu-page *, .dshu-page *::before, .dshu-page *::after { box-sizing: border-box; }
    .dshu-page button, .dshu-page select, .dshu-page textarea, .dshu-page input { font: inherit; }
    .dshu-page button { cursor: pointer; }
    .dshu-page button:disabled { cursor: default; opacity: 0.45; }
    .dshu-page button:focus-visible, .dshu-page select:focus-visible, .dshu-page textarea:focus-visible {
      outline: 2px solid var(--dshu-accent-hi);
      outline-offset: 2px;
    }
    .dshu-page[hidden], .dshu-page [hidden] { display: none !important; }
    .dsu-shell { background: var(--dshu-bg); border-radius: 18px; padding: 2px 0 4px; }

    /* ------------------------------------------------------------- header */
    .dsu-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; }
    .dsu-head-left { display: flex; align-items: flex-start; gap: 13px; min-width: 0; }
    .dsu-mark { flex: none; width: 34px; height: 34px; display: grid; place-items: center; color: var(--dshu-fg); margin-top: 1px; }
    .dsu-mark svg { width: 31px; height: 31px; display: block; }
    .dsu-h1 { margin: 0; font-size: 31px; line-height: 1.2; font-weight: 760; letter-spacing: 0.01em; color: var(--dshu-fg); }
    .dsu-sub { margin: 5px 0 0; font-size: 12.5px; color: var(--dshu-dim); line-height: 1.5; }
    .dsu-head-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; min-height: 34px; }
    .dsu-last { font-size: 11.5px; color: var(--dshu-dim); margin-right: 5px; white-space: nowrap; }
    .dsu-btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      height: 32px; padding: 0 12px; border-radius: 10px; white-space: nowrap;
      border: 1px solid var(--dshu-line-2); background: rgba(255, 255, 255, 0.045); color: var(--dshu-fg);
      font-size: 12.5px; font-weight: 560; line-height: 1; transition: background 0.14s, border-color 0.14s, color 0.14s, transform 0.14s;
    }
    .dshu-page[data-scheme='light'] .dsu-btn { background: #ffffff; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04); }
    .dsu-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.085); border-color: rgba(255, 255, 255, 0.2); }
    .dshu-page[data-scheme='light'] .dsu-btn:hover:not(:disabled) { background: #f6f8fc; border-color: rgba(15, 23, 42, 0.2); }
    .dsu-btn:active:not(:disabled) { transform: translateY(1px); }
    .dsu-btn svg { width: 14px; height: 14px; flex: none; }
    .dsu-btn-accent { background: var(--dshu-accent); border-color: transparent; color: #ffffff; font-weight: 640; box-shadow: 0 5px 16px rgba(74, 91, 240, 0.26); }
    .dsu-btn-accent:hover:not(:disabled) { background: var(--dshu-accent-hi); border-color: transparent; }
    .dshu-page[data-scheme='light'] .dsu-btn-accent { background: var(--dshu-accent); color: #ffffff; }
    .dsu-btn-soft { background: rgba(255, 255, 255, 0.05); }
    .dsu-btn-danger { color: #ffb1b1; border-color: rgba(248, 113, 113, 0.36); background: rgba(248, 113, 113, 0.08); }
    .dshu-page[data-scheme='light'] .dsu-btn-danger { color: #b91c1c; background: #fff5f5; box-shadow: none; }
    .dsu-btn-danger[aria-pressed='true'] { background: rgba(248, 113, 113, 0.2); color: #ffd0d0; }
    .dsu-btn-up { height: 28px; padding: 0 11px; color: var(--dshu-accent-text); border-color: rgba(101, 116, 255, 0.44); background: rgba(101, 116, 255, 0.15); border-radius: 8px; font-size: 12px; font-weight: 620; }
    .dsu-btn-up:hover:not(:disabled) { background: rgba(101, 116, 255, 0.26); border-color: rgba(132, 146, 255, 0.7); }
    .dshu-page[data-scheme='light'] .dsu-btn-up { background: #eef1ff; color: #3447cc; box-shadow: none; }
    .dsu-btn-repair { height: 28px; padding: 0 11px; color: var(--dshu-warn-text); border-color: rgba(245, 165, 36, 0.44); background: rgba(245, 165, 36, 0.12); border-radius: 8px; font-size: 12px; font-weight: 620; }
    .dsu-btn-repair:hover:not(:disabled) { background: rgba(245, 165, 36, 0.22); }
    .dshu-page[data-scheme='light'] .dsu-btn-repair { background: #fff8e8; box-shadow: none; }
    .dsu-ic { width: 14px; height: 14px; display: inline-block; vertical-align: middle; flex: none; }

    /* --------------------------------------------------------- filter bar */
    .dsu-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px 16px; flex-wrap: wrap; margin: 19px 0 12px; }
    .dsu-filters { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
    .dsu-chip {
      display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px; border-radius: 999px;
      border: 1px solid var(--dshu-line); background: rgba(255, 255, 255, 0.03); color: var(--dshu-fg-2);
      font-size: 12px; line-height: 1; white-space: nowrap; transition: all 0.14s;
    }
    .dshu-page[data-scheme='light'] .dsu-chip { background: #ffffff; }
    .dsu-chip b { font-weight: 650; font-variant-numeric: tabular-nums; color: var(--dshu-fg); margin-left: 1px; }
    .dsu-chip:hover { border-color: var(--dshu-line-2); background: rgba(255, 255, 255, 0.055); }
    .dsu-page[data-scheme='light'] .dsu-chip:hover { background: #f7f8fc; }
    .dsu-chip.on { background: rgba(101, 116, 255, 0.2); border-color: rgba(124, 138, 255, 0.62); color: #f0f2ff; box-shadow: inset 0 0 0 1px rgba(124, 138, 255, 0.08); }
    .dshu-page[data-scheme='light'] .dsu-chip.on { background: #e9edff; color: #2738b8; border-color: rgba(67, 84, 230, 0.45); }
    .dsu-chip.on b { color: inherit; }
    .dsu-dot { width: 6px; height: 6px; border-radius: 50%; display: inline-block; flex: none; background: var(--dshu-dim); }
    .dsu-dot.accent { background: var(--dshu-accent-hi); }
    .dsu-dot.bad { background: var(--dshu-bad); }
    .dsu-dot.good { background: var(--dshu-good); }
    .dsu-dot.warn { background: var(--dshu-warn); }
    .dsu-bar-right { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; margin-left: auto; }
    .dsu-pick { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: var(--dshu-dim); white-space: nowrap; }
    .dsu-select {
      height: 30px; padding: 0 26px 0 10px; border-radius: 8px; border: 1px solid var(--dshu-line-2);
      background-color: var(--dshu-card-2); color: var(--dshu-fg); font-size: 12px; max-width: 190px;
      background-image: linear-gradient(45deg, transparent 50%, var(--dshu-dim) 50%), linear-gradient(135deg, var(--dshu-dim) 50%, transparent 50%);
      background-position: calc(100% - 13px) 13px, calc(100% - 9px) 13px; background-size: 4px 4px, 4px 4px; background-repeat: no-repeat;
      appearance: none; -webkit-appearance: none;
    }
    .dsu-bar .dsu-btn { height: 30px; }

    /* ---------------------------------------------------------------- card */
    .dsu-card { background: var(--dshu-card); border: 1px solid var(--dshu-line); border-radius: 14px; overflow: hidden; box-shadow: 0 18px 42px rgba(0, 0, 0, 0.17); }
    .dshu-page[data-scheme='light'] .dsu-card { box-shadow: 0 14px 36px rgba(30, 41, 80, 0.07); }
    .dsu-list-head, .dsu-row {
      display: grid; grid-template-columns: 20px 74px 130px 150px 98px; column-gap: 14px; align-items: center;
    }
    .dsu-list-head { grid-template-columns: 20px minmax(0, 1fr) 86px 136px 154px 98px; padding: 11px 18px; border-bottom: 1px solid var(--dshu-line); background: rgba(255, 255, 255, 0.012); }
    .dsu-th { font-size: 12.5px; font-weight: 680; color: #e8eaf0; letter-spacing: 0.04em; white-space: nowrap; }
    .dshu-page[data-scheme='light'] .dsu-th { color: #283040; }
    .dsu-th.right { text-align: right; }
    .dsu-check { width: 14px; height: 14px; margin: 0; accent-color: var(--dshu-accent); cursor: pointer; border-radius: 4px; }
    .dsu-check:disabled { cursor: default; opacity: 0.35; }
    .dsu-group-head { display: flex; align-items: baseline; gap: 0; padding: 10px 18px 7px; font-size: 12.5px; font-weight: 670; color: #e9ebf1; border-top: 1px solid var(--dshu-line); }
    .dsu-group:first-of-type .dsu-group-head { border-top: none; }
    .dshu-page[data-scheme='light'] .dsu-group-head { color: #273040; }
    .dsu-group-count { margin-left: 5px; font-weight: 560; color: var(--dshu-dim); font-variant-numeric: tabular-nums; }
    .dsu-group-note { margin-left: 9px; font-size: 11.5px; font-weight: 450; color: var(--dshu-faint); }

    .dsu-row { position: relative; padding: 9px 18px; min-height: 45px; border-top: 1px solid transparent; cursor: pointer; transition: background 0.12s; }
    .dsu-row:hover { background: var(--dshu-hover); }
    .dsu-row.open { background: var(--dshu-open); }
    .dsu-row.busy { opacity: 0.72; }
    .dsu-row.quiet .dsu-name { font-weight: 480; color: var(--dshu-fg-2); }
    .dsu-cell-name { display: flex; align-items: center; gap: 7px; min-width: 0; }
    .dsu-chev { width: 20px; height: 22px; padding: 0; display: grid; place-items: center; border: none; background: transparent; color: var(--dshu-faint); flex: none; }
    .dsu-chev svg { width: 12px; height: 12px; transition: transform 0.15s; }
    .dsu-row.open .dsu-chev { color: var(--dshu-accent-text); }
    .dsu-row.open .dsu-chev svg { transform: rotate(90deg); }
    .dsu-origin { flex: none; font-size: 10px; line-height: 1.6; padding: 1px 6px; border-radius: 5px; background: rgba(255, 255, 255, 0.065); border: 1px solid rgba(255, 255, 255, 0.04); color: var(--dshu-dim); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: 0.01em; }
    .dshu-page[data-scheme='light'] .dsu-origin { background: #eef1f6; border-color: rgba(15, 23, 42, 0.05); color: #5e697b; }
    .dsu-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 610; color: var(--dshu-fg); letter-spacing: 0.005em; }
    .dsu-health { font-size: 11.5px; color: var(--dshu-good-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
    .dsu-health.good { color: var(--dshu-good-text); opacity: 0.88; }
    .dsu-health.bad { color: var(--dshu-bad); font-weight: 580; }
    .dsu-vers { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; color: var(--dshu-fg-2); }
    .dsu-vers .cur { color: var(--dshu-fg-2); }
    .dsu-vers .arr { color: var(--dshu-faint); font-size: 11px; }
    .dsu-vers .to { color: var(--dshu-accent-text); font-weight: 650; }
    .dsu-status { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; min-width: 0; }
    .dsu-sline { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; line-height: 1.5; white-space: nowrap; max-width: 100%; color: var(--dshu-fg-2); }
    .dsu-sline .txt { overflow: hidden; text-overflow: ellipsis; }
    .dsu-status.tone-good .dsu-sline { color: #c8cede; }
    .dshu-page[data-scheme='light'] .dsu-status.tone-good .dsu-sline { color: #3d4758; }
    .dsu-status.tone-accent .dsu-sline { color: var(--dshu-accent-text); font-weight: 560; }
    .dsu-status.tone-bad .dsu-sline { color: #ff9c9c; }
    .dshu-page[data-scheme='light'] .dsu-status.tone-bad .dsu-sline { color: #c02626; }
    .dsu-status.tone-warn .dsu-sline { color: var(--dshu-warn-text); }
    .dsu-status.tone-dim .dsu-sline { color: var(--dshu-dim); }
    .dsu-snote { padding-left: 13px; font-size: 11px; line-height: 1.42; color: var(--dshu-dim); overflow-wrap: anywhere; }
    .dsu-ops { display: flex; align-items: center; justify-content: flex-end; gap: 4px; min-width: 0; }
    .dsu-more { width: 26px; height: 26px; display: grid; place-items: center; border: none; background: transparent; color: var(--dshu-dim); border-radius: 7px; padding: 0; }
    .dsu-more:hover { background: rgba(255, 255, 255, 0.075); color: var(--dshu-fg); }
    .dsu-more svg { width: 15px; height: 15px; }
    .dsu-none { color: var(--dshu-faint); font-size: 13px; letter-spacing: 0.08em; padding-right: 3px; user-select: none; }

    /* ------------------------------------------------------------ expanded */
    .dsu-detail { margin: -1px 18px 11px 56px; padding: 12px 15px 13px; border-radius: 11px; border: 1px solid var(--dshu-line); background: var(--dshu-detail); cursor: default; }
    .dsu-desc { margin: 0 0 9px; font-size: 12.5px; line-height: 1.6; color: var(--dshu-fg-2); }
    .dsu-facts { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .dsu-fact { display: inline-flex; align-items: center; gap: 5px; min-height: 22px; padding: 2px 8px; border-radius: 6px; background: rgba(255, 255, 255, 0.045); border: 1px solid rgba(255, 255, 255, 0.035); font-size: 10.8px; color: var(--dshu-dim); line-height: 1.4; }
    .dshu-page[data-scheme='light'] .dsu-fact { background: #edf0f5; border-color: rgba(15, 23, 42, 0.04); color: #5f6b7d; }
    .dsu-fact b { font-weight: 580; color: var(--dshu-fg-2); }
    .dsu-fact.ok { color: var(--dshu-good-text); background: rgba(62, 207, 132, 0.085); border-color: rgba(62, 207, 132, 0.1); }
    .dsu-fact.bad { color: #ff9c9c; background: rgba(248, 113, 113, 0.085); border-color: rgba(248, 113, 113, 0.14); }
    .dshu-page[data-scheme='light'] .dsu-fact.ok { background: #eaf8ef; color: #15803d; }
    .dshu-page[data-scheme='light'] .dsu-fact.bad { background: #fff0f0; color: #b91c1c; }
    .dsu-fact svg { width: 11px; height: 11px; }
    .dsu-actrow { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
    .dsu-act { height: 26px; padding: 0 10px; display: inline-flex; align-items: center; gap: 4px; border-radius: 7px; border: 1px solid var(--dshu-line-2); background: rgba(255, 255, 255, 0.04); color: var(--dshu-fg-2); font-size: 11.5px; line-height: 1; }
    .dshu-page[data-scheme='light'] .dsu-act { background: #ffffff; border-color: rgba(15, 23, 42, 0.14); }
    .dsu-act:hover:not(:disabled) { color: var(--dshu-fg); border-color: var(--dshu-accent); }
    .dsu-act svg { width: 11px; height: 11px; opacity: 0.8; }
    .dsu-act.dsu-power { width: 44px; height: 28px; padding: 4px; gap: 0; border: 0; border-radius: 999px; background: transparent; justify-content: center; box-shadow: none; transition: opacity 0.16s; }
    .dsu-act.dsu-power:hover:not(:disabled) { border-color: transparent; background: transparent; color: inherit; }
    .dsu-act.dsu-power:focus-visible { outline: 2px solid var(--dshu-accent); outline-offset: 3px; }
    .dsu-act.dsu-power:disabled { opacity: 0.5; }
    .dsu-power-track { width: 36px; height: 20px; padding: 2px; border-radius: 999px; background: rgba(255, 255, 255, 0.13); display: inline-flex; align-items: center; flex: 0 0 auto; box-sizing: border-box; transition: background 0.16s; }
    .dsu-power-knob { display: block; width: 16px; height: 16px; min-width: 16px; aspect-ratio: 1 / 1; flex: 0 0 16px; border-radius: 999px; background: #f5f6fa; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.28); transition: transform 0.18s, background 0.18s; }
    .dsu-power.on .dsu-power-track { background: var(--dshu-accent); }
    .dsu-power.on .dsu-power-knob { transform: translateX(16px); }
    .dsu-power:hover:not(:disabled) .dsu-power-track { filter: brightness(1.06); }
    .dshu-page[data-scheme='light'] .dsu-act.dsu-power { background: transparent; border-color: transparent; }
    .dshu-page[data-scheme='light'] .dsu-power-track { background: rgba(15, 23, 42, 0.18); }
    .dshu-page[data-scheme='light'] .dsu-power.on .dsu-power-track { background: var(--dshu-accent); }
    .dsu-act.agent { color: var(--dshu-fg); font-weight: 560; }
    .dsu-act.dsu-restart-btn { border-radius: 999px; white-space: nowrap; font-weight: 580; }
    .dsu-act.dsu-restart-inline { height: 22px; margin-left: 6px; padding: 0 9px; font-size: 10.5px; vertical-align: middle; }
    .dsu-versionbar .dsu-restart-inline { margin-left: 2px; }
    .dsu-toast .dsu-restart-toast { flex: none; display: inline-flex; align-items: center; justify-content: center; height: 26px; margin-left: 3px; padding: 0 11px; border-radius: 999px; font-size: 11.5px; line-height: 1; opacity: 1; }
    .dsu-toast .dsu-restart-toast:hover:not(:disabled) { filter: brightness(1.08); }
    .dsu-toast .dsu-toast-close { flex: none; margin-left: 0; }
    .dsu-act.warn { color: var(--dshu-warn-text); border-color: rgba(245, 165, 36, 0.35); }
    .dsu-powercell { justify-self: end; display: flex; align-items: center; justify-content: flex-end; min-width: 0; }
    .dsu-powercell .dsu-power { white-space: nowrap; }
    .dsu-diag { margin-top: 9px; padding: 8px 10px; border-radius: 8px; background: rgba(248, 113, 113, 0.07); border: 1px solid rgba(248, 113, 113, 0.15); color: #ffb0b0; font-size: 11.2px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 140px; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .dsu-repair { margin-top: 10px; border-radius: 11px; border: 1px solid rgba(245, 165, 36, 0.3); background: rgba(245, 165, 36, 0.055); padding: 11px 13px 12px; }
    .dsu-repair.done { border-color: rgba(62, 207, 132, 0.3); background: rgba(62, 207, 132, 0.06); }
    .dsu-repair-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .dsu-repair-title { display: flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 650; color: var(--dshu-warn-text); }
    .dsu-repair.done .dsu-repair-title { color: var(--dshu-good-text); }
    .dsu-repair-title svg { width: 13px; height: 13px; }
    .dsu-repair-tag { font-size: 10.5px; padding: 2px 8px; border-radius: 999px; border: 1px solid rgba(245, 165, 36, 0.33); color: var(--dshu-warn-text); background: rgba(245, 165, 36, 0.08); white-space: nowrap; }
    .dsu-repair.done .dsu-repair-tag { border-color: rgba(62, 207, 132, 0.35); color: var(--dshu-good-text); background: rgba(62, 207, 132, 0.08); }
    .dsu-repair-diag { margin-top: 6px; font-size: 11.8px; color: var(--dshu-fg-2); line-height: 1.6; }
    .dsu-repair-diag .rdot { display: inline-block; width: 5px; height: 5px; border-radius: 50%; background: var(--dshu-bad); margin-right: 6px; vertical-align: 2px; }
    .dsu-repair.done .dsu-repair-diag .rdot { background: var(--dshu-good); width: 6px; height: 6px; }
    .dsu-step { display: flex; align-items: flex-start; gap: 9px; margin-top: 9px; padding: 9px 11px; border-radius: 9px; background: rgba(0, 0, 0, 0.16); border: 1px solid var(--dshu-line); }
    .dshu-page[data-scheme='light'] .dsu-step { background: #ffffff; }
    .dsu-step-num { flex: none; width: 17px; height: 17px; border-radius: 50%; display: grid; place-items: center; background: rgba(245, 165, 36, 0.16); color: var(--dshu-warn-text); font-size: 10px; font-weight: 700; margin-top: 1px; }
    .dsu-step-text { min-width: 0; flex: 1; }
    .dsu-step-text b { display: block; font-size: 12px; font-weight: 620; color: var(--dshu-fg); line-height: 1.5; }
    .dsu-step-text small { display: block; font-size: 11px; color: var(--dshu-dim); font-weight: 400; line-height: 1.55; margin-top: 1px; }
    .dsu-repair-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; margin-top: 9px; }
    .dsu-repair-actions .dsu-btn { height: 29px; font-size: 12px; }
    .dsu-repair-actions .alt { font-size: 11px; color: var(--dshu-dim); margin-left: 2px; }
    .dsu-spin { width: 12px; height: 12px; border: 2px solid rgba(255, 255, 255, 0.2); border-top-color: var(--dshu-accent-hi); border-radius: 50%; display: inline-block; animation: dshu-spin 0.8s linear infinite; flex: none; }
    @keyframes dshu-spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .dsu-spin, .dshu-page .dsu-chev svg, .dsu-btn { animation: none !important; transition: none !important; } }

    /* ---------------------------------------------------------- pick + foot */
    .dsu-pickbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; padding: 10px 18px; border-bottom: 1px solid var(--dshu-line); background: rgba(248, 113, 113, 0.055); font-size: 12px; color: var(--dshu-fg-2); }
    .dsu-pickbar b { color: var(--dshu-fg); font-weight: 650; }
    .dsu-pickbar-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .dsu-pickbar .dsu-btn { height: 28px; font-size: 11.5px; padding: 0 10px; }
    .dsu-foot { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 14px; padding: 11px 18px; border-top: 1px solid var(--dshu-line); font-size: 11.5px; color: var(--dshu-dim); background: rgba(255, 255, 255, 0.012); }
    .dsu-foot-info { font-variant-numeric: tabular-nums; }
    .dsu-pager { display: flex; align-items: center; flex-wrap: wrap; gap: 9px; }
    .dsu-pager .dsu-select { height: 27px; font-size: 11.5px; padding-left: 9px; }
    .dsu-pager .sep { width: 1px; height: 16px; background: var(--dshu-line-2); }
    .dsu-pager .num { color: var(--dshu-fg-2); font-variant-numeric: tabular-nums; }
    .dsu-pgbtn { width: 24px; height: 24px; padding: 0; border-radius: 6px; border: 1px solid var(--dshu-line); background: transparent; color: var(--dshu-dim); display: grid; place-items: center; }
    .dsu-pgbtn:hover:not(:disabled) { color: var(--dshu-fg); border-color: var(--dshu-line-2); }
    .dsu-pgbtn svg { width: 11px; height: 11px; }
    .dsu-empty { padding: 38px 20px; text-align: center; color: var(--dshu-dim); font-size: 12.5px; }
    .dsu-empty svg { width: 26px; height: 26px; display: block; margin: 0 auto 8px; opacity: 0.5; }

    /* ----------------------------------------------------- errors / flash */
    .dsu-errors { margin-bottom: 12px; border: 1px solid rgba(248, 113, 113, 0.26); background: rgba(248, 113, 113, 0.045); border-radius: 12px; padding: 11px 14px; }
    .dsu-errors.warn { border-color: rgba(245, 165, 36, 0.26); background: rgba(245, 165, 36, 0.045); }
    .dsu-err-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12.5px; font-weight: 650; color: #ff9c9c; }
    .dsu-errors.warn .dsu-err-head { color: var(--dshu-warn-text); }
    .dsu-err { display: flex; align-items: flex-start; gap: 8px; padding: 8px 0 0; margin-top: 8px; border-top: 1px solid var(--dshu-line); font-size: 11.5px; }
    .dsu-err-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dshu-bad); margin-top: 6px; flex: none; }
    .dsu-errors.warn .dsu-err-dot { background: var(--dshu-warn); }
    .dsu-err-body { flex: 1; min-width: 0; }
    .dsu-err-line { color: var(--dshu-fg-2); font-weight: 560; }
    .dsu-err-msg { color: var(--dshu-fg-2); font-weight: 400; overflow-wrap: anywhere; line-height: 1.55; }
    .dsu-err-detail { margin-top: 4px; white-space: pre-wrap; overflow-wrap: anywhere; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10.5px; color: var(--dshu-dim); max-height: 110px; overflow: auto; }
    .dsu-err-actions { display: flex; gap: 5px; flex: none; }
    .dsu-err-actions .dsu-btn { height: 25px; font-size: 11px; padding: 0 9px; }
    .dsu-toast { position: fixed; z-index: 1200; left: 50%; bottom: 26px; transform: translateX(-50%); max-width: min(760px, calc(100vw - 28px)); display: flex; align-items: center; gap: 9px; padding: 10px 15px; border-radius: 11px; background: #23332c; color: #d9ffe9; border: 1px solid rgba(110, 231, 160, 0.34); box-shadow: 0 12px 34px rgba(0, 0, 0, 0.34); font-size: 12.5px; line-height: 1.5; }
    .dshu-page[data-scheme='light'] .dsu-toast { background: #effdf4; color: #14532d; }
    .dsu-toast svg { width: 15px; height: 15px; flex: none; color: var(--dshu-good); }
    .dsu-toast.bad { background: #3a2224; color: #ffdada; border-color: rgba(248, 113, 113, 0.35); }
    .dsu-toast.info { background: #1e2a3a; color: #dbeafe; border-color: rgba(96, 165, 250, 0.35); }
    .dshu-page[data-scheme='light'] .dsu-toast.info { background: #eff6ff; color: #1e3a8a; }
    .dsu-toast.info svg { color: #60a5fa; }
    .dsu-toast button { border: none; background: transparent; color: inherit; opacity: 0.65; padding: 2px 4px; margin-left: 4px; }
    .dsu-banner { display: flex; align-items: center; gap: 8px; margin-bottom: 11px; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--dshu-line); background: var(--dshu-card-2); color: var(--dshu-fg-2); font-size: 12px; }
    .dsu-banner .dsu-spin { border-color: rgba(132, 146, 255, 0.25); border-top-color: var(--dshu-accent-hi); }
    .dsu-taskbar { align-items: flex-start; gap: 10px; padding: 10px 12px; }
    .dsu-taskbar .dsu-task-copy { display: grid; gap: 2px; min-width: 0; flex: 1 1 240px; }
    .dsu-taskbar .dsu-task-title { color: var(--dshu-fg); font-weight: 650; }
    .dsu-taskbar .dsu-task-detail { color: var(--dshu-fg-2); overflow-wrap: anywhere; }
    .dsu-taskbar .dsu-task-note { color: var(--dshu-muted); font-size: 11px; line-height: 1.5; }
    .dsu-taskbar .dsu-btn { flex: 0 0 auto; }

    /* -------------------------------------------------------------- sheets */
    /* Leave the Electron title bar (and its window buttons) clear. */
    .dsu-overlay { position: fixed; inset: 0; z-index: 1100; display: flex; justify-content: flex-end; align-items: flex-start; padding: 64px 34px 24px; }
    .dsu-scrim { position: absolute; inset: 0; background: rgba(4, 6, 12, 0.64); backdrop-filter: blur(2.5px); -webkit-backdrop-filter: blur(2.5px); }
    .dsu-sheet { position: relative; width: min(456px, calc(100vw - 24px)); max-height: calc(100vh - 88px); overflow-y: auto; overscroll-behavior: contain; background: var(--dshu-sheet); color: var(--dshu-fg); border: 1px solid var(--dshu-line-2); border-radius: 16px; padding: 20px 18px 18px; box-shadow: 0 26px 70px rgba(0, 0, 0, 0.48); scrollbar-width: thin; }
    .dshu-page[data-scheme='light'] .dsu-sheet { box-shadow: 0 24px 64px rgba(15, 23, 42, 0.22); }
    .dsu-sheet-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
    .dsu-sheet-title { margin: 0; font-size: 17px; font-weight: 710; letter-spacing: 0.01em; color: var(--dshu-fg); line-height: 1.35; }
    .dsu-sheet-sub { margin: 4px 0 0; font-size: 12px; color: var(--dshu-dim); line-height: 1.6; }
    .dsu-x { flex: none; width: 28px; height: 28px; padding: 0; display: grid; place-items: center; border: none; border-radius: 8px; background: transparent; color: var(--dshu-dim); margin: -2px -4px 0 0; }
    .dsu-x:hover { background: rgba(255, 255, 255, 0.075); color: var(--dshu-fg); }
    .dsu-x svg { width: 15px; height: 15px; }
    .dsu-sec { margin-top: 17px; padding-top: 16px; border-top: 1px solid var(--dshu-line); }
    .dsu-sec.first { margin-top: 14px; padding-top: 0; border-top: none; }
    .dsu-sec-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 9px; }
    .dsu-sec-title { font-size: 13px; font-weight: 680; color: var(--dshu-fg); letter-spacing: 0.01em; }
    .dsu-saved { font-size: 11px; color: var(--dshu-good-text); display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
    .dsu-saved.saving { color: var(--dshu-dim); }
    .dsu-saved svg { width: 11px; height: 11px; }
    .dsu-panel { border: 1px solid var(--dshu-line); border-radius: 11px; background: rgba(255, 255, 255, 0.018); overflow: hidden; }
    .dshu-page[data-scheme='light'] .dsu-panel { background: #f8f9fc; }
    .dsu-set { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; }
    .dsu-set + .dsu-set { border-top: 1px solid var(--dshu-line); }
    .dsu-set-main { min-width: 0; flex: 1; }
    .dsu-set-label { font-size: 12.5px; font-weight: 620; color: var(--dshu-fg); line-height: 1.5; }
    .dsu-set-desc { margin-top: 1px; font-size: 11.2px; color: var(--dshu-dim); line-height: 1.55; }
    .dsu-switch { flex: none; width: 34px; height: 20px; padding: 2px; border: none; border-radius: 999px; background: rgba(255, 255, 255, 0.13); position: relative; transition: background 0.16s; display: inline-flex; align-items: center; }
    .dsu-switch.on { background: var(--dshu-accent); }
    .dsu-switch .knob { width: 16px; height: 16px; border-radius: 50%; background: #f5f6fa; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3); transition: transform 0.16s; display: block; }
    .dsu-switch.on .knob { transform: translateX(14px); }
    .dsu-switch:disabled { opacity: 0.4; }
    .dsu-interval { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 12px; border-top: 1px solid var(--dshu-line); font-size: 11.8px; color: var(--dshu-dim); }
    .dsu-interval.off { opacity: 0.48; }
    .dsu-interval .dsu-select { height: 28px; font-size: 11.5px; padding-left: 9px; }
    .dsu-set-note { font-size: 11.2px; color: var(--dshu-dim); line-height: 1.65; margin: 9px 1px 0; }
    .dsu-set-note b { color: var(--dshu-fg-2); font-weight: 560; }
    .dsu-tabs { display: inline-flex; padding: 2px; border-radius: 8px; background: rgba(255, 255, 255, 0.055); gap: 2px; flex: none; }
    .dshu-page[data-scheme='light'] .dsu-tabs { background: #eceff5; }
    .dsu-tab { height: 25px; padding: 0 11px; border: none; border-radius: 6px; background: transparent; color: var(--dshu-dim); font-size: 11.5px; font-weight: 550; white-space: nowrap; }
    .dsu-tab.on { background: var(--dshu-accent); color: #ffffff; box-shadow: 0 2px 8px rgba(74, 91, 240, 0.28); }
    .dsu-codehint { margin: 0 0 9px; font-size: 11.5px; color: var(--dshu-dim); line-height: 1.65; }
    .dsu-syncbtns { display: flex; flex-wrap: wrap; gap: 7px; }
    .dsu-syncbtns .dsu-btn { height: 31px; font-size: 12px; }
    .dsu-codebox { margin-top: 12px; padding: 12px 12px 11px; border-radius: 11px; border: 1px solid rgba(62, 207, 132, 0.28); background: rgba(27, 45, 36, 0.72); }
    .dshu-page[data-scheme='light'] .dsu-codebox { background: #f0faf3; }
    .dsu-codehead { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 8px; }
    .dsu-codeok { display: inline-flex; align-items: center; gap: 6px; color: var(--dshu-good-text); font-size: 12.5px; font-weight: 650; }
    .dsu-codeok svg { width: 12px; height: 12px; }
    .dsu-codemet { font-size: 10.8px; color: var(--dshu-dim); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .dsu-codestr { margin: 0; padding: 0; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; line-height: 1.85; color: #f2f4f8; overflow: hidden; overflow-wrap: anywhere; white-space: pre-wrap; word-break: break-all; user-select: text; }
    .dshu-page[data-scheme='light'] .dsu-codestr { color: #1f2937; }
    .dsu-import { margin-top: 11px; padding: 12px; border-radius: 11px; border: 1px solid rgba(101, 116, 255, 0.34); background: rgba(101, 116, 255, 0.045); }
    .dsu-import textarea, .dsu-srcinput { display: block; width: 100%; resize: vertical; border-radius: 8px; border: 1px solid var(--dshu-line-2); background: rgba(0, 0, 0, 0.18); color: var(--dshu-fg); padding: 9px 10px; font-size: 12px; line-height: 1.6; min-height: 76px; font-family: inherit; }
    .dshu-page[data-scheme='light'] .dsu-import textarea, .dshu-page[data-scheme='light'] .dsu-srcinput { background: #ffffff; }
    .dsu-import textarea::placeholder, .dsu-srcinput::placeholder { color: var(--dshu-faint); }
    .dsu-import-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 8px; }
    .dsu-import-foot .dsu-btn { height: 28px; font-size: 11.5px; }
    .dsu-msg { font-size: 11.5px; line-height: 1.55; overflow-wrap: anywhere; }
    .dsu-msg.ok { color: var(--dshu-good-text); }
    .dsu-msg.bad { color: #ff9c9c; }
    .dshu-page[data-scheme='light'] .dsu-msg.bad { color: #b91c1c; }
    .dsu-msg.dim { color: var(--dshu-dim); }

    .dsu-account { display: grid; gap: 5px; margin: 10px 0 0; padding: 11px 12px; border: 1px solid var(--dshu-line); border-radius: 11px; background: rgba(255, 255, 255, 0.018); }
    .dsu-acc-row { display: grid; grid-template-columns: 62px minmax(0, 1fr); gap: 8px; font-size: 11.5px; line-height: 1.65; }
    .dsu-acc-row dt { color: var(--dshu-dim); margin: 0; }
    .dsu-acc-row dd { margin: 0; color: var(--dshu-fg-2); overflow-wrap: anywhere; }
    .dsu-acc-row dd.ok { color: var(--dshu-good-text); }
    .dsu-acc-row dd.warn { color: var(--dshu-warn-text); }
    .dsu-acc-actions { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 11px; }
    .dsu-acc-actions .dsu-btn { height: 29px; font-size: 11.5px; }

    /* plugin sources */
    .dsu-src-list { display: grid; gap: 7px; }
    .dsu-src { padding: 9px 11px; border: 1px solid var(--dshu-line); border-radius: 10px; background: rgba(255, 255, 255, 0.018); }
    .dsu-src-top { display: flex; align-items: center; gap: 7px; min-width: 0; }
    .dsu-src-name { font-size: 12.5px; font-weight: 620; color: var(--dshu-fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dsu-src-meta { margin-top: 3px; font-size: 11px; color: var(--dshu-dim); display: flex; flex-wrap: wrap; gap: 3px 10px; }
    .dsu-src-url { margin-top: 3px; font-size: 10.5px; color: var(--dshu-faint); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; line-height: 1.5; }
    .dsu-src-tools { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; align-items: center; }
    .dsu-src-tools .dsu-btn, .dsu-src-tools .dsu-act { height: 24px; font-size: 11px; padding: 0 8px; border-radius: 6px; }
    .dsu-src-msg { font-size: 10.8px; color: var(--dshu-dim); }
    .dsu-src-msg.ok { color: var(--dshu-good-text); }
    .dsu-addlabel { display: block; margin: 13px 0 6px; font-size: 11.5px; color: var(--dshu-fg-2); font-weight: 560; }
    .dsu-addlabel small { font-weight: 400; color: var(--dshu-dim); margin-left: 4px; }
    .dsu-srcinput { min-height: 78px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; }
    .dsu-addrow { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; margin-top: 8px; }
    .dsu-addrow .dsu-btn { height: 29px; font-size: 11.5px; }
    .dsu-preset-title { margin: 15px 0 7px; font-size: 11.5px; font-weight: 580; color: var(--dshu-fg-2); }
    .dsu-preset-title small { font-weight: 400; color: var(--dshu-dim); margin-left: 4px; }
    .dsu-presets { display: grid; gap: 6px; }
    .dsu-preset { display: flex; align-items: center; gap: 9px; padding: 8px 10px; border-radius: 9px; border: 1px solid var(--dshu-line); background: rgba(255, 255, 255, 0.018); text-align: left; color: var(--dshu-fg); }
    .dsu-preset:hover:not(:disabled) { border-color: rgba(101, 116, 255, 0.45); background: rgba(101, 116, 255, 0.07); }
    .dsu-preset.added { opacity: 0.58; }
    .dsu-preset-mark { flex: none; width: 24px; height: 24px; border-radius: 7px; display: grid; place-items: center; background: rgba(101, 116, 255, 0.14); color: var(--dshu-accent-text); font-size: 11px; font-weight: 700; }
    .dsu-preset-main { flex: 1; min-width: 0; }
    .dsu-preset-name { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; font-size: 12px; font-weight: 600; line-height: 1.5; }
    .dsu-preset-name small { font-weight: 400; font-size: 10.5px; color: var(--dshu-dim); }
    .dsu-preset-desc { font-size: 10.8px; color: var(--dshu-dim); line-height: 1.5; margin-top: 1px; }
    .dsu-preset-state { flex: none; font-size: 10.8px; color: var(--dshu-dim); white-space: nowrap; }
    .dsu-preset-state.add { color: var(--dshu-accent-text); }
    .dsu-src-error { margin-top: 8px; }
    .dsu-src-retry { margin-top: 10px; }

    /* ---------------------------------------------------------- responsive */
    @media (max-width: 900px) {
      .dshu-page { padding: 24px 22px 28px; }
      .dsu-head { flex-wrap: wrap; gap: 12px; }
      .dsu-head-actions { margin-left: 47px; justify-content: flex-start; }
      .dsu-last { margin-right: auto; }
      .dsu-list-head { grid-template-columns: 20px minmax(0, 1fr) 78px 118px 136px 86px; column-gap: 10px; }
      .dsu-row { grid-template-columns: 20px 66px 118px 136px 86px; column-gap: 10px; }
    }
    @media (max-width: 760px) {
      .dshu-page { padding: 20px 14px 26px; }
      .dsu-card { border-radius: 12px; }
      .dsu-list-head { display: none; }
      .dsu-row { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: 'name ops' 'health health' 'vers status'; row-gap: 5px; column-gap: 8px; padding: 12px 14px; }
      .dsu-cell-name { grid-area: name; }
      .dsu-health { grid-area: health; padding-left: 27px; }
      .dsu-vers { grid-area: vers; padding-left: 27px; flex-wrap: wrap; white-space: normal; }
      .dsu-status { grid-area: status; align-items: flex-end; text-align: right; }
      .dsu-ops { grid-area: ops; align-self: start; }
      .dsu-check.cell { position: absolute; left: 14px; top: 16px; z-index: 2; }
      .dsu-row.picking .dsu-cell-name { padding-left: 21px; }
      .dsu-row.picking .dsu-health, .dsu-row.picking .dsu-vers { padding-left: 48px; }
      .dsu-detail { margin: -1px 12px 11px; }
      .dsu-group-head { padding-left: 14px; padding-right: 14px; }
      .dsu-pickbar, .dsu-foot { padding-left: 14px; padding-right: 14px; }
      .dsu-head-actions { margin-left: 0; width: 100%; }
      .dsu-last { flex: 1 0 100%; margin: 0 0 2px; }
      .dsu-bar { align-items: flex-start; }
      .dsu-bar-right { margin-left: 0; justify-content: flex-start; }
      .dsu-overlay { justify-content: center; padding: 64px 10px 16px; align-items: flex-start; }
      .dsu-sheet { width: min(456px, calc(100vw - 20px)); max-height: calc(100dvh - 80px); padding: 17px 14px 15px; }
      .dshu-page .dsu-h1 { font-size: 27px; }
    }

    /* ---- v1.1.2: real component bindings (the draft above was a standalone mockup) ---- */
    /* The Host gives the panel one fixed-height slot but no scroll container.
       Keep the page itself scrollable so wheel/touch and the scrollbar work. */
    .dshu-page.dsu-shell { height: 100%; max-height: 100%; min-height: 0; padding: 26px 24px 32px; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: rgba(139, 145, 158, 0.45) transparent; }
    .dsu-shell button, .dsu-shell select, .dsu-shell textarea, .dsu-shell input { font-family: inherit; }
    .dsu-shell button { cursor: pointer; }
    .dsu-shell button:disabled { cursor: default; }
    .dsu-mark { width: 36px; height: 36px; border-radius: 0; display: inline-grid; place-items: center; flex: none; color: var(--dshu-accent-text); background: transparent; border: none; }
    .dsu-mark svg { display: block; width: 36px; height: 36px; }
    .dsu-btn.accent, .dsu-btn.dsu-btn-accent { background: var(--dshu-accent); border-color: transparent; color: #ffffff; font-weight: 620; }
    .dsu-btn.accent:hover:not(:disabled), .dsu-btn.dsu-btn-accent:hover:not(:disabled) { background: var(--dshu-accent-hi); border-color: transparent; }
    .dsu-btn.soft, .dsu-btn.dsu-btn-soft { background: rgba(255, 255, 255, 0.05); }
    .dshu-page[data-scheme='light'] .dsu-btn.accent { color: #ffffff; }
    .dshu-page[data-scheme='light'] .dsu-btn.accent:disabled { opacity: 1; color: #7d88ad; background: #e7eaf6; border-color: transparent; box-shadow: none; }
    .dsu-btn.warn { color: #2a1a03; background: var(--dshu-warn); border-color: transparent; font-weight: 650; }
    .dsu-btn.dsu-danger { color: #ffffff; background: #dc2626; border-color: transparent; font-weight: 650; box-shadow: 0 3px 10px rgba(220, 38, 38, 0.22); }
    .dsu-btn.dsu-danger:hover:not(:disabled) { color: #ffffff; background: #b91c1c; border-color: transparent; }
    .dshu-page[data-scheme='light'] .dsu-btn.dsu-danger { color: #ffffff; background: #dc2626; box-shadow: none; }
    .dshu-page[data-scheme='light'] .dsu-btn.dsu-danger:hover:not(:disabled) { color: #ffffff; background: #b91c1c; }
    .dsu-btn.danger { color: #ffb1b1; border-color: rgba(248, 113, 113, 0.36); background: rgba(248, 113, 113, 0.08); }
    .dsu-btn.dsu-sm { height: 28px; padding: 0 11px; font-size: 12px; border-radius: 8px; }
    .dsu-btn.dsu-up { color: var(--dshu-accent-text); border-color: rgba(101, 116, 255, 0.44); background: rgba(101, 116, 255, 0.15); font-weight: 620; }
    .dsu-btn.dsu-repair { height: 28px; padding: 0 11px; color: var(--dshu-warn-text); border-color: rgba(245, 165, 36, 0.44); background: rgba(245, 165, 36, 0.12); font-size: 12px; font-weight: 620; border-radius: 8px; }
    .dsu-btn.dsu-repair:hover:not(:disabled) { background: rgba(245, 165, 36, 0.22); }

    /* six real columns: checkbox | origin + name | health | versions | status | actions */
    .dsu-list-head, .dsu-row { display: grid; grid-template-columns: 20px minmax(112px, 1fr) 124px 138px 148px 148px; column-gap: 10px; align-items: center; }
    .dsu-list-head { padding: 11px 18px 10px; background: rgba(255, 255, 255, 0.012); border-bottom: 1px solid var(--dshu-line); }
    .dsu-list-head .dsu-check { justify-self: start; }
    .dsu-th.name { padding-left: 0; }
    .dsu-th.ext, .dsu-th.ver, .dsu-th.st { justify-self: start; }
    .dsu-th.op { justify-self: end; }
    .dsu-row { padding: 9px 18px; min-height: 46px; border-top: 1px solid transparent; position: relative; }
    .dsu-row.quiet .dsu-name-text { font-weight: 520; color: var(--dshu-fg-2); }
    .dsu-pkcell { display: inline-flex; align-items: center; justify-content: flex-start; width: 20px; min-height: 20px; }
    .dsu-pkcell input { width: 14px; height: 14px; margin: 0; accent-color: var(--dshu-accent); cursor: pointer; }
    .dsu-origin-host { display: flex; align-items: center; gap: 7px; min-width: 0; }
    .dsu-origin.npm { color: var(--dshu-dim); }
    .dsu-origin.local { color: var(--dshu-dim); }
    .dsu-namebtn { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 100%; padding: 0; border: none; background: transparent; color: inherit; text-align: left; line-height: 1.5; }
    .dsu-namebtn:hover .dsu-name-text { color: var(--dshu-fg); }
    .dsu-name-text { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 610; color: var(--dshu-fg); letter-spacing: 0.005em; }
    .dsu-namebtn .dsu-chev { flex: none; width: 12px; height: 12px; color: var(--dshu-faint); transition: transform 0.15s, color 0.15s; }
    .dsu-row.open .dsu-namebtn .dsu-chev { color: var(--dshu-accent-text); transform: rotate(180deg); }
    .dsu-health { justify-self: start; width: 100%; font-size: 11.5px; color: var(--dshu-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
    .dsu-health.good { color: var(--dshu-dim); opacity: 1; }
    .dsu-health.bad { color: var(--dshu-bad); font-weight: 600; }
    .dsu-vers { justify-self: start; display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; white-space: nowrap; font-size: 12px; line-height: 1.5; font-variant-numeric: tabular-nums; }
    .dsu-vcur { color: var(--dshu-fg-2); }
    .dsu-vto { color: var(--dshu-accent-text); font-weight: 660; }
    .dsu-arrow { color: var(--dshu-faint); font-size: 11px; }
    .dsu-status { justify-self: start; min-width: 0; max-width: 100%; display: flex; flex-direction: column; align-items: flex-start; gap: 1px; }
    .dsu-sline { display: inline-flex; align-items: center; gap: 7px; max-width: 100%; font-size: 12px; line-height: 1.5; color: var(--dshu-fg-2); white-space: nowrap; }
    .dsu-sline .dsu-txt { overflow: hidden; text-overflow: ellipsis; }
    .dsu-status.tone-good .dsu-sline { color: #c8cede; }
    .dsu-status.tone-accent .dsu-sline { color: var(--dshu-accent-text); font-weight: 560; }
    .dsu-status.tone-bad .dsu-sline { color: #ff9c9c; }
    .dsu-status.tone-warn .dsu-sline { color: var(--dshu-warn-text); }
    .dsu-status.tone-dim .dsu-sline { color: var(--dshu-dim); }
    .dshu-page[data-scheme='light'] .dsu-status.tone-good .dsu-sline { color: #3d4758; }
    .dsu-dot.dim { background: #737b89; }
    .dsu-snote { padding-left: 13px; font-size: 11px; line-height: 1.42; color: var(--dshu-dim); overflow-wrap: anywhere; }
    .dsu-ops { justify-self: end; width: 100%; display: flex; align-items: center; justify-content: flex-end; gap: 3px; }
    .dsu-ops .dsu-btn.dsu-up, .dsu-ops .dsu-btn.dsu-repair { padding-left: 9px; padding-right: 9px; }
    .dsu-ops .dsu-btn.dsu-up:disabled, .dsu-ops .dsu-btn.dsu-repair:disabled { padding-left: 6px; padding-right: 6px; }
    /* Uninstall is a row-level action of its own: always visible, never hidden in details. */
    .dsu-kill { flex: none; display: inline-flex; align-items: center; gap: 3px; height: 28px; padding: 0 8px; border-radius: 8px; border: 1px solid rgba(248, 113, 113, 0.30); background: rgba(248, 113, 113, 0.09); color: #ff9c9c; font-size: 12px; font-weight: 600; line-height: 1; white-space: nowrap; transition: color 0.12s, background 0.12s, border-color 0.12s; }
    .dsu-kill svg { width: 12px; height: 12px; flex: none; }
    .dsu-kill.armed svg { display: none; }
    .dsu-kill:hover:not(:disabled) { color: #ffd0d0; background: rgba(248, 113, 113, 0.16); border-color: rgba(248, 113, 113, 0.52); }
    .dsu-kill.armed { color: #ffffff; background: #c81e1e; border-color: #dc2626; font-weight: 650; box-shadow: 0 2px 8px rgba(220, 38, 38, 0.24); }
    .dsu-kill.armed:hover:not(:disabled) { color: #ffffff; background: #b91c1c; border-color: #b91c1c; }
    .dsu-kill:disabled { opacity: 0.42; }
    .dshu-page[data-scheme='light'] .dsu-kill { color: #b91c1c; background: #fff5f5; border-color: #fecaca; }
    .dshu-page[data-scheme='light'] .dsu-kill:hover:not(:disabled) { color: #991b1b; background: #fee2e2; border-color: #fca5a5; }
    .dshu-page[data-scheme='light'] .dsu-kill.armed { color: #ffffff; background: #dc2626; border-color: #dc2626; }
    .dsu-btn.dsu-bulk { gap: 5px; padding: 0 11px; color: #ffffff; border-color: #dc2626; background: #dc2626; font-weight: 650; box-shadow: 0 3px 10px rgba(220, 38, 38, 0.22); }
    .dsu-btn.dsu-bulk:hover:not(:disabled) { color: #ffffff; border-color: #b91c1c; background: #b91c1c; }
    .dsu-btn.dsu-bulk.on { color: #ffffff; border-color: #f87171; background: #b42318; box-shadow: 0 0 0 2px rgba(248, 113, 113, 0.24); }
    .dsu-btn.dsu-bulk.on:hover:not(:disabled) { color: #ffffff; border-color: #fca5a5; background: #991b1b; }
    .dshu-page[data-scheme='light'] .dsu-btn.dsu-bulk { color: #ffffff; border-color: #dc2626; background: #dc2626; box-shadow: none; }
    .dshu-page[data-scheme='light'] .dsu-btn.dsu-bulk:hover:not(:disabled) { color: #ffffff; border-color: #b91c1c; background: #b91c1c; }
    .dshu-page[data-scheme='light'] .dsu-btn.dsu-bulk.on { color: #ffffff; border-color: #b91c1c; background: #b91c1c; box-shadow: 0 0 0 2px rgba(220, 38, 38, 0.16); }
    .dsu-more svg { transition: transform 0.15s; }
    .dsu-more.on svg { transform: rotate(180deg); color: var(--dshu-accent-text); }
    .dsu-item.open > .dsu-row { background: var(--dshu-open); box-shadow: inset 2px 0 0 var(--dshu-accent); }
    .dsu-detail { margin: -1px 18px 11px 56px; }
    .dsu-desc { white-space: pre-wrap; overflow-wrap: anywhere; }
    .dsu-act { cursor: pointer; text-decoration: none; font-family: inherit; }
    .dsu-act:disabled { opacity: 0.45; }
    .dsu-act.accent { color: var(--dshu-accent-text); border-color: rgba(101, 116, 255, 0.42); background: rgba(101, 116, 255, 0.15); }
    .dsu-act.danger { color: #ffb1b1; border-color: rgba(248, 113, 113, 0.34); background: rgba(248, 113, 113, 0.07); }
    .dsu-act.danger:hover:not(:disabled) { color: #ffd6d6; border-color: #ff8a8a; }
    .dsu-act.warn { color: var(--dshu-warn-text); border-color: rgba(245, 165, 36, 0.35); }
    .dsu-act.warn:hover:not(:disabled) { color: var(--dshu-warn-text); border-color: var(--dshu-warn); }
    .dsu-step-text span { display: block; font-size: 11px; color: var(--dshu-dim); line-height: 1.55; margin-top: 1px; }
    .dsu-repair-alt { font-size: 11px; color: var(--dshu-dim); margin-left: 2px; line-height: 1.55; }
    .dsu-repair-actions .dsu-btn.warn { color: #2a1a03; }
    .dsu-footinfo { font-variant-numeric: tabular-nums; }
    .dsu-pgbtn { width: auto; height: 26px; min-width: 24px; padding: 0 9px; display: inline-flex; align-items: center; justify-content: center; gap: 3px; font-size: 11.5px; border-radius: 7px; border: 1px solid var(--dshu-line); background: transparent; color: var(--dshu-fg-2); }
    .dsu-pgbtn:hover:not(:disabled) { color: var(--dshu-fg); border-color: var(--dshu-line-2); }
    .dsu-pgbtn:disabled { opacity: 0.35; }
    .dsu-pickbar .dsu-btn.warn { color: #2a1a03; }
    .dsu-empty { grid-column: 1 / -1; }
    .dsu-toast span { min-width: 0; overflow-wrap: anywhere; }
    .dsu-toast button { cursor: pointer; font-size: 16px; line-height: 1; }
    .dsu-overlay .dsu-sheet { scrollbar-color: rgba(139, 145, 158, 0.45) transparent; }

    /* masked sync code + picker */
    .dsu-codemask { margin: 0 0 8px; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(62, 207, 132, 0.16); background: rgba(0, 0, 0, 0.2); color: #b9d8c8; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; letter-spacing: 0.12em; line-height: 1.6; white-space: nowrap; overflow: hidden; user-select: none; }
    .dshu-page[data-scheme='light'] .dsu-codemask { background: #e8f5ed; color: #256046; border-color: #c4e8d4; }
    .dsu-codestr { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
    .dsu-codestr .dsu-act { height: 25px; padding: 0 9px; font-size: 11px; }
    .dsu-picker { margin-top: 11px; padding: 11px; border-radius: 11px; border: 1px solid var(--dshu-line); background: rgba(255, 255, 255, 0.018); }
    .dsu-pk-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; font-size: 12px; color: var(--dshu-dim); }
    .dsu-pk-head b { color: var(--dshu-fg); font-weight: 650; }
    .dsu-pk-list { display: grid; gap: 4px; max-height: 230px; overflow: auto; padding-right: 2px; scrollbar-width: thin; }
    .dsu-pk { display: flex; align-items: center; gap: 8px; padding: 6px 7px; border-radius: 8px; cursor: pointer; border: 1px solid transparent; }
    .dsu-pk:hover { background: rgba(255, 255, 255, 0.035); }
    .dsu-pk.on { background: rgba(101, 116, 255, 0.09); border-color: rgba(101, 116, 255, 0.17); }
    .dsu-pk.off { opacity: 0.5; cursor: default; }
    .dsu-pk input { accent-color: var(--dshu-accent); flex: none; margin: 0; }
    .dsu-pk-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .dsu-pk-name { font-size: 12px; font-weight: 580; color: var(--dshu-fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dsu-pk-name small { color: var(--dshu-dim); font-weight: 400; font-size: 10.5px; }
    .dsu-pk-spec { font-size: 10.5px; color: var(--dshu-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .dsu-pk-state { flex: none; font-size: 10.5px; color: var(--dshu-dim); white-space: nowrap; }
    .dsu-pk-state.ok { color: var(--dshu-good-text); }
    .dsu-pk-state.warn { color: var(--dshu-warn-text); }
    .dsu-pk-state.bad { color: #ff9c9c; }
    .dsu-pk-state.accent { color: var(--dshu-accent-text); }
    .dsu-pk-foot { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; margin-top: 9px; padding-top: 9px; border-top: 1px solid var(--dshu-line); }
    .dsu-pk-foot .dsu-act { height: 26px; padding: 0 9px; font-size: 11px; }
    .dsu-pk-foot .dsu-btn { height: 27px; padding: 0 10px; font-size: 11.5px; }
    .dsu-pk-grow { flex: 1; }

    /* source presets are real buttons */
    .dsu-preset { width: 100%; font: inherit; color: var(--dshu-fg); cursor: pointer; }
    .dsu-preset:disabled { cursor: default; }
    .dsu-preset.added .dsu-preset-mark { opacity: 0.7; }
    .dsu-src-name { flex: 1; }

    @media (max-width: 900px) {
      .dsu-list-head, .dsu-row { grid-template-columns: 20px minmax(104px, 1fr) 112px 124px 118px 140px; column-gap: 8px; }
      .dsu-list-head { padding-left: 14px; padding-right: 14px; }
      .dsu-row { padding-left: 14px; padding-right: 14px; }
      .dsu-detail { margin-left: 12px; margin-right: 12px; }
      .dsu-status { max-width: 132px; }
      .dsu-th { font-size: 11.5px; }
    }
    @media (max-width: 760px) {
      .dsu-list-head { display: none; }
      .dsu-row { grid-template-columns: 20px minmax(0, 1fr) auto; grid-template-areas: 'pick name ops' 'pick health health' 'pick vers status'; row-gap: 5px; column-gap: 8px; padding: 12px 14px; align-items: center; }
      .dsu-pkcell { grid-area: pick; align-self: start; margin-top: 2px; min-height: 0; }
      .dsu-origin-host { grid-area: name; }
      .dsu-health { grid-area: health; padding-left: 27px; }
      .dsu-vers { grid-area: vers; padding-left: 27px; flex-wrap: wrap; white-space: normal; }
      .dsu-status { grid-area: status; align-items: flex-end; text-align: right; justify-self: end; }
      .dsu-ops { grid-area: ops; align-self: start; width: auto; }
      .dsu-detail { margin: -1px 12px 11px; }
      .dsu-overlay { justify-content: center; padding: 64px 10px 16px; }
      .dsu-sheet { width: min(456px, calc(100vw - 20px)); max-height: calc(100dvh - 80px); padding: 17px 14px 15px; }
      .dsu-import-foot { align-items: flex-start; flex-direction: column; }
    }

    /* ---- readability pass: larger type, clearer hierarchy, tighter data columns ---- */
    .dsu-h1 { font-size: 36px; line-height: 1.12; font-weight: 780; letter-spacing: 0.01em; }
    .dsu-sub { margin-top: 6px; font-size: 14px; line-height: 1.5; color: var(--dshu-fg-2); opacity: 0.8; }
    .dsu-head-actions { padding-top: 3px; }
    .dsu-last { font-size: 12px; margin-right: 4px; }
    .dsu-btn { height: 34px; padding: 0 14px; border-radius: 10px; font-size: 13.5px; font-weight: 590; gap: 6px; }
    .dsu-btn svg { width: 15px; height: 15px; }
    .dsu-btn.dsu-sm { height: 30px; padding: 0 12px; border-radius: 8px; font-size: 12.5px; }
    .dsu-btn.dsu-repair { padding: 0 12px; font-size: 12.5px; }
    .dsu-bar { margin: 20px 0 13px; }
    .dsu-chips, .dsu-filters { gap: 7px; }
    .dsu-chip { height: 32px; padding: 0 14px; gap: 7px; font-size: 13.5px; font-weight: 560; }
    .dsu-chip b { font-weight: 690; }
    .dsu-bar-right { gap: 8px; }
    .dsu-pick { gap: 7px; font-size: 13px; }
    .dsu-bar .dsu-select, .dsu-pick .dsu-select { height: 32px; padding: 0 28px 0 11px; border-radius: 9px; font-size: 13px; max-width: 208px; }
    .dsu-bar .dsu-btn { height: 32px; padding: 0 15px; font-size: 13px; }
    .dsu-list-head { padding: 13px 18px 12px; }
    .dsu-th { font-size: 14px; font-weight: 720; letter-spacing: 0.035em; color: #f0f2f6; }
    .dshu-page[data-scheme='light'] .dsu-th { color: #232b3a; }
    .dsu-group-head { padding: 11px 18px 8px; font-size: 14px; font-weight: 700; color: #eef0f5; }
    .dshu-page[data-scheme='light'] .dsu-group-head { color: #1f2937; }
    .dsu-group-count { margin-left: 6px; font-size: 13px; font-weight: 560; color: var(--dshu-dim); }
    .dsu-group-note { margin-left: 9px; font-size: 12.5px; font-weight: 450; color: var(--dshu-dim); }
    .dsu-row { padding: 10px 18px; min-height: 48px; }
    .dsu-origin { font-size: 11px; padding: 2px 7px; line-height: 1.55; border-radius: 6px; }
    .dsu-origin-host { gap: 8px; }
    .dsu-namebtn { gap: 6px; }
    .dsu-name-text { font-size: 14.5px; font-weight: 625; letter-spacing: 0.002em; }
    .dsu-row.quiet .dsu-name-text { font-weight: 540; }
    .dsu-namebtn .dsu-chev { width: 14px; height: 14px; }
    .dsu-health { font-size: 13px; }
    .dsu-health.bad { font-weight: 620; }
    .dsu-vers { gap: 7px; font-size: 13.5px; }
    .dsu-arrow { font-size: 13px; }
    .dsu-vto { font-weight: 680; }
    .dsu-sline { gap: 7px; font-size: 13.5px; font-weight: 540; }
    .dsu-status.tone-good .dsu-sline { color: #d4d9e5; }
    .dsu-status.tone-accent .dsu-sline { font-weight: 610; }
    .dsu-snote { padding-left: 0; font-size: 12px; line-height: 1.5; color: var(--dshu-dim); }
    .dsu-more { width: 28px; height: 28px; border-radius: 8px; }
    .dsu-more svg { width: 16px; height: 16px; }
    .dsu-detail { margin: -1px 18px 12px 58px; padding: 15px 17px 16px; border-radius: 12px; }
    .dsu-desc { margin-bottom: 11px; font-size: 14px; line-height: 1.7; color: var(--dshu-fg-2); }
    .dsu-facts { gap: 7px; }
    .dsu-fact { min-height: 26px; padding: 3px 9px; gap: 6px; border-radius: 7px; font-size: 12px; }
    .dsu-fact svg { width: 12px; height: 12px; }
    .dsu-actrow { gap: 7px; margin-top: 12px; }
    .dsu-act { height: 30px; padding: 0 13px; gap: 6px; border-radius: 8px; font-size: 13px; font-weight: 530; }
    .dsu-act svg { width: 12px; height: 12px; }

    /* Below the wide table breakpoint there is not enough room for a name,
       six columns, and the independent uninstall action on one line. Stack
       each row with fixed tracks so columns never jump between rows. Status
       keeps its first line together; health and versions share line two. */
    @media (min-width: 761px) and (max-width: 1311px) {
      .dsu-list-head { display: none; }
      .dsu-row { grid-template-columns: 20px minmax(0, 1fr) auto auto; grid-template-areas: 'pick name status ops' 'pick health vers vers'; row-gap: 6px; column-gap: 8px; padding: 11px 16px; align-items: center; }
      .dsu-pkcell { grid-area: pick; align-self: start; margin-top: 2px; min-height: 0; }
      .dsu-origin-host { grid-area: name; }
      .dsu-health { grid-area: health; justify-self: start; text-align: left; }
      .dsu-vers { grid-area: vers; justify-self: end; }
      .dsu-status { grid-area: status; align-items: flex-end; justify-self: end; max-width: 210px; }
      .dsu-ops { grid-area: ops; align-self: start; justify-self: end; width: auto; }
      .dsu-detail { margin: -1px 12px 11px; }
    }

    @media (min-width: 1312px) {
      /* Give the single-line table the full pane width: two long scoped names
         and a prerelease target all have to fit together with Uninstall. */
      .dshu-page.dsu-shell { padding-left: 20px; padding-right: 20px; }
      .dsu-list-head, .dsu-row { grid-template-columns: 18px minmax(0, 1fr) 90px 138px 160px 158px; column-gap: 7px; }
      .dsu-list-head { padding-left: 16px; padding-right: 16px; }
      .dsu-row { padding-left: 16px; padding-right: 16px; }
      .dsu-detail { margin-left: 56px; margin-right: 16px; }
      .dsu-th.ext, .dsu-th.ver { justify-self: end; }
      .dsu-th.st { justify-self: center; }
      .dsu-th.op { justify-self: start; }
      .dsu-health { justify-self: end; text-align: right; }
      /* Keep the version inside its track. Normal versions stay right-aligned;
         an unusually long prerelease target yields an ellipsis instead of
         spilling left over the health column. */
      .dsu-vers { justify-self: end; max-width: 100%; }
      .dsu-vcur, .dsu-arrow { flex: none; }
      .dsu-vto { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      .dsu-status { justify-self: center; align-items: center; }
      .dsu-ops { justify-self: start; justify-content: flex-start; }
    }
    @media (max-width: 760px) {
      .dshu-page.dsu-shell { padding: 18px 14px 24px; }
    }

    /* One calm table at normal widths, based on the 1.1.2 column layout.
       There is no action column: the row itself (and the name button) opens
       the detail panel. Four data columns get the space that used to be
       reserved for per-row buttons, so names, versions and notes breathe. */
    .dshu-page.dsu-shell { container-type: inline-size; container-name: dsu-page; }
    @container dsu-page (min-width: 720px) {
      .dshu-page .dsu-list-head {
        display: grid; grid-template-columns: 20px minmax(0, 1.57fr) minmax(0, 0.56fr) minmax(0, 0.77fr) minmax(0, 1fr) 96px;
        column-gap: 14px; align-items: center; padding: 12px 18px 11px;
      }
      .dshu-page .dsu-row {
        display: grid; grid-template-columns: 20px minmax(0, 1.57fr) minmax(0, 0.56fr) minmax(0, 0.77fr) minmax(0, 1fr) 96px;
        grid-template-areas: none; column-gap: 14px; row-gap: 0; align-items: center; padding: 10px 18px; min-height: 48px;
      }
      .dshu-page .dsu-row > .dsu-pkcell,
      .dshu-page .dsu-row > .dsu-origin-host,
      .dshu-page .dsu-row > .dsu-health,
      .dshu-page .dsu-row > .dsu-vers,
      .dshu-page .dsu-row > .dsu-status,
      .dshu-page .dsu-row > .dsu-powercell { grid-area: auto; align-self: center; }
      .dshu-page .dsu-row > .dsu-pkcell { justify-self: start; width: 20px; min-height: 0; }
      .dshu-page .dsu-row > .dsu-origin-host { justify-self: stretch; min-width: 0; }
      .dshu-page .dsu-row > .dsu-health { justify-self: start; width: auto; max-width: 100%; text-align: left; }
      .dshu-page .dsu-row > .dsu-vers { justify-self: start; max-width: 100%; }
      .dshu-page .dsu-row > .dsu-status { justify-self: start; align-items: flex-start; width: 100%; max-width: 100%; }
      .dshu-page .dsu-row > .dsu-powercell { justify-self: end; width: 96px; }
      .dshu-page .dsu-list-head .dsu-th.name,
      .dshu-page .dsu-list-head .dsu-th.ext,
      .dshu-page .dsu-list-head .dsu-th.ver,
      .dshu-page .dsu-list-head .dsu-th.st { justify-self: start; }
      .dshu-page .dsu-list-head .dsu-th.power { justify-self: end; }
      .dshu-page .dsu-detail { margin: -1px 18px 12px 52px; }
    }
    /* The desktop app is commonly ~850 CSS px wide (the sidebar collapses to
       icons at 1.5x DPI). Keep the same four-column table there instead of
       switching to the narrow stacked cards only on the desktop surface. */
    @container dsu-page (min-width: 720px) and (max-width: 880px) {
      .dshu-page .dsu-list-head { column-gap: 10px; padding: 12px 14px 11px; }
      .dshu-page .dsu-row { column-gap: 10px; padding: 10px 14px; }
      .dshu-page .dsu-row > .dsu-health, .dshu-page .dsu-row > .dsu-vers, .dshu-page .dsu-row > .dsu-status { font-size: 12.5px; }
      .dshu-page .dsu-row > .dsu-health { letter-spacing: -0.01em; }
      .dshu-page .dsu-name-text { font-size: 13.5px; }
      .dshu-page .dsu-powercell .dsu-power { padding: 0; gap: 0; }
      .dshu-page .dsu-detail { margin: -1px 14px 12px 44px; }
    }
    @container dsu-page (max-width: 719.98px) {
      .dshu-page .dsu-list-head { display: none; }
      .dshu-page .dsu-row {
        display: grid; grid-template-columns: 20px minmax(0, 1fr) auto;
        grid-template-areas: 'pick name power' 'pick health status' 'pick vers status';
        row-gap: 6px; column-gap: 10px; align-items: center; padding: 12px 16px; min-height: 0;
      }
      .dshu-page .dsu-row > .dsu-pkcell { grid-area: pick; align-self: start; margin-top: 2px; min-height: 0; }
      .dshu-page .dsu-row > .dsu-origin-host { grid-area: name; justify-self: stretch; }
      .dshu-page .dsu-row > .dsu-health { grid-area: health; justify-self: start; width: auto; padding-left: 27px; text-align: left; }
      .dshu-page .dsu-row > .dsu-vers { grid-area: vers; justify-self: end; }
      .dshu-page .dsu-row > .dsu-status { grid-area: status; justify-self: end; align-items: flex-end; max-width: 220px; text-align: right; }
      .dshu-page .dsu-row > .dsu-powercell { grid-area: power; justify-self: end; align-self: start; width: auto; }
      .dshu-page .dsu-row > .dsu-status .dsu-sline { justify-content: flex-end; }
      .dshu-page .dsu-row > .dsu-status .dsu-snote { text-align: right; }
      .dshu-page .dsu-detail { margin: -1px 12px 11px; }
    }

    /* Rollback version picker: every expanded plugin exposes the entry; only
       npm registry and alias installs can return a published version list. */
    .dsu-rbpanel { margin-top: 12px; padding: 13px 13px 12px; border-radius: 12px; border: 1px solid rgba(124, 138, 255, 0.25); background: rgba(101, 116, 255, 0.065); }
    .dshu-page[data-scheme='light'] .dsu-rbpanel { background: #f5f7ff; border-color: rgba(67, 84, 230, 0.22); }
    .dsu-rbhead { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 4px 12px; margin-bottom: 8px; }
    .dsu-rbhead b { min-width: 0; font-size: 13px; font-weight: 660; color: var(--dshu-fg); overflow-wrap: anywhere; }
    .dsu-rbmeta { font-size: 11.5px; color: var(--dshu-dim); white-space: nowrap; font-variant-numeric: tabular-nums; }
    .dsu-rbnote { display: flex; align-items: center; gap: 8px; padding: 14px 4px; font-size: 12.5px; color: var(--dshu-fg-2); }
    .dsu-rberr { padding: 9px 11px; border-radius: 8px; border: 1px solid rgba(248, 113, 113, 0.23); background: rgba(248, 113, 113, 0.075); color: #ffabab; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
    .dshu-page[data-scheme='light'] .dsu-rberr { color: #a51d1d; background: #fff1f1; border-color: #f5bcbc; }
    .dsu-rbtools { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
    .dsu-rbsearch { flex: 1; min-width: 150px; height: 32px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--dshu-line-2); background: var(--dshu-card-2); color: var(--dshu-fg); font: inherit; font-size: 12.5px; outline: none; }
    .dsu-rbsearch::placeholder { color: var(--dshu-dim); opacity: 0.9; }
    .dsu-rbsearch:focus { border-color: var(--dshu-accent); box-shadow: 0 0 0 2px rgba(101, 116, 255, 0.14); }
    .dsu-rbcount { flex: none; margin-left: auto; font-size: 11.5px; color: var(--dshu-dim); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .dsu-rbnotes { margin: 8px 0; font-size: 11.5px; line-height: 1.55; color: var(--dshu-dim); }
    .dsu-rblist { display: grid; grid-template-columns: repeat(auto-fill, minmax(215px, 1fr)); gap: 5px; max-height: 226px; overflow-x: hidden; overflow-y: auto; padding: 2px 3px 2px 0; scrollbar-width: thin; scrollbar-color: var(--dshu-line-2) transparent; }
    .dsu-rbopt { display: flex; align-items: center; gap: 7px; min-width: 0; min-height: 32px; padding: 4px 8px; border-radius: 8px; border: 1px solid transparent; cursor: pointer; font-size: 12px; }
    .dsu-rbopt:hover { background: rgba(255, 255, 255, 0.04); }
    .dshu-page[data-scheme='light'] .dsu-rbopt:hover { background: rgba(15, 23, 42, 0.045); }
    .dsu-rbopt.on { background: rgba(101, 116, 255, 0.13); border-color: rgba(124, 138, 255, 0.38); }
    .dshu-page[data-scheme='light'] .dsu-rbopt.on { background: #e8edff; border-color: rgba(67, 84, 230, 0.34); }
    .dsu-rbopt.off { opacity: 0.58; cursor: not-allowed; }
    .dsu-rbopt input { flex: none; width: 13px; height: 13px; margin: 0; accent-color: var(--dshu-accent); }
    .dsu-rbver { flex: none; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; font-weight: 600; color: var(--dshu-fg); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .dsu-rbtag { flex: none; padding: 1px 5px; border-radius: 5px; border: 1px solid rgba(245, 165, 36, 0.28); background: rgba(245, 165, 36, 0.075); color: var(--dshu-warn-text); font-size: 10px; line-height: 1.55; white-space: nowrap; }
    .dsu-rbstate { min-width: 0; margin-left: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10.5px; color: var(--dshu-dim); }
    .dsu-rbopt.on .dsu-rbstate { color: var(--dshu-accent-text); font-weight: 600; }
    .dsu-rbstate.off { color: var(--dshu-warn-text); }
    .dsu-rbempty { grid-column: 1 / -1; padding: 17px 8px; text-align: center; color: var(--dshu-dim); font-size: 12px; line-height: 1.6; }
    .dsu-rbfoot { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--dshu-line); }
    .dsu-rbchosen { font-size: 11.5px; color: var(--dshu-fg-2); font-variant-numeric: tabular-nums; }
    .dsu-rbgrow { flex: 1; }
    .dsu-rbfoot .dsu-btn { height: 29px; padding: 0 12px; font-size: 12px; }
    .dsu-rbfoot .dsu-act { cursor: pointer; }

    /* Restore points are explicit snapshots: copying a package is not the same
       promise as a host transaction. Keep the scope and recovery state visible. */
    .dsu-restores { margin-top: 12px; padding: 13px; border-radius: 12px; border: 1px solid var(--dshu-line); background: var(--dshu-card-2); }
    .dsu-rhead { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 4px 12px; }
    .dsu-rhead b { font-size: 13px; color: var(--dshu-fg); }
    .dsu-rnote { margin: 6px 0 9px; color: var(--dshu-dim); font-size: 11.5px; line-height: 1.55; }
    .dsu-rlist { display: flex; flex-direction: column; gap: 6px; }
    .dsu-ritem { display: flex; align-items: center; flex-wrap: wrap; gap: 7px 10px; padding: 8px 9px; border-radius: 9px; border: 1px solid var(--dshu-line); background: var(--dshu-detail); }
    .dsu-rmain { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; min-width: 190px; flex: 1; }
    .dsu-rmain b { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; color: var(--dshu-fg); }
    .dsu-rarrow { color: var(--dshu-dim); font-size: 11px; }
    .dsu-rtag { padding: 1px 6px; border-radius: 6px; font-size: 10.5px; border: 1px solid var(--dshu-line-2); color: var(--dshu-fg-2); }
    .dsu-rtag.ready { color: var(--dshu-accent-text); border-color: rgba(124, 138, 255, 0.32); background: rgba(101, 116, 255, 0.09); }
    .dsu-rtag.restored { color: var(--dshu-good-text); border-color: rgba(62, 207, 132, 0.28); background: rgba(62, 207, 132, 0.075); }
    .dsu-rtag.needs-recovery { color: var(--dshu-warn-text); border-color: rgba(245, 165, 36, 0.3); background: rgba(245, 165, 36, 0.08); }
    .dsu-rmeta { display: flex; flex-wrap: wrap; gap: 2px 8px; width: 100%; color: var(--dshu-dim); font-size: 11px; line-height: 1.5; }
    .dsu-rdesc { margin: 8px 0 0; color: var(--dshu-dim); font-size: 11.5px; line-height: 1.55; }
    .dsu-ractions { display: flex; gap: 6px; flex-wrap: wrap; margin-left: auto; }
    .dsu-ractions .dsu-act { cursor: pointer; }
    .dsu-ractions .dsu-act.danger { color: var(--dshu-bad); }
    .dsu-ractions .dsu-act:disabled { cursor: not-allowed; opacity: 0.55; }

    /* The loaded updater package version stays visible below the pager. */
    .dsu-versionbar { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 7px; padding: 8px 18px 9px; border-top: 1px solid var(--dshu-line); color: var(--dshu-dim); background: rgba(255, 255, 255, 0.008); font-size: 11.5px; line-height: 1.5; }
    .dsu-versionname { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: 0.01em; opacity: 0.82; }
    .dsu-versionnum { color: var(--dshu-fg-2); font-weight: 620; font-variant-numeric: tabular-nums; }
    .dsu-versiondot { width: 3px; height: 3px; border-radius: 50%; background: var(--dshu-dim); opacity: 0.65; }
    @container dsu-page (max-width: 560px) {
      .dsu-rblist { grid-template-columns: minmax(0, 1fr); max-height: 210px; }
      .dsu-rbmeta { white-space: normal; }
    }
    `;
