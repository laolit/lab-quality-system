// db.config.js — SQL Server 连接配置
module.exports = {
  user: 'ydh',
  password: 'Yuandonghui!2Sql',
  server: '10.1.10.213',
  database: 'xys15189',
  port: 10322,
  options: {
    encrypt: false,
    trustServerCertificate: true,
    enableArithAbort: true,
  },
  pool: {
    max: 10,
    min: 0,
    idleTimeoutMillis: 30000,
  },
  connectionTimeout: 15000,
  requestTimeout: 15000,
};
