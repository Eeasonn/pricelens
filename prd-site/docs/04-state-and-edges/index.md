<script setup lang="ts">
import type { OrderCase } from '../.vitepress/theme/components/OrderMatrix.vue';
import type { EdgeCaseRow } from '../.vitepress/theme/components/EdgeCaseTable.vue';

const orderCases: OrderCase[] = [
  {
    id: 'ORD-01',
    tag: '图表工具行',
    scenario: '隐藏面板 × ⚙ 隐藏对比产品',
    orderA: ['点击面板 2 眼睛隐藏', '开 ⚙ → 隐藏对比产品', '图例恢复面板 2'],
    orderB: ['开 ⚙ → 隐藏对比产品', '点击面板 2 眼睛隐藏', '关 ⚙ → 隐藏对比产品', '恢复面板 2'],
    riskWithoutRule: '若仅按可见面板计算对比品集合，路径 A 会漏隐面板 2 竞品（甚至当面板 2 主品恰好是面板 1 竞品时误把面板 2 自家主品隐藏！）；路径 B 恢复后残留未清空的隐藏竞品。',
    contract: '两种顺序下，面板 2 恢复后的可见性与「隐藏对比产品」按钮态完全一致；任意产品组的主品永远受保护不被「隐藏对比产品」隐藏。',
    priorityRule: 'allCardGroups（含隐藏面板在内的全部产品组）优先提供全量 mainKeys 保护白名单，再计算可隐藏的 compareKeys。',
    codeRef: 'PriceTrend/index.tsx:1123-1145',
  },
  {
    id: 'ORD-02',
    tag: '图表工具行',
    scenario: '图例隔离 / 隐藏对比产品 × 切换 RRP 或币种',
    orderA: ['图例点「只看」或开「隐藏对比产品」', '开 ⋮ → RRP 或切「本币 / USD」'],
    orderB: ['先开 ⋮ → RRP 或切「本币」', '再图例点「只看」或开「隐藏对比产品」'],
    riskWithoutRule: '若价格类型或币种变更触发 yAxisResetKey 顺手清空 hiddenKeys，路径 A 会把刚隔离好的视图瞬间炸回全量折线，而路径 B 却能共存。',
    contract: '切换 RRP / 折后价或切换 USD / 本币只重置 Y 轴比例，绝不清空用户已设定的折线显隐状态 hiddenKeys。',
    priorityRule: '显隐集合 hiddenKeys 独立于价格类型与币种维度，仅随国家/产业/主品集合变化裁剪失效键。',
    codeRef: 'PriceTrend/index.tsx:359-369',
  },
  {
    id: 'ORD-03',
    tag: '图表工具行',
    scenario: '缺周沿用 × 时间粒度（周/月/季）× 仅 RRP 模式',
    orderA: ['周粒度点亮「缺周沿用」', '顶栏切「月」或「季」', '再切回「周」'],
    orderB: ['周粒度点亮「缺周沿用」', '⋮ 开 RRP 并关折后价（仅 RRP）', '再重新打开折后价'],
    riskWithoutRule: '不加门禁时，月/季粒度会把整月或整季缺采伪造成平直线并标「该周缺采」；仅 RRP 时按钮亮蓝但内部静默关闭，造成界面欺骗。',
    contract: '进入月/季或仅 RRP 时，保留会话偏好值 carryGapOn=true 不丢失，但 UI 立即置灰禁用按钮并展示明确原因提示，画布强制关闭沿用；切回「周 + 折后价」后自动恢复生效。',
    priorityRule: 'effectiveCarry = (granularity === week) && priceTypes.discounted && carryGapOn。',
    codeRef: 'ChartToolRow.tsx · PriceTrend/index.tsx · ColumnsView.tsx',
  },
  {
    id: 'ORD-04',
    tag: '轴同步与量尺',
    scenario: '区间刷选 × 轴同步（关 → 开）× 顶栏最晚时间',
    orderA: ['拖选面板 1 区间看「区间涨跌」', '关「轴同步」', '再开「轴同步」'],
    orderB: ['先关「轴同步」', '改顶栏「最晚时间」2026W48 → 2026W36'],
    riskWithoutRule: '路径 A 重开轴同步会直接清空所有面板框选与涨跌卡；路径 B 因局部 panelWins/brandWins 未随全局时间重置，顶栏改到 W36 但图表和明细仍死卡 W48。',
    contract: '路径 A 重开轴同步时，自动沿用焦点/最近操作面板的有效桶区间到同步窗口并保留涨跌卡；路径 B 改动顶栏全局时间或粒度时，立即清空所有分图局部时间窗并响应最新范围。',
    priorityRule: '全局 FilterBar 时间变更 > 局部非同步时间窗；轴同步重开保留焦点面板有效框选。',
    codeRef: 'PriceTrend/index.tsx:541-549, 724-737',
  },
  {
    id: 'ORD-05',
    tag: '轴同步与量尺',
    scenario: '取消「分图 Y 轴拉齐」× 逐面板设 Y 限位 × 开「量」/ 移出弹层',
    orderA: ['取消「分图 Y 轴拉齐」', '设面板 1 上限 1000', '开 ⋮ → 量（或隐藏别组线）'],
    orderB: ['取消「分图 Y 轴拉齐」', '在 ⚙ 选 [面板 2] 输入 1500', '鼠标下移经面板 1 点空白处失焦'],
    riskWithoutRule: '路径 A 若把 yAdaptKey 拼入限位签名，开「量」会冲掉 1000 限位、关「量」又幽灵复活；路径 B 鼠标经过面板 1 触发 onMouseEnter 抢先篡改 activePanelKey，导致 onBlur 把 1500 错写进面板 1。',
    contract: '分图单面板限位签名仅绑定「国家 × 产业 × 币种 × 面板主键」，不受开量/隐线干扰；⚙ 弹层打开期间冻结面板悬停改焦点，确保失焦提交严格落入所选面板。',
    priorityRule: '显式面板切换药丸（gearOpen 锁存） > 画布悬停焦点；限位作用域独立于图层开关。',
    codeRef: 'PriceTrend/index.tsx:1581, 2142 · ChartToolbar.tsx:428',
  },
  {
    id: 'ORD-06',
    tag: '图表工具行',
    scenario: '画布区间框选 × 纠错模式 × Esc 分层关闭',
    orderA: ['开「纠错模式」', '画布拖选区间', '按 1 次 Esc'],
    orderB: ['画布拖选区间', '开「纠错模式」', '按 1 次 Esc'],
    riskWithoutRule: '若刷选监听未调 ev.preventDefault() 且未让位给纠错模式，路径 B 按一次 Esc 会同时清空框选并退出纠错模式，且非同步多图下一次清光全部面板的独立框选。',
    contract: '无论开启先后顺序，按第 1 次 Esc 始终只剥离最顶层模态：弹出浮层（齿轮/图例/更多） → 纠错模式 → 当前激活的区间框选，绝不连环双关。',
    priorityRule: 'Esc 栈优先级：Top Popover/Modal > fixMode（纠错模式） > Range Brush（单次仅清一层）。',
    codeRef: 'Chart.tsx:995-1007, 1308-1324 · LegendTools.tsx:98',
  },
  {
    id: 'ORD-07',
    tag: '图表工具行',
    scenario: '图例悬停高亮 × 按 Esc 关闭 / 行内点隐藏',
    orderA: ['打开图例', '悬停某产品行（其余线降透至 20%）', '直接按 Esc 关浮窗'],
    orderB: ['打开图例', '悬停某产品行', '直接点击该行「隐藏」眼睛后移开鼠标'],
    riskWithoutRule: '受控 setOpen(false) 不触发 Antd Popover.onOpenChange，隐藏后行 onMouseLeave 失效，两条路径都会把全图剩余折线永久锁死在 20% 幽灵暗态。',
    contract: 'Esc 关闭、点击外部关闭、点行内「隐藏」或「只看」均统一调用 onHover(null, null) 并清理搜索词，全图即时恢复 100% 正常对比度。',
    priorityRule: '任何关闭/状态变更动作均强制归零悬停聚焦键 legendHoverKey。',
    codeRef: 'LegendTools.tsx:98-274',
  },
  {
    id: 'ORD-08',
    tag: '选品器',
    scenario: '华为产品组主品「更换配置」（3 处入口一致性）',
    orderA: ['图表左侧药丸换 256GB → 512GB', '观察对标竞品与 excluded'],
    orderB: ['选品浮窗列表态或编辑态换 256GB → 512GB', '应用并检查对标竞品'],
    riskWithoutRule: '列表态与编辑态曾先算 512GB 矩阵再被旧 256GB 竞品覆盖，导致 512GB 标准对标竞品被误拉黑进 excluded、旧矩阵竞品被错标为 manual。',
    contract: '所有入口在主品切换配置时统一剥离旧 matrix 来源竞品、保留用户手动 manual 竞品并接入新配置矩阵，绝不把新配置对标品误写入 excluded。',
    priorityRule: 'compareSources 区分 matrix / manual / tier；主品换配只刷新 matrix，永不破坏 manual。',
    codeRef: 'mainSelection.ts:360-429 · recommend.ts:290-342',
  },
  {
    id: 'ORD-09',
    tag: '选品器',
    scenario: '选品浮窗暂存态 × 切换「显示：品牌」/ 切换「产业」× Esc',
    orderA: ['打开选品浮窗', '点「清空」', '点浮窗内「显示：品牌」', '按 Esc 放弃'],
    orderB: ['打开选品浮窗调整手机产品组（不点应用）', '直接切浮窗顶部「平板」', '再切回「手机」'],
    riskWithoutRule: '路径 A 按 Esc 仅撤回选品而把外层视图永久留在品牌；路径 B 切产业时快照了旧 liveMains，切回手机时刚配好的组全部蒸发。',
    contract: '路径 A 按 Esc/× 放弃时同步回滚打开浮窗前的 viewMode / mergeView；路径 B 浮窗内切产业前自动将已变更的 stagedMains 落盘进原产业快照，切回即完整保留。',
    priorityRule: '浮窗关闭「应用」统一提交、「放弃」全量回滚；跨产业切换先提交当前产业暂存。',
    codeRef: 'ProductPickerModal.tsx:690-698, 1134-1234',
  },
  {
    id: 'ORD-10',
    tag: '选品器',
    scenario: '穿戴材质 / 平板网络制式次级配置 × 换配置 / 换国家 / 面板换位',
    orderA: ['穿戴选品多选 titanium + aluminium（或平板多选 WiFi + 蜂窝）', '换主配置或切国家', '再点卡片 > 换位'],
    orderB: ['点卡片 > 换位', '切「合并」或开右侧「时点摘要」或点「分享」'],
    riskWithoutRule: '次级多选曾因 .find() 退化为单选、选品行价格卡在旧 SKU；卡片换位仅写 panelOrder 导致时点摘要与合并明细同时存在两个不同的「第 1 组」。',
    contract: '次级配置跨配置/跨国家用 .filter() 全量保留、行尾价格按 sel.skuIds 实时算均价；卡片 < > / 拖拽直接更新 state.mains，图表、时点摘要、明细页签、选品器与分享 URL 100% 同序。',
    priorityRule: 'state.mains 是唯一组序真源；sel.skuIds 是次级配置与行尾参考价的唯一真源。',
    codeRef: 'mainSelection.ts:201-222 · tree.ts · PriceTrend/index.tsx',
  },
  {
    id: 'ORD-11',
    tag: '筛选与时间',
    scenario: '平台选择 × 跨国切换；摆位选早周 × 切回趋势',
    orderA: ['德国点过一次默认平台 Amazon', '切到阿联酋（默认 Noon，但也有 Amazon）'],
    orderB: ['切「品牌 · 摆位」', '最晚时间选到早于原起点的 W38', '切回「趋势」或「产品组」'],
    riskWithoutRule: '路径 A 把 platform 永久锁死为非空对象，切阿联酋错误卡在 Amazon 且无重置入口；路径 B 把 rangeStart=rangeEnd=W38，切回趋势整图坍缩成单周 1 个孤点。',
    contract: '选回本国默认平台自动归一化为 null，切国优先读取目标国快照（首访跟随目标国默认平台）；摆位选早周时按原窗口跨度向左平移 rangeStart，切回趋势始终呈现完整多周折线。',
    priorityRule: '目标国 ScopeSnapshot > 目标国默认平台（null）；TimeBox 平移窗口 > 压扁为单点。',
    codeRef: 'PlatformSelect.tsx · FiltersContext.tsx · TimeBox.tsx',
  },
  {
    id: 'ORD-12',
    tag: '管理台草稿',
    scenario: '修改任意管理表（未点保存）× 发布到看板 / 导出 / 切菜单 / 浏览器后退',
    orderA: ['对比品牌顺序拖拽芯片（未点保存）', '点右上角「发布到看板」或点「导出」'],
    orderB: ['在管理台改数据（未点保存）', '点击浏览器左上角「后退」键或切侧栏'],
    riskWithoutRule: '发布弹窗曾绕过 leaveGuard 静默发布旧服务端数据；导出不提醒直接导出旧库；浏览器后退绕过守卫直接丢草稿。',
    contract: '存在未保存草稿或未入库清洗会话时：发布弹窗顶部强告警并禁用「立即发布 / 导出洁净包」；点导出先弹确认说明仅含已保存数据；切侧栏与浏览器后退均触发 leaveGuard 拦截。',
    priorityRule: '未保存脏态守卫（hasUnsavedAdminChanges / leaveGuard）阻断一切会造成认知错位的外部发布与离开动作。',
    codeRef: 'PublishDashboardModal.tsx · TableQuickIO.tsx · PageContext.tsx',
  },
  {
    id: 'ORD-13',
    tag: '管理台草稿',
    scenario: '价格明细「只看异常」× 清空选择 × 勾 2 行 × 批量改价 / 跨筛选批处理',
    orderA: ['价格明细开「只看异常」', '点「清空选择」', '只勾 2 行点「批量改价」'],
    orderB: ['竞品对标/大促档期勾选若干行', '切换系列/地区部筛选', '点「按档位自动配 / 下发节日」'],
    riskWithoutRule: '路径 A 改价后曾重置 checkedRows=null 触发隐式全选，瞬间从 2 行膨胀回全量 200+ 异常行；路径 B 后台静默改写已被筛选隐藏的旧勾选行。',
    contract: '彻底取消 null 隐式全选，任何加载/批处理后勾选集显式归空 []；竞品对标与大促档期在筛选切换时自动将勾选集裁剪至当前可见集。',
    priorityRule: '所见即所选（WYSIWYG Selection）：批处理只作用于用户显式勾选且当前可见的记录。',
    codeRef: 'PriceDetailPage.tsx · BenchmarkPage.tsx · PromoPage.tsx',
  },
  {
    id: 'ORD-14',
    tag: '发布与恢复',
    scenario: '改错数据 → 发布到看板 → 备份恢复 → 返回正式看板',
    orderA: ['修改保存', '发布到看板', '去「备份恢复」点恢复（勾选同步重发）', '返回正式看板'],
    orderB: ['修改保存（触发后台异步 refreshPack draft）', '立刻点击顶栏「返回看板」'],
    riskWithoutRule: '路径 A 曾只恢复工作表、留下错误发布层；路径 B 若 draft 晚于 published 返回，会反向把未发布草稿覆盖到无横幅的正式看板。',
    contract: '备份恢复默认勾选「恢复后同步重新发布到正式看板」一键回滚双层；packScopeEpoch 纪元锁自动丢弃过期的在途 draft 刷新，且若正式包未就绪落回 draft 时强制显示黄色警示横幅。',
    priorityRule: '单调纪元锁 packScopeEpoch 后发胜出；恢复同步重发保障工作层与发布层一致。',
    codeRef: 'store.py:1511 · BackupsPage.tsx · packScope.ts · App.tsx',
  },
  {
    id: 'ORD-15',
    tag: '发布与恢复',
    scenario: '有未保存草稿 × 点「预检待发布看板」点取消 × 返回看板',
    orderA: ['有未保存草稿', '发布弹窗点「预检待发布看板」', '确认框点「取消」', '保存后点「返回看板」'],
    orderB: ['从预检看板进「数据管理」', '修改保存后点顶栏「返回看板」'],
    riskWithoutRule: '路径 A 曾先写 ?preview=draft 再触发 leaveGuard，点取消后地址栏已污染；路径 B 返回看板未清除 preview=draft 导致困在预检态。',
    contract: '先过 go(dashboard) 离开确认，确认放行后才写 ?preview=draft；从管理台点击「返回看板」或站点 Logo 时显式清除 preview=draft，确保稳定返回正式看板。',
    priorityRule: '离开确认先行 > URL 参数写入；「返回看板」语义唯一指向正式看板。',
    codeRef: 'PageHeader.tsx:125, 324, 400-404',
  },
  {
    id: 'ORD-16',
    tag: '全量清洗',
    scenario: '全量表清洗 × 跳过重复胜出行 × 导出清洗包 / 写入价格主表',
    orderA: ['上传含重复键的原始表（行 15 胜出、行 10 重复剔除）', '对行 15 点「跳过此行」', '点「导出」或「写入价格主表」'],
    orderB: ['超过 100 行文件翻到第 101+ 行点「核验通过 / 跳过」', '点击「已核验 (1) / 已标跳过 (1)」筛选胶囊'],
    riskWithoutRule: '路径 A 不重跑预览会导致界面写着行 10「重复剔除」，但入库时行 10 被静默升格写入，且导出仍命中旧决策缓存；路径 B 本地仅查前 100 行样本导致显示 0 条。',
    contract: '跳过行后自动防抖重跑预览刷新汇总与去重胜出关系，服务端导出严格校验 decisionsCanon；前端缓存跨页标记行并支持服务端按 lines 精确回查，101+ 行 100% 可见。',
    priorityRule: '预览、导出与入库共用同一份规范化 decisionsCanon，三处结论严格字节级一致。',
    codeRef: 'RawCleanerWorkbenchPage.tsx · store.py:3060-3304',
  },
  {
    id: 'ORD-17',
    tag: '管理台草稿',
    scenario: '价格明细搜索框打字（未回车）× 全选全部筛选 / 导出 / 切裁决视图',
    orderA: ['在搜索框输入 "Mate"（不按回车）', '直接点击「全选全部筛选」或「导出」'],
    orderB: ['在裁决视图选好国家/品牌/型号', '切换到「表格」视图'],
    riskWithoutRule: '路径 A 搜索未生效导致全选或导出命中未过滤全表（数万行）；路径 B 两套筛选器割裂导致切换视图筛选条件丢失。',
    contract: '搜索框带 250ms 防抖自动过滤，点击批处理/导出/失焦前同步 flush 最新关键词；裁决 ↔ 表格双向同步国家、产业、品牌、型号、平台与关键词。',
    priorityRule: '当前输入框可见值 = 批处理与导出实际生效条件。',
    codeRef: 'PriceDetailPage.tsx · PriceAdjudicationView.tsx',
  },
  {
    id: 'ORD-18',
    tag: '管理台草稿',
    scenario: '产品覆盖明细改链接未保存 × 切回「按国家」× 新增产品 / 跨表删国家',
    orderA: ['产品覆盖切「明细表格」改链接（未保存）', '切回「按国家」', '点击「新增产品」'],
    orderB: ['在「国家与基础表」试图删除/改名仍被价格主表引用的国家或产品树型号'],
    riskWithoutRule: '路径 A 切换子视图隐藏 DirtyBar 后，新增产品触发 reloadAll() 静默清空链接草稿；路径 B 删掉被引用国家/型号会锁死所有关联表保存并产生不可见孤儿。',
    contract: '产品覆盖 3 个子视图共享常驻 DirtyBar，新增产品时保留未保存链接草稿；后端对仍被价格主表引用的国家编码与产品树型号执行引用完整性拦截，前端同时汇总 7 张关联表影响行数。',
    priorityRule: '未保存草稿保护 > 局部刷新；跨表引用完整性校验先于删除落盘。',
    codeRef: 'ProductTreePage.tsx · MasterTablesPage.tsx · store.py:900-965',
  },
];

