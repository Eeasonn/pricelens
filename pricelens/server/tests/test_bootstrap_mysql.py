"""内置 MySQL 8.0 运行时引导脚本（bootstrap_mysql.py）单测与真实 mysqld 全链路集成测试。
运行：cd pricelens && python3 -X utf8 -m unittest server/tests/test_bootstrap_mysql.py
"""
import ast
import hashlib
import http.client
import io
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
MYSQL_TOOLS_DIR = os.path.join(SERVER, 'mysql_tools')
BOOTSTRAP_PATH = os.path.join(MYSQL_TOOLS_DIR, 'bootstrap_mysql.py')

for p in (HERE, SERVER, MYSQL_TOOLS_DIR):
    if p not in sys.path:
        sys.path.insert(0, p)

import bootstrap_mysql as BM  # noqa: E402
import storage as ST  # noqa: E402
from test_data_service import free_port, write_fixture  # noqa: E402


def _has_real_mysqld():
    mysqld = shutil.which('mysqld')
    mysqladmin = shutil.which('mysqladmin')
    if not mysqld or not mysqladmin:
        return False
    try:
        import pymysql  # noqa: F401
        return True
    except ImportError:
        return False


def _find_consecutive_free_ports(count=4):
    for base in range(24100, 29000, 10):
        socks = []
        ok = True
        try:
            for p in range(base, base + count):
                s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                try:
                    s.bind(('127.0.0.1', p))
                except OSError:
                    s.close()
                    raise
                socks.append(s)
        except OSError:
            ok = False
        finally:
            for s in socks:
                s.close()
        if ok:
            return tuple(range(base, base + count))
    raise RuntimeError('找不到连续空闲测试端口')


def _dir_sha256_map(root):
    out = {}
    for r, _, files in os.walk(root):
        for f in sorted(files):
            full = os.path.join(r, f)
            rel = os.path.relpath(full, root).replace('\\', '/')
            with open(full, 'rb') as f:
                out[rel] = hashlib.sha256(f.read()).hexdigest()
    return out


