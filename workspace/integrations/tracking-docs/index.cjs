'use strict';
module.exports={contractVersion:1,adapters:[
 require('./openproject.cjs'),...require('./jira.cjs'),require('./linear.cjs'),require('./github.cjs').tracking,
 require('./outline.cjs'),...require('./confluence.cjs'),require('./notion.cjs')
]};
