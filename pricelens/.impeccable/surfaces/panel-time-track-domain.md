# 面板时间轨全域 = 数据全集（panel-time-track-domain）· 局部决策

日期：2026-12-03（Eason：「这个默认没问题，但是问题是不能往前拉这是个问题，应该这个条的左边界是最早周才行」）。属正式产品面——价格走势页「产品组分图」与「分列 · 按品牌」每张图下方的时间轨（`SplitTimeTrack`）。

## 背景

- 默认查看窗口 = 最近 8 周（周）/ 6 个月（月）/ 4 个季度（季），跟随每个产品的最新有价时间（`defaultTailBuckets`，Eason 2026-11-17 定，本次不动）。所以界面上默认只看到 W41–W48 不是数据只有这些——AE 手机数据从 W22 起，全集是 W19–W48。
- 问题：产品组分图 / 品牌分列的时间轨把**可调全域限定成筛选范围**（`lo / hi = filterBounds`）。默认近 8 周时轨道只有 8 格，左拖柄最多拉到 W41；这两种视图里没有别的控件能把起点往前挪（合并图底部拖块早就全域可拖，多平台对比的拖块也全域）。`helpers.ts` 里「第十九轮起轨道 = 筛选范围」是当时的口径，现已退役。

## 契约

1. **轨道全域 = 数据全集**：两种多图视图的 `SplitTimeTrack` 的 `lo / hi` = `0 … buckets.length − 1`（`fullBounds`），左边界 = 最早周、右边界 = 最晚周，与筛选范围无关。筛选范围只决定窗口的默认落点；窗口之外的轨道照常显示，看得出左边还有。
2. **同步态（轴同步开）拖两端 / 平移 = 直接写筛选范围**：`actions.set({ adaptive: false, rangeStart, rangeEnd })`，与合并图底部拖块（`onFilterRangeChange`）同语义——顶部最晚时间选择器、地址栏 `rs` / `re`、全部面板一起变。此前同步态只写共享查看窗口（`windowIds`），选择器与地址栏不跟着变。
3. **独立态（轴同步关）只动本图窗口**：`dashboard.panelWins` / `columns.groupWins`；窗口可以拉到筛选范围之前，不再被 `normalizePanelWindow` 钳回 `rangeStart`；筛选范围不变。面板取数本来就是全集（`buildSeries` 的 `startBucket / endBucket = dataStart / dataEnd`），拉到筛选范围之前有真实数据。
4. **默认窗口不变**（仍近 8 周）。

## 连带：两端标签防叠

轨道变成全集后，默认 8 周窗口只占轨道约 1/4（4 张面板并排时轨道 164px），窗口两端的周标签「W41」「W48」按原「向窗口内侧缩 12%」的定位会叠成一团。规则（`SplitTimeTrack.tsx`，轨道实宽已知后生效，首帧仍走原百分比定位）：

- 两端标签盒（文字 + 左右各 3px 白底）之间留 4px 间距放得下 → 维持原位；
- 放不下 → 起点标签整盒挪到**窗口左缘外**（`窗口左缘 − 4 − 盒宽`）；
- 窗口贴着轨道最左、左缘外放不下 → 改终点标签挪到**窗口右缘外**（`窗口右缘 + 4`），且不出轨道。

中间刻度（只画线、换年处带年份）仍按原「像素让位」规则与两端标签避让。

## 验证

- 单测：`SplitTimeTrack.test.tsx`（两端标签防叠 5 条：首帧不挪 / 靠右窄窗 / 贴左窄窗 / 够宽不挪 / 整轨；关闭防叠分支时恰好 2 条挂）；`splitTimeTrackDomain.test.tsx`（接线锁测 5 条：两种视图左边界 = 最早周、同步态写范围、独立态到范围之前且范围不变；对着旧 `index.tsx` / `ColumnsView.tsx` 5 条全挂——`aria-valuemin` 是 15 而不是 0）。
- 真机 Chrome（1440×900，AE 手机 4 个产品组）：默认 `sMin=0 / s=22 / e=29`；同步态左拖 → 全部面板 W21–W48、地址栏 `rs=202621 re=202648`、`ad` 摘除；独立态拖第 2 张只动它（W21）、地址栏不变、回同步复位；品牌分列同样生效（`rs=202623`）。三种窗口位置（靠右窄窗 / 整轨 / 靠左窄窗）两端标签均不叠。

## 2026-12-03 二轮：时间轨改「同族细条」（Eason 选定）

三版原型评审（现状 + 同族细条 / 影子轨 + 卡片地图 / 贴边把手），Eason 选「同族细条」。不顺眼的根因（1440 宽实测）：轨 164×20px 塞 30 周、窗口 44px、拖柄 3px；下面的 W41 / W48 是 12px 粗体深灰——**字比轨重**，且和横轴重复；面板时间轨与页面滚动条两套语言上下叠。规则（`SplitTimeTrack.tsx`，样式 `index.css .lpl-split-track-*`）：

