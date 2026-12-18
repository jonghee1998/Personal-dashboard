import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {join,relative,sep} from 'node:path';
import * as content from '../lib/architecture-content.ts';
import {architectureSections,apiRows,vercelEnv,githubSecrets,flowSteps,targetRows,targetDiagram,safeguardRows,summaryLines} from '../lib/architecture-content.ts';
import {SYNC_SCHEDULE,monitoredSources} from '../lib/dashboard-freshness.ts';

const root=new URL('..',import.meta.url).pathname;
const routeFiles=(dir)=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?routeFiles(join(dir,e.name)):e.name==='route.ts'?[join(dir,e.name)]:[]);
const apiPaths=()=>routeFiles(join(root,'app','api')).map(f=>'/'+relative(join(root,'app'),f).split(sep).slice(0,-1).join('/')).sort();

test('sections 00-09 appear in order with the required categories',()=>{
 assert.deepEqual(architectureSections.map(s=>s.no),['00','01','02','03','04','05','06','07','08','09']);
 assert.deepEqual(architectureSections.map(s=>s.kicker),['수집 일정','목표 구조','요약','아키텍처','배포·비밀값','데이터 흐름','화면','API','안전장치','개발 방식']);
 for(const s of architectureSections)assert.ok(s.title.length>0&&s.title.length<=30,s.title);
});

test('target table has 8 now→target rows with a phase per row',()=>{
 assert.equal(targetRows.length,8);
 assert.deepEqual(targetRows.map(r=>r.area),['저장소','AI 팀','수신 API','DB','배포','테스트','피클AI','화면']);
 for(const r of targetRows){
  for(const k of ['area','now','target','phase'])assert.ok(typeof r[k]==='string'&&r[k].trim().length>0,`${r.area}.${k}`);
  assert.match(r.phase,/^(완료|[1-9][0-9]*단계)$/,r.area);
 }
});

test('target table rows no longer mention the removed demo',()=>{
 for(const r of targetRows)assert.ok(!r.now.includes('데모'),`${r.area}.now mentions 데모: ${r.now}`);
});

test('target table phases point at roadmap phases that are not done yet',()=>{
 const phases=JSON.parse(readFileSync(join(root,'docs','roadmap.json'),'utf8')).phases;
 for(const r of targetRows){
  assert.ok(r.phase==='완료'||/^[1-9][0-9]*단계$/.test(r.phase),`${r.area}: phase must be 'N단계' or '완료' (got ${r.phase})`);
  if(r.phase==='완료')continue;
  const id=r.phase.replace(/단계$/,'');
  const phase=phases.find(p=>p.id===id);
  assert.notEqual(phase,undefined,`${r.area}: docs/roadmap.json has no phase with id '${id}'`);
  assert.notEqual(phase.status,'done',`${r.area}: roadmap phase ${id} is already done but the row still shows '${r.phase}'. 단계를 done 으로 바꿀 때 targetRows 와 docs/architecture.json 의 해당 행도 함께 갱신하세요(phase → '완료').`);
 }
});

test('screen row is complete after step 7',()=>{
 const screen=targetRows.find(r=>r.area==='화면');
 assert.notEqual(screen,undefined);
 assert.equal(screen.phase,'완료');
});

test('docs/architecture.json target table matches targetRows',()=>{
 const doc=JSON.parse(readFileSync(join(root,'docs','architecture.json'),'utf8'));
 const head=['영역','지금','목표','단계'];
 const tables=[];
 const walk=(v)=>{
  if(Array.isArray(v)){v.forEach(walk);return;}
  if(v&&typeof v==='object'){
   if(Array.isArray(v.head)&&JSON.stringify(v.head)===JSON.stringify(head))tables.push(v);
   Object.values(v).forEach(walk);
  }
 };
 walk(doc);
 assert.equal(tables.length,1,"docs/architecture.json must have exactly one table with head ['영역','지금','목표','단계']");
 assert.deepEqual(tables[0].rows,targetRows.map(r=>[r.area,r.now,r.target,r.phase]),'docs/architecture.json target table differs from targetRows — 둘을 함께 갱신하세요');
});

