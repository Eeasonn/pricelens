#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
PriceLens 内置 MySQL 8.0 运行时零配置引导与生命周期管理器（免安装、免管理员、零网络依赖）。

子命令：
  bootstrap_mysql.py ensure    [--root DIR] [--data-dir data] [--env-file mysql-config.env] [--no-import]
  bootstrap_mysql.py run       [--root DIR] [--env-file mysql-config.env] [--banner KEY] [--open-browser] -- <server.py args>
  bootstrap_mysql.py stop      [--root DIR] [--env-file mysql-config.env]
  bootstrap_mysql.py uninstall [--root DIR] [--env-file mysql-config.env] [--yes]

设计要点：
  1. 全程离线，不含任何下载/镜像/联网代码；
  2. 优先检测 127.0.0.1:3306 是否已有可登录的本机 MySQL 服务，若可连且可登录则优先复用（退出时不关停外部服务）；
  3. 否则使用包内 mysql-runtime/ 自动选端口（3306~3309，全被占时列出全部占用进程 PID）、
     执行 mysqld --initialize-insecure、生成随机密码写回 mysql-config.env、执行 ALTER USER root + CREATE USER/GRANT、
     以 DETACHED_PROCESS 启动 mysqld 并轮询就绪（<=60s），失败时打印 mysqld.err.log 末尾 50 行；
  4. 首次无缝串接 migrate_mysql.py csv-to-mysql --data-dir data --env-file mysql-config.env --also-publish；
     幂等重入：连续运行多次不产生重复用户/库/数据，保留已有数据与看板发布版本；
  5. run 模式挂载 Win32 SetConsoleCtrlHandler（含点击窗口 X 的 CTRL_CLOSE_EVENT）+ 独立守护进程双保险，
     确保服务器退出或关闭启动窗口后通过 mysqladmin shutdown 优雅停止内置 mysqld；
  6. 卸载命令二次确认，只停内置进程并删除 mysql-runtime/data 等运行态文件，严禁触碰 data/tables 与 data/dashboard。
