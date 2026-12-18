const A=require('./load.js');const zlib=require('zlib');const {cat}=require('./enc.js');
const data=new Uint8Array(200000);for(let i=0;i<data.length;i++)data[i]=(i*2654435761>>>24)&0xff;
const gz=new Uint8Array(zlib.gzipSync(data));
const chk=(l,f)=>{try{const o=f();const ok=o.length===data.length&&o.every((x,i)=>x===data[i]);console.log(l,'len',o.length,'exact',ok)}catch(e){console.log(l,'THROW',e.message)}};
chk('plain',()=>A.tolerantGunzip(gz));
for(const pad of [1,3,4,7,15,16]){chk('trailing '+pad+' zeros',()=>A.tolerantGunzip(cat(gz,new Uint8Array(pad))));}
chk('trailing PKCS7 x10',()=>A.tolerantGunzip(cat(gz,new Uint8Array(10).fill(10))));
chk('trailing 0x01*4',()=>A.tolerantGunzip(cat(gz,new Uint8Array(4).fill(1))));
// multi-member
const half=data.length/2;const m=cat(new Uint8Array(zlib.gzipSync(data.subarray(0,half))),new Uint8Array(zlib.gzipSync(data.subarray(half))));
chk('multi-member',()=>A.tolerantGunzip(m));
// CRC corrupted
{const c=gz.slice();c[c.length-6]^=0xff;chk('bad CRC',()=>A.tolerantGunzip(c));}
// ISIZE smaller
{const c=gz.slice();c[c.length-3]=0;chk('ISIZE too small',()=>A.tolerantGunzip(c));}
// truncated
chk('truncated -100',()=>A.tolerantGunzip(gz.subarray(0,gz.length-100)));
chk('truncated -4 (no isize)',()=>A.tolerantGunzip(gz.subarray(0,gz.length-4)));
// corrupt byte in deflate body
{const c=gz.slice();c[5000]^=0x55;chk('flipped body byte',()=>A.tolerantGunzip(c));}
