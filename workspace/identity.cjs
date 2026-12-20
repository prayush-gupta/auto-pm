const crypto=require('node:crypto');

function normalize(value){
  return String(value||'').normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
}

function outlineIdentity(outline){
  if(!outline||typeof outline!=='object')return '';
  const title=normalize(outline.title);
  const goal=normalize(outline.goal);
  const pages=(Array.isArray(outline.pages)?outline.pages:[]).map(page=>normalize(page?.title)).filter(Boolean);
  if(!title||!goal)return '';
  return crypto.createHash('sha256').update([title,goal,...pages].join('\0')).digest('hex');
}

class DuplicateOutlineError extends Error{
  constructor(existing){
    super('This outline already exists as "'+(existing.name||existing.id)+'". Open that project instead of creating another.');
    this.existingId=existing.id;
    this.existingName=existing.name;
  }
}

async function existingOutline(db,identity,exceptId){
  if(!identity)return null;
  const {rows}=await db.query(
    `SELECT id,name,state FROM pm_workspace.features
     WHERE content->>'outlineIdentity'=$1 AND id<>$2 LIMIT 1`,[identity,exceptId]);
  const found=rows[0];
  return found?.id?found:null;
}

async function assertUniqueOutline(db,p,outline){
  const identity=outlineIdentity(outline);
  if(!identity)throw Error('The outline needs a title and goal before it can be finalized.');
  const found=await existingOutline(db,identity,p.id);
  if(found)throw new DuplicateOutlineError(found);
  p.content.outlineIdentity=identity;
  return identity;
}

module.exports={outlineIdentity,DuplicateOutlineError,existingOutline,assertUniqueOutline};
