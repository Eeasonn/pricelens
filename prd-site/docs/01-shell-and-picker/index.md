<script setup lang="ts">
const overviewSpots = [
  {
    id: 1,
    x: 84.9,
    y: 2.9,
    label: '分享（复制深度链接）',
    category: '页头',
    action: '点击「分享」按钮',
    immediate: '将当前完整 URL（含国家、产业、产品组与次级配置 gcfg、平台、币种、粒度、起止时间、视图、轴同步、图位偏移）写入剪贴板并弹出短暂「已复制」反馈',
    ripple: '接收者打开链接后可 100% 复现当前画面；若当前为未发布草稿预检态（?preview=draft），分享链接不会越权放行普通 viewer',
    persist: '全量 URL 参数（无额外服务端存储）',
    edge: '旧版浏览器或非 HTTPS 局域网 IP 下 navigator.clipboard 不可用时自动回退 textarea.execCommand 复制',
  },
  {
    id: 2,
    x: 90.0,
    y: 2.9,
    label: '数据管理 / 返回看板',
    category: '页头 · RBAC',
    action: '点击「数据管理」（管理台内变为「返回看板」）',
    immediate: '在 SPA 内切换看板页与数据管理台，同时在后台自动切换数据包作用域（看板读 published，管理台读 draft）',
    ripple: '进入管理台后按当前角色显示 12 个（admin）或 9 个（operator）左侧分区；离开有未保存草稿的表单时弹出 confirmLeave 拦截',
    persist: 'URL ?p=config&s=<section>',
    edge: '普通 viewer 或纯看板部署（dashboard-only）或 GitHub Pages 静态版下该按钮物理隐藏，直接访问 ?p=config 会被回落至看板',
  },
  {
    id: 3,
    x: 95.2,
    y: 2.9,
    label: '账号与登录态',
    category: '页头 · 安全',
    action: '点击右上角用户名下拉（退出登录 / 修改密码）',
    immediate: '展开账号菜单，显示当前用户名与角色（管理员 / 维护人员 / 查看人员）',
    ripple: '点击退出后调用 /api/auth/logout 清除当前端口专属 Cookie（pl_session_<port>）并彻底卸载数据 Provider 回到 LoginGate',
    persist: '服务端 HttpOnly Session（12h 免登录，按端口隔离）',
    edge: '同一台电脑同时跑 8321（正式）与 8322（测试）互不踢下线；静态版隐藏账号菜单',
  },
  {
    id: 4,
    x: 9.2,
    y: 9.6,
    label: '大区 / 国家选择器',
    category: '筛选条',
    action: '点击展开按大区分组的国家列表并切换国家（支持中英文/编码搜索）',
    immediate: '切换全局作用域国家，下拉框立即更新为「大区 / 国家名」',
    ripple: '强制同步：① 平台自动重置为目标国默认平台（或该国有数首平台）；② 产品组重置为目标国×当前产业默认呈现；③ 清除旧图刷选区与图位翻页；④ URL 同步更新 c= 与 p=',
    persist: 'URL c=<CC> + sessionStorage',
    edge: '目标国暂无当前产业数据时，保留国家与产业并在画布区给出「当前筛选暂无价格数据」引导，不会崩溃或跳回 R 国',
  },
  {
    id: 5,
    x: 37.2,
    y: 9.6,
    label: '产业 + 产品组入口（选品浮窗）',
    category: '筛选条 · 核心入口',
    action: '点击合并胶囊展开选品大浮窗（左侧黑字标当前产业，右侧列出当前生效主品名与「共 N 组」）',
    immediate: '原位下拉展开 ProductPickerModal（卡片列表态），不跳转页面、不中断背景图状态',
    ripple: '在浮窗内切换产业、修改产品组/主配置/次级配置并点「应用」后，一次性提交至主图、价差明细表、时点摘要与 URL',
    persist: 'URL i= + main= + gcfg= + comps=',
    edge: '未点「应用」直接按 Esc 或点空白处关闭时，浮窗内所有草稿改动完整丢弃，背景图零闪烁',
  },
  {
    id: 6,
    x: 64.3,
    y: 9.6,
    label: '电商平台筛选器',
    category: '筛选条',
    action: '点击下拉切换单一平台或「全部平台」',
    immediate: '立即按所选平台重算所有系列价格点（单平台只取该平台，全部平台按当前聚合口径汇总）',
    ripple: '当某所选产品在目标平台缺数时，筛选条下方浮出轻量「平台缺数提示条」，支持一键切回全部平台；若处于多平台对比模式则自动退出',
    persist: 'URL p=<platform>',
    edge: '切换国家时平台必自动跟随目标国默认平台，防止旧国平台名带入新国造成全空图',
  },
  {
    id: 7,
    x: 74.3,
    y: 9.6,
    label: '币种切换（本币 | USD）',
    category: '筛选条',
    action: '点击「本币」或「USD」分段控件',
    immediate: '所有图表 Y 轴、曲线末端价签、悬停卡片、区间极差/涨跌与价差明细表实时切换币种与金额格式',
    ripple: '自动清空手动固定的 Y 轴上下限（避免 USD 1,500 上限留在 RUB 150,000 坐标轴上把折线压扁在顶边），恢复自适应量程',
    persist: 'URL cur=usd|local',
    edge: '若选品浮窗内存在已打开的次级配置价格预览，切换币种后浮窗单价同步重算',
  },
  {
    id: 8,
    x: 82.3,
    y: 9.6,
    label: '时间粒度（周 | 月 | 季）',
    category: '筛选条',
    action: '点击「周」「月」或「季」切换聚合时间桶',
    immediate: 'X 轴刻度重排为 ISO 周（2026W48）、自然月（2026-11）或自然季（2026Q4），曲线按算术平均重新聚合',
    ripple: '① 切到「月 / 季」时自动禁用「缺周沿用」与「促销权益徽章」（置灰并保留勾选记忆，切回「周」自动恢复）；② 同步刷新时间范围控件与明细表列头',
    persist: 'URL g=week|month|quarter',
    edge: '所有周→月/季归属严格查「时间匹配」底表（6 月周归 Q2、9 月周归 Q3），绝不用粗糙周号除法',
  },
  {
    id: 9,
    x: 91.2,
    y: 9.6,
    label: '时间窗口选择器',
    category: '筛选条',
    action: '点击弹出周/月/季时间范围选择面板（支持快捷近 8 周 / 近 12 周 / 近半年 / 全量及自定义起止）',
    immediate: '调整 X 轴展示窗口，图表与底部微型时间轴滑块、价差明细表时间列完全对齐',
    ripple: '若此前画布上存在「区间量尺」框选，自动按新窗口裁剪或清理越界选区',
    persist: 'URL rs=<start>&re=<end>',
    edge: '若仅选中单个时间桶（rs === re），图表自动转为单点标值显示，不报错且支持切换为「品牌·摆位」查看截面',
  },
];

