"""内网拆分部署（DataTool ↔ Dashboard）与全系统次级配置口径回归测试：
1. 次级配置产业边界（validate.py / pack_builder.effective_minor_of / raw_cleaner.py）：
   - 看板侧无「颜色」粒度；仅穿戴保留「材质」+「网络制式」、平板保留「网络制式」；
   - 同一主配置下允许存在多种次级配置（如 Watch 46mm 蓝牙+氟橡胶 vs eSIM+钛金属）。
2. 洁净看板物化与发布（dashboard_publish.py / pack_builder.py）：
   - 工作端同周因颜色 / 店铺 / 采集日期 / 版本产生的多行收敛为看板价格表 28 列（保留 采集日期，剥离 版本/版本说明/采信/颜色/店铺）；
   - 采信优先、非套装优先、最低价优先语义保持一致；
   - PackBuilder(..., dashboard_mode=True) 事实行保留 t（采集日期），剥离 tr / ccol / cstore / candColor / candStore；
   - ZIP 发布包仅含 10 张洁净看板 CSV + latest-pack.json + publish-manifest.json，无工作端运维表。
3. MySQL 洁净看板 DDL（storage.generate_dashboard_ddl）：
   - pl_dashboard_price 含 crawl_date 与 unit_key，无 version_no / version_note / trusted / color / shop。
4. 双进程实机联调（--mode datatool + --mode dashboard）：
   - datatool 查询预览、发布到共享 dashboard 目录、导出 ZIP，拒绝/拒绝请求自带 targetDir；
   - dashboard /api/ping 暴露 appMode='dashboard' 与 publishMeta，/api/pack 返回洁净包；
   - dashboard 对 /api/tables* / /api/users* / /api/backups* / /api/clean-check* / /api/price-adjudication* / /api/publish/* 等管理与写接口一律返回 404；
   - datatool 修改价格并再次发布后，dashboard 无需重启即可热重载最新价格与 publishVersion。
"""
import base64
import gzip
import http.client
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
TOOLS_RAW_CLEANER = os.path.abspath(os.path.join(SERVER, '..', '..', 'tools', 'raw-cleaner'))
sys.path.insert(0, HERE)
sys.path.insert(0, SERVER)
sys.path.insert(0, TOOLS_RAW_CLEANER)

import dashboard_publish  # noqa: E402
import pack_builder  # noqa: E402
import raw_cleaner  # noqa: E402
import storage  # noqa: E402
import tables as T  # noqa: E402
import validate as V  # noqa: E402
from store import Store  # noqa: E402
from test_data_service import PRICE_COLS, free_port, price_row, seed_accounts, tree_row, write_fixture  # noqa: E402
from test_raw_cleaner import RAW_BILINGUAL_COLS, _make_multisheet_xlsx, _raw_row  # noqa: E402


