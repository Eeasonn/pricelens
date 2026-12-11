# Onboarding Tour & Auto-Benchmark Direct Split (2026-12-11)

## Goal
1. Provide a restrained, zero-filler first-login interactive guide (`OnboardingTour`) for new viewers and admins, paired with a permanent top-right header pill (`使用引导`) to re-trigger the tour at any time.
2. Elevate the highest-frequency analyst workflow — selecting Huawei products with automatic official benchmark pairing and splitting into per-Huawei product-group charts — from a hidden multi-step workaround to a natural one-click primary path.

## Decisions
- **First-Login Guide (`components/OnboardingTour.tsx`)**:
  - 4 steps for viewers (`scope-picker`, `display-views`, `chart-interact`, `detail-share`), 5 steps for admins (+ `admin-publish`).
  - Persisted per role bucket in `localStorage` (`LPL3.ui.onboardingV1.<bucket>`).
  - Auto-opens `450ms` after dashboard mount only if unseen, not suppressed via `?tour=0`, and no picker/modal/drawer is already open.
  - Restrained `DESIGN.md` chrome: `328px` white card (`color.canvas`), `1px` `hairline` border, `radius.modal`, `shadow.l5`, `selectAccent` `2px` spotlight ring with `rgba(23,23,23,0.34)` dim backdrop, single ink `#171717` primary CTA, tabular numerals for step counts (no `font.mono`).
  - Top-right `PageHeader` pill `使用引导` (`24px` height, `CompassOutlined`, dashboard-only, immediately left of `?`) re-opens the tour from step 1 on demand.
- **Auto-Benchmark Switch (`ProductPickerModal.tsx`)**:
  - Defaults to **ON** (`picker.autoBench = true` in session view state) and upgrades to a `24px` blue-selected switch pill (`自动带出对标`, `role="switch"`).
  - Turning OFF → ON immediately backfills all missing official benchmark competitors for currently selected items; turning ON → OFF preserves current selections.
  - Footer button (`picker-rec-toggle`) harmonizes copy to `对标已齐 (X/Y)` / `补齐对标 (X/Y)` while retaining hover preview (`RecommendPopover`) and one-click toggle.
- **Direct Split-to-Charts Flow (`ProductPickerModal.tsx` + `GroupCardList.tsx` + `mainsUndo.tsx`)**:
  - When ≥ 2 Huawei products are selected in the workspace and `splitSelectionsByBenchmark` produces ≥ 2 groups, the footer reveals a secondary `合并为 1 组` button alongside the primary ink CTA `按我司对标拆为 K 组` (with hover group-breakdown preview).
  - Clicking `按我司对标拆为 K 组` directly commits the K groups to `FiltersContext`, switches to Product Group (`compare`) view, closes the picker immediately, and displays a dismissible `DashboardSplitUndoBar` above the main chart with one-click `撤回拆组`.
  - In List View (`GroupCardList.tsx`), the splittable group action moves from the cramped `26px` top tab header to a full-width card footer strip (`group-split-strip`) so group names never truncate.
  - Per user decision (2026-12-11), no separate split shortcut is added on the main Dashboard chart cards.
