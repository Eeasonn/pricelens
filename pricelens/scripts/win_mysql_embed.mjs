// ============================================================
// Windows 落地免安装便携 MySQL 8.0 运行时注入器（2026-12-14）：
//   在构建机从官方渠道获取 Windows x64 MySQL 8.0（mysql-8.0.45-winx64.zip），
//   精简裁剪至最小可运行集合写入部署包 mysql-runtime/：
//     - bin/mysqld.exe、bin/mysql.exe、bin/mysqladmin.exe
//     - 自动解析 PE 导入表并收录其传递依赖的运行时 DLL（如 libssl/libcrypto/libprotobuf-lite/abseil_dll）
//     - 配套收录官方 MSVC C++ 运行时 DLL（msvcp140.dll / vcruntime140.dll / vcruntime140_1.dll），
//       确保全新无 VC++ 运行库、无外网的 Windows 10/11 机器也可直接拉起 mysqld.exe
//     - lib/plugin/component_reference_cache.dll（MySQL 8.0 默认加载组件，仅 ~55KB，避免启动日志报 errno 126）
//     - share/english/（errmsg.sys）与 share/charsets/（字符集定义 XML）
//     - 删除 docs/、include/、其余未用插件、*.pdb、*.lib、*-debug.dll 与其余管理工具，大幅压低包体积
//   目标机运行时全程零网络依赖，不再访问任何镜像或下载链接。
// ============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';

export const EMBED_MYSQL_VERSION = '8.0.45';
export const EMBED_MYSQL_ZIP_NAME = `mysql-${EMBED_MYSQL_VERSION}-winx64.zip`;
export const EMBED_MYSQL_URLS = [
  `https://cdn.mysql.com/archives/mysql-8.0/${EMBED_MYSQL_ZIP_NAME}`,
  `https://cdn.mysql.com/Downloads/MySQL-8.0/${EMBED_MYSQL_ZIP_NAME}`,
];

const walkFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walkFiles(join(dir, e.name)) : [join(dir, e.name)],
  );

const walkSize = (dir) =>
  walkFiles(dir).reduce((sum, p) => sum + statSync(p).size, 0);

function detectMysqlVersionFromZipName(zipPath) {
  const m = /mysql-(\d+\.\d+\.\d+)-winx64\.zip$/i.exec(zipPath);
  return m ? m[1] : EMBED_MYSQL_VERSION;
}

function validateMysqlZip(zipPath) {
  execFileSync('python3', [
    '-X',
    'utf8',
    '-c',
    [
      'import sys, zipfile',
      'with zipfile.ZipFile(sys.argv[1]) as zf:',
      '    names = [n.replace("\\\\", "/") for n in zf.namelist()]',
      '    assert names, "empty zip"',
      '    prefix = names[0].split("/")[0] + "/"',
      '    for req in ("bin/mysqld.exe", "bin/mysql.exe", "bin/mysqladmin.exe", "share/english/errmsg.sys"):',
      '        assert (prefix + req) in names, f"missing {req}"',
    ].join('\n'),
    zipPath,
  ]);
}

function ensureMysqlZip(repoRoot, logPrefix) {
  const envZip = (process.env.PRICLENS_EMBED_MYSQL_ZIP || '').trim();
  if (envZip) {
    if (!existsSync(envZip)) {
      throw new Error(`PRICLENS_EMBED_MYSQL_ZIP 指向的文件不存在：${envZip}`);
    }
    validateMysqlZip(envZip);
    return envZip;
  }
  const cacheDir = join(repoRoot, 'PriceLens-Server', '.mysql-cache');
  mkdirSync(cacheDir, { recursive: true });
  const cachedZip = join(cacheDir, EMBED_MYSQL_ZIP_NAME);
  if (existsSync(cachedZip) && statSync(cachedZip).size > 100 * 1024 * 1024) {
    validateMysqlZip(cachedZip);
    return cachedZip;
  }
  const tmpZip = `${cachedZip}.part`;
  let lastErr = '';
  for (const url of EMBED_MYSQL_URLS) {
    console.log(`${logPrefix} 下载官方 Windows x64 MySQL ${EMBED_MYSQL_VERSION}（${url}）…`);
    rmSync(tmpZip, { force: true });
    const curlRes = spawnSync('curl', ['-fsSL', '--retry', '3', '-o', tmpZip, url], { stdio: 'inherit' });
    if (curlRes.status !== 0 || !existsSync(tmpZip)) {
      const pyRes = spawnSync(
        'python3',
        [
          '-X',
          'utf8',
          '-c',
          'import sys, urllib.request; urllib.request.urlretrieve(sys.argv[1], sys.argv[2])',
          url,
          tmpZip,
        ],
        { stdio: 'inherit' },
      );
      if (pyRes.status !== 0 || !existsSync(tmpZip)) {
        lastErr = `下载失败：${url}`;
        rmSync(tmpZip, { force: true });
        continue;
      }
    }
    try {
      validateMysqlZip(tmpZip);
      execFileSync('python3', ['-X', 'utf8', '-c', 'import os, sys; os.replace(sys.argv[1], sys.argv[2])', tmpZip, cachedZip]);
      return cachedZip;
    } catch (e) {
      lastErr = String(e);
      rmSync(tmpZip, { force: true });
    }
  }
  throw new Error(
    `无法获取官方 ${EMBED_MYSQL_ZIP_NAME}（${lastErr}）。请检查构建机网络，或手动从 dev.mysql.com 下载后设置 PRICLENS_EMBED_MYSQL_ZIP=/路径/${EMBED_MYSQL_ZIP_NAME}。`,
  );
}

