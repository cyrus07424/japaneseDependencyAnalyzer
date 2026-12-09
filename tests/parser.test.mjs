// Tests for the CaboCha-style dependency parser, 5W1H analyzer and exporters.
//
// Morpheme fixtures reproduce actual kuromoji (IPAdic) output, captured
// from the bundled dictionary, so the rules are tested against the real
// POS / sub-category / conjugation values the analyzer produces.
//
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import parserPkg from '../.test-build/dependency-parser.js';
import fivePkg from '../.test-build/five-w1h-analyzer.js';
import exportPkg from '../.test-build/exporters.js';

const { DependencyParser } = parserPkg;
const { FiveW1HAnalyzer } = fivePkg;
const { toCaboChaFormat, toCoNLLU } = exportPkg;

// surface, pos, detail1, detail2, conjugatedType, conjugatedForm, basicForm
function tok(surface, pos, d1 = '*', d2 = '*', ctype = '*', cform = '*', basic = null) {
  return {
    surface_form: surface,
    pos,
    pos_detail_1: d1,
    pos_detail_2: d2,
    pos_detail_3: '*',
    conjugated_type: ctype,
    conjugated_form: cform,
    basic_form: basic ?? surface,
    reading: surface,
    pronunciation: surface,
  };
}

const P = {
  noun: (s, d1 = '一般') => tok(s, '名詞', d1),
  pron: (s) => tok(s, '名詞', '代名詞', '一般'),
  sahen: (s) => tok(s, '名詞', 'サ変接続'),
  suffixNoun: (s, d2 = '*') => tok(s, '名詞', '接尾', d2),
  adverbialNoun: (s) => tok(s, '名詞', '副詞可能'),
  rentaisi: (s) => tok(s, '連体詞'),
  prefix: (s) => tok(s, '接頭詞', '名詞接続'),
  adv: (s) => tok(s, '副詞', '助詞類接続'),
  verb: (s, basic, cform, d1 = '自立') => tok(s, '動詞', d1, '*', '*', cform, basic),
  adj: (s, basic, cform) => tok(s, '形容詞', '自立', '*', '*', cform, basic),
  particle: (s, d1, d2 = '*') => tok(s, '助詞', d1, d2),
  aux: (s, basic, cform) => tok(s, '助動詞', '*', '*', '*', cform, basic),
  punct: (s, d1 = '句点') => tok(s, '記号', d1),
};

function parse(morphemes) {
  const parser = new DependencyParser();
  return parser.parseWithChunks(morphemes);
}

function chunkSurfaces(morphemes, chunks) {
  return chunks.map(c => c.morphemeIndices.map(i => morphemes[i].surface_form).join(''));
}

function linkMap(morphemes, result) {
  const surfaces = chunkSurfaces(morphemes, result.chunks);
  const map = {};
  for (const dep of result.chunkDependencies) {
    map[surfaces[dep.fromChunkIndex]] = { to: surfaces[dep.toChunkIndex], label: dep.label };
  }
  return map;
}

// --- Fixtures (kuromoji output) -------------------------------------------

function sentenceBasic() {
  // 先生が教室で学生にゆっくり英語を教えました。
  return [
    P.noun('先生'), P.particle('が', '格助詞', '一般'),
    P.noun('教室'), P.particle('で', '格助詞', '一般'),
    P.noun('学生'), P.particle('に', '格助詞', '一般'),
    P.adv('ゆっくり'),
    P.noun('英語'), P.particle('を', '格助詞', '一般'),
    P.verb('教え', '教える', '連用形'),
    P.aux('まし', 'ます', '連用形'),
    P.aux('た', 'た', '基本形'),
    P.punct('。'),
  ];
}

function sentenceRelative() {
  // 私が買った本はとても重い。
  return [
    P.pron('私'), P.particle('が', '格助詞', '一般'),
    P.verb('買っ', '買う', '連用タ接続'), P.aux('た', 'た', '基本形'),
    P.noun('本'), P.particle('は', '係助詞'),
    P.adv('とても'),
    P.adj('重い', '重い', '基本形'),
    P.punct('。'),
  ];
}

