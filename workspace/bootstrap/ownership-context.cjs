'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');
const context=new AsyncLocalStorage();
context.query=async function(pool,sql,values){
 const fence=context.getStore()?.beforeSave;
 if(!fence)return pool.query(sql,values);
 const db=await pool.connect();
 try{return await require('../planning-modes.cjs').transaction(db,async()=>{
  await fence(db);
  return db.query(sql,values);
 });}finally{db.release();}
};
module.exports=context;
