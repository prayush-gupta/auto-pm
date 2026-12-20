'use strict';
// Empty-list prose emitted by models is not an information requirement.
const empty=/^(?:none|n\/?a|not applicable|no (?:open questions|blocking questions|blockers)(?: remain| identified)?)[.!]?$/i;
function meaningful(items){return (items||[]).filter(item=>typeof item==='string'&&item.trim()&&!empty.test(item.trim()));}
module.exports={meaningful};