class BootstrapMysqlUnitTest(unittest.TestCase):
    def test_zero_network_or_download_code(self):
        with open(BOOTSTRAP_PATH, encoding='utf-8') as f:
            src = f.read()
        tree = ast.parse(src)
        forbidden_modules = {'urllib', 'http', 'requests', 'ftplib', 'aiohttp', 'httpx'}
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    top = alias.name.split('.')[0]
                    self.assertNotIn(top, forbidden_modules, f'禁止导入网络模块：{alias.name}')
            elif isinstance(node, ast.ImportFrom) and node.module:
                top = node.module.split('.')[0]
                self.assertNotIn(top, forbidden_modules, f'禁止导入网络模块：{node.module}')
        low = src.lower()
        self.assertNotIn('http://', low)
        self.assertNotIn('https://', low)
        self.assertNotIn('urlretrieve', low)
        self.assertNotIn('cdn.mysql.com', low)

    def test_sync_drive_detection(self):
        self.assertIsNotNone(BM.detect_sync_drive_path('/Users/eason/OneBox/PriceLens'))
        self.assertIsNotNone(BM.detect_sync_drive_path('C:\\Users\\Alice\\OneDrive - Corp\\PriceLens'))
        self.assertIsNotNone(BM.detect_sync_drive_path('D:\\百度网盘\\PriceLens-Server'))
        self.assertIsNotNone(BM.detect_sync_drive_path('E:\\公司同步盘\\PriceLens'))
        self.assertIsNotNone(BM.detect_sync_drive_path('/Users/eason/Dropbox/PriceLens'))
        self.assertIsNone(BM.detect_sync_drive_path('/tmp/价格看板 测试 2026/PriceLens-Server'))
        self.assertIsNone(BM.detect_sync_drive_path('D:\\PriceLens 本地目录\\PriceLens-Server-20261214'))

    def test_windows_netstat_and_lsof_parsers(self):
        netstat_sample = '\r\n'.join([
            'Active Connections',
            '  Proto  Local Address          Foreign Address        State           PID',
            '  TCP    0.0.0.0:3306           0.0.0.0:0              LISTENING       4120',
            '  TCP    127.0.0.1:3307         0.0.0.0:0              LISTENING       5288',
            '  TCP    [::]:3308              [::]:0                 LISTENING       6300',
            '  TCP    127.0.0.1:3309         0.0.0.0:0              LISTENING       7412',
            '  TCP    127.0.0.1:3306         127.0.0.1:54321        ESTABLISHED     9999',
        ])
        tasklist_sample = '\r\n'.join([
            '"mysqld.exe","4120","Services","0","210,000 K"',
            '"python.exe","5288","Console","1","45,000 K"',
            '"java.exe","6300","Console","1","300,000 K"',
        ])
        parsed = BM._parse_windows_netstat_pids(netstat_sample, [3306, 3307, 3308, 3309], tasklist_sample)
        self.assertEqual(parsed[3306], [(4120, 'mysqld.exe')])
        self.assertEqual(parsed[3307], [(5288, 'python.exe')])
        self.assertEqual(parsed[3308], [(6300, 'java.exe')])
        self.assertEqual(parsed[3309], [(7412, '')])

        lsof_sample = '\n'.join([
            'COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME',
            'mysqld  12345 eason  23u  IPv4  0x123      0t0  TCP 127.0.0.1:3306 (LISTEN)',
        ])
        self.assertEqual(BM._parse_lsof_pids(lsof_sample), [(12345, 'mysqld')])

    def test_all_ports_occupied_raises_with_pids(self):
        ports = _find_consecutive_free_ports(4)
        holders = []
        try:
            for p in ports:
                s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                s.bind(('127.0.0.1', p))
                s.listen(1)
                holders.append(s)
            with self.assertRaises(BM.PortRangeExhaustedError) as ctx:
                BM.select_available_port(ports)
            msg = str(ctx.exception)
            for p in ports:
                self.assertIn(f'端口 {p}', msg)
            if shutil.which('lsof') or os.name == 'nt':
                self.assertIn(f'PID {os.getpid()}', msg)
        finally:
            for s in holders:
                s.close()

    def test_startup_failure_prints_last_50_lines_of_err_log(self):
        tmp = tempfile.mkdtemp(prefix='pl-errlog-test-')
        try:
            err_log = os.path.join(tmp, 'mysqld.err.log')
            with open(err_log, 'w', encoding='utf-8') as f:
                for i in range(1, 81):
                    f.write(f'ERR-LINE-{i:03d}: simulated failure detail\n')

            class _DeadProc:
                returncode = 1

                def poll(self):
                    return 1

            buf = io.StringIO()
            with mock.patch.object(sys, 'stderr', buf):
                with self.assertRaises(BM.BootstrapError):
                    BM.wait_for_mysql_ready(free_port(), proc=_DeadProc(), err_log_path=err_log, timeout=2.0)
            out = buf.getvalue()
            self.assertNotIn('ERR-LINE-030', out)
            self.assertIn('ERR-LINE-031', out)
            self.assertIn('ERR-LINE-080', out)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_generated_password_and_env_roundtrip(self):
        tmp = tempfile.mkdtemp(prefix='pl-env-rt-')
        try:
            pwd = BM.generate_password(24)
            self.assertEqual(len(pwd), 24)
            self.assertTrue(pwd.isalnum() and pwd.isascii())
            self.assertTrue(any(c.isupper() for c in pwd))
            self.assertTrue(any(c.islower() for c in pwd))
            self.assertTrue(any(c.isdigit() for c in pwd))

            env_path = os.path.join(tmp, 'mysql-config.env')
            BM.write_mysql_config_env(env_path, host='127.0.0.1', port=3307, user='pricelens', password=pwd, database='pricelens')
            self.assertTrue(BM.is_managed_env_file(env_path))
            cfg, _ = BM._load_env_cfg_clean(SERVER, env_path)
            self.assertEqual(cfg['host'], '127.0.0.1')
            self.assertEqual(cfg['port'], 3307)
            self.assertEqual(cfg['user'], 'pricelens')
            self.assertEqual(cfg['password'], pwd)
            self.assertEqual(cfg['database'], 'pricelens')
            self.assertEqual(cfg['charset'], 'utf8mb4')
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_write_my_ini_only_sets_basedir_for_bundled_mysqld(self):
        tmp = tempfile.mkdtemp(prefix='pl-ini-basedir-')
        try:
            rt = os.path.join(tmp, 'mysql-runtime')
            os.makedirs(os.path.join(rt, 'bin'), exist_ok=True)
            os.makedirs(os.path.join(rt, 'share', 'english'), exist_ok=True)
            with open(os.path.join(rt, 'share', 'english', 'errmsg.sys'), 'wb') as f:
                f.write(b'fake-errmsg')
            bundled_bin = os.path.join(rt, 'bin', 'mysqld.exe')
            with open(bundled_bin, 'wb') as f:
                f.write(b'fake-bin')

            ini_b, _, _ = BM.write_my_ini(rt, 3307, mysqld_bin=bundled_bin)
            with open(ini_b, encoding='utf-8') as f:
                txt_b = f.read()
            self.assertIn('basedir=', txt_b)
            self.assertIn('lc-messages-dir=', txt_b)

            ini_ext, _, _ = BM.write_my_ini(rt, 3307, mysqld_bin='/opt/homebrew/bin/mysqld')
            with open(ini_ext, encoding='utf-8') as f:
                txt_ext = f.read()
            self.assertNotIn('basedir=', txt_ext)
            self.assertNotIn('lc-messages-dir=', txt_ext)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_uninstall_double_confirm_and_preserves_business_data(self):
        tmp = tempfile.mkdtemp(prefix='pl-uninstall-unit-')
        try:
            tables_dir = os.path.join(tmp, 'data', 'tables')
            dash_dir = os.path.join(tmp, 'data', 'dashboard', 'tables')
            rt_data = os.path.join(tmp, 'mysql-runtime', 'data')
            rt_logs = os.path.join(tmp, 'mysql-runtime', 'logs')
            rt_bin = os.path.join(tmp, 'mysql-runtime', 'bin')
            for d in (tables_dir, dash_dir, rt_data, rt_logs, rt_bin):
                os.makedirs(d, exist_ok=True)
            with open(os.path.join(tables_dir, '价格主表.csv'), 'w', encoding='utf-8') as f:
                f.write('行ID,周\nP1,2026W49\n')
            with open(os.path.join(dash_dir, '看板价格表.csv'), 'w', encoding='utf-8') as f:
                f.write('行ID,周\nD1,2026W49\n')
            with open(os.path.join(rt_data, 'ibdata1'), 'wb') as f:
                f.write(b'fake-innodb')
            with open(os.path.join(rt_logs, 'mysqld.err.log'), 'w', encoding='utf-8') as f:
                f.write('log')
            with open(os.path.join(rt_bin, 'mysqld.exe'), 'wb') as f:
                f.write(b'fake-bin')
            env_path = os.path.join(tmp, 'mysql-config.env')
            BM.write_mysql_config_env(env_path, port=free_port(), password='TestPassword123', managed=True)

            before_data = _dir_sha256_map(os.path.join(tmp, 'data'))

            # 1) 第一次确认取消 -> 全部保留
            with mock.patch('builtins.input', side_effect=['no']):
                rc = BM.uninstall_bundled_mysql(root=tmp, env_file=env_path, assume_yes=False)
            self.assertEqual(rc, 0)
            self.assertTrue(os.path.isdir(rt_data))
            self.assertTrue(os.path.isfile(env_path))

            # 2) 第二次确认取消 -> 全部保留
            with mock.patch('builtins.input', side_effect=['YES', 'wrong']):
                rc = BM.uninstall_bundled_mysql(root=tmp, env_file=env_path, assume_yes=False)
            self.assertEqual(rc, 0)
            self.assertTrue(os.path.isdir(rt_data))
            self.assertTrue(os.path.isfile(env_path))

            # 3) 双确认通过 -> 清理 mysql-runtime/data 等运行态，严禁触碰 data/tables、data/dashboard 与 bin
            with mock.patch('builtins.input', side_effect=['YES', 'UNINSTALL']):
                rc = BM.uninstall_bundled_mysql(root=tmp, env_file=env_path, assume_yes=False)
            self.assertEqual(rc, 0)
            self.assertFalse(os.path.exists(rt_data))
            self.assertFalse(os.path.exists(rt_logs))
            self.assertFalse(os.path.exists(env_path))
            self.assertTrue(os.path.isfile(os.path.join(rt_bin, 'mysqld.exe')))
            self.assertEqual(_dir_sha256_map(os.path.join(tmp, 'data')), before_data)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


