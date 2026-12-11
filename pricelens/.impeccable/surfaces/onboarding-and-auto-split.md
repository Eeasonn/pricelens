# Onboarding Tour, Bottom Undo Slot & Auto-Benchmark Split Flow (2026-12-11 v2)

## Decisions
- **Zero-Shift Bottom Footer Undo Slot (`GroupCardList.tsx`, `mainsUndo.tsx`)**:
  - Both `MainsUndoBar` (delete group / remove row / clear / rename / template) and `group-split-undo-bar` move out of the top of the card list into the bottom footer's empty middle flex slot (`[+ 添加产品组] [撤销/撤回 32px 固定槽] [清空] [应用]`).
  - Eliminates vertical layout shift so continuous clicking of card `×` delete buttons never triggers accidental undo clicks.
- **Staged Split-Back-to-List (`ProductPickerModal.tsx`)**:
  - Clicking primary CTA `按我司对标拆为 K 组` in the workspace writes the K split groups into `stagedMains`, returns to List View with `group-split-undo-bar` in the bottom footer middle slot, and waits for explicit `应用` to commit to Dashboard (no Dashboard-level split undo banner).
- **Footer-Left `自动带出对标` & Minimal Row `对标` Badge (`ProductPickerModal.tsx`, `TierBoardView.tsx`, `ProductCascade.tsx`)**:
  - Deleted redundant `对标已齐 / 补齐对标` (`picker-rec-toggle`) button and moved `自动带出对标` (`ws-auto-bench`) from top toolbar to bottom-left footer next to `已选 N 款` (default ON, instant retroactive backfill on OFF→ON).
  - First workspace entry automatically pops a concise graphic + text popover (`ws-auto-bench-guide`, `LPL3.ui.wsAutoBenchTipV3`, accompanied by a soft blue ring on `ws-auto-bench`) showing an `已默认开启` status badge, a visual `[✓ 我司产品 → ✓ 对标竞品]` schematic, and a replica `对标` pill explaining row-end single-item toggling; auto-dismisses on `知道了` / `×` / `Esc` / toggle / first product selection, and reuses the same visual card on hover.
  - Inline row benchmark buttons in both `TierBoardView` and `ProductCascade` render as pure, simple `对标` pills (white outline when missing, soft blue fill when active; zero `+`, zero `✓`, no price-side checkmark icon).
- **Fine-Grained Interactive Onboarding Tour (`OnboardingTour.tsx`)**:
  - Upgraded to 7 steps (viewer) / 8 steps (admin) that live-open the Product Picker (List → 2D Matrix Workspace → Workspace Footer) and close it cleanly before continuing through Chart Tool Row, Canvas Gestures (range brush + double-click pin week), Detail Table / Export / Share, and Admin Publish Isolation.
  - Re-triggerable anytime via top-right `PageHeader` `使用引导` pill (dashboard-only).
