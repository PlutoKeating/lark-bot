import { experienceUrl } from '../platform/experience.js';
import { localizedCard } from './i18n.js';
import { body, link, md } from './kit.js';

/** Only a link: nothing is sent before the person writes something there and sends it. */
export function renderExperienceCard(): object {
  return localizedCard({
    zhCn: { summary: '说说用得怎么样', body: body(md('写一句就行，不用登录。你点发送之前，什么都不会发出去。'), link('说说用得怎么样', experienceUrl())) },
    enUs: { summary: 'Tell us how it feels', body: body(md('One line is enough, no sign-in. Nothing is sent before you press send.'), link('Tell us how it feels', experienceUrl())) },
  });
}
