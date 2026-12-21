"""Single-writer publication from the local admin service to a static Pages site."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import threading
import time

import pages_transport as github
from public_snapshot import encoded, project, require
from publish_relay import stage_remote
from store import VersionConflict


def _timestamp():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def capture(store, expected, user):
    """The transaction ends before any networking. Never fall back to a draft."""
    with store._publish_lock:
        if store.tables_version() != expected:
            raise ValueError('导入数据已变化，请刷新后重新发布')
        require(not store.has_pending_raw_commit(), '本机看板仍有 Raw 待采信，请先在「Raw 清洗确认」中写入展示明细')
        if store.has_unpublished_changes() or store.published_pack_snapshot()[1] is None:
            store.publish_dashboard(operator=user, expected_version=expected,
                                    commit_raw_first=False,
                                    force_overwrite_manual=False)
        _, body, _ = store.published_pack_snapshot()
        require(body and not store.has_unpublished_changes(), '本机看板还有未完成的更新，请先核对导入结果')
        version = store.tables_version()
    data, stats = project(json.loads(body))
    return data, stats, version


class OnlinePublisher:
    def __init__(self, store, folder, relay):
        self.store = store
        self.folder = folder
        self.relay = relay
        self.lock = threading.RLock()
        self.path = folder / 'last.json'
        self.state = {'phase': 'idle', 'active': False}
        self.worker = None
        if self.path.is_file():
            try:
                self.state = json.loads(self.path.read_bytes())
                if self.state.get('active'):
                    if self.state.get('runId') and self.state.get('sha256'):
                        self._launch(self._resume)
                    else:
                        self._finish('error', '上次发布中断，可重新点击发布并核对线上状态')
            except (ValueError, OSError, AttributeError):
                self.state = {'phase': 'idle', 'active': False}

    @classmethod
    def configured(cls, store, data_dir):
        folder = Path(data_dir) / 'online-publish'
        config = folder / 'config.json'
        if not config.is_file() or config.is_symlink():
            return None
        opts = json.loads(config.read_bytes())
        if opts.get('enabled') is not True or opts.get('relay') not in ('ssh', 'local'):
            return None
        return cls(store, folder, opts['relay'])

    def status(self):
        with self.lock:
            return dict(self.state, enabled=True, site=github.SITE,
                        tablesVersion=self.store.ping_snapshot().get('tablesVersion'))

    def _save(self, **values):
        with self.lock:
            next_state = dict(self.state, updatedAt=_timestamp(), **values)
            tmp = self.path.with_suffix('.tmp')
            tmp.write_bytes(encoded(next_state))
            os.replace(tmp, self.path)
            self.state = next_state

    def _launch(self, target, *args):
        self.worker = threading.Thread(target=self._guard, args=(target, *args), name='publish-pages', daemon=True)
        self.worker.start()

    def start(self, version, user):
        with self.lock:
            if self.state.get('active'):
                return self.status()
            require(version and version == self.store.ping_snapshot().get('tablesVersion'),
                    '工作表已变化，请刷新后再发布')
            self.state = {}
            self._save(phase='preparing', active=True, startedAt=_timestamp())
            self._launch(self._publish, version, user)
            return self.status()

    def _finish(self, phase, message='', **extra):
        self._save(phase=phase, active=False, message=message, **extra)
        with (self.folder / 'history.jsonl').open('ab') as log:
            log.write(encoded(self.state) + b'\n')

    def _guard(self, target, *args):
        try:
            target(*args)
        except Exception as exc:
            # Do not put paths, subprocess output, cell contents or credentials in the API.
            if isinstance(exc, github.TransferError):
                message = str(exc)
            elif isinstance(exc, VersionConflict):
                message = '发布期间工作表有更新，请刷新后再发布'
            elif type(exc) is ValueError and str(exc).startswith((
                    '腾讯云', '价格', '工作表', '本机看板', '正式看板', '有历史周', '导入数据',
                    '检测到', '公开字典', '发现非公开', '取证图片', '看板数据仍', '线上版本', 'GitHub 未返回')):
                message = str(exc)
            else:
                message = '本次未能确认上线，请检查本机看板与发布连接后重试'
            try:
                self._finish('error', message)
            except OSError:
                with self.lock:
                    self.state.update(phase='error', active=False, message='无法保存发布记录，请检查本机磁盘')

    def _publish(self, version, user):
        data, stats, source_version = capture(self.store, version, user)
        self._save(phase='checking', sourceVersion=source_version, **stats)
        before = github.current()
        github.prevent_loss(before, stats)
        same = before['sha256'] == stats['sha256']
        if self.relay == 'ssh':
            self._save(phase='relay')
            stage_remote(data, stats, self.folder)
        if same:
            self._save(phase='verifying')
            github.verified(stats)
            self._finish('success', unchanged=True, publishedAt=before['publishedAt'])
            return
        self._save(phase='uploading', previous=before['sha256'])
        github.upload(data, stats['sha256'])
        run = github.dispatch(stats['sha256'], before['sha256'])
        self._save(phase='deploying', runId=run)
        self._resume()

    def _resume(self):
        # A restart resumes verification of an existing run. It never submits it twice.
        deadline = time.monotonic() + 45 * 60
        while time.monotonic() < deadline:
            try:
                result = github.api('actions/runs/%d' % self.state['runId'])
            except github.TransferError:
                time.sleep(12)
                continue
            if result.get('status') == 'completed':
                if result.get('conclusion') != 'success':
                    raise github.TransferError('GitHub 发布没有完成，请检查运行记录后重试')
                break
            time.sleep(8)
        else:
            raise github.TransferError('GitHub 仍在处理，暂未确认上线。可稍后再次核对')
        self._save(phase='verifying')
        for _ in range(26):
            try:
                live = github.current()
                if live['sha256'] == self.state['sha256'] and github.verified(self.state):
                    self._finish('success', unchanged=False, publishedAt=live['publishedAt'])
                    return
            except (github.TransferError, ValueError):
                pass
            time.sleep(8)
        raise github.TransferError('GitHub 已部署，仍未核对到相同版本，请稍后重试')
