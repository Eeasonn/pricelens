<script setup lang="ts">
const displaySpots = [
  {
    id: 1,
    x: 7.1,
    y: 52.2,
    label: '左侧 11 分区导航栏（已迁出独立原始全量表清洗）',
    category: '管理台壳层',
    action: '点击切换日常维护（价格明细、产品覆盖、竞品对标、销量明细、大促档期）/ 基础配置（对比品牌顺序、国家产业默认呈现、国家与基础表）/ 运营与安全（访问运营、账号与权限、备份恢复）',
    immediate: '原「全量表清洗工具」已剥离为平台外独立工具（tools/raw-cleaner/clean_cli.py + 内部 Agent 提示词），管理台聚焦标准表维护与高质量平滑采信',
    ripple: '存在未保存修改时切分区触发 confirmLeave 拦截；operator 角色隐藏「运营与安全」3 分区',
    persist: 'URL ?p=config&s=<section> + localStorage 折叠态',
    edge: '「价格明细」红标仅统计有效未处理异常（历史单候选噪声已自动静默，不再虚高）',
  },
  {
    id: 2,
    x: 77.3,
    y: 9.2,
    label: '双视图切换：展示明细（28列默认）↔ Raw 清洗确认（33列）',
    category: '价格明细 · 顶栏',
    action: '在「展示明细（前端直接消费的 28 列 `看板价格表`）」与「Raw 清洗确认（带店铺/颜色的 33 列 `价格主表` 候选裁决台）」间一键切换',
    immediate: '默认打开即进入「展示明细」直接支持单行增删改查、批量改价/删除与直通导入；需要处理多店铺/多颜色多候选时切到「Raw 清洗确认」',
    ripple: '两视图双向共享国家、产业（全 6 产业）、品牌、型号、平台与关键词筛选，切换不丢筛选项',
    persist: '内存态 + 筛选共享',
    edge: '向「展示明细」导入 33 列 Raw 表时智能识别并引导切入「Raw 清洗确认」；拖入带 `color_size` 的原始全量表则明确拒绝并给出独立工具 + Agent 提示词指引',
  },
  {
    id: 3,
    x: 91.1,
    y: 9.2,
    label: '导入（自动识别格式 + 维表影响核对）与导出',
    category: '价格明细 · 导入出口',
    action: '点击「导入」上传标准 28 列展示明细表或 33 列 Raw 表（.xlsx / .csv），先跑 dryRun 校验与维表影响核对',
    immediate: '自动核对本次数据对既有维表的影响：① 相似型号防重（如差大小写/空格）；② 全新型号（引导填系列一并补入产品树）；③ 已有型号新增规格配置；④ 新增国家/平台/周次',
    ripple: '写入「展示明细」后自动同步刷新正式看板发布层，省去再次手工点发布的割裂感',
    persist: '写盘前自动创建同盘零拷贝硬链接备份',
    edge: '大文件（11 万行）接口超时统一放宽至 180 秒，避免企业 Windows 磁盘扫描引发假超时',
  },
  {
    id: 4,
    x: 53.3,
    y: 20.0,
    label: '可改每页条数（50 / 100 / 200 / 500）+ 严格「清空全表」',
    category: '价格明细 · 展示明细批操作',
    action: '表格底栏/顶栏可自由切换每页展示条数（50/100/200/500）；右侧危险按钮「清空全表」支持换库前一键清空整表（保留表头）',
    immediate: '点击「清空全表」先强制展示**未筛选真实全表总行数**二次确认（即使当前只筛出 500 行也不会误导），确认后先自动硬链接备份再清空',
    ripple: '清空「展示明细」同步刷新正式看板；随时可在「备份恢复」一键还原',
    persist: '每页条数会话记忆；清空操作记录完整审计备份',
    edge: '空表时「清空全表」按钮自动禁用；viewer 不可见且后端 403 拒绝',
  },
  {
    id: 5,
    x: 84.4,
    y: 2.9,
    label: '发布到看板（双层总闸门）',
    category: '页头 · 双层发布',
    action: '点击「发布到看板」查看工作层与正式发布层对比，支持「预检待发布看板」「导出洁净数据包(.zip)」「立即发布到看板」',
    immediate: '支持统一模式与双端拆分模式：在「展示明细」直接保存或「Raw 清洗确认」确认写入展示明细时自动同步发布；编辑其余 9 张共享维表后同样即时联动或一键全量发布',
    ripple: '存在未保存草稿时弹窗硬性拦截并禁用发布按钮，防止把未保存状态漏发',
    persist: '物化至 data/dashboard/tables/ 或 MySQL pl_dashboard_*',
    edge: '增量发布跳过未改动共享表 CSV（如 9.4 万行销量表），写入提速 3–5 倍',
  },
];

