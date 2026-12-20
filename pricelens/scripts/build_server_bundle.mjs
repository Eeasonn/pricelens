// ============================================================
// 服务器统一万能部署包装配（6 合 1：CSV 免数据库 + 内置 MySQL 8.0 双引擎合一 + 落地免安装便携 Python 3.11 + 三层 RBAC + 内网异机管理）
// npm run server:bundle -- [--no-build] [--no-smoke] [--no-python] [--no-mysql-runtime] [--force]
// 产出唯一万能包 PriceLens-Server-<日期>/（与 .zip）
//   ├─ 启动PriceLens（CSV免数据库版）.bat   显式按钮 1：零配置直跑本地 CSV（内网共享，异机可看图、管理员异机可登录编辑）
//   ├─ 启动PriceLens（MySQL数据库版）.bat   显式按钮 2：内置 MySQL 8.0 零配置双击即用（首次自动初始化与导入，关窗优雅停库）
//   ├─ 开放Windows防火墙端口8321.bat        首次内网共享右键管理员运行一次
//   ├─ 重建数据.bat                         CSV 停服直改 data/tables/*.csv 后离线校验与发布
//   ├─ mysql-runtime/                       内置精简 Windows x64 MySQL 8.0 服务器组件（mysqld/mysql/mysqladmin + 依赖 DLL + share/english）
//   ├─ mysql-tools/                         MySQL 自动引导、优雅停服、初始化导入、状态查看、发布、导出备份、卸载运行时脚本
//   ├─ advanced-modes/                      仅本机（127.0.0.1）、仅纯看板只读（dashboard）、仅数据工具（8329）分角色启动脚本（CSV / MySQL 各一套）
//   ├─ python/ + libs/ + wheels/            内置 Windows 64 位免安装 Python 3.11 + PyMySQL + cryptography（无 Python / 无 MySQL / 无联网即用）
//   ├─ server.py / storage.py / store.py / dashboard_publish.py / migrate_mysql.py / schema.sql / mysql-config.env.example ...
//   ├─ web/                                 前端静态文件（按需异步拆包版）
//   ├─ data/tables/ + data/dashboard/       14 张工作表 + 预物化 10 张洁净看板表（看板价格字段跟随 tables.py）
//   └─ 使用说明.md / MySQL部署说明.md / 交接文档/ / raw-cleaner/ / VERSION.txt / SHA256SUMS.txt
// 账号文件 data/accounts.json 不随包：首次启动自动生成 6 个初始账号（见使用说明）。
// ============================================================
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASCII_BAT_HEADER, ASCII_SUBDIR_BAT_HEADER, CRLF, ERR_NO_PYTHON_FOOTER, PY_CHECK_LINES, assertAllBatsPureAscii, writeAsciiBat } from './win_bat_utils.mjs';
import { embedWindowsMysql } from './win_mysql_embed.mjs';
import { embedWindowsPython } from './win_python_embed.mjs';

const here = dirname(fileURLToPath(import.meta.url)); // pricelens/scripts
const pricelensRoot = resolve(here, '..'); // pricelens/
const repoRoot = resolve(pricelensRoot, '..'); // 仓库根
const serverDir = join(pricelensRoot, 'server');
const liveData = join(serverDir, 'data'); // 本机数据文件夹（现货 = 当前运行的数据与配置）
const noBuild = process.argv.includes('--no-build');
const noSmoke = process.argv.includes('--no-smoke');
const noPython = process.argv.includes('--no-python');
const embedPython = !noPython;
const noMysqlRuntime = process.argv.includes('--no-mysql-runtime');
const embedMysqlRuntime = !noMysqlRuntime;
const forceOverwrite = process.argv.includes('--force');

const die = (msg) => {
  console.error(`[server-bundle] ${msg}`);
  process.exit(1);
};
const mbOf = (path) => Math.round((statSync(path).size / 1024 / 1024) * 10) / 10;

const viteJs = join(pricelensRoot, 'node_modules', 'vite', 'bin', 'vite.js');
if (!noBuild) {
  console.log('[server-bundle] 重建服务器前端（VITE_SERVER_BUNDLE=1 → dist-server，剥离静态工作层种子数据）…');
  const run = spawnSync(process.execPath, [viteJs, 'build'], {
    cwd: pricelensRoot,
    env: { ...process.env, VITE_SERVER_BUNDLE: '1', VITE_APP_SURFACE: 'full' },
    stdio: 'inherit',
  });
  if (run.status !== 0) die('build 失败，中止装配');
} else {
  console.log('[server-bundle] --no-build：直接使用现有 dist-server/');
}

const distDir = join(pricelensRoot, 'dist-server');
if (!existsSync(join(distDir, 'index.html'))) die('缺少 dist-server/index.html（请去掉 --no-build 重新构建）');

