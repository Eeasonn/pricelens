# 「产业与产品」选品浮窗 v3（2026-12-01，Figma 方案 A v3）

- 取代：`industry-product-entry-panorama.md` 的浮窗结构、`motion-tier-recommend.md` 的推荐框 + 跟随动效（整体退场）、`filter-two-narratives.md` 的「按档位 = 自动匹配 / 按产品 = 对标表」分工（改为两种方式共用推荐浮框，来源跟着竞品走）。
- 设计交付包：`~/lpl-sandbox/figma-return-20261201/handoff/PriceAgent-产业与产品筛选器-设计交付-v3/`（交接说明 + 设计说明 01–07 + 40 张 frame 图 + 原型源码）。
- 负责人五条原话（平台单层 / 产品组无横滚 + 圆角 / 按产品无横滚别太高 / 按档位别太矮且顶边拉齐 / 底栏错位）全部由「固定纵向骨架」解决：浮窗没有固定骨架，各区域各算高度宽度，才会撑满、被切、横滚。

## 结构（代码落点）

| 设计 | 实现 |
| --- | --- |
| 几何常量 | `components/ProductPicker/pickerGeometry.ts`（G / contentHeightOf / workspaceHeight） |
| 外壳：定位 / 外点 / Esc / ⌘Z / 焦点归还 | `ProductPickerModal.tsx` → `ProductPickerFlyout` |
| 两态 + 六横带 + 底栏 + 推荐入口 | `ProductPickerModal.tsx` → `PickerPanel` |
| 列表态（组卡 / 行 / ⋮ / 撤销条 / 添加） | `GroupCardList.tsx` |
| 按档位看板 | `TierBoardView.tsx`（`buildTierBoard` / `bandsOf` 纯函数可测） |
| 按产品四列 | `ProductCascade.tsx`（复用 `CascadePanel`，新增 `columnTemplate` / `badge` / `selected`） |
| 推荐浮框 | `RecommendPopover.tsx`；规则 `recommend.ts`（`priceMatches` / `recsFor` / `withDraftMain` / `cardFromDraft`） |
| 平台选择器 | `FilterBar/PlatformSelect.tsx`（替代三级级联 `ChannelScopeBox`） |

## 口径与决策

- **草稿 → 产品卡**：`cardFromDraft` 走 `withMain` / `withCompares`；价格相近项登记 `tier`（界面「价格」）；对标项不登记、按主品的对标矩阵动态判定（与 `compareSourcesOf` 同口径）；被移除的矩阵项进 `excluded`。
- **未经确认的矩阵项不进组**（设计 §4「不确认就不进草稿」）：新建 / 换主品时，矩阵项只有经浮框「加入」或在看板勾选才进草稿；应用时其余矩阵项进排除清单，但卡的「跟随对标矩阵」仍开——之后矩阵新增的竞品照常跟随。这是设计待确认 #2 的默认口径，负责人另有决定时只改 `cardFromDraft`。
- **多选取平均**（次级配置药丸）保留：负责人 12-01 只定了「默认选数据最多的一个」，没说取消多选；待确认。
- **旧链接带店铺口径**：不静默改成平台口径（设计写「回落 auto」）——触发器显示「平台 · 店铺口径」并在悬停说明，再选任何一项即覆盖。
- **模板**：「存为模板」保留在 ⋮ 菜单；模板 chip 行（应用模板）此前只在非价格走势页渲染、而筛选条只在价格走势页挂载，本就是不可达路径，随本次删除；`TemplateEditorFlyout` / `combos.ts` 保留。
- **图表卡头的组级来源标签**（`PriceTrend/index.tsx` 用 `GroupSourceTag`）不在本次范围（图表本体不动）。

## 验收（对应设计交接说明 §7）

1. 平台选择器无店铺 / 渠道 / 卖家层级 — `industryProductEntry.test.tsx`「平台选择器 · 单层」。
2. 产品组卡无横滚、悬停圆角同心 — 行内只有名称弹性；chip `flex-shrink: 1000` 先让位；行圆角 4、卡 8、内缩 4。
3. 按产品四列无横滚、高度贴合 — 固定列模板 + `overflowX: hidden`；内容区 228–312。
4. 两模式内容区顶边一致、横带不动、整行显示 — 同一容器切换（测试断言 DOM 节点未重挂）；H 取整行。
5. 底栏控件同一基线 — 统一 28 高、`align-items: center`。
6. 名称居左、价格在右更小；看板无推荐框、无跟随动效 — `TierBoardView.test.tsx`。
7. 按档位品牌分列、档位分行、跨列对齐；竞品翻页保留已选 — `buildTierBoard` / `bandsOf` 测试。
8. 推荐浮框两种方式行为一致；加入后来源标记正确 — `recommend.test.tsx` + 集成测试。
9. 键盘：Esc 逐层退出（浮框 → 编辑态 → 浮窗）；Tab 顺序按 DOM；浮框浮起时焦点移入第一个可勾选行，关闭后还焦「推荐 N」。
10. 型号名显示不下（待确认 #8）：见本文件末尾「实测结论」。

## 实测结论（型号名显示不下，交接说明 §6 / 待确认 #8）

真机 1440×900、R国 × 平板 69 个型号（12px Inter 实测宽度）：

- 未选行名称可用约 158px，69 个全名（最长 146px）**全部完整**；问题只在**已选行**（多出配置 chip 后名称只剩约 94px）与推荐浮框（约 147px）。
- 全名超过 134px 的 7 个：Galaxy Tab S12 Ultra 14.6'（146）、Galaxy Tab S11 Ultra 14.6'（144）、Galaxy Tab S10 Lite 10.9'（140）、Galaxy Tab S10 FE+ 13.1'（139）、Galaxy Tab S9 FE+ 12.4'（136）、MatePad Pro 2025 12.2' / 13.2'（135）。
- 去掉尾部尺寸后最长 118px、没有一个超过 134px；16 个型号（8 组）只靠尺寸区分（MatePad Pro 2025 12.2'/13.2'、iPad Air/Pro M2–M5 11'/13'、Redmi Pad 2/SE 两种尺寸）。

取舍（都在负责人已定的边界内，不认型号 / 品牌 / 国家）：

1. **窄位展示名**（`displayName.ts`）：只按样式识别尾部尺寸 `NN.N'`，去掉后在本组（看板 = 同列，浮框 = 同品牌）内唯一才去掉，否则保留尺寸——同列不会出现无法区分的同名行。只用于按档位看板与推荐浮框；产品组行、按产品四列空间够，仍显全名。全名始终在悬停提示与 aria-label。
2. **配置 chip 自适应**（容器查询）：已选行的 chip 槽位放不下「文字 + ⌄」时只留 ⌄（配置文字进 title / aria-label）；槽位先于型号名收缩，型号名拿到完整宽度。
3. 价格保持 11 号 / 40 宽、chip 20 高——不再降字号，不新增 DESIGN.md 字号例外。

结果：R国 × 平板按档位已选行、推荐浮框、按产品四列**型号名省略 = 0**，无横向滚动；手机 / 穿戴同样 0。截图见沙箱 `~/lpl-sandbox/figma-return-20261201/shots/`。
