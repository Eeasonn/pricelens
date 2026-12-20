"""链接维护表只处理用户改动的网址。带有关注和在售列的旧维护表另走历史对照。"""
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import re

import tables as T
import validate as V
import xlsx_io


SHEET = '历史对照'
HEADERS = ('国家代码', '产品编号', '平台', '处理方式', '品牌', '目标型号', '关注规格',
           '目标网址', '原行ID', '原型号', '原网址', '原记录校验', '原容量', '原制式', '目标容量')
# 文本均须明确，不能把不认识的版本、历史停用或未核准的候选当成普通型号。
REVIEW_ONLY = {
    '分版本采集': '此版本不能与其他版本合并，请按采集选项单独核价',
    '待验商品': '商品或选项尚未核准，保留原记录',
    '待归并': '旧记录存在重复写法，请先归并旧记录，勿重复采集',
}
_ALLOWED = {'补回原址', '主备分列', '容量细分', '型号对齐', '外观说明', '更正容量', '地址编码'}


def sheet_digest(*parts):
    """A comparison with the exported value, never an authorization token."""
    raw = json.dumps(parts, ensure_ascii=False, separators=(',', ':'))
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()


def archived_results(data_dir, week, country, links):
    """Optional, read-only collection receipts. Do not put past out-of-stock events in the price table.

    A receipt names its week, country, immutable row ID and the full SKU/channel/option key.
    Changing an address keeps its previous result. Reassigning a row to another SKU does not.
    A covered target with no observation stays blank rather than inheriting a coarser price.
    """
    if not re.fullmatch(r'\d{4}W\d{2}', week) or not re.fullmatch(r'[A-Z]{2}', country):
        return {}
    path = Path(data_dir) / 'collection-results' / week / f'{country}.json'
    try:
        receipt = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}
    if not isinstance(receipt, dict) or receipt.get('week') != week or receipt.get('country') != country:
        return {}
    entries = receipt.get('targets')
    if not isinstance(entries, dict):
        return {}
    result = {}
    for row in links:
        rid = row.get('行ID')
        item = entries.get(rid)
        if not isinstance(item, dict) or item.get('key') != T.row_key_of('链接运营表', row):
            continue
        price, outcome = item.get('price'), item.get('outcome')
        if outcome not in ('', '缺货', '无报价') or (price and outcome):
            continue
        if price is not None:
            if (not isinstance(price, dict) or not isinstance(price.get('currency'), str)
                    or not re.fullmatch('[A-Z]{3}', price['currency'])
                    or not all(isinstance(price.get(k), str) and re.fullmatch(r'\d{1,16}(?:\.\d{1,8})?', price[k])
                               for k in ('low', 'high'))
                    or not 0 < float(price['low']) <= float(price['high'])):
                continue
            price = {k: price[k] for k in ('currency', 'low', 'high')}
        result[rid] = price, [outcome] if outcome else []
    return result


def _week_result(row):
    price = row['weekPrice']
    result = []
    if price:
        amount = price['low']
        if price['high'] != price['low']:
            amount += '–' + price['high']
        result.append(price['currency'] + ' ' + amount)
    # 与产品与链接页相同。汇总规格的其他颜色或页面仍可能有报价。
    labels = {'缺货': '另有缺货记录', '需换链': '另有链接异常'} if price else {'需换链': '链接不符'}
    result.extend(labels.get(issue, issue) for issue in row['weekIssues'])
    return '  '.join(result)


def option_for_spec(industry, model, spec):
    """Read only explicit edition names in the original country list. Never use colour as a spare slot."""
    if industry == '穿戴':
        if re.fullmatch(r'(?:square design,\s*)?non[ -]music', spec, re.I):
            return 'Non Music'
        if re.fullmatch('music', spec, re.I):
            return 'Music'
        tokens = {
            'milanese': 'Milanese Loop', 'alpine loop': 'Alpine Loop', 'trail loop': 'Trail Loop',
            'nfc': 'NFC', 'hyrox': 'HYROX',
        }
        hits = [label for token, label in tokens.items() if re.search(r'\b'+token+r'\b', spec, re.I)]
        if len(hits) == 1:
            return hits[0]
    # 型号首段完整出现，且不是颜色或容量。MC1、MC1 Pro 是两种可在同页选择的型号。
    if industry == '音频' and re.fullmatch(r'[A-Za-z]+\d+(?: Pro| Plus| Max)?', spec, re.I):
        if model.casefold().split()[:1] == spec.casefold().split()[:1]:
            return spec
    return ''