const pickerListSpots = [
  {
    id: 1,
    x: 23.3,
    y: 14.7,
    label: '产业分段切换（手机 | 平板 | 穿戴 | 音频）',
    category: '选品浮窗 · 顶栏',
    action: '在浮窗顶部切换产业标签',
    immediate: '浮窗内草稿立即切换至目标产业在当前国家的默认产品组，背景主图尚未刷新（直到点「应用」）',
    ripple: '同时刷新可选型号树、末层规格（穿戴=尺寸/网络制式、平板=内存/柔光屏）与次级筛选维度（穿戴=材质、平板=网络制式、手机/音频=无次级）及常用模板列表',
    persist: '草稿态；点击「应用」后写入 URL i=',
    edge: '从穿戴切回手机时，自动剥离穿戴次级配置过滤，避免残留无效 gcfg',
  },
  {
    id: 2,
    x: 19.2,
    y: 31.8,
    label: '组内主配置 / 次级配置快捷芯片',
    category: '选品浮窗 · 卡片行',
    action: '点击单款产品右侧的主配置芯片（如 16+512GB ⌄）或次级配置芯片（如 蓝牙 · aluminium）',
    immediate: '原地弹出紧凑规格浮层，列出该型号在当前国家有价的全部主配置或次级配置及对应最新折后价',
    ripple: '在浮层内勾选/取消次级配置时，该行右侧「实时均价」毫秒级刷新；单选主配置则直接切换该产品规格',
    persist: '点击「应用」后通过 gcfg= 精确编码到 URL，分享后完全一致',
    edge: '不允许把某型号的全部次级配置清空为 0 项（最后 1 项禁用取消，防止出现空曲线）',
  },
  {
    id: 3,
    x: 53.3,
    y: 28.2,
    label: '实时最新参考价（tnum 右对齐）',
    category: '选品浮窗 · 价格回显',
    action: '只读展示；随币种、平台及次级配置勾选动态重算',
    immediate: '以等宽数字（tabular-nums）展示当前国家×平台下该规格最近有价周的折后价（无数据显「—」）',
    ripple: '帮助用户在「应用」前直接判断是否选错了无价配置，减少无效切图',
    persist: '派生只读',
    edge: '长型号名自动截断省略并配悬浮完整名 Tooltip，绝不挤破右侧价格列',
  },
  {
    id: 4,
    x: 21.4,
    y: 72.4,
    label: '+ 添加产品组 / 多选',
    category: '选品浮窗 · 底栏',
    action: '点「+ 添加产品组」进入单组精配工作区，或点「多选」批量勾选多个主品并自动配好对标竞品',
    immediate: '浮窗切换为「按档位 / 按产品」工作区视图，保留返回列表按钮',
    ripple: '新增的产品组追加至卡片列表末尾；若开启顶栏「竞品对标矩阵 · 自动」，每选 1 款华为机自动带入官方对标竞品',
    persist: '点「应用」后提交到 state.mains',
    edge: '单次最多支持配置 8 个产品组；超过时底部按钮提示上限',
  },
  {
    id: 5,
    x: 48.5,
    y: 72.4,
    label: '清空全部产品组',
    category: '选品浮窗 · 底栏',
    action: '点击「清空」按钮',
    immediate: '清空当前浮窗内所有产品组草稿，显示空态引导「添加第一个产品组」并短暂允许撤销',
    ripple: '清空后「应用」按钮禁用（防止提交 0 产品的空看板），须至少重建 1 个产品组才可应用',
    persist: '草稿态；取消关闭可恢复清空前的原看板',
    edge: '解决旧版必须逐张点 × 删 5 张卡的痛点，一键从零搭组合',
  },
  {
    id: 6,
    x: 53.6,
    y: 72.4,
    label: '应用（原子提交）',
    category: '选品浮窗 · 主确认',
    action: '点击黑色主按钮「应用」',
    immediate: '关闭选品浮窗，原子性将产业、全部产品组、主配置与次级配置一次性写入主状态与 URL',
    ripple: '同步重绘主走势图、重置无效的图位翻页页码、刷新价差与明细页签、若用户仅剩 1 组且处于分图态则自动适配单图宽度',
    persist: 'URL i= + main= + gcfg= + comps= + sessionStorage',
    edge: '草稿与已生效态完全一致时仍允许直接点「应用」收起浮窗，不触发多余重算',
  },
];

