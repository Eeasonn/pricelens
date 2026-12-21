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
  wordmark:
    fontFamily: 'Inter Variable, Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: 32px
    fontWeight: 600
    lineHeight: 40px
  display-sm:
    fontFamily: 'Inter Variable, Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: 20px
    fontWeight: 600
    lineHeight: 28px
  body-md:
    fontFamily: 'Inter Variable, Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: 16px
    fontWeight: 400
    lineHeight: 24px
  body-sm:
    fontFamily: 'Inter Variable, Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
  caption:
    fontFamily: 'Inter Variable, Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
  technical:  # only for internal identifiers (admin row IDs, version fingerprints); never for week IDs / dates / prices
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

The alert palette and the alert center were retired on 2026-12-01 (C1-4) together with PriceAgent and the volume-price page; their entries in the header and chart tabs appear only for authenticated admin and operator accounts as greyed-out 「2.0 功能」 placeholders (`components/ComingSoonEntry.tsx`: `hairline-strong` text, `aria-disabled`, a neutral `canvas-soft-2` pill with `mute` text, Tooltip 「将在 2.0 版本开放」), and the visible brand name stays **PriceAgent** (`BRAND_NAME = 'PriceAgent'`).

Use no gradient, glow, or AI-specific accent color in the formal product shell. Historical roadshow pages and exploratory proposals are separate surfaces and do not define these tokens.

## Typography

Use the Inter-first system stack for UI, Chinese copy, chart labels, and price values (`"Inter Variable", Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif`). Self-hosted WOFF2 fonts live under `src/assets/fonts/` (`Inter Variable` 100–900 for Latin/digits/currency across all platforms; `HarmonyOS Sans SC` Regular 400 / Medium 500 / Semibold 600 unicode-range slices covering all app copy and GB2312 Level-1 Hanzi) so both GitHub Pages and offline Windows LAN deployments work with zero external network calls: macOS keeps native `PingFang SC` without downloading Chinese slices, while Windows automatically renders `Inter Variable` + `HarmonyOS Sans SC` (avoiding Microsoft YaHei's missing 500/600 weights). ECharts canvases redraw on `document.fonts` load completion so chart labels never stay stuck in fallback fonts. Use tabular numerals for comparisons and aligned numeric columns. Never set user-facing content in a monospace face: week IDs, dates, time points, prices, axis ticks, counts and all other numbers use the same Inter-first family as the surrounding UI, with tabular numerals (`tnum`) only for alignment. Geist Mono is reserved for internal identifiers that people never read as content — row IDs in the admin console, data-version fingerprints, backup IDs. (2026-12-01, Eason: the earlier wording listed week IDs as technical markers, which sent new UI such as the placement time point into Geist Mono; time labels are content, not markers.)

The 32px wordmark is reserved for the PriceAgent sign-in screen, paired with the 40px mark. The default hierarchy is 20px section title, 16px body, 14px controls and tables, and 12px metadata. Keep labels short and let whitespace, alignment, and weight establish hierarchy. Do not introduce a second display face or use tracked uppercase for sentences.

Prices are integers formatted with comma thousands (`en-US`, including chart point labels via `fmtInt` and table/tooltip values). Currency, sign, and unit remain visible in the text representation; direction is not communicated by color alone.

## Layout

Use the 4px spacing scale. The normal desktop information flow is: 52px compact page header, shared scope/filter bar (`space.sm` top padding), view controls, chart or matrix (`space.sm` main top padding), then summary/detail/evidence. Keep the filter bar for data scope and the chart controls for local view focus. The floating scroll-to-top button (`.lpl-scroll-top`) anchors at bottom-right (`bottom: 24, right: 24`) so it never overlaps the chart or time axis.

The main application is optimized for dense desktop analysis and has a 1440px minimum working width in its established shell. If a table or chart needs more width, scroll the local region and preserve headers and key values. AgentShell has its own responsive states: dock at wide viewports, drawer at medium widths, and full-screen conversation below 1024px. Those states reuse the same shell and context.

Prefer alignment to decoration. Use white cards, 1px rules, short separators, and small elevation. A new card, shadow, or container must clarify grouping or interaction; it must not be added only to make a page feel richer.

## Elevation & Depth

The system is mostly flat. Use the `shadow.l1`, `shadow.l2`, and `shadow.l5` values from `tokens.ts`, which combine a subtle offset with an inset hairline. Cards normally use L1, transient menus and dialogs may use L2 or L5. Avoid large single-layer shadows and floating glass effects.

Motion uses 160ms for feedback, 240ms for mode changes, and 320ms for cross-scene handoff. Honor `prefers-reduced-motion` by keeping the state change and removing travel or staged motion.

## Shapes

Controls, inputs, and chips use 6px radius. Cards use 8px. Dialogs and large overlays use 12px. Pills are reserved for compact tags, badges, and status labels. Do not mix arbitrary 4px, 5px, 10px, or 16px radii into formal components without documenting a component-specific reason. Documented component-specific exceptions (2026-12-01, Figma 方案 A v3 picker): list rows inside the picker cards use 4px (card 8 − inset 4, concentric); the recommend popover uses 10px (card 8 + 2).

## Components

### Page shell and filters

`PageHeader`, `FilterBar`, and their controls establish the shared product chrome. Reuse their height, border, focus, and selected-state language. Scope controls answer “what data?”, while chart controls answer “which view of that data?”. Ant Design controls map their primary color to `ink` globally (`colorPrimary: color.ink` in `App.tsx`), so an antd input's focus/active border is ink rather than the select-accent blue used by hand-drawn controls' `:focus-visible` outlines — a documented system mapping, not a per-component drift. Two component-level exceptions are documented: the data-management console's (数据管理, formerly 配置) secondary navigation marks the current section with ink text plus a 2px ink underline (the same syntax as the top bar's current-page marker), and its industry category selector uses a neutral segmented control (track `canvas-soft-2`, white thumb, `ink` text) instead of the select-soft selected state. The open Agent drawer carries a 2px link-blue top border as the active-Agent signal — a documented exception to the hairline-only panel rule.

The login gate (`auth/LoginGate.tsx`) sits before the data providers. A single ink action, 进入 PriceAgent, opens the read-only dashboard as a guest. Center the PriceAgent mark and name on the soft canvas. A quiet 管理员登录 text button at the upper right opens the same account dialog as the dashboard header. Canceling keeps the current filters. The data-tool-only surface and protected drafts still require direct account verification. See `.impeccable/surfaces/login-gate.md`.

