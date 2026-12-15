<script setup lang="ts">
const deployMermaid = `
flowchart LR
  subgraph Z["单层根目录 · 双引擎免安装万能包 (PriceLens-Server.zip)"]
    R1["内置 Windows x64 Python 3.11.9<br/>(python/ + PyMySQL + cryptography)"]
    R2["内置精简 MySQL 8.0.45 运行时<br/>(mysql-runtime/ + mysql-tools/)"]
    R3["12 张工作表 + 10 张洁净看板表<br/>+ raw-cleaner/ + 交接文档/"]
  end
  subgraph M["根目录 4 大纯 ASCII 启动入口 + advanced-modes/"]
    M1["启动PriceLens（CSV免数据库版）.bat<br/>零配置 CSV 硬链接秒级备份"]
    M2["启动PriceLens（MySQL数据库版）.bat<br/>自动建库导入 + Job 脱离看门狗 + 8321 冲突接管"]
    M3["开放Windows防火墙端口8321.bat<br/>首次管理员一键放行局域网共享"]
    M4["重建数据.bat<br/>严格列错位校验 (脏行隔离至 data/rejects/)"]
  end
  Z --> M1
  Z --> M2
  Z --> M3
  Z --> M4
`;

const opsRows = [
  {
    category: '无 Python / 无 MySQL',
    severity: '规则',
    trigger: '在未安装 Python、未安装 MySQL 且无外网的普通内网 Windows 办公电脑上部署',
    uiBehavior: '单层根目录解压后，直接双击「启动PriceLens（CSV免数据库版）.bat」或「启动PriceLens（MySQL数据库版）.bat」即可一键拉起并自动打开浏览器，全程零软件安装、零环境变量配置',
    dataRule: '包内同时内置官方 Windows x64 便携 Python 3.11.9（预置 PyMySQL + cryptography）与精简 MySQL 8.0.45 服务器组件（mysqld / mysql / mysqladmin）',
    recovery: '如需对接企业自有远程 MySQL 8.0+ 实例，复制并填写 `mysql-config.env` 即可直连外部数据库',
  },
  {
    category: 'Job 脱离看门狗与优雅停库',
    severity: 'P0',
    trigger: '管理员在 Windows 下运行「启动PriceLens（MySQL数据库版）.bat」后直接点右上角 `×` 强关黑框窗口',
    uiBehavior: '后台独立脱离当前控制台 Job Object 的看门狗守护进程自动侦测主服务退出，立即对内置 `mysqld` 执行安全刷盘与优雅停库，绝不残留僵尸 `mysqld.exe` 锁死数据文件或下次报 InnoDB 损坏',
    dataRule: '`bootstrap_mysql.py` 采用 Windows `CREATE_BREAKAWAY_FROM_JOB` / 独立无窗口看门狗轮询父进程存活句柄，兼顾防黑框误杀与干净回收',
    recovery: '也可随时双击 `mysql-tools/` 下的优雅停服脚本手动停库；若解压在 OneDrive/同步盘目录会被前置护栏友好拦截提示移至本地磁盘',
  },
  {
    category: '8321 端口占用与旧实例交互接管',
    severity: 'P0',
    trigger: '本机 8321 端口已被早期解压的另一个 PriceLens 目录实例或其他程序占用，用户双击新包启动脚本',
    uiBehavior: '`port_guard.py` 自动通过 `netstat + tasklist + PowerShell/wmic` 精确识别占用进程的 PID、进程名与旧部署目录路径：若识别为本机旧版 PriceLens 实例，直接在控制台给出清晰交互提示，支持一键安全停止旧实例并释放端口接管启动；若为非 PriceLens 第三方程序，明确报出进程信息防误杀',
    dataRule: 'Windows 启用 `SO_EXCLUSIVEADDRUSE` 严防双进程同绑同一端口出现幽灵旧页面抢答',
    recovery: '按启动窗口交互提示输入确认接管，或关闭占用端口的第三方程序后重试',
  },
  {
    category: '停服改 CSV 列错位拒收护栏',
    severity: 'P0',
    trigger: '运维停服手工用 Excel/文本编辑器直改 `data/tables/*.csv` 时误删逗号或换行导致列错位、缺关键列，随后双击「重建数据.bat」',
    uiBehavior: '离线校验器逐行严查列数对齐与核心主键/数值合法性：坏行绝不静默混入或冲垮打包，而是被精准拦截并输出带行号与原因的拒收文件至 **`data/rejects/`**，同时执行发布后一致性自检',
    dataRule: '`server.py --rebuild --also-publish` 严格校验 12 张工作表与 10 张发布表契约一致后才刷新 `data/latest-pack.json`',
    recovery: '打开 `data/rejects/` 查看具体错位行与原因，修复后重新双击「重建数据.bat」',
  },
  {
    category: 'CSV 性能防超时',
    severity: 'P0',
    trigger: '企业 Windows 电脑（启用实时杀毒扫描与磁盘加密）以 CSV 模式保存、批采或清空 11 万行价格表',
    uiBehavior: '不再出现 30 秒服务器超时报错：单次编辑展示明细或批量平滑采信顺滑完成，前后端长操作超时已统一放宽至 180 秒',
    dataRule: '① 同盘零拷贝硬链接备份（45MB 备份 <1ms）；② 写展示明细跳过冗余草稿重打包；③ 增量发布跳过未改动共享表 CSV（如 9.4 万行销量表）；④ 非权威缓存 latest-pack.json 取消阻塞 fsync',
    recovery: '数据规模进一步增长或多人高频并发写入时，直接双击切用同包内的「启动PriceLens（MySQL数据库版）.bat」或 `migrate_mysql.py` 平滑迁入 MySQL',
  },
  {
    category: 'HTTP 401 / 403 / 409 与防火墙',
    severity: 'P1',
    trigger: '访客越权访问管理页（403）、多人并发改同表（409）、或本机可开但局域网同事打不开 `http://<本机IP>:8321`',
    uiBehavior: '访客访问 `?p=config` 展示无权提示卡；并发冲突返回 409 提示刷新合并防静默覆盖；局域网不通系 Windows 防火墙默认拦截入站连接',
    dataRule: 'Cookie 按端口隔离 `pl_session_<port>`；写接口强制校验 `If-Match` 表版本；全部 `.bat` 采用纯 ASCII + CRLF 编码兼容任意中文路径',
    recovery: '右键以管理员身份运行一次根目录「开放Windows防火墙端口8321.bat」即可放行局域网访问',
  },
];
</script>

