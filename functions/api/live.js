// Le Worker reçoit la même origine et le même en-tête de mise à niveau.
export function onRequestGet({env,request}) {
  return env.LEARNING ? env.LEARNING.fetch(request) : new Response(null,{status:503});
}
