// ============================================================
// 服务器部署包装配（12 张表 + 三层 RBAC + 局域网共享 + 访问运营统计）
// npm run server:bundle -- [--no-build] [--no-smoke] [--with-wheels] [--force]
// 产出 PriceLens-Server-<日期>/
//   ├─ server.py / store.py / tables.py / validate.py / pack_builder.py / raw_cleaner.py / auth.py / analytics.py / xlsx_io.py …
//   ├─ web/                           前端静态文件（= dist）
//   ├─ data/tables/                   12 张表（权威数据，取本机 server/data/tables 现货；缺表时补空表头）
//   ├─ data/latest-pack.json          最近一次打包的落盘副本（无读取方；服务器启动时从 data/tables/*.csv 现打进内存）
//   ├─ 启动PriceLens（局域网共享）.bat
//   ├─ 启动PriceLens（仅本机）.bat
//   ├─ 开放Windows防火墙端口8321.bat
//   ├─ 重建数据.bat / 安装依赖.bat
//   └─ 使用说明.md / VERSION.txt / SHA256SUMS.txt
// 账号文件 data/accounts.json 不随包：首次启动自动生成 6 个初始账号（见使用说明）。
// ============================================================
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)); // pricelens/scripts
const pricelensRoot = resolve(here, '..'); // pricelens/
const repoRoot = resolve(pricelensRoot, '..'); // 仓库根
const serverDir = join(pricelensRoot, 'server');
const liveData = join(serverDir, 'data'); // 本机数据文件夹（现货 = 当前运行的数据与配置）
const noBuild = process.argv.includes('--no-build');
const noSmoke = process.argv.includes('--no-smoke');
const withWheels = process.argv.includes('--with-wheels');
const forceOverwrite = process.argv.includes('--force');

const die = (msg) => {
  console.error(`[server-bundle] ${msg}`);
  process.exit(1);
};
const mbOf = (path) => Math.round((statSync(path).size / 1024 / 1024) * 10) / 10;
const CRLF = (lines) => lines.join('\r\n');

if (!noBuild) {
  console.log('[server-bundle] 重建前端（npm run build）…');
  const run = spawnSync('npm', ['run', 'build'], { cwd: pricelensRoot, stdio: 'inherit' });
  if (run.status !== 0) die('build 失败，中止装配');
} else {
  console.log('[server-bundle] --no-build：直接使用现有 dist/');
}

const distDir = join(pricelensRoot, 'dist');
if (!existsSync(join(distDir, 'index.html'))) die('缺少 dist/index.html（先 npm run build）');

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
if (existsSync(join(serverDir, 'import_offer_cli.py'))) {
  copyFileSync(join(serverDir, 'import_offer_cli.py'), join(outDir, '导入Offer看板底数.py'));
}
cpSync(distDir, join(outDir, 'web'), { recursive: true });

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
rmSync(join(dataDir, 'server.pid'), { force: true });

// ---- 数据编辑说明 ----
writeFileSync(
  join(dataDir, '数据编辑说明.txt'),
  CRLF([
    '本文件夹是服务器的数据。日常维护请用应用里的「数据管理」（需要管理员或数据维护员登录）：',
    '查看 / 改单元格 / 导出模板 / 导入 / 备份恢复 / 数据清洁检查都在那里完成，保存即生效。',
    '',
    `【${TABLE_NAMES.length} 张表 · tables/】`,
    '  价格主表.csv   唯一价格真相：周 × 版本 × 国家 × 平台 × 品牌 × 型号 × 配置1-4 × 次要配置一行',
    '  销量表.csv / 对标表.csv / 大促表.csv / 档位阶梯.csv / 时间匹配.csv',
    '  产品树.csv / 链接运营表.csv / 国家默认平台.csv / 国家产业默认呈现.csv / 对比品牌配置.csv / 补采任务.csv',
    '  每张表首列「行ID」由系统分配，不要手改。',
    '  服务器停机时也可以直接编辑这些 csv（UTF-8 或 GBK 均可），改完直接重启服务器即可生效',
    '  （服务器启动时会自动从 data/tables/*.csv 重新打包进内存；也可运行上一级「重建数据.bat」预先验证）。',
    '',
    '【系统文件 · 不要手编】',
    '  latest-pack.json        最近一次打包的落盘副本（无读取方；服务器启动时从 tables/*.csv 现打进内存）',
    '  accounts.json           账号与角色（密码只存加盐哈希）；首次启动自动生成，请在应用内管理',
    '  analytics-events.jsonl  访问运营与操作日志（JSONL，自动滚动保留）',
    '  backups/                每次写入前的自动备份（管理员可在数据管理台一键恢复）',
    '  clean-log.csv           数据清洁检查的处理记录',
  ]),
  'utf8',
);