const today = new Date();
const ymd = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`;
const outDir = join(repoRoot, 'PriceLens-Server', `PriceLens-Server-${ymd}`);
const dataDir = join(outDir, 'data');

// F-73：删除输出目录前检查是否已有运行时数据（accounts.json / backups/ / agent-providers.json），避免静默清空已使用目录
if (!forceOverwrite && (existsSync(join(dataDir, 'accounts.json')) || existsSync(join(dataDir, 'backups')) || existsSync(join(dataDir, 'agent-providers.json')))) {
  die(`输出目录已存在运行时数据（data/accounts.json、data/backups/ 或 data/agent-providers.json）：${outDir}\n请先备份或更换输出目录；如确认覆盖请显式传入 --force。`);
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });

// ---- 服务器本体 + 前端 ----
// server/*.py 运行模块全量拷贝（排除 test_*.py；包含 analytics.py 等新增模块，避免漏依赖）
const serverPy = readdirSync(serverDir)
  .filter((n) => n.endsWith('.py') && !n.startsWith('test_'))
  .sort();
for (const f of serverPy) copyFileSync(join(serverDir, f), join(outDir, f));
const rawCleanerSrc = join(repoRoot, 'tools', 'raw-cleaner');
if (existsSync(rawCleanerSrc)) {
  const cleanerFiles = ['AGENT_PROMPT.md', 'README.md', 'clean_cli.py', 'iso_countries.py', 'raw_cleaner.py'];
  mkdirSync(join(outDir, 'raw-cleaner'), { recursive: true });
  for (const file of cleanerFiles) copyFileSync(join(rawCleanerSrc, file), join(outDir, 'raw-cleaner', file));
}
const embedExtSrc = join(pricelensRoot, 'embed-helper-extension');
if (existsSync(embedExtSrc)) {
  cpSync(embedExtSrc, join(outDir, 'embed-helper-extension'), { recursive: true });
}
cpSync(distDir, join(outDir, 'web'), { recursive: true });
for (const assetName of readdirSync(join(outDir, 'web', 'assets'))) {
  if (!assetName.endsWith('.js')) continue;
  const assetPath = join(outDir, 'web', 'assets', assetName);
  const szMb = statSync(assetPath).size / 1024 / 1024;
  if (szMb > 4.0) {
    die(`安全检查失败：服务器静态资源 ${assetName} 体积异常（${szMb.toFixed(2)} MB > 4 MB），疑似混入静态工作层数据包`);
  }
}

// 保留时间顺序，避免仅复制文件便触发「离线更新价格主表」检测。
const copyLiveFile = (src, dst) => cpSync(src, dst, { preserveTimestamps: true });
// ---- 工作表以 server/tables.py 为准，缺少的工作表只生成表头。 ----
const liveTables = join(liveData, 'tables');
const { tableColumns, priceColumns, excludedPriceColumns } = JSON.parse(
  execFileSync(
    'python3',
    [
      '-X',
      'utf8',
      '-c',
      'import json, sys; sys.path.insert(0, sys.argv[1]); from tables import TABLES, DASHBOARD_PRICE_COLUMNS, DASHBOARD_EXCLUDED_PRICE_COLS; print(json.dumps(dict(tableColumns={k: v["columns"] for k, v in TABLES.items()}, priceColumns=DASHBOARD_PRICE_COLUMNS, excludedPriceColumns=DASHBOARD_EXCLUDED_PRICE_COLS), ensure_ascii=False))',
      serverDir,
    ],
    { encoding: 'utf8' },
  ),
);
const TABLE_NAMES = Object.keys(tableColumns);
mkdirSync(join(dataDir, 'tables'), { recursive: true });
const emptyCreated = [];
for (const t of TABLE_NAMES) {
  const src = join(liveTables, `${t}.csv`);
  const dst = join(dataDir, 'tables', `${t}.csv`);
  if (existsSync(src)) {
    copyLiveFile(src, dst);
  } else {
    // 缺表时写仅含 UTF-8 BOM 表头的空表，避免例如尚未生成「补采任务.csv」的机器无法装配
    writeFileSync(dst, `\uFEFF${tableColumns[t].join(',')}\n`, 'utf8');
    emptyCreated.push(t);
  }
}
if (emptyCreated.length) {
  console.warn(`[server-bundle] 本机缺表，已按 TABLES 列定义写入空表头：${emptyCreated.join('、')}`);
}
const liveDashPriceCsv = join(liveTables, '看板价格表.csv');
if (existsSync(liveDashPriceCsv)) {
  copyLiveFile(liveDashPriceCsv, join(dataDir, 'tables', '看板价格表.csv'));
  console.log('[server-bundle] 已保留工作层直维表：data/tables/看板价格表.csv');
}
const RUNTIME_CONFIG_JSONS = ['spec-governance.json', 'clean-config.json', 'manual-display-locks.json', 'raw-aliases.json', 'ops-platforms.json', 'link-catalog.json'];
const copiedConfigs = [];
for (const cfgName of RUNTIME_CONFIG_JSONS) {
  const cfgSrc = join(liveData, cfgName);
  if (existsSync(cfgSrc)) {
    copyLiveFile(cfgSrc, join(dataDir, cfgName));
    copiedConfigs.push(cfgName);
  }
}
// 回传按原记录、周次和国家定位。仅带入规范收据，不打包本机账号、审阅稿或操作日志。
const resultsRoot = join(liveData, 'collection-results');
if (existsSync(resultsRoot)) {
  for (const week of readdirSync(resultsRoot).filter((x) => /^\d{4}W\d{2}$/.test(x))) {
    const folder = join(resultsRoot, week);
    for (const name of readdirSync(folder).filter((x) => /^[A-Z]{2}\.json$/.test(x))) {
      const dest = join(dataDir, 'collection-results', week);
      mkdirSync(dest, { recursive: true });
      copyFileSync(join(folder, name), join(dest, name));
    }
  }
}
if (copiedConfigs.length) {
  console.log(`[server-bundle] 已同步工作层治理与运行配置：${copiedConfigs.join('、')}`);
}

// ---- 包内验证打包（产出 latest-pack.json 落盘副本，并提取精确表行数）----
const cleanBundleEnv = (extra = {}) => {
  const env = { ...process.env, ...extra };
  delete env.PRICLENS_RANDOM_INIT_PASSWORD;
  env.PRICLENS_HOST = '127.0.0.1';
  env.PRICLENS_DATA_DIR = dataDir;
  return env;
};
console.log('[server-bundle] 包内打包（server.py --rebuild）…');
const rb = spawnSync('python3', ['-X', 'utf8', 'server.py', '--rebuild'], { cwd: outDir, env: cleanBundleEnv(), stdio: 'inherit' });
if (rb.status !== 0) die('包内打包失败');
const latestPackPath = join(dataDir, 'latest-pack.json');
if (!existsSync(latestPackPath)) die('包内打包后缺 data/latest-pack.json');
const packCounts = JSON.parse(readFileSync(latestPackPath, 'utf8'))?.meta?.counts || {};
const inventory = {
  tables: TABLE_NAMES.map((t) => `${t} ${typeof packCounts[t] === 'number' ? packCounts[t] : 0} 行`),
};
console.log(`[server-bundle] data/tables ← 本机现货：${inventory.tables.join(' · ')}`);
// 账号与统计日志不随包，首次启动时在部署机生成。
rmSync(join(dataDir, 'accounts.json'), { force: true });
rmSync(join(dataDir, 'analytics-events.jsonl'), { force: true });
rmSync(join(dataDir, 'agent-providers.json'), { force: true });
rmSync(join(dataDir, 'server.pid'), { force: true });

// ---- 预物化洁净看板发布层（data/dashboard：10 张表，含看板价格表 + latest-pack.json）----
const dashDir = join(dataDir, 'dashboard');
console.log('[server-bundle] 预物化洁净看板层（data/dashboard · 10 张表）…');
const pubInit = spawnSync(
  'python3',
  ['-X', 'utf8', 'migrate_mysql.py', 'publish-dashboard', '--from-csv', 'data', '--target-dir', 'data/dashboard', '--operator', 'bundle-build'],
  { cwd: outDir, env: cleanBundleEnv(), stdio: 'inherit' },
);
if (pubInit.status !== 0) die('预物化 data/dashboard 失败');
const dashPriceCsv = join(dashDir, 'tables', '看板价格表.csv');
const dashManifestPath = join(dashDir, 'publish-manifest.json');
const dashPackPath = join(dashDir, 'latest-pack.json');
if (!existsSync(dashPriceCsv) || !existsSync(dashManifestPath) || !existsSync(dashPackPath)) {
  die('预物化后缺 data/dashboard 必需产物（看板价格表.csv / publish-manifest.json / latest-pack.json）');
}
const dashFirstLine = readFileSync(dashPriceCsv, 'utf8').split(/\r?\n/, 1)[0].replace(/^\uFEFF/, '');
const dashCols = dashFirstLine.split(',').map((s) => s.trim()).filter(Boolean);
const requiredPriceColumns = ['行ID', '采集日期', '配置1', '配置2', '配置3', '配置4', '配置5', 'SKU', '店铺'];
if (JSON.stringify(dashCols) !== JSON.stringify(priceColumns)
  || requiredPriceColumns.some((c) => !dashCols.includes(c))
  || excludedPriceColumns.some((c) => dashCols.includes(c))) {
  die(`看板价格表.csv 列口径校验失败：实有 ${dashCols.length} 列 [${dashCols.join(', ')}]`);
}
const dashManifest = JSON.parse(readFileSync(dashManifestPath, 'utf8'));
console.log(
  `[server-bundle] data/dashboard ← ${dashCols.length} 列洁净看板：${dashManifest.dashboardPriceRows} 行（工作底表 ${dashManifest.workPriceRows} 行 · 收口 ${dashManifest.collapsedVersions} 条）`,
);

// ---- 统一内置 MySQL 支持（schema.sql + libs/pymysql + win_amd64 离线 wheels + mysql-config.env.example）----
// 默认不创建 mysql-config.env；根目录提供两个明确启动按钮（CSV免数据库版 vs MySQL数据库版），点哪个强制跑哪个。
{
  const ddlRes = spawnSync('python3', ['-X', 'utf8', 'migrate_mysql.py', 'export-ddl', '--database', 'pricelens', '-o', 'schema.sql'], {
    cwd: outDir,
    stdio: 'inherit',
  });
  if (ddlRes.status !== 0) die('导出 schema.sql 失败');

  const libsDir = join(outDir, 'libs');
  const wheelsDir = join(outDir, 'wheels');
  mkdirSync(libsDir, { recursive: true });
  mkdirSync(wheelsDir, { recursive: true });
  const tmpDl = mkdtempSync(join(tmpdir(), 'pl-mysql-whl-'));
  try {
    const dlPure = spawnSync('python3', ['-m', 'pip', 'download', '--dest', tmpDl, '--no-deps', 'PyMySQL'], { stdio: 'inherit' });
    if (dlPure.status === 0) {
      const whl = readdirSync(tmpDl).find((n) => n.endsWith('.whl'));
      if (whl) {
        execFileSync('python3', [
          '-X',
          'utf8',
          '-c',
          'import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1]) as zf:\n  zf.extractall(sys.argv[2])',
          join(tmpDl, whl),
          libsDir,
        ]);
      }
    }
    if (!existsSync(join(libsDir, 'pymysql', '__init__.py'))) {
      const pyPath = execFileSync('python3', ['-X', 'utf8', '-c', 'import os, pymysql; print(os.path.dirname(pymysql.__file__))'], { encoding: 'utf8' }).trim();
      if (existsSync(pyPath)) cpSync(pyPath, join(libsDir, 'pymysql'), { recursive: true });
    }
    if (!existsSync(join(libsDir, 'pymysql', '__init__.py'))) die('无法在统一部署包中嵌入 PyMySQL（libs/pymysql 缺失）');
  } finally {
    rmSync(tmpDl, { recursive: true, force: true });
  }

  console.log('[server-bundle] 嵌入 win_amd64 MySQL 离线 wheels（Python 3.10–3.14 · PyMySQL + cryptography）…');
  let wheelOkVersions = 0;
  for (const pyVerTarget of ['3.10', '3.11', '3.12', '3.13', '3.14']) {
    const dlWin = spawnSync(
      'python3',
      ['-m', 'pip', 'download', '--dest', wheelsDir, '--platform', 'win_amd64', '--python-version', pyVerTarget, '--only-binary=:all:', 'PyMySQL', 'cryptography'],
      { stdio: 'inherit' },
    );
    if (dlWin.status === 0) wheelOkVersions++;
  }
  if (wheelOkVersions === 0) {
    console.warn('[server-bundle] win_amd64 cryptography 轮子下载未完全成功，请确保目标库启用 SSL / mysql_native_password 或联网安装 cryptography');
  }
  writeFileSync(join(outDir, 'requirements-mysql.txt'), ['PyMySQL>=1.1.0', 'cryptography>=42.0.0', ''].join('\n'), 'utf8');

  writeFileSync(
    join(outDir, 'mysql-config.env.example'),
    [
      '# PriceLens 外部 MySQL 连接配置文件模板（可选）',
      '# 说明：若直接双击「启动PriceLens（MySQL数据库版）.bat」，会自动启用包内内置 MySQL 8.0 并自动生成 mysql-config.env，无需手工填写本文件。',
      '# 仅当您要连接公司独立 MySQL 服务器（或自定义账号/远程主机）时，才需要：',
      '#   1. 将本文件复制并重命名为：mysql-config.env',
      '#   2. 修改下方的连接信息（注释必须单独占一行，不要把 # 注释写在同一行末尾，以免密码含 # 时被截断）',
      '#   3. 直接双击「启动PriceLens（MySQL数据库版）.bat」（或运行 mysql-tools\\1-初始化并导入MySQL.bat）',
      '',
      'PRICLENS_STORAGE=mysql',
      'PRICLENS_MYSQL_HOST=127.0.0.1',
      'PRICLENS_MYSQL_PORT=3306',
      'PRICLENS_MYSQL_USER=pricelens',
      'PRICLENS_MYSQL_PASSWORD=PleaseChangeMe!',
      'PRICLENS_MYSQL_DATABASE=pricelens',
      'PRICLENS_MYSQL_CHARSET=utf8mb4',
      'PRICLENS_MYSQL_SSL=0',
      '',
      '# 或者改用单行 URL（若使用 PRICLENS_DB_URL，则优先生效；密码中的 @ : # / 等特殊字符须 URL 编码）：',
      '# PRICLENS_DB_URL=mysql://pricelens:PleaseChangeMe!@127.0.0.1:3306/pricelens?charset=utf8mb4',
      '',
      '# 内置 MySQL InnoDB 容量参数（可选；仅对包内内置 MySQL 生效；请改此处，切勿手改每次启动自动覆盖的 my.ini）：',
      '# PRICLENS_MYSQL_BUFFER_POOL_SIZE=512M',
      '# PRICLENS_MYSQL_REDO_LOG_CAPACITY=2G',
      '',
      'PRICLENS_PORT=8321',
      '',
    ].join('\r\n'),
    'utf8',
  );
}

// ---- 内置 Windows 64 位落地免安装便携 Python 3.11（默认开启，并统一预挂载 libs/pymysql + cryptography）----
let embeddedPy = null;
if (embedPython) {
  embeddedPy = embedWindowsPython({
    outDir,
    repoRoot,
    libsDir: join(outDir, 'libs'),
    withMysqlDeps: true,
    logPrefix: '[server-bundle]',
  });
} else {
  console.log('[server-bundle] --no-python：跳过内置便携 Python（目标机需已安装 Python 3.10+）');
}

// ---- 内置 Windows 64 位精简 MySQL 8.0 运行时（默认开启，mysql-runtime/ 零下载零安装）----
let embeddedMysql = null;
if (embedMysqlRuntime) {
  embeddedMysql = embedWindowsMysql({
    outDir,
    repoRoot,
    logPrefix: '[server-bundle]',
  });
} else {
  console.log('[server-bundle] --no-mysql-runtime：跳过内置 MySQL 运行时（目标机需自备 MySQL 5.7+/8.0+）');
}

// ---- 数据编辑说明（P2-6：显式带 UTF-8 BOM，确保 Windows 与各类编辑器统一识别为 UTF-8，不回落 GBK） ----
writeFileSync(
  join(dataDir, '数据编辑说明.txt'),
  '\uFEFF' + CRLF([
    '本文件夹是服务器的数据。日常维护请用应用里的「数据管理」（需要管理员或数据维护员登录）：',
    '查看 / 改单元格 / 导出模板 / 导入 / 备份恢复 / 数据质量与维表核对都在那里完成，保存即生效。',
    '',
    `【${TABLE_NAMES.length} 张表 · tables/】`,
    '  价格主表.csv   工作层价格表：周 × 版本 × 国家 × 平台 × 品牌 × 型号 × 配置1-5 与历史次要配置一行',
    '  销量表.csv / 对标表.csv / 大促表.csv / 档位阶梯.csv / 时间匹配.csv',
    '  产品树.csv / 链接运营表.csv / 国家默认平台.csv / 国家产业默认呈现.csv / 对比品牌配置.csv / 补采任务.csv',
    '  每张表首列「行ID」由系统分配，不要手改。',
    '  采前清单在运营台维护。同一国家、渠道和产品的五项配置相同，只能有一个现行链接。',
    '  产品树以传播名作为产品名称，原型号继续关联历史价格和销量。',
    '  服务器停机时可直接替换/编辑这些 csv（UTF-8 或 GBK 均可，推荐 UTF-8），改完先运行上一级「重建数据.bat」',
    '  （自动校验字段错位与关键列、折叠生成 data/dashboard/ 洁净看板层并刷新 latest-pack.json），再重启服务器即可在正式看板看到新数据。',
    '  若 data/tables/看板价格表.csv 存在，视为用户直接维护的展示明细单真源，重建时不会用价格主表覆盖它。',
    '',
    '【系统文件 · 不要手编】',
    '  latest-pack.json        最近一次打包的落盘副本（--rebuild 同步刷新；服务器启动时仍从 tables/*.csv 现打进内存）',
    '  dashboard/              已发布的 10 张洁净看板表 + publish-manifest.json（含 effectiveSalesRows 有效销量行与 tableCounts.销量表 原始销量行口径说明）',
    '  rejects/                离线改表或重建时被拒收的列错位/关键列非法行明细（UTF-8 CSV，管理台也可直接查看与下载）',
    '  accounts.json           账号与角色（密码只存加盐哈希）；首次启动自动生成，请在应用内管理',
    '  analytics-events.jsonl  访问运营与操作日志（JSONL，自动滚动保留）',
    '  backups/                每次写入前的自动备份（管理员可在数据管理台一键恢复）',
    '  clean-log.csv           数据清洁检查的处理记录',
  ]),
  'utf8',
);

// ---- Windows 启动 / 防火墙 / 重建 / 依赖 脚本（100% 纯 ASCII .bat + UTF-8 _launcher_ui.py 中文控制台输出） ----
// F-70：服务器就绪后再打开浏览器——后台起一个轻量 Python 探测循环（每 1 秒测 /api/ping，上限 60 秒）
const openBrowserScript = [
  'import os, sys, time, urllib.request, webbrowser',
  'default_port = sys.argv[1] if len(sys.argv) > 1 else "8321"',
  'p = (os.environ.get("PRICLENS_PORT") or os.environ.get("PRICELENS_PORT") or "").strip()',
  'if not p and "--use-env-file" in sys.argv and os.path.isfile("mysql-config.env"):',
  '    try:',
  '        import storage',
  '        vals = storage.load_env_file("mysql-config.env", override=False)',
  '        p = (vals.get("PRICLENS_PORT") or vals.get("PRICELENS_PORT") or "").strip()',
  '    except Exception:',
  '        pass',
  'p = p or default_port',
  'probe = f"http://127.0.0.1:{p}"',
  'u = f"http://127.0.0.1:{p}"',
  'opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))',
  'ready = False',
  'for _ in range(60):',
  '    time.sleep(1)',
  '    try:',
  '        with opener.open(probe + "/api/ping", timeout=2) as resp:',
  '            if resp.status == 200:',
  '                ready = True',
  '                break',
  '    except Exception:',
  '        pass',
  'if ready:',
  '    webbrowser.open(u)',
  'else:',
  '    print(f"[提示] 等待服务器就绪超时，请手动打开 {u}")',
  '',
].join('\n');
writeFileSync(join(outDir, '_open_browser_when_ready.py'), openBrowserScript, 'utf8');

const launcherUiMessages = {
  banner_lan: [
    '============================================================',
    '  PriceLens 内网服务器 · 【CSV 本地免数据库模式】（局域网共享 0.0.0.0:{port}）',
    '  1. 服务器就绪后，本机浏览器会自动打开 http://localhost:{port}',
    '  2. 请把下方显示的 http://192.168.x.x:{port} 发给同内网同事：',
    '     · 访客可查看只读看板。首次安装请管理员妥善保管下方随机口令。',
    '     · 管理员/数据维护员在其他电脑用账号密码登录即可异机导入、编辑与发布数据',
    '  3. 若同事打不开，请右键「以管理员身份运行」一次：开放Windows防火墙端口8321.bat',
    '  4. 若弹出「Windows 安全中心警报」，请点「允许访问」；点「取消」会被记成拦截，同事连不上',
    '  5. 使用期间请保持本窗口开启，关闭窗口即停止服务',
    '============================================================',
    '',
  ].join('\n'),
  banner_local: [
    '============================================================',
    '  PriceLens 服务器 · 【CSV 本地免数据库模式】（仅本机 127.0.0.1:{port}）',
    '  只有当前电脑可以访问；需要给同内网同事看图或异机管理时请改用根目录「启动PriceLens（CSV免数据库版）.bat」',
    '============================================================',
    '',
  ].join('\n'),
  banner_datatool: [
    '============================================================',
    '  PriceLens 仅数据处理工具 · 【CSV 模式】（127.0.0.1:{port}）',
    '  · 专注展示明细 CRUD、Raw 候选清洗确认与「发布到看板」（写往 data\\dashboard）',
    '============================================================',
    '',
  ].join('\n'),
  banner_dashboard: [
    '============================================================',
    '  PriceLens 仅纯看板服务 · 【CSV 只读洁净层】（端口 {port}）',
    '  · 仅挂载 data\\dashboard 10 张洁净看板表，无配置工具与任何写接口',
    '============================================================',
    '',
  ].join('\n'),
  banner_mysql_lan: [
    '============================================================',
    '  PriceLens 内网服务器 · 【MySQL 数据库模式（内置免装）】（局域网共享 0.0.0.0:{port}）',
    '  1. 已自动完成内置 MySQL 启动（或复用本机 3306 MySQL）与数据初始化',
    '  2. 服务器就绪后，本机浏览器会自动打开 http://localhost:{port}',
    '  3. 请把下方显示的 http://192.168.x.x:{port} 发给同内网同事：',
    '     · 访客可查看只读看板。首次安装请管理员妥善保管下方随机口令。',
    '     · 管理员/数据维护员在其他电脑用账号密码登录即可异机导入、编辑与发布数据',
    '  4. 使用期间请保持本窗口开启；关闭窗口或按 Ctrl+C 会自动优雅停止内置 MySQL',
    '============================================================',
    '',
  ].join('\n'),
  banner_mysql_local: [
    '============================================================',
    '  PriceLens 服务器 · 【MySQL 数据库模式（内置免装）】（仅本机 127.0.0.1:{port}）',
    '  · 关闭本窗口会自动优雅停止内置 MySQL（若复用外部 MySQL 则不关停）',
    '============================================================',
    '',
  ].join('\n'),
  banner_mysql_datatool: [
    '============================================================',
    '  PriceLens 仅数据处理工具 · 【MySQL 模式（内置免装）】（127.0.0.1:{port}）',
    '  · 专注展示明细 CRUD、Raw 候选清洗确认与「发布到看板」',
    '============================================================',
    '',
  ].join('\n'),
  banner_mysql_dashboard: [
    '============================================================',
    '  PriceLens 仅纯看板服务 · 【MySQL 只读洁净层（内置免装）】（端口 {port}）',
    '  · 只读已发布的 pl_dashboard_* 10 张洁净看板表，无任何写与管理入口',
    '============================================================',
    '',
  ].join('\n'),
  missing_env: [
    '[!] 未找到根目录下的 mysql-config.env 配置文件！',
    '    · 若使用包内内置 MySQL：请直接双击根目录「启动PriceLens（MySQL数据库版）.bat」，将自动初始化并生成配置；',
    '    · 若连接外部独立 MySQL：请先将 mysql-config.env.example 复制为 mysql-config.env 并填写连接信息。',
  ].join('\n'),
  mysql_init_start: '正在引导内置 MySQL（或复用本机已有 MySQL）、建表、导入 data/ 下的 14 张工作表并同步物化 10 张洁净看板表…',
  mysql_init_fail: '\n[!] 初始化或导入失败，请检查上方错误信息（若目标库已有数据且确认覆盖，可手动加 --force 执行）。',
  mysql_init_ok: '\n[OK] MySQL 就绪、工作表导入与洁净看板发布完成！现在可以双击根目录「启动PriceLens（MySQL数据库版）.bat」。',
  mysql_pub_start: '正在从 MySQL 工作表（pl_*）物化并发布 10 张洁净看板表（pl_dashboard_*）…',
  mysql_export_start: '正在从 MySQL 导出 14 张业务表与运行配置到 data_export_from_mysql\\ …',
  mysql_deps_info: '说明：包内已自带 libs\\pymysql（纯 Python 驱动）。若目标 MySQL 8.0+ 使用 caching_sha2_password 且未开 SSL，需要安装 cryptography 扩展。',
  mysql_deps_missing: '[!] 缺少 wheels\\ 目录，请使用 pip install -r requirements-mysql.txt 在线安装。',
  rebuild_busy: '[!] 检测到 PriceLens 服务器正在运行（端口 {port}）：请在「数据管理」里改数据（保存即生效）；要直接改 csv 请先关掉服务器再操作。',
  rebuild_start: '正在按 data/tables 的 {table_count} 张表校验、重新打包并同步刷新 data/dashboard（约 10 秒，请勿关闭窗口）…',
  rebuild_fail: '\n[!] 重建失败，请检查上方错误信息。',
  rebuild_ok: '\n重建完成（已同步更新 latest-pack.json 与 data/dashboard 洁净看板层）。重启服务器并刷新浏览器即可看到新数据。',
};
const launcherUiScript = [
  'import json, os, socket, sys',
  `MESSAGES = json.loads(${JSON.stringify(JSON.stringify(launcherUiMessages))})`,
  'key = sys.argv[1] if len(sys.argv) > 1 else ""',
  'default_port = sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith("--") else "8321"',
  'port = (os.environ.get("PRICLENS_PORT") or os.environ.get("PRICELENS_PORT") or "").strip()',
  'if not port and "--use-env-file" in sys.argv and os.path.isfile("mysql-config.env"):',
  '    try:',
  '        import storage',
  '        vals = storage.load_env_file("mysql-config.env", override=False)',
  '        port = (vals.get("PRICLENS_PORT") or vals.get("PRICELENS_PORT") or "").strip()',
  '    except Exception:',
  '        pass',
  'port = port or default_port',
  'if key == "check_rebuild_busy":',
  '    busy = False',
  '    if os.path.isfile(os.path.join("data", "server.pid")):',
  '        try:',
  '            import server as _srv',
  '            with open(os.path.join("data", "server.pid"), encoding="utf-8") as f:',
  '                info = json.load(f)',
  '            if int(info.get("pid") or 0) and _srv._pid_alive(int(info["pid"])):',
  '                busy = True',
  '                port = str(info.get("port") or port)',
  '        except Exception:',
  '            pass',
  '    if not busy:',
  '        try:',
  '            with socket.create_connection(("127.0.0.1", int(port)), timeout=0.4):',
  '                busy = True',
  '        except Exception:',
  '            pass',
  '    if busy:',
  `        print(MESSAGES["rebuild_busy"].format(port=port, table_count=${TABLE_NAMES.length}))`,
  '        sys.exit(2)',
  '    sys.exit(0)',
  'msg = MESSAGES.get(key, "")',
  'if msg:',
  `    print(msg.format(port=port, table_count=${TABLE_NAMES.length}))`,
  '',
].join('\n');
writeFileSync(join(outDir, '_launcher_ui.py'), launcherUiScript, 'utf8');

// 强制走 CSV 引擎：即使同目录存在 mysql-config.env 或系统残留环境变量，点 CSV 按钮也 100% 跑本地 CSV
const forceCsvEnvLines = [
  'set "PRICLENS_RANDOM_INIT_PASSWORD=1"',
  'set "PRICLENS_STORAGE=csv"',
  'set "PRICELENS_STORAGE=csv"',
  'set "PRICLENS_DB_URL="',
  'set "PRICELENS_DB_URL="',
  'set "PRICLENS_MYSQL_HOST="',
  'set "PRICELENS_MYSQL_HOST="',
];
// 强制走 MySQL 引擎：配合 --env-file mysql-config.env
const forceMysqlEnvLines = [
  'set "PRICLENS_RANDOM_INIT_PASSWORD=1"',
  'set "PRICLENS_STORAGE=mysql"',
  'set "PRICELENS_STORAGE=mysql"',
];

const mysqlToolsDir = join(outDir, 'mysql-tools');
const advancedModesDir = join(outDir, 'advanced-modes');
mkdirSync(mysqlToolsDir, { recursive: true });
mkdirSync(advancedModesDir, { recursive: true });

// 内置 MySQL 零配置引导脚本：mysql-tools/bootstrap_mysql.py
const bootstrapSrc = join(serverDir, 'mysql_tools', 'bootstrap_mysql.py');
if (!existsSync(bootstrapSrc)) die(`缺少内置 MySQL 引导脚本：${bootstrapSrc}`);
copyFileSync(bootstrapSrc, join(mysqlToolsDir, 'bootstrap_mysql.py'));

// ---- 根目录显式双启动按钮（方式二：双击哪个就强制跑哪个，绝不混淆）----
writeAsciiBat(join(outDir, '启动PriceLens（CSV免数据库版）.bat'), [
  ...ASCII_BAT_HEADER,
  ...PY_CHECK_LINES,
  ...forceCsvEnvLines,
  'set "PRICLENS_HOST=0.0.0.0"',
  'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
  'if not defined PRICLENS_PORT set "PRICLENS_PORT=8321"',
  '%PY_CMD% -X utf8 _launcher_ui.py banner_lan 8321',
  'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py 8321',
  '%PY_CMD% -X utf8 server.py --lan',
  'pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

writeAsciiBat(join(outDir, '启动PriceLens（MySQL数据库版）.bat'), [
  ...ASCII_BAT_HEADER,
  ...PY_CHECK_LINES,
  ...forceMysqlEnvLines,
  'set "PRICLENS_HOST=0.0.0.0"',
  'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
  '%PY_CMD% -X utf8 mysql-tools\\bootstrap_mysql.py run --banner banner_mysql_lan --default-port 8321 --open-browser -- --lan --env-file mysql-config.env',
  'if errorlevel 1 pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

// ---- mysql-tools/：内置 MySQL 启停、首次初始化、状态核查、发布、导出备份、离线依赖与卸载 ----
writeAsciiBat(join(mysqlToolsDir, '0-停止MySQL.bat'), [
  ...ASCII_SUBDIR_BAT_HEADER,
  ...PY_CHECK_LINES,
  '%PY_CMD% -X utf8 mysql-tools\\bootstrap_mysql.py stop',
  'pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

writeAsciiBat(join(mysqlToolsDir, '1-初始化并导入MySQL.bat'), [
  ...ASCII_SUBDIR_BAT_HEADER,
  ...PY_CHECK_LINES,
  ...forceMysqlEnvLines,
  '%PY_CMD% -X utf8 _launcher_ui.py mysql_init_start',
  '%PY_CMD% -X utf8 mysql-tools\\bootstrap_mysql.py ensure --data-dir data --env-file mysql-config.env',
  'if errorlevel 1 (',
  '  %PY_CMD% -X utf8 _launcher_ui.py mysql_init_fail',
  '  pause',
  '  exit /b 1',
  ')',
  '%PY_CMD% -X utf8 _launcher_ui.py mysql_init_ok',
  'pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

writeAsciiBat(join(mysqlToolsDir, '2-查看MySQL数据状态.bat'), [
  ...ASCII_SUBDIR_BAT_HEADER,
  ...PY_CHECK_LINES,
  ...forceMysqlEnvLines,
  '%PY_CMD% -X utf8 mysql-tools\\bootstrap_mysql.py ensure --no-import --env-file mysql-config.env',
  'if errorlevel 1 (',
  '  pause',
  '  exit /b 1',
  ')',
  '%PY_CMD% -X utf8 migrate_mysql.py status --env-file mysql-config.env',
  'pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

writeAsciiBat(join(mysqlToolsDir, '3-一键发布洁净看板到MySQL.bat'), [
  ...ASCII_SUBDIR_BAT_HEADER,
  ...PY_CHECK_LINES,
  ...forceMysqlEnvLines,
  '%PY_CMD% -X utf8 mysql-tools\\bootstrap_mysql.py ensure --no-import --env-file mysql-config.env',
  'if errorlevel 1 (',
  '  pause',
  '  exit /b 1',
  ')',
  '%PY_CMD% -X utf8 _launcher_ui.py mysql_pub_start',
  '%PY_CMD% -X utf8 migrate_mysql.py publish-dashboard --env-file mysql-config.env --operator cli',
  'pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

writeAsciiBat(join(mysqlToolsDir, '4-从MySQL导出CSV备份.bat'), [
  ...ASCII_SUBDIR_BAT_HEADER,
  ...PY_CHECK_LINES,
  ...forceMysqlEnvLines,
  '%PY_CMD% -X utf8 mysql-tools\\bootstrap_mysql.py ensure --no-import --env-file mysql-config.env',
  'if errorlevel 1 (',
  '  pause',
  '  exit /b 1',
  ')',
  '%PY_CMD% -X utf8 _launcher_ui.py mysql_export_start',
  '%PY_CMD% -X utf8 migrate_mysql.py mysql-to-csv --data-dir data_export_from_mysql --env-file mysql-config.env --force',
  'pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

writeAsciiBat(join(mysqlToolsDir, '5-安装MySQL离线依赖（仅系统Python需运行）.bat'), [
  ...ASCII_SUBDIR_BAT_HEADER,
  ...PY_CHECK_LINES,
  '%PY_CMD% -X utf8 _launcher_ui.py mysql_deps_info',
  'if exist "%CD%\\wheels" (',
  '  %PY_CMD% -m pip install --no-index --find-links "%CD%\\wheels" -r "%CD%\\requirements-mysql.txt"',
  ') else (',
  '  %PY_CMD% -X utf8 _launcher_ui.py mysql_deps_missing',
  ')',
  'pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

writeAsciiBat(join(mysqlToolsDir, '9-卸载MySQL运行时.bat'), [
  ...ASCII_SUBDIR_BAT_HEADER,
  ...PY_CHECK_LINES,
  '%PY_CMD% -X utf8 mysql-tools\\bootstrap_mysql.py uninstall --env-file mysql-config.env',
  'pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

// ---- advanced-modes/：仅本机访问 / 仅纯只读看板 / 仅数据配置工具（CSV 与 MySQL 各一套）----
writeAsciiBat(join(advancedModesDir, '启动PriceLens（CSV-仅本机）.bat'), [
  ...ASCII_SUBDIR_BAT_HEADER,
  ...PY_CHECK_LINES,
  ...forceCsvEnvLines,
  'set "PRICLENS_HOST=127.0.0.1"',
  'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
  'if not defined PRICLENS_PORT set "PRICLENS_PORT=8321"',
  '%PY_CMD% -X utf8 _launcher_ui.py banner_local 8321',
  'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py 8321',
  '%PY_CMD% -X utf8 server.py',
  'pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

writeAsciiBat(join(advancedModesDir, '启动PriceLens（MySQL-仅本机）.bat'), [
  ...ASCII_SUBDIR_BAT_HEADER,
  ...PY_CHECK_LINES,
  ...forceMysqlEnvLines,
  'set "PRICLENS_HOST=127.0.0.1"',
  'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
  '%PY_CMD% -X utf8 mysql-tools\\bootstrap_mysql.py run --banner banner_mysql_local --default-port 8321 --open-browser -- --env-file mysql-config.env',
  'if errorlevel 1 pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

writeAsciiBat(join(advancedModesDir, '仅启动纯看板服务（CSV只读）.bat'), [
  ...ASCII_SUBDIR_BAT_HEADER,
  ...PY_CHECK_LINES,
  ...forceCsvEnvLines,
  'set "PRICLENS_HOST=0.0.0.0"',
  'if not defined PRICLENS_PORT set "PRICLENS_PORT=8321"',
  '%PY_CMD% -X utf8 _launcher_ui.py banner_dashboard 8321',
  'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py 8321',
  '%PY_CMD% -X utf8 server.py --mode dashboard --lan --dashboard-data-dir "%CD%\\data\\dashboard"',
  'pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

writeAsciiBat(join(advancedModesDir, '仅启动纯看板服务（MySQL只读）.bat'), [
  ...ASCII_SUBDIR_BAT_HEADER,
  ...PY_CHECK_LINES,
  ...forceMysqlEnvLines,
  'set "PRICLENS_HOST=0.0.0.0"',
  '%PY_CMD% -X utf8 mysql-tools\\bootstrap_mysql.py run --banner banner_mysql_dashboard --default-port 8321 --open-browser -- --mode dashboard --lan --env-file mysql-config.env',
  'if errorlevel 1 pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

writeAsciiBat(join(advancedModesDir, '仅启动数据处理工具（CSV-8329端口）.bat'), [
  ...ASCII_SUBDIR_BAT_HEADER,
  ...PY_CHECK_LINES,
  ...forceCsvEnvLines,
  'set "PRICLENS_HOST=127.0.0.1"',
  'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
  'if not defined PRICLENS_PORT set "PRICLENS_PORT=8329"',
  '%PY_CMD% -X utf8 _launcher_ui.py banner_datatool 8329',
  'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py 8329',
  '%PY_CMD% -X utf8 server.py --mode datatool --dashboard-data-dir "%CD%\\data\\dashboard"',
  'pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

writeAsciiBat(join(advancedModesDir, '仅启动数据处理工具（MySQL-8329端口）.bat'), [
  ...ASCII_SUBDIR_BAT_HEADER,
  ...PY_CHECK_LINES,
  ...forceMysqlEnvLines,
  'set "PRICLENS_HOST=127.0.0.1"',
  'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
  'if not defined PRICLENS_PORT set "PRICLENS_PORT=8329"',
  '%PY_CMD% -X utf8 mysql-tools\\bootstrap_mysql.py run --banner banner_mysql_datatool --default-port 8329 --open-browser -- --mode datatool --env-file mysql-config.env',
  'if errorlevel 1 pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

// F-72 现状说明（暂不改动，待 Eason 定）：
// 当前 profile=any 会对域 / 专用 / 公用（含咖啡馆、机场等公共 Wi-Fi）全部放行 TCP 8321，
// 存在明文 HTTP 暴露风险；但收紧到 profile=private,domain 会挡住使用公共 Wi-Fi 的同事，
// 故保持现状，后续由 Eason 拍板是否收紧（下面给 python.exe 补的那条规则同此口径）。
//
// 2026-12-04 补：程序第一次对外监听时，Windows 会弹「Windows 安全中心警报」问是否放行该程序；
// 保持纯 ASCII，确保未装 Python 前也能右键管理员顺利执行。
writeAsciiBat(join(outDir, '开放Windows防火墙端口8321.bat'), [
  ...ASCII_BAT_HEADER,
  'net session >nul 2>&1',
  'if errorlevel 1 (',
  '  echo [ERROR] Administrator privileges are required to configure Windows Firewall.',
  '  echo         Right-click this file and select "Run as administrator".',
  '  pause',
  '  exit /b 1',
  ')',
  'echo Configuring Windows Defender Firewall inbound rules [PriceLens 8321 / TCP 8321]...',
  'netsh advfirewall firewall delete rule name="PriceLens 8321" >nul 2>&1',
  'netsh advfirewall firewall add rule name="PriceLens 8321" dir=in action=allow protocol=TCP localport=8321 profile=any',
  'if errorlevel 1 (',
  '  echo [ERROR] Failed to add firewall rule. Please check security policy or allow TCP 8321 manually.',
  '  pause',
  '  exit /b 1',
  ')',
  'echo.',
  'echo [OK] Inbound TCP 8321 allowed [Rule: PriceLens 8321].',
  'echo.',
  'echo Adding inbound allowance for local Python executables [Rule: PriceLens Python 8321]...',
  'netsh advfirewall firewall delete rule name="PriceLens Python 8321" >nul 2>&1',
  'set /a PYN=0',
  'if exist "%~dp0python\\python.exe" netsh advfirewall firewall add rule name="PriceLens Python 8321" dir=in action=allow protocol=TCP localport=8321 profile=any program="%~dp0python\\python.exe" >nul 2>&1',
  'if exist "%~dp0python\\python.exe" set /a PYN+=1',
  'for /f "delims=" %%P in (\'where python 2^>nul\') do (',
  '  echo "%%~P" | findstr /I "WindowsApps" >nul',
  '  if errorlevel 1 (',
  '    netsh advfirewall firewall add rule name="PriceLens Python 8321" dir=in action=allow protocol=TCP localport=8321 profile=any program="%%~P" >nul 2>&1',
  '    set /a PYN+=1',
  '  )',
  ')',
  'for /d %%D in ("%LocalAppData%\\Programs\\Python\\Python3*" "%ProgramFiles%\\Python3*" "%SystemDrive%\\Python3*") do (',
  '  if exist "%%~D\\python.exe" (',
  '    netsh advfirewall firewall add rule name="PriceLens Python 8321" dir=in action=allow protocol=TCP localport=8321 profile=any program="%%~D\\python.exe" >nul 2>&1',
  '    set /a PYN+=1',
  '  )',
  ')',
  'if "%PYN%"=="0" echo [INFO] No python.exe found yet. Install Python 3.10+ then run this script as administrator again.',
  'echo.',
  'echo [OK] Firewall setup completed. If Windows Security Alert pops up on first launch, click "Allow access".',
  'pause',
  '',
]);

writeAsciiBat(join(outDir, '重建数据.bat'), [
  ...ASCII_BAT_HEADER,
  ...PY_CHECK_LINES,
  ...forceCsvEnvLines,
  'if not defined PRICLENS_PORT set "PRICLENS_PORT=8321"',
  '%PY_CMD% -X utf8 _launcher_ui.py check_rebuild_busy 8321',
  'if errorlevel 1 (',
  '  pause',
  '  exit /b 2',
  ')',
  '%PY_CMD% -X utf8 _launcher_ui.py rebuild_start 8321',
  '%PY_CMD% -X utf8 server.py --rebuild --also-publish',
  'if errorlevel 1 (',
  '  %PY_CMD% -X utf8 _launcher_ui.py rebuild_fail',
  '  pause',
  '  exit /b 1',
  ')',
  '%PY_CMD% -X utf8 _launcher_ui.py rebuild_ok',
  'pause',
  'goto :eof',
  ...ERR_NO_PYTHON_FOOTER,
  '',
]);

// ---- 冒烟：从包里起一次服务器（独立端口），验证接口、数据、前端 ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url, timeoutMs, headers = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers });
    return { status: res.status, json: res.ok ? await res.json() : null };
  } finally {
    clearTimeout(t);
  }
}
async function postJson(url, timeoutMs, bodyObj, headers = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(bodyObj),
    });
    return { status: res.status, json: res.ok ? await res.json() : null };
  } finally {
    clearTimeout(t);
  }
}
async function smokeTest() {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const smokeRoot = mkdtempSync(join(tmpdir(), 'pl-server-smoke-'));
    const tmpDataDir = join(smokeRoot, 'data');
    cpSync(dataDir, tmpDataDir, { recursive: true, preserveTimestamps: true });
    const port = 20000 + Math.floor(Math.random() * 20000);
    const child = spawn('python3', ['-X', 'utf8', 'server.py', '--data-dir', tmpDataDir], {
      cwd: outDir,
      env: cleanBundleEnv({ PRICLENS_PORT: String(port), PRICLENS_DATA_DIR: tmpDataDir }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    child.stdout.on('data', (d) => { log += d; });
    child.stderr.on('data', (d) => { log += d; });
    const exited = new Promise((r) => child.on('exit', r));
    let ping = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 30000 && child.exitCode === null && !ping) {
      await sleep(400);
      try {
        const r = await getJson(`http://127.0.0.1:${port}/api/ping`, 3000);
        if (r.status === 200 && r.json?.ok) ping = r.json;
      } catch { /* 未就绪，继续等 */ }
    }
    if (!ping) {
      if (child.exitCode === null) child.kill();
      await exited;
      rmSync(smokeRoot, { recursive: true, force: true });
      if (/端口 .* 已被占用/.test(log)) {
        console.warn(`[server-bundle] 冒烟端口 ${port} 被占用，换端口重试`);
        continue;
      }
      die(`包内服务器起不来：\n${log.slice(-1500)}`);
    }
    // 无论成功、断言失败还是中途抛错，都必须关掉冒烟用的服务器并清理独立临时数据副本（finally）
    try {
      const pack401 = await fetch(`http://127.0.0.1:${port}/api/pack`).then((r) => r.status).catch(() => 0);
      // 访客直接访问冒烟（2026-12-10）：POST /api/auth/guest → 200，可读看板 pack，但管理表与改密全拦 403
      const guestRes = await fetch(`http://127.0.0.1:${port}/api/auth/guest`, { method: 'POST' });
      const guestCookie = (guestRes.headers.get('set-cookie') || '').split(';', 1)[0];
      const guestPackStatus = guestCookie
        ? await fetch(`http://127.0.0.1:${port}/api/pack`, { headers: { Cookie: guestCookie } }).then((r) => r.status).catch(() => 0)
        : 0;
      const guestTablesStatus = guestCookie
        ? await fetch(`http://127.0.0.1:${port}/api/tables`, { headers: { Cookie: guestCookie } }).then((r) => r.status).catch(() => 0)
        : 0;
      const guestChpwdStatus = guestCookie
        ? await fetch(`http://127.0.0.1:${port}/api/auth/change-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
            body: JSON.stringify({ oldPassword: '123', newPassword: 'newpassword123' }),
          }).then((r) => r.status).catch(() => 0)
        : 0;
      const loginRes = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'viewer', password: '123' + '456' }),
      });
      const cookie = (loginRes.headers.get('set-cookie') || '').split(';', 1)[0];
      const pack = cookie ? await getJson(`http://127.0.0.1:${port}/api/pack`, 30000, { Cookie: cookie }) : { status: 0, json: null };
      const viewerDraftStatus = cookie
        ? await fetch(`http://127.0.0.1:${port}/api/pack?scope=draft`, { headers: { Cookie: cookie } }).then((r) => r.status).catch(() => 0)
        : 0;
      const front = await fetch(`http://127.0.0.1:${port}/`).then(async (r) => ({ status: r.status, text: await r.text() })).catch(() => ({ status: 0, text: '' }));
      const entrySrc = /<script\b[^>]*\bsrc="([^"]+)"/.exec(front.text)?.[1] || '';
      const entry = entrySrc
        ? await fetch(new URL(entrySrc, `http://127.0.0.1:${port}/`)).then(async (r) => {
            await r.arrayBuffer();
            return { status: r.status, type: r.headers.get('content-type') || '' };
          }).catch(() => ({ status: 0, type: '' }))
        : { status: 0, type: '' };
      const tables401 = await fetch(`http://127.0.0.1:${port}/api/tables`).then((r) => r.status).catch(() => 0);
      const users401 = await fetch(`http://127.0.0.1:${port}/api/users`).then((r) => r.status).catch(() => 0);
      // 验证 ETag / tablesVersion 一致性 + admin 草稿包 + 发布闸门
      const adminLogin = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: '123' }),
      });
      const adminCookie = (adminLogin.headers.get('set-cookie') || '').split(';', 1)[0];
      let tablesEtag = '';
      let tablesVer = '';
      let serverInfoVer = '';
      let draftRes = { status: 0, json: null };
      let pubStatusRes = { status: 0, json: null };
      let pubPostRes = { status: 0, json: null };
      if (adminCookie) {
        const tRes = await fetch(`http://127.0.0.1:${port}/api/tables`, { headers: { Cookie: adminCookie } });
        tablesEtag = (tRes.headers.get('etag') || '').replace(/^"|"$/g, '');
        const tJson = tRes.ok ? await tRes.json() : null;
        tablesVer = tJson?.tablesVersion || '';
        const iRes = await fetch(`http://127.0.0.1:${port}/api/server-info`, { headers: { Cookie: adminCookie } });
        const iJson = iRes.ok ? await iRes.json() : null;
        serverInfoVer = iJson?.tablesVersion || '';
        draftRes = await getJson(`http://127.0.0.1:${port}/api/pack?scope=draft`, 30000, { Cookie: adminCookie });
        pubStatusRes = await getJson(`http://127.0.0.1:${port}/api/publish/status`, 10000, { Cookie: adminCookie });
        pubPostRes = await postJson(`http://127.0.0.1:${port}/api/publish/dashboard`, 30000, { target: 'auto' }, { Cookie: adminCookie });
      }
      return {
        port,
        ping,
        pack401,
        guestStatus: guestRes.status,
        guestPackStatus,
        guestTablesStatus,
        guestChpwdStatus,
        loginStatus: loginRes.status,
        pack: pack.json,
        viewerDraftStatus,
        adminDraftStatus: draftRes.status,
        adminDraftPack: draftRes.json,
        pubStatus: pubStatusRes.status,
        pubStatusJson: pubStatusRes.json,
        pubPostStatus: pubPostRes.status,
        pubPostJson: pubPostRes.json,
        front,
        entry,
        entrySrc,
        tables401,
        users401,
        tablesEtag,
        tablesVer,
        serverInfoVer,
      };
    } finally {
      if (child.exitCode === null) child.kill();
      const killTimer = setTimeout(() => {
        if (child.exitCode === null) {
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
        }
      }, 3000);
      try {
        await exited;
      } finally {
        clearTimeout(killTimer);
      }
      rmSync(smokeRoot, { recursive: true, force: true });
    }
  }
  return null;
}

