> **2026-12-01 取代注记**：本文件描述的浮窗结构 / 推荐框与动效 / 两种叙事分工已由 Figma 方案 A v3 重做，现行规则见 `industry-product-picker-v3.md`；本文仅作历史决策留档。

# 筛选器两种叙事（filter-two-narratives）· 2026-12-01 C2

## 目标
「筛选方式：按产品 | 按档位」本身就是两种竞品来源叙事，让用户一眼看懂当前组的竞品从哪来。

## 决策
- 工具行（筛选方式 · 排序方式 · 搜索）下方紧贴一行**来源说明**（12px mute + InfoCircle 图标，`selector-source-note`）：
  - 按产品：「竞品来自 · 人工对标表（数据管理 → 竞品对标）」；主品是我司且对标表在当前国家无配置时：「该主品未配置对标，可手动添加竞品或切到按档位」。
  - 按档位：「竞品来自 · 按价格自动匹配：同档位 + 价格最近」。
- 产品组来源 tag（`components/ProductPicker/groupSource.tsx`，中性 pill 10px：对标 / 自动 / 手动）：选品器组卡标题旁；图上分图面板左上（面板名 + tag）；单组合并图在工具行左簇后。判定只看组的来源登记（auto 开 = 对标；compareSources 全是 tier = 自动；否则手动）。悬停 Tooltip 说明切换方式在选品器里。
- 「按档位」面板**列出该产业全部档位、全部品牌**（不再只列主品 ±1 档推荐，「展开其他候选」退役）：档位行跨品牌列对齐（轨道 CSS grid，列 = subgrid），档位区间标签只在主列显示一次；主品所在档 `select-soft` 底、相邻档 `canvas-soft-2` 底（`data-tier-hl` + CSS，悬停预览不触发重渲染）。已勾选行改为白底 + 1px select-accent 内描边（与档位底色区分）。推荐级别仍计算（`data-recommendation`，「选最近 2 个品牌」照用），「为什么推荐」交给 C3 演示框。

## 状态
空：无候选时「当前没有匹配候选，可切到按产品多选」；无现价的型号归最后「暂无现价」档行。

## 截图
- before：/Users/eason/lpl-sandbox/claude-shots-20261201/C2-before-by-product.png、/Users/eason/lpl-sandbox/claude-shots-20261201/C2-before-by-tier.png
- after：/Users/eason/lpl-sandbox/claude-shots-20261201/C2-after-by-product.png、/Users/eason/lpl-sandbox/claude-shots-20261201/C2-after-by-tier.png、/Users/eason/lpl-sandbox/claude-shots-20261201/C2-after-chart-source-tag.png

## 2026-12-01 下午修「选品器露底」（zcode，待确认 44）
- 现象：按档位选品时面板被固定成整屏高（视口 1100 → 面板 946px），内容只占上面三分之一，下面是一大块空白面板；面板离窗口底又留 24px，页面从缝里露出来。
- 根因：内层选品器一打开，外层面板 `height = maxH`——这是「按产品」级联列纵滚需要的；「按档位」并不需要。
- 修法：面板只在「按产品」视图撑满；「按档位」视图里选品区改为文档流内（`position: relative`），高度按视口算（`clamp(280px, 100vh/3 − 115px, 520px)`，与原来的约三分之一同高），面板高度贴合内容、到此为止，下面就是正常页面。
- 不加遮罩：这个选品器从稳定版起就是无遮罩浮层（点外面即关），保持不变。
- 「按产品」视图行为不变（整屏面板、绝对定位、底部确认栏固定可见）。
