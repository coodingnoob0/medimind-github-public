// PM2 process definition for the API (technology plan §2: Express under
// PM2, behind Cloudflare Tunnel, serving the built React app).
//   pm2 startOrReload deploy/ecosystem.config.cjs
// Settings come from backend/.env (see deploy/env.production.example).
const path = require('node:path');

module.exports = {
  apps: [
    {
      name: 'medimind',
      cwd: path.join(__dirname, '..', 'backend'),
      script: 'src/server.js',
      env: { NODE_ENV: 'production' },
      // t3.micro: 1 GiB shared with MongoDB and Meilisearch.
      node_args: '--max-old-space-size=320',
      max_memory_restart: '420M',
      // server.js stops Agenda and closes the DB on SIGINT before exiting.
      kill_timeout: 15000,
      restart_delay: 3000,
      time: true,
    },
  ],
};
