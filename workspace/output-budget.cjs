'use strict';
function cap(output,maximum){
 if(maximum===undefined)return output;
 if(!Number.isSafeInteger(maximum)||maximum<256||maximum>65536)throw Error('Invalid task output budget');
 return Math.min(output,maximum);
}
module.exports={cap};
