// ============================================================
// Windows 落地免安装便携 Python 3.11 注入器（2026-12-10）：
//   为部署包内置官方 Windows x64 Embeddable Python（python-3.11.9-embed-amd64.zip），
//   并自动修补 python311._pth（加入 .. 与 ..\libs 并启用 import site），使包内所有 .bat
//   在目标 Windows 机未安装 Python / 未配置 PATH / 无互联网环境下均可解压即双击运行。
//   MySQL 模式下同时预解压 win_amd64 cp311 的 cryptography 轮子到 libs/，无需运行 pip。
// ============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export const EMBED_PYTHON_VERSION = '3.11.9';
export const EMBED_PYTHON_ZIP_NAME = `python-${EMBED_PYTHON_VERSION}-embed-amd64.zip`;
export const EMBED_PYTHON_URL = `https://www.python.org/ftp/python/${EMBED_PYTHON_VERSION}/${EMBED_PYTHON_ZIP_NAME}`;

const walkSize = (dir) =>
  readdirSync(dir, { withFileTypes: true }).reduce(
    (sum, e) => sum + (e.isDirectory() ? walkSize(join(dir, e.name)) : statSync(join(dir, e.name)).size),
    0,
  );

function ensureEmbedZip(repoRoot, logPrefix) {
  const envZip = (process.env.PRICLENS_EMBED_PYTHON_ZIP || '').trim();
  if (envZip) {
    if (!existsSync(envZip)) {
      throw new Error(`PRICLENS_EMBED_PYTHON_ZIP 指向的文件不存在：${envZip}`);
    }
    return envZip;
  }
  const cacheDir = join(repoRoot, 'PriceLens-Server', '.python-cache');
  mkdirSync(cacheDir, { recursive: true });
  const cachedZip = join(cacheDir, EMBED_PYTHON_ZIP_NAME);
  if (existsSync(cachedZip) && statSync(cachedZip).size > 5 * 1024 * 1024) {
    return cachedZip;
  }
  console.log(`${logPrefix} 下载 Windows 便携免安装 Python ${EMBED_PYTHON_VERSION}（${EMBED_PYTHON_URL}）…`);
  const tmpZip = `${cachedZip}.part`;
  rmSync(tmpZip, { force: true });
  const curlRes = spawnSync('curl', ['-fsSL', '--retry', '3', '-o', tmpZip, EMBED_PYTHON_URL], { stdio: 'inherit' });
  if (curlRes.status !== 0 || !existsSync(tmpZip)) {
    // 回退到 Python urllib（适配未装 curl 的构建机）
    const pyRes = spawnSync(
      'python3',
      [
        '-X',
        'utf8',
        '-c',
        'import sys, urllib.request; urllib.request.urlretrieve(sys.argv[1], sys.argv[2])',
        EMBED_PYTHON_URL,
        tmpZip,
      ],
      { stdio: 'inherit' },
    );
    if (pyRes.status !== 0 || !existsSync(tmpZip)) {
      rmSync(tmpZip, { force: true });
      throw new Error(
        `无法下载 ${EMBED_PYTHON_ZIP_NAME}。请检查网络，或手动下载后设置环境变量 PRICLENS_EMBED_PYTHON_ZIP=/路径/${EMBED_PYTHON_ZIP_NAME}，或加 --no-python 跳过。`,
      );
    }
  }
  execFileSync('python3', [
    '-X',
    'utf8',
    '-c',
    'import os, sys, zipfile\nwith zipfile.ZipFile(sys.argv[1]) as zf:\n  assert "python.exe" in zf.namelist(), "invalid zip"\nos.replace(sys.argv[1], sys.argv[2])',
    tmpZip,
    cachedZip,
  ]);
  return cachedZip;
}