价格走势的「产业与产品」使用锚定入口的非模态下拉面板（2026-12-01 按 Figma 方案 A v3 重做，不常驻占用筛选卡下方空间）：宽——列表态 = 顶栏内容的宽（面板 `width: max-content`，列表区不参与撑宽；Eason 2026-12-04「整个产品筛选器宽度可以收缩，使其能刚好能容纳顶部筛选空间即可」），编辑态 = max(744, 四列内容宽 + 32)（下拉窗口各栏宽度按内容自适应，Eason 2026-12-01 深夜）；窄视口一律让位给 100vw − 48，筛选条上的控件本身宽度不动、锚在触发器左下 +4、不纵向翻转、无遮罩、点外面或 Esc 关闭；圆角 12、L5 阴影、左右内边距 16（内容 768）。面板分「列表 ⇄ 编辑」两态：列表态最上方是模板区（单独框出来的一块，hairline 边框 8px 圆角：点 chip / 尾段 ＋ = 加入当前选择，✎ = 编辑；Eason 2026-12-01 深夜第四轮），下面是产品组卡（1px hairline 真边框；产品组卡的右上角伸出一只「耳」承载存为模板 / 删除，耳的左缘经 8px 内凹圆角接到卡身顶边——轮廓连成「卡身顶边 → 凹弧 → 耳左缘」一条线，弧内不再有直穿的线（Eason 2026-12-04「左侧连接应该也是圆角自然链接」）；全部卡片渲染在同一张上下滚动的列表里，可见高度上限 min(468px, 100vh − 300px)——Eason 2026-12-04 删掉顶行翻页器与「每页 3 组」；列表自身的原生滚动条隐藏，溢出时右侧出现与分图横向滑动块同款的纵向滑动块：2px 细轨 + 10px 胶囊滑块 + 竖排三点握柄，静止 / 悬停 / 拖动三档透明灰，可拖拽、点轨跳转、滚轮与键盘；新建产品组后列表滚到底）：卡内第一行是 24px 的组栏：左上角是组名（产品组 / 合并显示时 = 序号小徽标；按品牌显示时 = 品牌名），右侧承载「存为模板」与删除（Eason 2026-12-01 深夜「再增加一行」——标题行因此与竞品行的规格、价格纵向对齐），标题行直接承载主关注品（品牌 · 型号 · 配置 chip · 版本 chip · 价格，浅蓝圆角框），不再有单独的主品行；竞品每行一个 hairline 圆角框（6px，不画分割线）；行首 14px 槽位平时是品牌色点、可删除的行悬停时色点换成 ×，行尾不再给删除留位、价格贴右缘（Eason 2026-12-01 深夜第四轮）；卡上不显示来源 / 跟随等任何标记，没有 ⋮ 菜单；卡下方「添加产品组」一个主按钮 + 一个小框「多选」（Eason 2026-12-01 深夜第四轮：主推单选模式，多选不放大；「添加产品组」的底色 = 主品行的浅蓝 #f3f8ff、字色 ink、悬停加深一档 #e8f1ff，不取灰——Eason 2026-12-04「添加产品组的颜色应该和主产品蓝底色一样，不要深灰色」）；组栏左上角在产品组模式是序号小徽标 1 / 2 / 3（Eason 2026-12-02：不写产品名，与标题行重复），分卡模式仍是分组名；底栏左侧只有「已选 N 款」（多选 = 已勾 N 个主品），不放来源统计与应用说明；编辑态不显示顶栏（编辑时切换产业 / 分图没有意义），第一行就是编辑对象行 40（← 产品组 · 编辑 <主品名> · 草稿 chip · 关闭）/ 工具行 44（筛选方式 · 排序方式 · 搜索 · 右槽 144）/ 内容区 H / 间距 8 / 底栏 52；列表态顶行 48 = 产业分段器（2026-12-04 起不带「产业」二字，无障碍名称保留）· 显示 [产品组 | 品牌 | 合并]（产品组 = 对标视图分图、品牌 = 分列、合并 = 一张合并图；2026-12-02 系列 / 档位两档删除、原独立的「合并展示 / 恢复分图」按钮并入「合并」档；同一个控件同时放在主图工具行最左（对标视图与分列视图都有），两处同一份状态实时同步——Eason 2026-12-01 深夜 57④）· 竞品对标矩阵 + 勾选框「自动」（Eason 2026-12-04：原「对标矩阵 [自动带出 | 每次确认]」分段器 → 可勾选 / 取消的「自动」）· 关闭（顶行翻页器 2026-12-04 删除；窄视口下顶栏中段裁切、关闭按钮始终可见）；显示切到品牌时浮窗整块淡蓝描边（特殊编辑状态），列表按分列图同一依据（columnsOf）重排成小卡片：左上角写品牌名、与分列图同序同内容、行记着所属产品组（点行进该组、× 从该组移除），品牌卡上没有「存为模板 / 删除组」这类产品组级动作（Eason 2026-12-01 深夜第四轮）；H = 32 + 28 × clamp(7, ⌊(视口高 − 面板顶 − 144 − 24 − 32) / 28⌋, 10)（编辑态固定横带合计 144）（228–312 取整行，只在打开与 resize 时算）。按档位（每一列的品牌都能在栏头指定——目标品牌已在别的列时两列互换；主关注品列单选、固定在最左，新建产品组时改多选（每个勾选的型号各成一组）；竞品品牌列多选、全部放在一条横向滚动轨上，一屏两列——右槽翻页按钮平滑滚动两列，触控板 / 横向滚轮可直接滚，栏头轨与看板体轨同步；档位从高到低分段，每段先一行 18px 的紧凑档位小标（非首段上方 hairline 分段线）；分界线跨列对齐——全部列按同一档位序列排，每段高度 = 小标 + 该档位在所有列里的最大行数，行数少的列下面留空（Eason 2026-12-02）；品牌栏头与列体各画三边、相接处不留缝；栏头只在竞品列有已选时写「已选 N」，不再写「主关注品 · 单选」「竞品 · 多选」（删说明性用语））与按产品（四列宽度按全量树内容自适应、余量给型号列，型号无配置时没有第四列；型号列按价格倒序、列头不写排序说明；品牌 / 系列 / 型号每一层级都带勾选框——品牌 = 每个系列价格最高型号的最低配置、系列 = 系列下所有产品的最低配置、型号 = 该型号全部配置；行尾「已选 N」是 14px 灰点；选中行不做高亮描边）渲染在同一内容区容器里，切模式、搜索、勾选都不移动任何横带；面板内禁止横向滚动。行高 28，行内顺序固定「勾选 → 名称（唯一弹性元素，省略号）→ 标记 → 配置（先让位）→ 价格（11 号 mute tnum 右对齐）」；产品组卡里删除在行首槽位（悬停时替换色点）。推荐竞品浮框（宽 320，贴面板右下 right 16 / bottom 48，圆角 10；只有「对标矩阵」「价格相近」两个段名、没有副标题与来源标记；星标图标；段头勾选框与行内勾选框左缘对齐；名称与数字之间一条 16px 细竖线，价格 mute、价差按方向着色——竞品更贵（有利）蓝 / 竞品更便宜（我司更贵）红 / ±0.5% 内中性加粗）是面板级浮层，两种筛选方式共用：选定 / 更换主关注品且有未处理推荐时自动浮起一次，上段对标矩阵（数据管理配置）、下段价格相近（|Δ%| ≤ 容差，默认 15%、可调 5/10/15/20/30 并记忆；每品牌 |Δ$| 最小 1 款；近 4 周有价；全部品牌按 |Δ$| 升序列出，行数多时列表区往下滚），预勾选 = 有对标勾对标、否则勾价格最近 2 个品牌；两段段头各有全选勾选框，「价差」下拉贴段头右缘，行 / 段头 / 下拉统一 11 号字；「加入 N 款」才进草稿，「忽略」只收起并留底栏「推荐」入口（角标 = 还没进组的款数；编辑态只要有可推荐项就有入口）；已在组里的行只是打勾、可以取消（取消 = 从草稿移除），不写「已在组内」（Eason 2026-12-01 深夜第四轮）；没有「已移除 N 款」的说明行。顶栏「竞品对标矩阵」后的「自动」勾选框（默认勾选，按页记；Eason 2026-12-04 由「自动带出 | 每次确认」分段器改来）——勾选时选定主品即带入矩阵里已配置的竞品、不弹浮框，没有矩阵配置才弹价格相近；取消勾选才回到浮框逐次确认。「添加产品组 · 多选」（Eason 规则）：只允许单个产业、单个品牌（默认我司，栏头可换），可勾多个主品；默认进按档位；每个主品各成一组，竞品自动带出——存过的模板里有同主品的组按模板（与矩阵冲突以模板为主），否则按对标矩阵；右侧「将带出」栏 = 已勾主品一个个圆角小框（主品行 + 将带出的竞品行），选品区（主品列，44%）在左、收窄，小框栏在右、放大（Eason 2026-12-02 左右互换）；栏内不写任何说明文字；没有模板也没有矩阵的主品在小框里给「按价格相近」按钮（该组改用价格相近的前 3 个品牌）与管理台「配置对标」入口；「按价格相近」是开关——选了之后按钮留在小框底部呈选中态（link 色文字 + 淡蓝描边），再点一次回到「暂无竞品配置」；底栏「清空」连多选勾选的小框一起清（Eason 2026-12-02 第六轮：此前只清单组草稿，点了像没反应）。来源只留在数据里（登记 tier = 价格相近、对标按矩阵判定），产品组卡与图表卡头上一律不显示（卡头来源标签 2026-12-01 深夜第四轮删除）；标题行只有主品信息 + 存为模板 + 删除（没有 ⋮ 菜单）。换主关注品时旧主品的对标 / 价格项随之移除、手动项保留；被移除的矩阵项记入排除清单，跟随更新不再带回。所有写入（添加 / 删除 / 应用 / 清空）可撤销一级（面板内撤销条 8 秒或 ⌘Z），删除不再二次确认。按档位看板不画推荐框、不做跟随动效；底栏分裂按钮「选最近 N 个品牌」、44px 竖排「添加产品组」轨道与组级来源标签退场。平台选择器与国家筛选器同款的纯下拉：只列当前国家的平台名，默认 = 价格行数最多的平台（引擎默认平台同口径，state.platform 为 null 即默认平台），没有「自动取价」选项，也没有任何说明文字。次级配置（网络制式 / 材质 / 表盘）默认只选「有价周数最多」的一个版本，药丸里仍可切换。入口触发器单行 36 高（外层 `flex: '1 1 280px', minWidth: 260`，按钮 `minWidth: 240`，1024px 视口不压碎型号名）：产业 ｜ 色点 + 品牌 + 型号 + 配置 + vs N 款（多组 = 只列各组主产品名「型号（配置）」顿号相连、超长省略——Eason 2026-12-02 第六轮：「显示产品组主产品名称即可」，组数 / 色点 / 总款数都撤）。空模板行（`TemplateRow`）保持紧凑（`padding: '4px 10px 4px 14px'`，弱灰「暂无」）；只有 1 组产品组且当前不在合并态时，`DisplayBasisSwitch` 的「合并」档禁用并提示「选择 2 组以上产品组可用」。规则与决策记录在 `.impeccable/surfaces/industry-product-picker-v3.md`。