let smoke = null;
if (noSmoke) {
  console.log('[server-bundle] --no-smoke：跳过包内冒烟');
} else {
  console.log('[server-bundle] 包内冒烟：从包里起服务器验证…');
  smoke = await smokeTest();
  if (!smoke) die('冒烟失败（三次均未起来）');
  const dims = smoke.pack?.dims || {};
  const problems = [];
  if (!smoke.ping?.hasPack || smoke.ping?.mode !== 'server') problems.push(`ping 异常：${JSON.stringify(smoke.ping)}`);
  if (smoke.pack401 !== 401) problems.push(`数据包未登录应 401，实际 ${smoke.pack401}`);
  if (smoke.guestStatus !== 200 || smoke.guestPackStatus !== 200 || smoke.guestTablesStatus !== 403 || smoke.guestChpwdStatus !== 403) {
    problems.push(`访客直接访问契约异常（guest=${smoke.guestStatus}, pack=${smoke.guestPackStatus}, tables=${smoke.guestTablesStatus}, chpwd=${smoke.guestChpwdStatus}）`);
  }
  if (smoke.loginStatus !== 200) problems.push(`包内登录失败（HTTP ${smoke.loginStatus}）`);
  if (embeddedPy) {
    if (!existsSync(join(outDir, 'python', 'python.exe'))) problems.push('缺少便携免安装 python/python.exe');
    const pthText = existsSync(embeddedPy.pthPath) ? readFileSync(embeddedPy.pthPath, 'utf8') : '';
    if (!pthText.includes('..') || !pthText.includes('..\\libs')) problems.push('便携 python311._pth 未正确挂载 .. 与 ..\\libs');
  }
  if (embeddedMysql) {
    for (const mustMysql of [
      join(outDir, 'mysql-runtime', 'bin', 'mysqld.exe'),
      join(outDir, 'mysql-runtime', 'bin', 'mysql.exe'),
      join(outDir, 'mysql-runtime', 'bin', 'mysqladmin.exe'),
      join(outDir, 'mysql-runtime', 'bin', 'msvcp140.dll'),
      join(outDir, 'mysql-runtime', 'bin', 'vcruntime140.dll'),
      join(outDir, 'mysql-runtime', 'lib', 'plugin', 'component_reference_cache.dll'),
      join(outDir, 'mysql-runtime', 'share', 'english', 'errmsg.sys'),
    ]) {
      if (!existsSync(mustMysql)) problems.push(`缺少内置 MySQL 运行时文件：${relative(outDir, mustMysql)}`);
    }
  }
  for (const mustHave of [
    join(outDir, '启动PriceLens（CSV免数据库版）.bat'),
    join(outDir, '启动PriceLens（MySQL数据库版）.bat'),
    join(outDir, '开放Windows防火墙端口8321.bat'),
    join(outDir, '重建数据.bat'),
    join(outDir, 'mysql-config.env.example'),
    join(outDir, 'schema.sql'),
    join(outDir, 'libs', 'pymysql', '__init__.py'),
    join(outDir, 'mysql-tools', 'bootstrap_mysql.py'),
    join(outDir, 'mysql-tools', '0-停止MySQL.bat'),
    join(outDir, 'mysql-tools', '1-初始化并导入MySQL.bat'),
    join(outDir, 'mysql-tools', '9-卸载MySQL运行时.bat'),
    join(outDir, 'advanced-modes', '仅启动纯看板服务（CSV只读）.bat'),
    join(outDir, 'advanced-modes', '仅启动纯看板服务（MySQL只读）.bat'),
  ]) {
    if (!existsSync(mustHave)) problems.push(`统一包缺少核心文件：${relative(outDir, mustHave)}`);
  }
  if (smoke.pack?.kind !== 'pricelens-data-pack' || smoke.pack?.v !== 2) problems.push('数据包类型/版本不对');
  if (smoke.pack?.meta?.dashboardClean !== true || smoke.pack?.meta?.schemaMode !== 'dashboard') {
    problems.push(`默认 /api/pack 非洁净看板层（dashboardClean=${smoke.pack?.meta?.dashboardClean}, schemaMode=${smoke.pack?.meta?.schemaMode}）`);
  }
  if (smoke.pubStatusJson?.hasPendingRawCommit === false
      && smoke.pubPostJson?.manifest?.dashboardPriceRows !== dashManifest.dashboardPriceRows) {
    problems.push('隔离副本重复发布后看板价格行数与交付快照不一致');
  }
  if (smoke.viewerDraftStatus !== 403) problems.push(`viewer 访问 /api/pack?scope=draft 应返回 403，实际 ${smoke.viewerDraftStatus}`);
  if (smoke.adminDraftStatus !== 200 || smoke.adminDraftPack?.kind !== 'pricelens-data-pack' || smoke.adminDraftPack?.meta?.dashboardClean !== false) {
    problems.push(`admin 访问 /api/pack?scope=draft 异常（status=${smoke.adminDraftStatus}, dashboardClean=${smoke.adminDraftPack?.meta?.dashboardClean}）`);
  }
  if (smoke.pubStatus !== 200 || !smoke.pubStatusJson?.lastPublish) {
    problems.push(`/api/publish/status 异常（status=${smoke.pubStatus}）`);
  }
  if (smoke.pubPostStatus !== 200 || !smoke.pubPostJson?.ok || !(smoke.pubPostJson?.manifest?.dashboardPriceRows > 0)) {
    problems.push(`POST /api/publish/dashboard 发布失败（status=${smoke.pubPostStatus}, rows=${smoke.pubPostJson?.manifest?.dashboardPriceRows}）`);
  }
  if (!(dims.product || []).length) problems.push('数据包无产品字典');
  if (!smoke.pack?.factPackB64) problems.push('数据包无事实包');
  if (!smoke.pack?.salesPackB64) problems.push('数据包无列式销量包');
  if (smoke.front.status !== 200 || !smoke.front.text.includes('id="root"')) problems.push(`前端首页异常（HTTP ${smoke.front.status}）`);
  if (smoke.entry.status !== 200 || !/javascript/i.test(smoke.entry.type)) problems.push(`前端入口脚本取不到或不是 js（页面引用 ${smoke.entrySrc} → HTTP ${smoke.entry.status} ${smoke.entry.type || '无响应'}）：检查构建的资源路径（vite base）与服务器路由`);
  if (smoke.tables401 !== 401) problems.push(`管理台接口未登录应 401，实际 ${smoke.tables401}`);
  if (smoke.users401 !== 401) problems.push(`账号接口未登录应 401，实际 ${smoke.users401}`);
  if (!smoke.tablesVer || smoke.tablesVer !== smoke.tablesEtag || smoke.tablesVer !== smoke.serverInfoVer) {
    problems.push(`tablesVersion/ETag 不一致（tables=${smoke.tablesVer}, etag=${smoke.tablesEtag}, info=${smoke.serverInfoVer}）`);
  }
  if (problems.length) die(`冒烟未通过：\n  - ${problems.join('\n  - ')}`);
  console.log(
    `[server-bundle] 冒烟通过（端口 ${smoke.port}）：周 ${(dims.time || []).length} · SKU ${(dims.product || []).length} · 对标 ${(dims.benchmark || []).length} · 销量 ${smoke.pack?.meta?.salesCount ?? 0} 行 · 双层发布 ${smoke.pubPostJson?.manifest?.dashboardPriceRows ?? 0} 行 · draft RBAC/401 正常`,
  );
}

