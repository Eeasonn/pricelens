import { useEffect, useRef, useState } from 'react';
import { App, Button, Drawer, Empty, Input, Select, Spin, Table } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { safeHttpUrl } from '../../dataModel/safeUrl';
import { feedbackPost } from '../../feedback/api';
import {
  CATEGORIES, TICKET_STATES as STATUS, TICKET_TEAMS as TEAM, TICKET_PAGES as LOCATIONS,
  optionsFor, type FeedbackCategory, type FeedbackFilters, type Submission,
} from '../../feedback/schema';
import { ContextPreview } from '../../feedback/ContextEditor';
import { color, space } from '../../theme/tokens';
import { AdminFilterBar, AdminPageHeader, AdminProvider, StatusTag, countryNameOf, countryOptions } from './adminUi';
import '../../feedback/feedback.css';

type Status = keyof typeof STATUS;
type Team = keyof typeof TEAM;
interface Progress {
  status: Status;
  team: Team;
  updated: string;
}
interface Item extends Progress {
  id: string;
  created: string;
  page: keyof typeof LOCATIONS;
  country: string;
  category: FeedbackCategory;
  issue: string;
  description: string;
}
interface Entry extends Submission, Progress {
  id: string;
  created: string;
  version: number;
  history: (Progress & { actor: string; note: string })[];
}
interface Query {
  offset: number;
  status?: Status;
  team?: Team;
  category?: FeedbackCategory;
  page?: keyof typeof LOCATIONS;
  country?: string;
  search?: string;
}

