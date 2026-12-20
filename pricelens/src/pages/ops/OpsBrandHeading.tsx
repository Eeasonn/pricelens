import { brandColorOf, color } from '../../theme/tokens';

interface Props {
  section: 'pre' | 'post';
  brand: string;
  columns: number;
  count: number;
}

export default function OpsBrandHeading({ section, brand, columns, count }: Props) {
  return (
    <tr className="lpl-ops-brand-row">
      <th scope="rowgroup" colSpan={columns} data-testid={`${section}-brand-${brand}`}>
        <span className="lpl-ops-brand-label">
          <span className="lpl-tree-dot" style={{ background: brandColorOf(brand) }} />
          {brand}
          <span className="lpl-ops-meta" style={{ color: color.body }}>{count} {section === 'pre' ? '款产品' : '条'}</span>
        </span>
      </th>
    </tr>
  );
}