def channel_label(platform, number):
    return f'{platform} · {number}' if number else platform


def _channel_slots(platforms, legacy):
    """The second address is a position in a real channel. A numeral in an arbitrary name is not."""
    slots = {}
    for p in platforms:
        m = re.fullmatch(r'(.+) · ([2-9]|[1-9]\d{1,2})', p)
        if not m and legacy:
            # 兼容旧的 25 国链接全集，只有同表有本列的原渠道时才把成对的「渠道 2」读为第二地址。
            m = re.fullmatch(r'(.+) (2)', p)
            if m and m[1] not in platforms:
                m = None
        slots[p] = m.groups() if m else (p, '')
    if len(set(slots.values())) != len(platforms):
        raise ValueError('同一渠道的网址位置重复，请使用原始表头')
    return slots


_VISIBLE_PRODUCT = ['品类', '品牌', '产品名称', *T.CONFIG_COLS]
_TREE_FIELDS = ['产品编号', *_VISIBLE_PRODUCT, '型号']
_PRODUCT_WIDTHS = {'品类': 12, '品牌': 17, '产品名称': 35, **{key: 16 for key in T.CONFIG_COLS}}


def _link_sheets(view, labels=None):
    """One editable address per channel for a product and its five explicit fields."""
    country, industry, week = view['cc'], view['industry'], view['collectionWeek']
    items = {}
    for row in view['rows']:
        if row['salesStatus'] == T.LINK_SALES_NA:
            continue
        if T.link_detail_key(row):
            raise ValueError('存在旧版多链接记录，请先按五个配置归并再导出')
        slots = tuple(row[f'c{i}'] for i in range(1, 6))
        identity = row.get('industry') or industry, row['brand'], row['model'], *slots
        group = items.setdefault(identity, {})
        if row['platform'] in group:
            raise ValueError('同一规格和渠道有多个链接，已停止导出')
        group[row['platform']] = row

    items = {k: v for k, v in items.items() if any(r['url'] or _week_result(r) for r in v.values())}
    present = {p for group in items.values() for p, r in group.items() if r['url'] or _week_result(r)}
    channels = [p for p in dict.fromkeys([*view['platforms'], *sorted(present)]) if p in present]
    if any(number for _, number in _channel_slots(channels, False).values()):
        raise ValueError('渠道名称不能使用旧版多链接编号')
    if not channels:
        raise ValueError('当前品类没有可导出的链接或上周采集结果')
    previous = '上周采集 · ' + week
    visible = [*_VISIBLE_PRODUCT, previous, *channels]
    hidden = ['产品编号', '产品校验', *['校验·' + p for p in channels]]
    columns = visible + hidden
    if len(set(columns)) != len(columns):
        raise ValueError('有渠道名与产品列同名，无法导出链接表')
    grid, tree = [], []
    for (kind, brand, model, *slots), group in items.items():
        identity = sheet_digest(kind, brand, model, *slots, '')
        code = labels[identity][0] if labels and identity in labels else 'L' + identity[:20]
        display = next(iter(group.values())).get('displayName') or model
        values = [kind, brand, display, *slots, model]
        tree.append(dict(zip(_TREE_FIELDS, [code, *values])))
        line = {**dict(zip(_VISIBLE_PRODUCT, values)), '产品编号': code, '产品校验': sheet_digest(country, code, *values)}
        results = []
        for p in channels:
            r = group.get(p)
            url = r['url'] if r else ''
            line[p] = url
            line['校验·' + p] = sheet_digest(country, code, p, url)
            value = _week_result(r) if r else ''
            if value:
                results.append((p + '  ' if len(channels) > 1 else '') + value)
        line[previous] = '\n'.join(results)
        grid.append(line)
    return [
        (country, columns, grid, {
            'titles': [country + '  /  ' + industry, '链接清单'],
            'widths': {**_PRODUCT_WIDTHS, previous: 36, **{p: 42 for p in channels}},
            'hiddenColumns': hidden, 'wrap': [previous, '产品名称'], 'filter': True,
        }),
        ('公共产品树', _TREE_FIELDS, tree, {'veryHidden': True, 'titles': ['公共产品树', '']}),
    ]


def link_workbook(view):
    """Single-country, single-category download. Never issue a collection snapshot."""
    return xlsx_io.write_xlsx_sheets(_link_sheets(view))


