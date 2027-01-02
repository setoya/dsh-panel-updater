// Theme and semantic-colour assertions for the updater panel.
//
// The panel owns a scoped palette on .dshu-page with explicit dark defaults and
// a light override. Status hues and destructive controls must stay legible even
// when a community theme changes its own alias tokens.
import { readFileSync } from 'node:fs';

const src = readFileSync(process.argv[2], 'utf8');
const start = src.indexOf('const CSS = `');
if (start < 0) throw new Error('CSS block not found');
const css = src.slice(start + 'const CSS = `'.length, src.indexOf('`;', start + 12));

const failures = [];
let passed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
};
const block = (selector) => {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) return '';
  return css.slice(at, css.indexOf('}', at) + 1);
};
const declarations = (text) => Object.fromEntries(
  [...text.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/gi)].map((m) => [m[1], m[2].trim()]),
);
const dark = declarations(block('.dshu-page'));
const light = declarations(block(".dshu-page[data-scheme='light']"));
const combined = { ...dark, ...light };

// 1. Both palettes are real, local to the panel, and carry the complete core set.
const core = ['fg', 'fg-2', 'accent', 'accent-text', 'good', 'good-text', 'bad', 'warn', 'warn-text', 'card', 'detail', 'sheet', 'line', 'line-2', 'bg'];
for (const [scheme, tokens] of [['dark', dark], ['light', light]]) {
  const missing = core.filter((name) => !tokens[`--dshu-${name}`]);
  check(`${scheme} palette defines the ${core.length} core tokens`, missing.length === 0, missing.join(', '));
}
check('panel fills its pane and exposes a container query for row layout', /\.dshu-page\.dsu-shell\s*\{\s*container-type:\s*inline-size;\s*container-name:\s*dsu-page;\s*\}/.test(css));

