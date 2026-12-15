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
SERVER_DIR = os.path.dirname(HERE) if os.path.basename(HERE).lower() in ('mysql-tools', 'mysql_tools') else HERE
for _sys_p in (SERVER_DIR, HERE):
    if _sys_p and _sys_p not in sys.path:
        sys.path.insert(0, _sys_p)

import port_guard  # noqa: E402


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

# InnoDB 容量默认值与分档基线（避免默认 100MB redo log 在首次全量导入大表时撑爆导致 mysqld 退出）
DEFAULT_INNODB_BUFFER_POOL_SIZE = '256M'
DEFAULT_INNODB_REDO_LOG_CAPACITY = '1G'
MIN_INNODB_BUFFER_POOL_BYTES = 64 * 1024 * 1024
MIN_INNODB_REDO_LOG_BYTES = 128 * 1024 * 1024
ENV_BUFFER_POOL_KEYS = ('PRICLENS_MYSQL_BUFFER_POOL_SIZE', 'PRICELENS_MYSQL_BUFFER_POOL_SIZE')
ENV_REDO_LOG_KEYS = ('PRICLENS_MYSQL_REDO_LOG_CAPACITY', 'PRICELENS_MYSQL_REDO_LOG_CAPACITY')
ENV_CAPACITY_MANUAL_KEYS = ('PRICLENS_MYSQL_CAPACITY_MANUAL', 'PRICELENS_MYSQL_CAPACITY_MANUAL')
# (档位名, CSV 字节下限, CSV 总行数下限, 推荐 buffer_pool, 推荐 redo_log_capacity)
CAPACITY_TIERS = (
    ('standard', 0, 0, '256M', '1G'),
    ('large', 64 * 1024 * 1024, 120_000, '512M', '2G'),
    ('xlarge', 200 * 1024 * 1024, 450_000, '768M', '3G'),
    ('xxlarge', 500 * 1024 * 1024, 1_000_000, '1G', '4G'),
)
BOOTSTRAP_IMPORT_KV_KEY = 'bootstrap_import_state'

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
# 记录当前进程拉起的 mysqld / watchdog Popen，供 POSIX 回收子进程避免僵尸进程与 ResourceWarning
_SPAWNED_PROCS = {}
_REAL_POPEN = subprocess.Popen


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
        pid_int = int(pid)
    except (TypeError, ValueError):
        return False
    if pid_int <= 0:
        return False
    proc = _SPAWNED_PROCS.get(pid_int)
    if proc is not None:
        if proc.poll() is not None:
            _SPAWNED_PROCS.pop(pid_int, None)
            return False
        return True
    return port_guard.pid_alive(pid_int)


def _unlink_quiet(path):
    try:
        os.unlink(path)
    except OSError:
        pass


def _replace_file_atomic(tmp, dst, retries=8, base_delay=0.025):
    """跨平台原子替换：Windows 下遇到杀软或并发读短暂占用（WinError 5/32）时指数退避重试。"""
    last_err = None
    max_tries = max(1, int(retries))
    for attempt in range(max_tries):
        try:
            os.replace(tmp, dst)
            return
        except PermissionError as e:
            last_err = e
            if os.name != 'nt' or attempt + 1 >= max_tries:
                raise
            time.sleep(base_delay * (1.6 ** attempt))
        except OSError as e:
            last_err = e
            winerr = getattr(e, 'winerror', None)
            if os.name != 'nt' or winerr not in (5, 32) or attempt + 1 >= max_tries:
                raise
            time.sleep(base_delay * (1.6 ** attempt))
    if last_err is not None:
        raise last_err


def _atomic_write_bytes(path, data):
    """原子落盘辅助（唯一同目录 .tmp + 异常清理 .tmp + Windows PermissionError 退避重试）。"""
    abs_p = os.path.abspath(path)
    parent = os.path.dirname(abs_p)
    if parent:
        os.makedirs(parent, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=parent or '.', suffix='.tmp')
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            f.flush()
        try:
            os.chmod(tmp, 0o644)
        except OSError:
            pass
        _replace_file_atomic(tmp, abs_p)
    except BaseException:
        _unlink_quiet(tmp)
        raise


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


is_port_listening = port_guard.is_port_listening
is_port_in_use = port_guard.is_port_in_use
_parse_windows_netstat_pids = port_guard.parse_windows_netstat_pids
_parse_lsof_pids = port_guard.parse_lsof_pids
find_port_occupants = port_guard.find_port_occupants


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
    _atomic_write_bytes(p, json.dumps(state, ensure_ascii=False, indent=2).encode('utf-8'))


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
    _atomic_write_bytes(p, json.dumps(sorted(set(int(x) for x in pids))).encode('utf-8'))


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


def parse_mysql_size_bytes(raw):
    """解析 MySQL 容量串（如 256M / 1G / 1536M / 2GB / 1073741824）为字节数；无效返回 None。"""
    if raw is None:
        return None
    s = str(raw).strip().upper()
    if not s:
        return None
    m = re.fullmatch(r'(\d+)\s*([KMG])?B?', s)
    if not m:
        return None
    num = int(m.group(1))
    unit = m.group(2) or ''
    if num <= 0:
        return None
    mult = {'': 1, 'K': 1024, 'M': 1024 * 1024, 'G': 1024 * 1024 * 1024}[unit]
    return num * mult


def format_mysql_size(num_bytes):
    """将字节数规范化为 MySQL my.ini 标准单位串（G / M / K，避免带 B 后缀导致 mysqld 拒载）。"""
    b = max(1024 * 1024, int(num_bytes))
    gib = 1024 * 1024 * 1024
    mib = 1024 * 1024
    if b >= gib and b % gib == 0:
        return f'{b // gib}G'
    if b % mib == 0:
        return f'{b // mib}M'
    return f'{max(1, (b + mib - 1) // mib)}M'


def normalize_mysql_size(raw, default, min_bytes):
    """规范化容量配置：非法或过小值回退 default，合法值转为 my.ini 可接受的 M/G 格式。"""
    parsed = parse_mysql_size_bytes(raw)
    if parsed is None or parsed < int(min_bytes):
        return default
    return format_mysql_size(parsed)


def _detect_system_memory_bytes():
    """纯标准库读取物理内存字节数（供自动推荐 buffer_pool 做安全上限保护；失败返回 None）。"""
    if os.name == 'nt':
        try:
            class _MemoryStatusEx(ctypes.Structure):
                _fields_ = [
                    ('dwLength', ctypes.c_ulong),
                    ('dwMemoryLoad', ctypes.c_ulong),
                    ('ullTotalPhys', ctypes.c_ulonglong),
                    ('ullAvailPhys', ctypes.c_ulonglong),
                    ('ullTotalPageFile', ctypes.c_ulonglong),
                    ('ullAvailPageFile', ctypes.c_ulonglong),
                    ('ullTotalVirtual', ctypes.c_ulonglong),
                    ('ullAvailVirtual', ctypes.c_ulonglong),
                    ('ullAvailExtendedVirtual', ctypes.c_ulonglong),
                ]

            stat = _MemoryStatusEx()
            stat.dwLength = ctypes.sizeof(_MemoryStatusEx)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return int(stat.ullTotalPhys)
        except Exception:
            return None
        return None
    try:
        pages = os.sysconf('SC_PHYS_PAGES')
        page_sz = os.sysconf('SC_PAGE_SIZE')
        if pages > 0 and page_sz > 0:
            return int(pages) * int(page_sz)
    except Exception:
        pass
    return None


