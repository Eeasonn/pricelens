# Surface Decision: Dual-Mode Product Picker (`对标组` vs `自由选品`)

- **Date**: 2026-12-10
- **Owner**: Eason (approved Strategy 1, default = `对标组`, primary-config-per-model bulk expansion)
- **Branch**: `feat/free-picker-mode-20261210`
- **Scope**: `ProductPickerModal.tsx`, `FreePickerPanel.tsx`, `freeSelection.ts`, `GroupCardList.tsx`, `FilterBar/index.tsx`, `FiltersContext.tsx`, `urlSync.ts`, `combos.ts`

## Problem Statement
Previously, `ProductPicker` forced every product selection into a benchmark-group hierarchy (`1 main + N competitors` + benchmark matrix auto-matching). When users wanted to quickly select many products across brands (e.g. all Huawei models + all competitor models) for a **Placement Chart (`摆位图`)** or **Brand Columns (`品牌分图`)**, they hit four sources of cognitive friction:
1. Forced understanding of "product group", "main product", and "competitor benchmark matrix".
2. Read-only lock (`品牌/合并视图仅预览，请在「产品组」编辑`) blocking edits in Brand/Merge/Placement views.
3. Multi-step `List ⇄ Workspace` nested navigation.
4. Multi-add restricted to single brand + tier-only.

## Approved Decisions (2026-12-10)
1. **Explicit Dual Modes (Strategy 1)**:
   - Top bar of `ProductPicker` offers an explicit segmented mode switch: **`对标组`** (`group`) | **`自由选品`** (`free`).
   - **`对标组`**: Preserves 1vN benchmark comparison cards, benchmark matrix auto-matching, and group-based charts.
   - **`自由选品`**: Completely flat, manual multi-select picker with **zero** main-vs-competitor hierarchy, **zero** benchmark auto-matching, **zero** recommend popovers, and **zero** two-level list→edit navigation.
2. **Default Entry = `对标组`**:
   - First load, `reset()`, and legacy URLs without `pm=free` remain in `对标组` (`pickerMode: 'group'`).
   - Applying selections from `自由选品` sets `pickerMode: 'free'` (URL param `pm=free`), defaults chart display to `品牌分图` (if previously on `产品组`) or preserves `品牌 / 合并` and `趋势 / 摆位`, and supports selecting target view (`品牌分图 | 合并一图`, `趋势 | 摆位`) directly in the picker footer.
3. **Anti-Explosion Bulk Selection (`主力配置` Default)**:
   - Checking a Brand, Series, or Quick-Select chip (`全选我司` / `全选竞品`) defaults to selecting **1 primary config per visible model** (`主力配置`: prefers `dimDefaultPresentation` config for the country+industry, else the usable config with the most priced weeks in the country, else lowest priced usable config).
   - Users can toggle **`主力配置` | `全部配置`** at any time, or click individual config pills (including wearable `46mm / LTE` and tablet `12+512GB / 柔光屏`) right on each model row.
4. **Per-Mode Snapshot Preservation**:
   - Switching between `对标组` and `自由选品` saves each mode's selections per `(countryCode, industry)` in session memory so exploring a 25-product placement view in `自由选品` never destroys existing benchmark groups.

## Visual & Token Contract
- Uses strictly `src/theme/tokens.ts` (`color.*`, `selectSoft`, `selectSoftInk`, `selectAccent`, `radius.*`, `font.family` + `tabular-nums`, single ink primary CTA `应用`). Zero raw hex literals.
- Read-only bar in `GroupCardList` gains a 1-click `切到自由选品` shortcut alongside `去产品组编辑`.
- `FilterBar` trigger displays free-mode selections as `自由 · 共 N 款` instead of `共 N 组`.
