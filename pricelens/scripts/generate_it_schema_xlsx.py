#!/usr/bin/env python3
"""生成 PriceAgent 1.0 · 数据表结构方案（IT 交接版）Excel 工作簿。

严格从 pricelens/server/tables.py (DASHBOARD_TABLES) 与 pricelens/server/storage.py (MYSQL_DASHBOARD_TABLE_MAP)
实时读取 10 张洁净看板表定义，确保：
- 零采集版本字段（不含 版本 / 版本说明 / 采信 / 颜色 / 店铺）；
- 对齐全量 6 大产业（手机 / 平板 / 穿戴 / 音频 / IoT / PC）与 中国区京东（CN / 中国 / CNY / 京东）；
- 对齐前端配置扁平化口径：穿戴拼入 `配置1..4 / 网络制式 / 材质`，平板拼入 `配置1..4 / 网络制式`，其余产业拼入 `配置1..4`；
- 附完整 MySQL 8.0+ 可执行 DDL。
"""
import argparse
import os
import sys
from datetime import date

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

HERE = os.path.dirname(os.path.abspath(__file__))
PRICELENS_ROOT = os.path.abspath(os.path.join(HERE, '..'))
REPO_ROOT = os.path.abspath(os.path.join(PRICELENS_ROOT, '..'))
SERVER_DIR = os.path.join(PRICELENS_ROOT, 'server')
if SERVER_DIR not in sys.path:
    sys.path.insert(0, SERVER_DIR)

import storage as S  # noqa: E402
import tables as T  # noqa: E402

FORBIDDEN_DASH_COLS = frozenset({'版本', '版本说明', '采信', '颜色', '店铺'})

TABLE_META = {
    '看板价格表': ('事实层', '周度唯一有效价格事实（上游多候选清洗采信收敛为 1 组 1 价；无版本/无采信/无颜色/无店铺）'),
    '销量表': ('事实层', '周×国家×产业×型号×配置1~4 周度销量事实（预留量价联动）'),
    '产品树': ('基础维表', '产业×品牌×系列×型号×配置1~4 产品主数据、传播名与上一代映射'),
    '时间匹配': ('基础维表', 'ISO 周历维表，锚定周一至周日及周三归属月、自然季'),
    '国家默认平台': ('基础维表', '国家编码、中文国家名及默认电渠平台（含 CN / 中国 / 京东）'),
    '档位阶梯': ('规则配置', '各产业美元价格档位标签与分界点配置'),
    '对标表': ('业务配置', '我司型号配置与竞品对标顺位关系（穿戴基配置自动兼容 40mm / LTE 等末层）'),
    '对比品牌配置': ('业务配置', '国家×产业竞品对比品牌展示顺位（国家留空表示跨国产业默认兜底）'),
    '国家产业默认呈现': ('业务配置', '各国各产业看板首屏默认产品组顺序与主推型号配置'),
    '大促表': ('业务配置', '各国电商大促/节庆档期与关联平台（图表背景区间标注）'),
}

