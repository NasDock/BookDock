/**
 * TXT 章节解析器回归验证（独立脚本，不依赖 jest）
 *
 * Run with:  node scripts/verify-txt-chapter-parser.js
 *
 * 背景：旧解析器用「行首前缀匹配」，把作者感言/散文句当成章节，同时漏识别
 * 「正文 第一章」「【第一章】」「全角数字」等写法，导致目录错乱、正文翻不到。
 * 本脚本锁定以下不变量：
 *   1. 用户反馈截图里的 14 条散文行，一条都不许被识别为标题；
 *   2. 常见真实标题写法必须能识别，且层级（卷/章）正确；
 *   3. 正文不丢字：所有章节正文的字符数之和 == 全文去掉「被当作标题消费的行」；
 *   4. 每章正文不包含下一章标题，也不重复自身标题；
 *   5. 文件头部目录页会被跳过；前导内容不会变成"任何章节都取不到"的孤儿。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const ts = require('typescript');

const PARSER_SRC = path.join(
  __dirname,
  '..',
  'src',
  'modules',
  'books',
  'parsers',
  'txt-chapter-parser.ts',
);

/** 用项目自带的 typescript 把解析器转译后加载，避免依赖编译产物或额外测试框架 */
function loadParser(file) {
  const source = fs.readFileSync(file, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2021,
      esModuleInterop: true,
    },
    fileName: file,
  });
  const tmpFile = path.join(
    os.tmpdir(),
    `bookdock-txt-parser-${process.pid}-${Date.now()}.js`,
  );
  fs.writeFileSync(tmpFile, outputText, 'utf8');
  try {
    return require(tmpFile);
  } finally {
    fs.unlinkSync(tmpFile);
  }
}

const {
  TXT_PARSER_VERSION,
  detectHeading,
  parseTxtChapterLines,
  sliceChapterBody,
  splitTxtLines,
} = loadParser(PARSER_SRC);

let passed = 0;
let failed = 0;

function ok(cond, msg) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.log(`  ❌ ${msg}`);
  }
}

function group(name, fn) {
  console.log(`\n${name}`);
  fn();
}

const chars = (s) => s.replace(/\s/g, '').length;

// ─── 用户反馈截图里的散文行 ───────────────────────────────────────────────
const PROSE_LINES = [
  '二、战争中掳来的女子。',
  '三、教坊司招募的妓子。',
  '第一卷是京华风云！',
  '第二卷，国士无双。',
  '第二卷的前半卷，会以日常、琐碎事件，以及书里的配角、主角等人物刻画为主。嗯，许白嫖不...',
  '第二卷，到目前为止，写了三分之二，除了开篇铺垫絮外，内容以日常、以及玩人设居多。所以...',
  '第二卷则要为后续做铺垫，一些人物需要花大量笔墨去写，因为后续剧情有用，要先做铺垫。很...',
  '二、五、六。',
  '第二卷结束了，这是我写过最长的一卷，心里感慨万千。',
  '第二卷写完，很高兴立起了一个又一个的人物，让大家还算喜欢。',
  '第三卷结束了。',
  '第四卷叫《逐鹿中原》。',
  '第四卷开始，本书的高潮和最大的机会拉开序幕。',
  '第四卷——逐鹿中原，写到这里就结束了。',
  // 同类变体：没有句末标点的短散文
  '第二卷，国士无双',
  '第一章的剧情很精彩',
  '第三卷是为了铺垫人物',
  '第一章有三百多页',
  '第二卷，国士无双！',
];

group('【1】截图散文行不得被识别为标题', () => {
  for (const line of PROSE_LINES) {
    ok(detectHeading(line) === null, `误判为标题: ${line}`);
  }
});