const pickerWsSpots = [
  {
    id: 1,
    x: 27.5,
    y: 14.3,
    label: '返回产品组 + 当前组顶栏芯片',
    category: '工作区 · 顶栏',
    action: '查看当前正在编辑的主品芯片，或点击「返回产品组」退回卡片列表',
    immediate: '展示主品品牌色点 + 型号 + 配置，并支持一键切换「按档位 | 按产品」和「价格 | 名称」排序与实时型号搜索',
    ripple: '在工作区删掉全部竞品不影响主品存在；点击「返回产品组」不会丢失工作区外的其他已选卡片',
    persist: '工作区局部草稿',
    edge: '顶部搜索框聚焦时按 Esc 先清空/退出搜索，再按一次 Esc 才关闭浮窗',
  },
  {
    id: 2,
    x: 28.2,
    y: 23.2,
    label: '主品品牌列（价格档位跨列对齐）',
    category: '工作区 · 按档位',
    action: '点击主品列（默认 Huawei，可换任意品牌）中的任意型号单选切换主分析产品',
    immediate: '整行高亮并自动将底栏「加入对标(N)」上方的对标竞品小浮窗自动弹出给用户看（首次切换该主品时触发）',
    ripple: '右侧所有竞品品牌列的「1000+ / 800~1000 / 600~800…」档位分界线与主品列像素级水平对齐，同价位竞品一眼对应',
    persist: '点击底栏「应用产品组」回写至产品组列表',
    edge: '同一产品不会在同组内同时作为主品又作为竞品出现（自动互斥去重）',
  },
  {
    id: 3,
    x: 49.8,
    y: 23.2,
    label: '竞品品牌列 + 原位「对标」标记',
    category: '工作区 · 按档位',
    action: '勾选/取消任意竞品型号，或点击竞品行右侧配置下拉（⌄）切换对比规格，右上角翻页浏览更多品牌列',
    immediate: '对标表中与当前主品配对的竞品自动打蓝色「对标」角标，勾选后立即计入底栏「已选 N 款」',
    ripple: '竞品列排列顺序严格读取管理台「对比品牌顺序」配置（当前国优先，未配回退产业默认，再回退字母序）',
    persist: '随产品组一起提交',
    edge: '单个二维滚动容器承载全部品牌列，快速横/纵滚零撕裂；竞品品牌多于 2 列时可用「竞品 1–2 / 6」翻页切换',
  },
  {
    id: 4,
    x: 26.0,
    y: 75.5,
    label: '「加入对标(N)」与自动对标浮窗',
    category: '工作区 · 快捷对标',
    action: '切换主品时自动弹出对标浮窗；平时悬停「加入对标(N)」可预览，直接点击一键幂等加入全部官方对标竞品',
    immediate: '展示主品对标的竞品清单（品牌、型号、对标规格、参考价），点「加入 N 款」或底栏按钮一次性勾选',
    ripple: '幂等加入：已经勾选的竞品不重复叠加、不丢失用户手动添加的其他竞品',
    persist: '写入当前组竞品列表',
    edge: '该主品在「对标表」无配置时，此按钮自动隐藏，不展示空弹窗',
  },
  {
    id: 5,
    x: 75.1,
    y: 75.5,
    label: '清空当前组',
    category: '工作区 · 底栏',
    action: '点击「清空」',
    immediate: '清空当前编辑组内已选的主品与竞品勾选',
    ripple: '同时禁用「应用产品组」按钮（提示「先选 1 个主关注品」），不影响列表中其他已建好的产品组',
    persist: '仅影响当前工作区草稿',
    edge: '已选为 0 时按钮自动置灰禁点',
  },
  {
    id: 6,
    x: 80.3,
    y: 75.5,
    label: '应用产品组',
    category: '工作区 · 确认',
    action: '点击「应用产品组」（新建态为「添加产品组」）',
    immediate: '将当前组写回产品组列表视图，可继续增删其他组或直接点「应用」生效到看板',
    ripple: '若该组在列表中已有次级配置设置且型号未变，自动保留原次级勾选',
    persist: '写回浮窗卡片列表草稿',
    edge: '未选择主品时禁用，悬浮提示「先选 1 个主关注品」',
  },
];

