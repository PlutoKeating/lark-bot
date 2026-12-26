import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, header, note, text } from './kit.js';

/** What went wrong and the way to go on. The message is still in the job ledger, so nobody has to type it again. */
export function renderRunFailedCard(detail: string | undefined, messageIds: readonly string[], scope: string): object {
  const variant = (locale: CardLocale) => {
    const t = (zh: string, en: string): string => locale === 'zh_cn' ? zh : en;
    const title = t('运行失败', 'Run failed');
    return {
      summary: title,
      header: header(title, 'orange'),
      body: body(
        text(detail ?? t('未知错误', 'unknown error')),
        note(t('你的话还留着。已经做过的步骤可能会再做一遍。', 'Your message is kept. Steps already taken may be taken again.')),
        button(t('再试一次', 'Try again'), { cmd: 'console', line: `/jobs retry ${messageIds.join(' ')}`, quiet: true, scope }, { type: 'primary' }),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