group('【2】真实标题写法必须识别', () => {
  const cases = [
    ['第一章 澹州', 1],
    ['　　第一卷　京华风云', 0],
    ['正文 第一章 初入江湖', 1],
    ['【第一章】风起', 1],
    ['（第一章）', 1],
    ['第１２２章 故至', 1],
    ['第一百二十二章故至', 1],
    ['第一章：风起', 1],
    ['一、初见', 1],
    ['二十二 群雄归心约三章', 1],
    ['楔子', 1],
    ['序', 1],
    ['Chapter 12 The Storm', 1],
    ['第一千零一章 终局', 1],
    // 带感叹号/问号的真实短标题：允许（长散文里的「！/？」仍会被拒）
    ['第一章 出发！', 1],
    ['第二章 他真的来了吗？', 1],
  ];
  for (const [line, level] of cases) {
    const hit = detectHeading(line);
    ok(hit && hit.level === level, `未识别或层级错: ${line} -> ${JSON.stringify(hit)}`);
  }
});

/**
 * 严格守恒断言：
 *   - 所有章节正文的字符数之和 == 全文去掉「被消费为标题的行」与「被跳过的头部目录页」；
 *   - 每章正文既不含下一章标题，也不重复自身标题。
 */
function assertConservation(name, lines) {
  const chapters = parseTxtChapterLines(lines);
  const bodyChars = chapters.reduce(
    (sum, _, idx) => sum + chars(sliceChapterBody(chapters, idx, lines).join('')),
    0,
  );
  const consumed = new Set(
    chapters.filter((c) => c.startLine >= 0).map((c) => c.startLine),
  );
  const frontEnd = chapters[0] ? chapters[0].contentStartLine : lines.length;
  const expectChars = lines.reduce(
    (sum, l, i) => (consumed.has(i) || i < frontEnd ? sum : sum + chars(l)),
    0,
  );
  ok(
    bodyChars === expectChars,
    `${name}: 正文字符不守恒（实际 ${bodyChars}，应为 ${expectChars}，差 ${expectChars - bodyChars}）`,
  );

  for (let i = 0; i + 1 < chapters.length; i++) {
    const body = sliceChapterBody(chapters, i, lines).join('\n');
    ok(!body.includes(chapters[i + 1].title), `${name}: 第 ${i + 1} 章正文混入下一章标题`);
    ok(!body.includes(chapters[i].title), `${name}: 第 ${i + 1} 章正文重复自身标题`);
  }
  return chapters;
}

group('【3】正文带「正文」前缀 + 卷末感言（截图同款）', () => {
  const lines = ['庆余年', '作者：猫腻', '第一卷 京华风云'];
  const realTitles = [];
  for (let i = 1; i <= 40; i++) {
    lines.push(`正文 第${i}章 故事标题${i}`);
    realTitles.push(`第${i}章 故事标题${i}`);
    lines.push(`第${i}章的第一段正文内容，这里是很长的一段描述文字，用来模拟真实的小说正文。`);
    lines.push('第二段继续讲人物和情节，长度也足够长，不应该被当成标题。');
    lines.push('');
  }
  lines.push('第一卷 京华风云 作者的话');
  PROSE_LINES.slice(0, 14).forEach((l) => lines.push(l));

  const chapters = assertConservation('场景A', lines);
  const titles = chapters.map((c) => c.title);
  for (const t of realTitles) ok(titles.includes(t), `缺失真实章节: ${t}`);
  for (const bad of PROSE_LINES.slice(0, 14)) {
    ok(!titles.includes(bad), `散文混进目录: ${bad}`);
  }
  ok(chapters.length >= 40 && chapters.length <= 43, `章节数异常: ${chapters.length}`);
  ok(
    sliceChapterBody(chapters, 0, lines).join('').includes('庆余年'),
    '首章之前的内容（书名/作者）丢失',
  );
  ok(
    !sliceChapterBody(chapters, 0, lines).join('').includes('正文 第1章'),
    '首章正文重复了标题行',
  );
});