// 冒烟已在独立 mkdtempSync 临时数据副本上运行，不会污染 outDir/data；此处仍兜底确保敏感运行时文件不随包
rmSync(join(dataDir, 'accounts.json'), { force: true });
rmSync(join(dataDir, 'analytics-events.jsonl'), { force: true });
rmSync(join(dataDir, 'agent-providers.json'), { force: true });
rmSync(join(dataDir, 'server.pid'), { force: true });
rmSync(join(dataDir, 'server-dashboard.pid'), { force: true });

// ---- 版本戳 ----
const git = (args) => {
  try { return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim(); } catch { return ''; }
};
const dirtyFiles = git(['status', '--porcelain', '--', 'pricelens', 'tools']).split('\n').filter(Boolean);
const pyVer = spawnSync('python3', ['--version'], { encoding: 'utf8' }).stdout.trim();
const versionDirtyNote = (files) => {
  if (files.length === 0) return '构建时工作区干净';
  return `构建时未提交的文件：\n${files.map((l) => `  ${l}`).join('\n')}`;
};
const dims = smoke?.pack?.dims || {};
const builtAt = today.toLocaleString('zh-CN', { hour12: false });
writeFileSync(
  join(outDir, 'VERSION.txt'),
  [
    `PriceLens 统一服务器部署包（CSV 免数据库 + 内置 MySQL 8.0 双引擎合一 · 局域网共享与异机管理）`,
    `构建时间：${builtAt}`,
    `代码版本：${git(['rev-parse', 'HEAD']) || '未知'}（分支 ${git(['rev-parse', '--abbrev-ref', 'HEAD']) || '未知'}）`,
    embeddedMysql ? `bundled-mysql ${embeddedMysql.version}` : 'bundled-mysql none',
    versionDirtyNote(dirtyFiles),
    ``,
    `数据（data/tables，${TABLE_NAMES.length} 张工作表 + data/dashboard 10 张洁净看板表）：`,
    ...inventory.tables.map((t) => `  ${t}`),
    `  洁净看板层：看板价格表 ${dashManifest.dashboardPriceRows} 行（收口 ${dashManifest.collapsedVersions} 条多候选）`,
    smoke ? `  打包结果：周 ${(dims.time || []).length} · SKU ${(dims.product || []).length} · 对标 ${(dims.benchmark || []).length} · 打包时间 ${(smoke.pack?.generatedAt || '').slice(0, 19)}` : '  打包结果：（未冒烟）',
    ``,
    `装配环境：${pyVer}（${embeddedPy ? `已内置 Windows 64 位便携免安装 Python ${embeddedPy.version}，目标机无需安装 Python` : '目标机要求 Python 3.10+'}；${embeddedMysql ? `已内置 Windows x64 MySQL ${embeddedMysql.version} 服务器运行时 mysql-runtime/（含 VC++ 运行库 DLL，目标机无需下载/安装 MySQL）` : '未内置 MySQL 运行时'}；同时内置 CSV 免数据库引擎与 MySQL 离线驱动 libs/pymysql${embeddedPy?.cryptoReady ? ' + libs/cryptography(win311)' : ''}）`,
    `完整性校验：见 SHA256SUMS.txt`,
    ``,
  ].filter((l) => l !== undefined).join('\n'),
  'utf8',
);

