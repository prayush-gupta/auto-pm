// Format prose without changing code, links, or internal task-plan receipts.
function formatDescription(value){
 return String(value||'').split(/(<!--[\s\S]*?-->|```[\s\S]*?```|`[^`\n]*`|\]\([^\n)]*\))/g).map((part,index)=>index%2?part:part
  .replace(/&#(?:x(?:20|a0)|(?:32|160));|&nbsp;/gi,' ')
  .replace(/^(\s*(?:#{1,6}\s+)?)(test cases|definition of done|implementation steps|security considerations|data rules|interfaces|objective|blockers)(:?\s*)$/gim,(_,prefix,label,suffix)=>prefix+label[0].toUpperCase()+label.slice(1).toLowerCase()+suffix)).join('');
}
module.exports={formatDescription};
