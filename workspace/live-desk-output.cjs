// Only observable final response content may enter the functional stream.
// Some installed templates put reasoning in content without an opening <think> tag.
const verifiedFinalChannel=/^(?:gemma3(?:[.:/-]|$)|qwen2\.5(?:[.:/-]|$)|llama3(?:\.[12])?(?:[.:/-]|$))/i;
const reasoningFamily=/^(?:qwen3(?:[.:/-]|$)|deepseek-r1|gpt-oss)/i;
function outputGate(initialModel){
 let model=initialModel||'',separate=false,withheld=false;
 return {read(content,metadata={}){
  if(metadata.model)model=metadata.model;
  separate ||= metadata.reasoning_separate===true;
  const close=content.lastIndexOf('</think>');
  if(close>=0){withheld=false;return content.slice(close+8).replace(/^\s*\n/,'');}
  if(/<think\b/i.test(content)||reasoningFamily.test(model)&&!separate){withheld=true;return '';}
  if(separate||verifiedFinalChannel.test(model)){withheld=false;return content;}
  // Unknown templates need an explicit final boundary or verified separate reasoning channel.
  withheld=true;return '';
 },status:()=>({model,withheld})};
}
module.exports={outputGate};