### Shared links, edit guards, pending state, and confirmation (2026-12-18)

- `src/components/ExtLink.tsx` owns external product links: only sanitized http(s) URLs open in a new tab with `noreferrer noopener`; invalid values degrade to plain text. Opening a URL never starts an inline edit or writes a draft; the separate pencil owns editing. `src/components/editGuard.ts` owns IME / keyCode 229 protection, Enter+blur deduplication and Escape cancellation for shared inline editors. `adminUi.tsx` keeps the compatibility `ExtLink` export.
- Admin drafts use explicit text state: DirtyBar defaults to `待保存 N 处`, Benchmark uses `待保存 N 个主品规格的竞品配置`, and row status is `待保存` with errors taking precedence. Existing blue dirty-row and red error-row association bars remain. `PriceDetailPage` keeps the same baseline and truthful refresh-failure warnings with the actual reason and recovery action.
- DirtyBar discard uses the shared Popconfirm: `放弃 N 处待保存修改？`, safe default `继续编辑`, danger action `放弃修改`. Cancel performs no discard, one confirmation calls `onDiscard` once, and focus returns to the surviving trigger. `src/components/confirmAction.tsx` covers already-async import / sync-refresh and country-reference actions with object, count, impact scope, cancel-first focus and trigger restoration; when an import result replaces the original commit button, focus falls back to the import trigger. No refresh or draft clear happens before confirmation.
- `state/leaveGuard.ts` remains a zero-dependency synchronous `() => boolean` leaf plus the existing `beforeunload` path. PageContext / Config / PageHeader / serviceMode / MasterTables / useDraftRows keep their contracts; synchronous filter, pagination and leave prompts share the same `待保存` copy rather than becoming asynchronous dialogs. Saved-only export prompts say `文件只含已保存数据` and never imply discarding the draft. Low-risk operations retain their existing undo path. Country operations continue immediate writes with the existing role boundaries; admin draft saving and viewer / operator / admin permissions are unchanged.

### Cards, tables, and evidence

Cards use the `card` contract. Tables use muted headers, hairline row rules, aligned numeric columns, and local horizontal scrolling when needed. In `TrendTables`, non-empty `offer` cells clamp to 2 lines (`-webkit-line-clamp: 2`) with full text in a `Tooltip` so long offer strings do not inflate row height. Evidence is visible through source labels, capture time, coverage, fact rows, or current product links. Page snapshots and their modal are retired; missing evidence is stated plainly rather than represented by a decorative placeholder.

### Charts

Price lines are the primary layer. Street price is the main series; RRP is a fine reference series. Promotion bands and event annotations are optional layers with explicit controls. Offers are text rights shown through amber icons or popovers and are never drawn as price lines. Missing weeks remain missing; use a dashed bridge only to show continuity without fabricating a point. In `smooth` mode each discounted-price series is one monotone cubic trajectory through real price anchors only: a missing bucket adds no anchor (the one exception is the opt-in 「缺周沿用」 below), adjacent anchors produce one segment, and solid/dashed segments share joint tangents (including zero tangents at local extrema). SVG splits only the stroke style; ECharts retains real-point labels and axes. Step mode and RRP rendering stay unchanged.