const adjSpots = [
  {
    id: 1,
    x: 20.0,
    y: 19.8,
    label: '核心异常队列 + 历史单候选自动静默提示',
    category: 'Raw 清洗确认 · 队列顶栏',
    action: '在「离均值差过大 / 环比异常 / 多候选价差 / 缺数」4 个队列间切换',
    immediate: '系统按每个国家动态识别最新周：所有「非最新周且仅单候选」的不可操作异常全部自动静默不进队列（仅在队头轻声显示「已静默 N 条历史单候选」），实测过滤 76.5% 历史噪声',
    ripple: '业务运营只需聚焦真正有解的两类问题：① 历史/当周多候选（可切候选）；② 最新周异常（可核实/补采）',
    persist: '实时按当前价格主表计算并缓存',
    edge: '底层仍可通过 ?includeHistoricalSingle=1 做全量历史审计',
  },
  {
    id: 2,
    x: 90.0,
    y: 23.6,
    label: '一键最平滑采信（颜色连贯全局维特比预览）',
    category: 'Raw 清洗确认 · 核心提效',
    action: '点击蓝色主按钮「一键最平滑采信」，预览当前筛选范围内全量多候选组的全局平滑优化建议',
    immediate: '弹出差异预览弹窗：汇总「多候选组总数 / 拟切换组数 / 已在最平滑轨道数 / 颜色分化组数 / 已静默历史单候选数」，并逐行对比「当前取价&颜色 → 推荐最平滑价&颜色 + 依据（平滑防骤降 / 平滑防骤升 / 颜色连贯优先）」',
    ripple: '算法同时满足：① 双向防骤降骤升；② 同款不同颜色存在持续价差时锁定连续主色绝不交替采信（如 RU Honor Magic V5 Dawn Gold vs Black）；③ 同平台店铺无差别（零换店惩罚）；④ 裸机优先套装。确认后一键写入并带底部即时「撤销」',
    persist: '原子批量写「采信=是」，前置硬链接备份',
    edge: '勾选部分组后，批量下拉「按策略批量采信」同样把「最平滑 + 颜色连贯（推荐）」置顶首位',
  },
  {
    id: 3,
    x: 92.1,
    y: 15.0,
    label: '确认清洗并写入展示明细（upsert / replace + 撤销）',
    category: 'Raw 清洗确认 · 收敛出口',
    action: '完成 Raw 裁决采信后，点击「确认清洗并写入展示明细」选择增量合并（upsert）或全量替换（replace）',
    immediate: '按唯一看板单元剔除「版本 / 版本说明 / 采信 / 颜色 / 店铺」5 列，收敛写入 28 列「展示明细（看板价格表）」并自动同步刷新正式看板',
    ripple: '写入后提供「撤销上次写入」一键回滚，并同步更新精简单链接运营表与补采任务状态',
    persist: '写入 看板价格表 + 自动同步正式发布层',
    edge: '若 Raw 中尚有未处理的颜色分化或最新周异常，弹窗清晰展示汇总计数供确认',
  },
  {
    id: 4,
    x: 53.3,
    y: 71.2,
    label: '候选单选卡（最平滑推荐 / 颜色分化 / 多周轨迹图）',
    category: 'Raw 清洗确认 · 右侧裁决区',
    action: '对照上方多周候选走势折线图，用鼠标或数字键 `1–9` 选候选、按 `A` 一键采信、`J / K` 切换上下组',
    immediate: '卡头对存在持续异色价差的机型标出「颜色分化」提醒，对应候选卡片标「最平滑推荐」；采信后自动推进下一组并在底部浮出「撤销」条',
    ripple: '同候选组自动互斥（采信 A 自动清空同组 B 的采信），绝不产生多头采信冲突',
    persist: 'patch=true 精准写回，支持即时撤销',
    edge: '「删除此候选 / 删除该周数据」收进「更多」菜单二次确认防误删',
  },
];

