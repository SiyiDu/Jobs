import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {JSDOM,VirtualConsole} from 'jsdom';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
const entry=fileURLToPath(new URL('../src/main.tsx',import.meta.url));
const bundle=(await build({entryPoints:[entry],bundle:true,write:false,format:'iife',platform:'browser',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'},logLevel:'silent'})).outputFiles[0].text;
const modelBundle=(await build({entryPoints:[fileURLToPath(new URL('../src/manage/model.ts',import.meta.url))],bundle:true,write:false,format:'iife',globalName:'model',platform:'node',logLevel:'silent'})).outputFiles[0].text;
const tick=()=>new Promise(resolve=>setTimeout(resolve,30));
const ng='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',intern='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
async function fixture(route='/',authenticated=true,legacy=false,applications,settings,extra={}){
 const errors=[],requests=[],vc=new VirtualConsole();vc.on('jsdomError',e=>errors.push(e.message));vc.on('error',e=>errors.push(String(e)));
 const dom=new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>',{url:'https://jobs.test/'+(legacy?'manage/':'')+'#'+(route==='/'?'/applications':route),runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:vc});
 const w=dom.window;w.structuredClone=structuredClone;w.TextEncoder=TextEncoder;w.AbortSignal=AbortSignal;w.CSS={supports:()=>false,escape:v=>String(v).replace(/[^a-zA-Z0-9_-]/g,c=>'\\'+c)};w.matchMedia=()=>({matches:false,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}});w.ResizeObserver=class{observe(){}unobserve(){}disconnect(){}};w.IntersectionObserver=class{observe(){}unobserve(){}disconnect(){}};const scrolled=[];w.HTMLElement.prototype.scrollIntoView=function(){scrolled.push(this.id);};w.HTMLElement.prototype.scrollTo=()=>{};w.Element.prototype.getAnimations=()=>[];
 w.eval(modelBundle+';globalThis.model=model;');const records={};for(const [id,name]of [[ng,'Newgrad'],[intern,'Intern']]){const profile=structuredClone(w.model.defaultProfile);profile.profileName=name;profile.nameData.firstName=name;profile.nameData.lastName='Demo';records[id]={id,profile,last_sync:'v1'};}
 for(const [id,resume] of Object.entries(extra.profileResumes||{}))Object.assign(records[id].profile.resumeData,resume);
 let docs={appliedList:{revision:1,value:[{id:'application-1',version:1,kind:'newgrad',jobTitle:'Software Intern',jobLink:'https://jobs.example/1',companyName:'Example',companyLink:'',date:new Date().toISOString(),status:'applied',profileName:'Intern'}]},['jobsResponses:'+ng]:{revision:1,value:[{key:'source',keywords:['source'],response:'NEWGRAD_RESPONSE',appearances:1,fromAutofill:true}]},['jobsResponses:'+intern]:{revision:1,value:[{key:'source',keywords:['source'],response:'INTERN_RESPONSE',appearances:1,fromAutofill:true}]}};
 if(applications)docs.appliedList.value=applications;
 if(extra.reviews)docs.applicationProgressReview={revision:0,value:extra.reviews};
 for(const [key,value] of Object.entries(extra.savedViews||{}))w.sessionStorage.setItem(key,JSON.stringify(value));
 if(settings)docs.settings={revision:1,value:structuredClone(settings)};
 let failProfile=false;const meta=extra.meta||{[ng]:{tag:'newgrad',isDefault:true},[intern]:{tag:'internship',isDefault:true}};
 // 答过的题 as the service lists them (synthetic rows).
 const saved=extra.savedAnswers||{revision:1,answerSince:'2026-10-01T00:00:00+00:00',rows:[]};
 w.fetch=async(url,init={})=>{const rawURL=url,params=new URL(url,w.location.href).searchParams;if(url.startsWith('/api/manage/state?'))url='/api/manage/state'+(params.get('applications')==='0'?'?applications=0':'');requests.push({url,rawURL,body:init.body});let data,status=200;const body=init.body?JSON.parse(init.body):null;
  if(url==='/api/session')data={authenticated};
  else if(url.startsWith('/api/jobs?'))data={jobs:[],application_counts:{submitted:0},total:0,source_health:[]};
  else if(url==='/api/application-overview')data={highest_stage_counts:{newgrad:{no_answer:docs.appliedList.value.filter(r=>r.kind==='newgrad').length},internship:{no_answer:docs.appliedList.value.filter(r=>r.kind==='internship').length}}};
  else if(url.startsWith('/api/application-counts?'))data={today:1,week:1};
  else if(url==='/api/manage/state'||url==='/api/manage/state?applications=0'){if(body){for(const c of body.changes){if((docs[c.key]?.revision||0)!==c.revision){status=409;break;}}if(status===200)for(const c of body.changes)docs[c.key]={value:c.value,revision:c.revision+1};}data=status===409?{error:'Conflict'}:docs;if(status===200&&url.endsWith('applications=0')){const {appliedList,applicationProgressReview,...rest}=data;data=rest;}}
  else if(url==='/api/manage/progress-review'){
    const row=docs.appliedList.value.find(r=>r.id===body.application_id),review=docs.applicationProgressReview.value.find(r=>r.job_id===body.review_id);
    if(!row||row.progress.version!==body.expected_version){status=409;data={error:'Progress version conflict'};}
    else{row.progress={...row.progress,stage:review.stage,version:row.progress.version+1};docs.applicationProgressReview.value=docs.applicationProgressReview.value.filter(r=>r!==review);data={applied:true};}
  }
  else if(url==='/api/manage/applications'){
    if(!body)data={applications:docs.appliedList.value};
    else {for(const change of body.changes){const index=docs.appliedList.value.findIndex(r=>r.id===change.application_id);if(change.action==='create')docs.appliedList.value.push({...change.value,id:w.crypto.randomUUID(),version:1});else if(index<0||docs.appliedList.value[index].version!==change.expected_version){status=409;data={error:'Application version conflict'};break;}else if(change.action==='delete')docs.appliedList.value.splice(index,1);else docs.appliedList.value[index]={...change.value,version:change.expected_version+1};}data??={ok:true};}
  }
  else if(url.includes('/saved-answers')){const key=decodeURIComponent(url.split('/saved-answers/')[1]||'');
    if(init.method==='GET')data=saved;
    else if(body.expected_revision!==saved.revision){status=409;data={error:'答过的题已在别处更新，请刷新后再改'};}
    else{const row=saved.rows.find(r=>r.key===key);if(init.method==='DELETE')saved.rows=saved.rows.filter(r=>r!==row);else Object.assign(row,body.scope?{scope:body.scope}:{},body.response?{response:body.response}:{},{origin:'person',via:'website',reuse:{direct:true,reasons:[]}});saved.revision++;data=saved;}}
  else if(url==='/api/manage/profiles/tag-migration')data=extra.tagMigration||{migratedAt:null,bothKinds:[]};
  else if(url.startsWith('/api/manage/profiles')){const [id,part]=url.split('/').slice(4);const list=()=>Object.values(records).map(r=>({id:r.id,profileName:r.profile.profileName,tag:meta[r.id]?.tag??null,isDefault:!!meta[r.id]?.isDefault,resumeFileName:r.profile.resumeData?.fileName||null,last_sync:r.last_sync}));if(part==='meta'){const m=meta[id]||={tag:null,isDefault:false};if('tag' in body)m.tag=body.tag;if(body.default)for(const other of Object.values(meta))other.isDefault=other===m;data=list();}else if(init.method==='GET'&&!id)data=list();else if(init.method==='GET')data=records[id||ng];else if(['POST','PUT'].includes(init.method)){if(failProfile||(id&&body.expected_sync!==records[id].last_sync)){status=409;data={error:'Profile version conflict'};}else{const pid=id||w.crypto.randomUUID();records[pid]={id:pid,profile:body.profile,last_sync:'v'+requests.length};if(!id&&body.tag)meta[pid]={tag:body.tag,isDefault:!!body.default};data={id:pid,last_sync:records[pid].last_sync};}}else throw Error('Unexpected profile method');}
  else throw Error('Unexpected URL '+url);
  if(url.startsWith('/api/manage/state')&&!body&&params.has('keys')){const keys=params.get('keys').split(','),revisions=JSON.parse(params.get('since')||'{}');data=Object.fromEntries(Object.entries(data).filter(([key,doc])=>['appliedList','applicationProgressReview'].includes(key)||keys.includes(key)&&revisions[key]!==doc.revision));}
  return {ok:status===200,status,json:async()=>structuredClone(data)};
 };
 w.eval(extra.bundle||bundle);const ready=()=>!authenticated?w.document.body.textContent.includes('连接你的 jobs'):route==='/profile/new'?w.document.querySelector('h1')?.textContent==='新建资料':route==='/profile'?w.document.querySelector('[aria-label="资料列表"] li'):route.startsWith('/profile')?w.document.getElementById('personal'):route.startsWith('/settings')?w.document.querySelectorAll('[role="switch"]').length>=4:/^[0-9]/.test(w.document.querySelector('.summary-strip .kpi__value')?.textContent||'');for(let i=0;i<100&&!ready();i++)await tick();await tick();await tick();
 return {w,dom,errors,requests,docs,records,meta,scrolled,saved,setFailProfile:v=>{failProfile=v;}};
}
const findButton=(h,text)=>[...h.w.document.querySelectorAll('button, [role=tab]')].find(b=>b.textContent.trim()===text||b.getAttribute('aria-label')===text);

async function click(h,text){let button=findButton(h,text);if(!button&&['导出 CSV','手动补录','投递进展图','编辑'].includes(text)){const menu=['编辑'].includes(text)?h.w.document.querySelector('td button[aria-haspopup]'):findButton(h,'列表更多操作');menu.click();await tick();await tick();button=[...h.w.document.querySelectorAll('[role=menuitem]')].find(n=>n.textContent===text);}assert(button,'button '+text);button.click();await tick();await tick();}
function fill(h,label,value){const labels=[...h.w.document.querySelectorAll('label')],node=labels.find(l=>l.textContent.replace('*','').trim()===label);const input=node?h.w.document.getElementById(node.htmlFor):h.w.document.querySelector(`[aria-label="${label}"]`);assert(input,'field '+label);const proto=input.tagName==='TEXTAREA'?h.w.HTMLTextAreaElement.prototype:h.w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(input,value);input.dispatchEvent(new h.w.Event('input',{bubbles:true}));}
async function until(predicate){for(let i=0;i<60;i++){if(predicate())return;await tick();}assert(predicate(),'condition did not become true');}


test('legacy profile route opens the same document; saved answers are read only in their own tab',async()=>{const h=await fixture('/profile/'+ng,true,true);try{await until(()=>h.w.document.getElementById('personal'));assert.equal(h.w.location.pathname,'/');assert.equal(h.w.location.hash,'#/profile/'+ng);assert.equal(h.w.document.querySelectorAll('header').length,1);assert(!h.w.document.body.textContent.includes('NEWGRAD_RESPONSE'));assert(!h.requests.some(r=>r.url.includes('/saved-answers')));assert(findButton(h,'答过的题'));assert.deepEqual(h.errors,[]);}finally{h.dom.window.close();}});
const savedRow=(key,patch={})=>({key,editable:true,question:'Synthetic question '+key,response:'Synthetic answer '+key,scope:'company',origin:'person',via:'page',capturedAt:'2026-10-05T10:00:00+00:00',jobKey:'["jobs.ashbyhq.com","path","/example/'+key+'"]',companyKey:'["jobs.ashbyhq.com","company","example"]',job:null,reuse:{direct:true,reasons:[]},...patch});
async function savedAnswersTab(rows){
 const h=await fixture('/profile/'+ng,true,false,undefined,undefined,{savedAnswers:{revision:1,answerSince:'2026-10-01T00:00:00+00:00',rows}});
 await click(h,'答过的题');await until(()=>h.w.document.querySelector('[aria-label="答过的题"]'));return h;
}
const savedItem=(h,key)=>h.w.document.querySelector(`[data-saved-answer="${key}"]`);
async function savedAction(h,key,label){const menu=savedItem(h,key).querySelector('button[aria-label$="的操作"]');menu.click();await tick();await tick();const item=[...h.w.document.querySelectorAll('[role=menuitem]')].find(n=>n.textContent===label);assert(item,'menu item '+label);assert.notEqual(item.getAttribute('aria-disabled'),'true',label+' is available');item.click();await tick();await tick();}
test('答过的题 shows each answer with its scope, source, time, job and why it is not reused directly',async()=>{
 const h=await savedAnswersTab([
  savedRow('global',{scope:'global',via:'review',job:{title:'Synthetic Engineer',company:'Example Co'}}),
  savedRow('legacy',{scope:null,companyKey:'',jobKey:'["jobs.lever.co","path","/other/2"]',capturedAt:'2026-09-01T10:00:00+00:00',reuse:{direct:false,reasons:['profile_changed','job_only']}}),
  savedRow('twice',{editable:false,via:'owner-message',reuse:{direct:false,reasons:['not_person']}})]);
 try{
  const text=key=>savedItem(h,key).textContent;
  assert.match(text('global'),/Synthetic answer global.*所有公司.*补答卡片.*Synthetic Engineer · Example Co.*遇到同一道题会直接沿用/s);
  assert.match(text('legacy'),/仅原岗位（未标范围）.*网页上填写.*jobs\.lever\.co.*资料更新过，下次会核对变动是否影响本题；只在原岗位直接沿用/s);
  assert.match(text('twice'),/留言说明.*不是你亲自确认的，只作参考。这道题有重复记录，暂不能修改/s);
  assert.equal(h.w.document.querySelectorAll('[aria-label="答过的题"] > li')[0].dataset.savedAnswer,'global','newest first');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('答过的题 names where a directly reused answer still is not reused, without claiming facts changed',async()=>{
 const h=await savedAnswersTab([
  savedRow('global',{scope:'global',reuse:{direct:true,reasons:[],limits:['country_bound','options_bound'],country:'US'}}),
  savedRow('company',{reuse:{direct:true,reasons:[],limits:['country_bound'],country:'US'}}),
  savedRow('free',{reuse:{direct:true,reasons:[],limits:[]}})]);
 try{
  const text=key=>savedItem(h,key).textContent;
  assert.match(text('global'),/遇到同一道题会直接沿用；只在US或未写明国家的表格沿用；选项不同的表格不沿用/);
  assert.match(text('company'),/遇到同一道题会直接沿用；只在US或未写明国家的表格沿用/);
  assert.doesNotMatch(text('company'),/选项不同/);
  assert.match(text('free'),/遇到同一道题会直接沿用/);assert.doesNotMatch(text('free'),/只在|选项不同/);
  const body=h.w.document.body.textContent;
  assert.match(body,/之前确认的回答，只有相关资料变动时才需要再确认/);
  assert.doesNotMatch(body,/事实或备注/);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('答过的题 changes scope, edits and deletes through the service with the listing revision',async()=>{
 const h=await savedAnswersTab([savedRow('a/1',{scope:null,companyKey:'',reuse:{direct:false,reasons:['job_only']}}),savedRow('b')]);
 try{
  const sent=[];h.w.addEventListener('message',e=>{if(e.data?.type==='jobs:website-saved')sent.push(e.data.type);});
  const writes=()=>h.requests.filter(r=>r.url.includes('/saved-answers/')).map(r=>[decodeURIComponent(r.url.split('/saved-answers/')[1]),JSON.parse(r.body)]);
  await savedAction(h,'a/1','改为仅本岗位');
  await until(()=>savedItem(h,'a/1').textContent.includes('仅本岗位')&&!savedItem(h,'a/1').textContent.includes('未标范围'));
  await savedAction(h,'b','修改回答');fill(h,'回答','Edited synthetic answer');await tick();await click(h,'保存');
  await until(()=>savedItem(h,'b').textContent.includes('Edited synthetic answer'));
  assert.match(savedItem(h,'b').textContent,/网站上修改/);
  await savedAction(h,'b','删除');assert(h.w.document.body.textContent.includes('下次遇到这道题会重新作答'));await click(h,'删除');
  await until(()=>!savedItem(h,'b'));
  assert.deepEqual(writes(),[['a/1',{expected_revision:1,scope:'job'}],['b',{expected_revision:2,response:'Edited synthetic answer'}],['b',{expected_revision:3}]]);
  assert.deepEqual(h.requests.filter(r=>r.url.includes('/saved-answers/')).map(r=>r.url.includes('%2F')||!r.url.includes('a/1')),[true,true,true],'the key is one path segment');
  await until(()=>sent.length===3);
  // Another tab saved meanwhile: the write is refused and the listing re-read.
  h.saved.revision=9;const reads=h.requests.filter(r=>r.url.endsWith('/saved-answers')).length;
  await savedAction(h,'a/1','改为所有公司');
  await until(()=>h.w.document.body.textContent.includes('答过的题已在别处更新'));
  await until(()=>h.requests.filter(r=>r.url.endsWith('/saved-answers')).length>reads);
  assert.equal(h.saved.rows[0].scope,'job');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('one employment switch scopes rows, flow, export, counts and trash independently of Profiles',async()=>{
 const base={version:1,jobLink:'https://jobs.example/role',companyName:'Example',companyLink:'',date:new Date().toISOString(),status:'applied',profileName:'Shared Profile'};
 const rows=[{...base,id:'fulltime',kind:'newgrad',jobTitle:'Fulltime engineer'}, {...base,id:'internship',kind:'internship',jobTitle:'Intern engineer'}, {...base,id:'fulltime-other-profile',kind:'newgrad',jobTitle:'Another fulltime',profileName:'Other Profile'}];
 const h=await fixture('/',true,false,rows);
 try {
  await until(()=>h.w.document.body.textContent.includes('Fulltime engineer'));
  assert(h.w.document.body.textContent.includes('Another fulltime'));
  assert(!h.w.document.body.textContent.includes('Intern engineer'));
  assert.equal(h.w.document.querySelectorAll('.job-list-desktop tbody tr').length,2);
  assert(!h.w.document.body.textContent.includes('待核对邮件'));
  await click(h,'投递进展图');await until(()=>findButton(h,'暂无有效推进 · 2'));assert(findButton(h,'暂无有效推进 · 2'));await click(h,'取消');
  assert(!h.w.document.body.textContent.includes('暂无有效推进'));
  await click(h,'实习');
  await until(()=>h.w.document.body.textContent.includes('Intern engineer'));
  assert(!h.w.document.body.textContent.includes('Fulltime engineer'));
  assert(!h.w.document.body.textContent.includes('Another fulltime'));
  assert.equal(h.w.document.querySelectorAll('.job-list-desktop tbody tr').length,1);
  assert(h.requests.some(r=>r.url.startsWith('/api/application-counts?kind=internship&')));
  let exported;
  h.w.URL.createObjectURL=blob=>{exported=blob;return 'blob:test';};h.w.URL.revokeObjectURL=()=>{};
  h.w.HTMLAnchorElement.prototype.click=function(){};
  await click(h,'导出 CSV');
  const csv=await new Promise(resolve=>{const reader=new h.w.FileReader();reader.onload=()=>resolve(reader.result);reader.readAsText(exported);});
  assert.match(csv,/Intern engineer/);assert.doesNotMatch(csv,/Fulltime engineer|Another fulltime/);
  await click(h,'手动补录');fill(h,'岗位名称','New internship');await tick();await click(h,'添加');
  await until(()=>h.docs.appliedList.value.some(r=>r.jobTitle==='New internship'));
  const added=h.docs.appliedList.value.find(r=>r.jobTitle==='New internship');
  assert.equal(added.kind,'internship');assert.equal(added.profileName,'Intern');
  assert.deepEqual(added.profileSnapshot,{profileId:intern,profileName:'Intern',profileVersion:'v1'});
  await click(h,'岗位');await until(()=>h.requests.some(r=>r.url.startsWith('/api/jobs?')&&r.url.includes('kind=internship')));
  await click(h,'已删除');await until(()=>h.requests.some(r=>r.url.includes('view=trash')&&r.url.includes('kind=internship')));
  await click(h,'全职');await until(()=>h.requests.some(r=>r.url.includes('view=trash')&&r.url.includes('kind=newgrad')));
  await click(h,'已投递');await until(()=>h.w.document.body.textContent.includes('Fulltime engineer'));
  assert(!h.w.document.body.textContent.includes('Intern engineer'));
  assert.equal(h.requests.filter(r=>r.url==='/api/session').length,1);
  assert.deepEqual(h.errors,[]);
 } finally {h.dom.window.close();}
});
test('create profile requires a tag, preserves the existing profile and opens the new one',async()=>{const h=await fixture('/profile/new');try{const before=structuredClone(h.records[ng]);fill(h,'名','New');fill(h,'姓','Person');fill(h,'资料名称','Another');await tick();await click(h,'创建资料');await until(()=>h.w.document.body.textContent.includes('请选择资料用于全职还是实习'));assert.equal(Object.keys(h.records).length,2);await choose(h,'用于','实习');await click(h,'创建资料');await until(()=>Object.keys(h.records).length===3);assert.deepEqual(h.records[ng],before);const created=Object.values(h.records).find(r=>r.profile.profileName==='Another');assert(created);const post=JSON.parse(h.requests.filter(r=>r.url==='/api/manage/profiles'&&r.body).at(-1).body);assert.equal(post.tag,'internship');assert.equal(post.default,false);await until(()=>h.w.location.hash==='#/profile/'+created.id);await until(()=>h.w.document.getElementById('personal'));assert.deepEqual(h.errors,[]);}finally{h.dom.window.close();}});
test('highest-stage chart counts external and rejected applications once within each employment kind',async()=>{
 const base={version:1,jobLink:'',companyName:'Synthetic Employer',companyLink:'',date:new Date().toISOString(),profileName:'Shared'};
 const rows=Array.from({length:11},(_,i)=>{
  const stage=i<3?'interview':'assessment',rejected=i===2||i===3;
  return {...base,id:'synthetic-'+i,kind:i<6?'newgrad':'internship',jobTitle:'Role '+i,status:rejected?'rejected':stage,
   progress:{stage:rejected?'rejected':stage,highest_stage:stage,assessment_type:'owner_confirmed',ever_advanced:true,
    chart_path:[...(i<2?[{stage:'assessment'},{stage:'interview',round:1},{stage:'interview',round:2}]:i===2?[{stage:'interview'}]:[{stage:'assessment'}]),...(rejected?[{stage:'rejected'}]:[])]}};
 });
 const h=await fixture('/',true,false,rows);
 try {
  await click(h,'投递进展图');
  await until(()=>findButton(h,'在线测评 · 3'));
  assert(findButton(h,'面试 · 第 1 轮 · 2'));
  assert(findButton(h,'面试 · 第 2 轮 · 2'));
  assert(findButton(h,'面试 · 1'));
  assert(h.w.document.body.textContent.includes('共 6 条'));
  await click(h,'面试 · 第 2 轮 · 2');
  assert(h.w.document.body.textContent.includes('Role 0'));
  assert(h.w.document.body.textContent.includes('Role 1'));
  assert(!h.w.document.body.textContent.includes('Role 2'));
  await click(h,'投递进展图');await click(h,'在线测评 · 3');
  assert(h.w.document.body.textContent.includes('Role 3'));
  assert(!h.w.document.body.textContent.includes('Role 0'));
  await click(h,'实习');
  await click(h,'投递进展图');await until(()=>findButton(h,'在线测评 · 5'));
  assert(!findButton(h,'面试 · 第 2 轮 · 2'));
  assert(h.w.document.body.textContent.includes('共 5 条'));
  assert.deepEqual(h.errors,[]);
 } finally {h.dom.window.close();}
});
test('settings keep only the page flow switches and preserve old private configuration',async()=>{const settings={autofillSettings:{autoSubmit:false},premiumSettings:{responseContext:'Unmigrated synthetic context'}};const h=await fixture('/settings',true,false,undefined,settings);try{await until(()=>h.w.document.querySelectorAll('[role="switch"]').length===5);const [start,next]=h.w.document.querySelectorAll('[role="switch"]');assert.equal(start.checked,true);start.click();await until(()=>h.docs.settings.value.autofillSettings.autoStart===false);next.click();await until(()=>h.docs.settings.value.autofillSettings.autoClickNextPage===true);assert.equal(h.docs.settings.value.autofillSettings.autoStart,false);assert.equal(h.docs.settings.value.autofillSettings.autoSubmit,false);assert.equal(h.docs.settings.value.autofillSettings.saveApplications,true);assert.equal(h.docs.settings.value.autofillSettings.saveResponses,true);assert.equal(h.docs.settings.value.premiumSettings.responseContext,settings.premiumSettings.responseContext);assert.doesNotMatch(h.w.document.body.textContent,/Daily|Configuration|AI 回答|Workday 自动填写技能/);assert.deepEqual(h.errors,[]);}finally{h.dom.window.close();}});
const cardTitles=h=>[...h.w.document.querySelectorAll('[id^="settings-"]')].map(card=>card.id+':'+card.querySelector('.card__title')?.textContent);
const switchNamed=(h,label)=>[...h.w.document.querySelectorAll('[role="switch"]')].find(node=>node.closest('label')?.textContent.startsWith(label));
// The site menu holds 设置 and 退出登录; the navigation is 岗位、已投递、资料.
async function siteMenu(h){findButton(h,'设置与账号').click();await tick();await tick();return [...h.w.document.querySelectorAll('[role=menuitem]')];}
test('settings group every switch and entry by purpose, with automatic closing beside the other page flow switches',async()=>{
  const settings={autofillSettings:{autoStart:false,autoSubmit:false},premiumSettings:{responseContext:'Unmigrated synthetic context'}};
  const h=await fixture('/settings',true,false,undefined,settings);
  try{
    assert.deepEqual(cardTitles(h),['settings-flow:页面流程','settings-connection:连接与诊断']);
    const flow=h.w.document.getElementById('settings-flow');
    assert.deepEqual([...flow.querySelectorAll('[role="switch"]')].map(node=>node.checked),[false,false,false,false,true]);
    assert.match(flow.textContent,/自动开始.*自动下一页.*AI 开放题免审.*自动提交.*自动关闭已结束页面/s);
    assert.match(flow.textContent,/确认投递成功、已投过或岗位失效后立即关闭/);
    assert.equal(h.w.document.querySelectorAll('[role="switch"]').length,5,'every switch on the page belongs to the flow group');
    const saved=[];h.w.addEventListener('message',event=>{if(event.data?.type==='jobs:website-saved')saved.push(event.origin||h.w.location.origin);});
    await tick();assert.deepEqual(saved,[],'reading the page reports nothing');
    switchNamed(h,'自动关闭已结束页面').click();
    await until(()=>h.docs.settings.value.autofillSettings.autoCloseFinishedPages===false);
    await until(()=>saved.length===1);
    assert.equal(h.docs.settings.value.autofillSettings.autoStart,false);
    assert.equal(h.docs.settings.value.autofillSettings.autoSubmit,false);
    assert.equal(h.docs.settings.value.premiumSettings.responseContext,settings.premiumSettings.responseContext);
    await until(()=>switchNamed(h,'自动关闭已结束页面').checked===false);
    assert.match(h.w.document.getElementById('settings-connection').textContent,/更多 → 填写诊断/);
    assert.deepEqual((await siteMenu(h)).map(node=>node.textContent),['设置','退出登录'],'退出登录 moved into the site menu');
    assert.deepEqual(h.scrolled.filter(id=>id.startsWith('settings-')),[],'the plain settings address does not jump to a group');
    await tick();assert.equal(saved.length,1,'one saved change tells the extension once');
    assert.deepEqual(h.errors,[]);
  }finally{h.dom.window.close();}
});
test('open-ended draft review is opt-in and independent of automatic navigation',async()=>{
  const h=await fixture('/settings/flow',true,false,undefined,{autofillSettings:{autoClickNextPage:true,autoSubmit:false}});
  try{
    const toggle=()=>switchNamed(h,'AI 开放题免审');
    assert.equal(toggle().checked,false);
    for(const enabled of [true,false]){
      toggle().click();
      await until(()=>h.docs.settings.value.autofillSettings.autoApproveLongDrafts===enabled && toggle().checked===enabled);
      assert.equal(h.docs.settings.value.autofillSettings.autoClickNextPage,true);
      assert.equal(h.docs.settings.value.autofillSettings.autoSubmit,false);
    }
    assert.deepEqual(h.errors,[]);
  }finally{h.dom.window.close();}
});
test('a settings group address opens the settings page at that group',async()=>{
  for(const [route,target] of [['/settings/flow','settings-flow'],['/settings/connection','settings-connection']]){
    const h=await fixture(route);
    try{
      assert.equal(h.w.document.querySelector('h1')?.textContent,'设置',route);
      assert.deepEqual([...h.w.document.querySelectorAll('nav[aria-label="jobs 主导航"] [data-slot="navbar-item"]')].map(b=>b.getAttribute('aria-label')),['岗位','已投递','资料']);
      assert.equal(h.w.document.querySelector('nav [aria-current="page"]'),null,'the settings page is not in the navigation');
      assert.deepEqual(h.scrolled.filter(id=>id.startsWith('settings-')),[target],route);
      assert.deepEqual(h.errors,[]);
    }finally{h.dom.window.close();}
  }
  const h=await fixture('/settings/flow');
  try{
    h.w.location.hash='/settings/connection';
    await until(()=>h.scrolled.includes('settings-connection'));
    h.w.location.hash='/settings/platforms';await tick();await tick();
    assert.equal(h.w.document.getElementById('settings-platforms'),null,'the platform group stays hidden while it has no switch');
    assert.equal(h.w.document.querySelector('h1')?.textContent,'设置');
    assert.deepEqual(h.errors,[]);
  }finally{h.dom.window.close();}
});
test('a registered platform switch appears in its own group and writes the same settings document',async()=>{
  const registry=fileURLToPath(new URL('../src/manage/settings-switches.ts',import.meta.url));
  const platformBundle=(await build({entryPoints:[entry],bundle:true,write:false,format:'iife',platform:'browser',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'},logLevel:'silent',plugins:[{name:'platform-switch-fixture',setup(b){b.onLoad({filter:/settings-switches\.ts$/},async args=>args.path===registry?{loader:'ts',contents:(await readFile(registry,'utf8')).replace('platformSwitches: SettingSwitch[] = []','platformSwitches: SettingSwitch[] = [{key:"fixturePlatformFlow",label:"合成平台开关",description:"只用于测试的平台开关。",defaultOn:false}]')}:undefined);}}]})).outputFiles[0].text;
  assert.match(platformBundle,/fixturePlatformFlow/);
  const h=await fixture('/settings/platforms',true,false,undefined,{autofillSettings:{autoClickNextPage:true}},{bundle:platformBundle});
  try{
    await until(()=>h.w.document.querySelectorAll('[role="switch"]').length===6);
    assert.deepEqual(cardTitles(h),['settings-flow:页面流程','settings-platforms:平台','settings-connection:连接与诊断']);
    assert.deepEqual(h.scrolled.filter(id=>id.startsWith('settings-')),['settings-platforms']);
    const control=h.w.document.getElementById('settings-platforms').querySelector('[role="switch"]');
    assert.equal(control.checked,false);
    control.click();
    await until(()=>h.docs.settings.value.autofillSettings.fixturePlatformFlow===true);
    assert.equal(h.docs.settings.value.autofillSettings.autoClickNextPage,true);
    assert.deepEqual(h.errors,[]);
  }finally{h.dom.window.close();}
});
test('unauthenticated page never reads private documents',async()=>{const h=await fixture('/',false);try{assert.equal(h.requests.length,1);assert.match(h.w.document.body.textContent,/有服务器访问权限的助手/);}finally{h.dom.window.close();}});
test('editing one application retains its Profile and uses row mutation',async()=>{const h=await fixture();try{await click(h,'编辑');fill(h,'岗位名称','Edited Intern');await tick();await click(h,'保存');await until(()=>h.docs.appliedList.value[0].jobTitle==='Edited Intern');assert.equal(h.docs.appliedList.value[0].profileName,'Intern');assert(h.requests.some(r=>r.url==='/api/manage/applications'));assert(!h.requests.some(r=>r.url==='/api/manage/state'&&r.body&&JSON.parse(r.body).changes.some(c=>c.key==='appliedList')));assert.deepEqual(h.errors,[]);}finally{h.dom.window.close();}});
test('inline Profile edit saves bound revision and preserves attachments',async()=>{const h=await fixture('/profile/'+ng);try{await until(()=>h.w.document.getElementById('personal'));await click(h,'事实');fill(h,'名','Changed');await tick();await click(h,'保存更改');await until(()=>h.records[ng].profile.nameData.firstName==='Changed');const write=h.requests.find(r=>r.url==='/api/manage/profiles/'+ng&&r.body);assert.equal(JSON.parse(write.body).expected_sync,'v1');assert.deepEqual(h.records[ng].profile.resumeData,{resumeBase64:'',fileName:'',fileSize:0,dateUploaded:''});assert.deepEqual(h.errors,[]);}finally{h.dom.window.close();}});
test('failed inline save retains draft and blocks navigation until retry succeeds',async()=>{const h=await fixture('/profile/'+ng);try{await until(()=>h.w.document.getElementById('personal'));await click(h,'事实');h.setFailProfile(true);fill(h,'名','Keep my draft');await tick();assert(findButton(h,'已投递').disabled);await click(h,'保存更改');await until(()=>h.w.document.body.textContent.includes('Profile version conflict'));assert([...h.w.document.querySelectorAll('input')].some(i=>i.value==='Keep my draft'));const unsaved=new h.w.Event('beforeunload',{cancelable:true});h.w.dispatchEvent(unsaved);assert(unsaved.defaultPrevented);h.setFailProfile(false);await click(h,'保存更改');await until(()=>h.records[ng].profile.nameData.firstName==='Keep my draft');await tick();const saved=new h.w.Event('beforeunload',{cancelable:true});h.w.dispatchEvent(saved);assert(!saved.defaultPrevented);assert.deepEqual(h.errors,[]);}finally{h.dom.window.close();}});

async function choose(h,label,text){
 const button=h.w.document.querySelector(`button[aria-label="${label}"]`)||[...h.w.document.querySelectorAll('button')].find(b=>b.getAttribute('aria-labelledby')?.split(' ').some(id=>h.w.document.getElementById(id)?.textContent===label));
 assert(button,'select '+label);button.click();await tick();
 const option=[...h.w.document.querySelectorAll('[role=option]')].find(n=>n.textContent.trim()===text);assert(option,'option '+text);option.click();await tick();await tick();
}

test('new Profile blocks navigation and unloading until saved or explicitly discarded',async()=>{
 const h=await fixture('/profile/new');
 try {
  fill(h,'资料名称','Unsaved profile');await tick();
  assert(findButton(h,'岗位').disabled);
  const before=new h.w.Event('beforeunload',{cancelable:true});h.w.dispatchEvent(before);assert(before.defaultPrevented);
  h.w.location.hash='/settings';await until(()=>h.w.location.hash==='#/profile/new');
  assert([...h.w.document.querySelectorAll('input')].some(i=>i.value==='Unsaved profile'));
  await click(h,'放弃并返回');await until(()=>h.w.location.hash==='#/profile');
  const after=new h.w.Event('beforeunload',{cancelable:true});h.w.dispatchEvent(after);assert(!after.defaultPrevented);
  assert.equal(Object.keys(h.records).length,2);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('unknown applications remain reachable and the one 编辑 classifies the record with version checking',async()=>{
 const unknown={id:'unknown-1',version:7,kind:'unknown',jobTitle:'Unclassified engineer',jobLink:'https://jobs.example/unknown',companyName:'Example',companyLink:'',date:new Date().toISOString(),status:'interview',profileName:'Historical Profile'};
 const h=await fixture('/',true,false,[unknown]);
 try {
  assert(!h.w.document.body.textContent.includes('Unclassified engineer'));
  assert.equal(h.w.document.querySelector('.empty-state__title')?.textContent,'暂无投递记录');
  await click(h,'未分类 · 1');await until(()=>h.w.document.querySelector('.job-list-desktop').textContent.includes('Unclassified engineer'));
  await click(h,'编辑');assert(h.w.document.querySelector('[role=dialog]').textContent.includes('岗位类型'));
  await choose(h,'岗位类型','实习');await click(h,'保存');await until(()=>h.docs.appliedList.value[0].kind==='internship');
  const request=h.requests.find(r=>r.url==='/api/manage/applications'&&r.body);const change=JSON.parse(request.body).changes[0];
  assert.equal(change.expected_version,7);assert.equal(change.value.profileName,'Historical Profile');assert.equal(change.value.status,'interview');
  await click(h,'实习');await until(()=>h.w.document.querySelector('.job-list-desktop').textContent.includes('Unclassified engineer'));
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('applied controls restore independently by employment kind after navigation and reload state',async()=>{
 const base={version:1,jobLink:'',companyName:'Company',companyLink:'',date:'2026-10-20T12:00:00Z',status:'interview',profileName:'Shared'};
 const rows=[...Array.from({length:40},(_,i)=>({...base,id:'ng-'+i,kind:'newgrad',jobTitle:'Engineer '+String(i).padStart(2,'0')})),{...base,id:'intern-1',kind:'internship',jobTitle:'Intern role'}];
 const saved={'jobs:view:applied:newgrad':{query:'Engineer',status:'interview',from:'2026-10-01',to:'2026-10-22',page:2}};
 const h=await fixture('/',true,false,rows,undefined,{savedViews:saved});
 try {
  await until(()=>h.w.document.body.textContent.includes('Engineer 30'));
  assert(!h.w.document.querySelector('.job-list-desktop').textContent.includes('Engineer 00'));
  assert.equal(h.w.document.querySelector('[aria-label="搜索投递"]').value,'Engineer');
  await click(h,'实习');await until(()=>h.w.document.body.textContent.includes('Intern role'));
  assert.equal(h.w.document.querySelector('[aria-label="搜索投递"]').value,'');
  await click(h,'全职');await until(()=>h.w.document.body.textContent.includes('Engineer 30'));
  await click(h,'资料');await until(()=>h.w.location.hash==='#/profile');
  h.w.location.hash='/applied';await until(()=>h.w.document.body.textContent.includes('Engineer 30'));
  const persisted=JSON.parse(h.w.sessionStorage.getItem('jobs:view:applied:newgrad'));
  assert.equal(persisted.status,'interview');assert.equal(persisted.from,'2026-10-01');assert.equal(persisted.to,'2026-10-22');assert.equal(persisted.page,2);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('pending recruiting review requires an explicit application and sends the current progress version',async()=>{
 const row={id:'review-target',version:2,kind:'newgrad',jobTitle:'Engineer',jobLink:'',companyName:'Example',companyLink:'',date:'2026-10-20T12:00:00Z',status:'applied',profileName:'Shared',progress:{stage:'applied',version:4}};
 const review={job_id:'email:synthetic-message',message_id:'synthetic-message',received_at:1792600000,companyName:'Example',stage:'interview',label:'面试',summary:'Please choose an interview slot',candidates:[{id:row.id,companyName:row.companyName,jobTitle:row.jobTitle,jobLink:''}],email_url:'https://mail.google.com/mail/u/test/#all/synthetic-message'};
 const h=await fixture('/',true,false,[row],undefined,{reviews:[review]});
 try{
  await click(h,'待确认进展 · 1');await click(h,'核对');
  assert.equal(h.w.document.querySelector('a[href*="synthetic-message"]').getAttribute('href'),review.email_url);
  await click(h,'确认对应申请');assert(h.w.document.body.textContent.includes('请选择这封邮件对应的申请'));assert(!h.requests.some(r=>r.url==='/api/manage/progress-review'));
  await choose(h,'对应申请','Example · Engineer（全职，10/20）');
  await click(h,'确认对应申请');await until(()=>h.docs.applicationProgressReview.value.length===0);
  const body=JSON.parse(h.requests.find(r=>r.url==='/api/manage/progress-review').body);
  assert.equal(body.review_id,review.job_id);assert.equal(body.application_id,row.id);assert.equal(body.expected_version,4);assert(body.idempotency_key);
  assert(!findButton(h,'待确认进展 · 1'));assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('a delayed copy cannot overwrite a newer new-Profile draft',async()=>{
 const h=await fixture('/profile/new');
 try{
  await choose(h,'复制已有资料','Newgrad');
  let release,entered;const ready=new Promise(r=>entered=r),response=new Promise(r=>release=r),fetch=h.w.fetch;
  h.w.fetch=async(url,init)=>{if(url==='/api/manage/profiles/'+ng&&init.method==='GET'){entered();await response;}return fetch(url,init);};
  await click(h,'复制');await ready;
  fill(h,'资料名称','Keep newer draft');await tick();
  release();await tick();await tick();
  assert([...h.w.document.querySelectorAll('input')].some(i=>i.value==='Keep newer draft'));
  assert(![...h.w.document.querySelectorAll('input')].some(i=>i.value==='Newgrad 副本'));
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('each Profile downloads only its saved PDF with the original name and bytes', async () => {
 const pdf = (marker) => Buffer.concat([Buffer.from('%PDF-1.7\n%'), Buffer.from([0, 255, marker]), Buffer.from('\n%%EOF\n')]);
 const fullTime = pdf(1), internship = pdf(2);
 const h = await fixture('/profile/'+ng, true, false, undefined, undefined, {
  profileResumes: {
   [ng]: {fileName:'Synthetic full-time.pdf',resumeBase64:fullTime.toString('base64')},
   [intern]: {fileName:'合成实习.pdf',resumeBase64:internship.toString('base64')},
  },
 });
 try {
  const downloads = [];
  let blob;
  h.w.URL.createObjectURL = (value) => { blob = value; return 'blob:synthetic'; };
  h.w.URL.revokeObjectURL = () => {};
  h.w.HTMLAnchorElement.prototype.click = function () { downloads.push({name:this.download,blob}); };
  const assertDownload = async (name, expected) => {
   await click(h,'下载 PDF');
   const last = downloads.at(-1);
   assert.equal(last.name,name);
   assert.equal(last.blob.type,'application/pdf');
   const bytes = await new Promise((resolve, reject) => {
    const reader = new h.w.FileReader();
    reader.onload = () => resolve(Buffer.from(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(last.blob);
   });
   assert.deepEqual(bytes,expected);
  };
  await assertDownload('Synthetic full-time.pdf',fullTime);
  h.w.location.hash='/profile/'+intern;
  await until(()=>h.w.document.querySelector('h1')?.textContent.includes('Intern'));
  await assertDownload('合成实习.pdf',internship);

  const selector = h.w.document.querySelector('#links input[type=file]');
  const draft = new h.w.File([pdf(3)],'Unsaved.pdf',{type:'application/pdf'});
  Object.defineProperty(selector,'files',{value:[draft]});
  selector.dispatchEvent(new h.w.Event('change',{bubbles:true}));
  await until(()=>findButton(h,'保存更改') && !findButton(h,'保存更改').disabled);
  await assertDownload('合成实习.pdf',internship);
  assert.equal(downloads.length,3);
  assert(!h.requests.some(request=>request.url.startsWith('/api/manage/profiles/')&&request.body));
  assert.deepEqual(h.errors,[]);
 } finally {
  h.dom.window.close();
 }
});

test('the Profile page lists every Profile with its tag and default, and changes them without a Profile version',async()=>{
 const third='cccccccc-cccc-4ccc-cccc-cccccccccccc';
 const h=await fixture('/profile');
 try{
  assert.equal(h.w.document.querySelector('[aria-label="岗位类型"]'),null,'the header has no kind switch');
  const rows=()=>[...h.w.document.querySelectorAll('[aria-label="资料列表"] li')].map(li=>li.textContent);
  assert.equal(rows().length,2);
  assert.match(rows()[0],/Newgrad.*全职.*默认.*未上传简历/);assert.match(rows()[1],/Intern.*实习.*默认/);
  const profile=structuredClone(h.records[ng].profile);profile.profileName='Second NG';profile.resumeData.fileName='second.pdf';
  h.records[third]={id:third,profile,last_sync:'v1'};h.meta[third]={tag:null,isDefault:false};
  await click(h,'新建资料');await until(()=>h.w.document.querySelector('h1')?.textContent==='新建资料');
  h.w.location.hash='/profile';await until(()=>rows().length===3);
  assert.match(rows()[2],/Second NG.*未设标签.*second\.pdf/);
  const menu=async(name,item)=>{h.w.document.querySelector(`button[aria-label="${name}的操作"]`).click();await until(()=>[...h.w.document.querySelectorAll('[role=menuitem]')].some(n=>n.textContent===item));return [...h.w.document.querySelectorAll('[role=menuitem]')].find(n=>n.textContent===item);};
  assert.equal((await menu('Second NG','设为默认')).getAttribute('aria-disabled'),'true','an untagged Profile has no default');
  (await menu('Second NG','改标签')).click();await tick();await tick();
  await choose(h,'“Second NG”用于','全职');await click(h,'保存');
  await until(()=>h.meta[third].tag==='newgrad');
  (await menu('Second NG','设为默认')).click();
  await until(()=>h.meta[third].isDefault);
  await until(()=>/Second NG.*全职.*默认/.test(rows()[2]));
  assert(!/默认/.test(rows()[0]));
  const writes=h.requests.filter(r=>r.url===`/api/manage/profiles/${third}/meta`).map(r=>JSON.parse(r.body));
  assert.deepEqual(writes,[{tag:'newgrad'},{default:true}]);
  assert.equal(h.records[third].last_sync,'v1','tags are not Profile content');
  (await menu('Newgrad','打开')).click();
  await until(()=>h.w.location.hash==='#/profile/'+ng);await until(()=>h.w.document.getElementById('personal'));
  assert.match(h.w.document.querySelector('h1').textContent,/Newgrad（全职）/);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('the Profile page says once which Profile served both kinds before tags',async()=>{
 const h=await fixture('/profile',true,false,undefined,undefined,{tagMigration:{migratedAt:'2026-11-12T00:00:00+00:00',bothKinds:[{id:ng,profileName:'Newgrad'}]}});
 try{
  await until(()=>h.w.document.body.textContent.includes('实习岗位原来用的是“Newgrad”'));
  await click(h,'知道了');
  await until(()=>!h.w.document.body.textContent.includes('实习岗位原来用的是'));
  assert.equal(h.w.localStorage.getItem('jobs-tag-migration-seen'),'2026-11-12T00:00:00+00:00');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
 const quiet=await fixture('/profile');
 try{await tick();assert.doesNotMatch(quiet.w.document.body.textContent,/实习岗位原来用的是/);assert.deepEqual(quiet.errors,[]);}finally{quiet.dom.window.close();}
});
test('a Profile assumed when the job was marked submitted is shown as assumed',async()=>{
 const base={version:1,jobLink:'',companyName:'Example',companyLink:'',date:new Date().toISOString(),status:'applied',kind:'newgrad'};
 const rows=[{...base,id:'m',jobTitle:'Marked',profileName:'Newgrad',profileSnapshot:{profileId:ng,profileName:'Newgrad',profileVersion:'v1',profileSource:'marked'}},
  {...base,id:'r',jobTitle:'Reported',profileName:'Newgrad',profileSnapshot:{profileId:ng,profileName:'Newgrad',profileVersion:'v1'}}];
 const h=await fixture('/',true,false,rows);
 try{
  await until(()=>h.w.document.body.textContent.includes('Marked'));
  const row=title=>[...h.w.document.querySelectorAll('.job-list-desktop tbody tr')].find(tr=>tr.textContent.includes(title))?.textContent||'';
  assert.match(row('Marked'),/Newgrad（推定）/);
  assert.doesNotMatch(row('Reported'),/推定/);
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('the 已投递 count and list read the same kind when the board shows another',async()=>{
 const base={version:1,jobLink:'',companyName:'Example',companyLink:'',date:new Date().toISOString(),status:'applied',profileName:'Intern'};
 const rows=[{...base,id:'n',kind:'newgrad',jobTitle:'Old fulltime'},{...base,id:'i1',kind:'internship',jobTitle:'Summer A'},{...base,id:'i2',kind:'internship',jobTitle:'Summer B'}];
 // Only internship Profiles: the board shows internships; no kind was chosen yet.
 const h=await fixture('/',true,false,rows,undefined,{meta:{[ng]:{tag:'internship',isDefault:true},[intern]:{tag:'internship',isDefault:false}}});
 try{
  const count=()=>h.w.document.querySelector('button[aria-label="已投递"] .view-count')?.textContent;
  const listed=()=>[...h.w.document.querySelectorAll('.job-list-desktop tbody tr')].map(tr=>tr.textContent);
  await until(()=>listed().some(t=>t.includes('Old fulltime')));
  assert.equal(listed().length,1);
  await until(()=>count()==='1');
  await click(h,'实习');
  await until(()=>listed().some(t=>t.includes('Summer A')));
  assert.equal(listed().length,2);
  await until(()=>count()==='2');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});
test('applied history keeps the kind filter for its records and names the Profile each was submitted with',async()=>{
 const base={version:1,jobLink:'',companyName:'Example',companyLink:'',date:new Date().toISOString(),status:'applied'};
 const rows=[{...base,id:'a',kind:'newgrad',jobTitle:'Kept',profileName:'Newgrad',profileSnapshot:{profileId:ng,profileName:'Newgrad',profileVersion:'v1'}},
  {...base,id:'b',kind:'newgrad',jobTitle:'Edited later',profileName:'Newgrad',profileSnapshot:{profileId:ng,profileName:'Old name',profileVersion:'v0'}},
  {...base,id:'c',kind:'newgrad',jobTitle:'Removed',profileName:'Gone',profileSnapshot:{profileId:'dddddddd-dddd-4ddd-dddd-dddddddddddd',profileName:'Gone'}},
  {...base,id:'d',kind:'internship',jobTitle:'Old internship',profileName:'Legacy'}];
 const h=await fixture('/',true,false,rows,undefined,{meta:{[ng]:{tag:'newgrad',isDefault:true},[intern]:{tag:'newgrad',isDefault:false}}});
 try{
  await until(()=>h.w.document.body.textContent.includes('Kept'));
  const row=title=>[...h.w.document.querySelectorAll('.job-list-desktop tbody tr')].find(tr=>tr.textContent.includes(title))?.textContent||'';
  assert.match(row('Kept'),/Newgrad/);assert.doesNotMatch(row('Kept'),/已删除|之后已修改/);
  assert.match(row('Edited later'),/Old name（之后已修改）/);
  assert.match(row('Removed'),/Gone（已删除）/);
  // No Profile is tagged internship, yet its history keeps a filter.
  await click(h,'实习');await until(()=>row('Old internship'));
  assert.match(row('Old internship'),/Legacy/);
  await click(h,'岗位');await until(()=>h.requests.some(r=>r.url.startsWith('/api/jobs?')));
  assert(h.requests.filter(r=>r.url.startsWith('/api/jobs?')).every(r=>r.url.includes('kind=newgrad')),'the board shows only kinds with Profiles');
  assert(!findButton(h,'实习'),'one tag shows no board filter');
  assert.deepEqual(h.errors,[]);
 }finally{h.dom.window.close();}
});

test('a transcript belongs to one Profile and saving or removing it preserves the resume', async () => {
 const resume={fileName:'resume.pdf',resumeBase64:'JVBERi0xLjQK'};
 const h=await fixture('/profile/'+ng,true,false,undefined,undefined,{profileResumes:{[ng]:resume}});
 try {
  const input=()=>h.w.document.querySelector('#links [aria-label="成绩单"] input[type=file]');
  await until(input);
  const data='%PDF-1.4 synthetic grades';
  Object.defineProperty(input(),'files',{value:[new h.w.File([data],'grades.pdf',{type:'application/pdf'})]});
  input().dispatchEvent(new h.w.Event('change',{bubbles:true}));
  await until(()=>h.w.document.body.textContent.includes('待保存 · grades.pdf'));
  assert(!h.records[ng].profile.transcriptData);
  await click(h,'保存更改');
  await until(()=>findButton(h,'下载成绩单 PDF'));
  assert.equal(h.records[ng].profile.transcriptData.transcriptBase64,Buffer.from(data).toString('base64'));
  assert.equal(h.records[ng].profile.resumeData.resumeBase64,resume.resumeBase64);
  assert(!h.records[intern].profile.transcriptData);
  await click(h,'移除成绩单');
  await click(h,'保存更改');
  await until(()=>!h.records[ng].profile.transcriptData.fileName);
  assert.equal(h.records[ng].profile.resumeData.fileName,'resume.pdf');
  assert.deepEqual(h.errors,[]);
 } finally { h.dom.window.close(); }
});

test('settings display the loaded build and issue deliberate bridge commands',async()=>{
 const h=await fixture('/settings');
 try {
   const messages=[];
   h.w.postMessage=(value,target)=>{assert.equal(target,h.w.location.origin);messages.push(value.type)};
   const status=async(connected,queued=0)=>{
     h.w.dispatchEvent(new h.w.MessageEvent('message',{source:h.w,origin:h.w.location.origin,
       data:{type:'jobs:extension-status',installed:true,connected,queued,buildId:'abcdef0123456789'}}));
     await tick();
   };
   await status(true,2);
   assert.match(h.w.document.body.textContent,/abcdef0123456789/);
   assert(findButton(h,'断开同步').disabled);
   await click(h,'打开答题台');
   await status(true);
   h.w.confirm=()=>false;
   await click(h,'断开同步');
   h.w.confirm=()=>true;
   await click(h,'断开同步');
   await status(false);
   await click(h,'重新连接');
   assert.deepEqual(messages,['jobs:open-console','jobs:extension-disconnect','jobs:extension-connect']);
 }finally{h.dom.window.close()}
});
