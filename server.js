const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const crypto = require('crypto');
const sql = require('mssql');
const bcrypt = require('bcryptjs');
const dbConfig = require('./db.config');
const { generateSafetyPDF } = require('./pdf-safety');

// ── 用户与会话管理 ──────────────────────────────────────
let users = {};
const USERS_FILE = path.join(__dirname, 'users.json');
try {
  users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
  console.log('[Auth] 已加载 ' + Object.keys(users).length + ' 个用户');
} catch (e) {
  console.error('[Auth] 加载用户失败:', e.message);
}

const sessions = new Map(); // token → { username, displayName, role, expires }
const SESSION_DURATION = 8 * 60 * 60 * 1000; // 8小时
const COOKIE_NAME = 'lab_session';

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

// 清理过期会话（每5分钟）
setInterval(() => {
  const now = Date.now();
  for (const [token, session] of sessions) {
    if (session.expires < now) sessions.delete(token);
  }
}, 5 * 60 * 1000);

function getSession(req) {
  const cookie = req.headers.cookie || '';
  const match = cookie.match(new RegExp(COOKIE_NAME + '=([^;]+)'));
  if (!match) return null;
  const session = sessions.get(match[1]);
  if (!session || session.expires < Date.now()) {
    if (session) sessions.delete(match[1]);
    return null;
  }
  return session;
}

function requireAuth(req, res, handler) {
  const session = getSession(req);
  if (!session) {
    jsonResponse(res, { error: '未登录，请先登录' }, 401);
    return;
  }
  return handler(session);
}

// ── 数据库连接池 ──────────────────────────────────────────
let pool = null;

async function getPool() {
  if (pool && pool.connected) return pool;
  try {
    pool = await sql.connect(dbConfig);
    console.log('[DB] 数据库连接成功 → xys15189 @ 10.1.10.213:10322');
    return pool;
  } catch (err) {
    console.error('[DB] 连接失败:', err.message);
    throw err;
  }
}

// ── 工具函数 ──────────────────────────────────────────────
function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try { resolve(JSON.parse(body)); } catch (e) { resolve({}); }
    });
    req.on('error', reject);
  });
}

function jsonResponse(res, data, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(data));
}

function errorResponse(res, err, status = 500) {
  console.error('[API Error]', err.message);
  jsonResponse(res, { error: err.message }, status);
}

function serveFile(res, filePath, contentType) {
  try {
    const content = fs.readFileSync(filePath);
    res.writeHead(200, {
      'Content-Type': contentType + '; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
    });
    res.end(content);
  } catch (e) {
    res.writeHead(404);
    res.end('Not Found');
  }
}

function dateOrNull(val) {
  if (!val || val === '') return null;
  return val;
}

