import { Trans } from 'react-i18next';
import { GUIDE_VALUES } from '../guide-content';

const COMPONENTS = { b: <b className="font-semibold [overflow-wrap:anywhere] text-foreground" /> };

/** Guide copy with on-screen labels marked as <b>…</b> in the locale files. */
export function GuideText({ k }: { k: string }) {
  return <Trans ns="guide" i18nKey={k} components={COMPONENTS} values={GUIDE_VALUES} />;
}