// --- Bunsetsu segmentation --------------------------------------------------

test('文節分割: 基本文は格助詞ごとに区切られる', () => {
  const m = sentenceBasic();
  const r = parse(m);
  assert.deepEqual(chunkSurfaces(m, r.chunks), [
    '先生が', '教室で', '学生に', 'ゆっくり', '英語を', '教えました。',
  ]);
  assert.equal(r.sentences.length, 1);
});

test('文節分割: 複合名詞・サ変名詞+する・接頭詞が1文節になる', () => {
  // 日本語の係り受け解析ツールを改善したい。
  const m1 = [
    P.noun('日本語'), P.particle('の', '連体化'),
    P.noun('係り'), P.verb('受け', '受ける', '連用形'),
    P.sahen('解析'), P.noun('ツール'), P.particle('を', '格助詞', '一般'),
    P.sahen('改善'), P.verb('し', 'する', '連用形'),
    P.aux('たい', 'たい', '基本形'),
    P.punct('。'),
  ];
  const r1 = parse(m1);
  assert.deepEqual(chunkSurfaces(m1, r1.chunks), [
    '日本語の', '係り受け解析ツールを', '改善したい。',
  ]);
  // サ変+する文節の主辞は動詞「し」
  const sahenChunk = r1.chunks[2];
  assert.equal(m1[sahenChunk.headIndex].surface_form, 'し');
  assert.equal(m1[sahenChunk.headIndex].pos, '動詞');
  // 複合名詞文節の主辞は末尾の名詞「ツール」
  const compound = r1.chunks[1];
  assert.equal(m1[compound.headIndex].surface_form, 'ツール');

  // お金持ちになりたい。
  const m2 = [
    P.prefix('お'), P.noun('金持ち'), P.particle('に', '格助詞', '一般'),
    P.verb('なり', 'なる', '連用形'), P.aux('たい', 'たい', '基本形'),
    P.punct('。'),
  ];
  const r2 = parse(m2);
  assert.deepEqual(chunkSurfaces(m2, r2.chunks), ['お金持ちに', 'なりたい。']);
});

test('文節分割: 連体詞は独立した文節になる', () => {
  // この大きな犬と猫が庭で走っている。
  const m = [
    P.rentaisi('この'), P.rentaisi('大きな'),
    P.noun('犬'), P.particle('と', '並立助詞'),
    P.noun('猫'), P.particle('が', '格助詞', '一般'),
    P.noun('庭'), P.particle('で', '格助詞', '一般'),
    P.verb('走っ', '走る', '連用タ接続'), P.particle('て', '接続助詞'),
    P.verb('いる', 'いる', '基本形', '非自立'),
    P.punct('。'),
  ];
  const r = parse(m);
  assert.deepEqual(chunkSurfaces(m, r.chunks), [
    'この', '大きな', '犬と', '猫が', '庭で', '走っている。',
  ]);
});

// --- Dependency parsing -----------------------------------------------------

test('係り受け: 基本文の格関係', () => {
  const m = sentenceBasic();
  const r = parse(m);
  const links = linkMap(m, r);
  assert.deepEqual(links['先生が'], { to: '教えました。', label: '主格' });
  assert.deepEqual(links['教室で'], { to: '教えました。', label: '具格' });
  assert.deepEqual(links['学生に'], { to: '教えました。', label: '与格' });
  assert.deepEqual(links['ゆっくり'], { to: '教えました。', label: '連用修飾' });
  assert.deepEqual(links['英語を'], { to: '教えました。', label: '目的格' });
  assert.equal(r.chunks[r.chunks.length - 1].link, -1);
});

test('係り受け: 連体修飾節の主語は関係節の述語に係る（が→買った、は→主述語）', () => {
  const m = sentenceRelative();
  const r = parse(m);
  const links = linkMap(m, r);
  assert.deepEqual(links['私が'], { to: '買った', label: '主格' });
  assert.deepEqual(links['買った'], { to: '本は', label: '連体修飾' });
  assert.deepEqual(links['本は'], { to: '重い。', label: '主題' });
  assert.deepEqual(links['とても'], { to: '重い。', label: '連用修飾' });
});