def _fast_count_csv_data_rows(path):
    """快速统计单个 CSV 文件的数据行数（扣除表头行，忽略空文件）。"""
    try:
        sz = os.path.getsize(path)
        if sz <= 0:
            return 0
        newlines = 0
        last_byte = b''
        with open(path, 'rb') as f:
            while True:
                chunk = f.read(1024 * 1024)
                if not chunk:
                    break
                newlines += chunk.count(b'\n')
                last_byte = chunk[-1:]
        total_lines = newlines + (0 if last_byte == b'\n' else 1)
        return max(0, total_lines - 1)
    except OSError:
        return 0


def estimate_csv_dataset_stats(data_dir):
    """估算待导入 CSV 数据集的总体积与总行数（扫描 data/tables/*.csv）。"""
    tables_dir = os.path.join(os.path.abspath(data_dir), 'tables') if data_dir else ''
    total_bytes = 0
    total_rows = 0
    file_count = 0
    largest_file = ''
    largest_bytes = 0
    if tables_dir and os.path.isdir(tables_dir):
        try:
            names = sorted(os.listdir(tables_dir))
        except OSError:
            names = []
        for fname in names:
            if not fname.lower().endswith('.csv'):
                continue
            full = os.path.join(tables_dir, fname)
            if not os.path.isfile(full):
                continue
            try:
                sz = os.path.getsize(full)
            except OSError:
                continue
            rows = _fast_count_csv_data_rows(full)
            total_bytes += sz
            total_rows += rows
            file_count += 1
            if sz > largest_bytes:
                largest_bytes = sz
                largest_file = fname
    return {
        'total_bytes': total_bytes,
        'total_mb': round(total_bytes / (1024 * 1024), 2),
        'total_rows': total_rows,
        'file_count': file_count,
        'largest_file': largest_file,
        'largest_bytes': largest_bytes,
    }


