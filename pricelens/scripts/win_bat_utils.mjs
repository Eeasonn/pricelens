// ============================================================
// Windows .bat 纯 ASCII 生成与校验工具（2026-12-09）：
//   彻底规避 Windows cmd.exe 在 UTF-8 + `chcp 65001` 下解析多字节中文时发生
//   文件偏移 / 预读缓冲区错位（导致误把中文半截当成命令执行）的历史顽疾；
//   所有 .bat 保持 100% 7-bit ASCII + CRLF + 无 BOM，中文文案统一交给
//   同目录 UTF-8 Python 脚本（_launcher_ui.py）在运行时输出到控制台。
// ============================================================
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const CRLF = (lines) => lines.join('\r\n');

export const ASCII_BAT_HEADER = [
  '@echo off',
  'setlocal',
  '"%SystemRoot%\\System32\\chcp.com" 65001 >nul 2>nul',
  'set "PYTHONUTF8=1"',
  'set "PYTHONIOENCODING=utf-8:backslashreplace"',
  'cd /d "%~dp0"',
];

export const ASCII_SUBDIR_BAT_HEADER = [
  '@echo off',
  'setlocal',
  '"%SystemRoot%\\System32\\chcp.com" 65001 >nul 2>nul',
  'set "PYTHONUTF8=1"',
  'set "PYTHONIOENCODING=utf-8:backslashreplace"',
  'cd /d "%~dp0.."',
];

export const PY_CHECK_LINES = [
  'set "PY_CMD="',
  'if exist "%CD%\\python\\python.exe" set PY_CMD="%CD%\\python\\python.exe"',
  'if defined PY_CMD %PY_CMD% -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul',
  'if errorlevel 1 set "PY_CMD="',
  'if not defined PY_CMD (',
  '  py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul',
  '  if not errorlevel 1 set "PY_CMD=py -3"',
  ')',
  'if not defined PY_CMD (',
  '  for /f "delims=" %%P in (\'where python 2^>nul\') do (',
  '    echo "%%~P" | findstr /I "WindowsApps" >nul',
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
  '  for /d %%D in ("%ProgramFiles%\\Python3*" "%SystemDrive%\\Python3*") do (',
  '    if exist "%%~D\\python.exe" (',
  '      "%%~D\\python.exe" -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul',
  '      if not errorlevel 1 if not defined PY_CMD set PY_CMD="%%~D\\python.exe"',
  '    )',
  '  )',
  ')',
  'if not defined PY_CMD goto :err_no_python',
];

export const ERR_NO_PYTHON_FOOTER = [
  ':err_no_python',
  'where python 2>nul | findstr /I "WindowsApps" >nul',
  'if not errorlevel 1 (',
  '  echo [ERROR] Detected Windows Store Python alias [WindowsApps\\python.exe].',
  '  echo         Disable python/python3 in Settings / Apps / App execution aliases, then install Python 3.10+.',
  ') else (',
  '  echo [ERROR] Python 3.10+ not found. Please install Python 3.10+ and check "Add Python to PATH".',
  ')',
  'pause',
  'exit /b 1',
];

function stripQuotesForParenCount(line) {
  let out = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes) out += ch;
  }
  return out;
}

export function assertAsciiBatFile(filePath) {
  const buf = readFileSync(filePath);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    throw new Error(`.bat 含 UTF-8 BOM：${filePath}`);
  }
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    const ok = (b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d;
    if (!ok) {
      throw new Error(`.bat 含非 ASCII 字符或非法控制字节（offset=${i}, byte=0x${b.toString(16)}）：${filePath}`);
    }
    if (b === 0x0a && (i === 0 || buf[i - 1] !== 0x0d)) {
      throw new Error(`.bat 含裸 LF 换行（须严格 CRLF，offset=${i}）：${filePath}`);
    }
    if (b === 0x0d && (i + 1 >= buf.length || buf[i + 1] !== 0x0a)) {
      throw new Error(`.bat 含孤立 CR 换行（须严格 CRLF，offset=${i}）：${filePath}`);
    }
  }
  const text = buf.toString('ascii');
  let depth = 0;
  const lines = text.split('\r\n');
  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    if (!trimmed) continue;
    const strippedAt = trimmed.startsWith('@') ? trimmed.slice(1).trimStart() : trimmed;
    const lower = strippedAt.toLowerCase();
    if (
      lower.startsWith('rem ') ||
      lower === 'rem' ||
      lower.startsWith('::') ||
      lower.startsWith('echo.') ||
      lower.startsWith('echo ') ||
      lower === 'echo'
    ) {
      continue;
    }
    const clean = stripQuotesForParenCount(trimmed);
    for (let j = 0; j < clean.length; j++) {
      const ch = clean[j];
      if (ch === '^' && j + 1 < clean.length) {
        j++;
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth < 0) {
          throw new Error(`.bat 第 ${idx + 1} 行括号不匹配（多余右括号）：${filePath}`);
        }
      }
    }
  }
  if (depth !== 0) {
    throw new Error(`.bat 括号不匹配（未闭合层数=${depth}）：${filePath}`);
  }
}

export function writeAsciiBat(filePath, lines) {
  writeFileSync(filePath, CRLF(lines), 'ascii');
  assertAsciiBatFile(filePath);
}

export function assertAllBatsPureAscii(rootDir) {
  const checked = [];
  const walkDir = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walkDir(full);
      } else if (entry.toLowerCase().endsWith('.bat')) {
        assertAsciiBatFile(full);
        checked.push(full);
      }
    }
  };
  walkDir(rootDir);
  if (checked.length === 0) {
    throw new Error(`未在目标目录找到任何 .bat 文件：${rootDir}`);
  }
  return checked;
}
