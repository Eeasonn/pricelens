import { useRef, useState } from 'react';
import { App, Button, Drawer, Form, Input, Radio, Select } from 'antd';
import { CheckCircleOutlined, EditOutlined, InfoCircleOutlined, LinkOutlined } from '@ant-design/icons';
import { dimRegion } from '../data';
import { safeHttpUrl } from '../dataModel/safeUrl';
import { useFilters } from '../state/FiltersContext';
import { useChartContent } from '../state/chartContent';
import { useOptionalSlotUi } from '../components/ProductPicker/slotUi';
import { color, space } from '../theme/tokens';
import { feedbackEndpoint, newRequestId, submitFeedback } from './api';
import { cleanContext, CATEGORIES, ISSUES, optionsFor, type FeedbackCategory, type FeedbackContext, type Submission } from './schema';
import { dashboardContext, uniqueStrings } from './context';
import ContextEditor, { ContextPreview } from './ContextEditor';
import './feedback.css';

function validProductUrl(raw?: string) {
  if (!raw?.trim()) return true;
  try {
    const url = new URL(safeHttpUrl(raw));
    const privateKey = /^(token|access_token|api_?key|authorization|auth|secret|password|session(id)?|((x-amz-|x-cos-|q-)?signature))$/i;
    return !url.username && !url.password && url.hostname.includes('.') &&
      !Array.from(url.searchParams.keys()).some(key => privateKey.test(key));
  } catch {
    return false;
  }
}

function descriptionPrompt(category: FeedbackCategory, issue?: string) {
  if (category === 'price') {
    if (issue === '新增覆盖') return '希望增加哪个国家、平台或产品？请说明用途和期望采集频率。';
    if (issue === '采集频率') return '哪些价格需要更频繁地采集？希望在什么时间更新？';
    return '请写明国家、平台、产品和时间，以及看到的价格或缺采情况。';
  }
  if (issue === '功能异常') return '你做了什么操作？实际出现了什么情况？原本期待什么结果？';
  return '你想完成什么操作？在哪里遇到了困难？希望如何改进？';
}

const required = (label: string) => ({ required: true, whitespace: true, message: '请填写' + label });

