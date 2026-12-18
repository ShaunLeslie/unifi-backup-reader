const A=require('./load.js');const {cat,i32,i64,f64,cs,str,doc}=require('./enc.js');
const show=(l,f)=>{try{console.log(l,JSON.stringify(f(),(k,v)=>typeof v==='bigint'?v.toString():v))}catch(e){console.log(l,'THROW',e.constructor.name,e.message)}};
// int64 precision
show('int64 2^53+1', ()=>A.bson(doc([[0x12,'x',i64(2n**53n+1n)]])).x);
show('int64 -1', ()=>A.bson(doc([[0x12,'x',i64(-1n)]])).x);
// decimal128 1.5 : significand 15, exponent -1 => biased 6175 -> bits
{const b=new Uint8Array(16);const dv=new DataView(b.buffer);dv.setBigUint64(0,15n,true);dv.setBigUint64(8,BigInt(6176-1)<<49n,true);show('dec128 1.5',()=>A.bson(doc([[0x13,'x',b]])).x);}
// __proto__
show('__proto__', ()=>{const d=A.bson(doc([[0x03,'__proto__',doc([[0x02,'db',str('a')],[0x02,'collection',str('b')],[0x08,'EOF',Uint8Array.of(1)]])],[0x02,'k',str('v')]]));return {keys:Object.keys(d),db:d.db,inDb:'db' in d, json:JSON.stringify(d)}});
show('proto global', ()=>({}).db);
// unknown type
show('unknown 0x14', ()=>A.bson(doc([[0x02,'a',str('x')],[0x14,'b',i32(1)]])));
// invalid utf8
show('bad utf8', ()=>A.bson(doc([[0x02,'a',cat(i32(3),Uint8Array.of(0xff,0xfe,0))]])));
// dup keys
show('dup', ()=>A.bson(doc([[0x10,'a',i32(1)],[0x10,'a',i32(2)]])));
// array order w/ nonsequential keys
show('array', ()=>A.bson(doc([[0x04,'a',doc([[0x10,'1',i32(1)],[0x10,'0',i32(0)],[0x10,'x',i32(9)]])]])));
// deep recursion
{let d=doc([[0x10,'z',i32(1)]]);for(let i=0;i<20000;i++)d=doc([[0x03,'a',d]]);show('deep',()=>typeof A.bson(d));}
// string missing NUL terminator
show('string no nul',()=>A.bson(doc([[0x02,'a',cat(i32(2),Uint8Array.of(0x41,0x42))]])));
// date out of range
show('date huge',()=>String(A.bson(doc([[0x09,'d',i64(2n**62n)]])).d));
// minkey/maxkey/undefined/code
show('misc',()=>A.bson(doc([[0xFF,'mn',new Uint8Array(0)],[0x7F,'mx',new Uint8Array(0)],[0x06,'u',new Uint8Array(0)],[0x0D,'js',str('f()')]])));