const globalEdgeRows: EdgeCaseRow[] = [
  {
    id: 'EDG-01',
    category: '空态与隐藏',
    severity: 'P1',
    trigger: '某面板/品牌列内所有折线均被图例隐藏（p.all > 0 但 p.vis === 0）',
    uiBehavior: '卡片内明确显示「该组已选产品均已隐藏，点击顶部图例恢复」，绝不误报「无数据」；分图保持共享高度与 Y 轴基线不塌陷',
    dataRule: '图例触发钮高亮显示「图例 隐藏 N 线」，齿轮内面板切换药丸保持可见以允许切去其他面板',
    recovery: '点击图例「全部显示」或逐条点亮眼睛',
  },
  {
    id: 'EDG-02',
    category: '口径边界',
    severity: 'P1',
    trigger: '单周孤立价格点（前后周均缺采）或仅开启 RRP 且某周前后缺采',
    uiBehavior: '画布绘制 6px 实心可见圆点，绝不因线段长度为 0 而隐形；仅 RRP 时同样补齐缺采虚线桥',
    dataRule: '缺采周保持缺失、不插值不造点；缺周沿用仅对中间单周缺口画平并标空心点，连续 ≥2 周缺口不沿用',
    recovery: '需要连续视觉参考时开启工具行「缺周沿用」（周粒度 + 折后价）',
  },
  {
    id: 'EDG-03',
    category: '脏价保护',
    severity: 'P0',
    trigger: '采集爬虫抓到异常极低价（折算美元价 ＜ 同产业同品牌同型号正常参考中位价的 5%）',
    uiBehavior: '价格裁决队列标红告警，自动取价与发布收敛直接过滤，防止图表 Y 轴被 USD 10 脏价拉垮',
    dataRule: '参考价按 (产业, 品牌, 型号) 三元组聚合（防止手机与音频跨产业同名型号串价），PackBuilder 与清洗/裁决 4 处口径 100% 同源',
    recovery: '在「价格明细 → 表格/裁决」修订成交价或删除脏行，或人工显式采信正确版本',
  },
  {
    id: 'EDG-04',
    category: '编码碰撞',
    severity: 'P1',
    trigger: '同型号存在仅差标点符号的纯 ASCII 配置（如 PC 型号 Core Ultra 7 与 Core Ultra 7+）',
    uiBehavior: '两款配置在选品器、图表与明细中独立展示，打包与发布不再因 SKU id 冲突崩溃',
    dataRule: 'pack_builder.py 对碰撞 slug 自动追加 6 位确定性 SHA-1 后缀，与行序无关',
    recovery: '无需人工干预，系统自动消歧',
  },
  {
    id: 'EDG-05',
    category: '大表与性能',
    severity: 'P1',
    trigger: '导入 40MB+（解压 > 256MB）原始全量表，或对 15 万行价格明细执行批量删除/修改',
    uiBehavior: '上传一次获取 uploadKey 后续预览/导出/入库全流程复用不重传；后台任务带实时百分比进度条；批量写自动分片避免超时',
    dataRule: 'xlsx_io.py 流式安全上限放宽并防 ZIP 炸弹；MySQL 备份大对象按 1MB 分片存 pl_backup_blobs；MySQL 写锁期间访客只读不阻塞',
    recovery: '若网络抖动，支持按批重试且前端保持数据一致',
  },
  {
    id: 'EDG-06',
    category: '并发与版本',
    severity: 'P1',
    trigger: '两名管理员同时修改同一张表，或慢速清洗预览期间他人在另一标签页改了产品树',
    uiBehavior: '后提交方收到 409 VersionConflict 并明确提示「数据已被他人更新」，同时不把客户端版本号往回倒退',
    dataRule: '所有写接口强制携带 If-Match 工作表版本（与发布包 ETag 严格隔离）；慢速预览结束返回最新 tablesVersion 与 stalePreview 标志',
    recovery: '刷新当前表/重跑预览后基于最新版本重新提交',
  },
  {
    id: 'EDG-07',
    category: '权限与会话',
    severity: 'P1',
    trigger: '多进程 MySQL 拆分部署下管理员重置某用户密码、降级角色或停用账号',
    uiBehavior: '5 秒内旧会话自动失效（401 回登录页）或角色降级后 403 立即触发前端 recheckServerSession 同步隐藏管理入口',
    dataRule: '会话存储 pwHash 指纹与角色，刷新账号缓存脱离 Auth.lock 且瞬时读盘异常不误清全站会话',
    recovery: '重新登录获取最新角色凭证；同机多端口部署采用 pl_session_<port> 互不串 Cookie',
  },
  {
    id: 'EDG-08',
    category: '窄屏响应',
    severity: 'P2',
    trigger: '半屏分屏或 1024px 笔记本屏幕下打开「品牌 · 趋势」（工具行含展示 + 翻页 + 图例隐藏提示 + 缺周沿用 + ⋮）',
    uiBehavior: '1120px 起自动收紧外边距释放 +44px 有效宽度，价格明细表收紧前置列宽防止右固定「操作」列压住成交价与划线价',
    dataRule: 'flexShrink: 0 与 whiteSpace: nowrap 防止标签文字被劈成两行',
    recovery: '更窄视口（≤680px）右簇优雅整组换行不重叠',
  },
];
</script>

