import usePageViewState from '../../state/usePageViewState';

type LabelMode = 'detail' | 'compact';

// The setting is shared across dashboard views. Only exceptions are local to
// a panel, keyed by its identity rather than its position or visibility.
export function useCurveLabels(scope: string) {
  const [labelMode, setDefault] = usePageViewState<LabelMode>('dashboard.labelMode', () => 'compact',
    (v): v is LabelMode => v === 'detail' || v === 'compact');
  const [exceptions, setExceptions] = usePageViewState<string[]>('dashboard.labelExceptions', () => [],
    (v): v is string[] => Array.isArray(v) && v.every(key => typeof key === 'string'));

  const id = (key: string) => scope + ':' + key;
  const modeFor = (key: string): LabelMode => exceptions.includes(id(key))
    ? labelMode === 'detail' ? 'compact' : 'detail'
    : labelMode;

  function toggleLabels(key: string) {
    const panel = id(key);
    setExceptions(prev => prev.includes(panel) ? prev.filter(k => k !== panel) : [...prev, panel]);
  }

  function setLabelMode(mode: LabelMode) {
    setDefault(mode);
    setExceptions([]);
  }

  function settingsMode(panels: readonly { key: string }[]) {
    const first = panels.length ? modeFor(panels[0].key) : labelMode;
    return panels.some(p => modeFor(p.key) !== first) ? 'mixed' as const : first;
  }

  return { labelMode, setLabelMode, modeFor, toggleLabels, settingsMode };
}
