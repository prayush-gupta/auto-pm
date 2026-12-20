'use strict';
// A separately qualified release; legacy stored contracts keep their old behavior.
const previous=require('./grooming-v2.cjs');
function requireInput(context){if(!context.final_story_input||!context.story_input_version)throw Object.assign(Error('This contract requires a retained synthesized story input.'),{code:'PROMPT_CONTEXT_INVALID',status:400});}
module.exports={...previous,
 assemble(options){requireInput(options.context);return previous.assemble(options);},
 contextFor(key,context,entry){requireInput(context);return previous.contextFor(key,context,entry);},
 validateOutput(key,output,context,schema,entry){requireInput(context);return previous.validateOutput(key,output,context,schema,entry);},
 inferValidated(options){requireInput(options.context);return previous.inferValidated(options);},
 schemaFor(key,context){return require('../../context-pipeline/contract.cjs').schema(require('../../grooming-output.cjs').schemaForFields(context.fields));}
};
