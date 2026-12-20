'use strict';
// Catalogs and comparison reports describe available/rejected options. The
// approved manifest supplies the chosen design and its Foundation obligations.
function select(sources){return sources.filter(source=>!/^architecture (?:pattern catalog|recommendation|pattern comparison)$/i.test(String(source.title||'').trim()));}
function guidance(selected){return 'Extract only work required by the approved product scope and selected design. Architecture catalogs, comparisons, examples, rejected options and lists of available patterns are reference material, never initiatives to implement. Do not propose an architecture pattern merely because it is mentioned. '+(selected?'The approved architecture selection is '+selected+'. Implement only its applicable obligations; do not implement competing alternatives.':'Do not invent an architecture choice.');}
module.exports={select,guidance};
