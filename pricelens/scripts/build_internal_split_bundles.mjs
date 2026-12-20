// ============================================================
// 内网拆分双端部署包装配器（CSV / MySQL 双模）：
//   npm run server:bundle:split -- [--no-build] [--no-smoke] [--with-wheels] [--force]
//   npm run server:bundle:split:mysql -- [--no-build] [--no-smoke] [--force]
// 产出位于仓库根 PriceLens-Server/：
//   CSV 模式：
//     - PriceAgent-Dashboard-<YYYYMMDD>/  （+ .zip）：纯看板端（dist-dashboard + 10 张洁净看板表 + --mode dashboard）
//     - PriceAgent-DataTool-<YYYYMMDD>/   （+ .zip）：数据配置与清洗工具（dist-datatool + 12 张工作表 + --mode datatool）
//   MySQL 模式：
//     - PriceAgent-Dashboard-MySQL-<YYYYMMDD>/ （+ .zip）
//     - PriceAgent-DataTool-MySQL-<YYYYMMDD>/  （+ .zip）
// ============================================================
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { ASCII_BAT_HEADER, CRLF, ERR_NO_PYTHON_FOOTER, PY_CHECK_LINES, assertAllBatsPureAscii, writeAsciiBat } from './win_bat_utils.mjs';
import { embedWindowsPython } from './win_python_embed.mjs';

const here = dirname(fileURLToPath(import.meta.url)); // pricelens/scripts
const pricelensRoot = resolve(here, '..'); // pricelens/
const repoRoot = resolve(pricelensRoot, '..'); // 仓库根
const serverDir = join(pricelensRoot, 'server');
const liveData = join(serverDir, 'data');
const liveTables = join(liveData, 'tables');

const noBuild = process.argv.includes('--no-build');
const noSmoke = process.argv.includes('--no-smoke');
const noPython = process.argv.includes('--no-python');
const embedPython = !noPython;
const mysqlMode = process.argv.includes('--mysql');
const forceOverwrite = process.argv.includes('--force');

const die = (msg) => {
  console.error(`[split-bundle] ${msg}`);
  process.exit(1);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );

