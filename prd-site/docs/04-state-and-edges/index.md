<script setup lang="ts">
import type { OrderCase } from '../.vitepress/theme/components/OrderMatrix.vue';
import type { EdgeCaseRow } from '../.vitepress/theme/components/EdgeCaseTable.vue';

const orderCases: OrderCase[] = [
  {
    id: 'ORD-01',
    tag: '筛选与选品',
    scenario: '同级选品 × 跨国切换（换国保品，纯平台名静默对齐）',
    orderA: ['先在 R 国选定 3 款机型', '再在顶栏切国家「R 国 → 日本 / 阿联酋」'],
    orderB: ['先切国家「R 国 → 日本」', '再在选品器选定同款机型'],
    riskWithoutRule: '旧版把国家当产品上级：顺序 A 换国瞬间清空用户刚挑好的产品重置为新国默认组，并弹出「XX 国家没有 XX 渠道」打扰提示条。',
    contract: '国家与产品互为同级筛选器：顺序 A 切换国家时纯平台名下拉静默归位目标国默认平台（零默认尾标、零自动取价项、零干扰提示），同时完整保留已选产品中在目标国有价的项；仅当全部已选产品在新国全无数据时才平滑回退目标国默认呈现。',
    priorityRule: '已选产品 ∩ 目标国有价集（非空即保留） > 目标国默认呈现；平台静默对齐新国默认。',
    codeRef: 'FiltersContext.tsx · PlatformSelect.tsx',
  },
  {
    id: 'ORD-02',
    tag: '筛选与选品',
    scenario: '选品浮窗未点应用 vs 切产业 / Esc 放弃 / 改视图',
    orderA: ['打开 920px 选品浮窗改配置 / 点清空全部（未点应用）', '按 Esc 或点外部空白处关闭'],
    orderB: ['打开选品浮窗改手机组（未点应用）', '顶栏切「穿戴」再切回「手机」'],
    riskWithoutRule: '若边改边写 URL，顺序 A 取消时会污染背景图和后退栈；顺序 B 切产业快照旧态会导致刚编好的手机组蒸发。',
    contract: '浮窗全程草稿缓冲：按 Esc / 关闭完整回滚零副作用；浮窗内跨 6 产业切换前自动将原产业草稿暂存进产业快照，切回即原样保留；点击底栏「应用」才原子提交。',
    priorityRule: '显式「应用」确认 > 浮窗内部草稿；跨产业暂存不丢失。',
    codeRef: 'ProductPickerModal.tsx',
  },
  {
    id: 'ORD-03',
    tag: '选品工作区',
    scenario: '多规格重叠对标 × 行尾「竞品」按钮（按型号居 18×18 圆箭头左）× 我司悬停暖琥珀高亮',
    orderA: ['我司主品 A 点行内「竞品」（带入 Watch 9 · 40mm/LTE）', '我司主品 B 点行内「竞品」（带入 Watch 9 · 44mm/蓝牙）'],
    orderB: ['开启底栏「自动带出竞品」依次勾选主品 A 与主品 B', '在「按型号 ↔ 按配置」间来回切换并悬停主品行'],
    riskWithoutRule: '按 modelId 单规格存储会导致 A 与 B 对标同一竞品不同规格时互相覆盖；按型号与按配置切粒度易丢失跨档高配。',
    contract: '两种顺序完全等价：勾选集合以精确 `modelId__spec` 为键，同竞品不同配置和平共处且来回切「按产品 / 按档位·按型号 / 按档位·按配置」零丢失；「按型号」下「竞品」严格居 `18×18` 规格圆箭头左侧且浮层零跨档琥珀标；悬停我司行跨列暖琥珀色高亮关联竞品。',
    priorityRule: '精确规格并集（modelId__spec），跨模式与跨粒度共享同一真源集合。',
    codeRef: 'ProductPickerModal.tsx · TierBoardView.tsx · ProductCascade.tsx',
  },
  {
    id: 'ORD-04',
    tag: '选品列表与模板',
    scenario: '920px 单排多配自动收起「显示价格」× 汇总栏「存为模板」×「按对标拆组 ⇄ 重新合并」',
    orderA: ['列表单配态点 22×22「+」加选第 2 个配置（自动收起首屏「显示价格」保单排）', '点汇总栏「清空全部」左侧的「存为模板」保存组合'],
    orderB: ['工作区勾选 ≥2 款我司产品点「按我司对标拆为 K 组」回列表（或点组卡顶栏「按对标拆组」）', '在拆出组簇贴顶条点「重新合并」恢复单组，最终点底栏「应用」'],
    riskWithoutRule: '多配置折成多行或保留行尾价格会挤爆胶囊行；若拆组撤回直接丢弃刚选的新产品会迫使用户重选。',
    contract: '列表放宽至 920px 且零静态「竞品」标，任意型号选 > 1 个配置时自动取消勾选首屏「显示价格」（可随时手动勾回），使 `[规格 ×]` 胶囊与 `22×22` `+` 恒居同一单行；「存为模板」紧邻汇总栏「清空全部」左侧；拆出组簇原地包框提供「重新合并」闭环条，合并回单组绝不丢新选品。',
    priorityRule: '单排布局保护（多配自动收起显示价格）→ 组内「拆组 ⇄ 重新合并」闭环 → 底栏「应用」原子生效。',
    codeRef: 'GroupCardList.tsx · ProductPickerModal.tsx · groupSplit.ts',
  },
  {
    id: 'ORD-05',
    tag: '画布定点与量尺',
    scenario: '双击时间线固定单周（零月/季点位弹窗）× 鼠标悬停 × 拖拽区间量尺',
    orderA: ['在 W44（或月/季某期）竖线双击固定单期', '鼠标移到末期或移出画布', '点「已固定 ×」或再双击同一竖线'],
    orderB: ['在 W44 竖线双击固定单周', '在画布横向拖拽刷选 W40–W46 区间'],
    riskWithoutRule: '顺序 A 若不锁死悬停响应，鼠标离开时底卡立马跳回末周导致无法抄读 Offer；月/季若点击弹下钻窗会打断看图连贯性；顺序 B 若两套状态并存会同时出现单周标线和蓝色区间框。',
    contract: '全粒度无任何点位二级弹窗；单期固定态完全屏蔽普通悬停漂移，底卡稳稳锁在目标期（含内嵌 Offer）；一旦开始拖拽刷选区间，自动退出单期固定态并平滑进入区间量尺模式（互斥单态）。',
    priorityRule: '新拖拽区间 > 单期固定 > 普通鼠标悬停。',
    codeRef: 'Chart.tsx · PriceTrend/index.tsx · ColumnsView.tsx',
  },
  {
    id: 'ORD-06',
    tag: '轴同步与调高',
    scenario: '唯一「时间同步」（首卡滑轨左 + 右卡 🔒 锁定）× 工具行「Y 轴同步」× 底缘 M1 高度拖拉条',
    orderA: ['首卡时间轨左保持「时间同步」选中（右卡显 🔒 时间同步）并在图 1 拖选 W40–W45', '点击图 2 的「🔒 时间同步」解锁，再独立拖动图 2 时间轨与框选区间'],
    orderB: ['在工具行四视图右侧取消勾选「Y 轴同步」释放共享左轴', '向下拖动主卡底缘 M1 满宽微点阵拖拉条至 1.65×', '在底缘拖拉条任意位置双击（或聚焦按 Enter）复位 1.00×'],
    riskWithoutRule: '旧版把横轴拆成多个局部同步小开关易产生状态冲突，把 Y 轴开关塞在左轴顶会挤占画布横宽，把高度滑杆藏在深层菜单则难以直观盲操。',
    contract: '① 纵轴「Y 轴同步」上移至主图工具行紧贴 4 视图右侧（0px 占用左轴宽）；② 横轴 100% 统一为首卡时间轨左「时间同步」+ 右侧分图「🔒/🔓 时间同步」（统管时间窗拖动+悬停+区间框选，无任何次级框选开关）；③ 主卡底缘 M1 满宽微点阵拖拉条支持 0.50×–3.00× 实时调高，任意处双击或按 Enter 即复位 1.00×。',
    priorityRule: '工具行 Y 轴同步管纵轴；首卡/右卡时间同步唯一统管横轴；底缘 M1 拖拉条独立控制图表高度倍率。',
    codeRef: 'SyncControls.tsx · ChartHeightResizeBar.tsx · PriceTrend/index.tsx · ColumnsView.tsx',
  },
  {
    id: 'ORD-07',
    tag: '画布定点与量尺',
    scenario: '区间量尺模式 × 鼠标移入画布/底卡 × 切「区间极差 / 区间涨跌」',
    orderA: ['刷选 W39–W45 区间', '鼠标在画布内左右晃动或移到底部区间卡片上'],
    orderB: ['在图 1 底卡切到「区间涨跌」', '在图 2 底卡保留「区间极差」'],
    riskWithoutRule: '若区间内移动鼠标仍跳动悬停数值并从底卡透传触发背景卡片，会干扰读数；全局指标按钮会迫使所有分图同步切指标。',
    contract: '区间模式下画布内悬停完全冻结（只稳定呈现区间结果），底卡屏蔽事件透传；每张分图底卡内部各自独立切换「区间极差 | 区间涨跌」，互不干扰。',
    priorityRule: '区间激活期冻结普通悬停；极差/涨跌状态归属单分图底卡。',
    codeRef: 'Chart.tsx · RangeSummaryCard.tsx',
  },
  {
    id: 'ORD-08',
    tag: '图表工具行',
    scenario: '分图隐藏 × 图例顶栏「隐藏对比产品」× 300ms 飞入图例动画',
    orderA: ['点击分图 2 右上角「隐藏」（300ms 飞入图例）', '打开「图例」→ 点击顶栏「隐藏对比产品」', '在图例恢复分图 2'],
    orderB: ['打开「图例」→ 点击「隐藏对比产品」（300ms 飞入图例）', '隐藏分图 2', '再点图例「隐藏对比产品」取消 → 恢复分图 2'],
    riskWithoutRule: '若仅按当前可见面板算对比品集合，顺序 A 会漏隐分图 2 竞品甚至误把分图 2 自家主品隐藏。',
    contract: '两种顺序下分图 2 恢复后的可见性与按钮激活态完全一致；所有产品组（含当前已隐藏分图）的主品均在保护白名单内，且每次隐藏操作均播放 300ms `flyToLegend` 收拢动效指引恢复位置。',
    priorityRule: 'allCardGroups 全量主品保护白名单 > 可隐藏 compareKeys。',
    codeRef: 'LegendTools.tsx · flyToLegend.ts · PriceTrend/index.tsx',
  },
  {
    id: 'ORD-09',
    tag: '图表工具行',
    scenario: '图例隔离 / 隐藏单线 × 切换 RRP 或币种',
    orderA: ['图例点「只看」或隐藏部分折线', '开「⚙ 设置」→ 仅 RRP 或顶栏切「本币 / USD」'],
    orderB: ['先切「本币」或「仅 RRP」', '再进图例点「只看」'],
    riskWithoutRule: '若切币种或价格线顺带重置 hiddenKeys，顺序 A 会瞬间炸回全量折线。',
    contract: '切换 RRP / 折后价或 USD / 本币只重置手动 Y 轴上下限，绝不清空用户已设定的折线显隐 hiddenKeys。',
    priorityRule: 'hiddenKeys 独立于价格线与币种维度。',
    codeRef: 'PriceTrend/index.tsx',
  },
  {
    id: 'ORD-10',
    tag: '图表工具行',
    scenario: '默认开启「缺周沿用」× 切月/季粒度（时间弹窗切换平均价/最低价）× 切仅 RRP',
    orderA: ['保持默认开启「缺周沿用」', '顶栏切「月 / 季」（在时间弹窗切换「平均价 | 最低价」）', '再切回「周」'],
    orderB: ['保持默认开启「缺周沿用」', '「⚙ 设置」关折后价仅留 RRP', '再重新勾选折后价'],
    riskWithoutRule: '不设门禁时月/季会把整月缺采伪造成水平线；仅 RRP 时开关仍勾选但画布静默失效。',
    contract: '进入月/季或仅 RRP 时保留会话偏好 carryGapOn 不丢，但「设置」内立即置灰禁用并注明「仅周折后价」，画布强制关沿用；切回「周 + 折后价」后自动恢复生效。',
    priorityRule: 'effectiveCarry = (granularity === week) && priceTypes.discounted && carryGapOn。',
    codeRef: 'ChartToolbar.tsx · TimeBox.tsx · PriceTrend/index.tsx · ColumnsView.tsx',
  },
  {
    id: 'ORD-11',
    tag: '图表工具行',
    scenario: '工具行取消勾选「Y 轴同步」×「2.0 功能 ›」逐面板设 Y 限位 × 开「销量」柱层',
    orderA: ['在工具行四视图右侧取消勾选「Y 轴同步」', '打开「⚙ 设置 → 2.0 功能 ›」设面板 1 上限 1000', '在 1.0 主面板勾选「销量」'],
    orderB: ['取消勾选「Y 轴同步」', '在「⚙ 设置 → 2.0 功能 ›」选 [面板 2] 输 1500', '鼠标经面板 1 点空白处失焦'],
    riskWithoutRule: '顺序 A 若将销量开关拼入限位签名，开启「销量」会冲掉 1000；顺序 B 经过面板 1 触发悬停会把 1500 错写进面板 1。',
    contract: '单面板限位签名仅绑定「国家 × 产业 × 币种 × 面板键」；「⚙ 设置」打开期间冻结画布悬停面板焦点，失焦提交严格落入所选面板。',
    priorityRule: 'gearOpen 显式锁存面板 > 画布悬停焦点；限位作用域独立于「销量」等图层开关。',
    codeRef: 'SyncControls.tsx · ChartToolbar.tsx · PriceTrend/index.tsx',
  },
  {
    id: 'ORD-12',
    tag: '报告水银柱与快捷键',
    scenario: 'F2 报告水银柱 / 调出修改 × 纠错模式 × 画布区间框选 × Esc 分层关闭',
    orderA: ['展开右侧 F2「报告」面板及「套组」浮窗', '连按 Esc 逐层收起'],
    orderB: ['开启「纠错模式」并画布拖选区间（或正按住底缘拖拉条拖拽）', '按 1 次 Esc'],
    riskWithoutRule: '未分层拦截时按一次 Esc 会同时关掉套组浮窗、收起报告面板、清空区间框选并退出纠错模式。',
    contract: '每次按 Esc 严格只剥离当前最顶层活跃交互：底缘高度拖拽取消 / 套组浮窗 → 报告面板 / 液态工具扇 / 设置二级与主弹层 → 纠错模式 → 区间框选/单周固定，绝不连环双关。',
    priorityRule: 'Esc 严格自顶向下单步剥离：活跃拖拽 / Modal & 子浮层 > 面板 / Popover > fixMode > Range Brush / Pinned Week。',
    codeRef: 'BriefingSidebar.tsx · FloatingQuickMenu.tsx · ChartHeightResizeBar.tsx · Chart.tsx',
  },
  {
    id: 'ORD-13',
    tag: '图表工具行',
    scenario: '图例悬停高亮 / 搜索「只看匹配（M）」× 按 Esc 关闭 / 行内点隐藏',
    orderA: ['打开图例', '悬停某产品行（其余线降透 20%）', '直接按 Esc 关闭'],
    orderB: ['打开图例输入型号搜出 M 条', '点击「只看匹配（M）」自动隔离并恢复被隐藏的命中分图'],
    riskWithoutRule: '受控关闭或隐藏元素后 onMouseLeave 丢失，会导致全图剩余曲线永久锁在 20% 暗态；命中线所在分图若处于隐藏态会导致只看匹配后空白。',
    contract: 'Esc、外部点击、行内隐藏/只看均强制归零 legendHoverKey 恢复 100% 对比度；点击「只看匹配（M）」同步调用 `onUnhideCharts` 恢复含匹配型号的隐藏分图。',
    priorityRule: '任何关闭与显隐变更强制 onHover(null, null)；只看匹配联动恢复命中分图。',
    codeRef: 'LegendTools.tsx',
  },
  {
    id: 'ORD-14',
    tag: '三态匹配明细表',
    scenario: '顶中 6 点拖拽换位 × 三套视图明细切换（可搜索价差基准 / 合并单图 / 价格摆位 8 列表）',
    orderA: ['在产品组/品牌组「分页签」下用可搜索下拉切换「价差基准」', '切至「合并视图」或主图「合并单图」', '再切至主图「价格摆位」'],
    orderB: ['按住主图第 1 组顶中 38×15px 横 6 点药丸拖至第 2 位', '查看下方产品组名称页签顺序与导出 Excel「组」列'],
    riskWithoutRule: '若合并单图仍保留分页签与价差基准会造成语义冗余；若价格摆位仍挂多周宽表会迫使用户在几十列里找当期单点；若导出 Excel「组」列退化写 SKU 名会丢失业务自定义组名。',
    contract: '① 产品组与品牌组仅在分页签/单组下渲染「产品价差」与可搜索「价差基准」（合并视图自动隐藏）；② 合并单图强制纯合并去重「价格明细」；③ 价格摆位自动切换为 8 列单时点「价格摆位明细」；④ 产品组页签标题与导出 Excel「组」列严格采用产品组名称，并随顶中拖拽换位实时同步。',
    priorityRule: '主图视图形态决定下方唯一匹配表组件；state.mains 唯一组序与组名真源。',
    codeRef: 'Dashboard.tsx · TrendTables.tsx · PlacementDetailTable.tsx · useCardDragReorder.ts',
  },
  {
    id: 'ORD-15',
    tag: '促销权益展现',
    scenario: '开「促销权益」× 切产品组 / 品牌组 / 合并单图 × 双击锁周',
    orderA: ['「⚙ 设置」开启「促销权益」', '切「品牌组」或「合并单图」并双击 W45 固定'],
    orderB: ['先在「品牌组」双击 W45 固定', '再开「⚙ 设置」→ 「促销权益」'],
    riskWithoutRule: '若促销弹阻塞浮窗或分双栏挤压底卡，会导致品牌组与合并单图漏显 Offer 或排版错位。',
    contract: '两种顺序完全一致：三种趋势视图统一在底卡内对应产品行下方换行嵌入微灰底色单行流加粗 Offer，无弹窗打扰、无双栏挤压。',
    priorityRule: '全趋势视图统一消费同一底卡 Inline Offer 渲染器。',
    codeRef: 'Chart.tsx · ColumnsView.tsx · PriceTrend/index.tsx',
  },
  {
    id: 'ORD-16',
    tag: '摆位与时间窗',
    scenario: '价格摆位选早周（弹窗「回到最新」）× 切回趋势；摆位双币（与明细解耦）+ 近 N 周补全 × 分享',
    orderA: ['切「价格摆位」在时间弹窗选早周 W38', '切回「产品组」查完整曲线，再进时间弹窗点「回到最新」'],
    orderB: ['在「价格摆位」切「精确」、开工具行「美金 / 本币」并在设置选「补全历史价 · 近 4 周」', '点顶栏「分享」在新标签页打开'],
    riskWithoutRule: '顺序 A 若把起止压成 W38–W38 会导致切回趋势只剩 1 个孤点；顺序 B 若双币与明细表强绑定或未写 URL，分享后会丢失排布、双币与回溯窗口。',
    contract: '摆位选早周按原窗口跨度向左平移起点，切回趋势依然呈现完整多周曲线（弹窗头部随时点「回到最新」归位）；摆位排布 `plm`、卡片留空斜杠双币 `dc=1`（与下方明细表独立双币解耦）及历史回溯范围 `hf=1&hfw=4` 全量写入 URL 100% 复现。',
    priorityRule: 'TimeBox 平移跨度 > 单点坍缩；摆位双币与明细双币独立解耦；plm/dc/hf/hfw 全进 URL。',
    codeRef: 'TimeBox.tsx · ColumnsView.tsx · PlacementDetailTable.tsx · urlSync.ts',
  },
  {
    id: 'ORD-17',
    tag: '访客与权限',
    scenario: '访客免密直通 × 访问 ?p=config × 顶栏切「管理员登录」',
    orderA: ['登录门点「以访客身份直接访问」', '在地址栏手工拼 ?p=config&s=price'],
    orderB: ['访客浏览看板选好 R 国穿戴产品组与报告草稿', '点顶栏「管理员登录」登录后进入'],
    riskWithoutRule: '顺序 A 若不拦截会渲染出满屏 403 报错的管理台壳层；顺序 B 登录若清 URL 会丢失访客刚配好的筛选上下文。',
    contract: '顺序 A 页面展示无权访问提示卡并提供「管理员登录」与「返回看板」按钮（后端所有管理 API 对访客会话严格返回 403）；顺序 B 登录后完整保留 URL 筛选参数与本地报告草稿直达对应上下文。',
    priorityRule: '前端路由守卫 + 服务端 RBAC 双保险；登录保留目标 URL 参数。',
    codeRef: 'App.tsx · LoginGate.tsx · server.py',
  },
  {
    id: 'ORD-18',
    tag: '管理台价格清洗',
    scenario: '价格明细导入文件自动识别（原始全量表 vs Raw 33列 vs 展示 28列）与引导式单条新增',
    orderA: ['在「展示明细」页拖入带 color_size 的原始全量表，或拖入 33 列 Raw 标准表'],
    orderB: ['在「展示明细」点「新增价格记录」弹窗录入新机型（行内填可选「系列」），保存原子建档'],
    riskWithoutRule: '原始全量表硬塞入库会污染列结构；单条手工补价若全靠手敲自由文本极易拼错品牌、遗漏汇率或被迫跳去产品树先建档。',
    contract: '顺序 A 前置识别：原始全量表友好拦截并指引 `tools/raw-cleaner/clean_cli.py` 与内部 Agent，33 列 Raw 引导切入「Raw 清洗确认」；顺序 B 引导式弹窗清晰分区「必填信息 *」与「选填信息」，自动带出最新周/日期/汇率/默认平台，全下拉联想并在保存时连同新品可选系列一次原子建档。',
    priorityRule: 'detect-format 前置分流；引导式下拉与默认值填充优先于自由手敲。',
    codeRef: 'PriceDetailPage.tsx · store.py · entity_check.py',
  },
  {
    id: 'ORD-19',
    tag: '管理台平滑采信',
    scenario: '一键最平滑颜色连贯采信 / 批量审核采信 × 确认清洗写入展示明细 × 撤销',
    orderA: ['「Raw 清洗确认」点「一键最平滑采信」（或勾选多组批量审核采信）→ 确认', '点底部提示条「撤销」'],
    orderB: ['「Raw 清洗确认」完成采信', '点「确认清洗并写入展示明细（upsert / replace）」→ 点「撤销上次写入」'],
    riskWithoutRule: '批量采信若不先预览差异或无撤销，大规模写入一旦后悔需手工找快照；确认写入展示明细若不自动同步发布层，返回看板看不到新价。',
    contract: '一键最平滑采信先开差异预览弹窗（含颜色分化提示与已静默历史单候选数），确认后原子写入并给即时「撤销」条；确认写入展示明细同时刷新正式看板，也提供一键撤销回退。',
    priorityRule: '先预览后落盘 → 单次硬链接秒级备份 → 即时撤销 + 自动同步正式看板。',
    codeRef: 'PriceAdjudicationView.tsx · PriceDetailPage.tsx · store.py',
  },
  {
    id: 'ORD-20',
    tag: '管理台价格清空',
    scenario: '展示明细筛选状态下点「清空全表」× 改每页条数',
    orderA: ['在「展示明细」按国家=JP 筛选（仅显示 500 行）', '点击「清空全表」'],
    orderB: ['在「展示明细」把每页条数从 100 改为 500', '翻到第 3 页后修改筛选条件'],
    riskWithoutRule: '顺序 A 若确认弹窗展示筛选后的 500 行而非全表总行数，极易造成灾难性误清空；顺序 B 改筛选若不归第 1 页会导致空页假象。',
    contract: '「清空全表」弹窗强制拉取并高亮展示未筛选真实全表总行数，要求显式确认并前置自动备份（可在备份恢复一键还原）；改筛选自动归第 1 页，每页条数（50/100/200/500）稳定保持。',
    priorityRule: '清空全表核对真实未筛选全量行数；改筛选自动回第 1 页。',
    codeRef: 'PriceDetailPage.tsx · store.py:clear_table',
  },
  {
    id: 'ORD-21',
    tag: '管理台草稿',
    scenario: '修改任意管理表（未点保存）× 发布到看板 / 导出 / 切菜单 / 后退',
    orderA: ['对比品牌顺序拖拽芯片（未点保存）', '点右上角「发布到看板」或点「导出」'],
    orderB: ['在管理台改数据（未点保存）', '点击浏览器「后退」键或切左侧 10 分区侧栏'],
    riskWithoutRule: '绕过未保存守卫会静默发布或导出旧库数据、或直接丢弃未保存表单。',
    contract: '存在未保存草稿时：发布弹窗顶部强告警并禁用「立即发布 / 导出洁净包」；导出先弹窗提醒；切侧栏与浏览器后退均触发 confirmLeave 拦截。',
    priorityRule: '未保存脏态守卫阻断所有外部发布与页面离开。',
    codeRef: 'PublishDashboardModal.tsx · TableQuickIO.tsx · PageContext.tsx',
  },
  {
    id: 'ORD-22',
    tag: '管理台草稿',
    scenario: '全管理台批处理勾选 × 跨筛选切换 × 搜索框未回车',
    orderA: ['价格明细开「只看异常」→ 清空选择 → 只勾 2 行点「批量改价」'],
    orderB: ['搜索框打字 "Mate"（未按回车）→ 直接点「全选全部筛选」或「导出」'],
    riskWithoutRule: '隐式全选会把 2 行膨胀回全表；未回车搜索会导出未过滤全量数万行。',
    contract: '所见即所选：任何加载/批处理后勾选集显式归空，切筛选自动裁剪隐藏勾选；批处理与导出前同步 flush 输入框最新关键词。',
    priorityRule: '所见即所选（WYSIWYG Selection）+ 动作前强制 flush 搜索词。',
    codeRef: 'PriceDetailPage.tsx · BenchmarkPage.tsx · PromoPage.tsx',
  },
  {
    id: 'ORD-23',
    tag: '发布与恢复',
    scenario: '改错数据 → 发布 → 备份恢复（同步重发）× 在途刷新竞态',
    orderA: ['修改并发布错误数据', '去「备份恢复」点恢复（默认勾选同步重发）', '返回正式看板'],
    orderB: ['修改保存触发后台 draft 刷新', '不等完成立刻点顶栏「返回看板」'],
    riskWithoutRule: '顺序 A 若不同步重发会导致工作层回滚但看板仍显示错数；顺序 B 晚到的 draft 包会反向覆盖正式看板。',
    contract: '恢复备份默认同步重发正式看板（恢复前还会再生成一次预备份确保恢复本身可逆）；单调纪元锁 packScopeEpoch 自动丢弃过期在途刷新，返回看板同时剥离 preview=draft。',
    priorityRule: 'packScopeEpoch 后发胜出；恢复同步重发保障双层一致。',
    codeRef: 'BackupsPage.tsx · packScope.ts · PageHeader.tsx · store.py',
  },
  {
    id: 'ORD-24',
    tag: '产品树与多国对标',
    scenario: '三级交互产品树治理（三态勾选并系列 / 一键撤销）× 25 国统一对标 × 孤儿引用双层拦截',
    orderA: ['在产品树清洗工作台展开「品牌 → 系列（含未指定系列）→ 型号明细」跨系列勾选多款型号点「批量设/并系列」', '检查影响横幅或点「撤销上次操作」'],
    orderB: ['在竞品对标（默认全选 25 个启用国家）编辑对标配对', '或试图删除仍被「价格主表 / 看板价格表」引用的国家或型号'],
    riskWithoutRule: '旧版黑盒正则跨代合并易误伤同系列不同代机型；竞品对标若保留单国/多国双模式切换极易让管理员漏配他国；孤儿删除会令打包崩溃。',
    contract: '① 产品树入口收起旧版正则跨代合并与独立规格治理页，统一为自然三级交互树（品牌/系列/型号三态级联勾选、行内改/并/清系列、型号直接改/删，写前自动备份并支持一键撤销）；② 竞品对标收敛为纯「多国统一配置」（默认全选 25 国，无价国自动跳过）；③ 服务端双层引用完整性校验拒绝孤儿删除并报出引用行数。',
    priorityRule: '显式三级树白盒治理 + 写前自动备份可逆；多国统一写入；双层引用完整性先于删除落盘。',
    codeRef: 'TaxonomyCleanPanel.tsx · ProductTreePage.tsx · BenchmarkPage.tsx · store.py',
  },
  {
    id: 'ORD-25',
    tag: '选品工作区',
    scenario: '「自动带出竞品」开关切换时机（先开再勾 vs 先勾再开 vs 关掉不删）',
    orderA: ['保持默认开启「自动带出竞品」', '依次勾选 2 款华为产品'],
    orderB: ['先关闭「自动带出竞品」并手动勾选 2 款华为产品', '随后重新打开「自动带出竞品」', '再关闭「自动带出竞品」'],
    riskWithoutRule: '若默认关闭或开启后不回溯已勾选产品，用户先选品再开开关会毫无反应，造成体验割裂。',
    contract: '两种顺序完全收敛一致：「自动带出竞品」首次默认开启（记入会话偏好）；由关切开瞬间立即回溯补齐当前已选我司产品全部缺失的官方对标竞品；由开切关保留当前已选品不动，仅停止后续勾选自动联动。',
    priorityRule: '开启即回溯同步（零割裂）+ 关闭保留现选（零误删）。',
    codeRef: 'ProductPickerModal.tsx',
  },
  {
    id: 'ORD-26',
    tag: '首次引导与页头',
    scenario: '首次交互式导览（4 步，管理员 5 步）× 立即手点浮窗 × 右上角「使用引导」重开',
    orderA: ['新用户首次登录或访客进入看板，静候 450ms', '逐步走完 4 步（管理员 5 步）可穿透聚光灯交互导览（第 2 步可亲自操作选品浮窗并避让独立气泡）', '点完成/跳过或按 Esc 关闭导览'],
    orderB: ['新用户首次进入后在 450ms 内立即点开「产业与产品」选品浮窗'],
    riskWithoutRule: '若导览只指外框不进内部，用户看不到产品组与走势图的对应关系；若导览期间不避让工作区独立气泡会造成多层浮窗重叠。',
    contract: '顺序 A 首次平稳弹出 4 步（管理员 5 步）可穿透聚光灯交互导览（导览期间工作区局部气泡自动避让），完成/跳过写入 localStorage（LPL3.ui.onboardingV2.<role>）永不复弹，右上角「使用引导」随时重开；顺序 B 检测到已有浮窗/弹窗时主动避让不打断。',
    priorityRule: '用户主动浮窗 > 首次自动引导；全局导览激活 > 工作区局部气泡；退出自动无损收起代开浮窗。',
    codeRef: 'OnboardingTour.tsx · ProductPickerModal.tsx · PageHeader.tsx · App.tsx',
  },
];

