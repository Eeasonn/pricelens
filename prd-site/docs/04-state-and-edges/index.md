<script setup lang="ts">
import type { OrderCase } from '../.vitepress/theme/components/OrderMatrix.vue';
import type { EdgeCaseRow } from '../.vitepress/theme/components/EdgeCaseTable.vue';

const orderCases: OrderCase[] = [
  {
    id: 'ORD-01',
    tag: '筛选与选品',
    scenario: '同级选品 × 跨国切换（换国保品，不弹渠道缺失提示）',
    orderA: ['先在 R 国选定 3 款机型', '再在顶栏切国家「R 国 → 日本 / 阿联酋」'],
    orderB: ['先切国家「R 国 → 日本」', '再在选品器选定同款机型'],
    riskWithoutRule: '旧版把国家当产品上级：顺序 A 换国瞬间清空用户刚挑好的产品重置为新国默认组，并弹出烦人的「XX 国家没有 XX 渠道」警告条。',
    contract: '国家与产品互为同级筛选器：顺序 A 切换国家时平台静默归位目标国默认平台（零干扰提示），同时完整保留已选产品中在目标国有价的项；仅当全部已选产品在新国全无数据时才平滑回退目标国默认呈现。',
    priorityRule: '已选产品 ∩ 目标国有价集（非空即保留） > 目标国默认呈现；平台静默对齐新国默认。',
    codeRef: 'FiltersContext.tsx · PlatformSelect.tsx',
  },
  {
    id: 'ORD-02',
    tag: '筛选与选品',
    scenario: '选品浮窗未点应用 vs 切产业 / Esc 放弃 / 改视图',
    orderA: ['打开选品浮窗改配置 / 点清空（未点应用）', '按 Esc 或点外部空白处关闭'],
    orderB: ['打开选品浮窗改手机组（未点应用）', '顶栏切「穿戴」再切回「手机」'],
    riskWithoutRule: '若边改边写 URL，顺序 A 取消时会污染背景图和后退栈；顺序 B 切产业快照旧态会导致刚编好的手机组蒸发。',
    contract: '浮窗全程草稿缓冲：按 Esc / 关闭完整回滚零副作用；浮窗内跨 6 产业切换前自动将原产业草稿暂存进产业快照，切回即原样保留；点击「应用」才原子提交。',
    priorityRule: '显式「应用」确认 > 浮窗内部草稿；跨产业暂存不丢失。',
    codeRef: 'ProductPickerModal.tsx',
  },
  {
    id: 'ORD-03',
    tag: '二维选品矩阵',
    scenario: '多规格重叠对标 × 悬停「+对标」/ 底栏「全选对标」',
    orderA: ['主品 A 点悬停「+对标」（带入 Watch 9 · 40mm/LTE）', '主品 B 点悬停「+对标」（带入 Watch 9 · 44mm/蓝牙）'],
    orderB: ['先勾选主品 A 与主品 B', '点击底栏「全选对标」再点击「取消对标」'],
    riskWithoutRule: '旧版按 modelId 单规格存储导致 A 与 B 对标同一竞品不同规格时互相挤掉，永远达不到「✓ 全选对标」。',
    contract: '两种顺序完全等价：勾选集合以精确 `modelId__spec` 为键，同竞品不同规格和平共处；全部对标就绪后底栏亮为「取消对标」，再次点击可一键全取消。',
    priorityRule: '精确规格并集（modelId + 扁平末层规格），支持同型号多规格并存。',
    codeRef: 'ProductPickerModal.tsx · TierBoard.tsx',
  },
  {
    id: 'ORD-04',
    tag: '二维选品矩阵',
    scenario: '行内改组名 × 组顶栏/工作区「按对标拆组」× 组内「重新合并」闭环',
    orderA: ['工作区勾选 ≥2 款我司产品（自动带出对标）', '点击「按我司对标拆为 K 组」回产品组列表', '在组内贴顶条点「重新合并」合并回单组，或点「应用」上屏'],
    orderB: ['在已有大组顶栏点击「按对标拆组」并确认', '在拆出组簇顶部点「重新合并」恢复单组，顶栏再次出现「按对标拆组」'],
    riskWithoutRule: '旧版通用删除撤销条与拆组撤回占用了列表顶部或底部空间，连删易误触且割裂了「拆组 ⇄ 合并」的组内闭环；若工作区新建拆组后点「撤回」直接删掉刚选好的产品，会让用户重选。',
    contract: '已删除通用删除撤销条，底栏「+ 添加产品组」占满清空左侧全部空间；无论从工作区还是卡顶栏触发拆组，拆出组簇都在列表内原地框选并贴顶挂载「重新合并」条——点击后合并回 1 个含全部已选产品的组（绝不丢新选品），顶栏立刻重现「按对标拆组」，全程组内闭环，最终由「应用」原子生效。',
    priorityRule: '所有选品变动统一草稿缓冲 → 仅拆组保留组内「重新合并」闭环 → 点「应用」原子生效。',
    codeRef: 'ProductPickerModal.tsx · GroupCardList.tsx · groupSplit.ts',
  },
  {
    id: 'ORD-05',
    tag: '画布定点与量尺',
    scenario: '双击时间线固定单周 × 鼠标悬停 × 拖拽区间量尺',
    orderA: ['在 W44 竖线双击固定单周', '鼠标移到 W48 或移出画布', '点「W44 已固定 ×」或再双击 W44'],
    orderB: ['在 W44 竖线双击固定单周', '在画布横向拖拽刷选 W40–W46 区间'],
    riskWithoutRule: '顺序 A 若不锁死悬停响应，鼠标离开时底卡立马跳回末周导致无法抄读 Offer；顺序 B 若两套状态并存会同时出现单周标线和蓝色区间框。',
    contract: '单周固定态完全屏蔽普通悬停漂移，底卡稳稳锁在 W44（含内嵌 Offer）；一旦开始拖拽刷选区间，自动退出单周固定态并平滑进入区间量尺模式（互斥单态）。',
    priorityRule: '新拖拽区间 > 单周固定 > 普通鼠标悬停。',
    codeRef: 'Chart.tsx · PriceTrend/index.tsx · ColumnsView.tsx',
  },
  {
    id: 'ORD-06',
    tag: '画布定点与量尺',
    scenario: '「时间同步」× 底卡头临时「区间同步」×「Y 轴同步」',
    orderA: ['保持「时间同步」选中并在图 1 拖选 W40–W45，在底卡头取消勾选「区间同步」', '拖动图 1 底部时间轨'],
    orderB: ['在首卡滑轨左侧取消勾选「时间同步」', '拖动图 1 底部时间轨', '在图 1 拖选 W40–W45'],
    riskWithoutRule: '旧版把时间轨同步、框选同步与 Y 轴拉齐拆成三个术语且随开关动态改字，用户需要反复确认按钮文字表示当前态还是目标态。',
    contract: '纵/横轴彻底收敛为两枚固定名称方框勾选开关：「Y 轴同步」固定锚在 Y 轴顶（按与不按零位移）专控纵轴共享/独立；「时间同步」落位首卡时间轨左空槽统管时间窗+悬停+框选同步；仅在时间同步开启且框选后于底卡头提供「区间同步」临时单独取消。',
    priorityRule: 'Y 轴同步管纵轴；时间同步统管横轴（取消时时间窗与框选一并独立）；区间同步仅作用于时间同步开启时的临时脱离。',
    codeRef: 'SyncControls.tsx · PriceTrend/index.tsx · ColumnsView.tsx',
  },
  {
    id: 'ORD-07',
    tag: '画布定点与量尺',
    scenario: '区间量尺模式 × 鼠标移入画布/底卡 × 切「区间极差 / 区间涨跌」',
    orderA: ['刷选 W39–W45 区间', '鼠标在画布内左右晃动或移到底部区间卡片上'],
    orderB: ['在图 1 底卡切到「区间涨跌」', '在图 2 底卡保留「区间极差」'],
    riskWithoutRule: '旧版在区间内移动鼠标仍会跳动悬停数值并从底卡透传触发背景卡片；全局按钮一改导致所有分图被迫同步切指标。',
    contract: '区间模式下画布内悬停完全冻结（只稳定呈现区间结果），底卡屏蔽事件透传；每张分图底卡内部各自独立切换「区间极差 | 区间涨跌」，互不干扰。',
    priorityRule: '区间激活期冻结普通悬停；极差/涨跌状态归属单分图底卡。',
    codeRef: 'Chart.tsx · RangeSummaryCard.tsx',
  },
  {
    id: 'ORD-08',
    tag: '图表工具行',
    scenario: '隐藏面板 × 图例「隐藏对比产品」',
    orderA: ['点击面板 2 眼睛隐藏', '开「图例」→ 隐藏对比产品', '恢复面板 2'],
    orderB: ['开「图例」→ 隐藏对比产品', '隐藏面板 2', '关「图例」→ 显示对比产品', '恢复面板 2'],
    riskWithoutRule: '若仅按可见面板算对比品集合，顺序 A 会漏隐面板 2 竞品甚至误把面板 2 自家主品隐藏。',
    contract: '两种顺序下，面板 2 恢复后的可见性与按钮态完全一致；所有产品组（含隐藏面板）的主品均在保护白名单内。',
    priorityRule: 'allCardGroups 全量主品保护白名单 > 可隐藏 compareKeys。',
    codeRef: 'PriceTrend/index.tsx',
  },
  {
    id: 'ORD-09',
    tag: '图表工具行',
    scenario: '图例隔离 / 隐藏单线 × 切换 RRP 或币种',
    orderA: ['图例点「只看」或隐藏部分折线', '开「⚙ 设置」→ 仅 RRP 或切「本币 / USD」'],
    orderB: ['先切「本币」或「仅 RRP」', '再图例点「只看」'],
    riskWithoutRule: '若切币种或价格线顺带重置 hiddenKeys，顺序 A 会瞬间炸回全量折线。',
    contract: '切换 RRP / 折后价或 USD / 本币只重置手动 Y 轴上下限，绝不清空用户已设定的折线显隐 hiddenKeys。',
    priorityRule: 'hiddenKeys 独立于价格线与币种维度。',
    codeRef: 'PriceTrend/index.tsx',
  },
  {
    id: 'ORD-10',
    tag: '图表工具行',
    scenario: '默认开启「缺周沿用」× 切月/季粒度 × 切仅 RRP',
    orderA: ['保持默认开启「缺周沿用」', '顶栏切「月 / 季」', '再切回「周」'],
    orderB: ['保持默认开启「缺周沿用」', '「⚙ 设置」关折后价仅留 RRP', '再重新勾选折后价'],
    riskWithoutRule: '不设门禁时月/季会把整月缺采伪造成水平线；仅 RRP 时按钮亮蓝但画布静默失效。',
    contract: '进入月/季或仅 RRP 时保留会话偏好 carryGapOn 不丢，但 UI 立即置灰禁用并给出白话原因提示，画布强制关沿用；切回「周 + 折后价」后自动恢复生效。',
    priorityRule: 'effectiveCarry = (granularity === week) && priceTypes.discounted && carryGapOn。',
    codeRef: 'ChartToolRow.tsx · PriceTrend/index.tsx · ColumnsView.tsx',
  },
  {
    id: 'ORD-11',
    tag: '图表工具行',
    scenario: '取消勾选「Y 轴同步」× 逐面板设 Y 限位 × 开「量」/ 移出设置弹层',
    orderA: ['取消勾选 Y 轴顶「Y 轴同步」（按钮零位移）', '在「⚙ 设置」设面板 1 上限 1000', '开销量柱层'],
    orderB: ['取消勾选「Y 轴同步」', '在「⚙ 设置」选 [面板 2] 输 1500', '鼠标经面板 1 点空白处失焦'],
    riskWithoutRule: '顺序 A 若将图层开关拼入限位签名，开量会冲掉 1000；顺序 B 经过面板 1 触发 onMouseEnter 会把 1500 错写进面板 1。',
    contract: '单面板限位签名仅绑定「国家 × 产业 × 币种 × 面板键」；「⚙ 设置」打开期间冻结悬停切换焦点，失焦提交严格落入所选面板。',
    priorityRule: 'gearOpen 显式锁存面板 > 画布悬停焦点；限位作用域独立于图层开关。',
    codeRef: 'SyncControls.tsx · PriceTrend/index.tsx · ChartToolbar.tsx',
  },
  {
    id: 'ORD-12',
    tag: '图表工具行',
    scenario: '画布区间框选 × 纠错模式 × Esc 分层关闭',
    orderA: ['开「纠错模式」', '画布拖选区间', '按 1 次 Esc'],
    orderB: ['画布拖选区间', '开「纠错模式」', '按 1 次 Esc'],
    riskWithoutRule: '未分层拦截时按一次 Esc 会同时清空框选并退出纠错模式，或一口气清光非同步多图全部框选。',
    contract: '无论开启先后，按第 1 次 Esc 始终只剥离最顶层：弹层 → 纠错模式 → 区间框选/单周固定，绝不连环双关。',
    priorityRule: 'Esc 优先级栈：Modal/Popover > fixMode > Range Brush / Pinned Week。',
    codeRef: 'Chart.tsx · LegendTools.tsx',
  },
  {
    id: 'ORD-13',
    tag: '图表工具行',
    scenario: '图例悬停高亮 × 按 Esc 关闭 / 行内点隐藏',
    orderA: ['打开图例', '悬停某产品行（其余线降透 20%）', '直接按 Esc 关闭'],
    orderB: ['打开图例', '悬停某产品行', '点该行眼睛隐藏后移开鼠标'],
    riskWithoutRule: '受控关闭或隐藏元素后 onMouseLeave 丢失，导致全图剩余曲线永久锁在 20% 暗态。',
    contract: 'Esc、外部点击、行内隐藏/只看均强制归零 legendHoverKey，全图即刻恢复 100% 正常对比度。',
    priorityRule: '任何关闭与显隐变更强制 onHover(null, null)。',
    codeRef: 'LegendTools.tsx',
  },
  {
    id: 'ORD-14',
    tag: '价格明细双视图',
    scenario: '价格明细右滚最新周 × 切「分页签 / 合并视图」× 面板换位',
    orderA: ['向左滚看 W25 历史价', '切换「分页签 → 合并视图」或换国家/时间窗'],
    orderB: ['在主图把第 1 组与第 2 组换位', '查看下方价格明细页签顺序与合并视图行序'],
    riskWithoutRule: '切视图后停留在最左端 W19 导致每次都要手动拖到最右看本周最新价；合并视图不去重则跨组竞品出现重复行。',
    contract: '打开、换国、切时间窗或切分页签/合并视图后均自动右滚定位最新周（并常驻「最新周 →」按钮随时一键归位）；合并视图自动按精确产品×规格去重且跟随主图组序。',
    priorityRule: '最新周右端锚定；合并视图唯一去重；state.mains 唯一组序真源。',
    codeRef: 'TrendTables.tsx',
  },
  {
    id: 'ORD-15',
    tag: '促销权益展现',
    scenario: '开「促销权益」× 切产品组 / 品牌·趋势 / 合并 × 双击锁周',
    orderA: ['「⚙ 设置」开启「促销权益」', '切「品牌·趋势」或「合并」并双击 W45 固定'],
    orderB: ['先在「品牌·趋势」双击 W45 固定', '再开「⚙ 设置」→ 「促销权益」'],
    riskWithoutRule: '此前促销仅弹阻塞弹窗或分双栏挤爆底卡，导致品牌图与合并图漏显 Offer 或排版崩裂。',
    contract: '两种顺序完全一致：三种趋势视图统一在底卡内对应产品行下方换行嵌入微灰底色单行流加粗 Offer，无弹窗打扰、无双栏挤压。',
    priorityRule: '全趋势视图统一消费同一底卡 Inline Offer 渲染器。',
    codeRef: 'Chart.tsx · ColumnsView.tsx · PriceTrend/index.tsx',
  },
  {
    id: 'ORD-16',
    tag: '筛选与时间',
    scenario: '摆位选早周 × 切回趋势；摆位开双币 × 分享',
    orderA: ['切「品牌 · 摆位」', '最晚时间选到早于原起点的 W38', '切回「趋势」或「产品组」'],
    orderB: ['切「品牌 · 摆位」并点亮「美金/本币」', '点击顶栏「分享」在新标签页打开'],
    riskWithoutRule: '顺序 A 曾把起止时间压扁成 W38–W38 单点；顺序 B 若不进 URL 分享后会丢双币状态。',
    contract: '摆位选早周按原窗口跨度向左平移起点，切回趋势依然呈现完整多周曲线；双币状态写入 `dc=1` 分享 100% 复现。',
    priorityRule: 'TimeBox 平移窗口 > 单点坍缩；dc=1 进 URL。',
    codeRef: 'TimeBox.tsx · ColumnsView.tsx · urlSync.ts',
  },
  {
    id: 'ORD-17',
    tag: '访客与权限',
    scenario: '访客免密直通 × 访问 ?p=config × 顶栏切「管理员登录」',
    orderA: ['登录门点「以访客身份直接访问」', '在地址栏手工拼 ?p=config&s=price'],
    orderB: ['访客浏览看板选好 R 国穿戴产品组', '点顶栏「管理员登录」登录后进入'],
    riskWithoutRule: '顺序 A 若不拦截会渲染出满屏 403 报错的管理台壳层；顺序 B 登录若清 URL 会丢失访客刚看到的筛选上下文。',
    contract: '顺序 A 页面展示无权访问提示卡并提供「管理员登录」与「返回看板」按钮（后端所有管理 API 对访客会话严格返回 403）；顺序 B 登录后完整保留 URL 筛选参数直达对应上下文。',
    priorityRule: '前端路由守卫 + 服务端 RBAC 双保险；登录保留目标 URL 参数。',
    codeRef: 'App.tsx · LoginGate.tsx · server.py',
  },
  {
    id: 'ORD-18',
    tag: '管理台价格清洗',
    scenario: '价格明细导入文件自动识别（原始全量表 vs Raw 33列 vs 展示 28列）',
    orderA: ['在「展示明细」页拖入带 color_size 的原始全量表'],
    orderB: ['在「展示明细」页拖入 33 列 Raw 标准表（含颜色/店铺）'],
    riskWithoutRule: '若直接按普通缺列报错，用户分不清该走离线清洗还是切到 Raw 清洗确认；若直接塞进展示表会造成同周多行重复冲突。',
    contract: '顺序 A 立即识别为原始全量表并弹出引导卡（指引使用 `tools/raw-cleaner/clean_cli.py` 与内部 Agent 提示词，绝不强行入库）；顺序 B 智能提示切至「Raw 清洗确认」入库采信再收敛。',
    priorityRule: 'detect-format 前置分流：原始全量表拒绝引导 > Raw 进清洗确认 > 28 列直入展示明细。',
    codeRef: 'PriceDetailPage.tsx · store.py · entity_check.py',
  },
  {
    id: 'ORD-19',
    tag: '管理台平滑采信',
    scenario: '一键最平滑颜色连贯采信 × 确认清洗写入展示明细 × 撤销',
    orderA: ['「Raw 清洗确认」点「一键最平滑采信」→ 确认采信', '点底部深色提示条「撤销」'],
    orderB: ['「Raw 清洗确认」完成采信', '点「确认清洗并写入展示明细（upsert / replace）」→ 点「撤销上次写入」'],
    riskWithoutRule: '批量采信若不先预览差异或无撤销，大规模写入一旦后悔需手工去备份页找快照；确认写入展示明细若不自动同步发布层，返回看板看不到新价。',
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
    riskWithoutRule: '顺序 A 若确认弹窗展示筛选后的 500 行而非全表 97,735 行，极易造成灾难性误清空；顺序 B 改筛选若不归第 1 页会导致空页假象。',
    contract: '「清空全表」弹窗强制拉取并高亮展示未筛选真实全表总行数，要求显式确认并前置自动备份（可在备份恢复一键还原）；改筛选自动归第 1 页，每页条数（50/100/200/500）稳定保持。',
    priorityRule: '清空全表核对真实未筛选全量行数；改筛选自动回第 1 页。',
    codeRef: 'PriceDetailPage.tsx · store.py:clear_table',
  },
  {
    id: 'ORD-21',
    tag: '管理台草稿',
    scenario: '修改任意管理表（未点保存）× 发布到看板 / 导出 / 切菜单 / 后退',
    orderA: ['对比品牌顺序拖拽芯片（未点保存）', '点右上角「发布到看板」或点「导出」'],
    orderB: ['在管理台改数据（未点保存）', '点击浏览器「后退」键或切侧栏分区'],
    riskWithoutRule: '绕过未保存守卫会静默发布或导出旧库数据、或直接丢弃未保存表单。',
    contract: '存在未保存草稿时：发布弹窗顶部强告警并禁用「立即发布 / 导出洁净包」；导出先弹窗提醒；切侧栏与浏览器后退均触发 confirmLeave 拦截。',
    priorityRule: '未保存脏态守卫阻断所有外部发布与页面离开。',
    codeRef: 'PublishDashboardModal.tsx · TableQuickIO.tsx · PageContext.tsx',
  },
  {
    id: 'ORD-22',
    tag: '管理台草稿',
    scenario: '价格明细批处理勾选 × 跨筛选切换 × 搜索框未回车',
    orderA: ['价格明细开「只看异常」→ 清空选择 → 只勾 2 行点「批量改价」'],
    orderB: ['搜索框打字 "Mate"（未按回车）→ 直接点「全选全部筛选」或「导出」'],
    riskWithoutRule: '旧版隐式全选会把 2 行膨胀回全表；未回车搜索会导出未过滤全量数万行。',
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
    tag: '管理台主数据',
    scenario: '产品覆盖切子视图未保存 × 新增产品；跨表删在用国家/型号',
    orderA: ['产品覆盖切「明细表格」改链接（未保存）→ 切回「按国家」→ 点「新增产品」'],
    orderB: ['试图删除仍被「价格主表」或「看板价格表」引用的国家编码或产品树型号'],
    riskWithoutRule: '顺序 A 刷新会静默吞掉链接草稿；顺序 B 会制造孤儿引用导致打包崩溃。',
    contract: '产品覆盖所有子视图共享常驻 DirtyBar 保护草稿；后端同时校验工作层与展示层引用完整性，拒绝孤儿删除并明确报出被引用行数。',
    priorityRule: '未保存草稿保护 > 局部刷新；双层引用完整性校验先于删除落盘。',
    codeRef: 'ProductTreePage.tsx · MasterTablesPage.tsx · store.py',
  },
  {
    id: 'ORD-25',
    tag: '二维选品矩阵',
    scenario: '「自动带出对标」开关切换时机（先开再勾 vs 先勾再开 vs 关掉不删）',
    orderA: ['保持默认开启「自动带出对标」', '依次勾选 2 款华为产品'],
    orderB: ['先关闭「自动带出对标」并手动勾选 2 款华为产品', '随后重新打开「自动带出对标」', '再关闭「自动带出对标」'],
    riskWithoutRule: '旧版默认关闭且开启后不回溯已勾选产品，导致用户先选品再开开关毫无反应，不得不去底栏再点一次全选对标。',
    contract: '两种顺序完全收敛一致：「自动带出对标」首次默认开启（记入会话偏好）；由关切开瞬间立即回溯补齐当前已选产品全部缺失的官方对标竞品；由开切关保留当前已选品不动，仅停止后续勾选自动联动。',
    priorityRule: '开启即回溯同步（零割裂）+ 关闭保留现选（零误删）。',
    codeRef: 'ProductPickerModal.tsx',
  },
  {
    id: 'ORD-26',
    tag: '首次引导与页头',
    scenario: '首次交互式导览（4 步，管理员 5 步）× 立即手点浮窗 × 右上角「使用引导」重开',
    orderA: ['新用户首次登录或访客进入看板，静候 450ms', '逐步走完 4 步（管理员 5 步）可穿透聚光灯交互导览（第 2 步可亲自操作选品浮窗并避让独立气泡）', '点完成/跳过或按 Esc 关闭导览'],
    orderB: ['新用户首次进入后在 450ms 内立即点开「产业与产品」选品浮窗'],
    riskWithoutRule: '若导览只指外框不进内部，用户看不到产品组与走势图的对应关系；若导览期间不避让工作区独立首次气泡会造成多层气泡重叠。',
    contract: '顺序 A 首次平稳弹出 4 步（管理员 5 步）可穿透聚光灯交互导览（导览期间工作区独立首次气泡自动避让），完成/跳过写入 localStorage（LPL3.ui.onboardingV2.<role>）永不复弹，右上角「使用引导」随时重开；顺序 B 检测到已有浮窗/弹窗时主动避让不打断。',
    priorityRule: '用户主动浮窗 > 首次自动引导；全局导览激活 > 工作区局部首次气泡；退出自动无损收起代开浮窗。',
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
    dataRule: '图例按钮高亮提示隐藏线数，齿轮面板切换药丸保持可用',
    recovery: '点击图例「全部显示」或逐条点亮眼睛',
  },
  {
    id: 'EDG-02',
    category: '孤立单点与缺周',
    severity: 'P1',
    trigger: '某产品仅单周有价（前后均缺），或仅勾选 RRP 且中间缺采',
    uiBehavior: '画布绘制清晰可见圆点绝不隐形；缺周沿用仅对中间孤立单周缺口生效，连续 ≥2 周缺口保持断线',
    dataRule: '不插值、不造点、沿用值绝不进统计指标',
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
    category: 'CSV 企业级性能防超时',
    severity: 'P0',
    trigger: '企业 Windows 电脑（开启 Defender 扫描与磁盘加密）以 CSV 模式维护 11 万+ 行价格主表与 9.7 万行展示明细',
    uiBehavior: '写操作不再因 30 秒超时失败：备份升级为同盘零拷贝硬链接（45MB < 1ms）、编辑展示明细跳过冗余草稿重打包与未改动共享表（如 9.4 万行销量表）重写、前后端长写/裁决超时统一放宽至 180 秒',
    dataRule: '原子写采用新 tmp + os.replace，绝不改写原 inode，确保硬链接备份快照字节级安全可回滚',
    recovery: '大批量导入或 10 万行级写盘建议耐心等待进度完成，无需重复点击',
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
    category: '并发乐观锁与权限失效',
    severity: 'P1',
    trigger: '两名管理员同时修改同一张表（409），或管理员在另一端重置密码/降级某账号角色（401/403）',
    uiBehavior: '后提交方收到 409 并提示刷新合并，不静默覆盖；密码变更或降级将在下次 5 分钟定期复核、切回标签页或下次 API 请求时自动生效并刷新前端角色入口',
    dataRule: '写接口强制携带 If-Match 表版本号；同机多端口 Cookie 按 pl_session_<port> 隔离',
    recovery: '刷新表格重提或重新登录',
  },
  {
    id: 'EDG-08',
    category: '窄屏与自适应底线',
    severity: 'P2',
    trigger: '笔记本半屏（1024–1280px）打开多分图趋势或二维品牌×档位选品矩阵',
    uiBehavior: '分图与二维选品矩阵均保留舒适最小宽度不过度压扁，超出宽度显式呈现横向滚动条；窄屏下明细表左冻结列自适应收窄、Offer 完整折行不截断',
    dataRule: '所有标签与按钮加 flexShrink: 0 / whiteSpace: nowrap 防止文字劈行',
    recovery: '通过横向滚动条或图位翻页器顺畅浏览全部列',
  },
];
</script>