Line shape is a two-option Segmented (阶梯 | 平滑) in the visible tool row; 平滑 is the default at every granularity — the former 自适应 option (weekly step, monthly/quarterly smooth) was retired on 2026-11-28, and the lineage view is the one documented place that stays stepped. Since 2026-12-02 (tenth round, Eason: 「这三个点里面的功能界面现在设计得太复杂了，精简一点，稍微小一点」) the ⋮ menu stays compact at a fixed 224px (`8px 10px` body padding) with no decorative left icons: boolean toggles in 图层 (量, 大促档期, 促销权益, 缺周沿用, 销毛率) and 标注 (价格变化提醒, 时点摘要) pack into tight two-column grids above the compact 折后价 / RRP pills and key-value rows (价格显示, 悬停比率), followed by a hairline and 多平台对比 →; every item still carries a one-line hover Tooltip, and the blue dot on ⋮ still marks any item away from its default. The tool row itself keeps only the gear (left of 显示), line shape, legend and ⋮; 「← 返回多产品对比」 stays in place inside the platform view. 「缺周沿用」 (default off) holds the previous week's price across a single missing week that has priced points on both sides: it is render-only — the data point stays missing and nothing derived reads the held value — and it is always marked, with a hollow point (white core, series-colour ring) at the carried week and a 「沿用」 tag instead of a rate in the hover card. Decisions and edge cases are in `.impeccable/surfaces/chart-toolbar-carry-20261128.md`. Current product links use visible link-blue underlined text and an external-link icon. Quick-hidden series leave the plot and name band completely, including their pills and leaders; the full-series legend owns restoration, and name-band sizing and two-row fallback count visible series only. Name-band pills always show the full name (2026-11-28): the band widens to the longest pill, measured in the pill's real font — since 2026-12-02 clamped to [96, 256] with 24px of pill chrome (padding 5/5), and no pill carries a brand word in any display mode (the brand dot stays); a name that still does not fit wraps inside the pill, and the wrapped line count is counted in the collision box, so pills are never ellipsized and never overlap. Names that cannot be read without a brand are fixed in the data, not in the pill: the product tree's 传播名 column (型号级, optional; 101 models maintained as of 2026-12-02) is shown verbatim everywhere as the product's display name (`productDisplayName`, `src/dataModel/displayName.ts`) and never gets a brand word added on top. The anomaly price guard (quarantine capsules, adjudication popover, its config block and workbook sheets) was removed on 2026-11-28; the row-level low-price guard in `minPriceOfRows` is a separate data-correctness rule and stays. Rules are in `.impeccable/surfaces/price-trend-nameband-two-line.md`.