const today = new Date();
const ymd = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`;
const dashName = mysqlMode ? `PriceAgent-Dashboard-MySQL-${ymd}` : `PriceAgent-Dashboard-${ymd}`;
const toolName = mysqlMode ? `PriceAgent-DataTool-MySQL-${ymd}` : `PriceAgent-DataTool-${ymd}`;
const bundlesRoot = join(repoRoot, 'PriceLens-Server');
const dashOutDir = join(bundlesRoot, dashName);
const toolOutDir = join(bundlesRoot, toolName);
const dashZipPath = join(bundlesRoot, `${dashName}.zip`);
const toolZipPath = join(bundlesRoot, `${toolName}.zip`);

// 1. 构建两套前端产物（dist-dashboard 与 dist-datatool，均剥离静态工作层种子数据）
const viteJs = join(pricelensRoot, 'node_modules', 'vite', 'bin', 'vite.js');
if (!noBuild) {
  console.log('[split-bundle] 构建纯看板前端（VITE_APP_SURFACE=dashboard → dist-dashboard）…');
  const b1 = spawnSync(process.execPath, [viteJs, 'build'], {
    cwd: pricelensRoot,
    env: { ...process.env, VITE_SERVER_BUNDLE: '1', VITE_APP_SURFACE: 'dashboard' },
    stdio: 'inherit',
  });
  if (b1.status !== 0) die('build:dashboard 失败');

  console.log('[split-bundle] 构建数据配置工具前端（VITE_APP_SURFACE=datatool → dist-datatool）…');
  const b2 = spawnSync(process.execPath, [viteJs, 'build'], {
    cwd: pricelensRoot,
    env: { ...process.env, VITE_SERVER_BUNDLE: '1', VITE_APP_SURFACE: 'datatool' },
    stdio: 'inherit',
  });
  if (b2.status !== 0) die('build:datatool 失败');
} else {
  console.log('[split-bundle] --no-build：复用现有 dist-dashboard/ 与 dist-datatool/');
}

const distDashboardDir = join(pricelensRoot, 'dist-dashboard');
const distDataToolDir = join(pricelensRoot, 'dist-datatool');
if (!existsSync(join(distDashboardDir, 'index.html'))) die('缺少 dist-dashboard/index.html');
if (!existsSync(join(distDataToolDir, 'index.html'))) die('缺少 dist-datatool/index.html');

// 静态包体审计：纯看板产物绝不能夹带管理/清洗/发布代码或接口字面量
const dashAssetFiles = walk(join(distDashboardDir, 'assets')).filter((p) => /\.(?:js|css)$/i.test(p));
const forbiddenDashMarkers = [
  'PublishDashboardModal',
  '/api/price/commit-raw',
  '/api/publish/dashboard',
  '/api/publish/status',
  '/api/publish/export-bundle',
];
for (const file of dashAssetFiles) {
  const txt = readFileSync(file, 'utf8');
  for (const marker of forbiddenDashMarkers) {
    if (txt.includes(marker)) {
      die(`安全检查失败：纯看板构建产物 ${relative(distDashboardDir, file)} 包含禁止的管理端标识 ${marker}`);
    }
  }
}
for (const checkDir of [distDashboardDir, distDataToolDir]) {
  for (const file of walk(join(checkDir, 'assets')).filter((p) => /\.js$/i.test(p))) {
    const szMb = statSync(file).size / 1024 / 1024;
    if (szMb > 4.0) {
      die(`安全检查失败：构建产物 ${relative(pricelensRoot, file)} 体积异常（${szMb.toFixed(2)} MB > 4 MB），疑似夹带静态工作层数据包`);
    }
  }
}
console.log(`[split-bundle] 纯看板产物体检通过（${dashAssetFiles.length} 个资源文件零管理端代码残留）`);

// F-73 运行态覆盖防护
for (const dir of [dashOutDir, toolOutDir]) {
  const d = join(dir, 'data');
  if (
    !forceOverwrite &&
    (existsSync(join(d, 'accounts.json')) || existsSync(join(d, 'backups')) || existsSync(join(d, 'agent-providers.json')))
  ) {
    die(`输出目录已存在运行时数据：${dir}\n请先备份，或显式传入 --force 覆盖。`);
  }
}

for (const dir of [dashOutDir, toolOutDir]) rmSync(dir, { recursive: true, force: true });
rmSync(dashZipPath, { force: true });
rmSync(toolZipPath, { force: true });
mkdirSync(join(dashOutDir, 'data'), { recursive: true });
mkdirSync(join(toolOutDir, 'data', 'tables'), { recursive: true });

// 2. 拷贝后端 Python 模块（dashboard + datatool 各自独立可执行）
const serverPy = readdirSync(serverDir)
  .filter((n) => n.endsWith('.py') && !n.startsWith('test_'))
  .sort();
for (const targetDir of [dashOutDir, toolOutDir]) {
  for (const f of serverPy) copyFileSync(join(serverDir, f), join(targetDir, f));
}
const rawCleanerSrc = join(repoRoot, 'tools', 'raw-cleaner');
if (existsSync(rawCleanerSrc)) {
  cpSync(rawCleanerSrc, join(toolOutDir, 'raw-cleaner'), {
    recursive: true,
    filter: (src) => !/(?:^|[\\/])__pycache__(?:$|[\\/])|\.pyc$/i.test(src),
  });
}
const embedExtSrc = join(pricelensRoot, 'embed-helper-extension');
if (existsSync(embedExtSrc)) {
  cpSync(embedExtSrc, join(toolOutDir, 'embed-helper-extension'), { recursive: true });
}

cpSync(distDashboardDir, join(dashOutDir, 'web'), { recursive: true });
cpSync(distDataToolDir, join(toolOutDir, 'web'), { recursive: true });

// 3. 准备 DataTool 完整 12 张工作表 + Dashboard 10 张洁净看板表
const schemaInfo = JSON.parse(
  execFileSync(
    'python3',
    [
      '-X',
      'utf8',
      '-c',
      'import json, sys; sys.path.insert(0, sys.argv[1]); from tables import TABLES, DASHBOARD_TABLES; print(json.dumps({"work": {k: v["columns"] for k, v in TABLES.items()}, "dash": {k: v["columns"] for k, v in DASHBOARD_TABLES.items()}}, ensure_ascii=False))',
      serverDir,
    ],
    { encoding: 'utf8' },
  ),
);
const WORK_TABLES = Object.keys(schemaInfo.work);
const DASH_TABLES = Object.keys(schemaInfo.dash);

for (const t of WORK_TABLES) {
  const src = join(liveTables, `${t}.csv`);
  const dst = join(toolOutDir, 'data', 'tables', `${t}.csv`);
  if (existsSync(src)) {
    copyFileSync(src, dst);
  } else {
    writeFileSync(dst, `\uFEFF${schemaInfo.work[t].join(',')}\n`, 'utf8');
  }
}
const liveDashPriceCsv = join(liveTables, '看板价格表.csv');
if (existsSync(liveDashPriceCsv)) {
  copyFileSync(liveDashPriceCsv, join(toolOutDir, 'data', 'tables', '看板价格表.csv'));
  console.log('[split-bundle] 已保留工作层直维表：data/tables/看板价格表.csv');
}
const RUNTIME_CONFIG_JSONS = ['spec-governance.json', 'clean-config.json', 'manual-display-locks.json', 'raw-aliases.json', 'ops-platforms.json'];
const copiedConfigs = [];
for (const cfgName of RUNTIME_CONFIG_JSONS) {
  const cfgSrc = join(liveData, cfgName);
  if (existsSync(cfgSrc)) {
    copyFileSync(cfgSrc, join(toolOutDir, 'data', cfgName));
    copiedConfigs.push(cfgName);
  }
}
if (copiedConfigs.length) {
  console.log(`[split-bundle] 已同步 DataTool 工作层治理与运行配置：${copiedConfigs.join('、')}`);
}

// 用工作表目录物化洁净看板数据目录
const matOut = execFileSync(
  'python3',
  [
    '-X',
    'utf8',
    '-c',
    [
      'import os, json, sys',
      'sys.path.insert(0, sys.argv[1])',
      'import storage, dashboard_publish',
      'st = storage.CsvStorage(sys.argv[2])',
      'work_tbls = {t: st.load_table(t)[1] for t in storage.T.TABLES}',
      'has_direct = os.path.exists(storage.T.table_path(sys.argv[2], storage.T.DASHBOARD_PRICE_TABLE))',
      'if has_direct:',
      '    work_tbls[storage.T.DASHBOARD_PRICE_TABLE] = st.load_table(storage.T.DASHBOARD_PRICE_TABLE)[1]',
      'manifest, _ = dashboard_publish.publish_to_csv_dir(work_tbls, sys.argv[3], operator="split-bundle", from_raw=(not has_direct), dashboard_source=("direct-maintained" if has_direct else "from-raw"))',
      'print(json.dumps(manifest, ensure_ascii=False))',
    ].join('\n'),
    serverDir,
    join(toolOutDir, 'data'),
    join(dashOutDir, 'data'),
  ],
  { encoding: 'utf8' },
);
const seedManifest = JSON.parse(matOut.trim());
console.log(
  `[split-bundle] 洁净看板物化完成：工作 ${seedManifest.workPriceRows} 行 → 看板 ${seedManifest.dashboardPriceRows} 行（折叠 ${seedManifest.collapsedVersions} 条多版本，采信生效 ${seedManifest.trustedUsedCount} 组）`,
);

// 校验看板 data/tables 洁净度（只含 10 表、不含工作表、不含版本/采信/颜色/店铺列、保留采集日期）
const dashCsvFiles = readdirSync(join(dashOutDir, 'data', 'tables')).filter((n) => n.endsWith('.csv')).sort();
const expectedDashCsvFiles = DASH_TABLES.map((t) => `${t}.csv`).sort();
if (JSON.stringify(dashCsvFiles) !== JSON.stringify(expectedDashCsvFiles)) {
  die(`纯看板 tables 目录不符合 10 表约束：${dashCsvFiles.join(', ')}`);
}
for (const forbidden of ['价格主表.csv', '链接运营表.csv', '补采任务.csv']) {
  if (existsSync(join(dashOutDir, 'data', 'tables', forbidden))) {
    die(`安全检查失败：纯看板包中不能包含 ${forbidden}`);
  }
}
const dashPriceHeader = readFileSync(join(dashOutDir, 'data', 'tables', '看板价格表.csv'), 'utf8')
  .replace(/^\uFEFF/, '')
  .split(/\r?\n/, 1)[0]
  .split(',');
if (!dashPriceHeader.includes('采集日期')) die('看板价格表.csv 缺少「采集日期」列');
for (const col of ['版本', '版本说明', '采信', '颜色', '店铺']) {
  if (dashPriceHeader.includes(col)) die(`看板价格表.csv 禁止包含列「${col}」`);
}

// 4. 在各自包内 --rebuild 验证
for (const [label, dir, mode] of [
  ['Dashboard', dashOutDir, 'dashboard'],
  ['DataTool', toolOutDir, 'datatool'],
]) {
  console.log(`[split-bundle] ${label} 包内打包校验（server.py --rebuild --mode ${mode}）…`);
  const env = { ...process.env, PRICLENS_HOST: '127.0.0.1', PRICLENS_DATA_DIR: join(dir, 'data'), PRICLENS_APP_MODE: mode };
  delete env.PRICLENS_RANDOM_INIT_PASSWORD;
  const rb = spawnSync('python3', ['-X', 'utf8', 'server.py', '--rebuild', '--mode', mode], {
    cwd: dir,
    env,
    stdio: 'inherit',
  });
  if (rb.status !== 0) die(`${label} 包内打包失败`);
  rmSync(join(dir, 'data', 'accounts.json'), { force: true });
  rmSync(join(dir, 'data', 'analytics-events.jsonl'), { force: true });
  rmSync(join(dir, 'data', 'server.pid'), { force: true });
  rmSync(join(dir, 'data', `server-${mode}.pid`), { force: true });
}

// 5. MySQL 双模依赖注入（libs/pymysql + win_amd64 wheels + DDL + env 示例）
function setupMysqlAssets(targetDir, { ddlArgs, ddlFilename, defaultPort, appMode }) {
  const ddlRes = spawnSync(
    'python3',
    ['-X', 'utf8', 'migrate_mysql.py', 'export-ddl', ...ddlArgs, '--database', 'pricelens', '-o', ddlFilename],
    { cwd: targetDir, stdio: 'inherit' },
  );
  if (ddlRes.status !== 0) die(`导出 ${ddlFilename} 失败`);

  const libsDir = join(targetDir, 'libs');
  const wheelsDir = join(targetDir, 'wheels');
  mkdirSync(libsDir, { recursive: true });
  mkdirSync(wheelsDir, { recursive: true });

  const tmpDl = mkdtempSync(join(tmpdir(), 'pl-split-whl-'));
  try {
    const dlPure = spawnSync('python3', ['-m', 'pip', 'download', '--dest', tmpDl, '--no-deps', 'PyMySQL'], {
      stdio: 'inherit',
    });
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
      const pyPath = execFileSync(
        'python3',
        ['-X', 'utf8', '-c', 'import os, pymysql; print(os.path.dirname(pymysql.__file__))'],
        { encoding: 'utf8' },
      ).trim();
      if (existsSync(pyPath)) cpSync(pyPath, join(libsDir, 'pymysql'), { recursive: true });
    }
    if (!existsSync(join(libsDir, 'pymysql', '__init__.py'))) {
      die(`MySQL 包缺少 libs/pymysql（目标 ${targetDir}）`);
    }
  } finally {
    rmSync(tmpDl, { recursive: true, force: true });
  }

  let wheelOkVersions = 0;
  for (const pyVerTarget of ['3.10', '3.11', '3.12', '3.13', '3.14']) {
    const dlWin = spawnSync(
      'python3',
      [
        '-m',
        'pip',
        'download',
        '--dest',
        wheelsDir,
        '--platform',
        'win_amd64',
        '--python-version',
        pyVerTarget,
        '--only-binary=:all:',
        'PyMySQL',
        'cryptography',
      ],
      { stdio: 'inherit' },
    );
    if (dlWin.status === 0) wheelOkVersions++;
  }
  if (wheelOkVersions === 0) {
    console.warn(`[split-bundle] win_amd64 wheels 下载部分跳过（${appMode}）`);
  }
  writeFileSync(join(targetDir, 'requirements-mysql.txt'), ['PyMySQL>=1.1.0', 'cryptography>=42.0.0', ''].join('\n'), 'utf8');
  writeFileSync(
    join(targetDir, 'mysql-config.env.example'),
    CRLF([
      `# PriceAgent (${appMode}) MySQL 连接配置模板`,
      '# 1. 复制本文件并重命名为：mysql-config.env',
      '# 2. 修改下方 MySQL 连接信息（注释必须单独成行）',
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
      '# 或者改用单行连接串（优先级高于上方分项配置）：',
      '# PRICLENS_DB_URL=mysql://pricelens:PleaseChangeMe!@127.0.0.1:3306/pricelens?charset=utf8mb4',
      '',
      `PRICLENS_APP_MODE=${appMode}`,
      `PRICLENS_PORT=${defaultPort}`,
      '',
    ]),
    'utf8',
  );
}

