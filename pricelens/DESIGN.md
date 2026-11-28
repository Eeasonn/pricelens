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
  technical:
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

Alert chips use the centralized `alert` palette in `tokens.ts`: type colors `priceChange` (blue), `promo` (amber), `platformGap` (purple), `ownGap` (rose), plus `lifecycle`, `priority`, and `evidence` entries. These purple and rose entries are categorical alert-type colors documented here as the sanctioned exception to the no-AI-purple rule — they mark data categories next to a text type label and never appear as decorative UI accents. Inbox processing-status badges stay neutral (white card, hairline border, muted text) so workflow status never competes with the colored type chips.

Use no gradient, glow, or AI-specific accent color in the formal product shell. Historical roadshow pages and exploratory proposals are separate surfaces and do not define these tokens.

## Typography

Use the Inter-first system stack for UI, Chinese copy, chart labels, and price values. Use tabular numerals for comparisons and aligned numeric columns. Use Geist Mono only for technical markers such as week IDs, data versions, fingerprints, or batch IDs.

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

`PageHeader`, `FilterBar`, and their controls establish the shared product chrome. Reuse their height, border, focus, and selected-state language. Scope controls answer “what data?”, while chart controls answer “which view of that data?”. Ant Design controls map their primary color to `ink` globally (`colorPrimary: color.ink` in `App.tsx`), so an antd input's focus/active border is ink rather than the select-accent blue used by hand-drawn controls' `:focus-visible` outlines — a documented system mapping, not a per-component drift. Two component-level exceptions are documented: the config page's secondary navigation marks the current section with ink text plus a 2px ink underline (the same syntax as the top bar's current-page marker), and its industry category selector uses a neutral segmented control (track `canvas-soft-2`, white thumb, `ink` text) instead of the select-soft selected state. The open Agent drawer carries a 2px link-blue top border as the active-Agent signal — a documented exception to the hairline-only panel rule.

A login gate (`auth/LoginGate.tsx`, 2026-11-28) sits between the antd app shell and the data providers: until the fixed account and password are entered, only the login card renders and no page tree mounts. The card reuses the page tokens — `canvas-soft` page, white card with 1px `hairline`, `radius.modal`, `shadow.l5`, the `PriceAgentMark` brand mark, antd `Input` / `Button` under the global ink primary, and a text `Alert` for wrong credentials — with no gradient, glow, or extra accent. The session lives in `sessionStorage` with a 24-hour expiry; rules are in `.impeccable/surfaces/login-gate.md`.

### Cards, tables, and evidence

Cards use the `card` contract. Tables use muted headers, hairline row rules, aligned numeric columns, and local horizontal scrolling when needed. Evidence is visible through source labels, capture time, coverage, fact rows, or current product links. Page snapshots and their modal are retired; missing evidence is stated plainly rather than represented by a decorative placeholder.

### Charts

Price lines are the primary layer. Street price is the main series; RRP is a fine reference series. Promotion bands and event annotations are optional layers with explicit controls. Offers are text rights shown through amber icons or popovers and are never drawn as price lines. Missing weeks remain missing; use a dashed bridge only to show continuity without fabricating a point. In `smooth` mode each discounted-price series is one monotone cubic trajectory through real price anchors only: a missing bucket adds no anchor (the one exception is the opt-in 「缺周沿用」 below), adjacent anchors produce one segment, and solid/dashed segments share joint tangents (including zero tangents at local extrema). SVG splits only the stroke style; ECharts retains real-point labels and axes. Step mode and RRP rendering stay unchanged.