const m01Steps = [
  { at: 0.4, label: '切换币种：USD → 本币', detail: '全部 3 张产品组图 Y 轴与曲线末端价格同步从美元折算为俄罗斯卢布（RUB）' },
  { at: 1.8, label: '切回 USD', detail: '恢复美元口径，自动重算自适应量程' },
  { at: 3.1, label: '切换国家：R 国 → 阿联酋', detail: '点击大区/国家下拉选择阿联酋，平台自动切为阿联酋默认平台，产品组同步切为阿联酋手机默认呈现' },
];

const m02Steps = [
  { at: 0.4, label: '打开穿戴选品浮窗', detail: '穿戴产业下，末层规格直接拼入网络制式（如 46mm / LTE、40mm / 蓝牙），右侧次级配置芯片仅保留材质筛选' },
  { at: 1.6, label: '展开次级配置浮层', detail: '展示该尺寸下全部可用次级组合（如 蓝牙 · aluminium / titanium）及各自最新参考价' },
  { at: 2.9, label: '多选/切换次级项', detail: '勾选变化时单行价格实时重算；关闭浮层并点「应用」后写入 URL gcfg= 并重绘主图' },
];

const m03Steps = [
  { at: 0.4, label: '进入产品组编辑工作区', detail: '点击任意产品组卡片进入「按档位」二维矩阵，各品牌价格档位水平对齐' },
  { at: 1.8, label: '切换华为新主品', detail: '在主品列点击另一款华为型号，底栏「加入对标(N)」上方自动弹出对标竞品清单浮窗' },
  { at: 3.3, label: '一键加入对标并应用', detail: '点击一键幂等加入对标竞品 → 「应用产品组」 → 「应用」立刻刷新看板曲线' },
];