test('係り受け: 引用の「と」は思う等の発言・思考動詞に係る', () => {
  // 僕は彼が来ると思う。
  const m = [
    P.pron('僕'), P.particle('は', '係助詞'),
    P.pron('彼'), P.particle('が', '格助詞', '一般'),
    P.verb('来る', '来る', '基本形'), P.particle('と', '格助詞', '引用'),
    P.verb('思う', '思う', '基本形'),
    P.punct('。'),
  ];
  const r = parse(m);
  const links = linkMap(m, r);
  assert.deepEqual(links['僕は'], { to: '思う。', label: '主題' });
  assert.deepEqual(links['彼が'], { to: '来ると', label: '主格' });
  assert.deepEqual(links['来ると'], { to: '思う。', label: '引用' });
});

test('係り受け: 複数文では文をまたぐ係り受けを作らず、文ごとにROOTがある', () => {
  const m = [
    ...sentenceRelative(),
    // 彼は学生だ。
    P.pron('彼'), P.particle('は', '係助詞'),
    P.noun('学生'), P.aux('だ', 'だ', '基本形'),
    P.punct('。'),
  ];
  const r = parse(m);
  assert.equal(r.sentences.length, 2);
  const roots = r.chunks.filter(c => c.link === -1);
  assert.equal(roots.length, 2);
  for (const dep of r.chunkDependencies) {
    assert.equal(
      r.chunks[dep.fromChunkIndex].sentenceIndex,
      r.chunks[dep.toChunkIndex].sentenceIndex,
      '係り受けは同一文内のみ',
    );
    assert.ok(dep.toChunkIndex > dep.fromChunkIndex, '係り先は常に右側');
  }
  const links = linkMap(m, r);
  assert.deepEqual(links['彼は'], { to: '学生だ。', label: '主題' });
});

test('係り受け: 理由の「から」は主述語に係り、て形は直後の述語に連なる', () => {
  // 雨が降ったから、傘を持って行かなかった。
  const m = [
    P.noun('雨'), P.particle('が', '格助詞', '一般'),
    P.verb('降っ', '降る', '連用タ接続'), P.aux('た', 'た', '基本形'),
    P.particle('から', '接続助詞'), P.punct('、', '読点'),
    P.noun('傘'), P.particle('を', '格助詞', '一般'),
    P.verb('持っ', '持つ', '連用タ接続'), P.particle('て', '接続助詞'),
    P.verb('行か', '行く', '未然形', '非自立'),
    P.aux('なかっ', 'ない', '連用タ接続'), P.aux('た', 'た', '基本形'),
    P.punct('。'),
  ];
  const r = parse(m);
  assert.deepEqual(chunkSurfaces(m, r.chunks), [
    '雨が', '降ったから、', '傘を', '持って行かなかった。',
  ]);
  const links = linkMap(m, r);
  assert.deepEqual(links['雨が'], { to: '降ったから、', label: '主格' });
  assert.deepEqual(links['降ったから、'], { to: '持って行かなかった。', label: '理由' });
  assert.deepEqual(links['傘を'], { to: '持って行かなかった。', label: '目的格' });
});

test('係り受け: 並立の「と」は次の並立要素に係る', () => {
  const m = [
    P.rentaisi('この'), P.rentaisi('大きな'),
    P.noun('犬'), P.particle('と', '並立助詞'),
    P.noun('猫'), P.particle('が', '格助詞', '一般'),
    P.noun('庭'), P.particle('で', '格助詞', '一般'),
    P.verb('走っ', '走る', '連用タ接続'), P.particle('て', '接続助詞'),
    P.verb('いる', 'いる', '基本形', '非自立'),
    P.punct('。'),
  ];
  const r = parse(m);
  const links = linkMap(m, r);
  assert.deepEqual(links['この'], { to: '犬と', label: '連体修飾' });
  assert.deepEqual(links['大きな'], { to: '犬と', label: '連体修飾' });
  assert.deepEqual(links['犬と'], { to: '猫が', label: '並立格' });
  assert.deepEqual(links['猫が'], { to: '走っている。', label: '主格' });
});

