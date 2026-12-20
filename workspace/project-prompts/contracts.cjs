'use strict';
const {catalog,definition,hash,signature,assertSupported}=require('./catalog.cjs');

// Supported descriptors travel with code. A database row can select an installed
// implementation, but cannot supply executable builders or validators.
const descriptorFields=['key','role','purpose','adapter','outputSchema','defaultInstructions','rules','bindings','required','maxChars','contractVersion','builderVersion','rulesVersion','suiteVersion','compatibilityVersion','contextTokens','outputTokens'];
function descriptor(entry){return Object.fromEntries(descriptorFields.map(k=>[k,entry[k]]));}
function releaseId(entry){return hash(descriptor(entry));}
function createRegistry(entries,current){
 const installed=new Map(entries.map(entry=>[releaseId(entry),Object.freeze(structuredClone(entry))]));
 function latest(key){return current?current(key):definition(key);}
 function all(key){return [...installed.values(),latest(key)].filter(e=>e.key===key);}
 function get(key,id){const e=all(key).find(e=>releaseId(e)===id);if(!e)throw Object.assign(Error('This prompt implementation is not installed. Restart after installing a supported version.'),{status:409,code:'PROMPT_RESTART_REQUIRED'});return e;}
 function compatible(key,identity){const candidates=all(key).filter(e=>signature(e)===identity);return candidates.at(-1)||null;}
 function snapshot(config){
  const e=config.releaseId?get(config.key,config.releaseId):all(config.key).find(e=>signature(e)===config.compatibility&&e.contractVersion===config.contractVersion&&e.builderVersion===config.builderVersion&&e.rulesVersion===config.rulesVersion);
  if(!e||e.rules!==config.protectedRules)throw Object.assign(Error('Stored prompt implementation is no longer supported. Restart with current configuration.'),{status:409,code:'PROMPT_RESTART_REQUIRED'});
  assertSupported(e);return e;
 }
 return {latest,get,compatible,snapshot,all};
}
const storyContextRelease={...definition('groom.story'),contractVersion:2,builderVersion:3,rulesVersion:3,suiteVersion:2,compatibilityVersion:4,rules:require('../context-pipeline/contract.cjs').rules,change:{classification:'compatibility-affecting',reason:'Versioned synthesized story input without citation requirements'}};
const registry=createRegistry([...Object.values(catalog),storyContextRelease,...require('./versions/grooming-v1.json'),...require('./versions/planning-v1.json'),...require('./versions/assistant-v1.json'),...require('./versions/application-v1.json'),...require('./versions/application-v2.json')],key=>definition(key));
module.exports={descriptor,releaseId,createRegistry,registry};
