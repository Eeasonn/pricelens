<script setup lang="ts">
const chartSpots = [
  {
    id: 1,
    x: 4.6,
    y: 22.4,
    label: '⚙ 图表显示设置（齿轮）',
    category: '工具行 · 固定最左',
    action: '点击打开 Y 轴与显示设置弹层（在产品组/品牌/合并所有模式下横坐标严格固定在最左）',
    immediate: '弹层含：仅看主品、分图 Y 轴拉齐（分图专属）、Y 轴上下限/自适应、每格高度滑杆、Y 刻度线、价格档位带、Y 轴自动压缩；任一项偏离默认值时齿轮右上角亮蓝点',
    ripple: '取消「分图 Y 轴拉齐」后出现面板选择器，可为单个分图单独指定 Y 轴上下限；弹层打开期间自动冻结悬停面板切换，防止鼠标移出弹层时劫持目标面板',
    persist: 'sessionStorage（分视图局部记忆）；切币种自动清零手动 Y 限位',
    edge: '输入下限 ≥ 上限时实时校验拦截不提交；品牌·摆位模式下仅保留适用项',
  },
  {
    id: 2,
    x: 12.1,
    y: 22.4,
    label: '显示模式（产品组 | 品牌 | 合并）',
    category: '工具行 · 核心视图',
    action: '点击在三种组织维度间切换',
    immediate: '① 产品组：每张产品卡 1 个独立分图，主品+对标竞品同框；② 品牌：把所有已选产品按品牌自动归列，并出现「展示：趋势 | 摆位」切换；③ 合并：全部已选产品汇入单张大图',
    ripple: '自动联动：① 切「品牌·摆位」自动退出纠错模式并隐藏折线样式与缺周沿用；② 下方「价差与明细」页签自动在产品组页签与品牌列页签间同步切换',
    persist: 'URL v= / merge= + sessionStorage',
    edge: '只有 1 个产品组时「产品组」与「合并」视觉等价，但仍允许切至「品牌」看同品牌内型号价位梯队',
  },
  {
    id: 3,
    x: 21.7,
    y: 22.4,
    label: '折线样式（阶梯 | 平滑）',
    category: '工具行 · 曲线形态',
    action: '点击切换「阶梯」或「平滑」',
    immediate: '全局曲线立即在方形调价阶梯（step-end）与圆滑过渡曲线（smooth，任意粒度默认）之间无刷新切换',
    ripple: '同步应用于全部产品组分图、品牌趋势分图、合并图与多平台对比图',
    persist: 'sessionStorage（跨国家/产品切换保持偏好）',
    edge: '在「品牌·摆位」截面图模式下无折线，此槽位自动不渲染不占位',
  },
  {
    id: 4,
    x: 79.3,
    y: 22.4,
    label: '图位翻页（1–3 / N  < >）',
    category: '工具行 · 右簇',
    action: '点击左右箭头在超出当前屏幕可视列数（默认 1–3 列）的多张分图间平移浏览',
    immediate: '横向轨道平滑翻动并同步更新「当前可见区间 / 总数」指示器',
    ripple: '配合每张分图顶部的「向前/向后换位」与「隐藏此图」，支持把关心的产品组调至第一屏并排对比',
    persist: 'URL offset=（仅非 0 时写入）',
    edge: '当筛选后分图总数 ≤ 当前视口列数或切换为「合并」时，翻页器自动隐藏；若隐藏某图导致当前页越界会自动前移回合法页',
  },
  {
    id: 5,
    x: 85.7,
    y: 22.4,
    label: '图例 N（系列隔离与显隐）',
    category: '工具行 · 右簇',
    action: '点击展开全局图例弹层（按钮数字实时显示当前活跃系列总数）',
    immediate: '列出全部已选系列，支持单击切换显隐、点击「只显示此款」一键隔离单线、以及「全部显示」一键恢复',
    ripple: '图例隐藏的系列同步从主图画布与悬停卡消失；若所有竞品被隐藏不会把主品一并清空',
    persist: '当前会话内存态；切国家/重新应用选品时自动重置为全显',
    edge: '存在被隐藏系列时按钮蓝框高亮提醒，避免用户误以为「数据丢失」',
  },
  {
    id: 6,
    x: 90.8,
    y: 22.4,
    label: '缺周沿用（外置独立开关）',
    category: '工具行 · 右簇',
    action: '点击开启/关闭单周缺口水平沿用（紧挨图例右侧、⋮ 左侧，24px 同高胶囊）',
    immediate: '开启后，若某产品中间仅孤立缺采 1 周（前后两周均有真实折后价），该缺周按上一周折后价画水平线并标空心圆点，悬停与明细表标注「沿用 / (沿用)」',
    ripple: '严格隔离于视觉展示层：沿用周绝不进入最高/最低价标签、区间极差、区间涨跌、同组价差或环比计算',
    persist: 'sessionStorage（dashboard.carryGap）；月/季粒度或仅 RRP 态下保留勾选记忆',
    edge: '以下三种场景自动禁用（置灰 + Tooltip 说明原因）：① 粒度为月/季；② 价格类型切换为「仅 RRP」；③ 处于「品牌·摆位」截面模式（不渲染）',
  },
  {
    id: 7,
    x: 94.6,
    y: 22.4,
    label: '⋮ 更多显示选项',
    category: '工具行 · 右簇最右',
    action: '点击展开次级显示菜单（包含非默认激活项时右上角亮蓝点）',
    immediate: '分区承载：① 视图（多平台对比、时点摘要）；② 价格线（折后价 / RRP 复选，至少留 1 项）；③ 标注与信息（悬停比率 周环比|折扣率、价格标签 精简|完整、大促档期、促销权益、价格变化提醒阈值、销量柱层、销毛率小卡）',
    ripple: '开启「时点摘要」在图右侧原地展开 336px 内嵌面板并自动压窄画布；勾选「仅 RRP」时立刻联动禁用「缺周沿用」',
    persist: 'URL pt=（价格类型）+ sessionStorage（其余次级偏好）',
    edge: '月/季粒度下「促销权益」自动置灰标「仅周粒度」且不计入 ⋮ 蓝点提示；价格类型最后 1 项禁取消',
  },
  {
    id: 8,
    x: 12.5,
    y: 28.8,
    label: '面板工具（隐藏 / 向前 / 向后换位 / 拖拽）',
    category: '分图卡头',
    action: '点击分图左上角小图标隐藏单图、左右换位，或按住顶部居中六点手柄拖拽排序',
    immediate: '分图卡立即互换顺序或收起（工具行右簇随之亮起「显示全部（N 已隐藏）」一键恢复按钮）',
    ripple: '换位后全链路四端同步更新：画布分图序、底部「价差与明细」页签序、选品浮窗卡片序、以及 URL main= 顺序',
    persist: '顺序写入 URL main=；单图隐藏为当前会话态',
    edge: '隐藏到仅剩最后 1 张可见分图时，其隐藏按钮自动禁用，保证画布绝不陷入全空黑洞',
  },
  {
    id: 9,
    x: 5.3,
    y: 92.1,
    label: '轴同步（X 轴与时间区间联动）',
    category: 'Y 轴列底部',
    action: '点击开启/关闭多分图时间轴同步（默认开启）',
    immediate: '开启时：拖动任意分图底部的微型时间滑块，或在任意分图画布上拖拽「区间量尺」，全部可视分图同步对齐同一时间窗与同一量尺选区；关闭时：每张分图独立缩放、独立刷选区间量尺',
    ripple: '从「关闭（各图不同选区）」切回「开启」时，按当前聚焦/首张有效选区对齐同步，不突然清掉用户的区间测量结果',
    persist: 'URL sync=0|1',
    edge: '仅在多分图横向排布时出现；合并图与单分图不显示冗余按钮',
  },
  {
    id: 10,
    x: 97.2,
    y: 86.6,
    label: '+ 悬浮快捷球（纠错模式 / 快速入口）',
    category: '右下角 FAB',
    action: '点击右下角黑色「+」悬浮球展开快捷动作菜单',
    immediate: '管理员与维护人员可一键开关「纠错模式」（进入后点击曲线上任意价格点直接跳转管理台定位该周该机型的价格明细/候选裁决）；同时提供回到顶部等快捷动作',
    ripple: '纠错模式在产品组与品牌趋势视图间共享，但切换到「品牌·摆位」或切到 viewer 角色时自动退出',
    persist: '内存态（刷新页面默认关闭，防误触）',
    edge: '普通 viewer、纯看板部署与静态在线版自动隐藏「纠错模式」入口，绝不露出死链',
  },
];

