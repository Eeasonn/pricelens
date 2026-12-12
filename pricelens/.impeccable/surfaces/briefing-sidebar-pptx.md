# Surface Decision: Scoped Templates (T4+E1+M2) & Briefing Sidebar + W49 PPTX Export (S1)

Date: 2026-12-12  
Owner: Eason (approved `M2+S1；全部规划交付`)

## 1. ProductPicker Scoped Templates (`T4 + E1 + M2`)
- **Two-row hierarchy (`T4`)**: Row 1 `本国` (light-blue 2-char label pill `#e8f1ff / #0053c2`, current country only) and Row 2 `公共` (neutral grey 2-char label pill `#f1f2f4 / #52525b`, industry-wide across countries, sorted by current-country availability with `avail/total` badge).
- **Independent inline expand (`E1`)**: Each row measures single-row overflow independently via offscreen probes + `ResizeObserver`. Clicking `+K ▾` wraps ONLY that row in place (`maxHeight: 112px`) without occluding group cards below.
- **Strict 10-template cap per scope**: `TEMPLATE_SCOPE_CAP = 10` independently for `本国` and `公共`. Reaching 10 blocks saving cleanly with an inline alert (`role="alert"`) instead of silently evicting the oldest template.
- **Inline template editing (`M2`)**: Clicking `✎` on any template chip snapshots the user's current `stagedMains`, loads that template's groups directly into `GroupCardList`, and opens a light-blue inline edit bar (`正在编辑模板`, name input, `本国/公共` switch, `保存覆盖`, `取消`). Saving or canceling restores the user's pre-edit selection cleanly.

## 2. S1 Right Collapsible Briefing Sidebar & W49 Native PPTX Export
- **Docked collapsible rail (`S1`)**: Zero horizontal footprint on clean empty state (accessible via top header `简报篮` pill or `+ 收藏到简报`); expands to a sticky `312px` right sidebar when opened/collecting; collapses to a `36px` vertical right edge rail.
- **Unified collect entry**: Right-aligned split button `+ 收藏到简报 ▾` inside `ChartContentBar` supporting `仅收藏当前图`, `收藏「图 + 价格明细表」`, and `仅收藏价格明细表`.
- **Clean capture**: Clones DOM and strips `[data-export-hide="true"]` (`ChartToolRow`, `SplitScrollBar`) + hides `[data-export-hide="visibility"]` (per-panel `👁 < > ⋮⋮` chrome), converts ECharts canvases to inline PNGs, and rasterizes at 2× Retina.
- **Live re-edit loop (`调出修改`)**: Restores full `BriefingFilterRecipe` onto Dashboard with a light-blue `BriefingEditBanner` (`保存更新回简报` / `另存为新页` / `退出修改`).
- **W49 OpenXML `.pptx` exporter**: Zero-dependency browser builder via `fflate.zipSync`, matching `16:9` (`12192000 × 6858000 EMU`) pure-white layout: auto-grouped country section covers (`32pt` + `24pt` + `12pt`), centered chart PNG slides (`24pt` title + `12pt` footnote), and native editable `<a:tbl>` detail table slides.
