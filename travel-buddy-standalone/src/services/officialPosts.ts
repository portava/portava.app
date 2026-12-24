import { messagingOwnerToken, type MessagingOwnerRequest } from './messagingOwnerRequest.ts'; import { tr } from '../i18n/index.ts';

export async function createOfficialPost(body: Record<string, unknown>, owner: MessagingOwnerRequest): Promise<{ok:true;postId:string}|{ok:false;error:string}> {
  const abort = new AbortController(); const timeout = setTimeout(() => abort.abort(), 20000);
  try {
    const token = await messagingOwnerToken(owner);
    if (!token || !owner.isCurrent()) return {ok:false,error:tr('posts.yourSignedSessionChangedReopenEditor')};
    const response = await fetch(`${process.env.EXPO_PUBLIC_API_BASE_URL ?? ''}/api/admin/portava/posts`, {
      method:'POST', headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'}, body:JSON.stringify(body), signal:abort.signal,
    });
    const result=await response.json();
    if (!owner.isCurrent()) return {ok:false,error:tr('posts.yourSignedSessionChangedReopenEditor')};
    if(!response.ok) return {ok:false,error:typeof result?.message==='string'?result.message:tr('posts.thePostCouldNotSavedTryAgain')};
    if(typeof result?.post?.id!=='string' || !/^[0-9a-f-]{36}$/i.test(result.post.id)) return {ok:false,error:tr('posts.theSavedPostCouldNotConfirmedRetry')};
    return {ok:true,postId:result.post.id};
  } catch { return {ok:false,error:tr('posts.couldNotConnectRetrySubmission')}; }
  finally {clearTimeout(timeout);}
}
