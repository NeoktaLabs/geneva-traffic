export function onRequestGet({env,request}) {
  if(!env.LEARNING) return new Response(null,{status:503});
  return env.LEARNING.fetch(new Request(new URL('/api/precision',request.url),{
    headers:{Authorization:request.headers.get('Authorization')||''}
  }));
}