CATALOG_INDUSTRIES = tuple(T.INDUSTRIES)


def catalog_workbook(data_dir, views):
    """One editable national sheet per country, with an indexed shared product tree."""
    if not views:
        raise ValueError('链接清单中还没有可导出的国家')
    try:
        labels = json.loads((Path(data_dir) / 'link-catalog.json').read_text(encoding='utf-8'))
    except FileNotFoundError:
        labels = {}
    directory, tree, tabs = [], {}, []
    index_links = {'A2': '公共产品树'}
    for view in views:
        country = view['cc']
        sheet, products = _link_sheets(view, labels.get(country))
        _, columns, rows, options = sheet
        _, fields, items, _ = products
        for product in items:
            if tree.setdefault(product['产品编号'], product) != product:
                raise ValueError('公共产品树的同一编号关联到不同规格')
        name = view['name']
        if not re.fullmatch(r'[\w .()-]{1,31}', name) or name in ('目录', '公共产品树') or name in index_links.values():
            name = country
        options['titles'] = [name + '  /  ' + country, '返回目录']
        options['internalLinks'] = {'A2': '目录'}
        options['productLookup'] = True
        tabs.append((name, columns, rows, options))
        addresses = columns[len(_VISIBLE_PRODUCT) + 1:columns.index('产品编号')]
        directory.append({
            '国家': name, '代码': country,
            **{kind: sum(row['品类'] == kind for row in rows) for kind in CATALOG_INDUSTRIES},
            '产品行数': len(rows),
            '链接数': sum(bool(row[p]) for row in rows for p in addresses),
        })
        index_links['A' + str(len(directory) + 3)] = name
    return xlsx_io.write_xlsx_sheets([
        ('目录', list(directory[0]), directory, {
            'titles': ['国家产品清单  /  链接全集', '公共产品树'],
            'internalLinks': index_links, 'widths': {key: 18 for key in directory[0]},
        }),
        ('公共产品树', fields, [tree[k] for k in sorted(tree)], {
            'titles': ['公共产品树', '返回目录'], 'internalLinks': {'A2': '目录'},
            'hiddenColumns': ['型号'], 'filter': True,
            'widths': {'产品编号': 24, **_PRODUCT_WIDTHS},
        }),
        *tabs,
    ])


