const A=require('./load.js');const zlib=require('zlib');const {cat}=require('./enc.js');
const a=new TextEncoder().encode('A'.repeat(5000)),b=new TextEncoder().encode('B'.repeat(5000));
const m=cat(new Uint8Array(zlib.gzipSync(a)),new Uint8Array(zlib.gzipSync(b)));
try{console.log('streaming multi',A.gunzipStreaming(m).length)}catch(e){console.log('streaming multi THROW',e.message)}
console.log('sync multi', A.fflate.gunzipSync(m).length);
