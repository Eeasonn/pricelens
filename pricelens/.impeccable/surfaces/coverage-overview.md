# Surface Decision: Coverage Overview

> **状态（2026-12-03）：独立页 `?p=coverage` 已退场，并入「数据管理 → 产品覆盖」。**
> Eason：「我需要这个是在数据管理界面的功能，不用在外面多加一个页签去承载这个呈现」——页头不再有「覆盖总览」页签，
> `pages/CoverageOverview.tsx` 已删除。覆盖数据仍在：`dataModel/coverageOverview.ts` 的
> `buildIndustryCountryPlatforms(产业)` 供 产品覆盖 顶部「当前国家平台小卡片」使用；再一轮纠偏后顶部
> **只显示当前选中的单国家**，不出各国家 / 地区部矩阵（见 `admin-product-tree.md` 第七轮）。
> 下方各条是独立页时期的目标与数据边界，作为口径留档。


- **Goal**: Give executives and operators a single, scannable global overview of what PriceLens currently monitors: which countries, which e-commerce platforms, which industries, and which brands & product models/configs — with 1-click drill-down into `价格走势` for any country, industry, or brand.
- **Navigation**: Added `覆盖总览` (`coverage`) alongside `价格走势` (`dashboard`) as a two-tab quiet text navigation in `PageHeader` (available to all roles including `viewer`). Default landing page remains `价格走势` (`dashboard`).
- **Visual System**:
  - Strictly uses `pricelens/src/theme/tokens.ts` (`color.canvas`, `color.canvasSoft`, `color.hairline`, `color.ink`, `color.body`, `color.mute`, `selectSoft`, `selectSoftInk`, `brandColorOf`).
  - All visible numbers (`25`, `55`, `689`, `W48`, percentages, counts) use the UI font with `tabular-nums` (`.tnum`) — never monospace.
  - Restrained executive density: 5 compact KPI cards → lightweight region/industry/search bar → Country × Platform × Industry heatmap matrix (with optional Region Card grid toggle) → 2-column Brand Landscape + Brand Product Directory.
- **Data Boundaries**:
  - 100% derived dynamically from the live DataPack (`dimRegion`, `dimChannel`, `dimProduct`, `dimTime`, `dimPromo`, `factPriceWeekly`).
  - Zero hardcoded country/platform/brand/model logic; updates automatically when new countries, platforms, or models are imported.
