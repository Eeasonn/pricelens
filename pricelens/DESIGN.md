---
name: PriceLens
description: A restrained, high-density price intelligence workbench for Huawei brand-side decisions.
colors:
  primary: "#171717"
  canvas: "#ffffff"
  canvas-soft: "#fafafa"
  canvas-soft-2: "#f5f5f5"
  hairline: "#ebebeb"
  hairline-strong: "#a1a1a1"
  ink: "#171717"
  body: "#4d4d4d"
  mute: "#737373"
  link: "#0070f3"
  error: "#ee0000"
  warning: "#f5a623"
  warning-ink: "#805b00"
  warning-soft: "#ffefcf"
  on-primary: "#ffffff"
  select-soft: "#e8f1ff"
  select-soft-ink: "#0053c2"
  select-accent: "#0070f3"
  track-rail: "#edf0f4"
  track-fill: "#dceaff"
  track-handle: "#4f8fe8"
  brand-huawei: "#c7000b"
  brand-apple: "#1d1d1f"
  brand-samsung: "#0000cc"
  brand-honor: "#0099cc"
  brand-vivo: "#2693ca"
  brand-xiaomi: "#ff6900"
typography:
  display-sm:
    fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: 20px
    fontWeight: 600
    lineHeight: 28px
  body-md:
    fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: 16px
    fontWeight: 400
    lineHeight: 24px
  body-sm:
    fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
  caption:
    fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
  technical:  // only for internal identifiers (admin row IDs, version fingerprints); never for week IDs / dates / prices
    fontFamily: 'Geist Mono, ui-monospace, monospace'
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
rounded:
  control: 6px
  card: 8px
  modal: 12px
  pill: 9999px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  base: 16px
  lg: 24px
  xl: 32px
  xxl: 48px
  xxxl: 64px
components:
  page:
    backgroundColor: "{colors.canvas-soft}"
  menu:
    backgroundColor: "{colors.canvas-soft-2}"
  rule:
    backgroundColor: "{colors.hairline}"
  strong-rule:
    backgroundColor: "{colors.hairline-strong}"
  body-text:
    textColor: "{colors.body}"
  muted-text:
    textColor: "{colors.mute}"
  link:
    textColor: "{colors.link}"
  warning:
    backgroundColor: "{colors.warning-soft}"
    textColor: "{colors.warning-ink}"
  warning-icon:
    backgroundColor: "{colors.warning}"
  time-track:
    backgroundColor: "{colors.track-rail}"
  time-track-selected:
    backgroundColor: "{colors.track-fill}"
  time-track-handle:
    backgroundColor: "{colors.track-handle}"
  focus-indicator:
    backgroundColor: "{colors.select-accent}"
  ink-text:
    textColor: "{colors.ink}"
  chart-huawei:
    backgroundColor: "{colors.brand-huawei}"
  chart-apple:
    backgroundColor: "{colors.brand-apple}"
  chart-samsung:
    backgroundColor: "{colors.brand-samsung}"
  chart-honor:
    backgroundColor: "{colors.brand-honor}"
  chart-vivo:
    backgroundColor: "{colors.brand-vivo}"
  chart-xiaomi:
    backgroundColor: "{colors.brand-xiaomi}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.control}"
  card:
    backgroundColor: "{colors.canvas}"
    rounded: "{rounded.card}"
    padding: 24px
  filter-selected:
    backgroundColor: "{colors.select-soft}"
    textColor: "{colors.select-soft-ink}"
    rounded: "{rounded.control}"
---

## Overview

PriceLens is an **Operate** interface: an enterprise price-intelligence workbench for Huawei brand-side teams. Its visual north star is **restrained, high-density, evidence-first analysis**. Users should scan a scope, understand the Huawei product's position, verify the facts, and choose a next action without learning a decorative visual language.

The implementation is Vercel-inspired in its neutral surfaces and restrained chrome. It is not a copy of the Vercel brand or Geist palette. `src/theme/tokens.ts` is the runtime source of truth; this file is the design contract consumed by agents and reviewers.

Huawei products are the narrative and visual subject. Competitors are comparison references. Every prominent number should answer “what should I check or do next?”

## Reference hierarchy

Use the external systems for the job they are good at, and keep PriceLens decisions in this file:

- [Google DESIGN.md](https://github.com/google-labs-code/design.md) is the machine-readable token shape and lint contract.
- [Vercel Geist](https://vercel.com/geist/introduction) is a reference for restrained typography, spacing, and neutral application chrome.
- [Ant Design](https://ant.design/docs/spec/values/) is a reference for enterprise controls, states, and accessibility behavior already present in the stack.
- [IBM Carbon](https://www.carbondesignsystem.com/building-blocks/data-visualization/dashboards) is a reference for dashboard density, data hierarchy, and chart explanation.
- [Impeccable](https://github.com/pbakaus/impeccable) is a context, critique, and detector workflow. It may flag drift, but it does not override the PriceLens token source or product rules.

When a reference conflicts with this contract, preserve the PriceLens decision and record a deliberate exception in the relevant surface brief.

## Colors

Use the neutral canvas hierarchy for structure: `canvas-soft` for the page, `canvas` for cards and overlays, `canvas-soft-2` for menus and hover interiors, and `hairline` for the default 1px rule. Use `ink` for primary text and the single primary CTA. Use `body` and `mute` for secondary and metadata text.

Blue is reserved for links, selected controls, focus, and favorable comparison semantics. Amber marks offers or attention states. Red marks errors and the “Huawei is more expensive” comparison state. These meanings are reinforced by text, signs, icons, or labels; color never carries status alone.

Brand chart colors are a separate vocabulary. Huawei stays `brand-huawei` and receives the strongest line weight. Apple, Samsung, Honor, Vivo, and Xiaomi keep stable colors across views. A new brand may use the code's stable extension palette only after confirming that it is a chart identity, not a UI semantic color.

The forecast reference card adds one scoped chart palette: `referenceEventPalette` in `tokens.ts` (eight colors). The first three and the fallback reuse the existing semantic colors (`color.link`, `color.warning`, `color.mute`); cannibalization (挤兑) uses `#be123c` from the established extended chart palette (pressure/risk family). Since 2026-11-06, `color.ink` is no longer used as an event color — ink stays reserved for the single primary CTA — and the main chart's `PRODUCT_EVENT_COLOR.cannibalization` keeps the same `#be123c` so both surfaces stay in one color family. This palette is the default and restore-default source for reference-card event **types** only. Custom type colors are a local display configuration of the reference card: they never rewrite the main chart's `PRODUCT_EVENT_COLOR`, never enter model inputs, and never act as UI state colors. Event colors are always accompanied by a text type label; color never carries the type or status alone.

The alert palette and the alert center were retired on 2026-12-01 (C1-4) together with PriceAgent and the volume-price page; their entries in the header and chart tabs remain as greyed-out 「2.0 功能」 placeholders (`components/ComingSoonEntry.tsx`: `hairline-strong` text, `aria-disabled`, a neutral `canvas-soft-2` pill with `mute` text, Tooltip 「将在 2.0 版本开放」). 「定价推演」 (volume-price forecast) is defined by Eason as a 3.0 feature: same component with `version="3.0"` (pill 「3.0 功能」, Tooltip 「将在 3.0 版本开放」).

Use no gradient, glow, or AI-specific accent color in the formal product shell. Historical roadshow pages and exploratory proposals are separate surfaces and do not define these tokens.

## Typography

Use the Inter-first system stack for UI, Chinese copy, chart labels, and price values. Use tabular numerals for comparisons and aligned numeric columns. Never set user-facing content in a monospace face: week IDs, dates, time points, prices, axis ticks, counts and all other numbers use the same Inter-first family as the surrounding UI, with tabular numerals (`tnum`) only for alignment. Geist Mono is reserved for internal identifiers that people never read as content — row IDs in the admin console, data-version fingerprints, backup IDs. (2026-12-01, Eason: the earlier wording listed week IDs as technical markers, which sent new UI such as the placement time point into Geist Mono; time labels are content, not markers.)

The default hierarchy is 20px section title, 16px body, 14px controls and tables, and 12px metadata. Keep labels short and let whitespace, alignment, and weight establish hierarchy. Do not introduce a second display face or use tracked uppercase for sentences.

Prices are integers with the existing `formatPrice` rules. Currency, sign, and unit remain visible in the text representation; direction is not communicated by color alone.

## Layout

Use the 4px spacing scale. The normal desktop information flow is: 64px page header, shared scope/filter bar, view controls, chart or matrix, then summary/detail/evidence. Keep the filter bar for data scope and the chart controls for local view focus.

The main application is optimized for dense desktop analysis and has a 1440px minimum working width in its established shell. If a table or chart needs more width, scroll the local region and preserve headers and key values. AgentShell has its own responsive states: dock at wide viewports, drawer at medium widths, and full-screen conversation below 1024px. Those states reuse the same shell and context.

Prefer alignment to decoration. Use white cards, 1px rules, short separators, and small elevation. A new card, shadow, or container must clarify grouping or interaction; it must not be added only to make a page feel richer.

## Elevation & Depth

The system is mostly flat. Use the `shadow.l1`, `shadow.l2`, and `shadow.l5` values from `tokens.ts`, which combine a subtle offset with an inset hairline. Cards normally use L1, transient menus and dialogs may use L2 or L5. Avoid large single-layer shadows and floating glass effects.

Motion uses 160ms for feedback, 240ms for mode changes, and 320ms for cross-scene handoff. Honor `prefers-reduced-motion` by keeping the state change and removing travel or staged motion.

## Shapes

Controls, inputs, and chips use 6px radius. Cards use 8px. Dialogs and large overlays use 12px. Pills are reserved for compact tags, badges, and status labels. Do not mix arbitrary 4px, 5px, 10px, or 16px radii into formal components without documenting a component-specific reason.

## Components

### Page shell and filters

`PageHeader`, `FilterBar`, and their controls establish the shared product chrome. Reuse their height, border, focus, and selected-state language. Scope controls answer “what data?”, while chart controls answer “which view of that data?”. Ant Design controls map their primary color to `ink` globally (`colorPrimary: color.ink` in `App.tsx`), so an antd input's focus/active border is ink rather than the select-accent blue used by hand-drawn controls' `:focus-visible` outlines — a documented system mapping, not a per-component drift. Two component-level exceptions are documented: the data-management console's (数据管理, formerly 配置) secondary navigation marks the current section with ink text plus a 2px ink underline (the same syntax as the top bar's current-page marker), and its industry category selector uses a neutral segmented control (track `canvas-soft-2`, white thumb, `ink` text) instead of the select-soft selected state. The open Agent drawer carries a 2px link-blue top border as the active-Agent signal — a documented exception to the hairline-only panel rule.

A login gate (`auth/LoginGate.tsx`, 2026-11-28) sits between the antd app shell and the data providers: until the user signs in (server accounts via `/api/auth/*` in server mode; salted-hash static accounts on GitHub Pages, read-only), only the login card renders and no page tree mounts. The card reuses the page tokens — `canvas-soft` page, white card with 1px `hairline`, `radius.modal`, `shadow.l5`, the `PriceAgentMark` brand mark, antd `Input` / `Button` under the global ink primary, and a text `Alert` for wrong credentials — with no gradient, glow, or extra accent. The header shows the account name and a muted 退出 text button; rules are in `.impeccable/surfaces/login-gate.md`.

价格走势的「产业与产品」使用锚定入口的非模态下拉面板，不常驻占用筛选卡下方空间。产业、分图依据、合并展示和图位导航共用面板顶部的同一工具行；组内产品共用同一产品树，产品组整卡就是选品入口，不再渲染独立「添加产品」按钮，自动匹配矩阵开关与模板收进卡头 `⋯` 菜单；自动匹配是后台设置，不再与选品动作平级。「按产品」与「按档位」共用同一工作区：卡片空白区和添加产品组默认进入按档位，点击任意产品整行默认进入按产品的整组多选；逐次勾选只更新草稿并保持工作区打开，底部应用一次写回且不提供撤销，不再有单产品换品路径。按档位负责主关注品驱动的竞品推荐，所有入口均保留最左主关注品列；编辑当前组默认选中当前内部锚点，新建组每次只选一个主关注品，再次选择会替换前一个，确认后只追加一组。主品牌切换后锚列仍固定最左并归零横向位置。竞品区只显示价格最近、同档和相邻档候选，空推荐品牌与无价分区不展示；默认只展开价格最近与已选款，其余同档 / 相邻候选收进品牌内「展开其他候选」。「选最近 2 个品牌」默认一次总共勾选两个竞品品牌、每品牌一款，次级菜单才提供「全部品牌各选 1 款」；候选限同档 / 相邻档且有有效 USD，按最小绝对价差排序，并列保持看板顺序，无有效主品价格时不执行，用户可继续调整；应用按当前草稿更新当前组，未取消的既有搭配、颜色与自动匹配状态保留，不提供撤销。新建首列提供「主关注品品牌」选择器，可切换当前国家与产业的任意品牌并展示该品牌全量产品，不再按我司、同系列或相近档收窄；按档位建组始终并列展示当前范围全部品牌，没有推荐候选的品牌也不消失。按产品与按档位新建都只能选择一个主关注品，再次选择替换前一个，竞品按最小价差归入该主品；不再显示多组预览，最终通过「确认添加 1 个产品组」一次写入且不提供撤销。按产品只有一个选择器，所有入口统一为品牌 → 系列 → 产品 → 可选配置；点产品行文本按默认首个可用配置及颜色加入或替换当前主品，点箭头可继续细选配置，选择器不会因单次选择关闭。切换按档位后进入最左列并保留竞品草稿。两种模式的切换、搜索与排序共用同一表头：带小标题的「筛选方式」固定在首位，「排序方式」位于搜索框左侧；按产品排序只显示价格 / 名称，按档位保留同一搜索。按档位覆盖层约占可用高度三分之一，品牌轨道承担内部纵向滚动，底部确认栏固定可见；列内不再另设纵滚。每屏最多显示三个品牌，保留配置切换、排序和独立导航；推荐草稿在视图切换时保留。工作区不重复显示标题、匹配基准、返回链接与卡头款数。产品组与品牌投影卡在同一轨道内等宽并拉伸到最高内容，桌面每页最多两张、窄屏一张，隐藏轨道滚动条但保留原生滚动和箭头；档位看板由顶部覆盖面板承担唯一纵向滚动，轨道从 `scrollLeft = 0` 开始并允许完整滚动到末端。最近、同档、相邻档每品牌每种类型最多一个跨档位外框，最近项不与其他类型嵌套，所有框等宽等距。每张真实产品组卡对应一张小图，卡片只表达纯产品集合：卡头仅显示「产品组」与组级菜单 / 删除，所有成员使用同一产品行，不按内部 main / compares 分区，也不显示中间横线或「主品 / 对比产品 / 编辑中」等称谓。内部首项只用于图表命名与矩阵匹配，删除后由下一项接替。每行完整显示品牌和型号，配置药丸直接编辑 category1、颜色药丸直接编辑 info；点击产品其他区域打开整组多选。每行删除 × 仅在行悬停或键盘聚焦时显示，无悬停设备恒显并预留空间避免位移。模板收进组级菜单，价格页不再重复渲染双栏编辑区。当前卡片与顶部入口不使用蓝色选中描边或光晕，勾选框与分段控件承担选择状态。新增「产品组」是图位滚动区右侧宽 44px 的独立轨道，随内容生长，不占工具行，也不进入卡片滚动或导航状态；已有产品组时，添加产品组使用 canvas-soft-2 实底、hairline 实线和 control 圆角的安静次级按钮，不使用虚线框；空状态改用 ink 主按钮强化唯一入口。所有产品行复用颜色控件，支持换色、多选均价与恢复默认，至少保留一个 SKU；颜色选择不触发整组选择器或卡片切换。品牌 / 系列 / 档位等聚合投影只列该分类自己的产品，所有卡均为同一编辑态，不显示源产品组、组级菜单或「新增产品归入」，也不截断为摘要；逐行编辑通过选择键写回正确源组。代际分图、拼接渲染与 Agent 代际视图指令整体退役，旧代际链接回退到产品组；上一代配置数据仍可用于事实查询。面板宽度上限为 960px；按产品与按档位工作区吸附在选品工具行下缘并覆盖产品组，不再把工作区固定接在卡片下方；产品树及其下拉与工作区属于同一交互域，同时只展开一套；面板可按视口翻转并限制高度，支持外点和 Esc 关闭。产品组与组内产品的拖柄、拖拽排序及隐藏键盘调序整体退役，不保留无入口的排序能力。组级删除只出现在真实产品组卡片上，确认后直接生效且不提供删除撤销；删除当前组或最后一组会关闭工作区，应用与新建同样不提供撤销；逐行删除在真实组与聚合投影均可用，聚合投影只写回正确源组，不直接删除整个源组。图位是主图的迷你设置：唯一选择源为产品组，首个产品用于组命名；品牌 / 系列 / 档位只是同一选择的展示投影。图位与主图保持同序，桌面每页固定最多两张、窄屏一张，溢出时提供显式左右箭头并允许到达末端。合并展示不销毁分图依据或选择。选择器产品名统一为 13px，辅助文字保持 12px；型号 / 配置与档位看板均显示当前配置的最新有效价格，价格位于产品名左侧并左对齐，缺价显示「暂无价格」。档位只参与后台分组与推荐，不显示档位范围或「＋产品组」小胶囊；无配置型号只显示三列，不保留空白配置列。不以演示销量生成默认关注。

### Cards, tables, and evidence

Cards use the `card` contract. Tables use muted headers, hairline row rules, aligned numeric columns, and local horizontal scrolling when needed. Evidence is visible through source labels, capture time, coverage, fact rows, or current product links. Page snapshots and their modal are retired; missing evidence is stated plainly rather than represented by a decorative placeholder.

### Charts

Price lines are the primary layer. Street price is the main series; RRP is a fine reference series. Promotion bands and event annotations are optional layers with explicit controls. Offers are text rights shown through amber icons or popovers and are never drawn as price lines. Missing weeks remain missing; use a dashed bridge only to show continuity without fabricating a point. In `smooth` mode each discounted-price series is one monotone cubic trajectory through real price anchors only: a missing bucket adds no anchor (the one exception is the opt-in 「缺周沿用」 below), adjacent anchors produce one segment, and solid/dashed segments share joint tangents (including zero tangents at local extrema). SVG splits only the stroke style; ECharts retains real-point labels and axes. Step mode and RRP rendering stay unchanged.

Line shape is a two-option Segmented (阶梯 | 平滑) in the visible tool row next to the gear; 平滑 is the default at every granularity — the former 自适应 option (weekly step, monthly/quarterly smooth) was retired on 2026-11-28, and the lineage view is the one documented place that stays stepped. Since 2026-12-01 (C1-2/3) the ⋮ menu holds every secondary control in three titled groups — 图层 (量, 大促档期, 促销权益, 折后价 / RRP, 缺周沿用, 销毛率), 标注 (价格显示密度, 价格变化提醒, 时点摘要, 悬停比率) and 视图 (多平台对比 →, 呈现方式); each row is a 14px muted icon plus the control with a one-line hover Tooltip, the menu is a fixed 296px, and the blue dot on ⋮ still marks any item away from its default. The tool row itself keeps only the gear, line shape, legend and ⋮; 「← 返回多产品对比」 stays in place inside the platform view. 「缺周沿用」 (default off) holds the previous week's price across a single missing week that has priced points on both sides: it is render-only — the data point stays missing and nothing derived reads the held value — and it is always marked, with a hollow point (white core, series-colour ring) at the carried week and a 「沿用」 tag instead of a rate in the hover card. Decisions and edge cases are in `.impeccable/surfaces/chart-toolbar-carry-20261128.md`. Current product links use visible link-blue underlined text and an external-link icon. Quick-hidden series leave the plot and name band completely, including their pills and leaders; the full-series legend owns restoration, and name-band sizing and two-row fallback count visible series only. Name-band pills always show the full name (2026-11-28): the band widens to the longest pill, measured in the pill's real font and clamped to 360px; a name that still does not fit wraps inside the pill — the brand display name (always shown since 2026-12-01, `mute` 11px; `brandLabelOf` title-cases all-caps brands with a short exception list) is the first token of the text flow, then the standard model name from the pack's `model_name` — and the wrapped line count is counted in the collision box, so pills are never ellipsized and never overlap. The anomaly price guard (quarantine capsules, adjudication popover, its config block and workbook sheets) was removed on 2026-11-28; the row-level low-price guard in `minPriceOfRows` is a separate data-correctness rule and stays. Rules are in `.impeccable/surfaces/price-trend-nameband-two-line.md`.

The 「分列 · 按品牌」 view has a second layout, 摆位 (placement, 2026-12-01), chosen by a 趋势 | 摆位 Segmented in the columns tool row and shown only when grouping by brand. It reads a single time point — the end bucket of the filter range, shown as a mono 「时点 2026W48」 tag — and draws each product as a `radius.control` box (white, hairline border, 3px brand-colour left bar; our own products get a one-step heavier border) whose vertical centre sits on its price, linked by a hairline leader to a dot at the true price; box line 1 is brand (mute) + model (ink) + config, line 2 the `formatPrice` value in tabular Inter. Boxes avoid each other with a 1-D layout that keeps price order. Products without a price at that point are never plotted and are listed under 「该时点无价」 at the bottom of the panel. Placement is a documented exception to the Y-axis toggle: all panels always share one price axis (min/max ± 8%) and the 共享 / 独立 control is disabled with a tooltip. Rules are in `.impeccable/surfaces/placement-view.md`.

Use stable brand colors and a visually stronger Huawei series. Volume bars take the same series colour as their product's price line (the Huawei series stays `brand-huawei`) — blue stays a UI semantic color (links, selected, favorable) and is never a volume-bar data color. Keep long explanations below the chart in summaries, event rows, tooltips, or detail cards. Provide a textual summary or table alternative for important chart information.

The range ruler is the shared reading for a dragged period on the price trend and volume-price charts. Selecting keeps only the Huawei main line (competitor legend pills fade to .45 and can still be hovered to bring one line back). Each layer gets one ruler column outside the selection: dashed guides from the two points, a vertical arrow, and a two-line chip — rate on the first line, amount on the second, centred. The chip uses the hover product card's container in every reading mode — white `rangeRuler.chipFill`, 1px `rangeRuler.chipBorder` hairline, card radius and `shadow.l2`, the same values as the tooltip card — so readings and hover details share one card language; direction is carried by the sign and the single-headed arrow, never by chip colour. Range extremes are small solid circles in the series colour. On the **price trend** page volume is drawn as its own band under the price layer, and each layer title sits on its own row at the chart's left edge, never on a tick row and never moved by the data: "价格 USD" above the top price tick, "销量 台" with the simulated badge at the top-left of the volume band (12px/600 ink noun, muted unit). On the **volume-price** page the 2026-11-10 decision merges volume into the price plot area (deliberate exception, recorded here): volume bars anchor to the plot bottom and map to the lower part of the plot height, the right axis carries three volume ticks with a small "销量 台·模拟" caption above it, the cost line is a persistent thin same-color line at 45% opacity with straight segments (simulated, never drawn for competitors), and the "成本与销毛" toggle is retired on that page. Each layer is labeled once: floating series capsules anchor the price lines, the top legend row carries 价格 / 成本·模拟 / 销量·模拟, and the right-axis caption owns the volume unit. When a merged view shows several product groups, the plot shows one group's main product at a time (Plan B "main-product switch"): the owner pill at the top of the plot area cycles through the group mains, a small 量 button beside each main's name pill selects it directly, and the hover card lists every main's weekly volume so the numbers stay comparable without switching. Rules and edge states live in `.impeccable/surfaces/range-ruler-volume-skeleton.md`.

### AgentShell and alerts

Retired on 2026-12-01 (C1-4): the Agent panel, header quick search (⌘K), alert center, detail insight strip, and volume-price page were removed from the code. Their entry points stay in place as disabled 「2.0 功能」 placeholders. When they return in 2.0, reuse the page tokens and card language; do not reintroduce a separate chat visual system.

### Product picker (2026-12-01)

Each product in a group card is one 28px row (dot · brand `mute` 12 · model `ink` 13/500 · config / version chips · price tnum left-aligned · delete) with hairline separators; group cards pad 12 and title 13/600 with a neutral source tag (对标 / 自动 / 手动). Under 「筛选方式」 a 12px `mute` source line names where competitors come from. The 「按档位」 board lists every tier of the industry as rows aligned across brand columns; the main product's tier gets `select-soft`, adjacent tiers `canvas-soft-2`. Two demonstration frames (1.5px `select-accent`, fill `selectSoftFaint`, no shadow) mark 「价格最近 Δ$xx」 and 「同档位 · $A–$B」 and glide 240ms `power2.out` via lazily loaded GSAP; reduced motion places them instantly. Rules: `.impeccable/surfaces/filter-two-narratives.md`, `motion-tier-recommend.md`, `design-review-20261201.md`.

## Do's and Don'ts

- Do import and extend the runtime tokens in `src/theme/tokens.ts`; document any new token before using it.
- Do preserve Huawei-first hierarchy, stable chart colors, explicit data status, and evidence links.
- Do use text labels, signs, icons, or table structure alongside color for status and direction.
- Do keep formal page work in the shared shell; put experiments and recording assets under their historical surfaces.
- Do treat `PRODUCT.md` as product context and `.impeccable/surfaces/*.md` as route-specific decisions.
- Do run the design contract check before typecheck and build; run Impeccable detector and audit when its CLI is available.
- Keep the existing dense analysis model intentional: fixed desktop width and local table scrolling are documented constraints, not accidental overflow.
- Keep formal UI copy evidence-first and avoid causal certainty when the data only supports a correlation or hypothesis.
- Do not add AI-purple, gradients, decorative glow, card-within-card scaffolding, or a second chat visual system.
- Do not use a brand chart color as a UI state color, or a warning color as a generic highlight.
- Do not replace the existing palette with Geist, Ant Design, or Carbon tokens wholesale; use those systems as references for structure, accessibility, and interaction.
- Do not let `/impeccable document` turn historical hardcoded values or roadshow styles into the formal system without human review.