function ensureMsvcRuntimeDlls(repoRoot, binDir, logPrefix) {
  const envWhl = (process.env.PRICLENS_MSVC_RUNTIME_WHL || '').trim();
  const cacheDir = join(repoRoot, 'PriceLens-Server', '.mysql-cache', 'msvc-runtime');
  mkdirSync(cacheDir, { recursive: true });

  let whlPath = '';
  if (envWhl) {
    if (!existsSync(envWhl)) {
      throw new Error(`PRICLENS_MSVC_RUNTIME_WHL 指向的文件不存在：${envWhl}`);
    }
    whlPath = envWhl;
  } else {
    let whls = readdirSync(cacheDir).filter((n) => n.endsWith('.whl')).sort();
    if (whls.length === 0) {
      console.log(`${logPrefix} 拉取 Windows x64 MSVC 运行时 DLL（msvcp140/vcruntime140，供全新无 VC++ 环境的 Windows 直接启动 mysqld）…`);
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
          'msvc-runtime',
        ],
        { stdio: 'inherit' },
      );
      if (dl.status === 0) {
        whls = readdirSync(cacheDir).filter((n) => n.endsWith('.whl')).sort();
      }
    }
    if (whls.length > 0) {
      whlPath = join(cacheDir, whls[whls.length - 1]);
    }
  }

  if (!whlPath) {
    throw new Error(
      '未能获取 msvc-runtime win_amd64 轮子（缺少 msvcp140.dll / vcruntime140.dll / vcruntime140_1.dll，全新无 VC++ 运行库的 Windows 机器将无法启动 mysqld.exe）。',
    );
  }

  const outJson = execFileSync(
    'python3',
    [
      '-X',
      'utf8',
      '-c',
      [
        'import json, os, sys, zipfile',
        'whl, dst_bin = sys.argv[1], sys.argv[2]',
        'want = ("msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll")',
        'extracted = []',
        'with zipfile.ZipFile(whl) as zf:',
        '    names = zf.namelist()',
        '    for dll in want:',
        '        cands = [n for n in names if n.lower().endswith("/scripts/" + dll)] or [n for n in names if n.lower().endswith("/" + dll)]',
        '        assert cands, f"missing {dll} in {whl}"',
        '        out_p = os.path.join(dst_bin, dll)',
        '        with open(out_p, "wb") as f:',
        '            f.write(zf.read(cands[0]))',
        '        extracted.append(dll)',
        'print(json.dumps(extracted))',
      ].join('\n'),
      whlPath,
      binDir,
    ],
    { encoding: 'utf8' },
  ).trim();
  return JSON.parse(outJson);
}

/**
 * 将官方 Windows x64 MySQL 8.0 精简嵌入部署包 outDir/mysql-runtime/，
 * 并通过 PE 导入表校验确保所有非系统 DLL 依赖完整闭合。
 */