# 04 · 跨控件交互顺序与极端场景总手册

<SpecMeta
  module="全系统状态机契约（26 组点击顺序 + 极端防御）"
  roles="产品 / 研发 / QA / 评审"
  surfaces="看板 + 管理台 + 采信引擎 + 后端双模"
  source="interactionAudit20261209.test.tsx · test_smooth_adjudication_and_perf_20261211.py · test_interaction_audit_20261209.py"
/>

> [!IMPORTANT]
> 本章是网页版 PRD 的核心资产：完整固化 **26 组经自动化回归测试保护的「点击顺序契约（`A → B → C` vs `B → A → C`）」与「极端边界规则」**，涵盖首次登录引导、自动带出对标与工作区一步直拆、换国保品、多规格对标零互斥、拆组撤销、双击锁周、时间段同步解耦、合并明细去重、颜色连贯平滑采信与 CSV 硬链接备份。任何新迭代均不得破坏以下契约。

---

## 1. 全系统 26 组点击顺序契约对照矩阵（`A → B` vs `B → A`）

支持按业务模块标签筛选或输入关键词快速检索：

<OrderMatrix :cases="orderCases" />

---

## 2. 全系统极端场景与降级规则总表

<EdgeCaseTable :rows="globalEdgeRows" />

---

## 3. 键盘 `Esc` 分层关闭优先级栈

多浮层或交互模式叠加时，每次按下 `Esc` **严格只剥离最顶层，绝不连环双关**：

1. **Layer 1（最高优先）**：`OnboardingTour` 首次交互引导 / 模态确认框 / `一键最平滑采信预览弹窗` / `清空全表确认框` / `PublishDashboardModal` / `DataHelpModal`。
2. **Layer 2**：选品浮窗内子态（`搜索框聚焦先清词` → `按对标拆组确认气泡` → `组名行内编辑取消` → `选品主浮窗关闭回滚草稿`）与工具行弹层（`⚙ 设置` / `图例`），关闭时自动归零悬停聚焦态。
3. **Layer 3**：`纠错模式`（`fixMode`）。
4. **Layer 4（最底层）**：画布区间刷选量尺（`Range Brush`）或双击固定的单周（`Pinned Week`），单次 `Esc` 带 `preventDefault()` 不向上穿透。
