<script setup lang="ts">
const archMermaid = `
flowchart LR
  RawFull["原始全量表 (含 color_size)<br/>离线 tools/raw-cleaner + 内部 Agent"] -->|"输出标准 Raw (33列)<br/>或 展示明细 (28列)"| AdminGate["数据管理台 · 价格明细<br/>(拒绝原始全量表并给工具引导)"]
  AdminGate --> RawStage["Raw 清洗确认 (价格主表 33列)<br/>颜色连贯最平滑采信 · 历史单候选静默"]
  RawStage -->|"确认清洗并写入展示明细<br/>(upsert / replace + 一键撤销)"| DisplayStage["展示明细 (看板价格表 28列)<br/>默认 CRUD · 可改每页条数 · 清空全表"]
  AdminGate -->|"已是 28 列标准表直接导入"| DisplayStage
  DisplayStage -->|"保存即同步刷新正式发布层"| Clean["发布层 · 10 张洁净看板表<br/>(无版本 / 无采信 / 无颜色 / 无店铺)"]
  Clean --> Dash["正式价格走势看板<br/>(访客直通免登 + 管理员可切数据管理)"]
  Clean --> Zip["洁净数据包 (.zip)<br/>跨环境/离线迁移"]
`;

const persistRows = [
  {
    category: 'URL 分享可复现',
    severity: '规则',
    trigger: '国家 c、产业 i（6 产业全放开）、粒度 g、币种 cur、平台 plat/shop/seller、时间窗 rs/re/ad、价格类型 pt、聚合 agg',
    uiBehavior: '地址栏实时同步，刷新 F5 与点击「分享」复制链接给同事均 100% 复现',
    dataRule: '写入 window.location.search（replaceState 不污染后退栈）并备份到 localStorage LPL3.filters',
    recovery: '国家与产品为同级筛选器：切国家保留已选产品中在新国有数的部分，平台自动归位新国默认平台',
  },
  {
    category: 'URL 分享可复现',
    severity: '规则',
    trigger: '显示视图（产品组 / 品牌 view=columns / 摆位 lay=placement / 摆位双币 dc=1 / 合并 view=merged）、多平台对比 sub=platforms',
    uiBehavior: '不仅同标签页 F5 保留，分享给同事也会直接落到完全相同的分析形态与摆位双币口径',
    dataRule: 'urlSync.ts 与 chartContent.tsx 双向同步，兼容老链接自动平滑降级',
    recovery: '旧下线路径 ?p=overview|alerts|volume|pricing 静默回落 dashboard',
  },
  {
    category: 'URL 分享可复现',
    severity: '规则',
    trigger: '产品组列表 main=（含面板换位顺序）+ 组内自由多选/自定义组名/多规格/自定义竞品 gcfg=',
    uiBehavior: '换位 < >、组内改名、按对标拆组、多规格勾选后点「分享」，接收方看到完全一致的产品组与曲线',
    dataRule: '紧凑编码进 ?main= 与 ?gcfg=；穿戴/平板末层配置已扁平拼接进主配置串（无独立二级次级开关）',
    recovery: '若分享的某 SKU 在目标环境已被删除，自动裁剪失效项并保留剩余有效曲线',
  },
  {
    category: '仅会话保留',
    severity: '规则',
    trigger: '折线样式（阶梯|平滑）、缺周沿用（默认开启）、Y 轴同步（默认开启）、时间同步（含时间轨+悬停+框选同步，默认开启）、区间同步（刷选卡头临时开关）、大促档期、促销权益、量、销毛率、时点摘要、Y 轴范围限位、明细表布局（分页签|合并视图）与密度（精简|完整）、隐图列表',
    uiBehavior: '同标签页 F5 刷新与在产品组/品牌/合并间切换保持一致；新标签页或分享链接按清爽默认态打开',
    dataRule: '存储于 sessionStorage（LPL3.view.dashboard.* / LPL3.view.columns.*），按页面作用域隔离',
    recovery: '关闭标签页即归默认，避免同事打开分享链接时被发送者的局部缩放/隐藏干扰',
  },
  {
    category: '仅内存态',
    severity: '规则',
    trigger: '图例单线隐藏/隔离 hiddenKeys、画布双击固定单周 pinnedWeek、画布区间刷选框 brushRange / panelBrushes、区间卡指标（区间极差|区间涨跌）、纠错模式 fixMode',
    uiBehavior: '用于即时临时聚焦与定点查看，F5 刷新后自动回到完整可见视图；切 RRP 或币种不会误清 hiddenKeys',
    dataRule: 'React 组件内存态；区间卡与固定单周支持点击「×」或按 Esc 逐层清除',
    recovery: '按 Esc 逐层退出（浮层 → 纠错模式 → 区间框选/单周固定），或点图例「全部显示」',
  },
  {
    category: '安全剥离项',
    severity: 'P0',
    trigger: '待发布预检参数 preview=draft 与访客态访问 ?p=config',
    uiBehavior: '仅 admin / operator 在预检草稿时生效；点「分享」自动剥离 preview=draft；访客直达 ?p=config 时展示无权访问提示卡并提供「管理员登录」与「返回看板」出口',
    dataRule: '防止把未发布草稿链接发给普通访客触发 403；从管理台点「返回看板」自动清除 preview=draft',
    recovery: '预检视角顶部黄色横幅提供「退出预检，回正式看板」一键出口；访客顶栏点「管理员登录」一键切入',
  },
];
</script>