def link_changes(data, country_sheet, country, sheet_links=None):
    """Read the simple URL-only layout. Legacy status-based books keep their existing importer."""
    try:
        headers, products, _ = xlsx_io.read_xlsx_rows(data, '公共产品树', header_line=3)
    except xlsx_io.XlsxError as exc:
        if '缺少第 3 行表头' not in str(exc):
            raise
        return None
    current = headers == _TREE_FIELDS
    if headers[:4] == _TREE_FIELDS[:4] and not current:
        raise ValueError('公共产品树缺少配置1至配置5或原型号')
    if not current and headers[:4] != ['产品编号', '品类', '品牌', '型号']:
        return None
    if headers[4:5] == ['SKU 规格']:
        raise ValueError('一国一表按原有方式线下维护，请用国家产品清单更新运营台链接')
    if not current and headers[4:5] != ['关注规格']:
        raise ValueError('公共产品树缺少关注规格')
    native = current or headers[5:] in (list(T.CONFIG_COLS), [*T.CONFIG_COLS, '选款'])
    if headers[5:] and not native:
        raise ValueError('公共产品树的规格列与导出表不一致')
    tree = {}
    for line, item in products:
        code = item['产品编号'].strip()
        if not code or code in tree:
            raise ValueError(f'公共产品树第 {line} 行编号缺失或重复')
        tree[code] = tuple(item[c].strip() for c in headers[1:])
    columns, rows, hrefs = xlsx_io.read_xlsx_rows(data, country_sheet, header_line=3)
    public = _VISIBLE_PRODUCT if current else ['品类', '产品名称', '规格']
    if columns[:len(public)] != public or '产品编号' not in columns:
        raise ValueError(f'「{country_sheet}」缺少原始产品列，请使用下载的国家页')
    boundary = columns.index('产品编号')
    platforms = columns[len(public) + 1:boundary]
    position = _channel_slots(platforms, not native)
    if not platforms or columns[boundary:] != ['产品编号', '产品校验', *['校验·' + p for p in platforms]]:
        raise ValueError(f'「{country_sheet}」渠道列与原始清单不符')
    changes = []
    seen = set()
    for line, row in rows:
        code = row['产品编号'].strip()
        if not code and not any(row[p].strip() or hrefs.get(line, {}).get(p) for p in platforms):
            continue
        if code not in tree or code in seen:
            raise ValueError(f'「{country_sheet}」第 {line} 行产品编号缺失或重复')
        seen.add(code)
        if current:
            ind, brand, display, *slots, model = tree[code]
            spec = ' / '.join(v for v in slots if v)
            expected = (ind, brand, display, *slots)
        else:
            ind, brand, model, spec, *slots = tree[code]
            expected = (ind, brand + ' ' + model, spec)
        if not all((ind, brand, model)) or row['产品校验'] != sheet_digest(country, code, *tree[code]):
            raise ValueError(f'「{country_sheet}」第 {line} 行产品与原清单不同，链接未导入')
        if any(row[c] and row[c] != value for c, value in zip(public, expected)):
            raise ValueError(f'「{country_sheet}」第 {line} 行产品列与公共产品树不一致')
        # 空白仍视作未编辑。仅允许在原渠道格替换网址或明确填写“清空”。
        anchors = [(channel, number, p, row['校验·' + p]) for p, (channel, number) in position.items()
                   if row['校验·' + p] != sheet_digest(country, code, p, '')]
        for platform in platforms:
            url = row[platform].strip()
            href = hrefs.get(line, {}).get(platform, '').strip()
            if href and not xlsx_io.same_excel_url(url, href):
                raise ValueError(f'「{country_sheet}」第 {line} 行 {platform} 网址和点击目标不一致')
            previous = row['校验·' + platform]
            if not re.fullmatch('[0-9a-f]{64}', previous):
                raise ValueError(f'「{country_sheet}」第 {line} 行 {platform} 缺少原始网址校验')
            if sheet_links is not None and previous != sheet_digest(country, code, platform, ''):
                sheet_links.setdefault((ind, brand.casefold(), platform), []).append((code, previous, model, spec))
            channel, number = position[platform]
            if not url:
                continue
            clear = url == '清空'
            address = '' if clear else url
            if previous == sheet_digest(country, code, platform, address):
                continue
            if number or (len(slots) > 5 and slots[5]):
                raise ValueError(f'「{country_sheet}」第 {line} 行请使用五个配置字段的新版表更新链接')
            if not clear and (not T.product_http_url(address) or len(address.splitlines()) > 1):
                raise ValueError(f'「{country_sheet}」第 {line} 行 {platform} 只能填写一个完整商品网址')
            changes.append((line, {
                '产品编号': code, '产业': ind, '品牌': brand, '型号': model, '平台': channel,
                '_原栏': platform, '型号规格': '' if native or spec in ('按型号', '默认规格') else spec,
                **dict(zip(T.CONFIG_COLS, slots[:5])),
                '链接': address, '_基准': previous, '_同款': anchors, '_明确清空': clear,
            }))
    return changes


def fingerprint(row):
    """为对照表生成原值校验串，包含店铺、来源、状态、备注和全部规格。"""
    # 既有历史对照中的指纹生成时未包含选款和序号。空扩展不会改变其含义。
    vals = [row.get(k) or '' for k in T.TABLES['链接运营表']['columns'] if k not in T.LINK_DETAIL_COLS]
    vals.extend(T.link_detail_key(row))
    return hashlib.sha256(json.dumps(vals, ensure_ascii=False, separators=(',', ':')).encode('utf-8')).hexdigest()


def lookup(data, names, country):
    if SHEET not in names:
        return {}
    columns, rows, hrefs = xlsx_io.read_xlsx_rows(data, SHEET, header_line=5)
    if not set(HEADERS) <= set(columns):
        raise ValueError('历史对照的表头不完整，请使用原维护表')
    result = {}
    for line, sr in rows:
        if sr['国家代码'].upper() != country:
            continue
        key = sr['产品编号'].upper(), sr['平台']
        if not all(key) or key in result:
            raise ValueError(f'历史对照第 {line} 行的产品编号和平台缺失或重复')
        for field in ('原网址', '目标网址'):
            href = hrefs.get(line, {}).get(field)
            if href and not xlsx_io.same_excel_url(sr[field], href):
                raise ValueError(f'历史对照第 {line} 行的{field}与实际跳转不同')
        result[key] = sr
    return result


