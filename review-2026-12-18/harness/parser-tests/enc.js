// tiny BSON encoder for tests: fields = [[type, name, payloadBytes]]
const cat=(...a)=>{const n=a.reduce((s,x)=>s+x.length,0);const o=new Uint8Array(n);let p=0;for(const x of a){o.set(x,p);p+=x.length;}return o;};
const i32=v=>{const b=new Uint8Array(4);new DataView(b.buffer).setInt32(0,v,true);return b;};
const i64=v=>{const b=new Uint8Array(8);new DataView(b.buffer).setBigInt64(0,BigInt(v),true);return b;};
const f64=v=>{const b=new Uint8Array(8);new DataView(b.buffer).setFloat64(0,v,true);return b;};
const cs=s=>cat(new TextEncoder().encode(s),Uint8Array.of(0));
const str=s=>{const e=cs(s);return cat(i32(e.length),e);};
const doc=fields=>{const body=cat(...fields.map(([t,n,p])=>cat(Uint8Array.of(t),cs(n),p)),Uint8Array.of(0));return cat(i32(body.length+4),body);};
module.exports={cat,i32,i64,f64,cs,str,doc};
