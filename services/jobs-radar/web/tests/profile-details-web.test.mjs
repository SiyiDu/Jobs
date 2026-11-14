import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {JSDOM,VirtualConsole} from 'jsdom';
import {fileURLToPath} from 'node:url';
const dir=fileURLToPath(new URL('..',import.meta.url));
const bundle=(await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {Profile} from './src/manage/Profile';import {store} from './src/manage/store';import {defaultProfile,blankEducation} from './src/manage/model';globalThis.fixture={store,defaultProfile,blankEducation,render:(id)=>createRoot(document.getElementById('root')).render(<Profile id={id}/>)};`,resolveDir:dir,loader:'tsx'},bundle:true,write:false,format:'iife',platform:'browser',define:{'process.env.NODE_ENV':'"production"'},logLevel:'silent'})).outputFiles[0].text;
const tick=()=>new Promise(r=>setTimeout(r,35));
async function until(p){for(let i=0;i<70&&!p();i++)await tick();assert(p(),'condition did not become true');}
async function fixture(overrides={}){
 const errors=[],writes=[],vc=new VirtualConsole();vc.on('jsdomError',e=>errors.push(e.message));vc.on('error',e=>errors.push(String(e)));
 const dom=new JSDOM('<html><body><div id="root"></div></body></html>',{url:'https://fixture.invalid/#/profile/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:vc});
 const w=dom.window;w.structuredClone=structuredClone;w.AbortSignal=AbortSignal;w.CSS={supports:()=>false,escape:v=>String(v)};w.matchMedia=()=>({matches:false,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}});w.ResizeObserver=class{observe(){}unobserve(){}disconnect(){}};w.IntersectionObserver=class{observe(){}unobserve(){}disconnect(){}};w.HTMLElement.prototype.scrollIntoView=()=>{};w.HTMLElement.prototype.scrollTo=()=>{};w.Element.prototype.getAnimations=()=>[];
 w.eval(bundle);const {store,defaultProfile,blankEducation}=w.fixture;
 const profile=structuredClone(defaultProfile);profile.profileName='Newgrad';profile.educationData=[{...blankEducation,school:'Example University',endDate:'2027-05',currentlyAttending:true}];
 Object.assign(profile,overrides);
 const record={id:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',last_sync:'v1',profile};let fail=false;
 store.state={...store.state,loading:false,authenticated:true,current:record,profiles:[{id:record.id,profileName:'Newgrad'}]};
 w.TextEncoder=TextEncoder;
 w.fetch=async(url,init)=>{assert(url.startsWith('/api/manage/profiles'));const req=init.body?JSON.parse(init.body):{};let value,status=200;if(init.method==='PUT'){writes.push({id:record.id,...req});if(fail){status=409;value={error:'Profile version conflict'};}else value={id:record.id,last_sync:'v'+(writes.length+1)};}else value=[{id:record.id,profileName:'Newgrad'}];return{ok:status===200,status,json:async()=>value};};
 w.fixture.render(record.id);await until(()=>w.document.body.textContent.includes('默认答案'));
 return{w,dom,errors,writes,store,fail:()=>{fail=true;}};
}
async function click(h,text){const b=[...h.w.document.querySelectorAll('button, [role=tab]')].find(b=>b.textContent.trim()===text||b.getAttribute('aria-label')===text);assert(b,'button '+text);b.click();await tick();await tick();}
function input(h,label){const l=[...h.w.document.querySelectorAll('label')].find(l=>l.textContent.replace('*','').trim()===label);return l&&h.w.document.getElementById(l.htmlFor);}
async function fill(h,label,value){const i=input(h,label);assert(i,'input '+label);const proto=i.tagName==='TEXTAREA'?h.w.HTMLTextAreaElement.prototype:h.w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(i,value);i.dispatchEvent(new h.w.Event('input',{bubbles:true}));await tick();}
async function choose(h,label,text){const b=h.w.document.querySelector(`button[aria-label="${label}"]`)||[...h.w.document.querySelectorAll('button')].find(b=>b.getAttribute('aria-labelledby')?.split(' ').some(id=>h.w.document.getElementById(id)?.textContent===label));assert(b,'select '+label);b.click();await tick();const item=[...h.w.document.querySelectorAll('[role="option"]')].find(x=>x.textContent.trim()===text);assert(item,'option '+text);item.click();await tick();await tick();}

function dateControl(h,label){const l=[...h.w.document.querySelectorAll('[data-slot=label]')].find(l=>l.textContent.trim()===label);return l?.closest('[data-slot="date-picker"]');}
async function fillDate(h,label,value){const control=dateControl(h,label);assert(control,'date picker '+label);for(const [kind,part] of [['year',value.slice(0,4)],['month',value.slice(5,7)],['day',value.slice(8,10)]]){const segment=control.querySelector('[data-type="'+kind+'"]');assert(segment,'segment '+kind);segment.focus();segment.dispatchEvent(new h.w.InputEvent('beforeinput',{bubbles:true,cancelable:true,inputType:'insertText',data:part}));await tick();}control.querySelector('button')?.focus();await tick();}

test('new Profile fields and explicit false save without touching old fields',async()=>{const h=await fixture();try{const prior=structuredClone(h.store.state.current.profile);await click(h,'求职条件');await fillDate(h,'最早到岗日期','2027-06-01');await fillDate(h,'可工作至','2027-08-31');await click(h,'答法');await fill(h,'得知岗位的渠道','Company website');await click(h,'事实');await choose(h,'签证或身份','F-1 OPT');await choose(h,'现在需要雇主担保','否');await choose(h,'未来需要雇主担保','是');await choose(h,'未来需要雇主担保','未填写');await click(h,'保存更改');await until(()=>h.writes.length===1);const p=h.writes[0].profile;assert.equal(p.applicationData.sponsorshipNow,false);assert.equal(p.applicationData.sponsorshipFuture,undefined);assert.equal(p.applicationData.visaStatus,'F-1 OPT');assert.equal(p.applicationData.availableUntil,'2027-08-31');assert.deepEqual(p.educationData,prior.educationData);assert.deepEqual(h.errors,[]);}finally{h.dom.window.close();}});
test('education month stays imprecise unless exact day is supplied',async()=>{const h=await fixture();try{assert.equal(h.w.document.querySelector('input[aria-label="毕业日期年份"]').value,'2027');assert(!dateControl(h,'毕业日期'));assert.equal(h.store.state.current.profile.educationData[0].graduationDate,undefined);const toggle=[...h.w.document.querySelectorAll('[role="switch"]')].find(x=>x.closest('label')?.textContent.includes('只知道月份'));toggle.click();await tick();assert(dateControl(h,'毕业日期'));assert.equal(dateControl(h,'毕业日期').querySelector('[data-type="day"]').getAttribute('data-placeholder'),'true');await fillDate(h,'毕业日期','2027-05-26');await click(h,'保存更改');await until(()=>h.writes.length===1);assert.equal(h.writes[0].profile.educationData[0].endDate,'2027-05');assert.equal(h.writes[0].profile.educationData[0].graduationDate,'2027-05-26');assert.deepEqual(h.errors,[]);}finally{h.dom.window.close();}});
test('default answer categories require explicit enabling',async()=>{const h=await fixture();try{await click(h,'答法');const toggle=[...h.w.document.querySelectorAll('[role="switch"]')].find(x=>x.closest('label')?.textContent.includes('政府任职'));assert(toggle);assert.equal(toggle.checked,false);toggle.click();await tick();await click(h,'保存更改');await until(()=>h.writes.length===1);assert.deepEqual(h.writes[0].profile.applicationData.defaultAnswers,['government']);assert.deepEqual(h.errors,[]);}finally{h.dom.window.close();}});
test('salary stays unsaved until a range is chosen',async()=>{const h=await fixture();try{await click(h,'求职条件');await choose(h,'薪资要求','指定区间');await click(h,'保存更改');await tick();assert.equal(h.writes.length,0);await choose(h,'全职年基本工资','$140k–160k');await choose(h,'实习时薪','$50–70/小时');await click(h,'保存更改');await until(()=>h.writes.length===1);const a=h.writes[0].profile.applicationData;assert.equal(a.salaryCurrency,'USD');assert.equal(a.salaryBaseRange,'140000-160000');assert.equal(a.salaryHourlyRange,'50-70');assert.equal(a.salaryTotalRange,undefined);assert.deepEqual(h.errors,[]);}finally{h.dom.window.close();}});
test('answering options save as fixed choices',async()=>{const h=await fixture();try{await click(h,'答法');await choose(h,'经历题','一律正向（年限、证书、学历等硬性事实除外）');await choose(h,'营销邮件和人才社区订阅','不订阅（不影响申请沟通和保留资料）');await choose(h,'首选联系方式','邮件');await click(h,'事实');await choose(h,'证书或执照','没有');await choose(h,'本人服役情况','从未服役');await choose(h,'已满 18 岁','是');await click(h,'保存更改');await until(()=>h.writes.length===1);const p=h.writes[0].profile;assert.equal(p.applicationData.experienceAnswers,'positive');assert.equal(p.applicationData.marketingConsent,'no');assert.equal(p.applicationData.certificationStatus,'none');assert.equal(p.applicationData.contactMethod,'email');assert.equal(p.employmentData.militaryService,'never');assert.equal(p.employmentData.atLeast18,true);assert.deepEqual(h.errors,[]);}finally{h.dom.window.close();}});

test('clearance history replaces ambiguous default and eligibility remains independent',async()=>{
 const h=await fixture({applicationData:{defaultAnswers:['government','clearance','terms']},employmentData:{canObtainUsSecurityClearance:false}});
 try {
  await click(h,'事实');
  assert(h.w.document.body.textContent.includes('没有明确历史'));
  assert.equal(h.store.state.current.profile.employmentData.usSecurityClearanceStatus,undefined);
  await choose(h,'能否取得','可以取得');
  await click(h,'保存更改');await until(()=>h.writes.length===1);
  assert.equal(h.writes[0].profile.employmentData.usSecurityClearanceStatus,undefined);
  assert.equal(h.writes[0].profile.employmentData.canObtainUsSecurityClearance,true);
  assert.deepEqual(h.writes[0].profile.applicationData.defaultAnswers,['government','terms']);
  await choose(h,'持有状态','从未持有');
  await click(h,'保存更改');await until(()=>h.writes.length===2);
  assert.equal(h.writes[1].profile.employmentData.usSecurityClearanceStatus,'Never held');
  for(const status of ['曾经持有，目前已失效','当前持有有效许可','未确定']) await choose(h,'持有状态',status);
  await choose(h,'能否取得','无法取得');
  await click(h,'保存更改');await until(()=>h.writes.length===3);
  assert.equal(h.writes[2].profile.employmentData.usSecurityClearanceStatus,undefined);
  assert.equal(h.writes[2].profile.employmentData.canObtainUsSecurityClearance,false);
  await choose(h,'能否取得','未确定');
  await click(h,'保存更改');await until(()=>h.writes.length===4);
  assert.equal(h.writes[3].profile.employmentData.canObtainUsSecurityClearance,undefined);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

const toggleFor=(h,text)=>[...h.w.document.querySelectorAll('[role="switch"]')].find(x=>x.closest('label')?.textContent.includes(text));
test('the unrecorded-circumstances switch groups the categories it covers and keeps their stored choices',async()=>{
 const h=await fixture({applicationData:{defaultAnswers:['government','terms']}});
 try {
  await click(h,'答法');
  const master=()=>toggleFor(h,'资料里没写的特殊情况');
  assert(master());assert.equal(master().checked,false);
  assert.equal(toggleFor(h,'政府任职或政府官员关系').checked,true);
  for(const label of ['竞业或其他限制义务','犯罪、制裁或除名','被解雇','亲属在职、利益冲突或外部兼职','内推：无']) assert(toggleFor(h,label),label);
  master().click();await tick();
  for(const label of ['政府任职或政府官员关系','竞业或其他限制义务','犯罪、制裁或除名','被解雇','亲属在职、利益冲突或外部兼职','内推：无']) assert(!toggleFor(h,label),label);
  assert(h.w.document.body.textContent.includes('已包含这些单独的类别'));
  assert(h.w.document.body.textContent.includes('安全许可：无'));
  for(const label of ['背景调查与药检','常规招聘流程同意','联系现任或前任雇主']) assert(toggleFor(h,label),label);
  assert.equal(toggleFor(h,'常规招聘流程同意').checked,true);
  await click(h,'保存更改');await until(()=>h.writes.length===1);
  assert.deepEqual(h.writes[0].profile.applicationData.defaultAnswers,['government','terms','unrecorded']);
  master().click();await tick();
  assert.equal(toggleFor(h,'政府任职或政府官员关系').checked,true);
  await click(h,'保存更改');await until(()=>h.writes.length===2);
  assert.deepEqual(h.writes[1].profile.applicationData.defaultAnswers,['government','terms']);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('the clearance notice and replacement stay the same under the unrecorded-circumstances switch',async()=>{
 const h=await fixture({applicationData:{defaultAnswers:['clearance','unrecorded']}});
 try {
  await click(h,'事实');
  assert(h.w.document.body.textContent.includes('没有明确历史'));
  await choose(h,'持有状态','从未持有');
  await click(h,'保存更改');await until(()=>h.writes.length===1);
  assert.equal(h.writes[0].profile.employmentData.usSecurityClearanceStatus,'Never held');
  assert.deepEqual(h.writes[0].profile.applicationData.defaultAnswers,['unrecorded']);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('notes are written per section and earlier notes stay in the unsorted section',async()=>{
 const h=await fixture({applicationData:{aiNotes:'Synthetic earlier note.',pronouns:'They/them'}});
 try {
  await click(h,'备注');
  const labels=['特殊情况（只写确实有的）','身份与自我认定','工作许可与签证','工作与经历','教育','偏好与安排','其他（未分类）'];
  for(const label of labels) assert.equal(input(h,label)?.tagName,'TEXTAREA',label);
  assert.equal(input(h,'其他（未分类）').value,'Synthetic earlier note.');
  for(const label of labels.slice(0,6)) assert.equal(input(h,label).value,'');
  await fill(h,'特殊情况（只写确实有的）','Synthetic circumstance.');
  await fill(h,'教育','Synthetic education.');await fill(h,'教育','');
  await click(h,'保存更改');await until(()=>h.writes.length===1);
  assert.deepEqual(h.writes[0].profile.applicationData,{aiNotes:'Synthetic earlier note.',pronouns:'They/them',notes:{circumstances:'Synthetic circumstance.'}});
  // Moving the earlier text into a section by hand empties the unsorted one.
  await fill(h,'偏好与安排','Synthetic earlier note.');await fill(h,'其他（未分类）','');
  await fill(h,'特殊情况（只写确实有的）','');
  await click(h,'保存更改');await until(()=>h.writes.length===2);
  assert.deepEqual(h.writes[1].profile.applicationData,{pronouns:'They/them',notes:{preferences:'Synthetic earlier note.'}});
  await fill(h,'偏好与安排','');
  await click(h,'保存更改');await until(()=>h.writes.length===3);
  assert.deepEqual(h.writes[2].profile.applicationData,{pronouns:'They/them'});
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('the Profile page groups the same fields as 事实、求职条件、答法、备注',async()=>{
 const h=await fixture();
 try {
  assert.deepEqual([...h.w.document.querySelectorAll('[role=tab]')].map(t=>t.textContent.trim()),['事实','求职条件','答法','备注','答过的题']);
  const groups={
   personal:['名','邮箱','使用常用名','国家'],
   eligibility:['签证或身份','目前有美国工作许可','未来需要雇主担保','存在需披露的关系人任职','持有状态'],
   experience:['工作经历','教育经历','已取得最高学历','证书或执照','项目经历','语言'],
   links:['LinkedIn','其他链接','简历'],
   disclosure:['性别','族裔','本人服役情况','代词'],
   conditions:['首选工作地点（按优先顺序添加）','愿意搬迁','最早到岗日期','每周可工作时长','薪资要求','首选面试编程语言'],
   answering:['经历题','营销邮件和人才社区订阅','首选联系方式','得知岗位的渠道','默认答案'],
  };
  for(const [id,labels] of Object.entries(groups)){
   const card=h.w.document.getElementById(id);assert(card,id);
   for(const label of labels) assert(card.textContent.includes(label),id+': '+label);
  }
  const panel=id=>h.w.document.getElementById(id).closest('[data-slot=tabs-panel]');
  for(const id of ['eligibility','experience','links','disclosure']) assert.equal(panel(id),panel('personal'),id+' is a fact');
  assert.notEqual(panel('conditions'),panel('personal'));
  assert.notEqual(panel('answering'),panel('conditions'));
  assert(!h.w.document.getElementById('answering').textContent.includes('薪资要求'));
  assert(!h.w.document.getElementById('conditions').textContent.includes('经历题'));
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
