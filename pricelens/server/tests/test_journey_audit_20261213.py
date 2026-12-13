"""2026-12-13 全旅程后端审计回归测试套件（§1.1 / §1.3 / §1.4 / §1.6 / §2.1 / §2.3 / §2.4 / §5.6）。

全部用例均在 tempfile 独立临时目录与随机空闲回环端口运行，绝不读写 pricelens/server/data 真实数据或占用 8321/8322。
"""
import base64
import csv
import gzip
import http.client
import io
import json
import os
import shutil
import tempfile
import threading
import unittest
import urllib.parse
from datetime import datetime, timedelta
from http.server import ThreadingHTTPServer

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
SERVER_DIR = os.path.dirname(TESTS_DIR)
import sys  # noqa: E402
for _p in (TESTS_DIR, SERVER_DIR):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import auth as A  # noqa: E402
import pack_builder  # noqa: E402
import server as S  # noqa: E402
import tables as T  # noqa: E402
import validate as V  # noqa: E402
from store import Store, WriteRejected  # noqa: E402
from test_data_service import price_row, tree_row, write_fixture  # noqa: E402


def _decode_facts(pack):
    raw = gzip.decompress(base64.b64decode(pack['factPackB64']))
    fp = json.loads(raw.decode('utf-8'))
    cols = fp['cols']
    return fp, [dict(zip(cols, r)) for r in fp['rows']]


def _csv_bytes(columns, rows):
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator='\r\n')
    w.writerow(columns)
    for r in rows:
        w.writerow([r.get(c, '') for c in columns])
    return buf.getvalue().encode('utf-8-sig')


class _EphemeralServerMixin:
    app_mode = 'full'

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-journey-20261213-')
        write_fixture(self.dir)
        self._start_server(app_mode=self.app_mode)

    def _start_server(self, app_mode='full'):
        self.port = 18999
        S.App.init(self.dir, host='127.0.0.1', port=self.port, app_mode=app_mode)
        # 创建固定口令测试账号：root(admin) / editor(operator) / guest_v(viewer)
        for uname, role in (('root', 'admin'), ('editor', 'operator'), ('guest_v', 'viewer')):
            existing_map = {u['username']: u for u in S.App.auth.list_users()}
            if uname in existing_map:
                hit = S.App.auth.login(uname, 'Password123!', ip='127.0.0.1')
                if hit is not None:
                    S.App.auth.logout(hit[0])
                    if existing_map[uname]['role'] != role or existing_map[uname].get('disabled'):
                        S.App.auth.update_user(uname, role=role, disabled=False, actor='__init__')
                else:
                    S.App.auth.update_user(uname, password='Password123!', role=role, disabled=False, actor='__init__')
            else:
                S.App.auth.create_user(uname, 'Password123!', role)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def call(self, method, path, payload=None, cookie=None, headers=None):
        hdrs = {'Host': f'127.0.0.1:{self.port}'}
        body = b''
        if isinstance(payload, (bytes, bytearray)):
            body = bytes(payload)
            hdrs['Content-Type'] = 'application/octet-stream'
            hdrs['Content-Length'] = str(len(body))
        elif payload is not None:
            body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
            hdrs['Content-Type'] = 'application/json'
            hdrs['Content-Length'] = str(len(body))
        if cookie:
            hdrs['Cookie'] = cookie
        if headers:
            hdrs.update(headers)

        h = S.Handler.__new__(S.Handler)
        h.command = method
        h.path = path
        h.headers = hdrs
        h.rfile = io.BytesIO(body)
        h.wfile = io.BytesIO()
        h.client_address = ('127.0.0.1', 54321)
        h.close_connection = False
        captured = {}

        def _cap_send(status, raw_bytes, ctype, extra_headers=None):
            captured['status'] = status
            captured['raw'] = raw_bytes
            captured['headers'] = {'Content-Type': ctype, **(extra_headers or {})}

        h._send = _cap_send
        h._guarded(method)
        raw = captured.get('raw', b'')
        resp_headers = captured.get('headers', {})
        try:
            parsed = json.loads(raw.decode('utf-8')) if raw else None
        except Exception:
            parsed = raw
        return captured.get('status', 500), parsed, resp_headers

    def login(self, username, password='Password123!'):
        st, body, hdrs = self.call('POST', '/api/auth/login', {'username': username, 'password': password})
        self.assertEqual(st, 200, body)
        sc = hdrs.get('Set-Cookie') or hdrs.get('set-cookie') or ''
        self.assertIn('=', sc)
        return sc.split(';', 1)[0]


