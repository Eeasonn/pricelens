// ============================================================
// 服务器部署包装配（2026-12-01 数据重构：数据 = 9 张表，旧派生引擎退役）
// npm run server:bundle -- [--no-build] [--no-smoke] [--with-wheels]
// 产出 PriceLens-Server-<日期>/
//   ├─ server.py / store.py / tables.py / validate.py / pack_builder.py / auth.py / xlsx_io.py …（server/*.py 全量）
//   ├─ web/                    前端静态文件（= dist）
//   ├─ data/tables/            9 张表（权威数据，取本机 server/data/tables 现货）
//   ├─ data/latest-pack.json   打包结果（包内 server.py --rebuild 生成）
//   ├─ 启动PriceLens.bat / 重建数据.bat / 安装依赖.bat
//   └─ 使用说明.md / VERSION.txt / SHA256SUMS.txt
// 账号文件 data/accounts.json 不随包：首次启动自动生成两个初始管理员（见使用说明）。
// ============================================================
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)); // pricelens/scripts
const pricelensRoot = resolve(here, '..'); // pricelens/
const repoRoot = resolve(pricelensRoot, '..'); // 仓库根
const serverDir = join(pricelensRoot, 'server');
const liveData = join(serverDir, 'data'); // 本机数据文件夹（现货 = 当前运行的数据与配置）
const noBuild = process.argv.includes('--no-build');
const noSmoke = process.argv.includes('--no-smoke');
const withWheels = process.argv.includes('--with-wheels');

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

rmSync(outDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });

// ---- 服务器本体 + 前端 ----
// server/*.py 全量拷贝（后续新增模块自动随包，不逐个点名——11-26 教训：逐个点名容易漏运行依赖）
const serverPy = readdirSync(serverDir).filter((n) => n.endsWith('.py'));
for (const f of serverPy) copyFileSync(join(serverDir, f), join(outDir, f));
// Agent 模型服务预置注册表（models.dev 生成，前端与服务器共用的单一数据源）
const providerPresets = join(pricelensRoot, 'src', 'agentService', 'providers.generated.json');
if (!existsSync(providerPresets)) die('缺 src/agentService/providers.generated.json（先运行 npm run providers:gen）');
copyFileSync(providerPresets, join(outDir, 'agent_providers.json'));
cpSync(distDir, join(outDir, 'web'), { recursive: true });

// ---- 9 张表（权威数据，必带）----
const liveTables = join(liveData, 'tables');
const TABLE_NAMES = ['价格主表', '销量表', '对标表', '大促表', '档位阶梯', '时间匹配', '产品树', '链接运营表', '国家默认平台'];
const missingTables = TABLE_NAMES.filter((t) => !existsSync(join(liveTables, `${t}.csv`)));
if (missingTables.length) die(`本机 server/data/tables 缺表：${missingTables.join('、')}`);
mkdirSync(join(dataDir, 'tables'), { recursive: true });
const inventory = { tables: [] };
for (const t of TABLE_NAMES) {
  const src = join(liveTables, `${t}.csv`);
  copyFileSync(src, join(dataDir, 'tables', `${t}.csv`));
  const rows = readFileSync(src, 'utf8').split('\n').filter((l) => l.trim()).length - 1;
  inventory.tables.push(`${t} ${rows} 行`);
}
console.log(`[server-bundle] data/tables ← 本机现货：${inventory.tables.join(' · ')}`);

// ---- 包内干净重建：打包结果只由包内 9 张表生成 ----
console.log('[server-bundle] 包内打包（server.py --rebuild）…');
const rb = spawnSync('python3', ['-X', 'utf8', 'server.py', '--rebuild'], { cwd: outDir, stdio: 'inherit' });
if (rb.status !== 0) die('包内打包失败');
if (!existsSync(join(dataDir, 'latest-pack.json'))) die('包内打包后缺 data/latest-pack.json');
// --rebuild 会生成账号文件；账号不随包（首次启动在内部机器上生成）
rmSync(join(dataDir, 'accounts.json'), { force: true });

// ---- 数据编辑说明 ----
writeFileSync(
  join(dataDir, '数据编辑说明.txt'),
  CRLF([
    '本文件夹是服务器的数据。日常维护请用应用里的「数据管理台」（需要管理员登录）：',
    '查看 / 改单元格 / 导出模板 / 导入 / 备份恢复 / 数据清洁检查都在那里完成，保存即生效。',
    '',
    '【9 张表 · tables/】',
    '  价格主表.csv   唯一价格真相：周 × 批次 × 国家 × 平台 × 品牌 × 型号 × 配置1-4 × 次要配置一行',
    '  销量表.csv / 对标表.csv / 大促表.csv / 档位阶梯.csv / 时间匹配.csv',
    '  产品树.csv / 链接运营表.csv / 国家默认平台.csv',
    '  每张表首列「行ID」由系统分配，不要手改。',
    '  服务器停机时也可以直接编辑这些 csv（UTF-8 或 GBK 均可），再双击上一级的「重建数据.bat」。',
    '',
    '【系统文件 · 不要手编】',
    '  latest-pack.json  打包结果（服务器发给前端的那一份）',
    '  accounts.json     管理员账号（密码只存加盐哈希）；首次启动自动生成',
    '  backups/          每次写入前的自动备份（数据管理台可一键恢复）',
    '  clean-log.csv     数据清洁检查的处理记录',
  ]),
  'utf8',
);

