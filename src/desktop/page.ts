/** The picture of the app, also in `assets/hailit.svg`. */
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" ><defs><radialGradient id="hb" cx=".5" cy=".33" r=".75"><stop stop-color="#1C4A3D"/><stop offset=".55" stop-color="#0D211C"/><stop offset="1" stop-color="#060D0B"/></radialGradient><radialGradient id="halo"><stop offset=".66" stop-color="#7FE0BE" stop-opacity=".75"/><stop offset=".8" stop-color="#5FB89A" stop-opacity=".25"/><stop offset="1" stop-color="#5FB89A" stop-opacity="0"/></radialGradient><linearGradient id="bm" x1="1" x2="0"><stop stop-color="#D9FFF0" stop-opacity=".95"/><stop offset=".35" stop-color="#7FE0BE" stop-opacity=".4"/><stop offset="1" stop-color="#5FB89A" stop-opacity="0"/></linearGradient><linearGradient id="tw"><stop stop-color="#F4F7F1"/><stop offset=".5" stop-color="#C9D8CF"/><stop offset="1" stop-color="#55746A"/></linearGradient></defs><rect width="200" height="200" rx="45" fill="url(#hb)"/><circle cx="100" cy="88" r="80" fill="url(#halo)"/><circle cx="100" cy="88" r="54" fill="#050B09"/><path d="M46 88a54 54 0 0 1 108 0" fill="none" stroke="#BFF5E0" stroke-width="2.5"/><path d="M104 66L0 34V96z" fill="url(#bm)"/><path d="M92 76h24l7 78H85z" fill="url(#tw)"/><path d="M89 100h29l1.5 16H88z" fill="#2F7A63"/><path d="M96 56h16v18H96z" fill="#E9FFF6"/><path d="M92 56q12-15 24 0z" fill="#C9D8CF"/><path d="M88 74h32v5H88z" fill="#87A599"/><path d="M0 162q50-14 100-8t100-4v5a45 45 0 0 1-45 45H45a45 45 0 0 1-45-38z" fill="#143A30"/><path d="M4 176q46-14 96-6t99-5" fill="none" stroke="#5FB89A" stroke-width="2" opacity=".7"/></svg>`;

