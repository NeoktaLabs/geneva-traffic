// Permet de garder l'adresse Pages. Sans liaison, les horaires restent autonomes.
export function onRequestGet({env,request}) {
  if(!env.LEARNING) return new Response(null,{status:204});
  const url=new URL('/api/times',request.url);
  return env.LEARNING.fetch(url.href);
}
