# Surface Decision: Price Detail · 候选对比与采信 (`admin-price-candidates`)

## Scope
Covers the candidate comparison, adjudication workbench, and adoption workflow across:
- `PriceAdjudicationView.tsx` + `/api/price-adjudication` & `/api/price-adjudication/<id>`（服务器模式默认分栏裁决台：队列聚焦「候选有价差」、折叠「同价候选」、多周 SVG 轨迹图、候选单选卡、`J`/`K`/`1`–`N`/`A` 快捷键、自动推进与底部即时撤销）
- `PriceDetailPage.tsx`（顶栏 `裁决 | 表格` 视图切换、表格降噪、颜色/店铺列、「只看多候选」筛选、异常模式「批量采信」）
- `CandidateModal.tsx`（表格视图与前台深链的候选对比弹层；`删除整组` 收进底部 `更多 ▾`）
- `TrendTables.tsx`（前台趋势表取价来源 `颜色 · 店铺 · 采集日期` 与有权限用户的 `N 个候选` 跳转入口）

## Aesthetic & Token Contract (`DESIGN.md` + `src/theme/tokens.ts`)
- Mounts inside `AdminProvider` (`filterBarTheme`), all controls `size="small"`.
- Typography: `adminFont` strictly `12px` body, `13px` (`600`) titles, `11px` secondary notes; NO body text above `14px`.
- Numeric alignment: Inter-first UI font + `.tnum` (`tabular-nums`) for all prices, deltas, dates, weeks, and counts. NO monospace for dates, weeks, or prices. Internal `行ID` never renders as a visible content column — appears only in hover tooltip (`title`) and destructive confirm dialogs.
- Palette & status:
  - Neutral canvas (`color.canvas`, `color.canvasSoft2`), hairline rules (`color.hairline`), no decorative gradients, no card-within-card nesting.
  - Status always carries explicit text labels (`取价中`, `已采信`, `套装`), never color alone.
  - Picked candidate row uses subtle tint (`selectSoft`) + `StatusTag tone="new"` (`取价中`); adopted row carries `StatusTag tone="ok"` (`已采信`) — when adopted row is also the picked row, both states are crystal clear.
  - Primary confirm CTA uses ink (`type="primary"` via `filterBarTheme`); destructive delete uses danger styling with explicit confirmation.
- Density & scrollbars: `.lpl-admin-table` 28px row density, unified global scrollbar rules (no per-component `scrollbar-width`/`scrollbar-color`).

## Information Hierarchy & Interactions
1. **Candidate Comparison Modal (`CandidateModal`, width 920px)**:
   - **Header summary strip**: `国家中文名 · 品牌 型号 配置 · 平台 · 周` + single-line callout showing current picked candidate (`当前取价：成交价 · 颜色 · 店铺 · 采集日期`，注明「人工采信」或「规则自动最低价」；若全部缺价/被超低价守卫过滤则诚实显示「当周无有效取价候选」).
   - **Load error handling**: Alert with retry button; never misreports load error as "no other candidates".
   - **Comparison table** sorted deterministically by `(采集日期, 颜色, 店铺, 版本说明, 行ID)` with display-only ordinal `#1, #2...` (never relies on `版本` column):
     - Columns: `#` (ordinal, hover shows `行ID`), `颜色`, `店铺`, `采集日期`, `成交价` (with `较取价候选 +X%` secondary note), `划线价`, `类型` (`裸机` / `套装` tag), `说明` (`版本说明`), `证据` (clickable `ExtLink` or honest `—` + `截图` tag/tooltip), `状态` (`取价中` / `已采信`), `操作` (`采信此候选` / `取消采信此候选` with dynamic `aria-label`, `编辑`, `删除`).
   - **Inline candidate editor**: Clicking `编辑` opens a compact collapsible edit strip right below the table for the selected candidate (`颜色`, `店铺`, `平台成交价`, `平台划线价`, `版本说明`, plus collapsed/secondary `版本` fallback seq with helper text explaining it is only needed when date+store+color collide).
   - **Group actions**: Destructive `删除整组` is tucked inside a bottom-left `更多 ▾` menu (with confirm listing all candidate rows to delete), keeping `关闭` clean on the right.
   - **Atomic adoption**: Clicking `采信此候选` builds one single `writeRows` call clearing any other `采信=是` row in the same group and setting the chosen row to `采信=是`, with reason `采信-<行ID>` (REQ-08, REQ-10).
   - **Edge cases**: 1 candidate (still shows full info & edit/delete, calmly notes「当周该平台仅此 1 条候选」); all bundles (clearly notes「当周均为套装，按规则取最低套装价」); concurrent conflict (displays server rejection message and refreshes group immediately); deleting adopted candidate (confirm warns that chart price will fall back to rule-based lowest remaining candidate).

