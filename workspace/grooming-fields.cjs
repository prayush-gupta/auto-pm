const points=[1,2,3,5,8,13];
function resolveFields({priority,story_points,category},metadata){
 if(typeof priority!=='string')throw Error('Priority must be a catalogue name');
 const matches=(metadata?.priorities||[]).filter(p=>p.name.toLowerCase()===priority.toLowerCase());
 if(matches.length!==1||!Number.isSafeInteger(matches[0].id)||matches[0].id<1)throw Error('Priority is missing or ambiguous in the tracker catalogue');
 if(story_points!==null&&!points.includes(story_points))throw Error('Story points must be 1, 2, 3, 5, 8, 13 or null');
 if(!metadata?.writable?.priority||!metadata?.writable?.storyPoints)throw Error('Priority and Story Points must be writable for this story type');
 const fields={priority_id:matches[0].id,story_points};
 if(category!==undefined){
  const choices=(metadata.categories||[]).filter(c=>c.name===category);
  if(!metadata.writable.category||choices.length!==1)throw Error('Category must match one enabled project category');
  fields.category_id=choices[0].id;
 }
 return fields;
}
async function metadata(tracker,story){
 const projectId=Number(story._links.project.href.split('/').pop());
 const [schema,catalogue,categories]=await Promise.all([tracker('GET',story._links.schema.href),tracker('GET','/api/v3/priorities'),tracker('GET','/api/v3/workspaces/'+projectId+'/categories')]);
 return {writable:{priority:schema.priority?.writable===true,storyPoints:schema.storyPoints?.writable===true,category:schema.category?.writable===true},priorities:(catalogue._embedded?.elements||[]).filter(p=>p.isActive!==false).map(p=>({id:p.id,name:p.name})),categories:(categories._embedded?.elements||[]).map(c=>({id:c.id,name:c.name})),current:{priority:story._links.priority?.title,story_points:story.storyPoints??null,category:story._links.category?.title||null}};
}
module.exports={resolveFields,metadata};
