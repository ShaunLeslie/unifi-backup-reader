const A=require('./load.js');const {cat,i32,i64,str,doc}=require('./enc.js');
const big=new Uint8Array(32*1024*1024);let t=Date.now();A.decrypt(big);console.log('aes-js 32MB ms',Date.now()-t);
const sel=doc([[0x02,'__cmd',str('select')],[0x02,'collection',str('stat')]]);
const one=doc([[0x07,'_id',new Uint8Array(12)],[0x02,'mac',str('aa:bb:cc:dd:ee:ff')],[0x12,'rx',i64(123456)],[0x09,'t',i64(1700000000000)],[0x03,'sub',doc([[0x10,'a',i32(1)],[0x02,'b',str('hello world')]])]]);
const n=Math.floor(50*1024*1024/one.length);const s=new Uint8Array(sel.length+n*one.length);s.set(sel,0);for(let i=0;i<n;i++)s.set(one,sel.length+i*one.length);
t=Date.now();const r=A.parsePlainStream(s);console.log('bson 50MB docs',n,'ms',Date.now()-t, 'heapMB',Math.round(process.memoryUsage().heapUsed/1e6));