const m04Steps = [
  { at: 0.4, label: '产品组分图 → 品牌·趋势', detail: '将同批已选机型按品牌自动归列，横排对比各品牌自身价格走势' },
  { at: 1.8, label: '品牌·趋势 → 品牌·摆位', detail: '一键切至时点价位梯队截面图，自动隐藏折线样式与缺周沿用，直观对比各品牌价格带布局' },
  { at: 3.1, label: '切换至合并视图', detail: '全部机型汇聚至单张主图同轴叠绘，适合精准比对交叉点' },
  { at: 4.4, label: '切回产品组分图', detail: '完整恢复主品 + 对标竞品分图布局，零数据丢失' },
];

const m05Steps = [
  { at: 0.4, label: '周粒度开启「缺周沿用」', detail: '点击图例右侧外置「缺周沿用」胶囊，中间孤立单周缺口按上周折后价水平连平并标空心点' },
  { at: 1.7, label: '切至月粒度 → 自动禁用', detail: '切换筛选条为「月」，按钮自动置灰禁点，悬停提示「仅周粒度支持缺周沿用」' },
  { at: 3.2, label: '切回周粒度 → 自动恢复激活', detail: '切回「周」无需重新勾选，保留的偏好自动恢复高亮' },
  { at: 4.5, label: '⋮ 改为「仅 RRP」→ 自动禁用', detail: '在 ⋮ 菜单勾选 RRP 并取消折后价后，「缺周沿用」立即置灰提示「仅折后价生效」' },
];