def recommend_innodb_capacity(data_dir=None, *, total_bytes=None, total_rows=None, system_ram_bytes=None):
    """按 CSV 总体积与行数分档估算推荐的 innodb_buffer_pool_size 与 innodb_redo_log_capacity。"""
    if total_bytes is None or total_rows is None:
        stats = estimate_csv_dataset_stats(data_dir)
        eff_bytes = stats['total_bytes'] if total_bytes is None else int(total_bytes)
        eff_rows = stats['total_rows'] if total_rows is None else int(total_rows)
        file_count = stats['file_count']
    else:
        eff_bytes = int(total_bytes)
        eff_rows = int(total_rows)
        file_count = 0

    chosen = CAPACITY_TIERS[0]
    for tier in CAPACITY_TIERS:
        _name, min_b, min_r, _buf, _redo = tier
        if eff_bytes >= min_b or eff_rows >= min_r:
            chosen = tier

    tier_name, _min_b, _min_r, rec_buf, rec_redo = chosen
    buf_bytes = parse_mysql_size_bytes(rec_buf) or parse_mysql_size_bytes(DEFAULT_INNODB_BUFFER_POOL_SIZE)
    ram = _detect_system_memory_bytes() if system_ram_bytes is None else system_ram_bytes
    ram_capped = False
    if ram and ram > 0:
        # 自动推荐上限不超过物理内存的 25%，但绝不低于已验证的 256M 基线
        floor_b = parse_mysql_size_bytes(DEFAULT_INNODB_BUFFER_POOL_SIZE)
        quarter_ram = max(floor_b, (int(ram * 0.25) // (64 * 1024 * 1024)) * (64 * 1024 * 1024))
        if buf_bytes > quarter_ram:
            buf_bytes = max(floor_b, quarter_ram)
            rec_buf = format_mysql_size(buf_bytes)
            ram_capped = True

    return {
        'tier': tier_name,
        'buffer_pool_size': rec_buf,
        'redo_log_capacity': rec_redo,
        'buffer_pool_bytes': parse_mysql_size_bytes(rec_buf),
        'redo_log_bytes': parse_mysql_size_bytes(rec_redo),
        'total_bytes': eff_bytes,
        'total_mb': round(eff_bytes / (1024 * 1024), 2),
        'total_rows': eff_rows,
        'file_count': file_count,
        'ram_capped': ram_capped,
    }


def _first_present_key(mapping, keys):
    if not isinstance(mapping, dict):
        return ''
    for k in keys:
        v = mapping.get(k)
        if v is not None and str(v).strip() != '':
            return str(v).strip()
    return ''


def resolve_innodb_capacity(
    data_dir,
    *,
    env_file_vars=None,
    process_env=None,
    for_import=False,
    system_ram_bytes=None,
):
    """
    综合进程环境变量、mysql-config.env 配置项与 CSV 数据量分档，确定本次生效的 InnoDB 容量：
      1. 进程环境变量（PRICLENS_MYSQL_BUFFER_POOL_SIZE / PRICLENS_MYSQL_REDO_LOG_CAPACITY）最高优先级；
      2. mysql-config.env 中已有配置默认持续保留（重启不被 write_my_ini 覆盖回固定值）；
      3. 全量导入前（for_import=True）若 env 未设置或低于当前 CSV 数据量分档推荐值，且未设
         PRICLENS_MYSQL_CAPACITY_MANUAL=1，则自动上调至推荐值并标记 env_needs_update=True 以便写回持久化。
    """
    proc_env = os.environ if process_env is None else process_env
    file_env = env_file_vars if isinstance(env_file_vars, dict) else {}
    rec = recommend_innodb_capacity(data_dir, system_ram_bytes=system_ram_bytes)

    manual_lock = _first_present_key(proc_env, ENV_CAPACITY_MANUAL_KEYS) or _first_present_key(file_env, ENV_CAPACITY_MANUAL_KEYS)
    is_manual_locked = str(manual_lock).strip().lower() in ('1', 'true', 'yes', 'on')

    def _pick(keys, rec_val, min_b):
        p_raw = _first_present_key(proc_env, keys)
        p_bytes = parse_mysql_size_bytes(p_raw)
        if p_bytes is not None and p_bytes >= min_b:
            return format_mysql_size(p_bytes), 'process-env', False

        f_raw = _first_present_key(file_env, keys)
        f_bytes = parse_mysql_size_bytes(f_raw)
        rec_bytes = parse_mysql_size_bytes(rec_val)
        if f_bytes is not None and f_bytes >= min_b:
            if for_import and not is_manual_locked and rec_bytes and f_bytes < rec_bytes:
                return rec_val, 'auto-upgraded', True
            return format_mysql_size(f_bytes), 'env-file', False

        return rec_val, 'auto', True

    buf_val, buf_src, buf_dirty = _pick(ENV_BUFFER_POOL_KEYS, rec['buffer_pool_size'], MIN_INNODB_BUFFER_POOL_BYTES)
    redo_val, redo_src, redo_dirty = _pick(ENV_REDO_LOG_KEYS, rec['redo_log_capacity'], MIN_INNODB_REDO_LOG_BYTES)

    return {
        **rec,
        'buffer_pool_size': buf_val,
        'redo_log_capacity': redo_val,
        'buffer_pool_bytes': parse_mysql_size_bytes(buf_val),
        'redo_log_bytes': parse_mysql_size_bytes(redo_val),
        'buffer_source': buf_src,
        'redo_source': redo_src,
        'env_needs_update': bool(buf_dirty or redo_dirty),
    }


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
    innodb_buffer_pool_size=None,
    innodb_redo_log_capacity=None,
):
    marker = MANAGED_ENV_MARKER if managed else EXTERNAL_ENV_MARKER
    note = (
        '# 本文件由 PriceLens 内置 MySQL 引导脚本自动生成（端口与容量自动分配；调优请改此处，切勿手改 my.ini）'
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
    ]
    if managed:
        buf_val = normalize_mysql_size(
            innodb_buffer_pool_size,
            DEFAULT_INNODB_BUFFER_POOL_SIZE,
            MIN_INNODB_BUFFER_POOL_BYTES,
        )
        redo_val = normalize_mysql_size(
            innodb_redo_log_capacity,
            DEFAULT_INNODB_REDO_LOG_CAPACITY,
            MIN_INNODB_REDO_LOG_BYTES,
        )
        lines.extend([
            '',
            '# 内置 InnoDB 容量参数（按 CSV 数据量自动分档估算；my.ini 每次启动由此同步生成）',
            f'PRICLENS_MYSQL_BUFFER_POOL_SIZE={buf_val}',
            f'PRICLENS_MYSQL_REDO_LOG_CAPACITY={redo_val}',
        ])
    lines.extend([
        '',
        f'PRICLENS_PORT={int(server_port)}',
        '',
    ])
    _atomic_write_bytes(env_path, '\r\n'.join(lines).encode('utf-8'))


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
    _atomic_write_bytes(env_path, '\r\n'.join(out_lines).encode('utf-8'))
    return True


def update_env_innodb_capacity(env_path, buffer_pool_size, redo_log_capacity):
    """原子写回 mysql-config.env 中的 InnoDB 容量配置（保留端口、密码与其他自定义配置）。"""
    if not env_path or not os.path.isfile(env_path):
        return False
    buf_val = normalize_mysql_size(buffer_pool_size, DEFAULT_INNODB_BUFFER_POOL_SIZE, MIN_INNODB_BUFFER_POOL_BYTES)
    redo_val = normalize_mysql_size(redo_log_capacity, DEFAULT_INNODB_REDO_LOG_CAPACITY, MIN_INNODB_REDO_LOG_BYTES)
    with open(env_path, encoding='utf-8-sig', errors='replace') as f:
        raw_lines = f.read().splitlines()
    replaced_buf = False
    replaced_redo = False
    out_lines = []
    for line in raw_lines:
        s = line.strip()
        if s.startswith('PRICLENS_MYSQL_BUFFER_POOL_SIZE=') or s.startswith('PRICELENS_MYSQL_BUFFER_POOL_SIZE='):
            out_lines.append(f'PRICLENS_MYSQL_BUFFER_POOL_SIZE={buf_val}')
            replaced_buf = True
        elif s.startswith('PRICLENS_MYSQL_REDO_LOG_CAPACITY=') or s.startswith('PRICELENS_MYSQL_REDO_LOG_CAPACITY='):
            out_lines.append(f'PRICLENS_MYSQL_REDO_LOG_CAPACITY={redo_val}')
            replaced_redo = True
        else:
            out_lines.append(line)
    if not replaced_buf or not replaced_redo:
        if out_lines and out_lines[-1].strip():
            out_lines.append('')
        if not replaced_buf and not replaced_redo:
            out_lines.append('# 内置 InnoDB 容量参数（按 CSV 数据量自动分档估算；my.ini 每次启动由此同步生成）')
        if not replaced_buf:
            out_lines.append(f'PRICLENS_MYSQL_BUFFER_POOL_SIZE={buf_val}')
        if not replaced_redo:
            out_lines.append(f'PRICLENS_MYSQL_REDO_LOG_CAPACITY={redo_val}')
    out_lines.append('')
    _atomic_write_bytes(env_path, '\r\n'.join(out_lines).encode('utf-8'))
    return True


def write_my_ini(
    runtime_dir,
    port,
    mysqld_bin='',
    *,
    innodb_buffer_pool_size=None,
    innodb_redo_log_capacity=None,
):
    """在 mysql-runtime/ 生成包内自包含 my.ini（兼容中文路径、空格路径与 Windows ANSI codepage）。"""
    runtime_dir = os.path.abspath(runtime_dir)
    data_dir = os.path.join(runtime_dir, 'data')
    logs_dir = os.path.join(runtime_dir, 'logs')
    tmp_dir = os.path.join(runtime_dir, 'tmp')
    share_dir = os.path.join(runtime_dir, 'share')
    charsets_dir = os.path.join(share_dir, 'charsets')
    plugin_dir = os.path.join(runtime_dir, 'lib', 'plugin')
    os.makedirs(data_dir, exist_ok=True)
    os.makedirs(logs_dir, exist_ok=True)
    os.makedirs(tmp_dir, exist_ok=True)

    err_log_path = os.path.join(logs_dir, 'mysqld.err.log')
    pid_file_path = os.path.join(logs_dir, 'mysqld.pid')

    eff_buf = normalize_mysql_size(
        innodb_buffer_pool_size,
        DEFAULT_INNODB_BUFFER_POOL_SIZE,
        MIN_INNODB_BUFFER_POOL_BYTES,
    )
    eff_redo = normalize_mysql_size(
        innodb_redo_log_capacity,
        DEFAULT_INNODB_REDO_LOG_CAPACITY,
        MIN_INNODB_REDO_LOG_BYTES,
    )

    # 保持注释纯 ASCII，确保 Windows 路径为 ASCII 时整份 my.ini 走纯 ASCII 编码
    ini_lines = [
        '# Auto-generated by PriceLens bootstrap_mysql.py on each start.',
        '# Tune PRICLENS_MYSQL_BUFFER_POOL_SIZE / PRICLENS_MYSQL_REDO_LOG_CAPACITY in mysql-config.env instead.',
        '[mysqld]',
    ]
    # 仅当实际执行的 mysqld 位于包内 mysql-runtime/ 下且存在配套 share/english/errmsg.sys 时，
    # 才将 basedir / lc-messages-dir / plugin-dir 指向包内目录；避免 macOS/Linux 回退系统 mysqld 时混用跨版本组件。
    rt_norm = os.path.normcase(runtime_dir)
    mysqld_is_bundled = bool(
        mysqld_bin and os.path.normcase(os.path.abspath(mysqld_bin)).startswith(rt_norm + os.sep)
    )
    if mysqld_is_bundled and os.path.isfile(os.path.join(share_dir, 'english', 'errmsg.sys')):
        ini_lines.append(f'basedir={_quote_ini_value(format_ini_path(runtime_dir))}')
        ini_lines.append(f'lc-messages-dir={_quote_ini_value(format_ini_path(share_dir))}')
        if os.path.isdir(charsets_dir):
            ini_lines.append(f'character-sets-dir={_quote_ini_value(format_ini_path(charsets_dir))}')
        if os.path.isdir(plugin_dir):
            ini_lines.append(f'plugin-dir={_quote_ini_value(format_ini_path(plugin_dir))}')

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
        f'innodb_buffer_pool_size={eff_buf}',
        f'innodb_redo_log_capacity={eff_redo}',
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

    _atomic_write_bytes(ini_path, raw_bytes)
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


def _read_file_lines_from_offset(path, offset=0, max_lines=80):
    """读取日志从指定字节偏移起新增的内容（若文件被截断则回退读末尾）。"""
    if not path or not os.path.isfile(path):
        return []
    try:
        sz = os.path.getsize(path)
        start = int(offset) if 0 <= int(offset) <= sz else 0
        with open(path, 'rb') as f:
            f.seek(start)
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


def diagnose_mysqld_err_log(lines, *, crashed=False, exit_code=None, current_redo='', current_buffer=''):
    """结合 mysqld.err.log 片段与退出状态输出可操作的中文根因诊断与调优建议。"""
    text = '\n'.join(lines or ())
    low = text.lower()
    saw_redo_warn = (
        'unable to reserve space in redo log' in low
        or 'innodb_redo_log_capacity' in low
        or ('redo log' in low and ('warning' in low or 'error' in low or 'full' in low))
    )
    saw_oom = (
        'out of memory' in low
        or 'cannot allocate memory' in low
        or ('buffer pool' in low and ('failed' in low or 'cannot' in low or 'error' in low))
        or 'mmap(' in low
    )
    saw_disk_full = (
        'no space left' in low
        or 'disk full' in low
        or 'errno: 28' in low
        or 'errno 28' in low
        or 'errcode: 28' in low
    )
    has_shutdown = (
        'shutdown complete' in low
        or 'normal shutdown' in low
        or 'received shutdown' in low
    )
    causes = []
    suggestions = []
    if saw_redo_warn:
        causes.append('InnoDB redo log 空间不足（日志出现 unable to reserve space in redo log / redo log 告警）')
        next_redo = '2G'
        cur_b = parse_mysql_size_bytes(current_redo)
        if cur_b and cur_b >= 2 * 1024 * 1024 * 1024:
            next_redo = '4G'
        elif cur_b and cur_b >= 1024 * 1024 * 1024:
            next_redo = '2G'
        suggestions.append(
            f'在根目录 mysql-config.env 中调大 PRICLENS_MYSQL_REDO_LOG_CAPACITY={next_redo}（当前：{current_redo or "未配置"}），切勿手改 my.ini'
        )
    if saw_oom:
        causes.append('系统可用内存不足或 InnoDB 缓冲池分配失败')
        suggestions.append(
            f'在 mysql-config.env 中适当调整 PRICLENS_MYSQL_BUFFER_POOL_SIZE（当前：{current_buffer or "默认"}，建议 256M~512M）并关闭占内存程序后重试'
        )
    if saw_disk_full:
        causes.append('数据目录所在磁盘剩余空间不足（errno 28）')
        suggestions.append('请清理部署包所在磁盘空间（建议至少预留 3~5 GB）后重新启动')
    if crashed and not has_shutdown:
        causes.append('mysqld.err.log 末尾无正常 Shutdown 记录，表明 mysqld 在高写入压力下异常退出（非正常停机）')
        if not saw_redo_warn:
            suggestions.append(
                '建议在根目录 mysql-config.env 中调大 PRICLENS_MYSQL_REDO_LOG_CAPACITY=2G 与 PRICLENS_MYSQL_BUFFER_POOL_SIZE=512M 后重新启动'
            )
    if not suggestions:
        suggestions.append('查看上方 mysqld.err.log 尾部日志排查具体错误；确认无误后重新双击启动脚本即可自动幂等续跑导入')
    summary = '；'.join(causes) if causes else ('导入期间内置 mysqld 异常退出' if crashed else 'CSV 导入至 MySQL 未完成')
    return {
        'summary': summary,
        'causes': causes,
        'suggestions': suggestions,
        'saw_redo_warning': saw_redo_warn,
        'saw_oom': saw_oom,
        'saw_disk_full': saw_disk_full,
        'has_shutdown_record': has_shutdown,
        'crashed': bool(crashed),
        'exit_code': exit_code,
    }


def _query_running_innodb_capacity(root, cfg):
    """查询运行中 MySQL 实例当前生效的 (innodb_buffer_pool_size, innodb_redo_log_capacity) 字节数。"""
    conn = None
    try:
        conn = _try_mysql_connect(
            root,
            cfg['host'],
            cfg['port'],
            cfg['user'],
            cfg.get('password') or '',
            database=None,
            timeout=4,
        )
        with conn.cursor() as cur:
            cur.execute('SELECT @@innodb_buffer_pool_size, @@innodb_redo_log_capacity')
            row = cur.fetchone()
            if row and len(row) >= 2:
                return int(row[0] or 0), int(row[1] or 0)
    except Exception:
        pass
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
    return 0, 0


def _update_runtime_state(root_abs, patch):
    cur = load_runtime_state(root_abs)
    cur.update(patch)
    cur['updatedAt'] = time.strftime('%Y-%m-%dT%H:%M:%S')
    save_runtime_state(root_abs, cur)
    return cur


def _set_local_import_state(root_abs, status, error=''):
    patch = {
        'importState': str(status),
        'importStateAt': time.strftime('%Y-%m-%dT%H:%M:%S'),
    }
    if error:
        patch['importError'] = str(error)[:400]
    elif status == 'completed':
        patch['importError'] = ''
    return _update_runtime_state(root_abs, patch)


def _write_db_import_state(root, cfg, status, detail=''):
    """将引导导入状态写入 pl_kv_store（若表尚未建好则静默跳过，由本地 .runtime-state.json 兜底）。"""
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
                "SELECT 1 FROM information_schema.tables WHERE table_schema = %s AND table_name = 'pl_kv_store' LIMIT 1",
                (cfg['database'],),
            )
            if cur.fetchone() is None:
                return False
            now_iso = time.strftime('%Y-%m-%dT%H:%M:%S')
            payload = json.dumps(
                {
                    'status': str(status),
                    'updatedAt': now_iso,
                    'detail': str(detail or '')[:300],
                },
                ensure_ascii=False,
            )
            cur.execute(
                'INSERT INTO `pl_kv_store` (`k`, `v`, `updated_at`) VALUES (%s, %s, %s) '
                'ON DUPLICATE KEY UPDATE `v` = VALUES(`v`), `updated_at` = VALUES(`updated_at`)',
                (BOOTSTRAP_IMPORT_KV_KEY, payload, now_iso),
            )
        return True
    except Exception:
        return False
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def _csv_price_table_non_empty(data_dir):
    if not data_dir:
        return False
    p = os.path.join(os.path.abspath(data_dir), 'tables', '价格主表.csv')
    return os.path.isfile(p) and _fast_count_csv_data_rows(p) > 0