const pickerOrderCases = [
  {
    id: 'ORD-01',
    tag: '筛选与选品',
    scenario: '切国家 vs 选平台',
    orderA: ['先选平台「M.Video」', '再切国家「R 国 → 阿联酋」'],
    orderB: ['先切国家「R 国 → 阿联酋」', '再选平台「Amazon AE」'],
    riskWithoutRule: '顺序 A 若保留旧国平台「M.Video」，阿联酋无此平台导致整页全白无曲线',
    contract: '切国家始终触发平台自动归位到新国默认平台（或该国有数首平台），并清理旧国平台缺数横幅',
    priorityRule: '国家变更 > 平台选择（上级作用域永远重置下级失效约束）',
    codeRef: 'FiltersContext.tsx · setCountry',
  },
  {
    id: 'ORD-02',
    tag: '筛选与选品',
    scenario: '改选品未点应用 vs 切国家/刷新',
    orderA: ['打开选品浮窗改配置但不点「应用」', '直接按 Esc / 点空白处关闭'],
    orderB: ['打开选品浮窗改配置', '点「应用」后再刷新页面'],
    riskWithoutRule: '若浮窗边改边写 URL，用户取消关闭时背景图和浏览器历史已被污染',
    contract: '浮窗全生命周期采用「草稿缓冲 + 原子提交」：未点应用关闭 = 零副作用回滚；点应用后写入 URL 刷新可复现',
    priorityRule: '显式「应用」确认 > 浮窗内部临时草稿',
    codeRef: 'ProductPickerModal.tsx',
  },
  {
    id: 'ORD-03',
    tag: '次级配置',
    scenario: '穿戴勾选次级配置 vs 切换产业',
    orderA: ['在穿戴组勾选 titanium 材质（写入 URL gcfg）', '在浮窗内切换产业到「手机」并应用'],
    orderB: ['在手机组应用后', '再切回「穿戴」'],
    riskWithoutRule: '穿戴的 skuId 残留在 gcfg 中，导致切回其他产业或分享链接带入脏参数',
    contract: '跨产业提交时自动按新产业产品组重建 gcfg，仅保留属于当前有效产品组的非默认次级勾选',
    priorityRule: '产业/产品组真集 > 历史 gcfg 映射',
    codeRef: 'FiltersContext.tsx · urlCodec.ts',
  },
  {
    id: 'ORD-04',
    tag: '对标竞品',
    scenario: '手动勾选竞品 vs 点击「加入对标(N)」',
    orderA: ['先手动勾 1 款三星竞品', '再点底栏「加入对标(2)」'],
    orderB: ['先点「加入对标(2)」', '再手动补勾 1 款三星竞品'],
    riskWithoutRule: '顺序 A 若直接覆盖竞品数组，会把用户刚手选的三星竞品清掉；或把已在对标里的重复塞两条',
    contract: '两种顺序结果完全等价（幂等并集）：按 modelId+config 去重合并，已选保留，新对标追加',
    priorityRule: '集合并集去重（顺序无关，结果一致）',
    codeRef: 'ProductPickerModal.tsx · applyRecs',
  },
];

