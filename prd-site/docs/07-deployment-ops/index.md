<script setup lang="ts">
const deployMermaid = `
flowchart LR
  subgraph Z["零安装免配置交付包（内置 Python 3.11.9）"]
    Z1["PriceLens-Server.zip (CSV)<br/>解压即用 · 0 Python / 0 MySQL"]
    Z2["PriceLens-Server-MySQL.zip (MySQL)<br/>内置 pymysql + cryptography<br/>仅需填远程 MySQL 连接信息"]
  end
  subgraph M["同包三态按需启动"]
    M1["启动PriceAgent(局域网共享).bat<br/>统一双层 · 访客免登 + 管理员后台"]
    M2["启动纯看板模式.bat<br/>只读看板 · 管理接口 404 隔离"]
    M3["启动数据处理工具.bat<br/>仅管理台 · Raw采信与发布"]
  end
  Z1 --> M1
  Z1 --> M2
  Z1 --> M3
  Z2 --> M1
`;

const opsRows = [
  {
    category: '无 Python / 无 MySQL',
    severity: '规则',
    trigger: '在未安装 Python 也未安装 MySQL 的普通内网 Windows 办公电脑上部署',
    uiBehavior: 'CSV 免安装包解压后直接双击「启动PriceAgent(局域网共享).bat」即可在 5 秒内启动并自动打开浏览器，全程无需管理员装软件、无需配置环境变量',
    dataRule: '交付包内置官方 Windows x64 嵌入式 Python 3.11.9（runtime/python/ + 预配置 python311._pth）；若系统已有 Python 3.10+ 也可无缝兼容',
    recovery: '若希望外接独立 MySQL 服务器，使用 MySQL 免安装包（已预解包 pymysql/cryptography 进 runtime/python/Lib/site-packages），本机同样免装 Python 与 MySQL',
  },
  {
    category: 'CSV 性能防超时',
    severity: 'P0',
    trigger: '企业 Windows 电脑（启用实时杀毒扫描与磁盘加密）以 CSV 模式保存、批采或清空 11 万行价格表',
    uiBehavior: '不再出现 30 秒服务器超时报错：单次编辑展示明细或批量平滑采信顺滑完成，前后端长操作超时已统一放宽至 180 秒',
    dataRule: '① 同盘零拷贝硬链接备份（45MB 备份从数秒降至 <1ms）；② 写展示明细跳过冗余草稿重打包；③ 增量发布跳过未改动共享表 CSV（如 9.4 万行销量表）；④ 非权威缓存 latest-pack.json 取消阻塞 fsync',
    recovery: '若后续数据量继续增长至 50 万+ 行，可随时通过 migrate_mysql.py 一键平滑迁入 MySQL',
  },
  {
    category: 'HTTP 401 / 403',
    severity: 'P1',
    trigger: '访客态越权访问管理接口、会话 12 小时过期、或管理员重置密码/降级角色',
    uiBehavior: '访客访问 ?p=config 时展示无权访问提示卡并提供「管理员登录」与「返回看板」出口；已登录账号被降级或改密后将在下次 5 分钟定期复核、切回标签页或下次 API 请求时自动同步权限或退回登录门',
    dataRule: 'Cookie 按端口隔离 pl_session_<port>；后端三层 RBAC 硬校验',
    recovery: '点击顶栏「管理员登录」使用有效管理员账号登录',
  },
  {
    category: 'HTTP 409',
    severity: 'P1',
    trigger: '乐观锁 VersionConflict：多人同时保存同一张表',
    uiBehavior: '后提交方收到 409 明确提示「数据已被他人更新」，绝不静默覆盖他人改动',
    dataRule: '所有写接口携带 If-Match 表版本（与发布包 ETag 严格隔离）',
    recovery: '刷新表格后重新提交',
  },
  {
    category: 'Windows 防火墙',
    severity: 'P1',
    trigger: '本机 http://127.0.0.1:8321 可访问，但局域网同事打不开 http://<本机IP>:8321',
    uiBehavior: '局域网同事浏览器一直转圈超时',
    dataRule: 'Windows 首次弹防火墙告警误点取消会生成拦截规则',
    recovery: '右键以管理员身份运行包内「放行8321端口(仅首次管理员运行).bat」',
  },
  {
    category: '中文路径 / CMD 乱码',
    severity: 'P2',
    trigger: '把交付包解压到中文路径或在 GBK 代码页 Windows CMD 下双击 .bat',
    uiBehavior: '全套启动脚本零报错正常拉起服务并打开浏览器',
    dataRule: '全部 .bat 严格采用纯 ASCII + CRLF 编码，且通过 python -X utf8 启动服务端',
    recovery: '切勿在记事本中把 .bat 另存为带 BOM 的 UTF-8',
  },
];
</script>

# 07 · 落地免安装部署、CSV 提速与双模运维手册

<SpecMeta
  module="零安装 Windows 交付包 · CSV 性能优化 · MySQL 双模迁移与排障"
  roles="admin / 运维工程师 / 内网交付"
  surfaces="Windows (零安装) / macOS / Linux · CSV / MySQL"
  source="build_server_bundle.mjs · migrate_mysql.py · tables.py · dashboard_publish.py"
/>

## 1. 落地免安装交付包选型矩阵（兼容无 Python、无 MySQL 电脑）