2. **Price Detail Table (`PriceDetailPage.tsx`)**:
   - Adds editable `颜色` (after `材质`) and `店铺` (after `平台`) columns, both included in full-text search.
   - Adds 「只看多候选」 Switch in toolbar (filters to rows whose candidate group has ≥2 priced rows; combines cleanly with existing filters and anomaly chips).
   - Table `采信` column quick toggle: `aria-label` uses `采信此候选` / `取消采信此候选`; toggling ON fetches/checks sibling rows in the same candidate group and submits an atomic switch (clearing previous adopted sibling if any) with reason `采信-<行ID>` so it never leaves two adopted rows or collides with server uniqueness!
   - Row menu copy unified to 「候选」: `候选（当周各候选 / 采信）`, `删除此候选`, `删除该周数据`, `重新采集并补录`, `忽略此异常`.
   - Anomaly batch menu adds 「批量采信」: validates selected rows before submitting — if any candidate group has ≥2 selected rows, blocks with an explicit list of conflicting groups; otherwise fetches existing adopted siblings for those groups and performs ONE atomic `writeRows` call (`采信-批量 N 组`) so all switches happen in 1 backup + 1 repack.

3. **Anomaly Expanded Reference Panel (`ReferencePanel`)**:
   - `version_diff` section title: `当周同平台各候选`; table displays `#`, `颜色`, `店铺`, `采集日期`, `成交价`, `较取价候选`, `划线价`, `套装`, `证据` (link/screenshot), `状态`, and direct `采信此候选` / `取消采信此候选` button (when `canEdit`). Adopting refreshes both the panel and table/issues immediately.
   - `outlier` / `mom` / `cross_platform` sections: when the current week×platform group has `>= 2` candidates, displays a compact inline disclosure (`当周该平台共 N 条候选，当前取价：颜色 · 店铺 · 成交价`) with expandable candidate rows and a one-click `打开候选对比` button.

4. **Frontend Trend Table (`TrendTables.tsx`, REQ-16)**:
   - Displays compact candidate source under/beside the channel cell (`颜色 · 店铺 · 采集日期`, omitting empty pieces gracefully; visible to all users including static read-only mode).
   - When `pt.candidateCount > 1` AND `canEditConfig(role)` (server mode + `admin`/`operator`), renders a subtle clickable `N 个候选` link navigating to `?p=config&s=price&cc=...&industry=...&brand=...&model=...&platform=...&week=...&row=...&openCandidates=1` which opens that exact group's `CandidateModal` directly.

## Deliberate Exceptions & Boundaries
- No new color tokens needed; reuses `tokens.ts` (`selectSoft`, `selectSoftInk`, `color.link`, `color.warning`, `color.warningInk`, `color.warningSoft`, `color.error`, `color.hairline`, `color.mute`).
- `TrendTables.tsx` keeps existing table density and fixed-column layout; candidate source sits cleanly inside the existing channel/source metadata area without adding extra horizontal scroll columns.