class JourneyAudit20261213Test(_EphemeralServerMixin, unittest.TestCase):
    # ---------------- §1.1 Raw → Display → Publish Convergence & Manual Lock ----------------

    def test_s1_1_two_hop_convergence_anti_premature_leak_and_manual_display_protection(self):
        admin_cookie = self.login('root')
        viewer_cookie = self.login('guest_v')
        RAW_TBL = urllib.parse.quote('价格主表')
        DISP_TBL = urllib.parse.quote(T.DASHBOARD_PRICE_TABLE)

        # 初始状态：已自动引导发布层，无待提交 Raw、无未发布变更
        st0, pub_st0, _ = self.call('GET', '/api/publish/status', cookie=admin_cookie)
        self.assertEqual(st0, 200)
        self.assertFalse(pub_st0['hasPendingRawCommit'])
        self.assertFalse(pub_st0['hasUnpublishedChanges'])

        # 1) 导入含 新国家(AE) + 新型号(Mate 80) + 新周次(2026W49) 的 Raw 价格主表行：
        #    连带补齐 国家默认平台 / 产品树 / 时间匹配，但绝不提前触发 _sync_live_dashboard_locked 泄漏未清洗 Raw 价格
        new_raw = price_row(
            '', '2026W49', '2026-12-02', 'SA', '手机', 'HUAWEI', 'Mate 80', 4999,
            c1='16+512GB', platform='Amazon', fx='3.67', ccy='AED',
        )
        new_raw.update({
            '国家编码': 'AE',
            '国家名': '阿联酋',
            '区域': '中东非',
            '新增国家': '是',
            '新增型号': '是',
            '系列': 'Mate',
        })
        upload_cols = list(T.TABLES['价格主表']['columns']) + ['新增型号', '系列', '新增国家']
        st_imp, imp_body, _ = self.call(
            'POST',
            f'/api/tables/{RAW_TBL}/import?mode=upsert',
            _csv_bytes(upload_cols, [new_raw]),
            cookie=admin_cookie,
        )
        self.assertEqual(st_imp, 200, imp_body)
        self.assertFalse(imp_body['autoPublished'], '导入 Raw 价格主表绝不能自动发布到正式看板')
        self.assertEqual(imp_body['sideEffects']['addedCountries'], ['AE'])
        self.assertIn('2026W49', imp_body['sideEffects']['addedWeeks'])
        self.assertGreaterEqual(imp_body['sideEffects']['addedTreeRows'], 1)

        # viewer 读取正式看板 /api/pack：不应看到尚未清洗发布的 Mate 80 / AE / 2026W49
        st_vp, v_pack, _ = self.call('GET', '/api/pack', cookie=viewer_cookie)
        self.assertEqual(st_vp, 200)
        self.assertFalse(any(p['model_name'] == 'Mate 80' for p in v_pack['dims']['product']))

        # /api/publish/status 暴露 hasPendingRawCommit=True, pendingRawDiff 与 hasUnpublishedChanges=True
        st1, pub_st1, _ = self.call('GET', '/api/publish/status', cookie=admin_cookie)
        self.assertEqual(st1, 200)
        self.assertTrue(pub_st1['hasPendingRawCommit'])
        self.assertTrue(pub_st1['hasUnpublishedChanges'])
        self.assertGreaterEqual(pub_st1['pendingRawDiff']['willInsert'], 1)
        self.assertEqual(pub_st1['rawPriceRows'], len(S.App.store.tables['价格主表']))

        # 2) commitRawFirst=False 发布：不把未确认 Raw 折叠进看板，hasPendingRawCommit 维持 True
        st_no_cm, pub_no_cm, _ = self.call(
            'POST', '/api/publish/dashboard', {'target': 'auto', 'commitRawFirst': False}, cookie=admin_cookie,
        )
        self.assertEqual(st_no_cm, 200, pub_no_cm)
        self.assertFalse(pub_no_cm.get('rawCommitted'))
        _, v_pack_still, _ = self.call('GET', '/api/pack', cookie=viewer_cookie)
        self.assertFalse(any(p['model_name'] == 'Mate 80' for p in v_pack_still['dims']['product']))
        self.assertTrue(S.App.store.publish_status()['hasPendingRawCommit'])

        # 3) 一键确认并发布（commitRawFirst=True）：原子折叠写入 看板价格表 并发布到 data/dashboard/
        st_pub, pub_ok, _ = self.call(
            'POST', '/api/publish/dashboard', {'target': 'auto', 'commitRawFirst': True}, cookie=admin_cookie,
        )
        self.assertEqual(st_pub, 200, pub_ok)
        self.assertTrue(pub_ok.get('rawCommitted'))
        st2, pub_st2, _ = self.call('GET', '/api/publish/status', cookie=admin_cookie)
        self.assertEqual(st2, 200)
        self.assertFalse(pub_st2['hasPendingRawCommit'])
        self.assertFalse(pub_st2['hasUnpublishedChanges'])
        _, v_pack_live, _ = self.call('GET', '/api/pack', cookie=viewer_cookie)
        self.assertTrue(any(p['model_name'] == 'Mate 80' for p in v_pack_live['dims']['product']))

        # 4) 展示明细（看板价格表）手工改价保护：后续 commit_raw_to_display(mode='upsert') 与一键发布均不回退手工修复价
        _, disp_q, _ = self.call('GET', f'/api/tables/{DISP_TBL}?limit=50', cookie=admin_cookie)
        pura_disp = next(
            r for r in disp_q['rows']
            if r['国家编码'] == 'SA' and r['型号'] == 'Pura 80' and r['配置1'] == '12+256GB' and r['周'] == '2026W48'
        )
        st_fix, _, _ = self.call(
            'POST',
            f'/api/tables/{DISP_TBL}/rows',
            {'upserts': [{**pura_disp, '平台成交价': '2555', '平台成交价(美元)': ''}], 'reason': '手工修正展示价'},
            cookie=admin_cookie,
        )
        self.assertEqual(st_fix, 200)

        # 同时在 Raw 价格主表更新另一款型号 Mate 70 2026W48 采信价为 4111
        _, raw_q, _ = self.call('GET', f'/api/tables/{RAW_TBL}?limit=100', cookie=admin_cookie)
        mate70_raw = next(
            r for r in raw_q['rows']
            if r['国家编码'] == 'SA' and r['型号'] == 'Mate 70' and r['周'] == '2026W48'
        )
        st_rw, _, _ = self.call(
            'POST',
            f'/api/tables/{RAW_TBL}/rows',
            {'upserts': [{**mate70_raw, '平台成交价': '4111', '平台成交价(美元)': '', '采信': '是'}], 'reason': 'Raw改价'},
            cookie=admin_cookie,
        )
        self.assertEqual(st_rw, 200)

        # publish/status 识别待提交 Raw 改动（Mate 70）同时统计 protectedManual=1（Pura 80）
        pub_st3 = S.App.store.publish_status()
        self.assertTrue(pub_st3['hasPendingRawCommit'])
        self.assertTrue(pub_st3['hasUnpublishedChanges'])
        self.assertEqual(pub_st3['pendingRawDiff']['protectedManual'], 1)
        self.assertEqual(pub_st3['pendingRawDiff']['willUpdate'], 1)

        # 默认 POST /api/publish/dashboard（commitRawFirst 缺省自动生效）：合入 Mate 70=4111，同时保留 Pura 80 手工价 2555
        st_pub2, pub_ok2, _ = self.call('POST', '/api/publish/dashboard', {'target': 'auto'}, cookie=admin_cookie)
        self.assertEqual(st_pub2, 200, pub_ok2)
        self.assertTrue(pub_ok2['rawCommitted'])
        self.assertEqual(pub_ok2['rawCommit']['preservedManual'], 1)
        self.assertFalse(S.App.store.publish_status()['hasPendingRawCommit'])
        self.assertFalse(S.App.store.publish_status()['hasUnpublishedChanges'])

        _, disp_after, _ = self.call('GET', f'/api/tables/{DISP_TBL}?limit=100', cookie=admin_cookie)
        pura_after = next(r for r in disp_after['rows'] if r['行ID'] == pura_disp['行ID'])
        mate_after = next(
            r for r in disp_after['rows']
            if r['国家编码'] == 'SA' and r['型号'] == 'Mate 70' and r['周'] == '2026W48'
        )
        self.assertEqual(pura_after['平台成交价'], '2555')
        self.assertEqual(mate_after['平台成交价'], '4111')

        # 显式传 forceOverwriteManual=True 时允许用 Raw 覆盖手工锁定行
        st_force, force_body, _ = self.call(
            'POST', '/api/price/commit-raw', {'mode': 'upsert', 'forceOverwriteManual': True}, cookie=admin_cookie,
        )
        self.assertEqual(st_force, 200, force_body)
        _, disp_forced, _ = self.call('GET', f'/api/tables/{DISP_TBL}?limit=100', cookie=admin_cookie)
        pura_forced = next(r for r in disp_forced['rows'] if r['行ID'] == pura_disp['行ID'])
        self.assertAlmostEqual(float(pura_forced['平台成交价']), 3000.0)

    # ---------------- §1.3 Product Adjudication Drains outlier & mom ----------------

    def test_s1_3_product_adjudication_drains_outlier_and_mom_after_adoption(self):
        admin_cookie = self.login('root')
        RAW_TBL = urllib.parse.quote('价格主表')

        # 构造单候选最新周（2026W48）暴涨触发 outlier + mom，以及另一产品的多候选 spread + mom
        _, raw_q, _ = self.call('GET', f'/api/tables/{RAW_TBL}?limit=100', cookie=admin_cookie)
        pura_w48 = next(
            r for r in raw_q['rows']
            if r['国家编码'] == 'SA' and r['型号'] == 'Pura 80' and r['配置1'] == '12+256GB' and r['周'] == '2026W48'
        )
        mate_w48 = next(
            r for r in raw_q['rows']
            if r['国家编码'] == 'SA' and r['型号'] == 'Mate 70' and r['配置1'] == '12+512GB' and r['周'] == '2026W48'
        )
        mate_w48_alt = {
            **mate_w48,
            '行ID': '',
            '版本': '2',
            '颜色': '曜石黑',
            '店铺': '旗舰二店',
            '平台成交价': '8900',
            '平台成交价(美元)': '',
        }
        st_seed, _, _ = self.call(
            'POST',
            f'/api/tables/{RAW_TBL}/rows',
            {
                'upserts': [
                    {**pura_w48, '平台成交价': '6900', '平台成交价(美元)': ''},
                    mate_w48_alt,
                ],
                'reason': '构造单候选与多候选极值环比异常',
            },
            cookie=admin_cookie,
        )
        self.assertEqual(st_seed, 200)

        st_p, prods, _ = self.call('GET', '/api/price-adjudication/products?queue=all', cookie=admin_cookie)
        self.assertEqual(st_p, 200)
        self.assertGreaterEqual(prods['counts']['outlier'] + prods['counts']['mom'], 2)
        pura_item = next(p for p in prods['items'] if p['model'] == 'Pura 80' and p['config'] == '12+256GB')
        mate_item = next(p for p in prods['items'] if p['model'] == 'Mate 70')
        self.assertGreater(pura_item['outlierWeeks'] + pura_item['momWeeks'], 0)

        # 单品详情中单候选异常周初始为 hasConflict=True
        _, pura_det, _ = self.call(f'GET', f'/api/price-adjudication/products/{pura_item["seriesId"]}', cookie=admin_cookie)
        w48_det = next(w for w in pura_det['weeks'] if w['week'] == '2026W48')
        self.assertTrue(w48_det['hasConflict'])
        self.assertEqual(w48_det['candidateCount'], 1)

        # 通过 batch-adopt 对单候选 outlier/mom 周执行「确认实价无误」（采信='是'），对多候选产品执行批量平滑采信
        st_ad1, ad1, _ = self.call(
            'POST',
            '/api/price-adjudication/batch-adopt',
            {'picks': [{'groupId': gid} for gid in pura_item['groupIds']], 'note': '确认实价无误'},
            cookie=admin_cookie,
        )
        self.assertEqual(st_ad1, 200, ad1)
        self.assertEqual(ad1['adopted'], len(pura_item['groupIds']))

        st_ad2, ad2, _ = self.call(
            'POST',
            '/api/price-adjudication/batch-adopt',
            {'groupIds': mate_item['groupIds'], 'strategy': 'smooth_coherent'},
            cookie=admin_cookie,
        )
        self.assertEqual(st_ad2, 200, ad2)
        self.assertEqual(ad2['adopted'], len(mate_item['groupIds']))

        # 两个产品的 outlier / mom / spread 待处理队列全部 100% 清零！
        for q_name in ('all', 'outlier', 'mom', 'spread'):
            _, after_q, _ = self.call(f'GET', f'/api/price-adjudication/products?queue={q_name}', cookie=admin_cookie)
            self.assertFalse(
                any(p['seriesId'] in (pura_item['seriesId'], mate_item['seriesId']) for p in after_q['items']),
                f'{q_name} 队列在采信确认后仍残留已处理产品: {after_q["items"]}',
            )

        # 单品详情中 2026W48 已转为 hasAdopted=True, hasConflict=False
        _, pura_det_after, _ = self.call('GET', f'/api/price-adjudication/products/{pura_item["seriesId"]}', cookie=admin_cookie)
        w48_after = next(w for w in pura_det_after['weeks'] if w['week'] == '2026W48')
        self.assertTrue(w48_after['hasAdopted'])
        self.assertFalse(w48_after['hasConflict'])

    # ---------------- §1.4 Operator Immediate Self-Undo Permission ----------------

    def test_s1_4_operator_self_undo_within_2h_only(self):
        op_cookie = self.login('editor')
        admin_cookie = self.login('root')
        PROMO_TBL = urllib.parse.quote('大促表')

        # 1) operator 执行写入后立即撤销本人刚创建的备份 -> 200
        st_w, w_body, _ = self.call(
            'POST',
            f'/api/tables/{PROMO_TBL}/rows',
            {'upserts': [{'国家': 'SA', '促销名': '维护员误操作促销', '开始': '2026-12-05', '结束': '2026-12-08', '关联平台': ''}]},
            cookie=op_cookie,
        )
        self.assertEqual(st_w, 200, w_body)
        op_bid = w_body['backupId']
        self.assertEqual(len(S.App.store.tables['大促表']), 2)

        st_undo, undo_body, _ = self.call(
            'POST',
            f'/api/backups/{urllib.parse.quote(op_bid, safe="")}/restore',
            {'alsoPublish': False},
            cookie=op_cookie,
        )
        self.assertEqual(st_undo, 200, undo_body)
        self.assertEqual(len(S.App.store.tables['大促表']), 1)

        # 2) admin 执行写入产生的备份 -> operator 无权恢复（403）
        st_aw, aw_body, _ = self.call(
            'POST',
            f'/api/tables/{PROMO_TBL}/rows',
            {'upserts': [{'国家': 'DE', '促销名': '管理员圣诞季', '开始': '2026-12-20', '结束': '2026-12-26', '关联平台': ''}]},
            cookie=admin_cookie,
        )
        self.assertEqual(st_aw, 200)
        admin_bid = aw_body['backupId']
        st_forbid_other, _, _ = self.call(
            'POST',
            f'/api/backups/{urllib.parse.quote(admin_bid, safe="")}/restore',
            {},
            cookie=op_cookie,
        )
        self.assertEqual(st_forbid_other, 403)

        # 3) operator 自己的备份超过 7200 秒（2 小时）后 -> operator 恢复被拒（403），admin 仍可恢复（200）
        st_w2, w2_body, _ = self.call(
            'POST',
            f'/api/tables/{PROMO_TBL}/rows',
            {'upserts': [{'国家': 'SA', '促销名': '超时不可自撤销', '开始': '2026-12-11', '结束': '2026-12-12', '关联平台': ''}]},
            cookie=op_cookie,
        )
        self.assertEqual(st_w2, 200)
        expired_bid = w2_body['backupId']
        manifest_path = os.path.join(self.dir, 'backups', expired_bid, 'manifest.json')
        with open(manifest_path, 'r', encoding='utf-8') as f:
            man = json.load(f)
        man['time'] = (datetime.now() - timedelta(seconds=7260)).isoformat(timespec='seconds')
        with open(manifest_path, 'w', encoding='utf-8') as f:
            json.dump(man, f, ensure_ascii=False, indent=1)

        st_expired, _, _ = self.call(
            'POST',
            f'/api/backups/{urllib.parse.quote(expired_bid, safe="")}/restore',
            {},
            cookie=op_cookie,
        )
        self.assertEqual(st_expired, 403)

        # operator 访问备份列表或不存在的备份仍为 403；admin 恢复超时备份为 200
        self.assertEqual(self.call('GET', '/api/backups', cookie=op_cookie)[0], 403)
        self.assertEqual(self.call('POST', '/api/backups/not-exist/restore', {}, cookie=op_cookie)[0], 403)
        self.assertEqual(
            self.call('POST', f'/api/backups/{urllib.parse.quote(expired_bid, safe="")}/restore', {}, cookie=admin_cookie)[0],
            200,
        )

    # ---------------- §1.6 Scoped Replace Import & Coverage Metadata ----------------

    def test_s1_6_replace_scope_import_and_scope_coverage(self):
        admin_cookie = self.login('root')
        SALES_TBL = urllib.parse.quote('销量表')
        PROMO_TBL = urllib.parse.quote('大促表')
        LADDER_TBL = urllib.parse.quote('档位阶梯')
        TIME_TBL = urllib.parse.quote('时间匹配')

        # 预置多国家 × 多产业销量数据：(SA, 手机), (SA, 平板), (DE, 手机)
        S.App.store.write_rows('销量表', [
            {'周': '2026W48', '国家': 'SA', '产业': '平板', '品牌': 'HUAWEI', '型号': "MatePad 11.5'", '配置1': '8+256GB', '销量': '80', '来源': '模拟'},
            {'周': '2026W48', '国家': 'DE', '产业': '手机', '品牌': 'SAMSUNG', '型号': 'Galaxy S25', '配置1': '12+256GB', '销量': '300', '来源': '模拟'},
        ], reason='预置多国多产业销量')
        S.App.store.write_rows('大促表', [
            {'国家': 'DE', '促销名': 'Black Friday DE', '开始': '2026-11-25', '结束': '2026-11-29', '关联平台': 'Amazon'},
        ], reason='预置德国大促')

        # 1) (国家, 产业) 双列作用域表：仅上传 (SA, 手机) 新周销量
        sa_phone_csv = _csv_bytes(
            T.TABLES['销量表']['columns'],
            [{
                '行ID': '', '周': '2026W47', '国家': 'SA', '产业': '手机',
                '品牌': 'HUAWEI', '型号': 'Mate 70', '配置1': '12+512GB',
                '配置2': '', '配置3': '', '配置4': '', '销量': '260', '来源': '模拟',
            }],
        )
        st_dr, dr_body, _ = self.call(
            'POST', f'/api/tables/{SALES_TBL}/import?mode=replace_scope&dryRun=1', sa_phone_csv, cookie=admin_cookie,
        )
        self.assertEqual(st_dr, 200, dr_body)
        self.assertEqual(dr_body['scopeCoverage'], {
            'hasScopeCols': True,
            'fileCountries': ['SA'],
            'untouchedCountriesCount': 1,
            'fileIndustries': ['手机'],
            'untouchedIndustriesCount': 1,
        })

        st_imp, imp_body, _ = self.call(
            'POST', f'/api/tables/{SALES_TBL}/import?mode=replace_scope', sa_phone_csv, cookie=admin_cookie,
        )
        self.assertEqual(st_imp, 200, imp_body)
        self.assertEqual(imp_body['deleted'], 1)
        self.assertEqual(imp_body['scopeCoverage']['untouchedCountriesCount'], 1)
        sales_rows = S.App.store.tables['销量表']
        self.assertEqual(len(sales_rows), 3)
        self.assertTrue(any(r['国家'] == 'SA' and r['产业'] == '手机' and r['型号'] == 'Mate 70' and r['销量'] == '260' for r in sales_rows))
        self.assertFalse(any(r['国家'] == 'SA' and r['产业'] == '手机' and r['型号'] == 'Pura 80' for r in sales_rows))
        self.assertTrue(any(r['国家'] == 'SA' and r['产业'] == '平板' and r['销量'] == '80' for r in sales_rows))
        self.assertTrue(any(r['国家'] == 'DE' and r['产业'] == '手机' and r['销量'] == '300' for r in sales_rows))

        # 2) 仅国家列作用域表（大促表）：替换 SA 不动 DE
        sa_promo_csv = _csv_bytes(
            T.TABLES['大促表']['columns'],
            [{'行ID': '', '国家': 'SA', '促销名': '沙特年终盛典', '开始': '2026-12-10', '结束': '2026-12-20', '关联平台': 'Noon'}],
        )
        st_pr, pr_body, _ = self.call(
            'POST', f'/api/tables/{PROMO_TBL}/import?mode=replace_scope', sa_promo_csv, cookie=admin_cookie,
        )
        self.assertEqual(st_pr, 200, pr_body)
        self.assertEqual(pr_body['scopeCoverage']['fileCountries'], ['SA'])
        self.assertEqual(pr_body['scopeCoverage']['untouchedCountriesCount'], 1)
        promo_rows = S.App.store.tables['大促表']
        self.assertEqual({(r['国家'], r['促销名']) for r in promo_rows}, {('SA', '沙特年终盛典'), ('DE', 'Black Friday DE')})

        # 3) 仅产业列作用域表（档位阶梯）：替换 平板 不动 手机
        pad_ladder_csv = _csv_bytes(
            T.TABLES['档位阶梯']['columns'],
            [{'行ID': '', '产业': '平板', '档位': '<200 / 200-500 / 500+', '分界点(美元)': '200 / 500'}],
        )
        st_ld, ld_body, _ = self.call(
            'POST', f'/api/tables/{LADDER_TBL}/import?mode=replace_scope', pad_ladder_csv, cookie=admin_cookie,
        )
        self.assertEqual(st_ld, 200, ld_body)
        self.assertEqual(ld_body['scopeCoverage']['fileIndustries'], ['平板'])
        self.assertEqual(ld_body['scopeCoverage']['untouchedIndustriesCount'], 1)
        self.assertEqual({r['产业'] for r in S.App.store.tables['档位阶梯']}, {'手机', '平板'})

        # 4) 无国家/产业列的表（时间匹配）：返回 scopeCoverage.hasScopeCols=False 且拒绝 replace_scope（400）
        time_csv = _csv_bytes(
            T.TABLES['时间匹配']['columns'],
            [{'行ID': '', '周': '2026W46', '起始日(周一)': '2026-11-09', '结束日(周日)': '2026-11-15', '月': '202611', '季': '2026Q4'}],
        )
        st_tm, tm_body, _ = self.call(
            'POST', f'/api/tables/{TIME_TBL}/import?mode=replace_scope', time_csv, cookie=admin_cookie,
        )
        self.assertEqual(st_tm, 400, tm_body)
        self.assertFalse(tm_body['scopeCoverage']['hasScopeCols'])

    # ---------------- §2.1 Referential Integrity on replace & Pre-Launch 产品树 SKU ----------------

    def test_s2_1_referential_integrity_on_replace_and_prelaunch_tree_skus(self):
        admin_cookie = self.login('root')
        COUNTRY_TBL = urllib.parse.quote('国家默认平台')
        TREE_TBL = urllib.parse.quote('产品树')
        BENCH_TBL = urllib.parse.quote('对标表')
        PRES_TBL = urllib.parse.quote('国家产业默认呈现')

        # 1) mode=replace 导入 国家默认平台 漏掉仍有价格行的 DE -> 409 拦截
        only_sa_csv = _csv_bytes(
            T.TABLES['国家默认平台']['columns'],
            [{'行ID': 'C0000001', '国家编码': 'SA', '国家名': '沙特', '默认平台': 'Amazon'}],
        )
        st_c, c_err, _ = self.call(
            'POST', f'/api/tables/{COUNTRY_TBL}/import?mode=replace', only_sa_csv, cookie=admin_cookie,
        )
        self.assertEqual(st_c, 409, c_err)
        self.assertIn('DE', c_err['error'])

        # 2) mode=replace 与 mode=replace_scope 导入 产品树 漏掉在用型号 HUAWEI Pura 80 -> 409 拦截
        incomplete_tree = [r for r in S.App.store.tables['产品树'] if r['型号'] != 'Pura 80']
        tree_csv = _csv_bytes(T.TABLES['产品树']['columns'], incomplete_tree)
        for m_mode in ('replace', 'replace_scope'):
            st_t, t_err, _ = self.call(
                'POST', f'/api/tables/{TREE_TBL}/import?mode={m_mode}', tree_csv, cookie=admin_cookie,
            )
            self.assertEqual(st_t, 409, t_err)
            self.assertIn('HUAWEI Pura 80', t_err['error'])

        # 3) 在 产品树 预登记尚未上市（0 价格行）的新品 HUAWEI Mate 80 RS 16+1TB，
        #    允许在 对标表（DE）与 国家产业默认呈现（DE）预先配置；完全不存在的幽灵型号仍严格拒绝
        st_add_tree, _, _ = self.call(
            'POST',
            f'/api/tables/{TREE_TBL}/rows',
            {'upserts': [{
                '产业': '手机', '品牌': 'HUAWEI', '型号': 'Mate 80 RS', '系列': 'Mate',
                '传播名': 'HUAWEI Mate 80 RS', '配置1': '16+1TB',
            }]},
            cookie=admin_cookie,
        )
        self.assertEqual(st_add_tree, 200)

        st_bench_ok, bench_ok, _ = self.call(
            'POST',
            f'/api/tables/{BENCH_TBL}/rows',
            {'upserts': [{
                '国家': 'DE', '主品牌': 'HUAWEI', '主型号': 'Mate 80 RS', '主配置1': '16+1TB',
                '对标次序': '1', '竞品品牌': 'SAMSUNG', '竞品型号': 'Galaxy S25', '竞品配置1': '12+256GB',
            }]},
            cookie=admin_cookie,
        )
        self.assertEqual(st_bench_ok, 200, bench_ok)

        st_pres_ok, pres_ok, _ = self.call(
            'POST',
            f'/api/tables/{PRES_TBL}/rows',
            {'upserts': [{
                '国家编码': 'DE', '产业': '手机', '组序': '1',
                '主品牌': 'HUAWEI', '主型号': 'Mate 80 RS', '主配置1': '16+1TB', '备注': '上市前预配',
            }]},
            cookie=admin_cookie,
        )
        self.assertEqual(st_pres_ok, 200, pres_ok)

        # 未在产品树且无该国价格的型号/配置仍被拒绝
        st_pres_bad, pres_bad, _ = self.call(
            'POST',
            f'/api/tables/{PRES_TBL}/rows',
            {'upserts': [{
                '国家编码': 'DE', '产业': '手机', '组序': '2',
                '主品牌': 'HUAWEI', '主型号': 'Mate 80 RS', '主配置1': '24+2TB',
            }]},
            cookie=admin_cookie,
        )
        self.assertEqual(st_pres_bad, 400, pres_bad)

    # ---------------- §2.3 Recrawl Task Re-open & In-Place Price Edit Auto-Resolve ----------------

    def test_s2_3_recrawl_reopen_on_natural_key_and_autoresolve_on_inplace_edit(self):
        admin_cookie = self.login('root')
        RECRAWL_TBL = urllib.parse.quote('补采任务')
        RAW_TBL = urllib.parse.quote('价格主表')

        # 初始 R0000001 为 SA / 手机 / HUAWEI / Pura 80 / 12+256GB / Amazon / 2026W46
        r1 = dict(S.App.store.tables['补采任务'][0])
        self.assertEqual(r1['行ID'], 'R0000001')
        S.App.store.write_rows('补采任务', [{**r1, '状态': '已取消', '关联行ID': 'P0000001'}], reason='置为已取消')
        self.assertEqual(S.App.store.tables['补采任务'][0]['状态'], '已取消')

        # 1) 不带 行ID 按自然键重新发起补采任务：自动复用 R0000001 并重开为 待补采、清空旧 关联行ID，不抛 400 撞键
        reopen_payload = {
            '创建时间': '2026-12-13 11:30:00',
            '国家编码': 'SA',
            '国家名': '沙特',
            '产业': '手机',
            '品牌': 'HUAWEI',
            '型号': 'Pura 80',
            '配置1': '12+256GB',
            '平台': 'Amazon',
            '周': '2026W46',
            '原因': '核查发现原链接实价需重采',
            '状态': '待补采',
        }
        st_ro, ro_body, _ = self.call(
            'POST', f'/api/tables/{RECRAWL_TBL}/rows', {'upserts': [reopen_payload]}, cookie=admin_cookie,
        )
        self.assertEqual(st_ro, 200, ro_body)
        self.assertEqual(len(S.App.store.tables['补采任务']), 1)
        reopened = S.App.store.tables['补采任务'][0]
        self.assertEqual(reopened['行ID'], 'R0000001')
        self.assertEqual(reopened['状态'], '待补采')
        self.assertEqual(reopened['原因'], '核查发现原链接实价需重采')
        self.assertEqual(reopened['创建时间'], '2026-12-13 11:30:00')
        self.assertEqual(reopened['关联行ID'], '')

        # 2) 原地编辑表内已有 2026W46 Pura 80 价格行为有效正数新价格（> 0）：自动将 R0000001 置为 已补录 并绑定行ID
        existing_p = next(
            r for r in S.App.store.tables['价格主表']
            if r['国家编码'] == 'SA' and r['型号'] == 'Pura 80' and r['配置1'] == '12+256GB' and r['周'] == '2026W46'
        )
        st_pe, pe_body, _ = self.call(
            'POST',
            f'/api/tables/{RAW_TBL}/rows',
            {'upserts': [{'行ID': existing_p['行ID'], '平台成交价': '2888'}], 'patch': True, 'reason': '原地修复异常价'},
            cookie=admin_cookie,
        )
        self.assertEqual(st_pe, 200, pe_body)
        resolved = S.App.store.tables['补采任务'][0]
        self.assertEqual(resolved['状态'], '已补录')
        self.assertEqual(resolved['关联行ID'], existing_p['行ID'])

    # ---------------- §2.4 restore also_publish, Tier Label Sync & Password != Username ----------------

    def test_s2_4_restore_respects_also_publish_tier_bounds_labels_and_password_username_rule(self):
        admin_cookie = self.login('root')
        viewer_cookie = self.login('guest_v')
        PROMO_TBL = urllib.parse.quote('大促表')

        # 1) restore_backup 严格遵循 also_publish：also_publish=False 绝不自动刷新正式发布看板
        st_w, w_out, _ = self.call(
            'POST',
            f'/api/tables/{PROMO_TBL}/rows',
            {'upserts': [{'国家': 'SA', '促销名': '限时闪促', '开始': '2026-12-15', '结束': '2026-12-18', '关联平台': ''}]},
            cookie=admin_cookie,
        )
        self.assertEqual(st_w, 200)
        bid = w_out['backupId']
        _, v_pack1, _ = self.call('GET', '/api/pack', cookie=viewer_cookie)
        self.assertIn('限时闪促', json.dumps(v_pack1['dims']['promo'], ensure_ascii=False))

        st_r_false, r_false, _ = self.call(
            'POST',
            f'/api/backups/{urllib.parse.quote(bid, safe="")}/restore',
            {'alsoPublish': False},
            cookie=admin_cookie,
        )
        self.assertEqual(st_r_false, 200, r_false)
        self.assertFalse(r_false['alsoPublished'])
        self.assertTrue(r_false['hasUnpublishedChanges'])
        # 正式发布层仍保持未回退前的 限时闪促，直到显式发布或传 alsoPublish=True
        _, v_pack2, _ = self.call('GET', '/api/pack', cookie=viewer_cookie)
        self.assertIn('限时闪促', json.dumps(v_pack2['dims']['promo'], ensure_ascii=False))

        # 再用 alsoPublish=True 恢复 bid（从当前状态先把限时闪促写回再带 alsoPublish=True 撤销）
        self.call('POST', f'/api/backups/{urllib.parse.quote(r_false["preRestoreBackupId"], safe="")}/restore', {'alsoPublish': True}, cookie=admin_cookie)
        st_r_true, r_true, _ = self.call(
            'POST',
            f'/api/backups/{urllib.parse.quote(bid, safe="")}/restore',
            {'alsoPublish': True},
            cookie=admin_cookie,
        )
        self.assertEqual(st_r_true, 200, r_true)
        self.assertTrue(r_true['alsoPublished'])
        self.assertFalse(r_true['hasUnpublishedChanges'])
        _, v_pack3, _ = self.call('GET', '/api/pack', cookie=viewer_cookie)
        self.assertNotIn('限时闪促', json.dumps(v_pack3['dims']['promo'], ensure_ascii=False))

        # 2) 档位阶梯修改 分界点(美元) 但 档位 仍为旧纯数值区间文本时，label 自动跟随新 bounds 生成，绝不自相矛盾
        parsed_ladders = pack_builder.parse_ladders([{
            '产业': '手机',
            '档位': '<200 / 200-400 / 400-600 / >=1000',
            '分界点(美元)': '250 / 450 / 1100',
        }], [])
        dim_tier = pack_builder.build_dim_tier(parsed_ladders)
        self.assertEqual(dim_tier['bounds']['phone'], [250.0, 450.0, 1100.0])
        codes = dim_tier['ladders']['phone']
        labels = [dim_tier['labels']['phone'][c] for c in codes]
        self.assertEqual(labels[0], '入门 · <$250')
        self.assertEqual(labels[1], '$250–$450')
        self.assertEqual(labels[2], '$450–$1,100')
        self.assertEqual(labels[3], '旗舰 · ≥$1,100')

        # 3) 修改密码拒绝 new_password == username
        op_cookie = self.login('editor')
        st_pw, pw_err, _ = self.call(
            'POST',
            '/api/auth/change-password',
            {'oldPassword': 'Password123!', 'newPassword': 'editor'},
            cookie=op_cookie,
        )
        self.assertEqual(st_pw, 400, pw_err)
        self.assertIn('新密码不能与账号名相同', pw_err['error'])

    # ---------------- §5.6 datatool Auth & /api/pack Guard ----------------

    def test_s5_6_datatool_rejects_viewer_login_and_pack_access(self):
        self._start_server(app_mode='datatool')

        # 1) viewer 登录 datatool 被 403 拒绝，不返回 Set-Cookie，且不残留有效会话
        st_v, v_body, v_hdrs = self.call(
            'POST', '/api/auth/login', {'username': 'guest_v', 'password': 'Password123!'},
        )
        self.assertEqual(st_v, 403, v_body)
        self.assertIn('数据配置与处理工具仅限管理员或数据维护账号登录', v_body['error'])
        self.assertFalse(v_hdrs.get('Set-Cookie') or v_hdrs.get('set-cookie'))
        self.assertEqual(len(S.App.auth.sessions), 0)

        # 2) 即便持有历史已存在的 viewer 会话 Cookie，访问 datatool 的 GET /api/pack 也返回 403
        raw_tok, _ = S.App.auth.login('guest_v', 'Password123!', ip='127.0.0.1')
        forged_cookie = A.set_cookie(raw_tok, port=self.port).split(';', 1)[0]
        st_pack_v, pack_v_err, _ = self.call('GET', '/api/pack', cookie=forged_cookie)
        self.assertEqual(st_pack_v, 403, pack_v_err)

        # 3) operator 与 admin 正常登录 datatool（200）且正常读取 GET /api/pack（200）
        op_cookie = self.login('editor')
        admin_cookie = self.login('root')
        self.assertEqual(self.call('GET', '/api/pack', cookie=op_cookie)[0], 200)
        self.assertEqual(self.call('GET', '/api/pack', cookie=admin_cookie)[0], 200)


if __name__ == '__main__':
    unittest.main()