export function embedWindowsMysql({ outDir, repoRoot, logPrefix = '[bundle]' }) {
  const zipPath = ensureMysqlZip(repoRoot, logPrefix);
  const version = detectMysqlVersionFromZipName(zipPath);
  const runtimeDir = join(outDir, 'mysql-runtime');
  const binDir = join(runtimeDir, 'bin');
  rmSync(runtimeDir, { recursive: true, force: true });
  mkdirSync(binDir, { recursive: true });

  // 提取最小核心可执行文件、PE 传递依赖 DLL、share/english 与 share/charsets
  const extractSummaryRaw = execFileSync(
    'python3',
    [
      '-X',
      'utf8',
      '-c',
      [
        'import json, os, struct, sys, zipfile',
        'zip_path, out_dir = sys.argv[1], sys.argv[2]',
        'def parse_pe_imports(data):',
        '    if len(data) < 0x40 or data[:2] != b"MZ": return []',
        '    pe_off = struct.unpack_from("<I", data, 0x3C)[0]',
        '    if pe_off + 24 > len(data) or data[pe_off:pe_off+4] != b"PE\\x00\\x00": return []',
        '    num_sec = struct.unpack_from("<H", data, pe_off + 6)[0]',
        '    opt_sz = struct.unpack_from("<H", data, pe_off + 20)[0]',
        '    opt_off = pe_off + 24',
        '    magic = struct.unpack_from("<H", data, opt_off)[0]',
        '    dd_off = opt_off + (112 if magic == 0x20B else 96)',
        '    imp_rva, _ = struct.unpack_from("<II", data, dd_off + 8)',
        '    if not imp_rva: return []',
        '    sec_off = opt_off + opt_sz',
        '    secs = []',
        '    for i in range(num_sec):',
        '        so = sec_off + i * 40',
        '        vsize, vaddr, rsize, rptr = struct.unpack_from("<IIII", data, so + 8)',
        '        secs.append((vaddr, max(vsize, rsize), rptr))',
        '    def rva_to_off(rva):',
        '        for va, vs, rp in secs:',
        '            if va <= rva < va + vs: return rp + (rva - va)',
        '        return None',
        '    off = rva_to_off(imp_rva)',
        '    dlls = []',
        '    while off is not None and off + 20 <= len(data):',
        '        il, ts, fc, nrva, ft = struct.unpack_from("<IIIII", data, off)',
        '        if il == 0 and nrva == 0 and ft == 0: break',
        '        no = rva_to_off(nrva)',
        '        if no is not None:',
        '            dlls.append(data[no:data.find(b"\\x00", no)].decode("ascii", "replace"))',
        '        off += 20',
        '    return dlls',
        '',
        'with zipfile.ZipFile(zip_path) as zf:',
        '    names = [n.replace("\\\\", "/") for n in zf.namelist()]',
        '    prefix = names[0].split("/")[0] + "/"',
        '    bin_map = {n[len(prefix)+4:].lower(): n for n in names if n.startswith(prefix + "bin/") and not n.endswith("/")}',
        '    queue = ["mysqld.exe", "mysql.exe", "mysqladmin.exe"]',
        '    selected_bins = []',
        '    seen = set()',
        '    while queue:',
        '        cur = queue.pop(0)',
        '        if cur in seen: continue',
        '        seen.add(cur)',
        '        assert cur in bin_map, f"missing bin/{cur} in mysql zip"',
        '        zname = bin_map[cur]',
        '        raw = zf.read(zname)',
        '        rel_name = zname[len(prefix):]',
        '        dst = os.path.join(out_dir, *rel_name.split("/"))',
        '        os.makedirs(os.path.dirname(dst), exist_ok=True)',
        '        with open(dst, "wb") as f: f.write(raw)',
        '        selected_bins.append(os.path.basename(rel_name))',
        '        for dep in parse_pe_imports(raw):',
        '            dl = dep.lower()',
        '            if dl in bin_map and dl not in seen:',
        '                queue.append(dl)',
        '    share_files = []',
        '    plugin_files = []',
        '    REQUIRED_PLUGINS = ("lib/plugin/component_reference_cache.dll",)',
        '    for n in names:',
        '        if n.endswith("/") or not n.startswith(prefix): continue',
        '        rel = n[len(prefix):]',
        '        rel_low = rel.lower()',
        '        if rel.startswith("share/english/") or (rel.startswith("share/charsets/") and rel_low.endswith(".xml")) or rel == "LICENSE":',
        '            dst = os.path.join(out_dir, *rel.split("/"))',
        '            os.makedirs(os.path.dirname(dst), exist_ok=True)',
        '            with open(dst, "wb") as f: f.write(zf.read(n))',
        '            share_files.append(rel)',
        '        elif rel_low in REQUIRED_PLUGINS:',
        '            dst = os.path.join(out_dir, *rel.split("/"))',
        '            os.makedirs(os.path.dirname(dst), exist_ok=True)',
        '            with open(dst, "wb") as f: f.write(zf.read(n))',
        '            plugin_files.append(rel)',
        '    for req_p in REQUIRED_PLUGINS:',
        '        if not any(p.lower() == req_p for p in plugin_files):',
        '            raise SystemExit(f"missing required plugin {req_p} in mysql zip")',
        'print(json.dumps({"bins": selected_bins, "share": share_files, "plugins": plugin_files}))',
      ].join('\n'),
      zipPath,
      runtimeDir,
    ],
    { encoding: 'utf8' },
  ).trim();
  const extracted = JSON.parse(extractSummaryRaw);
  const msvcDlls = ensureMsvcRuntimeDlls(repoRoot, binDir, logPrefix);

  // 最终 PE 导入表闭合校验：确保 mysql-runtime/bin 下所有可执行文件与 DLL 的非系统依赖均已同目录满足
  execFileSync('python3', [
    '-X',
    'utf8',
    '-c',
    [
      'import os, struct, sys',
      'bin_dir, runtime_dir = sys.argv[1], sys.argv[2]',
      'WIN_SYS_DLLS = {',
      '    "kernel32.dll", "user32.dll", "advapi32.dll", "shell32.dll", "ws2_32.dll",',
      '    "secur32.dll", "rpcrt4.dll", "dbghelp.dll", "dnsapi.dll", "bcrypt.dll",',
      '    "ole32.dll", "crypt32.dll", "iphlpapi.dll", "ntdll.dll", "ucrtbase.dll",',
      '}',
      'def parse_pe_imports(data):',
      '    pe_off = struct.unpack_from("<I", data, 0x3C)[0]',
      '    num_sec = struct.unpack_from("<H", data, pe_off + 6)[0]',
      '    opt_sz = struct.unpack_from("<H", data, pe_off + 20)[0]',
      '    opt_off = pe_off + 24',
      '    magic = struct.unpack_from("<H", data, opt_off)[0]',
      '    dd_off = opt_off + (112 if magic == 0x20B else 96)',
      '    imp_rva, _ = struct.unpack_from("<II", data, dd_off + 8)',
      '    if not imp_rva: return []',
      '    sec_off = opt_off + opt_sz',
      '    secs = [struct.unpack_from("<IIII", data, sec_off + i * 40 + 8) for i in range(num_sec)]',
      '    secs = [(va, max(vs, rs), rp) for vs, va, rs, rp in secs]',
      '    def rva_to_off(rva):',
      '        for va, vs, rp in secs:',
      '            if va <= rva < va + vs: return rp + (rva - va)',
      '        return None',
      '    off = rva_to_off(imp_rva)',
      '    out = []',
      '    while off is not None and off + 20 <= len(data):',
      '        il, ts, fc, nrva, ft = struct.unpack_from("<IIIII", data, off)',
      '        if il == 0 and nrva == 0 and ft == 0: break',
      '        no = rva_to_off(nrva)',
      '        if no is not None:',
      '            out.append(data[no:data.find(b"\\x00", no)].decode("ascii", "replace"))',
      '        off += 20',
      '    return out',
      'present = {f.lower() for f in os.listdir(bin_dir)}',
      'missing = []',
      'scan_targets = [os.path.join(bin_dir, f) for f in sorted(os.listdir(bin_dir))]',
      'plugin_dir = os.path.join(runtime_dir, "lib", "plugin")',
      'if os.path.isdir(plugin_dir):',
      '    scan_targets.extend(os.path.join(plugin_dir, f) for f in sorted(os.listdir(plugin_dir)))',
      'for full_p in scan_targets:',
      '    fname = os.path.basename(full_p)',
      '    if not fname.lower().endswith((".exe", ".dll")): continue',
      '    with open(full_p, "rb") as f: raw = f.read()',
      '    for dep in parse_pe_imports(raw):',
      '        dl = dep.lower()',
      '        if dl in WIN_SYS_DLLS or dl.startswith("api-ms-win-crt-"): continue',
      '        if dl not in present: missing.append(f"{fname} -> {dep}")',
      'if missing:',
      '    raise SystemExit("PE 依赖未闭合: " + ", ".join(missing))',
    ].join('\n'),
    binDir,
    runtimeDir,
  ]);

  const files = walkFiles(runtimeDir);
  const sizeMb = Math.round((walkSize(runtimeDir) / 1024 / 1024) * 10) / 10;
  console.log(
    `${logPrefix} 已内置精简 Windows x64 MySQL ${version} 运行时（mysql-runtime/ ${sizeMb} MB · ${files.length} 个文件 · bin: ${[...extracted.bins, ...msvcDlls].join(', ')} · plugins: ${(extracted.plugins || []).join(', ')}）`,
  );
  return {
    version,
    mysqlRuntimeDir: runtimeDir,
    fileCount: files.length,
    sizeMb,
    binFiles: [...extracted.bins, ...msvcDlls],
    pluginFiles: extracted.plugins || [],
    msvcBundled: true,
  };
}