export default function FeedbackDrawer({ source, onClose }: { source?: FeedbackContext; onClose: () => void }) {
  const { modal } = App.useApp();
  const { state } = useFilters();
  const { priceSubview, activeComparison } = useChartContent();
  const mergeView = useOptionalSlotUi()?.mergeView ?? false;
  const [form] = Form.useForm<Submission>();
  const [category, setCategory] = useState<FeedbackCategory>('system');
  const [associated, setAssociated] = useState<FeedbackContext>();
  const [draft, setDraft] = useState<FeedbackContext>();
  const [receipt, setReceipt] = useState<string>();
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const last = useRef<{ body: string; requestId: string }>();
  const body = useRef<HTMLDivElement>(null);
  const issue = Form.useWatch('issue', form);
  const available = Boolean(feedbackEndpoint());
  const current = () => cleanContext(source ?? dashboardContext(state, priceSubview, mergeView, activeComparison?.current));
  const currencies = uniqueStrings(['USD', ...dimRegion.map(r => r.currency ?? '')]).sort();
  const localCurrency = dimRegion.find(r => r.country_code === (source?.filters?.country ?? state.countryCode))?.currency;

  const changeEditor = (value?: FeedbackContext) => {
    setDraft(value);
    if (body.current) body.current.scrollTop = 0;
  };
  const close = () => {
    if (busy.current) return;
    if (draft) return changeEditor();
    if (receipt || (!form.isFieldsTouched() && !associated)) return onClose();
    modal.confirm({
      title: '放弃已填写的反馈？', content: '关闭后将清除姓名、工号和本次反馈内容。',
      okText: '放弃反馈', cancelText: '继续填写', autoFocusButton: 'cancel', onOk: onClose,
    });
  };

  const submit = async (values: Submission) => {
    if (busy.current || draft || !available) return;
    const payload: Submission = {
      name: values.name.trim(), employeeId: values.employeeId.trim(), category,
      issue: values.issue, description: values.description.trim(),
    };
    if (associated) payload.context = associated;
    if (category === 'price') {
      if (values.productUrl?.trim()) payload.productUrl = safeHttpUrl(values.productUrl);
      if (values.amount?.trim()) {
        payload.amount = values.amount.trim();
        payload.currency = values.currency;
      }
    }
    busy.current = true;
    setSending(true);
    setError('');
    try {
      const bodyText = JSON.stringify(payload);
      if (last.current?.body !== bodyText) last.current = { body: bodyText, requestId: newRequestId() };
      const id = await submitFeedback(last.current.requestId, payload);
      last.current = undefined;
      form.resetFields();
      setReceipt(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '未提交成功，请重试。');
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  const footer = (
    <div className="pa-feedback-footer">
      {error && !draft && <div role="alert" className="pa-feedback-error">{error}</div>}
      <div className="pa-feedback-actions">
        {receipt ? <Button type="primary" onClick={onClose}>完成</Button> : draft ? (
          <>
            <Button onClick={() => changeEditor()}>取消</Button>
            <Button type="primary" onClick={() => {
              setAssociated(cleanContext(draft));
              setError('');
              changeEditor();
            }}>保存关联</Button>
          </>
        ) : (
          <>
            <Button disabled={sending} onClick={close}>取消</Button>
            <Button type="primary" loading={sending} disabled={!available} onClick={() => form.submit()}>提交反馈</Button>
          </>
        )}
      </div>
    </div>
  );

  return (
    <Drawer open width="min(460px, 100vw)" rootClassName="pa-feedback" onClose={close}
      keyboard={!sending} maskClosable={!sending} closable={!sending}
      title={draft ? (associated ? '编辑关联页面' : '选择关联页面') : '问题反馈'}
      styles={{ body: { padding: 0, overflow: 'hidden' }, footer: { padding: space.base } }} footer={footer}>
      <div ref={body} className="pa-feedback-body">
        {receipt ? (
          <div role="status" className="pa-feedback-receipt">
            <CheckCircleOutlined aria-hidden style={{ fontSize: 32 }} />
            <h2>反馈已收到，感谢支持！</h2>
            <p>反馈编号 <strong className="tnum">{receipt}</strong></p>
            <p>已交给{category === 'price' ? '价格采集组' : '产品开发组'}跟进，请保留编号以便查询。</p>
          </div>
        ) : (
          <>
            {draft && <ContextEditor value={draft} current={current()} onChange={setDraft} />}
            <div hidden={Boolean(draft)}>
              <div className="pa-feedback-notice" style={{ color: color.warningInk, background: color.warningSoft }}>
                <InfoCircleOutlined aria-hidden />
                <div>
                  <strong>PriceAgent 是外部部署的 Beta 版</strong>
                  {available
                    ? <div>请填写姓名和工号，方便我们回访。信息不全将无法联系你跟进建议，感谢支持！</div>
                    : <div role="status">当前站点尚未接通反馈服务，暂时无法提交。请勿填写个人信息。</div>}
                </div>
              </div>
              <Form form={form} layout="vertical" autoComplete="off" disabled={sending || !available}
                initialValues={{ currency: localCurrency ?? 'USD' }} onFinish={submit} onValuesChange={() => setError('')}
                scrollToFirstError={{ block: 'center', focus: true }} name="priceagent-feedback">
                <div className="pa-feedback-pair">
                  <Form.Item name="name" label="姓名" rules={[required('姓名')]}>
                    <Input maxLength={40} placeholder="请输入姓名" autoComplete="off" />
                  </Form.Item>
                  <Form.Item name="employeeId" label="工号" rules={[required('工号'),
                    { pattern: /^[A-Za-z0-9][A-Za-z0-9._-]*$/, message: '请检查工号格式' }]}>
                    <Input maxLength={32} placeholder="请输入工号" autoComplete="off" />
                  </Form.Item>
                </div>
                <Form.Item label="反馈类型">
                  <Radio.Group aria-label="反馈类型" className="pa-feedback-types" optionType="button"
                    options={optionsFor(CATEGORIES)} value={category} onChange={e => {
                      setCategory(e.target.value);
                      form.resetFields(['issue']);
                      setError('');
                    }} />
                </Form.Item>
                <Form.Item name="issue" label="问题类型" rules={[{ required: true, message: '请选择问题类型' }]}>
                  <Select placeholder="选择最符合的一项" options={ISSUES[category].map(value => ({ value, label: value }))} />
                </Form.Item>
                <Form.Item name="description" label="问题或建议" rules={[required('问题或建议')]}>
                  <Input.TextArea rows={4} maxLength={500} showCount placeholder={descriptionPrompt(category, issue)} />
                </Form.Item>
                {category === 'price' && (
                  <>
                    <div className="pa-feedback-pair">
                      <Form.Item name="amount" label="实际价格（选填）" rules={[{
                        validator: (_, value?: string) => !value?.trim() ||
                          (/^[0-9]{1,11}(\.[0-9]{1,4})?$/.test(value.trim()) && Number(value) > 0)
                          ? Promise.resolve() : Promise.reject(new Error('请输入大于零的价格，最多 4 位小数')),
                      }]}>
                        <Input inputMode="decimal" placeholder="商品页显示的价格" maxLength={16} />
                      </Form.Item>
                      <Form.Item name="currency" label="实际价格币种">
                        <Select showSearch options={currencies.map(value => ({ value, label: value }))} />
                      </Form.Item>
                    </div>
                    <Form.Item name="productUrl" label="商品链接（选填）" rules={[{
                      validator: (_, value) => validProductUrl(value) ? Promise.resolve() : Promise.reject(new Error('请填写不含登录信息、令牌或签名的公开商品链接')),
                    }]}>
                      <Input type="url" placeholder="请粘贴公开商品页链接" maxLength={2048} />
                    </Form.Item>
                  </>
                )}
                <div className="pa-feedback-divider">
                  <div className="pa-feedback-line">
                    <strong>关联页面 <span className="pa-feedback-caption">选填</span></strong>
                    {associated && (
                      <div>
                        <Button type="link" size="small" aria-label="编辑关联页面" icon={<EditOutlined />}
                          onClick={() => changeEditor(associated)}>编辑</Button>
                        <Button type="text" size="small" aria-label="移除关联" onClick={() => {
                          setAssociated(undefined);
                          setError('');
                        }}>移除</Button>
                      </div>
                    )}
                  </div>
                  {associated ? <ContextPreview value={associated} /> : (
                    <div className="pa-feedback-links">
                      <Button size="small" icon={<LinkOutlined />} onClick={() => setAssociated(current())}>带入当前页面</Button>
                      <Button type="link" size="small" onClick={() => changeEditor({ page: source?.page ?? 'dashboard', filters: {} })}>
                        选择页面与筛选
                      </Button>
                    </div>
                  )}
                </div>
              </Form>
            </div>
          </>
        )}
      </div>
    </Drawer>
  );
}
