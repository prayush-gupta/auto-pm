'use strict';
const design=require('./design.cjs');
const local=require('./local.cjs');
const copilot=require('./copilot.cjs');

module.exports={contractVersion:1,adapters:[...design,...local,copilot]};