const globalEdgeRows: EdgeCaseRow[] = [
  {
    id: 'EDG-01',
    category: '空态与隐藏',
    severity: 'P1',
    trigger: '某面板/品牌列内所有折线均被图例隐藏（all > 0 但 vis === 0）',
    uiBehavior: '卡片明确提示「该组已选产品均已隐藏，点击顶部图例恢复」，绝不误报「无数据」；分图保持共享高度不塌陷',
    dataRule: '图例按钮高亮提示隐藏线数，设置内 Y 轴范围面板切换药丸保持可用',
    recovery: '点击图例「全部显示」或逐条点亮眼睛',
  },
  {
    id: 'EDG-02',
    category: '孤立单点与缺周',
    severity: 'P1',
    trigger: '某产品仅单周有价（前后均缺），或仅勾选 RRP 且中间缺采',
    uiBehavior: '画布绘制清晰可见圆点绝不隐形；缺周沿用仅对中间孤立单周缺口生效，连续 ≥2 周缺口保持断线',
    dataRule: '不插值、不造点、沿用值绝不进极值标签、周环比与产品价差',
    recovery: '周粒度 + 折后价下「缺周沿用」默认开启',
  },
  {
    id: 'EDG-03',
    category: '颜色分化与脏价保护',
    severity: 'P0',
    trigger: '同周多候选中混入 ＜5% 超低脏价、高价尖峰，或两颜色存在长期价差（如 R 国 Honor Magic V5 Dawn Gold vs Black）',
    uiBehavior: '全局颜色连贯维特比求解器双向过滤骤降与骤升、锁定连续主色不跨周交替，并在预览弹窗标出「颜色分化」供按产品一次复核；同平台不同店铺零惩罚完全等价',
    dataRule: '颜色比较前自动剥离 `16+512` 等容量前缀；`<5%` 脏价按 `(产业, 品牌, 型号)` 三元组四端一致过滤',
    recovery: '在「Raw 清洗确认」点击「一键最平滑采信」预览并确认，支持即时撤销',
  },
  {
    id: 'EDG-04',
    category: '历史单候选静默',
    severity: 'P0',
    trigger: '11 万行历史价格主表中，存在上万条「非该国最新周且仅 1 个候选」的旧异常（既无法切候选也不可能补采历史）',
    uiBehavior: '裁决队列与异常检查默认自动静默此类不可操作噪声（实测 11.5 万行直接消除 76.5% / 12,304 条无效告警），仅在队头轻声展示「已静默 N 条历史单候选」；最新周单候选与历史多候选照常告警',
    dataRule: '按每个国家编码动态计算最新周 `latest_week_by_cc`，确保各地区进度不同步时判断精准',
    recovery: '如需底层审计，可通过 `/api/clean-check?includeHistoricalSingle=1` 查看全量原始记录',
  },
  {
    id: 'EDG-05',
    category: 'CSV 企业级性能与列错位拒收',
    severity: 'P0',
    trigger: '企业 Windows 电脑（开启 Defender 扫描与磁盘加密）维护 11 万+ 行 CSV，或停服手工改 CSV 导致列错位/缺关键列',
    uiBehavior: '写操作不再因 30 秒超时失败（硬链接备份 < 1ms、跳过未改动表重写、超时放宽至 180 秒）；`重建数据.bat` 自动拦截列错位脏行并隔离输出至 `data/rejects/`，绝不静默污染正式看板',
    dataRule: '原子写采用新 tmp + os.replace，绝不改写原 inode，确保硬链接备份快照字节级安全可回滚',
    recovery: '按 `data/rejects/` 明细修正错位行后重新运行重建或通过管理台引导式导入',
  },
  {
    id: 'EDG-06',
    category: '编码碰撞消歧',
    severity: 'P1',
    trigger: '6 产业全放开后，PC/IoT 同型号存在仅差标点符号的纯 ASCII 配置（如 Core Ultra 7 与 Core Ultra 7+）',
    uiBehavior: '两款配置独立展示，打包与发布绝不因 SKU id 冲突崩溃',
    dataRule: 'pack_builder.py 对碰撞 slug 自动追加 6 位确定性 SHA-1 后缀，与行序无关',
    recovery: '系统自动消歧，无需人工干预',
  },
  {
    id: 'EDG-07',
    category: '并发乐观锁、端口冲突与权限失效',
    severity: 'P1',
    trigger: '两名管理员同时改同一张表（409）、同机残留旧目录实例占用 8321 端口、或管理员重置密码/降级某账号角色（401/403）',
    uiBehavior: '并发冲突返回 409 提示刷新合并；启动脚本通过 `port_guard.py` 识别 8321 占用 PID 与旧实例路径并交互引导安全接管；角色变更在定期复核、切回标签页或下次 API 调用时自动同步权限',
    dataRule: '写接口强制携带 If-Match 表版本号；同机多端口 Cookie 按 `pl_session_<port>` 隔离',
    recovery: '刷新表格重提、按启动窗口提示一键停旧实例或重新登录',
  },
  {
    id: 'EDG-08',
    category: '窄屏与 F2 水银柱避让底线',
    severity: 'P2',
    trigger: '笔记本半屏（1024–1320px）打开多分图趋势、920px 选品浮窗或底部报告胶片横轨',
    uiBehavior: 'F2 报告水银柱挂载 `data-f2-dock="active"` 自动预留右侧手柄安全边距（0px 挤压主图）；开启底部报告「横轨」时自动为底部明细表追加滚动避让间距；窄屏明细表仅冻结首列产品名保障时间列宽裕',
    dataRule: '所有标签与按钮加 flexShrink: 0 / whiteSpace: nowrap 防止文字劈行',
    recovery: '通过横向滚动条、图位翻页器或报告「浮卡 / 横轨」切换顺畅浏览',
  },
];
</script>