const m06Steps = [
  { at: 0.4, label: '画布拖拽刷选时间段', detail: '在曲线画布按住左键横向拖选 W 区间，生成蓝色区间量尺，区间外曲线自动淡化降低干扰' },
  { at: 2.1, label: '切换「区间极差 ↔ 区间涨跌」', detail: '顶部胶囊原地切换卡片指标（最高−最低极差 vs 起点→终点涨跌），区间卡片固定在下方不遮曲线、无滚动条' },
  { at: 3.5, label: '轴同步 OFF → ON 保留选区', detail: '关闭轴同步可单图独立刷选；重新开启轴同步时保留当前选区并同步给其余分图' },
];

const m07Steps = [
  { at: 0.4, label: '点击「向后换位」', detail: '第一张产品组分图与第二张分图瞬间互换位置，主图与下方价差明细页签同步调序' },
  { at: 1.9, label: '点击「向前换位」复原', detail: '全链路恢复原位，URL main= 参数与画面完全一致' },
];

const m08Steps = [
  { at: 0.4, label: '打开图例并隔离单条曲线', detail: '点击「图例 N」→ 点单款「只显示」聚焦单线，随后点「全部显示」一键恢复' },
  { at: 2.6, label: '齿轮关闭「分图 Y 轴拉齐」', detail: '打开最左 ⚙ 弹层取消「分图 Y 轴拉齐」，进入逐面板独立 Y 轴量程模式' },
  { at: 3.8, label: '微调上限并恢复自适应', detail: '点击步进按钮手动调整该面板 Y 轴上限，再点「自适应」一键清零回自动量程' },
];

const m09Steps = [
  { at: 0.4, label: '从 ⋮ 进入「多平台对比」', detail: '针对单款重点机型展开跨电商平台（DNS / M.Video / Ozon 等）同框折线比价' },
  { at: 1.9, label: '点击「返回多产品对比」', detail: '无损退回原先的多个产品组分图，原产品与时间范围完好无损' },
  { at: 3.1, label: '打开右下角「+」开启纠错模式', detail: '管理员/维护人员激活纠错模式后，点任意曲线数据点即可直达数据管理台对应记录' },
];

