'use strict';
const {Pool: PgPool} = require('pg');

// pg removes an idle client before emitting this event. A later checkout
// opens a new connection. In-flight query errors still reach their callers.
class Pool extends PgPool {
 constructor(options) {
  super(options);
  this.on('error', () => console.warn('Idle PostgreSQL connection lost.'));
 }
}
module.exports = {Pool};