FIELD_DESC = {
    '行ID': '系统分配主键（固定前缀 + 7 位数字，递增不复用）',
    '周': 'ISO 周次 YYYYWW（如 2026W48），关联 时间匹配.周',
    '采集日期': '当周最终生效价格的采集日期 YYYY-MM-DD（用于看板浮窗溯源展示）',
    '国家编码': 'ISO 两位大写国家编码（如 CN、AE、RU、DE）；配置表留空表示跨国默认',
    '国家': 'ISO 两位大写国家编码（关联 国家默认平台.国家编码）',
    '国家名': '中文国家展示名称（如 中国、阿联酋、德国）',
    '区域': '区域枚举（6 项）：中国区 / 中东非 / 拉美 / 欧洲 / 亚太 / 欧亚',
    '币种': 'ISO 三位大写币种代码（如 CNY、AED、EUR、USD；RMB/人民币 自动归一为 CNY）',
    '汇率(本币/美元)': '1 美元折合本币汇率（正数，如 CNY≈7.20）',
    '产业': '全量 6 大产业枚举：手机 / 平板 / 穿戴 / 音频 / IoT / PC（前端按国家实际有数自动开放，不再限制 IoT/PC）',
    '品牌': '标准化大写品牌名（如 HUAWEI / APPLE / SAMSUNG / XIAOMI / HONOR）',
    '型号': '标准化产品型号原名（平板含尺寸如 MatePad Pro 2025 13.2\'），关联 产品树.型号',
    '配置1': '主配置：手机/平板为 RAM+ROM（如 12+512GB）；穿戴为表盘尺寸（如 46mm）；音频为版本形态（标准版/降噪版）',
    '配置2': '副配置：平板屏幕属性（柔光屏 / 纳米玻璃）等；无则留空',
    '配置3': '扩展配置 3（明确第 3 维硬件/套装档位；无则留空）',
    '配置4': '扩展配置 4（预留第 4 维核心配置；无则留空）',
    '网络制式': '平板：WiFi / 蜂窝（拼入配置末层）；穿戴：LTE / 蓝牙（拼入配置末层，如 46mm / LTE）',
    '材质': '穿戴表壳/表带材质（钛金属 / 铝合金 / 不锈钢 / 陶瓷 / 真皮 / 氟橡胶 / 聚合物等；拼入穿戴配置末层）',
    '平台': '电商渠道标准名（如 京东 / Amazon / Noon / DNS / MediaMarkt）',
    '平台成交价': '当周最终生效本币成交价（正数）',
    '平台划线价': '当周本币划线价 / 建议零售价（正数或留空）',
    '折扣率': '实际折扣率小数（如 0.12 表示 12% 折扣）',
    '平台成交价(美元)': '折算美元成交价（本币 / 汇率）',
    '平台划线价(美元)': '折算美元划线价（本币 / 汇率）',
    '是否套装': '枚举：是 / 否（含配件/多件组合套装标「是」）',
    '分期': '分期免息政策原文（前端产品浮窗展示）',
    '促销权益': '满减/赠品/国补等促销权益原文（前端产品浮窗展示）',
    '链接': '商品详情页标准 URL（http:// 或 https://）',
    '截图': '采集截图留档文件名或相对路径',
    '销量': '周度销量数值（正数）',
    '来源': '销量数据口径或来源说明',
    '系列': '产品归属系列名称（如 Mate / Pura / MatePad / Watch GT / FreeBuds）',
    '传播名': '前端展示传播简称（留空则默认取型号）',
    '上一代产品': '上一代同定位产品型号（用于一键带出上一代走势）',
    '起始日(周一)': '该 ISO 周的周一日期 YYYY-MM-DD',
    '结束日(周日)': '该 ISO 周的周日日期 YYYY-MM-DD',
    '月': '该周周三归属自然月 YYYY-MM',
    '季': '该周周三归属自然季度 YYYYQ1~Q4',
    '默认平台': '该国家默认首选电渠平台（如 CN → 京东）',
    '档位': '美元价格档位标签列表（逗号分隔）',
    '分界点(美元)': '与档位对应的美元分界阈值列表（逗号分隔）',
    '主品牌': '我司主分析品牌（如 HUAWEI）',
    '主型号': '我司主分析产品型号',
    '主配置1': '我司主分析产品配置1（穿戴填基配置如 40mm 即可兼容末层 40mm / LTE）',
    '主配置2': '我司主分析产品配置2',
    '主配置3': '我司主分析产品配置3',
    '主配置4': '我司主分析产品配置4',
    '对标次序': '同主产品下竞品对标顺位（正整数 1, 2, 3...）',
    '竞品品牌': '对标竞品品牌名',
    '竞品型号': '对标竞品型号名',
    '竞品配置1': '对标竞品配置1',
    '竞品配置2': '对标竞品配置2',
    '竞品配置3': '对标竞品配置3',
    '竞品配置4': '对标竞品配置4',
    '排序': '竞品对比品牌展示顺位（正整数升序）',
    '组序': '看板默认呈现产品组顺位（正整数升序）',
    '备注': '业务辅助说明（选填）',
    '促销名': '大促或节庆名称（如 双11 / 618 / 黑五）',
    '开始': '大促开始日期 YYYY-MM-DD',
    '结束': '大促结束日期 YYYY-MM-DD（须 ≥ 开始日期）',
    '关联平台': '适用平台列表（留空表示全平台通用）',
}

TABLE_ORDER = [
    '看板价格表',
    '销量表',
    '产品树',
    '时间匹配',
    '国家默认平台',
    '档位阶梯',
    '对标表',
    '对比品牌配置',
    '国家产业默认呈现',
    '大促表',
]