test('係り受け: 条件の「と」・譲歩の「ても」は主述語に係る', () => {
  // 春になると花が咲く。
  const m1 = [
    P.noun('春'), P.particle('に', '格助詞', '一般'),
    P.verb('なる', 'なる', '基本形'), P.particle('と', '接続助詞'),
    P.noun('花'), P.particle('が', '格助詞', '一般'),
    P.verb('咲く', '咲く', '基本形'),
    P.punct('。'),
  ];
  const links1 = linkMap(m1, parse(m1));
  assert.deepEqual(links1['春に'], { to: 'なると', label: '与格' });
  assert.deepEqual(links1['なると'], { to: '咲く。', label: '条件' });
  assert.deepEqual(links1['花が'], { to: '咲く。', label: '主格' });

  // 高くても買いたい。
  const m2 = [
    P.adj('高く', '高い', '連用テ接続'), P.particle('て', '接続助詞'),
    P.particle('も', '係助詞'),
    P.verb('買い', '買う', '連用形'), P.aux('たい', 'たい', '基本形'),
    P.punct('。'),
  ];
  const links2 = linkMap(m2, parse(m2));
  assert.deepEqual(links2['高くても'], { to: '買いたい。', label: '譲歩' });
});

test('係り受け: 関係節の主語と目的語が正しく振り分けられる', () => {
  // 山田さんが作ったケーキを田中さんが美味しく食べた。
  const m = [
    P.noun('山田', '固有名詞'), P.suffixNoun('さん', '人名'), P.particle('が', '格助詞', '一般'),
    P.verb('作っ', '作る', '連用タ接続'), P.aux('た', 'た', '基本形'),
    P.noun('ケーキ'), P.particle('を', '格助詞', '一般'),
    P.noun('田中', '固有名詞'), P.suffixNoun('さん', '人名'), P.particle('が', '格助詞', '一般'),
    P.adj('美味しく', '美味しい', '連用テ接続'),
    P.verb('食べ', '食べる', '連用形'), P.aux('た', 'た', '基本形'),
    P.punct('。'),
  ];
  const r = parse(m);
  const links = linkMap(m, r);
  assert.deepEqual(links['山田さんが'], { to: '作った', label: '主格' });
  assert.deepEqual(links['作った'], { to: 'ケーキを', label: '連体修飾' });
  assert.deepEqual(links['ケーキを'], { to: '食べた。', label: '目的格' });
  // 様態の形容詞「美味しく」は主語の係り先にならない
  assert.deepEqual(links['田中さんが'], { to: '食べた。', label: '主格' });
  assert.deepEqual(links['美味しく'], { to: '食べた。', label: '連用修飾' });
});

test('係り受け: サ変動詞の連体修飾（勉強する時間）', () => {
  // 勉強する時間がない。
  const m = [
    P.sahen('勉強'), P.verb('する', 'する', '基本形'),
    P.adverbialNoun('時間'), P.particle('が', '格助詞', '一般'),
    P.adj('ない', 'ない', '基本形'),
    P.punct('。'),
  ];
  const r = parse(m);
  const links = linkMap(m, r);
  assert.deepEqual(links['勉強する'], { to: '時間が', label: '連体修飾' });
  assert.deepEqual(links['時間が'], { to: 'ない。', label: '主格' });
});