const pickerEdgeRows = [
  {
    category: '跨国缺数',
    severity: 'P1',
    trigger: '切换到某个国家后，该国在当前产业下没有任何已发布价格记录',
    uiBehavior: '保留当前国家与产业不乱跳，画布展示「当前国家 × 产业暂无价格数据」空态卡，并允许直接切国家/产业',
    dataRule: '严格校验 published 数据包中 country × industry 交集，不混入他国数据兜底',
    recovery: '点击筛选条切换至其他国家或产业即可恢复',
  },
  {
    category: '次级配置全空拦截',
    severity: 'P1',
    trigger: '在穿戴/平板次级配置浮层中尝试取消最后 1 个被勾选的次级项',
    uiBehavior: '最后 1 项复选框自动禁用，悬浮提示「至少保留 1 项次级配置」，并提供「恢复默认」一键回到有价周数最多项',
    dataRule: '确保每个生效产品系列至少包含 1 个有效 SKU，避免空折线与分母为 0',
    recovery: '先勾选其他次级项再取消原项，或点「恢复默认」',
  },
  {
    category: '长规格名防截断',
    severity: 'P2',
    trigger: '平板/穿戴存在长规格文本（如 12+512GB / 柔光屏、46mm / LTE · aluminium）',
    uiBehavior: '芯片支持安全最大宽 + 单行省略 + 悬浮完整 Tooltip，绝不撑破浮窗或遮挡右侧价格列',
    dataRule: '主配置与次级配置分属两枚独立芯片，避免拼成长串溢出',
    recovery: '悬停任意芯片即可查看完整配置名与对应单价',
  },
  {
    category: '清空后提交拦截',
    severity: 'P1',
    trigger: '在选品浮窗列表点「清空」把全部产品组清为 0 组',
    uiBehavior: '底部「应用」按钮立刻置灰禁用，出现空态引导与快速「+ 添加产品组」入口',
    dataRule: '看板不允许落地 0 产品的非法 URL 状态',
    recovery: '新建至少 1 个产品组，或按 Esc 放弃清空恢复原看板',
  },
  {
    category: 'Esc 逐层退出',
    severity: 'P1',
    trigger: '在选品浮窗内再打开了次级配置浮层或对标竞品浮窗，此时按键盘 Esc',
    uiBehavior: '第 1 次 Esc 仅关闭最顶层子浮层，保留选品大浮窗；第 2 次 Esc 才关闭选品浮窗并还原焦点至触发按钮',
    dataRule: '全局 useTopEscClose 栈管理，严禁一次 Esc 把多层浮窗全灭',
    recovery: '连续按 Esc 可平稳逐层退回主看板',
  },
];
const wearableGallery = [
  { src: '/media/shots/04-picker-wearable-secondary.webp', alt: '穿戴次级配置筛选浮层', caption: '图 1-2b · 穿戴末层（尺寸 / 网络制式）与次级材质筛选浮层（多选实时算均价）' },
];
</script>

# 01 · 全局页头、筛选条与选品浮窗

<SpecMeta
  module="导航壳层 · 全局作用域筛选 · ProductPicker"
  roles="全部登录用户 / 静态只读访客"
  surfaces="统一版 / 独立看板 / GitHub Pages"
  source="PageHeader.tsx · FilterBar/ · ProductPicker/ProductPickerModal.tsx"
  tryQuery="?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg"
/>

本章拆解看板顶部的 **三大全局控制面**：顶部页头（身份与模式边界）、单行筛选条（国家/产业/产品组/平台/币种/粒度/时间），以及承载产品组编排与次级配置筛选的 **选品浮窗（ProductPicker）**。

---

## 1. 主看板页头与全局筛选条解剖

点击下方实机截图中任意编号圆点，查看该控件的 **触发动作、即时 UI 变化、跨区联动与极端边界**：

<HotspotMap
  src="/media/shots/01-dashboard-overview.webp"
  alt="PriceAgent 1.0 主看板页头与筛选条热点解剖"
  title="图 1-1 · 全局页头（1–3）与主筛选条（4–9）逐控件规范"
  caption="注：页头中的「问 PriceAgent」「预警」与图卡页签中的「量价走势」在 1.0 阶段为统一置灰的「2.0 功能」只读占位，点击无跳转且不产生状态副作用。"
  :spots="overviewSpots"
/>

### 实机交互动图：筛选条级联联动（币种 + 切国家自动跟随）

<MotionDemo
  src="/media/demos/m01-filter-cascade.mp4"
  poster="/media/demos/m01-filter-cascade-poster.webp"
  title="M01 · 币种切换重算量程 & 切国家自动切换默认平台与默认产品组"
  summary="演示先切换「USD ↔ 本币」，再将国家从「R 国」切换至「阿联酋」时，平台、产品组与曲线如何一次性无报错级联更新。"
  :steps="m01Steps"
  tryQuery="?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg"
/>

---