def inspect_database_import_state(root, cfg, *, data_dir=None, managed=False):
    """
    综合检查目标 MySQL 的导入完整度，精确区分四态，避免半途崩溃后误跳过或重复导入：
      - 'complete'     : 导入与发布已完整落库，可幂等跳过；
      - 'empty'        : 库内无业务数据，需执行首次全量导入；
      - 'incomplete'   : 检测到上次导入中断/部分落库（如崩溃或缺少核心表），需以 --force 幂等续跑；
      - 'needs_publish': 工作底表已完整落库但洁净看板发布层缺失（未设中断标记时仅补发布，不覆写工作表）。
    """
    root_abs = os.path.abspath(root)
    local_state_doc = load_runtime_state(root_abs) if managed else {}
    local_status = str(local_state_doc.get('importState') or '').strip().lower()

    conn = None
    kv_state = None
    present_rows = {}
    existing_tables = set()
    try:
        conn = _try_mysql_connect(
            root_abs,
            cfg['host'],
            cfg['port'],
            cfg['user'],
            cfg.get('password') or '',
            database=cfg['database'],
            timeout=5,
        )
        with conn.cursor() as cur:
            cur.execute(
                'SELECT table_name FROM information_schema.tables WHERE table_schema = %s',
                (cfg['database'],),
            )
            existing_tables = {str(r[0]).lower() for r in cur.fetchall()}
            if 'pl_kv_store' in existing_tables:
                try:
                    cur.execute('SELECT `v` FROM `pl_kv_store` WHERE `k` = %s', (BOOTSTRAP_IMPORT_KV_KEY,))
                    kv_row = cur.fetchone()
                    if kv_row and kv_row[0]:
                        parsed_kv = json.loads(kv_row[0])
                        if isinstance(parsed_kv, dict):
                            kv_state = parsed_kv
                except Exception:
                    kv_state = None
            check_tbls = (
                'pl_price_main',
                'pl_sales',
                'pl_product_tree',
                'pl_time',
                'pl_dashboard_price',
                'pl_dashboard_publish_meta',
            )
            for tbl in check_tbls:
                if tbl in existing_tables:
                    cur.execute(f'SELECT 1 FROM `{tbl}` LIMIT 1')
                    present_rows[tbl] = cur.fetchone() is not None
                else:
                    present_rows[tbl] = False
    except Exception as e:
        return {
            'status': 'empty',
            'reason': f'无法读取数据库状态（{e}）',
            'has_work_data': False,
            'has_publish_meta': False,
            'present_rows': {},
            'kv_state': None,
            'local_state': local_status,
        }
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass

    has_price_main = bool(present_rows.get('pl_price_main'))
    has_product_tree = bool(present_rows.get('pl_product_tree'))
    has_time = bool(present_rows.get('pl_time'))
    has_dash_price = bool(present_rows.get('pl_dashboard_price'))
    has_pub_meta = bool(present_rows.get('pl_dashboard_publish_meta'))
    has_work_data = bool(has_price_main or has_product_tree or has_time)
    has_any_data = bool(has_work_data or has_dash_price or has_pub_meta)

    kv_status = str((kv_state or {}).get('status') or '').strip().lower()
    csv_has_price = _csv_price_table_non_empty(data_dir)

    base = {
        'has_work_data': has_work_data,
        'has_publish_meta': has_pub_meta,
        'present_rows': present_rows,
        'kv_state': kv_state,
        'local_state': local_status,
    }

    # 1. 数据库内明确记录了上次引导导入未完成 -> 判定 incomplete（续跑）
    if kv_status in ('in_progress', 'failed'):
        return {**base, 'status': 'incomplete', 'reason': f'上次导入未正常结束（库内状态={kv_status}）'}

    # 2. 数据库内明确标记已完成 -> 核对确实存在业务数据与发布元数据
    if kv_status == 'completed':
        if has_pub_meta and (has_work_data or has_dash_price):
            return {**base, 'status': 'complete', 'reason': '已完成首次导入与看板发布'}
        if has_any_data:
            return {**base, 'status': 'incomplete', 'reason': '库内记录为已完成但缺少核心表或看板发布元数据'}
        return {**base, 'status': 'empty', 'reason': '库内业务表为空'}

    # 3. 托管内置实例：本地运行态记录上次导入中断/崩溃（可能来不及写回 pl_kv_store）
    if managed and local_status in ('in_progress', 'failed'):
        if has_any_data:
            return {**base, 'status': 'incomplete', 'reason': f'上次内置导入异常中断（本地状态={local_status}）'}
        return {**base, 'status': 'empty', 'reason': f'上次内置导入中断且事务已回滚（本地状态={local_status}）'}

    # 4. 兼容已有外部库或历史旧包升级（无 bootstrap_import_state 标记）
    if not has_any_data:
        return {**base, 'status': 'empty', 'reason': '库内尚无业务数据'}

    if has_pub_meta and (has_work_data or has_dash_price):
        if csv_has_price and has_work_data and not has_price_main:
            return {**base, 'status': 'incomplete', 'reason': '检测到部分维表已落库但核心价格主表为空'}
        return {**base, 'status': 'complete', 'reason': '检测到完整业务数据与看板发布层'}

    if has_work_data and not has_pub_meta:
        if csv_has_price and not has_price_main:
            return {**base, 'status': 'incomplete', 'reason': '检测到部分维表已落库但核心价格主表为空且未发布看板'}
        if managed:
            return {**base, 'status': 'needs_publish', 'reason': '工作底表已落库但缺少洁净看板发布层'}
        return {**base, 'status': 'complete', 'reason': '检测到外部 MySQL 已有业务数据'}

    return {**base, 'status': 'incomplete', 'reason': '库内仅存部分数据，缺少完整工作表与发布记录'}


