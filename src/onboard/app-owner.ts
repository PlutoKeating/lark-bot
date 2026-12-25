import type { LarkChannel } from '@larksuite/channel';

/** Whoever owns the app in Feishu's developer console, as this app knows them. */
export async function appOwner(channel: Pick<LarkChannel, 'rawClient'>, appId: string): Promise<string | undefined> {
  const { data } = await channel.rawClient.request<{
    data?: { app?: { creator_id?: string; owner?: { owner_id?: string } } };
  }>({
    method: 'GET',
    url: `/open-apis/application/v6/applications/${appId}`,
    params: { lang: 'zh_cn', user_id_type: 'open_id' },
  });
  return data?.app?.owner?.owner_id ?? data?.app?.creator_id;
}