const chartEdgeRows = [
  {
    category: '单周缺口 vs 连续缺多周',
    severity: '规则',
    trigger: '开启「缺周沿用」后，某产品在连续 2 周或以上均缺采价格（如 W42、W43 均空）',
    uiBehavior: '仅「左右紧邻周均有真实折后价的单周缺口」画水平沿用线；连续 ≥ 2 周缺采严格保持断线不连',
    dataRule: '绝不跨越连续多周强行造假数据，确保业务一眼识别真实断货/下架',
    recovery: '属正常规则；如需核查原因可开启纠错模式跳转后台补采',
  },
  {
    category: '区间卡片防透传与防裁切',
    severity: 'P1',
    trigger: '鼠标移入区间极差/涨跌摘要卡查看长产品名，或单图内存在多条系列',
    uiBehavior: '卡片固定置底并居中于画布下方槽位，不覆盖曲线区、不出现内部滚动条；鼠标在卡片内移动时阻断事件透传，不触发背后曲线的悬停浮卡',
    dataRule: '区间内只高亮关键节点（起止/极值），非区间段自动降透明突出焦点',
    recovery: '点击量尺顶部「×」或按 Esc 清除区间选区',
  },
  {
    category: '品牌图无产品选中态',
    severity: 'P2',
    trigger: '在「品牌」显示模式下刷选区间量尺',
    uiBehavior: '区间极差/涨跌卡片纯展示同品牌各机型波动，不出现无意义的「主品选中蓝框」与价差收敛行',
    dataRule: '只有「产品组」模式存在明确的主品基准概念，品牌列是平权展示',
    recovery: '如需看竞品对标价差收敛，切回「产品组」即可',
  },
  {
    category: '仅 RRP 价格线保护',
    severity: 'P1',
    trigger: '用户在 ⋮ 菜单勾选「RRP」并取消「折后价」',
    uiBehavior: '① 尝试再取消「RRP」被拦截禁用（至少保留 1 条价格线）；②「缺周沿用」立即置灰禁用；③ 悬停卡与价差表主价口径自动切换为 RRP',
    dataRule: '保证画布与表格永不出现「双关全空」或「用折后沿用逻辑画 RRP 线」的口径分裂',
    recovery: '在 ⋮ 菜单重新勾选「折后价」即恢复默认',
  },
  {
    category: '切币种清空手动 Y 限位',
    severity: 'P1',
    trigger: '在 ⚙ 齿轮中将 USD Y 轴上限固定为 2000，随后在顶部筛选条切到「本币（RUB）」',
    uiBehavior: '系统自动清空手动上下限并回归自适应刻度，曲线保持满画幅居中展示',
    dataRule: '手动 Y 限位值无币种单位语义，跨币种保留会导致折线被挤出视口',
    recovery: '切至目标币种后按需重新设定 Y 轴限位',
  },
  {
    category: '窄视口（< 1024px）自适应',
    severity: 'P2',
    trigger: '笔记本分屏或平板访问看板',
    uiBehavior: '多分图横向轨道自动降列数（3→2→1 列）并保留恒显底部横向滚动条；图位翻页按真实可见列数动态计算',
    dataRule: '所有图表均通过 ResizeObserver 实时重算 ECharts/SVG 尺寸，零文字重叠',
    recovery: '使用翻页按钮或卡内横向滚动浏览全部分图',
  },
];
const modeGallery = [
  { src: '/media/shots/05-chart-brand-trend.webp', alt: '品牌·趋势视图', caption: '图 2-2a · 品牌 · 趋势（同品牌型号同图趋势）' },
  { src: '/media/shots/06-chart-brand-placement.webp', alt: '品牌·摆位视图', caption: '图 2-2b · 品牌 · 摆位（时点价格带梯队）' },
  { src: '/media/shots/07-chart-merged.webp', alt: '合并视图', caption: '图 2-2c · 合并视图（全选品单画布同轴对比）' },
  { src: '/media/shots/12-chart-platform-compare.webp', alt: '多平台对比视图', caption: '图 2-2d · 多平台对比（从 ⋮ 进入单机跨平台比价）' },
];