def database_has_business_data(root, cfg):
    """检测目标 MySQL 数据库是否已完整导入业务数据或已有看板发布记录（供幂等判断）。"""
    return inspect_database_import_state(root, cfg)['status'] == 'complete'


def _is_managed_mysqld_dead(*, managed, mysqld_proc, mysqld_pid, port):
    """检测托管内置 mysqld 是否已退出；返回 (dead: bool, exit_code: int | None)。"""
    if mysqld_proc is not None:
        rc = mysqld_proc.poll()
        if rc is not None:
            return True, rc
    if managed and mysqld_pid and int(mysqld_pid) > 0:
        if not _pid_alive(int(mysqld_pid)):
            return True, None
    if managed and port and int(port) > 0:
        if not is_port_listening(int(port)):
            return True, None
    return False, None


def _run_monitored_migrate_cmd(
    cmd,
    *,
    cwd,
    env,
    cfg,
    managed=False,
    mysqld_proc=None,
    mysqld_pid=0,
    err_log_path=None,
    capacity_info=None,
    action_label='导入 CSV 数据到 MySQL',
    poll_interval=0.35,
):
    """
    执行 migrate_mysql.py 并全程监控内置 mysqld 存活状态与 mysqld.err.log：
      - 若导入期间 mysqld 异常退出，立即终止卡在死连接上的导入子进程，打印 mysqld.err.log 增量/尾部日志
        并输出中文根因诊断与增大 redo/buffer 建议，绝不静默；
      - 正常完成返回 0，失败抛出携带完整诊断信息的 BootstrapError。
    """
    err_offset = 0
    if err_log_path and os.path.isfile(err_log_path):
        try:
            err_offset = os.path.getsize(err_log_path)
        except OSError:
            err_offset = 0

    proc = subprocess.Popen(cmd, cwd=cwd, env=env)
    crashed = False
    mysqld_rc = None
    miss_streak = 0
    port = int((cfg or {}).get('port') or 0)

    while proc.poll() is None:
        if mysqld_proc is not None:
            if mysqld_proc.poll() is not None:
                crashed = True
                mysqld_rc = mysqld_proc.returncode
                break
        elif managed and mysqld_pid and int(mysqld_pid) > 0 and not _pid_alive(int(mysqld_pid)):
            crashed = True
            break
        if managed and port > 0:
            if not is_port_listening(port):
                miss_streak += 1
                if miss_streak >= 2:
                    crashed = True
                    break
            else:
                miss_streak = 0
        time.sleep(poll_interval)

    if crashed and proc.poll() is None:
        # 给导入进程短暂时间自行打印断连错误并退出；避免死等 PyMySQL read_timeout=120s
        try:
            proc.wait(timeout=3.0)
        except subprocess.TimeoutExpired:
            try:
                proc.terminate()
                proc.wait(timeout=3.0)
            except Exception:
                try:
                    proc.kill()
                    proc.wait(timeout=2.0)
                except Exception:
                    pass

    rc = proc.returncode if proc.returncode is not None else -1

    # 复核：导入进程刚因 2013/2006 退出时，mysqld 可能在最后一次轮询与退出之间瞬间死亡
    if not crashed and (rc != 0) and (managed or mysqld_proc is not None):
        dead_now, dead_rc = _is_managed_mysqld_dead(
            managed=managed,
            mysqld_proc=mysqld_proc,
            mysqld_pid=mysqld_pid,
            port=port,
        )
        if dead_now:
            crashed = True
            mysqld_rc = dead_rc

    if rc == 0 and not crashed:
        return 0

    new_lines = _read_file_lines_from_offset(err_log_path, offset=err_offset, max_lines=60) if err_log_path else []
    tail_lines = tail_file_lines(err_log_path, max_lines=50) if err_log_path else []
    diag_lines = new_lines if new_lines else tail_lines

    cur_redo = (capacity_info or {}).get('redo_log_capacity') or ''
    cur_buf = (capacity_info or {}).get('buffer_pool_size') or ''
    diag = diagnose_mysqld_err_log(
        diag_lines,
        crashed=crashed,
        exit_code=mysqld_rc,
        current_redo=cur_redo,
        current_buffer=cur_buf,
    )

    if err_log_path:
        print_error_log_tail(err_log_path, max_lines=50)

    if crashed:
        pid_desc = f'PID {mysqld_pid}' if mysqld_pid else 'PID 未知'
        exit_desc = f'exit={mysqld_rc}' if mysqld_rc is not None else '进程已消失'
        lines_out = [
            f'导入导致内置 mysqld 异常退出（{pid_desc}，端口 {port or "?"}，{exit_desc}，导入退出码 {rc}）。',
            f'根因诊断：{diag["summary"]}',
            '处理建议：',
            *[f'  - {s}' for s in diag['suggestions']],
            '  - 调整后直接重新运行启动脚本，系统会自动幂等续跑未完成的导入（不会重复导入）。',
        ]
        raise BootstrapError('\n'.join(lines_out))

    lines_out = [
        f'{action_label}失败（exit={rc}）。',
        f'根因诊断：{diag["summary"]}',
        '处理建议：',
        *[f'  - {s}' for s in diag['suggestions']],
    ]
    raise BootstrapError('\n'.join(lines_out))


