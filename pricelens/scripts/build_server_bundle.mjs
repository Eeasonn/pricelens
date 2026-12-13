// ============================================================
// 服务器部署包装配（方案 1 统一双层架构 + 落地免安装便携 Python + 三层 RBAC + 同包三态启动 + 局域网共享）
// npm run server:bundle -- [--no-build] [--no-smoke] [--no-python] [--with-wheels] [--force]
// npm run server:bundle:mysql -- [--no-build] [--no-smoke] [--no-python] [--force]
// 产出 PriceLens-Server-<日期>/（与 .zip）或 PriceLens-Server-MySQL-<日期>/（与 .zip）
//   ├─ python/                        内置 Windows 64 位便携免安装 Python 3.11（解压即双击运行，无需装 Python）
//   ├─ server.py / storage.py / store.py / dashboard_publish.py / migrate_mysql.py ...
//   ├─ web/                           前端静态文件（= dist，同一套统一双层前端）
//   ├─ data/tables/                   12 张工作表（含版本/颜色/店铺/采信，维护与清洗源）
//   ├─ data/dashboard/                预物化 10 张洁净看板表（28 列看板价格表 + publish-manifest.json + latest-pack.json）
//   └─ Windows .bat（完整双层 / 仅数据处理工具 / 仅纯看板只读）/ 说明文档 / VERSION.txt / SHA256SUMS.txt
// 账号文件 data/accounts.json 不随包：首次启动自动生成 6 个初始账号（见使用说明）。
// ============================================================
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASCII_BAT_HEADER, CRLF, ERR_NO_PYTHON_FOOTER, PY_CHECK_LINES, assertAllBatsPureAscii, writeAsciiBat } from './win_bat_utils.mjs';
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
const withWheels = process.argv.includes('--with-wheels');
const mysqlMode = process.argv.includes('--mysql');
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
const outDir = join(repoRoot, 'PriceLens-Server', mysqlMode ? `PriceLens-Server-MySQL-${ymd}` : `PriceLens-Server-${ymd}`);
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
  cpSync(rawCleanerSrc, join(outDir, 'raw-cleaner'), {
    recursive: true,
    filter: (src) => !/(?:^|[\\/])__pycache__(?:$|[\\/])|\.pyc$/i.test(src),
  });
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

// ---- 12 张表（权威数据；构建机缺某张表时按 server/tables.py 列定义补空表头）----
const liveTables = join(liveData, 'tables');
const tableColumns = JSON.parse(
  execFileSync(
    'python3',
    [
      '-X',
      'utf8',
      '-c',
      'import json, sys; sys.path.insert(0, sys.argv[1]); from tables import TABLES; print(json.dumps({k: v["columns"] for k, v in TABLES.items()}, ensure_ascii=False))',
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
    copyFileSync(src, dst);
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
  copyFileSync(liveDashPriceCsv, join(dataDir, 'tables', '看板价格表.csv'));
  console.log('[server-bundle] 已保留工作层直维表：data/tables/看板价格表.csv');
}
const RUNTIME_CONFIG_JSONS = ['spec-governance.json', 'clean-config.json', 'manual-display-locks.json', 'raw-aliases.json'];
const copiedConfigs = [];
for (const cfgName of RUNTIME_CONFIG_JSONS) {
  const cfgSrc = join(liveData, cfgName);
  if (existsSync(cfgSrc)) {
    copyFileSync(cfgSrc, join(dataDir, cfgName));
    copiedConfigs.push(cfgName);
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
// --rebuild 会生成账号文件；账号与统计日志不随包（首次启动在内部机器上生成）
rmSync(join(dataDir, 'accounts.json'), { force: true });
rmSync(join(dataDir, 'analytics-events.jsonl'), { force: true });
rmSync(join(dataDir, 'agent-providers.json'), { force: true });
rmSync(join(dataDir, 'server.pid'), { force: true });

// ---- 预物化洁净看板发布层（data/dashboard：10 张表 + 28 列看板价格表 + latest-pack.json）----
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
const FORBIDDEN_DASH_COLS = ['版本', '版本说明', '采信', '颜色', '店铺'];
if (dashCols.length !== 28 || !dashCols.includes('采集日期') || !dashCols.includes('行ID') || FORBIDDEN_DASH_COLS.some((c) => dashCols.includes(c))) {
  die(`看板价格表.csv 列口径校验失败：实有 ${dashCols.length} 列 [${dashCols.join(', ')}]`);
}
const dashManifest = JSON.parse(readFileSync(dashManifestPath, 'utf8'));
console.log(
  `[server-bundle] data/dashboard ← 28 列洁净看板：${dashManifest.dashboardPriceRows} 行（工作底表 ${dashManifest.workPriceRows} 行 · 收口 ${dashManifest.collapsedVersions} 条）`,
);

if (mysqlMode) {
  // 导出 MySQL 建表 SQL
  const ddlRes = spawnSync('python3', ['-X', 'utf8', 'migrate_mysql.py', 'export-ddl', '--database', 'pricelens', '-o', 'schema.sql'], {
    cwd: outDir,
    stdio: 'inherit',
  });
  if (ddlRes.status !== 0) die('导出 schema.sql 失败');

  // 1) 内嵌纯 Python PyMySQL 到 libs/（零联网零 pip 安装即可连 mysql_native_password / SSL）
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
        execFileSync('python3', ['-X', 'utf8', '-c', `import zipfile, sys; zf = zipfile.ZipFile(sys.argv[1]); zf.extractall(sys.argv[2]);`, join(tmpDl, whl), libsDir]);
      }
    }
    if (!existsSync(join(libsDir, 'pymysql', '__init__.py'))) {
      // 回退：从本机已安装的 pymysql 拷贝
      const pyPath = execFileSync('python3', ['-X', 'utf8', '-c', 'import os, pymysql; print(os.path.dirname(pymysql.__file__))'], { encoding: 'utf8' }).trim();
      if (existsSync(pyPath)) cpSync(pyPath, join(libsDir, 'pymysql'), { recursive: true });
    }
    if (!existsSync(join(libsDir, 'pymysql', '__init__.py'))) die('无法在 MySQL 部署包中嵌入 PyMySQL（libs/pymysql 缺失）');
  } finally {
    rmSync(tmpDl, { recursive: true, force: true });
  }

  // 2) 下载 Windows win_amd64 离线轮子（覆盖 Python 3.10–3.14 的 PyMySQL + cryptography，支持 MySQL 8 caching_sha2_password 无 SSL 认证）
  console.log('[server-bundle] MySQL 模式：下载 win_amd64 离线 wheels（Python 3.10–3.14 · PyMySQL + cryptography）…');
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
      '# PriceLens MySQL 连接配置文件模板',
      '# 1. 将本文件复制并重命名为：mysql-config.env',
      '# 2. 修改下方的连接信息（注释必须单独占一行，不要把 # 注释写在同一行末尾，以免密码含 # 时被截断）',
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
      'PRICLENS_PORT=8321',
      '',
    ].join('\r\n'),
    'utf8',
  );
}