// ---- Windows 启动 / 防火墙 / 重建 / 依赖 脚本（P1-6 三级 Python 探测） ----
const pyCheckLines = [
  'set "PY_CMD="',
  'py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul',
  'if not errorlevel 1 set "PY_CMD=py -3"',
  'if not defined PY_CMD (',
  '  for /f "delims=" %%P in (\'where python 2^>nul\') do (',
  '    echo %%P | findstr /I "WindowsApps" >nul',
  '    if errorlevel 1 (',
  '      "%%~P" -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul',
  '      if not errorlevel 1 if not defined PY_CMD set PY_CMD="%%~P"',
  '    )',
  '  )',
  ')',
  'if not defined PY_CMD (',
  '  for /d %%D in ("%LocalAppData%\\Programs\\Python\\Python3*") do (',
  '    if exist "%%~D\\python.exe" (',
  '      "%%~D\\python.exe" -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul',
  '      if not errorlevel 1 if not defined PY_CMD set PY_CMD="%%~D\\python.exe"',
  '    )',
  '  )',
  ')',
  'if not defined PY_CMD (',
  '  where python 2>nul | findstr /I "WindowsApps" >nul',
  '  if not errorlevel 1 (',
  '    echo [!] 检测到 Windows 应用商店 Python 占位符（WindowsApps\\python.exe），请关闭「设置 → 应用 → 高级应用设置 → 应用执行别名」中的 python/python3 开关，并安装 Python 3.10+。',
  '  ) else (',
  '    echo [!] 未找到 Python 3.10+——请先安装 Python 3.10 及以上版本（安装时勾选 Add Python to PATH）。',
  '  )',
  '  pause',
  '  exit /b 1',
  ')',
];

