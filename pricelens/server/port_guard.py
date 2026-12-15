#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
PriceLens 本机端口占用识别与旧实例识别辅助模块（纯标准库、零网络依赖）。

供 server.py（启动冲突诊断）与 mysql-tools/bootstrap_mysql.py（run 模式预检与交互引导）共用：
  1. Windows 通过 netstat -ano + tasklist + wmic/PowerShell（Win11 兜底）识别监听进程 PID、进程名与完整命令行；
  2. POSIX（macOS/Linux）通过 lsof/ss + ps 识别监听进程；
  3. 解析命令行判断是否来自本机另一个 PriceLens 部署目录（兼容中文/空格路径、相对 server.py + 便携 python/python.exe）；
  4. 读取旧实例目录 data/server.pid 并提供安全的单进程停止与端口释放等待。
"""
import ctypes
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import time


def _no_window_creationflags():
    if os.name == 'nt':
        return getattr(subprocess, 'CREATE_NO_WINDOW', 0x08000000)
    return 0


def pid_alive(pid):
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


def is_port_listening(port, host='127.0.0.1', timeout=0.35):
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.settimeout(timeout)
        return sock.connect_ex((host, int(port))) == 0
    except OSError:
        return False
    finally:
        sock.close()


def is_port_in_use(port, host='127.0.0.1'):
    if is_port_listening(port, host=host, timeout=0.25):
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


def parse_windows_netstat_pids(netstat_text, ports, tasklist_text=''):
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


def parse_lsof_pids(lsof_text):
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
        return parse_windows_netstat_pids(netstat_out, ports, tasklist_out)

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
                result[p] = parse_lsof_pids(r.stdout)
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


def parse_wmic_process_output(wmic_text):
    """解析 `wmic process where ProcessId=... get CommandLine,ExecutablePath /FORMAT:LIST` 输出。"""
    cmdline = ''
    exe_path = ''
    for raw in (wmic_text or '').splitlines():
        line = raw.strip()
        if not line or '=' not in line:
            continue
        k, v = line.split('=', 1)
        kl = k.strip().lower()
        val = v.strip()
        if kl == 'commandline' and val:
            cmdline = val
        elif kl == 'executablepath' and val:
            exe_path = val
    return cmdline, exe_path


def get_process_cmdline(pid):
    """返回指定 PID 的 (cmdline, cwd)，查询失败时返回 ('', '')。"""
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return '', ''
    if pid <= 0:
        return '', ''

    if os.name == 'nt':
        cmdline = ''
        try:
            r = subprocess.run(
                ['wmic', 'process', 'where', f'ProcessId={pid}', 'get', 'CommandLine,ExecutablePath', '/FORMAT:LIST'],
                capture_output=True,
                text=True,
                encoding='mbcs',
                errors='replace',
                timeout=5,
                creationflags=_no_window_creationflags(),
            )
            cmdline, _exe = parse_wmic_process_output(r.stdout or '')
        except Exception:
            cmdline = ''
        if not cmdline:
            # Windows 11 24H2+ 移除 wmic 时的兜底：Get-CimInstance
            ps_bin = shutil.which('powershell') or shutil.which('pwsh')
            if ps_bin:
                try:
                    r2 = subprocess.run(
                        [
                            ps_bin,
                            '-NoProfile',
                            '-NonInteractive',
                            '-Command',
                            f"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter 'ProcessId={pid}').CommandLine",
                        ],
                        capture_output=True,
                        text=True,
                        encoding='utf-8',
                        errors='replace',
                        timeout=6,
                        creationflags=_no_window_creationflags(),
                    )
                    cmdline = (r2.stdout or '').strip()
                except Exception:
                    pass
        return cmdline, ''

    cmdline = ''
    cwd = ''
    ps_bin = shutil.which('ps')
    if ps_bin:
        try:
            r = subprocess.run([ps_bin, '-p', str(pid), '-o', 'command='], capture_output=True, text=True, timeout=5)
            cmdline = (r.stdout or '').strip()
        except Exception:
            pass
    lsof_bin = shutil.which('lsof')
    if lsof_bin:
        try:
            r2 = subprocess.run([lsof_bin, '-a', '-p', str(pid), '-d', 'cwd', '-Fn'], capture_output=True, text=True, timeout=3)
            for line in (r2.stdout or '').splitlines():
                if line.startswith('n') and len(line) > 1:
                    cwd = line[1:].strip()
                    break
        except Exception:
            pass
    return cmdline, cwd


def _split_cmdline_tokens(cmdline):
    """兼容 Windows 反斜杠与中文/空格引号路径的命令行分词器（不吞反斜杠）。"""
    tokens = []
    buf = []
    quote = None
    for ch in str(cmdline or ''):
        if quote:
            if ch == quote:
                quote = None
            else:
                buf.append(ch)
        else:
            if ch in ('"', "'"):
                quote = ch
            elif ch.isspace():
                if buf:
                    tokens.append(''.join(buf))
                    buf = []
            else:
                buf.append(ch)
    if buf:
        tokens.append(''.join(buf))
    return tokens


def _path_split_dir_base(path_str):
    """跨平台切分目录与文件名（同时识别 Windows `\\` 与 POSIX `/`）。"""
    s = str(path_str or '').strip().rstrip('/\\')
    if not s:
        return '', ''
    idx = max(s.rfind('/'), s.rfind('\\'))
    if idx < 0:
        return '', s
    parent = s[:idx]
    if len(parent) == 2 and parent[1] == ':':
        parent += s[idx]
    return parent, s[idx + 1:]


def _has_active_mysql_clients(deploy_dir):
    if not deploy_dir or not os.path.isdir(deploy_dir):
        return False
    p = os.path.join(deploy_dir, 'mysql-runtime', 'logs', 'active-clients.json')
    if not os.path.isfile(p):
        return False
    try:
        with open(p, encoding='utf-8') as f:
            raw = json.load(f)
        if not isinstance(raw, list):
            return False
        return any(isinstance(x, int) and x > 0 and pid_alive(x) for x in raw)
    except Exception:
        return False


def read_deploy_server_pid(data_dir):
    """从旧实例的 data/server.pid（或 server-dashboard.pid）读取记录的 PID。"""
    if not data_dir or not os.path.isdir(data_dir):
        return 0, ''
    for fname in ('server.pid', 'server-dashboard.pid'):
        p = os.path.join(data_dir, fname)
        if not os.path.isfile(p):
            continue
        try:
            with open(p, encoding='utf-8') as f:
                obj = json.load(f)
            pid = int(obj.get('pid') or 0)
            if pid > 0:
                return pid, p
        except Exception:
            continue
    return 0, ''


def parse_pricelens_cmdline(cmdline, cwd=''):
    """判断命令行是否属于 PriceLens 的 server.py 实例，并尽可能提取部署目录、MySQL 模式与 data/server.pid。"""
    tokens = _split_cmdline_tokens(cmdline)
    if not tokens:
        return {
            'is_pricelens': False,
            'deploy_dir': '',
            'is_mysql': False,
            'data_dir': '',
            'pid_file_pid': 0,
            'pid_file_path': '',
        }

    server_tok_idx = -1
    server_tok = ''
    for i, tok in enumerate(tokens):
        _d, base = _path_split_dir_base(tok)
        if base.lower() == 'server.py':
            server_tok_idx = i
            server_tok = tok
            break

    if server_tok_idx < 0:
        return {
            'is_pricelens': False,
            'deploy_dir': '',
            'is_mysql': False,
            'data_dir': '',
            'pid_file_pid': 0,
            'pid_file_path': '',
        }

    # 提取命令行参数 --env-file / --db-url / --data-dir
    env_file_arg = ''
    data_dir_arg = ''
    has_mysql_flag = False
    for i, tok in enumerate(tokens):
        if tok == '--env-file' and i + 1 < len(tokens):
            env_file_arg = tokens[i + 1]
            has_mysql_flag = True
        elif tok.startswith('--env-file='):
            env_file_arg = tok.split('=', 1)[1]
            has_mysql_flag = True
        elif tok == '--db-url' or tok.startswith('--db-url='):
            has_mysql_flag = True
        elif tok == '--data-dir' and i + 1 < len(tokens):
            data_dir_arg = tokens[i + 1]
        elif tok.startswith('--data-dir='):
            data_dir_arg = tok.split('=', 1)[1]

    # 推断部署目录优先级：
    # 1) server.py 参数自带父目录（例如 "D:\PriceLens-Server\server.py"）
    # 2) 包内便携 Python 路径（例如 "D:\PriceLens-Server\python\python.exe" -X utf8 server.py）
    # 3) 显式 --env-file 路径所在目录（例如 --env-file "D:\PriceLens-Server\mysql-config.env"）
    # 4) 进程当前工作目录 cwd（POSIX lsof）
    deploy_dir, _ = _path_split_dir_base(server_tok)
    if not deploy_dir and tokens:
        exe_parent, exe_base = _path_split_dir_base(tokens[0])
        if exe_base.lower() in ('python.exe', 'pythonw.exe', 'python', 'python3'):
            grand, parent_name = _path_split_dir_base(exe_parent)
            if parent_name.lower() == 'python' and grand:
                deploy_dir = grand
    if not deploy_dir and env_file_arg:
        env_parent, _ = _path_split_dir_base(env_file_arg)
        if env_parent:
            deploy_dir = env_parent
    if not deploy_dir and cwd:
        deploy_dir = str(cwd).strip()

    if data_dir_arg:
        if os.path.isabs(data_dir_arg) or (len(data_dir_arg) >= 2 and data_dir_arg[1] == ':'):
            data_dir = data_dir_arg
        elif deploy_dir:
            data_dir = os.path.join(deploy_dir, data_dir_arg)
        else:
            data_dir = data_dir_arg
    elif deploy_dir:
        data_dir = os.path.join(deploy_dir, 'data')
    else:
        data_dir = ''

    pid_file_pid, pid_file_path = read_deploy_server_pid(data_dir)
    is_mysql = bool(has_mysql_flag or _has_active_mysql_clients(deploy_dir))

    return {
        'is_pricelens': True,
        'deploy_dir': deploy_dir,
        'is_mysql': is_mysql,
        'data_dir': data_dir,
        'pid_file_pid': pid_file_pid,
        'pid_file_path': pid_file_path,
    }


def inspect_port_occupant(port):
    """查询指定 TCP 端口的监听进程详情，识别是否为另一个 PriceLens 实例。"""
    port = int(port)
    occ_map = find_port_occupants([port])
    items = occ_map.get(port) or []
    if not items:
        return None
    pid, name = items[0]
    cmdline, cwd = get_process_cmdline(pid)
    parsed = parse_pricelens_cmdline(cmdline, cwd=cwd)
    return {
        'port': port,
        'pid': int(pid),
        'name': str(name or ''),
        'cmdline': cmdline,
        'cwd': cwd,
        **parsed,
    }


def stop_process_pid(pid, timeout=8.0):
    """停止指定 PID 进程，并在 timeout 秒内等待其完全退出。"""
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    if not pid_alive(pid):
        return True

    if os.name == 'nt':
        try:
            subprocess.run(
                ['taskkill', '/PID', str(pid), '/F'],
                capture_output=True,
                text=True,
                encoding='mbcs',
                errors='replace',
                timeout=10,
                creationflags=_no_window_creationflags(),
            )
        except (OSError, subprocess.SubprocessError):
            pass
    else:
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            return True
        except OSError:
            return False

    deadline = time.monotonic() + float(timeout)
    while time.monotonic() < deadline:
        if not pid_alive(pid):
            return True
        time.sleep(0.2)

    if os.name != 'nt' and pid_alive(pid):
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass
        for _ in range(15):
            if not pid_alive(pid):
                return True
            time.sleep(0.2)
    return not pid_alive(pid)


def wait_for_port_free(port, timeout=8.0, host='127.0.0.1'):
    deadline = time.monotonic() + float(timeout)
    while time.monotonic() < deadline:
        if not is_port_in_use(port, host=host):
            return True
        time.sleep(0.25)
    return not is_port_in_use(port, host=host)
