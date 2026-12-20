'use strict';
async function analyze(source,filename){
 if(source.length>2_000_000)throw Error('Code parse budget exceeded');
 const {parse}=await import(require('node:url').pathToFileURL(require.resolve('@babel/parser')).href),plugins=['jsx','decorators-legacy'];if(/\.tsx?$/.test(filename))plugins.push('typescript');
 const ast=parse(source,{sourceType:filename.endsWith('.cjs')?'commonjs':'unambiguous',plugins,attachComment:false,locations:true});
 const symbols=[],ranges=[],imports=[];
 function walk(node,parent){
  if(!node||typeof node!=='object')return;
  if(node.type==='ImportDeclaration'||node.type==='ExportNamedDeclaration'&&node.source||node.type==='CallExpression'&&node.callee?.name==='require'&&node.arguments[0]?.type==='StringLiteral')imports.push(source.slice(node.start,node.end));
  if(['FunctionDeclaration','ClassDeclaration','ClassMethod','ClassPrivateMethod','ObjectMethod','ArrowFunctionExpression','FunctionExpression'].includes(node.type)){
   const symbol=node.id?.name||node.key?.name||node.key?.id?.name||parent?.id?.name||parent?.key?.name;
   if(symbol&&node.loc){symbols.push(symbol);ranges.push({symbol,startLine:node.loc.start.line,endLine:node.loc.end.line});}
  }
  for(const [key,value] of Object.entries(node)){if(['loc','extra','comments','tokens'].includes(key))continue;if(Array.isArray(value)){for(const child of value)if(child?.type)walk(child,node);}else if(value?.type)walk(value,node);}
 }walk(ast,null);return {symbols:[...new Set(symbols)],ranges,imports,origin:'babel-ast'};
}
module.exports={analyze};
