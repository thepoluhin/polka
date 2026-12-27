'use strict';
const zlib=require('node:zlib');
// Range budget includes repeated headers and overlap. Never ask for the whole object.
async function preview(file, read, allowance) {
  const size=file.size;
  let left=Math.min(Math.floor(size*.45),192*1024,allowance);
  const part=async(start,n)=>{
    if(n<=0||n>left||start<0||start+n>size) throw new Error('Недостаточно данных');
    left-=n;
    return read([start,start+n-1]);
  };
  if(left<128) return {};
  if(/\.fb2$/i.test(file.name)) {
    const head=await part(0,Math.min(32768,left));
    if(!left || head.includes('</binary>')) return {head};
    const tail=await part(size-left,left).catch(()=>null);
    return {head,tail};
  }
  if(/\.zip$/i.test(file.name)) {
    const h=await part(0,left);
    if(h.readUInt32LE()!==0x04034b50 || h.readUInt16LE(6)&1 || !/\.fb2$/i.test(h.toString('utf8',30,30+h.readUInt16LE(26)))) return {};
    const data=h.subarray(30+h.readUInt16LE(26)+h.readUInt16LE(28));
    const method=h.readUInt16LE(8);
    if(method===0) return {head:data};
    if(method===8) return {head:zlib.inflateRawSync(data,{finishFlush:zlib.constants.Z_SYNC_FLUSH,maxOutputLength:2**21})};
    return {};
  }
  const end=await part(size-Math.min(4096,left),Math.min(4096,left));
  const pos=end.lastIndexOf(Buffer.from([80,75,5,6]));
  if(pos<0||pos+22>end.length) return {};
  const offset=end.readUInt32LE(pos+16),len=end.readUInt32LE(pos+12);
  const directory=offset>=size-end.length ? end.subarray(offset-size+end.length,pos) : await part(offset,len);
  const index=[];
  for(let i=0;i+46<=directory.length && directory.readUInt32LE(i)===0x02014b50;){
    const n=directory.readUInt16LE(i+28);
    index.push({name:directory.toString('utf8',i+46,i+46+n),start:directory.readUInt32LE(i+42),method:directory.readUInt16LE(i+10),size:directory.readUInt32LE(i+20)});
    i+=46+n+directory.readUInt16LE(i+30)+directory.readUInt16LE(i+32);
  }
  const files=[];
  async function get(entry) {
    if(!entry || ![0,8].includes(entry.method) || entry.size+30>left) return;
    const header=await part(entry.start,30);
    if(header.readUInt32LE()!==0x04034b50) return;
    const compressed=await part(entry.start+30+header.readUInt16LE(26)+header.readUInt16LE(28),entry.size);
    const data=entry.method===8?zlib.inflateRawSync(compressed,{maxOutputLength:2**20}):compressed;
    files.push([entry.name,data]);return data;
  }
  const opf=await get(index.find(x=>/\.opf$/i.test(x.name)));
  if(opf){
    const tag=opf.toString().match(/<item\b[^>]*\bcover-image\b[^>]*>/i)?.[0];
    const name=tag?.match(/href=["']([^"']+)["']/i)?.[1].split('/').pop();
    const image=index.find(x=>name&&x.name.split('/').pop()===name)||index.find(x=>/cover[^/]*\.(jpe?g|png|webp)$/i.test(x.name));
    await get(image).catch(()=>{});
  }
  return {files};
}
module.exports=preview;