def run_initial_import_if_needed(
    root,
    data_dir,
    env_path,
    cfg,
    force=False,
    *,
    managed=False,
    mysqld_proc=None,
    mysqld_pid=0,
    err_log_path=None,
    capacity_info=None,
):
    """
    若目标库尚无完整业务数据，自动执行 migrate_mysql.py 导入并发布洁净看板；
    若检测到上次导入半途崩溃/部分落库，自动以 --force 幂等续跑恢复；
    已有完整数据与看板发布层则幂等跳过。
    """
    root_abs = os.path.abspath(root)
    state_info = inspect_database_import_state(root_abs, cfg, data_dir=data_dir, managed=managed)
    status = state_info['status']

    if not force and status == 'complete':
        print('[bootstrap-mysql] 检测到 MySQL 数据库已包含完整业务数据与看板发布层，跳过重复导入（保留现有数据与版本）。')
        return False

    migrate_py = os.path.join(root_abs, 'migrate_mysql.py')
    if not os.path.isfile(migrate_py):
        raise BootstrapError(f'未找到数据迁移脚本：{migrate_py}')

    env = dict(os.environ)
    env['PRICLENS_STORAGE'] = 'mysql'
    env['PRICELENS_STORAGE'] = 'mysql'

    # 特殊恢复态：工作底表已完整落库但上次仅在发布洁净看板层前中断（且无显式失败覆写诉求）
    if not force and status == 'needs_publish':
        print(f'[bootstrap-mysql] 检测到工作底表已存在但洁净看板发布层缺失（{state_info["reason"]}），正在自动补齐看板发布…')
        if managed:
            _set_local_import_state(root_abs, 'in_progress')
        _write_db_import_state(root_abs, cfg, 'in_progress', detail='补齐洁净看板发布')
        pub_cmd = [
            sys.executable,
            '-X',
            'utf8',
            migrate_py,
            'publish-dashboard',
            '--env-file',
            env_path,
            '--operator',
            'bootstrap-recovery',
        ]
        try:
            _run_monitored_migrate_cmd(
                pub_cmd,
                cwd=root_abs,
                env=env,
                cfg=cfg,
                managed=managed,
                mysqld_proc=mysqld_proc,
                mysqld_pid=mysqld_pid,
                err_log_path=err_log_path,
                capacity_info=capacity_info,
                action_label='补齐洁净看板发布',
            )
        except Exception as e:
            if managed:
                _set_local_import_state(root_abs, 'failed', error=str(e))
            _write_db_import_state(root_abs, cfg, 'failed', detail=str(e))
            raise
        if managed:
            _set_local_import_state(root_abs, 'completed')
        _write_db_import_state(root_abs, cfg, 'completed', detail='看板发布补齐完成')
        return True

    use_force = bool(force or status == 'incomplete')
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
    if use_force:
        cmd.append('--force')

    if status == 'incomplete' and not force:
        print(
            f'[bootstrap-mysql] 检测到上次首次导入未完成（{state_info["reason"]}），'
            '正在自动以 --force 幂等续跑全量导入与看板发布（事务原子覆盖，不会产生重复数据）…'
        )
    else:
        print('[bootstrap-mysql] 首次导入：正在执行 migrate_mysql.py csv-to-mysql（导入 12 张工作表并发布洁净看板）…')

    if managed:
        _set_local_import_state(root_abs, 'in_progress')
    _write_db_import_state(root_abs, cfg, 'in_progress', detail=state_info['reason'])

    try:
        _run_monitored_migrate_cmd(
            cmd,
            cwd=root_abs,
            env=env,
            cfg=cfg,
            managed=managed,
            mysqld_proc=mysqld_proc,
            mysqld_pid=mysqld_pid,
            err_log_path=err_log_path,
            capacity_info=capacity_info,
            action_label='首次导入 CSV 数据到 MySQL',
        )
    except Exception as e:
        if managed:
            _set_local_import_state(root_abs, 'failed', error=str(e))
        _write_db_import_state(root_abs, cfg, 'failed', detail=str(e))
        raise

    if managed:
        _set_local_import_state(root_abs, 'completed')
    _write_db_import_state(root_abs, cfg, 'completed', detail='csv-to-mysql --also-publish 成功')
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


