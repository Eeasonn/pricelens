# Onboarding Tour, Bottom Undo Slot & Auto-Benchmark Split Flow (2026-12-11 v3)

## Decisions
- **Zero-Shift Bottom Footer Undo Slot (`GroupCardList.tsx`, `mainsUndo.tsx`)**:
  - Both `MainsUndoBar` (delete group / remove row / clear / rename / template) and `group-split-undo-bar` sit inside the bottom footer's middle flex slot (`[+ 添加产品组] [撤销/撤回 32px 固定槽] [清空] [应用]`) so rapid card `×` clicks cause zero vertical shift.
- **Permanent Bottom-Right `添加产品组`, Left-Shifted Split & Auto Mini-Charts Tip (`ProductPickerModal.tsx`)**:
  - The workspace bottom-right primary black CTA is permanently `添加产品组` (or `应用产品组` when editing an existing group) — never renamed to `合并为 1 组` or displaced.
  - When ≥2 Huawei models are selected, `按我司对标拆为 K 组` sits one slot to the left (between `清空` and `添加产品组`) as a soft-blue action pill; on first appearance it auto-pops a pure-white opaque graphic popover (`ws-split-guide`, `LPL3.ui.wsSplitTipV1`) rendering 2–3 real-named mini SVG trend-chart cards (`ws-split-mini-chart`) + `[知道了]` / `[立即拆为 K 组]`, and reuses the same opaque mini-charts preview on hover. Clicking split writes the K groups back to List View (with bottom-slot `撤回拆组`) and waits for explicit `应用` to commit to Dashboard.
- **Platform-Aware Zero-Data Pruning (`aggregate.ts`, `tree.ts`, `tierPrice.ts`, `benchmark.ts`, `mainSelection.ts`, `FiltersContext.tsx`)**:
  - `pricedSkuSetForScope(countryCode, platform)` acts as the single cached source of truth for SKUs with ≥1 valid positive price on the active platform (`state.platform`, `null` = country default platform).
  - Product picker (`buildProductTree`, `currentPricesByGroup`, `groupsFromBenchmark`, `tiersOfScope`), default cards, and scope remapping exclude zero-data models/configs on the active platform (e.g., `AE / SHARAFDG` hides zero-data `Watch 5 42mm` & `Apple Watch SERIES 10`, showing `Watch 5 46mm`; switching to `NOON` reveals `42mm` & `SERIES 10` immediately).
- **Footer-Left `自动带出对标` Graphic Tip with One-Click Opt-Out (`ProductPickerModal.tsx`, `TierBoardView.tsx`, `ProductCascade.tsx`)**:
  - Deleted `对标已齐 / 补齐对标`; `自动带出对标` sits bottom-left next to `已选 N 款` (default ON).
  - First workspace entry pops an opaque white graphic + text popover (`ws-auto-bench-guide`, `LPL3.ui.wsAutoBenchTipV4`, paired with a soft blue halo on the switch) showing `已默认开启`, `[✓ 我司产品 → ✓ 对标竞品]`, replica `对标` pill, and two direct actions: **`关闭自动对标`** (instant opt-out for free-selection users) and **`保持开启`**. Hovering later reuses the same opaque graphic card.
  - Inline row benchmark pills render as clean plain text `对标` (no `+`, no `✓`, no price-side checkmark icon).
- **Hands-On Click-Through Interactive Onboarding Tour (`OnboardingTour.tsx`)**:
  - Concise 4-step (viewer) / 5-step (admin) interactive tour (`LPL3.ui.onboardingV2.<role>`) with a 4-slab click-through spotlight so users click the live UI directly and watch results apply underneath:
    1. **`1 个产品组 = 1 张走势图`** (visual group→chart diagram, click highlighted product entry to open picker).
    2. **Product Group List** (live counter `当前 N 个产品组 ↔ 底下 N 张走势图`, click `+ 添加产品组` or any card).
    3. **Hands-On Selection** (live 3-step checklist `① 选产品 → ② 添加产品组 → ③ 应用生效`, auto-advances when `应用` updates Dashboard underneath).
    4. **Chart Essentials** (3 compact chips: view switcher, drag range, double-click pin week).
    5. **Admin Publish Isolation** (admin-only).
  - Re-triggerable anytime via top-right `PageHeader` `使用引导` pill.
