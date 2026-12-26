import {z} from 'zod';

/** PATCH /api/items 본문. 상태 수정은 정산·할 일 체크(pending↔done)만, memo_done 은 메모 검색의 거래 완료 체크, 옛 형식 {id,status}(action 없음)는 받지 않는다. */
export const itemPatchSchema=z.discriminatedUnion('action',[
 z.object({action:z.literal('status'),id:z.string().uuid(),status:z.enum(['pending','done'])}),
 z.object({action:z.literal('memo'),id:z.string().uuid(),memo:z.string().max(400)}),
 z.object({action:z.literal('memo_done'),id:z.string().uuid(),done:z.boolean()})
]);
export type ItemPatch=z.infer<typeof itemPatchSchema>;
