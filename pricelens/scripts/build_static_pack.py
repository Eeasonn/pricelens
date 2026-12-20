#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""静态模式内置数据（GitHub Pages 没有服务器）：server/data/dashboard/tables/ 的已发布表 → src/data/ 内置文件。
打包规则与服务器同一份（server/pack_builder.py），所以静态版与服务器版看到的是同一份数据。

产出（全部覆盖写）：
  dim_region / dim_product / dim_channel / dim_time / dim_fx / dim_promo / dim_benchmark / dim_tier / dim_brandOrder / dim_default_presentation .json
  fact_pack_gzip.b64.txt         事实列式包（与服务器包 factPackB64 相同）
  sales_prevgen_gzip.b64.txt     销量（列式）+ 上一代映射
  tables_static_gzip.b64.txt     管理台只读查看用的原表行（产品树 / 对标 / 大促 / 国家默认平台 /
                                 国家产业默认呈现 / 对比品牌配置 / 档位阶梯 / 时间匹配；前端按需 import，不进首屏）
  meta.json                      生成时间（带时区）、tablesVersion、来源提交与 PackBuilder meta 全量
用法：python3 -X utf8 scripts/build_static_pack.py [表目录]
"""
import base64
from datetime import datetime
import gzip
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, 'server'))

import pack_builder  # noqa: E402
from tables import DASHBOARD_PRICE_TABLE, TABLES, _unlink_quiet, load_table, replace_file_atomic, write_tmp  # noqa: E402

STATIC_TABLES = ('产品树', '对标表', '大促表', '国家默认平台', '国家产业默认呈现', '对比品牌配置', '档位阶梯', '时间匹配')
DIM_FILENAMES = {'defaultPresentation': 'dim_default_presentation.json'}


def load_table_from_dir(tables_dir, table):
    _, rows = load_table(None, table, tables_dir=tables_dir)
    return rows


def gz_b64(obj):
    raw = json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return base64.b64encode(gzip.compress(raw, compresslevel=9, mtime=0)).decode('ascii')


def write(path, text):
    os.makedirs(os.path.dirname(os.path.abspath(path)) or '.', exist_ok=True)
    tmp = write_tmp(path, text.encode('utf-8'), fsync=False)
    try:
        replace_file_atomic(tmp, path)
    except BaseException:
        _unlink_quiet(tmp)
        raise


def git_head():
    try:
        res = subprocess.run(
            ['git', 'rev-parse', 'HEAD'],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=True,
        )
        return res.stdout.strip() or None
    except Exception:
        return None


def main():
    # 公开版仅装配已发布的十张表。任一缺失都停止，不回退到工作层。
    tables_dir = os.path.normpath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(
        ROOT, 'server', 'data', 'dashboard', 'tables')
    if os.path.isdir(os.path.join(tables_dir, 'tables')):
        tables_dir = os.path.join(tables_dir, 'tables')
    public = (*STATIC_TABLES, '销量表', DASHBOARD_PRICE_TABLE)
    missing = [name for name in public if not os.path.isfile(os.path.join(tables_dir, f'{name}.csv'))]
    if missing:
        sys.exit('缺少已发布的看板表，不能生成公开包：' + '、'.join(missing))
    t0 = time.time()
    tables = {t: (load_table_from_dir(tables_dir, t) if t in public else []) for t in TABLES}
    tables[DASHBOARD_PRICE_TABLE] = load_table_from_dir(tables_dir, DASHBOARD_PRICE_TABLE)
    if not tables.get(DASHBOARD_PRICE_TABLE):
        sys.exit(f'{tables_dir} 下没有有效看板价格')
    pack = pack_builder.PackBuilder().build(tables, dashboard_mode=True)
    out = os.path.join(ROOT, 'src', 'data')
    for name, value in pack['dims'].items():
        fname = DIM_FILENAMES.get(name, f'dim_{name}.json')
        write(os.path.join(out, fname), json.dumps(value, ensure_ascii=False, separators=(',', ':')))
    write(os.path.join(out, 'fact_pack_gzip.b64.txt'), pack['factPackB64'] + '\n')
    write(os.path.join(out, 'sales_prevgen_gzip.b64.txt'),
          gz_b64({'tablesVersion': pack['tablesVersion'], 'sales': pack_builder.columnar_sales(pack['sales']), 'prevGen': pack['prevGen']}) + '\n')
    static_tables = {t: {'columns': TABLES[t]['columns'], 'rows': [[r.get(c, '') for c in TABLES[t]['columns']] for r in tables[t]]}
                     for t in STATIC_TABLES}
    write(os.path.join(out, 'tables_static_gzip.b64.txt'),
          gz_b64({'tablesVersion': pack['tablesVersion'], 'counts': pack['meta']['counts'], 'tables': static_tables}) + '\n')
    meta_doc = {
        'generatedAt': datetime.now().astimezone().isoformat(timespec='seconds'),
        'tablesVersion': pack['tablesVersion'],
        'gitHead': git_head(),
        'meta': pack['meta'],
    }
    write(os.path.join(out, 'meta.json'), json.dumps(meta_doc, ensure_ascii=False, indent=2) + '\n')
    sizes = {n: os.path.getsize(os.path.join(out, n)) for n in sorted(os.listdir(out))
             if n.startswith(('dim_', 'fact_pack', 'sales_prevgen', 'tables_static')) or n == 'meta.json'}
    print(f'内置数据已生成（{time.time() - t0:.1f}s，tablesVersion={pack["tablesVersion"]}）')
    for n, s in sizes.items():
        print(f'  {n:32s} {s / 1024:9.1f} KB')


if __name__ == '__main__':
    main()
