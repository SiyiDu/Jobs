import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {JSDOM,VirtualConsole} from 'jsdom';
const entry=new URL('../src/main.tsx',import.meta.url).pathname.replace(/^\/(\w:)/,'$1');
const bundle=(await build({entryPoints:[entry],bundle:true,write:false,format:'iife',platform:'browser',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'},logLevel:'silent'})).outputFiles[0].text;
const tick=()=>new Promise(r=>setTimeout(r,20));
async function until(check){for(let i=0;i<100;i++){if(check())return;await tick();}assert(check(),'Board did not reach expected state');}
const NG='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',INTERN='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const summary=(id,profileName,tag,isDefault)=>({id,profileName,tag,isDefault,resumeFileName:null,last_sync:'v1'});
const bothKinds=[summary(NG,'Newgrad','newgrad',true),summary(INTERN,'Intern','internship',true)];
async function page(actionFailures=0,jobState={},saved={},applications=[],profiles=bothKinds,hash=''){
 const errors=[],vc=new VirtualConsole();vc.on('jsdomError',e=>errors.push(e.message));vc.on('error',e=>errors.push(String(e)));
 const dom=new JSDOM('<body><div id="root"></div></body>',{url:'https://fixture.test/'+hash,runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:vc}),w=dom.window,requests=[],actions=[],writes=[];
 jobState={...jobState};
 const NativeDate=w.Date;w.Date=class extends NativeDate {constructor(...args){super(...(args.length?args:["2026-10-10T19:00:00Z"]));}static now(){return new NativeDate("2026-10-10T19:00:00Z").getTime();}};
 w.matchMedia=()=>({matches:false,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}});
 w.ResizeObserver=class{observe(){}unobserve(){}disconnect(){}};w.IntersectionObserver=class{observe(){}unobserve(){}disconnect(){}};
 w.structuredClone=structuredClone;w.HTMLElement.prototype.scrollTo=()=>{};w.HTMLElement.prototype.scrollIntoView=()=>{};w.HTMLElement.prototype.getAnimations=()=>[];
 w.CSS={escape:value=>String(value).replace(/[^\w-]/g,c=>'\\'+c),supports:()=>false};
 w.fetch=async(path,options={})=>{
  const u=new URL(path,w.location.href);requests.push(u.pathname+u.search);let value;
  if(u.pathname==='/api/session')value={authenticated:true};
  else if(u.pathname==='/api/manage/state'){
   if(options.body)for(const c of JSON.parse(options.body).changes)writes.push(c);
   value=u.searchParams.get('applications')==='0'?{}:{appliedList:{value:applications,revision:0}};
  }
  else if(u.pathname==='/api/application-overview')value={highest_stage_counts:{newgrad:{no_answer:applications.length}}};
  else if(u.pathname==='/api/application-counts')value={today:2,week:5};
  else if(u.pathname==='/api/manage/profiles')value=profiles;
  else if(u.pathname==='/api/manage/progress')value={applications:[{history:[]}]};
  else if(u.pathname==='/api/extension/status')value={pending:0};
  else if(u.pathname==='/api/actions'){
   const payload=JSON.parse(options.body);actions.push(payload);
   if(actionFailures-->0)throw Error('Synthetic action failure');
   assert.equal(payload.job_id,'fixture-1');
   if(payload.action==='review')value={version:1};
   else{
   assert.equal(payload.version,jobState.application_version||0);
   assert(['submitted','undo_submitted'].includes(payload.action));
   jobState={...jobState,status:payload.action==='submitted'?'submitted':'not_started',can_undo_submission:payload.action==='submitted',application_version:payload.version+1};
   value={version:jobState.application_version};
   }
  }
  else if(u.pathname==='/api/jobs' && u.searchParams.get('view')==='week')
   value={source_rows:8,unique:6,destinations:{'待投':4,'已确认':2},tiers:[1,2,1],
    third_reasons:{'研究为主':1},analysis:{'已分析':3,'待读取':1},health:[],sources:{simplify:4}};
  else if(u.pathname==='/api/jobs' && u.searchParams.get('count_only')==='1')
   value={total:u.searchParams.get('removal')==='automatic'?3:100,application_counts:{submitted:0}};
  else if(u.pathname==='/api/jobs')value={total:u.searchParams.get('removal')==='automatic'?3:100,application_counts:{submitted:0},source_health:[],jobs:[{
   tier:1,salary:{min:120000,max:150000,period:'year'},tier_reasons:[],company_recent_applications:0,
   company_direction:{direction:'fintech_payments',label:'金融科技或支付',target:true,ai:false,set_by:'model'},
   id:'fixture-'+u.searchParams.get('page'),company:'Fixture Employer',title:'Fixture Engineer Page '+u.searchParams.get('page'),
   kind:'newgrad',locations:['California'],sources:['simplify'],apply_url:'https://example.test/job',status:'not_started',
   review:null,screening:'pending',review_version:0,application_version:0,fingerprint:'fixture',active:true,posted_at:1,added_at:1,...jobState
  }]};
  else throw Error('Unexpected URL '+path);
  return {ok:true,json:async()=>structuredClone(value)};
 };
 for(const [key,value] of Object.entries(saved))w.localStorage.setItem(key,typeof value==='string'?value:JSON.stringify(value));
 w.eval(bundle);
 try{await until(()=>w.document.body.textContent.includes('Fixture Engineer Page 1'));}
 catch(error){const details=JSON.stringify({errors,requests,text:w.document.body.textContent});w.close();throw Error(error.message+' '+details);}
 return {w,dom,requests,errors,actions,writes};
}
// The toolbar entry that opens the excluded companies.
async function toolbarAction(h,label){
 await until(()=>h.w.document.querySelector(`.list-toolbar button[aria-label="${label}"]`));
 h.w.document.querySelector(`.list-toolbar button[aria-label="${label}"]`).click();
}
async function menuAction(h,label){
 const trigger=h.w.document.querySelector('td button[aria-haspopup]');
 trigger.click();
 const item=()=>[...h.w.document.querySelectorAll('[role="menuitem"]')].find(n=>n.textContent===label);
 await until(()=>item()&&item().getAttribute('aria-disabled')!=='true');
 item().click();await until(()=>!h.w.document.querySelector('[role="menu"]'));
}
test('view tabs read a count summary once without loading application history',async()=>{
 const h=await page();try{
  await tick();assert(h.w.document.body.textContent.includes('Fixture Employer'));
  assert(!h.requests.some(path=>path.startsWith('/api/filter-counts')||path==='/api/manage/state'));
  assert.equal(h.requests.filter(path=>path==='/api/application-overview').length,1);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('board pagination issues only a list request',async()=>{
 const h=await page();try{
  await tick();const before=h.requests.length;
  [...h.w.document.querySelectorAll('button')].find(b=>b.textContent==='下一页').click();
  await until(()=>h.w.document.body.textContent.includes('Fixture Engineer Page 2'));
  assert.equal(h.requests.length-before,1);assert(h.requests.at(-1).startsWith('/api/jobs?'));assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('rows expose only exceptional states and the Apply action',async()=>{
 for(const [status,active,label,state] of [
  ['not_started',true,'投递','待初筛'],
  ['in_progress',true,'投递','待初筛'],
  ['needs_input',true,'投递','待初筛'],
  ['submitted_unconfirmed',true,'投递','待初筛'],
  ['submitted',true,null,'已投递'],
  ['not_started',false,'投递','待初筛'],
 ]){
  const h=await page(0,{status,active});try{
   assert.equal(h.w.document.querySelector('a[data-jobs-id]')?.textContent || null,label);
   assert(!h.w.document.querySelector('tbody').textContent.includes('未投递'));
   assert(!h.w.document.querySelector('tbody').textContent.includes('标记已投递'));
   assert([...h.w.document.querySelectorAll('td')].some(cell => cell.textContent.includes(state)));
   if(label)assert.equal(h.w.document.querySelector('a[data-jobs-id]').href,'https://example.test/job');
   assert.deepEqual(h.errors,[]);
  }finally{h.dom.window.close();}
 }
});

const lastJobs=h=>new URL(h.requests.filter(p=>p.startsWith('/api/jobs?')&&p.includes('page_size=50')).at(-1),'https://fixture.test').searchParams;
test('ranking shows three tiers with the company direction and salary, without a separate advice list',async()=>{
 const h=await page();try{
  const p=lastJobs(h);
  assert.equal(p.get('status'),'unsubmitted');assert.equal(p.get('view'),'jobs');
  for(const name of ['region','company_newgrad','company_internship'])assert(!p.has(name));
  const pressed=[...h.w.document.querySelectorAll('button[aria-pressed]')].map(n=>n.textContent);
  assert(!pressed.includes('地区'));assert(!pressed.includes('公司'));
  assert(![...h.w.document.querySelectorAll('button')].some(n=>n.textContent.startsWith('不建议')));
  const row=h.w.document.querySelector('tbody tr');
  assert(row.textContent.includes('第一档'));assert(row.textContent.includes('$120k–$150k'));
  assert(!row.textContent.includes('近 30 天已投'));
  const badge=[...row.querySelectorAll('.job-badge')].find(n=>n.textContent==='第一档');
  assert.equal(badge.title,'公司方向：金融科技或支付');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('weekly summary has one queue and only edits the optional location',async()=>{
 const h=await page(0,{development_scope:'general',hiring_scope:'team'});try{
  assert(!h.requests.some(path=>path.includes('view=week')));
  assert(h.w.document.querySelector('tbody tr').textContent.includes('通用开发 · 组招'));
  await toolbarAction(h,'近七天概览');
  const dialog=()=>h.w.document.querySelector('[role="dialog"]');
  await until(()=>dialog()?.textContent.includes('研究为主 1'));
  assert(dialog().textContent.includes('去重后 6 岗'));
  assert(dialog().textContent.includes('第一档 1 · 第二档 2 · 第三档 1'));
  const input=dialog().querySelector('input');
  Object.getOwnPropertyDescriptor(h.w.HTMLInputElement.prototype,'value').set.call(input,' Seattle ');
  input.dispatchEvent(new h.w.Event('input',{bubbles:true}));
  await until(()=>input.value===' Seattle ');
  [...dialog().querySelectorAll('button')].find(n=>n.textContent==='保存地点偏好').click();
  await until(()=>lastJobs(h).get('preferred_location')==='Seattle' && !dialog());
  assert(!lastJobs(h).has('ranking'));
  assert.equal(lastJobs(h).get('status'),'unsubmitted');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('a row shows how many roles at the company were applied to in the last 30 days',async()=>{
 const h=await page(0,{company_recent_applications:3,tier:2,company_direction:null});try{
  const row=h.w.document.querySelector('tbody tr');
  const recent=[...row.querySelectorAll('.job-badge')].find(n=>n.textContent.includes('近 30 天已投'));
  assert.equal(recent.textContent,'近 30 天已投 3 条');assert.equal(recent.title,'这家公司近 30 天已投 3 条');
  assert.equal([...row.querySelectorAll('.job-badge')].find(n=>n.textContent==='第二档').title,'公司方向：待判断');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('a row without an approved H-1B petition says so and the tier shows the record',async()=>{
 const none={employer:null,new_hires:0,approvals:0,years:[2024,2026]};
 const h=await page(0,{company_h1b:none});try{
  const row=h.w.document.querySelector('tbody tr');
  const chip=[...row.querySelectorAll('.job-badge')].find(n=>n.textContent==='未找到 H-1B 记录');
  assert.equal(chip.title,'H-1B：FY2024–2026 未找到获批记录，同类岗位中靠后');
  assert.equal([...row.querySelectorAll('.job-badge')].find(n=>n.textContent==='第一档').title,
   '公司方向：金融科技或支付\nH-1B：FY2024–2026 未找到获批记录，同类岗位中靠后');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
 const found=await page(0,{company_h1b:{employer:'FIXTURE EMPLOYER INC',new_hires:12,approvals:30,years:[2024,2026]}});try{
  const row=found.w.document.querySelector('tbody tr');
  assert(!row.textContent.includes('未找到 H-1B 记录'));
  assert.equal([...row.querySelectorAll('.job-badge')].find(n=>n.textContent==='第一档').title,
   '公司方向：金融科技或支付\nH-1B：FY2024–2026 新聘获批 12 份（FIXTURE EMPLOYER INC）');
  assert.deepEqual(found.errors,[]);
 }finally{found.dom.window.close();}
});
test('monthly pay is shown per month',async()=>{
 const h=await page(0,{salary:{min:8500,max:10000,period:'month'}});try{
  assert(h.w.document.querySelector('tbody tr').textContent.includes('$8.5k–$10k/月'));
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('tier reasons show on the row and the owner keeps the role in one action',async()=>{
 const h=await page(0,{tier:3,tier_reasons:[{label:'本科路径要求 4 年全职经验',quote:'4+ years of experience'}]});try{
  const row=h.w.document.querySelector('tbody tr');
  assert(row.textContent.includes('第三档'));
  assert.equal(row.querySelector('.job-extra span').textContent,'本科路径要求 4 年全职经验');
  assert.equal(row.querySelector('.job-extra span').title,'4+ years of experience');
  assert.equal([...row.querySelectorAll('.job-badge')].find(n=>n.textContent==='第三档').title,'公司方向：金融科技或支付\n本科路径要求 4 年全职经验');
  await menuAction(h,'保留，不再按这些原因排后');
  await until(()=>h.actions.length===1);
  assert.equal(h.actions[0].action,'review');assert.equal(h.actions[0].decision,'keep');
  await until(()=>h.w.document.body.textContent.includes('已保留，这些原因不再影响排序'));
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('legacy preferences preserve explicit exclusions and drop retired switches during migration',async()=>{
 const h=await page(0,{}, {'radar-filters-shared-v8':{region:'ca',compact:false,intern_companies:'1',exclude_companies:'Custom Employer',status:'submitted'}});
 try{
  const p=lastJobs(h);assert(!p.has('region'));assert.equal(p.get('exclude_companies'),'Custom Employer');
  assert.equal(p.get('status'),'unsubmitted');assert(!p.has('company_newgrad'));assert(!p.has('company_internship'));
  assert(!p.has('compact'));assert(!p.has('intern_companies'));
  assert(!h.w.document.body.textContent.includes('仅加州，不使用公司豁免'));
  assert(!h.requests.some(p=>p.startsWith('/api/filter-counts')));
 }finally{h.dom.window.close();}
});


test('job submission badges and application progress stay on their respective pages',async()=>{
 const app={kind:'newgrad',id:'app-1',job_id:'fixture-1',version:1,jobTitle:'Engineer',companyName:'Fixture Employer',jobLink:'https://example.test/job',companyLink:'',date:new Date().toISOString(),profileName:'Newgrad',status:'interview',progress:{label:'Interview · Round 2',display_stage:'interview',stage:'interview',version:1}};
 const h=await page(0,{status:'submitted'}, {}, [app]);
 try {
  await tick();
  const badge=h.w.document.querySelector('tbody .text-success');
  assert(badge?.textContent.includes('已投递'));
  assert(!h.w.document.body.textContent.includes('面试 · 第 2 轮'));
  assert(!h.requests.includes('/api/manage/state'),'the jobs page does not load application history');
  assert.deepEqual([figure(h,'今日投递'),figure(h,'本周投递')],['2','5']);
  h.w.location.hash='/applications';
  await until(()=>h.w.document.body.textContent.includes('面试 · 第 2 轮'));
  const items=()=>[...h.w.document.querySelectorAll('[role="menuitem"]')].map(n=>n.textContent);
  h.w.document.querySelector('td button[aria-haspopup]').click();await until(()=>items().length);
  assert.deepEqual(items(),['编辑','删除'],'one 编辑 replaces 归类, 更新进展 and 编辑');
  [...h.w.document.querySelectorAll('[role="menuitem"]')].find(n=>n.textContent==='编辑').click();
  await until(()=>h.w.document.querySelector('[role="dialog"]')?.textContent.includes('岗位类型'));
  assert(!h.requests.some(url=>url.startsWith('/api/manage/progress?')),'the progress history waits for its tab');
  [...h.w.document.querySelectorAll('[role="tab"]')].find(n=>n.textContent==='进展').click();
  await until(()=>h.w.document.querySelector('[role="dialog"]').textContent.includes('变更历史'));
  assert(h.requests.some(url=>url.startsWith('/api/manage/progress?')));
  assert.deepEqual(h.errors,[]);
 } finally {h.dom.window.close();}
});

test('Applied displays the server submission label separately from recruiting progress',async()=>{
 const applications=['已尝试提交','网站已确认','提交后报错，待核实'].map((label,i)=>({kind:'newgrad',id:'app-'+i,jobTitle:'Engineer '+i,companyName:'Fixture',jobLink:'https://example.test/'+i,companyLink:'',date:'2026-10-10T12:00:00Z',profileName:'Synthetic',status:'applied',submission:{label,submitted:true,confirmed:i===1,attempted_at:1,confirmed_at:i===1?2:null,error:i===2?'Synthetic validation':null}}));
 const h=await page(0,{}, {}, applications);
 try {
  h.w.location.hash='/applications';
  await until(()=>h.w.document.body.textContent.includes('Engineer 0'));
  for(const row of applications)assert(h.w.document.querySelector('tbody').textContent.includes(row.submission.label));
  assert(h.w.document.body.textContent.includes('等待回复'));
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});


test('opening jobs makes no tracking requests; row marking and undo still work',async()=>{
 const h=await page();try{
  await tick();const before=h.requests.length,link=h.w.document.querySelector('a[data-jobs-id]');
  for(const [type,button] of [['click',0],['auxclick',1]]){
   link.addEventListener(type,e=>e.preventDefault(),{once:true});
   link.dispatchEvent(new h.w.MouseEvent(type,{bubbles:true,cancelable:true,button}));
  }
  await tick();assert.equal(h.requests.length,before);
  assert(!h.w.document.querySelector('[aria-label="刚打开的岗位"]'));
  await menuAction(h,'标记已投递');
  await until(()=>h.w.document.querySelector('tbody .text-success'));
  assert.equal(h.actions.length,1);assert.equal(h.actions[0].action,'submitted');
  await menuAction(h,'撤销');await until(()=>h.w.document.querySelector('a[data-jobs-id]'));
  assert.deepEqual(h.actions.map(p=>[p.action,p.version]),[['submitted',0],['undo_submitted',1]]);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('failed manual marking remains retryable with the same idempotency key',async()=>{
 const h=await page(1);try{
  await menuAction(h,'标记已投递');await until(()=>h.w.document.querySelector('[role="alert"]')?.textContent.includes('Synthetic action failure'));
  await menuAction(h,'标记已投递');await until(()=>h.actions.length===2&&h.w.document.querySelector('tbody .text-success'));
  assert.equal(h.actions[0].key,h.actions[1].key);assert.equal(h.actions[1].version,0);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('simplified filters preserve exclusions and clear retired hidden criteria',async()=>{
 const h=await page(0,{}, {'radar-filters-shared-v8':{exclude_companies:'TikTok',company_newgrad:'1',region:'focus_remote',status:'submitted',group:'faang',screening:'keep',category:'engineering',location:'CA'}});
 try{
  const p=lastJobs(h);assert.equal(p.get('exclude_companies'),'TikTok');
  for(const name of ['group','screening','category','location','roles','exclude_titles','company_newgrad','region'])assert(!p.has(name));
  assert.equal(p.get('status'),'unsubmitted');
  const button=label=>[...h.w.document.querySelectorAll('button')].find(b=>b.textContent===label||b.getAttribute('aria-label')===label);
  assert(!button('仅看未投递'));
  assert(!button('筛选设置'));assert(!h.w.document.body.textContent.includes('FAANG+ 或精选公司'));
  await toolbarAction(h,'排除公司');await until(()=>h.w.document.querySelector('[role="dialog"] input'));
  assert.equal(h.w.document.querySelector('[role="dialog"] input').value,'TikTok');
  button('清空').click();button('取消').click();await until(()=>!h.w.document.querySelector('[role="dialog"]'));
  assert.equal(lastJobs(h).get('exclude_companies'),'TikTok');
  await toolbarAction(h,'排除公司');await until(()=>h.w.document.querySelector('[role="dialog"] input'));
  button('清空').click();await until(()=>h.w.document.querySelector('[role="dialog"] input').value==='');button('保存').click();await until(()=>lastJobs(h).get('exclude_companies')==='');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('list dates always show first collection while publication stays in details',async()=>{
 const job={added_at:new Date(2026,9,10,12).getTime()/1000,posted_at:new Date(2026,7,6,12).getTime()/1000};
 for(const added_date of ['', '2026-10-09/2026-10-11']){
  const h=await page(0,job,{'radar-filters-shared-v9':{added_date}});
  try{
   assert([...h.w.document.querySelectorAll('th')].some(n=>n.textContent==='收录日期'));
   assert([...h.w.document.querySelectorAll('.job-date')].every(n=>n.textContent==='10/10'));
   assert(!h.w.document.querySelector('.job-list').textContent.includes('8/6'));
   await menuAction(h,'查看详情');
   await until(()=>h.w.document.querySelector('[role="dialog"] dl'));
   const dates=[...h.w.document.querySelectorAll('[role="dialog"] dt')];
   assert.equal(dates.find(n=>n.textContent==='收录日期').nextElementSibling.textContent,'10/10');
   assert.equal(dates.find(n=>n.textContent==='发布日期').nextElementSibling.textContent,'8/6');
   assert.deepEqual(h.errors,[]);
  }finally{h.dom.window.close();}
 }
});

test('date shortcuts and same-grid cross-month selection work',async()=>{
 const h=await page(0,{}, {'radar-filters-shared-v8':{added_date:'2026-10-09/2026-10-09'}});
 try {
  const trigger=()=>h.w.document.querySelector('button[aria-label^="收录时间："]');
  const button=label=>[...h.w.document.querySelectorAll('button')].find(b=>b.textContent===label||b.getAttribute('aria-label')===label);
  trigger().click();await until(()=>button('近 7 天'));
  button('今天').click();await until(()=>trigger().textContent.includes('今天'));
  assert.equal(Number(lastJobs(h).get('added_before'))-Number(lastJobs(h).get('added_since')),86400);
  trigger().click();await until(()=>button('近 7 天'));button('近 7 天').click();
  await until(()=>trigger().textContent.includes('近 7 天'));
  assert.equal(Number(lastJobs(h).get('added_before'))-Number(lastJobs(h).get('added_since')),7*86400);
  trigger().click();await until(()=>button('全部时间'));button('全部时间').click();
  await until(()=>!lastJobs(h).has('added_since'));
  trigger().click();
  const dateButton=(month,day)=>[...h.w.document.querySelectorAll('button,[role="button"]')].find(b=>b.getAttribute('aria-label')?.includes(`2026年${month}月${day}日`));
  await until(()=>dateButton(9,29));assert(!dateButton(9,29).disabled);
  assert(dateButton(11,1).disabled,'future padding dates remain disabled');
  dateButton(9,29).click();
  await tick();assert(dateButton(10,2),'October stays visible after selecting September 29');
  dateButton(10,2).click();await until(()=>trigger().textContent.includes('09/29 – 10/02'));
  assert.equal(new h.w.Date(Number(lastJobs(h).get('added_since'))*1000).getDate(),29);
  assert.equal(new h.w.Date(Number(lastJobs(h).get('added_before'))*1000).getDate(),3);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});


test('a visible next-month date can finish a range without navigating',async()=>{
 const h=await page(0,{}, {'radar-filters-shared-v8':{added_date:'2026-09-29/2026-09-29'}});
 try {
  const trigger=()=>h.w.document.querySelector('button[aria-label^="收录时间："]');
  trigger().click();
  const day=(month,date)=>[...h.w.document.querySelectorAll('button,[role="button"]')].find(b=>b.getAttribute('aria-label')?.includes(`2026年${month}月${date}日`));
  await until(()=>day(9,28));day(9,28).click();await tick();
  assert(!day(10,2).disabled);day(10,2).click();
  await until(()=>trigger().textContent.includes('09/28 – 10/02'));
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});


test('jobs always requests unsubmitted across kind changes while trash remains unrestricted',async()=>{
 const h=await page(0,{}, {'radar-filters-shared-v9':{status:'recent',added_date:'last7',exclude_companies:'Preserved',text:'discard'}});
 try {
  assert.equal(lastJobs(h).get('status'),'unsubmitted');
  assert.equal(lastJobs(h).get('text'),'');
  assert(!h.w.document.body.textContent.includes('仅看未投递'));
  const button=label=>[...h.w.document.querySelectorAll('button')].find(b=>b.textContent===label||b.getAttribute('aria-label')===label);
  const batch=()=>h.w.document.querySelector('.list-toolbar button[data-jobs-batch]');
  assert.equal(batch()?.textContent,'打开下 10 个');
  assert(button('选择数量或重新开始'));
  button('实习').click();await until(()=>lastJobs(h).get('kind')==='internship');
  assert.equal(lastJobs(h).get('status'),'unsubmitted');
  assert.equal(lastJobs(h).get('exclude_companies'),'Preserved');
  assert(!('status' in JSON.parse(h.w.localStorage.getItem('radar-filters-shared-v9'))));
  assert.equal(batch()?.textContent,'打开下 10 个');
  button('已删除').click();await until(()=>lastJobs(h).get('view')==='trash');
  assert.equal(lastJobs(h).get('status'),'');
  assert.equal(batch(),null);
  const jobsRequests=h.requests.filter(p=>p.startsWith('/api/jobs?')).map(p=>new URL(p,'https://fixture.test').searchParams).filter(p=>p.get('view')==='jobs');
  assert(jobsRequests.every(p=>p.get('status')==='unsubmitted'));
  assert.deepEqual(h.errors,[]);
 } finally {h.dom.window.close();}
});

test('each board kind and view retains its own search and page through navigation',async()=>{
 const h=await page();
 const button=label=>[...h.w.document.querySelectorAll('button,[role=tab]')].find(b=>b.textContent===label||b.getAttribute('aria-label')===label);
 try{
  const input=h.w.document.querySelector('input[aria-label="搜索公司或岗位"]');assert(input);
  Object.getOwnPropertyDescriptor(h.w.HTMLInputElement.prototype,'value').set.call(input,'engineer');input.dispatchEvent(new h.w.Event('input',{bubbles:true}));
  await until(()=>h.requests.some(url=>url.includes('text=engineer')));await tick();await until(()=>!button('下一页').disabled);
  button('下一页').click();await until(()=>h.w.document.body.textContent.includes('Fixture Engineer Page 2'));
  button('实习').click();await until(()=>h.w.document.body.textContent.includes('Fixture Engineer Page 1'));
  assert.equal(h.w.document.querySelector('input[aria-label="搜索公司或岗位"]').value,'');
  button('全职').click();await until(()=>h.w.document.body.textContent.includes('Fixture Engineer Page 2'));
  assert.equal(h.w.document.querySelector('input[aria-label="搜索公司或岗位"]').value,'engineer');
  button('已删除').click();await until(()=>h.w.document.body.textContent.includes('Fixture Engineer Page 1'));
  button('岗位').click();await until(()=>h.w.document.body.textContent.includes('Fixture Engineer Page 2'));
  assert.equal(JSON.parse(h.w.sessionStorage.getItem('jobs:view:jobs:newgrad')).page,2);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

const weekRequests=h=>h.requests.filter(p=>p.startsWith('/api/jobs?')&&p.includes('removal=automatic')&&p.includes('count_only=1')).map(p=>new URL(p,'https://fixture.test').searchParams);
const weekEntry=h=>h.w.document.querySelector('button[aria-label="本周自动删除"]');
// A figure of the job board's summary, by its title.
const figure=(h,title)=>[...h.w.document.querySelectorAll('.summary-strip .kpi')].find(n=>n.querySelector('.kpi__title')?.textContent===title)?.querySelector('.kpi__value')?.textContent;
const openDeleted=h=>[...h.w.document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='已删除').click();
test('the jobs page counts this week\'s automatic deletions and opens them in the deleted view',async()=>{
 const h=await page();
 const count=()=>h.w.document.querySelector('[aria-label="已删除"] .view-count').textContent;
 try{
  await until(()=>figure(h,'本周自动删除')==='3'&&weekEntry(h));
  assert(!weekEntry(h).hasAttribute('aria-pressed'));
  const p=weekRequests(h).at(-1);
  assert.equal(p.get('view'),'trash');assert.equal(p.get('status'),'');assert.equal(p.get('kind'),'newgrad');
  const monday=new Date(Number(p.get('removed_since'))*1000);
  assert.deepEqual([monday.getMonth(),monday.getDate(),monday.getDay(),monday.getHours(),monday.getMinutes()],[9,5,1,0,0]);
  await until(()=>count()==='100');
  weekEntry(h).click();
  await until(()=>lastJobs(h).get('view')==='trash'&&lastJobs(h).get('removal')==='automatic');
  assert.equal(lastJobs(h).get('removed_since'),p.get('removed_since'));
  assert.equal(h.w.location.hash,'#/trash?removed=week');
  await until(()=>weekEntry(h)?.getAttribute('aria-pressed')==='true');
  await tick();assert.equal(count(),'100','the filtered total leaves the 已删除 count alone');
  weekEntry(h).click();
  await until(()=>lastJobs(h).get('view')==='trash'&&!lastJobs(h).has('removal'));
  assert.equal(h.w.location.hash,'#/trash');assert.equal(weekEntry(h).getAttribute('aria-pressed'),'false');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('the 已删除 count stays the whole view\'s total while this week\'s filter is on, also on a reload',async()=>{
 const h=await page(0,{},{},[],bothKinds,'#/trash?removed=week');
 const count=()=>h.w.document.querySelector('button[aria-label="已删除"] .view-count').textContent;
 try{
  await until(()=>lastJobs(h).get('view')==='trash'&&lastJobs(h).get('removal')==='automatic');
  await until(()=>count()==='100');
  assert(h.requests.some(p=>p.startsWith('/api/jobs?')&&p.includes('view=trash')&&!p.includes('removal=')&&p.includes('count_only=1')),
   'the unfiltered total is read separately');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('editing the address between 已删除 and this week\'s deletions changes the list',async()=>{
 const h=await page();
 try{
  openDeleted(h);
  await until(()=>lastJobs(h).get('view')==='trash'&&!lastJobs(h).has('removal'));
  h.w.location.hash='#/trash?removed=week';
  await until(()=>lastJobs(h).get('removal')==='automatic');
  await until(()=>weekEntry(h)?.getAttribute('aria-pressed')==='true');
  h.w.location.hash='#/trash';
  await until(()=>lastJobs(h).get('view')==='trash'&&!lastJobs(h).has('removal'));
  await until(()=>weekEntry(h)?.getAttribute('aria-pressed')==='false');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('deleted rows show when and by which rule, without a retention countdown',async()=>{
 const removed=new Date(2026,8,28,12).getTime()/1000;
 for(const [reason,label,active] of [['off_target_role','非目标岗位',false],['manual','手动删除',true],['retired_rule','其他规则',true]]){
  const review={state:'trash',reason,detail:'Synthetic deletion detail',reviewed_at:removed,manual_keep:0,version:1,
   evidence:[{url:'https://example.test/job',quote:'Fixture Engineer',observed_at:'2026-09-28T12:00:00Z'}]};
  const h=await page(0,{active,review,screening:'trash',review_version:1});
  try{
   assert(!h.w.document.body.textContent.includes('24 小时'));
   openDeleted(h);
   await until(()=>lastJobs(h).get('view')==='trash'&&h.w.document.querySelector('[aria-label="已删除岗位列表"]')
    &&[...h.w.document.querySelectorAll('th')].some(n=>n.textContent==='删除时间')&&h.w.document.querySelector('tbody tr .job-extra span'));
   const headers=[...h.w.document.querySelectorAll('th')].map(n=>n.textContent);
   assert(headers.includes('删除时间')&&headers.includes('删除规则')&&!headers.includes('收录日期'));
   const row=h.w.document.querySelector('tbody tr');
   assert.equal(row.querySelector('.job-date').textContent,'9/28');
   assert.equal(row.querySelector('.job-extra span').textContent,label);
   assert.equal(row.querySelector('.job-extra span').title,'Synthetic deletion detail');
   assert.equal(row.textContent.includes('来源已下架'),!active);
   assert(!h.w.document.querySelector('[aria-label="列表更多操作"]'));
   row.querySelector('button[aria-label^="查看岗位详情"]').click();
   await until(()=>h.w.document.querySelector('[role="dialog"] dl'));
   const dialog=h.w.document.querySelector('[role="dialog"]');
   const dd=name=>[...dialog.querySelectorAll('dt')].find(n=>n.textContent===name).nextElementSibling.textContent;
   assert.equal(dd('删除时间'),'9/28');assert.equal(dd('删除规则'),label);
   assert.equal(dd('来源').includes('已下架'),!active);
   assert(dialog.textContent.includes('Synthetic deletion detail'));
   for(const text of ['24 小时','小时可恢复','回收站'])assert(!h.w.document.body.textContent.includes(text),text);
   assert.deepEqual(h.errors,[]);
  }finally{h.dom.window.close();}
 }
});
test('restoring a deleted job whose source closed explains where it went',async()=>{
 const review={state:'trash',reason:'job_closed',detail:'This job has been closed.',reviewed_at:1790000000,manual_keep:0,version:1,evidence:[]};
 const h=await page(0,{active:false,review,screening:'trash',review_version:1});
 try{
  openDeleted(h);
  await until(()=>h.w.document.querySelector('[aria-label="已删除岗位列表"]')&&h.w.document.querySelector('tbody .job-extra span'));
  assert.equal(h.w.document.querySelector('tbody .job-extra span').textContent,'岗位已关闭');
  [...h.w.document.querySelectorAll('tbody button')].find(b=>b.textContent==='恢复').click();
  await until(()=>h.actions.length===1);
  assert.equal(h.actions[0].decision,'restore');assert.equal(h.actions[0].expected_version,1);
  await until(()=>h.w.document.body.textContent.includes('已恢复。来源已下架'));
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('each job names its kind\'s default Profile and offers no per-job switch',async()=>{
 const SECOND='cccccccc-cccc-4ccc-cccc-cccccccccccc';
 const h=await page(0,{},{},[],[...bothKinds,summary(SECOND,'Second NG','newgrad',false)]);
 try{
  await until(()=>h.w.document.querySelector('.job-profile'));
  assert.match(h.w.document.querySelector('.job-profile').textContent,/Newgrad/);
  // The extension picks a page's Profile by the job's kind only.
  assert.equal(h.w.document.querySelector('[data-jobs-profile]'),null);
  h.w.document.querySelector('td button[aria-haspopup]').click();
  await until(()=>h.w.document.querySelector('[role="menuitem"]'));
  const items=[...h.w.document.querySelectorAll('[role="menuitem"]')];
  assert(!items.some(n=>n.textContent.startsWith('改用资料')));
  items.find(n=>n.textContent==='标记已投递').click();
  await until(()=>h.actions.length===1);
  assert.equal(h.actions[0].kind,'newgrad');
  assert.deepEqual(h.writes,[]);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('the list toolbar holds the kind filter only with two tags; this week\'s automatic deletions sit in the summary above it',async()=>{
 const filters=h=>h.w.document.querySelector('.list-filters');
 const labels=h=>[...filters(h).querySelectorAll('button')].map(b=>b.textContent);
 let h=await page();
 try{
  await until(()=>figure(h,'本周自动删除')==='3'&&weekEntry(h));
  assert(filters(h).querySelector('[aria-label="岗位类型"]'),'two tags show the kind filter');
  assert(labels(h).includes('全职')&&labels(h).includes('实习'));
  assert(!labels(h).some(t=>t.startsWith('不建议')),'the job list has no not-recommended view');
  assert(h.w.document.querySelector('.summary-strip').contains(weekEntry(h)));
  openDeleted(h);
  await until(()=>weekEntry(h)?.hasAttribute('aria-pressed'));
  assert(filters(h).querySelector('[aria-label="岗位类型"]'),'the deleted view keeps the kind filter');
  assert(!labels(h).some(t=>t.startsWith('不建议')));
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
 h=await page(0,{},{},[],[summary(NG,'Newgrad','newgrad',true)]);
 try{
  await until(()=>figure(h,'本周自动删除')==='3'&&weekEntry(h));
  assert(!filters(h).querySelector('[aria-label="岗位类型"]'),'one tag hides the kind filter');
  assert(h.w.document.querySelector('.summary-strip').contains(weekEntry(h)));
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('kinds follow Profile tags: one tag hides the filter, none shows a prompt',async()=>{
 const button=(h,label)=>[...h.w.document.querySelectorAll('button')].find(b=>b.textContent===label);
 let h=await page(0,{},{'radar-kind':'internship'},[],[summary(NG,'Newgrad','newgrad',true)]);
 try{
  await until(()=>h.w.document.querySelector('.job-profile')?.textContent==='Newgrad');
  assert(!button(h,'实习'),'no kind filter for a single tag');
  assert.equal(lastJobs(h).get('kind'),'newgrad','a remembered kind without Profiles falls back');
  assert(!h.w.document.body.textContent.includes('还没有标为全职或实习的资料'));
 }finally{h.dom.window.close();}
 h=await page(0,{},{},[],[{...summary(NG,'Untagged','newgrad',false),tag:null}]);
 try{
  await until(()=>h.w.document.body.textContent.includes('还没有标为全职或实习的资料'));
  assert(button(h,'打开资料'));assert(!button(h,'实习'));
  assert.equal(lastJobs(h).get('kind'),'newgrad');
  assert.equal(h.w.document.querySelector('.job-profile'),null);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('the site navigation is 岗位、已投递、资料 and the job toolbar keeps only its filters',async()=>{
 const h=await page();
 const nav=()=>[...h.w.document.querySelectorAll('nav[aria-label="jobs 主导航"] [data-slot="navbar-item"]')];
 try{
  assert.deepEqual(nav().map(b=>b.getAttribute('aria-label')),['岗位','已投递','资料']);
  assert.equal(nav()[0].getAttribute('aria-current'),'page');
  await until(()=>nav()[0].querySelector('.view-count')?.textContent==='100');
  assert(!h.w.document.querySelector('[aria-label="岗位视图"]'),'the job page has no second view switch');
  const toolbar=h.w.document.querySelector('.list-toolbar');
  assert(toolbar.querySelector('[aria-label="岗位类型"]'));
  assert.equal(toolbar.querySelector('button[aria-label="已删除"]').getAttribute('aria-pressed'),'false');
  assert(toolbar.querySelector('input[aria-label="搜索公司或岗位"]'));
  assert(!toolbar.querySelector('[aria-label="列表更多操作"]'),'the answer console opens from the side panel');
  toolbar.querySelector('button[aria-label="已删除"]').click();
  await until(()=>lastJobs(h).get('view')==='trash');
  assert.equal(nav()[0].getAttribute('aria-current'),'page','the deleted roles stay under 岗位');
  assert.equal(h.w.document.querySelector('button[aria-label="已删除"]').getAttribute('aria-pressed'),'true');
  h.w.document.querySelector('button[aria-label="已删除"]').click();
  await until(()=>lastJobs(h).get('view')==='jobs'&&h.w.location.hash==='#/');
  nav()[1].click();
  await until(()=>h.w.location.hash==='#/applied'&&h.w.document.querySelector('section[aria-label="已投递"]'));
  assert.equal(nav()[1].getAttribute('aria-current'),'page');
  assert.equal(nav()[0].getAttribute('aria-current'),null);
  assert(!h.w.document.querySelector('button[aria-label="已删除"]'),'已删除 belongs to the job list');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('batch menu restarts only the current round without opening jobs',async()=>{
 const h=await page();
 try {
  const {document,localStorage}=h.w;
  localStorage.setItem('jobs:batch-round:newgrad','["a"]');
  localStorage.setItem('jobs:batch-round:intern','["b"]');
  await toolbarAction(h,'选择数量或重新开始');
  const restart=()=>[...document.querySelectorAll('[role="menuitem"]')].find(n=>n.textContent==='重新开始');
  await until(restart);
  restart().click();
  await until(()=>document.body.textContent.includes('全职已重新开始'));
  assert.equal(localStorage.getItem('jobs:batch-round:newgrad'),null);
  assert.equal(localStorage.getItem('jobs:batch-round:intern'),'["b"]');
  assert.deepEqual(h.writes,[]);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('keeping jobs switches to run controls and pauses without resetting the round', async () => {
 const h = await page(0, {}, {'jobs:batch-mode':'keep','jobs:batch-count':'20'});
 try {
  const w = h.w, doc = w.document;
  const commands = [];
  w.postMessage = m => {
   if (m.type !== 'jobs:keep') return;
   commands.push(m.action);
   queueMicrotask(()=>w.dispatchEvent(new w.MessageEvent('message', {
    source:w,origin:w.location.origin,data:{type:'jobs:keep-result',id:m.id,data:{main:20}}
   })));
  };
  const button=doc.querySelector('[data-jobs-keep="start"]');
  await until(()=>button && !button.disabled);
  button.dataset.jobsKeepTicket='fixture';
  button.click();
  await until(()=>doc.body.textContent.includes('保持 20/20'));
  button.click();
  await until(()=>doc.body.textContent.includes('已暂停 20/20'));
  assert.deepEqual(JSON.parse(w.sessionStorage.getItem('jobs:keep-run')),{session:'fixture',count:20,paused:true});
  const syncs = commands.filter(action=>action==='sync').length;
  w.dispatchEvent(new w.MessageEvent('message',{source:w,origin:w.location.origin,data:{type:'jobs:keep-ready'}}));
  await until(()=>commands.filter(action=>action==='sync').length>syncs);
  assert(doc.body.textContent.includes('已暂停 20/20'));
  await toolbarAction(h,'选择数量或重新开始');
  const stop=()=>[...doc.querySelectorAll('[role="menuitem"]')].find(n=>n.textContent==='停止补充');
  await until(stop);
  stop().click();
  await until(()=>doc.querySelector('[data-jobs-keep="start"]'));
  assert(commands.includes('stop'));
  assert.equal(w.sessionStorage.getItem('jobs:keep-run'),null);
  assert(!commands.includes('fill'));
  assert.deepEqual(h.errors,[]);
 } finally {h.dom.window.close();}
});