const popoverGallery = [
  { src: '/media/shots/08-chart-gear-popover.webp', alt: '齿轮设置弹层', caption: '图 2-3a · ⚙ 图表显示设置（拉齐 / Y 限位 / 高度 / 档位）' },
  { src: '/media/shots/10-chart-legend-popover.webp', alt: '图例隔离弹层', caption: '图 2-3b · 图例弹层（单线隔离 / 勾选显隐 / 全部恢复）' },
  { src: '/media/shots/09-chart-more-popover.webp', alt: '更多显示选项弹层', caption: '图 2-3c · ⋮ 更多显示选项（多平台 / 价格线 / 时点 / 促销 / 销量）' },
];
const rulerGallery = [
  { src: '/media/shots/11-chart-range-ruler.webp', alt: '画布区间量尺与区间涨跌卡', caption: '图 2-4 · 画布拖拽区间量尺（区间内高亮关键节点，区间外自动淡化，底卡无滚动条防透传）' },
];
</script>

# 02 · 价格走势图、统一工具行与交互量尺

<SpecMeta
  module="走势主图 · 统一工具行 · 区间量尺 · 多平台对比"
  roles="全部登录用户（纠错模式仅 admin / operator）"
  surfaces="统一版 / 独立看板 / GitHub Pages"
  source="ChartToolRow.tsx · ChartToolbar.tsx · PriceTrend/index.tsx · ColumnsView.tsx · RangeRulerLayer.tsx"
  tryQuery="?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg"
/>

价格走势主卡是业务日常分析的核心画布。**产品组、品牌（趋势/摆位）与合并** 三种视图共享同一套 **统一工具行（`ChartToolRow`）** 槽位顺序，确保用户在任何视图下肌肉记忆完全一致：

> **左簇**：`⚙ 设置` → `显示（产品组｜品牌｜合并）` → `形态控件（品牌：趋势｜摆位）` → `折线样式（阶梯｜平滑）`  
> **右簇**：`显示全部（有隐藏时）` → `图位翻页` → `图例 N` → **`缺周沿用`** → `⋮ 更多`

---

## 1. 主图工具行与画布控件逐项解剖

<HotspotMap
  src="/media/shots/01-dashboard-overview.webp"
  alt="价格走势主图工具行与面板控件热点解剖"
  title="图 2-1 · 统一工具行（1–7）、面板换位（8）、轴同步（9）与悬浮快捷球（10）"
  :spots="chartSpots"
/>

---

## 2. 四种核心视图形态对照

| 视图模式 | 工具行切换路径 | 适用分析场景 | 专属差异点 |
|---|---|---|---|
| **产品组（默认）** | `显示 = 产品组` | 围绕我司核心主品，分别对比各自对标竞品的价差演变 | 每卡 1 图；主品基准置顶；支持面板隐藏/换位/拖拽与区间价差收敛计算 |
| **品牌 · 趋势** | `显示 = 品牌` → `展示 = 趋势` | 横向观察华为、三星、苹果、荣耀等各品牌内部全线机型的调价节奏 | 自动按品牌聚合已选产品，顺序遵循管理台「对比品牌顺序」；区间卡无主品选中态 |
| **品牌 · 摆位** | `显示 = 品牌` → `展示 = 摆位` | 对比某一时点各品牌产品在价格带上的卡位分布与空白档位 | 截面图形态；工具行自动隐去「阶梯｜平滑」与「缺周沿用」，且自动退出纠错模式 |
| **合并视图** | `显示 = 合并` | 将所有已选机型叠绘在同一张大画布中，精准对照绝对价位交叉点 | 取消图位翻页与「分图 Y 轴拉齐」；单张大图铺满全宽 |

<MediaGallery :items="modeGallery" />

