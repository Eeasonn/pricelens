"""Cloud-only Excel importer. The selected version is always the one verified on Pages.

Each candidate is immutable. A failed or cancelled release can never become the
base of the next import just because a new file exists on the server.
"""
import csv
import gzip
import io
import json
import os
from pathlib import Path
import shutil
import tempfile
import zipfile

import pack_builder
import public_snapshot as public
from public_snapshot import require
import tables as T
import validate as V
import xlsx_io

TABLE = T.DASHBOARD_PRICE_TABLE
COLUMNS = T.DASHBOARD_PRICE_COLUMNS
LIMIT = 152 * 1024 * 1024
SHEETS = {name + '.csv' for name in T.DASHBOARD_TABLES} | {'public.json'}


def _manifest(z):
    names = z.namelist()
    require(len(names) == len(SHEETS) and set(names) == SHEETS, '云端基线文件不完整')
    require(sum(f.file_size for f in z.infolist()) <= LIMIT, '基线数据过大')


def _tables(z):
    result = {}
    for name, spec in T.DASHBOARD_TABLES.items():
        with z.open(name + '.csv') as raw:
            rows = csv.DictReader(io.TextIOWrapper(raw, encoding='utf-8-sig', newline=''))
            require(rows.fieldnames == spec['columns'], name + ' 的列与当前版本不匹配')
            result[name] = list(rows)
            require(not any(None in r or None in r.values() for r in result[name]), name + ' 存在缺列或多余列')
    return result


def _render(db):
    pack = pack_builder.PackBuilder().build(db, dashboard_mode=True)
    data, stats = public.project(pack)
    require(stats['rows'] == len(db[TABLE]), '价格条数不一致，未生成发布版本')
    return data, stats


def _same_content(a, b):
    """gzip headers/levels can differ on macOS and Linux; compare every decoded field."""
    if a == b:
        return True
    left, right = json.loads(a), json.loads(b)
    for key in ('salesPackB64', 'factPackB64'):
        if (key in left) != (key in right):
            return False
        if key in left and public._unpack(left.pop(key)) != public._unpack(right.pop(key)):
            return False
    return left == right


def _archive(db, data):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=4) as z:
        for name, spec in T.DASHBOARD_TABLES.items():
            with z.open(name + '.csv', 'w') as raw:
                with io.TextIOWrapper(raw, encoding='utf-8-sig', newline='') as text:
                    writer = csv.DictWriter(text, fieldnames=spec['columns'])
                    writer.writeheader()
                    writer.writerows(db[name])
        z.writestr('public.json', data)
    return buf.getvalue()


