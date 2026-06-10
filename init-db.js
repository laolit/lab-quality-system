const sql = require('mssql');
const dbConfig = require('./db.config');

async function createTables() {
  let pool;
  try {
    pool = await sql.connect(dbConfig);
    console.log('[DB] 连接成功，开始建表...');

    await pool.request().query(`
      IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='lab_inspections' AND xtype='U')
      BEGIN
        CREATE TABLE lab_inspections (
          id           INT IDENTITY(1,1) PRIMARY KEY,
          sampleId     NVARCHAR(100)  NOT NULL,
          testItem     NVARCHAR(200)  NOT NULL,
          testResult   NVARCHAR(200)  NOT NULL,
          unit         NVARCHAR(50)   DEFAULT '',
          testDate     DATE,
          operator     NVARCHAR(100)  NOT NULL,
          deviceId     NVARCHAR(100)  DEFAULT '',
          resultStatus NVARCHAR(20)   DEFAULT 'normal',
          remark       NVARCHAR(500)  DEFAULT '',
          createdAt    DATETIME       DEFAULT GETDATE()
        )
        PRINT 'lab_inspections 创建成功'
      END
    `);
    console.log('[OK] lab_inspections 表就绪');

    await pool.request().query(`
      IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='lab_qc_records' AND xtype='U')
      BEGIN
        CREATE TABLE lab_qc_records (
          id                INT IDENTITY(1,1) PRIMARY KEY,
          qcItem            NVARCHAR(200)  NOT NULL,
          status            NVARCHAR(20)   DEFAULT 'pending',
          qcDate            DATE,
          nonconformReason  NVARCHAR(500)  DEFAULT '',
          correctiveAction  NVARCHAR(500)  DEFAULT '',
          responsible       NVARCHAR(100)  DEFAULT '',
          deadline          DATE,
          correctiveStatus  NVARCHAR(20)   DEFAULT 'none',
          remark            NVARCHAR(500)  DEFAULT '',
          createdAt         DATETIME       DEFAULT GETDATE()
        )
        PRINT 'lab_qc_records 创建成功'
      END
    `);
    console.log('[OK] lab_qc_records 表就绪');

    console.log('\n建表完成！可以正常使用系统了。');
  } catch (err) {
    console.error('[ERROR]', err.message);
    process.exit(1);
  } finally {
    if (pool) await pool.close();
    process.exit(0);
  }
}

createTables();
