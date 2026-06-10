/**
 * 安全自查表 PDF 生成模块
 * 按照制式表格模板布局生成 PDF，支持打印
 */
const PDFDocument = require('pdfkit');
const path = require('path');

// 中文字体路径
const FONT_SIMHEI = path.join('C:', 'Windows', 'Fonts', 'simhei.ttf');
const FONT_SIMFANG = path.join('C:', 'Windows', 'Fonts', 'simfang.ttf');

// A4 纸张参数（595.28 x 841.89 pt）
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 40;

// 颜色
const C_BLACK = '#000000';
const C_GRAY = '#666666';
const C_LIGHTGRAY = '#cccccc';
const C_BORDER = '#333333';

/**
 * 生成安全自查表 PDF
 * @param {Object} record - 单条记录（包含表头信息和月检查项）
 * @param {Array} dailyRows - 同组同月的所有日检查记录 [{ri_qi, tong_dao_zhuang_kuang, ...}]
 * @returns {PDFDocument} - 可 pipe 到响应的 PDF 文档
 */
function generateSafetyPDF(record, dailyRows) {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
    info: {
      Title: '安全自查表',
      Author: '实验室质量管理系统',
      Subject: `安全自查表 - ${record.zu_bie || ''}`,
    },
    autoFirstPage: false,
  });

  // 注册字体
  doc.registerFont('SimHei', FONT_SIMHEI);
  doc.registerFont('SimFang', FONT_SIMFANG);

  doc.addPage();

  const contentW = PAGE_W - MARGIN * 2;
  let y = MARGIN;

  // ── 表头 ────────────────────────────────────────────────
  // 医院名称 + 文件编号行
  doc.font('SimHei').fontSize(9).fillColor(C_BLACK);
  doc.text(record.yi_yuan_ming_cheng || '血液病医院检验科', MARGIN, y, { continued: false });
  doc.text(`文件编号：${record.wen_jian_bian_hao || ''}    版本号：${record.ban_ben_hao || ''}    修订号：${record.xiu_ding_hao || ''}    页码：${record.ye_ma || ''}`, MARGIN, y, { align: 'right', width: contentW });
  y += 16;

  // 医院地址
  doc.font('SimFang').fontSize(8).fillColor(C_GRAY);
  doc.text(`医院地址：${record.yi_yuan_di_zhi || ''}    生效日期：${fmtDate(record.sheng_xiao_ri_qi)}`, MARGIN, y);
  y += 14;

  // ── 组别 + 年月 ──────────────────────────────────────
  doc.font('SimHei').fontSize(11).fillColor(C_BLACK);
  const riQi = record.ri_qi ? new Date(record.ri_qi) : new Date();
  const yearStr = riQi.getFullYear();
  const monthStr = riQi.getMonth() + 1;
  doc.text(`组别：${record.zu_bie || ''}`, MARGIN, y, { continued: false });
  doc.text(`${yearStr}  年  ${monthStr}  月`, MARGIN, y, { align: 'right', width: contentW });
  y += 18;

  // ── 日检查表格 ──────────────────────────────────────
  // 左半部分: 日1-16, 右半部分: 日17-31
  // 8列: 日期, 通道, 电容器, 危险品, 门窗水电, 消防设施, 其他隐患, 签名
  const dailyCols = ['日期', '通道', '电(容)器', '危险品', '门窗水电', '消防设施', '其他隐患', '签名'];
  const dailyColWidths = [28, 34, 34, 34, 38, 38, 42, 42]; // 左半
  const halfW = dailyColWidths.reduce((a, b) => a + b, 0);
  const gapW = 8; // 左右两栏间距
  const totalDailyW = halfW * 2 + gapW;

  // 居中偏移
  const dailyX0 = MARGIN + (contentW - totalDailyW) / 2;

  const rowH = 15;
  const headerH = 18;

  // 绘制日检查标题行
  const x0 = dailyX0;
  doc.font('SimHei').fontSize(7).fillColor(C_BLACK);

  // 左半标题 "日检查"
  doc.rect(x0, y, halfW, headerH).stroke(C_BORDER);
  doc.text('日检查', x0, y + 4, { width: halfW, align: 'center' });

  // 右半标题 "日检查"
  doc.rect(x0 + halfW + gapW, y, halfW, headerH).stroke(C_BORDER);
  doc.text('日检查', x0 + halfW + gapW, y + 4, { width: halfW, align: 'center' });
  y += headerH;

  // 列标题
  let cx = x0;
  for (let i = 0; i < dailyCols.length; i++) {
    doc.rect(cx, y, dailyColWidths[i], headerH).stroke(C_BORDER);
    doc.text(dailyCols[i], cx + 1, y + 4, { width: dailyColWidths[i] - 2, align: 'center' });
    cx += dailyColWidths[i];
  }
  // 右半列标题
  cx = x0 + halfW + gapW;
  for (let i = 0; i < dailyCols.length; i++) {
    doc.rect(cx, y, dailyColWidths[i], headerH).stroke(C_BORDER);
    doc.text(dailyCols[i], cx + 1, y + 4, { width: dailyColWidths[i] - 2, align: 'center' });
    cx += dailyColWidths[i];
  }
  y += headerH;

  // 构建日检查数据映射: day -> record
  const dayMap = {};
  if (dailyRows && dailyRows.length) {
    for (const dr of dailyRows) {
      if (dr.ri_qi) {
        const day = new Date(dr.ri_qi).getDate();
        dayMap[day] = dr;
      }
    }
  }
  // 如果只有单条记录，也放进 dayMap
  if (!dailyRows || !dailyRows.length) {
    if (record.ri_qi) {
      const day = new Date(record.ri_qi).getDate();
      dayMap[day] = record;
    }
  }

  // 日检查数据行 (左: 1-16, 右: 17-31)
  const checkMark = (val) => {
    if (!val) return '';
    if (val === '良好' || val === '正常' || val === '是' || val === '无') return '√';
    if (val === '不合格' || val === '异常' || val === '否' || val === '有') return '×';
    return String(val);
  };

  for (let day = 1; day <= 16; day++) {
    const dr = dayMap[day] || {};
    const isEven = day % 2 === 0;
    // 左半
    cx = x0;
    const vals = [
      String(day),
      checkMark(dr.tong_dao_zhuang_kuang),
      checkMark(dr.dian_rong_qi_zhuang_kuang),
      checkMark(dr.wei_xian_pin_zhuang_kuang),
      checkMark(dr.men_chuang_shui_dian_zhuang_kuang),
      checkMark(dr.xiao_fang_she_shi_zhuang_kuang),
      checkMark(dr.qi_ta_yin_huan_zhuang_kuang) || '',
      dr.qian_ming || '',
    ];
    for (let i = 0; i < vals.length; i++) {
      if (isEven) doc.rect(cx, y, dailyColWidths[i], rowH).fillAndStroke('#f5f5f5', C_BORDER);
      else doc.rect(cx, y, dailyColWidths[i], rowH).stroke(C_BORDER);
      doc.fillColor(C_BLACK).font('SimFang').fontSize(6.5);
      doc.text(vals[i], cx + 1, y + 3, { width: dailyColWidths[i] - 2, align: 'center' });
      cx += dailyColWidths[i];
    }
    // 右半 (day+16)
    cx = x0 + halfW + gapW;
    const rDay = day + 16;
    const dr2 = dayMap[rDay] || {};
    const vals2 = [
      String(rDay),
      checkMark(dr2.tong_dao_zhuang_kuang),
      checkMark(dr2.dian_rong_qi_zhuang_kuang),
      checkMark(dr2.wei_xian_pin_zhuang_kuang),
      checkMark(dr2.men_chuang_shui_dian_zhuang_kuang),
      checkMark(dr2.xiao_fang_she_shi_zhuang_kuang),
      checkMark(dr2.qi_ta_yin_huan_zhuang_kuang) || '',
      dr2.qian_ming || '',
    ];
    for (let i = 0; i < vals2.length; i++) {
      if (isEven) doc.rect(cx, y, dailyColWidths[i], rowH).fillAndStroke('#f5f5f5', C_BORDER);
      else doc.rect(cx, y, dailyColWidths[i], rowH).stroke(C_BORDER);
      doc.fillColor(C_BLACK).font('SimFang').fontSize(6.5);
      doc.text(vals2[i], cx + 1, y + 3, { width: dailyColWidths[i] - 2, align: 'center' });
      cx += dailyColWidths[i];
    }
    y += rowH;
  }

  y += 4;

  // ── 月检查表格 ──────────────────────────────────────
  const monthItems = [
    // 左栏
    [
      { label: '标本使用专用通道', col: 'biao_ben_shi_yong_zhuan_yong_tong_dao' },
      { label: '外来人员进入实验室有管理', col: 'wai_lai_ren_yuan_jin_ru_guan_li' },
      { label: '实验室冰箱按时上锁', col: 'shi_yan_shi_bing_xiang_suo_men_guan_li' },
      { label: '洗刷物品分类登记', col: 'xi_shua_wu_pin_fen_lei_deng_ji' },
      { label: '临床微生物室病原体培养基、标本、菌种、毒种\n保存液等医疗废物高压灭菌消毒', col: 'lin_chuang_wei_sheng_wu_shi_fei_wu_chu_li' },
      { label: '进入实验室穿工作服，合理使用防护用品', col: 'jin_ru_shi_yan_shi_fang_hu_yong_pin' },
      { label: '医疗废物分类收集', col: 'yi_liao_fei_wu_fen_lei_shou_ji' },
      { label: '采指血一人一针一片', col: 'cai_zhi_xue_yi_ren_yi_zhen_yi_pian' },
      { label: '按无菌操作要求采指血', col: 'wu_shi_cao_zuo_cai_zhi_xue' },
      { label: '储备物资在有效使用期内使用', col: 'chu_bei_wu_zi_zai_you_xiao_qi_nei' },
    ],
    // 右栏
    [
      { label: '每日进行物表消毒', col: 'mei_ri_wu_biao_xiao_du' },
      { label: '每月进行物表消毒监测', col: 'mei_yue_wu_biao_xiao_du_jian_ce' },
      { label: '备有消毒、防护物品', col: 'bei_you_xiao_du_fang_hu_wu_pin' },
      { label: '合理使用生物安全柜', col: 'he_li_shi_yong_sheng_wu_an_quan_gui' },
      { label: '实验室内无会客、吸烟、用餐等行为；\n无喧哗、打闹等与实验无关的活动', col: 'shi_yan_shi_nei_wu_yan_jiu_huo_dong' },
      { label: '实验室未存放与实验无关的物品', col: 'shi_yan_shi_wu_wu_guan_wu_pin' },
      { label: '样品有固定场所存放、妥善保管', col: 'yang_pin_bao_guan_zheng_que' },
      { label: '检测用品、工具、器皿等清洁，摆放有序', col: 'jian_ce_yong_pin_qing_jie_zheng_qi' },
      { label: '无从事影响准确和精度的违规行为', col: 'wu_yin_xiang_zhun_que_du_xing_wei' },
      { label: '下班前关窗锁门', col: 'xia_ban_guan_chuang_suo_men' },
    ],
  ];

  const monthColWidths = [200, 50]; // 项目, 结果
  const monthHalfW = monthColWidths.reduce((a, b) => a + b, 0);
  const monthGap = gapW;
  const monthTotalW = monthHalfW * 2 + monthGap;
  const monthX0 = MARGIN + (contentW - monthTotalW) / 2;
  const monthRowH = 17;
  const monthHeaderH = 18;

  // 月检查标题
  doc.font('SimHei').fontSize(7).fillColor(C_BLACK);
  let mx = monthX0;
  doc.rect(mx, y, monthHalfW, monthHeaderH).stroke(C_BORDER);
  doc.text('月检查', mx, y + 4, { width: monthHalfW, align: 'center' });
  mx += monthHalfW + monthGap;
  doc.rect(mx, y, monthHalfW, monthHeaderH).stroke(C_BORDER);
  doc.text('月检查', mx, y + 4, { width: monthHalfW, align: 'center' });
  y += monthHeaderH;

  // 列标题
  mx = monthX0;
  const monthHeaders = ['项目', '结果'];
  for (let i = 0; i < monthHeaders.length; i++) {
    doc.rect(mx, y, monthColWidths[i], monthHeaderH).stroke(C_BORDER);
    doc.text(monthHeaders[i], mx + 1, y + 4, { width: monthColWidths[i] - 2, align: 'center' });
    mx += monthColWidths[i];
  }
  mx = monthX0 + monthHalfW + monthGap;
  for (let i = 0; i < monthHeaders.length; i++) {
    doc.rect(mx, y, monthColWidths[i], monthHeaderH).stroke(C_BORDER);
    doc.text(monthHeaders[i], mx + 1, y + 4, { width: monthColWidths[i] - 2, align: 'center' });
    mx += monthColWidths[i];
  }
  y += monthHeaderH;

  // 月检查数据行
  for (let idx = 0; idx < 10; idx++) {
    const leftItem = monthItems[0][idx];
    const rightItem = monthItems[1][idx];

    // 计算行高 - 多行文本需要更高
    const leftLines = (leftItem.label.match(/\n/g) || []).length + 1;
    const rightLines = (rightItem.label.match(/\n/g) || []).length + 1;
    const lines = Math.max(leftLines, rightLines);
    const thisRowH = Math.max(monthRowH, lines * 12);

    // 左
    mx = monthX0;
    doc.rect(mx, y, monthColWidths[0], thisRowH).stroke(C_BORDER);
    doc.font('SimFang').fontSize(6.5).fillColor(C_BLACK);
    doc.text(leftItem.label, mx + 2, y + 3, { width: monthColWidths[0] - 4 });
    mx += monthColWidths[0];
    doc.rect(mx, y, monthColWidths[1], thisRowH).stroke(C_BORDER);
    const leftVal = checkMark(record[leftItem.col]);
    doc.font('SimHei').fontSize(8);
    doc.text(leftVal, mx + 1, y + 4, { width: monthColWidths[1] - 2, align: 'center' });

    // 右
    mx = monthX0 + monthHalfW + monthGap;
    doc.rect(mx, y, monthColWidths[0], thisRowH).stroke(C_BORDER);
    doc.font('SimFang').fontSize(6.5).fillColor(C_BLACK);
    doc.text(rightItem.label, mx + 2, y + 3, { width: monthColWidths[0] - 4 });
    mx += monthColWidths[0];
    doc.rect(mx, y, monthColWidths[1], thisRowH).stroke(C_BORDER);
    const rightVal = checkMark(record[rightItem.col]);
    doc.font('SimHei').fontSize(8);
    doc.text(rightVal, mx + 1, y + 4, { width: monthColWidths[1] - 2, align: 'center' });

    y += thisRowH;
  }

  y += 4;

  // ── 消防区 ──────────────────────────────────────────
  doc.font('SimHei').fontSize(8).fillColor(C_BLACK);
  const fireLine1 = `灭火器数量：${record.mie_huo_qi_shu_liang || ''}      有效期：${record.mie_huo_qi_you_xiao_qi || ''}`;
  const fireLine2 = `消火栓是否完好：${checkMark(record.xiao_huo_shuan_wan_hao) || ''}          是否有电力隐患：${checkMark(record.dian_li_yin_huan) || ''}`;
  doc.text(fireLine1, MARGIN, y);
  y += 16;
  doc.text(fireLine2, MARGIN, y);
  y += 20;

  // ── 月检查签名 ──────────────────────────────────────
  doc.text(`月检查签名：${record.yue_jian_cha_qian_ming || ''}`, MARGIN, y);
  y += 18;

  // ── 注释 ──────────────────────────────────────────
  doc.font('SimFang').fontSize(7).fillColor(C_GRAY);
  doc.text('注：上述项目检查后确保安全的在方格内划"√"；若不符合则划"×"，并填写设施与环境监测失控登记表。', MARGIN, y);

  return doc;
}

function fmtDate(val) {
  if (!val) return '';
  try {
    const d = new Date(val);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  } catch (e) {
    return String(val);
  }
}

module.exports = { generateSafetyPDF };
