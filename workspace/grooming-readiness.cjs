"use strict";
const rules='List all uncertainties in ambiguities and only essential unresolved decisions in critical_ambiguities. An essential decision prevents implementing or testing the agreed outcome, conflicts with approved requirements, or blocks an essential prerequisite. Minor wording, optional enhancements and routine implementation choices do not stop progress; explain their deferral in readiness_reason. Every blocking_question must concern an essential decision. At least three testable criteria and no essential unresolved decisions are required for readiness. Do not promote readiness merely because a previous question has an answer.';
function critical(output){return output.critical_ambiguities??(output.blocking_questions||[]).map(q=>q.question);}
function validate(output){
 if(critical(output).some(q=>!(output.ambiguities||[]).includes(q)))throw Error('Critical ambiguities must also appear in ambiguities.');
 if(output.ready_for_development&&(output.acceptance_criteria.length<3||critical(output).length||(output.blocking_questions||[]).length))throw Error('Unresolved essential decisions cannot be ready for development.');
 return output;
}
module.exports={rules,critical,validate};
