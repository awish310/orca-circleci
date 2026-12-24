export const STYLE = `
/* Orca's tokens carry no success or warning colour, so CI states get their own palette,
   keyed off the light/dark class Orca sets on <html>. */
:root {
  --cci-pass: #1a7f37;
  --cci-fail: #cf222e;
  --cci-hold: #9a6700;
  --cci-run: #0969da;
  --cci-idle: var(--orca-muted-foreground);
  --cci-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  /* What the sticky column header has to clear. main.ts overwrites this with the toolbar's
     measured height; this value only has to carry the first paint. */
  --cci-toolbar-h: 48px;
}

html.dark {
  --cci-pass: #3fb950;
  --cci-fail: #f85149;
  --cci-hold: #d29922;
  --cci-run: #58a6ff;
}

body {
  margin: 0;
  color: var(--orca-foreground);
  background: var(--orca-background);
  font: 13px var(--orca-font-sans);
}

.cci-dashboard {
  /* No top padding — the sticky toolbar owns it, so nothing shows above it mid-scroll. */
  padding: 0 16px 24px;
}

.cci-toolbar {
  position: sticky;
  top: 0;
  /* Above the column header, which stops just below it. */
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 8px;
  /* Pulled back out to the gutters, or rows would scroll through the padding beside it. */
  margin: 0 -16px 10px;
  padding: 12px 16px 10px;
  background: var(--orca-background);
}

.cci-filters {
  display: flex;
  gap: 4px;
}

.cci-filter {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: inherit;
  padding: 4px 11px;
  border: 1px solid var(--orca-border);
  border-radius: 999px;
  background: var(--orca-secondary);
  color: var(--orca-secondary-foreground);
  cursor: pointer;
  transition: background 120ms, border-color 120ms;
}

.cci-filter:hover {
  border-color: var(--orca-ring);
}

/* The three status filters carry the same glyph and colour as the rows they select. */
.cci-filter[data-filter='failure']::before {
  content: '✕';
  color: var(--cci-fail);
}

.cci-filter[data-filter='approval']::before {
  content: '▲';
  color: var(--cci-hold);
}

.cci-filter[data-filter='running']::before {
  content: '●';
  color: var(--cci-run);
}

.cci-filter[aria-pressed='true'] {
  background: var(--orca-primary);
  color: var(--orca-primary-foreground);
  border-color: var(--orca-primary);
}

.cci-filter[aria-pressed='true']::before {
  color: inherit;
}

.cci-filter:focus-visible,
select:focus-visible,
button:focus-visible {
  outline: 2px solid var(--orca-ring);
  outline-offset: 1px;
}

select[data-repo-select] {
  font: inherit;
  padding: 4px 8px;
  border: 1px solid var(--orca-input);
  border-radius: var(--orca-radius);
  background: var(--orca-background);
  color: var(--orca-foreground);
}

/* Pushed to the far end of the toolbar: these act on the table, not on what it contains. */
.cci-actions {
  display: flex;
  gap: 4px;
  margin-left: auto;
}

.cci-actions button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: inherit;
  font-size: 12px;
  padding: 4px 10px;
  border: 1px solid var(--orca-border);
  border-radius: var(--orca-radius);
  background: transparent;
  color: var(--orca-muted-foreground);
  cursor: pointer;
  transition: color 120ms, border-color 120ms;
}

.cci-actions button:hover {
  color: var(--cci-run);
  border-color: var(--cci-run);
}

/* The same chevrons a row wears when it is shut and when it is open. */
.cci-bulk-expand::before {
  content: '▾';
  font-size: 10px;
}

.cci-bulk-collapse::before {
  content: '▸';
  font-size: 10px;
}

.cci-refresh::before {
  content: '↻';
  /* Transformable only as a box, and the spin below needs one. */
  display: inline-block;
  font-size: 12px;
}

/* The label never changes width, so the glyph carries the in-flight state on its own. */
.cci-refresh[disabled] {
  cursor: default;
  opacity: 0.7;
}

.cci-refresh[disabled]::before {
  animation: cci-spin 900ms linear infinite;
}

@keyframes cci-spin {
  to {
    transform: rotate(360deg);
  }
}

/* Not a control — paging is the scroll. This only reports, so it reads as muted text. */
.cci-more {
  display: flex;
  justify-content: center;
  padding: 14px 0 4px;
  color: var(--orca-muted-foreground);
  font-size: 12px;
}

.cci-checked {
  color: var(--orca-muted-foreground);
  font-size: 11px;
  margin-bottom: 8px;
}

.cci-table {
  width: 100%;
  border-collapse: collapse;
}

.cci-table th {
  position: sticky;
  top: var(--cci-toolbar-h);
  z-index: 1;
  text-align: left;
  padding: 6px 10px;
  background: var(--orca-background);
  border-bottom: 1px solid var(--orca-border);
  color: var(--orca-muted-foreground);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.cci-row td {
  padding: 5px 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--orca-border) 55%, transparent);
  cursor: pointer;
}

.cci-row:hover td {
  background: color-mix(in srgb, var(--orca-foreground) 5%, transparent);
}

.cci-row[data-row-open='true'] td {
  background: color-mix(in srgb, var(--orca-foreground) 4%, transparent);
  border-bottom-color: transparent;
}

/* The chevron rides the toggle button, not the cell: display:flex on a <td> drops it out of
   the table's column layout and the branch column renders as its own boxed strip. */
.cci-toggle::before {
  content: '▸';
  color: var(--orca-muted-foreground);
  font-size: 10px;
}

.cci-row[data-row-open='true'] .cci-toggle::before {
  content: '▾';
}

.cci-cell-status {
  width: 1%;
  white-space: nowrap;
}

/* One pill per state: colour, glyph and tint together, so Failed is findable at a glance.
   The glyph inherits its colour, so each state needs only a colour rule and a content rule. */
.cci-status-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px 2px 7px;
  border-radius: 999px;
  color: var(--cci-idle);
  background: color-mix(in srgb, var(--cci-idle) 12%, transparent);
  font-size: 12px;
}

.cci-status-pill::before,
.cci-job-status::before {
  content: '○';
  margin-right: 6px;
}

[data-status='passed'] .cci-status-pill,
.cci-job-status[data-status='passed'] {
  color: var(--cci-pass);
}

[data-status='passed'] .cci-status-pill {
  background: color-mix(in srgb, var(--cci-pass) 13%, transparent);
}

[data-status='passed'] .cci-status-pill::before,
.cci-job-status[data-status='passed']::before {
  content: '✓';
}

[data-status='failed'] .cci-status-pill,
.cci-job-status[data-status='failed'] {
  color: var(--cci-fail);
  font-weight: 600;
}

[data-status='failed'] .cci-status-pill {
  background: color-mix(in srgb, var(--cci-fail) 15%, transparent);
}

[data-status='failed'] .cci-status-pill::before,
.cci-job-status[data-status='failed']::before {
  content: '✕';
}

[data-status='held'] .cci-status-pill,
.cci-job-status[data-status='held'] {
  color: var(--cci-hold);
}

[data-status='held'] .cci-status-pill {
  background: color-mix(in srgb, var(--cci-hold) 15%, transparent);
}

[data-status='held'] .cci-status-pill::before,
.cci-job-status[data-status='held']::before {
  content: '▲';
}

[data-status='running'] .cci-status-pill,
.cci-job-status[data-status='running'] {
  color: var(--cci-run);
}

[data-status='running'] .cci-status-pill {
  background: color-mix(in srgb, var(--cci-run) 15%, transparent);
}

[data-status='running'] .cci-status-pill::before,
.cci-job-status[data-status='running']::before {
  content: '●';
  animation: cci-pulse 1.4s ease-in-out infinite;
}

@keyframes cci-pulse {
  50% {
    opacity: 0.35;
  }
}

@media (prefers-reduced-motion: reduce) {
  [data-status='running'] .cci-status-pill::before,
  .cci-job-status[data-status='running']::before {
    animation: none;
  }
}

/* A failed pipeline also marks its whole row, so scanning the left edge finds it. */
.cci-row[data-status='failed'] td:first-child {
  box-shadow: inset 2px 0 0 var(--cci-fail);
}

/* Branch absorbs the slack; every other column shrinks to its content. */
.cci-cell-branch {
  width: 100%;
}

.cci-cell-repo,
.cci-cell-trigger {
  color: var(--orca-muted-foreground);
  white-space: nowrap;
}

.cci-cell-created {
  color: var(--orca-muted-foreground);
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* Stretched so the whole branch cell toggles, not just the width of the text. */
.cci-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  font: 12px var(--cci-mono);
  border: none;
  background: none;
  color: var(--orca-foreground);
  cursor: pointer;
  padding: 0;
  text-align: left;
  text-decoration: none;
}

.cci-toggle:hover {
  color: var(--cci-run);
}

.cci-detail-cell {
  background: var(--orca-card);
  color: var(--orca-card-foreground);
  padding: 10px;
  box-shadow: inset 2px 0 0 var(--orca-border);
}

.cci-workflow {
  border: 1px solid var(--orca-border);
  border-radius: var(--orca-radius);
  padding: 8px 10px;
  margin-bottom: 8px;
}

.cci-workflow:last-child {
  margin-bottom: 0;
}

.cci-workflow-header {
  font-weight: 500;
  margin-bottom: 6px;
}

.cci-job {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 0;
}

.cci-job-status {
  color: var(--cci-idle);
  min-width: 70px;
  font-size: 12px;
}

.cci-job-name {
  flex: 1;
  font-family: var(--cci-mono);
  font-size: 12px;
}

/* Each action states its own verb and carries a glyph for it; tone separates the three kinds:
   tinted-solid = it changes CircleCI, outlined = it only shows you something, plain = it backs out. */
.cci-job button,
.cci-workflow-actions button,
.cci-approval button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: inherit;
  white-space: nowrap;
  padding: 3px 10px;
  border: 1px solid var(--orca-border);
  border-radius: var(--orca-radius);
  background: var(--orca-secondary);
  color: var(--orca-secondary-foreground);
  cursor: pointer;
  transition: background 120ms, border-color 120ms;
}

.cci-job button:hover:not(:disabled),
.cci-workflow-actions button:hover:not(:disabled) {
  border-color: var(--orca-ring);
}

button:disabled {
  opacity: 0.5;
  cursor: default;
}

.cci-approve {
  background: color-mix(in srgb, var(--cci-pass) 18%, transparent);
  color: var(--cci-pass);
  border-color: color-mix(in srgb, var(--cci-pass) 45%, transparent);
  font-weight: 500;
}

.cci-approve::before {
  content: '✓';
}

.cci-approve:hover:not(:disabled) {
  background: color-mix(in srgb, var(--cci-pass) 28%, transparent);
  border-color: var(--cci-pass);
}

/* The one irreversible action on the page, so it is the only solid-filled button. */
.cci-confirm {
  background: var(--cci-pass);
  color: var(--orca-background);
  border-color: var(--cci-pass);
  font-weight: 600;
}

.cci-confirm::before {
  content: '✓';
}

.cci-cancel-approve::before {
  content: '←';
}

.cci-why {
  color: var(--cci-fail);
  background: transparent;
  border-color: color-mix(in srgb, var(--cci-fail) 40%, transparent);
}

.cci-why::before {
  content: '✕';
}

.cci-why:hover:not(:disabled) {
  background: color-mix(in srgb, var(--cci-fail) 12%, transparent);
}

.cci-job-open {
  background: transparent;
}

.cci-job-open::after {
  content: '↗';
  color: var(--orca-muted-foreground);
}

.cci-rerun::before,
.cci-rerun-failed::before {
  content: '↻';
}

.cci-rerun-failed {
  color: var(--cci-fail);
  border-color: color-mix(in srgb, var(--cci-fail) 40%, transparent);
  background: transparent;
}

.cci-cancel {
  color: var(--cci-fail);
  background: transparent;
  border-color: color-mix(in srgb, var(--cci-fail) 40%, transparent);
}

.cci-cancel::before {
  content: '■';
  font-size: 9px;
}

.cci-cancel:hover:not(:disabled) {
  background: color-mix(in srgb, var(--cci-fail) 12%, transparent);
}

.cci-workflow-actions {
  display: flex;
  gap: 6px;
  margin-top: 8px;
}

.cci-failures {
  margin-top: 4px;
  padding: 6px 9px;
  background: var(--orca-popover);
  color: var(--orca-popover-foreground);
  border-left: 2px solid var(--cci-fail);
  border-radius: var(--orca-radius);
  font-family: var(--cci-mono);
  font-size: 12px;
}

.cci-failure-classname {
  color: var(--cci-fail);
}

.cci-failure-message {
  color: var(--orca-muted-foreground);
  white-space: pre-wrap;
}

.cci-error {
  display: flex;
  gap: 8px;
  padding: 10px 12px;
  margin-bottom: 10px;
  border: 1px solid color-mix(in srgb, var(--cci-fail) 50%, transparent);
  border-left-width: 3px;
  border-radius: var(--orca-radius);
  background: color-mix(in srgb, var(--cci-fail) 10%, var(--orca-card));
  color: var(--orca-card-foreground);
}

.cci-error::before {
  content: '✕';
  color: var(--cci-fail);
  font-weight: 600;
}
`