def _save(path, blob):
    require(shutil.disk_usage(path.parent).free > len(blob) + 512 * 1024 * 1024, '云端磁盘空间不足')
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        _manifest(z)
        require(z.testzip() is None, '候选版本没有通过完整性校验')
        public.inspect_snapshot(z.read('public.json'), path.stem)
    if path.exists():
        # Same projection may mask differences in non-public fields. Never replace
        # an older version implicitly, or claim different source rows were saved.
        with zipfile.ZipFile(path) as prior, zipfile.ZipFile(io.BytesIO(blob)) as incoming:
            _manifest(prior)
            require(all(prior.read(n) == incoming.read(n) for n in SHEETS), '该版本已存在，但明细不同，未覆盖')
        return
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as draft:
        tmp = Path(draft.name)
        try:
            draft.write(blob)
            draft.flush()
            os.fsync(draft.fileno())
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    try:
        require(public.digest(tmp.read_bytes()) == public.digest(blob), '云端写入不完整')
        os.link(tmp, path)  # fails if another writer won
        fd = os.open(path.parent, os.O_DIRECTORY | os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        tmp.unlink(missing_ok=True)


def _excel(data):
    require(xlsx_io.is_xlsx(data), '请选择 .xlsx 格式的看板价格表')
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        require(sum(part.file_size for part in z.infolist()) <= LIMIT, '工作簿解压后过大，请按周拆分')
    sheets = [name for name, _ in xlsx_io.list_xlsx_sheets(data)]
    require(sheets.count(TABLE) == 1 or len(sheets) == 1, '多页签文件必须有唯一的「看板价格表」页签')
    headers, numbered, hrefs = xlsx_io.read_xlsx_rows(data, TABLE if TABLE in sheets else sheets[0])
    require(len(headers) == len(COLUMNS) and set(headers) == set(COLUMNS),
            '请使用含配置1至配置5的30列看板价格表，不能直接导入采前清单或原始候选表')
    require(numbered, '看板价格表没有数据行')
    for line, row in numbered:
        for col, target in hrefs.get(line, {}).items():
            if col not in ('链接', '截图'):
                continue
            shown = row.get(col, '').strip()
            if T.product_http_url(shown):
                require(xlsx_io.same_excel_url(shown, target), f'第 {line} 行{col}文字与跳转目标不一致')
            else:
                row[col] = target
        link = row['链接'].strip()
        require(not link or T.product_http_url(link) == link, f'第 {line} 行链接无法原样使用，未改写')
    return numbered


def _merge(db, numbered):
    prices = db[TABLE]
    lookup = {r['行ID']: i for i, r in enumerate(prices)}
    catalogs = V.build_catalogs(db, include_price_index=False)
    numbered = [(i, V.normalize_country_code_in_row(TABLE, r)) for i, r in numbered]
    checks = V.validate_rows(TABLE, numbered, catalogs, prices, match_display_replays=True)
    counts = V.summarize(checks)
    if counts['error']:
        reasons = [f"第 {r['line']} 行 " + '、'.join(r['reasons']) for r in checks if r['status'] == 'error']
        raise ValueError(f"有 {counts['error']} 行无法导入，整批未生效。\n" + '\n'.join(reasons[:4]))
    new = [row for (_, row), check in zip(numbered, checks) if check['status'] == 'new']
    ids = iter(T.alloc_row_ids(TABLE, prices + new, len(new)))
    changed = []
    for (line, row), check in zip(numbered, checks):
        if check['status'] == 'unchanged':
            continue
        clean = V.autofill_price_row(row, catalogs)
        clean = {c: clean[c].strip() for c in COLUMNS}
        if check['status'] == 'update':
            pos = lookup[clean['行ID']]
            old = prices[pos]
            for col in (*T.DASHBOARD_PRICE_KEY, '链接', 'SKU', '截图'):
                require(old[col].strip() == clean[col], f'第 {line} 行不能改动原记录的{col}，已停止覆盖')
            prices[pos] = clean
            changed.append({'line': line, 'id': clean['行ID'], 'fields': [c for c in COLUMNS if old[c] != clean[c]]})
        else:
            require(check['status'] == 'new', '无法识别导入结果')
            clean['行ID'] = clean['行ID'] or next(ids)
            prices.append(clean)
    return dict(counts, rows=len(numbered), weeks=sorted({r['周'].strip() for _, r in numbered}),
                countries=sorted({r['国家编码'].strip() for _, r in numbered}), corrections=changed[:12])


def _perform(folder, request, payload):
    require(set(request) == {'action', 'version'}, '导入参数异常')
    op, sha = request['action'], request['version']
    require(isinstance(sha, str) and public.SHA.fullmatch(sha), '版本号不正确')
    src = folder / (sha + '.zip')
    if op == 'initialize':
        require(not any(folder.glob('*.zip')), '云端已初始化，不能覆盖基线')
        with zipfile.ZipFile(io.BytesIO(payload)) as z:
            _manifest(z)
            data = z.read('public.json')
            stats = public.inspect_snapshot(data, sha)
            db = _tables(z)
        require(_same_content(data, _render(db)[0]), '初始表与在线版本不一致')
        _save(src, payload)
        return {'stats': stats}, b''
    require(op in ('prepare', 'fetch', 'status', 'validate'), '无法识别操作')
    require(src.is_file() and not src.is_symlink(), '当前在线版本与腾讯云基线不一致，未覆盖')
    with zipfile.ZipFile(src) as z:
        _manifest(z)
        data = z.read('public.json')
        before = public.inspect_snapshot(data, sha)
        if op in ('status', 'fetch'):
            require(not payload, '版本核对不接收工作簿')
            return {'stats': before}, gzip.compress(data, compresslevel=4, mtime=0) if op == 'fetch' else b''
        numbered = _excel(payload)
        db = _tables(z)
    summary = _merge(db, numbered)
    after = before
    if summary['new'] or summary['update']:
        fresh, after = _render(db)
        require(after['rows'] == before['rows'] + summary['new']
                and all(after['weeks'].get(k, 0) >= v for k, v in before['weeks'].items()),
                '历史记录减少，已停止发布')
        require(not _same_content(data, fresh), '修改没有产生可见的价格变化，已保留原数据')
        if op == 'prepare':
            _save(folder / (after['sha256'] + '.zip'), _archive(db, fresh))
    return {'source': sha, 'workbook': public.digest(payload), 'stats': after, 'summary': summary}, b''


def handle_file(folder, request, payload):
    import fcntl  # Linux receiver only, never imported by the desktop service.
    with (folder / '.write.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError('正在导入上一批价格，请稍后再试') from None
        try:
            return _perform(folder, request, payload)
        except (zipfile.BadZipFile, EOFError, csv.Error, UnicodeError, OSError):
            raise ValueError('云端未能读取完整文件，线上版本保持不变') from None