const brandOrderSpots = [
  {
    id: 1,
    x: 84.8,
    y: 9.2,
    label: '+ 新增规则 + 快速导入/导出',
    category: '对比品牌顺序 · 顶栏',
    action: '点击「+ 新增规则」新增国家×产业品牌顺序，或批量导入导出',
    immediate: '底表采用数据库规范化的 `(国家编码, 产业, 排序, 品牌)` 多行存储，前端自动聚合为「每国每产业 1 行」单格直观操作',
    ripple: '导入自动检测未保存修改防止覆写丢失',
    persist: '点「保存」原子写回「对比品牌配置」',
    edge: '同国家×产业唯一性校验拦截重复规则',
  },
  {
    id: 2,
    x: 57.1,
    y: 20.4,
    label: '生效顺序实时预览条',
    category: '对比品牌顺序 · 即时反馈',
    action: '随筛选与芯片拖拽实时刷新',
    immediate: '直观展示最终生效的竞品顺序与末尾自动字母序兜底品牌',
    ripple: '该国未单独配置时标注「（沿用产业默认）」',
    persist: '实时派生',
    edge: '无规则时提示按首字母排列',
  },
  {
    id: 3,
    x: 39.1,
    y: 29.3,
    label: '单格可拖拽 / 键盘方向键调序品牌芯片',
    category: '对比品牌顺序 · 核心交互',
    action: '按住芯片左右拖拽，或聚焦按 `← / →` 方向键微调，点 `×` 移除',
    immediate: '芯片即时换位，顶部浮出蓝色 DirtyBar（「N 处未保存 · 放弃 · 保存」），生效预览毫秒同步',
    ripple: '保存后同步更新选品二维矩阵品牌列顺序、品牌趋势/摆位列序',
    persist: '点「保存」落盘并自动备份',
    edge: '已退市孤儿品牌芯片标琥珀黄警告提示清理',
  },
  {
    id: 4,
    x: 46.6,
    y: 32.7,
    label: '+ 品牌快捷追加下拉',
    category: '对比品牌顺序 · 单元格内',
    action: '点击单元格末尾「+ 品牌」下拉追加尚未排入的在库品牌',
    immediate: '选中即追加至末尾并可继续拖拽',
    ripple: '自动过滤已选与退市品牌',
    persist: '随规则一起保存',
    edge: '全部品牌已排入时提示空态',
  },
];

const m10Steps = [
  { at: 0.4, label: '默认进入「展示明细（28列）」直接 CRUD', detail: '支持切换每页条数（50/100/200/500）、筛选、导入导出与带全表行数校验的「清空全表」' },
  { at: 1.8, label: '切至「Raw 清洗确认」查看静默噪声与队列', detail: '队头自动静默 12,304 条历史单候选噪声，仅聚焦有解的多候选与最新周异常' },
  { at: 3.3, label: '点「一键最平滑采信」预览颜色连贯差异', detail: '预览弹窗列出颜色分化标记、当前价→推荐最平滑价与调整依据，一键确认并支持即时撤销' },
];

const m11Steps = [
  { at: 0.4, label: '拖拽/键盘微调单格品牌芯片顺序', detail: '底表分行规范存储、前端单格芯片拖拽，改动即亮「1 处未保存」DirtyBar' },
  { at: 1.8, label: '未保存直接点「发布到看板」→ 拦截', detail: '弹窗顶部黄色告警并禁用发布按钮，防止错发旧库' },
  { at: 3.4, label: '点击「保存」后解锁发布', detail: '自动生成硬链接备份并解锁发布流程' },
];