def _log_capacity_plan(cap_info, *, for_import=False):
    phase = '导入前容量预检' if for_import else '内置容量配置'
    src_note = ''
    if cap_info.get('buffer_source') == 'env-file' and cap_info.get('redo_source') == 'env-file':
        src_note = '，来源：mysql-config.env'
    elif cap_info.get('buffer_source') == 'process-env' or cap_info.get('redo_source') == 'process-env':
        src_note = '，来源：环境变量'
    elif cap_info.get('buffer_source') == 'auto-upgraded' or cap_info.get('redo_source') == 'auto-upgraded':
        src_note = '，已按数据量自动上调并写回 mysql-config.env'
    print(
        f'[bootstrap-mysql] {phase}（{cap_info["tier"]} 档 · CSV {cap_info["total_mb"]:.1f} MB / {cap_info["total_rows"]:,} 行）：'
        f'innodb_buffer_pool_size={cap_info["buffer_pool_size"]}，innodb_redo_log_capacity={cap_info["redo_log_capacity"]}{src_note}'
    )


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
      {managed: bool, host, port, user, database, env_path, pid, imported: bool, reused_external: bool,
       innodbBufferPoolSize, innodbRedoLogCapacity}
    """
    root_abs = os.path.abspath(root)
    env_path = env_file if os.path.isabs(env_file) else os.path.join(root_abs, env_file)
    data_dir_abs = data_dir if os.path.isabs(data_dir) else os.path.join(root_abs, data_dir)
    bins = find_mysql_binaries(root_abs, mysqld_override=mysqld_override, mysqladmin_override=mysqladmin_override)
    runtime_dir = bins['runtime_dir']
    rt_data_dir = os.path.join(runtime_dir, 'data')
    state = load_runtime_state(root_abs)
    existing_env_vars = {}

    # ---------- 路径 1：已存在 mysql-config.env ----------
    if os.path.isfile(env_path):
        cfg, existing_env_vars = _load_env_cfg_clean(root_abs, env_path)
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
                imported = run_initial_import_if_needed(
                    root_abs, data_dir_abs, env_path, cfg, force=force_import, managed=False,
                )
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
            _update_runtime_state(root_abs, {
                'managed': True,
                'host': '127.0.0.1',
                'port': int(cfg['port']),
                'user': cfg['user'],
                'database': cfg['database'],
                'pid': pid,
                'pidFile': pid_file_path,
                'errLog': err_log_path,
                'iniPath': ini_path,
            })

            cap_info = resolve_innodb_capacity(
                data_dir_abs,
                env_file_vars=existing_env_vars,
                for_import=False,
            )
            restarted_proc = None
            imported = False
            if do_import:
                imp_state = inspect_database_import_state(root_abs, cfg, data_dir=data_dir_abs, managed=True)
                needs_full_import = bool(force_import or imp_state['status'] in ('empty', 'incomplete'))
                if needs_full_import:
                    cap_info = resolve_innodb_capacity(
                        data_dir_abs,
                        env_file_vars=existing_env_vars,
                        for_import=True,
                    )
                    _log_capacity_plan(cap_info, for_import=True)
                    if cap_info['env_needs_update'] and is_managed_env_file(env_path):
                        update_env_innodb_capacity(
                            env_path,
                            cap_info['buffer_pool_size'],
                            cap_info['redo_log_capacity'],
                        )
                    live_buf, live_redo = _query_running_innodb_capacity(root_abs, cfg)
                    # 若运行中内置 mysqld 的 redo/buffer 低于本次大数据导入要求，先优雅重启应用新 my.ini
                    if (
                        bins['mysqld']
                        and (
                            (live_redo > 0 and live_redo < int(cap_info['redo_log_bytes'] or 0))
                            or (live_buf > 0 and live_buf < int(cap_info['buffer_pool_bytes'] or 0))
                        )
                    ):
                        print(
                            f'[bootstrap-mysql] 运行中内置 MySQL 当前容量（buffer={format_mysql_size(live_buf)}，'
                            f'redo={format_mysql_size(live_redo)}）低于本次导入所需（buffer={cap_info["buffer_pool_size"]}，'
                            f'redo={cap_info["redo_log_capacity"]}），正在优雅重启内置 MySQL 后执行导入…'
                        )
                        if stop_bundled_mysql(
                            root=root_abs,
                            env_file=env_path,
                            mysqladmin_override=mysqladmin_override,
                            timeout=SHUTDOWN_TIMEOUT_SECONDS,
                        ):
                            ini_path, err_log_path, pid_file_path = write_my_ini(
                                runtime_dir,
                                int(cfg['port']),
                                mysqld_bin=bins['mysqld'],
                                innodb_buffer_pool_size=cap_info['buffer_pool_size'],
                                innodb_redo_log_capacity=cap_info['redo_log_capacity'],
                            )
                            restarted_proc = start_mysqld_detached(bins['mysqld'], ini_path, runtime_dir)
                            wait_for_mysql_ready(
                                int(cfg['port']),
                                proc=restarted_proc,
                                err_log_path=err_log_path,
                                timeout=ready_timeout,
                            )
                            pid = _read_pid_file(pid_file_path) or restarted_proc.pid
                            _update_runtime_state(root_abs, {
                                'pid': pid,
                                'pidFile': pid_file_path,
                                'errLog': err_log_path,
                                'iniPath': ini_path,
                            })
                imported = run_initial_import_if_needed(
                    root_abs,
                    data_dir_abs,
                    env_path,
                    cfg,
                    force=force_import,
                    managed=True,
                    mysqld_proc=restarted_proc,
                    mysqld_pid=pid,
                    err_log_path=err_log_path,
                    capacity_info=cap_info,
                )
            elif cap_info['env_needs_update'] and is_managed_env_file(env_path):
                update_env_innodb_capacity(
                    env_path,
                    cap_info['buffer_pool_size'],
                    cap_info['redo_log_capacity'],
                )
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
                'innodbBufferPoolSize': cap_info['buffer_pool_size'],
                'innodbRedoLogCapacity': cap_info['redo_log_capacity'],
            }

        # 内置 mysqld 当前未运行 -> 若 datadir 完好则直接拉起（复用原 datadir 与密码！）
        if is_datadir_initialized(rt_data_dir):
            if not bins['mysqld']:
                raise BootstrapError(f'缺少内置 MySQL 服务端程序：{os.path.join(bins["bin_dir"], "mysqld.exe")}')
            local_imp_status = str(state.get('importState') or '').strip().lower()
            expect_import = bool(do_import and (force_import or local_imp_status in ('in_progress', 'failed', '')))
            cap_info = resolve_innodb_capacity(
                data_dir_abs,
                env_file_vars=existing_env_vars,
                for_import=expect_import,
            )
            _log_capacity_plan(cap_info, for_import=expect_import)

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
                    innodb_buffer_pool_size=cap_info['buffer_pool_size'],
                    innodb_redo_log_capacity=cap_info['redo_log_capacity'],
                )
                cfg['port'] = target_port
            elif cap_info['env_needs_update'] and is_managed_env_file(env_path):
                update_env_innodb_capacity(
                    env_path,
                    cap_info['buffer_pool_size'],
                    cap_info['redo_log_capacity'],
                )

            ini_path, err_log_path, pid_file_path = write_my_ini(
                runtime_dir,
                target_port,
                mysqld_bin=bins['mysqld'],
                innodb_buffer_pool_size=cap_info['buffer_pool_size'],
                innodb_redo_log_capacity=cap_info['redo_log_capacity'],
            )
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

            _update_runtime_state(root_abs, {
                'managed': True,
                'host': '127.0.0.1',
                'port': target_port,
                'user': cfg['user'],
                'database': cfg['database'],
                'pid': pid,
                'pidFile': pid_file_path,
                'errLog': err_log_path,
                'iniPath': ini_path,
            })
            imported = False
            if do_import:
                imported = run_initial_import_if_needed(
                    root_abs,
                    data_dir_abs,
                    env_path,
                    cfg,
                    force=force_import,
                    managed=True,
                    mysqld_proc=proc,
                    mysqld_pid=pid,
                    err_log_path=err_log_path,
                    capacity_info=cap_info,
                )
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
                'innodbBufferPoolSize': cap_info['buffer_pool_size'],
                'innodbRedoLogCapacity': cap_info['redo_log_capacity'],
            }

        # 若存在 managed env 但 mysql-runtime/data 已被清空 -> 重新初始化并沿用 env 中容量配置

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
                imported = run_initial_import_if_needed(
                    root_abs, data_dir_abs, env_path, existing, force=force_import, managed=False,
                )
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

    # 2d. 导入前预检容量（按 CSV 总体积/行数分档动态估算 buffer_pool 与 redo_log_capacity）
    cap_info = resolve_innodb_capacity(
        data_dir_abs,
        env_file_vars=existing_env_vars,
        for_import=True,
    )
    _log_capacity_plan(cap_info, for_import=True)

    # 2e. 自动选择端口（3306 -> 3307 -> 3308 -> 3309；全占报错并列 PID）
    selected_port = select_available_port(port_range)
    print(f'[bootstrap-mysql] 内置 MySQL 选定本地端口：127.0.0.1:{selected_port}')

    ini_path, err_log_path, pid_file_path = write_my_ini(
        runtime_dir,
        selected_port,
        mysqld_bin=bins['mysqld'],
        innodb_buffer_pool_size=cap_info['buffer_pool_size'],
        innodb_redo_log_capacity=cap_info['redo_log_capacity'],
    )

    # 2f. 首次初始化 datadir
    if not is_datadir_initialized(rt_data_dir):
        initialize_datadir(bins['mysqld'], ini_path, runtime_dir, err_log_path)

    # 2g. DETACHED_PROCESS 启动 mysqld 并轮询就绪（<=60s）
    print(f'[bootstrap-mysql] 正在启动内置 MySQL 进程（日志：{err_log_path}）…')
    proc = start_mysqld_detached(bins['mysqld'], ini_path, runtime_dir)
    wait_for_mysql_ready(selected_port, proc=proc, err_log_path=err_log_path, timeout=ready_timeout)
    pid = _read_pid_file(pid_file_path) or proc.pid
    print(f'[bootstrap-mysql] 内置 MySQL 已就绪（PID {pid}，127.0.0.1:{selected_port}）。')

    # 2h. 生成随机密码、建库/建用户/授权、写 mysql-config.env、锁定 root 密码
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
            innodb_buffer_pool_size=cap_info['buffer_pool_size'],
            innodb_redo_log_capacity=cap_info['redo_log_capacity'],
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
        'importState': 'pending' if do_import else '',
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
        imported = run_initial_import_if_needed(
            root_abs,
            data_dir_abs,
            env_path,
            cfg_ready,
            force=force_import,
            managed=True,
            mysqld_proc=proc,
            mysqld_pid=pid,
            err_log_path=err_log_path,
            capacity_info=cap_info,
        )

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
        'innodbBufferPoolSize': cap_info['buffer_pool_size'],
        'innodbRedoLogCapacity': cap_info['redo_log_capacity'],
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
    data_root_norm = os.path.normcase(data_root_protected)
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
        d_norm = os.path.normcase(d_abs)
        # 安全硬护栏：确保删除目标严格位于 mysql-runtime 下且绝不指向 data/
        if d_norm == data_root_norm or d_norm.startswith(data_root_norm + os.sep):
            raise BootstrapError(f'安全拦截：拒绝删除业务数据目录 {d_abs}')
        if os.path.isdir(d_abs):
            shutil.rmtree(d_abs)
            print(f'[uninstall] 已删除目录：{d_abs}')

    for fp in targets_files:
        fp_abs = os.path.abspath(fp)
        fp_norm = os.path.normcase(fp_abs)
        if fp_norm == data_root_norm or fp_norm.startswith(data_root_norm + os.sep):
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
            proc = subprocess.Popen(cmd, creationflags=(base_flags | breakaway), **popen_kw)
        except OSError:
            try:
                proc = subprocess.Popen(cmd, creationflags=base_flags, **popen_kw)
            except Exception:
                return None
    else:
        popen_kw['start_new_session'] = True
        try:
            proc = subprocess.Popen(cmd, **popen_kw)
        except Exception:
            return None
    if isinstance(proc, _REAL_POPEN) and getattr(proc, 'pid', None):
        _SPAWNED_PROCS[proc.pid] = proc
    return proc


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
    watchdog_proc = None
    if managed:
        register_active_client(root_abs, os.getpid())
        watchdog_proc = _spawn_shutdown_watchdog(root_abs, os.getpid(), env_path, mysqladmin_override=args.mysqladmin)
        if watchdog_proc is not None and getattr(watchdog_proc, 'pid', None):
            _SPAWNED_PROCS[watchdog_proc.pid] = watchdog_proc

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
        if browser_proc is not None:
            if browser_proc.poll() is None:
                try:
                    browser_proc.terminate()
                except Exception:
                    pass
            try:
                browser_proc.wait(timeout=2)
            except Exception:
                try:
                    browser_proc.kill()
                    browser_proc.wait(timeout=1)
                except Exception:
                    pass
        if server_proc.poll() is None:
            try:
                server_proc.terminate()
                server_proc.wait(timeout=5)
            except Exception:
                try:
                    server_proc.kill()
                    server_proc.wait(timeout=1)
                except Exception:
                    pass
        stopped_ok = True
        remaining = []
        if managed:
            remaining = unregister_active_client(root_abs, os.getpid())
            if not remaining:
                stopped_ok = bool(stop_bundled_mysql(
                    root=root_abs,
                    env_file=env_path,
                    mysqladmin_override=args.mysqladmin,
                    timeout=SHUTDOWN_TIMEOUT_SECONDS,
                ))
        if watchdog_proc is not None and (not managed or remaining or stopped_ok):
            if watchdog_proc.poll() is None:
                try:
                    watchdog_proc.terminate()
                except Exception:
                    pass
            try:
                watchdog_proc.wait(timeout=2)
            except Exception:
                pass
            _SPAWNED_PROCS.pop(getattr(watchdog_proc, 'pid', None), None)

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
