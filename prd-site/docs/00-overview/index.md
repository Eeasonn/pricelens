<script setup lang="ts">
const archMermaid = `
flowchart LR
  Raw["公司原始全量表 (xlsx/csv)"] --> Cleaner["全量表智能清洗工作台"]
  Cleaner --> Work["工作层 · 12 张工作表<br/>含 版本 / 版本说明 / 采信 / 颜色 / 店铺"]
  Work --> Judge["价格明细裁决 & 维表维护"]
  Judge --> Work
  Work -. "preview=draft<br/>(管理员/维护员预检)" .-> DraftView["待发布预检视角 (黄色横幅)"]
  Work -->|"一键发布到看板<br/>按唯一看板单元收敛"| Clean["发布层 · 10 张洁净看板表<br/>看板价格表 28 列 (无版本/无颜色/无店铺)"]
  Clean --> Dash["正式价格走势看板<br/>(全员 /api/pack 只读热重载)"]
  Clean --> Zip["洁净数据包 (.zip)<br/>跨环境/离线迁移"]
`;

const persistRows = [
  {
    category: 'URL 分享可复现',
    severity: '规则',
    trigger: '国家 c、产业 i、粒度 g、币种 cur、平台 plat/shop/seller、时间窗 rs/re/ad、价格类型 pt、聚合 agg',
    uiBehavior: '地址栏实时同步，刷新 F5 与点击「分享」复制链接给同事均 100% 复现',
    dataRule: '写入 window.location.search（replaceState 不污染后退栈）并备份到 localStorage LPL3.filters',
    recovery: '切国家自动读取目标国 ScopeSnapshot 恢复平台与选品',
  },
  {
    category: 'URL 分享可复现',
    severity: '规则',
    trigger: '显示视图（产品组 / 品牌 view=columns / 摆位 lay=placement / 合并 view=merged）、多平台对比 sub=platforms',
    uiBehavior: '不仅同标签页 F5 保留，分享给同事也会直接落到完全相同的分析形态',
    dataRule: 'urlSync.ts 与 chartContent.tsx 双向同步，兼容老链接自动平滑降级',
    recovery: '旧下线路径 ?p=overview|alerts|volume|pricing 静默回落 dashboard',
  },
  {
    category: 'URL 分享可复现',
    severity: '规则',
    trigger: '主品列表 main=（含面板换位顺序）+ 自定义竞品、纯竞品组与穿戴/平板次级配置 gcfg=',
    uiBehavior: '换位 < >、手改竞品、勾选 titanium / LTE 次级配置后点「分享」，接收方看到一致曲线',
    dataRule: '保持 ?main= 向后兼容，非默认竞品/空主品/非默认 skuIds 紧凑编码进 ?gcfg=',
    recovery: '若分享的某 SKU 在目标环境已被删除，优雅回退该组默认代表配置',
  },
  {
    category: '仅会话保留',
    severity: '规则',
    trigger: '折线样式（阶梯|平滑）、缺周沿用、大促档期、促销权益、量、销毛率、时点摘要、Y 轴拉齐与范围限位、轴同步、隐图列表',
    uiBehavior: '同标签页 F5 刷新与在产品组/品牌/合并间切换保持一致；新标签页或分享链接按清爽默认态打开',
    dataRule: '存储于 sessionStorage（LPL3.view.dashboard.* / LPL3.view.columns.*），按页面作用域隔离',
    recovery: '关闭标签页即归默认，避免同事打开分享链接时被发送者的局部缩放/隐藏干扰',
  },
  {
    category: '仅内存态',
    severity: '规则',
    trigger: '图例单线隐藏/隔离 hiddenKeys、画布区间刷选框 brushRange / panelBrushes、纠错模式 fixMode',
    uiBehavior: '用于即时临时聚焦，F5 刷新后自动回到完整可见视图；切 RRP 或币种不会误清 hiddenKeys',
    dataRule: 'React 组件内存态，图例提供一键「全部显示」恢复',
    recovery: '按 Esc 逐层退出（纠错模式 → 区间框选），或点图例「全部显示」',
  },
  {
    category: '安全剥离项',
    severity: 'P0',
    trigger: '待发布预检参数 preview=draft',
    uiBehavior: '仅 admin / operator 在预检草稿时生效；点击「分享」时自动从复制链接中剥离并给出提示',
    dataRule: '防止把未发布草稿链接发给 viewer 触发 403 或历史栈污染；从管理台点「返回看板」自动清除',
    recovery: '预检视角顶部黄色横幅提供「退出预检，回正式看板」一键出口',
  },
];
</script>

# 00 · 产品总览与系统边界

<SpecMeta
  module="全局产品架构"
  roles="admin / operator / viewer"
  surfaces="full / dashboard / datatool / 静态只读"
  source="PRODUCT.md · pricelens/src/appSurface.ts · pricelens/server/dashboard_publish.py"
  tryQuery="?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg"
/>

## 1. 1.0 正式生效边界（严格口径）

**PriceAgent**（仓库内部名 `PriceLens`，所有用户可见界面统一称 **PriceAgent**）是面向海外终端品牌方的多国、多产业价格情报与竞品水位分析工作台。