// ---- 启动 / 重建 / 依赖 脚本 ----
writeFileSync(
  join(outDir, '启动PriceLens.bat'),
  CRLF([
    '@echo off',
    'chcp 65001 >nul',
    'cd /d "%~dp0"',
    'where python >nul 2>nul',
    'if errorlevel 1 (',
    '  echo [!] 未找到 python——请先安装 Python 3.10+（安装时勾选 Add to PATH）。',
    '  pause',
    '  exit /b 1',
    ')',
    'start "" http://localhost:8321',
    'python -X utf8 server.py',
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
    'netstat -ano | findstr /R /C:":8321 .*LISTENING" >nul',
    'if not errorlevel 1 (',
    '  echo [!] PriceLens 服务器正在运行：请在「数据管理台」里改数据（保存即生效）；要直接改 csv 请先关掉服务器再重建。',
    '  pause',
    '  exit /b 0',
    ')',
    'echo 正在按 data/tables 的 9 张表重新打包（约 10 秒，请勿关闭窗口）…',
    'python -X utf8 server.py --rebuild',
    'echo.',
    'echo 重建完成。若服务器正在运行，刷新浏览器即可看到新数据。',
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
async function getJson(url, timeoutMs) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    return { status: res.status, json: res.ok ? await res.json() : null };
  } finally {
    clearTimeout(t);
  }
}
async function smokeTest() {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const child = spawn('python3', ['-X', 'utf8', 'server.py'], {
      cwd: outDir, env: { ...process.env, PRICLENS_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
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
      const pack = await getJson(`http://127.0.0.1:${port}/api/pack`, 30000);
      const front = await fetch(`http://127.0.0.1:${port}/`).then(async (r) => ({ status: r.status, text: await r.text() })).catch(() => ({ status: 0, text: '' }));
      // 前端入口脚本：离线单文件退役后（2026-11-27）index.html 只是壳，应用在分离的 js 里。
      // 沿页面实际引用的路径再取一次，验证构建的资源路径（vite base）与服务器路由对得上——
      // 对不上时服务器 SPA fallback 会回 200 + HTML，只看首页 200 发现不了
      const entrySrc = /<script\b[^>]*\bsrc="([^"]+)"/.exec(front.text)?.[1] || '';
      const entry = entrySrc
        ? await fetch(new URL(entrySrc, `http://127.0.0.1:${port}/`)).then(async (r) => {
            await r.arrayBuffer();
            return { status: r.status, type: r.headers.get('content-type') || '' };
          }).catch(() => ({ status: 0, type: '' }))
        : { status: 0, type: '' };
      const tables401 = await fetch(`http://127.0.0.1:${port}/api/tables`).then((r) => r.status).catch(() => 0);
      return { port, ping, pack: pack.json, front, entry, entrySrc, tables401 };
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
  if (smoke.pack?.kind !== 'pricelens-data-pack' || smoke.pack?.v !== 2) problems.push('数据包类型/版本不对');
  if (!(dims.product || []).length) problems.push('数据包无产品字典');
  if (!smoke.pack?.factPackB64) problems.push('数据包无事实包');
  if (smoke.front.status !== 200 || !smoke.front.text.includes('id="root"')) problems.push(`前端首页异常（HTTP ${smoke.front.status}）`);
  if (smoke.entry.status !== 200 || !/javascript/i.test(smoke.entry.type)) problems.push(`前端入口脚本取不到或不是 js（页面引用 ${smoke.entrySrc} → HTTP ${smoke.entry.status} ${smoke.entry.type || '无响应'}）：检查构建的资源路径（vite base）与服务器路由`);
  if (smoke.tables401 !== 401) problems.push(`管理台接口未登录应 401，实际 ${smoke.tables401}`);
  if (problems.length) die(`冒烟未通过：\n  - ${problems.join('\n  - ')}`);
  console.log(`[server-bundle] 冒烟通过（端口 ${smoke.port}）：周 ${(dims.time || []).length} · SKU ${(dims.product || []).length} · 对标 ${(dims.benchmark || []).length} · 销量 ${(smoke.pack?.sales || []).length} 行 · 管理台未登录 401`);
}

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
    `PriceLens 服务器版（内部部署）`,
    `构建时间：${builtAt}`,
    `代码版本：${git(['rev-parse', 'HEAD']) || '未知'}（分支 ${git(['rev-parse', '--abbrev-ref', 'HEAD']) || '未知'}）`,
    versionDirtyNote(dirtyFiles),
    ``,
    `数据（data/tables，9 张表）：`,
    ...inventory.tables.map((t) => `  ${t}`),
    smoke ? `  打包结果：周 ${(dims.time || []).length} · SKU ${(dims.product || []).length} · 对标 ${(dims.benchmark || []).length} · 打包时间 ${(smoke.pack?.generatedAt || '').slice(0, 19)}` : '  打包结果：（未冒烟）',
    ``,
    `装配环境：${pyVer}（包内重建与冒烟均用此版本；内网要求 Python 3.10+）`,
    `完整性校验：见 SHA256SUMS.txt`,
    ``,
  ].filter((l) => l !== undefined).join('\n'),
  'utf8',
);