<MotionDemo
  src="/media/demos/m04-display-modes.mp4"
  poster="/media/demos/m04-display-modes-poster.webp"
  title="M04 · 四种核心显示形态连切（产品组 → 品牌·趋势 → 品牌·摆位 → 合并）"
  summary="观察切换不同视图时，工具行左簇齿轮位置保持绝对静止、右簇按能力自动显隐，不产生视觉跳动。"
  :steps="m04Steps"
  tryQuery="?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg"
/>

---

## 3. 三个核心弹层（`⚙` / `⋮` / `图例`）与「缺周沿用」门控

<MediaGallery :items="popoverGallery" />

<MotionDemo
  src="/media/demos/m05-carry-gap-gating.mp4"
  poster="/media/demos/m05-carry-gap-gating-poster.webp"
  title="M05 · 外置「缺周沿用」门控机制（周激活 → 月禁用 → 周恢复 → 仅 RRP 禁用）"
  summary="完整展示缺周沿用按钮在不同时间粒度与价格线组合下的自动禁用提示与状态记忆恢复。"
  :steps="m05Steps"
  tryQuery="?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg"
/>

<MotionDemo
  src="/media/demos/m08-legend-isolate-gear-ylimit.mp4"
  poster="/media/demos/m08-legend-isolate-gear-ylimit-poster.webp"
  title="M08 · 图例单线隔离恢复 + 齿轮取消 Y 轴拉齐单图设限位"
  summary="演示先用图例快速隔离聚焦单条曲线，再在 ⚙ 弹层关闭「分图 Y 轴拉齐」并调整单图 Y 轴上限及一键恢复自适应。"
  :steps="m08Steps"
  tryQuery="?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg"
/>

---

## 4. 画布交互：区间量尺、轴同步、面板换位与多平台/纠错

在任意趋势图画布上 **按住鼠标左键横向拖动**，即可拉出 **区间量尺**：
- 区间内仅高亮关键节点（起止与最高/最低极值），区间外曲线自动大幅降低不透明度，视觉焦点一目了然。
- 顶部胶囊可原地切换 **「区间极差（Max − Min）」** 与 **「区间涨跌（End − Start）」**，底部固定摘要卡居中展示全名、涨跌幅与绝对额，**绝无滚动条且屏蔽鼠标向背后曲线透传**。
- 当 **「轴同步」关闭** 时，每张分图可以各自刷选独立时间段；当 **「轴同步」开启** 时，任意一张图的量尺与底部滑块联动全部可视分图。

<MediaGallery :items="rulerGallery" />

<MotionDemo
  src="/media/demos/m06-range-ruler-axis-sync.mp4"
  poster="/media/demos/m06-range-ruler-axis-sync-poster.webp"
  title="M06 · 画布拖拽区间量尺（极差 ↔ 涨跌）与轴同步切换"
  summary="演示拖拽刷选时间段、切换极差/涨跌口径，以及在轴同步 OFF ↔ ON 之间切换时保留框选的连贯体验。"
  :steps="m06Steps"
  tryQuery="?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg"
/>

<MotionDemo
  src="/media/demos/m07-panel-swap-sync.mp4"
  poster="/media/demos/m07-panel-swap-sync-poster.webp"
  title="M07 · 分图面板换位全链路同步（画布 + 下方价差明细页签 + URL）"
  summary="点击分图卡头换位箭头后，上方图表、下方明细表页签顺序与浏览器地址栏同步重排。"
  :steps="m07Steps"
  tryQuery="?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg"
/>

<MotionDemo
  src="/media/demos/m09-platform-compare-and-fixmode.mp4"
  poster="/media/demos/m09-platform-compare-and-fixmode-poster.webp"
  title="M09 · 多平台同机比价进入/返回 + 悬浮球开启纠错模式"
  summary="演示从 ⋮ 菜单切入多平台比价并无损返回多产品组，以及管理员通过右下角「+」悬浮球进入一键纠错模式。"
  :steps="m09Steps"
  tryQuery="?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg"
/>

---

## 5. 本模块极端场景与异常防御清单

<EdgeCaseTable :rows="chartEdgeRows" />