const m12Steps = [
  { at: 0.4, label: '打开发布弹窗并进入「预检待发布看板」', detail: '带 ?preview=draft 在真实走势图上验收最新草稿，顶条显示黄色预检横幅' },
  { at: 2.1, label: '顶条直呼「立即发布到看板」', detail: '验收无误后原地打开确认弹窗执行原子发布' },
  { at: 3.5, label: '发布成功全员看板无感热重载', detail: '物化 10 张洁净看板表，15 秒内在线访客收到更新提示横幅' },
];

const adminEdgeRows = [
  {
    category: '原始全量表拒绝与引导',
    severity: 'P0',
    trigger: '用户误把含 `color_size` / 双语非标列头的公司原始全量表直接上传到数据管理台「价格明细」',
    uiBehavior: '后端 detect-format 即刻识别并友好拒绝，弹窗展示清晰指引：① 使用独立离线脚本 `tools/raw-cleaner/clean_cli.py`；② 或直接复制交接包内《内部Agent清洗与采信兜底提示词.md》/《内部Agent价格采信与异常清洗提示词.md》交给内部 Agent 生成标准 Raw（33列）或展示明细（28列）后再导入',
    dataRule: '平台内管理台聚焦标准表维护与高质量平滑采信，绝不把脆弱的脏字段拆解混入在线 Web 服务',
    recovery: '离线清洗输出标准表后拖入导入即可通过校验',
  },
  {
    category: '未保存直接发布拦截',
    severity: 'P0',
    trigger: '在任意管理页修改数据未点保存，直接点顶栏「发布到看板」',
    uiBehavior: '发布弹窗顶部强告警并禁用「立即发布」与「导出洁净数据包」按钮',
    dataRule: '全局脏态守卫确保发布内容永远与用户确认保存的数据一致',
    recovery: '先保存（或放弃）再发布',
  },
  {
    category: '颜色连贯 + 内部 Agent 同构',
    severity: 'P1',
    trigger: '内网交付时希望由内部 AI Agent 直接批量完成一轮平滑采信再导入系统',
    uiBehavior: '交付包 `交接文档/内部Agent价格采信与异常清洗提示词.md` 内置与后端 `_solve_series_smooth_coherent` 数学 100% 同构的确定性 Python 维特比脚本，直接输出已采信 Raw 表、28 列展示表与精简人工确认表',
    dataRule: '系统 UI「一键最平滑采信」与内部 Agent 脚本共享完全一致的颜色归一化、分化阈值（12%）、双向极值（1.8x）与换色惩罚（0.75/0.30）公式',
    recovery: '先用 Agent 批洗再导入「展示明细」，或在系统「Raw 清洗确认」复核微调均可',
  },
  {
    category: '备份恢复同步重发',
    severity: 'P0',
    trigger: '在「备份恢复」回滚某次历史快照',
    uiBehavior: '默认勾选「恢复后同步重新发布到正式看板」，且恢复前自动对当前状态先留一次硬链接预备份，保证恢复本身可逆',
    dataRule: '硬链接备份 < 1ms 零拷贝落盘，自动保留最近 40 份防撑爆磁盘',
    recovery: '支持随时再次回滚到「恢复前」快照',
  },
  {
    category: '孤儿引用双层拦截',
    severity: 'P1',
    trigger: '试图在「产品覆盖」删除仍被「价格主表」或「看板价格表」引用的型号，或删除在用国家',
    uiBehavior: '服务端同时校验工作层与展示层引用行数并拦截删除，明确告知需先清理哪些表中的引用记录',
    dataRule: 'CSV 与 MySQL 双模校验行为 100% 一致',
    recovery: '先删除/替换价格引用行，再删除维表记录',
  },
];

const smoothGallery = [
  { src: '/media/shots/15-admin-price-judge.webp', alt: 'Raw 清洗确认裁决台', caption: '图 5-2a · 价格明细 → Raw 清洗确认（一键最平滑采信、已静默历史单候选、颜色分化标签与确认写入展示明细）' },
  { src: '/media/shots/16-admin-smooth-preview.webp', alt: '一键最平滑颜色连贯预览弹窗', caption: '图 5-2b · 一键最平滑 + 颜色连贯自动采信预览弹窗（差异对照与一键执行）' },
];

