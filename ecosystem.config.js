/**
 * PM2 配置文件 (宝塔面板专用)
 * 
 * 使用方法:
 * 1. 宝塔 PM2 管理器 → 添加项目
 * 2. 或命令行: pm2 start ecosystem.config.js
 */

module.exports = {
  apps: [
    {
      name: 'print-server',
      script: 'dist/index.js',
      cwd: '/www/wwwroot/print-server',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '256M',
      env: {
        NODE_ENV: 'production',
        PORT: 3000
      },
      error_file: './logs/error.log',
      out_file: './logs/out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      merge_logs: true,
      min_uptime: '10s',
      max_restarts: 10,
      restart_delay: 1000
    }
  ]
};