# 00 · 产品总览与系统边界

<SpecMeta
  module="全局产品架构"
  roles="访客（免密直通） / admin / operator / viewer"
  surfaces="full / dashboard / datatool / 静态只读"
  source="PRODUCT.md · pricelens/src/dataModel/scope.ts · pricelens/src/appSurface.ts · pricelens/server/dashboard_publish.py"
  tryQuery="?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg"
/>

## 1. 1.0 正式生效边界（2026-12-14 最新口径）

**PriceAgent**（仓库内部名 `PriceLens`，所有用户可见界面统一称 **PriceAgent**）是面向全球终端品牌方的多国、多产业价格情报与竞品水位分析工作台。

- **当前 1.0 唯一生效的两大业务页面**：
  1. **价格走势看板（`dashboard`）**：支持访客免密直通浏览。包含顶部筛选条（国家与产品同级，外置精简无冗余重置钮）、二维品牌×档位选品浮窗（拖拽换序）、统一工具行与四形态价格走势主图（产品组 / 品牌组 / 价格摆位双币 / 合并单图 + 多平台对比；顶部「Y 轴同步」、图例内合入「隐藏对比产品」）、统一底卡与内嵌促销权益、双击固定单周与区间量尺、右下角纯悬浮报告水银柱（不挤压主图横向空间）与「价差与明细」双视图宽表（分页签保留产品价差、合并视图去重隐价差、独立「美金 / 本币」双币开关、默认右滚最新周 + 3 行加粗完整 Offer）及右侧时点摘要。
  2. **数据管理台（`config`）**：仅面向 `admin / operator` 账号登录访问。收窄为接收**标准 Raw 价格表（33 列，含店铺/颜色）**或**展示明细表（28 列，直接对齐前端）**，提供默认「展示明细」CRUD（支持行内直录新品/新品牌/新国家/新平台保存时弹窗一键快捷建档）+「Raw 清洗确认」颜色连贯最平滑采信 + 全管理台批量操作 + 维表影响核对（品牌大小写与存储单位自动归一、系列下拉选择、0ms 本地批量暂存与原地改错）与 11 个管理分区。原始全量表（含 `color_size`）由独立离线工具 `tools/raw-cleaner/` 与内部 Agent 协同完成。
- **全量放开 6 大产业（取消任何功能层对 IoT / PC 的限制）**：
  - 筛选器与数据模型原生支持全部 6 个产业：**`手机` / `平板` / `穿戴` / `音频` / `IoT` / `PC`**（`INDUSTRY_ORDER = ['phone', 'tablet', 'wearable', 'audio', 'iot', 'pc']`）。
  - 按当前国家实际数据动态判定可用性：某国若存在 `IoT` 或 `PC` 价格数据则直接可选可看，若某国暂无该产业数据则仅在下拉中置灰标锁，不再做硬编码屏蔽。
- **3 处显式「2.0 功能」置灰入口（仅占位、不可点击）**：
  1. 页头右侧 **`问 PriceAgent`**（`2.0 功能`）；
  2. 页头右侧 **`预警`**（`2.0 功能`）；
  3. 看板二级页签 **`量价走势`**（`2.0 功能`）。
- **明确移除 / 退役范围**：
  - 移除旧「国家总览」首页（`overview`）、大盘走势、量价预测、定价推演、离线单文件 `PriceLens.html`；
  - 合并视图下自动隐藏「产品价差 / 价差基准」区块（分页签/单组视图下完整保留产品价差，且明细表自带独立「美金 / 本币」双币开关）；
  - 移除主图顶部冗余的「生命周期降幅」徽标与旧独立「次级配置」药丸（已扁平拼入末层配置）；
  - 移除首次登录强制改密拦截；
  - 移除管理台内嵌「原始全量表清洗工作台」页面（迁出至独立 `tools/raw-cleaner/` + 内部 Agent 提示词）。

