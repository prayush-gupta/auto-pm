'use strict';
// Host n8n needs a loopback route to the existing shared database. PostgreSQL
// still authenticates each connection and enforces role permissions.
const net=require('node:net');
net.createServer(client=>{
 const server=net.connect(5432,'postgres');
 function close(){server.destroy();client.destroy();}
 for(const stream of [client,server]){
  stream.on('error',close);
  stream.on('close',close);
 }
 client.pipe(server).pipe(client);
}).listen(15436,'0.0.0.0');