test('係り受け: 共同格の「と」は主述語に係り、時間名詞は連用チェーンを飛ばす', () => {
  // 昨日、友達と映画を見に行った。
  const m = [
    P.adverbialNoun('昨日'), P.punct('、', '読点'),
    P.noun('友達'), P.particle('と', '並立助詞'),
    P.noun('映画'), P.particle('を', '格助詞', '一般'),
    P.verb('見', '見る', '連用形'), P.particle('に', '格助詞', '一般'),
    P.verb('行っ', '行く', '連用タ接続'), P.aux('た', 'た', '基本形'),
    P.punct('。'),
  ];
  const r = parse(m);
  const links = linkMap(m, r);
  assert.deepEqual(links['昨日、'], { to: '行った。', label: '連用修飾' });
  assert.deepEqual(links['友達と'], { to: '行った。', label: '共同格' });
  assert.deepEqual(links['映画を'], { to: '見に', label: '目的格' });
  assert.deepEqual(links['見に'], { to: '行った。', label: '与格' });
});

// --- 5W1H -------------------------------------------------------------------

test('5W1H: 基本文から Who/What/Where/How を抽出する', () => {
  const m = sentenceBasic();
  const r = parse(m);
  const result = new FiveW1HAnalyzer().analyze(m, r.dependencies, r.chunks, r.chunkDependencies);
  assert.deepEqual(result.who.map(e => e.text), ['先生が']);
  assert.deepEqual(result.where.map(e => e.text), ['教室で']);
  assert.deepEqual(result.how.map(e => e.text), ['ゆっくり']);
  assert.deepEqual(result.what.map(e => e.text), ['英語を', '教える']);
});

test('5W1H: 名詞句は連体修飾を展開し、理由は節全体を抽出する', () => {
  // 私の友達が来た。
  const m1 = [
    P.pron('私'), P.particle('の', '連体化'),
    P.noun('友達'), P.particle('が', '格助詞', '一般'),
    P.verb('来', '来る', '連用形'), P.aux('た', 'た', '基本形'),
    P.punct('。'),
  ];
  const r1 = parse(m1);
  const res1 = new FiveW1HAnalyzer().analyze(m1, r1.dependencies, r1.chunks, r1.chunkDependencies);
  assert.deepEqual(res1.who.map(e => e.text), ['私の友達が']);

  // 雨が降ったから、傘を持って行かなかった。
  const m2 = [
    P.noun('雨'), P.particle('が', '格助詞', '一般'),
    P.verb('降っ', '降る', '連用タ接続'), P.aux('た', 'た', '基本形'),
    P.particle('から', '接続助詞'), P.punct('、', '読点'),
    P.noun('傘'), P.particle('を', '格助詞', '一般'),
    P.verb('持っ', '持つ', '連用タ接続'), P.particle('て', '接続助詞'),
    P.verb('行か', '行く', '未然形', '非自立'),
    P.aux('なかっ', 'ない', '連用タ接続'), P.aux('た', 'た', '基本形'),
    P.punct('。'),
  ];
  const r2 = parse(m2);
  const res2 = new FiveW1HAnalyzer().analyze(m2, r2.dependencies, r2.chunks, r2.chunkDependencies);
  assert.deepEqual(res2.why.map(e => e.text), ['雨が降ったから、']);
});

// --- Exporters ----------------------------------------------------------------

test('エクスポート: CaboCha形式は文節ヘッダとEOSを含む', () => {
  const m = sentenceBasic();
  const r = parse(m);
  const out = toCaboChaFormat(m, r.chunks, r.sentences);
  assert.ok(out.includes('* 0 5D 0/1 0.000000'), out);
  assert.ok(out.includes('* 5 -1D'), out);
  assert.ok(out.includes('先生\t名詞,一般'), out);
  assert.ok(out.trimEnd().endsWith('EOS'), out);
});

test('エクスポート: CoNLL-Uは文ごとにrootとnsubjを持つ', () => {
  const m = sentenceBasic();
  const r = parse(m);
  const out = toCoNLLU(m, r.chunks, r.chunkDependencies, r.sentences);
  assert.ok(out.includes('# text = 先生が教室で学生にゆっくり英語を教えました。'), out);
  const firstTokenLine = out.split('\n').find(l => l.startsWith('1\t'));
  assert.ok(firstTokenLine.includes('先生'), firstTokenLine);
  assert.ok(firstTokenLine.includes('nsubj'), firstTokenLine);
  assert.ok(out.includes('\t0\troot'), out);
});