---

## 2. 三层数据流转架构全链路

为兼顾「离线异构全量表清洗」「工作层多候选颜色连贯采信」与「全员业务访客秒级免登看板」三大诉求，系统采用清晰的三层职责边界：

<MermaidDiagram :code="archMermaid" caption="PriceAgent 1.0 三层数据边界：离线全量表拆解 → 平台内 Raw 平滑采信与展示明细 CRUD → 洁净看板层消费" />

1. **离线原始全量表清洗层（平台外：`tools/raw-cleaner/clean_cli.py` + 内部 Agent）**：将含中英双语表头与复合 `color_size` 的原始全量表拆解为 `配置1..4 / 网络制式 / 材质` 与保留 `颜色 / 店铺` 的标准 Raw 表（33 列），或由内部 Agent 直接按维特比颜色连贯脚本产出已采信 Raw 表与 28 列展示明细表。
2. **工作层与展示层（数据管理台内：`价格主表` 33 列 → `看板价格表` 28 列 + 9 张共享维表 + 2 张运维表）**：
   - 导入原始全量表到数据管理台会被自动识别拦截并给出独立工具与 Agent 提示词指引；
   - 导入标准 Raw（33 列）进入 **「Raw 清洗确认」**，执行一键最平滑（双向防骤降骤升 + 颜色连贯 + 店铺无差别）批量采信，确认后点 **「确认清洗并写入展示明细」** 收敛写入 28 列 `看板价格表`；
   - 也可直接导入或增删改查 28 列 **「展示明细」**，保存即原子同步正式看板层。
3. **发布层（`data/dashboard/` 或 MySQL `pl_dashboard_*`）**：严格 10 张洁净表（28 列 `看板价格表` 无版本/无采信/无颜色/无店铺 + 9 张共享表），正式看板通过 `/api/pack` 非阻塞热重载消费。

---

## 3. 部署形态 × 角色权限全景矩阵

同一套源码支持 **4 种运行形态** 与 **访客直通 + 3 级 RBAC 角色**，前端按钮显隐与后端接口鉴权双保险：

| 功能 / 入口 | 访客（免密直通） | `full` · `admin` | `full` · `operator` | `full` · `viewer` | 纯看板端 `dashboard` | 数据处理端 `datatool` | GitHub Pages 静态版 |
|---|---|---|---|---|---|---|---|
| 登录门行为 | 点「以访客身份直接访问」免密进入 | 账号密码进入（无首次强改密） | 账号密码进入 | 账号密码进入 | 访客直通 / 可选登录 | 必须管理员/维护员登录（隐藏访客按钮） | 无需登录直达看板 |
| 价格走势看板（6 产业全图表/筛选/导出） | 完整可用 | 完整可用 | 完整可用 | 完整可用 | 完整可用 | 隐藏（直接进管理台） | 完整可用（冻结包） |
| 顶栏右侧入口 | `管理员登录`（1 键跳回登录门） | `数据管理` + `发布到看板` + 账号 | `数据管理` + `发布到看板` + 账号 | 仅账号（隐藏管理入口） | 隐藏管理入口（接口 404） | 常驻管理台 + `发布到看板` | `查看数据`（全只读） |
| 看板右下角 `+ → 纠错模式` | 隐藏 | 可用 | 可用 | 隐藏 | 隐藏 | 无看板 | 隐藏 |
| 价格明细 `去处理` 链接 | 隐藏 | `去处理`（可改） | `去处理`（可改） | 隐藏 | 隐藏 | 无看板 | `查看明细`（只读） |
| 展示明细 CRUD / Raw 采信 / 维表维护 | 403 拒绝 | 可用 | 可用 | 403 拒绝 | 404 物理隔离 | 可用 | 只读浏览 |
| 备份恢复 / 账号权限 / 访问运营 | 403 拒绝 | 可用 | 隐藏（403） | 隐藏（403） | 404 物理隔离 | `admin` 可用 / `operator` 403 | 隐藏 |

> [!TIP]
> 在纯看板端（`VITE_APP_SURFACE=dashboard` 或 `server.py --mode dashboard`）下，Rollup 构建期直接裁剪所有管理台代码块，同时服务端对 `/api/tables/*`、`/api/publish/*`、`/api/price-adjudication/*`、`/api/backups/*` 全部返回 `404` 物理隔离。

---

## 4. 全站状态持久化与「分享」复现全景表

任何交互顺序问题的根源都在于「该状态存放在 URL、会话还是内存」。下表给出全站唯一权威边界：

<EdgeCaseTable :rows="persistRows" />