const otherAdminGallery = [
  { src: '/media/shots/18-admin-benchmark.webp', alt: '竞品对标管理页', caption: '图 5-4a · 竞品对标矩阵配置' },
  { src: '/media/shots/19-admin-product-coverage.webp', alt: '产品覆盖与单链接运营', caption: '图 5-4b · 产品覆盖、主数据树与精简单链接运营' },
];

const publishGallery = [
  { src: '/media/shots/21-admin-publish-unsaved-guard.webp', alt: '未保存草稿拦截发布弹窗', caption: '图 5-5a · 存在未保存修改时硬拦截并禁用发布按钮' },
  { src: '/media/shots/20-admin-publish-and-draft.webp', alt: '正常发布到看板弹窗', caption: '图 5-5b · 保存干净后解锁「预检待发布看板」与「立即发布到看板」' },
  { src: '/media/shots/22-admin-backup-restore.webp', alt: '备份恢复确认弹窗', caption: '图 5-5c · 备份恢复确认弹窗（默认勾选同步重发正式看板）' },
];
</script>

# 05 · 数据管理台、颜色连贯平滑采信与双层发布

<SpecMeta
  module="展示明细 CRUD · Raw 平滑颜色连贯采信 · 11 分区数据维护 · 双层发布"
  roles="admin（11 分区） / operator（8 维护分区）"
  surfaces="统一版（full） / 独立数据处理端（datatool）"
  source="Config.tsx · PriceDetailPage.tsx · PriceAdjudicationView.tsx · BrandOrderPage.tsx · PublishDashboardModal.tsx · BackupsPage.tsx"
/>

现行版本已 **清晰收窄数据管理台边界**：
- **平台外（离线）**：原始全量表（含 `color_size` / 双语非标表头）交由独立 CLI `tools/raw-cleaner/clean_cli.py` 与内部 AI Agent 拆解为标准表；
- **平台内（数据管理台）**：聚焦 **「展示明细（28 列）」直接增删改查**、**「Raw 清洗确认（33 列）」颜色连贯最平滑采信与收敛**、**维表影响核对**以及其余 10 个核心管理分区。

---

## 1. 价格明细默认视图：「展示明细（28 列）」CRUD、页量与清空全表

打开 **数据管理 → 价格明细** 默认进入对齐前端展示结构的 **「展示明细（`看板价格表` 28 列）」**，支持直接导入 28 列标准表、行内编辑、批量改价/删除、自由切换每页条数（`50 / 100 / 200 / 500`）与带全表行数二次校验的 **「清空全表」**，保存即自动同步正式看板：

<HotspotMap
  src="/media/shots/14-admin-price-display.webp"
  alt="数据管理台价格明细默认展示明细视图热点解剖"
  title="图 5-1 · 价格明细默认「展示明细（28 列）」（双视图切换、导入维表核对、可调页量与严格清空全表）"
  :spots="displaySpots"
/>

---

## 2. 「Raw 清洗确认」：颜色连贯最平滑采信 & 历史单候选静默

当导入带 `颜色 / 店铺 / 采集日期 / 版本` 的 33 列 Raw 标准表时，切至 **「Raw 清洗确认」** 完成高质量多候选裁决，再点击 **「确认清洗并写入展示明细」** 收敛推送至 28 列展示明细并刷新看板：

<HotspotMap
  src="/media/shots/15-admin-price-judge.webp"
  alt="Raw 清洗确认裁决台热点解剖"
  title="图 5-2 · Raw 清洗确认裁决台（历史单候选静默、一键最平滑采信、颜色分化标记与收敛写入展示明细）"
  :spots="adjSpots"
/>

<MediaGallery :items="smoothGallery" />

