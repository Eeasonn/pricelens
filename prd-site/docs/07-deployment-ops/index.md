<script setup lang="ts">
const deployMermaid = `
flowchart LR
  subgraph U["形态 A：统一双层单进程 (推荐多数团队)"]
    U1["PriceLens-Server(-MySQL)"] --> U2["同一服务 8321 端口<br/>按角色自动分流看板与管理台"]
  end
  subgraph S["形态 B：内网双端物理拆分 (高隔离要求)"]
    S1["PriceAgent-DataTool<br/>(仅运维网段 · 12 工作表)"] -->|"发布到看板 / 共享 MySQL 或发布目录"| S2["PriceAgent-Dashboard<br/>(业务全员 · 10 洁净表 · 管理接口 404)"]
  end
`;

const opsRows = [
  {
    category: 'HTTP 401',
    severity: 'P1',
    trigger: '会话 12 小时过期、管理员停用账号或跨进程重置了该用户密码',
    uiBehavior: '前端自动清空本地会话缓存并回到登录门，不残留在旧画面里',
    dataRule: '服务端按端口隔离 Cookie 名 pl_session_<port>，并校验账号 pwHash 与禁用态',
    recovery: '使用新口令重新登录即可',
  },
  {
    category: 'HTTP 403',
    severity: 'P1',
    trigger: 'viewer 越权调写接口，或双端 MySQL 部署下用户刚被降级角色',
    uiBehavior: '弹出无权限提示并立即后台触发 recheckServerSession() 同步最新角色隐藏管理入口',
    dataRule: '服务端三层 RBAC 硬拦截（admin / operator / viewer）',
    recovery: '联系管理员调整角色，或切换至对应账号',
  },
  {
    category: 'HTTP 409',
    severity: 'P1',
    trigger: '乐观锁 VersionConflict：提交保存/导入时底表已被他人更新',
    uiBehavior: '提示「数据已被他人更新」并附带服务端最新版本号 currentVersion',
    dataRule: '所有写操作携带工作表 If-Match 版本号，绝不用发布包 ETag 串域',
    recovery: '刷新表格或重跑清洗预览后重新提交',
  },
  {
    category: 'Windows 防火墙',
    severity: 'P1',
    trigger: '局域网同事打不开 http://<本机IP>:8321，本机却能打开',
    uiBehavior: '局域网浏览器长时间转圈或连接超时',
    dataRule: 'Windows 首次弹安全警报点「取消」会生成高优先级入站拦截规则',
    recovery: '右键以管理员身份运行包内「放行8321端口(仅首次管理员运行).bat」',
  },
  {
    category: 'MySQL 大表写入',
    severity: 'P1',
    trigger: '十万行级价格主表写入或发布期间，大量业务访客同时打开看板',
    uiBehavior: '访客读取 /api/pack 零卡顿，瞬间返回内存中的非阻塞发布快照',
    dataRule: 'Store._published_snap 读锁分离 + Auth 缓存热复用不阻塞在 MySqlStorage._lock',
    recovery: '无需人工干预；发布完成后 15 秒内看门狗横幅提示访客载入最新快照',
  },
  {
    category: '端口会话串台',
    severity: 'P2',
    trigger: '同一台电脑同时启动 8321（正式）与 8322（测试）或 DataTool + Dashboard 双端口',
    uiBehavior: '两端分别登录不同角色账号互不踢下线',
    dataRule: 'Cookie 名称按端口动态加后缀 pl_session_<port>',
    recovery: '直接并行使用即可',
  },
];
</script>

# 07 · 部署形态、CSV / MySQL 双模与运维排障手册

<SpecMeta
  module="部署架构与内网运维"
  roles="admin / 运维工程师"
  surfaces="Windows / macOS / Linux · CSV / MySQL"
  source="build_server_bundle.mjs · build_internal_split_bundles.mjs · migrate_mysql.py · import_offer_cli.py"
/>

## 1. 六套标准交付包选型矩阵

