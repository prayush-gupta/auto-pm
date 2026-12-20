'use strict';
const {createHash}=require('node:crypto');
const version='document-key-points-v2';
const schema={type:'object',additionalProperties:false,required:['items'],properties:{items:{type:'array',items:{type:'string',minLength:1}}}};
const prompt='Create a quick-reference snapshot of this document for story grooming. Return items as short, factual bullet points, one distinct fact per point. There is no limit on the number of points: preserve ALL substantive information, including behaviour, exact numbers and units, rules, exceptions, boundaries, dependencies, recorded decisions and explicitly unresolved questions. Keep each point concise without changing its meaning. Combine only true duplicates; keep similar rules separate when their conditions or exceptions differ. Do not write paragraphs, expand the source, invent requirements, add implementation plans or pad the list. Do not infer that an unstated detail is an unresolved question. Read the whole supplied section and finish all its points. The original document remains linked for verification and detailed lookup.';
const digest=text=>createHash('sha256').update(text).digest('hex');
function validate(value){
 require('./bootstrap/contracts.cjs').validate(schema,value);
 const seen=new Set();
 for(const item of value.items){const key=item.trim().toLowerCase().replace(/\s+/g,' ');if(!key||/[\r\n]/.test(item)||seen.has(key))throw Error('Document snapshot must contain distinct, single-line key points');seen.add(key);}
 return value;
}
function current(snapshot,source){return snapshot?.version===version&&snapshot.sourceId===source.document_id&&snapshot.contentHash===source.hash&&snapshot.updatedAt===source.revision;}
const render=snapshot=>snapshot.items.map(text=>'- '+text).join('\n');
module.exports={version,schema,prompt,digest,validate,current,render};