def _build_ddl(table_zh: str) -> str:
    spec = S.MYSQL_DASHBOARD_TABLE_MAP[table_zh]
    tname = spec['table']
    col_lines = [
        '  `row_order` BIGINT NOT NULL,',
        '  `row_id` VARCHAR(32) NOT NULL,',
    ]
    for _zh, sql_col, sql_type in spec['columns']:
        if sql_col == 'row_id':
            continue
        col_lines.append(f'  `{sql_col}` {sql_type} NULL,')
    if spec.get('has_unit_key'):
        col_lines.append('  `unit_key` CHAR(40) NOT NULL COMMENT \'12列自然唯一键SHA1，保障看板层1组1价\',')
    col_lines.append('  PRIMARY KEY (`row_id`),')
    for idx in spec.get('indexes', []):
        col_lines.append(f'  {idx},')
    col_lines[-1] = col_lines[-1].rstrip(',')
    body = '\n'.join(col_lines)
    return (
        f'CREATE TABLE IF NOT EXISTS `{tname}` (\n'
        f'{body}\n'
        f') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci '
        f'COMMENT=\'PriceAgent 1.0 看板洁净层 · {table_zh}\';'
    )


def generate_xlsx(out_path: str) -> None:
    # 强断言：看板 10 表绝不含采集版本 / 颜色 / 店铺字段
    for tname, meta in T.DASHBOARD_TABLES.items():
        bad = FORBIDDEN_DASH_COLS.intersection(meta['columns'])
        if bad:
            raise AssertionError(f'看板表 {tname} 意外包含禁止字段：{sorted(bad)}')

    wb = openpyxl.Workbook()
    font_title = Font(name='Microsoft YaHei', size=14, bold=True, color='9A3A3A')
    font_sec = Font(name='Microsoft YaHei', size=11, bold=True, color='1A1A1A')
    font_th = Font(name='Microsoft YaHei', size=10, bold=True, color='FFFFFF')
    font_td = Font(name='Microsoft YaHei', size=10, color='1A1A1A')
    font_td_bold = Font(name='Microsoft YaHei', size=10, bold=True, color='1A1A1A')
    font_code = Font(name='Consolas', size=9.5, color='1A1A1A')

    fill_th = PatternFill('solid', fgColor='1A1A1A')
    fill_sub = PatternFill('solid', fgColor='F5F5F5')
    thin = Side(style='thin', color='D9D9D9')
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    align_l = Alignment(horizontal='left', vertical='center', wrap_text=True)
    align_c = Alignment(horizontal='center', vertical='center', wrap_text=True)

    # Sheet 1: 交付说明与变更摘要
    ws0 = wb.active
    ws0.title = '交付说明与变更摘要'
    ws0.views.sheetView[0].showGridLines = True
    summary_rows = [
        ('PriceAgent 1.0 · 数据表结构方案（IT 交接版）', ''),
        ('交付日期', date.today().isoformat()),
        ('面向受众', '内部 IT 数据工程 / 后端研发 / DBA / 数仓团队'),
        ('交付表范围', '10 张面向看板与 IT 消费的标准洁净表（CSV / MySQL 8.0+ 双模同构）'),
        ('核心口径 1 · 无采集版本信息', '看板价格表（pl_dashboard_price，28 列）完全剥离「版本」「版本说明」「采信」「颜色」「店铺」5 列，由上游数据清洗与采信工具收敛为 1 组 1 价后再发布。'),
        ('核心口径 2 · 全量 6 大产业', '全面开放 手机 / 平板 / 穿戴 / 音频 / IoT / PC 6 大产业；各国按实际数据覆盖自动启用或置灰，不再人为限制 IoT 与 PC。'),
        ('核心口径 3 · 中国区京东支持', '区域枚举含「中国区」；CN 自动映射为 国家名=中国、区域=中国区、币种=CNY（自动归一 RMB/人民币/¥）、默认平台=京东。'),
        ('核心口径 4 · 穿戴与平板筛选层级', '原始 color_size 仅拆解到 配置1~4 / 网络制式 / 材质；看板前端：平板末层=配置1~4（如 12+512GB / 柔光屏）、次级=网络制式（WiFi/蜂窝）；穿戴末层自动拼入网络制式（如 46mm / LTE、40mm / 蓝牙）、次级仅保留材质。'),
        ('核心口径 5 · 工作层与发布层解耦', '上游数据清洗工具工作层（12 张工作表）临时保留 颜色 / 店铺 / 采集日期，唯一用途是在同周多候选中识别明显环比异常并批量采信最可信价格；发布到看板层后自动收敛为 10 张洁净表。'),
        ('MySQL 发布元数据表', 'pl_dashboard_meta（meta_key, meta_value, updated_at）记录 publish_manifest（发布版本号、发布时间、行数校验），供看板服务热感知刷新。'),
    ]
    for r_idx, (k, v) in enumerate(summary_rows, start=1):
        c1 = ws0.cell(r_idx, 1, k)
        c2 = ws0.cell(r_idx, 2, v)
        if r_idx == 1:
            ws0.merge_cells('A1:B1')
            c1.font = font_title
            ws0.row_dimensions[1].height = 28
        else:
            c1.font = font_td_bold
            c2.font = font_td
            c1.fill = fill_sub
            c1.alignment = align_l
            c2.alignment = align_l
            c1.border = border
            c2.border = border
            ws0.row_dimensions[r_idx].height = 28 if len(v) < 60 else 44
    ws0.column_dimensions['A'].width = 28
    ws0.column_dimensions['B'].width = 96

    # Sheet 2: 表清单
    ws1 = wb.create_sheet('表清单')
    headers_list = ['序号', '中文表名', 'MySQL 物理表名', '数据分层', '字段数', '行ID前缀', '自然唯一键（业务口径）', '核心用途']
    ws1.append(headers_list)
    ws1.row_dimensions[1].height = 24
    for ci in range(1, len(headers_list) + 1):
        cell = ws1.cell(1, ci)
        cell.font = font_th
        cell.fill = fill_th
        cell.alignment = align_c
        cell.border = border

    for idx, tname in enumerate(TABLE_ORDER, start=1):
        meta = T.DASHBOARD_TABLES[tname]
        mysql_tbl = S.MYSQL_DASHBOARD_TABLE_MAP[tname]['table']
        layer, desc = TABLE_META[tname]
        uk = ' + '.join(meta['key'])
        row_vals = [idx, tname, mysql_tbl, layer, len(meta['columns']), meta['prefix'], uk, desc]
        ws1.append(row_vals)
        r = idx + 1
        ws1.row_dimensions[r].height = 30
        for ci in range(1, len(headers_list) + 1):
            c = ws1.cell(r, ci)
            c.font = font_td_bold if ci == 2 else (font_code if ci == 3 else font_td)
            c.alignment = align_c if ci in (1, 4, 5, 6) else align_l
            c.border = border
    ws1.freeze_panes = 'A2'
    for col_idx, w in enumerate([7, 18, 30, 12, 9, 10, 48, 52], start=1):
        ws1.column_dimensions[get_column_letter(col_idx)].width = w

    # Sheets 3..12: 10 张洁净表字段明细
    for tname in TABLE_ORDER:
        meta = T.DASHBOARD_TABLES[tname]
        mysql_spec = S.MYSQL_DASHBOARD_TABLE_MAP[tname]
        col_map = {zh: (sql_col, sql_type) for zh, sql_col, sql_type in mysql_spec['columns']}
        key_set = set(meta['key'])
        req_set = set(meta['required'])

        ws = wb.create_sheet(tname)
        ws.cell(1, 1, f'{tname}（MySQL: {mysql_spec["table"]} · 共 {len(meta["columns"])} 列 · 无采集版本信息）').font = font_sec
        ws.merge_cells('A1:F1')
        ws.row_dimensions[1].height = 24

        hdrs = ['序号', '中文字段名', 'MySQL 列名', 'SQL 类型', '约束（PK / UK / 必填）', '业务口径与参考值域']
        for ci, h in enumerate(hdrs, start=1):
            cell = ws.cell(2, ci, h)
            cell.font = font_th
            cell.fill = fill_th
            cell.alignment = align_c
            cell.border = border
        ws.row_dimensions[2].height = 22

        for f_idx, col_zh in enumerate(meta['columns'], start=1):
            sql_col, sql_type = col_map[col_zh]
            tags = []
            if col_zh == '行ID':
                tags.append('PK 主键')
            if col_zh in key_set:
                tags.append('UK 唯一键')
            if col_zh in req_set:
                tags.append('必填')
            elif col_zh != '行ID':
                tags.append('选填')
            constraint = ' · '.join(tags)
            desc = FIELD_DESC.get(col_zh, '')
            r = f_idx + 2
            vals = [f_idx, col_zh, sql_col, sql_type, constraint, desc]
            for ci, val in enumerate(vals, start=1):
                c = ws.cell(r, ci, val)
                c.font = font_td_bold if ci == 2 else (font_code if ci in (3, 4) else font_td)
                c.alignment = align_c if ci in (1, 4, 5) else align_l
                c.border = border
            ws.row_dimensions[r].height = 24

        if mysql_spec.get('has_unit_key'):
            r = len(meta['columns']) + 3
            vals = ['技术列', '（数据库技术列）', 'unit_key', 'CHAR(40)', 'UNIQUE KEY', '12 列自然唯一键的 SHA-1 指纹，从数据库层强制保证看板 1 组 1 价']
            for ci, val in enumerate(vals, start=1):
                c = ws.cell(r, ci, val)
                c.font = font_code if ci in (3, 4) else font_td
                c.fill = fill_sub
                c.alignment = align_c if ci in (1, 4, 5) else align_l
                c.border = border
            ws.row_dimensions[r].height = 24

        ws.freeze_panes = 'A3'
        for col_idx, w in enumerate([8, 20, 22, 16, 22, 66], start=1):
            ws.column_dimensions[get_column_letter(col_idx)].width = w

    # Sheet 13: MySQL 8.0+ 建表 DDL
    ws_ddl = wb.create_sheet('MySQL建表DDL')
    ws_ddl.cell(1, 1, '表名').font = font_th
    ws_ddl.cell(1, 2, 'MySQL 物理表名').font = font_th
    ws_ddl.cell(1, 3, 'MySQL 8.0+ 可执行建表 DDL（UTF8MB4）').font = font_th
    for ci in (1, 2, 3):
        ws_ddl.cell(1, ci).fill = fill_th
        ws_ddl.cell(1, ci).alignment = align_c
        ws_ddl.cell(1, ci).border = border
    ws_ddl.row_dimensions[1].height = 24

    r = 2
    for tname in TABLE_ORDER:
        ddl = _build_ddl(tname)
        ws_ddl.cell(r, 1, tname).font = font_td_bold
        ws_ddl.cell(r, 2, S.MYSQL_DASHBOARD_TABLE_MAP[tname]['table']).font = font_code
        ws_ddl.cell(r, 3, ddl).font = font_code
        for ci in (1, 2, 3):
            ws_ddl.cell(r, ci).alignment = align_l
            ws_ddl.cell(r, ci).border = border
        ws_ddl.row_dimensions[r].height = max(48, (ddl.count('\n') + 1) * 14)
        r += 1

    meta_ddl = (
        'CREATE TABLE IF NOT EXISTS `pl_dashboard_meta` (\n'
        '  `meta_key` VARCHAR(64) NOT NULL,\n'
        '  `meta_value` LONGTEXT NULL,\n'
        '  `updated_at` VARCHAR(32) NOT NULL,\n'
        '  PRIMARY KEY (`meta_key`)\n'
        ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci '
        'COMMENT=\'PriceAgent 1.0 看板发布元数据（版本号与发布时间）\';'
    )
    ws_ddl.cell(r, 1, '发布元数据（系统表）').font = font_td_bold
    ws_ddl.cell(r, 2, 'pl_dashboard_meta').font = font_code
    ws_ddl.cell(r, 3, meta_ddl).font = font_code
    for ci in (1, 2, 3):
        ws_ddl.cell(r, ci).alignment = align_l
        ws_ddl.cell(r, ci).border = border
    ws_ddl.row_dimensions[r].height = 96
    ws_ddl.freeze_panes = 'A2'
    ws_ddl.column_dimensions['A'].width = 22
    ws_ddl.column_dimensions['B'].width = 30
    ws_ddl.column_dimensions['C'].width = 110

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    wb.save(out_path)


def main() -> None:
    parser = argparse.ArgumentParser(description='生成 PriceAgent 1.0 IT 交接版数据表结构 Excel')
    parser.add_argument(
        '--out',
        default=os.path.join(REPO_ROOT, 'docs', f'PriceAgent-1.0-数据表结构方案-IT交接版-{date.today().strftime("%Y%m%d")}.xlsx'),
        help='输出 xlsx 文件路径',
    )
    args = parser.parse_args()
    generate_xlsx(args.out)
    print(f'[it-schema] generated: {args.out}')


if __name__ == '__main__':
    main()
