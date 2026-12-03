# Surface Decision: Coverage Overview (`?p=coverage`)

- **Goal**: Give executives and operators a single, scannable global overview of what PriceLens currently monitors: which countries, which e-commerce platforms, which industries, and which brands & product models/configs — with 1-click drill-down into `价格走势` for any country, industry, or brand.
- **Navigation**: Added `覆盖总览` (`coverage`) alongside `价格走势` (`dashboard`) as a two-tab quiet text navigation in `PageHeader` (available to all roles including `viewer`). Default landing page remains `价格走势` (`dashboard`).
- **Visual System**:
  - Strictly uses `pricelens/src/theme/tokens.ts` (`color.canvas`, `color.canvasSoft`, `color.hairline`, `color.ink`, `color.body`, `color.mute`, `selectSoft`, `selectSoftInk`, `brandColorOf`).
  - All visible numbers (`25`, `55`, `689`, `W48`, percentages, counts) use the UI font with `tabular-nums` (`.tnum`) — never monospace.
  - Restrained executive density: 5 compact KPI cards → lightweight region/industry/search bar → Country × Platform × Industry heatmap matrix (with optional Region Card grid toggle) → 2-column Brand Landscape + Brand Product Directory.
- **Data Boundaries**:
  - 100% derived dynamically from the live DataPack (`dimRegion`, `dimChannel`, `dimProduct`, `dimTime`, `dimPromo`, `factPriceWeekly`).
  - Zero hardcoded country/platform/brand/model logic; updates automatically when new countries, platforms, or models are imported.