面向内网交付场景，**两套主力交付包现已全部内置官方 Windows x64 嵌入式 Python 3.11.9（`runtime/python/`）**，解压即用，同时附带 `交接文档/`（IT 洁净 10 表结构方案 `.xlsx/.md` +《内部Agent价格采信与异常清洗提示词.md》+《内部Agent清洗与采信兜底提示词.md》）：

<MermaidDiagram :code="deployMermaid" caption="落地免安装交付包：单包内嵌 Python 3.11 运行时 + 同包三态按需启动" />

| 交付包名称 | 目标机器前置要求 | 存储引擎 | 启动模式 | 适用场景 |
|---|---|---|---|---|
| **`PriceLens-Server-<日期>.zip`**（首推零依赖版） | **零要求**（无需装 Python、无需装 MySQL、无需联网） | CSV（同盘硬链接秒级备份 + 增量发布） | 同包三态（`full` / `dashboard` / `datatool`） | 普通办公 Windows 电脑 1 分钟落地，支持访客直通看板 + 管理员后台维护 |
| **`PriceLens-Server-MySQL-<日期>.zip`** | 本机**无需装 Python 与 MySQL**（已预解包 `PyMySQL` + `cryptography` 进内嵌运行库）；仅需内网已有可用 MySQL 8.0+ 实例 | MySQL 8.0+ | 同包三态 | 正式内网数据库托管、多节点高并发共享 |
| `PriceAgent-Dashboard(-MySQL)-<日期>.zip` | 同上 | CSV / MySQL | 仅 `dashboard`（管理接口 404） | 面向全员业务方的独立物理隔离只读看板节点 |
| `PriceAgent-DataTool(-MySQL)-<日期>.zip` | 同上 | CSV / MySQL | 仅 `datatool`（必须管理员登录） | 仅数据运营网段使用的独立清洗采信与发布端 |

---

## 2. Windows 统一万能包（CSV 免数据库 + 内置 MySQL 8.0.45 双引擎合一）

1. **单层解压即启动（免装 Python / 免装 MySQL）**：仓库根目录发布的 `PriceLens-Server-20261214.zip` 采用扁平单层目录结构，内置 Windows 免安装 Python 3.11.9 与精简 MySQL 8.0.45 运行时，解压即见 4 个根入口：
   - **`启动PriceLens（CSV免数据库版）.bat`**：零依赖本地 CSV 模式，适合单机评估或轻量使用；
   - **`启动PriceLens（MySQL数据库版）.bat`**：自动初始化并拉起内置 MySQL 8.0.45（端口冲突自动顺延 3307–3309，同步盘护栏拦截，Job 强杀自动清理守护进程，同机 8321 旧实例交互识别引导），首次自动导入 12 张工作表并发布 10 张洁净看板表；
   - **`开放Windows防火墙端口8321.bat`**：仅首次以管理员身份运行一次，供同局域网同事通过 `http://<本机IP>:8321` 浏览看板或登录管理台协同编辑；
   - **`重建数据.bat`**：停服直改 CSV 后执行 `server.py --rebuild --also-publish`，内置列错位/关键列校验（拒收明细落盘 `data/rejects/`）与发布后一致性自检，并同步刷新 `data/latest-pack.json`。

---

## 3. CSV 模式企业级性能与防超时优化清单（2026-12-11）

针对内网 Windows 办公机（开启实时防病毒扫描 + BitLocker 加密）在 11.5 万行 CSV 下可能触发的写超时问题，系统已在引擎层落齐 5 项硬优化：

1. **零拷贝硬链接备份（`tables.py · backup_tables`）**：同卷优先使用 `os.link(src, dst)` 创建备份（NTFS / APFS 均原生支持、无需管理员权限），45 MB `价格主表.csv` 备份从数秒降至 **< 1 ms**；后续写盘严格走新 `.tmp` + `os.replace`，原备份 inode 字节级不可变，跨卷自动平滑退回 `shutil.copy2`。
2. **跳过冗余草稿重打包（`store.py · apply / clear_table / commit_raw_to_display`）**：直接编辑 28 列 `看板价格表`（展示明细）或确认 Raw 写入展示明细时，不再无意义重打包未改动的 11.5 万行 `价格主表` 草稿包，消除 50% CPU 重复开销。
3. **增量发布跳过未改动共享表（`dashboard_publish.py · publish_to_csv_dir`）**：向 `data/dashboard/tables/` 同步时仅重写本次实际变动的 CSV，跳过 9.4 万行 `销量表.csv` 及其余 8 张未改动维表的重复序列化与磁盘刷写。
4. **解除非权威缓存阻塞刷盘**：`latest-pack.json`（启动时按 CSV 重建的缓存副本）改为 `fsync=False`，同时保持所有权威 `.csv` 表与 `publish-manifest.json` 严格 `fsync=True` 防掉电损坏。
5. **前后端 180 秒长超时对齐**：`server.py` 连接超时由 60s 提至 **180s**，前端 `adminApi.ts` 对写盘、清空、恢复备份、平滑预览、批量采信与异常检查接口全部启用 **180s（`SLOW_TIMEOUT_MS`）**，彻底消除慢速企业磁盘假超时。

---

## 4. 常见运维状态码与排障速查

<EdgeCaseTable :rows="opsRows" />