# 04 · 跨控件交互顺序与极端场景总手册

<SpecMeta
  module="全系统状态机契约（26 组点击顺序 + 极端防御 + Esc 分层栈）"
  roles="产品 / 研发 / QA / 评审"
  surfaces="看板 + 报告水银柱 + 管理台 + 采信引擎 + 双引擎部署"
  source="interactionAudit20261209.test.tsx · multiConfig1B2A20261214.test.tsx · chartHeightResizeBar.test.tsx · archQuality20261215.chartBriefingDataModel.test.tsx"
/>

> [!IMPORTANT]
> 本章是网页版 PRD 的核心资产：完整固化 **26 组经自动化回归测试保护的「点击顺序契约（`A → B → C` vs `B → A → C`）」与「极端边界规则」**，涵盖首次登录引导、920px 单排多配置与「存为模板」、工作区双模式与自动带出竞品、换国保品、双击锁周、唯一「时间同步」与工具行「Y 轴同步」、底缘 M1 高度拖拉条、三态匹配明细表、F2 报告水银柱、三级交互产品树治理、25 国统一对标与双引擎部署护栏。任何新迭代均不得破坏以下契约。

---

## 1. 全系统 26 组点击顺序契约对照矩阵（`A → B` vs `B → A`）

支持按业务模块标签筛选或输入关键词快速检索：