// 包内重建与冒烟会让 Python 在包根生成 __pycache__（macOS 上的字节码缓存，对内部机器无用
// 且不该出现在交付件里）——算校验和之前清掉
rmSync(join(outDir, '__pycache__'), { recursive: true, force: true });

// ---- 校验和 ----
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const sums = walk(outDir)
  .sort()
  .map((p) => `${sha256(p)}  ${relative(outDir, p).split('\\').join('/')}`);
writeFileSync(join(outDir, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`, 'utf8');
const totalMb = walk(outDir).reduce((n, p) => n + statSync(p).size, 0) / 1024 / 1024;
// 前端静态文件总量（index.html + assets/ 下分离的 js / css）：离线单文件退役后单看
// index.html 的大小已不代表前端体积
const distMb = (walk(distDir).reduce((n, p) => n + statSync(p).size, 0) / 1024 / 1024).toFixed(1);
const manifestHash = createHash('sha256').update(`${sums.join('\n')}\n`).digest('hex').slice(0, 16);

// ---- 使用说明 ----
const usage = `# PriceLens 服务器版（内部部署）· ${ymd}

版本与数据清单见 \`VERSION.txt\`；文件校验见 \`SHA256SUMS.txt\`。

## 1. 启动（内部 Windows 机，1 步）

双击 \`启动PriceLens.bat\` —— 自动打开浏览器 \`http://localhost:8321\`。

要求：Python 3.10+（安装时勾选 **Add to PATH**）。服务器为纯标准库实现，**无需安装任何第三方依赖**。
服务器只在本机（127.0.0.1）提供服务。

## 2. 账号

- 看图不需要登录。改数据要用「数据管理台」，需要管理员账号。
- 首次启动自动生成两个管理员：\`dickson\` / \`123\`、\`admin\` / \`123\`（存在 \`data/accounts.json\`，只存加盐哈希）。
  **上线前请改密码**：停服务器 → 删掉 \`data/accounts.json\` 里对应账号后重新生成，或联系维护人。
- 管理台接口没有有效会话一律拒绝（401）；会话 12 小时过期，退出登录立即失效。

## 3. 包里带了什么

- **前端 + 服务器**：同一套代码构建，与版本戳里的提交一致。
- **9 张表**：\`data/tables/\`（${inventory.tables.join('、')}），已在包内打包，首次启动即可用。

## 4. 改数据

- 日常：应用顶部「数据管理台」——查看、改单元格、导出模板、导入（逐行校验，有错默认整批不入库）、
  自动备份与一键恢复、数据清洁检查（只提示不改写，处理留记录）。保存即重新打包，页面立即反映。
- 批量：导出价格主表模板 → Excel 里改 → 导入。按行ID 对号：已有行更新、新行新增；缺的行不删除，
  除非选「整表替换」。
- 离线：服务器停机时可直接改 \`data/tables/*.csv\`，再双击 \`重建数据.bat\`。

## 5. 部署后验证清单

- [ ] 双击启动后浏览器打开，价格走势页有图
- [ ] 用 admin / 123 登录后能进数据管理台，看到 9 张表的行数与 VERSION.txt 一致
- [ ] 在管理台改一行大促，刷新后图上大促带随之变化
- [ ] 退出登录后管理台不可访问

## 6. 常见问题

- 端口占用：改环境变量后启动（\`set PRICLENS_PORT=8322 && python -X utf8 server.py\`）。
- 服务器没起时打不开页面：重新双击 \`启动PriceLens.bat\` 后刷新浏览器即可。
- web/ 前端静态文件共 ${distMb} MB（index.html + assets/ 下的 js / css；内置兜底数据打在 js 里）。
`;
writeFileSync(join(outDir, '使用说明.md'), usage);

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

console.log(`[server-bundle] 装配完成 → ${outDir}`);
console.log(`[server-bundle]   ${serverPy.join(' / ')}（纯 stdlib）`);
console.log(`[server-bundle]   web/（前端静态文件共 ${distMb} MB）`);
console.log(`[server-bundle]   data/：${inventory.tables.join(' · ')} · 打包结果 ${mbOf(join(dataDir, 'latest-pack.json'))} MB`);
console.log('[server-bundle]   启动PriceLens.bat / 重建数据.bat / 使用说明.md / VERSION.txt / SHA256SUMS.txt');
console.log(`[server-bundle]   整包 ${totalMb.toFixed(1)} MB · 清单指纹 ${manifestHash}`);
console.log('[server-bundle] 拷整个文件夹到内部 Windows 机，双击 启动PriceLens.bat 即用。');
