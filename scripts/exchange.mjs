// Réservé au traitement quotidien. Le navigateur public n'a aucune clé.
export function exchange({TRANSIT_WORKER_URL:url,CALIBRATION_TOKEN:token},request=fetch) {
  if(!url || !token || token.length<32) throw Error('URL du Worker ou secret manquant');
  const origin=new URL(url);
  if(origin.protocol!=='https:' || origin.username || origin.password || origin.pathname!=='/' ||
     origin.search || origin.hash) throw Error('Indiquer seulement l’origine HTTPS du Worker');
  async function call(date,archive) {
    const endpoint=new URL('/api/calibration',origin);
    if(date) endpoint.searchParams.set('date',date);
    const res=await request(endpoint.href,{
      method:date?'GET':'PUT',redirect:'error',signal:AbortSignal.timeout(60000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:archive?JSON.stringify(archive):undefined
    });
    if(!res.ok) throw Error('Échange de calibration refusé (HTTP '+res.status+')');
    return res.json();
  }
  return {
    async read(date,version) {
      const data=await call(date);
      if(data.version!==version || data.date!==date || !Array.isArray(data.rows))
        throw Error('Journal incompatible '+date);
      return data;
    },
    async publish(archive,reports=[]) {
      const data=await call(null,reports.length?{archive,reports}:archive);
      if(data.updated!==archive.dates.at(-1)) throw Error('Mise à jour non confirmée');
      return data.updated;
    }
  };
}
