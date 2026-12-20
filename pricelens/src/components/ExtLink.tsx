import type { CSSProperties, MouseEventHandler, ReactNode } from 'react';
import { ExportOutlined } from '@ant-design/icons';
import { safeHttpUrl } from '../dataModel/safeUrl';
import { color } from '../theme/tokens';

export interface ExtLinkProps {
  href: string;
  children?: ReactNode;
  title?: string;
  style?: CSSProperties;
  className?: string;
  ariaLabel?: string;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
}

export default function ExtLink({ href, children, title, style, className, ariaLabel, onClick }: ExtLinkProps) {
  const safe = safeHttpUrl(href);
  if (!safe) {
    return (
      <span
        className={className}
        title={title ?? href}
        style={{ color: color.body, display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%', minWidth: 0, ...style }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{children ?? '链接'}</span>
      </span>
    );
  }
  return (
    <a
      href={safe}
      target="_blank"
      rel="noreferrer noopener"
      title={title ?? safe}
      className={className}
      aria-label={ariaLabel}
      onClick={onClick}
      style={{ color: color.link, textDecoration: 'underline', textUnderlineOffset: 2, display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%', minWidth: 0, ...style }}
    >
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{children ?? '链接'}</span>
      <ExportOutlined aria-hidden style={{ fontSize: 11, flexShrink: 0 }} />
    </a>
  );
}