class SecondaryConfigCognitiveTest(unittest.TestCase):
    """产业次级配置与工作端→看板端颜色剥离认知校验。"""

    def test_validate_rejects_disallowed_material_and_network_by_industry(self):
        d = tempfile.mkdtemp(prefix='pl-val-scope-')
        try:
            write_fixture(d)
            store = Store(d)
            base = price_row('', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Pura 80', 3000, c1='12+256GB')
            phone_with_mat = {**base, '配置3': '钛金属'}
            r1 = store.validate('价格主表', [(2, phone_with_mat)])[0]['reasons']
            self.assertTrue(any('材质' in msg or '配置3' in msg for msg in r1))

            # V2.1：手机支持配置2（4G/5G），拒绝非法网络制式（如 WiFi）
            phone_ok_5g = {**base, '配置2': '5G'}
            self.assertEqual(store.validate('价格主表', [(3, phone_ok_5g)])[0]['reasons'], [])
            phone_bad_net = {**base, '配置2': 'WiFi'}
            r2 = store.validate('价格主表', [(3, phone_bad_net)])[0]['reasons']
            self.assertTrue(any('网络制式' in msg for msg in r2))

            pad_base = price_row('', '2026W48', '2026-11-25', 'SA', '平板', 'HUAWEI', "MatePad 11.5'", 1200, c1='8+256GB', net='WiFi', batch='2')
            self.assertEqual(store.validate('价格主表', [(4, pad_base)])[0]['reasons'], [])
            pad_with_c4 = {**pad_base, '配置4': '金属'}
            r3 = store.validate('价格主表', [(5, pad_with_c4)])[0]['reasons']
            self.assertTrue(any('预留' in msg or '配置4' in msg for msg in r3))

            # 穿戴允许 配置2(网络制式) + 配置3(材质)（不报配置槽位产业错误）
            wear_ok = {
                **price_row('', '2026W48', '2026-11-25', 'SA', '穿戴', 'HUAWEI', 'Watch GT 5', 899, c1='46mm', net='蓝牙'),
                '配置3': '氟橡胶',
            }
            wear_res = store.validate('价格主表', [(6, wear_ok)])[0]['reasons']
            self.assertFalse(any('不支持「配置3' in msg or '预留' in msg for msg in wear_res))
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_effective_minor_of_ignores_color_and_scopes_by_industry(self):
        # V2.1：独立次级列已移除（effective_minor_of 恒为 ('','')），由 dashboard_unit_key_of 按产业收敛配置2/3，配置4预留，保留配置5（特殊颜色）
        phone_a = {'周': '2026W48', '国家编码': 'SA', '产业': '手机', '平台': 'Amazon', '品牌': 'HUAWEI', '型号': 'Pura 80',
                   '配置1': '12+256GB', '配置2': '5G', '配置3': '钛金属', '配置4': '', '配置5': '', '颜色': '曜石黑'}
        phone_b = {**phone_a, '配置3': '', '颜色': '雪域白'}
        self.assertEqual(T.effective_minor_of(phone_a), ('', ''))
        # 手机忽略配置3与普通颜色列，但保留配置2(4G/5G)与配置5(特殊颜色)
        self.assertEqual(T.dashboard_unit_key_of(phone_a), T.dashboard_unit_key_of(phone_b))
        phone_special_color = {**phone_b, '配置5': '雅川青'}
        self.assertNotEqual(T.dashboard_unit_key_of(phone_b), T.dashboard_unit_key_of(phone_special_color))

        wear_bt = {'周': '2026W48', '国家编码': 'SA', '产业': '穿戴', '平台': 'Amazon', '品牌': 'HUAWEI', '型号': 'Watch GT 5',
                   '配置1': '46mm', '配置2': '蓝牙', '配置3': '氟橡胶', '配置4': '', '配置5': '', '颜色': '曜石黑'}
        wear_lte = {**wear_bt, '配置2': 'LTE', '配置3': '钛金属', '颜色': '钛原色'}
        self.assertNotEqual(T.dashboard_unit_key_of(wear_bt), T.dashboard_unit_key_of(wear_lte))

    def test_raw_cleaner_live_vocab_respects_industry_minor_scope(self):
        d = tempfile.mkdtemp(prefix='pl-raw-scope-')
        try:
            write_fixture(d)
            tbls = {t: T.load_table(d, t)[1] for t in T.TABLES}
            tbls['产品树'].append(tree_row('T0000008', '穿戴', 'HUAWEI', 'Watch GT 5', 'Watch GT', '是', '46mm'))
            tbls['价格主表'].append({
                **price_row('P0000999', '2026W48', '2026-11-25', 'SA', '穿戴', 'HUAWEI', 'Watch GT 5', 1099, c1='46mm', net='LTE'),
                '配置3': '钛金属',
            })
            xlsx_bytes = _make_multisheet_xlsx([(
                '全量数据',
                RAW_BILINGUAL_COLS,
                [
                    _raw_row(ind='手机', brand='HUAWEI', model='Pura 80', spec='12+256GB 5G 钛金属 Obsidian Black', price='2999'),
                    _raw_row(ind='穿戴', brand='HUAWEI', model='Watch GT 5', spec='46mm eSIM 钛金属', price='1099'),
                ],
            )])
            out = raw_cleaner.clean_raw_upload(xlsx_bytes, tbls, {'weekBasis': 'crawl'})
            rows_by_ind = {r['产业']: r for _, r in out['cleanedWithLine']}
            self.assertEqual(rows_by_ind['手机']['配置2'], '')
            self.assertEqual(rows_by_ind['手机']['配置3'], '')
            self.assertTrue(rows_by_ind['穿戴']['配置2'] in ('LTE', 'eSIM'))
            self.assertEqual(rows_by_ind['穿戴']['配置3'], '钛金属')
        finally:
            shutil.rmtree(d, ignore_errors=True)


def _decode_facts(pack):
    raw = gzip.decompress(base64.b64decode(pack['factPackB64'].encode('ascii')))
    fp = json.loads(raw.decode('utf-8'))
    cols = fp['cols']
    skus = fp['skus']
    rows = []
    for i in range(len(cols['p'])):
        item = {'sku': skus[cols['s'][i]], 'p': cols['p'][i], 't': cols['t'][i]}
        rows.append(item)
    return fp, rows


class DashboardPublishMaterializationTest(unittest.TestCase):
    """洁净看板物化、28 列结构、Pack 剥离与 MySQL DDL。"""

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-pub-mat-')
        self.out_dir = tempfile.mkdtemp(prefix='pl-pub-out-')
        write_fixture(self.dir)
        # 在 价格主表 中补充多版本（颜色/店铺/采集日期/采信）以及穿戴双次级配置样本
        _, rows = T.load_table(self.dir, '价格主表')
        n = len(rows)

        def mk(week, date, ind, brand, model, price, *, c1='', net='', mat='', c5='', color='', shop='', ver='1', trusted='', bundle='否'):
            nonlocal n
            n += 1
            r = price_row(f'P{n:07d}', week, date, 'SA', ind, brand, model, price, c1=c1, net=net, mat=mat, batch=ver)
            r['配置5'] = c5
            r['颜色'] = color
            r['店铺'] = shop
            r['版本说明'] = f'说明-{color}-{shop}' if (color or shop) else ''
            r['采信'] = trusted
            r['是否套装'] = bundle
            return r

        # 同组多版本（颜色 + 店铺 + 采集日期）：Pura 80 12+256GB 2026W48 人工采信 2888 应胜过更便宜未采信 2600
        rows.append(mk('2026W48', '2026-11-24', '手机', 'HUAWEI', 'Pura 80', 2600, c1='12+256GB', color='曜石黑', shop='自营店', ver='2'))
        rows.append(mk('2026W48', '2026-11-26', '手机', 'HUAWEI', 'Pura 80', 2888, c1='12+256GB', color='雪域白', shop='1P', ver='3', trusted='是'))
        # 特殊颜色（配置5='雅川青'）：独立作为一行并在前端拼接为 '12+256GB / 雅川青'
        rows.append(mk('2026W48', '2026-11-26', '手机', 'HUAWEI', 'Pura 80', 3088, c1='12+256GB', c5='雅川青', color='雅川青限定', shop='旗舰店', ver='1'))
        # 同产品同配置多套次级配置（穿戴：46mm 下 蓝牙+氟橡胶 与 eSIM+钛金属 并存）
        rows.append(mk('2026W48', '2026-11-25', '穿戴', 'HUAWEI', 'Watch GT 5', 899, c1='46mm', net='蓝牙', mat='氟橡胶', color='黑色', shop='官方店', ver='1'))
        rows.append(mk('2026W48', '2026-11-25', '穿戴', 'HUAWEI', 'Watch GT 5', 1499, c1='46mm', net='eSIM', mat='钛金属', color='钛色', shop='官方店', ver='1'))
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows)

        _, trows = T.load_table(self.dir, '产品树')
        trows.append(tree_row('T0000008', '穿戴', 'HUAWEI', 'Watch GT 5', 'Watch GT', '是', '46mm'))
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], trows)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)
        shutil.rmtree(self.out_dir, ignore_errors=True)

    def test_materialize_and_csv_zip_strip_work_columns_keep_crawl_date(self):
        work_tables = {t: T.load_table(self.dir, t)[1] for t in T.TABLES}
        manifest, pack = dashboard_publish.publish_to_csv_dir(work_tables, self.out_dir, operator='tester')
        self.assertGreater(manifest['collapsedVersions'], 0)
        self.assertGreaterEqual(manifest['trustedUsedCount'], 1)
        self.assertTrue(pack['meta'].get('dashboardClean'))
        self.assertEqual(pack['meta'].get('schemaMode'), 'dashboard')

        # 目标目录仅含 10 张洁净看板 CSV，绝对禁止存在 价格主表 / 链接运营表 / 补采任务
        files = set(os.listdir(os.path.join(self.out_dir, 'tables')))
        self.assertEqual(files, {f'{t}.csv' for t in T.DASHBOARD_TABLES})
        self.assertNotIn('价格主表.csv', files)
        self.assertNotIn('链接运营表.csv', files)
        self.assertNotIn('补采任务.csv', files)

        cols, dash_rows = T.load_table(self.out_dir, T.DASHBOARD_PRICE_TABLE)
        self.assertEqual(cols, T.DASHBOARD_PRICE_COLUMNS)
        self.assertEqual(len(cols), 30)
        for v2_col in ('采集日期', '系列', '配置5', 'SKU', '店铺'):
            self.assertIn(v2_col, cols)
        for forbidden in ('版本', '版本说明', '采信', '颜色', '网络制式', '材质'):
            self.assertNotIn(forbidden, cols)

        # Pura 80 12+256GB（常规配置5为空）W48 收敛为人工采信那一行（2888，采集日期 2026-11-26，规范店铺类型 1P 保留）
        pura_w48 = [r for r in dash_rows if r['周'] == '2026W48' and r['型号'] == 'Pura 80' and r['配置1'] == '12+256GB' and not r['配置5']]
        self.assertEqual(len(pura_w48), 1)
        self.assertEqual(float(pura_w48[0]['平台成交价']), 2888.0)
        self.assertEqual(pura_w48[0]['采集日期'], '2026-11-26')
        self.assertEqual(pura_w48[0]['店铺'], '1P')
        # 特殊颜色（配置5='雅川青'）独立保留，且原始杂乱店铺名（'旗舰店'）不泄露进固化看板表
        pura_special = [r for r in dash_rows if r['周'] == '2026W48' and r['型号'] == 'Pura 80' and r['配置5'] == '雅川青']
        self.assertEqual(len(pura_special), 1)
        self.assertEqual(pura_special[0]['店铺'], '')

        # 穿戴 Watch GT 5 46mm 下两个不同配置2(网络制式)/配置3(材质)均保留在看板表
        wear_w48 = [r for r in dash_rows if r['周'] == '2026W48' and r['型号'] == 'Watch GT 5']
        self.assertEqual({(r['配置2'], r['配置3']) for r in wear_w48}, {('蓝牙', '氟橡胶'), ('eSIM', '钛金属')})

        # 事实包检查：保留 t（采集日期），剥离候选私有字段；配置5特殊颜色自动拼入前端 romram
        fp, frows = _decode_facts(pack)
        self.assertIn('t', fp['cols'])
        for stripped_col in ('tr', 'ccol', 'cstore'):
            self.assertNotIn(stripped_col, fp['cols'])
        for stripped_dict in ('candColor', 'candStore'):
            self.assertNotIn(stripped_dict, fp['dict'])
        pura_skus = [p['sku_id'] for p in pack['dims']['product'] if p['model_name'] == 'Pura 80' and p['romram'] == '12+256GB']
        self.assertEqual(len(pura_skus), 1)
        pura_special_skus = [p['sku_id'] for p in pack['dims']['product'] if p['model_name'] == 'Pura 80' and p['romram'] == '12+256GB / 雅川青']
        self.assertEqual(len(pura_special_skus), 1)
        pura_fact = [f for f in frows if f['sku'] == pura_skus[0] and f['t'] == '2026-11-26']
        self.assertEqual(len(pura_fact), 1)
        self.assertAlmostEqual(pura_fact[0]['p'], 2888.0)

        # 穿戴 46mm：网络制式与材质全部扁平化拼入筛选末层 romram（46mm / 蓝牙 / 氟橡胶、46mm / eSIM / 钛金属），不再拆次级配置 color
        wear_skus = [p for p in pack['dims']['product'] if p['model_name'] == 'Watch GT 5']
        self.assertEqual(len(wear_skus), 2)
        self.assertEqual({p['romram'] for p in wear_skus}, {'46mm / 蓝牙 / 氟橡胶', '46mm / eSIM / 钛金属'})
        self.assertEqual({p['color'] for p in wear_skus}, {'—'})

        # ZIP 包校验
        zbytes, fname, zmanifest = dashboard_publish.export_dashboard_zip_bytes(work_tables, operator='tester')
        self.assertTrue(fname.endswith('.zip'))
        self.assertEqual(zmanifest['dashboardPriceRows'], len(dash_rows))
        with zipfile.ZipFile(io.BytesIO(zbytes), 'r') as zf:
            names = set(zf.namelist())
            self.assertIn('latest-pack.json', names)
            self.assertIn('publish-manifest.json', names)
            self.assertEqual(
                names - {'latest-pack.json', 'publish-manifest.json'},
                {f'tables/{t}.csv' for t in T.DASHBOARD_TABLES},
            )

    def test_mysql_dashboard_ddl_schema(self):
        ddl = storage.generate_dashboard_ddl(database='pl_dash')
        self.assertIn('CREATE TABLE IF NOT EXISTS `pl_dashboard_price`', ddl)
        self.assertIn('`crawl_date`', ddl)
        self.assertIn('`unit_key`', ddl)
        self.assertIn('UNIQUE KEY uq_unit_key', ddl)
        self.assertIn('CREATE TABLE IF NOT EXISTS `pl_dashboard_publish_meta`', ddl)
        # 确认 pl_dashboard_price 包含 V2 新增的 series/config_5/sku_code/shop，且不包含版本/采信/颜色物理列
        section = ddl.split('CREATE TABLE IF NOT EXISTS `pl_dashboard_price`', 1)[1].split('CREATE TABLE IF NOT EXISTS', 1)[0]
        for required_col in ('`series`', '`config_5`', '`sku_code`', '`shop`'):
            self.assertIn(required_col, section)
        for forbidden_col in ('`version_no`', '`version_note`', '`trusted`', '`color`', '`network_mode`', '`material`'):
            self.assertNotIn(forbidden_col, section)