"""
import argparse
import ctypes
import hashlib
import json
import locale
import os
import re
import secrets
import shutil
import signal
import socket
import string
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))


def _reconfigure_stdio_utf8():
    for stream_name in ('stdout', 'stderr'):
        st = getattr(sys, stream_name, None)
        if st is not None and hasattr(st, 'reconfigure'):
            try:
                st.reconfigure(encoding='utf-8', errors='backslashreplace')
            except Exception:
                pass


_reconfigure_stdio_utf8()

DEFAULT_PORT_RANGE = (3306, 3307, 3308, 3309)
DEFAULT_DATABASE = 'pricelens'
DEFAULT_USER = 'pricelens'
DEFAULT_CHARSET = 'utf8mb4'
READY_TIMEOUT_SECONDS = 60.0
SHUTDOWN_TIMEOUT_SECONDS = 30.0
CREATE_BREAKAWAY_FROM_JOB = 0x01000000
MANAGED_ENV_MARKER = '# Managed-By: PriceLens-Bundled-MySQL'
EXTERNAL_ENV_MARKER = '# Managed-By: PriceLens-External-MySQL'

# 已知同步盘/云盘目录标识（InnoDB 数据文件落入此类目录会导致文件锁冲突和库损坏）
SYNC_DRIVE_EXACT_SEGMENTS = frozenset({
    'onebox',
    'onedrive',
    'dropbox',
    'icloud',
    'icloud drive',
    'mobile documents',
    'googledrive',
    'google drive',
    'baidunetdisk',
    'baiduyundisk',
    '百度网盘',
    '微云',
    'weiyun',
    '坚果云',
    'jianguoyun',
    'wedrive',
    '微盘',
    '同步盘',
    '企业微信云盘',
    'wps云文档',
    'syncthing',
    'nextcloud',
    'owncloud',
    'box sync',
})
SYNC_DRIVE_SUBSTRINGS = (
    'onebox',
    'onedrive',
    '同步盘',
    '百度网盘',
    '坚果云',
    'icloud drive',
    'dropbox',
    'wedrive',
    '微云同步',
)

# 防止 Windows SetConsoleCtrlHandler 回调被 GC 回收
_WIN_CTRL_HANDLER_REF = None
# 记录当前进程拉起的 mysqld Popen，供 POSIX 回收子进程避免僵尸进程与 ResourceWarning
_SPAWNED_PROCS = {}


class BootstrapError(RuntimeError):
    """引导或生命周期控制失败（直接向用户展示中文诊断信息）。"""


class PortRangeExhaustedError(BootstrapError):
    """候选端口全部被占用，附带占用 PID 列表。"""

    def __init__(self, message, occupants=None):
        super().__init__(message)
        self.occupants = occupants or {}


def default_bundle_root():
    base = os.path.basename(HERE).lower()
    if base in ('mysql-tools', 'mysql_tools'):
        return os.path.dirname(HERE)
    return HERE


def _ensure_bundle_sys_path(root):
    root_abs = os.path.abspath(root)
    libs_dir = os.path.join(root_abs, 'libs')
    if os.path.isdir(root_abs) and root_abs not in sys.path:
        sys.path.insert(0, root_abs)
    if os.path.isdir(libs_dir) and libs_dir not in sys.path:
        # Windows 优先加载包内预置的 win_amd64 libs/（pymysql + cryptography）；
        # macOS/Linux 追加到队尾，避免 Windows .pyd cryptography 遮蔽本机原生扩展，同时仍可回退纯 Python pymysql。
        if os.name == 'nt':
            sys.path.insert(0, libs_dir)
        else:
            sys.path.append(libs_dir)


def _import_storage(root):
    _ensure_bundle_sys_path(root)
    import storage  # type: ignore
    return storage


def _import_pymysql(root):
    _ensure_bundle_sys_path(root)
    import pymysql  # type: ignore
    return pymysql


def _import_port_guard(root=None):
    if root:
        _ensure_bundle_sys_path(root)
    fallback_root = default_bundle_root()
    if fallback_root:
        _ensure_bundle_sys_path(fallback_root)
    import port_guard  # type: ignore
    return port_guard


def _no_window_creationflags():
    if os.name == 'nt':
        return getattr(subprocess, 'CREATE_NO_WINDOW', 0x08000000)
    return 0


def _pid_alive(pid):
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    if os.name == 'nt':
        try:
            handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
            if not handle:
                return False
            try:
                code = ctypes.c_ulong()
                ok = ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
                return bool(ok and code.value == 259)
            finally:
                ctypes.windll.kernel32.CloseHandle(handle)
        except Exception:
            return False
    proc = _SPAWNED_PROCS.get(pid)
    if proc is not None:
        if proc.poll() is not None:
            _SPAWNED_PROCS.pop(pid, None)
            return False
        return True
    try:
        reaped, _ = os.waitpid(pid, os.WNOHANG)
        if reaped == pid:
            return False
    except (ChildProcessError, OSError):
        pass
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def detect_sync_drive_path(path):
    """检测目标路径是否位于 OneBox / OneDrive / 同步盘等云同步目录下；命中返回匹配目录段。"""
    norm = os.path.abspath(path).replace('\\', '/')
    segments = [seg for seg in norm.split('/') if seg]
    for seg in segments:
        low = seg.strip().lower()
        if low in SYNC_DRIVE_EXACT_SEGMENTS:
            return seg
        for sub in SYNC_DRIVE_SUBSTRINGS:
            if sub in low:
                return seg
    return None


def win_short_path(path):
    """Windows 下尝试获取 8.3 纯 ASCII 短路径以彻底规避非 UTF-8 ANSI codepage 与空格问题。"""
    if os.name != 'nt':
        return path
    try:
        get_short = ctypes.windll.kernel32.GetShortPathNameW
        get_short.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_uint]
        get_short.restype = ctypes.c_uint
        buf_len = get_short(path, None, 0)
        if buf_len <= 0:
            return path
        buf = ctypes.create_unicode_buffer(buf_len + 1)
        written = get_short(path, buf, buf_len + 1)
        if written > 0 and buf.value:
            return buf.value
    except Exception:
        pass
    return path


def format_ini_path(path, is_file=False):
    """将路径规范化为 my.ini 安全路径（使用正斜杠，Windows 下优先取已存在目录的 8.3 ASCII 短路径）。"""
    abs_p = os.path.abspath(path)
    if os.name == 'nt':
        if is_file:
            parent, name = os.path.split(abs_p)
            if os.path.exists(parent):
                abs_p = os.path.join(win_short_path(parent), name)
        elif os.path.exists(abs_p):
            abs_p = win_short_path(abs_p)
    return abs_p.replace('\\', '/')


def _quote_ini_value(val):
    s = str(val).replace('"', '\\"')
    return f'"{s}"'


def tail_file_lines(path, max_lines=50):
    """读取日志末尾 max_lines 行（兼容 UTF-8 / GB18030）。"""
    if not path or not os.path.isfile(path):
        return []
    try:
        with open(path, 'rb') as f:
            raw = f.read()
    except OSError:
        return []
    text = None
    for enc in ('utf-8', 'gb18030'):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        text = raw.decode('utf-8', errors='replace')
    lines = text.splitlines()
    return lines[-max_lines:] if len(lines) > max_lines else lines


def print_error_log_tail(err_log_path, max_lines=50):
    lines = tail_file_lines(err_log_path, max_lines=max_lines)
    if not lines:
        print(f'[bootstrap-mysql] （未找到或日志为空：{err_log_path}）', file=sys.stderr)
        return
    print(f'[bootstrap-mysql] === {err_log_path} 末尾 {len(lines)} 行 ===', file=sys.stderr)
    for line in lines:
        print(f'  {line}', file=sys.stderr)
    print('[bootstrap-mysql] === 日志结束 ===', file=sys.stderr)


def parse_port_range(raw):
    if not raw:
        return list(DEFAULT_PORT_RANGE)
    s = str(raw).strip()
    if '-' in s:
        a, b = s.split('-', 1)
        lo, hi = int(a.strip()), int(b.strip())
        if lo <= 0 or hi < lo or hi > 65535:
            raise ValueError(f'无效端口范围：{raw}')
        return list(range(lo, hi + 1))
    ports = [int(x.strip()) for x in s.split(',') if x.strip()]
    if not ports:
        return list(DEFAULT_PORT_RANGE)
    return ports


def is_port_listening(port, host='127.0.0.1'):
    """检测 TCP 端口当前是否有存活进程在监听（不受 TIME_WAIT 残留连接干扰）。"""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.settimeout(0.25)
        return sock.connect_ex((host, int(port))) == 0
    except OSError:
        return False
    finally:
        sock.close()


def is_port_in_use(port, host='127.0.0.1'):
    """检测 TCP 端口是否已被占用（先测连接，再测绑定；POSIX 下启用 SO_REUSEADDR 避免把 TIME_WAIT 误判为监听进程）。"""
    if is_port_listening(port, host=host):
        return True

    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        if os.name == 'nt' and hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            try:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            except OSError:
                pass
        elif os.name != 'nt':
            try:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            except OSError:
                pass
        probe.bind((host, int(port)))
        return False
    except OSError:
        return True
    finally:
        probe.close()


def _parse_windows_netstat_pids(netstat_text, ports, tasklist_text=''):
    port_set = {int(p) for p in ports}
    pid_names = {}
    if tasklist_text:
        for line in tasklist_text.splitlines():
            m = re.match(r'^"([^"]+)","(\d+)"', line.strip())
            if m:
                pid_names[int(m.group(2))] = m.group(1)

    result = {int(p): [] for p in ports}
    seen = {int(p): set() for p in ports}
    for raw_line in (netstat_text or '').splitlines():
        line = raw_line.strip()
        if not line.upper().startswith('TCP'):
            continue
        parts = line.split()
        if len(parts) < 5:
            continue
        local_addr = parts[1]
        state = parts[3].upper()
        pid_str = parts[4]
        if state not in ('LISTENING', 'LISTEN', 'BOUND'):
            continue
        m_port = re.search(r':(\d+)$', local_addr)
        if not m_port or not pid_str.isdigit():
            continue
        p = int(m_port.group(1))
        if p not in port_set:
            continue
        pid = int(pid_str)
        if pid not in seen[p]:
            seen[p].add(pid)
            result[p].append((pid, pid_names.get(pid, '')))
    return result


def _parse_lsof_pids(lsof_text):
    out = []
    seen = set()
    for raw_line in (lsof_text or '').splitlines():
        line = raw_line.strip()
        if not line or line.startswith('COMMAND'):
            continue
        parts = line.split()
        if len(parts) >= 2 and parts[1].isdigit():
            pid = int(parts[1])
            if pid not in seen:
                seen.add(pid)
                out.append((pid, parts[0]))
    return out


def find_port_occupants(ports):
    """返回 {port: [(pid, proc_name), ...]}，纯本机系统命令，无网络、免管理员。"""
    ports = [int(p) for p in ports]
    if os.name == 'nt':
        netstat_out = ''
        tasklist_out = ''
        try:
            r = subprocess.run(
                ['netstat', '-ano', '-p', 'tcp'],
                capture_output=True,
                text=True,
                encoding='mbcs',
                errors='replace',
                timeout=10,
                creationflags=_no_window_creationflags(),
            )
            netstat_out = r.stdout or ''
        except Exception:
            pass
        try:
            r2 = subprocess.run(
                ['tasklist', '/FO', 'CSV', '/NH'],
                capture_output=True,
                text=True,
                encoding='mbcs',
                errors='replace',
                timeout=10,
                creationflags=_no_window_creationflags(),
            )
            tasklist_out = r2.stdout or ''
        except Exception:
            pass
        return _parse_windows_netstat_pids(netstat_out, ports, tasklist_out)

    result = {p: [] for p in ports}
    lsof_bin = shutil.which('lsof')
    if lsof_bin:
        for p in ports:
            try:
                r = subprocess.run(
                    [lsof_bin, '-nP', f'-iTCP:{p}', '-sTCP:LISTEN'],
                    capture_output=True,
                    text=True,
                    timeout=5,
                )
                result[p] = _parse_lsof_pids(r.stdout)
            except Exception:
                pass
        return result

    ss_bin = shutil.which('ss')
    if ss_bin:
        try:
            r = subprocess.run([ss_bin, '-ltnp'], capture_output=True, text=True, timeout=5)
            for line in (r.stdout or '').splitlines():
                for p in ports:
                    if re.search(rf':{p}\b', line):
                        for m in re.finditer(r'"([^"]+)",pid=(\d+)', line):
                            item = (int(m.group(2)), m.group(1))
                            if item not in result[p]:
                                result[p].append(item)
        except Exception:
            pass
    return result


def select_available_port(ports=DEFAULT_PORT_RANGE):
    """按顺序选择首个空闲端口；若全部被占用则抛 PortRangeExhaustedError 并列出占用进程 PID。"""
    ports = [int(p) for p in ports]
    for p in ports:
        if not is_port_in_use(p):
            return p
    occupants = find_port_occupants(ports)
    lines = [
        f'端口 {ports[0]}~{ports[-1]} 全部被占用，无法启动内置 MySQL 服务。当前占用详情：'
    ]
    for p in ports:
        items = occupants.get(p) or []
        if items:
            desc = ', '.join(f'PID {pid}' + (f' ({name})' if name else '') for pid, name in items)
        else:
            desc = 'PID 未知（可能由系统服务或高权限进程占用）'
        lines.append(f'  - 端口 {p}: {desc}')
    lines.append('处理建议：释放以上任一端口，或运行 mysql-tools\\0-停止MySQL.bat 停止旧内置实例后重试。')
    raise PortRangeExhaustedError('\n'.join(lines), occupants=occupants)


def find_mysql_binaries(root, mysqld_override=None, mysqladmin_override=None):
    """定位 mysqld / mysqladmin / mysql 可执行文件（Windows 仅使用包内 mysql-runtime/bin/）。"""
    runtime_dir = os.path.join(os.path.abspath(root), 'mysql-runtime')
    bin_dir = os.path.join(runtime_dir, 'bin')
    exe = '.exe' if os.name == 'nt' else ''

    mysqld = mysqld_override or os.path.join(bin_dir, f'mysqld{exe}')
    mysqladmin = mysqladmin_override or os.path.join(bin_dir, f'mysqladmin{exe}')
    mysql_cli = os.path.join(bin_dir, f'mysql{exe}')

    if os.name != 'nt':
        if not os.path.isfile(mysqld):
            mysqld = shutil.which('mysqld') or mysqld
        if not os.path.isfile(mysqladmin):
            mysqladmin = shutil.which('mysqladmin') or mysqladmin
        if not os.path.isfile(mysql_cli):
            mysql_cli = shutil.which('mysql') or mysql_cli

    return {
        'runtime_dir': runtime_dir,
        'bin_dir': bin_dir,
        'mysqld': mysqld if os.path.isfile(mysqld) else '',
        'mysqladmin': mysqladmin if os.path.isfile(mysqladmin) else '',
        'mysql': mysql_cli if os.path.isfile(mysql_cli) else '',
    }


def runtime_state_path(root):
    return os.path.join(os.path.abspath(root), 'mysql-runtime', '.runtime-state.json')


def load_runtime_state(root):
    p = runtime_state_path(root)
    if not os.path.isfile(p):
        return {}
    try:
        with open(p, encoding='utf-8') as f:
            obj = json.load(f)
        return obj if isinstance(obj, dict) else {}
    except Exception:
        return {}


def save_runtime_state(root, state):
    p = runtime_state_path(root)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    tmp = f'{p}.{os.getpid()}.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
    os.replace(tmp, p)


def _active_clients_path(root):
    return os.path.join(os.path.abspath(root), 'mysql-runtime', 'logs', 'active-clients.json')


def _read_alive_clients(root):
    p = _active_clients_path(root)
    if not os.path.isfile(p):
        return []
    try:
        with open(p, encoding='utf-8') as f:
            raw = json.load(f)
        if not isinstance(raw, list):
            return []
        return sorted({int(x) for x in raw if isinstance(x, int) and x > 0 and _pid_alive(x)})
    except Exception:
        return []


def _write_alive_clients(root, pids):
    p = _active_clients_path(root)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    tmp = f'{p}.{os.getpid()}.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(sorted(set(int(x) for x in pids)), f)
    os.replace(tmp, p)


def register_active_client(root, pid=None):
    pid = os.getpid() if pid is None else int(pid)
    alive = _read_alive_clients(root)
    if pid not in alive:
        alive.append(pid)
    _write_alive_clients(root, alive)


def unregister_active_client(root, pid=None):
    pid = os.getpid() if pid is None else int(pid)
    alive = [x for x in _read_alive_clients(root) if x != pid]
    _write_alive_clients(root, alive)
    return alive


def has_other_active_clients(root, exclude_pid=None):
    alive = _read_alive_clients(root)
    if exclude_pid is not None:
        alive = [x for x in alive if x != int(exclude_pid)]
    return len(alive) > 0


def generate_password(length=24):
    """生成高强度纯字母数字随机密码（避免 .env / my.ini / cmd.exe / URL 特殊字符转义风险）。"""
    length = max(16, int(length))
    alphabet = string.ascii_letters + string.digits
    chars = [
        secrets.choice(string.ascii_uppercase),
        secrets.choice(string.ascii_lowercase),
        secrets.choice(string.digits),
    ]
    chars.extend(secrets.choice(alphabet) for _ in range(length - len(chars)))
    secrets.SystemRandom().shuffle(chars)
    return ''.join(chars)


def is_managed_env_file(env_path):
    if not env_path or not os.path.isfile(env_path):
        return False
    try:
        with open(env_path, encoding='utf-8-sig', errors='replace') as f:
            head = f.read(1024)
        return MANAGED_ENV_MARKER in head
    except OSError:
        return False


def is_auto_external_env_file(env_path):
    if not env_path or not os.path.isfile(env_path):
        return False
    try:
        with open(env_path, encoding='utf-8-sig', errors='replace') as f:
            head = f.read(1024)
        return EXTERNAL_ENV_MARKER in head
    except OSError:
        return False


def write_mysql_config_env(
    env_path,
    *,
    host='127.0.0.1',
    port=3306,
    user=DEFAULT_USER,
    password='',
    database=DEFAULT_DATABASE,
    charset=DEFAULT_CHARSET,
    server_port=8321,
    managed=True,
):
    marker = MANAGED_ENV_MARKER if managed else EXTERNAL_ENV_MARKER
    note = (
        '# 本文件由 PriceLens 内置 MySQL 引导脚本自动生成，无需手动修改（端口自动分配）'
        if managed
        else '# 本文件由 PriceLens 自动检测并复用本机已有 MySQL 服务生成（退出时不会停止您的系统 MySQL）'
    )
    lines = [
        marker,
        note,
        '',
        'PRICLENS_STORAGE=mysql',
        f'PRICLENS_MYSQL_HOST={host}',
        f'PRICLENS_MYSQL_PORT={int(port)}',
        f'PRICLENS_MYSQL_USER={user}',
        f'PRICLENS_MYSQL_PASSWORD={password}',
        f'PRICLENS_MYSQL_DATABASE={database}',
        f'PRICLENS_MYSQL_CHARSET={charset}',
        'PRICLENS_MYSQL_SSL=0',
        '',
        f'PRICLENS_PORT={int(server_port)}',
        '',
    ]
    parent = os.path.dirname(os.path.abspath(env_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp = f'{env_path}.{os.getpid()}.tmp'
    with open(tmp, 'w', encoding='utf-8', newline='\r\n') as f:
        f.write('\n'.join(lines))
    os.replace(tmp, env_path)


def _read_env_server_port(env_path, default=8321):
    if not env_path or not os.path.isfile(env_path):
        return default
    try:
        with open(env_path, encoding='utf-8-sig', errors='replace') as f:
            for line in f:
                s = line.strip()
                if s.startswith('PRICLENS_PORT=') or s.startswith('PRICELENS_PORT='):
                    val = s.split('=', 1)[1].strip().strip('"').strip("'")
                    if val.isdigit():
                        return int(val)
    except Exception:
        pass
    return default


def update_env_server_port(env_path, new_port):
    """同步写回 mysql-config.env 中的 PRICLENS_PORT（保留其他配置与注释，原子落盘）。"""
    if not env_path or not os.path.isfile(env_path):
        return False
    port_val = int(new_port)
    with open(env_path, encoding='utf-8-sig', errors='replace') as f:
        raw_lines = f.read().splitlines()
    replaced = False
    out_lines = []
    for line in raw_lines:
        s = line.strip()
        if s.startswith('PRICLENS_PORT='):
            out_lines.append(f'PRICLENS_PORT={port_val}')
            replaced = True
        elif s.startswith('PRICELENS_PORT='):
            out_lines.append(f'PRICELENS_PORT={port_val}')
            replaced = True
        else:
            out_lines.append(line)
    if not replaced:
        if out_lines and out_lines[-1].strip():
            out_lines.append('')
        out_lines.append(f'PRICLENS_PORT={port_val}')
    out_lines.append('')
    tmp = f'{env_path}.{os.getpid()}.tmp'
    with open(tmp, 'w', encoding='utf-8', newline='\r\n') as f:
        f.write('\n'.join(out_lines))
    os.replace(tmp, env_path)
    return True


def write_my_ini(runtime_dir, port, mysqld_bin=''):
    """在 mysql-runtime/ 生成包内自包含 my.ini（兼容中文路径、空格路径与 Windows ANSI codepage）。"""
    runtime_dir = os.path.abspath(runtime_dir)
    data_dir = os.path.join(runtime_dir, 'data')
    logs_dir = os.path.join(runtime_dir, 'logs')
    tmp_dir = os.path.join(runtime_dir, 'tmp')
    share_dir = os.path.join(runtime_dir, 'share')
    charsets_dir = os.path.join(share_dir, 'charsets')
    os.makedirs(data_dir, exist_ok=True)
    os.makedirs(logs_dir, exist_ok=True)
    os.makedirs(tmp_dir, exist_ok=True)

    err_log_path = os.path.join(logs_dir, 'mysqld.err.log')
    pid_file_path = os.path.join(logs_dir, 'mysqld.pid')

    ini_lines = ['[mysqld]']
    # 仅当实际执行的 mysqld 位于包内 mysql-runtime/ 下且存在配套 share/english/errmsg.sys 时，
    # 才将 basedir / lc-messages-dir 指向包内目录；避免 macOS/Linux 回退系统 mysqld 时混用跨版本 errmsg.sys。
    mysqld_is_bundled = bool(
        mysqld_bin and os.path.abspath(mysqld_bin).startswith(runtime_dir + os.sep)
    )
    if mysqld_is_bundled and os.path.isfile(os.path.join(share_dir, 'english', 'errmsg.sys')):
        ini_lines.append(f'basedir={_quote_ini_value(format_ini_path(runtime_dir))}')
        ini_lines.append(f'lc-messages-dir={_quote_ini_value(format_ini_path(share_dir))}')
        if os.path.isdir(charsets_dir):
            ini_lines.append(f'character-sets-dir={_quote_ini_value(format_ini_path(charsets_dir))}')

    ini_lines.extend([
        f'datadir={_quote_ini_value(format_ini_path(data_dir))}',
        f'tmpdir={_quote_ini_value(format_ini_path(tmp_dir))}',
        f'port={int(port)}',
        'bind-address=127.0.0.1',
        'character-set-server=utf8mb4',
        'collation-server=utf8mb4_unicode_ci',
        'default-storage-engine=INNODB',
        f'log-error={_quote_ini_value(format_ini_path(err_log_path, is_file=True))}',
        f'pid-file={_quote_ini_value(format_ini_path(pid_file_path, is_file=True))}',
        'mysqlx=0',
        'performance_schema=OFF',
        'skip-log-bin',
        'innodb_buffer_pool_size=128M',
        'max_allowed_packet=64M',
        'sql_mode=STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION',
    ])
    if os.name != 'nt':
        sock_path = os.path.join(tmp_dir, 'mysql.sock')
        # POSIX sockaddr_un.sun_path 上限为 103 字节（中文 UTF-8 占 3 字节），超长时改用短临时路径
        if len(sock_path.encode('utf-8')) > 95:
            tag = hashlib.sha1(runtime_dir.encode('utf-8')).hexdigest()[:8]
            sock_path = f'/tmp/pl-mysql-{int(port)}-{tag}.sock'
        ini_lines.append(f'socket={_quote_ini_value(format_ini_path(sock_path, is_file=True))}')
    ini_lines.extend([
        '',
        '[client]',
        f'port={int(port)}',
        'default-character-set=utf8mb4',
        '',
    ])

    content = '\n'.join(ini_lines)
    ini_path = os.path.join(runtime_dir, 'my.ini')
    # Windows 下 mysqld.exe 未声明 activeCodePage=UTF-8，若卷禁用 8.3 短路径导致仍含中文，
    # 则用 Windows ANSI codepage (mbcs) 编码 my.ini；纯 ASCII 或 POSIX 统一写无 BOM UTF-8。
    raw_bytes = None
    if os.name == 'nt':
        try:
            raw_bytes = content.encode('ascii')
        except UnicodeEncodeError:
            try:
                raw_bytes = content.encode('mbcs')
            except UnicodeEncodeError:
                raw_bytes = content.encode('utf-8')
    else:
        raw_bytes = content.encode('utf-8')

    with open(ini_path, 'wb') as f:
        f.write(raw_bytes)
    return ini_path, err_log_path, pid_file_path


def is_datadir_initialized(data_dir):
    """判断 mysql-runtime/data 是否已完成 --initialize-insecure 初始化。"""
    if not os.path.isdir(data_dir):
        return False
    has_ibdata = os.path.isfile(os.path.join(data_dir, 'ibdata1'))
    has_mysql_sys = (
        os.path.isfile(os.path.join(data_dir, 'mysql.ibd'))
        or os.path.isdir(os.path.join(data_dir, 'mysql'))
    )
    return bool(has_ibdata and has_mysql_sys)


def _clear_directory_contents(dir_path):
    if not os.path.isdir(dir_path):
        return
    for name in os.listdir(dir_path):
        full = os.path.join(dir_path, name)
        if os.path.isdir(full) and not os.path.islink(full):
            shutil.rmtree(full, ignore_errors=False)
        else:
            os.unlink(full)


def _defaults_file_arg(ini_path, runtime_dir):
    # 与 runtime_dir 同级且通过 cwd=runtime_dir 运行时传相对路径 ./my.ini，
    # 既满足 MySQL 对路径分隔符的要求，又彻底规避 Windows 命令行中文路径转码差异。
    rel = os.path.relpath(ini_path, runtime_dir)
    if rel == 'my.ini':
        return '--defaults-file=./my.ini'
    return f'--defaults-file={format_ini_path(ini_path, is_file=True)}'


def initialize_datadir(mysqld_bin, ini_path, runtime_dir, err_log_path):
    """在 mysql-runtime/data 执行 mysqld --initialize-insecure。"""
    data_dir = os.path.join(runtime_dir, 'data')
    os.makedirs(data_dir, exist_ok=True)
    # 清理上次半途中断遗留的不完整文件（避免 --initialize-insecure 报目录非空）
    if os.listdir(data_dir) and not is_datadir_initialized(data_dir):
        _clear_directory_contents(data_dir)

    cmd = [mysqld_bin, _defaults_file_arg(ini_path, runtime_dir), '--initialize-insecure']
    print('[bootstrap-mysql] 首次运行：正在初始化内置 MySQL 数据目录（mysql-runtime/data）…')
    res = subprocess.run(
        cmd,
        cwd=runtime_dir,
        capture_output=True,
        text=True,
        encoding='utf-8',
        errors='replace',
        timeout=120,
        creationflags=_no_window_creationflags(),
    )
    if res.returncode != 0 or not is_datadir_initialized(data_dir):
        if res.stderr.strip():
            print(res.stderr.strip(), file=sys.stderr)
        print_error_log_tail(err_log_path, max_lines=50)
        raise BootstrapError(f'内置 MySQL 初始化失败（exit={res.returncode}），请查看上方日志。')


def start_mysqld_detached(mysqld_bin, ini_path, runtime_dir):
    """以独立进程启动 mysqld（Windows 使用 DETACHED_PROCESS，POSIX 使用 start_new_session）。"""
    cmd = [mysqld_bin, _defaults_file_arg(ini_path, runtime_dir)]
    popen_kw = {
        'cwd': runtime_dir,
        'stdin': subprocess.DEVNULL,
        'stdout': subprocess.DEVNULL,
        'stderr': subprocess.DEVNULL,
        'close_fds': True,
    }
    if os.name == 'nt':
        detached = getattr(subprocess, 'DETACHED_PROCESS', 0x00000008)
        new_group = getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0x00000200)
        popen_kw['creationflags'] = detached | new_group
    else:
        popen_kw['start_new_session'] = True
    proc = subprocess.Popen(cmd, **popen_kw)
    _SPAWNED_PROCS[proc.pid] = proc
    return proc


def _try_mysql_connect(root, host, port, user, password, database=None, timeout=3):
    pymysql = _import_pymysql(root)
    kw = {
        'host': host,
        'port': int(port),
        'user': user,
        'password': password,
        'charset': DEFAULT_CHARSET,
        'connect_timeout': timeout,
        'read_timeout': 15,
        'write_timeout': 15,
        'autocommit': True,
    }
    if database:
        kw['database'] = database
    return pymysql.connect(**kw)


def _probe_mysql_handshake(host, port, timeout=1.0):
    """验证端口已开放并吐出 MySQL 协议握手包（不消耗认证错误计数，也不需要知道密码）。"""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.settimeout(timeout)
        sock.connect((host, int(port)))
        header = sock.recv(64)
        # MySQL initial handshake packet: 3-byte len + 1-byte seq (0) + protocol version (0x0a)
        return len(header) >= 5 and header[3] == 0 and header[4] in (0x0A, 0xFF)
    except OSError:
        return False
    finally:
        sock.close()


def wait_for_mysql_ready(port, proc=None, err_log_path=None, timeout=READY_TIMEOUT_SECONDS):
    """轮询本地 mysqld 就绪（上限 60 秒）；若进程异常退出或超时则打印 mysqld.err.log 末尾 50 行。"""
    deadline = time.monotonic() + float(timeout)
    while time.monotonic() < deadline:
        if proc is not None and proc.poll() is not None:
            print_error_log_tail(err_log_path, max_lines=50)
            raise BootstrapError(f'内置 mysqld 启动后提前退出（exit={proc.returncode}），请查看上方错误日志。')
        if _probe_mysql_handshake('127.0.0.1', port, timeout=1.0):
            return True
        time.sleep(0.35)

    print_error_log_tail(err_log_path, max_lines=50)
    raise BootstrapError(f'等待内置 MySQL 端口 {port} 就绪超时（>{int(timeout)} 秒），请查看上方错误日志。')


def _read_pid_file(pid_file_path):
    if not pid_file_path or not os.path.isfile(pid_file_path):
        return 0
    try:
        with open(pid_file_path, encoding='utf-8', errors='replace') as f:
            raw = f.read().strip()
        return int(raw) if raw.isdigit() else 0
    except Exception:
        return 0


def _mysql_native_plugin_active(conn):
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT PLUGIN_STATUS FROM information_schema.PLUGINS WHERE PLUGIN_NAME = 'mysql_native_password'"
            )
            row = cur.fetchone()
            return bool(row and str(row[0]).upper() == 'ACTIVE')
    except Exception:
        return False


def _create_or_update_user_sql(cur, user, host, password, use_native_plugin):
    if use_native_plugin:
        cur.execute(
            f"CREATE USER IF NOT EXISTS %s@%s IDENTIFIED WITH mysql_native_password BY %s",
            (user, host, password),
        )
        cur.execute(
            f"ALTER USER %s@%s IDENTIFIED WITH mysql_native_password BY %s",
            (user, host, password),
        )
    else:
        cur.execute("CREATE USER IF NOT EXISTS %s@%s IDENTIFIED BY %s", (user, host, password))
        cur.execute("ALTER USER %s@%s IDENTIFIED BY %s", (user, host, password))


def _ensure_pricelens_grants(conn, app_user, app_password, database, alter_root=True):
    """幂等建库、建用户、授权（含 SHUTDOWN 以便 mysqladmin 优雅停服），并按需锁定 root 密码。"""
    use_native = _mysql_native_plugin_active(conn)
    with conn.cursor() as cur:
        cur.execute(
            f"CREATE DATABASE IF NOT EXISTS `{database}` "
            f"CHARACTER SET {DEFAULT_CHARSET} COLLATE {DEFAULT_CHARSET}_unicode_ci"
        )
        for h in ('127.0.0.1', 'localhost'):
            _create_or_update_user_sql(cur, app_user, h, app_password, use_native)
            cur.execute(f"GRANT ALL PRIVILEGES ON `{database}`.* TO %s@%s", (app_user, h))
            cur.execute("GRANT SHUTDOWN ON *.* TO %s@%s", (app_user, h))
        cur.execute('FLUSH PRIVILEGES')

    if alter_root:
        root_pwd = generate_password(28)
        with conn.cursor() as cur:
            cur.execute("SELECT Host FROM mysql.user WHERE User = 'root'")
            root_hosts = [r[0] for r in cur.fetchall()] or ['localhost']
            for rh in root_hosts:
                if use_native:
                    cur.execute(
                        "ALTER USER 'root'@%s IDENTIFIED WITH mysql_native_password BY %s",
                        (rh, root_pwd),
                    )
                else:
                    cur.execute("ALTER USER 'root'@%s IDENTIFIED BY %s", (rh, root_pwd))
            cur.execute('FLUSH PRIVILEGES')


def probe_existing_mysql_3306(root, port=3306):
    """检测本机 3306 端口是否已有可连接且可登录的 MySQL 服务；命中返回连接参数字典，否则返回 None。"""
    if not is_port_in_use(port):
        return None
    if not _probe_mysql_handshake('127.0.0.1', port, timeout=1.0):
        return None

    storage = _import_storage(root)
    candidates = []
    # 1. 若调用环境已显式给出 MySQL 凭据，优先试之
    env_cfg = None
    try:
        env_cfg = storage.resolve_mysql_config()
    except Exception:
        env_cfg = None
    if env_cfg and env_cfg.get('host') in ('127.0.0.1', 'localhost') and int(env_cfg.get('port', 3306)) == int(port):
        candidates.append((
            env_cfg.get('user') or DEFAULT_USER,
            env_cfg.get('password') or '',
            env_cfg.get('database') or DEFAULT_DATABASE,
            'env',
        ))
    # 2. 沿用既有 pricelens/pricelens 约定
    candidates.append((DEFAULT_USER, DEFAULT_USER, DEFAULT_DATABASE, 'pricelens-default'))
    # 3. 本机常见免密 root 安装
    candidates.append(('root', '', DEFAULT_DATABASE, 'root-empty'))

    seen = set()
    for user, pwd, db_name, source in candidates:
        key = (user, pwd)
        if key in seen:
            continue
        seen.add(key)
        try:
            conn = _try_mysql_connect(root, '127.0.0.1', port, user, pwd, database=None, timeout=2)
        except Exception:
            continue
        try:
            with conn.cursor() as cur:
                cur.execute('SELECT 1')
                cur.fetchone()
            if user == 'root':
                # 不改动外部已有 MySQL 的 root 密码！仅确保 pricelens 库与专用账号可用
                with conn.cursor() as cur:
                    cur.execute(
                        f"CREATE DATABASE IF NOT EXISTS `{db_name}` "
                        f"CHARACTER SET {DEFAULT_CHARSET} COLLATE {DEFAULT_CHARSET}_unicode_ci"
                    )
                    cur.execute("SELECT COUNT(*) FROM mysql.user WHERE User = %s", (DEFAULT_USER,))
                    has_pl_user = bool((cur.fetchone() or (0,))[0] > 0)
                if not has_pl_user:
                    new_pwd = generate_password(24)
                    _ensure_pricelens_grants(conn, DEFAULT_USER, new_pwd, db_name, alter_root=False)
                    return {
                        'host': '127.0.0.1',
                        'port': int(port),
                        'user': DEFAULT_USER,
                        'password': new_pwd,
                        'database': db_name,
                        'charset': DEFAULT_CHARSET,
                        'source': 'existing-3306-created-user',
                    }
                # 已有自定义 pricelens 账号但密码未知，直接沿用当前可登录的 root 凭据
                return {
                    'host': '127.0.0.1',
                    'port': int(port),
                    'user': 'root',
                    'password': pwd,
                    'database': db_name,
                    'charset': DEFAULT_CHARSET,
                    'source': source,
                }
            # 非 root 用户（pricelens 或环境指定账号）：校验其具备访问/创建目标库权限
            with conn.cursor() as cur:
                try:
                    cur.execute(
                        f"CREATE DATABASE IF NOT EXISTS `{db_name}` "
                        f"CHARACTER SET {DEFAULT_CHARSET} COLLATE {DEFAULT_CHARSET}_unicode_ci"
                    )
                except Exception:
                    cur.execute(f"USE `{db_name}`")
            return {
                'host': '127.0.0.1',
                'port': int(port),
                'user': user,
                'password': pwd,
                'database': db_name,
                'charset': DEFAULT_CHARSET,
                'source': source,
            }
        except Exception:
            continue
        finally:
            try:
                conn.close()
            except Exception:
                pass
    return None


def database_has_business_data(root, cfg):
    """检测目标 MySQL 数据库是否已导入业务数据或已有看板发布记录（供幂等判断）。"""
    conn = None
    try:
        conn = _try_mysql_connect(
            root,
            cfg['host'],
            cfg['port'],
            cfg['user'],
            cfg.get('password') or '',
            database=cfg['database'],
            timeout=5,
        )
        with conn.cursor() as cur:
            cur.execute(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = %s",
                (cfg['database'],),
            )
            existing_tables = {str(r[0]).lower() for r in cur.fetchall()}
            for tbl in ('pl_price_main', 'pl_product_tree', 'pl_time', 'pl_dashboard_publish_meta'):
                if tbl in existing_tables:
                    cur.execute(f"SELECT 1 FROM `{tbl}` LIMIT 1")
                    if cur.fetchone() is not None:
                        return True
        return False
    except Exception:
        return False
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def run_initial_import_if_needed(root, data_dir, env_path, cfg, force=False):
    """若目标库尚无业务数据，自动执行 migrate_mysql.py csv-to-mysql --also-publish；已有数据则幂等跳过。"""
    if not force and database_has_business_data(root, cfg):
        print('[bootstrap-mysql] 检测到 MySQL 数据库已包含业务数据，跳过重复导入（保留现有数据与看板发布版本）。')
        return False

    migrate_py = os.path.join(os.path.abspath(root), 'migrate_mysql.py')
    if not os.path.isfile(migrate_py):
        raise BootstrapError(f'未找到数据迁移脚本：{migrate_py}')

    cmd = [
        sys.executable,
        '-X',
        'utf8',
        migrate_py,
        'csv-to-mysql',
        '--data-dir',
        data_dir,
        '--env-file',
        env_path,
        '--also-publish',
    ]
    if force:
        cmd.append('--force')

    env = dict(os.environ)
    env['PRICLENS_STORAGE'] = 'mysql'
    env['PRICELENS_STORAGE'] = 'mysql'
    print('[bootstrap-mysql] 首次导入：正在执行 migrate_mysql.py csv-to-mysql（导入 12 张工作表并发布洁净看板）…')
    res = subprocess.run(cmd, cwd=os.path.abspath(root), env=env)
    if res.returncode != 0:
        raise BootstrapError(f'首次导入 CSV 数据到 MySQL 失败（exit={res.returncode}）。')
    return True


def _load_env_cfg_clean(root, env_path):
    """读取 env 文件但不污染当前进程环境变量，解析为 MySQL config dict。"""
    storage = _import_storage(root)
    with open(env_path, 'rb') as f:
        raw_bytes = f.read()
    text = None
    for enc in ('utf-8-sig', 'gb18030'):
        try:
            text = raw_bytes.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        text = raw_bytes.decode('utf-8-sig', errors='replace')
    parsed = {}
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith('#'):
            continue
        if line.startswith('export '):
            line = line[7:].strip()
        if '=' not in line:
            continue
        k, v = line.split('=', 1)
        k, v = k.strip(), v.strip()
        if not k:
            continue
        if len(v) >= 2 and ((v[0] == '"' and v[-1] == '"') or (v[0] == "'" and v[-1] == "'")):
            v = v[1:-1]
        else:
            v = re.sub(r'\s+#.*$', '', v).strip()
        parsed[k] = v
    if 'PRICLENS_STORAGE' not in parsed and 'PRICELENS_STORAGE' not in parsed and 'PRICLENS_DB_URL' not in parsed:
        parsed['PRICLENS_STORAGE'] = 'mysql'
    return storage.resolve_mysql_config(env=parsed), parsed


def _can_connect_cfg(root, cfg, timeout=3):
    conn = None
    try:
        conn = _try_mysql_connect(
            root,
            cfg['host'],
            cfg['port'],
            cfg['user'],
            cfg.get('password') or '',
            database=None,
            timeout=timeout,
        )
        with conn.cursor() as cur:
            cur.execute('SELECT 1')
            cur.fetchone()
        return True
    except Exception:
        return False
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def ensure_mysql(
    *,
    root,
    data_dir='data',
    env_file='mysql-config.env',
    do_import=True,
    force_import=False,
    allow_sync_dir=False,
    mysqld_override=None,
    mysqladmin_override=None,
    port_range=DEFAULT_PORT_RANGE,
    ready_timeout=READY_TIMEOUT_SECONDS,
    server_port=None,
):
    """
    幂等引导 MySQL 运行环境并返回状态字典：
      {managed: bool, host, port, user, database, env_path, pid, imported: bool, reused_external: bool}
    """
    root_abs = os.path.abspath(root)
    env_path = env_file if os.path.isabs(env_file) else os.path.join(root_abs, env_file)
    data_dir_abs = data_dir if os.path.isabs(data_dir) else os.path.join(root_abs, data_dir)
    bins = find_mysql_binaries(root_abs, mysqld_override=mysqld_override, mysqladmin_override=mysqladmin_override)
    runtime_dir = bins['runtime_dir']
    rt_data_dir = os.path.join(runtime_dir, 'data')
    state = load_runtime_state(root_abs)

    # ---------- 路径 1：已存在 mysql-config.env ----------
    if os.path.isfile(env_path):
        cfg, _raw_env = _load_env_cfg_clean(root_abs, env_path)
        if cfg is None:
            raise BootstrapError(f'配置文件 {env_path} 未包含有效的 MySQL 连接配置。')
        is_managed = is_managed_env_file(env_path) or bool(state.get('managed') and not is_auto_external_env_file(env_path))
        is_local = cfg['host'] in ('127.0.0.1', 'localhost', '::1')

        # 1a. 外部或用户手工配置的 MySQL（非内置托管）
        if not is_managed:
            if not _can_connect_cfg(root_abs, cfg, timeout=4):
                raise BootstrapError(
                    f'无法连接到 mysql-config.env 中配置的 MySQL（{cfg["host"]}:{cfg["port"]}，用户 {cfg["user"]}）。\n'
                    '请确认目标 MySQL 服务已启动且账号密码正确；若想改用包内内置 MySQL，请先删除或备份 mysql-config.env 后重新双击启动。'
                )
            print(f'[bootstrap-mysql] 已连接并复用现有 MySQL 服务：{cfg["host"]}:{cfg["port"]}/{cfg["database"]}')
            imported = False
            if do_import:
                imported = run_initial_import_if_needed(root_abs, data_dir_abs, env_path, cfg, force=force_import)
            return {
                'managed': False,
                'reused_external': True,
                'host': cfg['host'],
                'port': cfg['port'],
                'user': cfg['user'],
                'database': cfg['database'],
                'env_path': env_path,
                'pid': 0,
                'imported': imported,
            }

        # 1b. 内置托管 MySQL：先校验同步盘（避免移入同步盘后损坏 datadir）
        if not allow_sync_dir:
            sync_hit = detect_sync_drive_path(root_abs)
            if sync_hit:
                raise BootstrapError(
                    f'检测到部署包位于同步盘目录（命中：{sync_hit}，路径：{root_abs}）。\n'
                    'MySQL InnoDB 数据文件不可放在 OneBox / OneDrive / 同步盘中，否则会导致文件锁冲突与数据库损坏。\n'
                    '请将整个部署包文件夹移动到本地非同步盘路径（如 D:\\PriceLens-Server\\）后再双击启动。'
                )

        # 若内置 mysqld 已在运行且当前配置可直接登录 -> 直接复用（幂等重入！）
        if is_local and _can_connect_cfg(root_abs, cfg, timeout=3):
            pid_file_path = state.get('pidFile') or os.path.join(runtime_dir, 'logs', 'mysqld.pid')
            ini_path = state.get('iniPath') or os.path.join(runtime_dir, 'my.ini')
            err_log_path = state.get('errLog') or os.path.join(runtime_dir, 'logs', 'mysqld.err.log')
            pid = _read_pid_file(pid_file_path) or int(state.get('pid') or 0)
            active_clients_file = _active_clients_path(root_abs)
            alive_clients = _read_alive_clients(root_abs)
            if os.path.isfile(active_clients_file) and not alive_clients:
                print(
                    f'[bootstrap-mysql] 检测到内置 MySQL（127.0.0.1:{cfg["port"]}，PID {pid or "?"}）仍在运行，'
                    '但 active-clients.json 中先前客户端 PID 已全部失效（可能上次启动器被强杀），'
                    '将自动接管并复用已有实例与数据（不改动数据）。'
                )
            else:
                print(f'[bootstrap-mysql] 检测到内置 MySQL 已在运行（127.0.0.1:{cfg["port"]}），直接复用。')
            save_runtime_state(root_abs, {
                'managed': True,
                'host': '127.0.0.1',
                'port': int(cfg['port']),
                'user': cfg['user'],
                'database': cfg['database'],
                'pid': pid,
                'pidFile': pid_file_path,
                'errLog': err_log_path,
                'iniPath': ini_path,
                'updatedAt': time.strftime('%Y-%m-%dT%H:%M:%S'),
            })
            imported = False
            if do_import:
                imported = run_initial_import_if_needed(root_abs, data_dir_abs, env_path, cfg, force=force_import)
            return {
                'managed': True,
                'reused_external': False,
                'host': '127.0.0.1',
                'port': int(cfg['port']),
                'user': cfg['user'],
                'database': cfg['database'],
                'env_path': env_path,
                'pid': pid,
                'imported': imported,
            }

        # 内置 mysqld 当前未运行 -> 若 datadir 完好则直接拉起（复用原 datadir 与密码！）
        if is_datadir_initialized(rt_data_dir):
            if not bins['mysqld']:
                raise BootstrapError(f'缺少内置 MySQL 服务端程序：{os.path.join(bins["bin_dir"], "mysqld.exe")}')
            target_port = int(cfg['port'])
            if is_port_in_use(target_port):
                print(f'[bootstrap-mysql] 原记录端口 {target_port} 当前被其他进程占用，正在自动选择新端口…')
                target_port = select_available_port(port_range)
                eff_srv_port = int(server_port) if server_port else _read_env_server_port(env_path, 8321)
                write_mysql_config_env(
                    env_path,
                    host='127.0.0.1',
                    port=target_port,
                    user=cfg['user'],
                    password=cfg.get('password') or '',
                    database=cfg['database'],
                    charset=cfg.get('charset') or DEFAULT_CHARSET,
                    server_port=eff_srv_port,
                    managed=True,
                )
                cfg['port'] = target_port

            ini_path, err_log_path, pid_file_path = write_my_ini(runtime_dir, target_port, mysqld_bin=bins['mysqld'])
            print(f'[bootstrap-mysql] 正在启动内置 MySQL（端口 {target_port}，复用已有数据目录 mysql-runtime/data）…')
            proc = start_mysqld_detached(bins['mysqld'], ini_path, runtime_dir)
            wait_for_mysql_ready(target_port, proc=proc, err_log_path=err_log_path, timeout=ready_timeout)
            pid = _read_pid_file(pid_file_path) or proc.pid

            # 容错：若上次首次建账号中断（root 仍免密），自动补齐 pricelens 账号并锁 root
            if not _can_connect_cfg(root_abs, cfg, timeout=3):
                try:
                    root_conn = _try_mysql_connect(root_abs, '127.0.0.1', target_port, 'root', '', timeout=3)
                except Exception as e:
                    raise BootstrapError(
                        f'内置 MySQL 已启动（端口 {target_port}），但无法用 mysql-config.env 中的账号 {cfg["user"]} 登录：{e}\n'
                        '如数据目录已重置，可运行 mysql-tools\\9-卸载MySQL运行时.bat 清理后重新启动。'
                    ) from e
                try:
                    _ensure_pricelens_grants(root_conn, cfg['user'], cfg.get('password') or '', cfg['database'], alter_root=True)
                finally:
                    root_conn.close()

            save_runtime_state(root_abs, {
                'managed': True,
                'host': '127.0.0.1',
                'port': target_port,
                'user': cfg['user'],
                'database': cfg['database'],
                'pid': pid,
                'pidFile': pid_file_path,
                'errLog': err_log_path,
                'iniPath': ini_path,
                'updatedAt': time.strftime('%Y-%m-%dT%H:%M:%S'),
            })
            imported = False
            if do_import:
                imported = run_initial_import_if_needed(root_abs, data_dir_abs, env_path, cfg, force=force_import)
            return {
                'managed': True,
                'reused_external': False,
                'host': '127.0.0.1',
                'port': target_port,
                'user': cfg['user'],
                'database': cfg['database'],
                'env_path': env_path,
                'pid': pid,
                'imported': imported,
            }

        # 若存在 managed env 但 mysql-runtime/data 已被清空 -> 重新初始化并沿用 env 中账号/密码
        # （落到下方统一初始化流程，复用既有 app_password）

    # ---------- 路径 2：首次运行（无 mysql-config.env，或 datadir 尚未初始化） ----------
    # 2a. 兼容“本机已装有 MySQL 服务”：仅在从未初始化包内 datadir 且无 env 文件时，先检测首端口（默认 3306）可连且可登录
    ports_list = [int(p) for p in port_range]
    primary_port = ports_list[0] if ports_list else 3306
    if not os.path.isfile(env_path) and not is_datadir_initialized(rt_data_dir):
        existing = probe_existing_mysql_3306(root_abs, port=primary_port)
        if existing is not None:
            print(
                f'[bootstrap-mysql] 检测到本机 {primary_port} 端口已有可登录的 MySQL 服务（{existing["source"]}），优先复用。'
            )
            write_mysql_config_env(
                env_path,
                host=existing['host'],
                port=existing['port'],
                user=existing['user'],
                password=existing['password'],
                database=existing['database'],
                charset=existing['charset'],
                server_port=int(server_port) if server_port else 8321,
                managed=False,
            )
            save_runtime_state(root_abs, {
                'managed': False,
                'host': existing['host'],
                'port': existing['port'],
                'user': existing['user'],
                'database': existing['database'],
                'pid': 0,
                'reusedExternal': True,
                'updatedAt': time.strftime('%Y-%m-%dT%H:%M:%S'),
            })
            imported = False
            if do_import:
                imported = run_initial_import_if_needed(root_abs, data_dir_abs, env_path, existing, force=force_import)
            return {
                'managed': False,
                'reused_external': True,
                'host': existing['host'],
                'port': existing['port'],
                'user': existing['user'],
                'database': existing['database'],
                'env_path': env_path,
                'pid': 0,
                'imported': imported,
            }
        elif is_port_in_use(primary_port):
            print(f'[bootstrap-mysql] 本机 {primary_port} 端口已被占用且无法自动登录，将启用包内内置 MySQL 并自动顺延端口…')

    # 2b. 检查同步盘路径限制
    if not allow_sync_dir:
        sync_hit = detect_sync_drive_path(root_abs)
        if sync_hit:
            raise BootstrapError(
                f'检测到部署包位于同步盘目录（命中：{sync_hit}，路径：{root_abs}）。\n'
                'MySQL InnoDB 数据文件不可放在 OneBox / OneDrive / 同步盘中，否则会导致文件锁冲突与数据库损坏。\n'
                '请将整个部署包文件夹移动到本地非同步盘路径（如 D:\\PriceLens-Server\\）后再双击启动。'
            )

    # 2c. 检查内置 mysqld 二进制
    if not bins['mysqld']:
        raise BootstrapError(
            f'未找到内置 MySQL 服务端程序（期望位置：{os.path.join(bins["bin_dir"], "mysqld.exe")}）。\n'
            '请确认部署包已完整解压，勿单独拷贝批处理文件；本程序完全离线，不会尝试联网下载。'
        )

    # 2d. 自动选择端口（3306 -> 3307 -> 3308 -> 3309；全占报错并列 PID）
    selected_port = select_available_port(port_range)
    print(f'[bootstrap-mysql] 内置 MySQL 选定本地端口：127.0.0.1:{selected_port}')

    ini_path, err_log_path, pid_file_path = write_my_ini(runtime_dir, selected_port, mysqld_bin=bins['mysqld'])

    # 2e. 首次初始化 datadir
    if not is_datadir_initialized(rt_data_dir):
        initialize_datadir(bins['mysqld'], ini_path, runtime_dir, err_log_path)

    # 2f. DETACHED_PROCESS 启动 mysqld 并轮询就绪（<=60s）
    print(f'[bootstrap-mysql] 正在启动内置 MySQL 进程（日志：{err_log_path}）…')
    proc = start_mysqld_detached(bins['mysqld'], ini_path, runtime_dir)
    wait_for_mysql_ready(selected_port, proc=proc, err_log_path=err_log_path, timeout=ready_timeout)
    pid = _read_pid_file(pid_file_path) or proc.pid
    print(f'[bootstrap-mysql] 内置 MySQL 已就绪（PID {pid}，127.0.0.1:{selected_port}）。')

    # 2g. 生成随机密码、建库/建用户/授权、写 mysql-config.env、锁定 root 密码
    app_user = DEFAULT_USER
    app_password = generate_password(24)
    database = DEFAULT_DATABASE
    eff_srv_port = int(server_port) if server_port else (_read_env_server_port(env_path, 8321) if os.path.isfile(env_path) else 8321)

    try:
        root_conn = _try_mysql_connect(root_abs, '127.0.0.1', selected_port, 'root', '', timeout=5)
    except Exception as e:
        print_error_log_tail(err_log_path, max_lines=50)
        # 首次引导建账号前失败时清理刚拉起的 mysqld，避免遗留孤儿进程
        try:
            if bins['mysqladmin']:
                _run_mysqladmin_shutdown(bins['mysqladmin'], '127.0.0.1', selected_port, 'root', '')
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=5)
        except Exception:
            pass
        raise BootstrapError(f'内置 MySQL 已启动但 root 初始登录失败：{e}') from e

    try:
        # 先创建 pricelens 账号/库/权限并落盘 mysql-config.env，再锁定 root 密码，保证中途崩溃可重入恢复
        _ensure_pricelens_grants(root_conn, app_user, app_password, database, alter_root=False)
        write_mysql_config_env(
            env_path,
            host='127.0.0.1',
            port=selected_port,
            user=app_user,
            password=app_password,
            database=database,
            charset=DEFAULT_CHARSET,
            server_port=eff_srv_port,
            managed=True,
        )
        _ensure_pricelens_grants(root_conn, app_user, app_password, database, alter_root=True)
    finally:
        root_conn.close()

    save_runtime_state(root_abs, {
        'managed': True,
        'host': '127.0.0.1',
        'port': selected_port,
        'user': app_user,
        'database': database,
        'pid': pid,
        'pidFile': pid_file_path,
        'errLog': err_log_path,
        'iniPath': ini_path,
        'updatedAt': time.strftime('%Y-%m-%dT%H:%M:%S'),
    })
    print(f'[bootstrap-mysql] 已生成 {os.path.basename(env_path)} 并完成账号权限初始化（user={app_user}，db={database}）。')

    cfg_ready = {
        'host': '127.0.0.1',
        'port': selected_port,
        'user': app_user,
        'password': app_password,
        'database': database,
        'charset': DEFAULT_CHARSET,
    }
    imported = False
    if do_import:
        imported = run_initial_import_if_needed(root_abs, data_dir_abs, env_path, cfg_ready, force=force_import)

    return {
        'managed': True,
        'reused_external': False,
        'host': '127.0.0.1',
        'port': selected_port,
        'user': app_user,
        'database': database,
        'env_path': env_path,
        'pid': pid,
        'imported': imported,
    }


def _run_mysqladmin_shutdown(mysqladmin_bin, host, port, user, password, timeout=15):
    """通过临时 --defaults-extra-file 调用 mysqladmin shutdown（密码不暴露在命令行）。"""
    if not mysqladmin_bin or not os.path.isfile(mysqladmin_bin):
        return False
    fd, tmp_cnf = tempfile.mkstemp(prefix='pl-myadm-', suffix='.cnf')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            esc_u = str(user).replace('\\', '\\\\').replace('"', '\\"')
            f.write('[client]\n')
            f.write(f'user="{esc_u}"\n')
            if password:
                esc_p = str(password).replace('\\', '\\\\').replace('"', '\\"')
                f.write(f'password="{esc_p}"\n')
        try:
            os.chmod(tmp_cnf, 0o600)
        except OSError:
            pass
        cmd = [
            mysqladmin_bin,
            f'--defaults-extra-file={tmp_cnf}',
            '--protocol=TCP',
            f'--host={host}',
            f'--port={int(port)}',
            'shutdown',
        ]
        res = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding='utf-8',
            errors='replace',
            timeout=timeout,
            creationflags=_no_window_creationflags(),
        )
        return res.returncode == 0
    except Exception:
        return False
    finally:
        try:
            os.unlink(tmp_cnf)
        except OSError:
            pass


def _sql_shutdown_fallback(root, host, port, user, password):
    conn = None
    try:
        conn = _try_mysql_connect(root, host, port, user, password, timeout=3)
        with conn.cursor() as cur:
            cur.execute('SHUTDOWN')
        return True
    except Exception:
        return False
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def stop_bundled_mysql(
    *,
    root,
    env_file='mysql-config.env',
    mysqladmin_override=None,
    timeout=SHUTDOWN_TIMEOUT_SECONDS,
    force_after_timeout=False,
    quiet=False,
):
    """优雅停止包内托管的 mysqld（优先 mysqladmin shutdown；绝不停止外部已有 MySQL 服务）。"""
    root_abs = os.path.abspath(root)
    env_path = env_file if os.path.isabs(env_file) else os.path.join(root_abs, env_file)
    state = load_runtime_state(root_abs)
    bins = find_mysql_binaries(root_abs, mysqladmin_override=mysqladmin_override)
    runtime_dir = bins['runtime_dir']
    pid_file_path = state.get('pidFile') or os.path.join(runtime_dir, 'logs', 'mysqld.pid')

    if state and state.get('managed') is False:
        if not quiet:
            print('[bootstrap-mysql] 当前连接的是本机已有外部 MySQL 服务，保持其继续运行（不执行关停）。')
        return True

    if os.path.isfile(env_path) and not is_managed_env_file(env_path) and not state.get('managed'):
        if not quiet:
            print('[bootstrap-mysql] 当前 mysql-config.env 指向外部 MySQL，跳过内置停服。')
        return True

    cfg = None
    if os.path.isfile(env_path):
        try:
            cfg, _ = _load_env_cfg_clean(root_abs, env_path)
        except Exception:
            cfg = None

    port = int((cfg or {}).get('port') or state.get('port') or 0)
    user = (cfg or {}).get('user') or state.get('user') or DEFAULT_USER
    password = (cfg or {}).get('password') or ''
    pid = _read_pid_file(pid_file_path) or int(state.get('pid') or 0)

    port_alive = bool(port and is_port_in_use(port))
    pid_alive = bool(pid and _pid_alive(pid))

    # 安全护栏：若已记录的内置 mysqld PID 已经退出，绝不误向同端口的其他外部进程发停服指令
    if pid and not pid_alive:
        if not quiet:
            print('[bootstrap-mysql] 内置 MySQL 进程已停止。')
        return True

    if not port_alive and not pid_alive:
        if not quiet:
            print('[bootstrap-mysql] 内置 MySQL 当前未运行。')
        return True

    if not quiet:
        print(f'[bootstrap-mysql] 正在优雅停止内置 MySQL（端口 {port or "?"}，PID {pid or "?"}）…')

    shutdown_sent = False
    if port and port_alive:
        if bins['mysqladmin']:
            shutdown_sent = _run_mysqladmin_shutdown(bins['mysqladmin'], '127.0.0.1', port, user, password)
            if not shutdown_sent and pid_alive:
                shutdown_sent = _run_mysqladmin_shutdown(bins['mysqladmin'], '127.0.0.1', port, 'root', '')
        if not shutdown_sent:
            shutdown_sent = _sql_shutdown_fallback(root_abs, '127.0.0.1', port, user, password)
        if not shutdown_sent and pid_alive:
            shutdown_sent = _sql_shutdown_fallback(root_abs, '127.0.0.1', port, 'root', '')

    if not shutdown_sent and pid_alive and os.name != 'nt':
        try:
            os.kill(pid, signal.SIGTERM)
            shutdown_sent = True
        except OSError:
            pass

    if not shutdown_sent and not pid_alive:
        if not quiet:
            print(f'[bootstrap-mysql] 端口 {port} 当前监听进程与内置账号凭据不匹配，已跳过停服（不干扰外部进程）。')
        return True

    deadline = time.monotonic() + float(timeout)
    while time.monotonic() < deadline:
        p_dead = (not pid) or (not _pid_alive(pid))
        port_closed = (not port) or (not is_port_listening(port))
        if p_dead and port_closed:
            if not quiet:
                print('[bootstrap-mysql] 内置 MySQL 已优雅停止。')
            return True
        time.sleep(0.25)

    if force_after_timeout and pid and _pid_alive(pid):
        if not quiet:
            print(f'[bootstrap-mysql] 优雅停止超时，正在结束内置 mysqld 进程（PID {pid}）…', file=sys.stderr)
        if os.name == 'nt':
            subprocess.run(
                ['taskkill', '/F', '/PID', str(pid)],
                capture_output=True,
                creationflags=_no_window_creationflags(),
            )
        else:
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
        for _ in range(20):
            if not _pid_alive(pid):
                return True
            time.sleep(0.2)

    return not (pid and _pid_alive(pid)) and not (port and is_port_listening(port))


def uninstall_bundled_mysql(*, root, env_file='mysql-config.env', mysqladmin_override=None, assume_yes=False):
    """卸载内置 MySQL 运行时数据（停进程 + 删 mysql-runtime/data 等运行态），二次确认，绝不触碰 data/tables 与 data/dashboard。"""
    root_abs = os.path.abspath(root)
    env_path = env_file if os.path.isabs(env_file) else os.path.join(root_abs, env_file)
    runtime_dir = os.path.join(root_abs, 'mysql-runtime')

    if not assume_yes:
        print('============================================================')
        print('  卸载 PriceLens 内置 MySQL 运行时数据（危险操作 · 需二次确认）')
        print('============================================================')
        print(f'  将会执行：')
        print(f'    1. 优雅停止包内内置 mysqld 进程')
        print(f'    2. 删除 {os.path.join(runtime_dir, "data")}（MySQL 数据库文件）')
        print(f'    3. 清理 mysql-runtime\\logs、tmp、my.ini 及内置生成的 mysql-config.env')
        print(f'  绝对不会触碰：')
        print(f'    · data\\tables\\（12 张业务工作表 CSV）')
        print(f'    · data\\dashboard\\（10 张已发布洁净看板表 CSV）')
        print(f'    · mysql-runtime\\bin\\（保留内置程序，随时可再次双击启动重建）')
        print('')
        ans1 = input('【第 1 次确认】如确认停止并删除内置 MySQL 数据目录，请输入 YES 后按回车（其他任意输入取消）：').strip()
        if ans1.upper() != 'YES':
            print('[uninstall] 已取消卸载，未做任何改动。')
            return 0
        ans2 = input('【第 2 次确认】该操作将清空 mysql-runtime\\data 中的 MySQL 库表数据，请再次输入 UNINSTALL 确认：').strip()
        if ans2.upper() != 'UNINSTALL':
            print('[uninstall] 二次确认未通过，已取消卸载。')
            return 0

    stop_bundled_mysql(
        root=root_abs,
        env_file=env_path,
        mysqladmin_override=mysqladmin_override,
        timeout=20.0,
        force_after_timeout=True,
    )

    # 仅清理 mysql-runtime 内部的运行时产物，严禁触碰包根目录 data/tables 与 data/dashboard
    data_root_protected = os.path.abspath(os.path.join(root_abs, 'data'))
    targets_dirs = [
        os.path.join(runtime_dir, 'data'),
        os.path.join(runtime_dir, 'logs'),
        os.path.join(runtime_dir, 'tmp'),
    ]
    targets_files = [
        os.path.join(runtime_dir, 'my.ini'),
        os.path.join(runtime_dir, '.runtime-state.json'),
    ]
    if is_managed_env_file(env_path):
        targets_files.append(env_path)

    for d in targets_dirs:
        d_abs = os.path.abspath(d)
        # 安全硬护栏：确保删除目标严格位于 mysql-runtime 下且绝不指向 data/
        if d_abs == data_root_protected or d_abs.startswith(data_root_protected + os.sep):
            raise BootstrapError(f'安全拦截：拒绝删除业务数据目录 {d_abs}')
        if os.path.isdir(d_abs):
            shutil.rmtree(d_abs)
            print(f'[uninstall] 已删除目录：{d_abs}')

    for fp in targets_files:
        fp_abs = os.path.abspath(fp)
        if fp_abs.startswith(data_root_protected + os.sep):
            raise BootstrapError(f'安全拦截：拒绝删除业务数据文件 {fp_abs}')
        if os.path.isfile(fp_abs):
            os.unlink(fp_abs)
            print(f'[uninstall] 已删除文件：{fp_abs}')

    print('[uninstall] 内置 MySQL 运行时数据已清理完成（data/tables 与 data/dashboard 业务数据完好保留）。')
    return 0


def _install_win_console_ctrl_handler(callback):
    """在 Windows 控制台注册 SetConsoleCtrlHandler，捕获点击窗口 X（CTRL_CLOSE_EVENT）等关闭事件。"""
    global _WIN_CTRL_HANDLER_REF
    if os.name != 'nt':
        return
    try:
        handler_type = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_uint)

        def _handler(ctrl_type):
            # 0=CTRL_C, 1=CTRL_BREAK, 2=CTRL_CLOSE(点X), 5=CTRL_LOGOFF, 6=CTRL_SHUTDOWN
            if ctrl_type in (0, 1, 2, 5, 6):
                try:
                    callback(ctrl_type)
                except Exception:
                    pass
                # 返回 False 让进程在清理后正常退出（对于 CTRL_CLOSE_EVENT，Windows 等回调返回后再结束进程）
                return False
            return False

        _WIN_CTRL_HANDLER_REF = handler_type(_handler)
        ctypes.windll.kernel32.SetConsoleCtrlHandler(_WIN_CTRL_HANDLER_REF, True)
    except Exception:
        pass


def _spawn_shutdown_watchdog(root, parent_pid, env_path, mysqladmin_override=None):
    """
    启动独立守护进程监听启动器 PID：
    若用户在 Windows 点击控制台 X、通过任务管理器结束进程树或以 Job 对象强杀启动器导致未能完成 mysqladmin shutdown，
    已脱离父 Job（CREATE_BREAKAWAY_FROM_JOB）的独立守护进程会接力完成优雅 shutdown，确保无残留 mysqld.exe。
    若宿主 Job 禁止 breakaway（如 ERROR 1298 / 拒绝访问），则自动回退至 DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP。
    """
    cmd = [
        sys.executable,
        '-X',
        'utf8',
        os.path.abspath(__file__),
        '_watch',
        '--root',
        os.path.abspath(root),
        '--parent-pid',
        str(int(parent_pid)),
        '--env-file',
        os.path.abspath(env_path),
    ]
    if mysqladmin_override:
        cmd.extend(['--mysqladmin', mysqladmin_override])
    popen_kw = {
        'cwd': os.path.abspath(root),
        'stdin': subprocess.DEVNULL,
        'stdout': subprocess.DEVNULL,
        'stderr': subprocess.DEVNULL,
        'close_fds': True,
    }
    if os.name == 'nt':
        detached = getattr(subprocess, 'DETACHED_PROCESS', 0x00000008)
        new_group = getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0x00000200)
        breakaway = getattr(subprocess, 'CREATE_BREAKAWAY_FROM_JOB', CREATE_BREAKAWAY_FROM_JOB)
        base_flags = detached | new_group
        try:
            return subprocess.Popen(cmd, creationflags=(base_flags | breakaway), **popen_kw)
        except OSError:
            try:
                return subprocess.Popen(cmd, creationflags=base_flags, **popen_kw)
            except Exception:
                return None
    popen_kw['start_new_session'] = True
    try:
        return subprocess.Popen(cmd, **popen_kw)
    except Exception:
        return None


def _wait_for_pid_exit(pid):
    pid = int(pid)
    if pid <= 0:
        return
    if os.name == 'nt':
        try:
            SYNCHRONIZE = 0x00100000
            INFINITE = 0xFFFFFFFF
            handle = ctypes.windll.kernel32.OpenProcess(SYNCHRONIZE, False, pid)
            if handle:
                try:
                    ctypes.windll.kernel32.WaitForSingleObject(handle, INFINITE)
                    return
                finally:
                    ctypes.windll.kernel32.CloseHandle(handle)
        except Exception:
            pass
    while _pid_alive(pid):
        time.sleep(0.4)


def cmd_watch(args):
    _wait_for_pid_exit(args.parent_pid)
    # 稍等父进程自身 finally/CTRL_CLOSE_EVENT 清理先落完
    time.sleep(0.8)
    unregister_active_client(args.root, pid=args.parent_pid)
    if not has_other_active_clients(args.root, exclude_pid=args.parent_pid):
        stop_bundled_mysql(
            root=args.root,
            env_file=args.env_file,
            mysqladmin_override=args.mysqladmin,
            timeout=25.0,
            quiet=True,
        )
    return 0


def is_interactive_console():
    """判断当前是否处于交互式控制台（stdout/stdin 重定向或计划任务下返回 False）。"""
    try:
        return bool(
            sys.stdin is not None
            and sys.stdout is not None
            and hasattr(sys.stdin, 'isatty')
            and hasattr(sys.stdout, 'isatty')
            and sys.stdin.isatty()
            and sys.stdout.isatty()
        )
    except Exception:
        return False


def _extract_cli_port(argv):
    i = 0
    found = None
    while i < len(argv):
        a = argv[i]
        if a == '--port' and i + 1 < len(argv):
            i += 1
            if str(argv[i]).strip().isdigit():
                found = int(str(argv[i]).strip())
        elif a.startswith('--port='):
            val = a.split('=', 1)[1].strip()
            if val.isdigit():
                found = int(val)
        i += 1
    return found


def _replace_cli_port(argv, new_port):
    out = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == '--port' and i + 1 < len(argv):
            out.extend(['--port', str(int(new_port))])
            i += 2
            continue
        if a.startswith('--port='):
            out.append(f'--port={int(new_port)}')
            i += 1
            continue
        out.append(a)
        i += 1
    return out


def pick_alternate_web_port(start_port, max_span=20, port_in_use_fn=None):
    checker = port_in_use_fn or is_port_in_use
    base = int(start_port) + 1
    for p in range(base, base + max_span):
        if not checker(p):
            return p
    return base


def _resolve_requested_web_port(server_args, env_path, default_port):
    cli_port = _extract_cli_port(server_args)
    if cli_port:
        return int(cli_port)
    env_p = (os.environ.get('PRICLENS_PORT') or os.environ.get('PRICELENS_PORT') or '').strip()
    if env_p.isdigit():
        return int(env_p)
    return int(_read_env_server_port(env_path, int(default_port)))


def resolve_web_port_conflict(
    root_abs,
    env_path,
    target_port,
    *,
    is_interactive=None,
    input_fn=None,
    port_in_use_fn=None,
    inspect_occupant_fn=None,
    stop_pid_fn=None,
    wait_port_free_fn=None,
):
    """
    预检 Web 服务端口（默认 8321）占用状态：
    - 空闲：直接放行；
    - 非交互场景（stdout/stdin 重定向或计划任务）：保持默认拒绝安全语义，打印占用者信息并退出；
    - 交互场景 + 被另一 PriceLens 实例占用：提示 [1] 停止旧实例 / [2] 改用 8322（或首个空闲顺延端口）/ [3] 取消退出；
    - 交互场景 + 被非 PriceLens 进程占用：不提供杀进程选项，仅提示 [2] 改用顺延端口 / [3] 取消退出。
    """
    target_port = int(target_port)
    pg = _import_port_guard(root_abs)
    check_in_use = port_in_use_fn or is_port_in_use
    if not check_in_use(target_port):
        return {'action': 'continue', 'port': target_port, 'switched': False, 'exit_code': 0}

    inspect_fn = inspect_occupant_fn or pg.inspect_port_occupant
    occ = inspect_fn(target_port)

    is_pl = bool(occ and occ.get('is_pricelens'))
    occ_pid = int((occ or {}).get('pid') or 0)
    occ_name = str((occ or {}).get('name') or '')
    occ_dir = str((occ or {}).get('deploy_dir') or '')
    occ_is_mysql = bool((occ or {}).get('is_mysql'))

    print('============================================================')
    if is_pl:
        if occ_dir:
            print(f'[bootstrap-mysql] 端口 {target_port} 被另一个 PriceLens 实例占用（部署目录：{occ_dir}，PID {occ_pid}）。')
        else:
            print(f'[bootstrap-mysql] 端口 {target_port} 被另一个 PriceLens 实例占用（PID {occ_pid}）。')
    elif occ_pid:
        print(f'[bootstrap-mysql] 端口 {target_port} 已被进程 {occ_name or "未知进程"}（PID {occ_pid}）占用。')
    else:
        print(f'[bootstrap-mysql] 端口 {target_port} 已被占用，暂无法识别占用进程详情。')
    print('============================================================')

    interactive = is_interactive_console() if is_interactive is None else bool(is_interactive)
    if not interactive:
        print(
            f'[bootstrap-mysql] 当前为非交互模式，按默认拒绝策略中止启动（不自动停止旧进程，也不自动切换端口）。\n'
            f'[bootstrap-mysql] 请先关闭占用端口 {target_port} 的进程，或设置 PRICLENS_PORT=8322 后重新运行。',
            file=sys.stderr,
        )
        return {'action': 'abort', 'port': target_port, 'switched': False, 'exit_code': 1}

    alt_port = pick_alternate_web_port(target_port, port_in_use_fn=check_in_use)
    reader = input_fn or input
    if is_pl:
        mysql_note = '（旧实例为 MySQL 模式，数据不会丢失，仅停止服务）' if occ_is_mysql else ''
        print('请选择处理方式：')
        print(f'  [1] 停止旧实例并继续在端口 {target_port} 启动{mysql_note}')
        print(f'  [2] 本实例改用端口 {alt_port} 继续运行（同步写入 mysql-config.env）')
        print('  [3] 取消退出')
        prompt = '请输入选项 [1/2/3]（默认 3）：'
    else:
        print('请选择处理方式：')
        print(f'  [2] 本实例改用端口 {alt_port} 继续运行（同步写入 mysql-config.env）')
        print('  [3] 取消退出')
        prompt = '请输入选项 [2/3]（默认 3）：'

    try:
        choice = str(reader(prompt) or '').strip()
    except (EOFError, KeyboardInterrupt):
        choice = '3'

    if is_pl and choice == '1':
        pid_file_pid = int((occ or {}).get('pid_file_pid') or 0)
        kill_pid = pid_file_pid if (pid_file_pid and _pid_alive(pid_file_pid)) else occ_pid
        if occ_is_mysql:
            print('[bootstrap-mysql] 旧实例运行在 MySQL 模式：仅停止服务进程，数据库与 CSV 数据不会丢失。')
        if not kill_pid:
            raise BootstrapError(f'无法定位端口 {target_port} 旧实例 PID，请手动关闭旧服务窗口后重试。')
        print(f'[bootstrap-mysql] 正在停止旧 PriceLens 实例（PID {kill_pid}）…')
        stopper = stop_pid_fn or pg.stop_process_pid
        waiter = wait_port_free_fn or pg.wait_for_port_free
        stopper(kill_pid, timeout=8.0)
        if not waiter(target_port, timeout=8.0):
            raise BootstrapError(f'已尝试停止旧实例（PID {kill_pid}），但端口 {target_port} 仍未释放，请手动关闭旧窗口后重试。')
        print(f'[bootstrap-mysql] 旧实例已停止，端口 {target_port} 已释放，继续启动当前实例。')
        return {'action': 'continue', 'port': target_port, 'switched': False, 'exit_code': 0}

    if choice == '2':
        print(f'[bootstrap-mysql] 本实例将改用端口 {alt_port} 继续运行。')
        return {'action': 'switch', 'port': alt_port, 'switched': True, 'exit_code': 0}

    print('[bootstrap-mysql] 已取消启动。')
    return {'action': 'abort', 'port': target_port, 'switched': False, 'exit_code': 0}


def cmd_run(args):
    root_abs = os.path.abspath(args.root)
    env_path = args.env_file if os.path.isabs(args.env_file) else os.path.join(root_abs, args.env_file)
    ports = parse_port_range(args.port_range)

    server_args = list(args.server_args or [])
    if server_args and server_args[0] == '--':
        server_args = server_args[1:]

    requested_port = _resolve_requested_web_port(server_args, env_path, args.default_port)
    port_decision = resolve_web_port_conflict(root_abs, env_path, requested_port)
    if port_decision['action'] == 'abort':
        return int(port_decision.get('exit_code', 1))
    effective_port = int(port_decision['port'])
    if port_decision.get('switched'):
        server_args = _replace_cli_port(server_args, effective_port)

    info = ensure_mysql(
        root=root_abs,
        data_dir=args.data_dir,
        env_file=env_path,
        do_import=(not args.no_import),
        force_import=args.force_import,
        allow_sync_dir=args.allow_sync_dir,
        mysqld_override=args.mysqld,
        mysqladmin_override=args.mysqladmin,
        port_range=ports,
        ready_timeout=args.ready_timeout,
        server_port=effective_port,
    )

    if port_decision.get('switched') and os.path.isfile(env_path):
        update_env_server_port(env_path, effective_port)

    managed = bool(info.get('managed'))
    if managed:
        register_active_client(root_abs, os.getpid())
        _spawn_shutdown_watchdog(root_abs, os.getpid(), env_path, mysqladmin_override=args.mysqladmin)

    env = dict(os.environ)
    env['PRICLENS_STORAGE'] = 'mysql'
    env['PRICELENS_STORAGE'] = 'mysql'
    env['PRICLENS_PORT'] = str(effective_port)
    env['PRICELENS_PORT'] = str(effective_port)

    # 可选打印中文欢迎横幅
    if args.banner:
        ui_py = os.path.join(root_abs, '_launcher_ui.py')
        if os.path.isfile(ui_py):
            subprocess.run(
                [sys.executable, '-X', 'utf8', ui_py, args.banner, str(effective_port), '--use-env-file'],
                cwd=root_abs,
                env=env,
            )

    if '--env-file' not in server_args and not any(a.startswith('--env-file=') for a in server_args):
        server_args.extend(['--env-file', env_path])

    server_py = os.path.join(root_abs, 'server.py')
    if not os.path.isfile(server_py):
        raise BootstrapError(f'未找到服务器入口：{server_py}')

    browser_proc = None
    if args.open_browser:
        open_py = os.path.join(root_abs, '_open_browser_when_ready.py')
        if os.path.isfile(open_py):
            browser_proc = subprocess.Popen(
                [sys.executable, '-X', 'utf8', open_py, str(effective_port), '--use-env-file'],
                cwd=root_abs,
                env=env,
                creationflags=_no_window_creationflags(),
            )

    server_proc = subprocess.Popen([sys.executable, '-X', 'utf8', server_py, *server_args], cwd=root_abs, env=env)

    cleanup_lock = threading.Lock()
    cleaned = {'done': False}

    def _cleanup(reason='exit'):
        with cleanup_lock:
            if cleaned['done']:
                return
            cleaned['done'] = True
        if browser_proc is not None and browser_proc.poll() is None:
            try:
                browser_proc.terminate()
            except Exception:
                pass
        if server_proc.poll() is None:
            try:
                server_proc.terminate()
                server_proc.wait(timeout=5)
            except Exception:
                try:
                    server_proc.kill()
                except Exception:
                    pass
        if managed:
            remaining = unregister_active_client(root_abs, os.getpid())
            if not remaining:
                stop_bundled_mysql(
                    root=root_abs,
                    env_file=env_path,
                    mysqladmin_override=args.mysqladmin,
                    timeout=SHUTDOWN_TIMEOUT_SECONDS,
                )

    _install_win_console_ctrl_handler(lambda ctrl_type: _cleanup(f'win-ctrl-{ctrl_type}'))

    def _sig_handler(signum, _frame):
        _cleanup(f'signal-{signum}')
        raise SystemExit(0)

    for sig_name in ('SIGINT', 'SIGTERM', 'SIGHUP'):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                signal.signal(sig, _sig_handler)
            except Exception:
                pass

    rc = 0
    try:
        rc = server_proc.wait()
    except (KeyboardInterrupt, SystemExit):
        rc = 0
    finally:
        _cleanup('finally')
    return int(rc)


def build_parser():
    p = argparse.ArgumentParser(description='PriceLens 内置 MySQL 8.0 引导与生命周期管理')
    sub = p.add_subparsers(dest='cmd', required=True)

    def add_common(sp):
        sp.add_argument('--root', default=default_bundle_root(), help='部署包根目录（默认自动定位）')
        sp.add_argument('--env-file', default='mysql-config.env', help='MySQL 连接配置文件路径')
        sp.add_argument('--mysqld', default=None, help='可选：显式指定 mysqld 路径（默认使用包内 mysql-runtime/bin）')
        sp.add_argument('--mysqladmin', default=None, help='可选：显式指定 mysqladmin 路径')

    sp_ensure = sub.add_parser('ensure', help='幂等初始化/启动 MySQL 并按需导入初始数据')
    add_common(sp_ensure)
    sp_ensure.add_argument('--data-dir', default='data', help='CSV 数据目录（默认 data）')
    sp_ensure.add_argument('--no-import', action='store_true', help='仅确保 MySQL 启动和建账号，跳过首次 CSV 导入')
    sp_ensure.add_argument('--force-import', action='store_true', help='强制覆盖导入 CSV 数据到 MySQL')
    sp_ensure.add_argument('--allow-sync-dir', action='store_true', help='跳过同步盘路径检查（不推荐）')
    sp_ensure.add_argument('--port-range', default='3306-3309', help='自动端口选择范围（默认 3306-3309）')
    sp_ensure.add_argument('--ready-timeout', type=float, default=READY_TIMEOUT_SECONDS, help='端口就绪轮询超时秒数（默认 60）')
    sp_ensure.add_argument('--json', action='store_true', help='以 JSON 输出引导结果摘要')

    sp_run = sub.add_parser('run', help='引导内置 MySQL、运行 server.py，并在退出/关闭窗口时优雅停止 MySQL')
    add_common(sp_run)
    sp_run.add_argument('--data-dir', default='data', help='CSV 数据目录（默认 data）')
    sp_run.add_argument('--no-import', action='store_true', help='跳过首次 CSV 导入')
    sp_run.add_argument('--force-import', action='store_true', help='强制覆盖导入')
    sp_run.add_argument('--allow-sync-dir', action='store_true', help='跳过同步盘路径检查')
    sp_run.add_argument('--port-range', default='3306-3309', help='自动端口选择范围（默认 3306-3309）')
    sp_run.add_argument('--ready-timeout', type=float, default=READY_TIMEOUT_SECONDS, help='端口就绪超时秒数')
    sp_run.add_argument('--banner', default='', help='启动前通过 _launcher_ui.py 打印的横幅键名')
    sp_run.add_argument('--default-port', type=int, default=8321, help='Web 服务默认端口（供横幅与浏览器探测使用）')
    sp_run.add_argument('--open-browser', action='store_true', help='服务就绪后自动打开本机浏览器')
    sp_run.add_argument('server_args', nargs=argparse.REMAINDER, help='透传给 server.py 的命令行参数')

    sp_stop = sub.add_parser('stop', help='优雅停止包内内置 mysqld 进程')
    add_common(sp_stop)
    sp_stop.add_argument('--timeout', type=float, default=SHUTDOWN_TIMEOUT_SECONDS, help='等待退出超时秒数')

    sp_uninst = sub.add_parser('uninstall', help='二次确认后停止并清理内置 MySQL 运行时数据（不动 data/tables 与 data/dashboard）')
    add_common(sp_uninst)
    sp_uninst.add_argument('--yes', action='store_true', help='跳过交互式二次确认（仅用于自动化测试）')

    sp_watch = sub.add_parser('_watch', help=argparse.SUPPRESS)
    add_common(sp_watch)
    sp_watch.add_argument('--parent-pid', type=int, required=True)

    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        if args.cmd == 'ensure':
            info = ensure_mysql(
                root=args.root,
                data_dir=args.data_dir,
                env_file=args.env_file,
                do_import=(not args.no_import),
                force_import=args.force_import,
                allow_sync_dir=args.allow_sync_dir,
                mysqld_override=args.mysqld,
                mysqladmin_override=args.mysqladmin,
                port_range=parse_port_range(args.port_range),
                ready_timeout=args.ready_timeout,
            )
            if args.json:
                print(json.dumps(info, ensure_ascii=False))
            return 0
        if args.cmd == 'run':
            return cmd_run(args)
        if args.cmd == 'stop':
            ok = stop_bundled_mysql(
                root=args.root,
                env_file=args.env_file,
                mysqladmin_override=args.mysqladmin,
                timeout=args.timeout,
            )
            return 0 if ok else 1
        if args.cmd == 'uninstall':
            return uninstall_bundled_mysql(
                root=args.root,
                env_file=args.env_file,
                mysqladmin_override=args.mysqladmin,
                assume_yes=args.yes,
            )
        if args.cmd == '_watch':
            return cmd_watch(args)
    except BootstrapError as e:
        print(f'[bootstrap-mysql][错误] {e}', file=sys.stderr)
        return 1
    except Exception as e:
        print(f'[bootstrap-mysql][异常] {e}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
