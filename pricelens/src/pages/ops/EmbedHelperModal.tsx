// ============================================================
// 浏览器页内直接预览助手（Chrome / Edge Manifest V3 扩展）离线下载与安装引导弹窗
// ============================================================
import { App, Modal } from 'antd';
import { isServiceMode } from '../../data/serviceMode';
import { opsEmbedExtensionDownloadUrl } from './opsApi';

export interface EmbedHelperModalProps {
  open: boolean;
  helperVersion: string;
  onRecheck: () => boolean;
  onClose: () => void;
}

export default function EmbedHelperModal({
  open,
  helperVersion,
  onRecheck,
  onClose,
}: EmbedHelperModalProps) {
  const { message } = App.useApp();
  const installed = Boolean(helperVersion);

  const handleDownload = (): void => {
    if (!isServiceMode()) {
      message.info('当前为只读静态预览模式，请在本地或内网服务版中下载扩展包');
      return;
    }
    const a = document.createElement('a');
    a.href = opsEmbedExtensionDownloadUrl();
    a.download = 'PriceAgent-网页预览助手.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    message.success('已开始下载扩展包，解压后按下方 3 步加载即可');
  };

  const handleCopyUrl = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      message.success(`已复制 ${text}，粘贴到浏览器地址栏打开`);
    } catch {
      message.info(`请直接在浏览器地址栏输入：${text}`);
    }
  };

  const handleCheck = (): void => {
    const ok = onRecheck();
    if (ok) {
      message.success(`已检测到页内预览助手 v${helperVersion || '1.0.0'}，可直接页内预览`);
    } else {
      window.setTimeout(() => {
        const live = document.documentElement.dataset.pricelensEmbedHelper || '';
        if (live) {
          message.success(`已检测到页内预览助手 v${live}，可直接页内预览`);
        } else {
          message.info('暂未检测到扩展；加载扩展后请按 F5 刷新本页');
        }
      }, 220);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={560}
      destroyOnHidden
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontWeight: 600, fontSize: 15 }}>开启页内直接预览（Chrome / Edge 扩展）</span>
          <span className={`lpl-ops-pill ${installed ? 'lpl-ops-pill-ok' : 'lpl-ops-pill-muted'}`}>
            {installed ? `已就绪 v${helperVersion}` : '未安装'}
          </span>
        </div>
      }
      footer={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              data-testid="ops-embed-helper-download"
              className="lpl-ops-btn lpl-ops-btn-primary"
              onClick={handleDownload}
            >
              下载扩展包（.zip）
            </button>
            <button
              type="button"
              data-testid="ops-embed-helper-recheck"
              className="lpl-ops-btn"
              onClick={handleCheck}
            >
              重新检测
            </button>
          </div>
          <button type="button" className="lpl-ops-btn" onClick={onClose}>
            关闭
          </button>
        </div>
      }
    >
      <div data-testid="ops-embed-helper-modal" className="lpl-embed-guide">
        <div className="lpl-embed-guide-intro">
          安装一次性轻扩展后，Shopee / Lazada / Amazon 等电商页将直接显示在右侧栏中，且浏览跳转商品页后可一键回填链接（无需手动复制粘贴）。
        </div>

        <ol className="lpl-embed-guide-steps">
          <li>
            <strong>下载并解压：</strong>
            点下方「下载扩展包（.zip）」，解压到本地固定目录（例如 <strong>D:\PriceAgent-Helper</strong>，加载后请勿删除）。
          </li>
          <li>
            <strong>在浏览器加载：</strong>
            打开{' '}
            <button
              type="button"
              className="lpl-ops-btn-link"
              onClick={() => void handleCopyUrl('chrome://extensions')}
            >
              chrome://extensions
            </button>
            {' '}或{' '}
            <button
              type="button"
              className="lpl-ops-btn-link"
              onClick={() => void handleCopyUrl('edge://extensions')}
            >
              edge://extensions
            </button>
            ，打开右上角「开发者模式」→ 点「加载已解压的扩展程序」→ 选中解压出的 <strong>pricelens-embed-helper</strong> 文件夹。
          </li>
          <li>
            <strong>刷新本页自动生效：</strong>
            回到本页面按 F5 刷新（或点下方「重新检测」），右侧栏将自动启用页内预览与新链一键捕获。
          </li>
        </ol>

        <div className="lpl-embed-guide-note">
          安全边界：规则仅绑定当前 PriceAgent 标签页的右侧子框架，关闭标签页或离开本站点即自动撤销，对其他网页零影响；不读密码、不外传数据，内网完全离线可用。若个别站点强校验登录态，仍可随时点「联动右窗 ↗」并用同一扩展一键捕获链接。
        </div>
      </div>
    </Modal>
  );
}
