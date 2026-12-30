import {PbfWriter} from 'pbf';

// Générateur Protobuf autonome pour tester le lecteur sans données privées.
export function bulletin(time,version,trips,increment=0) {
  const p=new PbfWriter();
  p.writeMessage(1,(_,h)=>{
    h.writeStringField(1,'2.0');
    h.writeVarintField(2,increment);
    h.writeVarintField(3,time);
    h.writeStringField(4,version);
  });
  for(const [i,t] of trips.entries()) p.writeMessage(2,(_,entity)=>{
    entity.writeStringField(1,String(i));
    entity.writeMessage(3,(_,u)=>{
      u.writeMessage(1,(_,d)=>{
        d.writeStringField(1,t.id);
        d.writeStringField(3,t.day);
        d.writeVarintField(4,t.relation??0);
        d.writeStringField(5,t.route);
      });
      for(const [seq,id,delay,relation,absolute] of t.stops) u.writeMessage(2,(_,s)=>{
        if(seq!=null) s.writeVarintField(1,seq);
        for(const field of [2,3]) s.writeMessage(field,(_,e)=>{
          e.writeVarintField(1,delay);
          if(absolute) e.writeVarintField(2,absolute);
        });
        s.writeStringField(4,id);
        if(relation) s.writeVarintField(5,relation);
      });
    });
  });
  return p.finish();
}