# 07 · 双引擎免安装部署、CSV 提速与运维手册

<SpecMeta
  module="单层双引擎 Windows 万能交付包 · Job 脱离看门狗 · 8321 端口交互识别 · CSV 列错位拒收与提速"
  roles="admin / 运维工程师 / 内网交付"
  surfaces="Windows (零安装 CSV + 内置 MySQL 8.0.45) / macOS / Linux"
  source="build_server_bundle.mjs · win_mysql_embed.mjs · port_guard.py · migrate_mysql.py · tables.py · dashboard_publish.py"
/>

## 1. 统一双引擎免安装 Windows 万能包架构（单层根目录）

面向企业内网「无 Python、无 MySQL、无外网、普通办公机或内网服务器即刻落地」诉求，交付物已统一收敛为 **单层根目录结构的双引擎万能包 `PriceLens-Server-<日期>.zip`**（同时支持构建物理隔离的分端包）：

<MermaidDiagram :code="deployMermaid" caption="单层根目录双引擎万能包：内置 Python 3.11.9 + 内置 MySQL 8.0.45 + 四大一键脚本" />

| 交付包 / 目录入口 | 目标机器前置要求 | 存储引擎 | 启动与运行特征 | 适用场景 |
|---|---|---|---|---|
| **`启动PriceLens（CSV免数据库版）.bat`**（万能包根入口 1） | **零要求**（免装 Python / 免装 MySQL / 免联网） | 本地 CSV（硬链接秒级备份 + 增量发布） | 局域网共享 `full` 双层模式（访客免密看图 + 管理员登录维护） | 单机快速评估、轻量日常维护与局域网看图共享 |
| **`启动PriceLens（MySQL数据库版）.bat`**（万能包根入口 2） | **零要求**（自动拉起包内精简 MySQL 8.0.45，或配 `mysql-config.env` 连远程库） | 内置 / 远程 MySQL 8.0+ | 首次自动建库导入 12 张工作表并发布 10 张看板表；配 **Job 脱离看门狗**优雅停库与 **8321 端口旧实例交互接管** | 正式生产常驻、多人并发编辑、大数据量事务级托管 |
| **`advanced-modes/`**（同包分角色脚本，CSV / MySQL 各一套） | 同上 | CSV / MySQL | 提供 `仅本机（127.0.0.1）`、`仅纯看板只读（dashboard，管理接口 404 物理隔离）`、`仅数据处理工具（8329 端口，强制管理员登录）` | 需要将只读业务看板节点与后台数据维护节点分端口或分机器隔离部署 |
| `PriceAgent-Dashboard` / `PriceAgent-DataTool` 独立分端包 | 同上 | CSV / MySQL | 构建期 Rollup 物理裁剪管理台或看板代码（`build_internal_split_bundles.mjs`） | 严苛网段物理拆分交付 |