function timestamp(input: string) {
  return new Date(input).toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function StateTag({ status }: { status: Status }) {
  return <StatusTag tone={status === 'done' ? 'ok' : status === 'followup' ? 'warn' : status === 'open' ? 'new' : 'neutral'}>
    {STATUS[status]}
  </StatusTag>;
}

type Post = typeof feedbackPost;

function FeedbackDetail({ id, onClose, changed, post }: {
  id: string; onClose: () => void; changed: () => void; post: Post;
}) {
  const { message, modal } = App.useApp();
  const [entry, setEntry] = useState<Entry>();
  const [status, setStatus] = useState<Status>('open');
  const [team, setTeam] = useState<Team>('product');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const saveLock = useRef(false);
  const dirty = Boolean(entry && (status !== entry.status || team !== entry.team || note.trim()));
  const closing = status === 'done' && entry?.status !== 'done';

  useEffect(() => {
    let active = true;
    setError('');
    void post<Entry>('/api/feedback/detail', { id }).then(data => {
      if (!active) return;
      setEntry(data);
      setStatus(data.status);
      setTeam(data.team);
    }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [id, retry, post]);

  const save = async () => {
    if (!entry || !dirty || saveLock.current) return;
    if (closing && !note.trim()) return setError('请填写处理结果后再完成反馈。');
    saveLock.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await post<Entry>('/api/feedback/update', {
        id, version: entry.version, status, team, note: note.trim(),
      });
      setEntry(next);
      setNote('');
      changed();
      message.success('已保存处理记录');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请稍后重试。');
    } finally {
      saveLock.current = false;
      setBusy(false);
    }
  };
  const close = () => {
    if (saveLock.current) return;
    if (!dirty) return onClose();
    modal.confirm({
      title: '放弃未保存的处理记录？', okText: '放弃修改', cancelText: '继续处理',
      autoFocusButton: 'cancel', onOk: onClose,
    });
  };
  return (
    <Drawer open width="min(480px, 100vw)" title={'反馈详情 · ' + id}
      onClose={close} keyboard={!busy} maskClosable={!busy} closable={!busy} rootClassName="pa-feedback"
      styles={{ body: { padding: 0 }, footer: { padding: space.base } }}
      footer={
        <>
          {error && <div role="alert" className="pa-feedback-error">{error}</div>}
          <div className="pa-feedback-actions">
            <Button disabled={busy} onClick={close}>关闭</Button>
            {entry ? <Button type="primary" disabled={!dirty} loading={busy} onClick={save}>保存处理</Button>
              : error && <Button onClick={() => setRetry(n => n + 1)}>重试</Button>}
          </div>
        </>
      }>
      <div className="pa-feedback-body">
        {!entry && !error && <Spin />}
        {entry && (
          <div className="pa-feedback-editor">
            <div>
              <div className="pa-feedback-line">
                <strong>{CATEGORIES[entry.category]} · {entry.issue}</strong>
                <StateTag status={entry.status} />
              </div>
              <div className="pa-feedback-caption tnum">提交于 {timestamp(entry.created)}</div>
              <p className="pa-feedback-text">{entry.description}</p>
              {entry.amount && <p className="tnum">反馈人看到的价格　{entry.amount} {entry.currency}</p>}
              {safeHttpUrl(entry.productUrl) && <a className="pa-feedback-text" href={safeHttpUrl(entry.productUrl)} target="_blank"
                rel="noopener noreferrer nofollow" referrerPolicy="no-referrer">{entry.productUrl}</a>}
              <div className="pa-feedback-contact">回访联系人　{entry.name}　工号 {entry.employeeId}</div>
              {entry.context ? <ContextPreview value={entry.context} /> : <div className="pa-feedback-caption">未关联页面</div>}
            </div>
            <div className="pa-feedback-pair pa-feedback-divider">
              <div className="pa-feedback-field">
                <span>处理组</span>
                <Select aria-label="处理组" value={team} options={optionsFor(TEAM)} disabled={busy} onChange={setTeam} />
              </div>
              <div className="pa-feedback-field">
                <span>处理状态</span>
                <Select aria-label="处理状态" value={status} disabled={busy}
                  options={optionsFor(STATUS).map(o => entry.status === 'done' && o.value === 'open' ? { ...o, label: '重新打开' } : o)}
                  onChange={next => { setStatus(next); setError(''); }} />
              </div>
            </div>
            <label className="pa-feedback-field">
              {closing ? '处理结果（必填）' : '内部处理记录'}
              <Input.TextArea aria-label="处理记录" value={note} maxLength={500} rows={3} disabled={busy}
                placeholder={closing ? '请记录解决方式和回访结果' : '记录核实情况、转交原因或后续安排'}
                onChange={e => { setNote(e.target.value); setError(''); }} />
            </label>
            <div className="pa-feedback-divider">
              <strong>处理历史</strong>
              {!entry.history.length && <p className="pa-feedback-caption">尚无处理记录</p>}
              {entry.history.map((event, index) => (
                <div className="pa-feedback-event" key={entry.version - index}>
                  <div className="pa-feedback-line">
                    <span>{event.actor} · {TEAM[event.team]} · {STATUS[event.status]}</span>
                    <span className="pa-feedback-caption tnum">{timestamp(event.updated)}</span>
                  </div>
                  {event.note && <div className="pa-feedback-text">{event.note}</div>}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Drawer>
  );
}

export default function FeedbackPage({ onFiltersChange, post = feedbackPost }: {
  onFiltersChange?: (filters: FeedbackFilters) => void;
  post?: Post;
}) {
  const [query, setQuery] = useState<Query>({ offset: 0 });
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState<{ items: Item[]; total: number }>({ items: [], total: 0 });
  const [selected, setSelected] = useState<string>();
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion(v => v + 1);
  const filtered = Boolean(query.search || query.status || query.team || query.page || query.category || query.country);
  const patch = (part: Partial<Query>) => setQuery(prev => ({ ...prev, offset: 0, ...part }));

  // Free-text searches can contain names and employee IDs. Only expose the five dropdowns.
  useEffect(() => {
    onFiltersChange?.({
      country: query.country, ticketState: query.status, ticketTeam: query.team,
      ticketCategory: query.category, ticketPage: query.page,
    });
  }, [onFiltersChange, query.country, query.status, query.team, query.category, query.page]);

  useEffect(() => {
    let active = true;
    setError('');
    setLoading(true);
    void post<typeof data>('/api/feedback/inbox', query).then(response => {
      if (!active) return;
      if (response.total > 0 && response.total <= query.offset) {
        setQuery(prev => ({ ...prev, offset: 0 }));
        return;
      }
      setData(response);
    }).catch(err => {
      if (active) {
        setError(err.message);
        setData({ items: [], total: 0 });
      }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query, version, post]);

  return (
    <div className="lpl-admin-page pa-feedback-inbox">
      <AdminProvider>
        <AdminPageHeader title="反馈管理" meta={loading ? '加载中' : error ? '' : '共 ' + data.total + ' 条'}
          extra={<Button icon={<ReloadOutlined />} onClick={refresh} loading={loading}>刷新</Button>} />
        <AdminFilterBar>
          <Input.Search placeholder="编号、姓名、工号、内容" aria-label="搜索反馈" allowClear maxLength={80}
            value={search} style={{ width: 232 }} onChange={e => setSearch(e.target.value)}
            onSearch={value => patch({ search: value.trim() || undefined })} />
          <Select aria-label="按处理状态筛选" placeholder="全部状态" allowClear style={{ width: 108 }}
            options={optionsFor(STATUS)} value={query.status} onChange={status => patch({ status })} />
          <Select aria-label="按反馈类型筛选" placeholder="全部类型" allowClear style={{ width: 124 }}
            options={optionsFor(CATEGORIES)} value={query.category} onChange={category => patch({ category })} />
          <Select aria-label="按处理组筛选" placeholder="全部处理组" allowClear style={{ width: 118 }}
            options={optionsFor(TEAM)} value={query.team} onChange={team => patch({ team })} />
          <Select aria-label="按关联页面筛选" placeholder="全部页面" allowClear style={{ width: 140 }}
            options={optionsFor(LOCATIONS)} value={query.page} onChange={page => patch({ page })} />
          <Select aria-label="按国家筛选" placeholder="全部国家" allowClear showSearch optionFilterProp="label"
            style={{ width: 112 }} options={countryOptions()} value={query.country} onChange={country => patch({ country })} />
          <Button type="text" onClick={() => { setSearch(''); setQuery({ offset: 0 }); }}>重置</Button>
        </AdminFilterBar>
        <div className="lpl-admin-content-pad">
          <Table<Item> className="lpl-admin-table" size="small" rowKey="id" tableLayout="fixed"
            dataSource={data.items} loading={loading} scroll={{ x: 1020 }}
            pagination={{ total: data.total, pageSize: 25, current: query.offset / 25 + 1,
              showSizeChanger: false, hideOnSinglePage: true, onChange: page => patch({ offset: (page - 1) * 25 }) }}
            locale={{ emptyText: error ? <span role="alert" style={{ color: color.error }}>{error}</span>
              : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={loading ? '加载中' : filtered ? '暂无匹配的反馈' : '暂未收到反馈'} /> }}
            columns={[
              { title: '状态', dataIndex: 'status', width: 84, render: status => <StateTag status={status} /> },
              { title: '问题类型', dataIndex: 'issue', width: 106,
                render: (issue: string, item) => issue === '其他' ? (item.category === 'price' ? '其他采集问题' : '其他功能问题') : issue },
              { title: '反馈内容', dataIndex: 'description', ellipsis: true, render: (text: string, item) =>
                <button type="button" className="pa-feedback-open" title={text} onClick={() => setSelected(item.id)}>{text}</button> },
              { title: '关联页面', dataIndex: 'page', width: 134, render: (page: Item['page']) => LOCATIONS[page] },
              { title: '国家', dataIndex: 'country', width: 92, render: code => code ? countryNameOf(code) : '—' },
              { title: '处理组', dataIndex: 'team', width: 108, render: (team: Team) => TEAM[team] },
              { title: '最近更新', dataIndex: 'updated', width: 145, render: timestamp },
              { title: '操作', width: 70, render: (_, item) =>
                <Button type="link" size="small" aria-label={'处理 ' + item.id} onClick={() => setSelected(item.id)}>处理</Button> },
            ]} />
        </div>
      </AdminProvider>
      {selected && <FeedbackDetail id={selected} onClose={() => setSelected(undefined)} changed={refresh} post={post} />}
    </div>
  );
}