if (mysqlMode) {
  setupMysqlAssets(dashOutDir, {
    ddlArgs: ['--dashboard-only'],
    ddlFilename: 'schema-dashboard.sql',
    defaultPort: '8321',
    appMode: 'dashboard',
  });
  setupMysqlAssets(toolOutDir, {
    ddlArgs: [],
    ddlFilename: 'schema.sql',
    defaultPort: '8329',
    appMode: 'datatool',
  });
}

// 6. Windows 启动脚本与防踩坑辅助（100% 纯 ASCII .bat + UTF-8 _launcher_ui.py 中文输出）
const openBrowserScript = (defaultPort) =>
  [
    'import os, sys, time, urllib.request, webbrowser',
    `default_port = "${defaultPort}"`,
    'p = (os.environ.get("PRICLENS_PORT") or os.environ.get("PRICELENS_PORT") or "").strip()',
    'if not p and "--use-env-file" in sys.argv and os.path.isfile("mysql-config.env"):',
    '    try:',
    '        import storage',
    '        vals = storage.load_env_file("mysql-config.env", override=False)',
    '        p = (vals.get("PRICLENS_PORT") or vals.get("PRICELENS_PORT") or "").strip()',
    '    except Exception:',
    '        pass',
    'p = p or default_port',
    'u = f"http://127.0.0.1:{p}"',
    'opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))',
    'ready = False',
    'for _ in range(60):',
    '    time.sleep(1)',
    '    try:',
    '        with opener.open(u + "/api/ping", timeout=2) as resp:',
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

const writeSplitLauncherUi = (dir) => {
  const script = [
    'import os, sys',
    'cmd = sys.argv[1] if len(sys.argv) > 1 else ""',
    'if cmd == "missing_env":',
    '    print("[!] 请先复制 mysql-config.env.example 为 mysql-config.env 并填写数据库连接信息。")',
    'elif cmd == "missing_wheels":',
    '    print("[!] 缺少 wheels\\\\ 目录，请联网执行 pip install -r requirements-mysql.txt。")',
    'elif cmd == "op_failed":',
    '    print("\\n[!] 执行失败，请检查上方错误信息。")',
    'elif cmd == "dash_dir_info":',
    '    d = os.environ.get("PRICLENS_DASHBOARD_DATA_DIR", "")',
    '    if d.endswith("published"):',
    '        print(f"[提示] 未在同级或上级目录检测到独立看板端目录，发布产物将写入本目录：{d}")',
    '    else:',
    '        print(f"[已联动独立看板目录] 发布目标：{d}")',
    'elif cmd == "init_dash_mysql":',
    '    import storage',
    '    storage.load_env_file("mysql-config.env", override=False)',
    '    cfg = storage.resolve_mysql_config()',
    '    if not cfg:',
    '        print("[!] mysql-config.env 未配置有效的 MySQL 连接（PRICLENS_STORAGE=mysql 或 PRICLENS_DB_URL）", file=sys.stderr)',
    '        sys.exit(1)',
    '    ms = storage.MySqlStorage(cfg, data_dir="data", ensure_schema_on_init=False, dashboard_only=True)',
    '    try:',
    '        ms.ensure_database()',
    '        ms.ensure_schema()',
    '        existing_meta = ms.load_dashboard_publish_meta()',
    '        if existing_meta and "--force" not in sys.argv:',
    '            print("[!] 目标 MySQL 已存在已发布的看板数据（publishVersion=" + str(existing_meta.get("publishVersion") or "") + "）。如需覆盖请加 --force。", file=sys.stderr)',
    '            sys.exit(2)',
    '        csv_s = storage.CsvStorage("data")',
    '        tbls = csv_s.load_dashboard_tables()',
    '        meta = csv_s.load_dashboard_publish_meta() or {"schemaMode": "dashboard", "publishVersion": "init"}',
    '        ms.commit_dashboard_tables(tbls, meta)',
    '        print("[OK] 看板 MySQL 10 张洁净表与初始数据就绪：", len(tbls["看板价格表"]), "行")',
    '    finally:',
    '        ms.close()',
    '',
  ].join('\n');
  writeFileSync(join(dir, '_launcher_ui.py'), script, 'utf8');
};

const writeFirewallBat = (dir, portNum, ruleTitle) => {
  writeAsciiBat(join(dir, '防火墙放行（管理员）.bat'), [
    ...ASCII_BAT_HEADER,
    'net session >nul 2>&1',
    'if errorlevel 1 (',
    '  echo [ERROR] Please right-click this script and select "Run as administrator".',
    '  pause',
    '  exit /b 1',
    ')',
    `netsh advfirewall firewall delete rule name="${ruleTitle} ${portNum}" >nul 2>&1`,
    `netsh advfirewall firewall add rule name="${ruleTitle} ${portNum}" dir=in action=allow protocol=TCP localport=${portNum} profile=any`,
    'if errorlevel 1 (',
    '  echo [ERROR] Failed to add firewall rule. Please check security policy.',
    '  pause',
    '  exit /b 1',
    ')',
    `netsh advfirewall firewall delete rule name="${ruleTitle} Python ${portNum}" >nul 2>&1`,
    `if exist "%~dp0python\\python.exe" netsh advfirewall firewall add rule name="${ruleTitle} Python ${portNum}" dir=in action=allow protocol=TCP localport=${portNum} profile=any program="%~dp0python\\python.exe" >nul 2>&1`,
    'for /f "delims=" %%P in (\'where python 2^>nul\') do (',
    '  echo "%%~P" | findstr /I "WindowsApps" >nul',
    `  if errorlevel 1 netsh advfirewall firewall add rule name="${ruleTitle} Python ${portNum}" dir=in action=allow protocol=TCP localport=${portNum} profile=any program="%%~P" >nul 2>&1`,
    ')',
    'for /d %%D in ("%LocalAppData%\\Programs\\Python\\Python3*" "%ProgramFiles%\\Python3*" "%SystemDrive%\\Python3*") do (',
    '  if exist "%%~D\\python.exe" (',
    `    netsh advfirewall firewall add rule name="${ruleTitle} Python ${portNum}" dir=in action=allow protocol=TCP localport=${portNum} profile=any program="%%~D\\python.exe" >nul 2>&1`,
    '  )',
    ')',
    `echo [OK] Inbound TCP ${portNum} allowed for ${ruleTitle}.`,
    'pause',
    '',
  ]);
};

const envChk = ['if not exist "%~dp0mysql-config.env" goto :err_missing_env'];
const errMissingEnvFooter = [
  ':err_missing_env',
  '%PY_CMD% -X utf8 _launcher_ui.py missing_env',
  'pause',
  'exit /b 1',
];

// Dashboard 端脚本
writeSplitLauncherUi(dashOutDir);
writeFileSync(join(dashOutDir, '_open_browser_when_ready.py'), openBrowserScript('8321'), 'utf8');
writeFirewallBat(dashOutDir, 8321, 'PriceAgent Dashboard');

if (mysqlMode) {
  writeAsciiBat(join(dashOutDir, '一键初始化看板MySQL.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envChk,
    '%PY_CMD% -X utf8 _launcher_ui.py init_dash_mysql',
    'if errorlevel 1 (',
    '  %PY_CMD% -X utf8 _launcher_ui.py op_failed',
    '  pause',
    '  exit /b 1',
    ')',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
  writeAsciiBat(join(dashOutDir, '启动价格看板（MySQL版）.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envChk,
    'set "PRICLENS_HOST=127.0.0.1"',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py --use-env-file',
    '%PY_CMD% -X utf8 server.py --mode dashboard --env-file mysql-config.env',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
  writeAsciiBat(join(dashOutDir, '局域网共享启动（MySQL版）.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envChk,
    'set "PRICLENS_HOST=0.0.0.0"',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py --use-env-file',
    '%PY_CMD% -X utf8 server.py --mode dashboard --lan --env-file mysql-config.env',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
  writeAsciiBat(join(dashOutDir, '安装MySQL加密依赖（可选）.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    'if exist "%~dp0wheels" (',
    '  %PY_CMD% -m pip install --no-index --find-links "%~dp0wheels" -r "%~dp0requirements-mysql.txt"',
    ') else (',
    '  %PY_CMD% -X utf8 _launcher_ui.py missing_wheels',
    ')',
    'pause',
    'goto :eof',
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
} else {
  writeAsciiBat(join(dashOutDir, '启动价格看板.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    'set "PRICLENS_HOST=127.0.0.1"',
    'if not defined PRICLENS_PORT set "PRICLENS_PORT=8321"',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py',
    '%PY_CMD% -X utf8 server.py --mode dashboard',
    'pause',
    'goto :eof',
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
  writeAsciiBat(join(dashOutDir, '局域网共享启动.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    'set "PRICLENS_HOST=0.0.0.0"',
    'if not defined PRICLENS_PORT set "PRICLENS_PORT=8321"',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py',
    '%PY_CMD% -X utf8 server.py --mode dashboard --lan',
    'pause',
    'goto :eof',
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
  writeAsciiBat(join(dashOutDir, '重建看板数据包.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    '%PY_CMD% -X utf8 server.py --mode dashboard --rebuild',
    'pause',
    'goto :eof',
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
}

// DataTool 端脚本
writeSplitLauncherUi(toolOutDir);
writeFileSync(join(toolOutDir, '_open_browser_when_ready.py'), openBrowserScript('8329'), 'utf8');
writeFirewallBat(toolOutDir, 8329, 'PriceAgent DataTool');

if (mysqlMode) {
  writeAsciiBat(join(toolOutDir, '一键初始化MySQL并同步看板.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envChk,
    '%PY_CMD% -X utf8 migrate_mysql.py csv-to-mysql --data-dir data --env-file mysql-config.env --also-publish',
    'if errorlevel 1 (',
    '  %PY_CMD% -X utf8 _launcher_ui.py op_failed',
    '  pause',
    '  exit /b 1',
    ')',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
  writeAsciiBat(join(toolOutDir, '一键发布洁净看板到MySQL.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envChk,
    '%PY_CMD% -X utf8 migrate_mysql.py publish-dashboard --env-file mysql-config.env',
    'if errorlevel 1 (',
    '  %PY_CMD% -X utf8 _launcher_ui.py op_failed',
    '  pause',
    '  exit /b 1',
    ')',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
  writeAsciiBat(join(toolOutDir, '启动数据配置工具（MySQL版）.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envChk,
    'set "PRICLENS_HOST=127.0.0.1"',
    'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py --use-env-file',
    '%PY_CMD% -X utf8 server.py --mode datatool --env-file mysql-config.env',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
  writeAsciiBat(join(toolOutDir, '局域网共享启动（MySQL版）.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...envChk,
    'set "PRICLENS_HOST=0.0.0.0"',
    'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py --use-env-file',
    '%PY_CMD% -X utf8 server.py --mode datatool --lan --env-file mysql-config.env',
    'pause',
    'goto :eof',
    ...errMissingEnvFooter,
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
  writeAsciiBat(join(toolOutDir, '安装MySQL加密依赖（可选）.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    'if exist "%~dp0wheels" (',
    '  %PY_CMD% -m pip install --no-index --find-links "%~dp0wheels" -r "%~dp0requirements-mysql.txt"',
    ') else (',
    '  %PY_CMD% -X utf8 _launcher_ui.py missing_wheels',
    ')',
    'pause',
    'goto :eof',
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
} else {
  const resolveDashDirLines = [
    'set "PL_HAS_SIBLING_DASH=0"',
    'if defined PRICLENS_DASHBOARD_DATA_DIR set "PL_HAS_SIBLING_DASH=1"',
    `if not defined PRICLENS_DASHBOARD_DATA_DIR if exist "%~dp0..\\${dashName}\\data" set "PRICLENS_DASHBOARD_DATA_DIR=%~dp0..\\${dashName}\\data"`,
    'if not defined PRICLENS_DASHBOARD_DATA_DIR if exist "%~dp0..\\PriceAgent-Dashboard\\data" set "PRICLENS_DASHBOARD_DATA_DIR=%~dp0..\\PriceAgent-Dashboard\\data"',
    'if not defined PRICLENS_DASHBOARD_DATA_DIR if exist "%~dp0..\\..\\PriceAgent-Dashboard\\data" set "PRICLENS_DASHBOARD_DATA_DIR=%~dp0..\\..\\PriceAgent-Dashboard\\data"',
    'if not defined PRICLENS_DASHBOARD_DATA_DIR (',
    '  for /d %%D in ("%~dp0..\\PriceAgent-Dashboard*" "%~dp0..\\..\\PriceAgent-Dashboard*") do (',
    '    if exist "%%~fD\\data" set "PRICLENS_DASHBOARD_DATA_DIR=%%~fD\\data"',
    '    for /d %%S in ("%%~fD\\PriceAgent-Dashboard*") do (',
    '      if exist "%%~fS\\data" set "PRICLENS_DASHBOARD_DATA_DIR=%%~fS\\data"',
    '    )',
    '  )',
    ')',
    'if defined PRICLENS_DASHBOARD_DATA_DIR set "PL_HAS_SIBLING_DASH=1"',
    'if not defined PRICLENS_DASHBOARD_DATA_DIR set "PRICLENS_DASHBOARD_DATA_DIR=%~dp0data\\published"',
    '%PY_CMD% -X utf8 _launcher_ui.py dash_dir_info',
  ];
  writeAsciiBat(join(toolOutDir, '启动数据配置工具.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...resolveDashDirLines,
    'set "PRICLENS_HOST=127.0.0.1"',
    'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
    'if not defined PRICLENS_PORT set "PRICLENS_PORT=8329"',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py',
    '%PY_CMD% -X utf8 server.py --mode datatool --dashboard-data-dir "%PRICLENS_DASHBOARD_DATA_DIR%"',
    'pause',
    'goto :eof',
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
  writeAsciiBat(join(toolOutDir, '局域网共享启动.bat'), [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...resolveDashDirLines,
    'set "PRICLENS_HOST=0.0.0.0"',
    'if not defined PRICLENS_MAX_UPLOAD_MB set "PRICLENS_MAX_UPLOAD_MB=256"',
    'if not defined PRICLENS_PORT set "PRICLENS_PORT=8329"',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py',
    '%PY_CMD% -X utf8 server.py --mode datatool --lan --dashboard-data-dir "%PRICLENS_DASHBOARD_DATA_DIR%"',
    'pause',
    'goto :eof',
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ]);
  const rebuildToolBatLines = [
    ...ASCII_BAT_HEADER,
    ...PY_CHECK_LINES,
    ...resolveDashDirLines,
    'if "%PL_HAS_SIBLING_DASH%"=="1" (',
    '  %PY_CMD% -X utf8 server.py --mode datatool --rebuild --also-publish --dashboard-data-dir "%PRICLENS_DASHBOARD_DATA_DIR%"',
    ') else (',
    '  %PY_CMD% -X utf8 server.py --mode datatool --rebuild',
    ')',
    'pause',
    'goto :eof',
    ...ERR_NO_PYTHON_FOOTER,
    '',
  ];
  writeAsciiBat(join(toolOutDir, '检查并重建工作数据.bat'), rebuildToolBatLines);
  writeAsciiBat(join(toolOutDir, '重建数据.bat'), rebuildToolBatLines);
}

// 6.5. 注入 Windows 落地免安装便携 Python 3.11（默认开启，--no-python 可跳过）
let dashEmbeddedPy = null;
let toolEmbeddedPy = null;
if (embedPython) {
  dashEmbeddedPy = embedWindowsPython({
    outDir: dashOutDir,
    repoRoot,
    libsDir: mysqlMode ? join(dashOutDir, 'libs') : null,
    withMysqlDeps: mysqlMode,
    logPrefix: '[split-bundle:dashboard]',
  });
  toolEmbeddedPy = embedWindowsPython({
    outDir: toolOutDir,
    repoRoot,
    libsDir: mysqlMode ? join(toolOutDir, 'libs') : null,
    withMysqlDeps: mysqlMode,
    logPrefix: '[split-bundle:datatool]',
  });
}

// 7. 交接文档（IT 洁净表结构方案 + 内部 Agent 清洗与采信兜底提示词）与说明文档（放在 SHA256SUMS.txt 生成前）
const handoverSrcDir = join(serverDir, 'handover');
const schemaXlsxName = `PriceAgent-1.0-数据表结构方案-IT交接版-${ymd}.xlsx`;
for (const targetDir of [dashOutDir, toolOutDir]) {
  const hOut = join(targetDir, '交接文档');
  mkdirSync(hOut, { recursive: true });
  const schemaMd = join(handoverSrcDir, 'PriceAgent-1.0-数据表结构方案-IT交接版.md');
  if (existsSync(schemaMd)) copyFileSync(schemaMd, join(hOut, 'PriceAgent-1.0-数据表结构方案-IT交接版.md'));
  if (targetDir === toolOutDir) {
    for (const pf of ['内部Agent清洗与采信兜底提示词.md', '内部Agent价格采信与异常清洗提示词.md']) {
      const promptMd = join(handoverSrcDir, pf);
      if (existsSync(promptMd)) copyFileSync(promptMd, join(hOut, pf));
    }
  }
  const gen = spawnSync(
    'python3',
    ['-X', 'utf8', join(here, 'generate_it_schema_xlsx.py'), '--out', join(hOut, schemaXlsxName)],
    { cwd: repoRoot, stdio: 'inherit' },
  );
  if (gen.status !== 0) die(`生成交接文档 IT 表结构 Excel 失败（${targetDir}）`);
}

writeFileSync(
  join(dashOutDir, '使用说明.txt'),
  CRLF([
    `PriceAgent 独立看板端（${mysqlMode ? 'MySQL 版' : 'CSV 落地免安装版'}）· ${ymd}`,
    '',
    dashEmbeddedPy
      ? `0. 落地免安装：包内已内置 Windows 64 位便携版 Python ${dashEmbeddedPy.version}（python/ 目录），无需安装 Python${mysqlMode ? '（仅需配置已有 MySQL 地址）' : '、无需安装 MySQL'}，解压后双击即可运行。`
      : '0. 环境要求：需目标机已安装 Python 3.10+。',
    '1. 定位与边界：仅包含前端只读看板与 10 张洁净看板表（含 采集日期；已彻底剥离 版本/版本说明/采信/颜色/店铺 及全量数据管理工具/接口）；登录页支持「以访客身份直接访问」。',
    '2. 前端筛选口径：看板无颜色粒度；穿戴将「网络制式」拼入筛选末层（如 46mm / LTE），次级筛选仅保留「材质」；平板末层为「内存 / 柔光屏」，次级筛选为「网络制式」。',
    mysqlMode
      ? '3. MySQL 启动：复制 mysql-config.env.example -> mysql-config.env，双击「一键初始化看板MySQL.bat」，再启动「启动价格看板（MySQL版）.bat」或「局域网共享启动（MySQL版）.bat」。'
      : '3. CSV 启动：双击「启动价格看板.bat」（默认 8321）；多机共享请管理员运行「防火墙放行（管理员）.bat」后用「局域网共享启动.bat」。',
    '4. 热刷新：DataTool 执行「发布到看板」后，看板下次轮询或刷新即可无感加载最新数据。',
    `5. IT 交接表结构文档：见 交接文档/${schemaXlsxName} 与 交接文档/PriceAgent-1.0-数据表结构方案-IT交接版.md（无采集版本字段）。`,
    '',
  ]),
  'utf8',
);

writeFileSync(
  join(toolOutDir, '使用说明.txt'),
  CRLF([
    `PriceAgent 数据配置与处理工具（${mysqlMode ? 'MySQL 版' : 'CSV 落地免安装版'}）· ${ymd}`,
    '',
    toolEmbeddedPy
      ? `0. 落地免安装：包内已内置 Windows 64 位便携版 Python ${toolEmbeddedPy.version}（python/ 目录），无需安装 Python${mysqlMode ? '（仅需配置已有 MySQL 地址）' : '、无需安装 MySQL'}，解压后双击即可运行。`
      : '0. 环境要求：需目标机已安装 Python 3.10+。',
    '1. 定位与边界：承载 28 列前端展示明细（看板价格表）直接增删改查、Raw 标准价格表（含店铺/颜色/采集日期）多候选与明显环比异常确认清洗、维表影响核对（产品树/配置/国家/平台/周次）、备份与账号管理；原始全量表请使用包内独立工具 raw-cleaner/ 配合 Agent 离线清洗。',
    mysqlMode
      ? '2. MySQL 初始化：复制 mysql-config.env.example -> mysql-config.env，先执行「一键初始化MySQL并同步看板.bat」，再启动「启动数据配置工具（MySQL版）.bat」（默认 8329）。'
      : `2. CSV 发布联动：将 ${dashName} 放在同级目录下，启动「启动数据配置工具.bat」（默认 8329）后在右上角点击「发布到看板」即可直写看板数据目录；亦可导出洁净 .zip 数据包手动投递。`,
    `3. IT 交接与 Agent 兜底文档：见 交接文档/${schemaXlsxName} 与 交接文档/内部Agent清洗与采信兜底提示词.md。`,
    '',
  ]),
  'utf8',
);

// 8. 自动化双进程联调烟测（独立临时目录运行，保证包内产物不沾 accounts.json）
async function getJson(url, timeoutMs = 5000, headers = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers });
    return { status: res.status, headers: res.headers, json: res.ok ? await res.json() : null };
  } finally {
    clearTimeout(t);
  }
}

async function waitPing(port, child, logRef) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline && child.exitCode === null) {
    await sleep(300);
    try {
      const r = await getJson(`http://127.0.0.1:${port}/api/ping`, 3000);
      if (r.status === 200 && r.json?.ok) return r.json;
    } catch {
      /* waiting */
    }
  }
  die(`烟测子进程未能在 30s 内就绪（port ${port}）：\n${logRef().slice(-1500)}`);
}

async function runDualProcessSmoke() {
  const smokeRoot = mkdtempSync(join(tmpdir(), 'pl-split-smoke-'));
  const tmpToolData = join(smokeRoot, 'tool-data');
  const tmpDashData = join(smokeRoot, 'dash-data');
  cpSync(join(toolOutDir, 'data'), tmpToolData, { recursive: true });
  cpSync(join(dashOutDir, 'data'), tmpDashData, { recursive: true });

  const toolPort = 25000 + Math.floor(Math.random() * 5000);
  const dashPort = toolPort + 1;

  let toolLog = '';
  let dashLog = '';
  const toolProc = spawn(
    'python3',
    ['-X', 'utf8', 'server.py', '--mode', 'datatool', '--web-dir', join(toolOutDir, 'web'), '--dashboard-data-dir', tmpDashData],
    {
      cwd: toolOutDir,
      env: {
        ...process.env,
        PRICLENS_HOST: '127.0.0.1',
        PRICLENS_PORT: String(toolPort),
        PRICLENS_DATA_DIR: tmpToolData,
        PRICLENS_APP_MODE: 'datatool',
        PRICLENS_DASHBOARD_DATA_DIR: tmpDashData,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const dashProc = spawn(
    'python3',
    ['-X', 'utf8', 'server.py', '--mode', 'dashboard', '--web-dir', join(dashOutDir, 'web')],
    {
      cwd: dashOutDir,
      env: {
        ...process.env,
        PRICLENS_HOST: '127.0.0.1',
        PRICLENS_PORT: String(dashPort),
        PRICLENS_DATA_DIR: tmpDashData,
        PRICLENS_APP_MODE: 'dashboard',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  toolProc.stdout.on('data', (d) => { toolLog += d; });
  toolProc.stderr.on('data', (d) => { toolLog += d; });
  dashProc.stdout.on('data', (d) => { dashLog += d; });
  dashProc.stderr.on('data', (d) => { dashLog += d; });

  const toolExited = new Promise((r) => toolProc.on('exit', r));
  const dashExited = new Promise((r) => dashProc.on('exit', r));

  try {
    const toolPing = await waitPing(toolPort, toolProc, () => toolLog);
    const dashPing = await waitPing(dashPort, dashProc, () => dashLog);
    if (toolPing.appMode !== 'datatool') die(`DataTool ping.appMode 异常：${toolPing.appMode}`);
    if (dashPing.appMode !== 'dashboard') die(`Dashboard ping.appMode 异常：${dashPing.appMode}`);

    // DataTool 登录、状态、发布、ZIP 导出与前端入口
    const toolLogin = await fetch(`http://127.0.0.1:${toolPort}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: '123' }),
    });
    if (toolLogin.status !== 200) die(`DataTool 登录失败：HTTP ${toolLogin.status}`);
    const toolCookie = (toolLogin.headers.get('set-cookie') || '').split(';', 1)[0];

    const pubStat = await getJson(`http://127.0.0.1:${toolPort}/api/publish/status`, 10000, { Cookie: toolCookie });
    if (pubStat.status !== 200) die(`GET /api/publish/status 失败：HTTP ${pubStat.status}`);

    const pubRes = await fetch(`http://127.0.0.1:${toolPort}/api/publish/dashboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: toolCookie },
      body: JSON.stringify({ target: 'auto' }),
    });
    if (pubRes.status !== 200) die(`POST /api/publish/dashboard 失败：HTTP ${pubRes.status}`);
    const pubJson = await pubRes.json();
    if (!pubJson?.ok || !pubJson?.manifest?.publishVersion) die('发布返回异常');

    const zipRes = await fetch(`http://127.0.0.1:${toolPort}/api/publish/export-bundle`, { headers: { Cookie: toolCookie } });
    if (zipRes.status !== 200) die(`GET /api/publish/export-bundle 失败：HTTP ${zipRes.status}`);
    const zipBytes = Buffer.from(await zipRes.arrayBuffer());
    if (zipBytes.length < 1000 || zipBytes.subarray(0, 2).toString('utf8') !== 'PK') die('导出洁净 ZIP 字节异常');

    const toolHtml = await fetch(`http://127.0.0.1:${toolPort}/`).then((r) => r.text());
    const toolEntry = /<script\b[^>]*\bsrc="([^"]+)"/.exec(toolHtml)?.[1];
    if (!toolEntry) die('DataTool index.html 缺少 script 入口');
    const toolJsRes = await fetch(new URL(toolEntry, `http://127.0.0.1:${toolPort}/`));
    if (toolJsRes.status !== 200) die(`DataTool JS 入口异常：${toolJsRes.status}`);

    // Dashboard 热重载、/api/pack 洁净验证、404 管理隔离与前端入口
    const dashPing2 = await getJson(`http://127.0.0.1:${dashPort}/api/ping`, 5000);
    if (dashPing2.json?.publishMeta?.publishVersion !== pubJson.manifest.publishVersion) {
      die(`Dashboard 未热加载最新发布版本：期望 ${pubJson.manifest.publishVersion}，实际 ${dashPing2.json?.publishMeta?.publishVersion}`);
    }

    const dashLogin = await fetch(`http://127.0.0.1:${dashPort}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'viewer', password: '123' + '456' }),
    });
    if (dashLogin.status !== 200) die(`Dashboard 登录失败：HTTP ${dashLogin.status}`);
    const dashCookie = (dashLogin.headers.get('set-cookie') || '').split(';', 1)[0];

    const packRes = await getJson(`http://127.0.0.1:${dashPort}/api/pack`, 30000, { Cookie: dashCookie });
    if (packRes.status !== 200 || !packRes.json?.meta?.dashboardClean) die('Dashboard /api/pack 未返回洁净看板包');
    const factDecoded = JSON.parse(gunzipSync(Buffer.from(packRes.json.factPackB64, 'base64')).toString('utf8'));
    if (!factDecoded.cols?.t) die('洁净看板包缺少 t（采集日期）列');
    for (const forbiddenCol of ['tr', 'ccol', 'cstore']) {
      if (factDecoded.cols?.[forbiddenCol]) die(`洁净看板包禁止包含 ${forbiddenCol} 列`);
    }

    const dashAdminLogin = await fetch(`http://127.0.0.1:${dashPort}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: '123' }),
    });
    const dashAdminCookie = (dashAdminLogin.headers.get('set-cookie') || '').split(';', 1)[0];
    for (const apiPath of ['/api/tables', '/api/users', '/api/publish/status', '/api/backups', '/api/clean-check']) {
      const blk = await fetch(`http://127.0.0.1:${dashPort}${apiPath}`, { headers: { Cookie: dashAdminCookie } });
      if (blk.status !== 404) die(`Dashboard 管理路由 ${apiPath} 应返回 404，实际 ${blk.status}`);
    }

    const dashHtml = await fetch(`http://127.0.0.1:${dashPort}/`).then((r) => r.text());
    const dashEntry = /<script\b[^>]*\bsrc="([^"]+)"/.exec(dashHtml)?.[1];
    if (!dashEntry) die('Dashboard index.html 缺少 script 入口');
    const dashJsRes = await fetch(new URL(dashEntry, `http://127.0.0.1:${dashPort}/`));
    if (dashJsRes.status !== 200) die(`Dashboard JS 入口异常：${dashJsRes.status}`);

    console.log(
      `[split-bundle] 双端联调烟测通过！DataTool(${toolPort}) publishVersion=${pubJson.manifest.publishVersion} -> Dashboard(${dashPort}) 热重载 ${packRes.json.meta.factRows} 事实行，管理接口全部 404 隔离。`,
    );
  } finally {
    if (toolProc.exitCode === null) toolProc.kill();
    if (dashProc.exitCode === null) dashProc.kill();
    const killTimer = setTimeout(() => {
      if (toolProc.exitCode === null) {
        try { toolProc.kill('SIGKILL'); } catch { /* ignore */ }
      }
      if (dashProc.exitCode === null) {
        try { dashProc.kill('SIGKILL'); } catch { /* ignore */ }
      }
    }, 3000);
    try {
      await Promise.all([toolExited, dashExited]);
    } finally {
      clearTimeout(killTimer);
    }
    rmSync(smokeRoot, { recursive: true, force: true });
  }
}

if (!noSmoke) {
  console.log('[split-bundle] 启动双端联动自动化烟测（DataTool ↔ Dashboard）…');
  await runDualProcessSmoke();
} else {
  console.log('[split-bundle] --no-smoke：跳过双端联调烟测');
}

// 9. 清理 __pycache__、写 VERSION.txt + SHA256SUMS.txt，并生成各自独立的 .zip 交付包
const git = (args) => {
  try {
    return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

for (const [roleLabel, dir, summaryLines] of [
  [
    mysqlMode ? 'PriceAgent 独立看板端（MySQL 版）' : 'PriceAgent 独立看板端（CSV 版）',
    dashOutDir,
    [
      `10 张洁净看板表：${DASH_TABLES.join('、')}`,
      `工作价格 ${seedManifest.workPriceRows} 行 → 看板价格 ${seedManifest.dashboardPriceRows} 行`,
    ],
  ],
  [
    mysqlMode ? 'PriceAgent 数据配置与处理工具（MySQL 版）' : 'PriceAgent 数据配置与处理工具（CSV 版）',
    toolOutDir,
    [`12 张工作表：${WORK_TABLES.join('、')}`],
  ],
]) {
  rmSync(join(dir, '__pycache__'), { recursive: true, force: true });
  assertAllBatsPureAscii(dir);
  writeFileSync(
    join(dir, 'VERSION.txt'),
    [
      roleLabel,
      `构建时间：${today.toLocaleString('zh-CN', { hour12: false })}`,
      `代码版本：${git(['rev-parse', 'HEAD']) || '未知'}（分支 ${git(['rev-parse', '--abbrev-ref', 'HEAD']) || '未知'}）`,
      ...summaryLines,
      '完整性校验：见 SHA256SUMS.txt',
      '',
    ].join('\n'),
    'utf8',
  );
  const sums = walk(dir)
    .filter((p) => relative(dir, p).split('\\').join('/') !== 'SHA256SUMS.txt')
    .sort()
    .map((p) => `${sha256(p)}  ${relative(dir, p).split('\\').join('/')}`);
  writeFileSync(join(dir, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`, 'utf8');
}

execFileSync(
  'python3',
  [
    '-X',
    'utf8',
    '-c',
    [
      'import os, sys, zipfile;',
      'src, out_zip = sys.argv[1], sys.argv[2];',
      'with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED) as zf:',
      '    for root, _, files in os.walk(src):',
      '        for fn in sorted(files):',
      '            fp = os.path.join(root, fn);',
      '            zf.write(fp, os.path.relpath(fp, src).replace(os.sep, "/"))',
    ].join('\n'),
    dashOutDir,
    dashZipPath,
  ],
  { stdio: 'inherit' },
);

execFileSync(
  'python3',
  [
    '-X',
    'utf8',
    '-c',
    [
      'import os, sys, zipfile;',
      'src, out_zip = sys.argv[1], sys.argv[2];',
      'with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED) as zf:',
      '    for root, _, files in os.walk(src):',
      '        for fn in sorted(files):',
      '            fp = os.path.join(root, fn);',
      '            zf.write(fp, os.path.relpath(fp, src).replace(os.sep, "/"))',
    ].join('\n'),
    toolOutDir,
    toolZipPath,
  ],
  { stdio: 'inherit' },
);

console.log(`[split-bundle] 已产出双端交付包：`);
console.log(`  - ${dashOutDir}`);
console.log(`  - ${dashZipPath}`);
console.log(`  - ${toolOutDir}`);
console.log(`  - ${toolZipPath}`);