所有交付包均通过自动化烟测与 SHA-256 清单校验，Windows `.bat` 全量采用纯 ASCII + CRLF 编码（兼容所有中文 Windows CMD 代码页，零乱码报错）：

<MermaidDiagram :code="deployMermaid" caption="单进程统一双层 vs 双端物理拆分部署拓扑" />

| 交付包名称 | 存储引擎 | 启动模式 | 适用场景 | 核心特点 |
|---|---|---|---|---|
| `PriceLens-Server-<日期>.zip` | CSV（零外部数据库） | 同包三态（`full` / `dashboard` / `datatool`） | 单机/局域网最快上线（2 分钟部署） | 零第三方 Python 依赖，开箱含 12 工作表 + 10 洁净表，提供三种 `.bat` 启动脚本 |
| `PriceLens-Server-MySQL-<日期>.zip` | MySQL 8.0+ | 同包三态 | 正式内网数据库托管 | 内置 `Python 3.10–3.14 win_amd64` 全套离线 `wheels`（`PyMySQL` + `cryptography` + `cffi`），断网内网一键安装 |
| `PriceAgent-Dashboard-<日期>.zip` | CSV | 仅 `dashboard` | 面向全员业务方的纯只读看板节点 | 前端物理裁剪管理台代码，后端管理接口全部 404 |
| `PriceAgent-DataTool-<日期>.zip` | CSV | 仅 `datatool` | 仅数据运营电脑使用的清洗配置端 | 承载全量清洗、12 表维护、一键导出洁净包或直推看板目录 |
| `PriceAgent-Dashboard-MySQL-<日期>.zip` | MySQL 8.0+ | 仅 `dashboard` | 多节点共享 MySQL 库的纯看板端 | 共享 `pl_dashboard_*` 发布层与 `pl_accounts`，热重载响应 DataTool 发布 |
| `PriceAgent-DataTool-MySQL-<日期>.zip` | MySQL 8.0+ | 仅 `datatool` | 多人协同维护 MySQL 库的清洗配置端 | 直接写入 `pl_*` 工作表，点「发布到看板」原子更新 `pl_dashboard_*` |

---

## 2. Windows 首次部署 3 步标准流程

1. **准备 Python 环境**：安装 Python `3.10+`（勾选 `Add Python to PATH`）；若使用 MySQL 包，双击 `安装MySQL依赖(离线).bat` 自动从包内 `wheels/` 离线安装。
2. **首次防火墙放行（仅需一次）**：右键 **以管理员身份运行** 防火墙放行脚本，避免 Windows 安全中心拦截局域网 8321 端口。
3. **启动与首次改密**：
   - 双击 `启动PriceAgent(局域网共享).bat`（或按需启动纯看板/数据处理模式）；服务就绪后自动拉起默认浏览器。
   - **上线前必做安全动作**：首次用管理员账号登录后，立即进入 **「数据管理 → 账号与权限」** 修改全部默认初始账号密码，并按需停用不需要的演示账号。

---

## 3. CSV ↔ MySQL 双向迁移与命令行导入铁律

- **双向迁移脚本（`migrate_mysql.py`）**：
  - `csv-to-mysql` / `mysql-to-csv` 完整迁移 12 张工作表、运行态配置、账号与 **发布层（`data/dashboard/` ↔ `pl_dashboard_*` + `pl_dashboard_publish_meta`）**；带 `--force` 覆盖迁移且源端无发布层时，会自动清理目标端旧发布层，防止迁移后看板继续读到旧数据。
- **命令行导入脚本（`import_offer_cli.py`）**：
  - 以 `app_mode='datatool'` 模式打开仓库，确保只读 `预检`、`转换` 与不带 `--also-publish` 的 `导入` **绝不会**意外把未审核草稿自动发布到看板层；确认无误后显式传 `--also-publish` 或在 Web 端「发布到看板」。

---

## 4. 常见运维状态码与排障速查

<EdgeCaseTable :rows="opsRows" />
