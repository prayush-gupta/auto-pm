'use strict';
const {PNG}=require('pngjs');
function compare(expected,actual){
 for(const b of [expected,actual]){
  if(!b||b.length<33||b.readUInt32BE(16)*b.readUInt32BE(20)>16000000)
   throw Error('Unsupported comparison size');
 }
 const a=PNG.sync.read(expected),b=PNG.sync.read(actual);
 if(a.width!==b.width||a.height!==b.height)
  return {severity:'review',reason:'Capture the approved viewport before comparing layout.'};
 // Compare local average colours to reduce isolated antialiasing noise.
 const regions=[];
 let tiles=0,changed=0;
 for(let y=0;y<a.height;y+=24)for(let x=0;x<a.width;x+=24){
  const delta=[0,0,0];
  let count=0;
  for(let j=y;j<Math.min(y+24,a.height);j++)for(let i=x;i<Math.min(x+24,a.width);i++){
   const offset=(j*a.width+i)*4;
   for(let c=0;c<3;c++)delta[c]+=a.data[offset+c]-b.data[offset+c];
   count++;
  }
  tiles++;
  if(delta.some(channel=>Math.abs(channel)>count*16)){
   changed++;
   if(regions.length<200)regions.push({x,y});
  }
 }
 const fraction=changed/tiles;
 return {severity:fraction>.2?'high':changed?'review':'none',changed,tiles,regions,
  reason:changed?'Review layout, colour and dynamic content in marked areas.':'No large local colour changes detected.'};
}
module.exports={compare};