test('target diagram text names dev/ops areas and the legend',()=>{
 assert.equal(targetDiagram.legend,'왼쪽 = AI가 만지는 개발 영역 · 진한 상자 = 실데이터(AI 접근 금지)');
 assert.deepEqual(targetDiagram.github,['GitHub · AI 팀','코드만 · 데이터 없음']);
 assert.ok(targetDiagram.ariaLabel.length>0);
 assert.doesNotMatch(JSON.stringify(targetDiagram),/vercel\.app|supabase\.co/i);
});

test('API table lists every app/api/**/route.ts exactly once',()=>{
 const files=apiPaths();
 assert.equal(files.length,3);
 assert.deepEqual([...apiRows.map(r=>r.path)].sort(),files);
});

test('removed /api/sync-runs has no row and 수신 API row no longer says 호환용 (12단계)',()=>{
 assert.ok(!apiRows.some(r=>r.path==='/api/sync-runs'));
 const doc=readFileSync(join(root,'docs','architecture.json'),'utf8');
 assert.ok(!doc.includes('/api/sync-runs'));
 assert.ok(!doc.includes('호환용으로 남김'));
 const row=targetRows.find(r=>r.area==='수신 API');
 assert.ok(row);
 assert.doesNotMatch(row.now,/호환용/);
 assert.equal(row.now,'v2 저장 전용 · 입력은 v2 본문과 카드 문자, 둘 다 아니면 410 (v1·실행 보고는 12단계에서 제거)');
 for(const w of ['v2 저장','v2 본문','카드 문자','410'])assert.ok(row.now.includes(w),w);
 assert.ok(!row.now.includes('v2 수신 전용'));
 const token=safeguardRows.find(r=>r.name==='ingest 토큰');
 assert.ok(token.desc.includes('수집기 API(/api/ingest)'));
 assert.ok(!token.desc.includes('sync-runs'));
});

test('API methods match the exported handlers of each route',()=>{
 for(const row of apiRows){
  const source=readFileSync(join(root,'app',row.path,'route.ts'),'utf8');
  const exported=[...source.matchAll(/export async function (GET|POST|PATCH|PUT|DELETE)\b/g)].map(m=>m[1]).sort();
  assert.deepEqual(row.methods.split(' · ').sort(),exported,row.path);
 }
});

test('no API is left marked for cleanup (one-off APIs removed in step 6-5)',()=>{
 const cleanup=apiRows.filter(r=>r.cleanup).map(r=>r.path);
 assert.deepEqual(cleanup,[]);
 const screen=readFileSync(join(root,'components','architecture-screen.tsx'),'utf8');
 assert.ok(!screen.includes('정리 예정'));
 assert.ok(!vercelEnv.some(e=>e.name==='BACKFILL_APPLY_ENABLED'));
});

test('environment variables are names used by the code, server-only ones are not public',()=>{
 const example=readFileSync(join(root,'.env.example'),'utf8');
 for(const env of vercelEnv){
  if(!env.note)assert.match(example,new RegExp('^'+env.name+'=','m'),env.name);
  assert.equal(env.scope==='공개',env.name.startsWith('NEXT_PUBLIC_'),env.name);
 }
 const workflows=readdirSync(join(root,'.github','workflows')).map(f=>readFileSync(join(root,'.github','workflows',f),'utf8')).join('\n');
 const secrets=[...new Set([...workflows.matchAll(/secrets\.([A-Z0-9_]+)/g)].map(m=>m[1]))].sort();
 assert.deepEqual(githubSecrets.map(s=>s.name).sort(),secrets);
});