@unittest.skipUnless(_has_real_mysqld(), '本机未安装 mysqld/mysqladmin 或 pymysql，跳过真实 MySQL 集成测试')
class BootstrapMysqlRealIntegrationTest(unittest.TestCase):
    def _stage_mini_bundle(self, parent_dir):
        for fname in os.listdir(SERVER):
            if fname.endswith('.py') and not fname.startswith('test_'):
                shutil.copy2(os.path.join(SERVER, fname), os.path.join(parent_dir, fname))
        mt_dir = os.path.join(parent_dir, 'mysql-tools')
        os.makedirs(mt_dir, exist_ok=True)
        shutil.copy2(BOOTSTRAP_PATH, os.path.join(mt_dir, 'bootstrap_mysql.py'))
        web_dir = os.path.join(parent_dir, 'web')
        os.makedirs(web_dir, exist_ok=True)
        with open(os.path.join(web_dir, 'index.html'), 'w', encoding='utf-8') as f:
            f.write('<!doctype html><html><body><div id="root"></div></body></html>')
        data_dir = os.path.join(parent_dir, 'data')
        write_fixture(data_dir)
        # 预物化 data/dashboard 便于验证卸载绝不触碰
        dash_dir = os.path.join(data_dir, 'dashboard')
        res = subprocess.run(
            [sys.executable, '-X', 'utf8', 'migrate_mysql.py', 'publish-dashboard',
             '--from-csv', 'data', '--target-dir', dash_dir, '--operator', 'test'],
            cwd=parent_dir,
            capture_output=True,
            text=True,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        return data_dir

    def test_full_lifecycle_chinese_space_path_idempotent_server_ping_and_uninstall(self):
        # 路径显式含中文与空格，模拟真实客户机器解压路径
        bundle_root = tempfile.mkdtemp(prefix='PriceLens 内置MySQL 测试 2026 ')
        ports = _find_consecutive_free_ports(4)
        blocker = None
        run_proc = None
        try:
            self._stage_mini_bundle(bundle_root)
            tables_snapshot_before = _dir_sha256_map(os.path.join(bundle_root, 'data', 'tables'))
            dashboard_snapshot_before = _dir_sha256_map(os.path.join(bundle_root, 'data', 'dashboard'))

            # 占用第一个端口 ports[0]，验证自动顺延到 ports[1]
            blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            blocker.bind(('127.0.0.1', ports[0]))
            blocker.listen(1)

            # 1) 首次引导：初始化 datadir、生成随机密码、ALTER USER root、CREATE USER/GRANT、导入 CSV + 发布看板
            info1 = BM.ensure_mysql(
                root=bundle_root,
                data_dir='data',
                env_file='mysql-config.env',
                port_range=ports,
            )
            self.assertTrue(info1['managed'])
            self.assertFalse(info1['reused_external'])
            self.assertEqual(info1['port'], ports[1])
            self.assertTrue(info1['imported'])
            self.assertTrue(os.path.isfile(os.path.join(bundle_root, 'mysql-config.env')))
            self.assertTrue(os.path.isfile(os.path.join(bundle_root, 'mysql-runtime', 'logs', 'mysqld.err.log')))

            # 验证 root 免密已被锁定（ALTER USER root 生效）
            import pymysql
            with self.assertRaises(Exception):
                c_bad = pymysql.connect(host='127.0.0.1', port=ports[1], user='root', password='', connect_timeout=2)
                c_bad.close()

            # 读取业务行数与 publishVersion 基准
            cfg, _ = BM._load_env_cfg_clean(bundle_root, os.path.join(bundle_root, 'mysql-config.env'))
            st_check = ST.MySqlStorage(cfg, ensure_schema_on_init=False)
            try:
                _, rows_run1 = st_check.load_table('价格主表')
                pub_run1 = st_check.load_dashboard_publish_meta()
            finally:
                st_check.close()
            self.assertGreater(len(rows_run1), 0)
            self.assertIsNotNone(pub_run1)
            pub_ver_1 = pub_run1['publishVersion']

            # 2) 幂等重入测试：连续运行第 2 次、第 3 次，不重复导入、不产生重复用户/库/数据
            for _ in range(2):
                info_re = BM.ensure_mysql(
                    root=bundle_root,
                    data_dir='data',
                    env_file='mysql-config.env',
                    port_range=ports,
                )
                self.assertFalse(info_re['imported'])
                self.assertEqual(info_re['port'], ports[1])

            st_check2 = ST.MySqlStorage(cfg, ensure_schema_on_init=False)
            try:
                _, rows_run3 = st_check2.load_table('价格主表')
                pub_run3 = st_check2.load_dashboard_publish_meta()
            finally:
                st_check2.close()
            self.assertEqual(len(rows_run3), len(rows_run1))
            self.assertEqual(pub_run3['publishVersion'], pub_ver_1)

            # 3) 优雅停服验证
            self.assertTrue(BM.stop_bundled_mysql(root=bundle_root, env_file='mysql-config.env'))
            self.assertFalse(BM.is_port_in_use(ports[1]))

            # 4) 二次启动：通过 bootstrap_mysql.py run 拉起复用已有 datadir + server.py，验证 /api/ping 与关窗优雅停止
            web_port = free_port()
            run_cmd = [
                sys.executable,
                '-X',
                'utf8',
                os.path.join(bundle_root, 'mysql-tools', 'bootstrap_mysql.py'),
                'run',
                '--root',
                bundle_root,
                '--port-range',
                f'{ports[0]}-{ports[-1]}',
                '--',
                '--host',
                '127.0.0.1',
                '--port',
                str(web_port),
                '--env-file',
                'mysql-config.env',
            ]
            run_proc = subprocess.Popen(
                run_cmd,
                cwd=bundle_root,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            ping_json = None
            deadline = time.monotonic() + 45.0
            while time.monotonic() < deadline and run_proc.poll() is None:
                try:
                    conn = http.client.HTTPConnection('127.0.0.1', web_port, timeout=2)
                    conn.request('GET', '/api/ping')
                    resp = conn.getresponse()
                    raw = resp.read().decode('utf-8')
                    conn.close()
                    if resp.status == 200:
                        ping_json = json.loads(raw)
                        break
                except Exception:
                    time.sleep(0.3)
            if ping_json is None:
                out, err = run_proc.communicate(timeout=5) if run_proc.poll() is not None else ('', '')
                self.fail(f'server.py 在 MySQL 模式下未就绪: stdout={out[-600:]} stderr={err[-600:]}')

            self.assertTrue(ping_json['ok'])
            self.assertEqual(ping_json['storage'], 'mysql')
            self.assertTrue(ping_json['hasPack'])
            self.assertEqual((ping_json.get('publishMeta') or {}).get('publishVersion'), pub_ver_1)

            # 模拟关闭启动窗口（SIGTERM），断言 server.py 与 mysqld 均优雅退出无残留
            mysqld_pid = BM.load_runtime_state(bundle_root).get('pid') or 0
            run_proc.send_signal(signal.SIGTERM)
            run_proc.communicate(timeout=25)
            run_proc = None

            for _ in range(30):
                if (not BM.is_port_in_use(ports[1])) and (not mysqld_pid or not BM._pid_alive(mysqld_pid)):
                    break
                time.sleep(0.25)
            self.assertFalse(BM.is_port_in_use(ports[1]), '关闭启动窗口后内置 MySQL 端口仍未释放')
            if mysqld_pid:
                self.assertFalse(BM._pid_alive(mysqld_pid), f'关闭启动窗口后 mysqld PID {mysqld_pid} 仍有残留')

            # 5) 卸载验证：停进程 + 删 mysql-runtime/data，且 data/tables 与 data/dashboard 逐字节完好
            BM.ensure_mysql(root=bundle_root, data_dir='data', env_file='mysql-config.env', port_range=ports)
            rc_un = BM.uninstall_bundled_mysql(root=bundle_root, env_file='mysql-config.env', assume_yes=True)
            self.assertEqual(rc_un, 0)
            self.assertFalse(BM.is_port_in_use(ports[1]))
            self.assertFalse(os.path.exists(os.path.join(bundle_root, 'mysql-runtime', 'data')))
            self.assertFalse(os.path.exists(os.path.join(bundle_root, 'mysql-config.env')))
            self.assertEqual(_dir_sha256_map(os.path.join(bundle_root, 'data', 'tables')), tables_snapshot_before)
            self.assertEqual(_dir_sha256_map(os.path.join(bundle_root, 'data', 'dashboard')), dashboard_snapshot_before)
        finally:
            if run_proc is not None and run_proc.poll() is None:
                run_proc.terminate()
                try:
                    run_proc.wait(timeout=10)
                except Exception:
                    run_proc.kill()
            try:
                BM.stop_bundled_mysql(root=bundle_root, env_file='mysql-config.env', force_after_timeout=True, quiet=True)
            except Exception:
                pass
            if blocker is not None:
                blocker.close()
            shutil.rmtree(bundle_root, ignore_errors=True)

    def test_reuse_existing_local_mysql_and_never_stop_it(self):
        # 启动一个独立模拟的“本机已有 MySQL 服务”
        ext_root = tempfile.mkdtemp(prefix='pl-ext-mysql-')
        bundle_root = tempfile.mkdtemp(prefix='pl-reuse-bundle-')
        ports = _find_consecutive_free_ports(4)
        ext_port = ports[0]
        ext_proc = None
        try:
            ext_rt = os.path.join(ext_root, 'mysql-runtime')
            ini_path, err_log, _ = BM.write_my_ini(ext_rt, ext_port)
            mysqld_bin = shutil.which('mysqld')
            BM.initialize_datadir(mysqld_bin, ini_path, ext_rt, err_log)
            ext_proc = BM.start_mysqld_detached(mysqld_bin, ini_path, ext_rt)
            BM.wait_for_mysql_ready(ext_port, proc=ext_proc, err_log_path=err_log, timeout=30.0)

            self._stage_mini_bundle(bundle_root)
            info = BM.ensure_mysql(
                root=bundle_root,
                data_dir='data',
                env_file='mysql-config.env',
                port_range=ports,
            )
            self.assertTrue(info['reused_external'])
            self.assertFalse(info['managed'])
            self.assertEqual(info['port'], ext_port)
            self.assertTrue(info['imported'])
            self.assertFalse(os.path.exists(os.path.join(bundle_root, 'mysql-runtime', 'data')))

            # 停止内置 MySQL 绝不能关停外部已有 MySQL 服务
            BM.stop_bundled_mysql(root=bundle_root, env_file='mysql-config.env')
            self.assertIsNone(ext_proc.poll())
            self.assertTrue(BM.is_port_in_use(ext_port))
        finally:
            if ext_proc is not None and ext_proc.poll() is None:
                ext_proc.terminate()
                try:
                    ext_proc.wait(timeout=15)
                except Exception:
                    ext_proc.kill()
            shutil.rmtree(ext_root, ignore_errors=True)
            shutil.rmtree(bundle_root, ignore_errors=True)

    def test_watchdog_stops_mysqld_if_launcher_killed_abruptly(self):
        bundle_root = tempfile.mkdtemp(prefix='pl-watchdog-test-')
        ports = _find_consecutive_free_ports(4)
        run_proc = None
        try:
            self._stage_mini_bundle(bundle_root)
            web_port = free_port()
            run_cmd = [
                sys.executable,
                '-X',
                'utf8',
                os.path.join(bundle_root, 'mysql-tools', 'bootstrap_mysql.py'),
                'run',
                '--root',
                bundle_root,
                '--port-range',
                f'{ports[0]}-{ports[-1]}',
                '--',
                '--host',
                '127.0.0.1',
                '--port',
                str(web_port),
                '--env-file',
                'mysql-config.env',
            ]
            run_proc = subprocess.Popen(
                run_cmd,
                cwd=bundle_root,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            ready = False
            deadline = time.monotonic() + 45.0
            while time.monotonic() < deadline and run_proc.poll() is None:
                try:
                    conn = http.client.HTTPConnection('127.0.0.1', web_port, timeout=2)
                    conn.request('GET', '/api/ping')
                    resp = conn.getresponse()
                    resp.read()
                    conn.close()
                    if resp.status == 200:
                        ready = True
                        break
                except Exception:
                    time.sleep(0.3)
            self.assertTrue(ready, 'watchdog 测试中服务器未就绪')
            state = BM.load_runtime_state(bundle_root)
            mysqld_pid = int(state.get('pid') or 0)
            mysqld_port = int(state.get('port') or ports[0])
            self.assertTrue(mysqld_pid > 0 and BM.is_port_listening(mysqld_port))

            # 模拟 Windows 控制台强行结束（SIGKILL）：父进程与同控制台 server.py 同时退出，
            # 来不及执行 finally，由独立 _watch 守护进程接力 mysqladmin shutdown 优雅停止 mysqld
            srv_pid = 0
            srv_pid_file = os.path.join(bundle_root, 'data', 'server.pid')
            if os.path.isfile(srv_pid_file):
                with open(srv_pid_file, encoding='utf-8') as f:
                    srv_pid = int(json.load(f).get('pid') or 0)
            if srv_pid and BM._pid_alive(srv_pid):
                try:
                    os.kill(srv_pid, signal.SIGTERM)
                except OSError:
                    pass
            run_proc.kill()
            run_proc.wait(timeout=10)
            if run_proc.stdout:
                run_proc.stdout.close()
            if run_proc.stderr:
                run_proc.stderr.close()
            run_proc = None

            stopped = False
            for _ in range(40):
                if (not BM.is_port_listening(mysqld_port)) and (not BM._pid_alive(mysqld_pid)):
                    stopped = True
                    break
                time.sleep(0.25)
            self.assertTrue(stopped, f'父进程被强杀后守护进程未能在预期时间内优雅停止 mysqld (PID={mysqld_pid}, port={mysqld_port})')
        finally:
            if run_proc is not None and run_proc.poll() is None:
                run_proc.kill()
                run_proc.communicate(timeout=5)
            try:
                BM.stop_bundled_mysql(root=bundle_root, env_file='mysql-config.env', force_after_timeout=True, quiet=True)
            except Exception:
                pass
            shutil.rmtree(bundle_root, ignore_errors=True)


if __name__ == '__main__':
    unittest.main()