<MotionDemo
  src="/media/demos/m10-admin-smooth-adjudication.mp4"
  poster="/media/demos/m10-admin-smooth-adjudication-poster.webp"
  title="M10 · 展示明细 ↔ Raw 清洗确认切换 + 一键最平滑颜色连贯预览"
  summary="演示展示明细直接维护、切换至 Raw 清洗确认查看静默统计，并拉起「一键最平滑采信」差异预览弹窗。"
  :steps="m10Steps"
/>

---

## 3. 对比品牌顺序：底表规范化分行 × 前端单格可拖拽芯片

底层「对比品牌配置」采用标准范式 `(国家编码, 产业, 排序, 品牌)` 多行存储，前端坚持 **「一国一产业占一行、单格内可鼠标拖拽/键盘方向键调序的品牌芯片」**，兼顾数据库严谨与极致编辑效率：

<HotspotMap
  src="/media/shots/17-admin-brand-order.webp"
  alt="对比品牌顺序单格芯片编辑页热点解剖"
  title="图 5-3 · 对比品牌顺序（单格芯片拖拽 + 实时生效顺序预览 + 孤儿品牌提醒）"
  :spots="brandOrderSpots"
/>

<MotionDemo
  src="/media/demos/m11-brand-order-unsaved-guard.mp4"
  poster="/media/demos/m11-brand-order-unsaved-guard-poster.webp"
  title="M11 · 品牌芯片调序 → 未保存点「发布到看板」拦截 → 保存后解锁"
  summary="演示键盘微调品牌顺序后直接点击「发布到看板」触发未保存硬拦截，点击「保存」后立即解锁。"
  :steps="m11Steps"
/>

---

## 4. 其余核心管理分区速览（共 11 分区）

| 分组 | 分区名（`?s=`） | 职责与核心交互 | 权限 |
|---|---|---|---|
| **日常维护** | **产品覆盖（`tree`）** | 按国家 × 6 产业查看型号/配置/传播名覆盖矩阵，统一维护「产品树」与精简单链接运营（每单元 1 条有效链接，人工链接不被自动覆盖） | admin / operator |
| **日常维护** | **竞品对标（`benchmark`）** | 按国家 × 产业维护我司型号×配置对应的官方对标竞品与次序（驱动二维选品器悬停「+对标」与「按对标拆组」） | admin / operator |
| **日常维护** | **销量明细（`sales`）** | 维护各周各型号销量（驱动主图 `⚙ 设置 → 销量柱层`） | admin / operator |
| **日常维护** | **大促档期（`promo`）** | 维护各国大促时间段与关联平台（驱动主图 `⚙ 设置 → 大促档期` 阴影带） | admin / operator |
| **基础配置** | **国家产业默认呈现（`defaults`）** | 配置各国各产业首屏默认产品组（国家留空 = 跨国产业默认） | admin / operator |
| **基础配置** | **国家与基础表（`master`）** | 维护「国家默认平台」「档位阶梯（6 产业）」「时间匹配」「补采任务」基础表 | admin / operator |
| **运营与安全** | **访问运营（`analytics`）** | 统计看板与管理台的活跃用户、国家/产业访问热度与导出次数 | 仅 admin |
| **运营与安全** | **账号与权限（`users`）** | 增删改账号、分配 `admin / operator / viewer` 角色、启用/停用与重置密码 | 仅 admin |
| **运营与安全** | **备份恢复（`backups`）** | 查看每次写入自动创建的硬链接快照，支持按表行数对照一键恢复并默认同步重发正式看板 | 仅 admin |

<MediaGallery :items="otherAdminGallery" />

---

## 5. 双层发布闭环：草稿预检、未保存拦截与备份恢复

<MediaGallery :items="publishGallery" />

<MotionDemo
  src="/media/demos/m12-draft-preview-and-publish.mp4"
  poster="/media/demos/m12-draft-preview-and-publish-poster.webp"
  title="M12 · 草稿预检（?preview=draft）→ 顶条直发 → 原子发布到正式看板"
  summary="演示运维先用「预检待发布看板」在真实趋势图上验收改动，确认无误后一键原子发布上线。"
  :steps="m12Steps"
/>

---

## 6. 本模块极端场景与异常防御清单

<EdgeCaseTable :rows="adminEdgeRows" />