group('【4】标准 500 章', () => {
  const lines = ['某某小说', ''];
  for (let i = 1; i <= 500; i++) {
    lines.push(`第${i}章 第${i}个标题`);
    lines.push('　　正文第一段，内容足够长，用来检查是否会被误判。');
    lines.push('　　正文第二段。');
  }
  const chapters = assertConservation('场景B', lines);
  ok(chapters.length === 500, `章节数应为 500，实际 ${chapters.length}`);
  ok(chapters[3].title === '第4章 第4个标题', `标题错乱: ${chapters[3].title}`);
  ok(sliceChapterBody(chapters, 4, lines).join('').includes('正文第一段'), '正文丢失');
});

group('【5】文件头部带目录页', () => {
  const lines = ['目录'];
  for (let i = 1; i <= 30; i++) lines.push(`第${i}章 标题${i}`);
  lines.push('');
  for (let i = 1; i <= 30; i++) {
    lines.push(`第${i}章 标题${i}`);
    lines.push('　　这里是对应的正文内容，必须能够被读到。');
  }
  const chapters = assertConservation('场景C', lines);
  ok(chapters.length === 30, `目录页未被去掉，章节数 ${chapters.length}`);
  ok(!chapters[0].title.includes('第1章 标题1 第2章'), '目录页被合并进标题');
});

group('【6】无标题纯文本退化为单章', () => {
  const lines = ['这是一本没有章节标题的书。', '第二段。', '第三段。'];
  const chapters = parseTxtChapterLines(lines);
  ok(chapters.length === 1 && chapters[0].title === '正文', '应退化为单章');
  ok(sliceChapterBody(chapters, 0, lines).length === 3, '单章必须覆盖全文');
});

group('【7】卷标题紧邻章标题', () => {
  const lines = ['第一卷 京华风云', '第一章 风起', '　　正文开始。'];
  const chapters = parseTxtChapterLines(lines);
  ok(chapters.length === 1, `应为 1 章，实际 ${chapters.length}`);
  ok(chapters[0].title === '第一章 风起', `标题异常: ${chapters[0].title}`);
  ok(sliceChapterBody(chapters, 0, lines).join('').includes('正文开始'), '正文丢失');
});

group('【8】长前导（>200 字）单独成「开篇」', () => {
  const lines = ['书名', '作者', '简介：' + '这是一段很长的内容简介。'.repeat(30)];
  lines.push('第一章 开始');
  lines.push('　　正文内容。');
  const chapters = parseTxtChapterLines(lines);
  ok(chapters.length === 2, `应为 2 章，实际 ${chapters.length}`);
  ok(chapters[0].title === '开篇', `首章应为开篇，实际 ${chapters[0].title}`);
  ok(sliceChapterBody(chapters, 0, lines).join('').includes('内容简介'), '开篇内容丢失');
});

group('【9】换行与空文件', () => {
  ok(splitTxtLines('一\r二\r三').length === 3, 'CR 换行切分失败');
  ok(splitTxtLines('一\r\n二\n三').length === 3, '混合换行切分失败');
  const empty = parseTxtChapterLines(splitTxtLines(''));
  ok(empty.length === 1 && empty[0].contentStartLine === 0, '空文件应返回单章');
});

group('【10】anchor 稳定性与唯一性', () => {
  const lines = ['第一章 风起', '　　正文A。', '第二章 云涌', '　　正文B。'];
  const a = parseTxtChapterLines(lines);
  const b = parseTxtChapterLines(lines);
  ok(JSON.stringify(a) === JSON.stringify(b), '同一输入解析结果不一致');
  ok(new Set(a.map((c) => c.anchor)).size === a.length, 'anchor 冲突');
  console.log(`  parserVersion = ${TXT_PARSER_VERSION}`);
});

console.log(
  failed === 0
    ? `\n全部通过 ✅  ${passed} 项断言`
    : `\n${failed} 项失败 ❌  （通过 ${passed} 项）`,
);
process.exit(failed === 0 ? 0 : 1);