def wear_model(tree, brand, model, spec):
    """先用品牌内已登记的成对型号解释形状或音乐版，不从部分词命中推测产品。"""
    name = spec.strip().casefold()
    if name not in ('square', 'round', 'music', 'non music'):
        return ''
    forms = {r['型号'].strip() for r in tree if r.get('产业') == '穿戴'
             and r.get('品牌', '').casefold() == brand.casefold() and r.get('型号')}
    if name in ('square', 'round'):
        choices = {'square': model + ' (Square)', 'round': model + ' (Round)'}
    else:
        choices = {'music': model + ' Music', 'non music': model}
    return choices[name] if forms.issuperset(choices.values()) else ''


def _compatible_phone(old, row, action):
    pair = re.fullmatch(r'(\d{1,2})\+\d+(?:GB|TB)', row['配置1'])
    if not pair or not re.fullmatch(r'\d{1,2}GB', old['配置1']):
        return False
    if action == '更正容量':
        # 已复核的同型号、同商品页旧 RAM，不能覆盖已有完整规格。
        return old['型号'] == row['型号'] and old['配置2'] == row['配置2']
    if old['配置1'] != pair[1] + 'GB':
        return False
    brand = old['品牌'].casefold()
    raw, name = old['型号'].casefold(), row['型号'].casefold()
    if old['配置2'] == row['配置2']:
        if raw in {name, brand + ' ' + name}:
            return True
        # 历史表漏写 V 系列首字母。只认含品牌前缀且经对照确认的同一商品。
        return (brand == 'vivo' and re.fullmatch(r'v\d+ lite', name) is not None
                and raw == 'vivo ' + name[1:])
    return (not old['配置2'] and row['配置2'] in ('4G', '5G')
            and raw == name + ' ' + row['配置2'].casefold())


def _compatible(old, row, action):
    if (old.get('销售状态') != T.LINK_SALES_ACTIVE or not row.get('链接')
            or any(old.get(k, '').casefold() != row[k].casefold()
                   for k in ('品牌', '平台', '国家', '产业', '配置3', '配置4', '配置5'))):
        return False
    same_address = old.get('链接') == row['链接']
    if row['产业'] == '手机' and action in ('容量细分', '更正容量'):
        return same_address and _compatible_phone(old, row, action)
    if any(old.get(k, '') != row[k] for k in ('配置1', '配置2')):
        return False
    if row['产业'] == '穿戴':
        if action == '补回原址':
            return not old.get('链接') and old['型号'] == row['型号']
        if action == '外观说明':
            return same_address and old['型号'] == row['型号']
        return (action == '型号对齐' and same_address
                and row['型号'] in {old['型号'] + ' (Square)', old['型号'] + ' (Round)'})
    if row['产业'] != '平板':
        return False
    size, base = V.extract_tablet_size(row['型号'])
    if not size or not base or base.casefold() != old['型号'].casefold():
        return False
    if action == '补回原址':
        return not old.get('链接')
    if action == '地址编码':
        return old['链接'].replace(' ', '%20') == row['链接']
    return action == '主备分列' and bool(old.get('链接'))


def _target_matches(ref, row, where):
    spec = where.get('规格', '')
    if spec == '默认规格':
        spec = '按型号'
    return (row['品牌'].casefold() == ref['品牌'].casefold() and row['型号'] == ref['目标型号']
            and spec == ref['关注规格'] and row['链接'] == ref['目标网址']
            and (row['产业'] != '手机' or row['配置1'] == ref['目标容量']))