class DualProcessHttpSplitTest(unittest.TestCase):
    """实机起双进程（--mode datatool + --mode dashboard）校验隔离、发布与热重载。"""

    @classmethod
    def setUpClass(cls):
        cls.work_dir = tempfile.mkdtemp(prefix='pl-split-work-')
        cls.dash_dir = tempfile.mkdtemp(prefix='pl-split-dash-')
        write_fixture(cls.work_dir)
        cls.work_creds = seed_accounts(cls.work_dir)
        cls.dash_creds = seed_accounts(cls.dash_dir)

        # 初始化时先物化一版初始看板数据，验证 dashboard 启动可直接加载
        work_tbls = {t: T.load_table(cls.work_dir, t)[1] for t in T.TABLES}
        dashboard_publish.publish_to_csv_dir(work_tbls, cls.dash_dir, operator='seed')

        cls.tool_port = free_port()
        cls.dash_port = free_port()
        tool_env = dict(
            os.environ,
            PRICLENS_PORT=str(cls.tool_port),
            PRICLENS_DATA_DIR=cls.work_dir,
            PRICLENS_APP_MODE='datatool',
            PRICLENS_DASHBOARD_DATA_DIR=cls.dash_dir,
        )
        dash_env = dict(
            os.environ,
            PRICLENS_PORT=str(cls.dash_port),
            PRICLENS_DATA_DIR=cls.dash_dir,
            PRICLENS_APP_MODE='dashboard',
        )
        cls.tool_log = open(os.path.join(cls.work_dir, 'tool.log'), 'w', encoding='utf-8')
        cls.dash_log = open(os.path.join(cls.dash_dir, 'dash.log'), 'w', encoding='utf-8')
        cls.tool_proc = subprocess.Popen(
            [sys.executable, '-X', 'utf8', '-u', os.path.join(SERVER, 'server.py'), '--mode', 'datatool'],
            env=tool_env,
            stdout=cls.tool_log,
            stderr=subprocess.STDOUT,
        )
        cls.dash_proc = subprocess.Popen(
            [sys.executable, '-X', 'utf8', '-u', os.path.join(SERVER, 'server.py'), '--mode', 'dashboard'],
            env=dash_env,
            stdout=cls.dash_log,
            stderr=subprocess.STDOUT,
        )
        cls._wait_ready(cls.tool_port)
        cls._wait_ready(cls.dash_port)

    @classmethod
    def _wait_ready(cls, port):
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                st, _, _ = cls._call(port, 'GET', '/api/ping')
                if st == 200:
                    return
            except OSError:
                time.sleep(0.2)
        raise RuntimeError(f'port {port} did not start in time')

    @classmethod
    def tearDownClass(cls):
        for proc in (cls.tool_proc, cls.dash_proc):
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
        cls.tool_log.close()
        cls.dash_log.close()
        shutil.rmtree(cls.work_dir, ignore_errors=True)
        shutil.rmtree(cls.dash_dir, ignore_errors=True)

    @classmethod
    def _call(cls, port, method, path, payload=None, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=30)
        body = None if payload is None else (payload if isinstance(payload, (bytes, str)) else json.dumps(payload))
        if isinstance(body, str):
            body = body.encode('utf-8')
        h = {'Content-Type': 'application/json'} if body is not None else {}
        h.update(headers or {})
        conn.request(method, path, body=body, headers=h)
        res = conn.getresponse()
        raw = res.read()
        conn.close()
        try:
            parsed = json.loads(raw) if raw else None
        except ValueError:
            parsed = raw
        return res.status, parsed, dict(res.getheaders())

    def _login(self, port, user, pwd):
        st, _, hdrs = self._call(port, 'POST', '/api/auth/login', {'username': user, 'password': pwd})
        self.assertEqual(st, 200)
        return hdrs['Set-Cookie'].split(';')[0]

    def test_dashboard_route_isolation(self):
        st, ping, _ = self._call(self.dash_port, 'GET', '/api/ping')
        self.assertEqual(st, 200)
        self.assertEqual(ping['appMode'], 'dashboard')
        self.assertTrue(ping['hasPack'])
        self.assertIsNotNone(ping.get('publishMeta'))

        viewer_cookie = self._login(self.dash_port, 'guest', self.dash_creds['guest'])
        admin_cookie = self._login(self.dash_port, 'root', self.dash_creds['root'])

        # 允许的只读/查看接口正常返回
        st_pack, pack, _ = self._call(self.dash_port, 'GET', '/api/pack', headers={'Cookie': viewer_cookie})
        self.assertEqual(st_pack, 200)
        self.assertTrue(pack['meta'].get('dashboardClean'))
        fp, frows = _decode_facts(pack)
        self.assertIn('t', fp['cols'])
        for c in ('tr', 'ccol', 'cstore'):
            self.assertNotIn(c, fp['cols'])
        self.assertTrue(all(f['t'] for f in frows))

        st_info, info, _ = self._call(self.dash_port, 'GET', '/api/server-info', headers={'Cookie': viewer_cookie})
        self.assertEqual(st_info, 200)
        self.assertEqual(info['appMode'], 'dashboard')

        # 管理 / 数据维护 / 发布 / 导出接口在纯看板实例一律 404（即便使用 admin Cookie）
        for m, path in (
            ('GET', '/api/tables'),
            ('GET', '/api/users'),
            ('GET', '/api/backups'),
            ('GET', '/api/clean-check'),
            ('GET', '/api/price-adjudication'),
            ('GET', '/api/analytics/summary'),
            ('GET', '/api/publish/status'),
            ('POST', '/api/publish/dashboard'),
            ('GET', '/api/publish/export-bundle'),
        ):
            st_blk, _, _ = self._call(
                self.dash_port,
                m,
                path,
                payload={} if m == 'POST' else None,
                headers={'Cookie': admin_cookie},
            )
            self.assertEqual(st_blk, 404, f'expected 404 on dashboard for {m} {path}, got {st_blk}')

    def test_publish_rejects_wrong_types_and_stale_previews(self):
        cookie = self._login(self.tool_port, 'root', self.work_creds['root'])
        path = '/api/publish/dashboard'
        for field in ('fromRaw', 'commitRawFirst', 'forceOverwriteManual'):
            with self.subTest(field=field):
                result = self._call(self.tool_port, 'POST', path, {field: 'false'}, headers={'Cookie': cookie})
                self.assertEqual(result[0], 400)
        status, result, _ = self._call(self.tool_port, 'POST', path, {},
                                      headers={'Cookie': cookie, 'If-Match': '"older-version"'})
        self.assertEqual(status, 409)
        self.assertEqual(result['code'], 'version_conflict')

    def test_datatool_publish_export_and_dashboard_hot_reload(self):
        tool_admin = self._login(self.tool_port, 'root', self.work_creds['root'])
        # datatool 实例严格拦截 viewer 角色登录（403）且不签发会话 Cookie
        st_v_login, _, hdrs_v_login = self._call(
            self.tool_port, 'POST', '/api/auth/login', {'username': 'guest', 'password': self.work_creds['guest']},
        )
        self.assertEqual(st_v_login, 403)
        self.assertNotIn('Set-Cookie', hdrs_v_login)
        dash_viewer = self._login(self.dash_port, 'guest', self.dash_creds['guest'])

        # 未登录或非维护角色无权发布/查看发布状态
        self.assertEqual(self._call(self.tool_port, 'GET', '/api/publish/status')[0], 401)
        self.assertEqual(self._call(self.tool_port, 'POST', '/api/publish/dashboard', {'target': 'auto'})[0], 401)

        # 客户端尝试指定 targetDir 必须被 400 拒绝（防越权写任意目录）
        st_bad_dir, _, _ = self._call(
            self.tool_port,
            'POST',
            '/api/publish/dashboard',
            {'target': 'csv', 'targetDir': '/tmp/evil-out'},
            headers={'Cookie': tool_admin},
        )
        self.assertEqual(st_bad_dir, 400)

        # datatool 状态预览
        st_stat, status_obj, _ = self._call(self.tool_port, 'GET', '/api/publish/status', headers={'Cookie': tool_admin})
        self.assertEqual(st_stat, 200)
        self.assertEqual(status_obj['appMode'], 'datatool')
        self.assertEqual(status_obj['targetLabel'], os.path.abspath(self.dash_dir))

        # 导出洁净看板 ZIP
        st_zip, zraw, hdrs = self._call(self.tool_port, 'GET', '/api/publish/export-bundle', headers={'Cookie': tool_admin})
        self.assertEqual(st_zip, 200)
        self.assertIn('application/zip', hdrs.get('Content-Type', ''))
        with zipfile.ZipFile(io.BytesIO(zraw), 'r') as zf:
            self.assertIn('tables/看板价格表.csv', zf.namelist())
            self.assertNotIn('tables/价格主表.csv', zf.namelist())

        # 在 datatool 写入一条新的低价（Pura 80 12+256GB 2026W48 改用 2555 人工采信）并重新发布到看板
        new_row = price_row('', '2026W48', '2026-11-27', 'SA', '手机', 'HUAWEI', 'Pura 80', 2555, c1='12+256GB', batch='9')
        new_row['采信'] = '是'
        new_row['颜色'] = '极光青'
        new_row['店铺'] = '新官方店'
        st_w, _, _ = self._call(
            self.tool_port,
            'POST',
            '/api/tables/%E4%BB%B7%E6%A0%BC%E4%B8%BB%E8%A1%A8/rows',
            {'upserts': [new_row], 'reason': '测试热发布'},
            headers={'Cookie': tool_admin},
        )
        self.assertEqual(st_w, 200)
        # Raw 确认清洗写入 28 列展示明细（看板价格表），再发布到独立看板目录
        st_cm, cm_out, _ = self._call(
            self.tool_port,
            'POST',
            '/api/price/commit-raw',
            {'mode': 'upsert'},
            headers={'Cookie': tool_admin},
        )
        self.assertEqual(st_cm, 200, cm_out)
        self.assertTrue(cm_out['ok'])

        st_pub, pub_out, _ = self._call(
            self.tool_port,
            'POST',
            '/api/publish/dashboard',
            {'target': 'auto'},
            headers={'Cookie': tool_admin},
        )
        self.assertEqual(st_pub, 200)
        self.assertTrue(pub_out['ok'])
        new_ver = pub_out['manifest']['publishVersion']

        # 纯看板端无需重启，下一次 /api/ping + /api/pack 自动热重载新数据
        st_ping2, ping2, _ = self._call(self.dash_port, 'GET', '/api/ping')
        self.assertEqual(st_ping2, 200)
        self.assertEqual(ping2['publishMeta']['publishVersion'], new_ver)

        st_pack2, pack2, _ = self._call(self.dash_port, 'GET', '/api/pack', headers={'Cookie': dash_viewer})
        self.assertEqual(st_pack2, 200)
        fp2, frows2 = _decode_facts(pack2)
        self.assertNotIn('ccol', fp2['cols'])
        self.assertNotIn('cstore', fp2['cols'])
        pura_skus = [p['sku_id'] for p in pack2['dims']['product'] if p['model_name'] == 'Pura 80' and p['romram'] == '12+256GB']
        latest_pura = [f for f in frows2 if f['sku'] == pura_skus[0] and f['t'] == '2026-11-27']
        self.assertEqual(len(latest_pura), 1)
        self.assertAlmostEqual(latest_pura[0]['p'], 2555.0)


