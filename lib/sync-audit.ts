export const datasets=['transactions','settlements','news','points','applications','subscriptions','tasks','events','journal'] as const;
export type Dataset=typeof datasets[number];
export const datasetFor=(row:{kind:string;category?:string|null}):Dataset|null=>{
 switch(row.kind){
 case 'transaction':return 'transactions';
 case 'settlement':return 'settlements';
 case 'news':return 'news';
 case 'task':return 'tasks';
 case 'event':return 'events';
 case 'journal':return 'journal';
 case 'benefit':return row.category==='points'?'points':row.category==='ai_subscription'?'subscriptions':'applications';
 default:return null;
 }
};
// lib/dashboard-read.ts instantKey 와 같은 규칙: 초까지는 Date.parse(오프셋 반영), 소수 부분은 9자리 정수.
const FRACTION=/([T ]\d{2}:\d{2}:\d{2})\.(\d+)/;
function instantKey(v:string):[number,number]{
 const m=FRACTION.exec(v);
 const seconds=m?Date.parse(v.replace(FRACTION,'$1')):NaN;
 if(!m||!Number.isFinite(seconds))return [Date.parse(v),0];
 return [seconds,Number((m[2]+'000000000').slice(0,9))];
}
// 시각 내림차순, 같은 시각(모양만 다름)이면 문자열 코드포인트가 큰 값이 앞.
function compareNewest(a:string,b:string){
 const [as,af]=instantKey(a);const [bs,bf]=instantKey(b);
 return (bs-as)||(bf-af)||(a<b?1:a>b?-1:0);
}
export function latestSourceTime(rows:{metadata?:Record<string,unknown>|null}[]){
 const values=rows.map(row=>row.metadata?.as_of).filter((v):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v)));
 return values.sort(compareNewest)[0]??null;
}