The 「分列 · 按品牌」 view has a second layout, 摆位 (placement, 2026-12-01), chosen by a 趋势 | 摆位 Segmented in the columns tool row. It reads a single time point — the end bucket of the filter range, shown as a 「时点 2026W48」 tag — and draws each product as a `radius.control` box (white, hairline border, 3px brand-colour left bar; our own products get a one-step heavier border) whose vertical centre sits on its price, linked by a hairline leader to a dot at the true price; box line 1 is model (ink, 600 for every brand — Eason 2026-12-02: 「这个界面所有品牌的产品都要加粗显示」) + config, line 2 the `formatPrice` value in tabular Inter. Boxes avoid each other with a 1-D layout that keeps price order. Products without a price at that point are not plotted by default and are listed under 「该时点无价」 at the bottom of the panel. 「按最近有价显示」 (sixth round E11; Eason 2026-12-02: 「放到上面变成一个按钮，放在时点旁边」) is one pressed-state button in the tool row right after the 时点 tag, shown only while some visible panel has a missing product and acting on every panel at once: it places each missing product at its own latest priced week at or before the point — or, when it had no price before the point (launched later), its first priced week after it — (hollow point, dashed leader, week note beside it; `columns.placementLastPriced` session state). While the toggle is off, the list holds every product without a price at the point under the title 「该时点无价」; while it is on, everything that has a price at any time point is placed, the list keeps only products with no price at any time point and is retitled 「所有时点无数据」 (Eason 2026-12-02: 「当勾选按最近有价显示时，该时点无价应该变成所有时点无数据了」; `placementMissingTitle`, and the figure's aria text follows it), and placement rows and cards carry no brand word (the brand block title keeps it). The placement hover card (`placement-tip`) speaks the same card language as the trend cards: time tag left, currency top-right, 产品 / RRP / 折后价 / 环比 right-aligned behind hairline rules, 环比 as plain coloured text, 12px rows and 11px headers, names wrap. A chart whose plot cannot fit at all no longer asks for 「减少分图列数」 — it says 「窗口较窄：请在电脑端全屏查看，或在下方明细表查看明细」, the same guidance as the narrow-chart hint. All panels always share one price axis (min/max ± 8%); placement has no time axis, so 「轴同步」 is not shown. Rules are in `.impeccable/surfaces/placement-view.md`.

Hover cards (Eason 2026-12-02 第六轮): a single chart — the merged chart, every split panel, or a columns view with one visible column — uses the mouse-following floating card (portal + fixed, anchored to the crosshair, flipping and clamped inside the viewport). The fixed top band (`Chart tipBand="top"`, Eason 58-A) is used only when several charts sit side by side: the columns view with two or more visible columns. Both cards share one language: the header row is 「2026W48 · 11-25」 on the left and the currency code on the right (`USD`, mute); column headers read 产品 / RRP / 折后价 / 周环比, plus 价差 only where a baseline exists — the merged chart and the split panels, whose baseline is the group's main product; the brand columns show prices only (Eason 2026-12-02: 「价差在品牌显示下删除」 — no 价差 column, no 「含基准」 tag, no baseline ruler; the brush is a plain highlight and 价差 lives in the 分列价格明细 tabs) — with no bracketed currency; every numeric column, header included, is right-aligned; the 1px vertical rules between RRP / 折后价 / 周环比 are one continuous line each from the top of the header to the bottom of the last row (drawn once over the `tip-table` wrapper, so wrapped rows never break them), and a 1px rule closes the header row (Eason 2026-12-02: 「分界线要连贯，表头和数据之间加一行分界线」); 周环比 is plain coloured text (up `link` blue, down `#b45309` amber, neutral body within ±0.5%) with no tinted pill, and the 折扣率 reading of the same column follows the same rule (amber when it needs attention — at least 15% off or above RRP — otherwise body); the product name is the only flexible column and wraps (`overflow-wrap: anywhere`) rather than truncating — the band's height is estimated from the wrapped line count (`tipBandLinesOf`, same wrap model as the name band) so plot tops stay aligned across a row. Sizes: band 11px throughout; floating card 12px for names and numbers alike, 11px headers. Offer lines appear only in the floating card, left of the numeric zone.

Every chart card in the split panels and in the columns view has a small always-visible tool group at its top-left (`PanelTools.tsx`: an eye to hide / show the card, 「‹ ›」 to move it; the drag handle stays). At least one card stays visible (the last eye is disabled); a 「显示全部」 control appears in the tool row while anything is hidden; hidden set and order are session state (`dashboard.panelHidden` / `dashboard.panelOrder`, `columns.hiddenCols` / `columns.colOrder`). Hiding cards down to one switches that remaining chart back to the floating card. The legend popover (`LegendTools`) scrolls vertically only — its list never shows a horizontal scrollbar (the row buttons' 6px hit-area extension is clipped, `overflow-x: hidden`) — and its entry carries no line-count hint.

Y-axis auto-fit follows the display mode (Eason: 「Y 轴高度自适应应该跟随不同显示更加合理」): the adapt key includes the display mode and the visible chart set, so switching mode re-fits immediately instead of carrying a frozen step over from the previous mode. In the 产品组 split panels each panel fits its own data and draws its own ticks and tier bands (the shared axis column is retired there; the cross-panel horizontal guide is not shown in that mode). The Y-limit editor still works there, per panel: the gear's 「Y 轴范围 · <主品名>」 section edits the current panel — the one under the mouse, otherwise the first visible one — and each panel keeps its own limits in session state (`dashboard.yLimitByPanel`, stamped with the scope signature so a currency / product / window change returns that panel to auto); a panel with an explicit limit keeps exactly that range and is not padded to the row height. Brand columns keep one shared axis computed from the union of visible columns — the only grouping since 2026-12-02 (the 系列 / 档位 groupings and their 共享 / 独立 Y toggle were retired on Eason's instruction) — and the gear's Y 轴范围 editor applies to that one shared axis (one limit for every brand chart, session `columns.yLimit`, returning to auto when the product set, platform or currency changes).

**One tool row for every display mode** (Eason 2026-12-02: 「现在不同显示模式下这一栏的功能完全不一样，位置也不一样；这是不合理的」「设置齿轮放到显示的左侧去放置」). The merged chart, the 产品组 split panels and the 品牌 columns all render the same `ChartToolRow` with the same slots, left to right: gear (`mode="gear"`, anchored at the far left across every mode) → 显示 → form controls (brand only: 展示 趋势 | 摆位, and in placement the 时点 tag and 按最近有价显示) → 阶梯 | 平滑 (`mode="lineShape"`, omitted in placement) ‖ right-hand cluster, pushed to the right edge: 显示全部 → pager → 图例 → ⋮. A slot with nothing to show collapses (the merged chart has no pager; placement has no line shape), but the remaining slots keep their order, spacing and paddings because the row — not each view — owns them. The pager is the item immediately left of the legend in both multi-chart modes (Eason 2026-12-02, ninth round: 「这个居右，放在图例左边」).

轴同步 does not sit in the tool row (Eason 2026-12-02, ninth round: 「轴同步还是放在轴旁边比较合理」). It is one shared dock (`AxisSyncDock`): a row as high as the time track, with the 24px button centred on the track's rail line, so the button and the rails of the charts read as one line. In the 品牌 columns the dock is the bottom of the first row's shared Y-axis column — centred in the column, or right-aligned when the column is narrower than the button (ticks only), so it never reaches the first card; in the 产品组 split panels, which have no shared axis column because every panel draws its own, the dock is the bottom-left corner of the horizontal track, flush with the left edge of the first card's own Y axis. While that track is scrolled off a card boundary — mid-scroll, or dragged to rest between two cards — the split dock fades out (`motion.fast`) so it never covers a card's time track, and fades back once a card is flush left; the brand dock, outside the scrolling track, is always visible. Placement has no time track and therefore no dock. The legend entry carries no hint text — the 「折线较多（N 条）」 note beside it was removed on Eason's instruction (「删除这个提示」) — and its popover keeps search, isolate and hide. The brand view carries the same gear as 产品组 — 每格高度, Y 刻度线, 价格档位, Y 轴自动压缩 and Y 轴范围 — the same 阶梯 | 平滑, and the same ⋮ with only the items that act on brand charts: 图层 (大促档期, 折后价 / RRP, 缺周沿用) and 标注 (价格显示, 价格变化提醒, 悬停比率); it has no 视图 group and no 量, 促销权益, 销毛率 or 时点摘要, because brand charts draw none of them. Placement keeps the gear with only what acts on it (Y 刻度线, 价格档位) and drops line shape, 每格高度 and Y 轴范围. 大促档期 and 价格变化提醒 are session state shared with the 产品组 view (`dashboard.promoBandsOn`, `dashboard.changeThreshold`), as line shape, 缺周沿用, 价格显示 and 悬停比率 already were, so a setting turned on in one display mode is still on in the other.

**Panel time tracks span the whole data set** (Eason 2026-12-03: 「不能往前拉这是个问题，应该这个条的左边界是最早周才行」). Every `SplitTimeTrack` — one under each split panel, one under each brand column — runs over all loaded buckets: its left boundary is the earliest week and its right boundary the latest, whatever the filter range is. The filter range (the single-value 最晚时间 selector; default the last 8 weeks / 6 months / 4 quarters) only decides where the window starts out; the rail outside the window stays visible, so it reads that there is more to the left. Until 2026-12-03 these two tracks were limited to the filter range, which left an 8-week default with an 8-week rail that could not be dragged back — the merged chart's bottom brush already spanned the whole set. With 轴同步 on, dragging a handle or the window writes the filter range itself (`adaptive: false` + `rangeStart` / `rangeEnd`, the same semantics as the bottom brush): the selector, the URL (`rs` / `re`) and every panel follow. With 轴同步 off, a track moves only its own panel's window; that window may reach before `rangeStart` without being clamped back, and the filter range stays as it was. The default window is unchanged. Because a narrow window now sits on a much longer rail, the two edge labels (start / end week) are placed collision-free: they keep the inward 12% offset while the two boxes fit with a 4px gap; when they would overlap, the start label moves just outside the window's left edge, or — when the window is flush with the earliest week — the end label moves just outside the window's right edge, never past the rail. Decision record: `.impeccable/surfaces/panel-time-track-domain.md`.

Small charts (plot width under 300px — the 3-per-row split panels and the brand columns) keep only the latest time point's price labels (Eason: 「小图表模式下只显示最新时间价格」) while the floating card still follows the mouse; truly narrow charts (plot width under 150px or container under 230px, e.g. six panels in a row or a phone-class window) do not render the floating card — hovering shows a small in-plot hint (`tip-narrow-hint`, 「窗口较窄：请在电脑端全屏查看明细，或在下方明细表查看」). Split panels are never squeezed below 440px: narrower viewports show fewer panels per row (one at 900px). Every price label on every chart carries a canvas-coloured halo so lines never cut through digits; labels that would stack are pushed apart and non-latest labels are dropped first. In split mode only the panel under the mouse shows the floating card (`tipOnOwnHoverOnly`); linked panels keep the vertical guide only, and the panels in a row share one plot height (`padYScaleToHeight`: same range and step, whole cells padded above and below) so their time axes stay on one line.

纠错模式 was removed on 2026-12-02 (tenth round, Eason: 「删除纠错模式」) — `fixMode.tsx`, its right-edge rail button, status strip and clickable chart points are gone; admins still reach the 价格明细 page from the detail table's 「去处理」 link and hover wrench.

The compare and columns toolbars share `DisplayBasisSwitch`. Everyone can choose 产品组, 品牌组 and 价格摆位. Authenticated admin and operator accounts also see 合并单图. Apply the same rule to stored state, shared URLs, browser history, briefing recipes and tour copy. Columns group by brand, with older series or tier links mapped to brand.

Name pills stay small (Eason 2026-12-02: 「思考如何让侧边小药丸不要占那么大的空间」, then 「小药丸长度都缩小之后，进一步压缩药丸位置空间留给图表」): no pill shows a brand word in any mode (产品组 included since the sixth round), the name-zone width is planned from the brand-less text (`hidePillBrand`, specs with `brandWord: null` on both the page and the chart side), the zone is clamped to [96, 256] so long names wrap inside their pill instead of widening the band, and pill chrome is 24 (padding 5/5). A model with a maintained 传播名 uses that text verbatim (`seriesPillMetaOf`) and never gets a brand word added on top.

分列价格明细 (the detail tables under the columns view, `TrendTables`, with `detailCaption: '核心信息明细'` so the title is not repeated) carries the price-baseline feature per tab (Eason 2026-12-02: 「每一个明细页签都可以切换不同的价格基准」; sixth round: 「价差基准不应该默认无，而是默认第一个值」 and the tool-row baseline 「没有在这里存在的必要和作用」): a 「价差基准」 Select (`minWidth: 250, maxWidth: 360`, `popupMatchSelectWidth={false}`) sits at the right of the tab row (or of the title row when there is one group), listing 「无（只看价格）」 plus the group's products; it defaults to the first product visible in that column (`defaultBaselineKeyOf`), an explicit choice — including 「无」 — is stored in `columns.baselineByGroup[groupKey]`, and the result drives the 产品价差 block of that tab and the Excel export. Price-diff colors across `TrendTables`, `Chart` tooltips, `RecommendPopover`, and `MarketMap` follow the Colors contract: blue (`link`) = favorable (competitor more expensive than baseline), red (`error`) = unfavorable (competitor cheaper / baseline more expensive). In brand columns (`ColumnsView` trend and placement), per-card `价格 {curCode}` labels are suppressed (`paneLabels={false}` on `<Chart>` and omitted in `PlacementPanel`), and the shared `SplitAxisColumn` renders one `价格 {curCode}` header at the top of the shared Y axis when visible. Window-continuation endpoints (`in`/`out`) render as clean 8px hollow rings (`2px` series-colour border, canvas fill) with their tooltip preserved. The columns tool row never had a global baseline control since that round, and since Eason's 「价差在品牌显示下删除」 the brand chart itself carries no 价差 at all — no column in the top band, no 「含基准」 tag, no baseline ruler (the brush is a plain highlight); 价差 in the brand display lives only in these tabs. The merged chart keeps the first group's main product as its baseline. Admins also get two quiet entries into the admin 价格明细 page (`?p=config&s=price&cc=…&industry=…&brand=…&model=…`): a 「去处理」 text link next to 导出 Excel, and a hover-only wrench after each product name in the detail block — nothing is shown to non-admins.

Use stable brand colors and a visually stronger Huawei series. Volume bars take the same series colour as their product's price line (the Huawei series stays `brand-huawei`) — blue stays a UI semantic color (links, selected, favorable) and is never a volume-bar data color. Keep long explanations below the chart in summaries, event rows, tooltips, or detail cards. Provide a textual summary or table alternative for important chart information.

The range ruler is the shared reading for a dragged period on the price trend and volume-price charts. Selecting keeps only the Huawei main line (competitor legend pills fade to .45 and can still be hovered to bring one line back). Each layer gets one ruler column outside the selection: dashed guides from the two points, a vertical arrow, and a two-line chip — rate on the first line, amount on the second, centred. The chip uses the hover product card's container in every reading mode — white `rangeRuler.chipFill`, 1px `rangeRuler.chipBorder` hairline, card radius and `shadow.l2`, the same values as the tooltip card — so readings and hover details share one card language; direction is carried by the sign and the single-headed arrow, never by chip colour. Range extremes are small solid circles in the series colour. On the **price trend** page volume is drawn as its own band under the price layer, and each layer title sits on its own row at the chart's left edge, never on a tick row and never moved by the data: "价格 USD" above the top price tick, "销量 台" with the simulated badge at the top-left of the volume band (12px/600 ink noun, muted unit). On the **volume-price** page the 2026-11-10 decision merges volume into the price plot area (deliberate exception, recorded here): volume bars anchor to the plot bottom and map to the lower part of the plot height, the right axis carries three volume ticks with a small "销量 台·模拟" caption above it, the cost line is a persistent thin same-color line at 45% opacity with straight segments (simulated, never drawn for competitors), and the "成本与销毛" toggle is retired on that page. Each layer is labeled once: floating series capsules anchor the price lines, the top legend row carries 价格 / 成本·模拟 / 销量·模拟, and the right-axis caption owns the volume unit. When a merged view shows several product groups, the plot shows one group's main product at a time (Plan B "main-product switch"): the owner pill at the top of the plot area cycles through the group mains, a small 量 button beside each main's name pill selects it directly, and the hover card lists every main's weekly volume so the numbers stay comparable without switching. Rules and edge states live in `.impeccable/surfaces/range-ruler-volume-skeleton.md`.

### AgentShell and alerts

Retired on 2026-12-01 (C1-4): the Agent panel, header quick search (⌘K), alert center, detail insight strip, and volume-price page were removed from the code. Only authenticated admin and operator accounts see the disabled 「2.0 功能」 placeholders (`问 PriceAgent`, `预警` in the header; `量价走势` in `ChartContentBar`). The chart settings menu follows the same visibility rule for its 2.0 submenu. When they return in 2.0, reuse the page tokens and card language; do not reintroduce a separate chat visual system.

### Product picker (2026-12-01)

Each product in a group card is one 28px row (dot · brand `mute` 12 · model `ink` 13/500 · config / version chips · price tnum left-aligned · delete) with hairline separators; group cards pad 12 and title 13/600 with a neutral source tag (对标 / 自动 / 手动). Under 「筛选方式」 a 12px `mute` source line names where competitors come from. The 「按档位」 board lists every tier of the industry as rows aligned across brand columns; the main product's tier gets `select-soft`, adjacent tiers `canvas-soft-2`. Two demonstration frames (1.5px `select-accent`, fill `selectSoftFaint`, no shadow) mark 「价格最近 Δ$xx」 and 「同档位 · $A–$B」 and glide 240ms `power2.out` via lazily loaded GSAP; reduced motion places them instantly. Rules: `.impeccable/surfaces/filter-two-narratives.md`, `motion-tier-recommend.md`, `design-review-20261201.md`.

### Data admin console (2026-12-02)

The data admin console (数据管理) must read as the same product as the analysis shell. The 2026-12-02 pass (Eason) documents why it had drifted and locks the fix:

- **antd default theme instead of the shared control theme.** The pages rendered raw antd defaults — 14px control font, 32px controls, antd default primary blue — while the main interface wraps every control in `filterBarTheme` (24px small controls, 13/12px type, `select-soft` selected states, ink primary buttons). Every admin page now mounts inside `AdminProvider` (`adminUi.tsx`), which applies `filterBarTheme`, and all controls are `size="small"`. This is the single largest alignment lever: one theme import instead of per-control overrides. The admin console's 24px compact controls and 4px local gaps/padding are a documented surface exception, not a new global size: the shared page header stays 52px, regular controls stay 32px with 6px radius, and the normal 4 / 8 / 12 / 16px spacing rhythm stays intact.
- **A drifted type scale.** Card titles were 14px, dirty-state banners 14px, stat values 16px, tree rows 13px — nothing above 12 and nothing consistent. The admin scale is now `adminFont`: 12 body, 13 titles (600), 11 notes; no body text above 14 anywhere in the console (matches the global typography rule and keeps the console visually quieter than the analysis pages).
- **Monospace leakage.** `monoStyle` put week labels (2026W48) in Geist Mono, contradicting the Typography rule that week IDs are content, never technical markers. `monoStyle` is redefined as a non-mono `tnum` small style (the export name survives for compatibility), and every visible number — counts, price rows, latest-price weeks, pagination totals — uses the Inter-first family with `tnum` alignment.
- **IT key values displayed as content.** Row IDs (行ID) and backup IDs (备份编号) were table columns. IDs are never the content a person reads: the columns are removed; row IDs no longer render, backup IDs move to a hover Tooltip on the timestamp and into the restore confirm dialog.
- **Country codes shown raw.** Tables store country codes (对标表 / 大促表 / 链接运营表 国家列 = 编码), and the console displayed them verbatim. Display is always the Chinese name (`countryNameOf` / `countryOptions` in `adminUi.tsx`, ordered by 国家默认平台表 sort); codes remain the stored value only. The coverage matrix and benchmark country pickers show 中文名, never AE / RU style codes.
- **Table density.** antd default cell padding produced 36px+ rows versus the main interface's 28px rows. `.lpl-admin-table` pins row height to 28px with 4px vertical padding, muted 12px headers, hairline rules — the same density as picker board rows.
- **Interaction model, not just styling (对标).** The benchmark page had been a row-per-row spreadsheet (cascader cells + up/down per row), which made a simple question ("which competitors does this product have?") take many clicks. It is rebuilt around the picker's mental model at **spec granularity** (型号 × 规格, fixed 2026-12-02 tenth round): left = 我司主品列表 (series-grouped rounded-box rows per model × spec with checkboxes, spec label, current spec highlighted, per-row 已配竞品数 + price), right = header with sibling-spec switcher pills + competitor configuration through the picker's own `TierBoardView` (按档位, where clicking the main column's config chip switches active main spec) / `ProductCascade` (按产品, 4th column specs) plus an ordered 已配竞品 list (with an inline spec selector for multi-spec competitors), with batch actions (套用当前主品的竞品 / 按价格相近自动配 / 按档位自动配 / 存为模板 · 套用模板, templates keyed by 国家 × 产业 in localStorage `LPL3.admin.benchTemplates`). Save remains one bulk write to `/api/tables/对标表/rows` (changed main specs: only that spec's old rows deleted, new rows written with 对标次序 1..n, leaving sibling specs untouched) followed by `refreshPack()`; read-only mode shows the same lists without any edit affordance.
- **产品覆盖 replaces the 产品树 drill-down; country is the default lens (Eason 2026-12-02 第六轮).** A 视角 Segmented 「按国家 | 按产品」 switches two readings of the same data. **按国家 (default)** follows the analysis shell's order — pick the country (two-level selector) then the industry — and shows the brand product tree: 品牌 (显示名, 我司 first with the 我司 tag) → 系列 → 型号 → 配置 rows carrying that country's capture links, 价格行数 and 最新价 (lowest local price inside the latest priced week), expanded to the series level. **按产品** keeps the coverage matrix: rows = brand expandable to series → model, columns = countries (中文名, 默认平台表序), cells = priced model count (`tnum`, empty when zero); clicking a cell lists that scope's product detail (型号 × 配置, 在采平台, clickable platform-named links, 价格行数, 最近有价周) with a 只看没有链接的产品 filter and pagination. The 传播名 cell in the tree edits in place (pencil / double-click → inline input → the model's 产品树 rows are upserted as whole rows → `refreshPack()`), so a product name changes everywhere the moment it is saved. **Platform cards above the tree (Eason 2026-12-03).** The strip above the tree shows only the selected country — never an all-countries or region matrix and with no expand toggle, because a country is already chosen above and there is no whole-region selection (Eason: 「上面已经选了国家，下面本来就不应该显示这种区域的矩阵，直接显示国家就好」). It is one 全部平台 card (`N 个平台 · M 款型号`) plus one small card per platform that has price rows in that country × industry: platform name 13/600, a neutral 「默认」 tag on the default platform, `N 款型号 · M 条价格行` in 12 `mute` `tnum`, hover title with the latest priced week. Clicking a platform card is the same state as the 平台筛选 Select: the tree below keeps only that platform's rows (models auto-expand) and the card takes the `selectSoft` + link-border selected state; clicking it again returns to 全部平台. Cards come from `buildIndustryCountryPlatforms` — no country, platform or brand is written into the component. Rules and the drift analysis live in `.impeccable/surfaces/admin-product-tree.md` and `admin-benchmark-promo.md`.
- **Shared country search and one product-name rule across shell and console.** `RegionCountrySelect` (`src/components/FilterBar/RegionCountrySelect.tsx`) is the single 地区部 → 国家 two-level control for the analysis filter bar, product coverage and country operations (中文名 path, locked countries shown with a lock and not selectable). Benchmark's multi-country Select reuses `countryOptionMatches` from that module so both Chinese names and country codes search by the same rule. Product names everywhere are `productDisplayName(p)` = 传播名 ‖ 型号 (`src/dataModel/displayName.ts`); matching, keys and table writes keep `model_name`. 传播名 is a 产品树 column (型号级, optional) whose only job is to make a name readable without its brand (「17」→「Xiaomi 17」, 「Band 10」→「Huawei Band 10」); only such names carry a value (101 models as of 2026-12-02) and the rest stay empty. It is data, never a front-end special case.
- **价格明细 anomaly handling (Eason 2026-12-02 第六轮).** The table has one fixed 「异常」 column (⚠ + type short name, hover shows the server's full explanation; shown in every mode, not only 只看异常). Anomaly types filter as counted chips (极值 / 环比异常 / 缺周 / 划线价比例 / 单周, multi-select, independent of the 只看异常 switch). In anomaly mode rows are checkable (default = every filtered row; a 全部 N | 当前页 Segmented next to the menu narrows the default selection to the current page, and manual ticks always win) and a 批量处理 menu runs 批量忽略 (note required) / 批量重新采集并补录 / 批量删除该周数据 (type 「删除」 to confirm). Each batch is one write, not one request per row: 批量忽略 goes to `POST /api/clean-check/batch-ignore` (the server computes the full issue list once and appends one log line per id), 补采 is one `writeRows('补采任务', tasks)`, and 删该周 first reads each group's row ids (four in parallel) and then deletes them in one `writeRows('价格主表', …)` — one backup and one repack instead of thousands. A status bar shows progress while running and stays with 「…完成：N 项」 afterwards; failures are listed under it. Each anomalous row expands into a reference built for its type — 环比: the last 8 weeks' prices with the week-over-week %, the flagged week highlighted, plus the same product's other platforms that week; 极值: the product's price distribution (min / 25% / median / 75% / max), where this row sits, and other platforms that week; 缺周: the calendar weeks around the gap; 划线价比例: recent 折后价 / RRP / 折扣率; 单周: every priced week. The short names in the column and in the chips are one set of copy (`CLEAN_TYPES`).
- **Stale tabs heal themselves; the header pill is the way back.** When a tab opened on an older build requests a hashed chunk that no longer exists (`isChunkLoadError`: Failed to fetch dynamically imported module / Importing a module script failed / ChunkLoadError), the console reloads the page once (`components/chunkSelfHeal.ts`: sessionStorage guard, at most one automatic reload per 10 s, cleared as soon as any console chunk loads; `lazyAdmin` in `Config.tsx`, the `vite:preloadError` listener in `main.tsx`, and the error boundary's 「页面已更新，正在为你刷新…」 card all share it). The dev server answers a missing `/assets/*` with 404 instead of `index.html`. Inside the console the header's 数据管理 pill becomes 「返回看板」 in place (same 24px pill, ink border as the current state) and the former left-side 返回看板 text button is gone; hovering the pill preloads the console chunks.
- **Sixth-round style audit.** Remaining drift fixed on 2026-12-02: the import/export sheet used 14px body text (now `adminFont` 12 / 11); 价格明细 and 产品覆盖 wrapped their own `ConfigProvider` (now `AdminProvider`); 对比品牌顺序 showed brand codes as chips (now brand display names with dots, codes only in the hover title) and carried a process-note sentence (now one 11px functional line); 价格明细's bottom instruction was shortened. Verified unchanged: small controls, 12 / 13 / 11 type, `tnum` non-mono numbers, Chinese country names, 28px rows, no ID columns.
- **价格候选与采信 (2026-12-04).** Replaced the legacy `改版本` modal with `CandidateModal` (`当周候选对比与采信`, surface card `.impeccable/surfaces/admin-price-candidates.md`): lists all candidates in the same `周 × 国家 × 平台 × SKU` group sorted by `(采集日期, 颜色, 店铺, 版本说明, 行ID)` with display-only `#1..#N` ordinals (`行ID` only in hover/confirm), explicit text status tags (`取价中`, `已采信`, `套装`), evidence links/screenshots, atomic `采信此候选` / `取消采信`, inline candidate editing, and single/group deletion. `价格明细` adds editable `颜色` / `店铺` columns, a 「只看多候选」 switch, anomaly-mode 「批量采信」 (blocking same-group multi-selection before write), unified 「候选 / 候选价差 / 同周候选价差」 copy (preserving internal anomaly key `version_diff`), and in-panel adoption inside `ReferencePanel`. On the analysis trend table (`TrendTables.tsx`), every user (including static read-only mode) sees the picked candidate's `颜色 · 店铺 · 采集日期` source line, while authorized server-mode users also see a compact `N 个候选` link deep-linking directly into `CandidateModal`.

### Scrollbars (2026-12-03)

Eason: 「新设计一下滚动条，现在都不太好看，包括这个横向的」. Before this pass the app had no scrollbar rule: native bars were whatever the OS drew (17px arrowed grey bars on the Windows intranet build, auto-hiding overlay bars on a Mac trackpad), antd tables painted their own `scrollbar-color` inside every table, and four containers carried one-off 6–8px rules. Scrollbars are now one family, defined once in `src/index.css` 「滚动条」 and `tokens.ts` `scrollbar` (a lock test keeps the two equal):

- **Native scrollbars (every scroll container).** Transparent track and corner, a 12px lane, a fully rounded 6px thumb (3px transparent inset each side via `background-clip: padding-box`, so the hit area stays 12px), no arrow buttons. Idle `#c8c8c8` → hover `#a8a8a8` → pressed/drag `#8c8c8c`; minimum thumb length 36px. Custom styling turns macOS overlay bars into an always-visible thin bar, which is intentional: Mac, Windows and the embedded browser now show the same bar and a cropped table never looks complete.
- **Split-panel horizontal slider (`SplitScrollBar`).** Same family, drawn as 「轨 + 胶囊滑块」 (2026-12-03 second round, Eason: 「底下的黑色线太过于明显，换一个极浅的透明灰色，鼠标离开该区域更浅」): a 2px rail (`#e3e3e3`) running the full width inside a 16px lane, with a 10px pill thumb riding it, three 2.5px grip dots in the middle (`grab`/`grabbing`). The thumb is transparent grey in three steps — pointer away from the split body `rgba(23,23,23,.08)` (near hidden), pointer inside the split body or on the bar `.2`, dragging `.32` — with a 240ms background transition; it only renders when the panels overflow. The earlier 12px tinted strip with a wide flat grey block read as a progress bar.
- **Picker list vertical slider (`PickerListScrollBar`, 2026-12-04).** Eason: 「纵向上要出现和主图横向滚动条风格一致的滚动条」. The same slider turned 90° for the product-group list in the picker: a 16px lane to the right of the list, 2px rail, 10px pill thumb with three grip dots stacked vertically, the same three greys (pointer away from the list / pointer on the list or the bar / dragging), the same 240ms transition and the same `scrollbar` tokens. It only renders when the list overflows its `min(468px, 100vh − 300px)` window; the list's own native bar is hidden (`.lpl-picker-list`) and the bar scrolls the list itself — drag the thumb, click the rail, wheel over the bar, or arrow / PageUp / PageDown / Home / End keys.
- **Do not write `scrollbar-width` or `scrollbar-color` on any element** except to hide a bar with `scrollbar-width: none`. Chrome 121+ ignores `::-webkit-scrollbar` rules on any element whose standard properties are not `auto`; antd 5.29 sets `scrollbar-color` on `.ant-table`, so `index.css` resets it to `auto` (locked by test). Firefox takes the `@supports not selector(::-webkit-scrollbar)` fallback on `html` with the same thumb colour. Containers that intentionally hide their bar (split track, pill rows, legend strip, group slot track, page nav) keep `none` plus `::-webkit-scrollbar { display: none }`.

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
- Do not style scrollbars per component and do not set `scrollbar-width` / `scrollbar-color` on an element (hiding with `none` is the only exception); change the family in `tokens.ts` `scrollbar` + the `index.css` 滚动条 block together.
- Do not use a brand chart color as a UI state color, or a warning color as a generic highlight.
- Do not replace the existing palette with Geist, Ant Design, or Carbon tokens wholesale; use those systems as references for structure, accessibility, and interaction.
- Do not let `/impeccable document` turn historical hardcoded values or roadshow styles into the formal system without human review.