---

## 2. 万能包单层根目录结构与四大核心安全护栏

解压 `PriceLens-Server-<日期>.zip` 后无多层嵌套文件夹，单层根目录即见清晰入口（随包内置 `raw-cleaner/` 离线清洗工具与 `交接文档/` IT 10 表结构方案 `.xlsx` 及内部 Agent 提示词）：

1. **单层 Zip 根目录 & 纯 ASCII 批处理防乱码**：全部 `.bat` 脚本严格经 `assertAllBatsPureAscii` 校验为纯 ASCII + `CRLF` 编码，内部统一以 `python -X utf8` 拉起服务端，彻底根治中文解压路径与 Windows GBK 控制台乱码闪退。
2. **内置 MySQL 8.0.45 + Job Breakaway 看门狗（防强关黑框损库）**：
   - 自动检测 `3307–3309` 可用内部端口并拦截网盘同步目录风险；
   - 启动时拉起脱离控制台 Job Object 的独立看门狗守护进程：即便用户直接点击 CMD 右上角 `×` 强关窗口，看门狗也能捕获父进程退出并引导 `mysqld` 安全刷盘停库。
3. **8321 端口占用精准探测与交互式引导（`port_guard.py`）**：
   - 启动前以 `SO_EXCLUSIVEADDRUSE` 严格探测 `8321` 端口；
   - 若发现端口被占用，自动解析占用进程的 PID、进程名与命令行工作目录：若系本机旧目录残留的 PriceLens 实例，交互提示一键安全停止旧实例并平滑接管；若系其他软件占用则清晰打印进程详情防误杀。
4. **严格 CSV 行级校验与 `data/rejects/` 隔离（`重建数据.bat`）**：
   - 停服直改 CSV 后双击 `重建数据.bat`（执行 `server.py --rebuild --also-publish`），逐行校验列数错位、必填主键与金额格式；
   - 任何错位或非法脏行均被拒收并单独导出至 `data/rejects/` 附明错误原因，绝不带病写入正式看板包，并在发布末尾自动执行双层一致性自检。

---

## 3. CSV 模式企业级性能与防超时五项优化

针对内网 Windows 办公机（开启 Defender 实时扫描 + BitLocker 磁盘加密）在 11.5 万行 CSV 下的高频维护场景，引擎层常驻 5 项硬优化：

1. **零拷贝硬链接备份（`tables.py · backup_tables`）**：同卷优先使用 `os.link(src, dst)` 创建备份（NTFS / APFS 原生支持、无需管理员权限），45 MB `价格主表.csv` 备份从数秒降至 **< 1 ms**；后续写盘严格走新 `.tmp` + `os.replace`，确保备份快照字节级不可变。
2. **跳过冗余草稿重打包（`store.py · apply / clear_table / commit_raw_to_display`）**：直接编辑 28 列 `看板价格表`（展示明细）或确认 Raw 写入展示明细时，不再无意义重打包未改动的 11.5 万行 `价格主表` 草稿包。
3. **增量发布跳过未改动共享表（`dashboard_publish.py · publish_to_csv_dir`）**：向 `data/dashboard/tables/` 同步时仅重写本次实际变动的 CSV，跳过 9.4 万行 `销量表.csv` 等未改动表的重复刷写。
4. **解除非权威缓存阻塞刷盘**：`latest-pack.json` 缓存副本改为 `fsync=False`，同时保持所有权威 `.csv` 表与 `publish-manifest.json` 严格 `fsync=True` 防掉电损坏。
5. **前后端 180 秒长超时对齐**：`server.py` 与前端 `adminApi.ts` 长写/批量采信/清空/恢复接口统一对齐 **180s（`SLOW_TIMEOUT_MS`）**。

---

## 4. 常见运维状态码与排障速查

<EdgeCaseTable :rows="opsRows" />