// ── HTTP 服务器 ───────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;

  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(200, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  // ── 静态文件 ──────────────────────────────────────────
  if (req.method === 'GET' && pathname === '/') {
    serveFile(res, path.join(__dirname, 'index.html'), 'text/html');
    return;
  }
  if (req.method === 'GET' && /\.(js|css|html)$/.test(pathname)) {
    const ext = pathname.split('.').pop();
    const types = { js: 'application/javascript', css: 'text/css', html: 'text/html' };
    serveFile(res, path.join(__dirname, pathname.slice(1)), types[ext] || 'text/plain');
    return;
  }

  // ── 数据库健康检查 ─────────────────────────────────────
  if (pathname === '/api/health') {
    try {
      const p = await getPool();
      const result = await p.request().query('SELECT GETDATE() AS now, DB_NAME() AS dbName');
      jsonResponse(res, { ok: true, ...result.recordset[0] });
    } catch (err) {
      jsonResponse(res, { ok: false, error: err.message }, 503);
    }
    return;
  }

  // ── 用户认证 ────────────────────────────────────────────
  // POST /api/login  — 登录
  if (pathname === '/api/login' && req.method === 'POST') {
    try {
      const body = await parseBody(req);
      const { username, password } = body;
      if (!username || !password) {
        jsonResponse(res, { error: '请输入用户名和密码' }, 400);
        return;
      }
      const user = users[username];
      if (!user) {
        jsonResponse(res, { error: '用户名或密码错误' }, 401);
        return;
      }
      const valid = bcrypt.compareSync(password, user.password);
      if (!valid) {
        jsonResponse(res, { error: '用户名或密码错误' }, 401);
        return;
      }
      const token = generateToken();
      sessions.set(token, {
        username,
        displayName: user.displayName || username,
        role: user.role || 'user',
        expires: Date.now() + SESSION_DURATION,
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Set-Cookie': COOKIE_NAME + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (SESSION_DURATION / 1000),
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Credentials': 'true',
      });
      res.end(JSON.stringify({
        username,
        displayName: user.displayName || username,
        role: user.role || 'user',
      }));
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // POST /api/logout  — 登出
  if (pathname === '/api/logout' && req.method === 'POST') {
    const cookie = req.headers.cookie || '';
    const match = cookie.match(new RegExp(COOKIE_NAME + '=([^;]+)'));
    if (match) sessions.delete(match[1]);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': COOKIE_NAME + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify({ success: true }));
    return;
  }

  // GET /api/session  — 检查当前会话是否有效
  if (pathname === '/api/session' && req.method === 'GET') {
    const session = getSession(req);
    if (!session) {
      jsonResponse(res, { authenticated: false }, 401);
    } else {
      jsonResponse(res, {
        authenticated: true,
        username: session.username,
        displayName: session.displayName,
        role: session.role,
      });
    }
    return;
  }

  // ═══════════════════ 以下是需要登录的业务API ═══════════════
  // 认证检查：除 /api/session 和 /api/health 外，所有 /api/ 开头的请求都需要登录
  if (pathname.startsWith('/api/') && pathname !== '/api/session' && pathname !== '/api/health' && pathname !== '/api/login' && pathname !== '/api/logout') {
    const session = getSession(req);
    if (!session) {
      jsonResponse(res, { error: '未登录，请先登录' }, 401);
      return;
    }
  }

  // ═══════════════════════════════════════════════════════
  //  安全自查表 API  (表: an_quan_zi_cha_biao，只增删改查，不改表结构)
  // ═══════════════════════════════════════════════════════

  // 字段定义：列名 → { 中文, 类型 }
  const SAFETY_COLS = [
    { col: 'yi_yuan_ming_cheng', label: '医院名称', type: 'nvarchar', len: 200 },
    { col: 'yi_yuan_di_zhi', label: '医院地址', type: 'nvarchar', len: 200 },
    { col: 'wen_jian_bian_hao', label: '文件编号', type: 'nvarchar', len: 50 },
    { col: 'ban_ben_hao', label: '版本号', type: 'nvarchar', len: 20 },
    { col: 'xiu_ding_hao', label: '修订号', type: 'nvarchar', len: 20 },
    { col: 'ye_ma', label: '页码', type: 'nvarchar', len: 50 },
    { col: 'sheng_xiao_ri_qi', label: '生效日期', type: 'date' },
    { col: 'zu_bie', label: '组别', type: 'nvarchar', len: 50 },
    { col: 'ri_qi', label: '日期', type: 'date' },
    { col: 'tong_dao_zhuang_kuang', label: '通道状况', type: 'nvarchar', len: 10 },
    { col: 'dian_rong_qi_zhuang_kuang', label: '电容器状况', type: 'nvarchar', len: 10 },
    { col: 'wei_xian_pin_zhuang_kuang', label: '危险品状况', type: 'nvarchar', len: 10 },
    { col: 'men_chuang_shui_dian_zhuang_kuang', label: '门窗水电状况', type: 'nvarchar', len: 10 },
    { col: 'xiao_fang_she_shi_zhuang_kuang', label: '消防设施状况', type: 'nvarchar', len: 10 },
    { col: 'qi_ta_yin_huan_zhuang_kuang', label: '其他隐患状况', type: 'nvarchar', len: 10 },
    { col: 'qian_ming', label: '签名', type: 'nvarchar', len: 50 },
    { col: 'biao_ben_shi_yong_zhuan_yong_tong_dao', label: '标本使用专用通道', type: 'nvarchar', len: 10 },
    { col: 'wai_lai_ren_yuan_jin_ru_guan_li', label: '外来人员进入管理', type: 'nvarchar', len: 10 },
    { col: 'shi_yan_shi_bing_xiang_suo_men_guan_li', label: '实验室冰箱锁门管理', type: 'nvarchar', len: 10 },
    { col: 'xi_shua_wu_pin_fen_lei_deng_ji', label: '洗刷物品分类登记', type: 'nvarchar', len: 10 },
    { col: 'lin_chuang_wei_sheng_wu_shi_fei_wu_chu_li', label: '临床微生物室废物处理', type: 'nvarchar', len: 10 },
    { col: 'jin_ru_shi_yan_shi_fang_hu_yong_pin', label: '进入实验室防护用品', type: 'nvarchar', len: 10 },
    { col: 'yi_liao_fei_wu_fen_lei_shou_ji', label: '医疗废物分类收集', type: 'nvarchar', len: 10 },
    { col: 'cai_zhi_xue_yi_ren_yi_zhen_yi_pian', label: '采指血一人一针一片', type: 'nvarchar', len: 10 },
    { col: 'wu_shi_cao_zuo_cai_zhi_xue', label: '无菌操作采指血', type: 'nvarchar', len: 10 },
    { col: 'chu_bei_wu_zi_zai_you_xiao_qi_nei', label: '储备物资在有效期内', type: 'nvarchar', len: 10 },
    { col: 'mei_ri_wu_biao_xiao_du', label: '每日物表消毒', type: 'nvarchar', len: 10 },
    { col: 'mei_yue_wu_biao_xiao_du_jian_ce', label: '每月物表消毒检测', type: 'nvarchar', len: 10 },
    { col: 'bei_you_xiao_du_fang_hu_wu_pin', label: '备有消毒防护物品', type: 'nvarchar', len: 10 },
    { col: 'he_li_shi_yong_sheng_wu_an_quan_gui', label: '合理使用生物安全柜', type: 'nvarchar', len: 10 },
    { col: 'shi_yan_shi_nei_wu_yan_jiu_huo_dong', label: '实验室内无研究活动', type: 'nvarchar', len: 10 },
    { col: 'shi_yan_shi_wu_wu_guan_wu_pin', label: '实验室无无关物品', type: 'nvarchar', len: 10 },
    { col: 'yang_pin_bao_guan_zheng_que', label: '样品保管正确', type: 'nvarchar', len: 10 },
    { col: 'jian_ce_yong_pin_qing_jie_zheng_qi', label: '检测用品清洁整齐', type: 'nvarchar', len: 10 },
    { col: 'wu_yin_xiang_zhun_que_du_xing_wei', label: '无影响准确度行为', type: 'nvarchar', len: 10 },
    { col: 'xia_ban_guan_chuang_suo_men', label: '下班关窗锁门', type: 'nvarchar', len: 10 },
    { col: 'mie_huo_qi_shu_liang', label: '灭火器数量', type: 'int' },
    { col: 'mie_huo_qi_you_xiao_qi', label: '灭火器有效期', type: 'nvarchar', len: 50 },
    { col: 'xiao_huo_shuan_wan_hao', label: '消火栓完好', type: 'nvarchar', len: 10 },
    { col: 'dian_li_yin_huan', label: '电力隐患', type: 'nvarchar', len: 10 },
    { col: 'yue_jian_cha_qian_ming', label: '月检查签名', type: 'nvarchar', len: 50 },
    { col: 'zhuang_tai', label: '状态', type: 'tinyint' },
  ];

  // 辅助：为 request 添加参数化输入
  function safetyInputs(req, body) {
    for (const c of SAFETY_COLS) {
      const val = body[c.col];
      if (c.type === 'nvarchar') {
        req.input(c.col, sql.NVarChar(c.len), val || null);
      } else if (c.type === 'date') {
        req.input(c.col, sql.Date, dateOrNull(val));
      } else if (c.type === 'int' || c.type === 'tinyint') {
        const n = val !== undefined && val !== null && val !== '' ? parseInt(val) : null;
        req.input(c.col, c.type === 'tinyint' ? sql.TinyInt : sql.Int, n);
      }
    }
  }

  // GET /api/safety — 查询列表
  if (pathname === '/api/safety' && req.method === 'GET') {
    try {
      const q = parsed.query.q || '';
      const p = await getPool();
      const result = await p.request()
        .input('q', sql.NVarChar(200), `%${q}%`)
        .query(`SELECT * FROM an_quan_zi_cha_biao
                WHERE yi_yuan_ming_cheng LIKE @q OR zu_bie LIKE @q OR qian_ming LIKE @q
                ORDER BY id DESC`);
      jsonResponse(res, result.recordset);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/safety/schema — 返回字段定义供前端使用
  if (pathname === '/api/safety/schema' && req.method === 'GET') {
    jsonResponse(res, SAFETY_COLS);
    return;
  }

  // POST /api/safety — 新增
  if (pathname === '/api/safety' && req.method === 'POST') {
    try {
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      safetyInputs(req2, body);
      const colNames = SAFETY_COLS.map(c => c.col).join(', ');
      const paramNames = SAFETY_COLS.map(c => `@${c.col}`).join(', ');
      const result = await req2.query(`INSERT INTO an_quan_zi_cha_biao (${colNames})
                OUTPUT INSERTED.*
                VALUES (${paramNames})`);
      jsonResponse(res, result.recordset[0], 201);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // PUT /api/safety/:id — 更新
  const safetyEditMatch = pathname.match(/^\/api\/safety\/(\d+)$/);
  if (safetyEditMatch && req.method === 'PUT') {
    try {
      const id = parseInt(safetyEditMatch[1]);
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      req2.input('id', sql.Int, id);
      safetyInputs(req2, body);
      const setClause = SAFETY_COLS.map(c => `${c.col}=@${c.col}`).join(', ');
      const result = await req2.query(`UPDATE an_quan_zi_cha_biao SET ${setClause}
                OUTPUT INSERTED.*
                WHERE id=@id`);
      if (result.recordset.length === 0) { jsonResponse(res, { error: 'Not found' }, 404); return; }
      jsonResponse(res, result.recordset[0]);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // DELETE /api/safety/:id — 删除
  if (safetyEditMatch && req.method === 'DELETE') {
    try {
      const id = parseInt(safetyEditMatch[1]);
      const p = await getPool();
      await p.request().input('id', sql.Int, id)
        .query('DELETE FROM an_quan_zi_cha_biao WHERE id=@id');
      jsonResponse(res, { success: true });
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/export/safety — 导出CSV
  if (pathname === '/api/export/safety' && req.method === 'GET') {
    try {
      const p = await getPool();
      const result = await p.request().query('SELECT * FROM an_quan_zi_cha_biao ORDER BY id DESC');
      const headers = ['ID', ...SAFETY_COLS.map(c => c.label), '创建日期'];
      const rows = result.recordset.map(r => {
        const vals = [r.id, ...SAFETY_COLS.map(c => r[c.col]), r.chuang_jian_ri_qi ? r.chuang_jian_ri_qi.toLocaleString('zh-CN') : ''];
        return vals.map(v => `"${(v == null ? '' : String(v)).replace(/"/g, '""')}"`).join(',');
      });
      const csv = '\uFEFF' + headers.join(',') + '\n' + rows.join('\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="safety_self_inspection.csv"',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(csv);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/print/safety/:id — 生成PDF打印
  const safetyPrintMatch = pathname.match(/^\/api\/print\/safety\/(\d+)$/);
  if (safetyPrintMatch && req.method === 'GET') {
    try {
      const id = parseInt(safetyPrintMatch[1]);
      const p = await getPool();
      // 获取当前记录
      const result = await p.request().input('id', sql.Int, id)
        .query('SELECT * FROM an_quan_zi_cha_biao WHERE id=@id');
      if (result.recordset.length === 0) {
        jsonResponse(res, { error: 'Not found' }, 404);
        return;
      }
      const record = result.recordset[0];

      // 查询同组同月的所有日检查记录，用于填充31天表格
      let dailyRows = [];
      if (record.zu_bie && record.ri_qi) {
        const riQi = new Date(record.ri_qi);
        const year = riQi.getFullYear();
        const month = riQi.getMonth() + 1;
        const startDate = new Date(year, month - 1, 1);
        const endDate = new Date(year, month, 0); // 当月最后一天
        const dailyResult = await p.request()
          .input('zu_bie', sql.NVarChar(50), record.zu_bie)
          .input('startDate', sql.Date, startDate)
          .input('endDate', sql.Date, endDate)
          .query('SELECT * FROM an_quan_zi_cha_biao WHERE zu_bie=@zu_bie AND ri_qi>=@startDate AND ri_qi<=@endDate ORDER BY ri_qi');
        dailyRows = dailyResult.recordset;
      }

      // 生成PDF
      const pdfDoc = generateSafetyPDF(record, dailyRows);
      const chunks = [];
      pdfDoc.on('data', chunk => chunks.push(chunk));
      pdfDoc.on('end', () => {
        const pdfBuffer = Buffer.concat(chunks);
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="safety_${id}.pdf"`,
          'Access-Control-Allow-Origin': '*',
          'Content-Length': pdfBuffer.length,
        });
        res.end(pdfBuffer);
      });
      pdfDoc.end();
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // ═══════════════════════════════════════════════════════
  //  报告更改记录 API  (表: bao_gao_geng_gai_ji_lu_biao，只增删改查，不改表结构)
  // ═══════════════════════════════════════════════════════

  const REPORT_COLS = [
    { col: 'yi_yuan_ming_cheng', label: '医院名称', type: 'nvarchar', len: 200 },
    { col: 'yi_yuan_di_zhi', label: '医院地址', type: 'nvarchar', len: 200 },
    { col: 'biao_ge_bian_hao', label: '表格编号', type: 'nvarchar', len: 50 },
    { col: 'ban_ben_hao', label: '版本号', type: 'nvarchar', len: 20 },
    { col: 'xiu_ding_hao', label: '修订号', type: 'nvarchar', len: 20 },
    { col: 'ye_ma', label: '页码', type: 'nvarchar', len: 50 },
    { col: 'sheng_xiao_ri_qi', label: '生效日期', type: 'date' },
    { col: 'bao_gao_ming_cheng', label: '报告名称', type: 'nvarchar', len: 200 },
    { col: 'tiao_ma_hao', label: '条码号', type: 'nvarchar', len: 50 },
    { col: 'yao_qiu_geng_gai_zu_bie', label: '要求更改组别', type: 'nvarchar', len: 50 },
    { col: 'geng_gai_yuan_yin', label: '更改原因', type: 'nvarchar', len: 'MAX' },
    { col: 'xiu_gai_ji_lu_ren', label: '修改记录人', type: 'nvarchar', len: 50 },
    { col: 'xiu_gai_ri_qi', label: '修改日期', type: 'date' },
    { col: 'ji_shu_fu_ze_ren_shen_pi_yi_jian', label: '技术负责人审批意见', type: 'nvarchar', len: 'MAX' },
    { col: 'ji_shu_fu_ze_ren_qian_ming', label: '技术负责人签名', type: 'nvarchar', len: 50 },
    { col: 'shen_pi_ri_qi', label: '审批日期', type: 'date' },
    { col: 'fu_jian1_miao_shu', label: '附件1描述', type: 'nvarchar', len: 200 },
    { col: 'fu_jiang1_fen_shu', label: '附件1份数', type: 'int' },
    { col: 'fu_jian2_miao_shu', label: '附件2描述', type: 'nvarchar', len: 200 },
    { col: 'fu_jian2_fen_shu', label: '附件2份数', type: 'int' },
    { col: 'bei_zhu', label: '备注', type: 'nvarchar', len: 'MAX' },
    { col: 'zhuang_tai', label: '状态', type: 'tinyint' },
  ];

  function reportInputs(req, body) {
    for (const c of REPORT_COLS) {
      const val = body[c.col];
      if (c.type === 'nvarchar') {
        const sqlType = c.len === 'MAX' ? sql.NVarChar(sql.MAX) : sql.NVarChar(c.len);
        req.input(c.col, sqlType, val || null);
      } else if (c.type === 'date') {
        req.input(c.col, sql.Date, dateOrNull(val));
      } else if (c.type === 'int' || c.type === 'tinyint') {
        const n = val !== undefined && val !== null && val !== '' ? parseInt(val) : null;
        req.input(c.col, c.type === 'tinyint' ? sql.TinyInt : sql.Int, n);
      }
    }
  }

  // GET /api/report — 查询列表
  if (pathname === '/api/report' && req.method === 'GET') {
    try {
      const q = parsed.query.q || '';
      const p = await getPool();
      const result = await p.request()
        .input('q', sql.NVarChar(200), `%${q}%`)
        .query(`SELECT * FROM bao_gao_geng_gai_ji_lu_biao
                WHERE bao_gao_ming_cheng LIKE @q OR tiao_ma_hao LIKE @q OR xiu_gai_ji_lu_ren LIKE @q OR yao_qiu_geng_gai_zu_bie LIKE @q
                ORDER BY id DESC`);
      jsonResponse(res, result.recordset);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/report/schema
  if (pathname === '/api/report/schema' && req.method === 'GET') {
    jsonResponse(res, REPORT_COLS);
    return;
  }

  // POST /api/report — 新增
  if (pathname === '/api/report' && req.method === 'POST') {
    try {
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      reportInputs(req2, body);
      const colNames = REPORT_COLS.map(c => c.col).join(', ');
      const paramNames = REPORT_COLS.map(c => `@${c.col}`).join(', ');
      const result = await req2.query(`INSERT INTO bao_gao_geng_gai_ji_lu_biao (${colNames})
                OUTPUT INSERTED.*
                VALUES (${paramNames})`);
      jsonResponse(res, result.recordset[0], 201);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // PUT /api/report/:id — 更新
  const reportEditMatch = pathname.match(/^\/api\/report\/(\d+)$/);
  if (reportEditMatch && req.method === 'PUT') {
    try {
      const id = parseInt(reportEditMatch[1]);
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      req2.input('id', sql.Int, id);
      reportInputs(req2, body);
      const setClause = REPORT_COLS.map(c => `${c.col}=@${c.col}`).join(', ');
      const result = await req2.query(`UPDATE bao_gao_geng_gai_ji_lu_biao SET ${setClause}
                OUTPUT INSERTED.*
                WHERE id=@id`);
      if (result.recordset.length === 0) { jsonResponse(res, { error: 'Not found' }, 404); return; }
      jsonResponse(res, result.recordset[0]);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // DELETE /api/report/:id — 删除
  if (reportEditMatch && req.method === 'DELETE') {
    try {
      const id = parseInt(reportEditMatch[1]);
      const p = await getPool();
      await p.request().input('id', sql.Int, id)
        .query('DELETE FROM bao_gao_geng_gai_ji_lu_biao WHERE id=@id');
      jsonResponse(res, { success: true });
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/export/report — 导出CSV
  if (pathname === '/api/export/report' && req.method === 'GET') {
    try {
      const p = await getPool();
      const result = await p.request().query('SELECT * FROM bao_gao_geng_gai_ji_lu_biao ORDER BY id DESC');
      const headers = ['ID', ...REPORT_COLS.map(c => c.label), '创建日期'];
      const rows = result.recordset.map(r => {
        const vals = [r.id, ...REPORT_COLS.map(c => r[c.col]), r.chuang_jian_ri_qi ? r.chuang_jian_ri_qi.toLocaleString('zh-CN') : ''];
        return vals.map(v => `"${(v == null ? '' : String(v)).replace(/"/g, '""')}"`).join(',');
      });
      const csv = '\uFEFF' + headers.join(',') + '\n' + rows.join('\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="report_change_records.csv"',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(csv);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // ═══════════════════════════════════════════════════════
  //  纯水机电阻记录 API  (表: chun_shui_ji_dian_zu_ji_lu_biao，只增删改查，不改表结构)
  // ═══════════════════════════════════════════════════════

  const WATER_COLS = [
    { col: 'yi_yuan_ming_cheng', label: '医院名称', type: 'nvarchar', len: 200 },
    { col: 'yi_yuan_di_zhi', label: '医院地址', type: 'nvarchar', len: 200 },
    { col: 'wen_jian_bian_hao', label: '文件编号', type: 'nvarchar', len: 50 },
    { col: 'ban_ben_hao', label: '版本号', type: 'nvarchar', len: 20 },
    { col: 'xiu_ding_hao', label: '修订号', type: 'nvarchar', len: 20 },
    { col: 'ye_ma', label: '页码', type: 'nvarchar', len: 50 },
    { col: 'zu_bie', label: '组别', type: 'nvarchar', len: 50 },
    { col: 'yi_qi_bian_hao', label: '仪器编号', type: 'nvarchar', len: 50 },
    { col: 'yue_fen', label: '月份', type: 'nvarchar', len: 20 },
    { col: 'ri_qi_1', label: '日期1', type: 'int' },
    { col: 'dian_zu_shu_1', label: '电阻数1', type: 'nvarchar', len: 20 },
    { col: 'ji_lu_ren_1', label: '记录人1', type: 'nvarchar', len: 50 },
    { col: 'bei_zhu_1', label: '备注1', type: 'nvarchar', len: 200 },
    { col: 'ri_qi_2', label: '日期2', type: 'int' },
    { col: 'dian_zu_shu_2', label: '电阻数2', type: 'nvarchar', len: 20 },
    { col: 'ji_lu_ren_2', label: '记录人2', type: 'nvarchar', len: 50 },
    { col: 'bei_zhu_2', label: '备注2', type: 'nvarchar', len: 200 },
    { col: 'zhuang_tai', label: '状态', type: 'tinyint' },
  ];

  function waterInputs(req, body) {
    for (const c of WATER_COLS) {
      const val = body[c.col];
      if (c.type === 'nvarchar') {
        req.input(c.col, sql.NVarChar(c.len), val || null);
      } else if (c.type === 'date') {
        req.input(c.col, sql.Date, dateOrNull(val));
      } else if (c.type === 'int' || c.type === 'tinyint') {
        const n = val !== undefined && val !== null && val !== '' ? parseInt(val) : null;
        req.input(c.col, c.type === 'tinyint' ? sql.TinyInt : sql.Int, n);
      }
    }
  }

  // GET /api/water — 查询列表
  if (pathname === '/api/water' && req.method === 'GET') {
    try {
      const q = parsed.query.q || '';
      const p = await getPool();
      const result = await p.request()
        .input('q', sql.NVarChar(200), `%${q}%`)
        .query(`SELECT * FROM chun_shui_ji_dian_zu_ji_lu_biao
                WHERE yi_yuan_ming_cheng LIKE @q OR zu_bie LIKE @q OR yi_qi_bian_hao LIKE @q OR ji_lu_ren_1 LIKE @q OR ji_lu_ren_2 LIKE @q
                ORDER BY id DESC`);
      jsonResponse(res, result.recordset);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/water/schema
  if (pathname === '/api/water/schema' && req.method === 'GET') {
    jsonResponse(res, WATER_COLS);
    return;
  }

  // POST /api/water — 新增
  if (pathname === '/api/water' && req.method === 'POST') {
    try {
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      waterInputs(req2, body);
      const colNames = WATER_COLS.map(c => c.col).join(', ');
      const paramNames = WATER_COLS.map(c => `@${c.col}`).join(', ');
      const result = await req2.query(`INSERT INTO chun_shui_ji_dian_zu_ji_lu_biao (${colNames})
                OUTPUT INSERTED.*
                VALUES (${paramNames})`);
      jsonResponse(res, result.recordset[0], 201);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // PUT /api/water/:id — 更新
  const waterEditMatch = pathname.match(/^\/api\/water\/(\d+)$/);
  if (waterEditMatch && req.method === 'PUT') {
    try {
      const id = parseInt(waterEditMatch[1]);
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      req2.input('id', sql.Int, id);
      waterInputs(req2, body);
      const setClause = WATER_COLS.map(c => `${c.col}=@${c.col}`).join(', ');
      const result = await req2.query(`UPDATE chun_shui_ji_dian_zu_ji_lu_biao SET ${setClause}
                OUTPUT INSERTED.*
                WHERE id=@id`);
      if (result.recordset.length === 0) { jsonResponse(res, { error: 'Not found' }, 404); return; }
      jsonResponse(res, result.recordset[0]);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // DELETE /api/water/:id — 删除
  if (waterEditMatch && req.method === 'DELETE') {
    try {
      const id = parseInt(waterEditMatch[1]);
      const p = await getPool();
      await p.request().input('id', sql.Int, id)
        .query('DELETE FROM chun_shui_ji_dian_zu_ji_lu_biao WHERE id=@id');
      jsonResponse(res, { success: true });
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/export/water — 导出CSV
  if (pathname === '/api/export/water' && req.method === 'GET') {
    try {
      const p = await getPool();
      const result = await p.request().query('SELECT * FROM chun_shui_ji_dian_zu_ji_lu_biao ORDER BY id DESC');
      const headers = ['ID', ...WATER_COLS.map(c => c.label), '创建日期'];
      const rows = result.recordset.map(r => {
        const vals = [r.id, ...WATER_COLS.map(c => r[c.col]), r.chuang_jian_ri_qi ? r.chuang_jian_ri_qi.toLocaleString('zh-CN') : ''];
        return vals.map(v => `"${(v == null ? '' : String(v)).replace(/"/g, '""')}"`).join(',');
      });
      const csv = '\uFEFF' + headers.join(',') + '\n' + rows.join('\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="water_resistance_records.csv"',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(csv);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // ═══════════════════════════════════════════════════════
  //  废物污物交接记录 API (表: fei_wu_wu_jiao_jie_ji_lu_biao，只增删改查，不改表结构)
  // ═══════════════════════════════════════════════════════

  const WASTE_COLS = [
    { col: 'yi_yuan_ming_cheng',        label: '医院名称',          type: 'nvarchar', len: 200 },
    { col: 'yi_yuan_di_zhi',            label: '医院地址',          type: 'nvarchar', len: 200 },
    { col: 'wen_jian_bian_hao',         label: '文件编号',          type: 'nvarchar', len: 50  },
    { col: 'ban_ben_hao',               label: '版本号',            type: 'nvarchar', len: 20  },
    { col: 'xiu_ding_hao',              label: '修订号',            type: 'nvarchar', len: 20  },
    { col: 'ye_ma',                     label: '页码',              type: 'nvarchar', len: 50  },
    { col: 'sheng_xiao_ri_qi',          label: '生效日期',          type: 'date'               },
    { col: 'zu_bie',                    label: '组别',              type: 'nvarchar', len: 50  },
    { col: 'jiao_jie_yue_fen',          label: '交接月份',          type: 'nvarchar', len: 20  },
    { col: 'xu_hao',                    label: '序号',              type: 'int'                },
    { col: 'ji_lu_nei_rong',            label: '记录内容',          type: 'nvarchar', len: 200 },
    { col: 'fei_wu_wu_jiao_jie',        label: '废物/污物交接',     type: 'nvarchar', len: 200 },
    { col: 'ke_shi_jiao_jie_ren_yuan',  label: '科室交接人员',      type: 'nvarchar', len: 50  },
    { col: 'fei_wu_wu_yun_song_ren_yuan', label: '废物/污物运送人员', type: 'nvarchar', len: 50 },
    { col: 'jiao_jie_shi_jian',         label: '交接时间',          type: 'datetime'           },
    { col: 'zhuang_tai',                label: '状态',              type: 'int'                },
  ];

  function wasteInputs(req, body) {
    for (const c of WASTE_COLS) {
      const val = body[c.col];
      if (c.type === 'nvarchar') {
        req.input(c.col, sql.NVarChar(c.len), val || null);
      } else if (c.type === 'date') {
        req.input(c.col, sql.Date, dateOrNull(val));
      } else if (c.type === 'datetime') {
        req.input(c.col, sql.DateTime, val ? new Date(val) : null);
      } else if (c.type === 'int') {
        const n = val !== undefined && val !== null && val !== '' ? parseInt(val) : null;
        req.input(c.col, sql.Int, n);
      }
    }
  }

  // GET /api/waste — 查询列表
  if (pathname === '/api/waste' && req.method === 'GET') {
    try {
      const q = parsed.query.q || '';
      const p = await getPool();
      const result = await p.request()
        .input('q', sql.NVarChar(200), `%${q}%`)
        .query(`SELECT * FROM fei_wu_wu_jiao_jie_ji_lu_biao
                WHERE zu_bie LIKE @q OR jiao_jie_yue_fen LIKE @q OR ji_lu_nei_rong LIKE @q
                   OR ke_shi_jiao_jie_ren_yuan LIKE @q OR fei_wu_wu_yun_song_ren_yuan LIKE @q
                ORDER BY id DESC`);
      jsonResponse(res, result.recordset);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/waste/schema
  if (pathname === '/api/waste/schema' && req.method === 'GET') {
    jsonResponse(res, WASTE_COLS);
    return;
  }

  // POST /api/waste — 新增
  if (pathname === '/api/waste' && req.method === 'POST') {
    try {
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      wasteInputs(req2, body);
      const colNames  = WASTE_COLS.map(c => c.col).join(', ');
      const paramNames = WASTE_COLS.map(c => `@${c.col}`).join(', ');
      const result = await req2.query(`INSERT INTO fei_wu_wu_jiao_jie_ji_lu_biao (${colNames})
                OUTPUT INSERTED.*
                VALUES (${paramNames})`);
      jsonResponse(res, result.recordset[0], 201);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // PUT /api/waste/:id — 更新
  const wasteEditMatch = pathname.match(/^\/api\/waste\/(\d+)$/);
  if (wasteEditMatch && req.method === 'PUT') {
    try {
      const id = parseInt(wasteEditMatch[1]);
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      req2.input('id', sql.Int, id);
      wasteInputs(req2, body);
      const setClause = WASTE_COLS.map(c => `${c.col}=@${c.col}`).join(', ');
      const result = await req2.query(`UPDATE fei_wu_wu_jiao_jie_ji_lu_biao SET ${setClause}
                OUTPUT INSERTED.*
                WHERE id=@id`);
      if (result.recordset.length === 0) { jsonResponse(res, { error: 'Not found' }, 404); return; }
      jsonResponse(res, result.recordset[0]);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // DELETE /api/waste/:id — 删除
  if (wasteEditMatch && req.method === 'DELETE') {
    try {
      const id = parseInt(wasteEditMatch[1]);
      const p = await getPool();
      await p.request().input('id', sql.Int, id)
        .query('DELETE FROM fei_wu_wu_jiao_jie_ji_lu_biao WHERE id=@id');
      jsonResponse(res, { success: true });
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/export/waste — 导出CSV
  if (pathname === '/api/export/waste' && req.method === 'GET') {
    try {
      const p = await getPool();
      const result = await p.request().query('SELECT * FROM fei_wu_wu_jiao_jie_ji_lu_biao ORDER BY id DESC');
      const headers = ['ID', ...WASTE_COLS.map(c => c.label), '创建日期'];
      const rows = result.recordset.map(r => {
        const vals = [r.id, ...WASTE_COLS.map(c => r[c.col]), r.chuang_jian_ri_qi ? r.chuang_jian_ri_qi.toLocaleString('zh-CN') : ''];
        return vals.map(v => `"${(v == null ? '' : String(v)).replace(/"/g, '""')}"`).join(',');
      });
      const csv = '\uFEFF' + headers.join(',') + '\n' + rows.join('\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="waste_handover_records.csv"',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(csv);
    } catch (err) { errorResponse(res, err); }
    return;
  }



  // ═══════════════════════════════════════════════════════
  //  离心机保养记录 API  (表: li_xin_ji_bao_yang_ji_lu_biao，只增删改查，不改表结构)
  // ═══════════════════════════════════════════════════════

  const LIXINJI_COLS = [
    { col: 'yi_yuan_ming_cheng',  label: '医院名称',     type: 'nvarchar', len: 200 },
    { col: 'yi_yuan_di_zhi',      label: '医院地址',     type: 'nvarchar', len: 200 },
    { col: 'wen_jian_bian_hao',   label: '文件编号',     type: 'nvarchar', len: 50  },
    { col: 'ban_ben_hao',          label: '版本号',       type: 'nvarchar', len: 20  },
    { col: 'xiu_ding_hao',         label: '修订号',       type: 'nvarchar', len: 20  },
    { col: 'ye_ma',                label: '页码',         type: 'nvarchar', len: 50  },
    { col: 'sheng_xiao_ri_qi',    label: '生效日期',     type: 'date'               },
    { col: 'zu_bie',               label: '组别',         type: 'nvarchar', len: 50  },
    { col: 'yi_qi_ming_cheng',    label: '仪器名称',     type: 'nvarchar', len: 100 },
    { col: 'yi_qi_bian_hao',      label: '仪器编号',     type: 'nvarchar', len: 50  },
    { col: 'ri_qi',               label: '日期',         type: 'int'                },
    { col: 'ri_wei_hu',            label: '日维护',       type: 'nvarchar', len: 10  },
    { col: 'zhou_wei_hu',          label: '周维护',       type: 'nvarchar', len: 10  },
    { col: 'yue_wei_hu',          label: '月维护',       type: 'nvarchar', len: 10  },
    { col: 'zhi_xing_ren',        label: '执行人',       type: 'nvarchar', len: 50  },
    { col: 'zhuang_tai',          label: '状态',         type: 'int'                },
  ];

  function lixinjiInputs(req, body) {
    for (const c of LIXINJI_COLS) {
      const val = body[c.col];
      if (c.type === 'nvarchar') {
        req.input(c.col, sql.NVarChar(c.len), val || null);
      } else if (c.type === 'date') {
        req.input(c.col, sql.Date, dateOrNull(val));
      } else if (c.type === 'int') {
        const n = val !== undefined && val !== null && val !== '' ? parseInt(val) : null;
        req.input(c.col, sql.Int, n);
      }
    }
  }

  // GET /api/lixinji
  if (pathname === '/api/lixinji' && req.method === 'GET') {
    try {
      const q = parsed.query.q || '';
      const p = await getPool();
      const result = await p.request()
        .input('q', sql.NVarChar(200), '%' + q + '%')
        .query('SELECT * FROM li_xin_ji_bao_yang_ji_lu_biao WHERE yi_yuan_ming_cheng LIKE @q OR zu_bie LIKE @q OR yi_qi_ming_cheng LIKE @q OR yi_qi_bian_hao LIKE @q OR zhi_xing_ren LIKE @q ORDER BY id DESC');
      jsonResponse(res, result.recordset);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/lixinji/schema
  if (pathname === '/api/lixinji/schema' && req.method === 'GET') {
    jsonResponse(res, LIXINJI_COLS);
    return;
  }

  // POST /api/lixinji
  if (pathname === '/api/lixinji' && req.method === 'POST') {
    try {
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      lixinjiInputs(req2, body);
      const colNames  = LIXINJI_COLS.map(c => c.col).join(', ');
      const paramNames = LIXINJI_COLS.map(c => '@' + c.col).join(', ');
      const result = await req2.query('INSERT INTO li_xin_ji_bao_yang_ji_lu_biao (' + colNames + ') OUTPUT INSERTED.* VALUES (' + paramNames + ')');
      jsonResponse(res, result.recordset[0], 201);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // PUT /api/lixinji/:id
  const lixinjiEditMatch = pathname.match(/^\/api\/lixinji\/(\d+)$/);
  if (lixinjiEditMatch && req.method === 'PUT') {
    try {
      const id = parseInt(lixinjiEditMatch[1]);
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      req2.input('id', sql.Int, id);
      lixinjiInputs(req2, body);
      const setClause = LIXINJI_COLS.map(c => c.col + '=@' + c.col).join(', ');
      const result = await req2.query('UPDATE li_xin_ji_bao_yang_ji_lu_biao SET ' + setClause + ' OUTPUT INSERTED.* WHERE id=@id');
      if (result.recordset.length === 0) { jsonResponse(res, { error: 'Not found' }, 404); return; }
      jsonResponse(res, result.recordset[0]);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // DELETE /api/lixinji/:id
  if (lixinjiEditMatch && req.method === 'DELETE') {
    try {
      const id = parseInt(lixinjiEditMatch[1]);
      const p = await getPool();
      await p.request().input('id', sql.Int, id).query('DELETE FROM li_xin_ji_bao_yang_ji_lu_biao WHERE id=@id');
      jsonResponse(res, { success: true });
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/export/lixinji
  if (pathname === '/api/export/lixinji' && req.method === 'GET') {
    try {
      const p = await getPool();
      const result = await p.request().query('SELECT * FROM li_xin_ji_bao_yang_ji_lu_biao ORDER BY id DESC');
      const headers = ['ID', ...LIXINJI_COLS.map(c => c.label), '创建日期'];
      const rows = result.recordset.map(r => {
        const vals = [r.id, ...LIXINJI_COLS.map(c => r[c.col]), r.chuang_jian_ri_qi ? r.chuang_jian_ri_qi.toLocaleString('zh-CN') : ''];
        return vals.map(v => '"' + (v == null ? '' : String(v)).replace(/"/g, '""') + '"').join(',');
      });
      const csv = '\uFEFF' + headers.join(',') + '\n' + rows.join('\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="lixinji_maintenance_records.csv"',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(csv);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // ═══════════════════════════════════════════════════════
  //  流式细胞不合格标本记录 API  (表: liu_shi_bu_he_ge_biao_ben_ji_lu，只增删改查，不改表结构)
  // ═══════════════════════════════════════════════════════

  const LIUSHI_COLS = [
    { col: 'zu_bie',               label: '组别',         type: 'nvarchar', len: 50  },
    { col: 'ban_ben_hao',          label: '版本号',       type: 'nvarchar', len: 20  },
    { col: 'xiu_ding_hao',         label: '修订号',       type: 'nvarchar', len: 20  },
    { col: 'wen_jian_bian_hao',    label: '文件编号',     type: 'nvarchar', len: 50  },
    { col: 'ji_lu_ye_ma',          label: '记录页码',     type: 'nvarchar', len: 20  },
    { col: 'ri_qi',               label: '日期',         type: 'date'               },
    { col: 'shi_jian',            label: '时间',         type: 'datetime'           },
    { col: 'ke_bie',              label: '科别',         type: 'nvarchar', len: 100 },
    { col: 'xing_ming',           label: '姓名',         type: 'nvarchar', len: 50  },
    { col: 'bing_an_hao',         label: '病案号',       type: 'nvarchar', len: 50  },
    { col: 'jian_yan_xiang_mu',   label: '检验项目',     type: 'nvarchar', len: 200 },
    { col: 'biao_ben_biao_shi',   label: '标本标识',     type: 'nvarchar', len: 100 },
    { col: 'biao_ben_lei_xing',   label: '标本类型',     type: 'nvarchar', len: 50  },
    { col: 'biao_ben_shuo_ming',  label: '标本说明',     type: 'nvarchar', len: 0   },
    { col: 'chu_li_guo_cheng',    label: '处理过程',     type: 'nvarchar', len: 0   },
    { col: 'lian_xi_ren',         label: '联系人',       type: 'nvarchar', len: 50  },
    { col: 'yi_sheng_yi_jian',    label: '医生意见',     type: 'nvarchar', len: 0   },
    { col: 'shou_xie_bei_zhu',    label: '手写备注',     type: 'nvarchar', len: 0   },
    { col: 'shou_xie_ri_qi',      label: '手写日期',     type: 'nvarchar', len: 50  },
    { col: 'shou_xie_shi_jian',   label: '手写时间',     type: 'nvarchar', len: 50  },
    { col: 'yi_yuan_ming_cheng',  label: '医院名称',     type: 'nvarchar', len: 200 },
    { col: 'yi_yuan_di_zhi',      label: '医院地址',     type: 'nvarchar', len: 200 },
    { col: 'ji_lu_ren',           label: '记录人',       type: 'nvarchar', len: 50  },
    { col: 'shen_he_ren',         label: '审核人',       type: 'nvarchar', len: 50  },
    { col: 'zhuang_tai',          label: '状态',         type: 'int'                },
  ];

  function liushiInputs(req, body) {
    for (const c of LIUSHI_COLS) {
      const val = body[c.col];
      if (c.type === 'nvarchar') {
        req.input(c.col, sql.NVarChar(c.len || 2000), val || null);
      } else if (c.type === 'date') {
        req.input(c.col, sql.Date, dateOrNull(val));
      } else if (c.type === 'datetime') {
        req.input(c.col, sql.DateTime, val ? new Date(val) : null);
      } else if (c.type === 'int') {
        const n = val !== undefined && val !== null && val !== '' ? parseInt(val) : null;
        req.input(c.col, sql.Int, n);
      }
    }
  }

  // GET /api/liushi
  if (pathname === '/api/liushi' && req.method === 'GET') {
    try {
      const q = parsed.query.q || '';
      const p = await getPool();
      const result = await p.request()
        .input('q', sql.NVarChar(200), '%' + q + '%')
        .query('SELECT * FROM liu_shi_bu_he_ge_biao_ben_ji_lu WHERE yi_yuan_ming_cheng LIKE @q OR zu_bie LIKE @q OR ke_bie LIKE @q OR xing_ming LIKE @q OR bing_an_hao LIKE @q OR jian_yan_xiang_mu LIKE @q OR biao_ben_biao_shi LIKE @q OR lian_xi_ren LIKE @q OR ji_lu_ren LIKE @q ORDER BY id DESC');
      jsonResponse(res, result.recordset);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/liushi/schema
  if (pathname === '/api/liushi/schema' && req.method === 'GET') {
    jsonResponse(res, LIUSHI_COLS);
    return;
  }

  // POST /api/liushi
  if (pathname === '/api/liushi' && req.method === 'POST') {
    try {
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      liushiInputs(req2, body);
      const colNames  = LIUSHI_COLS.map(c => c.col).join(', ');
      const paramNames = LIUSHI_COLS.map(c => '@' + c.col).join(', ');
      const result = await req2.query('INSERT INTO liu_shi_bu_he_ge_biao_ben_ji_lu (' + colNames + ') OUTPUT INSERTED.* VALUES (' + paramNames + ')');
      jsonResponse(res, result.recordset[0], 201);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // PUT /api/liushi/:id
  const liushiEditMatch = pathname.match(/^\/api\/liushi\/(\d+)$/);
  if (liushiEditMatch && req.method === 'PUT') {
    try {
      const id = parseInt(liushiEditMatch[1]);
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      req2.input('id', sql.Int, id);
      liushiInputs(req2, body);
      const setClause = LIUSHI_COLS.map(c => c.col + '=@' + c.col).join(', ');
      const result = await req2.query('UPDATE liu_shi_bu_he_ge_biao_ben_ji_lu SET ' + setClause + ' OUTPUT INSERTED.* WHERE id=@id');
      if (result.recordset.length === 0) { jsonResponse(res, { error: 'Not found' }, 404); return; }
      jsonResponse(res, result.recordset[0]);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // DELETE /api/liushi/:id
  if (liushiEditMatch && req.method === 'DELETE') {
    try {
      const id = parseInt(liushiEditMatch[1]);
      const p = await getPool();
      await p.request().input('id', sql.Int, id).query('DELETE FROM liu_shi_bu_he_ge_biao_ben_ji_lu WHERE id=@id');
      jsonResponse(res, { success: true });
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/export/liushi
  if (pathname === '/api/export/liushi' && req.method === 'GET') {
    try {
      const p = await getPool();
      const result = await p.request().query('SELECT * FROM liu_shi_bu_he_ge_biao_ben_ji_lu ORDER BY id DESC');
      const headers = ['ID', ...LIUSHI_COLS.map(c => c.label), '记录日期'];
      const rows = result.recordset.map(r => {
        const vals = [r.id, ...LIUSHI_COLS.map(c => r[c.col]), r.ji_lu_ri_qi ? r.ji_lu_ri_qi.toLocaleString('zh-CN') : ''];
        return vals.map(v => '"' + (v == null ? '' : String(v)).replace(/"/g, '""') + '"').join(',');
      });
      const csv = '\uFEFF' + headers.join(',') + '\n' + rows.join('\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="liushi_rejection_records.csv"',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(csv);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // ═══════════════════════════════════════════════════════
  //  设备维护登记表 API  (表: she_bei_wei_hu_deng_ji_biao，只增删改查，不改表结构)
  // ═══════════════════════════════════════════════════════

  const SHEBEI_COLS = [
    { col: 'yi_yuan_ming_cheng',          label: '医院名称',           type: 'nvarchar', len: 200 },
    { col: 'yi_yuan_di_zhi',              label: '医院地址',           type: 'nvarchar', len: 200 },
    { col: 'biao_ge_bian_hao',            label: '表格编号',           type: 'nvarchar', len: 50  },
    { col: 'ban_ben_hao',                 label: '版本号',             type: 'nvarchar', len: 20  },
    { col: 'xiu_ding_hao',                label: '修订号',             type: 'nvarchar', len: 20  },
    { col: 'ye_ma',                       label: '页码',               type: 'nvarchar', len: 50  },
    { col: 'sheng_xiao_ri_qi',            label: '生效日期',           type: 'date'               },
    { col: 'zu_bie',                      label: '组别',               type: 'nvarchar', len: 50  },
    { col: 'yi_qi_ming_cheng',            label: '仪器名称',           type: 'nvarchar', len: 100 },
    { col: 'yi_qi_bian_hao',              label: '仪器编号',           type: 'nvarchar', len: 50  },
    { col: 'wei_hu_ri_qi',                label: '维护日期',           type: 'date'               },
    { col: 'ri_wei_hu_zhi_xing_qing_kuang', label: '日维护执行情况', type: 'nvarchar', len: 10  },
    { col: 'ri_wei_hu_zhi_xing_ren',      label: '日维护执行人',       type: 'nvarchar', len: 50  },
    { col: 'zhou_wei_hu_zhi_xing_qing_kuang', label: '周维护执行情况', type: 'nvarchar', len: 10 },
    { col: 'zhou_wei_hu_zhi_xing_ren',    label: '周维护执行人',       type: 'nvarchar', len: 50  },
    { col: 'yue_wei_hu_zhi_xing_qing_kuang', label: '月维护执行情况', type: 'nvarchar', len: 10 },
    { col: 'yue_wei_hu_zhi_xing_ren',     label: '月维护执行人',       type: 'nvarchar', len: 50  },
    { col: 'bei_zhu',                     label: '备注',               type: 'nvarchar', len: 0   },
    { col: 'chuang_jian_ri_qi',           label: '创建日期',           type: 'datetime'           },
    { col: 'zhuang_tai',                  label: '状态',               type: 'int'                },
  ];

  function shebeiInputs(req, body) {
    for (const c of SHEBEI_COLS) {
      const val = body[c.col];
      if (c.type === 'nvarchar') {
        req.input(c.col, sql.NVarChar(c.len || 2000), val || null);
      } else if (c.type === 'date') {
        req.input(c.col, sql.Date, dateOrNull(val));
      } else if (c.type === 'datetime') {
        req.input(c.col, sql.DateTime, val ? new Date(val) : null);
      } else if (c.type === 'int') {
        const n = val !== undefined && val !== null && val !== '' ? parseInt(val) : null;
        req.input(c.col, sql.Int, n);
      }
    }
  }

  // GET /api/shebei
  if (pathname === '/api/shebei' && req.method === 'GET') {
    try {
      const q = parsed.query.q || '';
      const p = await getPool();
      const result = await p.request()
        .input('q', sql.NVarChar(200), '%' + q + '%')
        .query('SELECT * FROM she_bei_wei_hu_deng_ji_biao WHERE yi_yuan_ming_cheng LIKE @q OR zu_bie LIKE @q OR yi_qi_ming_cheng LIKE @q OR yi_qi_bian_hao LIKE @q OR bei_zhu LIKE @q ORDER BY id DESC');
      jsonResponse(res, result.recordset);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/shebei/schema
  if (pathname === '/api/shebei/schema' && req.method === 'GET') {
    jsonResponse(res, SHEBEI_COLS);
    return;
  }

  // POST /api/shebei
  if (pathname === '/api/shebei' && req.method === 'POST') {
    try {
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      shebeiInputs(req2, body);
      const colNames  = SHEBEI_COLS.map(c => c.col).join(', ');
      const paramNames = SHEBEI_COLS.map(c => '@' + c.col).join(', ');
      const result = await req2.query('INSERT INTO she_bei_wei_hu_deng_ji_biao (' + colNames + ') OUTPUT INSERTED.* VALUES (' + paramNames + ')');
      jsonResponse(res, result.recordset[0], 201);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // PUT /api/shebei/:id
  const shebeiEditMatch = pathname.match(/^\/api\/shebei\/(\d+)$/);
  if (shebeiEditMatch && req.method === 'PUT') {
    try {
      const id = parseInt(shebeiEditMatch[1]);
      const body = await parseBody(req);
      const p = await getPool();
      const req2 = p.request();
      req2.input('id', sql.Int, id);
      shebeiInputs(req2, body);
      const setClause = SHEBEI_COLS.map(c => c.col + '=@' + c.col).join(', ');
      const result = await req2.query('UPDATE she_bei_wei_hu_deng_ji_biao SET ' + setClause + ' OUTPUT INSERTED.* WHERE id=@id');
      if (result.recordset.length === 0) { jsonResponse(res, { error: 'Not found' }, 404); return; }
      jsonResponse(res, result.recordset[0]);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // DELETE /api/shebei/:id
  if (shebeiEditMatch && req.method === 'DELETE') {
    try {
      const id = parseInt(shebeiEditMatch[1]);
      const p = await getPool();
      await p.request().input('id', sql.Int, id).query('DELETE FROM she_bei_wei_hu_deng_ji_biao WHERE id=@id');
      jsonResponse(res, { success: true });
    } catch (err) { errorResponse(res, err); }
    return;
  }

  // GET /api/export/shebei
  if (pathname === '/api/export/shebei' && req.method === 'GET') {
    try {
      const p = await getPool();
      const result = await p.request().query('SELECT * FROM she_bei_wei_hu_deng_ji_biao ORDER BY id DESC');
      const headers = ['ID', ...SHEBEI_COLS.map(c => c.label), '记录日期'];
      const rows = result.recordset.map(r => {
        const vals = [r.id, ...SHEBEI_COLS.map(c => r[c.col]), r.ji_lu_ri_qi ? r.ji_lu_ri_qi.toLocaleString('zh-CN') : ''];
        return vals.map(v => '"' + (v == null ? '' : String(v)).replace(/"/g, '""') + '"').join(',');
      });
      const csv = '\uFEFF' + headers.join(',') + '\n' + rows.join('\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="shebei_maintenance.csv"',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(csv);
    } catch (err) { errorResponse(res, err); }
    return;
  }

  //  导出 CSV
  // ═══════════════════════════════════════════════════════

  // 404
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not Found');
});

// ── 启动 ──────────────────────────────────────────────────
const PORT = 3456;
server.listen(PORT, '0.0.0.0', async () => {
  console.log(`\n实验室质量管理系统已启动: http://localhost:${PORT}`);
  console.log('正在连接数据库...');
  try {
    await getPool();
    console.log('[OK] 服务就绪，可以打开浏览器使用了\n');
  } catch (err) {
    console.error('[WARN] 数据库连接失败，请检查网络/账号配置后重启服务');
    console.error('       错误详情:', err.message, '\n');
  }
});

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用，请关闭占用进程后重启`);
  } else {
    console.error('服务器错误:', err);
  }
  process.exit(1);
});
