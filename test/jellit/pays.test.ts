import { describe, expect, it } from 'vitest';
import { renderHandedTaskCard } from '../../src/card/jellit-card.js';
import { pays } from '../../src/jellit/pays.js';

describe('what costs money', () => {
  it.each([
    '帮我买两张去上海的票', '交这个月的房租', '把信用卡还了', '订周五的酒店', '给小王转 200 块', '充值话费', '续费域名', '开通会员', '点外卖下单', '付款给设计师',
    'Buy a birthday gift', 'pay the electricity bill', 'Book a flight to Boston', 'order groceries', 'transfer $50 to Sam', 'renew the domain',
  ])('refused: %s', (words) => expect(pays(words)).toBe(true));
  it.each([
    '把上周的数据整理成表', '修好支付接口的报错', '整理买家反馈', '给登录页加测试', '修订合同第三章', '画付款流程图', '看看付费功能的转化数据', '预定义变量改个名字',
    'fix the payment page', 'pay attention to the failing test', 'check out the main branch', 'sort these in order', 'transfer the notes to markdown', 'refactor the payload parser',
  ])('fine: %s', (words) => expect(pays(words)).toBe(false));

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
