#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""静态模式内置数据（GitHub Pages 没有服务器）：server/data/tables/ 的系统表 → src/data/ 内置文件。
打包规则与服务器同一份（server/pack_builder.py），所以静态版与服务器版看到的是同一份数据。

产出（全部覆盖写）：
  dim_region / dim_product / dim_channel / dim_time / dim_fx / dim_promo / dim_benchmark / dim_tier / dim_brandOrder / dim_default_presentation .json
  fact_pack_gzip.b64.txt         事实列式包（与服务器包 factPackB64 相同）
  sales_prevgen_gzip.b64.txt     销量（列式）+ 上一代映射
  tables_static_gzip.b64.txt     管理台只读查看用的原表行（产品树 / 对标 / 大促 / 链接运营 / 国家默认平台 /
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
from tables import COLUMN_ALIASES, TABLES, read_table  # noqa: E402

STATIC_TABLES = ('产品树', '对标表', '大促表', '链接运营表', '国家默认平台', '国家产业默认呈现', '对比品牌配置', '档位阶梯', '时间匹配')
DIM_FILENAMES = {'defaultPresentation': 'dim_default_presentation.json'}


def load_table_from_dir(tables_dir, table):
    path = os.path.join(tables_dir, f'{table}.csv')
    if not os.path.exists(path):
        return []
    _, rows = read_table(path)
    schema = list(TABLES[table]['columns'])
    rename = {old: new for new, olds in COLUMN_ALIASES.items() for old in olds}
    out = []
    for row in rows:
        r = {c: '' for c in schema}
        for k, v in row.items():
            r[rename.get(k, k)] = v
        out.append(r)
    return out


def gz_b64(obj):
    raw = json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return base64.b64encode(gzip.compress(raw, compresslevel=9, mtime=0)).decode('ascii')


def write(path, text):
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
        f.write(text)
    os.replace(tmp, path)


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
    raw_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'server', 'data', 'tables')
    tables_dir = os.path.normpath(raw_dir)
    if os.path.isdir(os.path.join(tables_dir, 'tables')) and not os.path.exists(os.path.join(tables_dir, '价格主表.csv')):
        tables_dir = os.path.join(tables_dir, 'tables')
    t0 = time.time()
    tables = {t: load_table_from_dir(tables_dir, t) for t in TABLES}
    if not tables['价格主表']:
        sys.exit(f'{tables_dir} 下没有价格主表')
    pack = pack_builder.PackBuilder().build(tables)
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
