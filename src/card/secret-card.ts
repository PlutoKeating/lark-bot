import type { SecretRequest } from '../secret/registry.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, form, header, input as textInput, md, note } from './kit.js';

export function renderSecretCard({ id, scope }: SecretRequest): object {
  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    const title = zh ? '更换 App Secret' : 'Replace the App Secret';
    return {
      summary: title,
      header: header(title, 'orange'),
      body: body(
        md(zh
          ? '机器人用它连接飞书。在飞书开放平台打开这个应用，从「凭证与基础信息」复制'
          : 'The bot connects to Feishu/Lark with it. Copy it from “Credentials & Basic Info” of this app on the open platform'),
        form(
          `form-${id}`,
          textInput('secret', zh ? '粘贴到这里' : 'Paste it here', { input_type: 'password' }),
          button(zh ? '保存' : 'Save', { cmd: 'secret-submit', id, scope }, { type: 'primary', submitAs: `submit-${id}` }),
        ),
        button(zh ? '取消' : 'Cancel', { cmd: 'secret-cancel', id, scope }),
        note(zh ? '只保存在你的电脑，不会发给 agent' : 'Stays on your computer; never sent to the agent'),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
