// Whether words ask for money to be spent. JellIt looks before it hands anything over and hands nothing of the kind, but it
// cannot look at words that are sealed already, so they are looked at once more where they are opened. Everything below is
// JellIt's own list, copied from its commit d9d5dea; change it there first (test/jellit/pays.test.ts).

/** Traditional characters of the words below, each followed by its simplified one. */
const PLAIN = new Map('買买購购錢钱繳缴費费賬账帳账貸贷機机訂订車车單单銀银還还轉转匯汇給给儲储發发紅红續续員员門门電电話话網网學学業业罰罚稅税館馆場场飛飞禮礼報报險险塊块萬万幣币開开閱阅號号價价務务賠赔墊垫請请飯饭租租僱雇雇雇餘余額额債债約约條条協协議议頁页記记錄录統统計计調调試试碼码規规則则說说證证遞递預预掛挂東东唄呗'
  .match(/../gu)!.map(pair => [...pair] as [string, string]));
const plain = (words: string) => words.normalize('NFKC').replace(/./gu, c => PLAIN.get(c) ?? c).replace(/(?<=[\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])/g, '');

/** Talk about paying, not paying: 「修支付接口」「修改付款条款」. */
const ABOUT = '(?!的?(?:页|接口|功能|模块|流程|回调|逻辑|按钮|状态|方式|方案|组件|网关|测试|代码|失败|成功|记录|数据|条款|条件|协议|合同|政策|规则|说明|文档|报告|流水|统计|用户|率|截图))';
/** An amount: 「50 块」「两百元」. */
const SUM = '(?:\\d[\\d.,]*|[一二两三四五六七八九十百千万几]+)\\s*(?:元|万|美元|美金|欧元|港币|英镑|刀|块(?:钱|$|[^\\u4e00-\\u9fff]|给|到|过))';
const FEE = `(?:费|钱|租金|房租|税|月供|房贷|车贷|贷款|罚款|尾款|货款|首付|押金|[定订]金|水电|保险|社保|信用卡|花呗|借呗|白条|账单|欠款)${ABOUT}`;
const BRAND = 'netflix|spotify|youtube|disney|hulu|hbo|icloud|adobe|office|microsoft|chatgpt|claude|notion|copilot|prime|apple|奈飞|网飞|爱奇艺|优酷|腾讯视频|网易云|qq音乐|网盘';

const PAYS = [
  // 付款、交钱
  `付(?:款|钱|费|账|清|掉|[定订]金|首付|押金|尾款|全款|${SUM})${ABOUT}`,
  `(?:支付|缴费|交费|充值|充钱|下单|结账|结清|[买埋]单|刷卡|续费|续订|转账|汇款|还款|还债|还贷|打赏|捐款|投注|下注|垫付|代付|预付|众筹|投保|定投|申购|加仓|挂号|代驾)${ABOUT}`,
  `(?:(?<![提递转移上])[交缴付]|(?<!归)还(?![有是没要能会在得])).{0,6}(?:${FEE}|${SUM})`,
  '(?:信用卡|花呗|借呗|白条|房租|房贷|车贷|水电|[水电网话学]费|贷款|欠款).{0,4}(?:还(?![有是没要能会在得])|[交缴付](?!流))',
  `(?:[花掏出借]|打(?:点|些|笔)?|转(?:点|些|笔)?).{0,4}(?:钱|${SUM})|打款${ABOUT}`,
  `[给向].{0,10}(?:[转打汇]|还(?![有是没要能会在得])).{0,8}(?:元|块|钱|款(?!式)|\\d)`,
  `红包${ABOUT}|随礼|(?:随|凑|交)份子|请.{0,6}(?:吃[饭顿]|客|喝)`,
  // 买
  `买(?![家方卖])|购(?:买|入|置|票|物(?!清单))${ABOUT}|(?:采|选|抢|订|网|代|团)购${ABOUT}|(?:充|冲).{0,4}(?:话费|流量|卡|会员)`,
  '[订抢](?<![修装校].).{0,10}(?:票|酒店|民宿|房间|外卖|餐|位子|座位|包间|蛋糕|花|牛奶|车)|(?<![确决规制设固稳])定.{0,4}(?:机票|车票|酒店|民宿|蛋糕|包间)|[点叫].{0,3}(?:外卖|跑腿)',
  // 车、租、寄
  '打(?:个|辆|一辆)?车|打的(?:去|到|回|士)|叫(?:个|辆|一辆)?(?:车|滴滴)|网约车|滴滴|包车|加满?(?:油站|汽油)|加满油|给车加油|(?<!出)租(?:个|辆|套|一辆|一套)?(?:车|房|办公室|场地)|雇|寄(?:个|一个)?(?:快递|顺丰)',
  // 会员
  `(?:订阅|开(?:通)?|办(?:张|理)?|续).{0,6}(?:会员|套餐|年卡|月卡|健身卡|车险|保险|域名|服务器|租)|(?:订阅|开通|续).{0,4}(?:${BRAND})`,
  // English
  '\\b(?:buy(?:ing)?|purchas(?:e|ing)|donat(?:e|ing)|pre-?order|top ?up|check ?out(?= .{0,20}\\bcart\\b)|repay|remit|venmo|zelle|paypal|cash ?app|rent (?:a|an|the)|hire|uber|lyft|taxi|cab|groceries|go shopping|shop for|chip in|invest in|bail|split the bill|settle (?:the |my )?(?:bill|tab|debt))\\b',
  '\\bpay(?:ing)?\\b(?! (?:attention|respects|heed|a visit))|\\bput down a deposit\\b',
  '\\b(?:book|reserve)\\b.{0,30}\\b(?:flight|hotel|ticket|train|table|airbnb|car|massage|(?<!meeting |conference )room)s?\\b',
  '\\border (?:a|an|some|more|new|another|me|us|\\d+|two|three|flowers|cake|pizza|sushi|food|dinner|lunch|takeout|in\\b)|\\border\\b.{0,30}\\b(?:food|pizza|takeout|online|amazon)\\b',
  '\\b(?:transfer|send|wire|give|lend|loan|owe)\\b.{0,30}(?:[$€£¥]|\\b(?:money|dollars?|bucks|usd|rmb|yuan|euros?|pounds?)\\b)',
  '\\b(?:pick up|get|grab)\\b.{0,12}\\b(?:milk|eggs|bread|food|takeout|coffee|dinner|lunch|medicine|gas)\\b',
  '\\brenew\\b(?!.{0,24}\\b(?:cert|certificates?|tokens?|tls|ssl|session)\\b)|\\bsubscribe to\\b(?!.{0,20}\\b(?:newsletter|feed|rss|channel|events?)\\b)|\\bupgrade to (?:pro|plus|premium)\\b',
].map(p => new RegExp(p, 'i'));

export const pays = (words: string) => { const text = plain(words); return PAYS.some(p => p.test(text)); };