// 2. Semantic status hues are fixed literals in both palettes, never theme tokens.
for (const name of ['good', 'warn', 'bad']) {
  for (const [scheme, tokens] of [['dark', dark], ['light', light]]) {
    const value = tokens[`--dshu-${name}`] ?? '';
    check(`${scheme} --dshu-${name} is a fixed hex hue`, /^#[0-9a-f]{6}$/i.test(value), value || 'missing');
  }
}

// 3. Raw DSH aliases are allowed only in the dark default declaration of --dshu-fg;
//    every other colour must resolve through the panel's own scoped tokens.
const rawAliasUses = [...css.matchAll(/var\(--dsw-alias-[a-z0-9-]+/g)];
check('raw DSH alias tokens are used only for the primary foreground', rawAliasUses.length === 1 && /^var\(--dsw-alias-label-primary/.test(dark['--dshu-fg'] ?? ''), `${rawAliasUses.length} use(s)`);

// 4. Filled actions carry their own foreground. This prevents a light theme's
//    dark body colour leaking onto a saturated fill.
check('accent button declares white text in both schemes', /\.dsu-btn-accent\s*\{[^}]*color:\s*#ffffff/.test(css) && /data-scheme='light'\]\s*\.dsu-btn-accent\s*\{[^}]*color:\s*#ffffff/.test(css));
check('bulk uninstall is solid red with white text', /\.dsu-btn\.dsu-bulk\s*\{[^}]*color:\s*#ffffff[^}]*background:\s*#dc2626/.test(css) && /data-scheme='light'\]\s*\.dsu-btn\.dsu-bulk\s*\{[^}]*color:\s*#ffffff[^}]*background:\s*#dc2626/.test(css));
check('armed bulk uninstall stays legible in both schemes', /data-scheme='light'\]\s*\.dsu-btn\.dsu-bulk\.on\s*\{[^}]*color:\s*#ffffff[^}]*background:\s*#b91c1c/.test(css));
check('repair and upgrade buttons carry semantic foreground colours', /\.dsu-btn-repair\s*\{[^}]*color:\s*var\(--dshu-warn-text\)/.test(css) && /\.dsu-btn-up\s*\{[^}]*color:\s*var\(--dshu-accent-text\)/.test(css));

// 5. Light-theme switch knob cannot inherit a transparent theme surface.
check('switch knob is an opaque literal', /\.dsu-switch\s+\.knob\s*\{[^}]*background:\s*#f5f6fa/.test(css));
check('switch on-state uses the scoped accent', /\.dsu-switch\.on\s*\{[^}]*background:\s*var\(--dshu-accent\)/.test(css));

// 6. The active list layout has four data columns plus a per-row enable switch.
//    Its reflow is driven by the pane's own inline size, not the window width.
check('wide rows keep four data columns and a fixed enable-switch column', /\.dshu-page \.dsu-row\s*\{[^}]*grid-template-columns:\s*20px\s+minmax\(0, 1\.57fr\)\s+minmax\(0, 0\.56fr\)\s+minmax\(0, 0\.77fr\)\s+minmax\(0, 1fr\)\s+96px/.test(css));
check('desktop-width rows keep the switch column and compensate column spacing', /@container dsu-page \(min-width:\s*720px\)/.test(css) && /@container dsu-page \(min-width:\s*720px\) and \(max-width:\s*880px\)/.test(css));
check('only truly narrow rows reflow by pane container with a visible switch', /@container dsu-page \(max-width:\s*719\.98px\)/.test(css) && /grid-template-areas:\s*'pick name power'\s*'pick health status'\s*'pick vers status'/.test(css));
check('row hover and open states use scoped backgrounds', /\.dsu-item\.open\s*>\s*\.dsu-row\s*\{[^}]*background:\s*var\(--dshu-open\)/.test(css));

// 7. Sheets are viewport-aware and offset below the Electron title bar.
check('sheet overlay clears the title-bar strip', /\.dsu-overlay\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;[^}]*padding:\s*64px 34px 24px/.test(css));
check('sheet has a viewport-bounded scroll area', /\.dsu-sheet\s*\{[^}]*max-height:\s*calc\(100vh - 88px\);[^}]*overflow-y:\s*auto/.test(css));

// 8. The sidebar glyph lives outside .dshu-page and paints dots with literals.
const glyphLiterals = [...src.matchAll(/background:\s*'(#[0-9a-f]{6})'/gi)].map((m) => m[1]);
check('sidebar glyph paints at least red, amber and blue dots', glyphLiterals.length >= 3 && ['#dc2626', '#c2760c', '#4a63c8'].every((c) => glyphLiterals.includes(c)), glyphLiterals.join(', '));
check('runtime probes the host scheme', /dataset\.scheme\s*=/.test(src));

// 9. The logo is the original transparent periwinkle SVG, not a generated tile.
const svg = readFileSync(new URL('../icon.svg', import.meta.url), 'utf8');
check('icon.svg keeps the original transparent background and #3f74c9 stroke', /fill="none"/.test(svg) && /#3f74c9/i.test(svg) && !/<rect[^>]+fill="#0f172a"/i.test(svg));

// 10. Do not mistake "installed on disk" for "loaded by the running process".
check('footer distinguishes installed and running updater versions', /updaterVersionMismatch/.test(src) && /已安装 v\$\{installedUpdaterVersion/.test(src) && /运行中 v\$\{updaterVersion/.test(src) && /重启 DSH 后加载/.test(src));
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
check('market badge uses the official worker-backed endpoint instead of the rate-limited origin', /img\.shields\.io\/endpoint\?url=https%3A%2F%2Fdshopen\.polang\.workers\.dev%2Fbadge%2Fdsh-panel-updater\.json/.test(readme) && !/url=https%3A%2F%2Fdshopen\.org%2Fbadge/.test(readme));

if (failures.length > 0) {
  console.log(`FAIL (${failures.length}):`);
  for (const item of failures) console.log(`  - ${item}`);
  process.exitCode = 1;
} else {
  console.log(`OK: ${passed} theme/shell checks passed (${Object.keys(dark).length} dark tokens, ${Object.keys(light).length} light tokens)`);
}