## 2. 选品浮窗（列表态）：产业切换、主/次级配置与一键清空

选品浮窗是业务方组织对比组合的核心工作台，采用 **「草稿编辑 → 点应用原子提交」** 机制：在浮窗内无论做多少步增删改，未点击黑色 **「应用」** 按钮前，背后的走势图与 URL 均保持原样不动。

<HotspotMap
  src="/media/shots/02-filter-and-picker-list.webp"
  alt="选品浮窗列表态热点解剖"
  title="图 1-2 · 选品浮窗列表态（卡片管理、主/次级配置芯片、清空与原子应用）"
  :spots="pickerListSpots"
/>

### 穿戴 / 平板次级配置（材质 · 网络制式）独立筛选规则

看板层已彻底剥离 **颜色** 粒度，但针对同一主型号 × 主配置下客观存在价差的 **次级物理配置**，系统按产业精确开放次级筛选浮层：

| 产业 | 次级配置生效维度 | 默认勾选策略 | 多选聚合口径 |
|---|---|---|---|
| **穿戴（`wearable`）** | 末层已拼入 `网络制式`（如 `46mm / LTE`、`40mm / 蓝牙`）；次级筛选仅保留 **`材质`**（如 `钛金属` / `铝合金` / `aluminium`） | 默认仅勾选 **有价周数最多** 的 1 项材质（防混价失真） | 多选材质时按所选 SKU 当周折后价取 **算术平均**，并在卡片右侧实时预览均价 |
| **平板（`tablet`）** | 仅 `网络制式`（如 `WiFi` / `LTE`）；忽略材质 | 同上，默认有价周数最多 1 项 | 同上，多选实时算均价，并写入 URL `gcfg=` |
| **手机 / 音频 / IoT / PC** | 无次级配置（不展示次级芯片） | 按主配置收敛全部颜色/店铺/多版本 | 收敛取优胜单价（见第 06 章收敛算法） |

<MediaGallery :items="wearableGallery" />

<MotionDemo
  src="/media/demos/m02-picker-secondary-price.mp4"
  poster="/media/demos/m02-picker-secondary-price-poster.webp"
  title="M02 · 穿戴次级配置实时变价与 URL 编码生效"
  summary="打开穿戴选品浮窗 → 展开单款手表的次级配置浮层 → 切换材质/网络制式勾选，观察同行单价即时刷新并应用到主图。"
  :steps="m02Steps"
  tryQuery="?c=RU&i=wearable&g=week&cur=usd&pt=d&agg=avg"
/>

---

## 3. 选品浮窗（编辑工作区）：按档位二维对齐与自动对标浮窗

点击任意产品组卡片（或 **「+ 添加产品组」**）即可进入工作区：左侧为 **主品列**，右侧为按管理台「对比品牌顺序」排布的 **竞品品牌列**，且各列的美元价格档位线（`1000+`、`800~1000`…）严格跨列水平对齐。

<HotspotMap
  src="/media/shots/03-picker-workspace-benchmark.webp"
  alt="选品浮窗编辑工作区与自动对标竞品浮窗热点解剖"
  title="图 1-3 · 按档位工作区 & 首次切换主品自动弹出「对标竞品」浮窗"
  caption="说明：当用户在单组编辑态首次切换主品（且该主品在「对标表」有记录）时，底栏「加入对标(N)」上方会自动浮出紧凑对标清单；平时可悬停预览或一键幂等加入。"
  :spots="pickerWsSpots"
/>

<MotionDemo
  src="/media/demos/m03-picker-benchmark-flyout.mp4"
  poster="/media/demos/m03-picker-benchmark-flyout-poster.webp"
  title="M03 · 工作区切换主品 → 自动弹出对标浮窗 → 一键加入并应用"
  summary="演示在编辑产品组时切换华为新主品，系统自动弹出官方对标竞品小浮窗，一键加入后返回应用至主看板。"
  :steps="m03Steps"
  tryQuery="?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg"
/>

---

## 4. 本模块关键点击顺序契约

<OrderMatrix
  title="筛选条与选品浮窗的先后顺序铁律"
  :cases="pickerOrderCases"
/>

---

## 5. 极端场景与异常防御清单

<EdgeCaseTable :rows="pickerEdgeRows" />