// 包内重建与冒烟会让 Python 在包根及子目录生成 __pycache__ —— 算校验和之前清掉
rmSync(join(outDir, '__pycache__'), { recursive: true, force: true });
rmSync(join(mysqlToolsDir, '__pycache__'), { recursive: true, force: true });

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const distMb = (walk(distDir).reduce((n, p) => n + statSync(p).size, 0) / 1024 / 1024).toFixed(1);

// ---- 交接文档（IT 洁净表结构方案 Excel+MD + 内部 Agent 清洗与采信兜底提示词）----
const handoverSrcDir = join(serverDir, 'handover');
const handoverOutDir = join(outDir, '交接文档');
mkdirSync(handoverOutDir, { recursive: true });
for (const fname of [
  'PriceAgent-1.0-数据表结构方案-IT交接版.md',
  '内部Agent清洗与采信兜底提示词.md',
  '内部Agent价格采信与异常清洗提示词.md',
]) {
  const srcFile = join(handoverSrcDir, fname);
  if (existsSync(srcFile)) copyFileSync(srcFile, join(handoverOutDir, fname));
}
const schemaXlsxName = `PriceAgent-1.0-数据表结构方案-IT交接版-${ymd}.xlsx`;
const schemaGen = spawnSync(
  'python3',
  ['-X', 'utf8', join(here, 'generate_it_schema_xlsx.py'), '--out', join(handoverOutDir, schemaXlsxName)],
  { cwd: repoRoot, stdio: 'inherit' },
);
if (schemaGen.status !== 0) die('生成交接文档 IT 表结构 Excel 失败');

