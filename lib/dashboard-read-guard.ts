// 조회 응답을 화면에 반영해도 되는지 판정한다(화면 훅 밖의 순수 모듈, 외부 의존 없음).
// 조회가 진행되는 동안 쓰기가 시작되거나 끝나면(epoch 변화) 그 응답은 버리고,
// 쓰기가 모두 끝난 뒤 한 번 다시 조회한다.

export type ReadGuard = {
 startRead():number;
 beginWrite():void;
 endWrite():boolean;
 canApply(token:unknown):boolean;
 markStale():boolean;
};

export function createReadGuard():ReadGuard{
 let epoch=0,writes=0,stale=false;
 return{
  startRead(){return epoch},
  beginWrite(){writes++;epoch++},
  endWrite(){
   writes=Math.max(0,writes-1);epoch++;
   if(writes===0&&stale){stale=false;return true}
   return false;
  },
  // '모름'(숫자가 아닌 토큰)은 반영하지 않는다(fail-closed).
  canApply(token){return writes===0&&typeof token==='number'&&Number.isFinite(token)&&token===epoch},
  markStale(){
   if(writes===0){stale=false;return true}
   stale=true;return false;
  },
 };
}

// 같은 id 가 이미 있으면 같은 배열을 그대로, 없으면 끝에 붙인 새 배열을 돌려준다.
export function appendUnique<T extends {id:string}>(items:T[],row:T):T[]{
 return items.some(x=>x.id===row.id)?items:[...items,row];
}