- **当前 1.0 唯一生效的两大业务页面**：
  1. **价格走势看板（`dashboard`）**：顶部筛选条、产业与产品选品器、价格走势主图（产品组 / 品牌·趋势 / 品牌·摆位 / 合并 / 多平台对比）、价差与明细表、右侧时点摘要。
  2. **数据管理台（`config`）**：12 张工作表维护（价格明细裁决与表格、产品覆盖、竞品对标、对比品牌顺序、国家产业默认呈现、销量明细、大促档期、国家与基础表）、独立「原始全量表智能清洗」工作台、草稿预检与一键发布、备份恢复、账号与权限、访问运营。
- **3 处显式「2.0 功能」置灰入口（仅占位、不可点击）**：
  1. 页头右侧 **`问 PriceAgent`**（`2.0 功能`）；
  2. 页头右侧 **`预警`**（`2.0 功能`）；
  3. 看板二级页签 **`量价走势`**（`2.0 功能`）。
- **明确退役 / 归档范围**：旧「国家总览」首页（`overview`）、大盘走势、量价预测、定价推演、离线单文件（`PriceLens.html`）与独立 PriceAgent 网关均已下线；历史链接访问 `?p=overview|alerts|volume|pricing` 一律静默回落至 `dashboard`。

---

## 2. 统一双层数据架构全链路

为兼顾「日常多版本采集、人工采信与清洗」与「面向全员业务方的高性能、无颜色/无店铺干扰的洁净看板」，系统采用 **统一双层架构（工作层 12 表 + 发布层 10 张洁净表）**：

<MermaidDiagram :code="archMermaid" caption="PriceAgent 1.0 统一双层数据架构：工作层加工维护与发布层洁净消费彻底解耦" />

- **工作层（`data/tables/` 或 MySQL `pl_*`）**：承载 12 张工作表，其中 `价格主表`（33 列）保留 `版本`、`版本说明`、`采信`、`颜色`、`店铺` 字段，用于区分同周多版本采集、多店比价与人工裁决；另含运维专属的 `链接运营表` 与 `补采任务`。
- **发布层（`data/dashboard/` 或 MySQL `pl_dashboard_*`）**：管理员/维护员点击 **「发布到看板」** 时，按唯一看板单元 `周 × 国家编码 × 产业 × 平台 × 品牌 × 型号 × 配置1~4 × 有效次级配置（网络制式/材质）` 自动收敛为 **28 列「看板价格表」**（剔除 `版本 / 版本说明 / 采信 / 颜色 / 店铺`，保留 `采集日期` 与最终生效成交价/RRP），连同 9 张共享维表/销量表一并原子物化，正式看板通过 `/api/pack` 热重载生效。

---

## 3. 部署形态 × 角色权限全景矩阵

同一套源码同时支持 **4 种运行形态** 与 **3 级 RBAC 角色**，前端按钮显隐与后端接口鉴权保持严格双保险：

| 功能 / 入口 | 统一双层 `full` · `admin` | 统一双层 `full` · `operator` | 统一双层 `full` · `viewer` | 纯看板端 `dashboard`（任何角色） | 数据处理端 `datatool`（`admin`/`operator`） | GitHub Pages 静态只读版 |
|---|---|---|---|---|---|---|
| 价格走势看板（全部图表/筛选/导出） | 可用 | 可用 | 可用 | 可用 | 隐藏（直接进管理台） | 可用（内置冻结包） |
| 顶栏 `数据管理` / `返回看板` | 可见可写 | 可见可写 | 隐藏（接口 403） | 隐藏（接口 404 隔离） | 常驻管理台 | 可见但全量只读 |
| 顶栏 `发布到看板` / `待发布预检` | 可用 | 可用 | 隐藏 | 隐藏（构建期代码裁剪） | 可用（导出洁净包/直推） | 隐藏 |
| 看板右下角 `+ → 纠错模式` | 可用 | 可用 | 隐藏 | 隐藏（`hasAdminSurface=false`） | 无看板 | 隐藏（`canEditConfig=false`） |
| 价差明细 `去处理` 链接 | `去处理`（可改） | `去处理`（可改） | 隐藏 | 隐藏 | 无看板 | 改名 `查看明细`（只读） |
| 原始全量表智能清洗 / 12 表增删改 | 可用 | 可用 | 403 拒绝 | 404 物理隔离 | 可用 | 隐藏写按钮 |
| 备份恢复 / 账号权限 / 访问运营 | 可用 | 隐藏（403） | 隐藏（403） | 404 物理隔离 | `admin` 可用 / `operator` 403 | 隐藏（仅读表） |

> [!TIP]
> 在纯看板端（`VITE_APP_SURFACE=dashboard` 或 `server.py --mode dashboard`）下，Rollup 构建期会直接将 `ConfigEntry`、`PublishModalEntry`、`AdminChunksEntry` 替换为 `EmptySurface`，同时服务端对所有 `/api/tables/*`、`/api/publish/*`、`/api/backups/*` 返回 `404` 物理隔离。

---

## 4. 全站状态持久化与「分享」复现全景表

很多「点击顺序困惑」源于不清楚某个开关究竟存在 URL、会话还是内存里。下表给出全站唯一权威边界：

<EdgeCaseTable :rows="persistRows" />