// ---- 使用说明与 MySQL 部署说明（同包齐备，须在 SHA256SUMS.txt 之前写入）----
const bundledMysqlVerLabel = embeddedMysql ? `MySQL ${embeddedMysql.version}` : 'MySQL 8.0';
const mysqlGuide = `# PriceLens MySQL 数据库模式部署指南（内置免装 · 双击即用）· ${ymd}

版本与数据清单见 \`VERSION.txt\`（内置数据库版本见 \`bundled-mysql\` 行）；完整建表 DDL 见 \`schema.sql\`；CSV 免数据库与日常使用总览见 \`使用说明.md\`；文件校验见 \`SHA256SUMS.txt\`。

## 1. 内置 MySQL，双击即用（零下载 · 零安装 · 无外网依赖）

- **全组件内置，完全离线**：${embeddedPy ? `本包已在 \`python/\` 内置 Windows 64 位便携版 Python ${embeddedPy.version}、` : ''}${embeddedMysql ? `在 \`mysql-runtime/\` 内置精简版官方 Windows x64 ${bundledMysqlVerLabel} 服务器（\`mysqld.exe\` / \`mysql.exe\` / \`mysqladmin.exe\` + OpenSSL/Protobuf/VC++ 运行库 DLL + \`share/english\`）` : '已预置离线 MySQL 驱动'}，并预置 \`libs/pymysql\`${embeddedPy?.cryptoReady ? ' 与 `libs/cryptography`' : ''}。**在全新无 Python、无 MySQL、无外网的 Windows 电脑上，解压后直接双击根目录 \`启动PriceLens（MySQL数据库版）.bat\` 即可跑通，全程无需下载、无需安装、无需管理员权限。**
- **显式引擎选择（绝不与 CSV 混淆）**：
  - 双击根目录 **\`启动PriceLens（CSV免数据库版）.bat\`** → 强制跑本地 \`data/\` CSV 文件模式（即便目录里已有 \`mysql-config.env\` 也不读）；
  - 双击根目录 **\`启动PriceLens（MySQL数据库版）.bat\`** → 自动引导内置 MySQL 8.0 并强制以 MySQL 存储启动（\`/api/ping\` 返回 \`"storage": "mysql"\`）。

## 2. 首次启动与日常使用流程

1. **解压到非同步盘本地目录**：请将压缩包解压至本地非同步盘路径（如 \`D:\\PriceLens-Server\\\`），**切勿解压到 OneBox / OneDrive / 百度网盘 / 坚果云等同步盘目录**（MySQL InnoDB 数据文件落入同步盘会导致文件锁冲突与库损坏，启动器会自动检测并拦截）。支持包含中文和空格的本地路径。
2. **双击根目录 \`启动PriceLens（MySQL数据库版）.bat\`**：
   - **首次运行**（自动由 \`mysql-tools\\bootstrap_mysql.py\` 完成，通常 1～2 分钟）：
     1. 自动初始化 \`mysql-runtime/data/\`（\`mysqld --initialize-insecure\`）；
     2. 自动选择可用端口（\`3306 → 3307 → 3308 → 3309\`），随机生成强密码写入根目录 \`mysql-config.env\`，完成 \`ALTER USER root\` 与 \`pricelens\` 用户建库授权；
     3. 后台拉起内置 \`mysqld.exe\` 并轮询就绪（≤60 秒；若失败自动把 \`mysql-runtime/logs/mysqld.err.log\` 末尾 50 行打印到控制台）；
     4. 自动执行 \`migrate_mysql.py csv-to-mysql --data-dir data --env-file mysql-config.env --also-publish\` 导入 14 张工作表并物化 10 张洁净看板表；
     5. 自动启动 PriceLens 服务器（\`0.0.0.0:8321\`）并在就绪后打开浏览器 \`http://localhost:8321\`。
   - **二次及后续启动**：自动复用已初始化的 \`mysql-runtime/data/\` 与 \`mysql-config.env\`，**不重复初始化、不覆盖已有数据**，数据与看板发布版本保持一致。
   - **关闭服务**：关闭启动窗口（点右上角 \`X\`）或按 \`Ctrl+C\`，启动器会通过 \`mysqladmin shutdown\` 自动优雅停止内置 \`mysqld.exe\`，任务管理器无残留进程。
3. **局域网共享首次放行防火墙**：右键根目录 \`开放Windows防火墙端口8321.bat\` → 以管理员身份运行（仅需一次）。
4. **高级独立模式（\`advanced-modes/\`）**：按需也可双击 \`启动PriceLens（MySQL-仅本机）.bat\`、\`仅启动纯看板服务（MySQL只读）.bat\` 或 \`仅启动数据处理工具（MySQL-8329端口）.bat\`，同样支持内置 MySQL 自动启停。

## 3. 端口自动选择规则与已有 MySQL 兼容

- **优先复用本机已有 MySQL（3306）**：首次启动（尚无 \`mysql-config.env\` 且包内 \`mysql-runtime/data/\` 未初始化）时，若本机 \`127.0.0.1:3306\` 已运行 MySQL 服务且可直接登录（环境变量凭据 / \`pricelens\` / 免密 \`root\`），将优先复用该本机 MySQL 服务并写入 \`mysql-config.env\`；退出启动窗口时**不会**关停您本机原有的 MySQL 服务。
- **自动端口顺延（3306 → 3307 → 3308 → 3309）**：若 3306 未被占用，内置 MySQL 使用 3306；若 3306 被其他程序或带未知密码的 MySQL 占用，自动顺延尝试 3307、3308、3309 并将实际端口写入 \`mysql-config.env\` 与 \`mysql-runtime/my.ini\`。
- **全占用报错提示**：若 \`3306~3309\` 全部被占用，启动器会明确中止并列出每个端口对应的占用进程 PID（与进程名），方便排查释放。
- **连接公司独立/远程 MySQL 服务器（可选）**：将 \`mysql-config.env.example\` 复制重命名为 \`mysql-config.env\`，填写目标主机、端口、账号、密码和数据库名后直接双击 \`启动PriceLens（MySQL数据库版）.bat\` 即可直连外部库（退出时同样不会关停外部库）。

## 4. 数据目录位置、备份与卸载

- **目录分工（互不干扰）**：
  - \`mysql-runtime/data/\`：内置 MySQL 数据库数据文件（InnoDB 表空间与系统库，切勿放入同步盘）；
  - \`mysql-runtime/logs/mysqld.err.log\`：内置 MySQL 错误日志（排障首选）；
  - \`mysql-runtime/my.ini\`：由启动器每次启动自动覆盖生成，请勿手工修改；如需调整 InnoDB 容量，请修改根目录 \`mysql-config.env\` 中的 \`PRICLENS_MYSQL_BUFFER_POOL_SIZE\` / \`PRICLENS_MYSQL_REDO_LOG_CAPACITY\`；
  - \`mysql-config.env\`：实际生效的连接配置与内置容量参数（含自动选定端口、随机生成密码及按 CSV 数据量自动分档的 InnoDB 内存/日志容量）；
  - \`data/tables/\` 与 \`data/dashboard/\`：随包原始 CSV 业务表与预物化洁净看板表（CSV 版数据源，也作为 MySQL 首次初始化的导入底数）。
- **日常备份**：
  - **推荐（CSV 逻辑备份，支持跨库/切回 CSV 版）**：双击 \`mysql-tools\\4-从MySQL导出CSV备份.bat\`，将 MySQL 全部 14 张业务表、洁净看板层与运行配置导出至 \`data_export_from_mysql/\`；
  - **冷备份（物理文件备份）**：先运行 \`mysql-tools\\0-停止MySQL.bat\` 确保 \`mysqld.exe\` 已停止，再整份拷贝 \`mysql-runtime/data/\` 与 \`mysql-config.env\`。
- **停止与卸载内置 MySQL 运行时**：
  - **手动停库**：双击 \`mysql-tools\\0-停止MySQL.bat\`，通过 \`mysqladmin shutdown\` 优雅停止内置 \`mysqld.exe\`；
  - **卸载/重置内置 MySQL 数据**：双击 \`mysql-tools\\9-卸载MySQL运行时.bat\`（需依次输入 \`YES\` 与 \`UNINSTALL\` 完成**二次确认**），将自动停止内置进程并删除 \`mysql-runtime/data/\`、\`logs/\`、\`tmp/\`、\`my.ini\` 与自动生成的 \`mysql-config.env\`。**卸载脚本严格禁止触碰 \`data/tables/\` 与 \`data/dashboard/\` 业务数据**，且保留 \`mysql-runtime/bin/\`，后续随时可再次双击启动重新初始化。

## 5. MySQL 双层表结构清单（14 张工作表 + 10 洁净看板表 + 治理表）

可在 Navicat / DBeaver / BI 工具直接只读查询以下 \`utf8mb4\` InnoDB 表（所有字段均附带中文 COMMENT，连接端口与密码见根目录 \`mysql-config.env\`）：

| 业务表名 | MySQL 物理表名 | 说明 |
|---|---|---|
| 价格主表 | \`pl_price_main\` | 周×版本×采集日期×国×平台×店铺×SKU 事实表（工作层主源） |
| 销量表 | \`pl_sales\` | 周度销量事实表 |
| 对标表 | \`pl_benchmark\` | 我司主品与竞品对标排序 |
| 大促表 | \`pl_promo\` | 跨国促销档期 |
| 档位阶梯 | \`pl_tier\` | 产业价格档位分界点 |
| 时间匹配 | \`pl_time\` | ISO 周-月-季映射 |
| 产品树 | \`pl_product_tree\` | 产业、品牌、型号、产品名称、系列与配置 1 至 5 |
| 链接运营表 | \`pl_links\` | 国家、渠道、产品和五个配置共同确定一个链接 |
| 国家默认平台 | \`pl_country_default\` | 国家名录与默认平台 |
| 国家产业默认呈现 | \`pl_default_presentation\` | 默认呈现我司主品顺位 |
| 对比品牌配置 | \`pl_brand_order\` | 对比品牌顺位 |
| 补采任务 | \`pl_recrawl_tasks\` | 待补采/已补录/已取消任务队列 |
| 采后确认表 | \`pl_post_crawl_review\` | 分国家和采集周记录确认结果 |
| 产品提议表 | \`pl_product_proposals\` | 国家提交的产品提议 |

已发布洁净看板层物理表：\`pl_dashboard_price\`（${dashCols.length} 列，保留 \`采集日期\` 与 \`行ID\`，剥离 \`${excludedPriceColumns.join(' / ')}\`）以及配套 9 张洁净维表 + \`pl_dashboard_publish_meta\`。

系统治理表：\`pl_accounts\`（三层 RBAC 账号）、\`pl_analytics_events\`（访问运营流水）、\`pl_clean_log\`（清洁处理记录）、\`pl_backups\` / \`pl_backup_blobs\`（事务备份与回滚快照）、\`pl_kv_store\`（清洁阈值、规格治理与手工锁配置）。

## 6. \`mysql-tools/\` 常用运维脚本

- \`mysql-tools\\0-停止MySQL.bat\`：优雅停止包内内置 \`mysqld.exe\`（不影响外部系统 MySQL）
- \`mysql-tools\\1-初始化并导入MySQL.bat\`：幂等引导 MySQL 并将 \`data/\` CSV 全量导入 + 发布看板（若库已有数据则保护跳过）
- \`mysql-tools\\2-查看MySQL数据状态.bat\`：查看各表行数与实时 \`tablesVersion\`
- \`mysql-tools\\3-一键发布洁净看板到MySQL.bat\`：手动将工作层 \`pl_*\` 物化发布到 \`pl_dashboard_*\`
- \`mysql-tools\\4-从MySQL导出CSV备份.bat\`：将 MySQL 全量业务表与手工锁导出至 \`data_export_from_mysql/\`
- \`mysql-tools\\5-安装MySQL离线依赖（仅系统Python需运行）.bat\`：为外部系统 Python 离线安装 \`wheels/\`
- \`mysql-tools\\9-卸载MySQL运行时.bat\`：二次确认后停止内置进程并清空 \`mysql-runtime/data/\`（不动 \`data/tables\` 与 \`data/dashboard\`）
`;
writeFileSync(join(outDir, 'MySQL部署说明.md'), mysqlGuide, 'utf8');

