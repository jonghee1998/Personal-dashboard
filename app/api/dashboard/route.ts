import {NextResponse} from 'next/server';
import {serverDb} from '@/lib/supabase-server';
import {buildDashboardResponse} from '@/lib/dashboard-response';
export const dynamic='force-dynamic';
export async function GET(){
 const db=await serverDb();
 const {data:{user}}=await db.auth.getUser();
 if(!user)return NextResponse.json({error:'Unauthorized'},{status:401});
 const result=await buildDashboardResponse(user,{
   // Give every section its own window so dated news/card records cannot crowd out
   // undated subscriptions, point balances, applications or manually entered tasks.
   readGroup:async(kind:string,category?:'points'|'ai_subscription'|'applications')=>{
     let query=db.from('dashboard_items').select('*').eq('user_id',user.id).eq('kind',kind).neq('status','archived').neq('status','deleted');
     if(category==='applications')query=query.or('category.is.null,category.not.in.(points,ai_subscription)');
     else if(category)query=query.eq('category',category);
     const {data,error}=await query.order('updated_at',{ascending:false}).order('id',{ascending:true}).limit(500);
     return {data,error};
   },
   // Keyset pagination (id asc); 판정·반복은 lib/dashboard-read.ts 가 맡는다.
   readTransactionPage:async(after:string|null)=>{
     let query=db.from('dashboard_items').select('*').eq('user_id',user.id).eq('kind','transaction').neq('status','archived').neq('status','deleted').order('id',{ascending:true}).limit(500);
     if(after)query=query.gt('id',after);
     const {data,error}=await query;
     return {data,error};
   },
   readSyncRun:async(dataset:string,source:string)=>{
     const {data,error}=await db.from('dashboard_sync_runs').select('status,received_at,source_as_of').eq('user_id',user.id).eq('dataset',dataset).eq('source_system',source).order('received_at',{ascending:false}).limit(1);
     return {data,error};
   }
 });
 return NextResponse.json(result.body,{status:result.status,headers:result.headers});
}