// ---- 内置 Windows 64 位落地免安装便携 Python 3.11（默认开启，--no-python 可跳过）----
let embeddedPy = null;
if (embedPython) {
  embeddedPy = embedWindowsPython({
    outDir,
    repoRoot,
    libsDir: mysqlMode ? join(outDir, 'libs') : null,
    withMysqlDeps: mysqlMode,
    logPrefix: '[server-bundle]',
  });
} else {
  console.log('[server-bundle] --no-python：跳过内置便携 Python（目标机需已安装 Python 3.10+）');
}

// ---- 数据编辑说明（P2-6：显式带 UTF-8 BOM，确保 Windows 与各类编辑器统一识别为 UTF-8，不回落 GBK） ----
writeFileSync(
  join(dataDir, '数据编辑说明.txt'),
  '\uFEFF' + CRLF([
    '本文件夹是服务器的数据。日常维护请用应用里的「数据管理」（需要管理员或数据维护员登录）：',
    '查看 / 改单元格 / 导出模板 / 导入 / 备份恢复 / 数据质量与维表核对都在那里完成，保存即生效。',
    '',
    `【${TABLE_NAMES.length} 张表 · tables/】`,
    '  价格主表.csv   工作层价格表：周 × 版本 × 国家 × 平台 × 品牌 × 型号 × 配置1-4 × 次要配置一行',
    '  销量表.csv / 对标表.csv / 大促表.csv / 档位阶梯.csv / 时间匹配.csv',
    '  产品树.csv / 链接运营表.csv / 国家默认平台.csv / 国家产业默认呈现.csv / 对比品牌配置.csv / 补采任务.csv',
    '  每张表首列「行ID」由系统分配，不要手改。',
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
  '        if opener.open(probe + "/api/ping", timeout=2).status == 200:',
  '            ready = True',
  '            break',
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
    '  PriceLens 内网服务器（局域网共享模式）',
    '  1. 服务器就绪后，本机浏览器会自动打开 http://localhost:{port}',
    '  2. 请把下方显示的 http://192.168.x.x:{port} 发给同 WiFi 同事',
    '  3. 若同事打不开，请右键「以管理员身份运行」一次：开放Windows防火墙端口8321.bat',
    '  4. 若弹出「Windows 安全中心警报」，请点「允许访问」；点「取消」会被记成拦截，同事连不上',
    '  5. 使用期间请保持本窗口开启，关闭窗口即停止服务',
    '============================================================',
    '',
  ].join('\n'),
  banner_local: [
    '============================================================',
    '  PriceLens 服务器（仅本机模式 · 127.0.0.1:{port}）',
    '  只有当前电脑可以访问；需要给同 WiFi 同事使用时请改用「启动PriceLens（局域网共享）.bat」',
    '============================================================',
    '',
  ].join('\n'),
  banner_datatool: [
    '============================================================',
    '  PriceLens 仅数据处理工具（127.0.0.1:{port}）',
    '  · 专注展示明细 CRUD、Raw 候选清洗确认与「发布到看板」（写往 data\\dashboard）',
    '============================================================',
    '',
  ].join('\n'),
  banner_dashboard: [
    '============================================================',
    '  PriceLens 仅纯看板服务（只读洁净层 · 端口 {port}）',
    '  · 仅挂载 data\\dashboard 10 张洁净看板表，无配置工具与任何写接口',
    '============================================================',
    '',
  ].join('\n'),
  banner_mysql_lan: [
    '============================================================',
    '  PriceLens 内网服务器 · MySQL 版（局域网共享模式）',
    '  1. 服务器就绪后，本机浏览器会自动打开 http://localhost:{port}',
    '  2. 请把下方显示的 http://192.168.x.x:{port} 发给同 WiFi 同事',
    '  3. 使用期间请保持本窗口开启，关闭窗口即停止服务',
    '============================================================',
    '',
  ].join('\n'),
  banner_mysql_local: [
    '============================================================',
    '  PriceLens 服务器 · MySQL 版（仅本机模式 · 127.0.0.1:{port}）',
    '============================================================',
    '',
  ].join('\n'),
  banner_mysql_datatool: [
    '============================================================',
    '  PriceLens 仅数据处理工具 · MySQL 版（127.0.0.1:{port}）',
    '  · 专注展示明细 CRUD、Raw 候选清洗确认与「发布到看板」',
    '============================================================',
    '',
  ].join('\n'),
  banner_mysql_dashboard: [
    '============================================================',
    '  PriceLens 仅纯看板服务 · MySQL 只读版（端口 {port}）',
    '  · 只读已发布的 pl_dashboard_* 10 张洁净看板表，无任何写与管理入口',
    '============================================================',
    '',
  ].join('\n'),
  missing_env: [
    '[!] 未找到 mysql-config.env 配置文件！',
    '    请先复制 mysql-config.env.example 并重命名为 mysql-config.env，',
    '    填入 MySQL 主机、端口、用户名、密码和数据库名后再运行本脚本。',
  ].join('\n'),
  mysql_init_start: '正在连接 MySQL、建表、导入 data/ 下的 12 张工作表并同步物化 10 张洁净看板表…',
  mysql_init_fail: '\n[!] 初始化或导入失败，请检查上方错误信息（若目标库已有数据且确认覆盖，可手动加 --force 执行）。',
  mysql_init_ok: '\n[OK] MySQL 初始化、工作表导入与洁净看板发布成功！现在可以启动「启动PriceLens（MySQL版-局域网共享）.bat」。',
  mysql_pub_start: '正在从 MySQL 工作表（pl_*）物化并发布 10 张洁净看板表（pl_dashboard_*）…',
  mysql_export_start: '正在从 MySQL 导出 12 张业务表与运行配置到 data_export_from_mysql\\ …',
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
  '            info = json.loads(open(os.path.join("data", "server.pid"), encoding="utf-8").read())',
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

const envCheckBat = ['if not exist "%~dp0mysql-config.env" goto :err_missing_env'];
const errMissingEnvFooter = [
  ':err_missing_env',
  '%PY_CMD% -X utf8 _launcher_ui.py missing_env',
  'pause',
  'exit /b 1',
];

if (mysqlMode) {
  writeAsciiBat(join(outDir, '启动PriceLens（MySQL版-局域网共享）.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envCheckBat,
    'set "PRICLENS_HOST=0.0.0.0"',
    'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
    '%PY_CMD% -X utf8 _launcher_ui.py banner_mysql_lan 8321 --use-env-file',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py 8321 --use-env-file',
    '%PY_CMD% -X utf8 server.py --lan --env-file mysql-config.env',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);

  writeAsciiBat(join(outDir, '启动PriceLens（MySQL版-仅本机）.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envCheckBat,
    'set "PRICLENS_HOST=127.0.0.1"',
    'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
    '%PY_CMD% -X utf8 _launcher_ui.py banner_mysql_local 8321 --use-env-file',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py 8321 --use-env-file',
    '%PY_CMD% -X utf8 server.py --env-file mysql-config.env',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);

  writeAsciiBat(join(outDir, '初始化并导入MySQL.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envCheckBat,
    '%PY_CMD% -X utf8 _launcher_ui.py mysql_init_start',
    '%PY_CMD% -X utf8 migrate_mysql.py csv-to-mysql --data-dir data --env-file mysql-config.env --also-publish',
    'if errorlevel 1 (',
    '  %PY_CMD% -X utf8 _launcher_ui.py mysql_init_fail',
    '  pause',
    '  exit /b 1',
    ')',
    '%PY_CMD% -X utf8 _launcher_ui.py mysql_init_ok',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);

  writeAsciiBat(join(outDir, '一键发布洁净看板到MySQL.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envCheckBat,
    '%PY_CMD% -X utf8 _launcher_ui.py mysql_pub_start',
    '%PY_CMD% -X utf8 migrate_mysql.py publish-dashboard --env-file mysql-config.env --operator cli',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);

  writeAsciiBat(join(outDir, '仅启动数据处理工具（MySQL版）.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envCheckBat,
    'set "PRICLENS_HOST=127.0.0.1"',
    'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
    'if not defined PRICLENS_PORT set "PRICLENS_PORT=8329"',
    '%PY_CMD% -X utf8 _launcher_ui.py banner_mysql_datatool 8329',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py 8329',
    '%PY_CMD% -X utf8 server.py --mode datatool --env-file mysql-config.env',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);

  writeAsciiBat(join(outDir, '仅启动纯看板服务（MySQL只读版）.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envCheckBat,
    'set "PRICLENS_HOST=0.0.0.0"',
    '%PY_CMD% -X utf8 _launcher_ui.py banner_mysql_dashboard 8321 --use-env-file',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py 8321 --use-env-file',
    '%PY_CMD% -X utf8 server.py --mode dashboard --lan --env-file mysql-config.env',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);

  writeAsciiBat(join(outDir, '查看MySQL数据状态.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envCheckBat,
    '%PY_CMD% -X utf8 migrate_mysql.py status --env-file mysql-config.env',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);

  writeAsciiBat(join(outDir, '从MySQL导出CSV备份.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envCheckBat,
    '%PY_CMD% -X utf8 _launcher_ui.py mysql_export_start',
    '%PY_CMD% -X utf8 migrate_mysql.py mysql-to-csv --data-dir data_export_from_mysql --env-file mysql-config.env --force',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);

  writeAsciiBat(join(outDir, '安装MySQL离线依赖.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    '%PY_CMD% -X utf8 _launcher_ui.py mysql_deps_info',
    'if exist "%~dp0wheels" (',
    '  %PY_CMD% -m pip install --no-index --find-links "%~dp0wheels" -r "%~dp0requirements-mysql.txt"',
    ') else (',
    '  %PY_CMD% -X utf8 _launcher_ui.py mysql_deps_missing',
    ')',
    'pause',
    'goto :eof',
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
} else {
  writeAsciiBat(join(outDir, '启动PriceLens（局域网共享）.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    'set "PRICLENS_HOST=0.0.0.0"',
    'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
    'if not defined PRICLENS_PORT set "PRICLENS_PORT=8321"',
    '%PY_CMD% -X utf8 _launcher_ui.py banner_lan 8321',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py 8321',
    '%PY_CMD% -X utf8 server.py',
    'pause',
    'goto :eof',
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);

  writeAsciiBat(join(outDir, '启动PriceLens（仅本机）.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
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

  writeAsciiBat(join(outDir, '仅启动数据处理工具.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    'set "PRICLENS_HOST=127.0.0.1"',
    'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
    'if not defined PRICLENS_PORT set "PRICLENS_PORT=8329"',
    '%PY_CMD% -X utf8 _launcher_ui.py banner_datatool 8329',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py 8329',
    '%PY_CMD% -X utf8 server.py --mode datatool --dashboard-data-dir "%~dp0data\\dashboard"',
    'pause',
    'goto :eof',
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);

  writeAsciiBat(join(outDir, '仅启动纯看板服务（只读）.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    'set "PRICLENS_HOST=0.0.0.0"',
    'if not defined PRICLENS_PORT set "PRICLENS_PORT=8321"',
    '%PY_CMD% -X utf8 _launcher_ui.py banner_dashboard 8321',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py 8321',
    '%PY_CMD% -X utf8 server.py --mode dashboard --lan --dashboard-data-dir "%~dp0data\\dashboard"',
    'pause',
    'goto :eof',
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
}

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

if (!mysqlMode) {
  writeAsciiBat(join(outDir, '重建数据.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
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

  writeAsciiBat(join(outDir, '安装依赖.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    'echo PriceLens server uses Python 3.10+ stdlib only; no third-party packages are required.',
    'echo If a future release needs wheels, place the wheels folder beside this script and run it again.',
    'if exist "%~dp0wheels" (',
    '  %PY_CMD% -m pip install --no-index --find-links "%~dp0wheels" -r "%~dp0requirements.txt"',
    ')',
    'pause',
    'goto :eof',
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
}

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
    cpSync(dataDir, tmpDataDir, { recursive: true });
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
      await exited;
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
  if (smoke.pack?.kind !== 'pricelens-data-pack' || smoke.pack?.v !== 2) problems.push('数据包类型/版本不对');
  if (smoke.pack?.meta?.dashboardClean !== true || smoke.pack?.meta?.schemaMode !== 'dashboard') {
    problems.push(`默认 /api/pack 非洁净看板层（dashboardClean=${smoke.pack?.meta?.dashboardClean}, schemaMode=${smoke.pack?.meta?.schemaMode}）`);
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
const dirtyFiles = git(['status', '--porcelain']).split('\n').filter(Boolean);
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
    mysqlMode ? `PriceLens 服务器版 · MySQL 后端版（Scheme A 双模存储）` : `PriceLens 服务器版（内网局域网共享部署）`,
    `构建时间：${builtAt}`,
    `代码版本：${git(['rev-parse', 'HEAD']) || '未知'}（分支 ${git(['rev-parse', '--abbrev-ref', 'HEAD']) || '未知'}）`,
    versionDirtyNote(dirtyFiles),
    ``,
    `数据（data/tables，${TABLE_NAMES.length} 张表）：`,
    ...inventory.tables.map((t) => `  ${t}`),
    smoke ? `  打包结果：周 ${(dims.time || []).length} · SKU ${(dims.product || []).length} · 对标 ${(dims.benchmark || []).length} · 打包时间 ${(smoke.pack?.generatedAt || '').slice(0, 19)}` : '  打包结果：（未冒烟）',
    ``,
    `装配环境：${pyVer}（${embeddedPy ? `已内置 Windows 64 位便携免安装 Python ${embeddedPy.version}，目标机无需安装 Python` : '目标机要求 Python 3.10+'}${mysqlMode ? `；MySQL 5.7+ / 8.0+；已内置 libs/pymysql${embeddedPy?.cryptoReady ? ' + libs/cryptography(win311)' : ''}` : '；CSV 独立版零数据库依赖，解压即用'}）`,
    `完整性校验：见 SHA256SUMS.txt`,
    ``,
  ].filter((l) => l !== undefined).join('\n'),
  'utf8',
);

// 包内重建与冒烟会让 Python 在包根生成 __pycache__ —— 算校验和之前清掉
rmSync(join(outDir, '__pycache__'), { recursive: true, force: true });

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

// ---- 使用说明（须在 SHA256SUMS.txt 之前写入，使校验清单覆盖全部文件）----
if (mysqlMode) {
  const mysqlGuide = `# PriceLens MySQL 版部署指南（Scheme A）· ${ymd}

版本与数据清单见 \`VERSION.txt\`；完整建表 DDL 见 \`schema.sql\`；文件校验见 \`SHA256SUMS.txt\`。

## 1. 环境与落地免安装说明

- **落地免安装（无需安装 Python）**：${embeddedPy ? `本包已在 \`python/\` 目录内置官方 Windows 64 位便携版 Python ${embeddedPy.version}，并预置 \`libs/pymysql\`${embeddedPy.cryptoReady ? ' 与 Windows 版 \`libs/cryptography\`' : ''}，无需安装 Python 或执行 pip，解压后直接双击脚本即可运行（若本机无内置 \`python/\`，脚本也会自动回退使用系统 Python 3.10+）。` : '需本机已安装 Python 3.10+（安装时勾选 Add Python to PATH）。'}
- **MySQL 5.7 / 8.0+**（UTF8MB4 / InnoDB，建议使用独立库 \`pricelens\`）；若目标机**没有 MySQL**，请直接使用 **CSV 独立免安装包**（内置数据文件，零数据库安装）。
- **驱动开箱即用**：本包已在 \`libs/pymysql/\` 内置纯 Python 版 PyMySQL${embeddedPy?.cryptoReady ? '，并预解压 Windows Python 3.11 专用 `cryptography` 扩展，直连 MySQL 8.0+ `caching_sha2_password` 无需额外装依赖' : ''}；若改用系统其他版本 Python（3.12+）且未开 SSL，可双击 \`安装MySQL离线依赖.bat\` 离线安装。

## 2. 快速启动（4 步）

1. **配置数据库连接**：复制 \`mysql-config.env.example\` 重命名为 \`mysql-config.env\`，修改里面的 \`PRICLENS_MYSQL_HOST / PORT / USER / PASSWORD / DATABASE\`（注释须单独成行）。
2. **首次建表、导入底数并初始化洁净看板层**：双击运行 \`初始化并导入MySQL.bat\`，会自动建库、建表（12 张工作表 + 10 张 \`pl_dashboard_*\` 洁净看板表 + 治理与发布元数据表），并将 \`data/tables/\` 当前全量 CSV 迁移进 MySQL、物化发布 \`pl_dashboard_*\` 且完成 \`tablesVersion\` 核对。
   - 若目标库已有旧数据需全量覆盖导入，可在命令行加 \`--force\` 执行：
     \`python -X utf8 migrate_mysql.py csv-to-mysql --data-dir data --env-file mysql-config.env --also-publish --force\`
3. **放行防火墙（局域网共享首次）**：右键 \`开放Windows防火墙端口8321.bat\` → 以管理员身份运行。
4. **按需选择启动方式（同一部署包支持三种启动入口）**：
   - **统一完整服务（推荐）**：局域网共享运行 \`启动PriceLens（MySQL版-局域网共享）.bat\`，仅本机运行 \`启动PriceLens（MySQL版-仅本机）.bat\`（正式看板默认读 \`pl_dashboard_*\`，管理工作台读工作层并支持 \`?preview=draft\` 草稿预检与「发布到看板」）；
   - **仅数据处理工具**：双击 \`仅启动数据处理工具（MySQL版）.bat\`（默认 \`127.0.0.1:8329\`，专注清洗/采信与一键发布）；
   - **仅纯看板只读服务**：双击 \`仅启动纯看板服务（MySQL只读版）.bat\`（默认 \`0.0.0.0:8321\`，只读 \`pl_dashboard_*\` 洁净层，无管理与写接口）。

## 3. MySQL 双层表结构清单（Scheme A · 12 工作表 + 10 洁净看板表 + 治理表）

可在 Navicat / DBeaver / BI 工具直接只读查询以下 \`utf8mb4\` InnoDB 表（所有字段均附带中文 COMMENT）：

| 业务表名 | MySQL 物理表名 | 说明 |
|---|---|---|
| 价格主表 | \`pl_price_main\` | 周×版本×采集日期×国×平台×店铺×SKU 事实表（工作层主源） |
| 销量表 | \`pl_sales\` | 周度销量事实表 |
| 对标表 | \`pl_benchmark\` | 我司主品与竞品对标排序 |
| 大促表 | \`pl_promo\` | 跨国促销档期 |
| 档位阶梯 | \`pl_tier\` | 产业价格档位分界点 |
| 时间匹配 | \`pl_time\` | ISO 周-月-季映射 |
| 产品树 | \`pl_product_tree\` | 产业/品牌/型号/系列/传播名/配置 |
| 链接运营表 | \`pl_links\` | 监控单元单链接台账（自动/人工双源） |
| 国家默认平台 | \`pl_country_default\` | 国家名录与默认平台 |
| 国家产业默认呈现 | \`pl_default_presentation\` | 默认呈现我司主品顺位 |
| 对比品牌配置 | \`pl_brand_order\` | 对比品牌顺位 |
| 补采任务 | \`pl_recrawl_tasks\` | 待补采/已补录/已取消任务队列 |

已发布洁净看板层物理表：\`pl_dashboard_price\`（28 列，保留 \`采集日期\` 与 \`行ID\`，剥离 \`版本 / 版本说明 / 采信 / 颜色 / 店铺\`）以及配套 9 张洁净维表（\`pl_dashboard_sales\` / \`pl_dashboard_benchmark\` 等）+ \`pl_dashboard_publish_meta\`。

系统治理表：\`pl_accounts\`（三层 RBAC 账号）、\`pl_analytics_events\`（访问运营流水）、\`pl_clean_log\`（清洁处理记录）、\`pl_backups\` / \`pl_backup_blobs\`（事务备份与回滚快照）、\`pl_kv_store\`（清洁阈值与清洗别名配置）。

## 4. 常用运维命令

- **手动将工作层（\`pl_*\`）发布到洁净看板层（\`pl_dashboard_*\`）**：双击 \`一键发布洁净看板到MySQL.bat\`
- **仅数据处理工具 / 仅纯看板服务**：可分别双击 \`仅启动数据处理工具（MySQL版）.bat\` 与 \`仅启动纯看板服务（MySQL只读版）.bat\` 独立启停
- **查看 MySQL 库状态与实时 \`tablesVersion\`**：双击 \`查看MySQL数据状态.bat\`
- **全量导出为 CSV 备份目录**：双击 \`从MySQL导出CSV备份.bat\`（输出至 \`data_export_from_mysql/\`）
- **仅导出建表 DDL**：\`python -X utf8 migrate_mysql.py export-ddl --database pricelens -o schema.sql\`
- **独立原始全量表离线清洗（配合 Agent）**：使用同级 \`raw-cleaner/clean_cli.py\` 与 \`raw-cleaner/AGENT_PROMPT.md\`，将原始全量表（含 \`color_size\`）离线清洗为「Raw 标准价格表（含店铺/颜色）」或「28 列展示明细表」后导入管理台

## 5. 架构运行边界与注意事项

- **双层隔离机制（工作层 vs 洁净看板层）**：管理台与大文件清洗写入只更新工作层（\`pl_*\`），未发布前不影响正在看正式看板的同事；管理员在管理台点「预检待发布看板」（\`?preview=draft\`）核对无误后，点「立即发布到看板」即可原子切换 \`pl_dashboard_*\`。
- **单应用实例内存缓存架构**：若通过外部 CLI 或独立进程修改/发布了 MySQL 数据，当前服务每 3 秒自动感知发布版本热刷新正式看板；若直接改写工作表，重启工作实例或触发管理台刷新即同步。
- **默认账号**：若 MySQL 中 \`pl_accounts\` 为空，首次启动将自动创建 \`admin / 123\` 等 6 个初始账号，请登录后立即在右上角修改密码。
- **交接文档与兜底提示词（\`交接文档/\`）**：
  - \`交接文档/${schemaXlsxName}\` 与 \`PriceAgent-1.0-数据表结构方案-IT交接版.md\`：面向内部 IT 的 10 张洁净看板表结构方案与 MySQL DDL（**不含采集版本/采信/颜色/店铺字段**，全量支持 6 大产业与穿戴/平板末层扁平拼接）；
  - \`交接文档/内部Agent价格采信与异常清洗提示词.md\`：面向已转成标准价格明细表的「颜色连贯 + 最平滑自动采信与异常清洗」即拷即用提示词（内含可执行维特比脚本）；
  - \`交接文档/内部Agent清洗与采信兜底提示词.md\`：面向原始全量表（含 \`color_size\`）离线拆字段的兜底提示词。
- web/ 前端静态文件共 ${distMb} MB（index.html + assets/ 下的 js / css）。
`;
  writeFileSync(join(outDir, 'MySQL部署说明.md'), mysqlGuide, 'utf8');
} else {
  const usage = `# PriceLens 内网服务器版（局域网共享部署）· ${ymd}`;
  writeFileSync(join(outDir, '使用说明.md'), `${usage}

版本与数据清单见 \`VERSION.txt\`；文件校验见 \`SHA256SUMS.txt\`。

## 1. 落地免安装 · 同一 WiFi / 局域网共享运行（Windows，解压即用）

**开箱免安装**：${embeddedPy ? `本包已在 \`python/\` 目录内置官方 Windows 64 位便携版 Python ${embeddedPy.version}，服务器纯标准库实现、数据采用本地 CSV 文件夹存储——**目标 Windows 电脑无需安装 Python、无需安装 MySQL、无需联网装任何依赖，解压后直接双击即可运行**。` : '环境要求：Python 3.10+（纯标准库实现，无需安装第三方依赖，无需 MySQL）。'}

- **访客免密看图**：打开浏览器后，普通同事可直接点击登录页的 **「以访客身份直接访问」** 查看全部价格走势与明细，**仅管理员数据配置与维护需要输入账号密码登录**。

1. **放行防火墙端口（仅首次需要）**：右键 \`开放Windows防火墙端口8321.bat\` → 选择 **以管理员身份运行**，看到 \`[OK]\` 即可关闭。脚本放行 TCP 8321 端口，并给本机的 Python 补一条同端口的放行规则（原因见下方提示）。
2. **启动局域网共享**：双击 \`启动PriceLens（局域网共享）.bat\`。本机浏览器会自动打开 \`http://localhost:8321\`，同时黑色控制台窗口会打印本机的局域网地址（例如 \`http://192.168.1.23:8321\`）。
3. **分享给同事**：把黑窗显示的 \`http://192.168.x.x:8321\` 发给连接**同一 WiFi / 局域网**的同事，对方在浏览器直接打开并登录即可使用。

> 若只需在本机单独使用、不想开放给局域网，请双击 \`启动PriceLens（仅本机）.bat\`（仅监听 \`127.0.0.1:8321\`）。
>
> **按角色拆开使用（同一包支持三种启动入口）**：
> - **统一完整服务（默认）**：\`启动PriceLens（局域网共享）.bat\` / \`启动PriceLens（仅本机）.bat\` —— 工作层（\`data/tables/\` 12 表）与正式看板层（\`data/dashboard/\` 10 表）严格隔离，支持「预检待发布看板」与一键「发布到看板」；
> - **仅数据处理工具**：\`仅启动数据处理工具.bat\`（默认 \`127.0.0.1:8329\`）—— 只开清洗/采信/配置与发布入口，写往 \`data/dashboard/\`；
> - **仅纯看板只读服务**：\`仅启动纯看板服务（只读）.bat\`（默认 \`0.0.0.0:8321\`）—— 仅挂载 \`data/dashboard/\` 10 张洁净看板表，无配置工具与管理接口。

> **首次启动若弹出「Windows 安全中心警报」（问是否允许 Python 通信）：请点「允许访问」。**
> 点「取消」会被 Windows 记成一条针对 Python 的**拦截**规则（拦截优先于放行），之后不再弹窗，同事也连不上。第 1 步的脚本已给本机 Python 预先放行，正常不会再弹。

## 2. 默认账号与三层权限

首次启动会自动生成 \`data/accounts.json\`（密码只存 PBKDF2-SHA256 加盐哈希，不存明文），内置 6 个初始账号：

| 账号 | 默认密码 | 角色 | 权限范围 |
|---|---|---|---|
| \`admin\` | \`123\` | 系统管理员（admin） | 全部功能：看图、数据管理、备份恢复、账号与权限管理、访问运营统计 |
| \`dickson\` | \`123\` | 系统管理员（admin） | 同上 |
| \`editor\` | \`123456\` | 数据维护员（operator） | 看图 + 数据管理（表查询/编辑/导入/导出/异常规则设置）；不可访问备份恢复、账号管理与访问运营 |
| \`viewer\` | \`123456\` | 业务访客（viewer） | 只读看图 + 修改自己密码；所有数据管理接口均拒绝（403） |
| \`priceagent@agent.com\` | \`priceagent\` | 业务访客（viewer） | 同上（只读看图，拒绝所有管理接口） |
| \`priceagent\` | \`123\` | 业务访客（viewer） | 同上（只读看图，拒绝所有管理接口） |

**安全提示**：
- **首次登录后请立刻在右上角菜单修改默认密码**（新密码不少于 6 位）。
- 管理员可在「数据管理 → **账号与权限**」随时新增团队成员、分配角色、重置密码、停用或删除账号（停用/改角色/重置密码后对方会话立即失效）。
- 同一 IP + 账号 5 分钟内连续输错密码 10 次会自动触发防爆破限流（429），5 分钟后自动解除。

## 3. 访问运营看板（管理员专属）

管理员可在「数据管理 → **访问运营**」查看团队使用情况：
- 核心指标：总访问量、独立访客数、独立 IP 数、今日访问 / 活跃人数、近 7 天活跃人数、登录成功/失败次数、导出次数。
- 趋势与分布：按日趋势、按成员活跃排行、按页面与国家分布、最近 100 条访问与操作流水。
- 支持一键导出 UTF-8 CSV 明细（Excel 直接打开无乱码）；原始日志滚动保存在 \`data/analytics-events.jsonl\`。

## 4. 包里带了什么

- **前端 + 服务器**：同一套代码构建，与 \`VERSION.txt\` 中的代码版本一致。
- **${TABLE_NAMES.length} 张工作表 + 10 张洁净看板表**：
  - 工作层 \`data/tables/\`（${inventory.tables.join('、')}）；
  - 已发布洁净看板层 \`data/dashboard/\`（28 列 \`看板价格表.csv\` 共 ${dashManifest.dashboardPriceRows} 行，已剥离 \`版本 / 版本说明 / 采信 / 颜色 / 店铺\`，保留 \`采集日期\` 与 \`行ID\`），开箱即可只读提供正式看板。
- **交接文档与兜底提示词（\`交接文档/\`）**：
  - \`交接文档/${schemaXlsxName}\` 与 \`PriceAgent-1.0-数据表结构方案-IT交接版.md\`：面向内部 IT 的 10 张洁净表结构方案（无采集版本字段，全量支持 6 大产业与中国区京东）；
  - \`交接文档/内部Agent价格采信与异常清洗提示词.md\`：面向标准价格明细表的「颜色连贯 + 最平滑自动采信」即拷即用提示词；
  - \`交接文档/内部Agent清洗与采信兜底提示词.md\`：面向原始全量表拆字段的离线清洗兜底提示词。

## 5. 日常维护、大文件直导与离线 CLI

- **三层数据处理链路（标准清晰解耦）**：
  1. **原始全量表离线清洗（\`raw-cleaner/\` + Agent）**：含 \`color_size\` 等非标列的原始全量表请先在包内 \`raw-cleaner/\` 运行 \`python -X utf8 raw-cleaner/clean_cli.py preview/clean/verify\`（配合 \`raw-cleaner/AGENT_PROMPT.md\` 人工确认清单），产出「Raw 标准价格表」或「28 列展示明细表」。主系统数据管理台会自动识别并拦截误传的原始全量表。
  2. **标准导入 + 维表影响核对**：「数据管理 → **价格明细** → **导入**」支持自动识别并导入 **28 列展示明细表** 或 **Raw 标准价格表（含店铺/颜色）**，在增量和整表替换两种模式下均自动触发「维表影响与实体核对」（相近型号归并、新产品、**已有型号新增配置**、新国家/平台、缺失周次）。
  3. **展示明细 CRUD 与 Raw 清洗确认**：默认视图「展示明细（28 列）」支持直接增删改查并自动实时刷新看板；「Raw 清洗确认」用于对多店铺/多颜色/多采集日期候选与明显环比异常做裁决确认，点击「确认清洗并写入展示明细」即可原子写入 28 列展示明细并支持一键撤销。
- **链接自动同步与单链接维护**：「产品覆盖 → 明细表格」已升级为 15 列单链接台账，价格数据入库会自动同步每个 \`国家 × 产业 × 平台 × 型号 × 配置\` 的最新有效链接（保留\`人工\`链接不被覆盖），并支持一键「同步最新链接」。
- **在线维护与批量纠偏**：「价格明细 → 裁决」支持「全选可切正常项 + 批量切至正常候选」及批量改价/补采；保存即自动重建数据包，全员刷新即刻生效。
- **备份恢复与离线编辑**：每次写入前自动备份至 \`data/backups/\`，管理员可在「备份恢复」一键回滚；服务器停机时若直接替换 \`data/tables/*.csv\`，**请先运行 \`重建数据.bat\`**（自动执行列数与关键列校验、将 \`价格主表.csv\` 折叠同步至 \`data/dashboard/\` 洁净看板层并刷新 \`data/latest-pack.json\`，且执行发布后一致性自检；异常坏行明细落盘至 \`data/rejects/\`），再重启服务器刷新浏览器即可在正式看板看到新数据。若 \`data/tables/看板价格表.csv\` 存在（用户在管理台直接维护的展示明细单真源），重建会保留它而不被 \`价格主表.csv\` 覆盖。
- **销量口径提示**：\`publish-manifest.json\` 同时记录 \`tableCounts["销量表"]\`（原始销量表总行数）与 \`effectiveSalesRows\`（按当前价格数据在售型号过滤后的有效销量行，与 \`pack.meta.salesCount\` 一致）。

## 6. 部署后验证清单

- [ ] 右键管理员运行 \`开放Windows防火墙端口8321.bat\` 提示成功
- [ ] 双击 \`启动PriceLens（局域网共享）.bat\` 后本机浏览器打开且价格走势有图
- [ ] 同 WiFi 另一台电脑/手机打开黑窗显示的 \`http://192.168.x.x:8321\` 能正常访问
- [ ] 用 \`admin\` / \`123\` 登录修改密码，并在「账号与权限」为同事创建账号
- [ ] 在「访问运营」能看到登录与页面浏览记录

## 7. 常见问题

- **端口 8321 被占用 / 重复双击启动**：服务器已启用 \`data/server.pid\` 单实例 PID 锁与 Windows 独占端口绑定，若已有实例在运行会明确提示 PID；换端口请设环境变量后启动（\`set PRICLENS_PORT=8322\` 后再运行 bat）。
- **提示 WindowsApps 占位符或找不到 Python**：到 Windows「设置 → 应用 → 高级应用设置 → 应用执行别名」关闭 \`python.exe\` / \`python3.exe\` 开关，或安装 Python 3.10+（启动脚本按 \`py -3\` → 非商店 \`python\` → \`%LocalAppData%\\Programs\\Python\\Python3*\` 三级自动探测）。
- **超大 xlsx（>1GB 解压）需再放宽限制**：在启动 \`bat\` 前执行 \`set PRICLENS_MAX_UNPACKED_MB=2048\` 即可覆盖默认 1024 MB 上限。
- **同事打不开局域网地址**：①确认两台设备连同一 WiFi/网段（访客 WiFi 常开 AP 隔离）；②确认已管理员运行 \`开放Windows防火墙端口8321.bat\`；③确认启动黑窗没有被关闭；④若之前在「Windows 安全中心警报」里点过「取消」：Windows 留了一条拦截 Python 的规则，需要管理员到「控制面板 → 系统和安全 → Windows Defender 防火墙 → 允许应用通过防火墙 → 更改设置」勾上 Python 后确定（或在「高级设置 → 入站规则」里删掉针对 Python 的「阻止」规则），再重启局域网共享 bat。
- **双击 bat 一闪就关 / 中文乱码 / 提示找不到命令**：在包文件夹的地址栏输入 \`cmd\` 回车，手动启动：\`python -X utf8 server.py --lan\`（仅本机用则去掉 \`--lan\`）。防火墙可在「高级安全 Windows Defender 防火墙 → 入站规则 → 新建规则 → 端口 → TCP 8321 → 允许连接」手动放行。
- web/ 前端静态文件共 ${distMb} MB（index.html + assets/ 下的 js / css）。
`, 'utf8');
}

if (withWheels && !mysqlMode) {
  console.log('[server-bundle] --with-wheels：下载 win_amd64 离线轮子（当前零依赖，仅备未来）…');
  const wheelsDir = join(outDir, 'wheels');
  mkdirSync(wheelsDir, { recursive: true });
  const dl = spawnSync(
    'python3',
    ['-m', 'pip', 'download', '--dest', wheelsDir, '--platform', 'win_amd64', '--python-version', '3.11', '--only-binary=:all:', 'openpyxl'],
    { stdio: 'inherit' },
  );
  if (dl.status !== 0) console.warn('[server-bundle] wheels 下载失败（不影响主装配）');
  writeFileSync(join(outDir, 'requirements.txt'), ['openpyxl  # 当前引擎纯标准库；此文件为未来扩展预留', ''].join('\n'), 'utf8');
}

// ---- 校验所有 .bat 纯 ASCII / CRLF / 无 BOM，并生成校验和（覆盖 说明文档 与可选 wheels/） ----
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
    'import os, sys, zipfile\nsrc, dst = sys.argv[1], sys.argv[2]\nroot = os.path.basename(src)\nwith zipfile.ZipFile(dst, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:\n  for r, _, fs in os.walk(src):\n    for f in sorted(fs):\n      p = os.path.join(r, f)\n      zf.write(p, os.path.join(root, os.path.relpath(p, src)))',
    outDir,
    zipPath,
  ],
  { stdio: 'inherit' },
);
if (zipRes.status !== 0 || !existsSync(zipPath)) die(`生成发布压缩包失败：${zipPath}`);

console.log(`[server-bundle] 装配完成 → ${outDir}`);
console.log(`[server-bundle]   压缩包 → ${zipPath} (${mbOf(zipPath)} MB)`);
console.log(`[server-bundle]   ${serverPy.join(' / ')}（${embeddedPy ? `已内置落地免安装 Python ${embeddedPy.version}` : '使用目标机 Python 3.10+'}${mysqlMode ? ' · libs/pymysql + cryptography + schema.sql' : ' · 纯 stdlib 零依赖'}）`);
console.log(`[server-bundle]   web/（前端静态文件共 ${distMb} MB）`);
console.log(`[server-bundle]   data/：${inventory.tables.join(' · ')} · data/dashboard/ ${dashManifest.dashboardPriceRows} 行 · 打包结果 ${mbOf(join(dataDir, 'latest-pack.json'))} MB`);
if (mysqlMode) {
  console.log('[server-bundle]   初始化并导入MySQL.bat / 一键发布洁净看板到MySQL.bat / 启动PriceLens（MySQL版-局域网共享）.bat / 启动PriceLens（MySQL版-仅本机）.bat / 仅启动数据处理工具（MySQL版）.bat / 仅启动纯看板服务（MySQL只读版）.bat / 查看MySQL数据状态.bat / 从MySQL导出CSV备份.bat / 安装MySQL离线依赖.bat / MySQL部署说明.md');
} else {
  console.log('[server-bundle]   启动PriceLens（局域网共享）.bat / 启动PriceLens（仅本机）.bat / 仅启动数据处理工具.bat / 仅启动纯看板服务（只读）.bat / 开放Windows防火墙端口8321.bat / 重建数据.bat / 使用说明.md / VERSION.txt / SHA256SUMS.txt');
}
console.log(`[server-bundle]   整包 ${totalMb.toFixed(1)} MB（zip ${mbOf(zipPath)} MB）· 清单指纹 ${manifestHash}`);
console.log(mysqlMode
  ? '[server-bundle] 拷整个文件夹到内部 Windows 机，复制 mysql-config.env.example 为 mysql-config.env 并填好连接后，运行「初始化并导入MySQL.bat」再启动。'
  : '[server-bundle] 拷整个文件夹到内部 Windows 机，管理员运行一次防火墙脚本后双击「启动PriceLens（局域网共享）.bat」即用。');