// F-70：服务器就绪后再打开浏览器——后台起一个轻量 Python 探测循环（每 1 秒测 /api/ping，上限 60 秒）
// 写成独立小脚本文件放入包内，供两个启动 bat 调用，避免 bat 引号转义踩坑
const openBrowserScript = [
  'import os, time, urllib.request, webbrowser',
  'p = os.environ.get("PRICLENS_PORT", "8321")',
  'u = f"http://localhost:{p}"',
  // 本机回环请求不走系统代理：公司电脑若配了全局代理且没有 localhost 例外，探测会一直失败
  'opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))',
  'ready = False',
  'for _ in range(60):',
  '    time.sleep(1)',
  '    try:',
  '        if opener.open(u + "/api/ping", timeout=2).status == 200:',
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

writeFileSync(
  join(outDir, '启动PriceLens（局域网共享）.bat'),
  CRLF([
    '@echo off',
    'chcp 65001 >nul',
    'cd /d "%~dp0"',
    ...pyCheckLines,
    'set PRICLENS_HOST=0.0.0.0',
    'if "%PRICLENS_PORT%"=="" set PRICLENS_PORT=8321',
    'echo ============================================================',
    'echo   PriceLens 内网服务器（局域网共享模式）',
    'echo   1. 服务器就绪后，本机浏览器会自动打开 http://localhost:%PRICLENS_PORT%',
    'echo   2. 请把下方显示的 http://192.168.x.x:%PRICLENS_PORT% 发给同 WiFi 同事',
    'echo   3. 若同事打不开，请右键「以管理员身份运行」一次：开放Windows防火墙端口8321.bat',
    'echo   4. 若弹出「Windows 安全中心警报」，请点「允许访问」；点「取消」会被记成拦截，同事连不上',
    'echo   5. 使用期间请保持本窗口开启，关闭窗口即停止服务',
    'echo ============================================================',
    'echo.',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py',
    '%PY_CMD% -X utf8 server.py',
    'pause',
    '',
  ]),
  'utf8',
);

writeFileSync(
  join(outDir, '启动PriceLens（仅本机）.bat'),
  CRLF([
    '@echo off',
    'chcp 65001 >nul',
    'cd /d "%~dp0"',
    ...pyCheckLines,
    'set PRICLENS_HOST=127.0.0.1',
    'if "%PRICLENS_PORT%"=="" set PRICLENS_PORT=8321',
    'echo ============================================================',
    'echo   PriceLens 服务器（仅本机模式 · 127.0.0.1:%PRICLENS_PORT%）',
    'echo   只有当前电脑可以访问；需要给同 WiFi 同事使用时请改用「启动PriceLens（局域网共享）.bat」',
    'echo ============================================================',
    'echo.',
    'start "" /b %PY_CMD% -X utf8 _open_browser_when_ready.py',
    '%PY_CMD% -X utf8 server.py',
    'pause',
    '',
  ]),
  'utf8',
);

// F-72 现状说明（暂不改动，待 Eason 定）：
// 当前 profile=any 会对域 / 专用 / 公用（含咖啡馆、机场等公共 Wi-Fi）全部放行 TCP 8321，
// 存在明文 HTTP 暴露风险；但收紧到 profile=private,domain 会挡住使用公共 Wi-Fi 的同事，
// 故保持现状，后续由 Eason 拍板是否收紧（下面给 python.exe 补的那条规则同此口径）。
//
// 2026-12-04 补：程序第一次对外监听时，Windows 会弹「Windows 安全中心警报」问是否放行该程序；
// 按微软文档，点「取消」（或非管理员账号只能点取消）会给这个程序建一条**拦截**规则，
// 且拦截规则优先于放行规则——端口规则加得再对，同事也连不上，之后也不再弹窗。
// 所以除了端口规则，再给 where python 找到的每个 python.exe 建一条「同端口」放行规则，让它不弹窗。
// 已点过取消的机器：拦截规则还在，要手动删（见使用说明「常见问题」）。
writeFileSync(
  join(outDir, '开放Windows防火墙端口8321.bat'),
  CRLF([
    '@echo off',
    'chcp 65001 >nul',
    'net session >nul 2>&1',
    'if errorlevel 1 (',
    '  echo [!] 需要管理员权限才能配置 Windows 防火墙。',
    '  echo     请右键点击本文件，选择「以管理员身份运行」。',
    '  pause',
    '  exit /b 1',
    ')',
    'echo 正在配置 Windows Defender 防火墙入站规则（PriceLens 8321 / TCP 8321）…',
    'netsh advfirewall firewall delete rule name="PriceLens 8321" >nul 2>&1',
    'netsh advfirewall firewall add rule name="PriceLens 8321" dir=in action=allow protocol=TCP localport=8321 profile=any',
    'if errorlevel 1 (',
    '  echo [!] 防火墙规则添加失败，请检查系统安全策略或手动放行 TCP 8321 端口。',
    '  pause',
    '  exit /b 1',
    ')',
    'echo.',
    'echo [OK] 已开放 TCP 8321 入站端口（规则名：PriceLens 8321）。',
    'echo      现在可以双击「启动PriceLens（局域网共享）.bat」，同 WiFi 同事即可访问。',
    'echo.',
    'echo [补充] 正在为本机 Python 再加一条同端口的放行规则（规则名：PriceLens Python 8321）…',
    'echo        Python 第一次对外监听时 Windows 会弹「Windows 安全中心警报」，点「取消」会被记成拦截规则，',
    'echo        端口开了同事也连不上；先在这里放行，之后就不会再弹。',
    'netsh advfirewall firewall delete rule name="PriceLens Python 8321" >nul 2>&1',
    'set /a PYN=0',
    'for /f "delims=" %%P in (\'where python 2^>nul\') do (',
    '  echo %%P | findstr /I "WindowsApps" >nul',
    '  if errorlevel 1 (',
    '    netsh advfirewall firewall add rule name="PriceLens Python 8321" dir=in action=allow protocol=TCP localport=8321 profile=any program="%%~P" >nul 2>&1',
    '    set /a PYN+=1',
    '  )',
    ')',
    'for /d %%D in ("%LocalAppData%\\Programs\\Python\\Python3*") do (',
    '  if exist "%%~D\\python.exe" (',
    '    netsh advfirewall firewall add rule name="PriceLens Python 8321" dir=in action=allow protocol=TCP localport=8321 profile=any program="%%~D\\python.exe" >nul 2>&1',
    '    set /a PYN+=1',
    '  )',
    ')',
    'if "%PYN%"=="0" echo [提示] 没有找到真实 python.exe：装好 Python 3.10+（若遇 WindowsApps 占位符请关闭应用执行别名）后，请再以管理员运行一次本脚本。',
    'echo.',
    'echo [OK] 防火墙配置完成。若之后启动时仍弹出「Windows 安全中心警报」，请点「允许访问」。',
    'pause',
    '',
  ]),
  'utf8',
);

writeFileSync(
  join(outDir, '重建数据.bat'),
  CRLF([
    '@echo off',
    'chcp 65001 >nul',
    'cd /d "%~dp0"',
    ...pyCheckLines,
    'if "%PRICLENS_PORT%"=="" set PRICLENS_PORT=8321',
    'netstat -ano | findstr /R /C:":%PRICLENS_PORT% .*LISTENING" >nul',
    'if not errorlevel 1 (',
    '  echo [!] 检测到端口 %PRICLENS_PORT% 上 PriceLens 服务器正在运行：请在「数据管理」里改数据（保存即生效）；要直接改 csv 请先关掉服务器再操作。',
    '  pause',
    '  exit /b 0',
    ')',
    'echo 正在按 data/tables 的 ' + `${TABLE_NAMES.length}` + ' 张表校验并重新打包（约 10 秒，请勿关闭窗口）…',
    '%PY_CMD% -X utf8 server.py --rebuild',
    'if errorlevel 1 (',
    '  echo.',
    '  echo [!] 重建失败，请检查上方错误信息。',
    '  pause',
    '  exit /b 1',
    ')',
    'echo.',
    'echo 重建完成（已生成 latest-pack.json 落盘副本）。重启服务器并刷新浏览器即可看到新数据。',
    'pause',
    '',
  ]),
  'utf8',
);

writeFileSync(
  join(outDir, '安装依赖.bat'),
  CRLF([
    '@echo off',
    'chcp 65001 >nul',
    'echo PriceLens 服务器为零第三方依赖（Python 3.10+ 标准库即可运行），无需安装任何包。',
    'echo 若未来版本提示缺依赖：把 wheels 文件夹与本脚本放一起后重新运行本脚本即可离线安装。',
    'if exist "%~dp0wheels" (',
    '  pip install --no-index --find-links "%~dp0wheels" -r "%~dp0requirements.txt"',
    ')',
    'pause',
    '',
  ]),
  'utf8',
);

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
async function smokeTest() {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const child = spawn('python3', ['-X', 'utf8', 'server.py'], {
      cwd: outDir, env: cleanBundleEnv({ PRICLENS_PORT: String(port) }), stdio: ['ignore', 'pipe', 'pipe'],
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
      if (/端口 .* 已被占用/.test(log)) {
        console.warn(`[server-bundle] 冒烟端口 ${port} 被占用，换端口重试`);
        continue;
      }
      die(`包内服务器起不来：\n${log.slice(-1500)}`);
    }
    // 无论成功、断言失败还是中途抛错，都必须关掉冒烟用的服务器（finally）
    try {
      const pack401 = await fetch(`http://127.0.0.1:${port}/api/pack`).then((r) => r.status).catch(() => 0);
      const loginRes = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'viewer', password: '123' + '456' }),
      });
      const cookie = (loginRes.headers.get('set-cookie') || '').split(';', 1)[0];
      const pack = cookie ? await getJson(`http://127.0.0.1:${port}/api/pack`, 30000, { Cookie: cookie }) : { status: 0, json: null };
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
      // 验证 ETag / tablesVersion 一致性（避免 P0-1 409 冲突回归）
      const adminLogin = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: '123' }),
      });
      const adminCookie = (adminLogin.headers.get('set-cookie') || '').split(';', 1)[0];
      let tablesEtag = '';
      let tablesVer = '';
      let serverInfoVer = '';
      if (adminCookie) {
        const tRes = await fetch(`http://127.0.0.1:${port}/api/tables`, { headers: { Cookie: adminCookie } });
        tablesEtag = (tRes.headers.get('etag') || '').replace(/^"|"$/g, '');
        const tJson = tRes.ok ? await tRes.json() : null;
        tablesVer = tJson?.tablesVersion || '';
        const iRes = await fetch(`http://127.0.0.1:${port}/api/server-info`, { headers: { Cookie: adminCookie } });
        const iJson = iRes.ok ? await iRes.json() : null;
        serverInfoVer = iJson?.tablesVersion || '';
      }
      return { port, ping, pack401, loginStatus: loginRes.status, pack: pack.json, front, entry, entrySrc, tables401, users401, tablesEtag, tablesVer, serverInfoVer };
    } finally {
      child.kill();
      await exited;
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
  if (smoke.loginStatus !== 200) problems.push(`包内登录失败（HTTP ${smoke.loginStatus}）`);
  if (smoke.pack?.kind !== 'pricelens-data-pack' || smoke.pack?.v !== 2) problems.push('数据包类型/版本不对');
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
  console.log(`[server-bundle] 冒烟通过（端口 ${smoke.port}）：周 ${(dims.time || []).length} · SKU ${(dims.product || []).length} · 对标 ${(dims.benchmark || []).length} · 销量 ${smoke.pack?.meta?.salesCount ?? 0} 行 · 鉴权 401 正常`);
}