<OrderMatrix :cases="orderCases" />

---

## 2. 全系统极端场景与降级规则总表

<EdgeCaseTable :rows="globalEdgeRows" />

---

## 3. 键盘 `Esc` 分层关闭优先级栈

多浮层、拖拽手势或交互模式叠加时，每次按下 `Esc` **严格只剥离当前最顶层，绝不连环双关**：

1. **Layer 1（瞬时手势与模态框最高优先）**：`ChartHeightResizeBar` 正在按住拖拽的高度预览取消 / `OnboardingTour` 首次交互引导 / 模态确认框（`新增价格记录`、`一键最平滑采信预览`、`清空全表确认`、`报告 16:9 预览`、`PublishDashboardModal`、`DataHelpModal`）。
2. **Layer 2（顶层弹层与选品子态）**：
   - F2 水银柱子层（`套组` 存取浮窗 → `报告` 浮卡/横轨面板，或底舱 `⋯` 液态工具扇）；
   - 顶部 `TimeBox` 时间日历弹窗；
   - 工具行弹层（`⚙ 设置` 内 `2.0 功能 ›` / 主设置弹层、`图例` 弹层——关闭即强制归零悬停暗线）；
   - 920px 选品浮窗子态（`搜索框聚焦先清词` → `多配置勾选浮层 / 清空全部确认 / 按对标拆组确认气泡` → `工作区退回列表` → `选品主浮窗关闭并完整回滚草稿`）。
3. **Layer 3**：`纠错模式`（`fixMode`）。
4. **Layer 4（画布最底层）**：画布区间刷选量尺（`Range Brush`）或双击固定的单期（`Pinned Week`），单次 `Esc` 带 `preventDefault()` 不向上穿透。
