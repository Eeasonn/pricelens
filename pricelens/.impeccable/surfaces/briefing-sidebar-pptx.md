# Surface Decision: Scoped Templates (T4+E1+M2) & F2 Report Mercury Pillar + W49 PPTX Export

Date: 2026-12-12  
Owner: Eason (approved `M2+S1` then upgraded collection UX to `F2` with naming `报告` / `加入报告`)

## 1. ProductPicker Scoped Templates (`T4 + E1 + M2`)
- **Two-row hierarchy (`T4`)**: Row 1 `本国` (light-blue 2-char label pill `#e8f1ff / #0053c2`, current country only) and Row 2 `公共` (neutral grey 2-char label pill `#f1f2f4 / #52525b`, industry-wide across countries, sorted by current-country availability with `avail/total` badge).
- **Independent inline expand (`E1`)**: Each row measures single-row overflow independently via offscreen probes + `ResizeObserver`. Clicking `+K ▾` wraps ONLY that row in place (`maxHeight: 112px`) without occluding group cards below.
- **Strict 10-template cap per scope**: `TEMPLATE_SCOPE_CAP = 10` independently for `本国` and `公共`. Reaching 10 blocks saving cleanly with an inline alert (`role="alert"`) instead of silently evicting the oldest template.
- **Inline template editing (`M2`)**: Clicking `✎` on any template chip snapshots the user's current `stagedMains`, loads that template's groups directly into `GroupCardList`, and opens a light-blue inline edit bar (`正在编辑模板`, name input, `本国/公共` switch, `保存覆盖`, `取消`). Saving or canceling restores the user's pre-edit selection cleanly.

## 2. F2 Report Vertical Mercury Pillar & W49 Native PPTX Export
- **Zero horizontal canvas tax (`0px` compression)**: Zero added buttons in `PageHeader` or `ChartContentBar`, and zero docked right rail. The Dashboard main canvas stays 100% full width at all times.
- **F2 Vertical Mercury Pillar (`FloatingQuickMenu.tsx`)**: Fused organically into the existing `#171717` right-edge metaball orb (`38px` wide pill at `right: 22px; bottom: 104px`):
  - **Top slot (blue `+`, `加入报告`)**: 1-click silent capture of the current chart (pulses the pillar + toast without interrupting multi-country workflow). Hover glides out a leftward dark pill (`加入报告 | 图+表 | 仅表`) with a pointer bridge.
  - **Middle slot (`📄 N`, `打开报告`)**: Only appears once `slides.length > 0 || decks.length > 0` (0-page clean state stays minimal with just 2 slots). Clicking opens/closes the zero-footprint floating **Report Composer Panel**.
  - **Bottom slot (`⋯` / `×`)**: Preserves the exact concentric SVG `feGaussianBlur + feColorMatrix` metaball leftward fan (`纠错模式`, `优化反馈`, `补充数据`). Opening tools closes the report panel and hides hover tooltips to prevent overlap.
- **Floating Report Composer Panel (`BriefingSidebar.tsx`, portal to `document.body`)**:
  - Defaults to a compact floating card (`356px` wide, `right: 72px; bottom: 84px`) beside the pillar, with a 1-click header toggle **`横轨` / `浮卡`** to switch to a bottom horizontal 16:9 filmstrip (`left: 20px; right: 74px; bottom: 20px`).
  - Supports Esc and click-outside dismissal, auto-grouped country section covers, inline title editing, saved decks (cap 10), 16:9 preview modal, and live **`调出修改`** (which auto-closes the panel so the user edits on the full-width canvas with the top light-blue `BriefingEditBanner`: `保存更新回报告` / `另存为新页` / `退出修改`).
- **Clean capture & W49 OpenXML `.pptx` exporter**: Strips `[data-export-hide="true"]` and hides `[data-export-hide="visibility"]`, converts ECharts canvases to 2× Retina PNGs, and builds `16:9` (`12192000 × 6858000 EMU`) native `.pptx` via `fflate.zipSync` (country covers + chart slides + native `<a:tbl>` detail tables).