const usage = `# PriceLens 统一内网部署包（CSV 免数据库 + 内置 MySQL 8.0 双模合一）· ${ymd}`;
writeFileSync(join(outDir, '使用说明.md'), `${usage}

版本与数据清单见 \`VERSION.txt\`；MySQL 专项说明（端口自动选择、数据目录、备份与卸载）见 \`MySQL部署说明.md\`；文件校验见 \`SHA256SUMS.txt\`。

## 1. 一包全能 · 根目录两个明确启动按钮（零下载零安装，双击即用）

**开箱即用、全程离线**：${embeddedPy ? `本包已在 \`python/\` 内置 Windows 64 位便携版 Python ${embeddedPy.version}` : '需本机 Python 3.10+'}${embeddedMysql ? `，在 \`mysql-runtime/\` 内置精简版 Windows x64 ${bundledMysqlVerLabel} 服务器组件` : ''}，并内置本地 CSV 数据与 MySQL 离线驱动（\`libs/pymysql\`${embeddedPy?.cryptoReady ? ' + `libs/cryptography`' : ''}）——**全新 Windows 电脑即使没装 Python、没装 MySQL、完全无外网，解压到本地非同步盘目录后直接双击任一启动按钮都能立刻跑通**。

根目录只保留 **4 个高频核心脚本**：
1. **\`启动PriceLens（CSV免数据库版）.bat\`**：零配置直跑包内 \`data/\` 本地 CSV 存储（即使目录里已有 \`mysql-config.env\` 也绝不串到 MySQL，行为与历史版完全一致）。
2. **\`启动PriceLens（MySQL数据库版）.bat\`**（**内置 MySQL，双击即用**）：无需提前安装 MySQL 或手填配置！首次双击自动初始化包内 \`mysql-runtime/data/\`、自动选端口（\`3306~3309\`，若本机 3306 已有可登录 MySQL 则优先复用）、自动生成 \`mysql-config.env\` 并导入 14 张工作表与 10 张洁净看板表，随后启动服务并打开浏览器（\`/api/ping\` 返回 \`"storage": "mysql"\`）；关闭启动窗口自动优雅停止内置 MySQL；二次启动直接复用已有数据目录。
3. **\`开放Windows防火墙端口8321.bat\`**：首次供局域网其他电脑访问前，右键 **以管理员身份运行** 一次。
4. **\`重建数据.bat\`**：仅在 CSV 模式下**停服直接手工替换 \`data/tables/*.csv\`** 后双击校验并刷新洁净看板层（网页管理台内改数据自动生效，无需点此脚本）。

> **重要提醒（MySQL 版路径要求）**：请解压到本地磁盘常规目录（如 \`D:\\PriceLens-Server\\\`，支持中文和空格路径），**不要放在 OneBox / OneDrive / 同步盘目录**中，避免同步软件锁文件损坏 MySQL 数据库。
>
> **MySQL 常用维护与卸载**：详见 \`MySQL部署说明.md\`（停止内置库：\`mysql-tools\\0-停止MySQL.bat\`；导出 CSV 备份：\`mysql-tools\\4-从MySQL导出CSV备份.bat\`；二次确认卸载内置库数据且不动业务 CSV：\`mysql-tools\\9-卸载MySQL运行时.bat\`）。
>
> **高级分角色启动（均收纳在 \`advanced-modes/\` 子目录，保持根目录清爽）**：
> - 仅当前电脑本机访问（\`127.0.0.1:8321\`）：\`advanced-modes\\启动PriceLens（CSV-仅本机）.bat\` / \`启动PriceLens（MySQL-仅本机）.bat\`
> - 仅开纯只读洁净看板服务（无任何管理与写接口）：\`advanced-modes\\仅启动纯看板服务（CSV只读）.bat\` / \`仅启动纯看板服务（MySQL只读）.bat\`
> - 仅开独立数据处理工具（默认 \`127.0.0.1:8329\`）：\`advanced-modes\\仅启动数据处理工具（CSV-8329端口）.bat\` / \`仅启动数据处理工具（MySQL-8329端口）.bat\`

## 2. 使用采集清单

- 国家运营工作台按国家维护链接。同一渠道下，产品与配置 1 至 5 一致时只保留一个网址。新版 Excel 可按国家导入，空白表示保持原值，显式清空请填「清空」。
- 旧版「一国一表」按原名和原 SKU 交付，仍在线下维护。新旧整表中的 1、2、3 分别表示只新、只旧和共用。历史地址只供查证。
- 选定一个存储模式持续使用。切换模式前先备份、迁移并验收，两套数据不会自动同步。升级请先完整备份旧目录和数据库，在新目录解压验证，保留已有账号与后续维护记录。
- 首次启动默认使用 8321 端口。只有确实需要局域网访问时，才按单位要求放行可信内网的访问。使用者打开启动窗口显示的内网地址进入系统。

## 3. 登录与权限

新安装首次启动时，窗口会显示随机初始口令。请管理员在关闭窗口前妥善保管并分发，登录后更换个人密码。已有账号不会重新生成口令。

- 管理员使用 admin 账号管理系统，可查看各国采后结果。
- 数据维护人员使用获授权的账号登录，按权限进入数据管理台和国家运营工作台。
- 访客和只读账号可查看已发布的价格看板。

## 4. 包内清单与数据处理三层边界

- **内置运行时组件**：\`python/\`（免安装 Python ${embeddedPy ? embeddedPy.version : '3.11'}）、\`mysql-runtime/\`（内置 ${bundledMysqlVerLabel} 精简服务端与运行库，数据落盘 \`mysql-runtime/data/\`，日志 \`mysql-runtime/logs/\`）、\`libs/\` + \`wheels/\`（MySQL 离线驱动）。
- **${TABLE_NAMES.length} 张工作表 + 10 张洁净看板表**：
  - 工作层 \`data/tables/\`（${inventory.tables.join('、')}）；
  - 已发布洁净看板层 \`data/dashboard/\`（${dashCols.length} 列 \`看板价格表.csv\` 共 ${dashManifest.dashboardPriceRows} 行，已剥离 \`${excludedPriceColumns.join(' / ')}\`，保留 \`采集日期\` 与 \`行ID\`）。
- **三层数据处理链路**：
  1. **原始全量表离线清洗（\`raw-cleaner/\` + Agent）**：含 \`color_size\` 的原始全量表先用 \`raw-cleaner/clean_cli.py\` 离线拆分为标准表；
  2. **标准导入 + 维表影响核对**：「数据管理 → 价格明细 → 导入」支持 ${dashCols.length} 列展示明细表或 ${tableColumns['价格主表'].length} 列 Raw 标准表（含按国家×产业局部替换、空白模板下载、相似型号/新增配置核对）；
  3. **展示明细 CRUD 与 Raw 清洗确认**：${dashCols.length} 列展示明细保存即实时刷新看板（手工精修自动加锁保护，不被后续 Raw 增量覆盖）；${tableColumns['价格主表'].length} 列 Raw 采信确认后一键「写入展示明细并发布到看板」。
- **交接文档与兜底提示词（\`交接文档/\`）**：含最新 \`${schemaXlsxName}\`、\`PriceAgent-1.0-数据表结构方案-IT交接版.md\` 及两份内部 Agent 清洗/平滑采信提示词。
- \`web/\` 前端静态文件共 ${distMb} MB（按需异步拆包，普通看板访客不下载管理台代码）。
`, 'utf8');