test('data flow uses the upsert conflict key from the ingest route',()=>{
 // The ingest route writes only through the DB function; the conflict key lives in its upsert.
 const ingest=readFileSync(join(root,'app','api','ingest','route.ts'),'utf8');
 assert.match(ingest,/rpc\('dashboard_ingest_commit'/);
 const commit=readFileSync(join(root,'supabase','migrations','20261124000100_ingest_support.sql'),'utf8');
 assert.match(commit,/on conflict \(user_id, kind, external_id\) do update/);
 assert.ok(flowSteps.some(s=>s.line2.includes('user_id + kind + external_id')));
});

test('static content contains no URLs or secret-looking values',()=>{
 const text=JSON.stringify(content);
 assert.doesNotMatch(text,/https?:\/\//);
 assert.doesNotMatch(text,/supabase\.co|vercel\.app|eyJ[A-Za-z0-9_-]{10,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
});

test('dashboard registers the architecture tab outside the data-loading branch',()=>{
 const src=readFileSync(join(root,'components','dashboard','dashboard-shell.tsx'),'utf8');
 assert.match(src,/\['architecture','구조',''\]/);
 assert.match(src,/tab==='architecture'\?<ArchitectureScreen\/>:loading\?/);
 assert.match(src,/tab!=='architecture'&&<small className="pageUpdateTime"/);
 assert.match(src,/tab!=='architecture'&&<button type="button" className=\{"refreshButton"/);
});

// Step 2 (run #142): API 제목·도식을 현재 운영 기준(main 반영 즉시 배포, API 3개)으로 고정.
// 요약 문장 고정은 아래 '00 수집 일정' 테스트(main, 2026-12-03 일정 변경)가 맡는다.
const archDoc=()=>JSON.parse(readFileSync(join(root,'docs','architecture.json'),'utf8'));
const docSection=(no)=>archDoc().sections.find(s=>s.no===no);
const docDiagram=()=>docSection('01').blocks.find(b=>b.type==='diagram');

test('(c) API section title counts match apiRows and docs/architecture.json',()=>{
 const api=architectureSections.find(s=>s.kicker==='API');
 assert.equal(Number(api.title.match(/\d+/)[0]),apiRows.length);
 const collectors=api.title.match(/수집기 (\d+)개/);
 assert.ok(collectors,api.title);
 assert.equal(Number(collectors[1]),apiRows.filter(r=>r.caller.includes('수집기')).length);
 assert.equal(archDoc().sections.find(s=>s.kicker==='API').title,api.title);
});

test('(d) docs/architecture.json ops box second line matches targetDiagram.opsApp[2]',()=>{
 const box=docDiagram().boxes.find(b=>b.lines?.[0]==='Vercel 운영계');
 assert.ok(box,'no Vercel 운영계 box');
 assert.equal(box.lines[1],targetDiagram.opsApp[2]);
 assert.ok(box.lines[1].includes('main'));
});

test('(e) diagram labels say main 반영 즉시 배포',()=>{
 assert.ok(targetDiagram.ariaLabel.includes('main 반영 즉시 배포'));
 assert.ok(docDiagram().label.includes('main 반영 즉시 배포'));
});

test('(f) no stale 10개마다 / API 4개 wording',()=>{
 const texts=[JSON.stringify(targetDiagram),readFileSync(join(root,'docs','architecture.json'),'utf8'),readFileSync(join(root,'lib','architecture-content.ts'),'utf8')];
 for(const t of texts){
  assert.ok(!t.includes('10개마다'));
  assert.ok(!t.includes('API 4개'));
 }
});
test('00 수집 일정: 화면 표 = docs/architecture.json 00 표, 시각은 SYNC_SCHEDULE 에서',async()=>{
 const {scheduleHead,scheduleRows,summaryLines}=content;
 const {SYNC_SCHEDULE}=await import('../lib/dashboard-freshness.ts');
 const doc=JSON.parse(readFileSync(join(root,'docs','architecture.json'),'utf8'));
 assert.equal(doc.sections[0].no,'00');
 assert.equal(doc.sections[0].title,architectureSections[0].title);
 const table=doc.sections[0].blocks.find(b=>b.type==='table');
 assert.deepEqual(table.head,[...scheduleHead]);
 assert.deepEqual(table.rows,scheduleRows.map(r=>[...r]));
 assert.equal(scheduleRows.length,4,'scheduleRows 행 수: '+scheduleRows.length);
 for(const r of scheduleRows)assert.equal(r[2],'매일 '+SYNC_SCHEDULE.send,r[0]);
 const src=(dataset)=>{
  const list=monitoredSources.filter(s=>s.dataset===dataset);
  assert.ok(list.length>0,'monitoredSources 에 dataset 없음: '+dataset);
  return list;
 };
 const [tx]=src('transactions'),points=src('points'),[news]=src('news');
 assert.equal(tx.lagDays,1);
 assert.equal(points.length,2);
 for(const p of points)assert.equal(p.lagDays,0);
 assert.equal(news.lagDays,0);
 assert.equal(new Set(points.map(p=>p.collect)).size,1,'points collect 불일치');
 const row=(name)=>scheduleRows.find(r=>r[0]===name);
 assert.equal(row('카드 거래')[1],'전날 22:00');
 assert.equal(row('포인트')[1],'매일 07:00');
 assert.equal(row('뉴스')[1],'매일 07:00');
 assert.equal(row('카드 거래')[1],'전날 '+tx.collect);
 assert.equal(row('포인트')[1],'매일 '+points[0].collect);
 assert.equal(row('뉴스')[1],'매일 '+news.collect);
 assert.ok(architectureSections[0].title.includes(SYNC_SCHEDULE.send));
 assert.ok(summaryLines[0].includes(SYNC_SCHEDULE.send));
 assert.deepEqual(doc.sections[2].blocks[0].lines,[...summaryLines],'02 요약도 같은 문장');
});

test('buildScheduleRows: 합성 값 주입 · 오류',()=>{
 const {buildScheduleRows,BENEFIT_COLLECT}=content;
 const syn=[
  {dataset:'transactions',source:'합성A',collect:'05:15',lagDays:0},
  {dataset:'points',source:'합성A',collect:'06:45',lagDays:1},
  {dataset:'points',source:'합성B',collect:'06:45',lagDays:1},
  {dataset:'news',source:'합성C',collect:'09:30',lagDays:0}
 ];
 const rows=buildScheduleRows(syn,'06:05');
 assert.equal(rows.length,4);
 assert.equal(rows.find(r=>r[0]==='카드 거래')[1],'매일 05:15');
 assert.equal(rows.find(r=>r[0]==='포인트')[1],'전날 06:45');
 assert.equal(rows.find(r=>r[0]==='뉴스')[1],'매일 09:30');
 assert.equal(rows.find(r=>r[0]==='혜택')[1],BENEFIT_COLLECT);
 assert.equal(BENEFIT_COLLECT,'매일 07:00');
 for(const r of rows)assert.equal(r[2],'매일 06:05');
 const withNews=(over)=>syn.map(s=>s.dataset==='news'?{...s,...over}:s);
 assert.throws(()=>buildScheduleRows(withNews({lagDays:2}),'06:05'),/news/);
 assert.throws(()=>buildScheduleRows([syn[0],syn[1],{...syn[2],collect:'06:46'},syn[3]],'06:05'),/points/);
 assert.throws(()=>buildScheduleRows(syn.filter(s=>s.dataset!=='news'),'06:05'),/news/);
});

test('architecture-content.ts 소스에 일정 시각 리터럴이 없다(07:00 은 BENEFIT_COLLECT 한 줄)',()=>{
 const text=readFileSync(join(root,'lib','architecture-content.ts'),'utf8');
 assert.ok(!text.includes('07:20'));
 assert.ok(!text.includes('22:00'));
 const lines=text.split('\n').filter(l=>l.includes('07:00'));
 assert.equal(lines.length,1,'07:00 줄 수: '+lines.length);
 assert.ok(lines[0].includes('BENEFIT_COLLECT='));
 assert.equal(text.split('07:00').length-1,1);
});