# 04 · 跨控件交互顺序与极端场景总手册

<SpecMeta
  module="全系统状态机契约"
  roles="产品 / 研发 / QA / 评审"
  surfaces="看板 + 管理台 + 清洗 + 后端双模"
  source="interactionAudit20261209.test.tsx · interaction-audit-20261209.test.tsx · test_interaction_audit_20261209.py"
/>

> [!IMPORTANT]
> 本章是网页版 PRD 相对传统 PPT 的最大增量价值：记录 **所有已验证且受自动化回归测试保护的「点击顺序契约（`A → B → C` vs `B → A → C`）」与「极端边界规则」**。任何新功能迭代均不得破坏以下契约。

---

## 1. 全系统 18 组点击顺序契约对照矩阵（`A → B` vs `B → A`）

支持按业务模块标签筛选或输入关键词快速定位：

<OrderMatrix :cases="orderCases" />

---

## 2. 全系统极端场景与降级规则总表

<EdgeCaseTable :rows="globalEdgeRows" />

---

## 3. 关键弹窗 / 键盘 Esc 分层优先级栈

当多个浮层或模式叠加时，按下键盘 `Esc` 严格按 **从最顶层到最底层，每次只关闭一层** 的栈序执行，绝不出现一次 `Esc` 连关两层或把焦点丢到页面外的情况：

1. **Layer 1（最高优先）**：模态确认框 / `DrillModal` 周度下钻弹窗 / `PublishDashboardModal` / `DataHelpModal`。
2. **Layer 2**：工具行或选品器的受控 Popover（`次级配置` 子浮层 → `产业与产品` 选品主浮窗 / `⚙ 图表显示设置` / `图例` / `⋮ 更多显示选项` / `分享` 胶囊），关闭时自动清理悬停高亮并归还焦点。
3. **Layer 3**：`纠错模式`（`fixMode`，仅在 `趋势` 类视图有效，切入 `摆位` 时自动退出）。
4. **Layer 4（最底层）**：画布区间刷选框（`Range Brush`，单次 `Esc` 附带 `preventDefault()`，不向上穿透）。