- **轨**：24px 胶囊（`SPLIT_TRACK_RAIL_H`，轨顶留白 `SPLIT_TRACK_RAIL_TOP` = 4，行高 32），左右缘对齐绘图区（此前多算了卡片内边距，比绘图区两侧各窄 8px）。
- **轨下不标周次**（上一节「两端标签防叠」随之作废）：周次走 `aria-valuetext` 与原生 `title`，图内横轴已经在标。
- **两端拖柄 = 图钉**：8×16 白底蓝边蓝芯，热区 18×轨高；悬停 / 拖动变实心并放大 1.15。
- **窗口外三个小圆点**把全域四等分；离窗口边缘不足 7px 的不画。
- 拖动语义、键盘微调、`role=slider` 的 aria 全部不变；「轴同步」停靠位按轨中线对齐。

**横向滑动块**（`SplitScrollBar` / `index.css` / `tokens.scrollbar`）：Eason 二轮——「底下的黑色线太过于明显，换一个极浅的透明灰色，鼠标离开该区域更浅，有加重 / 偏隐身的切换动效」。轨 = 2px 细线；滑块 = 10px 胶囊 + 三点握柄；三档透明灰——鼠标离开分图区域 `rgba(23,23,23,.08)` / 鼠标在分图区域（`.price-trend-split-body:hover`）`.2` / 拖动 `.32`，档位切换 240ms 过渡（减弱动效时无过渡）。

**图内横轴刻度时刻等分**（`helpers.evenAxisTickPlan` / `evenAxisTickStep`，`chartModel.buildOption`）：Eason——「底部这个时间轴刻度必须要时刻保持等分，现在存在非等分场景」。此前「每隔 step 个 + 首末恒显示」，末周离上一刻度不足一步时挤上去（W38 W42 W46 W48）。改自末刻度按 step 等距往前排：末刻度（最新一周）恒标，首刻度只在整除时轮到；步长 = max(⌈n/9⌉, ⌈34px ÷ 每桶像素⌉)，窄图自己跳更稀，不靠 ECharts `hideOverlap`（它从左往右藏，又会藏成不等距）。年份副行口径不变。合并主图 / 分图 / 品牌分列同源；底部 XBrush 的灰色刻度本就等距、拖柄标签是另一类，未动。

## 验证（二轮）

- 单测：`evenAxisTickPlan.test.ts`（等距 / 末刻度恒标 / 整除带首刻度 / 跨年 / 步长下限）；`SplitTimeTrack.test.tsx`（轨下无 Wxx 文本、图钉位置与 aria-valuetext、小圆点显隐 4 条）；`axisSyncDock.test.tsx`、`scrollbarTokens.test.ts`（滑动块三档透明灰与过渡、图钉几何与色值同 tokens）；`chartModel.golden.test.ts` 横轴用例改等距口径。

## 2026-12-03 三轮：同一条时间轨 / 滑动块覆盖所有显示模式（Eason：「包括声明的横向滚动条，其调整也应该在所有模式下都生效。现在……滚动条又只有在产品组下生效，这是不对的」）

- **合并图底部**：旧的 `XBrush` 通栏毛刷（灰轨 + 大蓝滑块 + 两端日期标签）退役，换成与产品组 / 品牌分列同一条 `SplitTimeTrack`（`index.tsx`，左右缘对齐绘图区：`margin: 0 GRID.right 6px gridLeft`）。语义不变 = 筛选范围编辑器（两手柄直接写最早 / 最晚时间，`onFilterRangeChange`）。
- **多平台对比底部**（`PlatformCompareView.tsx`）：同样换成 `SplitTimeTrack`，语义仍是查看窗口（不动筛选范围）。
- **品牌分列横向滑动块**：卡片滚动容器原先是原生横向滚动条 → 换成产品组同一条 `SplitScrollBar`（`ColumnsView.tsx`，`trackRef = gridRef`；容器加 `price-trend-split-scroll` 隐藏原生条、外层加 `price-trend-split-body` 作为「鼠标在区域内」的判定范围）。
- **可访问名与提示随语义走**（`SplitTimeTrack.TRACK_LABELS`，审计 P2-28 的两套说法原样保留）：合并图 = `最早时间` / `最晚时间` / `平移时间范围`；多平台对比 = `查看窗口起点 / 终点` / `平移查看窗口`；面板轨道缺省文案不变。
- `XBrush.tsx` 只剩 `TimeRangeCluster`（顶部筛选条的最晚时间选择器），默认导出已删。

验证：`rangeModeConsistency.test.tsx`（合并图轨道 = 最早 / 最晚时间、品牌分列出滑动块）、`audit-P2-28.platformBrushSemantics.test.tsx`（两套语义原样）；真机见本轮截图。
