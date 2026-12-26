import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { renderHandedTaskCard } from '../../src/card/jellit-card.js';
import { pays } from '../../src/jellit/pays.js';

describe('what costs money', () => {
  it.each([
    '付款', '付500块给师傅', '买票', '买两张去上海的票', '交房租', '续保险', '充话费', '给儿子交学费', '办张健身卡', '买 单',
    '给房东打钱', '还花呗', '还信用卡', '还房贷', '还小王两百块', '给师傅转50', '发红包', '给侄子包个红包', '请大家吃饭',
    '打车去机场', '叫个外卖', '点外卖', '加满油', '租辆车', '订酒店', '寄快递', '订阅 Netflix', '续 Spotify',
    '購買機票', '繳電費', '還信用卡', '還花唄', '匯款給房東', '轉帳五百', '掛號', '訂高鐵票', '包車去山裡',
    'Renew Netflix', 'pay rent', 'Order a cake', 'pick up milk', 'Venmo mom', 'send Tom $50', 'lend Sam 20 dollars', 'book a table', 'Take an Uber to the airport', 'subscribe to Notion',
    '帮我买两张去上海的票', '交这个月的房租', '把信用卡还了', '订周五的酒店', '给小王转 200 块', '充值话费', '续费域名', '开通会员', '点外卖下单', '付款给设计师', 'Buy a birthday gift', 'pay the electricity bill', 'Book a flight to Boston', 'order groceries', 'transfer $50 to Sam', 'renew the domain',
  ])('found: %s', (words) => expect(pays(words)).toBe(true));
  it.each([
    '修改付款条款', '修改付款的条款', '修改付款條款', '付款流程文档校对', '修支付接口的报错', '整理买家反馈', '整理付费用户的反馈', '整理購物清單',
    '写周报', '还书', '还要写总结', '给小林回电话', '写一封回信', '提交报告', '修订合同', '确定会议时间', '把花的照片发给妈妈', '出租车发票整理', '转发给小李', '把会议纪要转给小张', '约小明周末吃饭', '打印三份讲义',
    'pay attention to the slides', 'renew the TLS certificate', 'book a meeting room', 'in order to finish the draft', 'order the list by date', 'subscribe to the newsletter',
    '把上周的数据整理成表', '修好支付接口的报错', '给登录页加测试', '修订合同第三章', '画付款流程图', '看看付费功能的转化数据', '预定义变量改个名字', 'fix the payment page', 'pay attention to the failing test', 'check out the main branch', 'sort these in order', 'transfer the notes to markdown', 'refactor the payload parser',
  ])('fine: %s', (words) => expect(pays(words)).toBe(false));

  it('is the list of JellIt, unchanged', async () => {
    const ours = await readFile(new URL('../../src/jellit/pays.ts', import.meta.url), 'utf8');
    // The fingerprint of the same part of the list in JellIt.
    expect(createHash('sha256').update(ours.slice(ours.indexOf('/** Traditional characters'))).digest('hex'))
      .toBe('3f40c8f6457f5dd76d505d1874ea39fad6ddfd98e5d108935e8f820348aee051');
  });

  it('is said on the card, below every word of the task', () => {
    const card = (title: string, what: string) => JSON.stringify(renderHandedTaskCard({ id: 't', title, what }, { scope: 'oc', agent: 'A', cwd: '/x', from: 'JellIt' }));
    const what = `${'很长的一段话。'.repeat(560)}最后买两张去上海的票`;
    const long = card('安排周末', what);
    expect(long).toContain(what);
    expect(long.indexOf('这件事可能要花钱')).toBeGreaterThan(long.indexOf('去上海的票'));
    expect(long.indexOf('这件事可能要花钱')).toBeLessThan(long.indexOf('/jellit do t'));
    // Feishu refuses a card above 30 KB, which it gets as a string within a string.
    expect(Buffer.byteLength(JSON.stringify(long))).toBeLessThan(30_000);
    expect(card('订酒店', '周五入住')).toContain('This may cost money');
    expect(card('给小林回信', '说周五可以')).not.toContain('花钱');
  });
});