function preUnpackMysqlWin311Crypto(repoRoot, libsDir, logPrefix) {
  const cacheDir = join(repoRoot, 'PriceLens-Server', '.python-cache', 'win311-mysql-crypto');
  mkdirSync(cacheDir, { recursive: true });
  let whls = readdirSync(cacheDir).filter((n) => n.endsWith('.whl'));
  if (whls.length === 0) {
    console.log(`${logPrefix} 预拉取 Windows cp311 离线 cryptography 轮子（供内置便携 Python 免 pip 直连 MySQL 8）…`);
    const dl = spawnSync(
      'python3',
      [
        '-m',
        'pip',
        'download',
        '--dest',
        cacheDir,
        '--platform',
        'win_amd64',
        '--python-version',
        '3.11',
        '--only-binary=:all:',
        'cryptography',
      ],
      { stdio: 'inherit' },
    );
    if (dl.status === 0) {
      whls = readdirSync(cacheDir).filter((n) => n.endsWith('.whl'));
    }
  }
  if (whls.length === 0) {
    console.warn(`${logPrefix} 未获取到 cp311 win_amd64 cryptography 轮子；若 MySQL 8 使用 caching_sha2_password 且未开 SSL，请改用 SSL 或手动安装 cryptography`);
    return false;
  }
  mkdirSync(libsDir, { recursive: true });
  for (const w of whls) {
    execFileSync('python3', [
      '-X',
      'utf8',
      '-c',
      'import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1]) as zf:\n  for m in zf.namelist():\n    if ".dist-info/" in m or ".data/" in m: continue\n    zf.extract(m, sys.argv[2])',
      join(cacheDir, w),
      libsDir,
    ]);
  }
  return existsSync(join(libsDir, 'cryptography', '__init__.py'));
}

/**
 * 将 Windows 便携免安装 Python 3.11 嵌入部署包 outDir/python/，
 * 并修补 python311._pth 使包根目录（..）和 ..\libs 自动进入 sys.path。
 */
export function embedWindowsPython({ outDir, repoRoot, libsDir, withMysqlDeps = false, logPrefix = '[bundle]' }) {
  const zipPath = ensureEmbedZip(repoRoot, logPrefix);
  const pythonDir = join(outDir, 'python');
  rmSync(pythonDir, { recursive: true, force: true });
  mkdirSync(pythonDir, { recursive: true });

  execFileSync('python3', [
    '-X',
    'utf8',
    '-c',
    'import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1]) as zf:\n  zf.extractall(sys.argv[2])',
    zipPath,
    pythonDir,
  ]);

  const exePath = join(pythonDir, 'python.exe');
  if (!existsSync(exePath)) {
    throw new Error(`便携 Python 解压后缺少 python.exe：${pythonDir}`);
  }
  const pthName = readdirSync(pythonDir).find((n) => /^python3\d+\._pth$/i.test(n));
  if (!pthName) {
    throw new Error(`便携 Python 解压后缺少 python3XX._pth：${pythonDir}`);
  }
  const pthPath = join(pythonDir, pthName);
  const origLines = readFileSync(pthPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const desired = [...origLines];
  for (const extra of ['..', '..\\libs', 'import site']) {
    if (!desired.includes(extra)) desired.push(extra);
  }
  writeFileSync(pthPath, `${desired.join('\r\n')}\r\n`, 'ascii');

  let cryptoReady = false;
  if (withMysqlDeps && libsDir) {
    cryptoReady = preUnpackMysqlWin311Crypto(repoRoot, libsDir, logPrefix);
  }

  const sizeMb = Math.round((walkSize(pythonDir) / 1024 / 1024) * 10) / 10;
  console.log(
    `${logPrefix} 已内置 Windows 落地免安装 Python ${EMBED_PYTHON_VERSION}（python/ ${sizeMb} MB · ${pthName} 已挂载 .. 与 ..\\libs${withMysqlDeps ? (cryptoReady ? ' · libs/cryptography 已预解压' : '') : ''}）`,
  );
  return {
    version: EMBED_PYTHON_VERSION,
    pythonDir,
    pthPath,
    sizeMb,
    cryptoReady,
  };
}