def reconcile(references, incoming, existing, historical, unresolved, aligned, conflicts):
    """在写锁下核对旧值。保留有且仅有一个旧身份，其余明确容量新建独立采集目标。"""
    approved = set()
    if not references:
        return approved
    by_id = {old['行ID']: old for values in existing.values() for old in values}
    by_page = defaultdict(list)
    for old in by_id.values():
        if old.get('链接'):
            by_page[old['国家'], old['平台'].casefold(), old['链接']].append(old)
    groups = defaultdict(list)
    for ref in references.values():
        groups[ref['原行ID']].append(ref)
    proposals = defaultdict(list)
    for key, batch in incoming.items():
        row, where, *_ = batch[0]
        ref = references.get((where['产品编号'].upper(), row['平台']))
        if not ref:
            continue
        action = ref['处理方式']
        original = by_id.get(ref['原行ID'])
        current = existing.get(key, [])
        # 已经成功转入完整规格时，后续维护仍走现有渠道规则。
        if (action not in ('分版本采集', '待验商品') and len(current) == 1
                and current[0]['链接'] == ref['目标网址'] and current[0]['型号'] == ref['目标型号']):
            if (row['销售状态'] == T.LINK_SALES_ACTIVE
                    and current[0]['销售状态'] == T.LINK_SALES_NA):
                conflicts[key] = (current, '该渠道已停用，请先在运营台核实销售状态')
            continue
        if row['销售状态'] != T.LINK_SALES_ACTIVE and action not in REVIEW_ONLY:
            continue
        problem = REVIEW_ONLY.get(action, '')
        if not problem and (action not in _ALLOWED or len(batch) != 1 or not _target_matches(ref, row, where)):
            problem = '目标产品、规格或网址与历史对照不一致，请核对后维护'
        if not problem and (not original or (current and current != [original])):
            problem = '历史对照的原记录已不存在或目标已有独立记录'
        if not problem:
            # 同一商品按 RAM 拆出多个容量。首批已经转入兄弟规格时，允许后续分批增补，
            # 仅限本次仍同品牌、同型号、同一网址、同一网络、其余字段可还原原始快照。
            restored = original
            if action == '容量细分' and not current and original['配置1'] != ref.get('原容量'):
                siblings = groups[ref['原行ID']]
                if any(r['处理方式'] == action and r['原记录校验'] == ref['原记录校验']
                       and r['目标型号'] == original['型号'] == row['型号']
                       and r['目标网址'] == original['链接'] == row['链接']
                       and r.get('目标容量') == original['配置1'] and original['配置2'] == row['配置2']
                       for r in siblings):
                    restored = dict(original, 型号=ref['原型号'], 配置1=ref.get('原容量', ''),
                                    配置2=ref.get('原制式', ''))
            if (restored['型号'] != ref['原型号'] or restored['链接'] != ref['原网址']
                    or fingerprint(restored) != ref['原记录校验']):
                problem = '原记录已被修改，已保留最新的网址、状态和备注'
            elif not _compatible(restored, row, action):
                problem = '原记录和目标的产品、渠道或规格不兼容，未自动改写'
            elif restored['链接'] != row['链接'] and any(
                link['产业'] != row['产业'] or link['品牌'].casefold() != row['品牌'].casefold()
                or link['型号'].casefold() not in {row['型号'].casefold(), restored['型号'].casefold()}
                for link in by_page[row['国家'], row['平台'].casefold(), row['链接']]
            ):
                problem = '目标网址已关联其他型号，未自动换链'
            elif len(existing.get(T.row_key_of('链接运营表', original).lower(), ())) != 1:
                problem = '旧记录有重复行，请先完成归并'
            elif restored is not original:
                historical.pop(key, None)
                unresolved.pop(key, None)
                conflicts.pop(key, None)
                aligned.pop(key, None)
                continue
        if problem:
            conflicts[key] = (current or ([original] if original and original['国家'] == row['国家'] else []), problem)
        else:
            proposals[original['行ID']].append(key)

    for rid, keys in proposals.items():
        old = by_id[rid]
        old_key = T.row_key_of('链接运营表', old).lower()
        order = sorted(keys, key=lambda k: incoming[k][0][1]['产品编号'])
        first = incoming[order[0]][0][0]
        others = [k for k, v in historical.items() if k not in keys and v['行ID'] == rid]
        # 只有同一页面、相同的 RAM 和其他维度完全相同，才能保留一个旧行号并新增其他容量。
        split_ok = all(
            r['产业'] == '手机' and r['型号'] == first['型号'] and r['配置2'] == first['配置2']
            and r['链接'] == first['链接'] and r['配置1'].split('+')[0] == first['配置1'].split('+')[0]
            for k in order for r, *_ in incoming[k]
        )
        if (old_key in incoming and old_key not in keys) or others or (len(keys) > 1 and not split_ok):
            for k in keys + others:
                conflicts[k] = ([old], '多条记录争用同一原行，请检查型号和规格')
            continue
        for i, k in enumerate(order):
            unresolved.pop(k, None)
            aligned.pop(k, None)
            conflicts.pop(k, None)
            if i:
                historical.pop(k, None)
            else:
                historical[k] = old
                approved.add(k)
    return approved