Line shape is a two-option Segmented (阶梯 | 平滑) in the visible tool row next to the gear; 平滑 is the default at every granularity — the former 自适应 option (weekly step, monthly/quarterly smooth) was retired on 2026-11-28, and the lineage view is the one documented place that stays stepped. 大促档期, 促销权益, 销毛率, and 缺周沿用 are checkbox rows inside the ⋮ menu, so the main row keeps only 量 and the primary view controls. 「缺周沿用」 (default off) holds the previous week's price across a single missing week that has priced points on both sides: it is render-only — the data point stays missing and nothing derived reads the held value — and it is always marked, with a hollow point (white core, series-colour ring) at the carried week and a 「沿用」 tag instead of a rate in the hover card. Decisions and edge cases are in `.impeccable/surfaces/chart-toolbar-carry-20261128.md`. Current product links use visible link-blue underlined text and an external-link icon. Quick-hidden series leave the plot and name band completely, including their pills and leaders; the full-series legend owns restoration, and name-band sizing and two-row fallback count visible series only. Name-band pills always show the full name (2026-11-28): the band widens to the longest pill, measured in the pill's real font and clamped to 360px; a name that still does not fit wraps inside the pill — the inline brand word is the first token of the text flow, then the product name — and the wrapped line count is counted in the collision box, so pills are never ellipsized and never overlap. The anomaly price guard (quarantine capsules, adjudication popover, its config block and workbook sheets) was removed on 2026-11-28; the row-level low-price guard in `minPriceOfRows` is a separate data-correctness rule and stays. Rules are in `.impeccable/surfaces/price-trend-nameband-two-line.md`.

Use stable brand colors and a visually stronger Huawei series. Volume bars take the same series colour as their product's price line (the Huawei series stays `brand-huawei`) — blue stays a UI semantic color (links, selected, favorable) and is never a volume-bar data color. Keep long explanations below the chart in summaries, event rows, tooltips, or detail cards. Provide a textual summary or table alternative for important chart information.

The range ruler is the shared reading for a dragged period on the price trend and volume-price charts. Selecting keeps only the Huawei main line (competitor legend pills fade to .45 and can still be hovered to bring one line back). Each layer gets one ruler column outside the selection: dashed guides from the two points, a vertical arrow, and a two-line chip — rate on the first line, amount on the second, centred. The chip uses the hover product card's container in every reading mode — white `rangeRuler.chipFill`, 1px `rangeRuler.chipBorder` hairline, card radius and `shadow.l2`, the same values as the tooltip card — so readings and hover details share one card language; direction is carried by the sign and the single-headed arrow, never by chip colour. Range extremes are small solid circles in the series colour. On the **price trend** page volume is drawn as its own band under the price layer, and each layer title sits on its own row at the chart's left edge, never on a tick row and never moved by the data: "价格 USD" above the top price tick, "销量 台" with the simulated badge at the top-left of the volume band (12px/600 ink noun, muted unit). On the **volume-price** page the 2026-11-10 decision merges volume into the price plot area (deliberate exception, recorded here): volume bars anchor to the plot bottom and map to the lower part of the plot height, the right axis carries three volume ticks with a small "销量 台·模拟" caption above it, the cost line is a persistent thin same-color line at 45% opacity with straight segments (simulated, never drawn for competitors), and the "成本与销毛" toggle is retired on that page. Each layer is labeled once: floating series capsules anchor the price lines, the top legend row carries 价格 / 成本·模拟 / 销量·模拟, and the right-axis caption owns the volume unit. When a merged view shows several product groups, the plot shows one group's main product at a time (Plan B "main-product switch"): the owner pill at the top of the plot area cycles through the group mains, a small 量 button beside each main's name pill selects it directly, and the hover card lists every main's weekly volume so the numbers stay comparable without switching. Rules and edge states live in `.impeccable/surfaces/range-ruler-volume-skeleton.md`.

### AgentShell and alerts

AgentShell shares the page tokens and card language. User messages may use a right-aligned ink bubble; Agent messages use conclusion text and structured cards. A standard answer is conclusion, facts, calculation or rule, boundary, and action. Conversation mechanics use assistant-ui primitives with the external-store runtime; execution activity becomes native tool-call parts in one compact disclosure, not long inline tool cards. Completed activity is collapsed, while running and failed activity remains visible. Domain filter previews, confirmation and undo stay separate from execution logs. Alert cards reuse the warning and error semantics and always show the trigger, threshold, before/after values, data status, and evidence state. Detail insights default to one concise primary card; additional signals and calculation evidence stay behind explicit, on-demand disclosure so the default analysis surface never becomes a wall of explanatory text.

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