// 冒烟启动会重新生成 data/accounts.json 等运行时文件——算校验和前清干净
rmSync(join(dataDir, 'accounts.json'), { force: true });
rmSync(join(dataDir, 'analytics-events.jsonl'), { force: true });
rmSync(join(dataDir, 'agent-providers.json'), { force: true });
rmSync(join(dataDir, 'server.pid'), { force: true });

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
    `PriceLens 服务器版（内网局域网共享部署）`,
    `构建时间：${builtAt}`,
    `代码版本：${git(['rev-parse', 'HEAD']) || '未知'}（分支 ${git(['rev-parse', '--abbrev-ref', 'HEAD']) || '未知'}）`,
    versionDirtyNote(dirtyFiles),
    ``,
    `数据（data/tables，${TABLE_NAMES.length} 张表）：`,
    ...inventory.tables.map((t) => `  ${t}`),
    smoke ? `  打包结果：周 ${(dims.time || []).length} · SKU ${(dims.product || []).length} · 对标 ${(dims.benchmark || []).length} · 打包时间 ${(smoke.pack?.generatedAt || '').slice(0, 19)}` : '  打包结果：（未冒烟）',
    ``,
    `装配环境：${pyVer}（包内重建与冒烟均用此版本；内网要求 Python 3.10+）`,
    `完整性校验：见 SHA256SUMS.txt`,
    ``,
  ].filter((l) => l !== undefined).join('\n'),
  'utf8',
);

