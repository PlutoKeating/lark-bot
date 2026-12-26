/**
 * Whether the words ask for money to be spent. JellIt looks with the same list before it hands anything over and hands
 * nothing of the kind; it cannot look at words that are sealed already, so they are looked at once more where they are opened.
 */
const ABOUT = '(?!页|接口|功能|模块|流程|回调|逻辑|按钮|状态|方式|组件|网关|测试|代码|失败|成功|记录|数据)';
const PAYS = [
  new RegExp(`付(?:款|钱|费|账|清|掉|定金|首付)${ABOUT}|(?:支付|缴费|交费|充值|下单|结账|续费|续订|转账|汇款|打款|还款|打赏|捐款|投注)${ABOUT}`),
  /买(?![家方卖])|订阅.{0,8}(?:会员|套餐)|开(?:通)?.{0,4}会员/,
  /信用卡.{0,4}还(?![有是没要能])|(?:[交缴付]|还(?![有是没能])).{0,6}(?:房租|水费|电费|水电|燃气费|话费|网费|学费|物业费|信用卡|罚款|税款|月供|房贷)/,
  /(?<![修装校])[订抢].{0,10}(?:机票|车票|船票|门票|电影票|票|酒店|民宿|房间|外卖|餐厅|位子|座位)/,
  /[给向].{0,10}转.{0,8}(?:元|块|钱|\d)/,
  /\b(?:buy|purchase|donate|pre-?order|top ?up)\b|\bpay\b(?! attention)|\bcheck out\b.{0,20}\bcart\b/i,
  /\b(?:book|reserve)\b.{0,30}\b(?:flight|hotel|ticket|train|table|room)s?\b|\border\b.{0,30}\b(?:food|pizza|groceries|takeout|online)\b/i,
  /\b(?:transfer|send|wire)\b.{0,30}(?:[$€£¥]|\b(?:money|dollars?|usd|rmb|yuan)\b)/i,
  /\b(?:subscribe|renew)\b.{0,30}\b(?:subscription|plan|pro|premium|membership|domain|licen[cs]e)\b/i,
];
export const pays = (words: string): boolean => PAYS.some((pattern) => pattern.test(words));