class UnifiedTwoLayerTest(unittest.TestCase):
    """方案 1 统一双层架构验证（工作 12 表 ↔ 草稿预检 ↔ 正式发布看板 10 洁净表）。"""

    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix='pl-unified-2layer-')
        write_fixture(cls.dir)
        cls.creds = seed_accounts(cls.dir)
        cls.port = free_port()
        env = dict(os.environ, PRICLENS_PORT=str(cls.port), PRICLENS_DATA_DIR=cls.dir)
        cls.log = open(os.path.join(cls.dir, 'unified.log'), 'w', encoding='utf-8')
        cls.proc = subprocess.Popen(
            [sys.executable, '-X', 'utf8', '-u', os.path.join(SERVER, 'server.py')],
            env=env,
            stdout=cls.log,
            stderr=subprocess.STDOUT,
        )
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                st, _, _ = cls._call('GET', '/api/ping')
                if st == 200:
                    return
            except OSError:
                time.sleep(0.2)
        raise RuntimeError('统一模式服务器未在 30s 内就绪')

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            cls.proc.kill()
        cls.log.close()
        shutil.rmtree(cls.dir, ignore_errors=True)

    @classmethod
    def _call(cls, method, path, payload=None, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', cls.port, timeout=30)
        body = None if payload is None else (payload if isinstance(payload, (bytes, str)) else json.dumps(payload))
        if isinstance(body, str):
            body = body.encode('utf-8')
        h = {'Content-Type': 'application/json'} if body is not None else {}
        h.update(headers or {})
        conn.request(method, path, body=body, headers=h)
        res = conn.getresponse()
        raw = res.read()
        conn.close()
        try:
            parsed = json.loads(raw) if raw else None
        except ValueError:
            parsed = raw
        return res.status, parsed, dict(res.getheaders())

    def _login(self, uname):
        st, _, hdrs = self._call('POST', '/api/auth/login', {'username': uname, 'password': self.creds[uname]})
        self.assertEqual(st, 200)
        return hdrs['Set-Cookie'].split(';')[0]

    def test_bootstrap_draft_isolation_and_publish_gate(self):
        # 1. 启动自动物化 data/dashboard/，hasUnpublishedChanges 为 False
        st0, ping0, _ = self._call('GET', '/api/ping')
        self.assertEqual(st0, 200)
        self.assertEqual(ping0['appMode'], 'full')
        self.assertTrue(ping0['hasPack'])
        self.assertFalse(ping0['hasUnpublishedChanges'])
        self.assertTrue(os.path.isfile(os.path.join(self.dir, 'dashboard', 'publish-manifest.json')))
        self.assertTrue(os.path.isfile(os.path.join(self.dir, 'dashboard', 'tables', '看板价格表.csv')))

        viewer_cookie = self._login('guest')
        admin_cookie = self._login('root')

        # 2. viewer 只能读洁净 published 包，读 draft 必须 403
        self.assertEqual(self._call('GET', '/api/pack?scope=draft', headers={'Cookie': viewer_cookie})[0], 403)
        st_live, live_pack, _ = self._call('GET', '/api/pack', headers={'Cookie': viewer_cookie})
        self.assertEqual(st_live, 200)
        self.assertTrue(live_pack['meta'].get('dashboardClean'))
        fp_live, _ = _decode_facts(live_pack)
        self.assertIn('t', fp_live['cols'])
        for c in ('tr', 'ccol', 'cstore'):
            self.assertNotIn(c, fp_live['cols'])

        # 3. 写入 Raw 清洗暂存区（价格主表）：draft 立即可见、raw-commit-status 标记有待写入变更，正式看板不变
        new_row = price_row('', '2026W48', '2026-11-28', 'SA', '手机', 'HUAWEI', 'Pura 80', 2444, c1='12+256GB', batch='8')
        new_row['采信'] = '是'
        new_row['颜色'] = '曜石黑'
        new_row['店铺'] = '草稿测试店'
        self.assertEqual(
            self._call(
                'POST',
                '/api/tables/%E4%BB%B7%E6%A0%BC%E4%B8%BB%E8%A1%A8/rows',
                {'upserts': [new_row], 'reason': '测试工作层草稿'},
                headers={'Cookie': admin_cookie},
            )[0],
            200,
        )

        st_rc, rc_status, _ = self._call('GET', '/api/price/raw-commit-status', headers={'Cookie': admin_cookie})
        self.assertEqual(st_rc, 200)
        self.assertTrue(rc_status['hasPendingRawCommit'])

        _, draft_pack, _ = self._call('GET', '/api/pack?scope=draft', headers={'Cookie': admin_cookie})
        self.assertFalse(draft_pack['meta'].get('dashboardClean'))
        fp_draft, frows_draft = _decode_facts(draft_pack)
        self.assertIn('ccol', fp_draft['cols'])
        self.assertIn('cstore', fp_draft['cols'])
        pura_id = next(p['sku_id'] for p in draft_pack['dims']['product'] if p['model_name'] == 'Pura 80' and p['romram'] == '12+256GB')
        self.assertTrue(any(f['sku'] == pura_id and f['t'] == '2026-11-28' and f['p'] == 2444.0 for f in frows_draft))

        # Raw 尚未确认写入展示明细前，正式看板不应提前露出 Raw 候选价
        _, live_before_pub, _ = self._call('GET', '/api/pack', headers={'Cookie': viewer_cookie})
        _, frows_before_pub = _decode_facts(live_before_pub)
        self.assertFalse(any(f['sku'] == pura_id and f['t'] == '2026-11-28' for f in frows_before_pub))

        # 4. 确认清洗并写入展示明细（方案 A + 方案 I）：正式看板立即同步刷新、hasUnpublishedChanges 保持 False
        st_cm, cm_res, _ = self._call(
            'POST',
            '/api/price/commit-raw',
            {'mode': 'upsert'},
            headers={'Cookie': admin_cookie},
        )
        self.assertEqual(st_cm, 200, cm_res)
        self.assertTrue(cm_res['ok'])

        st_ping2, ping2, _ = self._call('GET', '/api/ping')
        self.assertEqual(st_ping2, 200)
        self.assertFalse(ping2['hasUnpublishedChanges'])

        _, live_after_pub, _ = self._call('GET', '/api/pack', headers={'Cookie': viewer_cookie})
        fp_after, frows_after = _decode_facts(live_after_pub)
        self.assertTrue(live_after_pub['meta'].get('dashboardClean'))
        self.assertNotIn('ccol', fp_after['cols'])
        self.assertTrue(any(f['sku'] == pura_id and f['t'] == '2026-11-28' and f['p'] == 2444.0 for f in frows_after))


if __name__ == '__main__':
    unittest.main()