/** One self-contained page: it loads nothing and may talk to nobody but the program that serves it. */
export function desktopPage(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>HailIt</title><link rel="icon" href="data:image/svg+xml,${encodeURIComponent(ICON)}">
<style>
:root{--bg:rgb(245,244,239);--surface:rgb(255,253,250);--text:rgb(43,43,43);--gray:rgb(94,94,94);--cta:rgb(55,55,55);--alert:rgb(158,74,36);--rule:rgba(0,0,0,.08)}
*{box-sizing:border-box;margin:0}
body{background:var(--bg);color:var(--text);font:16px/1.6 Geist,"Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif;min-height:100vh;display:flex;justify-content:center;padding:64px 20px 40px}
main{width:100%;max-width:560px}
header{display:flex;align-items:center;gap:18px;margin-bottom:36px}
header svg{width:72px;height:72px;flex:none}
h1{font:600 34px/1.15 "Atkinson Hyperlegible Next","Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif;letter-spacing:-.02em}
h2{font-weight:600;font-size:24px;line-height:1.3;letter-spacing:-.01em;margin-bottom:8px}
p{color:var(--gray)}
section{background:var(--surface);border:1px solid rgba(0,0,0,.1);border-radius:28px;padding:28px;margin-bottom:16px;box-shadow:0 8px 24px -16px rgba(0,0,0,.18)}
.row{display:flex;align-items:center;gap:16px;padding:14px 0;border-top:1px solid var(--rule)}
.row:first-child{border-top:0;padding-top:0}.row:last-child{padding-bottom:0}
.row>div{flex:1;min-width:0}.row b{font-weight:600}.row p{font-size:14px}
button,.file{font:inherit;border:0;background:none;color:var(--text);cursor:pointer;padding:8px 0;white-space:nowrap;text-decoration:underline;text-decoration-color:rgba(0,0,0,.25);text-underline-offset:4px}
button:hover,.file:hover{text-decoration-color:currentColor}
button:focus-visible,.file:focus-within,a:focus-visible{outline:2px solid var(--text);outline-offset:4px;border-radius:6px}
button.main{background:var(--cta);color:var(--surface);border-radius:999px;padding:13px 28px;text-decoration:none;margin-top:22px;font-weight:500}
button.main:hover{background:#222}
.file input{position:absolute;opacity:0;width:1px;height:1px}
.acts{display:flex;gap:18px;flex-wrap:wrap;align-items:center}
.code{display:block;width:240px;height:240px;margin:20px auto 16px;border-radius:16px}
.center{text-align:center}.alert{color:var(--alert);font-weight:500}
footer{display:flex;align-items:center;gap:24px;flex-wrap:wrap;padding:12px 4px;font-size:14px}footer *{color:var(--gray)}
a{color:inherit;text-underline-offset:4px}
@media(max-width:480px){body{padding-top:32px}h1{font-size:28px}.row{flex-wrap:wrap}.row>div{flex-basis:100%}}
</style></head><body><main><header>${ICON}<div><h1>HailIt</h1><p id="tag"></p></div></header><div id="view" aria-live="polite"></div></main>
<script>
const zh=navigator.language.toLowerCase().startsWith('zh');document.documentElement.lang=zh?'zh-CN':'en';
const t=(a,b)=>zh?a:b;const $=id=>document.getElementById(id);
let session=sessionStorage.getItem('hailit')||'',asking='',last='',gone=false,note='';
$('tag').textContent=t('人在外面，用手机指挥这台电脑','Command this computer from your phone');
const call=(method,path,body)=>fetch('/api/'+path,{method,headers:{'x-hailit':session},body});
function el(tag,props,...children){const e=document.createElement(tag);for(const[k,v]of Object.entries(props||{}))k.startsWith('on')?e.addEventListener(k.slice(2),v):k==='class'?e.className=v:e.setAttribute(k,v);e.append(...children.filter(c=>c!=null&&c!==''));return e}
const button=(text,act,cls)=>el('button',{type:'button',onclick:act,...(cls&&{class:cls})},text);
const link=(text,href)=>el('a',{href,target:'_blank',rel:'noreferrer'},text);
async function act(path,body){asking='';note='';const r=await call('POST',path,body&&!(body instanceof Blob)?JSON.stringify(body):body);if(!r.ok&&r.status!==409)note=(await r.json()).message||t('没有做成，请再试一次。','That did not work. Please try again.');last='';poll()}
function ask(id){asking=id;last='';render()}
let state;
function sure(id,text,question,go){return asking===id?el('div',{class:'acts'},el('span',{class:'alert'},question),button(t('确定','Yes'),go),button(t('不了','No'),()=>ask(''))):button(text,()=>ask(id))}
function row(title,detail,...actions){return el('div',{class:'row'},el('div',{},el('b',{},title),detail?el('p',{},detail):''),el('div',{class:'acts',style:'flex:none'},...actions))}
const waiting={install:t('正在放好需要的东西……','Putting everything in place…'),scan:t('正在取二维码……','Getting the code…'),import:t('正在搬进来……','Moving in…'),update:t('正在更新……','Updating…'),early:t('电脑可能会问你要一次密码。','The computer may ask for your password.'),leave:t('正在拿掉……','Removing…'),restart:t('正在重启……','Restarting…'),stop:t('正在停下……','Stopping…'),setup:t('正在准备……','Getting ready…')};waiting.start=t('正在连上飞书……','Connecting to Feishu…');
function importer(replace){const input=el('input',{type:'file',accept:'.hailit',onchange:()=>input.files[0]&&act(replace?'import?replace':'import',input.files[0])});return el('label',{class:'file'},t('选择文件','Choose the file'),input)}
function agentsText(){const found=state.agents.filter(a=>a.ok).map(a=>a.name);return found.length?t('找到了 ','Found ')+found.join(t('、',', '))+t('。','.') : ''}
function noAgent(){return el('section',{},el('h2',{},t('先装一个干活的','First, get someone to do the work')),el('p',{},t('HailIt 负责传话，动手的是电脑上的编程助手。任选一个装好，再点「再找一次」。','HailIt passes your words on; an assistant on this computer does the work. Install any of these, then look again.')),el('div',{class:'acts',style:'margin-top:12px'},...state.agents.map(a=>link(a.name,a.homepage)),button(t('再找一次','Look again'),()=>act('agents'))))}
function view(){
 if(state.doing){const{what,step,code}=state.doing;
  if(code)return[el('section',{class:'center'},el('h2',{},t('打开飞书，扫一扫','Scan this with Feishu')),el('img',{class:'code',src:code.image,alt:t('二维码','QR code')}),el('p',{},t('扫完按手机上的提示确认，这里会自己继续。','Confirm on your phone; this page goes on by itself.')),el('p',{},link(t('用这台电脑上的飞书打开','Open it on this computer'),code.url)))];
  const text=waiting[step||what];return[el('section',{class:'center'},el('h2',{},text),step==='scan'?'':el('p',{},t('可以先不管它。','You can leave it to itself.')))]}
 const parts=[];const trouble=note||state.failure;
 if(trouble)parts.push(el('section',{},el('p',{class:'alert'},trouble)));
 if(!state.agents.some(a=>a.ok))parts.push(noAgent());
 if(!state.bots.length){parts.push(el('section',{},el('h2',{},t('扫一次码，就接上了','Scan once and you are connected')),el('p',{},agentsText()+t('以后在飞书里给它发消息，电脑就开始干活。','From then on, message it in Feishu and this computer gets to work.')),button(t('用飞书扫码','Scan with Feishu'),()=>act('setup'),'main')));
  parts.push(el('section',{},row(t('从另一台电脑搬过来','Coming from another computer'),t('用那边导出的文件，会话和设置都带过来。','Bring your conversations and settings with the file you exported there.'),importer(false))));return parts}
 if(state.newer)parts.push(el('section',{},row(t('有新版本','A newer version'),t('换成 ','Move to ')+state.version+t('，会话和设置都在。','; conversations and settings stay.'),button(t('更新','Update'),()=>act('update')))));
 parts.push(el('section',{},...state.bots.map(b=>row(b.name,asking==='stop:'+b.profile?t('停下以后手机上就叫不动它了，要停吗？','You will not reach it from your phone. Stop it?'):b.running?t('正在运行，去飞书里给它发消息吧。','Running. Message it in Feishu.'):t('停着，飞书里的消息它收不到。','Stopped. It does not get your messages.'),...(asking==='stop:'+b.profile?[button(t('停下','Stop'),()=>act('stop',{profile:b.profile})),button(t('不了','No'),()=>ask(''))]:b.running?[button(t('重启','Restart'),()=>act('restart',{profile:b.profile})),button(t('停下','Stop'),()=>ask('stop:'+b.profile))]:[button(t('启动','Start'),()=>act('start',{profile:b.profile}))])))));
 const early=state.platform==='win32'?t('Windows 会请你允许一次。','Windows asks you to allow it once.'):state.platform==='darwin'?t('Mac 会问你要一次密码。开着「文件保险箱」的 Mac，开机后仍要先输一次密码。','The Mac asks for your password once. With FileVault on, it still needs your password after it starts.'):t('重启以后不用走回来登录。','No need to walk back and sign in after a restart.');
 parts.push(el('section',{},row(t('开机就能用，不用先登录','Ready when the computer is on, before you sign in'),(state.early?t('开着。','On. '):t('关着。','Off. '))+early,button(state.early?t('关掉','Turn off'):t('打开','Turn on'),()=>act('early',{on:!state.early}))),
  row(t('全部带走','Take everything along'),t('一个文件，装着全部会话和设置。里面有机器人的钥匙，请像密码一样收好。接过 JellIt 的，搬过去后重新接一次。','One file with every conversation and setting. It holds the key of your bot; keep it like a password. If you use JellIt, connect it again on the other computer.'),button(t('导出','Export'),save)),
  row(t('搬进来','Move in'),asking==='import'?t('这台电脑上现有的会话和设置会被换掉。','The conversations and settings of this computer will be replaced.'):t('用另一台电脑导出的文件。','With the file exported on another computer.'),asking==='import'?importer(true):button(t('导入','Import'),()=>ask('import')))));
 parts.push(el('footer',{},link(t('说说用得怎么样','Tell us how it feels'),state.experience[zh?'zh':'en']),link(t('让 agent 记得你：GleanIt','Memory for your agent: GleanIt'),'https://gleanit.plutokeating.beer'),sure('leave',t('从这台电脑上拿掉','Remove from this computer'),t('会停止运行，会话和设置留着。','It stops running; conversations and settings stay.'),()=>act('leave'))));
 return parts}
async function save(){const r=await call('GET','export');if(!r.ok){note=(await r.json()).message;last='';render();return}const a=el('a',{href:URL.createObjectURL(await r.blob()),download:/filename="(.+)"/.exec(r.headers.get('content-disposition'))[1]});a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000)}
function render(){const now=JSON.stringify(state)+asking+note;if(now===last)return;last=now;$('view').replaceChildren(...view())}
function bye(){gone=true;$('view').replaceChildren(el('section',{class:'center'},el('h2',{},t('这一页已经合上了','This page is closed')),el('p',{},t('需要时从应用列表里再打开 HailIt。机器人不受影响。','Open HailIt again from your apps when you need it. The bot goes on.'))))}
async function poll(){if(gone)return;try{const r=await call('GET','state');if(!r.ok)return bye();state=await r.json();render()}catch{bye()}}
(async()=>{const invitation=location.hash.slice(1);if(invitation){history.replaceState(null,'','/');const r=await fetch('/api/enter',{method:'POST',headers:{'x-hailit':invitation}});if(r.ok){session=(await r.json()).session;sessionStorage.setItem('hailit',session)}}
await poll();setInterval(poll,2000)})();
</script></body></html>`;
}