// 包内重建与冒烟会让 Python 在包根生成 __pycache__ —— 算校验和之前清掉
rmSync(join(outDir, '__pycache__'), { recursive: true, force: true });

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const distMb = (walk(distDir).reduce((n, p) => n + statSync(p).size, 0) / 1024 / 1024).toFixed(1);

// ---- 使用说明（须在 SHA256SUMS.txt 之前写入，使校验清单覆盖全部文件）----
const usage = `# PriceLens 内网服务器版（局域网共享部署）· ${ymd}

版本与数据清单见 \`VERSION.txt\`；文件校验见 \`SHA256SUMS.txt\`。

## 1. 同一 WiFi / 局域网共享运行（Windows，3 步）

环境要求：**Python 3.10+**（安装时勾选 **Add Python to PATH**）。服务器纯标准库实现，**无需安装任何第三方依赖**。

1. **放行防火墙端口（仅首次需要）**：右键 \`开放Windows防火墙端口8321.bat\` → 选择 **以管理员身份运行**，看到 \`[OK]\` 即可关闭。脚本放行 TCP 8321 端口，并给本机的 Python 补一条同端口的放行规则（原因见下方提示）。
2. **启动局域网共享**：双击 \`启动PriceLens（局域网共享）.bat\`。本机浏览器会自动打开 \`http://localhost:8321\`，同时黑色控制台窗口会打印本机的局域网地址（例如 \`http://192.168.1.23:8321\`）。
3. **分享给同事**：把黑窗显示的 \`http://192.168.x.x:8321\` 发给连接**同一 WiFi / 局域网**的同事，对方在浏览器直接打开并登录即可使用。

> 若只需在本机单独使用、不想开放给局域网，请双击 \`启动PriceLens（仅本机）.bat\`（仅监听 \`127.0.0.1:8321\`）。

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
- **${TABLE_NAMES.length} 张表**：\`data/tables/\`（${inventory.tables.join('、')}），已在包内打包，首次启动即可用。

## 5. 日常维护、大文件直导与离线 CLI

- **每周原始全量表增量导入（推荐）**：管理员或数据维护员进入「数据管理 → **价格明细** → **导入** → **原始全量表智能清洗**」，支持**中英文 Offer 表头直导**与大体积 \`.xlsx\`（默认解压上限 **1024 MB / 1 GB**，可通过环境变量 \`PRICLENS_MAX_UNPACKED_MB\` 调整，大文件自动走异步进度条并支持预览-入库缓存复用）。默认使用 **「增量更新（推荐）」** 模式：自动优先提取 \`店铺名称\`（原始店铺）、对齐 \`沿用源周次 / 按采集日重算\`、提供型号变体一键统一与 Top-20 错误归类/错误明细导出。
- **链接自动同步与单链接维护**：「产品覆盖 → 明细表格」已升级为 15 列单链接台账，价格主表入库会自动同步每个 \`国家 × 产业 × 平台 × 型号 × 配置\` 的最新有效链接（保留\`人工\`链接不被覆盖），并支持一键「同步最新链接」。
- **离线批处理 CLI 工具 \`导入Offer看板底数.py\`**：全量迁移或停服批处理可直接运行：
  - \`python -X utf8 导入Offer看板底数.py 转换 Offer看板底数.xlsx -o cleaned.csv\`
  - \`python -X utf8 导入Offer看板底数.py 预检 Offer看板底数.xlsx --mode replace\`
  - \`python -X utf8 导入Offer看板底数.py 导入 Offer看板底数.xlsx --mode replace --yes\`（内置服务端口锁检查，防在线并发写冲突）。
- **在线维护与批量纠偏**：「价格明细 → 裁决」支持「全选可切正常项 + 批量切至正常候选」及批量改价/补采；保存即自动重建数据包，全员刷新即刻生效。
- **备份恢复与离线编辑**：每次写入前自动备份至 \`data/backups/\`，管理员可在「备份恢复」一键回滚；服务器停机时也可直接改 \`data/tables/*.csv\`，重启服务器或运行 \`重建数据.bat\` 即生效。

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
`;
writeFileSync(join(outDir, '使用说明.md'), usage, 'utf8');

