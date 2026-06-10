-- ============================================================
-- 实验室质量管理系统 - 建表脚本
-- 数据库: xys15189
-- 执行方式: 在 SSMS 中连接到 xys15189 后执行
-- ============================================================

USE xys15189;
GO

-- --------------------------------------------------------
-- 检验记录表
-- --------------------------------------------------------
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
  );
  PRINT '表 lab_inspections 创建成功';
END
ELSE
  PRINT '表 lab_inspections 已存在，跳过';
GO

-- --------------------------------------------------------
-- 质控记录表
-- --------------------------------------------------------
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
  );
  PRINT '表 lab_qc_records 创建成功';
END
ELSE
  PRINT '表 lab_qc_records 已存在，跳过';
GO

PRINT '建表脚本执行完毕';
GO