// ---- 校验所有 .bat（含 mysql-tools/ 与 advanced-modes/ 子目录）纯 ASCII / CRLF / 无 BOM，并生成 SHA256SUMS.txt ----
const checkedBats = assertAllBatsPureAscii(outDir);
console.log(`[server-bundle] .bat 纯 ASCII/CRLF 校验通过（${checkedBats.length} 个脚本）`);

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const sums = walk(outDir)
  .filter((p) => relative(outDir, p).split('\\').join('/') !== 'SHA256SUMS.txt')
  .sort()
  .map((p) => `${sha256(p)}  ${relative(outDir, p).split('\\').join('/')}`);
writeFileSync(join(outDir, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`, 'utf8');
const totalMb = walk(outDir).reduce((n, p) => n + statSync(p).size, 0) / 1024 / 1024;
const manifestHash = createHash('sha256').update(`${sums.join('\n')}\n`).digest('hex').slice(0, 16);

const zipPath = `${outDir}.zip`;
rmSync(zipPath, { force: true });
const zipRes = spawnSync(
  'python3',
  [
    '-X',
    'utf8',
    '-c',
    'import os, sys, zipfile\nsrc, dst = sys.argv[1], sys.argv[2]\nwith zipfile.ZipFile(dst, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:\n  for r, _, fs in os.walk(src):\n    for f in sorted(fs):\n      p = os.path.join(r, f)\n      arc = os.path.relpath(p, src).replace(os.sep, "/")\n      zf.write(p, arc)',
    outDir,
    zipPath,
  ],
  { stdio: 'inherit' },
);
if (zipRes.status !== 0 || !existsSync(zipPath)) die(`生成发布压缩包失败：${zipPath}`);

console.log(`[server-bundle] 统一万能包装配完成 → ${outDir}`);
console.log(`[server-bundle]   压缩包 → ${zipPath} (${mbOf(zipPath)} MB)`);
console.log(`[server-bundle]   ${serverPy.join(' / ')}（${embeddedPy ? `已内置落地免安装 Python ${embeddedPy.version}` : '使用目标机 Python 3.10+'} · ${embeddedMysql ? `已内置 MySQL ${embeddedMysql.version} (mysql-runtime/ ${embeddedMysql.sizeMb} MB)` : '未内置 MySQL'} · CSV stdlib + libs/pymysql + cryptography + schema.sql 双模合一）`);
console.log(`[server-bundle]   web/（前端静态文件共 ${distMb} MB）`);
console.log(`[server-bundle]   data/：${inventory.tables.join(' · ')} · data/dashboard/ ${dashManifest.dashboardPriceRows} 行 · 打包结果 ${mbOf(join(dataDir, 'latest-pack.json'))} MB`);
console.log('[server-bundle]   根目录按钮：启动PriceLens（CSV免数据库版）.bat | 启动PriceLens（MySQL数据库版）.bat | 开放Windows防火墙端口8321.bat | 重建数据.bat');
console.log('[server-bundle]   扩展子目录：mysql-runtime/（内置 MySQL 8.0 运行时） | mysql-tools/（bootstrap_mysql.py + 7 个 MySQL 启停/运维/卸载脚本） | advanced-modes/（6 个分角色/单机脚本）');
console.log(`[server-bundle]   整包 ${totalMb.toFixed(1)} MB（zip ${mbOf(zipPath)} MB）· 清单指纹 ${manifestHash}`);