if (withWheels) {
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

// ---- 校验和（所有文件写齐后再算，覆盖 使用说明.md 与可选 wheels/） ----
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const sums = walk(outDir)
  .filter((p) => relative(outDir, p).split('\\').join('/') !== 'SHA256SUMS.txt')
  .sort()
  .map((p) => `${sha256(p)}  ${relative(outDir, p).split('\\').join('/')}`);
writeFileSync(join(outDir, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`, 'utf8');
const totalMb = walk(outDir).reduce((n, p) => n + statSync(p).size, 0) / 1024 / 1024;
const manifestHash = createHash('sha256').update(`${sums.join('\n')}\n`).digest('hex').slice(0, 16);

console.log(`[server-bundle] 装配完成 → ${outDir}`);
console.log(`[server-bundle]   ${serverPy.join(' / ')}（纯 stdlib）`);
console.log(`[server-bundle]   web/（前端静态文件共 ${distMb} MB）`);
console.log(`[server-bundle]   data/：${inventory.tables.join(' · ')} · 打包结果 ${mbOf(join(dataDir, 'latest-pack.json'))} MB`);
console.log('[server-bundle]   启动PriceLens（局域网共享）.bat / 启动PriceLens（仅本机）.bat / 开放Windows防火墙端口8321.bat / 重建数据.bat / 使用说明.md / VERSION.txt / SHA256SUMS.txt');
console.log(`[server-bundle]   整包 ${totalMb.toFixed(1)} MB · 清单指纹 ${manifestHash}`);
console.log('[server-bundle] 拷整个文件夹到内部 Windows 机，管理员运行一次防火墙脚本后双击「启动PriceLens（局域网共享）.bat」即用。');
